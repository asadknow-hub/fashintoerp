#!/bin/bash
# Runs every test against a fresh local database:
#   tests/run.sh            build, start on port 3000, run the suites
#   tests/run.sh nobuild    the same without building again
# Needs: local Postgres (user "erp", password "erp") with pgbouncer on port
# 6432, Playwright with Chromium, and a .env.local (see tests/README.md).
cd "$(dirname "$0")/.."
pkill -f "next start"; pkill -f next-server; pkill pgbouncer; sleep 1
service postgresql start >/dev/null 2>&1; sleep 3
su postgres -c "psql -q -c 'DROP DATABASE IF EXISTS fashinto' -c 'CREATE DATABASE fashinto OWNER erp'"
rm -f /var/run/pgbouncer/pgbouncer.pid
su postgres -c "pgbouncer -d /etc/pgbouncer/pgbouncer.ini" 2>/dev/null; sleep 2
set -a; . ./.env.local; set +a
export DATABASE_URL="postgres://erp:erp@127.0.0.1:6432/fashinto"
# A stand-in Shopify store on this computer (tests/e2e-shopify.js runs it).
export SHOPIFY_SHOP_DOMAIN=fashinto-test.myshopify.com SHOPIFY_CLIENT_ID=test-client \
  SHOPIFY_CLIENT_SECRET=test-secret SHOPIFY_API_BASE_URL=http://127.0.0.1:3999 SHOPIFY_STORE_WRITES=on
npm run db:migrate 2>&1 | tail -1
# Automatic safety copies of earlier runs go.
if [ -n "$MEDIA_LOCAL_DIR" ]; then rm -rf "$MEDIA_LOCAL_DIR/backups"; fi
if [ "$1" != "nobuild" ]; then npm run build 2>&1 | grep -i "error\|fail" | head; fi
mkdir -p tests/shots
(nohup npx next start -p 3000 > tests/shots/server.log 2>&1 &); sleep 6
# Only what failed is printed, then the count.
timeout 575 node tests/e2e.js 2>&1 | grep -v "^PASS" | cut -c1-1200 | tail -25
timeout 800 node tests/e2e-items.js 2>&1 | grep -v "^PASS" | cut -c1-1200 | tail -15
timeout 240 node tests/e2e-team.js 2>&1 | grep -v "^PASS" | cut -c1-1200 | tail -15
timeout 200 node tests/e2e-payouts.js 2>&1 | grep -v "^PASS" | cut -c1-1200 | tail -15
timeout 280 node tests/e2e-money.js 2>&1 | grep -v "^PASS" | cut -c1-1200 | tail -15
timeout 240 node tests/e2e-money-riders.js 2>&1 | grep -v "^PASS" | cut -c1-1200 | tail -15
timeout 200 node tests/e2e-tickets.js 2>&1 | grep -v "^PASS" | cut -c1-1200 | tail -15
timeout 240 node tests/e2e-ridenow.js 2>&1 | grep -v "^PASS" | cut -c1-1200 | tail -15
timeout 240 node tests/e2e-prints.js 2>&1 | grep -v "^PASS" | cut -c1-1200 | tail -15
timeout 300 node tests/restore-check.js 2>&1 | grep -v "^PASS" | cut -c1-1200 | tail -15
timeout 600 node tests/e2e-shopify.js 2>&1 | grep -v "^PASS" | cut -c1-1200 | tail -15
