#!/usr/bin/env bash
# Opens the web app in headless Chrome and checks that the main pages render.
#   bash scripts/check-pages.sh            the build in web/dist
#   bash scripts/check-pages.sh https://…/ a published copy
set -euo pipefail
cd "$(dirname "$0")/.."
url=${1:-}
tmp=$(mktemp -d)
server=
trap '[ -z "$server" ] || kill "$server" 2>/dev/null || true; rm -rf "$tmp" || true' EXIT
if [ -z "$url" ]; then
  url=http://127.0.0.1:5198/
  (cd web && exec node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 5198 --strictPort) > "$tmp/server.log" 2>&1 &
  server=$!
  for _ in $(seq 60); do curl -sf -o /dev/null "$url" && break; sleep 0.5; done
  kill -0 "$server" || { cat "$tmp/server.log"; exit 1; }
fi
chrome=${CHROME:-}
for c in google-chrome chromium '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'; do
  [ -n "$chrome" ] || chrome=$(command -v "$c" || true)
done
[ -n "$chrome" ] || { echo 'Chrome not found; set CHROME'; exit 1; }

check() { # page, text it must show
  for _ in 1 2 3; do
    "$chrome" --headless=new --disable-gpu --mute-audio --no-first-run --user-data-dir="$tmp/profile" \
      --virtual-time-budget=15000 --timeout=30000 --dump-dom "$url#/$1" > "$tmp/page.html" 2> "$tmp/chrome.log" || true
    if grep -qF "$2" "$tmp/page.html"; then echo "ok  #/$1"; return; fi
  done
  echo "#/$1 does not show: $2"; tail -5 "$tmp/chrome.log"; exit 1
}
check '' 'Your bid stays encrypted.</h1>'
check launch 'Launch a token</h1>'
check flap 'flap-demo.mp4'
check how 'How a Sotto sale works</h1>'
check replay 'A real sale, step by step</h1>'
node scripts/check-replay-page.mjs "$url"
