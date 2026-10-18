#!/bin/sh
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$ROOT" || exit 1

sh start.sh &
SERVER_PID=$!
stop_server() {
	kill "$SERVER_PID" 2>/dev/null || true
	wait "$SERVER_PID" 2>/dev/null || true
}
trap stop_server EXIT HUP INT TERM

printf '%s\n' 'Starting Still. This window will stay open while it runs.'
n=0
while [ "$n" -lt 30 ]; do
	if curl -fsS http://127.0.0.1:8765/api/health >/dev/null 2>&1; then
		open http://127.0.0.1:8765/
		printf '\n%s\n' 'Still is open in your browser. Close this window or press Control+C to stop it.'
		wait "$SERVER_PID"
		exit $?
	fi
	if ! kill -0 "$SERVER_PID" 2>/dev/null; then
		wait "$SERVER_PID"
		exit $?
	fi
	sleep 1
	n=$((n + 1))
done
printf '%s\n' 'Still did not start within 30 seconds. Check that Python 3.10 or newer is installed.' >&2
exit 1
