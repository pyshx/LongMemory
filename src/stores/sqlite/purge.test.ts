import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import Database from 'better-sqlite3';
import { run_cli_app } from '../../cli/cli_app.js';
import { create_memory } from '../../core/create_memory.js';
import { purge_audit_file } from '../../mcp/security/audit.js';
import { purge_busy_error, purge_database } from './purge.js';
import { SqliteStore } from './sqlite_store.js';

const CANARY = 'Zebracanary7';
const root = mkdtempSync(join(tmpdir(), 'longmemory-purge-'));
after(() => rmSync(root, { recursive: true, force: true }));

let seq = 0;
async function seed() {
    const db_path = join(root, `memory-${seq += 1}.db`);
    const memory = create_memory({ store: 'sqlite', db_path, enable_cold_log: true });
    const old = await memory.ingest({ user_id: 'default', text: `My favorite deploy tool is ${CANARY}.`, at: 1000, metadata: { project_id: 'proj-a' } });
    const replacement = await memory.ingest({ user_id: 'default', text: 'My favorite deploy tool is Hydra.', at: 2000, conflict_behavior: 'supersede', metadata: { project_id: 'proj-a' } });
    await memory.ingest({ user_id: 'default', text: `Alice says the ${CANARY} runbook restarts take 5 minutes.`, at: 2500, external: true, metadata: { project_id: 'proj-a' } });
    const keep = await memory.ingest({ user_id: 'default', text: 'Bob prefers tea over coffee.', at: 3000, metadata: { project_id: 'proj-b' } });
    await memory.close();
    const audit_path = `${db_path}.mcp-audit.jsonl`;
    writeFileSync(audit_path, [
        JSON.stringify({ tool: 'longmemory_ingest', project_id: 'proj-a', error: `rejected ${CANARY.toLowerCase()}` }),
        JSON.stringify({ tool: 'longmemory_recall', project_id: 'proj-b', error: null }),
    ].map((line) => `${line}\n`).join(''));
    return { db_path, audit_path, old: old.node.id, replacement: replacement.node.id, keep: keep.node.id };
}

function rows_holding(db_path: string, needle: string): string[] {
    const db = new Database(db_path, { readonly: true });
    try {
        const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map((row) => row.name);
        return tables.filter((table) => db.prepare(`SELECT * FROM ${table}`).all().some((row) => JSON.stringify(row).toLowerCase().includes(needle.toLowerCase())));
    } finally {
        db.close();
    }
}

const rows_in = (db_path: string, table: string) => {
    const db = new Database(db_path, { readonly: true });
    try { return (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n; }
    finally { db.close(); }
};

const node_ids = (db_path: string) => {
    const db = new Database(db_path, { readonly: true });
    try { return (db.prepare('SELECT node_id FROM hydro_nodes').all() as Array<{ node_id: string }>).map((row) => row.node_id); }
    finally { db.close(); }
};

async function assert_reopens_clean(db_path: string) {
    const store = new SqliteStore(db_path);
    assert.deepEqual(store.startup_integrity_report.issues, []);
    store.close();
    const memory = create_memory({ store: 'sqlite', db_path });
    await memory.recall({ text: 'deploy tool' });
    await memory.close();
}

test('purge --match removes the text from every table and from the raw bytes on disk', async () => {
    const seeded = await seed();
    assert.ok(rows_holding(seeded.db_path, CANARY).length >= 5, 'canary reached many tables before purge');

    const report = purge_database(seeded.db_path, { kind: 'match', text: CANARY.toUpperCase() });
    const removed_lines = purge_audit_file(seeded.audit_path, [...report.node_ids, CANARY]);

    assert.equal(report.node_ids.length, 2);
    for (const table of ['hydro_nodes', 'hydro_edges', 'memory_contracts', 'world_node_refs', 'entities', 'entity_aliases', 'grounded_facts', 'audit_log', 'cold_logs']) {
        assert.ok(report.counts[table]! > 0, `${table} had rows purged`);
    }
    assert.equal(removed_lines, 1);
    assert.deepEqual(rows_holding(seeded.db_path, CANARY), []);
    for (const suffix of ['', '-wal', '-shm', '.mcp-audit.jsonl']) {
        const path = `${seeded.db_path}${suffix}`;
        if (existsSync(path)) assert.ok(!readFileSync(path).toString('latin1').toLowerCase().includes(CANARY.toLowerCase()), `canary gone from ${suffix || 'db'} bytes`);
    }
    assert.ok(node_ids(seeded.db_path).includes(seeded.keep), 'unrelated memory survives');
    assert.ok(node_ids(seeded.db_path).includes(seeded.replacement), 'superseding memory without the text survives');

    const again = purge_database(seeded.db_path, { kind: 'match', text: CANARY });
    assert.deepEqual(again.node_ids, []);
    assert.ok(Object.values(again.counts).every((count) => count === 0), 'second purge is a no-op');
    await assert_reopens_clean(seeded.db_path);
});

test('purge by id removes that memory, its edges and the rows that name it', async () => {
    const seeded = await seed();
    const report = purge_database(seeded.db_path, { kind: 'id', id: seeded.old });
    assert.deepEqual(report.node_ids, [seeded.old]);
    assert.deepEqual(rows_holding(seeded.db_path, seeded.old), []);
    assert.equal(report.counts.hydro_edges, 1);
    assert.ok(node_ids(seeded.db_path).includes(seeded.replacement));
    assert.ok(!rows_holding(seeded.db_path, 'favorite deploy tool is zebracanary7').length, 'cold log of the purged text is gone');
    await assert_reopens_clean(seeded.db_path);
});

test('purge by project removes only that project', async () => {
    const seeded = await seed();
    const report = purge_database(seeded.db_path, { kind: 'project', project_id: 'proj-a' });
    assert.equal(report.node_ids.length, 3);
    assert.deepEqual(node_ids(seeded.db_path), [seeded.keep]);
    assert.deepEqual(rows_holding(seeded.db_path, CANARY), []);
    assert.equal(purge_database(seeded.db_path, { kind: 'project', project_id: 'proj-a' }).node_ids.length, 0);
    await assert_reopens_clean(seeded.db_path);
});

test('dry run reports what would go and changes nothing', async () => {
    const seeded = await seed();
    const report = purge_database(seeded.db_path, { kind: 'match', text: CANARY }, { dry_run: true });
    assert.equal(report.node_ids.length, 2);
    assert.equal(node_ids(seeded.db_path).length, 4);
});

test('purge refuses while another process holds the database', async () => {
    const seeded = await seed();
    const holder = spawn(process.execPath, ['-e', `
        const Database = require('better-sqlite3');
        const db = new Database(process.argv[1]);
        db.pragma('journal_mode = WAL');
        db.prepare('SELECT count(*) FROM hydro_nodes').get();
        process.stdout.write('ready\\n');
        setInterval(() => {}, 1000);
    `, seeded.db_path], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'inherit'] });
    try {
        await new Promise<void>((resolve, reject) => {
            holder.stdout.once('data', () => resolve());
            holder.once('exit', (code) => reject(new Error(`holder exited ${code}`)));
        });
        assert.throws(() => purge_database(seeded.db_path, { kind: 'match', text: CANARY }), (error: unknown) =>
            error instanceof purge_busy_error && /another process \(an MCP server or another LongMemory command\)/.test(error.message));
    } finally {
        holder.kill();
    }
    assert.equal(node_ids(seeded.db_path).length, 4, 'refused purge changed nothing');
});

const quiet = { stdout: () => {}, stderr: () => {}, terminal: false };
const escaped_text = (marker: string) => `${marker} the "green" pool, see C:\\temp\nfirst line two, plain words`;

for (const [label, needle] of [['a quote', 'the "green" pool'], ['a backslash', 'see C:\\temp'], ['a newline', 'temp\nfirst line'], ['plain words', 'plain words']] as const) {
    test(`purge --match with ${label} removes the stored text and its audit line`, async () => {
        const marker = `Escmarker${seq += 1}q`;
        const cwd = mkdtempSync(join(root, 'escaped-'));
        const db_path = join(cwd, 'memory.db');
        assert.equal(await run_cli_app(['--cwd', cwd, '--db', db_path, '--json', 'ingest', escaped_text(marker)], {}, quiet), 0);
        const audit_path = `${db_path}.mcp-audit.jsonl`;
        writeFileSync(audit_path, `${JSON.stringify({ tool: 'longmemory_ingest', error: `rejected ${escaped_text(marker)}` })}\n`);

        assert.equal(purge_database(db_path, { kind: 'match', text: needle }).node_ids.length, 1);
        assert.equal(purge_audit_file(audit_path, [needle]), 1);
        assert.deepEqual(rows_holding(db_path, marker), []);
    });
}

test('purge --match removes worlds whose name holds the text', async () => {
    const db_path = join(root, `world-${seq += 1}.db`);
    const memory = create_memory({ store: 'sqlite', db_path });
    await memory.ingest({ user_id: 'default', text: 'staging notes for the Qzworld5 cluster', world: 'ops/Qzworld5' });
    await memory.close();
    assert.ok(rows_holding(db_path, 'qzworld5').includes('worlds'));

    assert.ok(purge_database(db_path, { kind: 'match', text: 'qzworld5' }).counts.worlds! > 0);
    assert.deepEqual(rows_holding(db_path, 'qzworld5'), []);
    await assert_reopens_clean(db_path);
    const again = create_memory({ store: 'sqlite', db_path });
    await again.ingest({ user_id: 'default', text: 'the deploy freeze starts friday', world: 'ops/Qzworld5' });
    await again.close();
    assert.equal(node_ids(db_path).length, 1, 'the purged world takes a new memory');
});

for (const needle of ['memory', 'default', 'tasks']) {
    test(`purge --match ${needle} keeps the shared and project worlds, so the project still takes writes`, async () => {
        const cwd = mkdtempSync(join(root, 'skeleton-'));
        const db_path = join(cwd, 'memory.db');
        const ingest = (text: string) => run_cli_app(['--cwd', cwd, '--db', db_path, '--json', 'ingest', text, '--project', 'other-zq'], {}, quiet);
        assert.equal(await run_cli_app(['--cwd', cwd, '--db', db_path, '--json', 'project', 'init', '--project', 'other-zq'], {}, quiet), 0);
        assert.equal(await ingest(`a note about ${needle} and salaries`), 0);
        const worlds_before = rows_in(db_path, 'worlds');

        purge_database(db_path, { kind: 'match', text: needle });
        assert.equal(rows_in(db_path, 'worlds'), worlds_before);
        assert.equal(await ingest('a later note about lisbon'), 0);
    });
}

test('purge --match keeps a world that still has children when its own row does not list them', async () => {
    const db_path = join(root, `world-${seq += 1}.db`);
    const memory = create_memory({ store: 'sqlite', db_path });
    const world = (key: string, name: string, parent_key: string | null) => ({ key, name, parent_key, zone: 'mixed' as const, contracts: {}, metadata: {}, created_at: 1000 });
    await memory.applyImportPlan({
        connector_id: 'test', source_type: 'test', sync_item_id: 'plan', recorded_at: 1000, checksum: 'plan',
        worlds_to_create: [world('parent', 'Qzparent7', null), world('child', 'Runbooks', 'parent')],
        nodes_to_create: [], edges_to_create: [], entities_to_resolve: [], grounding_refs: [], contracts: [], provenance: [],
        deletion_or_supersession_actions: [], warnings: [],
    });
    await memory.close();
    const db = new Database(db_path);
    db.exec(`UPDATE worlds SET world_json = json_set(world_json, '$.child_world_ids', json('[]'))`);
    db.close();
    assert.ok(rows_holding(db_path, 'qzparent7').includes('worlds'));
    const worlds_before = rows_in(db_path, 'worlds');
    purge_database(db_path, { kind: 'match', text: 'qzparent7' });
    assert.equal(rows_in(db_path, 'worlds'), worlds_before);
});

test('purge --project removes the worlds of that project', async () => {
    const cwd = mkdtempSync(join(root, 'project-'));
    const db_path = join(cwd, 'memory.db');
    for (const project of ['acme-zq', 'other-zq']) {
        assert.equal(await run_cli_app(['--cwd', cwd, '--db', db_path, '--json', 'project', 'init', '--project', project], {}, quiet), 0);
        assert.equal(await run_cli_app(['--cwd', cwd, '--db', db_path, '--json', 'ingest', `note for ${project}`, '--project', project], {}, quiet), 0);
    }
    assert.ok(rows_holding(db_path, 'acme-zq').includes('worlds'));

    purge_database(db_path, { kind: 'project', project_id: 'acme-zq' });
    assert.deepEqual(rows_holding(db_path, 'acme-zq'), []);
    assert.ok(rows_holding(db_path, 'other-zq').includes('worlds'), 'the other project keeps its worlds');
    await assert_reopens_clean(db_path);
});
