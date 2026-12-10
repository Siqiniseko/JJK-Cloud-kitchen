# JJKhozatech Cloud Kitchen

A cloud kitchen ordering and management system: one food brand, many partner kitchens.
Customers order online, kitchens prepare and quality-check the food, drivers deliver it,
and operations managers oversee everything with a full audit trail.

Built with Node.js, Express and Supabase (PostgreSQL + Storage), with plain HTML, CSS and JavaScript pages.

## Quick start

```bash
npm install
npm run dev     # builds the sign-in bundle, then starts http://localhost:3000
```

Without Supabase settings the app uses an in-memory store (data is lost on restart) and creates demo data:
a menu, one kitchen ("Soweto Grill House", area *Soweto*) and one account per role.
The demo password is printed in the console. Set `DEMO_PASSWORD` to choose it, or `DEMO_SEED=false` to skip the demo data.

| Role | Demo account | Page |
|------|--------------|------|
| Customer | `customer@jjk.demo` | `/Customer.html`: order food, track orders, my details |
| Kitchen Manager | `kitchen@jjk.demo` | `/Kitchen.html`: order board, menu & food photos, kitchen settings, reports |
| Kitchen Staff | `staff@jjk.demo` | `/Staff.html`: my shift (cook, quality check, hand over), today's menu, done today, my kitchen |
| Fulfilment Operator (driver) | `driver@jjk.demo` | `/Driver.html`: claim deliveries, pick up, hand over deliveries and collections, done today |
| Central Operations Manager | `ops@jjk.demo` | `/Operations.html`: control room, orders, fulfilment (assign drivers), quality & complaints, partner applications, kitchens, menu, users, reports, audit log |
| Viewer / Auditor | `auditor@jjk.demo` | `/Auditor.html`: read-only overview, orders, quality & complaints, reports, menu, audit log |

Other pages: sign in at `/`, sign up (customer or kitchen partner) at `/signup.html`,
and the admin panel at `/admin.html` (partner applications, document review, customers).

## How it works

- **Ordering:** a customer picks their area, orders, and pays (sandbox payment, no card details).
  The order goes to the least busy kitchen that is active, open, under capacity and has every item available.
- **Order steps:** Placed → Paid → Accepted → Preparing → Quality checked → Ready for collection / Out for delivery → Completed.
  Orders can also be rejected, cancelled or refunded. The server checks every step and who is allowed to make it.
- **Kitchen partners:** a partner signs up with 7 documents and follows their application on *My application* (`/Kitchen.html`).
  Operations reviews it (Applied → Under review → Approved → Active). On approval the partner becomes a Kitchen Manager.
- **Kitchen staff logins:** the kitchen manager creates them on *Kitchen → Staff → Create staff login* (name, email, phone,
  starting password). The login works straight away and is linked to that kitchen; staff change the password on *My kitchen*.
- **Food photos:** kitchen managers add a photo for each dish on *Menu & photos* (JPG, PNG or WebP, up to 3 MB).
  Customers see the photos on the menu. Photos are kept in a private Supabase Storage bucket and served by the app.
- **Customers** can edit their name, email, phone and password, and save their usual area, address and collect/delivery choice.

## Environment variables

Copy `.env.example` to `.env`.

| Variable | Purpose |
|----------|---------|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase connection. Leave empty to use the in-memory store. |
| `JWT_SECRET` | At least 32 characters. If unset, a random one is used and sign-ins reset on restart. |
| `OPS_EMAIL`, `OPS_PASSWORD`, `OPS_NAME`, `OPS_PHONE` | First operations manager, created on startup. Needed with Supabase so someone can approve kitchens. |
| `PORT` | Defaults to 3000. |

## Database (Supabase)

Run the files in `supabase/migrations/` in order (`001` to `008`) in the Supabase SQL editor, or with `supabase db push`.
Every table has row-level security on with no policies, so only the server (using the service-role key) can read or write.
Money is stored in cents (ZAR).

## Project layout

```
index.html, signup.html, script.js      Sign in and sign up
Customer.html, customer.js, customer.css  Customer pages
Kitchen.html, kitchen.js, kitchen.css     Kitchen manager page: order board, menu & photos, partner application
Staff.html, staff.js, staff.css           Kitchen staff page: order tickets, quality checks, handovers
Operations.html, ops.js, ops.css         Central operations page
Driver.html, driver.js, driver.css        Fulfilment operator page
Auditor.html, auditor.js, auditor.css     Viewer / auditor page (read-only)
app.js, app.css, ui.css                 Shared screens and helpers used by every page (app.html only redirects)
admin.html, admin.js, admin.css         Admin panel
server.js                               Express server, sign-in, accounts
src/routes/        API routes (app.js for /api, management.js for /api/management)
src/services/      Ordering logic and permissions
src/domain/        Order and role rules
src/db/            Supabase or in-memory storage, food photos, demo data
supabase/migrations/  Database schema
tests/             Automated tests
```

## Tests

```bash
npm test       # order rules, permissions, management API and full order journeys
npm run lint
```

## Docker

```bash
docker build -t jjk-cloud-kitchen .
docker run -p 3000:3000 --env-file .env jjk-cloud-kitchen
```

## Known limitations

- Payments are simulated. There is no real payment provider.
- No email or SMS notifications. Screens refresh every 15 seconds.
- Stock and ingredient tracking is not built yet.
