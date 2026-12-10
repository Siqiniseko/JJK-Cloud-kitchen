# Database: Supabase (PostgreSQL) and DBeaver

The app keeps all its data in Supabase (PostgreSQL). The schema lives in `supabase/migrations/` (`001` to `009`);
apply new files in order. This page shows how to open the database in **DBeaver Community Edition** to browse
data and generate ERDs, and includes a current ERD.

## Keep credentials out of the repo

- Database passwords stay in DBeaver's own saved-password store on your computer (or a password manager), never in this repo.
- `.gitignore` already ignores DBeaver project files (`.dbeaver/`).
- The app itself does not use the database password: it uses `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` from `.env`
  (local) or GitHub Secrets (staging).
- `npm run check:secrets` (also run in CI) fails if a password or key is committed by mistake.

## 1. Get the connection details from Supabase

1. Supabase dashboard → your project → **Connect** (top bar).
2. Choose the **Session pooler** connection. It works on IPv4 networks; the "Direct connection" host is IPv6 only.
3. Note the **Host** (`aws-0-<region>.pooler.supabase.com`), **Port** (`5432`), **Database** (`postgres`)
   and **User** (`postgres.<project-ref>`).
4. The password is the database password set when the project was created. If nobody has it, reset it under
   **Project Settings → Database → Reset database password**. Resetting does not affect the app.

### Better: a read-only login for browsing

For day-to-day browsing and ERDs, use a login that cannot change data. Run this once in the Supabase **SQL Editor**,
choosing your own strong password in place of the placeholder (do not save the filled-in SQL anywhere):

```sql
create role dbeaver_readonly with login password '<choose-a-strong-password>';
grant usage on schema public to dbeaver_readonly;
grant select on all tables in schema public to dbeaver_readonly;
alter default privileges in schema public grant select on tables to dbeaver_readonly;

-- Row-level security is on for every table, so this login also needs a read policy per table.
do $
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('create policy dbeaver_read on public.%I for select to dbeaver_readonly using (true)', t);
  end loop;
end $;
```

When a later migration adds a table, run the `create policy` line for it too (the ERD works either way; only browsing rows needs it).

Then connect as `dbeaver_readonly.<project-ref>` through the Session pooler. Tables such as `users` still hold
password hashes and personal details, so share this login only with people who need it.

## 2. Connect in DBeaver

1. Install **DBeaver Community Edition** (https://dbeaver.io/download/).
2. **Database → New Database Connection → PostgreSQL → Next**.
3. **Main** tab: Host, Port `5432`, Database `postgres`, Username and Password from step 1.
   Tick **Save password** only on your own computer.
4. **SSL** tab: tick **Use SSL**, set **SSL mode** to `require`.
5. **Test Connection** (DBeaver may offer to download the PostgreSQL driver; accept), then **Finish**.
6. Optional: right-click the connection → **Edit Connection → General → Connection type: Production**.
   DBeaver then asks for confirmation before running changes and shows the connection in red.

## 3. Generate an ERD

1. In the **Database Navigator**: your connection → **postgres → Schemas → public**.
2. Right-click **public** → **View Diagram** (or select several tables → right-click → **View Diagram**).
3. Arrange it, then **File → Save As / Export** (PNG or SVG) to share it, or right-click the canvas → **Export diagram**.
4. To keep it with the project, save it as `docs/erd.png` and commit it (an image holds no credentials).

## 4. Current ERD

Generated from the live schema after migration 011. GitHub shows this diagram directly; DBeaver's diagram will match it.

```mermaid
erDiagram
    users ||--o| customers : "user_id"
    users ||--o{ feedback : "customer_user_id"
    orders ||--o{ feedback : "order_id"
    users ||--o{ fulfilments : "operator_user_id"
    orders ||--o| fulfilments : "order_id"
    kitchens ||--o{ kitchen_members : "kitchen_id"
    users ||--o{ kitchen_members : "user_id"
    kitchens ||--o{ kitchen_menu_items : "kitchen_id"
    menu_items ||--o{ kitchen_menu_items : "menu_item_id"
    kitchen_partners ||--o{ kitchen_partner_documents : "partner_id"
    users ||--o{ kitchen_partners : "user_id"
    kitchen_partners ||--o{ kitchens : "partner_id"
    menu_categories ||--o{ menu_items : "category_id"
    kitchens ||--o{ menu_items : "kitchen_id (own products)"
    menu_items ||--o{ order_items : "menu_item_id"
    orders ||--o{ order_items : "order_id"
    users ||--o{ order_status_history : "actor_user_id"
    orders ||--o{ order_status_history : "order_id"
    users ||--o{ orders : "customer_user_id"
    kitchens ||--o{ orders : "kitchen_id"
    orders ||--o| payments : "order_id"
    users ||--o{ quality_checks : "checked_by"
    orders ||--o{ quality_checks : "order_id"
    roles ||--o{ users : "role_id"
    users ||--o| verification_codes : "user_id"
    audit_logs {
        uuid id PK
        varchar actor_id
        varchar action
        varchar target_id
        text details
        timestamptz created_at
    }
    customers {
        uuid id PK
        uuid user_id FK
        varchar full_name
        varchar phone_number
        text default_address
        varchar service_area
        varchar preferred_method
        timestamptz created_at
        timestamptz updated_at
    }
    feedback {
        uuid id PK
        uuid order_id FK
        uuid customer_user_id FK
        int rating
        varchar comment
        bool is_complaint
        timestamptz created_at
    }
    fulfilments {
        uuid id PK
        uuid order_id FK
        varchar method
        uuid operator_user_id FK
        varchar status
        varchar handover_to
        varchar handover_notes
        timestamptz assigned_at
        timestamptz completed_at
        timestamptz created_at
        timestamptz updated_at
    }
    kitchen_members {
        uuid kitchen_id PK,FK
        uuid user_id PK,FK
        timestamptz created_at
    }
    kitchen_menu_items {
        uuid kitchen_id PK,FK
        uuid menu_item_id PK,FK
        bool is_available
        text photo_path
        timestamptz photo_updated_at
        timestamptz updated_at
    }
    kitchen_partner_documents {
        uuid id PK
        uuid partner_id FK
        text document_type
        text storage_path
        text original_file_name
        text mime_type
        bigint file_size
        varchar review_status
        varchar review_note
        timestamptz reviewed_at
        timestamptz created_at
    }
    kitchen_partners {
        uuid id PK
        uuid user_id FK
        varchar business_name
        varchar registration_number
        varchar contact_email
        varchar contact_phone
        varchar status
        text review_notes
        timestamptz created_at
        timestamptz updated_at
    }
    kitchens {
        uuid id PK
        uuid partner_id FK
        varchar name
        text location
        varchar service_area
        varchar operating_hours
        int capacity
        varchar status
        text banner_path
        timestamptz banner_updated_at
        float8 latitude
        float8 longitude
        varchar location_label
        numeric delivery_radius_km
        timestamptz created_at
        timestamptz updated_at
    }
    menu_categories {
        uuid id PK
        varchar name
        int sort_order
        bool is_active
        timestamptz created_at
        timestamptz updated_at
    }
    menu_items {
        uuid id PK
        uuid category_id FK
        varchar name
        varchar description
        int price_cents
        varchar allergens
        varchar recipe_ref
        bool is_published
        bool is_available
        uuid kitchen_id FK
        timestamptz archived_at
        timestamptz created_at
        timestamptz updated_at
    }
    order_items {
        uuid id PK
        uuid order_id FK
        uuid menu_item_id FK
        varchar item_name
        int quantity
        int unit_price_cents
        int line_total_cents
        varchar notes
        timestamptz created_at
    }
    order_status_history {
        uuid id PK
        uuid order_id FK
        varchar from_status
        varchar to_status
        uuid actor_user_id FK
        varchar actor_role
        varchar note
        timestamptz created_at
    }
    orders {
        uuid id PK
        varchar order_number
        uuid customer_user_id FK
        varchar customer_name
        varchar customer_phone
        uuid kitchen_id FK
        varchar status
        varchar fulfilment_method
        varchar service_area
        varchar delivery_address
        float8 delivery_latitude
        float8 delivery_longitude
        varchar notes
        int subtotal_cents
        int delivery_fee_cents
        int total_cents
        timestamptz accepted_at
        timestamptz completed_at
        timestamptz created_at
        timestamptz updated_at
    }
    password_reset_codes {
        varchar email PK
        varchar code_hash
        timestamptz expires_at
        int attempts
        timestamptz created_at
    }
    payments {
        uuid id PK
        uuid order_id FK
        varchar reference
        int amount_cents
        varchar method
        varchar status
        varchar failure_reason
        bool reconciled
        timestamptz created_at
        timestamptz updated_at
    }
    quality_checks {
        uuid id PK
        uuid order_id FK
        uuid checked_by FK
        bool order_accurate
        bool packaging_ok
        bool food_quality_ok
        bool passed
        varchar exception_notes
        varchar corrective_action
        timestamptz created_at
    }
    roles {
        int id PK
        varchar name
        text description
        timestamptz created_at
    }
    users {
        uuid id PK
        varchar full_name
        varchar email
        varchar phone_number
        varchar password_hash
        int role_id FK
        bool is_active
        int token_version
        timestamptz email_verified_at
        timestamptz phone_verified_at
        timestamptz created_at
        timestamptz updated_at
    }
    verification_codes {
        uuid user_id PK,FK
        varchar channel
        varchar code_hash
        timestamptz expires_at
        int attempts
        int sends
        timestamptz window_started_at
        timestamptz last_sent_at
        timestamptz created_at
    }
```

## Tables at a glance

| Area | Tables |
|------|--------|
| Accounts and roles | `users`, `roles`, `customers`, `verification_codes`, `password_reset_codes` |
| Kitchen partners | `kitchen_partners`, `kitchen_partner_documents`, `kitchens`, `kitchen_members` |
| Menu | `menu_categories`, `menu_items`, `kitchen_menu_items` |
| Orders | `orders`, `order_items`, `order_status_history`, `payments`, `fulfilments`, `quality_checks`, `feedback` |
| Traceability | `audit_logs` |

Every table has row-level security switched on with no policies, so only the server (service-role key) and logins
you grant (such as `dbeaver_readonly`) can read it.
