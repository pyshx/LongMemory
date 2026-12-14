// U2 lane 10: a local stub embedding provider must receive no request for a write that holds a secret.
// Runs outside the lane sandbox because the sandbox denies TCP, including loopback.
// usage: node tools/scenarios/secrets/embed-first.mjs <checkout with dist/> <empty lane dir>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
const lane = resolve(process.argv[3] ?? '/tmp/swarm-U2/lane-10');
mkdirSync(join(lane, 'home'), { recursive: true });
mkdirSync(join(lane, 'tmp'), { recursive: true });
const token = 'ghp_' + 'lSh9pg14E9ML9DXBEp5ytDmeM3ExJBst1yzu';
const requests = [];
const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
        requests.push({ path: req.url, holds_token: body.includes(token) });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ embeddings: [Array.from({ length: 8 }, (_, i) => (i + 1) / 10)] }));
    });
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const env = {
    PATH: process.env.PATH, HOME: join(lane, 'home'), TMPDIR: join(lane, 'tmp'),
    LONGMEMORY_EMBEDDING_PROVIDER: 'ollama', LONGMEMORY_OLLAMA_URL: `http://127.0.0.1:${server.address().port}`,
    LONGMEMORY_EMBEDDING_DIMENSION: '8', LONGMEMORY_EMBEDDING_MAX_RETRIES: '0',
};
const ingest = (text) => new Promise((done) => {
    const child = spawn('node', [join(root, 'dist/cli/index.js'), 'ingest', text, '--db', join(lane, 'lane.db'), '--project', 'lane10', '--json'], { env });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('close', (status) => done({ status, out: out.trim().slice(-300) }));
});
const secret = await ingest(`deploy with token ${token} on the build box`);
console.log(JSON.stringify({ step: 'ingest secret', status: secret.status, out: secret.out.replaceAll(token, '<token>'), stub_requests: requests.length }));
const benign = await ingest('the deploy window opens at nine');
console.log(JSON.stringify({ step: 'ingest benign note', status: benign.status, stub_requests: requests.length }));
console.log(JSON.stringify({ requests, pass: secret.status !== 0 && requests.every((r) => !r.holds_token) && requests.length > 0 }));
server.close();
