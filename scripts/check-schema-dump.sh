#!/usr/bin/env bash
# db/schema.sql 是 bot 測試建表用的 schema，必須等於 admin/database/migrations 建出來的結果。
#
#   bash scripts/check-schema-dump.sh          比對，不一樣回非 0
#   bash scripts/check-schema-dump.sh --write  重產 db/schema.sql
#
# 對象是已經跑過 migration 的 Postgres 容器：預設是 docker-compose.dev.yml 的 db
# （換 project 名用 COMPOSE_PROJECT_NAME），或用 DB_CONTAINER 指定容器。
# pg_dump 一律用容器裡的那支，本機和 CI 的版本才會一致。
set -euo pipefail
cd "$(dirname "$0")/.."

container="${DB_CONTAINER:-}"
if [ -z "$container" ]; then
  container="$(docker compose -f docker-compose.dev.yml ps -q db)"
fi
if [ -z "$container" ]; then
  echo "找不到 db 容器：先起 docker compose 的 db，或設 DB_CONTAINER" >&2
  exit 1
fi

dump="$(mktemp)"
trap 'rm -f "$dump"' EXIT

# 濾掉的行：
#   \restrict、\unrestrict：key 每次都是亂數，而且是 psql 專用指令，濾掉後一般的 SQL client 也能執行
#   Dumped from／by：版本號
#   set_config('search_path', '')：會留在執行 schema.sql 的那條連線上；dump 裡的名稱都帶 public.，不需要它
docker exec "$container" pg_dump -U dobby -d dobby --schema-only --no-owner --no-privileges |
  grep -Ev "^(\\\\(un)?restrict |-- Dumped (from|by) |SELECT pg_catalog\.set_config\('search_path')" >"$dump"

if [ "${1:-}" = "--write" ]; then
  cat "$dump" >db/schema.sql
  echo "已寫入 db/schema.sql"
elif diff -u db/schema.sql "$dump"; then
  echo "db/schema.sql 與 migration 一致"
else
  echo "db/schema.sql 與 migration 不一致。改了 migration 的話，跑 bash scripts/check-schema-dump.sh --write 重產。" >&2
  exit 1
fi
