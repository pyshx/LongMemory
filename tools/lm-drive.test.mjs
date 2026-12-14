import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const TOOL_DIR = dirname(fileURLToPath(import.meta.url));
const DRIVER = join(TOOL_DIR, 'lm-drive.mjs');

function drive(scenario_path) {
    const work = mkdtempSync(join(tmpdir(), 'lm-drive-test-'));
    const out = join(work, 'transcript.txt');
    const result = spawnSync(process.execPath, [DRIVER, scenario_path, '--out', out, '--lane', join(work, 'lane')], { encoding: 'utf8' });
    return { ...result, transcript: readFileSync(out, 'utf8') };
}

test('smoke scenario lists 16 tools and recalls the ingested line', () => {
    const run = drive(join(TOOL_DIR, 'scenarios', 'smoke.json'));
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /PASS list tools: 16 tools/);
    assert.match(run.stdout, /PASS recall the line: .*blue heron named Wren/);
    assert.match(run.transcript, /ALL PASS/);
});

test('a failing expectation exits non-zero and names the step', () => {
    const scenario = join(mkdtempSync(join(tmpdir(), 'lm-drive-scenario-')), 'failing.json');
    writeFileSync(scenario, JSON.stringify({
        steps: [
            { name: 'list tools', mcp: 'tools/list' },
            { name: 'recall a line never ingested', mcp: 'tools/call', params: { name: 'longmemory_recall', arguments: { query: 'absent', mode: 'strict' } }, expect: { contains: ['never-ingested-canary'] } },
            { name: 'unreached', cli: ['status', '--json'] },
        ],
    }));
    const run = drive(scenario);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /failed step: recall a line never ingested/);
    assert.match(run.transcript, /FAILED at step "recall a line never ingested"/);
    assert.doesNotMatch(run.transcript, /unreached/);
});
