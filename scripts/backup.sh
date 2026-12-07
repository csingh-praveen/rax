#!/usr/bin/env bash
# Back up a Docker Compose install of RAX: database (pg_dump) + uploaded documents + settings.
# Writes to ../backups/<timestamp>/ next to the code (inside Google Drive when the code lives there),
# and keeps the newest $KEEP backups.   Usage:  bash scripts/backup.sh
set -euo pipefail
cd "$(dirname "$0")/.."
BACKUP_ROOT="${BACKUP_DIR:-../backups}"
KEEP="${KEEP:-14}"
STAMP="$(date +%Y-%m-%d_%H%M)"
OUT="${BACKUP_ROOT}/${STAMP}"
mkdir -p "$OUT"

echo "Database..."
docker compose exec -T db pg_dump -U rax -d rax --format=custom > "${OUT}/rax.dump.tmp"
mv "${OUT}/rax.dump.tmp" "${OUT}/rax.dump"

echo "Documents..."
docker compose cp api:/data/storage "${OUT}/storage" >/dev/null

# The data key decrypts bank details and ID documents in this backup: keep it with the backup.
cp .env "${OUT}/env.backup"

# Keep only the newest $KEEP backups
ls -1d "${BACKUP_ROOT}"/20*/ 2>/dev/null | sort -r | tail -n +"$((KEEP + 1))" | while read -r old; do rm -rf "$old"; done

echo "Backup written to ${OUT} ($(du -sh "$OUT" | cut -f1))"
