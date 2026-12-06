# JJKhozatech Cloud Kitchen

Cloud Kitchen Management System MVP: customer and kitchen-partner sign-up and login, plus an
**administrator dashboard** for managing users, roles, kitchen-partner approvals and the audit trail.

## Quick start

```bash
npm install
npm run dev            # builds dist/auth.bundle.js, then starts http://localhost:3000
```

With no Supabase variables set, the server runs on an **in-memory store** (data resets on restart) and
prints a one-off demo admin login to the console. Set `ADMIN_EMAIL` / `ADMIN_PASSWORD` to choose your own.

| Page | URL |
|------|-----|
| Log in | `/` |
| Sign up (customer or kitchen partner) | `/signup.html` |
| Admin dashboard (ADMIN role only) | `/dashboard/admin` |

Admins who log in on `/` are taken to the admin dashboard automatically.

## Environment variables (`.env`, see `.env.example`)

| Variable | Purpose |
|----------|---------|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase PostgreSQL + Storage. Leave empty for the in-memory store. |
| `JWT_SECRET` | 32+ characters. If unset, a random secret is used and sessions reset on restart. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`, `ADMIN_PHONE` | First administrator. Created on startup, or the existing account is promoted to ADMIN. |
| `PORT` | Defaults to 3000. |

## Database (Supabase)

Run the migrations in order in the Supabase SQL editor (or `supabase db push`):

1. `supabase/migrations/001_day1_auth_schema.sql`: roles, users, customers, kitchen partners, kitchens, reset codes, audit log
2. `supabase/migrations/002_admin_and_partner_documents.sql`: partner documents table, private `kitchen-documents` storage bucket, review notes

## Admin module

The UI is `admin.html`, `admin.js` and `admin.css`. The API is `src/routes/admin.js`, mounted at `/api/admin`. The business rules are in `src/admin/rules.js`.

| Method | Endpoint | Who |
|--------|----------|-----|
| GET | `/api/admin/overview` | ADMIN |
| GET | `/api/admin/roles` | ADMIN |
| GET/POST | `/api/admin/users` (`?search=&role=&status=`) | ADMIN |
| PATCH | `/api/admin/users/:id/role` `{ role }` | ADMIN |
| PATCH | `/api/admin/users/:id/status` `{ active }` | ADMIN |
| GET | `/api/admin/partners` (`?search=&status=`) | ADMIN |
| GET | `/api/admin/partners/:id` | ADMIN |
| PATCH | `/api/admin/partners/:id/status` `{ status, notes }` | ADMIN |
| GET | `/api/admin/partners/:id/documents/:docId` | ADMIN |
| GET | `/api/admin/audit-logs` (`?action=&limit=`) | ADMIN, VIEWER_AUDITOR |

Business rules enforced on the server:
- **Kitchen lifecycle:** `APPLIED → UNDER_REVIEW → APPROVED → ACTIVE ⇄ SUSPENDED`, and any non-closed status can go to `CLOSED`. Invalid jumps return `409`. Rejecting an application requires a reason.
- On approval, the applicant's account is promoted from `CUSTOMER` to `KITCHEN_MANAGER`.
- Changing a user's role or deactivating them bumps their `token_version`, which signs them out everywhere at once.
- An admin cannot demote or deactivate themselves, and the last active admin cannot be removed.
- Every admin action is written to the audit log.
- Partner documents are served to admins only (in-memory mode streams the file; Supabase mode uses a 60-second signed URL).

## Tests

```bash
npm test     # node:test: admin rules + end-to-end admin API against the in-memory store
npm run lint
```

## Docker

```bash
docker build -t jjk-cloud-kitchen .
docker run -p 3000:3000 --env-file .env jjk-cloud-kitchen
```

## Branching

- `main`: stable, demo-ready code.
- Feature branches (for example the admin module branch) are merged into `main` via pull request after `npm test` passes.
