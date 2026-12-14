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
 *  file  : src/core/security/approval_seams.test.ts
 *  usage : tests that production code cannot reach the approval verifier or signer seams
 */


import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('../..', import.meta.url));

const production_files = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return production_files(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [relative(src, path)] : [];
});

const files = production_files(src).map((path) => ({ path, text: readFileSync(join(src, path), 'utf8') }));

const users_of = (pattern: RegExp): string[] => files.filter((file) => pattern.test(file.text)).map((file) => file.path).sort();

test('only the key loader builds a verifier, and no production code passes one to the project memory', () => {
    assert.ok(files.length > 100, 'the scan must see the source tree');
    assert.deepEqual(users_of(/\bkey_verifier\s*\(/), ['core/security/approval_key.ts']);
    assert.deepEqual(users_of(/\bverifier\??\s*:(?!\s*approval_verifier\b)/), ['core/security/approval_key.ts']);
    assert.deepEqual(users_of(/\bverifier\s*[,}]/), [], 'no shorthand verifier property either');
});

test('no production code signs an approval itself; signatures come only from the helper', () => {
    assert.deepEqual(users_of(/\b(createSign|generateKeyPair(Sync)?|createPrivateKey)\b|\bsign\s*\(\s*['"]sha256/), []);
    assert.deepEqual(users_of(/\brun_helper\s*\(/), ['cli/commands/approval/pubkey.ts', 'cli/context/operator_approval.ts']);
});

test('only CLI commands behind the operator approval call approveChange or revokeChange, and MCP and the server never do', () => {
    assert.deepEqual(users_of(/\.approveChange\s*\(|approveProjectChange\s*\(/).filter((path) => path !== 'core/project/project_memory.ts'),
        ['cli/commands/asset/common.ts', 'cli/commands/skill/approve.ts', 'cli/commands/skill/bind.ts']);
    assert.deepEqual(users_of(/\.revokeChange\s*\(/), ['cli/commands/asset/govern.ts', 'cli/commands/skill/archive.ts', 'cli/commands/skill/reject.ts']);
    assert.deepEqual(users_of(/\bopen_operator\s*\(/), [
        'cli/commands/asset/common.ts', 'cli/commands/asset/govern.ts', 'cli/commands/skill/approve.ts', 'cli/commands/skill/archive.ts',
        'cli/commands/skill/bind.ts', 'cli/commands/skill/reject.ts',
    ]);
    assert.deepEqual(users_of(/approveChange|revokeChange|open_operator|asset_signer/).filter((path) => path.startsWith('mcp/') || path.startsWith('server/')), []);
});
