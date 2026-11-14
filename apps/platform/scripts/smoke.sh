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

for p in /login /events /events/new "/events/$EID" /admin/users /admin/devices /account; do
  code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE$p"); [ "$code" = 200 ] || fail "page $p $code"
done
echo "ok  pages render"

# ---------------------------------------------------------------- Phase 2: files + receiver sync
WORK=$(mktemp -d)
trap 'rm -f "$JAR"; rm -rf "$WORK"' EXIT
printf '%%PDF-1.4\nsmoke\n%%%%EOF\n' > "$WORK/agenda.pdf"
python3 -c "import os,sys; sys.stdout.buffer.write(b'\x00\x00\x00\x18ftypmp42' + os.urandom(60*1024*1024))" > "$WORK/intro.mp4"
up() { curl -s -b "$JAR" -H "content-type: application/octet-stream" --data-binary "@$2" "$BASE$1?filename=$(basename "$2")"; }

PDF_ID=$(up "/api/events/$EID/files" "$WORK/agenda.pdf" | pyget 'd["file"]["id"]')
START=$(date +%s)
VID_JSON=$(up "/api/events/$EID/files" "$WORK/intro.mp4")
VID_ID=$(echo "$VID_JSON" | pyget 'd["file"]["id"]')
LOCAL_SHA=$(shasum -a 256 "$WORK/intro.mp4" | cut -d' ' -f1)
[ "$(echo "$VID_JSON" | pyget 'd["file"]["current"]["sha256"]')" = "$LOCAL_SHA" ] || fail "server checksum differs"
echo "ok  uploaded 60 MB video in $(( $(date +%s) - START ))s, checksum matches"

code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -H "content-type: application/octet-stream" --data-binary "@$WORK/agenda.pdf" "$BASE/api/events/$EID/files?filename=renamed.mp4")
[ "$code" = 415 ] || fail "type validation $code"
echo "ok  mismatched content rejected"

curl -s -o /dev/null -b "$JAR" "${H[@]}" -X PUT -d "{\"fileIds\":[\"$VID_ID\",\"$PDF_ID\"]}" "$BASE/api/events/$EID/items/$I1/files"
[ "$(curl -s -b "$JAR" "$BASE/api/events/$EID" | pyget '",".join(d["items"][0]["fileIds"])')" = "$VID_ID,$PDF_ID" ] || fail "item files"
echo "ok  files assigned to program item"

DEV=$(curl -s -b "$JAR" "${H[@]}" -d '{"name":"Smoke test receiver"}' "$BASE/api/devices")
TOKEN=$(echo "$DEV" | pyget 'd["token"]')
echo "ok  device registered"

RECV="$(cd "$(dirname "$0")/../../receiver" && pwd)"
export RESONANCE_CONFIG="$WORK/receiver.json" RESONANCE_DATA_DIR="$WORK/Resonance"
rx() { (cd "$RECV" && ./node_modules/.bin/tsx src/cli.ts "$@"); }
rx configure --url "$BASE" --token "$TOKEN" --data-dir "$WORK/Resonance" >/dev/null || fail "receiver configure"
if rx sync "$EID" > "$WORK/sync.log" 2>&1; then fail "unassigned device must not sync"; fi
grep -q "not assigned" "$WORK/sync.log" || { cat "$WORK/sync.log"; fail "unassigned error message"; }
echo "ok  unassigned device refused"
DEV_ID=$(echo "$DEV" | pyget 'd["device"]["id"]')
curl -s -o /dev/null -b "$JAR" "${H[@]}" -X PUT -d "{\"deviceIds\":[\"$DEV_ID\"]}" "$BASE/api/events/$EID/devices"
echo "ok  device assigned to event"
rx sync "$EID" > "$WORK/sync.log" || { cat "$WORK/sync.log"; fail "receiver sync"; }
grep -q "Done: 2/2 files ready" "$WORK/sync.log" || { cat "$WORK/sync.log"; fail "sync summary"; }
LOCAL_VID=$(ls "$WORK/Resonance/Events/$EID/videos/")
[ "$(shasum -a 256 "$WORK/Resonance/Events/$EID/videos/$LOCAL_VID" | cut -d' ' -f1)" = "$LOCAL_SHA" ] || fail "local copy checksum"
echo "ok  receiver synced into Events/$EID/{videos,documents}, checksums verified"

SYNCED=$(curl -s -b "$JAR" "$BASE/api/events/$EID/files" | pyget 'sum(1 for f in d["files"] for s in f["sync"] if s["status"]=="synced" and s["isCurrent"])')
[ "$SYNCED" = 2 ] || fail "platform sync status $SYNCED"
echo "ok  platform shows both files synced on the device"

rx sync "$EID" | grep -q "0 downloaded" || fail "resync should download nothing"
echo "ok  re-sync downloads nothing"

printf 'tampered' >> "$WORK/Resonance/Events/$EID/documents/"*.pdf
if rx verify "$EID" > "$WORK/verify.log"; then fail "verify should fail after tampering"; fi
grep -q "corrupted" "$WORK/verify.log" || fail "verify output"
echo "ok  offline verify detects tampering"
rx sync "$EID" | grep -q "1 downloaded" || fail "repair sync"
rx verify "$EID" | grep -q "^READY" || fail "verify after repair"
echo "ok  sync repairs the corrupted file; event READY"

# ---------------------------------------------------------------- Phase 3: receiver service
LINK_ID=$(curl -s -b "$JAR" "${H[@]}" -d '{"title":"Live poll","url":"https://example.com/poll"}' "$BASE/api/events/$EID/links" | pyget 'd["file"]["id"]')
[ -n "$LINK_ID" ] || fail "create web link"
echo "ok  web link added"
rm -rf "$WORK/Resonance/Events"   # prove the service syncs assigned events by itself
(cd "$RECV" && exec ./node_modules/.bin/tsx src/cli.ts serve --port 7432 > "$WORK/serve.log" 2>&1) &
SERVE_PID=$!
trap 'kill $SERVE_PID 2>/dev/null; rm -f "$JAR"; rm -rf "$WORK"' EXIT
ONLINE=""
for i in $(seq 1 60); do
  ONLINE=$(curl -s -b "$JAR" "$BASE/api/events/$EID" | pyget '"yes" if d["devices"] and d["devices"][0]["online"] and any(e["syncedFiles"] == 3 for e in (d["devices"][0]["lastStatus"] or {}).get("events", [])) else ""' 2>/dev/null || true)
  [ "$ONLINE" = yes ] && break; sleep 1
done
[ "$ONLINE" = yes ] || { cat "$WORK/serve.log"; fail "receiver heartbeat / auto-sync"; }
curl -s -b "$JAR" "$BASE/api/events/$EID" | pyget '"ok  workspace: receiver online, control at %s, event ready=%s, files incl. link synced=%s" % (d["devices"][0]["controlUrls"], [e["ready"] for e in d["devices"][0]["lastStatus"]["events"] if e["id"]==d["event"]["id"]], [e["syncedFiles"] for e in d["devices"][0]["lastStatus"]["events"] if e["id"]==d["event"]["id"]])'
PIN=$(grep -o "Pairing PIN: [0-9]*" "$WORK/serve.log" | grep -o "[0-9]*$")
CTL=$(curl -s -H "content-type: application/json" -d "{\"pin\":\"$PIN\",\"name\":\"smoke\"}" http://127.0.0.1:7432/api/pair | pyget 'd["token"]')
curl -s -H "authorization: Bearer $CTL" "http://127.0.0.1:7432/api/events/$EID" | pyget 'd["event"]["title"]' >/dev/null || fail "paired controller access"
code=$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:7432/api/state); [ "$code" = 401 ] || fail "unpaired access $code"
echo "ok  tablet pairing with PIN; unpaired access refused"
kill $SERVE_PID

echo "SMOKE TEST PASSED"
