#!/usr/bin/env bash
#
# Raise the stack the Appendix 4 test cases (TC001-TC054) run against.
#
# Every run starts from a NEW SQLite file, migrated and seeded with the
# repo's own DatabaseSeeder, so Run 1, Run 2 and Run 3 begin from the same
# register: three seeded filings, so the new permit is BIZ-2026-00004,
# its payment PAY-2026-000004 and its business permit MCB-2026-000003.
#
# Nothing here reads or writes api/database/database.sqlite. The database
# lives in TC_DIR, outside the repository, and the script refuses to run if
# DB_DATABASE points anywhere else.
#
#   TC_DIR=/path/to/scratch bash web/e2e/appendix4/stack.sh      # leave running
#
# Ports: API 127.0.0.1:8097, web 127.0.0.1:5197 (a production build served by
# `vite preview`, the way the live site serves a bundle). Override with
# TC_API_PORT / TC_WEB_PORT. Never 5173.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
API="$ROOT/api"
WEB="$ROOT/web"
TC_DIR="${TC_DIR:?set TC_DIR to a scratch folder outside the repository}"
API_PORT="${TC_API_PORT:-8097}"
WEB_PORT="${TC_WEB_PORT:-5197}"
DB="$TC_DIR/tc.sqlite"

if [ "$WEB_PORT" = "5173" ]; then echo "Refusing :5173 (live proxy)." >&2; exit 1; fi
case "$DB" in "$ROOT"/*) echo "TC_DIR must be outside the repository." >&2; exit 1;; esac
mkdir -p "$TC_DIR"

# A fresh app key every run; it is never printed.
KEY="$(php -r 'echo "base64:".base64_encode(random_bytes(32));')"
cat > "$TC_DIR/env.sh" <<ENV
export APP_NAME=BizTrack APP_ENV=local APP_DEBUG=false APP_URL=http://127.0.0.1:$API_PORT
export APP_KEY=$KEY
export DB_CONNECTION=sqlite DB_DATABASE=$DB DB_BUSY_TIMEOUT=10000
export CACHE_STORE=file SESSION_DRIVER=file QUEUE_CONNECTION=sync MAIL_MAILER=log LOG_CHANNEL=single
export FILESYSTEM_DISK=local BROADCAST_CONNECTION=log
export FRONTEND_URL=http://127.0.0.1:$WEB_PORT
export PAYMENT_GATEWAY=simulated SMS_DRIVER=log
ENV
chmod 600 "$TC_DIR/env.sh"
# shellcheck disable=SC1091
source "$TC_DIR/env.sh"
[ "$DB_DATABASE" = "$DB" ] || { echo "DB_DATABASE is not the scratch file." >&2; exit 1; }

echo "Fresh database at $DB"
rm -f "$DB" "$DB-wal" "$DB-shm"
touch "$DB"
# Uploaded files, rate-limiter and cache state from a previous run go too, so
# the five-attempt sign-in limiter starts every run at zero.
# Uploads and cache from the last run go; the tracked .gitignore files stay.
mkdir -p "$API/storage/app/private" "$API/storage/framework/cache/data"
find "$API/storage/app/private" "$API/storage/framework/cache/data" -mindepth 1 ! -name .gitignore -exec rm -rf {} +
( cd "$API" && php artisan migrate --seed --force > "$TC_DIR/migrate.log" 2>&1 )
echo "Migrated and seeded (log: $TC_DIR/migrate.log)"

echo "Building the web bundle"
( cd "$WEB" && npx vite build > "$TC_DIR/build.log" 2>&1 )

cleanup() { kill "${API_PID:-}" "${WEB_PID:-}" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

# Boundary check only (README): TC_FAKE_NOW freezes the API's clock at one
# instant, e.g. 2026-12-15T06:15:00+08:00, to see what a filing, payment and
# permit made before 8 AM Manila print. Unset for Runs 1-3.
SERVE_ENV=()
if [ -n "${TC_FAKE_NOW:-}" ]; then
  mkdir -p "$TC_DIR/clock"
  cat > "$TC_DIR/clock/clock.php" <<PHP
<?php
if ((\$now = getenv('TC_FAKE_NOW')) !== false && \$now !== '') {
    require_once '$API/vendor/autoload.php';
    \\Carbon\\Carbon::setTestNow(\\Carbon\\Carbon::parse(\$now));
    \\Carbon\\CarbonImmutable::setTestNow(\\Carbon\\CarbonImmutable::parse(\$now));
}
PHP
  echo "auto_prepend_file=$TC_DIR/clock/clock.php" > "$TC_DIR/clock/zz-clock.ini"
  # A leading ':' keeps PHP's own conf.d and adds this one.
  SERVE_ENV=("PHP_INI_SCAN_DIR=:$TC_DIR/clock" "TC_FAKE_NOW=$TC_FAKE_NOW")
  echo "API clock frozen at $TC_FAKE_NOW"
fi

( cd "$API" && env ${SERVE_ENV[@]+"${SERVE_ENV[@]}"} PHP_CLI_SERVER_WORKERS=4 php artisan serve --host 127.0.0.1 --port "$API_PORT" > "$TC_DIR/api.log" 2>&1 ) &
API_PID=$!
( cd "$WEB" && VITE_API_TARGET="http://127.0.0.1:$API_PORT" npx vite preview --port "$WEB_PORT" --strictPort --host 127.0.0.1 > "$TC_DIR/web.log" 2>&1 ) &
WEB_PID=$!

echo "API http://127.0.0.1:$API_PORT   App http://127.0.0.1:$WEB_PORT"
wait
