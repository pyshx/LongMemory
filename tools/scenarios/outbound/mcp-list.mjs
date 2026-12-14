// usage: node mcp-list.mjs <cli.js> [mcp flags...]
// Starts `longmemory mcp` with this process's env, lists tools, and calls the tool named in
// LM_CALL ({"name":..., "arguments":...}) when set. Prints one JSON line.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const [cli, ...flags] = process.argv.slice(2);
if (!cli) throw new Error('usage: node mcp-list.mjs <cli.js> [mcp flags...]');
const child = spawn('node', [cli, 'mcp', ...flags], { stdio: ['pipe', 'pipe', 'pipe'] });
let stderr = '';
child.stderr.on('data', (chunk) => { stderr += chunk; });
const pending = new Map();
createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
});
let next = 1;
const request = (method, params = {}) => new Promise((done, fail) => {
    const id = next++;
    const timer = setTimeout(() => fail(new Error(`${method} timed out; stderr: ${stderr}`)), 20_000);
    pending.set(id, (message) => { clearTimeout(timer); done(message); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
});
const exited = new Promise((done) => child.on('close', (code) => done(code)));
const result = await Promise.race([
    (async () => {
        await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'lane', version: '1' } });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
        const names = (await request('tools/list')).result.tools.map((tool) => tool.name).sort();
        const call = process.env.LM_CALL ? await request('tools/call', JSON.parse(process.env.LM_CALL)) : undefined;
        return { tools: names.length, has_sync_connector: names.includes('longmemory_sync_connector'), names, call: call && (call.error ?? call.result) };
    })(),
    exited.then((code) => ({ exited_before_reply: code })),
]);
child.stdin.end();
child.kill();
await exited;
console.log(JSON.stringify({ ...result, stderr: stderr.trim() }));
