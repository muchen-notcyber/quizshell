create table public.study_records (
 user_id uuid primary key references auth.users(id) on delete cascade,
 revision uuid not null default gen_random_uuid(),
 payload jsonb not null check (jsonb_typeof(payload)='object' and payload ? 'banks' and octet_length(payload::text)<=16777216)
);
alter table public.study_records enable row level security;
revoke all on public.study_records from public, anon, authenticated;
grant select, insert, update(payload,revision) on public.study_records to authenticated;
create policy own_records on public.study_records for all to authenticated
 using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
