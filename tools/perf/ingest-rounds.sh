#!/bin/sh
# usage: tools/perf/ingest-rounds.sh <trunk checkout> <head checkout> <out.jsonl> [rounds=5]
# Runs ingest-latency.mjs on trunk and head in interleaved rounds, then applies the U2 perf rule.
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
    node "$here/ingest-latency.mjs" "$dir" 500 | sed "s/^{/{\"round\":$round,\"side\":\"$side\",/" >> "$out"
  done
  round=$((round + 1))
done
echo "end $(uptime)" >> "$out.load"
node -e '
const rows = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse);
const med = (v) => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };
for (const r of rows) console.log(`round ${r.round} ${r.side.padEnd(5)} ingest ${r.ingest.median_ms.toFixed(3)} ms (${r.ingest.ok}/${r.ingests} ok)${r.scan ? ` scan ${r.scan.median_ms.toFixed(3)} ms max ${r.scan.max_ms.toFixed(3)} hits ${r.scan.hits}` : ""}`);
const t = med(rows.filter((r) => r.side === "trunk").map((r) => r.ingest.median_ms));
const h = med(rows.filter((r) => r.side === "head").map((r) => r.ingest.median_ms));
const scan = med(rows.filter((r) => r.side === "head" && r.scan).map((r) => r.scan.median_ms));
const allowed = Math.max(5, t * 0.2);
console.log(`ingest: trunk ${t.toFixed(3)} head ${h.toFixed(3)} delta ${(h - t).toFixed(3)} allowed ${allowed.toFixed(3)} ${h - t <= allowed ? "PASS" : "FAIL"}`);
console.log(`scan: head median ${scan?.toFixed(3)} ms per 2 KB note ${scan < 2 ? "PASS" : "FAIL"}`);' "$out"
cat "$out.load"
