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
 *  file  : src/stores/sqlite/concurrent_open.test.ts
 *  usage : tests processes that open one database at once
 */


import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import test from 'node:test';
import { load_schema_sql, migrations } from './migrations.js';

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3');

const rounds = 25;

const open_in_lockstep = `
    const { create_memory } = await import(process.argv[1]);
    process.stdout.write('ready');
    process.stdin.once('data', async (start) => {
        const errors = [];
        for (let round = 0; round < ${rounds}; round++) {
            while (Date.now() < Number(start) + round * 60);
            try { await create_memory({ store: 'sqlite', db_path: process.argv[2] + round + '.db' }).close(); } catch (error) { errors.push(error.message); }
        }
        process.stderr.write(JSON.stringify(errors));
        process.stdin.destroy();
    });
`;

for (const [label, prepare] of [
    ['a new database', () => undefined],
    ['a database of the first version', (path: string) => {
        const db = new Database(path);
        db.exec(`${load_schema_sql()}; CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL);
            INSERT INTO migrations VALUES (1, 'initial_hydrograph_schema', 0)`);
        db.close();
    }],
] as const) {
    test(`two processes can open ${label} at once`, { timeout: 60_000 }, async (t) => {
        const directory = mkdtempSync(join(tmpdir(), 'longmemory-concurrent-open-'));
        t.after(() => rmSync(directory, { recursive: true, force: true }));
        const prefix = join(directory, 'memory-');
        for (let round = 0; round < rounds; round++) prepare(`${prefix}${round}.db`);

        const children = [0, 1].map(() => spawn(process.execPath, ['--import', import.meta.resolve('tsx'), '--input-type=module', '--eval', open_in_lockstep,
            import.meta.resolve('../../core/create_memory.ts'), prefix], { stdio: 'pipe' }));
        t.after(() => { for (const child of children) child.kill(); });
        const errors = children.map((child) => text(child.stderr));
        await Promise.all(children.map((child) => once(child.stdout, 'data')));
        for (const child of children) child.stdin.write(String(Date.now() + 100));
        assert.deepEqual(await Promise.all(errors), ['[]', '[]']);

        for (let round = 0; round < rounds; round++) {
            const db = new Database(`${prefix}${round}.db`, { readonly: true });
            const versions = db.prepare('SELECT version FROM migrations ORDER BY version').pluck().all();
            db.close();
            assert.deepEqual(versions, migrations().map((migration) => migration.version));
        }
    });
}
