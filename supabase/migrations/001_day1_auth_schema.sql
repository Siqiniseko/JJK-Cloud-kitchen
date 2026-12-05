-- JJKhozatech Cloud Kitchen Management System — Day 1 Core Schema
-- Compatible with Supabase PostgreSQL SQL Editor and Flyway (V1__day1_auth_schema.sql)

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Roles (7 system roles)
CREATE TABLE IF NOT EXISTS public.roles (
  id SERIAL PRIMARY KEY,
  name VARCHAR(50) NOT NULL UNIQUE CHECK (
    name IN (
      'ADMIN',
      'CENTRAL_OPERATIONS_MANAGER',
      'KITCHEN_MANAGER',
      'KITCHEN_STAFF',
      'CUSTOMER',
      'FULFILMENT_OPERATOR',
      'VIEWER_AUDITOR'
    )
  ),
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.roles (name, description) VALUES
  ('ADMIN', 'System administrator with full governance, approvals, and user management access'),
  ('CENTRAL_OPERATIONS_MANAGER', 'Monitors all partner kitchens, orders, and operational exceptions'),
  ('KITCHEN_MANAGER', 'Manages partner kitchen profile, menu items, availability, and order acceptance'),
  ('KITCHEN_STAFF', 'Prepares accepted orders and completes quality checks'),
  ('CUSTOMER', 'Registers, browses approved kitchens, places and tracks orders'),
  ('FULFILMENT_OPERATOR', 'Handles collection and delivery assignments and customer handovers'),
  ('VIEWER_AUDITOR', 'Read-only access to dashboards, reports, and audit logs')
ON CONFLICT (name) DO NOTHING;

-- 2. Users (core authentication table with BCrypt password hashes)
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name VARCHAR(80) NOT NULL,
  email VARCHAR(254) NOT NULL UNIQUE,
  phone_number VARCHAR(25) NOT NULL,
  password_hash VARCHAR(100) NOT NULL,
  role_id INTEGER NOT NULL REFERENCES public.roles(id),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  token_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_email ON public.users (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_users_role_id ON public.users (role_id);

-- 3. Customers (1:1 profile linked to users)
CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  full_name VARCHAR(80) NOT NULL,
  phone_number VARCHAR(25) NOT NULL,
  default_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Kitchen Partners (business entities linked to a managing user)
CREATE TABLE IF NOT EXISTS public.kitchen_partners (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id),
  business_name VARCHAR(120) NOT NULL,
  registration_number VARCHAR(60),
  contact_email VARCHAR(254) NOT NULL,
  contact_phone VARCHAR(25) NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'APPLIED' CHECK (
    status IN ('APPLIED', 'UNDER_REVIEW', 'APPROVED', 'ACTIVE', 'SUSPENDED', 'CLOSED')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Kitchens (approved partner kitchens receiving orders)
CREATE TABLE IF NOT EXISTS public.kitchens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id UUID NOT NULL REFERENCES public.kitchen_partners(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  location TEXT NOT NULL,
  service_area VARCHAR(120) NOT NULL,
  operating_hours VARCHAR(120),
  capacity INTEGER NOT NULL DEFAULT 20 CHECK (capacity >= 1),
  status VARCHAR(30) NOT NULL DEFAULT 'APPLIED' CHECK (
    status IN ('APPLIED', 'UNDER_REVIEW', 'APPROVED', 'ACTIVE', 'SUSPENDED', 'CLOSED')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kitchens_partner_id ON public.kitchens (partner_id);
CREATE INDEX IF NOT EXISTS idx_kitchens_status ON public.kitchens (status);

-- 6. Password Reset Codes (HMAC-hashed 6-digit single-use codes with expiry & attempt limit)
CREATE TABLE IF NOT EXISTS public.password_reset_codes (
  email VARCHAR(254) PRIMARY KEY,
  code_hash VARCHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Audit Logs (authentication and operational event trail)
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id VARCHAR(128) NOT NULL,
  action VARCHAR(64) NOT NULL,
  target_id VARCHAR(254),
  details TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs (created_at DESC);

-- Enable Row Level Security on all tables (locks out direct browser anon access;
-- server-side backend accesses tables via service role or JDBC)
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kitchen_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kitchens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_reset_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
