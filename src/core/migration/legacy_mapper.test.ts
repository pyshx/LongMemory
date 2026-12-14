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
 *  file  : src/core/migration/legacy_mapper.test.ts
 *  usage : tests that a legacy migration reports records over the memory text limit
 */


import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { max_memory_text_chars } from '../security/limits.js';
import { migrate_legacy } from './legacy_mapper.js';

test('a legacy record over the memory text limit is reported as too large, and one at the limit imports', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-legacy-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const from = join(dir, 'legacy.json');
    const at_limit = `a${'b'.repeat(max_memory_text_chars - 1)}`;
    writeFileSync(from, JSON.stringify({ memories: [
        { id: 'fits', user_id: 'u1', text: at_limit },
        { id: 'too-long', user_id: 'u1', text: 'c'.repeat(max_memory_text_chars + 1) },
    ] }));
    const report = await migrate_legacy({ from, to: join(dir, 'out.db') });
    assert.deepEqual(report.skipped_records, [{ record_id: 'too-long', reason: 'content_too_large', detail: `${max_memory_text_chars + 1} characters; the limit is ${max_memory_text_chars}` }]);
    assert.deepEqual(report.errors, []);
    assert.ok(report.imported_node_ids.length > 0, 'the record at the limit imports');
});
