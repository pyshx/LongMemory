#!/bin/sh
# usage: tools/perf/rounds.sh <trunk checkout> <head checkout> <out.jsonl> [rounds=5]
# Runs read-latency.mjs on trunk and head in interleaved rounds, then compares the medians.
set -e
here=$(cd "$(dirname "$0")" && pwd)
trunk=$1
head=$2
out=$3
rounds=${4:-5}
[ -n "$trunk" ] && [ -n "$head" ] && [ -n "$out" ] || { echo "usage: $0 <trunk> <head> <out.jsonl> [rounds]" >&2; exit 2; }
: > "$out"
echo "start $(uptime)" > "$out.load"
round=1
while [ "$round" -le "$rounds" ]; do
  for side in trunk head; do
    eval dir=\$$side
    node "$here/read-latency.mjs" "$dir" 200 | sed "s/^{/{\"round\":$round,\"side\":\"$side\",/" >> "$out"
  done
  round=$((round + 1))
done
echo "end $(uptime)" >> "$out.load"
node -e '
const rows = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse);
const med = (v) => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };
for (const r of rows) console.log(`round ${r.round} ${r.side.padEnd(5)} signed=${r.signed_approval} recall ${r.recall.median_ms.toFixed(3)} ms (${r.recall.ok}/${r.calls} ok)  match_skills ${r.match_skills.median_ms.toFixed(3)} ms (${r.match_skills.ok}/${r.calls} held a skill)`);
for (const tool of ["recall", "match_skills"]) {
  const t = med(rows.filter((r) => r.side === "trunk").map((r) => r[tool].median_ms));
  const h = med(rows.filter((r) => r.side === "head").map((r) => r[tool].median_ms));
  console.log(`${tool}: trunk ${t.toFixed(3)} head ${h.toFixed(3)} ratio ${(h / t).toFixed(3)} ${h / t <= 1.15 ? "PASS" : "FAIL"}`);
}' "$out"
cat "$out.load"
