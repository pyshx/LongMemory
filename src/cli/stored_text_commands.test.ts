/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/
 *
 *  cavira oss (c) 2026  -  nullure (c) 2026
 *  ----------------------------------------------------------
 *  file  : src/cli/stored_text_commands.test.ts
 *  usage : walks every CLI command and checks stored text comes back only inside one envelope
 */


import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { registered_commands, run_cli_app } from './cli_app.js';
import { output_flags } from './context/config_loader.js';
import { parse_enveloped_json } from '../core/security/envelope.js';
import { create_long_memory_app } from '../server/app.js';

const marker = 'Qzmarker7f3a';

// Removes the body of the one envelope a line holds, so a marker left in it sits outside it. A
// --json line must be exactly one envelope around JSON.
const outside_envelope = (line: string, json: boolean): string => {
    const start = line.indexOf('<longmemory-data>');
    const end = line.indexOf('</longmemory-data>');
    if (start < 0 || end < start) return line;
    if (json) parse_enveloped_json(line);
    assert.equal(line.indexOf('<longmemory-data>', start + 1), -1, 'one envelope per line');
    return line.slice(0, start) + line.slice(end);
};

// Arguments for each command, given the id of a seeded memory. A command registered without an
// entry here, in not_run, or in the plain set fails the walk, so a new command cannot go unchecked.
const command_arguments = (memory_id: string): Record<string, string[]> => ({
    'status': [],
    'ingest': ['The standup moves to ten.'],
    'recall': [marker, '--mode', 'associative'],
    'explain': [memory_id],
    'timeline': [marker],
    'memory:list': [],
    'maintenance:decay': ['--all'],
    'maintenance:reinforce': [memory_id],
    'project:init': [],
    'project:context': [marker],
    'project:handoff': [marker],
    'project:decisions': [],
    'project:tasks': [],
    'project:conflicts': [],
    'skill:create': ['--id', 'skill:walk', '--name', 'Walk', '--description', 'Walks', '--triggers', 'walk', '--instructions-json', '["Walk"]'],
    'skill:list': ['--all'],
    'skill:match': [marker],
    'skill:bind': ['skill:marker', '--agents', 'codex'],
    'skill:archive': ['skill:walk'],
    'skill:approve': ['skill:marker'],
    'skill:reject': ['skill:marker'],
    'approval:install-key': [],
    'code:search': [marker],
    'code:callers': [marker],
    'code:callees': [marker],
    'code:impact': [marker],
    'session:import': [],
    'session:list': [],
    'session:discover': ['--from', 'codex'],
    'session:wiki': ['--from', 'codex', '--all'],
    'asset:register': ['--type', 'llm_wiki', '--name', 'Walk', '--description', 'Walks', '--source-type', 'docs', '--content-ref', 'longmemory://walk', '--id', 'asset:walk', '--status', 'candidate'],
    'asset:govern': ['asset:marker', '--status', 'candidate'],
    'asset:list': ['--all'],
    'asset:loadout': [marker, '--include-unbound', 'true'],
    'connectors:list': [],
    'connectors:add': [],
    'connectors:sync': ['absent-connector'],
    'connectors:status': [],
    'users:create': ['bob', '--name', `${marker} Bob`],
    'users:list': [],
    'users:disable': ['absent-user'],
    'teams:create': ['core', '--name', `${marker} core`],
    'teams:list': [],
    'teams:add': ['core', 'bob'],
    'teams:remove': ['core', 'bob'],
    'teams:disable': ['absent-team'],
    'tokens:create': ['--user', 'alice', '--label', 'walk'],
    'tokens:list': [],
    'tokens:revoke': ['absent-token'],
    'spaces:list': [],
    'agent:preflight': [marker],
    'agent:context': [marker],
    'agent:after-run': ['--summary', 'Walked the commands.'],
    'agent:remember-failure': ['--task', 'walk', '--error', 'none', '--attempted-fix', 'retry', '--why-failed', 'flaky', '--next-suggestion', 'wait'],
    'agent:manifest': ['--agent', 'codex', '--include-unbound', 'true'],
    'detect': [],
    'port': ['--from', 'codex', '--to', 'longmemory', '--all'],
    'verify': ['--from', 'codex'],
    'auth:init': ['--user', 'alice'],
    'auth:login': [],
    'auth:status': [],
    'auth:logout': [],
    'init': ['--dry-run'],
    'doctor': [],
});

// Commands the walk cannot run, and why.
const not_run: Record<string, string> = {
    'approval:pubkey': 'runs the Secure Enclave helper, which creates a key and can raise Touch ID',
    'serve': 'starts a long-running HTTP server; stored_text_surfaces.test.ts walks its routes',
    'mcp': 'starts a long-running MCP server; stored_text_surfaces.test.ts walks its tools and resources',
    'bench': 'runs the benchmark suite over synthetic data',
    'tui': 'is an interactive terminal program',
};

test('every CLI command prints stored text only inside one envelope, and only plain commands skip it', async (t) => {
    assert.ok(!(process.stdin.isTTY && process.stdout.isTTY), 'skill approve and bind would ask for Touch ID at a terminal');
    const home = mkdtempSync(join(tmpdir(), 'lm-stored-text-cli-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const env = { HOME: home, CODEX_HOME: join(home, '.codex'), XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data') };
    const db = join(home, 'project.db');
    const control_db = join(home, 'control.db');
    const remote: Record<string, string> = {};
    const cli = async (args: string[], json: boolean, mode: readonly string[] = json ? ['--json'] : []) => {
        const stdout: string[] = [];
        const stderr: string[] = [];
        const control = /^(auth|users|teams|tokens|spaces)$/.test(args[0]) ? ['--control-db', control_db] : [];
        await run_cli_app([...args, '--db', db, ...control, '--project', 'walk', ...mode], args[0] === 'auth' ? { ...env, ...remote } : env, {
            stdout: (value) => stdout.push(value), stderr: (value) => stderr.push(value), terminal: !json,
        });
        return { stdout, stderr };
    };
    const seed = async (...args: string[]) => {
        const { stdout, stderr } = await cli(args, true);
        assert.equal(stderr.join(''), '', `${args.join(' ')} failed: ${stderr.join('')}`);
        return parse_enveloped_json<Record<string, any>>(stdout.join('\n'));
    };
    const { token } = await seed('auth', 'init', '--user', 'alice', '--name', `${marker} Alice`);
    await seed('teams', 'create', 'seeded', '--name', `${marker} seeded team`);
    await seed('teams', 'add', 'seeded', 'alice');
    const server_app = create_long_memory_app({ config: {
        host: '127.0.0.1', port: 0, api_key: null, control_db_path: control_db, mcp_http: false, max_payload_size: 1_048_576,
        rate_limit: { enabled: false, window_ms: 60_000, max_requests: 100 }, log_auth: false, telemetry: true, allowed_origins: [],
        max_active_requests: 64, embedding: null,
        memory: { store: 'sqlite', db_path: join(home, 'server.db'), tenant_id: 'tenant-1', user_id: 'default', max_context_tokens: 2048 },
    } });
    const server = createServer(server_app.handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); await server_app.close(); });
    Object.assign(remote, { LONGMEMORY_SERVER_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, LONGMEMORY_TOKEN: String(token) });
    const ingested = await seed('ingest', `${marker} owns the deploy window.`);
    await seed('skill', 'create', '--id', 'skill:marker', '--name', `${marker} skill`, '--description', marker, '--triggers', marker, '--instructions-json', JSON.stringify([marker]));
    await seed('asset', 'register', '--type', 'llm_wiki', '--name', `${marker} asset`, '--description', marker, '--source-type', 'docs', '--content-ref', `longmemory://${marker}`, '--id', 'asset:marker', '--status', 'candidate');
    await seed('agent', 'after-run', '--summary', `${marker} shipped`, '--decisions', `Use ${marker}.`, '--next-steps', `${marker} rollout`);

    const sessions = join(home, '.codex', 'sessions', '2026', '12', '01');
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, 'rollout-walk.jsonl'), [
        { type: 'session_meta', payload: { session_id: `${marker}-session`, cwd: `/tmp/${marker}` } },
        { type: 'response_item', timestamp: '2026-12-01T00:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `${marker} asks for a release` }] } },
        { type: 'response_item', timestamp: '2026-12-01T00:00:05Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] } },
    ].map((line) => JSON.stringify(line)).join('\n'));
    const modes = [
        { label: 'human', json: false, flags: [] as string[] },
        ...output_flags.map((name) => ({ label: `--${name}`, json: name === 'json' || name === 'jsonl', flags: [`--${name}`] })),
    ];
    const memory_id = String(ingested.memory_id);
    const args = command_arguments(memory_id);
    const commands = registered_commands();
    let saw_marker = false;
    for (const { name, plain } of commands) {
        if (name in not_run) continue;
        assert.ok(name in args, `${name}: the walk has no arguments for this command`);
        for (const { label: mode, json, flags } of modes) {
            const { stdout, stderr } = await cli([...name.split(':'), ...args[name]], json, flags);
            assert.ok(!stderr.join('\n').includes(marker), `${name} (${mode}) printed stored text to stderr: ${stderr.join('\n')}`);
            for (const line of stdout) {
                if (plain) assert.ok(!line.includes(marker), `${name} is plain but printed stored text (${mode}): ${line}`);
                else assert.ok(!outside_envelope(line, json).includes(marker), `${name} (${mode}) printed stored text outside one envelope: ${line}`);
                saw_marker ||= line.includes(marker);
            }
        }
    }
    assert.ok(saw_marker, 'the walk must see the marker it seeded, or it proves nothing');
    for (const name of Object.keys(not_run)) assert.ok(commands.some((command) => command.name === name), `${name} is in not_run but not registered`);
    for (const { name, plain } of commands) if (name in not_run && !['approval:pubkey'].includes(name)) assert.ok(plain, `${name} is not run, so it must be plain`);
});
