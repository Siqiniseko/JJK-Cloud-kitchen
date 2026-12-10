-- Account verification: self-registered accounts must prove they own their email or phone
-- with a 6-digit code before they can sign in.

alter table public.users add column if not exists email_verified_at timestamptz;
alter table public.users add column if not exists phone_verified_at timestamptz;

-- Accounts that already exist keep working: they count as verified from the day they were created.
update public.users set email_verified_at = created_at where email_verified_at is null;

-- One live code per user. Only the hash of the code is stored.
create table if not exists public.verification_codes (
  user_id uuid primary key references public.users(id) on delete cascade,
  channel varchar(10) not null check (channel in ('email', 'sms')),
  code_hash varchar(64) not null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  sends integer not null default 1,
  window_started_at timestamptz not null default now(),
  last_sent_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

-- Only the server (service role) reads or writes codes.
alter table public.verification_codes enable row level security;

notify pgrst, 'reload schema';
