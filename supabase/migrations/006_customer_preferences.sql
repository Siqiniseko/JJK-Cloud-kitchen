-- JJKhozatech Cloud Kitchen — Saved collection/delivery preference for customers
-- Run after 005_document_review.sql (Supabase SQL editor or `supabase db push`). Safe to re-run.

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS preferred_method VARCHAR(20);

ALTER TABLE public.customers
  DROP CONSTRAINT IF EXISTS customers_preferred_method_check;
ALTER TABLE public.customers
  ADD CONSTRAINT customers_preferred_method_check
  CHECK (preferred_method IS NULL OR preferred_method IN ('COLLECTION', 'DELIVERY'));
