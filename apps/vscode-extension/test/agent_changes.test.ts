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
 *  file  : apps/vscode-extension/test/agent_changes.test.ts
 *  usage : tests that a recorded agent change fits the memory text limit
 */


import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { max_patch_bytes, render_agent_change } from '../src/agent_changes.js';

const core_limits = readFileSync(resolve(__dirname, '../../../src/core/security/limits.ts'), 'utf8');
const max_memory_text_chars = Number(/export const max_memory_text_chars = ([\d_]+);/.exec(core_limits)?.[1]?.replaceAll('_', ''));

test('the patch cap equals the core memory text limit', () => {
    assert.equal(max_patch_bytes, max_memory_text_chars);
});

test('an agent change set fits the memory text limit even when the patch setting asks for more', () => {
    const change = {
        id: 'change-1', agent: 'codex' as const, confidence: 'explicit' as const, started_at: 1, updated_at: 2,
        files: [{ path: 'big.txt', language: 'plaintext', before: '', after: 'line é\n'.repeat(40_000), changed_at: 2 }],
    };
    for (const setting of [65_536, 524_288]) {
        const rendered = render_agent_change(change, setting);
        assert.ok(rendered);
        assert.ok(rendered.text.length <= max_memory_text_chars, `${rendered.text.length} characters with maxPatchBytes ${setting}`);
        assert.equal(rendered.metadata.truncated, true);
    }
});
