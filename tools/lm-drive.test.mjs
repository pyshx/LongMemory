import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const TOOL_DIR = dirname(fileURLToPath(import.meta.url));
const DRIVER = join(TOOL_DIR, 'lm-drive.mjs');

function scratch(prefix) {
    return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

function write_scenario(steps) {
    const path = join(scratch('lm-drive-scenario-'), 'scenario.json');
    writeFileSync(path, JSON.stringify({ steps }));
    return path;
}

function drive(scenario_path, { env = process.env, root } = {}) {
    const work = scratch('lm-drive-test-');
    const out = join(work, 'transcript.txt');
    const lane = join(work, 'lane');
    const args = [DRIVER, scenario_path, '--out', out, '--lane', lane, ...(root ? ['--root', root] : [])];
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', env });
    return { ...result, lane, transcript: existsSync(out) ? readFileSync(out, 'utf8') : undefined };
}

test('smoke scenario lists 16 tools and recalls the ingested line', () => {
    const run = drive(join(TOOL_DIR, 'scenarios', 'smoke.json'));
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /PASS list tools: 16 tools/);
    assert.match(run.stdout, /PASS recall the line: .*blue heron named Wren/);
    assert.match(run.transcript, /ALL PASS/);
});

test('a failing expectation exits non-zero and names the step', () => {
    const run = drive(write_scenario([
        { name: 'list tools', mcp: 'tools/list' },
        { name: 'recall a line never ingested', mcp: 'tools/call', params: { name: 'longmemory_recall', arguments: { query: 'absent', mode: 'strict' } }, expect: { contains: ['never-ingested-canary'] } },
        { name: 'unreached', cli: ['status', '--json'] },
    ]));
    assert.equal(run.status, 1);
    assert.match(run.stderr, /failed step: recall a line never ingested/);
    assert.match(run.transcript, /FAILED at step "recall a line never ingested"/);
    assert.doesNotMatch(run.transcript, /unreached/);
});

test('children run with HOME and TMPDIR inside the lane', () => {
    const run = drive(write_scenario([
        { name: 'print env', exec: ['sh', '-c', 'echo "home=$HOME"; echo "tmp=$TMPDIR"'] },
        { name: 'cli default paths stay in the lane', cli: ['init', '--json'], expect: { not_contains: [process.env.HOME] } },
    ]));
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.ok(run.transcript.includes(`home=${run.lane}/home`), run.transcript);
    assert.ok(run.transcript.includes(`tmp=${run.lane}/tmp`), run.transcript);
});

test('${PROJECT} names the project that the MCP child resolves from the lane folder', () => {
    const run = drive(write_scenario([
        { name: 'decide', mcp: 'tools/call', params: { name: 'longmemory_remember_decision', arguments: { project_id: '${PROJECT}', decision: 'Use the lane-name canary', reason: 'test' } } },
        { name: 'read through the cli', cli: ['project', 'decisions', '--db', '${DB}', '--project', '${PROJECT}', '--json'], expect: { contains: ['lane-name canary'] } },
        { name: 'read through mcp without a project id', mcp: 'tools/call', params: { name: 'longmemory_project_context', arguments: { task: 'lane-name canary', mode: 'planning' } }, expect: { contains: ['lane-name canary'] } },
    ]));
    assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('the sandbox denies writes to a sibling dir, launchers, and the DNS socket', () => {
    const sibling = scratch('lm-drive-sibling-');
    const run = drive(write_scenario([
        { name: 'write sibling', exec: ['sh', '-c', `echo x > ${sibling}/escaped`], expect: { error: true, contains: ['Operation not permitted'] } },
        { name: 'osascript', exec: ['/usr/bin/osascript', '-e', 'return 1'], expect: { error: true, contains: ['Operation not permitted'] } },
        { name: 'launchctl via sh', exec: ['sh', '-c', 'launchctl help'], expect: { error: true } },
        { name: 'dns socket', exec: ['node', '-e', "require('net').connect('/private/var/run/mDNSResponder').on('connect',()=>process.exit(0)).on('error',e=>{console.error(e.code);process.exit(3)})"], expect: { error: true, contains: ['EPERM'] } },
    ]));
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(existsSync(join(sibling, 'escaped')), false);
});

test('a failed command fails its step even when the needle matches', () => {
    const run = drive(write_scenario([
        { name: 'needle then exit 3', exec: ['sh', '-c', 'echo needle; exit 3'], expect: { contains: ['needle'] } },
    ]));
    assert.equal(run.status, 1);
    assert.match(run.stdout, /FAIL needle then exit 3: expected ok/);
});

test('needles match the text inside MCP tool content', () => {
    const run = drive(write_scenario([
        { name: 'ingest quoted', mcp: 'tools/call', params: { name: 'longmemory_ingest', arguments: { text: 'The heron said "hello" to the kestrel', source: 'manual' } } },
        { name: 'recall quoted', mcp: 'tools/call', params: { name: 'longmemory_recall', arguments: { query: 'heron said hello kestrel', mode: 'strict' } }, expect: { contains: ['said "hello" to the kestrel'] } },
    ]));
    assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('stray stdout from the MCP child fails the step and is recorded', () => {
    const root = scratch('lm-drive-fake-root-');
    mkdirSync(join(root, 'dist', 'cli'), { recursive: true });
    writeFileSync(join(root, 'dist', 'cli', 'index.js'), `
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.id === undefined) return;
    if (message.method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '0' } } }));
    else console.log('stray banner text');
});
`);
    const run = drive(write_scenario([{ name: 'list tools', mcp: 'tools/list' }]), { root });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /failed step: list tools/);
    assert.match(run.transcript, /non-JSON stdout line from mcp child: "stray banner text"/);
});

test('a spawn failure fails the step and still writes the transcript', () => {
    const run = drive(write_scenario([{ name: 'list tools', mcp: 'tools/list' }]), { env: { ...process.env, PATH: '/nonexistent' } });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.transcript, /mcp child error ENOENT/);
    assert.match(run.transcript, /FAILED at step "list tools"/);
});

for (const [label, step, message] of [
    ['cli given as a string', { name: 'bad cli', cli: 'status --json' }, /cli must be an array of strings/],
    ['exec with a non-string item', { name: 'bad exec', exec: ['echo', 3] }, /exec must be an array of strings/],
    ['a misspelled step key', { name: 'typo', exec: ['true'], expct: { error: true } }, /unknown keys: expct/],
]) {
    test(`a scenario with ${label} is rejected at load`, () => {
        const run = drive(write_scenario([step]));
        assert.equal(run.status, 2);
        assert.match(run.stderr, message);
    });
}

const open_pty = ['sh', '-c', 'echo | script -q /dev/null echo pty-opened'];

test('a scenario cannot open a pseudo-terminal unless it sets allow_pty', () => {
    const denied = drive(write_scenario([
        { name: 'open a pty', exec: open_pty, expect: { error: true, contains: ['openpty: Operation not permitted'], not_contains: ['pty-opened'] } },
    ]));
    assert.equal(denied.status, 0, denied.stdout + denied.stderr);
    assert.match(denied.transcript, /^pty denied$/m);
    const path = join(scratch('lm-drive-scenario-'), 'scenario.json');
    writeFileSync(path, JSON.stringify({ allow_pty: true, steps: [{ name: 'open a pty', exec: open_pty, expect: { contains: ['pty-opened'] } }] }));
    const allowed = drive(path);
    assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
    assert.match(allowed.transcript, /^pty allowed$/m);
});

test('a scenario with an unknown top-level key or a non-boolean allow_pty is refused', () => {
    for (const scenario of [{ steps: [{ exec: ['true'] }], allowpty: true }, { steps: [{ exec: ['true'] }], allow_pty: 'yes' }]) {
        const path = join(scratch('lm-drive-scenario-'), 'scenario.json');
        writeFileSync(path, JSON.stringify(scenario));
        assert.equal(drive(path).status, 2);
    }
});
