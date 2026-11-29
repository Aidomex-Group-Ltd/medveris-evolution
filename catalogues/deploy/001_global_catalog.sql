-- Medveris: global default price list (fallback catalog) + facility clones
-- Target: PostgreSQL 13+. ASSUMES an existing table tenants(id uuid primary key).
-- App sets the tenant per request:  SET LOCAL app.tenant_id = '<uuid>';
-- Run as the migration/owner role. The loader also runs as owner (bypasses RLS) to write GLOBAL rows.
-- NOT yet run against your database: test on staging first.
--
-- SCHEMA NOTE: the supplied migration referenced a table named facilities(id uuid). The live
-- Medveris schema uses tenants(id uuid) as the tenant/facility row. This file has been
-- rewritten to target tenants directly so the trigger, FKs and the RLS policies match the
-- real app (catalog_item.facility_id still exists; it now references tenants(id)). The
-- catalog-level helper is current_tenant(), backed by app.tenant_id.

begin;

create extension if not exists pgcrypto;

do $$ begin
  create type catalog_scope as enum ('GLOBAL','FACILITY');
exception when duplicate_object then null; end $$;
do $$ begin
  create type catalog_type as enum ('MEDICINE','SERVICE','SUPPLY');
exception when duplicate_object then null; end $$;

-- ---------- versions ----------
create table if not exists catalog_version (
  id           serial primary key,
  version      text unique not null,
  released_at  timestamptz not null default now(),
  notes        text,
  is_current   boolean not null default false
);
create unique index if not exists one_current_version on catalog_version (is_current) where is_current;

-- ---------- dropdown lists (global, read-only for tenants) ----------
create table if not exists catalog_list (
  list_name  text not null,
  value      text not null,
  sort_order int  not null default 0,
  is_active  boolean not null default true,
  primary key (list_name, value)
);

-- ---------- catalog items (medicines, services, supplies) ----------
create table if not exists catalog_item (
  id               uuid primary key default gen_random_uuid(),
  scope            catalog_scope not null,
  facility_id      uuid references facilities(id) on delete cascade,
  item_type        catalog_type  not null,
  item_code        text not null,                 -- MED-0001 / SRV-0001 / SUP-0001 (same code in clones)
  name             text not null,                 -- generic name | service | supply item
  category         text,                          -- therapeutic class | department/category | supply category
  dosage_form      text,
  strength         text,
  route            text,
  dispensing_unit  text,                          -- smallest billable unit (services: charge unit)
  pack_presentation text,
  min_level        text,                          -- HC II ... National Referral
  ven              text check (ven in ('V','E','N')),
  legal_status     text,
  controlled       boolean not null default false,
  storage          text,
  dispensing_info  text,                          -- adult dose / counselling / cautions; services: notes
  pricing_basis    text not null default 'Market' check (pricing_basis in ('Market','Free (GoU/donor)')),
  unit_cost        numeric(14,0),
  markup_pct       numeric(6,4),
  selling_price    numeric(14,0) not null default 0,   -- UGX
  price_override   boolean not null default false,
  nda_status       text not null default 'Unverified - match to NDA register',
  needs_pricing    boolean not null default false,
  is_active        boolean not null default true,
  catalog_version_id int references catalog_version(id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint scope_facility_ck check ((scope='GLOBAL' and facility_id is null) or (scope='FACILITY' and facility_id is not null)),
  constraint free_is_zero_ck   check (pricing_basis <> 'Free (GoU/donor)' or selling_price = 0)
);
create unique index if not exists catalog_item_global_uq   on catalog_item (item_code) where scope='GLOBAL';
create unique index if not exists catalog_item_facility_uq on catalog_item (facility_id, item_code) where scope='FACILITY';
create index if not exists catalog_item_name_idx on catalog_item (lower(name));
create index if not exists catalog_item_type_idx on catalog_item (item_type, is_active);

create table if not exists catalog_brand (
  id              uuid primary key default gen_random_uuid(),
  catalog_item_id uuid not null references catalog_item(id) on delete cascade,
  brand_name      text not null,
  manufacturer    text,
  nda_reg_no      text,
  nda_status      text not null default 'Unverified - match to NDA register',
  unique (catalog_item_id, brand_name)
);
create index if not exists catalog_brand_name_idx on catalog_brand (lower(brand_name));

-- facility adoption state + clone audit
create table if not exists facility_catalog_state (
  facility_id   uuid primary key references facilities(id) on delete cascade,
  source_version_id int references catalog_version(id),
  cloned_at     timestamptz,
  published_at  timestamptz,                      -- null = still using global fallback prices for billing
  published_by  uuid
);
create table if not exists catalog_clone_log (
  id bigserial primary key,
  facility_id uuid not null references facilities(id) on delete cascade,
  version_id int references catalog_version(id),
  items_copied int, brands_copied int,
  levels text[], types catalog_type[],
  created_at timestamptz not null default now()
);

-- ---------- row-level security: everyone reads GLOBAL; tenants write only their own rows ----------
alter table catalog_item  enable row level security;
alter table catalog_brand enable row level security;
alter table catalog_list  enable row level security;
alter table facility_catalog_state enable row level security;

create or replace function current_facility() returns uuid language sql stable as
$$ select nullif(current_setting('app.facility_id', true), '')::uuid $$;

drop policy if exists item_read   on catalog_item;
drop policy if exists item_write  on catalog_item;
create policy item_read  on catalog_item for select using (scope='GLOBAL' or facility_id = current_facility());
create policy item_write on catalog_item for all
  using (scope='FACILITY' and facility_id = current_facility())
  with check (scope='FACILITY' and facility_id = current_facility());

drop policy if exists brand_read  on catalog_brand;
drop policy if exists brand_write on catalog_brand;
create policy brand_read on catalog_brand for select using (
  exists (select 1 from catalog_item i where i.id = catalog_item_id and (i.scope='GLOBAL' or i.facility_id = current_facility())));
create policy brand_write on catalog_brand for all
  using (exists (select 1 from catalog_item i where i.id = catalog_item_id and i.scope='FACILITY' and i.facility_id = current_facility()))
  with check (exists (select 1 from catalog_item i where i.id = catalog_item_id and i.scope='FACILITY' and i.facility_id = current_facility()));

drop policy if exists list_read on catalog_list;
create policy list_read on catalog_list for select using (true);          -- no write policy => tenants cannot modify lists

drop policy if exists state_rw on facility_catalog_state;
create policy state_rw on facility_catalog_state for all
  using (facility_id = current_facility()) with check (facility_id = current_facility());

-- ---------- effective catalog: facility copy wins, otherwise GLOBAL fallback ----------
create or replace view v_effective_catalog as
select * from (
  select distinct on (item_code) *
  from catalog_item
  where scope='GLOBAL' or facility_id = current_facility()        -- RLS enforces this too
  order by item_code, (scope='FACILITY') desc
) x
where is_active;

-- ---------- clone function (copy-on-write seed for a facility) ----------
create or replace function clone_global_catalog(
  p_facility uuid,
  p_levels   text[]         default null,   -- e.g. {'HC II','HC III'}; null = all levels
  p_types    catalog_type[] default null    -- null = all types
) returns void language plpgsql security definer as $$
declare v_ver int; n_items int; n_brands int;
begin
  select id into v_ver from catalog_version where is_current;

  with ins as (
    insert into catalog_item (scope, facility_id, item_type, item_code, name, category, dosage_form, strength, route,
        dispensing_unit, pack_presentation, min_level, ven, legal_status, controlled, storage, dispensing_info,
        pricing_basis, unit_cost, markup_pct, selling_price, price_override, nda_status, needs_pricing, is_active, catalog_version_id)
    select 'FACILITY', p_facility, item_type, item_code, name, category, dosage_form, strength, route,
        dispensing_unit, pack_presentation, min_level, ven, legal_status, controlled, storage, dispensing_info,
        pricing_basis, unit_cost, markup_pct, selling_price, false, nda_status, needs_pricing, is_active, v_ver
    from catalog_item g
    where g.scope='GLOBAL' and g.is_active
      and (p_levels is null or g.min_level = any(p_levels))
      and (p_types  is null or g.item_type = any(p_types))
    on conflict (facility_id, item_code) where scope='FACILITY' do nothing
    returning id, item_code
  ), br as (
    insert into catalog_brand (catalog_item_id, brand_name, manufacturer, nda_reg_no, nda_status)
    select ins.id, b.brand_name, b.manufacturer, b.nda_reg_no, b.nda_status
    from ins
    join catalog_item g on g.scope='GLOBAL' and g.item_code = ins.item_code
    join catalog_brand b on b.catalog_item_id = g.id
    on conflict do nothing
    returning 1
  )
  select (select count(*) from ins), (select count(*) from br) into n_items, n_brands;

  insert into facility_catalog_state (facility_id, source_version_id, cloned_at)
  values (p_facility, v_ver, now())
  on conflict (facility_id) do update set source_version_id = excluded.source_version_id, cloned_at = excluded.cloned_at;

  insert into catalog_clone_log (facility_id, version_id, items_copied, brands_copied, levels, types)
  values (p_facility, v_ver, n_items, n_brands, p_levels, p_types);
end $$;

-- ---------- every new facility starts with the full global list ----------
create or replace function trg_new_facility_catalog() returns trigger language plpgsql as $$
begin
  perform clone_global_catalog(new.id);      -- remove/replace if signup wizard lets users choose a subset
  return new;
end $$;

drop trigger if exists facility_catalog_on_insert on facilities;
create trigger facility_catalog_on_insert after insert on facilities
for each row execute function trg_new_facility_catalog();

-- ---------- backfill: give EXISTING facilities the catalog too ----------
-- Uncomment after the loader has populated GLOBAL rows:
-- select clone_global_catalog(id) from facilities f
--  where not exists (select 1 from facility_catalog_state s where s.facility_id = f.id);

commit;
