# JJKhozatech Cloud Kitchen

Cloud Kitchen Management System MVP: one brand, many partner kitchens, one digital workflow.
A customer order can be traced from menu selection through kitchen acceptance, preparation,
quality check and collection/delivery handover, with role-based access and a full audit trail.

## Quick start

```bash
npm install
npm run dev            # builds dist/auth.bundle.js, then starts http://localhost:3000
```

With no Supabase variables set, the server runs on an **in-memory store** (data resets on restart) and
seeds a demo menu, one active kitchen ("Soweto Grill House", area *Soweto*) and one account per role.
The console prints the demo password (set `DEMO_PASSWORD` to fix it, `DEMO_SEED=false` to skip):

| Role | Demo login | Lands on |
|------|-----------|----------|
| Central Operations Manager | `ops@jjk.demo` | `/app`: dashboard, orders, partner applications, kitchens, menu, users & roles, reports, feedback, audit log |
| Kitchen Manager / Partner | `kitchen@jjk.demo` | `/app`: order board, kitchen settings, reports |
| Kitchen Staff | `staff@jjk.demo` | `/app`: order board |
| Fulfilment Operator | `driver@jjk.demo` | `/app`: deliveries and handovers |
| Viewer / Auditor | `auditor@jjk.demo` | `/app`: read-only dashboard, orders, reports, audit log |
| Customer | `customer@jjk.demo` | `/app`: order food, track orders, my details |

| Page | URL |
|------|-----|
| Log in | `/` |
| Sign up (customer or kitchen partner) | `/signup.html` |
| Role workspace | `/app` |

### Demo script (about 3 minutes)
1. **Customer:** pick *Soweto*, add items, choose Delivery, place the order and pay (sandbox).
2. **Kitchen manager:** accept the order on the board.
3. **Kitchen staff:** start preparing, then record the quality check.
4. **Fulfilment operator:** claim the delivery, mark it out for delivery, record the handover.
5. **Customer:** see the full timeline under *My orders* and leave a rating.
6. **Operations:** check the dashboard, reports (with CSV export) and the order's audit trail.

## Environment variables (`.env`, see `.env.example`)

| Variable | Purpose |
|----------|---------|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase PostgreSQL + Storage. Leave empty for the in-memory store. |
| `JWT_SECRET` | 32+ characters. If unset, a random secret is used and sessions reset on restart. |
| `OPS_EMAIL`, `OPS_PASSWORD`, `OPS_NAME`, `OPS_PHONE` | First Central Operations Manager. Created on startup, or the existing account is promoted. Needed with Supabase, so someone can approve kitchen partners and give staff their roles. |
| `PORT` | Defaults to 3000. |

## Database (Supabase)

Run the migrations in order in the Supabase SQL editor (or `supabase db push`):

1. `supabase/migrations/001_day1_auth_schema.sql`: roles, users, customers, kitchen partners, kitchens, reset codes, audit log
2. `supabase/migrations/002_partner_documents.sql`: partner documents table, private `kitchen-documents` storage bucket, review notes
3. `supabase/migrations/003_menu_orders_fulfilment.sql`: menu categories and items, per-kitchen availability, kitchen staff, orders, order items, payments, fulfilments, quality checks, status history, feedback, and a starter brand menu

4. `supabase/migrations/004_six_roles.sql`: moves the app to six roles. Accounts on the retired seventh role become Central Operations Managers.

001–003 are already applied to the linked Supabase project; **004 is not yet applied**. Until it runs, the one account
there on the retired role has no workspace. Every table has RLS enabled with no policies,
so only the server (using the service-role key) can read or write. Money is stored in integer cents (ZAR).

After switching to Supabase there are no demo accounts. To get a kitchen live: an applicant signs up as a
kitchen partner; an operations manager (set `OPS_EMAIL`/`OPS_PASSWORD`) moves them through *Under review → Approved → Active*
under *Partner applications* (the applicant becomes Kitchen Manager); the operations manager creates Kitchen Staff /
Fulfilment / Auditor users in *Users & roles*; the kitchen manager
adds staff by email on their *Kitchen* page.

## Architecture

```
Browser (index/signup, app.html + app.js + ui.css)
   │  JSON over HTTPS, HttpOnly JWT cookie, X-Requested-With CSRF check
Express (server.js)
   ├─ /api/auth/*   login, register, reset, session
   ├─ /api/management/*  src/routes/management.js → src/domain/roles.js
   └─ /api/*        src/routes/app.js     → src/services/ordering.js → src/domain/orders.js (pure rules)
                                             └─ src/db/store.js (Supabase or in-memory)
Supabase PostgreSQL + Storage (service role, server-side only)
```

### Order lifecycle (enforced on the server)

```
PLACED → PAYMENT_CONFIRMED → ACCEPTED → PREPARING → QUALITY_CHECKED → READY_FOR_COLLECTION ─┐
   │            │               │           │                  └→ OUT_FOR_DELIVERY ──────────┴→ COMPLETED
   ├→ PAYMENT_FAILED (retry)    ├→ REJECTED (→ reassigned or refunded)
   └→ CANCELLED                 └→ REFUND_PENDING → REFUNDED
```

| Step | Who |
|------|-----|
| Pay (sandbox) / cancel before payment / cancel after payment (refund) | Customer |
| Accept or reject (reject needs a reason) | Kitchen Manager |
| Start preparing, quality check, ready for collection | Kitchen Manager or Staff |
| Claim delivery, out for delivery, delivery handover | Fulfilment Operator (the one who claimed it) |
| Collection handover | Kitchen or Fulfilment |
| Reassign kitchen, assign driver, refunds | Operations Manager |
| Read everything | Viewer / Auditor (no changes) |

Business rules: completion requires a recorded handover recipient. A quality check that fails keeps the order in
*Preparing* and records the problem and the corrective action. Status updates use optimistic locking, so
two people cannot move the same order at once. Every change is written to `order_status_history` and the audit log.

**Kitchen eligibility and allocation:** a kitchen gets a live order only if it is `ACTIVE`, serves the
customer's area, is within its operating hours (South African time), is below its capacity of active orders, and
has every ordered item available. Among the eligible kitchens, the order goes to the least-loaded one. Operations can reassign it
to another eligible kitchen before preparation starts.

**Privacy:** no card data is collected (the payment step is a sandbox). Kitchens see only the customer's first name, never
their phone number or address. A driver sees the address only after claiming the delivery.

## Core API (`/api`)

| Method | Endpoint | Who |
|--------|----------|-----|
| GET | `/catalog/areas`, `/catalog/menu?area=` | Public |
| GET | `/menu` | Staff roles |
| POST/PATCH | `/menu/categories[/:id]`, `/menu/items[/:id]` | Ops |
| GET | `/orders?status=&search=&kitchenId=&sort=` | Scoped by role |
| POST | `/orders` `{ serviceArea, fulfilmentMethod, deliveryAddress?, notes?, items:[{menuItemId, quantity, notes?}] }` | Customer |
| GET | `/orders/:id` | Scoped by role |
| POST | `/orders/:id/payment` `{ simulateFailure? }` | Order's customer |
| POST | `/orders/:id/status` `{ status, note?, handoverTo? }` | Per the lifecycle table |
| POST | `/orders/:id/quality-checks` `{ orderAccurate, packagingOk, foodQualityOk, exceptionNotes?, correctiveAction? }` | Kitchen, Ops |
| POST | `/orders/:id/assignment` `{ operatorUserId? }` | Fulfilment (claim), Ops (assign) |
| GET/POST | `/orders/:id/eligible-kitchens`, `/orders/:id/reassign` `{ kitchenId, reason }` | Ops |
| POST | `/orders/:id/feedback` `{ rating, comment?, isComplaint? }` | Order's customer |
| GET/PATCH | `/kitchens/mine`, `/kitchens/:id` `{ operatingHours, capacity }` | Kitchen (own), Ops |
| PUT | `/kitchens/:id/menu/:itemId` `{ available }` | Kitchen Manager, Ops |
| POST/DELETE | `/kitchens/:id/staff[/:userId]` | Kitchen Manager, Ops |
| GET/PUT | `/me/profile` | Customer |
| GET | `/dashboard`, `/reports?from=&to=`, `/feedback`, `/operators` | Role-dependent |

## Management (users, roles, kitchen partners, audit)

Central Operations Managers run this from the operations workspace (`/app` → *Partner applications*,
*Users & roles*, *Audit log*). The API is `src/routes/management.js`, mounted at `/api/management`, with the rules in
`src/domain/roles.js`.

| Method | Endpoint | Who |
|--------|----------|-----|
| GET | `/api/management/roles` | Ops |
| GET/POST | `/api/management/users` (`?search=&role=&status=`) | Ops |
| PATCH | `/api/management/users/:id/role` `{ role }` | Ops |
| PATCH | `/api/management/users/:id/status` `{ active }` | Ops |
| GET | `/api/management/partners` (`?search=&status=`) | Ops |
| GET | `/api/management/partners/:id` | Ops |
| PATCH | `/api/management/partners/:id/status` `{ status, notes }` | Ops |
| GET | `/api/management/partners/:id/documents/:docId` | Ops |
| GET | `/api/management/audit-logs` (`?action=&limit=`) | Ops, Viewer / Auditor |

Business rules enforced on the server:
- **Kitchen lifecycle:** `APPLIED → UNDER_REVIEW → APPROVED → ACTIVE ⇄ SUSPENDED`, and any status can move to `CLOSED`. Invalid jumps return `409`. Rejecting an application requires a reason.
- On approval, the applicant's account is promoted from `CUSTOMER` to `KITCHEN_MANAGER`.
- Changing a user's role or deactivating them signs them out everywhere at once.
- Nobody can change their own role or deactivate themselves. The last active operations manager cannot be removed.
- Every management action is written to the audit log.
- Partner documents can be opened by operations managers only (60-second signed URLs on Supabase).

## Tests

```bash
npm test     # node:test: pricing, validation, eligibility, permissions, transitions, management API,
             # and full delivery / collection / rejection-refund journeys against the in-memory store
npm run lint
```

## Docker

```bash
docker build -t jjk-cloud-kitchen .
docker run -p 3000:3000 --env-file .env jjk-cloud-kitchen
```

## Known limitations

- Payments are simulated (sandbox). There is no real payment provider and no settlement or partner payouts.
- Creating an order runs several separate database writes, not one transaction. If a later write fails, the order is deleted again.
- Reports are calculated in the app server, which is fine at MVP scale. Use SQL views for large volumes.
- Inventory and ingredient stock (InventoryItem, recommended in the brief) is not implemented yet.
- No email or SMS notifications. The kitchen board refreshes every 15 s and shows a "new order" alert.
- The JWT revocation list is held in memory, so logout revocation resets when the server restarts (tokens still expire).

## Branching

- `main`: stable, demo-ready code.
- Feature branches are merged into `main` via pull request after `npm test` passes.
