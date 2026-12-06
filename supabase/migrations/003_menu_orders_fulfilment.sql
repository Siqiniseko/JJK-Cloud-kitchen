-- JJKhozatech Cloud Kitchen — Menu, orders, payments, fulfilment, quality checks, feedback
-- Run after 002_admin_and_partner_documents.sql.
-- Money is stored in integer cents (ZAR) to avoid rounding errors.

-- Customer delivery preferences
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS service_area VARCHAR(120);

CREATE INDEX IF NOT EXISTS idx_kitchens_service_area ON public.kitchens (LOWER(service_area));

-- 1. Brand menu (one brand, many kitchens: central menu, per-kitchen availability)
CREATE TABLE IF NOT EXISTS public.menu_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(60) NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.menu_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID NOT NULL REFERENCES public.menu_categories(id),
  name VARCHAR(80) NOT NULL,
  description VARCHAR(300),
  price_cents INTEGER NOT NULL CHECK (price_cents > 0 AND price_cents <= 1000000),
  allergens VARCHAR(200),
  recipe_ref VARCHAR(60),
  is_published BOOLEAN NOT NULL DEFAULT FALSE,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_menu_items_category ON public.menu_items (category_id);

-- Items a kitchen has marked unavailable (absence = available)
CREATE TABLE IF NOT EXISTS public.kitchen_menu_items (
  kitchen_id UUID NOT NULL REFERENCES public.kitchens(id) ON DELETE CASCADE,
  menu_item_id UUID NOT NULL REFERENCES public.menu_items(id) ON DELETE CASCADE,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (kitchen_id, menu_item_id)
);

-- Kitchen staff assignments
CREATE TABLE IF NOT EXISTS public.kitchen_members (
  kitchen_id UUID NOT NULL REFERENCES public.kitchens(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (kitchen_id, user_id)
);

-- 2. Orders
CREATE TABLE IF NOT EXISTS public.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number VARCHAR(30) NOT NULL UNIQUE,
  customer_user_id UUID NOT NULL REFERENCES public.users(id),
  customer_name VARCHAR(80) NOT NULL,
  customer_phone VARCHAR(25) NOT NULL,
  kitchen_id UUID NOT NULL REFERENCES public.kitchens(id),
  status VARCHAR(30) NOT NULL CHECK (status IN (
    'PLACED', 'PAYMENT_CONFIRMED', 'PAYMENT_FAILED', 'ACCEPTED', 'REJECTED', 'PREPARING',
    'QUALITY_CHECKED', 'READY_FOR_COLLECTION', 'OUT_FOR_DELIVERY', 'COMPLETED',
    'CANCELLED', 'REFUND_PENDING', 'REFUNDED'
  )),
  fulfilment_method VARCHAR(20) NOT NULL CHECK (fulfilment_method IN ('COLLECTION', 'DELIVERY')),
  service_area VARCHAR(120) NOT NULL,
  delivery_address VARCHAR(300),
  notes VARCHAR(300),
  subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  delivery_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  accepted_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (fulfilment_method = 'COLLECTION' OR delivery_address IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON public.orders (customer_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_kitchen_status ON public.orders (kitchen_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_status ON public.orders (status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON public.orders (created_at DESC);

CREATE TABLE IF NOT EXISTS public.order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  menu_item_id UUID NOT NULL REFERENCES public.menu_items(id),
  item_name VARCHAR(80) NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
  line_total_cents INTEGER NOT NULL CHECK (line_total_cents > 0),
  notes VARCHAR(200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON public.order_items (order_id);

-- 3. Payments (sandbox; never stores card numbers or security codes)
CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  reference VARCHAR(40) NOT NULL UNIQUE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  method VARCHAR(30) NOT NULL DEFAULT 'SANDBOX_CARD',
  status VARCHAR(20) NOT NULL CHECK (status IN ('PENDING', 'CONFIRMED', 'FAILED', 'REFUND_PENDING', 'REFUNDED')),
  failure_reason VARCHAR(200),
  reconciled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payments_order ON public.payments (order_id);

-- 4. Fulfilment (collection or delivery, handover record)
CREATE TABLE IF NOT EXISTS public.fulfilments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  method VARCHAR(20) NOT NULL CHECK (method IN ('COLLECTION', 'DELIVERY')),
  operator_user_id UUID REFERENCES public.users(id),
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ASSIGNED', 'IN_TRANSIT', 'HANDED_OVER')),
  handover_to VARCHAR(80),
  handover_notes VARCHAR(300),
  assigned_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Quality checks
CREATE TABLE IF NOT EXISTS public.quality_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  checked_by UUID NOT NULL REFERENCES public.users(id),
  order_accurate BOOLEAN NOT NULL,
  packaging_ok BOOLEAN NOT NULL,
  food_quality_ok BOOLEAN NOT NULL,
  passed BOOLEAN NOT NULL,
  exception_notes VARCHAR(300),
  corrective_action VARCHAR(300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_quality_checks_order ON public.quality_checks (order_id);

-- 6. Order status history (who changed what, when)
CREATE TABLE IF NOT EXISTS public.order_status_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  from_status VARCHAR(30),
  to_status VARCHAR(30) NOT NULL,
  actor_user_id UUID REFERENCES public.users(id),
  actor_role VARCHAR(50),
  note VARCHAR(300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_order_history_order ON public.order_status_history (order_id, created_at);

-- 7. Customer feedback / complaints (completed orders only, one per order)
CREATE TABLE IF NOT EXISTS public.feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  customer_user_id UUID NOT NULL REFERENCES public.users(id),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment VARCHAR(500),
  is_complaint BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Server-only access (service role); block direct browser access
ALTER TABLE public.menu_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kitchen_menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kitchen_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fulfilments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quality_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feedback ENABLE ROW LEVEL SECURITY;

-- Starter brand menu (published; adjust in the Operations workspace)
INSERT INTO public.menu_categories (name, sort_order) VALUES
  ('Burgers', 1), ('Grills', 2), ('Meals', 3), ('Sides', 4), ('Beverages', 5)
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.menu_items (category_id, name, description, price_cents, allergens, recipe_ref, is_published)
SELECT c.id, v.name, v.description, v.price_cents, v.allergens, v.recipe_ref, TRUE
FROM (VALUES
  ('Burgers', 'Classic Beef Burger', 'Flame-grilled beef patty, cheddar, tomato, lettuce, house sauce', 8900, 'gluten, dairy, egg', 'BRG-001'),
  ('Burgers', 'Peri-Peri Chicken Burger', 'Grilled chicken breast, peri-peri mayo, slaw', 8400, 'gluten, egg', 'BRG-002'),
  ('Grills', 'Quarter Chicken & Chips', 'Flame-grilled quarter chicken with chips', 7900, NULL, 'GRL-001'),
  ('Grills', 'Boerewors Roll', 'Grilled boerewors in a fresh roll with chakalaka', 5900, 'gluten', 'GRL-002'),
  ('Meals', 'Pap, Wors & Chakalaka', 'Stiff pap, grilled boerewors, spicy chakalaka', 7500, NULL, 'MEA-001'),
  ('Meals', 'Beef Stew & Rice', 'Slow-cooked beef stew with rice and veg', 8200, 'celery', 'MEA-002'),
  ('Sides', 'Chips (Regular)', 'Crispy chips with chicken salt', 2900, NULL, 'SID-001'),
  ('Sides', 'Coleslaw', 'Creamy coleslaw', 2200, 'egg', 'SID-002'),
  ('Beverages', 'Rooibos Iced Tea', 'House-brewed rooibos iced tea, 500ml', 2500, NULL, 'BEV-001'),
  ('Beverages', 'Still Water', '500ml', 1500, NULL, 'BEV-002')
) AS v(category, name, description, price_cents, allergens, recipe_ref)
JOIN public.menu_categories c ON c.name = v.category
WHERE NOT EXISTS (SELECT 1 FROM public.menu_items m WHERE m.name = v.name);
