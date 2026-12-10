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
- **Account verification:** every self-registered account (customers and kitchen partners) gets a 6-digit code by email
  and cannot sign in until it is entered (SMS switches on once the Twilio settings below are added). Codes expire after 10 minutes, allow 5 tries, and can be re-sent once a minute
  (5 per hour). Accounts made by operations or a kitchen manager are verified already. Changing your email or phone means
  verifying it again. Without an email/SMS service, test servers show the code on screen; production refuses to send.
- **Customers** can edit their name, email, phone and password, and save their usual area, address and collect/delivery choice.

## Environment variables

Copy `.env.example` to `.env`.

| Variable | Purpose |
|----------|---------|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase connection. Leave empty to use the in-memory store. |
| `JWT_SECRET` | At least 32 characters. If unset, a random one is used and sign-ins reset on restart. |
| `OPS_EMAIL`, `OPS_PASSWORD`, `OPS_NAME`, `OPS_PHONE` | First operations manager, created on startup. Needed with Supabase so someone can approve kitchens. |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `MAIL_FROM_NAME` | Sends codes from a Gmail address (about 500 a day). The password is a Google *app password*, not the normal Gmail password. `MAIL_FROM_NAME` defaults to JJKhozatech. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Any other mail server (used when Gmail and Resend are not set). |
| `RESEND_API_KEY`, `MAIL_FROM` | Sends verification and password-reset codes by email (Resend). `MAIL_FROM` e.g. `JJKhozatech <no-reply@yourdomain.co.za>`. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` | Sends verification codes by SMS (Twilio). |
| `SMS_DEFAULT_COUNTRY_CODE` | Country code for local numbers like 082…; defaults to 27 (South Africa). |
| `ALLOW_CODE_PREVIEW` | `true` shows codes on screen in production when no email/SMS service is set up. Demos only. |
| `ALLOW_IN_MEMORY` | In production (`NODE_ENV=production`) the server refuses to start without Supabase settings and a 32+ character `JWT_SECRET`. `true` allows it anyway, for container smoke tests only. |
| `GEOCODER` / `GEOCODER_URL` / `GEOCODER_COUNTRY` | Address lookups for kitchen and delivery addresses use OpenStreetMap (free, 1 lookup per second, cached). `GEOCODER=off` switches them off; `GEOCODER_URL` points at another Nominatim server; country defaults to `za`. |
| `FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_APP_ID`, … | Google/Apple sign-in. Served to the browser from `/firebase-config.js`; without them those buttons are switched off. |
| `SITE_ADDRESS`, `HTTP_PORT`, `HTTPS_PORT` | Caddy (Podman): the domain to serve over HTTPS, and the host ports. |
| `PORT` | Defaults to 3000. |

## Database (Supabase)

Run the files in `supabase/migrations/` in order (`001` to `011`) in the Supabase SQL editor, or with `supabase db push`.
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
deploy/            Podman compose file and Caddyfile (HTTPS)
.github/workflows/ CI (pull requests) and staging deploy
scripts/           check-secrets.js (credential scan)
docs/              Deployment and database (DBeaver, ERD) guides
```

## Tests

```bash
npm test       # order rules, permissions, management API and full order journeys
npm run lint
```

## Containers, HTTPS and CI/CD

The app runs in Podman behind Caddy (automatic HTTPS). GitHub Actions checks every pull request into `develop`
and deploys `develop` to staging through a self-hosted runner. Settings come from `.env` locally and from GitHub
Secrets on staging; `npm run check:secrets` fails the build if a credential is committed.

```bash
cp .env.example .env   # fill in
podman compose -f deploy/compose.yaml --env-file .env up -d --build
```

- Full guide (runner, secrets, branch flow, rollback): [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)
- Database in DBeaver and the ERD: [docs/DATABASE.md](docs/DATABASE.md)

## Known limitations

- Payments are simulated. There is no real payment provider.
- Email and SMS are only used for sign-in codes (verification and password reset), not order updates. Screens refresh every 15 seconds.
- Stock and ingredient tracking is not built yet.
