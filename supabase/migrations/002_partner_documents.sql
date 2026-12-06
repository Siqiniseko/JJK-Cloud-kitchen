-- JJKhozatech Cloud Kitchen — Kitchen partner review & documents
-- Run after 001_day1_auth_schema.sql (Supabase SQL editor or `supabase db push`).

-- 1. Review notes captured by operations managers on partner decisions
ALTER TABLE public.kitchen_partners
  ADD COLUMN IF NOT EXISTS review_notes TEXT;

CREATE INDEX IF NOT EXISTS idx_kitchen_partners_status ON public.kitchen_partners (status);
CREATE INDEX IF NOT EXISTS idx_kitchen_partners_user_id ON public.kitchen_partners (user_id);

-- 2. Removing a user (e.g. rolling back a failed registration) removes their partner application too
ALTER TABLE public.kitchen_partners DROP CONSTRAINT IF EXISTS kitchen_partners_user_id_fkey;
ALTER TABLE public.kitchen_partners
  ADD CONSTRAINT kitchen_partners_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

-- 3. Compliance documents uploaded with a kitchen partner application.
--    Files live in the private `kitchen-documents` storage bucket; this table holds metadata only.
--    A stored document is NOT proof of validity — an operations manager must review it.
CREATE TABLE IF NOT EXISTS public.kitchen_partner_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id UUID NOT NULL REFERENCES public.kitchen_partners(id) ON DELETE CASCADE,
  document_type VARCHAR(40) NOT NULL CHECK (
    document_type IN (
      'owner_id', 'cipc_certificate', 'business_address', 'bank_proof',
      'coa_certificate', 'menu', 'kitchen_banner'
    )
  ),
  storage_path TEXT NOT NULL UNIQUE,
  original_file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(100) NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  file_size INTEGER NOT NULL CHECK (file_size > 0 AND file_size <= 10485760),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT unique_partner_document UNIQUE (partner_id, document_type)
);

CREATE INDEX IF NOT EXISTS idx_partner_documents_partner_id ON public.kitchen_partner_documents (partner_id);

ALTER TABLE public.kitchen_partner_documents ENABLE ROW LEVEL SECURITY;

-- 4. Private storage bucket (served to operations managers via short-lived signed URLs only)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('kitchen-documents', 'kitchen-documents', FALSE, 10485760,
        ARRAY['application/pdf', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE
  SET public = FALSE,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;
