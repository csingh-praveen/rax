# RAX: Resource Augmentation Platform

RAX runs an IT staff-augmentation business from client requirement to cash: client CRM, requirements with JDs and SPOCs, a contractor database built from resumes and Google Drive, Boolean candidate search, shortlisting with margin control, JD-aligned resume generation, client interviews with WhatsApp/SMS/email reminders, contractor HRMS with timesheets, GST invoicing, receivables and contractor payouts.

Stack (all open source): **Next.js 15 + React 19** web app, **Fastify 5 + TypeScript** API, **PostgreSQL 16**, background worker built into the API (Postgres-backed job queue, no Redis needed).

## Modules

| # | Requirement | Where in RAX |
|---|---|---|
| 1 | CRM for resource augmentation clients | **Clients & contracts**: accounts, GSTIN, payment terms, SPOCs by role, contracts, rate cards |
| 2 | Monthly or hourly billing | Contracts and placements carry a billing model; invoices prorate monthly rates by days worked, or bill hours + overtime |
| 3 | Requirements per client with JD and SPOC | **Requirements**: paste a JD, then extract skills, experience, work mode and locations automatically |
| 4 | Search profiles (ALL/ANY skills, country/state/city, work mode, experience range) | **Sourcing & search**: runs on your contractor database (LinkedIn search was dropped: LinkedIn offers no API for it) |
| 5 | Results: name, title, organisation, designation, tenure, employment type, work mode, keyword hits | Search results show all of these, plus *where* each keyword was found (headline, summary, current role, past roles, skills, certifications) with a highlighted snippet and a match score |
| 6 | Shortlist with salary offered | Pipeline board per requirement; offered pay (monthly/hourly) with live margin and a minimum-margin approval rule |
| 7 | JD-aligned resume in a set format from a submitted resume or LinkedIn PDF | **JD-aligned resume** tab: company-branded, anonymised or minimal client templates; DOCX output; a list of changes to approve; facts are never invented |
| 8 | Schedule client interviews | Interviews tab on each candidate in the pipeline, plus the **Interviews** page (day-by-day schedule); `.ics` invite by email |
| 9 | Interview reminders via SMS/WhatsApp | Confirmation, then T-24h, T-2h and T-15m reminders; candidates reply CONFIRM / RESCHEDULE on WhatsApp |
| 10 | HRMS: contractors across clients, timesheet upload, WhatsApp/email chasers | **Contractors (HRMS)** + **Timesheets**: onboarding checklist, magic-link timesheet submission, client approval by link, daily chasers and escalation, contract-end alerts |
| 11 | Invoicing, payment tracking, contractor payments from timesheets | **Invoices & receivables** (GST split, ageing, payment + TDS received) and **Contractor payouts** (TDS deducted, pay-when-paid holds, bank CSV, remittance advice) |
| + | Contractor database with Google Drive import | **Contractor database** + **Imports & review**: Drive or server-folder import, manual upload (single, bulk, ZIP), classification, field extraction, tagging, duplicate merge, review queue, consent requests |

## Quick start (Docker)

```bash
cp .env.example .env          # set JWT_SECRET and DATA_KEY at minimum
docker compose up -d --build
docker compose exec api node dist/db/seed.js --demo   # optional demo data
```

Open http://localhost:3000. Sign in with `admin@rax.local` / `admin123` (change it in Settings → Users). With demo data you also get `am@`, `recruiter@`, `hr@` and `finance@rax.local`, all with the password `demo123`.

## Deploy to Google Cloud

One script sets up Cloud Run (API and web), Cloud SQL for PostgreSQL 16, a Cloud Storage bucket for documents, Secret Manager and Artifact Registry. Run it in **Google Cloud Shell**, which is already signed in to your account:

```bash
git clone https://github.com/csingh-praveen/rax && cd rax
PROJECT_ID=<your-project-id> bash deploy/gcp/deploy.sh
# options: REGION=asia-south1 (default, Mumbai)  DB_TIER=db-g1-small  LOAD_DEMO_DATA=true  ADMIN_EMAIL=you@company.com
```

- The first run takes about 15–20 minutes, mostly creating the Cloud SQL instance. Re-running the script builds and deploys the latest code.
- When it finishes, it prints the app URL. The admin password is generated and stored in Secret Manager: `gcloud secrets versions access latest --secret rax-admin-password`.
- Database password, JWT secret and the data-encryption key are also generated into Secret Manager. Nothing secret is stored in the repository.
- Documents live in `gs://<project>-rax-files`, mounted into the API. For a server-folder import, upload folders to `gs://<project>-rax-files/import/`.
- Add integrations (AI, WhatsApp, MSG91, SMTP, Google Drive key) with `bash deploy/gcp/set-integrations.sh`. It stores each value in Secret Manager.
- **Costs:** the API runs one always-on instance (`--min-instances 1`, CPU always allocated) so reminders and chasers fire on time. Together with the Cloud SQL instance, these are the fixed monthly costs. The web service scales to zero. Check the GCP pricing calculator for your region.
- **Custom domain:** map one with `gcloud beta run domain-mappings create --service rax-web --domain app.yourdomain.com --region asia-south1`, or put a load balancer in front. Then re-run the script so `PUBLIC_WEB_URL` matches.

## Backups (Docker Compose installs)

```bash
bash scripts/backup.sh                         # database + documents + .env -> ../backups/<timestamp>/
bash scripts/restore.sh ../backups/2026-12-07_2100
```

Each backup holds `rax.dump` (pg_dump), `storage/` (uploaded documents, with ID and bank files still encrypted) and `env.backup`. Keep `env.backup` safe: its `DATA_KEY` is needed to open the encrypted files. By default the newest 14 backups are kept (`KEEP=30 bash scripts/backup.sh` changes that). The live database stays in a Docker volume, because cloud-sync tools such as Google Drive can corrupt open database files; only the finished backup files are synced.

## Local development

Requires Node 22+ and PostgreSQL 16.

```bash
npm install
createdb rax                                   # or set DATABASE_URL
npm run seed -- --demo                         # runs migrations and loads demo data
npm run dev:api                                # API on :4000
npm run dev:web                                # web on :3000 (proxies /api to :4000)
npm test                                       # end-to-end API tests (needs a Postgres you can create databases on)
```

## Connecting the outside world

Until a channel is configured, RAX still logs every message as **simulated** in the message log, so you can test the flows before connecting anything.

- **WhatsApp:** create a Meta WhatsApp Business Cloud API app and set `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID`. Register the templates listed in Settings as **Utility** templates, using the same names (`rax_interview_reminder` and so on). Point the webhook to `https://<api>/webhooks/whatsapp` with your `WHATSAPP_VERIFY_TOKEN`; it updates delivery status and handles CONFIRM / RESCHEDULE / STOP replies.
- **SMS (India):** register your sender ID and templates on the DLT portal, create matching MSG91 flows, then set `MSG91_AUTH_KEY` and the `SMS_FLOWS` map.
- **Email:** any SMTP server (Google Workspace, Microsoft 365, SES). Set up SPF, DKIM and DMARC for your domain.
- **Google Drive import:** create a Google Cloud service account, download its JSON key, mount it into the API container and set `GOOGLE_SERVICE_ACCOUNT_FILE`. Share your contractor folders (Viewer) with the service account's email, then paste a folder link in **Imports & review**. **Sync changes** later picks up new and edited files.
- **AI (optional):** set `ANTHROPIC_API_KEY` to have resumes parsed by an LLM, cross-checked against the rule-based parser, and to rephrase JD-aligned resumes. A guardrail rejects any rewrite that introduces a skill not in the source resume. Without a key, the rule-based parser handles typical resumes well.

## Invoice templates

Invoices are produced from an Excel template, so they look exactly like the invoices you already send.

- **Master template:** `apps/api/templates/invoice-master.xlsx` (built from the Vermis invoice format) is used for every client unless overridden. Upload another .xlsx in **Settings → Invoice templates** and click **Make master** to replace it.
- **Per-client override:** edit a client and pick a template under *Invoice template*. That client's invoices use it; everyone else keeps the master.
- **Placeholders:** cells hold `{{invoice_number}}`, `{{client_name}}`, `{{place_of_supply}}`, `{{total_in_words}}` and so on. The line table's first row holds `{{line.contractor}}`, `{{line.doj}}`, `{{line.rate}}`, `{{line.qty}}`…; blank styled rows beneath are extra slots and rows are inserted when there are more lines (logo, payment box, form controls and totals move down with them). Formulas stay live. The full list is under **Placeholders** on the Settings card.
- **Downloads:** every invoice page has **Download Excel** and **PDF** (PDF is converted by LibreOffice, installed in the API Docker image).
- **Numbering:** Settings → *Invoice number format* (default `{prefix}/{fy_short}/{seq:3}` → `SD/26-27/038`) and *Next invoice number* to continue an existing series.
- **One invoice per contractor** by default (as in the template); switch to one per PO in Settings or per client.
- **Working days:** monthly invoices bill *days billed ÷ working days × monthly rate*. Edit a month's working days (client holidays) on the Timesheets page before invoicing.

## Candidate database: roles, duplicates, profiles

- **Browse by role** (`/roles`): every profile is placed under up to three of ~75 technical roles (Java Developer, Azure / AWS / GCP Data Engineer, AWS DevOps Engineer, AI Architect, GenAI Engineer, SAP FICO Technical / Functional Consultant, Oracle Fusion HCM, Salesforce Developer…), grouped by practice. Placement uses the current and past job titles plus hands-on skills (every skill group of a role must be present; years of use count). Add your own roles with **Add a role**; change a person's roles on their profile (manual choices are kept). With AI set up, **AI: place unplaced** classifies profiles the rules could not place, choosing only from the same list.
- **Duplicates** (`/duplicates`): a scan runs after every import (and on demand). Records are compared on email (Gmail dots and `+tags` ignored), phone (last 10 digits), LinkedIn, PAN, name (initials and spelling variants), employers with joining dates, education, skills and city; different PAN or LinkedIn counts against a match. Matches are grouped, so three copies merge in one step. With AI set up, look-alike pairs are checked by the model (same / different person) and "different" pairs are hidden. **Review & merge** shows a field-by-field plan (choose the keeper and any field), the combined job history (TCS and Tata Consultancy Services become one job; AI can do this grouping) and what moves; nothing is lost: extra emails and phones stay on the profile, skills keep the longest experience, documents, pipeline, assignments and messages move across. **Merge all safe** merges groups that share a hard identifier and a matching career.
- **LinkedIn-style profiles**: headline, About, experience grouped by company with durations, education, certifications, skills with years, roles, similar people and possible duplicates. The headline and About are generated from the imported resume (rules), can be written by AI (**Write with AI**, facts only) or edited by your team; edits are never overwritten.
- **Search results as profiles**: Sourcing & search shows LinkedIn-style result cards (headline, current role, roles, keyword hits with snippets, match score). Click a name or **View profile** for a slide-over profile; move through results with ← → (or Prev / Next), Esc to close. The same preview opens from Browse by role and the Contractor database. **Details** switches back to the field table.
- **Re-run deduplication** (Duplicates page): compares every profile already in the database again, optionally re-checking pairs marked "Not the same" and asking AI again.
- **Junk clean-up** (`/quality`): every profile is checked for being a real candidate. Job descriptions, resume templates, cover letters, company documents and unreadable scans are flagged by rules (name looks like a document title, JD wording, no contact, no jobs or skills, non-resume source file); with AI set up, the model reads the doubtful ones (or every profile) and decides. **Archive** hides junk from search, roles and duplicate checks (restorable); admins can delete archived records permanently. Checks run after every import.
- **LinkedIn profiles** (`/linkedin`): links are taken from the resumes at no cost: visible text, LinkedIn "Save to PDF" exports, and links hidden behind a clickable "LinkedIn" word in DOCX and PDF files (also scanned once for profiles imported earlier). After each import the page (and the import window) lists who has a link and who doesn't, per import or for the whole database. For people without one: paste the link, or **Look up** one person, selected people, or everyone not yet searched. Lookups run only when you ask, never for someone who already has a link, cost about US$0.01–0.02 each, and use Claude web search on linkedin.com (only links that appear in the results are accepted; LinkedIn pages are never opened or copied).
- **Role-folder archives**: folders named with a number and a role (`07 Azure Data Engineer - Acme/`) hold resumes repurposed for that client JD; their `Others/` sub-folder (also `Other`, `Original(s)`) holds the candidates' original resumes. RAX reads originals first; the **original builds the profile** (contact details, LinkedIn, real job titles, dates, experience) and a repurposed copy never overwrites it. A repurposed copy joins the candidate whose original is in the same role folder, matched on name (resume and file name), employers and joining dates rather than contact details it usually lacks. Agency contact blocks on repurposed copies are ignored. Skills that only appear on a repurposed copy are kept but marked and claim no experience. Each profile shows **Selected for** with every role folder and both files; people are tagged `selected-for:<role>`, and the role counts towards Browse by role. Archives imported earlier are re-linked once automatically.
- AI uses `ANTHROPIC_API_KEY` in `.env`. Without it everything works on rules.

## How the resume pipeline works

Each uploaded or imported file is processed in this order:

1. **Duplicate check:** exact duplicate files (by SHA-256) are skipped.
2. **Text extraction:** PDF, DOCX, DOC, TXT and Google Docs. Scans and images go to review, because OCR is not bundled.
3. **Classification:** resume, contract, offer letter, timesheet, invoice, ID proof, bank document, certificate or other.
4. **Field extraction:** contact details, location, employment timeline (title, employer, dates, work mode, employment type), total experience with overlapping jobs counted once, years and last-used date per skill, certifications, education and notice period.
5. **Matching:** the file is linked to an existing person by email, phone, PAN or LinkedIn URL. A name-only match goes to review as a possible duplicate, with a one-click merge.
6. **Tagging:** practice, seniority, work mode, availability, quality flags, and the client taken from folder names.
7. **Sensitive files:** ID and bank documents are encrypted on disk (AES-256-GCM), never sent to the AI, and hidden from recruiters.
8. **Consent:** every new person gets a consent and confirmation link (DPDP), with "Delete my data" available.

## Project layout

```
apps/api      Fastify API, worker, migrations, tests
  src/lib     parser, skills taxonomy, search, matching, resume generator, importer,
              messaging, interviews, HR (timesheets/chasers), accounting
  src/routes  core, crm, recruiting, delivery, public (magic links + webhooks)
apps/web      Next.js app (app router); components/ holds shared forms and panels
```

## Known limits of this version

- **Calendars:** interview invites go out as `.ics` email attachments. There is no direct Google or Microsoft calendar sync, and no free/busy lookup.
- **OCR:** scanned PDFs and images go to the review queue. Add Tesseract in `src/lib/extract.ts` to read them automatically.
- **E-invoicing:** invoices are GST tax invoices (Excel and PDF from your template). IRN/QR e-invoicing through the GST portal and GSTR exports are not built in.
- **Rules to confirm:** SAC code, TDS sections and rates, and the 168-hour month used for hourly↔monthly margin are settings or defaults. Confirm them with your CA.
- **File storage:** files are kept on local disk (a Docker volume). Swap `src/lib/storage.ts` for S3 or MinIO for multi-server setups.
- **Client and contractor access:** both use signed links for timesheets, approvals and consent. There are no full login portals for clients or contractors yet.
