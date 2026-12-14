// Time from spawning `longmemory mcp` to its first tools/list reply, on trunk and head, interleaved.
// usage: node tools/perf/mcp-start.mjs <trunk checkout> <head checkout> [starts=20]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [trunk, head] = process.argv.slice(2, 4).map((path) => resolve(path));
const starts = Number(process.argv[4] ?? 20);
if (!trunk || !head) throw new Error('usage: node tools/perf/mcp-start.mjs <trunk> <head> [starts]');
const dir = mkdtempSync(join(tmpdir(), 'lm-mcp-start-'));
const env = { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: join(dir, 'tmp') };
mkdirSync(env.HOME);
mkdirSync(env.TMPDIR);

const start_to_list = (root, side) => new Promise((done, fail) => {
    const started = process.hrtime.bigint();
    const child = spawn('node', [join(root, 'dist/cli/index.js'), 'mcp', '--db', join(dir, `${side}.db`), '--project', 'perf'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { child.kill(); fail(new Error(`${side} timed out`)); }, 30_000);
    createInterface({ input: child.stdout }).on('line', (line) => {
        const message = JSON.parse(line);
        if (message.id === 1) {
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
        } else if (message.id === 2) {
            clearTimeout(timer);
            const ms = Number(process.hrtime.bigint() - started) / 1e6;
            child.stdin.end();
            child.on('close', () => done({ ms, tools: message.result.tools.length }));
            child.kill();
        }
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'perf', version: '1' } } })}\n`);
});

const median = (values) => { const sorted = [...values].sort((a, b) => a - b); return sorted[sorted.length >> 1]; };
const samples = { trunk: [], head: [] };
const load_start = loadavg();
await start_to_list(trunk, 'trunk');
await start_to_list(head, 'head');
for (let round = 0; round < starts; round++) {
    for (const [side, root] of round % 2 ? [['head', head], ['trunk', trunk]] : [['trunk', trunk], ['head', head]]) {
        const sample = await start_to_list(root, side);
        samples[side].push(sample.ms);
        console.log(JSON.stringify({ round: round + 1, side, ms: Number(sample.ms.toFixed(1)), tools: sample.tools }));
    }
}
const t = median(samples.trunk);
const h = median(samples.head);
const ratio = h / t;
console.log(JSON.stringify({ trunk_median_ms: Number(t.toFixed(1)), head_median_ms: Number(h.toFixed(1)), ratio: Number(ratio.toFixed(3)), rule: 'head within 15% of trunk', pass: ratio <= 1.15, load_start, load_end: loadavg() }));
