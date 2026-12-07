-- JJKhozatech Cloud Kitchen — Six system roles, plus the admin account
-- Run after 003_menu_orders_fulfilment.sql. Safe to re-run.
-- The six assignable roles are CENTRAL_OPERATIONS_MANAGER, KITCHEN_MANAGER, KITCHEN_STAFF,
-- CUSTOMER, FULFILMENT_OPERATOR and VIEWER_AUDITOR. The ADMIN role is kept for the admin page
-- (admin.html): ADMIN accounts keep their role and password and are not changed here.
-- Accounts on any other, retired role become Central Operations Managers (signed out once via
-- token_version), and those roles are removed.

UPDATE public.users
SET role_id = (SELECT id FROM public.roles WHERE name = 'CENTRAL_OPERATIONS_MANAGER'),
    token_version = token_version + 1,
    updated_at = NOW()
WHERE role_id IN (
  SELECT id FROM public.roles
  WHERE name NOT IN ('ADMIN', 'CENTRAL_OPERATIONS_MANAGER', 'KITCHEN_MANAGER', 'KITCHEN_STAFF', 'CUSTOMER', 'FULFILMENT_OPERATOR', 'VIEWER_AUDITOR')
);

DELETE FROM public.roles
WHERE name NOT IN ('ADMIN', 'CENTRAL_OPERATIONS_MANAGER', 'KITCHEN_MANAGER', 'KITCHEN_STAFF', 'CUSTOMER', 'FULFILMENT_OPERATOR', 'VIEWER_AUDITOR');

UPDATE public.roles
SET description = 'Manages users and roles, approves kitchen partners, and monitors all kitchens, orders and exceptions'
WHERE name = 'CENTRAL_OPERATIONS_MANAGER';

ALTER TABLE public.roles DROP CONSTRAINT IF EXISTS roles_name_check;
ALTER TABLE public.roles ADD CONSTRAINT roles_name_check CHECK (
  name IN ('ADMIN', 'CENTRAL_OPERATIONS_MANAGER', 'KITCHEN_MANAGER', 'KITCHEN_STAFF', 'CUSTOMER', 'FULFILMENT_OPERATOR', 'VIEWER_AUDITOR')
);
