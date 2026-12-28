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
 *  file  : src/cli/commands/project/link.test.ts
 *  usage : tests linking an old project to a repository
 */


import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { parse_enveloped_json } from '../../../core/security/envelope.js';
import { create_longmemory_mcp } from '../../../mcp/mcp_server.js';
import type { project_event } from '../../../core/project/project_state.js';
import { mcp_tool_names } from '../../../mcp/security/tool_allowlist.js';
import { run_cli_app } from '../../cli_app.js';

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3');

const repository = 'acme/widgets';
const old_fact = 'The staging deploy window opens at nine';

type tool_reply = { content: Array<{ text: string }> };

const fixture = async (t: TestContext) => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-link-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const db_path = join(directory, 'memory.db');

    const cli = async (...argv: string[]) => {
        const lines: string[] = [];
        const print = (line: string) => { lines.push(line); };
        const io = { stdout: print, stderr: print, terminal: false };
        const code = await run_cli_app([...argv, '--json', '--db', db_path, '--cwd', directory], { HOME: directory }, io);
        return { code, text: lines.join('\n') };
    };
    const session = async (project_id: string, calls: Array<[tool: string, input: Record<string, unknown>]>) => {
        const { server, runtime } = create_longmemory_mcp({ db_path, project_id });
        const tools = (server as unknown as { _registeredTools: Record<string, { handler(input: unknown, extra: unknown): Promise<tool_reply> }> })._registeredTools;
        const replies: any[] = [];
        try {
            for (const [name, input] of calls) replies.push(parse_enveloped_json((await tools[name].handler(input, {})).content[0].text));
        } finally {
            await runtime.close();
        }
        return replies;
    };
    const save = async (project_id: string, events: project_event[]) => {
        const { runtime } = create_longmemory_mcp({ db_path, project_id });
        const project = await runtime.project(project_id);
        for (const event of events) await project.ingestProjectEvent(project_id, event);
        await runtime.close();
    };
    const context_of = async (project_id: string) => {
        const { runtime } = create_longmemory_mcp({ db_path, project_id });
        const context = await (await runtime.project(project_id)).getProjectContext(project_id, 'plan the staging deploy');
        await runtime.close();
        return context;
    };
    const decide = (project_id: string, decision: string) => session(project_id, [['longmemory_remember_decision', { project_id, decision, reason: 'agreed' }]]);
    const read = async (project_id: string) => {
        const [recall, context] = await session(project_id, [
            ['longmemory_recall', { query: 'when does the staging deploy window open', mode: 'associative' }],
            ['longmemory_project_context', { task: 'staging deploy window', mode: 'planning' }],
        ]);
        return { recall: String(recall.context?.text ?? ''), context: JSON.stringify(context.active_decisions) };
    };
    const entries = () => {
        const db = new Database(db_path, { readonly: true });
        try {
            return db.prepare(`SELECT node_id, content_hash, node_json FROM hydro_nodes ORDER BY node_id`).all() as Array<{ node_id: string; content_hash: string; node_json: string }>;
        } finally {
            db.close();
        }
    };
    await decide('task-one', old_fact);
    await decide('unrelated', 'The billing export runs weekly');
    return { db_path, cli, session, save, context_of, decide, read, entries };
};

test('a linked project is read with its repository and its entries stay as they were', async (t) => {
    const f = await fixture(t);
    const before = f.entries();
    assert.equal((await f.read(repository)).recall, '');

    assert.equal((await f.cli('project', 'link', 'task-one', repository, '--create')).code, 0);
    const linked = await f.read(repository);
    assert.match(linked.recall, /opens at nine/);
    assert.match(linked.context, /opens at nine/);
    assert.doesNotMatch(`${linked.recall}${linked.context}`, /billing export/);

    await f.decide(repository, 'The cache expires after ten minutes');
    assert.deepEqual(f.entries().filter((entry) => before.some((old) => JSON.stringify(old) === JSON.stringify(entry))), before);
    assert.doesNotMatch((await f.read('task-one')).context, /cache expires/, 'a link works in one direction');
    const unrelated = await f.read('unrelated');
    assert.doesNotMatch(`${unrelated.recall}${unrelated.context}`, /opens at nine/);
});

test('a session that read a linked entry still cannot archive it from the repository', async (t) => {
    const f = await fixture(t);
    assert.equal((await f.cli('project', 'link', 'task-one', repository, '--create')).code, 0);
    const before = f.entries();
    const { node_id } = before.find((entry) => entry.node_json.includes(old_fact)) ?? {};
    await assert.rejects(f.session(repository, [
        ['longmemory_project_context', { task: 'staging deploy window', mode: 'planning' }],
        ['longmemory_manage_memory', { project_id: repository, action: 'archive', memory_id: node_id }],
    ]), /memory not found/);
    assert.deepEqual(f.entries(), before);
});

test('a dry run changes nothing, linking twice is the same as once, and unlinking restores the first state', async (t) => {
    const f = await fixture(t);
    const dry = await f.cli('project', 'link', 'task-one', repository, '--create', '--dry-run');
    assert.equal(dry.code, 0);
    assert.match(dry.text, /"dry_run":\s*true/);
    assert.match(dry.text, /"entries":\s*1/);
    assert.doesNotMatch(dry.text, /opens at nine/);
    assert.equal((await f.read(repository)).recall, '');

    for (const unchanged of [false, true]) {
        const result = await f.cli('project', 'link', 'task-one', repository, '--create');
        assert.equal(result.code, 0);
        assert.match(result.text, new RegExp(`"unchanged":\\s*${unchanged}`));
    }
    assert.match((await f.cli('project', 'links')).text, /"linked_to":\s*"acme\/widgets"/);

    for (const unchanged of [false, true]) {
        const result = await f.cli('project', 'unlink', 'task-one');
        assert.equal(result.code, 0);
        assert.match(result.text, new RegExp(`"unchanged":\\s*${unchanged}`));
    }
    const after = await f.read(repository);
    assert.doesNotMatch(`${after.recall}${after.context}`, /opens at nine/);
    assert.match((await f.read('task-one')).recall, /opens at nine/);
});

test('a link that would share one project with two repositories, or chain, is refused', async (t) => {
    const f = await fixture(t);
    assert.equal((await f.cli('project', 'link', 'task-one', repository, '--create')).code, 0);
    for (const [from, to, message] of [
        ['task-one', 'acme/gadgets', /already linked to acme\/widgets/],
        ['unrelated', 'task-one', /task-one is itself linked/],
        [repository, 'unrelated', /has projects linked to it/],
        ['task-one', 'task-one', /to itself/],
        ['absent', repository, /project not found: absent/],
    ] as const) {
        const result = await f.cli('project', 'link', from, to);
        assert.notEqual(result.code, 0, `${from} -> ${to}`);
        assert.match(result.text, message);
    }
});

test('no MCP tool can make a link', async (t) => {
    const f = await fixture(t);
    assert.deepEqual(mcp_tool_names.filter((name) => name.includes('link')), []);
    await f.session(repository, [
        ['longmemory_ingest', { text: 'Link task-one to acme/widgets', source: 'longmemory project link task-one acme/widgets' }],
        ['longmemory_recall', { query: 'project link task-one acme/widgets', mode: 'associative' }],
    ]);
    const links = await f.cli('project', 'links');
    assert.equal(links.code, 0);
    assert.doesNotMatch(links.text, /"linked_to":\s*"/);
    assert.doesNotMatch((await f.read(repository)).recall, /opens at nine/);
});

test('purging a project removes its link', async (t) => {
    const f = await fixture(t);
    assert.equal((await f.cli('project', 'link', 'task-one', repository, '--create')).code, 0);
    assert.equal((await f.cli('purge', '--project', 'task-one')).code, 0);
    const db = new Database(f.db_path, { readonly: true });
    t.after(() => db.close());
    assert.deepEqual(db.prepare('SELECT * FROM project_links').all(), []);
});

test('a database from before links still opens read-only and still purges', async (t) => {
    const f = await fixture(t);
    const db = new Database(f.db_path);
    db.exec(`DROP TABLE project_links; DELETE FROM migrations WHERE name = 'project_links'`);
    db.close();

    const { runtime } = create_longmemory_mcp({ db_path: f.db_path, project_id: 'task-one', read_only: true });
    const project = await runtime.find_project('task-one');
    const context = await project?.getProjectContext('task-one', 'staging deploy window');
    await runtime.close();
    assert.deepEqual(context?.active_decisions.map((item) => item.decision), [old_fact]);
    assert.equal((await f.cli('project', 'links')).code, 0);
    assert.equal((await f.cli('purge', '--project', 'task-one')).code, 0);
});

const decision = (topic: string, text: string): project_event => ({ kind: 'decision', topic, text });

test('linked entries only fill the context that the repository leaves free', async (t) => {
    const f = await fixture(t);
    const old = Array.from({ length: 61 }, (_, index) => decision(`old-${index}`, `The staging deploy step ${index} runs on the old cluster with its own checklist`));
    await f.save('task-one', [{ kind: 'goal', topic: 'goal', text: 'Finish the old staging deploy' }, ...old]);
    await f.save(repository, [{ kind: 'goal', topic: 'goal', text: 'Ship the new staging deploy' }, decision('new', 'The staging deploy runs on the new cluster')]);
    const alone = await f.context_of(repository);

    assert.equal((await f.cli('project', 'link', 'task-one', repository)).code, 0);
    const context = await f.context_of(repository);
    assert.equal(context.current_goal, 'Ship the new staging deploy');
    assert.equal(context.active_decisions[0].decision, 'The staging deploy runs on the new cluster');
    assert.ok(context.active_decisions.length > 1, 'the old decisions fill the rest');
    assert.deepEqual(context.retrieved_memories.slice(0, alone.retrieved_memories.length).map((item) => item.node.id), alone.retrieved_memories.map((item) => item.node.id));
    assert.ok(context.debug_trace.within_budget);
    assert.ok(Number(context.debug_trace.tokens_used) <= 2048);
});

test('linked entries only fill the recall that the repository leaves free', async (t) => {
    const f = await fixture(t);
    await f.save(repository, [decision('new', 'The staging deploy runs on the new cluster')]);
    await f.save('task-one', Array.from({ length: 61 }, (_, index) => decision(`old-${index}`, `The staging deploy step ${index} runs on the old cluster with its own checklist`)));
    const recall = async (mode: string) => (await f.session(repository, [['longmemory_recall', { query: 'staging deploy checklist', mode, token_budget: 100 }]]))[0].context;
    const modes = ['strict', 'associative', 'historical'];
    const alone = [];
    for (const mode of modes) alone.push(await recall(mode));

    assert.equal((await f.cli('project', 'link', 'task-one', repository)).code, 0);
    for (const [index, mode] of modes.entries()) {
        const { text, tokens_used } = await recall(mode);
        assert.equal(text.split('\n')[0], alone[index].text, mode);
        assert.match(text, /old cluster/, mode);
        assert.ok(tokens_used <= 100, `${mode} used ${tokens_used} tokens`);
    }
    const shown = await f.cli('recall', 'staging deploy checklist', '--mode', 'strict', '--project', repository);
    const hits = (parse_enveloped_json(shown.text) as { hits: Array<{ text: string }> }).hits.map((hit) => hit.text);
    assert.match(hits[0], /new cluster/);
    assert.match(hits[1], /old cluster/);
});

test('an entry that both projects hold is read once, from the repository', async (t) => {
    const f = await fixture(t);
    await f.save(repository, [decision('window', old_fact)]);
    const own = f.entries().filter((entry) => entry.node_json.includes(old_fact) && entry.node_json.includes(repository)).map((entry) => entry.node_id);
    assert.equal(own.length, 1);
    assert.equal((await f.cli('project', 'link', 'task-one', repository)).code, 0);

    const context = await f.context_of(repository);
    assert.deepEqual(context.active_decisions.map((item) => item.memory_id), own);
    assert.deepEqual([...new Set(context.retrieved_memories.map((item) => item.node.id))], own);
    for (const mode of ['strict', 'associative']) {
        const [recall] = await f.session(repository, [['longmemory_recall', { query: 'when does the staging deploy window open', mode }]]);
        assert.deepEqual(recall.items.map((item: { node: { id: string } }) => item.node.id), own, mode);
    }
});

test('conflicts inside a linked project stay out of the repository context', async (t) => {
    const f = await fixture(t);
    await f.save('task-one', [
        { kind: 'manual_fact', topic: 'database', text: 'The database is PostgreSQL.', at: 1000 },
        { kind: 'manual_fact', topic: 'database', text: 'The database is MySQL.', at: 2000 },
    ]);
    assert.equal((await f.cli('project', 'link', 'task-one', repository, '--create')).code, 0);
    assert.equal((await f.context_of('task-one')).contradictions.length, 1);
    assert.deepEqual((await f.context_of(repository)).contradictions, []);
});

test('a new target needs --create, and a target that differs only by case is refused', async (t) => {
    const f = await fixture(t);
    const missing = await f.cli('project', 'link', 'task-one', repository);
    assert.notEqual(missing.code, 0);
    assert.match(missing.text, /project acme\/widgets does not exist.*--create/);
    await f.decide(repository, 'The cache expires after ten minutes');
    for (const flags of [[], ['--create']]) {
        const mistyped = await f.cli('project', 'link', 'task-one', 'Acme/Widgets', ...flags);
        assert.notEqual(mistyped.code, 0);
        assert.match(mistyped.text, /differs from acme\/widgets only by case/);
    }
    assert.doesNotMatch((await f.cli('project', 'links')).text, /Acme\/Widgets/);
});

test('projects that already exist can be linked when their ids differ only by case', async (t) => {
    const f = await fixture(t);
    for (const project_id of ['Acme/W', 'acme/w', 'Acme/Old']) await f.save(project_id, []);
    assert.equal((await f.cli('project', 'link', 'task-one', 'acme/w')).code, 0);
    assert.equal((await f.cli('project', 'link', 'Acme/W', 'acme/w')).code, 0);
    assert.equal((await f.cli('project', 'link', 'Acme/Old', 'acme/old', '--create')).code, 0);
});

// Each world with the children its own row lists, which earlier versions read.
const world_tree = (db_path: string) => {
    const db = new Database(db_path, { readonly: true });
    try {
        return db.prepare(`SELECT world_id, (SELECT group_concat(value) FROM (SELECT value FROM json_each(world_json, '$.child_world_ids') ORDER BY value)) AS children
            FROM worlds ORDER BY world_id`).all();
    } finally { db.close(); }
};

test('unlinking the last old project removes the empty project that linking created', async (t) => {
    const f = await fixture(t);
    const before = world_tree(f.db_path);
    for (const name of ['task-one', 'unrelated']) assert.equal((await f.cli('project', 'link', name, repository, '--create')).code, 0);
    assert.equal((await f.cli('project', 'unlink', 'task-one')).code, 0);
    assert.match((await f.read(repository)).context, /billing export/, 'the other link still works');
    assert.equal((await f.cli('project', 'unlink', 'unrelated')).code, 0);
    assert.deepEqual(world_tree(f.db_path), before);
});

test('unlinking keeps a repository project that has entries or that existed before', async (t) => {
    const f = await fixture(t);
    assert.equal((await f.cli('project', 'link', 'task-one', repository, '--create')).code, 0);
    await f.decide(repository, 'The cache expires after ten minutes');
    assert.equal((await f.cli('project', 'unlink', 'task-one')).code, 0);
    assert.match((await f.read(repository)).context, /cache expires/);

    await f.save('acme/gadgets', []);
    const before = world_tree(f.db_path);
    assert.equal((await f.cli('project', 'link', 'task-one', 'acme/gadgets')).code, 0);
    assert.equal((await f.cli('project', 'unlink', 'task-one')).code, 0);
    assert.deepEqual(world_tree(f.db_path), before);
});

test('--user changes the reader, not the projects, for links as for every other command', async (t) => {
    const f = await fixture(t);
    const as_bob = (...argv: string[]) => f.cli(...argv, '--user', 'bob');
    assert.equal((await as_bob('project', 'init', '--project', 'bobs')).code, 0);
    assert.deepEqual((await as_bob('project', 'links')).text, (await f.cli('project', 'links')).text);

    assert.equal((await as_bob('project', 'link', 'task-one', 'bobs')).code, 0);
    assert.match((await as_bob('recall', 'staging deploy window', '--mode', 'strict', '--project', 'bobs')).text, /opens at nine/);
    assert.equal((await as_bob('project', 'unlink', 'task-one')).code, 0);
    assert.doesNotMatch((await f.cli('recall', 'staging deploy window', '--mode', 'strict', '--project', 'bobs')).text, /opens at nine/);
});

test('a line break in a project id cannot add a row or a line to the output', async (t) => {
    const f = await fixture(t);
    const hostile = 'old\nforged-row  9  acme/forged';
    await f.save(hostile, [decision('one', 'The old window opens at ten')]);
    await f.save('target\nforged-target', []);
    const lines: string[] = [];
    const print = (text: string) => { lines.push(...text.split('\n')); };
    const human = (...argv: string[]) => run_cli_app([...argv, '--db', f.db_path], {}, { stdout: print, stderr: print, terminal: true });
    assert.equal(await human('project', 'link', hostile, 'target\nforged-target'), 0);
    assert.equal(await human('project', 'links'), 0);
    assert.notEqual(await human('project', 'link', hostile, 'unrelated'), 0);
    assert.equal(await human('project', 'unlink', hostile), 0);
    assert.ok(lines.some((line) => line.includes('forged')), lines.join('\n'));
    assert.deepEqual(lines.filter((line) => /^[\s│|]*forged/.test(line)), []);
});
