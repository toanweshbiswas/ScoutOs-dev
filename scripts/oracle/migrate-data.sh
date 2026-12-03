#!/usr/bin/env bash
# Move data from Supabase to the Oracle Postgres. Run where both are reachable (e.g. the VM).
# Needs: SUPABASE_DB_URL (Supabase → Connect → Session pooler/direct) and the local Oracle DB.
# Safe: pg_dump is read-only on the source; nothing is dropped on Supabase.
set -euo pipefail

SUPABASE_DB_URL="${SUPABASE_DB_URL:?set SUPABASE_DB_URL (the SapienOs Supabase connection string)}"
ORACLE_DB_URL="${ORACLE_DB_URL:?set ORACLE_DB_URL (e.g. postgres://sapienos:PASS@localhost:5432/sapienos)}"
APP_DIR="${APP_DIR:-/opt/sapienos}"
DUMP_DIR="${DUMP_DIR:-$HOME/sapienos-dump}"
mkdir -p "$DUMP_DIR"

echo "== 1. create the schema on Oracle (migrations + local-auth-shim creates the auth schema) =="
cd "$APP_DIR"
# db:migrate applies apps/web/db/migrations in order; with no Supabase it includes the auth shim.
DATABASE_URL="$ORACLE_DB_URL" pnpm --filter web db:migrate

echo "== 2. dump Supabase public data (data only; schema already created above) =="
pg_dump "$SUPABASE_DB_URL" --data-only --no-owner --no-privileges \
  --schema=public --exclude-table-data='public.schema_migrations' \
  -f "$DUMP_DIR/public-data.sql"

echo "== 3. dump the user id+email map from Supabase auth.users =="
psql "$SUPABASE_DB_URL" -At -F$'\t' -c "select id, email from auth.users" > "$DUMP_DIR/users.tsv"

echo "== 4. load users into the Oracle auth shim (preserve ids so user_id refs stay valid) =="
psql "$ORACLE_DB_URL" -c "create table if not exists auth.users (id uuid primary key, email text unique)"
while IFS=$'\t' read -r id email; do
  [ -z "$id" ] && continue
  psql "$ORACLE_DB_URL" -c "insert into auth.users (id, email) values ('$id', '$email') on conflict (id) do nothing"
done < "$DUMP_DIR/users.tsv"

echo "== 5. load the public data into Oracle =="
# Defer FK checks during bulk load.
psql "$ORACLE_DB_URL" -c "set session_replication_role = replica" -f "$DUMP_DIR/public-data.sql" -c "set session_replication_role = default"

echo "== 6. avatars: pull from Supabase Storage to local disk =="
SUPABASE_URL="${SUPABASE_URL:?set SUPABASE_URL for avatar download}" SUPABASE_SECRET_KEY="${SUPABASE_SECRET_KEY:?set SUPABASE_SECRET_KEY}" DATABASE_URL="$ORACLE_DB_URL" pnpm --filter web avatars:download

echo
echo "Done. Verify row counts match:"
echo "  psql \"$SUPABASE_DB_URL\" -c 'select count(*) from contacts'"
echo "  psql \"$ORACLE_DB_URL\"   -c 'select count(*) from contacts'"
