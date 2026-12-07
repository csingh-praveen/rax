#!/usr/bin/env bash
# Restore a backup made by scripts/backup.sh into the running Docker Compose install.
# Usage:  bash scripts/restore.sh ../backups/2026-12-07_2100
# Replaces the current database and documents with the backup's copy.
set -euo pipefail
cd "$(dirname "$0")/.."
SRC="${1:?Usage: bash scripts/restore.sh <backup folder>}"
[ -f "${SRC}/rax.dump" ] || { echo "No rax.dump in ${SRC}"; exit 1; }
read -r -p "This replaces the current RAX data with ${SRC}. Type RESTORE to continue: " ok
[ "$ok" = "RESTORE" ] || { echo "Cancelled"; exit 1; }

echo "Database..."
docker compose exec -T db pg_restore -U rax -d rax --clean --if-exists --no-owner < "${SRC}/rax.dump"

echo "Documents..."
docker compose cp "${SRC}/storage/." api:/data/storage >/dev/null
docker compose restart api >/dev/null

if ! cmp -s "${SRC}/env.backup" .env; then
  echo "Note: .env differs from the backup's copy. If documents or bank details fail to open, restore DATA_KEY from ${SRC}/env.backup."
fi
echo "Restored from ${SRC}."
