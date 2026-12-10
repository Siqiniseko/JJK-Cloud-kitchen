-- JJKhozatech Cloud Kitchen — Kitchens sell their own products
-- Run after 009_account_verification.sql (Supabase SQL editor or `supabase db push`). Safe to re-run.
--
-- A menu item with kitchen_id = NULL is a brand dish (managed by operations, any kitchen can cook it).
-- A menu item with a kitchen_id is that kitchen's own product: only that kitchen sells it, and its
-- photo is kept in kitchen_menu_items like the per-kitchen photos of brand dishes.

ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS kitchen_id UUID REFERENCES public.kitchens(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_menu_items_kitchen ON public.menu_items (kitchen_id) WHERE kitchen_id IS NOT NULL;

-- Index foreign keys that orders and menus look up often (Supabase performance advisor).
CREATE INDEX IF NOT EXISTS idx_kitchen_menu_items_item ON public.kitchen_menu_items (menu_item_id);
CREATE INDEX IF NOT EXISTS idx_order_items_menu_item ON public.order_items (menu_item_id);
