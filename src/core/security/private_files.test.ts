import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { mcp_audit_log } from '../../mcp/security/audit.js';
import { SqliteStore } from '../../stores/sqlite/sqlite_store.js';

const mode = (path: string) => statSync(path).mode & 0o777;

const with_umask_zero = (run: (root: string) => void) => {
    const root = mkdtempSync(join(tmpdir(), 'longmemory-private-'));
    const previous = process.umask(0);
    try {
        run(root);
    } finally {
        process.umask(previous);
        rmSync(root, { recursive: true, force: true });
    }
};

test('a new database folder is 0700 and the database, WAL, and SHM are 0600 under umask 0', () => {
    with_umask_zero((root) => {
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

test('the MCP audit log and its new folder are private under umask 0', () => {
    with_umask_zero((root) => {
        const path = join(root, 'logs', 'audit.jsonl');
        const log = new mcp_audit_log(path);
        log.record({ tool: 'longmemory_recall', user_id: 'u', project_id: null, space: 'personal', outcome: 'allowed', dry_run: null, started_at: 1, completed_at: 2, error: null });
        assert.equal(mode(join(root, 'logs')), 0o700);
        assert.equal(mode(path), 0o600);
    });
});
