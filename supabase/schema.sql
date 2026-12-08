-- You & I : schéma Supabase (idempotent)
create extension if not exists pg_net;

-- Membres du couple (2 places : a et b)
create table if not exists public.members(
  user_id uuid primary key references auth.users(id) on delete cascade,
  slot text not null unique check (slot in ('a','b')),
  created_at timestamptz not null default now()
);
alter table public.members enable row level security;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.members where user_id = auth.uid())
$$;

drop policy if exists members_read on public.members;
create policy members_read on public.members for select to authenticated
  using (user_id = auth.uid() or public.is_member());

create or replace function public.join_couple(p_slot text) returns text
language plpgsql security definer set search_path = public as $$
declare s text;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  if p_slot not in ('a','b') then raise exception 'bad_slot'; end if;
  select slot into s from public.members where user_id = auth.uid();
  if s = p_slot then return s; end if;
  if exists(select 1 from public.members where slot = p_slot) then raise exception 'slot_taken'; end if;
  if s is not null then
    update public.members set slot = p_slot where user_id = auth.uid();
    return p_slot;
  end if;
  if (select count(*) from public.members) >= 2 then raise exception 'couple_full'; end if;
  insert into public.members(user_id, slot) values (auth.uid(), p_slot);
  return p_slot;
end $$;
revoke all on function public.join_couple(text) from public, anon;
grant execute on function public.join_couple(text) to authenticated;

-- Documents (même modèle que la version claude.ai : chemin -> JSON)
create table if not exists public.docs(
  path text primary key,
  col text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists docs_col_idx on public.docs(col);
alter table public.docs enable row level security;
drop policy if exists docs_members on public.docs;
create policy docs_members on public.docs for all to authenticated
  using (public.is_member()) with check (public.is_member());

create or replace function public.jsonb_deep_merge(a jsonb, b jsonb) returns jsonb
language plpgsql immutable as $$
declare k text; r jsonb;
begin
  if jsonb_typeof(a) <> 'object' or jsonb_typeof(b) <> 'object' then return b; end if;
  r := a;
  for k in select jsonb_object_keys(b) loop
    if r ? k and jsonb_typeof(r->k) = 'object' and jsonb_typeof(b->k) = 'object' then
      r := jsonb_set(r, array[k], public.jsonb_deep_merge(r->k, b->k));
    else
      r := jsonb_set(r, array[k], b->k);
    end if;
  end loop;
  return r;
end $$;

create or replace function public.doc_update(p_path text, p_patch jsonb) returns void
language plpgsql security invoker set search_path = public as $$
begin
  update public.docs set data = public.jsonb_deep_merge(data, p_patch), updated_at = now() where path = p_path;
  if not found then raise exception 'not_found'; end if;
end $$;
grant execute on function public.doc_update(text, jsonb) to authenticated;

alter table public.docs replica identity full;
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'docs') then
    alter publication supabase_realtime add table public.docs;
  end if;
end $$;

-- Abonnements aux notifications push
create table if not exists public.push_subs(
  endpoint text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sub jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.push_subs enable row level security;
drop policy if exists push_own on public.push_subs;
create policy push_own on public.push_subs for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_member());

-- Configuration privée (inaccessible depuis le site)
create table if not exists public.private_config(key text primary key, value text not null);
alter table public.private_config enable row level security;
revoke all on public.private_config from anon, authenticated;

create or replace function public.notify_activity() returns trigger
language plpgsql security definer set search_path = public as $$
declare u text; s text;
begin
  if new.col <> 'activity' then return new; end if;
  select value into u from public.private_config where key = 'notify_url';
  select value into s from public.private_config where key = 'notify_secret';
  if u is null or s is null then return new; end if;
  perform net.http_post(url := u, body := jsonb_build_object('activity', new.data),
    headers := jsonb_build_object('Content-Type','application/json','x-notify-secret', s));
  return new;
end $$;
drop trigger if exists docs_notify on public.docs;
create trigger docs_notify after insert on public.docs for each row execute function public.notify_activity();

-- Stockage privé des photos, vidéos et vocaux
insert into storage.buckets(id, name, public, file_size_limit)
values ('media','media', false, 20971520) on conflict (id) do nothing;
drop policy if exists media_read on storage.objects;
drop policy if exists media_write on storage.objects;
drop policy if exists media_delete on storage.objects;
create policy media_read on storage.objects for select to authenticated using (bucket_id = 'media' and public.is_member());
create policy media_write on storage.objects for insert to authenticated with check (bucket_id = 'media' and public.is_member());
create policy media_delete on storage.objects for delete to authenticated using (bucket_id = 'media' and public.is_member());

-- Droits d'accès pour les comptes connectés (la sécurité ligne par ligne s'applique en plus)
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.docs to authenticated;
grant select on public.members to authenticated;
grant select, insert, update, delete on public.push_subs to authenticated;
grant execute on function public.is_member() to authenticated;
grant execute on function public.jsonb_deep_merge(jsonb, jsonb) to authenticated;
revoke all on public.docs, public.members, public.push_subs, public.private_config from anon;
grant usage on schema public to service_role;
grant select on public.members, public.docs to service_role;
grant select, delete on public.push_subs to service_role;

-- Journal des notifications envoyées (diagnostic), lisible seulement côté serveur
create table if not exists public.push_log(
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  kind text, to_slot text, subs int, results jsonb
);
alter table public.push_log enable row level security;
revoke all on public.push_log from anon, authenticated;
grant select, insert on public.push_log to service_role;
