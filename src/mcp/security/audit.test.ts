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
 *  file  : src/mcp/security/audit.test.ts
 *  usage : audit errors that echo a secret are written by rule id only
 */


import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { mcp_audit_log } from './audit.js';

test('audit fields that hold a secret are written with the rule id only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-audit-'));
    const token = `ghp_${'q7Lm2Xv9Rt4Kp8Wz3Nc6Bh1Jd5Fs0Ga'}Yu4Ek`;
    const log = new mcp_audit_log(join(dir, 'audit.jsonl'));
    const entry = { tool: 'longmemory_ingest', user_id: 'u', project_id: null, space: 'personal', dry_run: null, started_at: 1, completed_at: 2 } as const;
    log.record({ ...entry, outcome: 'error', error: `invalid input: "${token}"` });
    log.record({ ...entry, outcome: 'error', error: 'text is required' });
    log.record({ ...entry, project_id: token, space: token, user_id: token, outcome: 'denied', error: null });
    const written = readFileSync(join(dir, 'audit.jsonl'), 'utf8');
    assert.ok(!written.includes(token));
    assert.match(written, /"error":"withheld: secret detected \(github-pat\)"/);
    assert.match(written, /"project_id":"withheld: secret detected \(github-pat\)"/);
    assert.match(written, /"space":"withheld: secret detected \(github-pat\)"/);
    assert.match(written, /text is required/);
    rmSync(dir, { recursive: true, force: true });
});
