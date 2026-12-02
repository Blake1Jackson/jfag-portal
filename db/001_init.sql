-- Jackson Family Ag portal: initial schema.
-- All access goes through the portal server (service role). RLS is on with no
-- policies, so the public anon key can read or write nothing directly.

create table if not exists members (
  email       text primary key check (email = lower(email)),
  name        text not null default '',
  role        text not null default 'owner'
              check (role in ('owner','manager','agronomist','insurance','landlord','viewer')),
  fields      text[],               -- null = all fields; otherwise the field names this person may see
  active      boolean not null default true,
  invited_by  text,
  invited_at  timestamptz not null default now(),
  last_seen   timestamptz
);

-- Shared records used by the Profit Index, stored the way its pages address them:
-- doc("settings/main") -> (settings, main); collection("seedsales_orders").doc(id) -> (seedsales_orders, id).
create table if not exists coll_docs (
  collection  text not null,
  id          text not null,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text,
  primary key (collection, id)
);
create index if not exists coll_docs_updated_idx on coll_docs (collection, updated_at desc);

-- Every uploaded file. scope = 'opp' (Profit Index opportunity), 'field', or 'general'.
create table if not exists files (
  id            uuid primary key default gen_random_uuid(),
  storage_path  text not null unique,
  name          text not null,
  content_type  text,
  size_bytes    bigint,
  scope         text not null default 'general' check (scope in ('opp','field','general')),
  field         text,
  kind          text,                -- land contract, lease, insurance policy, soil report, FSA map, fertilizer record, other
  note          text,
  uploaded_by   text,
  created_at    timestamptz not null default now(),
  deleted_at    timestamptz
);
create index if not exists files_field_idx on files (field) where deleted_at is null;

-- Key terms of a land contract or lease, one row per contract per field.
create table if not exists contracts (
  id            uuid primary key default gen_random_uuid(),
  field         text not null,
  landlord      text,
  kind          text not null default 'cash rent' check (kind in ('cash rent','crop share','flex','owned','custom','other')),
  acres         numeric,
  rent_per_ac   numeric,
  starts_on     date,
  ends_on       date,
  notice_by     date,                -- date notice must be given to renew or terminate
  file_id       uuid references files(id) on delete set null,
  note          text,
  updated_by    text,
  updated_at    timestamptz not null default now()
);
create index if not exists contracts_field_idx on contracts (field);

create table if not exists audit_log (
  id      bigint generated always as identity primary key,
  at      timestamptz not null default now(),
  email   text,
  action  text not null,
  target  text,
  detail  jsonb
);

alter table members   enable row level security;
alter table coll_docs enable row level security;
alter table files     enable row level security;
alter table contracts enable row level security;
alter table audit_log enable row level security;

create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now());
