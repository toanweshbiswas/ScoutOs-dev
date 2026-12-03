#!/usr/bin/env bash
# Oracle Cloud VM bootstrap for SapienOs: Postgres 17 + Node 22 + nginx + the web app.
# Run ON the VM (Ubuntu 22.04). Review before running; it asks for a few values up top.
# It is idempotent-ish but meant for a fresh VM. Nothing here touches Supabase.
set -euo pipefail

# ── values to set ─────────────────────────────────────────────────────────────
APP_DOMAIN="${APP_DOMAIN:-}"                 # e.g. app.example.com (DNS must point here before certbot)
DB_NAME="${DB_NAME:-sapienos}"
DB_APP_USER="${DB_APP_USER:-sapienos}"
DB_APP_PASS="${DB_APP_PASS:?set DB_APP_PASS (letters+numbers)}"       # app's Postgres password
PS_ROLE_PASS="${PS_ROLE_PASS:?set PS_ROLE_PASS}"                      # powersync_role password
REPO_URL="${REPO_URL:-https://github.com/toanweshbiswas/SapienOs.ai.git}"
APP_DIR="${APP_DIR:-/opt/sapienos}"
# ──────────────────────────────────────────────────────────────────────────────

echo "== system packages =="
sudo apt-get update -y
sudo apt-get install -y curl ca-certificates gnupg git nginx

echo "== PostgreSQL 17 =="
sudo install -d /usr/share/postgresql-common/pgdg
sudo curl -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc --fail https://www.postgresql.org/media/keys/ACCC4CF8.asc
. /etc/os-release
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" | sudo tee /etc/apt/sources.list.d/pgdg.list
sudo apt-get update -y
sudo apt-get install -y postgresql-17

echo "== Postgres config: logical replication for PowerSync =="
PGCONF="/etc/postgresql/17/main/postgresql.conf"
sudo sed -i "s/^#*wal_level.*/wal_level = logical/" "$PGCONF"
sudo sed -i "s/^#*max_replication_slots.*/max_replication_slots = 10/" "$PGCONF"
sudo sed -i "s/^#*max_wal_senders.*/max_wal_senders = 10/" "$PGCONF"
# Listen for PowerSync (lock down pg_hba to PowerSync's IPs + localhost after you have them).
sudo sed -i "s/^#*listen_addresses.*/listen_addresses = '*'/" "$PGCONF"
sudo systemctl restart postgresql

echo "== database + roles =="
sudo -u postgres psql <<SQL
do \$\$ begin if not exists (select from pg_roles where rolname='${DB_APP_USER}') then create role ${DB_APP_USER} login password '${DB_APP_PASS}'; end if; end \$\$;
select 'create database ${DB_NAME} owner ${DB_APP_USER}' where not exists (select from pg_database where datname='${DB_NAME}')\gexec
do \$\$ begin if not exists (select from pg_roles where rolname='powersync_role') then create role powersync_role with replication bypassrls login password '${PS_ROLE_PASS}'; end if; end \$\$;
\c ${DB_NAME}
grant select on all tables in schema public to powersync_role;
alter default privileges in schema public grant select on tables to powersync_role;
SQL

echo "== Node 22 + pnpm =="
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
sudo corepack enable
sudo corepack prepare pnpm@11.25.0 --activate

echo "== app checkout + build =="
sudo mkdir -p "$APP_DIR" && sudo chown "$USER" "$APP_DIR"
[ -d "$APP_DIR/.git" ] || git clone "$REPO_URL" "$APP_DIR"
cd "$APP_DIR"
pnpm install --frozen-lockfile
# .env.local is written separately (see migrate-data.sh / the runbook). Then:
#   pnpm --filter web db:migrate      # runs migrations WITH the local-auth-shim (creates auth schema)
#   pnpm --filter web build
#   pnpm --filter agent-runner build  # the VM sync runner bundle (scoutos-agent.service, below)
# For the VM runner, .env.local also needs: LINKEDIN_COOKIE_KEY (a long random string) and VM_SYNC_ENABLED=1.

echo "== systemd service =="
sudo tee /etc/systemd/system/sapienos.service >/dev/null <<UNIT
[Unit]
Description=SapienOs web
After=network.target postgresql.service
[Service]
WorkingDirectory=${APP_DIR}/apps/web
ExecStart=/usr/bin/pnpm start
Restart=always
Environment=NODE_ENV=production
User=${USER}
[Install]
WantedBy=multi-user.target
UNIT

echo "== systemd service: VM sync runner =="
# Runs the sync agent server-side for users whose Mac is offline. Gated by VM_SYNC_ENABLED in .env.local
# (0/unset = it syncs nobody), so it is safe to install enabled and flip on later. Needs LINKEDIN_COOKIE_KEY.
sudo tee /etc/systemd/system/scoutos-agent.service >/dev/null <<UNIT
[Unit]
Description=SapienOs VM sync runner (syncs users whose Mac is offline)
After=network.target postgresql.service sapienos.service
[Service]
WorkingDirectory=${APP_DIR}/apps/agent-runner
ExecStart=/usr/bin/env node ${APP_DIR}/apps/agent-runner/dist/index.js
EnvironmentFile=${APP_DIR}/apps/web/.env.local
Environment=NODE_ENV=production
Restart=always
RestartSec=5
User=${USER}
[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload

echo "== nginx reverse proxy =="
sudo tee /etc/nginx/sites-available/sapienos >/dev/null <<NGINX
server {
  listen 80;
  server_name ${APP_DOMAIN};
  location / { proxy_pass http://127.0.0.1:3200; proxy_set_header Host \$host; proxy_set_header X-Forwarded-For \$remote_addr; proxy_set_header X-Forwarded-Proto \$scheme; }
}
NGINX
sudo ln -sf /etc/nginx/sites-available/sapienos /etc/nginx/sites-enabled/sapienos
sudo nginx -t && sudo systemctl reload nginx

echo
echo "Next: write apps/web/.env.local (incl. LINKEDIN_COOKIE_KEY and VM_SYNC_ENABLED for the VM runner),"
echo "run db:migrate + build (web and agent-runner), then:"
echo "  sudo systemctl enable --now sapienos"
echo "  sudo systemctl enable --now scoutos-agent   # VM sync runner (no-op until VM_SYNC_ENABLED=1)"
echo "  sudo apt-get install -y certbot python3-certbot-nginx && sudo certbot --nginx -d ${APP_DOMAIN}"
