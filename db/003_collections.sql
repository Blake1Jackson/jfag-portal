-- Generic collections for Profit Index pages that store one record per document
-- (Seed Sales: seedsales_customers, seedsales_orders, seedsales_issues).
create table if not exists coll_docs (
  collection  text not null,
  id          text not null,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text,
  primary key (collection, id)
);
alter table coll_docs enable row level security;
