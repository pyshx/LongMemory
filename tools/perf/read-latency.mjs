// Median latency of the longmemory_recall and longmemory_match_skills MCP tool handlers, called
// in-process through the runtime the server uses, on a sqlite db of 1000 memories and 20 active skills.
// usage: node tools/perf/read-latency.mjs <checkout with dist/> [calls=200]
// On a checkout with signed approval, the skills are approved with a software P-256 key that a
// shared project manager trusts; on one without it, created skills are active already.
import { createSign, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(process.argv[2] ?? '.');
const calls = Number(process.argv[3] ?? 200);
const load = (path) => import(pathToFileURL(join(root, 'dist', path)).href);

const { create_longmemory_mcp } = await load('mcp/mcp_server.js');
const { mcp_project_cache } = await load('mcp/runtime.js');
const { project_memory } = await load('core/project/project_memory.js');
const signed_approval = existsSync(join(root, 'dist/core/security/approval.js'));

const dir = mkdtempSync(join(tmpdir(), 'lm-read-latency-'));
const project_id = 'bench';
const project_cache = new mcp_project_cache();
const { server, runtime } = create_longmemory_mcp({ db_path: join(dir, 'bench.db'), project_id, project_cache, cwd: dir });

let operator = null;
if (signed_approval) {
    const { key_id_of, key_verifier, canonical_payload } = await load('core/security/approval.js');
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const key = { key_id: key_id_of(publicKey), public_key: publicKey };
    const sign = async ({ payload }) => ({
        key_id: key.key_id,
        der_base64: createSign('sha256').update(canonical_payload(payload), 'utf8').sign({ key: privateKey, dsaEncoding: 'der' }).toString('base64'),
    });
    operator = { sign, verifier: key_verifier(key) };
    await project_cache.create(runtime.memory, project_id, async () => {
        const manager = new project_memory({ memory: runtime.memory, tenant_id: 'default', project_id, name: project_id, verifier: operator.verifier });
        await manager.createProject({ tenant_id: 'default', project_id, name: project_id, description: `LongMemory project ${project_id}` });
        return manager;
    });
}
const project = await runtime.project(project_id, { create: true });

const tool = (name) => {
    const registered = server._registeredTools[name];
    return async (args) => {
        const parsed = await server.validateToolInput(registered, args, name);
        const result = await registered.handler(parsed, {});
        if (result.isError) throw new Error(`${name} failed: ${result.content?.[0]?.text}`);
        return result.content[0].text;
    };
};

const topics = ['deploy', 'billing', 'search', 'auth', 'cache', 'queue', 'invoice', 'schema', 'backup', 'metrics',
    'release', 'login', 'export', 'import', 'webhook', 'quota', 'audit', 'session', 'index', 'storage'];
const ingest = tool('longmemory_ingest');
for (let i = 0; i < 1000; i += 1) {
    const topic = topics[i % topics.length];
    await ingest({ project_id, text: `Note ${i} about the ${topic} service: run step ${i % 7} before the ${topic} check on day ${i % 31}.`, source: 'bench' });
}
for (const topic of topics) {
    const skill = await project.createSkill(project_id, {
        name: `${topic} runbook`, description: `How to handle the ${topic} service safely`,
        triggers: [`${topic} incident`], instructions: [`Check the ${topic} dashboard`, `Page the ${topic} owner`],
    });
    if (operator) await project.approveChange(project_id, { kind: 'skill', op: 'approve', skill_id: skill.skill_id }, operator.sign);
}
const active = await project.listSkills(project_id);
if (active.length !== topics.length || active.some((skill) => skill.status !== 'active')) throw new Error(`expected ${topics.length} active skills, got ${active.length}`);

const recall = tool('longmemory_recall');
const match = tool('longmemory_match_skills');
const holds_skill = (text) => /"matches":\[\{/.test(text);

const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const time = async (run, check) => {
    for (let i = 0; i < 20; i += 1) await run(i);
    const samples = [];
    let ok = 0;
    for (let i = 0; i < calls; i += 1) {
        const started = process.hrtime.bigint();
        const text = await run(i);
        samples.push(Number(process.hrtime.bigint() - started) / 1e6);
        if (check(text)) ok += 1;
    }
    return { median_ms: median(samples), min_ms: Math.min(...samples), max_ms: Math.max(...samples), ok };
};

const recall_result = await time((i) => recall({ project_id, query: `What runs before the ${topics[i % topics.length]} check?`, mode: 'associative', token_budget: 1024 }),
    (text) => /"context":\{/.test(text) && /"items":\[\{/.test(text));
const match_result = await time((i) => match({ project_id, query: `Handle the ${topics[i % topics.length]} incident now` }), holds_skill);
process.stdout.write(`${JSON.stringify({ checkout: root, signed_approval, calls, recall: recall_result, match_skills: match_result })}\n`);
await project_cache.close();
await runtime.close?.();
rmSync(dir, { recursive: true, force: true });
