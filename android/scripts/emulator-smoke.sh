#!/usr/bin/env bash
# Launch smoke for a debug/release APK on a running emulator or device: install it, start the app, wait for the embedded
# daemon to answer HTTP, let it settle, and fail if the process died or logcat shows a fatal daemon error. It exists
# because an APK whose daemon crashed at start-up (2026-12-04) still passed every build check.
#
# Usage: emulator-smoke.sh <apk>
# Env:   SMOKE_LOG_DIR  where logcat.txt is written (default ./smoke-logs)
# Needs: adb (one device attached) and curl. Port 7000 is the daemon's port inside the device, reached through an
#        `adb forward`; nothing on the host listens on it except that forward.
set -u

APP_ID=com.turbollm
ACTIVITY=com.turbollm.app.MainActivity
DAEMON_PORT=7000
READY_TIMEOUT_S=180
SETTLE_S=20
FATAL_PATTERN='DaemonFatal|Abort message'

apk=${1:-}
if [ -z "$apk" ] || [ ! -f "$apk" ]; then
  echo "usage: $0 <apk>" >&2
  exit 2
fi
log_dir=${SMOKE_LOG_DIR:-./smoke-logs}
mkdir -p "$log_dir"
logcat_file=$log_dir/logcat.txt

save_logcat() { adb logcat -d >"$logcat_file" 2>&1 || true; }
fail() {
  echo "SMOKE FAIL: $*" >&2
  save_logcat
  exit 1
}

adb install -r "$apk" || fail "adb install failed"
adb logcat -c
adb shell am start -W -n "$APP_ID/$ACTIVITY" || fail "the activity did not start"
adb forward "tcp:$DAEMON_PORT" "tcp:$DAEMON_PORT" || fail "adb forward failed"

http_code=000
deadline=$((SECONDS + READY_TIMEOUT_S))
while [ "$SECONDS" -lt "$deadline" ]; do
  http_code=$(curl -sS -o /dev/null -m 5 -w '%{http_code}' "http://127.0.0.1:$DAEMON_PORT/" 2>/dev/null || true)
  # Any answer below 500 proves the daemon is serving (an auth redirect or 401 counts). 000 means no connection.
  if [ "$http_code" != 000 ] && [ "$http_code" -lt 500 ]; then break; fi
  sleep 2
done
if [ "$http_code" = 000 ] || [ "$http_code" -ge 500 ]; then
  fail "the daemon did not answer within ${READY_TIMEOUT_S}s (last HTTP code: $http_code)"
fi
echo "daemon answered HTTP $http_code"

sleep "$SETTLE_S"
adb shell pidof "$APP_ID" >/dev/null || fail "$APP_ID is no longer running after ${SETTLE_S}s"

save_logcat
if grep -Eq "$FATAL_PATTERN" "$logcat_file"; then
  grep -E "$FATAL_PATTERN" "$logcat_file" | head -20 >&2
  fail "logcat has a fatal daemon error (see $logcat_file)"
fi
echo "SMOKE PASS"
