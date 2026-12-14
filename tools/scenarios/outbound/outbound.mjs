// Needs loopback TCP for the stub, so it runs outside the sandbox.
// usage: node outbound.mjs <repo root> <lane dir> <remote-off|remote-env|embed-off>
// Points the remote server or embedding URL at a local stub that counts requests, runs the
// default (no opt-in) command, then the opt-in command as a control that the stub is reachable.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';

const [root_arg, lane_arg, mode] = process.argv.slice(2);
if (!mode) throw new Error('usage: node outbound.mjs <repo root> <lane dir> <remote-off|remote-env|embed-off>');
const root = resolve(root_arg);
const lane = resolve(lane_arg);
const home = join(lane, 'home');
mkdirSync(join(home, '.config', 'longmemory'), { recursive: true });
mkdirSync(join(lane, 'tmp'), { recursive: true });
const cli = join(root, 'dist/cli/index.js');
const lister = join(root, 'tools/scenarios/outbound/mcp-list.mjs');
const fake_token = 'lm-fake-token-for-lane';

let hits = 0;
const server = createServer((req, res) => {
    hits++;
    req.resume();
    req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url?.includes('embeddings')) res.end(JSON.stringify({ data: [{ embedding: Array.from({ length: 8 }, (_, i) => i / 10) }] }));
        else { res.statusCode = 401; res.end('{"error":"unauthorized"}'); }
    });
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const stub = `http://127.0.0.1:${server.address().port}`;

const run = (args, extra) => new Promise((done) => {
    const child = spawn('node', args, { cwd: lane, env: { PATH: process.env.PATH, HOME: home, TMPDIR: join(lane, 'tmp'), ...extra } });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('close', (status) => done({ status, stdout: out.trim(), stderr: err.trim() }));
});
const report = (step, result) => {
    console.log(JSON.stringify({ step, status: result.status, stdout: result.stdout.slice(-400), stderr: result.stderr.slice(-400), stub_hits: hits }).replaceAll(fake_token, '<token>'));
    return hits;
};
const db = join(lane, 'lane.db');
let pass;
if (mode === 'remote-off' || mode === 'remote-env') {
    const env = mode === 'remote-env' ? { LONGMEMORY_SERVER_URL: stub, LONGMEMORY_TOKEN: fake_token } : {};
    if (mode === 'remote-off') writeFileSync(join(home, '.config/longmemory/client.json'), JSON.stringify({ server_url: stub, token: fake_token }), { mode: 0o600 });
    const off = await run([lister, cli, '--db', db, '--project', 'outbound'], env);
    const listed = JSON.parse(off.stdout);
    const warnings = listed.stderr.split('\n').filter((line) => line.includes('--remote')).length;
    const local = listed.tools === 15;
    console.log(JSON.stringify({ server_stderr: listed.stderr.replaceAll(fake_token, '<token>') }));
    const off_hits = report('mcp without --remote', off);
    await run([lister, cli, '--remote'], env).then((result) => report('control: mcp --remote', result));
    pass = off_hits === 0 && warnings === 1 && local && hits > 0;
    console.log(JSON.stringify({ warnings_without_remote: warnings, listed_locally: local }));
} else if (mode === 'embed-off') {
    const env = { LONGMEMORY_EMBEDDING_PROVIDER: 'openai', OPENAI_API_KEY: fake_token, LONGMEMORY_OPENAI_BASE_URL: stub, LONGMEMORY_EMBEDDING_DIMENSION: '8', LONGMEMORY_EMBEDDING_MAX_RETRIES: '0', LONGMEMORY_EMBEDDING_FALLBACK: 'none' };
    const off = await run([cli, 'ingest', 'the deploy window opens at nine', '--db', db, '--project', 'outbound', '--json'], env);
    const off_hits = report('ingest without --allow-remote-embeddings', off);
    const warned = /remote|allow-remote-embeddings/i.test(off.stderr);
    await run([cli, 'ingest', 'the release train leaves at ten', '--db', db, '--project', 'outbound', '--json', '--allow-remote-embeddings'], env)
        .then((result) => report('control: ingest --allow-remote-embeddings', result));
    pass = off.status === 0 && off_hits === 0 && warned && hits > 0;
} else throw new Error(`unknown mode ${mode}`);
console.log(JSON.stringify({ mode, pass }));
server.close();
process.exitCode = pass ? 0 : 1;
