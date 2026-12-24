# ATS  Registration & Administration App

A full-featured membership registration, grading, and administrative management platform built with Next.js, Supabase, Cloudflare R2, and Cloudflare Turnstile.

Replaces paper and Microsoft Form workflows with an end-to-end automated system:
- **Batch Management**: Admins create batches (Membership, MIT, Proclaimers) and receive unique, branded registration links.
- **Public Registration**: Students register online with client-side image compression, Turnstile bot protection, and atomic profile creation.
- **Unique Student ID Generation**: Generates sequential, collision-free identifiers (e.g., `ATS-2026-0001`) via Postgres RPC.
- **Academic Grading & Transcripts**: Track attendance, assignments, assessments, exams, and completion status across programmes.
- **Data Export & Import**: Export batch records to Excel (`.xlsx`) with secure RFC 5987 headers; bulk import student and grade data with schema validation.
- **Edge Security & Audit Trail**: Edge middleware guards `/admin/*` routes; every administrative edit and deletion is tracked in `audit_logs`.

---

## 1. Environment Variables Reference

Create a `.env.local` file in the root directory:

| Variable | Required | Scope | Description |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | **Yes** | Client/Server | Supabase Project URL (e.g. `https://xyz.supabase.co`) |
| `SUPABASE_URL` | Optional | Server-only | Optional server-side Supabase URL override |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | **Yes** | Client/Server | Supabase anonymous public API key |
| `SUPABASE_SERVICE_ROLE_KEY` | **Yes** | Server-only | Supabase service-role secret key for administrative operations |
| `R2_ENDPOINT` | **Yes** | Server-only | Cloudflare R2 S3 API endpoint URL |
| `R2_ACCESS_KEY_ID` | **Yes** | Server-only | Cloudflare R2 API Access Key ID |
| `R2_SECRET_ACCESS_KEY` | **Yes** | Server-only | Cloudflare R2 API Secret Access Key |
| `R2_BUCKET_NAME` | **Yes** | Server-only | Cloudflare R2 bucket name for storing student photos |
| `NEXT_PUBLIC_R2_PUBLIC_URL` | **Yes** | Client/Server | Public CDN URL for student photos (e.g. `https://pub-xyz.r2.dev`) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`| **Yes** | Client/Server | Cloudflare Turnstile widget site key |
| `TURNSTILE_SECRET_KEY` | **Yes** | Server-only | Cloudflare Turnstile secret key for server-side verification |
| `NEXT_PUBLIC_ENABLE_TURNSTILE_LOCAL` | Optional | Client/Server | Set to `true` to force Turnstile captcha evaluation in local dev |
| `NEXT_PUBLIC_BASE_URL` | Optional | Client/Server | Public application URL (e.g. `https://membership.atscentre.org`) |

---

## 2. Database Setup & Migrations

All SQL migrations are idempotent and can be executed via the **Supabase SQL Editor**:

1. **`schema.sql`**
   - Core tables: `batches`, `students`, `registrations`, `membership_grades`, `mit_grades`, `proclaimers_grades`, `student_next_of_kin`, `student_spiritual_profile`.
   - Initial RLS policies and table indices.

2. **`supabase/student_id_sequence.sql`**
   - Atomic student sequence counter table (`batch_student_sequences`).
   - `generate_student_id(p_batch_id uuid)` Postgres function to eliminate signup race conditions.

3. **`supabase/create_student_full.sql`**
   - Atomic transactional student registration RPC function (`create_student_full`).
   - Ensures student biodata, next-of-kin, spiritual profile, and initial stage registration succeed or fail together.

4. **`supabase/audit_log_and_soft_delete.sql`**
   - Creates the `audit_logs` table and RLS policies.
   - Adds `deleted_at` soft-delete timestamp columns to `students` and `batches` with indexing.

5. **`supabase/dynamic_rbac.sql`**
   - Creates custom ATS roles, module/action permissions, user role assignments, individual allow/deny overrides, account activation status, and department assignment tables.
   - Seeds a generic `Full Access` compatibility role for existing `app_metadata.role = admin` accounts. No staff positions are hardcoded.
   - Restricts direct access to these tables to the service role; API routes enforce access decisions server-side.

---

### Scheduled jobs (GitHub Actions)

| Workflow | Schedule (UTC) | Purpose |
|---|---|---|
| `.github/workflows/supabase-keepalive.yml` | Every 3 days, 06:00 | Sends a small REST request to the database so a free-tier Supabase project is never paused for inactivity |
| `.github/workflows/db-backup.yml` | Sundays 03:00 | Runs `scripts/backup.mjs`, exporting every table to gzipped JSON and saving it as a workflow artifact for 90 days |

**Setup:** in the GitHub repo go to *Settings → Secrets and variables → Actions* and add `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Then run each workflow once from the *Actions* tab (*Run workflow*) to confirm it passes. Download backups from a run's *Artifacts* section.

Notes:
- Backups contain student personal data. Keep this repository **private**.
- Backups are row exports only (no schema, no Supabase auth users). Keep `schema.sql` and `supabase/*.sql` safe separately.
- To restore, gunzip a backup and insert each table's rows back, parents first (`batches`, `students`, `registrations`, then the rest).
- Run a backup locally with `SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/backup.mjs` (needs Node 22, or Node 20 with `--experimental-websocket`). Output goes to the git-ignored `backups/` folder.
- GitHub pauses scheduled workflows on public repos after 60 days without repository activity; re-enable them from the Actions tab if that happens.

---

## 3. Local Development & Scripts

### Prerequisites
- Node.js 18+ (tested on Node.js 20 LTS)
- npm

### Installation & Execution

```bash
# Install dependencies
npm install

# Start local Next.js dev server on localhost:3000
npm run dev

# Run automated unit & regression tests
npm test

# Build production bundle
npm run build

# Start production server
npm start
```

---

## 4. Security Architecture & Controls

- **Edge Middleware (`middleware.js`)**: Evaluates incoming requests to `/admin/*` at the edge; unauthenticated sessions are immediately redirected to `/admin/login?next=...` before any admin assets are served.
- **Role Enforcement**: Legacy platform roles are read only from trusted `app_metadata` (never user-editable `user_metadata`). Dynamic roles and module/action permissions are stored in `ats_roles`, `ats_permissions`, and their assignment tables. `requireAdmin` validates account status and evaluates the permission required by each API route; the Super Admin bypasses module restrictions. Individual deny overrides take precedence over role grants.
- **Atomic Multi-Step Writes**: Registration operations use transactional Postgres functions to prevent partial failure orphans.
- **Server-Side Validation**: All incoming biodata is strictly validated via `lib/validators.js` (email RFC format, E.164 phone formats, and maximum field length constraints).
- **PostgREST Injection Protection**: User search queries are sanitized before being interpolated into PostgREST `.or()` filters.
- **RFC 5987 Export Headers**: Student roster downloads encode filenames with `filename*=UTF-8''...` to eliminate header injection attacks.
- **Restricted Image Proxy**: Next.js image optimization is restricted to configured R2 hostnames, preventing SSRF attacks.
- **Audit Logging (`lib/auditLog.js`)**: Admin mutations (`STUDENT_UPDATE`, `STUDENT_DELETE`, `BATCH_DELETE`, `GRADE_UPDATE`) record non-blocking audit entries capturing the actor, entity, timestamp, and metadata.
- **Soft Deletion**: Records support soft-deletion (`deleted_at`), with graceful fallback to cascade cleanup.

---

## 5. Production Deployment (Vercel)

1. Connect the Git repository to **Vercel**.
2. Configure the environment variables from the table above in **Project Settings → Environment Variables**.
3. Set `NEXT_PUBLIC_BASE_URL` to your production domain.
4. Apply `supabase/dynamic_rbac.sql` in the Supabase SQL Editor before deploying the RBAC code.
5. Verify the existing Super Admin has `app_metadata.role = superadmin` in Supabase Auth. Never assign this through user-editable metadata.
6. Deploy the reviewed RBAC branch or merge it into `main` after testing.


## Duplicate review, bulk grading, and preserved retakes

Apply supabase/retake_history_and_bulk_grading.sql in the Supabase SQL editor **before deploying the new programme-registration routes**. The migration adds a private archive, an atomic programme-registration function, and an atomic bulk-grade function. It does not rewrite current registrations or existing grades. Database execution still needs to be verified in your Supabase project.

- **Duplicate review:** Add student warns on normalized email, phone, and incoming student-ID matches, including trashed records. Admins may explicitly confirm a separate person for shared contact details; records are never merged. Public registration shows a generic warning without disclosing matching student details. Imported existing students require a stable ATS ID or card number; ambiguous contact/name matches are skipped with warnings.
- **Bulk grading:** Open a batch and choose Enter class grades. Select programme/class, edit cells, review the before/after list, then Confirm and save. Only edited cells change. Scores are whole non-negative integers; final grades are limited to 0–100. Other component maxima are not invented. Blank edited cells clear values. Up to 250 students save in one transaction; stale grades/attempts abort the whole save.
- **Retakes:** A batch move archives the previous programme, batch name/code, dates, department, and complete grade record. The new attempt starts with blank grades. Repeated submissions into the same batch cannot reset grades. Student profiles show current and archived attempts. Retakes pause if the archive trigger is unavailable.
- Previously overwritten attempts cannot be recovered by this migration. Restore those only from a verified older backup if one exists.

After migration, verify a test student's failed Membership attempt, retake it into a test batch, confirm the archived grades and blank new attempt, and confirm a repeat submission is rejected. For bulk grading, check a successful save, an invalid-score rejection, and a conflicting edit; failed saves should leave all other edited students unchanged.
