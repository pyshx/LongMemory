#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const USAGE = 'usage: node tools/lm-drive.mjs <scenario.json> [--out <transcript>] [--lane <empty dir>] [--root <repo with dist/>]';
const TOOL_DIR = dirname(fileURLToPath(import.meta.url));
const PROFILE = join(TOOL_DIR, 'lm-sandbox.sb');
const ENVELOPE = join(TOOL_DIR, '..', 'dist', 'core', 'security', 'envelope.js');
const RESOLVER = join(TOOL_DIR, '..', 'dist', 'core', 'project', 'cwd_project.js');
const MCP_TIMEOUT_MS = 30_000;

function parse_args(argv) {
    const opts = { scenario: undefined, out: undefined, lane: undefined, root: resolve(TOOL_DIR, '..') };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--out' || arg === '--lane' || arg === '--root') {
            const value = argv[++i];
            if (!value) throw new Error(`${arg} needs a value`);
            opts[arg.slice(2)] = resolve(value);
        } else if (!opts.scenario && !arg.startsWith('--')) {
            opts.scenario = resolve(arg);
        } else {
            throw new Error(`unknown argument ${arg}`);
        }
    }
    if (!opts.scenario) throw new Error('missing scenario path');
    return opts;
}

function fresh_lane(requested) {
    if (!requested) return realpathSync(mkdtempSync(join(tmpdir(), 'lm-lane-')));
    mkdirSync(requested, { recursive: true });
    if (readdirSync(requested).length > 0) throw new Error(`lane dir ${requested} is not empty`);
    return realpathSync(requested);
}

function substitute(value, vars) {
    if (typeof value === 'string') return value.replace(/\$\{(\w+)\}/g, (match, name) => vars[name] ?? match);
    if (Array.isArray(value)) return value.map((item) => substitute(item, vars));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, vars)]));
    return value;
}

const EXPECT_KEYS = new Set(['ok', 'error', 'contains', 'not_contains', 'tool_count']);
const STEP_KEYS = new Set(['name', 'cli', 'mcp', 'exec', 'kill', 'params', 'stdin', 'env', 'expect', 'capture']);

function step_kind(step, label) {
    const kinds = ['cli', 'mcp', 'exec', 'kill'].filter((kind) => kind in step);
    if (kinds.length !== 1) throw new Error(`step "${label}" must have exactly one of cli, mcp, exec, kill`);
    const kind = kinds[0];
    const argv = step[kind];
    if ((kind === 'cli' || kind === 'exec') && !(Array.isArray(argv) && argv.every((arg) => typeof arg === 'string'))) {
        throw new Error(`step "${label}" ${kind} must be an array of strings`);
    }
    if (kind === 'exec' && argv.length === 0) throw new Error(`step "${label}" exec must not be empty`);
    return kind;
}

const SCENARIO_KEYS = new Set(['steps', 'allow_pty']);

function load_scenario(path, vars) {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    const unknown_top = Object.keys(raw).filter((key) => !SCENARIO_KEYS.has(key));
    if (unknown_top.length > 0) throw new Error(`scenario has unknown keys: ${unknown_top.join(', ')}`);
    if (raw.allow_pty !== undefined && typeof raw.allow_pty !== 'boolean') throw new Error('scenario "allow_pty" must be a boolean');
    if (!Array.isArray(raw.steps) || raw.steps.length === 0) throw new Error('scenario needs a non-empty "steps" array');
    const steps = raw.steps.map((step, index) => {
        const resolved = substitute(step, vars);
        const name = resolved.name ?? `step-${index + 1}`;
        const unknown_step = Object.keys(resolved).filter((key) => !STEP_KEYS.has(key));
        if (unknown_step.length > 0) throw new Error(`step "${name}" has unknown keys: ${unknown_step.join(', ')}`);
        const expect = resolved.expect ?? {};
        const unknown = Object.keys(expect).filter((key) => !EXPECT_KEYS.has(key));
        if (unknown.length > 0) throw new Error(`step "${name}" has unknown expect keys: ${unknown.join(', ')}`);
        if (expect.ok === true && expect.error === true) throw new Error(`step "${name}" expects both ok and error`);
        return { ...resolved, name, kind: step_kind(resolved, name) };
    });
    return { steps, allow_pty: raw.allow_pty === true };
}

function sandboxed(lane, command) {
    return [
        'sandbox-exec', '-f', PROFILE,
        '-D', `LANE_DIR=${lane.dir}`,
        '-D', `HOME_DIR=${lane.real_home}`,
        ...(lane.allow_pty ? ['-D', 'ALLOW_PTY=1'] : []),
        ...command,
    ];
}

function base_env(lane, extra = {}) {
    return { PATH: process.env.PATH, HOME: lane.home, TMPDIR: lane.tmp, LANG: process.env.LANG ?? 'C.UTF-8', ...extra };
}

function run_sync(lane, command, step) {
    const [bin, ...args] = sandboxed(lane, command);
    const result = spawnSync(bin, args, {
        cwd: lane.dir,
        env: base_env(lane, step.env),
        input: step.stdin ?? '',
        encoding: 'utf8',
        timeout: MCP_TIMEOUT_MS,
    });
    return {
        exit: result.status,
        signal: result.signal,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        error: result.error?.message,
    };
}

class McpChild {
    constructor(lane, cli, log) {
        const [bin, ...args] = sandboxed(lane, ['node', cli, 'mcp', '--db', lane.db, '--project', 'current']);
        this.proc = spawn(bin, args, { cwd: lane.dir, env: base_env(lane), stdio: ['pipe', 'pipe', 'pipe'] });
        this.log = log;
        this.next_id = 1;
        this.pending = new Map();
        this.stderr = '';
        this.exit = undefined;
        this.broken = undefined;
        this.proc.stderr.on('data', (chunk) => { this.stderr += chunk; });
        this.proc.stdin.on('error', (error) => {
            if (error.code !== 'EPIPE') this.fail(`mcp stdin error ${error.code ?? error.message}`);
        });
        this.proc.on('error', (error) => {
            if (this.proc.pid === undefined) this.exit = 'never started';
            this.fail(`mcp child error ${error.code ?? ''} ${error.message}`.trim());
        });
        createInterface({ input: this.proc.stdout }).on('line', (line) => this.on_line(line));
        this.proc.on('exit', (code, signal) => {
            this.exit = signal ? `signal ${signal}` : `code ${code}`;
            this.reject_pending(`mcp child exited (${this.exit})`);
        });
    }

    fail(reason) {
        this.log(`< ${reason}`);
        this.broken ??= reason;
        this.reject_pending(reason);
    }

    reject_pending(reason) {
        for (const { reject } of this.pending.values()) reject(new Error(reason));
        this.pending.clear();
    }

    on_line(line) {
        const message = parse_json(line);
        if (!message || typeof message !== 'object') {
            this.fail(`non-JSON stdout line from mcp child: ${JSON.stringify(line)}`);
            return;
        }
        const waiter = this.pending.get(message.id);
        if (!waiter) return;
        this.pending.delete(message.id);
        waiter.resolve(message);
    }

    notify(method, params) {
        const message = { jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) };
        this.proc.stdin.write(`${JSON.stringify(message)}\n`);
        return message;
    }

    request(method, params) {
        if (this.broken) return { message: undefined, reply: Promise.reject(new Error(this.broken)) };
        if (this.exit) return { message: undefined, reply: Promise.reject(new Error(`mcp child exited (${this.exit})`)) };
        const id = this.next_id++;
        const message = { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) };
        const reply = new Promise((resolve_reply, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`no reply to ${method} within ${MCP_TIMEOUT_MS} ms`));
            }, MCP_TIMEOUT_MS);
            this.pending.set(id, {
                resolve: (value) => { clearTimeout(timer); resolve_reply(value); },
                reject: (error) => { clearTimeout(timer); reject(error); },
            });
        });
        this.proc.stdin.write(`${JSON.stringify(message)}\n`);
        return { message, reply };
    }

    kill() {
        this.proc.kill('SIGKILL');
    }

    async close() {
        if (this.exit) return;
        const exited = new Promise((resolve_exit) => this.proc.once('exit', resolve_exit));
        this.proc.stdin.end();
        const timer = setTimeout(() => this.proc.kill('SIGKILL'), 2_000);
        await exited;
        clearTimeout(timer);
    }
}

function parse_json(text) {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

let parse_enveloped_json;

function parse_reply_json(text) {
    try {
        return parse_enveloped_json(text);
    } catch {
        return undefined;
    }
}

function reply_json(outcome) {
    const content = outcome.reply?.result?.content?.[0]?.text ?? outcome.reply?.result?.contents?.[0]?.text;
    return content === undefined ? parse_reply_json(outcome.stdout ?? '') : parse_reply_json(content);
}

function capture(step, outcome, vars) {
    const value = reply_json(outcome);
    for (const [name, path] of Object.entries(step.capture ?? {})) {
        const found = path.split('.').reduce((node, key) => node?.[key], value);
        if (typeof found !== 'string') return [`capture ${name}: no string at ${path}`];
        vars[name] = found;
    }
    return [];
}

function summarize(outcome) {
    const tools = outcome.reply?.result?.tools;
    if (Array.isArray(tools)) return `${tools.length} tools`;
    const content = outcome.reply?.result?.content?.[0]?.text;
    const recalled = content === undefined ? undefined : parse_reply_json(content)?.context?.text;
    const text = recalled ?? content ?? outcome.reply?.error?.message ?? outcome.failure ?? (outcome.stdout || outcome.stderr || '');
    return text.replace(/\s+/g, ' ').trim().slice(0, 200);
}

function string_leaves(value) {
    if (typeof value === 'string') return [value];
    if (value && typeof value === 'object') return Object.values(value).flatMap(string_leaves);
    return [];
}

function searchable_text(outcome) {
    if (!outcome.reply) return `${outcome.stdout ?? ''}${outcome.stderr ?? ''}${outcome.failure ?? ''}`;
    const content = outcome.reply.result?.content;
    const texts = (Array.isArray(content) ? content : []).map((part) => part?.text).filter((text) => typeof text === 'string');
    return [JSON.stringify(outcome.reply), ...texts, ...texts.flatMap((text) => string_leaves(parse_reply_json(text)))].join('\n');
}

function check(step, outcome) {
    const expect = step.expect ?? {};
    const failures = [];
    const wants_error = expect.error === true || expect.ok === false;
    if (wants_error && outcome.ok) failures.push('expected an error');
    if (!wants_error && !outcome.ok) failures.push('expected ok');
    const haystack = searchable_text(outcome);
    for (const needle of expect.contains ?? []) {
        if (!haystack.includes(needle)) failures.push(`missing "${needle}"`);
    }
    for (const needle of expect.not_contains ?? []) {
        if (haystack.includes(needle)) failures.push(`unexpected "${needle}"`);
    }
    if (expect.tool_count !== undefined) {
        const count = outcome.reply?.result?.tools?.length;
        if (count !== expect.tool_count) failures.push(`expected ${expect.tool_count} tools, got ${count}`);
    }
    return failures;
}

async function run_step(step, lane, session, log) {
    if (step.kind === 'cli' || step.kind === 'exec') {
        const command = step.kind === 'cli' ? ['node', session.cli, ...step.cli] : step.exec;
        log(`> ${step.kind} ${JSON.stringify(command)}${step.stdin ? ` stdin=${JSON.stringify(step.stdin)}` : ''}`);
        const result = run_sync(lane, command, step);
        log(`< exit=${result.exit}${result.signal ? ` signal=${result.signal}` : ''}${result.error ? ` error=${result.error}` : ''}`);
        if (result.stdout) log(`< stdout ${result.stdout.trimEnd()}`);
        if (result.stderr) log(`< stderr ${result.stderr.trimEnd()}`);
        const json = step.kind === 'cli' ? parse_reply_json(result.stdout) : undefined;
        return { ...result, ok: result.exit === 0 && json?.ok !== false };
    }
    if (step.kind === 'kill') {
        log(`> kill ${step.kill}`);
        if (step.kill !== 'mcp' || !session.mcp) return { ok: false, failure: 'no running mcp child to kill' };
        session.mcp.kill();
        session.mcp = undefined;
        return { ok: true };
    }
    if (!session.mcp) {
        session.mcp = new McpChild(lane, session.cli, log);
        const init = session.mcp.request('initialize', {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'lm-drive', version: '0' },
        });
        log(`> mcp ${JSON.stringify(init.message)}`);
        const reply = await init.reply.catch((error) => ({ failure: error.message }));
        log(`< ${JSON.stringify(reply)}`);
        if (!reply.result) return { ok: false, failure: `initialize failed: ${reply.failure ?? JSON.stringify(reply.error)}` };
        log(`> mcp ${JSON.stringify(session.mcp.notify('notifications/initialized'))}`);
    }
    const call = session.mcp.request(step.mcp, step.params);
    log(`> mcp ${JSON.stringify(call.message ?? { method: step.mcp, params: step.params })}`);
    try {
        const reply = await call.reply;
        log(`< ${JSON.stringify(reply)}`);
        return { ok: 'result' in reply && reply.result?.isError !== true, reply };
    } catch (error) {
        const stderr = session.mcp.stderr.trim();
        log(`< failure ${error.message}${stderr ? `\n< stderr ${stderr}` : ''}`);
        return { ok: false, failure: error.message };
    }
}

async function main() {
    let opts;
    try {
        opts = parse_args(process.argv.slice(2));
    } catch (error) {
        console.error(`${error.message}\n${USAGE}`);
        return 2;
    }
    const cli = join(opts.root, 'dist', 'cli', 'index.js');
    for (const built of [cli, ENVELOPE, RESOLVER]) {
        if (!existsSync(built)) {
            console.error(`${built} not found; run pnpm build`);
            return 2;
        }
    }
    ({ parse_enveloped_json } = await import(pathToFileURL(ENVELOPE).href));
    const { detect_cwd_project } = await import(pathToFileURL(RESOLVER).href);
    let lane;
    let steps;
    let vars;
    try {
        const dir = fresh_lane(opts.lane);
        const home = join(dir, 'home');
        const tmp = join(dir, 'tmp');
        mkdirSync(home);
        mkdirSync(tmp);
        lane = { dir, db: join(dir, 'lane.db'), tmp, home, real_home: realpathSync(userInfo().homedir) };
        // The MCP child runs with --project current, which names the project after the lane folder.
        const project = detect_cwd_project(lane.dir).project_id;
        vars = { LANE: lane.dir, DB: lane.db, HOME: lane.home, REAL_HOME: lane.real_home, CLI: cli, ROOT: opts.root, TOOLS: TOOL_DIR, PROJECT: project };
        const scenario = load_scenario(opts.scenario, vars);
        steps = scenario.steps;
        lane.allow_pty = scenario.allow_pty;
    } catch (error) {
        console.error(error.message);
        return 2;
    }
    const out = opts.out ?? join(lane.dir, 'transcript.txt');
    const lines = [`scenario ${opts.scenario}`, `root ${opts.root}`, `lane ${lane.dir}`, `home ${lane.home}`, `db ${lane.db}`, `pty ${lane.allow_pty ? 'allowed' : 'denied'}`];
    const log = (line) => lines.push(line);
    const session = { cli, mcp: undefined };
    const started = Date.now();
    let failed;
    try {
        for (const [index, loaded] of steps.entries()) {
            const step = substitute(loaded, vars);
            log(`\n== ${index + 1} ${step.name} (${step.kind})`);
            const outcome = await run_step(step, lane, session, log);
            const failures = check(step, outcome);
            if (failures.length === 0) failures.push(...capture(step, outcome, vars));
            const verdict = failures.length === 0 ? 'PASS' : `FAIL ${failures.join('; ')}`;
            log(verdict);
            console.log(`${verdict.split(' ')[0]} ${step.name}: ${failures.length === 0 ? summarize(outcome) : failures.join('; ')}`);
            if (failures.length > 0) {
                failed = step.name;
                break;
            }
        }
    } finally {
        await session.mcp?.close();
        log(`\n${failed ? `FAILED at step "${failed}"` : 'ALL PASS'} in ${Date.now() - started} ms`);
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, `${lines.join('\n')}\n`);
    }
    console.log(`transcript ${out}`);
    if (failed) {
        console.error(`failed step: ${failed}`);
        return 1;
    }
    return 0;
}

process.exitCode = await main();
