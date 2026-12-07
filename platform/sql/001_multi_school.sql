-- Mat Time multi-school schema (staging first). Run on a NEW Supabase project, never on the live one.
-- Tenancy: every shared doc belongs to one school. Parents join a school with its join code.
-- Access to kids' names needs: signed in + member of that school + active subscription (or comped / admin).

create extension if not exists pgcrypto;

-- ---------- people and money ----------
create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  is_admin boolean not null default false,        -- Jake only; set by hand with the service role
  comp_until timestamptz,                          -- free beta access for friends, set by admin
  created_at timestamptz not null default now()
);

create table if not exists public.subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  stripe_customer text unique,
  stripe_subscription text unique,
  status text not null default 'none',             -- Stripe status: trialing, active, past_due, canceled, ...
  current_period_end timestamptz,
  updated_at timestamptz not null default now()
);

-- ---------- schools ----------
create table if not exists public.districts (
  id text primary key,                             -- e.g. 'west-ada'
  name text not null
);

create table if not exists public.schools (
  id text primary key,                             -- e.g. 'eagle-ms'
  district_id text references public.districts(id),
  name text not null,
  flo_team text,                                   -- how Flo names this team, used by the poller (replaces the hard-coded '%eagle%')
  join_code text not null default upper(substr(encode(gen_random_bytes(6),'hex'),1,8)),
  created_at timestamptz not null default now()
);

create table if not exists public.memberships (
  user_id uuid not null references auth.users(id) on delete cascade,
  school_id text not null references public.schools(id) on delete cascade,
  role text not null default 'parent' check (role in ('parent','editor')),   -- editors can change sheets and meets
  created_at timestamptz not null default now(),
  primary key (user_id, school_id)
);

-- ---------- shared meet data (same doc model the app uses today, now per school) ----------
create table if not exists public.docs (
  school_id text not null references public.schools(id) on delete cascade,
  path text not null,
  coll text not null,
  id text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (school_id, path)
);
create index if not exists docs_school_coll_idx on public.docs (school_id, coll);

-- ---------- per-parent data ----------
create table if not exists public.follows (       -- which wrestler this parent tracks (was meet.track, shared by every phone)
  user_id uuid not null references auth.users(id) on delete cascade,
  school_id text not null references public.schools(id) on delete cascade,
  wrestler text not null,                          -- name as it appears on the sheet
  alert_ahead int not null default 8 check (alert_ahead between 1 and 40),
  drive_min int check (drive_min between 0 and 180),
  created_at timestamptz not null default now(),
  primary key (user_id, school_id, wrestler)
);

create table if not exists public.push_subs (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  sub jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.guesslog (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  school_id text not null references public.schools(id) on delete cascade,
  meet_id text not null,
  row_key text not null,
  data jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists guesslog_meet_idx on public.guesslog (school_id, meet_id);

-- ---------- access helpers (security definer so policies don't recurse) ----------
create or replace function public.mt_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where user_id = auth.uid()), false)
$$;

create or replace function public.mt_has_access() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
    public.mt_is_admin()
    or exists (select 1 from public.profiles p where p.user_id = auth.uid() and p.comp_until > now())
    or exists (select 1 from public.subscriptions s where s.user_id = auth.uid()
               and s.status in ('active','trialing') and coalesce(s.current_period_end, now() + interval '1 day') > now())
  )
$$;

create or replace function public.mt_role(p_school text) returns text
language sql stable security definer set search_path = public as $$
  select case when public.mt_is_admin() then 'editor'
              else (select role from public.memberships where user_id = auth.uid() and school_id = p_school) end
$$;

-- Join a school with its code. Returns the school id, or raises on a wrong code.
create or replace function public.mt_join_school(p_code text) returns text
language plpgsql security definer set search_path = public as $$
declare sid text;
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  select id into sid from public.schools where join_code = upper(trim(p_code));
  if sid is null then raise exception 'that code did not match a school'; end if;
  insert into public.memberships(user_id, school_id) values (auth.uid(), sid) on conflict do nothing;
  insert into public.profiles(user_id) values (auth.uid()) on conflict do nothing;
  return sid;
end $$;

-- School list without join codes (anyone signed in can see which schools exist)
create or replace view public.school_list with (security_invoker = true) as
  select s.id, s.name, s.district_id, d.name as district_name from public.schools s left join public.districts d on d.id = s.district_id;

-- ---------- row level security ----------
alter table public.profiles enable row level security;
alter table public.subscriptions enable row level security;
alter table public.districts enable row level security;
alter table public.schools enable row level security;
alter table public.memberships enable row level security;
alter table public.docs enable row level security;
alter table public.follows enable row level security;
alter table public.push_subs enable row level security;
alter table public.guesslog enable row level security;

-- anon gets nothing anywhere
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
grant select on public.school_list to authenticated;

-- profiles: own row; admin sees all. Users can change only display_name.
grant select, insert on public.profiles to authenticated;
grant update (display_name) on public.profiles to authenticated;
drop policy if exists p_profiles_sel on public.profiles;
create policy p_profiles_sel on public.profiles for select to authenticated using (user_id = auth.uid() or public.mt_is_admin());
drop policy if exists p_profiles_ins on public.profiles;
create policy p_profiles_ins on public.profiles for insert to authenticated with check (user_id = auth.uid() and is_admin = false and comp_until is null);
drop policy if exists p_profiles_upd on public.profiles;
create policy p_profiles_upd on public.profiles for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- subscriptions: read own; only the Stripe webhook (service role) writes
grant select on public.subscriptions to authenticated;
drop policy if exists p_subs_sel on public.subscriptions;
create policy p_subs_sel on public.subscriptions for select to authenticated using (user_id = auth.uid() or public.mt_is_admin());

-- districts/schools: names readable by signed-in users through school_list; join codes only for editors/admin
grant select on public.districts to authenticated;
drop policy if exists p_districts_sel on public.districts;
create policy p_districts_sel on public.districts for select to authenticated using (true);
revoke select on public.schools from authenticated;
grant select (id, district_id, name, flo_team, created_at) on public.schools to authenticated;   -- join_code is left out on purpose
drop policy if exists p_schools_sel on public.schools;
create policy p_schools_sel on public.schools for select to authenticated using (true);
create or replace function public.mt_join_code(p_school text) returns text
language sql stable security definer set search_path = public as $$
  select case when public.mt_role(p_school) = 'editor' then (select join_code from public.schools where id = p_school) end
$$;

-- memberships: see your own; editors see their school's members; only editors/admin change roles
grant select, update, delete on public.memberships to authenticated;
drop policy if exists p_mem_sel on public.memberships;
create policy p_mem_sel on public.memberships for select to authenticated using (user_id = auth.uid() or public.mt_role(school_id) = 'editor');
drop policy if exists p_mem_upd on public.memberships;
create policy p_mem_upd on public.memberships for update to authenticated using (public.mt_role(school_id) = 'editor') with check (public.mt_role(school_id) = 'editor');
drop policy if exists p_mem_del on public.memberships;
create policy p_mem_del on public.memberships for delete to authenticated using (user_id = auth.uid() or public.mt_role(school_id) = 'editor');

-- docs: members with access read their school; editors write
grant select, insert, update, delete on public.docs to authenticated;
drop policy if exists p_docs_sel on public.docs;
create policy p_docs_sel on public.docs for select to authenticated using (public.mt_has_access() and public.mt_role(school_id) is not null);
drop policy if exists p_docs_ins on public.docs;
create policy p_docs_ins on public.docs for insert to authenticated with check (public.mt_has_access() and public.mt_role(school_id) = 'editor');
drop policy if exists p_docs_upd on public.docs;
create policy p_docs_upd on public.docs for update to authenticated using (public.mt_has_access() and public.mt_role(school_id) = 'editor') with check (public.mt_role(school_id) = 'editor');
drop policy if exists p_docs_del on public.docs;
create policy p_docs_del on public.docs for delete to authenticated using (public.mt_role(school_id) = 'editor');

-- follows, push_subs, guesslog: your own rows only (guesslog also needs access + membership)
grant select, insert, update, delete on public.follows, public.push_subs to authenticated;
grant select, insert on public.guesslog to authenticated;
grant usage on sequence public.guesslog_id_seq to authenticated;
drop policy if exists p_follows_all on public.follows;
create policy p_follows_all on public.follows for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid() and public.mt_role(school_id) is not null);
drop policy if exists p_push_all on public.push_subs;
create policy p_push_all on public.push_subs for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists p_glog_sel on public.guesslog;
create policy p_glog_sel on public.guesslog for select to authenticated using (user_id = auth.uid() or public.mt_is_admin());
drop policy if exists p_glog_ins on public.guesslog;
create policy p_glog_ins on public.guesslog for insert to authenticated with check (user_id = auth.uid() and public.mt_has_access() and public.mt_role(school_id) is not null);

revoke execute on function public.mt_join_school(text) from public, anon;
grant execute on function public.mt_join_school(text), public.mt_has_access(), public.mt_join_code(text) to authenticated;
