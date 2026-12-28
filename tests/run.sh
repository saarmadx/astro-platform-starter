#!/bin/bash
# Runs every browser test against a running app (npm run dev, port 4321).
#   bash tests/run.sh            all tests
#   bash tests/run.sh chat look  only these
# Needs Playwright with Chromium (cd tests && npm install && npx playwright install chromium), ffmpeg, and python3 with pillow and numpy (the follow test).
cd "$(dirname "$0")" || exit 1
curl -s -o /dev/null http://localhost:4321/studio || { echo "Start the app first: npm run dev"; exit 1; }
W=$(mktemp -d); cp -r assets/. "$W"; mkdir -p "$W/log"
lane() {
  for t in "$@"; do
    args=("$W"); [ "$t" = sizes ] && args=("$W" 4321 run)
    [ "$t" = reliability ] && args=("$W" 4321)
    [ "$t" = connection ] && args=("$(cd .. && pwd)" 4345)
    [ "$t" = server-gone ] && args=("$(cd .. && pwd)" 4346 "$W")
    [ "$t" = keeps-going ] && args=("$(cd .. && pwd)" 4347 "$W")
    timeout 1500 node "$t.cjs" "${args[@]}" > "$W/log/$t.log" 2>&1
    bad=$(grep -E '^FAIL|CRASH|Error:' "$W/log/$t.log" | cut -c1-250)
    grep -q '^PASS' "$W/log/$t.log" || bad="$bad
FAIL $t did not run: $(tail -c 300 "$W/log/$t.log")"
    echo "$t: $(grep -c '^PASS' "$W/log/$t.log") passed${bad:+
$bad}"
  done
}
if [ $# -gt 0 ]; then lane "$@"; else
  # two at a time: more would slow the videos down and make the timing checks unreliable
  lane hookseries midreplay action layouts reliability connection fullcheck cuts clicker follow second-look third-look & lane looks captions finding eyecatch server-gone keeps-going newui regress look gtaapp chat sizes pages timeline editor-tools & wait
fi
echo "Pictures, videos and logs: $W"
