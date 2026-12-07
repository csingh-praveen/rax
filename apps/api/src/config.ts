import path from 'node:path';

const env = process.env;

export const config = {
  port: Number(env.PORT ?? 4000),
  // DATABASE_URL, or the standard PGHOST/PGUSER/PGPASSWORD/PGDATABASE variables (used on Cloud Run with the Cloud SQL socket)
  databaseUrl: env.DATABASE_URL ?? (env.PGHOST ? undefined : 'postgres://rax:rax@localhost:5432/rax'),
  jwtSecret: env.JWT_SECRET ?? 'dev-secret-change-me',
  publicWebUrl: env.PUBLIC_WEB_URL ?? 'http://localhost:3000',
  storageDir: path.resolve(env.STORAGE_DIR ?? './storage'),
  importRoot: path.resolve(env.IMPORT_ROOT ?? './import'),
  workerEnabled: env.WORKER_ENABLED !== 'false',
  workerIntervalMs: Number(env.WORKER_INTERVAL_MS ?? 30000),

  llm: {
    anthropicKey: env.ANTHROPIC_API_KEY ?? '',
    model: env.LLM_MODEL ?? 'claude-sonnet-5-5',
    fastModel: env.LLM_FAST_MODEL ?? 'claude-haiku-5-5',   // high-volume lookups (LinkedIn search)
    linkedinLookup: env.LINKEDIN_LOOKUP !== 'off',
  },

  whatsapp: {
    token: env.WHATSAPP_TOKEN ?? '',
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID ?? '',
    verifyToken: env.WHATSAPP_VERIFY_TOKEN ?? 'rax-verify',
    apiVersion: env.WHATSAPP_API_VERSION ?? 'v21.0',
    lang: env.WHATSAPP_TEMPLATE_LANG ?? 'en',
  },

  sms: {
    // MSG91 Flow API (DLT-registered templates). Map template names to flow ids via SMS_FLOWS JSON.
    msg91AuthKey: env.MSG91_AUTH_KEY ?? '',
    flows: JSON.parse(env.SMS_FLOWS ?? '{}') as Record<string, string>,
  },

  smtp: {
    host: env.SMTP_HOST ?? '',
    port: Number(env.SMTP_PORT ?? 587),
    user: env.SMTP_USER ?? '',
    pass: env.SMTP_PASS ?? '',
    from: env.SMTP_FROM ?? 'RAX <no-reply@example.com>',
  },

  google: {
    // Path to a service-account JSON key; share the Drive folders with its client_email.
    serviceAccountFile: env.GOOGLE_SERVICE_ACCOUNT_FILE ?? '',
    // or the key JSON itself (e.g. from Secret Manager on Cloud Run)
    serviceAccountJson: env.GOOGLE_DRIVE_KEY_JSON ?? '',
  },
};

export const integrationStatus = () => ({
  llm: !!config.llm.anthropicKey,
  whatsapp: !!(config.whatsapp.token && config.whatsapp.phoneNumberId),
  sms: !!config.sms.msg91AuthKey,
  email: !!config.smtp.host,
  googleDrive: !!(config.google.serviceAccountFile || config.google.serviceAccountJson),
});
