Files here are mounted read-only into the API container at `/secrets` and are never committed to Git.

- `einvoice.pem` — the public key of the e-invoice system (sandbox or production, from your GSP or the e-invoice portal). Set `EINV_PUBLIC_KEY_FILE=/secrets/einvoice.pem` in `.env`.
- `drive-sa.json` — Google Drive service account key, if you use Drive import (`GOOGLE_SERVICE_ACCOUNT_FILE=/secrets/drive-sa.json`).
