#!/bin/zsh
# Runs the web app (http://localhost:3200) as a macOS background service: starts at login, restarts if it
# crashes, and keeps running whether or not a terminal or Claude session is open.
#
#   scripts/mac-service.sh install         # build, then create + start the service (production build)
#   scripts/mac-service.sh install --dev   # same, but run the development server (slower, live reload)
#   scripts/mac-service.sh rebuild         # after code changes: stop, build, start
#   scripts/mac-service.sh status          # is it running, does it answer
#   scripts/mac-service.sh logs            # follow the log
#   scripts/mac-service.sh restart         # after changing .env.local
#   scripts/mac-service.sh uninstall       # stop it and remove it
#
# The production build runs with LOCAL_MODE=1: still the embedded database and email-only dev sign-in, which
# the app only allows on localhost. A hosted deployment (Netlify + Supabase) replaces this service later.
set -euo pipefail

LABEL="com.meshclone.web"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WEB="$ROOT/apps/web"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/mesh-clone-web.log"
MODE_FILE="$HOME/Library/Application Support/mesh-clone-web.mode"
PORT=3200
DOMAIN="gui/$(id -u)"

pnpm_bin="$(command -v pnpm || true)"
node_bin="$(command -v node || true)"

answers() { curl -s -o /dev/null -w "%{http_code}" --max-time 5 "http://localhost:$PORT/login" 2>/dev/null || true; }

stop_service() {
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  for _ in {1..40}; do
    lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1 || break
    sleep 0.5
  done
  # Stopping the service stops pnpm, but the Next.js server it started can outlive it and keep the embedded
  # database open (the database allows one server at a time). Stop anything still holding it.
  local held
  held="$(lsof -t +D "$WEB/.pglite" 2>/dev/null | sort -u || true)"
  if [[ -n "$held" ]]; then
    kill -TERM ${=held} 2>/dev/null || true
    sleep 3
    held="$(lsof -t +D "$WEB/.pglite" 2>/dev/null | sort -u || true)"
    [[ -n "$held" ]] && kill -KILL ${=held} 2>/dev/null || true
  fi
}

build_app() {
  echo "building the production version…"
  if ! (cd "$WEB" && "$pnpm_bin" exec next build) >"$LOG.build" 2>&1; then
    echo "build failed, see $LOG.build" >&2
    tail -n 20 "$LOG.build" >&2
    exit 1
  fi
  echo "built"
}

start_service() {
  launchctl bootstrap "$DOMAIN" "$PLIST"
  launchctl enable "$DOMAIN/$LABEL"
  echo "waiting for http://localhost:$PORT …"
  for _ in {1..90}; do
    [[ "$(answers)" == "200" ]] && { echo "up"; return 0; }
    sleep 1
  done
  echo "not answering yet; see: $0 logs" >&2
  return 1
}

write_plist() {
  local mode="$1" args envs
  if [[ "$mode" == "dev" ]]; then
    args="<string>dev</string><string>-p</string><string>$PORT</string>"
    envs="<key>NODE_ENV</key><string>development</string>"
  else
    args="<string>start</string><string>-p</string><string>$PORT</string>"
    envs="<key>NODE_ENV</key><string>production</string><key>LOCAL_MODE</key><string>1</string>"
  fi
  cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$pnpm_bin</string><string>exec</string><string>next</string>$args</array>
  <key>WorkingDirectory</key><string>$WEB</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(dirname "$node_bin"):$(dirname "$pnpm_bin"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>NEXT_TELEMETRY_DISABLED</key><string>1</string>
    $envs
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF
  plutil -lint "$PLIST" >/dev/null
}

case "${1:-}" in
  install)
    [[ -n "$pnpm_bin" && -n "$node_bin" ]] || { echo "pnpm/node not found on PATH" >&2; exit 1; }
    [[ -f "$WEB/.env.local" ]] || { echo "missing $WEB/.env.local (copy .env.example and fill it in)" >&2; exit 1; }
    if lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1 && ! launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
      echo "port $PORT is already in use by another process; stop it first (the database allows one server at a time)" >&2
      exit 1
    fi
    mode="prod"
    [[ "${2:-}" == "--dev" ]] && mode="dev"
    mkdir -p "$HOME/Library/LaunchAgents" "$(dirname "$LOG")" "$(dirname "$MODE_FILE")"
    stop_service
    [[ "$mode" == "prod" ]] && build_app
    write_plist "$mode"
    echo "$mode" >"$MODE_FILE"
    echo "installed $LABEL ($mode)"
    start_service
    ;;
  rebuild)
    [[ -f "$PLIST" ]] || { echo "not installed; run: $0 install" >&2; exit 1; }
    if [[ "$(cat "$MODE_FILE" 2>/dev/null || echo dev)" == "dev" ]]; then
      echo "dev mode reloads code by itself; nothing to rebuild"
      exit 0
    fi
    stop_service
    build_app
    start_service
    ;;
  uninstall)
    stop_service
    rm -f "$PLIST" "$MODE_FILE"
    echo "removed $LABEL (log kept at $LOG)"
    ;;
  restart)
    launchctl kickstart -k "$DOMAIN/$LABEL"
    echo "restarted $LABEL"
    ;;
  status)
    if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
      pid="$(launchctl print "$DOMAIN/$LABEL" | awk '/^\tpid =/ {print $3}')"
      echo "service: loaded${pid:+ (pid $pid)} · mode: $(cat "$MODE_FILE" 2>/dev/null || echo dev)"
    else
      echo "service: not installed"
    fi
    echo "http://localhost:$PORT/login → $(answers)"
    ;;
  logs)
    tail -n 50 -f "$LOG"
    ;;
  *)
    echo "usage: $0 install [--dev]|rebuild|status|logs|restart|uninstall" >&2
    exit 2
    ;;
esac
