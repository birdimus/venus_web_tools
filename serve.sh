#!/bin/sh
# Serve the site locally and open it in the browser.
#
#   ./serve.sh              http://localhost:8000
#   ./serve.sh 9000         another port
#   ./serve.sh --lan        also reachable from other devices (phone testing)
#   ./serve.sh test         run the jsc golden tests instead
#
# The site must be served from the repo root over HTTP: asset paths are
# root-absolute and the pages are ES modules, so file:// does not work.

cd "$(dirname "$0")" || exit 1

JSC=/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc
port=8000
bind=127.0.0.1

for arg in "$@"; do
  case "$arg" in
    test) shift; exec "$JSC" -m tests/run.js -- "$@" ;;
    --lan) bind=0.0.0.0 ;;
    ''|*[!0-9]*) echo "usage: ./serve.sh [port] [--lan] | ./serve.sh test [page...]" >&2; exit 2 ;;
    *) port=$arg ;;
  esac
done

if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port $port is already in use. Try: ./serve.sh $((port + 1))" >&2
  exit 1
fi

echo "NYX Graphics at http://localhost:$port/   (Ctrl+C to stop)"
if [ "$bind" = 0.0.0.0 ]; then
  ip=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null)
  [ -n "$ip" ] && echo "On this network:  http://$ip:$port/"
fi

# Open the browser once the server answers.
(
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if curl -s -o /dev/null "http://localhost:$port/"; then open "http://localhost:$port/"; break; fi
    sleep 0.3
  done
) &

exec python3 -m http.server "$port" --bind "$bind"
