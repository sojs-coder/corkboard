-- Corkboard tables for BOARD_BACKEND=supabase.
-- Run once in the Supabase SQL editor. The app connects with the service
-- role key from the server only, so row level security stays on with no
-- policies: the anon key can read nothing.

create table if not exists board_items (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists board_links (
  id text primary key,
  from_id text not null references board_items(id) on delete cascade,
  to_id text not null references board_items(id) on delete cascade,
  color text not null default 'red'
);

create table if not exists board_files (
  id text primary key,
  name text not null,
  mime text not null,
  size bigint not null,
  created_at timestamptz not null default now()
);

create table if not exists board_meta (
  key text primary key,
  value text not null
);

alter table board_items enable row level security;
alter table board_links enable row level security;
alter table board_files enable row level security;
alter table board_meta enable row level security;

-- Private bucket for photos and files.
insert into storage.buckets (id, name, public)
values ('board-files', 'board-files', false)
on conflict (id) do nothing;
