alter table kitchens add column if not exists banner_path text;
alter table kitchens add column if not exists banner_updated_at timestamptz;

notify pgrst, 'reload schema';
