-- JJKhozatech Cloud Kitchen — Kitchens near the customer
-- Run after 010_kitchen_products.sql (Supabase SQL editor or `supabase db push`). Safe to re-run.
--
-- Each kitchen gets a map position and how far it delivers, so customers can find the kitchens near
-- them and delivery is only offered inside that distance. A delivery order keeps the position the
-- customer shared, so the driver can open it in a map app.

ALTER TABLE public.kitchens
  ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS location_label VARCHAR(200),
  ADD COLUMN IF NOT EXISTS delivery_radius_km NUMERIC(5, 1) NOT NULL DEFAULT 8;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS delivery_longitude DOUBLE PRECISION;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'kitchens_position_valid') THEN
    ALTER TABLE public.kitchens ADD CONSTRAINT kitchens_position_valid CHECK (
      (latitude IS NULL AND longitude IS NULL)
      OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'kitchens_delivery_radius_valid') THEN
    ALTER TABLE public.kitchens ADD CONSTRAINT kitchens_delivery_radius_valid CHECK (delivery_radius_km >= 0.5 AND delivery_radius_km <= 100);
  END IF;
END $$;
