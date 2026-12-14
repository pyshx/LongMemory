// Median latency of the longmemory_ingest MCP tool handler for a 2 KB note, called in-process through
// the runtime the server uses on a fresh sqlite db, and, where the checkout has the secret scanner,
// the scanner's own median time on the same notes.
// usage: node tools/perf/ingest-latency.mjs <checkout with dist/> [ingests=500]
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(process.argv[2] ?? '.');
const count = Number(process.argv[3] ?? 500);
const load = (path) => import(pathToFileURL(join(root, 'dist', path)).href);
const { create_longmemory_mcp } = await load('mcp/mcp_server.js');

const dir = mkdtempSync(join(tmpdir(), 'lm-ingest-latency-'));
const project_id = 'bench';
const { server, runtime } = create_longmemory_mcp({ db_path: join(dir, 'bench.db'), project_id, cwd: dir });
const registered = server._registeredTools.longmemory_ingest;

const topics = ['deploy', 'billing', 'search', 'auth', 'cache', 'queue', 'invoice', 'schema', 'backup', 'metrics'];
const note = (i) => {
    const topic = topics[i % topics.length];
    let text = `Note ${i} on the ${topic} service.`;
    for (let line = 0; text.length < 2048; line += 1) {
        text += ` Step ${line} of run ${i}: the ${topic} worker reads batch ${(i * 31 + line) % 997}, checks the token bucket, and writes the result to the ${topics[(i + line) % topics.length]} queue before day ${(i + line) % 31} ends.`;
    }
    return text.slice(0, 2048);
};
const notes = Array.from({ length: count }, (_, i) => note(i));
const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];

const ingest_ms = [];
let ok = 0;
for (const text of notes) {
    const args = await server.validateToolInput(registered, { project_id, text, source: 'bench' }, 'longmemory_ingest');
    const start = performance.now();
    const result = await registered.handler(args, {});
    ingest_ms.push(performance.now() - start);
    if (!result.isError) ok += 1;
}

let scan = null;
if (existsSync(join(root, 'dist/core/security/secret_scan.js'))) {
    const { scan_for_secrets } = await load('core/security/secret_scan.js');
    const scan_ms = [];
    let hits = 0;
    for (const text of notes) {
        const start = performance.now();
        hits += scan_for_secrets(text).length;
        scan_ms.push(performance.now() - start);
    }
    scan = { median_ms: median(scan_ms), max_ms: Math.max(...scan_ms), hits };
}

await runtime.close?.();
rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify({ ingests: count, note_bytes: Buffer.byteLength(notes[0]), ingest: { median_ms: median(ingest_ms), ok }, scan }));
