#!/usr/bin/env bash
# Store integration credentials in Secret Manager and attach them to the rax-api service.
# Prompts for each value; press Enter to skip one. Re-run any time to change values.
#   bash deploy/gcp/set-integrations.sh
set -euo pipefail
PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null)}"
REGION="${REGION:-asia-south1}"
SA="rax-run@${PROJECT_ID}.iam.gserviceaccount.com"
SECRETS=(); ENVS=()

put() { # env-var-name, prompt, secret?(1/0)
  local val; read -r -s -p "$2 (Enter to skip): " val; echo
  [ -z "$val" ] && return
  if [ "$3" = 1 ]; then
    local name; name="rax-$(echo "$1" | tr 'A-Z_' 'a-z-')"
    gcloud secrets describe "$name" >/dev/null 2>&1 || gcloud secrets create "$name" --replication-policy automatic >/dev/null
    printf '%s' "$val" | gcloud secrets versions add "$name" --data-file=- >/dev/null
    gcloud secrets add-iam-policy-binding "$name" --member "serviceAccount:${SA}" --role roles/secretmanager.secretAccessor >/dev/null
    SECRETS+=("$1=${name}:latest")
  else
    ENVS+=("$1=$val")
  fi
}

echo "AI resume parsing"; put ANTHROPIC_API_KEY "Anthropic API key" 1
echo "WhatsApp Cloud API"; put WHATSAPP_TOKEN "Permanent access token" 1; put WHATSAPP_PHONE_NUMBER_ID "Phone number ID" 0; put WHATSAPP_VERIFY_TOKEN "Webhook verify token" 1
echo "SMS (MSG91)"; put MSG91_AUTH_KEY "MSG91 auth key" 1; put SMS_FLOWS 'Template map JSON, e.g. {"interview_reminder":"<flow id>"}' 0
echo "Email (SMTP)"; put SMTP_HOST "SMTP host" 0; put SMTP_USER "SMTP user" 0; put SMTP_PASS "SMTP password" 1; put SMTP_FROM "From address, e.g. RAX <hr@yourdomain.com>" 0
echo "Google Drive import"; put GOOGLE_DRIVE_KEY_JSON "Paste the service-account JSON key on one line" 1

ARGS=()
[ ${#ENVS[@]} -gt 0 ] && ARGS+=(--update-env-vars "^@^$(IFS=@; echo "${ENVS[*]}")")
[ ${#SECRETS[@]} -gt 0 ] && ARGS+=(--update-secrets "$(IFS=,; echo "${SECRETS[*]}")")
if [ ${#ARGS[@]} -eq 0 ]; then echo "Nothing to update."; exit 0; fi
gcloud run services update rax-api --region "$REGION" "${ARGS[@]}"
echo "Done. Settings > Integrations in RAX shows what is connected."
