#!/usr/bin/env bash
# Deploy RAX to Google Cloud: Cloud Run (API + web), Cloud SQL (PostgreSQL 16),
# Cloud Storage (documents), Secret Manager (secrets), Artifact Registry (images).
#
# Run it from the repository root in Google Cloud Shell:
#   git clone https://github.com/csingh-praveen/rax && cd rax
#   PROJECT_ID=your-project bash deploy/gcp/deploy.sh
#
# Safe to re-run: it creates what is missing and redeploys new images.
# Optional:  REGION=asia-south1  DB_TIER=db-g1-small  LOAD_DEMO_DATA=true  ADMIN_EMAIL=you@company.com
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null)}"
REGION="${REGION:-asia-south1}"                 # Mumbai
DB_INSTANCE="${DB_INSTANCE:-rax-db}"
DB_TIER="${DB_TIER:-db-g1-small}"               # shared-core; use db-custom-1-3840 or larger for production load
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@rax.local}"
LOAD_DEMO_DATA="${LOAD_DEMO_DATA:-false}"
REPO=rax
BUCKET="${BUCKET:-${PROJECT_ID}-rax-files}"
SA_NAME=rax-run
SA="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
TAG="$(git rev-parse --short HEAD 2>/dev/null || date +%Y%m%d%H%M%S)"
API_IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/api:${TAG}"
WEB_IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/web:${TAG}"

[ -n "$PROJECT_ID" ] || { echo "Set PROJECT_ID (gcloud config set project <id>)"; exit 1; }
[ -f deploy/gcp/cloudbuild.yaml ] || { echo "Run this from the repository root"; exit 1; }
gcloud config set project "$PROJECT_ID" >/dev/null
step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

step "Enabling APIs (first run takes a minute)"
gcloud services enable run.googleapis.com sqladmin.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com storage.googleapis.com iam.googleapis.com

step "Artifact Registry repository"
gcloud artifacts repositories describe "$REPO" --location "$REGION" >/dev/null 2>&1 || \
  gcloud artifacts repositories create "$REPO" --repository-format docker --location "$REGION" --description "RAX images"

step "Secrets"
secret() { # name, value-generator
  if ! gcloud secrets describe "$1" >/dev/null 2>&1; then
    printf '%s' "$($2)" | gcloud secrets create "$1" --replication-policy automatic --data-file=- >/dev/null
    echo "created secret $1"
  fi
}
rand() { openssl rand -base64 36 | tr -d '\n/+=' | cut -c1-40; }
pw() { openssl rand -base64 18 | tr -d '\n/+=' | cut -c1-16; }
secret rax-db-password rand
secret rax-jwt-secret rand
secret rax-data-key rand
secret rax-admin-password pw

step "Cloud SQL for PostgreSQL 16 (${DB_TIER}); first creation takes ~10 minutes"
if ! gcloud sql instances describe "$DB_INSTANCE" >/dev/null 2>&1; then
  gcloud sql instances create "$DB_INSTANCE" --database-version POSTGRES_16 --edition enterprise \
    --tier "$DB_TIER" --region "$REGION" --storage-auto-increase --backup-start-time 20:30 \
    --availability-type zonal
fi
gcloud sql databases describe rax --instance "$DB_INSTANCE" >/dev/null 2>&1 || gcloud sql databases create rax --instance "$DB_INSTANCE"
DB_PASSWORD="$(gcloud secrets versions access latest --secret rax-db-password)"
if gcloud sql users list --instance "$DB_INSTANCE" --format 'value(name)' | grep -qx rax; then
  gcloud sql users set-password rax --instance "$DB_INSTANCE" --password "$DB_PASSWORD" >/dev/null
else
  gcloud sql users create rax --instance "$DB_INSTANCE" --password "$DB_PASSWORD"
fi
CONN="$(gcloud sql instances describe "$DB_INSTANCE" --format 'value(connectionName)')"

step "Cloud Storage bucket for documents: gs://${BUCKET}"
gcloud storage buckets describe "gs://${BUCKET}" >/dev/null 2>&1 || \
  gcloud storage buckets create "gs://${BUCKET}" --location "$REGION" --uniform-bucket-level-access --public-access-prevention

step "Service account and permissions"
gcloud iam service-accounts describe "$SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$SA_NAME" --display-name "RAX Cloud Run"
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member "serviceAccount:${SA}" --role roles/cloudsql.client --condition None >/dev/null
gcloud storage buckets add-iam-policy-binding "gs://${BUCKET}" --member "serviceAccount:${SA}" --role roles/storage.objectAdmin >/dev/null
for s in rax-db-password rax-jwt-secret rax-data-key rax-admin-password; do
  gcloud secrets add-iam-policy-binding "$s" --member "serviceAccount:${SA}" --role roles/secretmanager.secretAccessor >/dev/null
done

step "Building API image"
gcloud builds submit --config deploy/gcp/cloudbuild.yaml \
  --substitutions "_IMAGE=${API_IMAGE},_DOCKERFILE=apps/api/Dockerfile" .

step "Deploying API (Cloud Run: rax-api)"
VOLUME_ARGS=()
if ! gcloud run services describe rax-api --region "$REGION" --format 'value(spec.template.spec.volumes)' 2>/dev/null | grep -q files; then
  VOLUME_ARGS=(--add-volume "name=files,type=cloud-storage,bucket=${BUCKET}" --add-volume-mount "volume=files,mount-path=/data/storage")
fi
# min-instances=1 + no CPU throttling keeps the reminder/chaser worker running between requests
gcloud run deploy rax-api --image "$API_IMAGE" --region "$REGION" --service-account "$SA" \
  --port 4000 --memory 1Gi --cpu 1 --min-instances 1 --max-instances 3 --no-cpu-throttling \
  --execution-environment gen2 --allow-unauthenticated \
  --add-cloudsql-instances "$CONN" \
  "${VOLUME_ARGS[@]}" \
  --set-env-vars "NODE_ENV=production,PGHOST=/cloudsql/${CONN},PGUSER=rax,PGDATABASE=rax,STORAGE_DIR=/data/storage/files,IMPORT_ROOT=/data/storage/import,ADMIN_EMAIL=${ADMIN_EMAIL},LOAD_DEMO_DATA=${LOAD_DEMO_DATA},WORKER_ENABLED=true" \
  --update-secrets "PGPASSWORD=rax-db-password:latest,JWT_SECRET=rax-jwt-secret:latest,DATA_KEY=rax-data-key:latest,ADMIN_PASSWORD=rax-admin-password:latest"
API_URL="$(gcloud run services describe rax-api --region "$REGION" --format 'value(status.url)')"

step "Building web image (API at ${API_URL})"
gcloud builds submit --config deploy/gcp/cloudbuild.yaml \
  --substitutions "_IMAGE=${WEB_IMAGE},_DOCKERFILE=apps/web/Dockerfile,_API_URL=${API_URL}" .

step "Deploying web (Cloud Run: rax-web)"
gcloud run deploy rax-web --image "$WEB_IMAGE" --region "$REGION" \
  --port 3000 --memory 512Mi --min-instances 0 --max-instances 3 --allow-unauthenticated
WEB_URL="$(gcloud run services describe rax-web --region "$REGION" --format 'value(status.url)')"

step "Pointing timesheet/approval/consent links at the web app"
gcloud run services update rax-api --region "$REGION" --update-env-vars "PUBLIC_WEB_URL=${WEB_URL}" >/dev/null

cat <<EOF

RAX is live.
  App:   ${WEB_URL}
  API:   ${API_URL}   (WhatsApp webhook: ${API_URL}/webhooks/whatsapp)
  Login: ${ADMIN_EMAIL}
  Password:  gcloud secrets versions access latest --secret rax-admin-password
             (change it after first login: Settings > Users)

Server-folder imports: upload folders to gs://${BUCKET}/import/ and import them by folder name.
Add integrations later with:  bash deploy/gcp/set-integrations.sh
EOF
