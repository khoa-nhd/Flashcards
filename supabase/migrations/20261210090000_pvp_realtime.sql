-- Schema version 24: duels follow each other live.
--
-- The duel page used to ask the server for the match every second. Now the
-- browser listens to its own match row over Supabase Realtime (Postgres
-- Changes), so the other player's health changes the moment they answer.
-- What reaches the browser is what the row's select policy
-- (pvp_matches_select: the two players only) lets through; the server stays
-- the referee. Run once, after version 23. Every statement can be run again.

create or replace function public.app_schema_version() returns integer
language sql
stable
security invoker
set search_path = ''
as $$ select 24 $$;

-- Realtime sends the whole new row (state, version, finished_at) with each update.
alter table public.pvp_matches replica identity full;

-- Added to the publication only where it exists (a hosted project has it; a plain Postgres does not).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'pvp_matches'
     ) then
    alter publication supabase_realtime add table public.pvp_matches;
  end if;
end
$$;
