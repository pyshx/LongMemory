import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run_cli_app } from '../../cli/cli_app.js';
import { migrate_legacy } from '../migration/legacy_mapper.js';
import { write_migration_report } from '../migration/migration_report.js';
import { mcp_audit_log } from '../../mcp/security/audit.js';
import { SqliteStore } from '../../stores/sqlite/sqlite_store.js';

const mode = (path: string) => statSync(path).mode & 0o777;

const with_umask_zero = async (run: (root: string) => void | Promise<void>) => {
    const root = mkdtempSync(join(tmpdir(), 'longmemory-private-'));
    const previous = process.umask(0);
    try {
        await run(root);
    } finally {
        process.umask(previous);
        rmSync(root, { recursive: true, force: true });
    }
};

test('a new database folder is 0700 and the database, WAL, and SHM are 0600 under umask 0', async () => {
    await with_umask_zero((root) => {
        const path = join(root, 'a', 'b', 'memory.db');
        const store = new SqliteStore(path);
        try {
            assert.equal(mode(join(root, 'a')), 0o700);
            assert.equal(mode(join(root, 'a', 'b')), 0o700);
            for (const file of [path, `${path}-wal`, `${path}-shm`]) {
                assert.ok(existsSync(file), file);
                assert.equal(mode(file), 0o600, file);
            }
        } finally {
            store.close();
        }
    });
});

test('the MCP audit log and its new folder are private under umask 0', async () => {
    await with_umask_zero((root) => {
        const path = join(root, 'logs', 'audit.jsonl');
        const log = new mcp_audit_log(path);
        log.record({ tool: 'longmemory_recall', user_id: 'u', project_id: null, space: 'personal', outcome: 'allowed', dry_run: null, started_at: 1, completed_at: 2, error: null });
        assert.equal(mode(join(root, 'logs')), 0o700);
        assert.equal(mode(path), 0o600);
    });
});

const quiet_io = { stdout: () => {}, stderr: () => {}, terminal: false };

test('connectors add writes a private .longmemory folder and config.json under umask 0', async () => {
    await with_umask_zero(async (root) => {
        const fresh = join(root, 'fresh');
        const loose = join(root, 'loose');
        mkdirSync(join(loose, '.longmemory'), { recursive: true });
        chmodSync(join(loose, '.longmemory'), 0o777);
        mkdirSync(fresh);
        for (const cwd of [fresh, loose]) {
            const code = await run_cli_app(['connectors', 'add', 'media', '--set', 'root=/tmp/none', '--set', 'token=fake', '--cwd', cwd], { HOME: root }, quiet_io);
            assert.equal(code, 0);
            assert.equal(mode(join(cwd, '.longmemory')), 0o700, cwd);
            assert.equal(mode(join(cwd, '.longmemory', 'config.json')), 0o600, cwd);
        }
    });
});

test('migrate_legacy and write_migration_report create private folders and a private report under umask 0', async () => {
    await with_umask_zero(async (root) => {
        const from = join(root, 'legacy.json');
        writeFileSync(from, JSON.stringify({ memories: [{ id: 'a', user_id: 'u1', text: 'the deploy window opens at nine' }] }));
        const report = await migrate_legacy({ from, to: join(root, 'out', 'dst', 'memory.db') });
        assert.equal(mode(join(root, 'out')), 0o700);
        assert.equal(mode(join(root, 'out', 'dst')), 0o700);
        const path = write_migration_report(report, join(root, 'rep', 'report.json'));
        assert.equal(mode(join(root, 'rep')), 0o700);
        assert.equal(mode(path), 0o600);
    });
});
