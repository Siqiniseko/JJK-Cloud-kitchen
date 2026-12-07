-- JJKhozatech Cloud Kitchen — Per-document review and the DECLINED partner status
-- Run after 004_six_roles.sql (Supabase SQL editor or `supabase db push`). Safe to re-run.

-- 1. Each uploaded document gets its own review decision.
ALTER TABLE public.kitchen_partner_documents
  ADD COLUMN IF NOT EXISTS review_status VARCHAR(10) NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS review_note VARCHAR(300),
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

ALTER TABLE public.kitchen_partner_documents
  DROP CONSTRAINT IF EXISTS kitchen_partner_documents_review_status_check;
ALTER TABLE public.kitchen_partner_documents
  ADD CONSTRAINT kitchen_partner_documents_review_status_check
  CHECK (review_status IN ('PENDING', 'ACCEPTED', 'DECLINED'));

-- 2. Allow the new DECLINED status on partners and their kitchens.
ALTER TABLE public.kitchen_partners DROP CONSTRAINT IF EXISTS kitchen_partners_status_check;
ALTER TABLE public.kitchen_partners ADD CONSTRAINT kitchen_partners_status_check CHECK (
  status IN ('APPLIED', 'UNDER_REVIEW', 'APPROVED', 'ACTIVE', 'SUSPENDED', 'CLOSED', 'DECLINED')
);

ALTER TABLE public.kitchens DROP CONSTRAINT IF EXISTS kitchens_status_check;
ALTER TABLE public.kitchens ADD CONSTRAINT kitchens_status_check CHECK (
  status IN ('APPLIED', 'UNDER_REVIEW', 'APPROVED', 'ACTIVE', 'SUSPENDED', 'CLOSED', 'DECLINED')
);
