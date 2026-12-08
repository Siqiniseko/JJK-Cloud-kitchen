-- JJKhozatech Cloud Kitchen — Food photos uploaded by each kitchen for its dishes
-- Run after 006_customer_preferences.sql (Supabase SQL editor or `supabase db push`). Safe to re-run.

-- 1. Each kitchen can attach its own photo to a dish on the brand menu.
ALTER TABLE public.kitchen_menu_items
  ADD COLUMN IF NOT EXISTS photo_path TEXT,
  ADD COLUMN IF NOT EXISTS photo_updated_at TIMESTAMPTZ;

-- 2. Private storage bucket. The server reads photos and sends them to browsers itself.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('menu-photos', 'menu-photos', FALSE, 3145728,
        ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
  SET public = FALSE,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;
