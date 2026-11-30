#!/usr/bin/env bash
# Local-only check of the Anchor migrations on a throwaway Postgres
# (synthetic data, never the real project).
# Usage: tests/db/run.sh   (needs PostgreSQL 15+ binaries; run as root it uses the 'postgres' user)
set -euo pipefail
BIN=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
TMP=$(mktemp -d); chmod 755 "$TMP"
RUN=""; [ "$(id -u)" = 0 ] && { chown postgres "$TMP"; RUN="su postgres -c"; }
sh_() { if [ -n "$RUN" ]; then $RUN "$1"; else sh -c "$1"; fi; }
sh_ "$BIN/initdb -D $TMP/data -A trust >/dev/null && $BIN/pg_ctl -D $TMP/data -o '-p 54340 -k $TMP' -l $TMP/log -w start >/dev/null"
trap 'sh_ "$BIN/pg_ctl -D $TMP/data -m fast stop >/dev/null"; rm -rf "$TMP"' EXIT
P="psql -h $TMP -p 54340 -U postgres -v ON_ERROR_STOP=1 -q"
$P -f "$ROOT/tests/db/stub.sql"
$P -q -c "set client_min_messages=warning" -f "$ROOT/supabase/migrations/20261201100000_anchor_p1_records.sql"
$P -q -c "set client_min_messages=warning" -f "$ROOT/supabase/migrations/20261201100000_anchor_p1_records.sql"   # idempotent
$P -f "$ROOT/tests/db/p1-records.sql" 2>&1 | sed -e "s/.*NOTICE:  //"
echo "Anchor P1 migration applied twice locally; all checks above passed"
