#!/usr/bin/env bash
# Serve the app on http://localhost:8000 and open it in the default browser.
#   ./start.sh             start the server and open the browser
#   ./start.sh --no-open   start the server only
#   PORT=8080 ./start.sh   use another port
cd "$(dirname "$0")" || exit 1

PORT="${PORT:-8000}"
URL="http://localhost:$PORT/"

if curl -s -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; then
  echo "Port $PORT is already in use. Open $URL, or stop the other server first."
  exit 1
fi

echo "Metronome: $URL"
if [ "$1" != "--no-open" ] && command -v open >/dev/null 2>&1; then
  ( sleep 1; open "$URL" ) &
fi
exec python3 -m http.server "$PORT" --bind 127.0.0.1
