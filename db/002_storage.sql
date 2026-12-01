-- Private bucket for farm documents. Files are only reachable through the portal,
-- which hands out links that expire after a few minutes.
insert into storage.buckets (id, name, public, file_size_limit)
values ('farm-docs', 'farm-docs', false, 52428800)
on conflict (id) do update set public = false;
