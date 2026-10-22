-- Defence in depth: the app never reads or writes through Supabase's public data API (PostgREST). Every query
-- goes through this server (as the table owner), and PowerSync uses its own replication role. So the API's
-- roles (anon: the public key; authenticated: a Supabase sign-in token) get no access to the app's tables at
-- all, instead of relying on row-level security alone. RLS stays on as well.
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema public from %I', r);
      execute format('revoke all on all sequences in schema public from %I', r);
      execute format('revoke all on all functions in schema public from %I', r);
      execute format('alter default privileges in schema public revoke all on tables from %I', r);
      execute format('alter default privileges in schema public revoke all on sequences from %I', r);
      execute format('alter default privileges in schema public revoke all on functions from %I', r);
    end if;
  end loop;
end $$;
