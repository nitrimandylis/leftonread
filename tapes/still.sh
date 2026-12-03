#!/usr/bin/env bash
# Renders the README hero: four Wrapped slides from a synthetic export, never real data.
# Run from the repo root: bash tapes/still.sh
# Needs bun, python3 and playwright-cli (headless chromium). Shot at 1280x560, light theme.
set -euo pipefail
root=$(pwd)
fixtures="$root/tapes/fixtures"
rm -rf "$fixtures" && mkdir -p "$fixtures" "$root/.github/assets"

bun tapes/fixture.ts "$fixtures/export"
bun leftonread.ts ingest "$fixtures/export" --db "$fixtures/data.db" >/dev/null
bun leftonread.ts wrapped --chat maria --db "$fixtures/data.db" --out "$fixtures/wrapped.html" --no-open >/dev/null

python3 -m http.server 8799 --bind 127.0.0.1 --directory "$fixtures" >/dev/null 2>&1 &
server=$!
trap 'kill $server 2>/dev/null; wait $server 2>/dev/null; playwright-cli -s=lor-still close >/dev/null 2>&1 || true' EXIT
sleep 1

p() { playwright-cli -s=lor-still "$@" >/dev/null; }
p open "http://127.0.0.1:8799/wrapped.html#chat=marialopez_1001"
p resize 1280 560
# Keep four slides (title, who texts first, peak hour, words) and drop the page chrome.
p eval "() => {
  document.querySelectorAll('.back, h1, main > p, .slides button').forEach((n) => n.remove());
  const figures = [...document.querySelectorAll('.slides figure')];
  figures.forEach((f, i) => { if (![0, 1, 3, 5].includes(i)) f.remove(); });
  document.querySelector('main').style.padding = '40px 24px';
  document.querySelector('.slides').style.marginTop = '0';
}"
p screenshot --filename="$root/.github/assets/leftonread.png"
echo "wrote .github/assets/leftonread.png"
