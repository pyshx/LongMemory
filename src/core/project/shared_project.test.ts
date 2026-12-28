/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/
 *
 *  cavira oss (c) 2026  -  nullure (c) 2026
 *  ----------------------------------------------------------
 *  file  : src/core/project/shared_project.test.ts
 *  usage : tests one project written by several sessions
 */


import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test, { type TestContext } from 'node:test';
import { create_longmemory_mcp } from '../../mcp/mcp_server.js';
import { create_memory } from '../create_memory.js';

test('sessions that were open before a project existed all save into the one project', async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-shared-project-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const open = () => create_longmemory_mcp({ db_path: join(directory, 'memory.db'), project_id: 'acme/widgets' }).runtime;
    const facts = ['Alpha uses port 7001 for metrics', 'Beta uses port 8002 for tracing'];

    const sessions = facts.map(open);
    for (const [index, session] of sessions.entries()) {
        const project = await session.project('acme/widgets');
        await project.ingestProjectEvent('acme/widgets', { kind: 'decision', topic: `port-${index}`, text: facts[index] });
        await new Promise((resolve) => setTimeout(resolve, 2));
    }
    for (const session of sessions) await session.close();

    const later = open();
    t.after(() => later.close());
    const project = await later.find_project('acme/widgets');
    assert.deepEqual((await project?.getProjectDecisions('acme/widgets'))?.map((item) => item.decision).sort(), facts);
});

test('a session that never saw an imported world does not detach it by saving its parent', async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-shared-project-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const open = () => create_longmemory_mcp({ db_path: join(directory, 'memory.db'), project_id: 'acme/widgets' }).runtime;
    const [importing, stale] = [open(), open()];

    const project = (await importing.project('acme/widgets')).getProject('acme/widgets');
    const at = Date.now();
    const source = { connector_id: 'handbook', source_type: 'document', external_id: 'page-1', url: null, version: '1', checksum: 'page-1', recorded_at: at };
    await importing.memory.applyImportPlan({
        ...source, sync_item_id: 'page-1',
        worlds_to_create: [{ key: 'pages', name: 'Pages', parent_key: null, parent_world_id: project.world_ids.documents, zone: 'mixed', contracts: {}, metadata: {}, created_at: at }],
        nodes_to_create: [{
            ...source, key: 'page-1', id: 'handbook:page-1', title: 'Release', content: 'The release checklist lives in the handbook', world_key: 'pages', zone: 'endocortex', facet: 'semantic',
            valid_from: at, valid_to: null, observed_at: at, timestamp_seconds: null, contract: {}, entities: [], grounding_source: { id: 'handbook', kind: 'document', reliability: 1 }, metadata: { project_id: 'acme/widgets' },
            permission: { scope: 'project', user_ids: [], team_ids: [], project_ids: ['acme/widgets'], source_id: null, inherited: true, raw: {} }, provenance: { ...source, metadata: {} },
        }],
        edges_to_create: [], entities_to_resolve: [], grounding_refs: [], contracts: [], provenance: [], deletion_or_supersession_actions: [], warnings: [],
    });
    await stale.project('acme/widgets');
    await importing.close();
    await stale.close();

    const later = create_memory({ store: 'sqlite', db_path: join(directory, 'memory.db') });
    t.after(() => later.close());
    const found = await later.recall({ text: 'release checklist handbook', mode: 'associative', world_id: project.root_world_id, permission_context: { project_ids: ['acme/widgets'] } });
    assert.deepEqual('items' in found && found.items.map((item) => item.node.id), ['handbook:page-1']);
});

const cli_entry = join(import.meta.dirname, '..', '..', 'cli', 'index.ts');
const tsx_loader = import.meta.resolve('tsx');

const mcp_process = async (t: TestContext, cwd: string, home: string) => {
    const child = spawn(process.execPath, ['--import', tsx_loader, cli_entry, 'mcp', '--db', join(home, 'memory.db'), '--project', 'current'], {
        cwd, env: { PATH: process.env.PATH, HOME: home }, stdio: ['pipe', 'pipe', 'ignore'],
    });
    t.after(() => child.kill());
    const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let id = 0;
    const request = async (method: string, params: object): Promise<string> => {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`);
        const { value, done } = await replies.next();
        assert.ok(!done, 'the server exited before it answered');
        return value;
    };
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    return {
        call: (name: string, input: object) => request('tools/call', { name, arguments: input }),
        close: async () => {
            const exited = once(child, 'exit');
            child.stdin.end();
            await exited;
        },
    };
};

test('server processes in two worktrees and a clone of a repository share its memory, and another repository does not', { timeout: 60_000 }, async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-shared-project-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
        cwd, stdio: 'ignore', env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
    const repository = (name: string, origin: string) => {
        const path = join(directory, name);
        mkdirSync(path);
        git(path, 'init', '-q');
        git(path, 'remote', 'add', 'origin', origin);
        return path;
    };
    const main = repository('widgets', 'git@github.com:acme/widgets.git');
    git(main, 'commit', '-q', '--allow-empty', '-m', 'first');
    const worktrees = ['task-one', 'task-two'].map((name) => join(directory, name));
    for (const path of worktrees) git(main, 'worktree', 'add', '-q', '--detach', path);
    const clone = repository('second-clone', 'https://github.com/acme/widgets.git');
    const other = repository('gadgets', 'https://github.com/acme/gadgets.git');

    const writers = await Promise.all(worktrees.map((path) => mcp_process(t, path, directory)));
    const facts = ['The staging deploy window opens at nine', 'The staging deploy window closes at noon'];
    for (const [index, writer] of writers.entries()) {
        assert.doesNotMatch(await writer.call('longmemory_remember_decision', { project_id: 'acme/widgets', decision: facts[index], reason: 'agreed' }), /"isError":true/);
    }
    await Promise.all(writers.map((writer) => writer.close()));

    const read = async (path: string) => {
        const server = await mcp_process(t, path, directory);
        const reply = await server.call('longmemory_recall', { query: 'staging deploy window', mode: 'associative' });
        await server.close();
        return facts.map((fact) => reply.includes(fact));
    };
    for (const path of [...worktrees, main, clone]) assert.deepEqual(await read(path), [true, true], path.slice(directory.length + 1));
    assert.deepEqual(await read(other), [false, false]);
});
