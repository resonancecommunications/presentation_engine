#!/usr/bin/env bash
# End-to-end smoke test against a running platform server.
# Usage: BASE=http://localhost:3000 EMAIL=... PASSWORD=... scripts/smoke.sh
set -euo pipefail
BASE=${BASE:-http://localhost:3000}
JAR=$(mktemp)
trap 'rm -f "$JAR"' EXIT
H=(-H "content-type: application/json")
pyget() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }
fail() { echo "FAIL: $*"; exit 1; }

code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/health"); [ "$code" = 200 ] || fail "health $code"
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/events"); [ "$code" = 401 ] || fail "unauth $code"

curl -s -c "$JAR" "${H[@]}" -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" "$BASE/api/auth/login" | pyget 'd["user"]["email"]' >/dev/null || fail login
echo "ok  login"

DAY=$(date -u +%Y-%m-%d)
EID=$(curl -s -b "$JAR" "${H[@]}" -d "{\"title\":\"Smoke test $(date +%s)\",\"venue\":\"Hall A\",\"startsAt\":\"${DAY}T06:00:00Z\",\"endsAt\":\"${DAY}T12:00:00Z\"}" "$BASE/api/events" | pyget 'd["event"]["id"]')
echo "ok  create event $EID"

# Created out of order on purpose: the server must order chronologically.
for spec in "Keynote|06:10|30" "Welcome|06:00|10" "Panel|06:40|20"; do
  IFS='|' read -r n s d <<<"$spec"
  curl -s -b "$JAR" "${H[@]}" -d "{\"title\":\"$n\",\"plannedStart\":\"${DAY}T$s:00Z\",\"durationMinutes\":$d}" "$BASE/api/events/$EID/items" >/dev/null
done
ORDER=$(curl -s -b "$JAR" "$BASE/api/events/$EID/items" | pyget '",".join(i["title"] for i in d["items"])')
[ "$ORDER" = "Welcome,Keynote,Panel" ] || fail "order $ORDER"
echo "ok  schedule ordered: $ORDER"
read -r I1 I2 _ < <(curl -s -b "$JAR" "$BASE/api/events/$EID/items" | pyget '" ".join(i["id"] for i in d["items"])')

for s in in_preparation ready; do
  code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "${H[@]}" -d "{\"status\":\"$s\"}" "$BASE/api/events/$EID/status"); [ "$code" = 200 ] || fail "status $s $code"
done
echo "ok  event -> ready"

curl -s -b "$JAR" "${H[@]}" -d '{"status":"in_progress"}' "$BASE/api/events/$EID/items/$I1/status" >/dev/null
AUTO=$(curl -s -b "$JAR" "${H[@]}" -d '{"status":"in_progress"}' "$BASE/api/events/$EID/items/$I2/status" | pyget 'len(d["autoCompleted"])')
[ "$AUTO" = 1 ] || fail "auto-complete $AUTO"
echo "ok  advance auto-completed previous item"

curl -s -b "$JAR" "$BASE/api/events/$EID" | pyget '"ok  workspace: event=%s items=%s delay=%s min done=%s/%s" % (d["event"]["status"], [i["status"] for i in d["items"]], d["timeline"]["currentDelayMinutes"], d["timeline"]["completedCount"], d["timeline"]["totalCount"])'

code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "${H[@]}" -H "origin: https://evil.example" -d '{"status":"completed"}' "$BASE/api/events/$EID/status"); [ "$code" = 403 ] || fail "cross-origin $code"
echo "ok  cross-origin rejected"

for p in /login /events /events/new "/events/$EID" /admin/users; do
  code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE$p"); [ "$code" = 200 ] || fail "page $p $code"
done
echo "ok  pages render"
echo "SMOKE TEST PASSED"
