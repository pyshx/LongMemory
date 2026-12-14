import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run_cli_app } from '../cli_app.js';
import { has_flag, parse_argv, resolved_config } from './config_loader.js';

const with_dirs = () => {
    const root = mkdtempSync(join(tmpdir(), 'longmemory-config-'));
    const home = join(root, 'home');
    const cwd = join(root, 'work');
    return { home, cwd, cleanup: () => rmSync(root, { recursive: true, force: true }) };
};

const resolve_db = (argv: string[], env: NodeJS.ProcessEnv, cwd: string) => resolved_config(parse_argv(['status', '--cwd', cwd, ...argv]), env);

test('--db ~/x.db resolves under HOME, not under a folder named ~', () => {
    const dirs = with_dirs();
    try {
        const config = resolve_db(['--db', '~/x.db', '--control-db', '~/control.db'], { HOME: dirs.home }, dirs.cwd);
        assert.equal(config.db_path, join(dirs.home, 'x.db'));
        assert.equal(config.control_db_path, join(dirs.home, 'control.db'));
    } finally {
        dirs.cleanup();
    }
});

test('a relative db path other than the default is rejected from the flag and the env', () => {
    const dirs = with_dirs();
    try {
        assert.throws(() => resolve_db(['--db', './x.db'], { HOME: dirs.home }, dirs.cwd), /must be absolute/);
        assert.throws(() => resolve_db([], { HOME: dirs.home, LONGMEMORY_DB_PATH: 'data/x.db' }, dirs.cwd), /must be absolute/);
    } finally {
        dirs.cleanup();
    }
});

test('the default db path, :memory:, and absolute paths are accepted', () => {
    const dirs = with_dirs();
    try {
        assert.equal(resolve_db([], { HOME: dirs.home }, dirs.cwd).db_path.endsWith(join('.longmemory', 'project.db')), true);
        assert.equal(resolve_db(['--db', './.longmemory/project.db'], { HOME: dirs.home }, dirs.cwd).db_path, resolve_db([], { HOME: dirs.home }, dirs.cwd).db_path);
        assert.equal(resolve_db(['--db', ':memory:'], { HOME: dirs.home }, dirs.cwd).db_path, ':memory:');
        assert.equal(resolve_db(['--db', join(dirs.home, 'a.db')], { HOME: dirs.home }, dirs.cwd).db_path, join(dirs.home, 'a.db'));
    } finally {
        dirs.cleanup();
    }
});

test('~ in --db without HOME is an error', () => {
    const dirs = with_dirs();
    try {
        assert.throws(() => resolve_db(['--db', '~/x.db'], {}, dirs.cwd), /HOME is not set/);
    } finally {
        dirs.cleanup();
    }
});

test('the CLI reports a relative db path as a validation error', async () => {
    const dirs = with_dirs();
    try {
        const output: string[] = [];
        const code = await run_cli_app(['status', '--json', '--db', 'x.db', '--cwd', dirs.cwd], { HOME: dirs.home }, { stdout: (value) => output.push(value), stderr: (value) => output.push(value), terminal: false });
        assert.equal(code, 2);
        assert.match(output.join('\n'), /validation_error/);
    } finally {
        dirs.cleanup();
    }
});

test('a boolean flag set to false or 0 is off, true or 1 is on, and any other value is an error', () => {
    for (const [arg, on] of [['--remote=false', false], ['--remote=0', false], ['--remote --remote=false', false], ['--remote=true', true], ['--remote=1', true], ['--remote', true]] as const) {
        assert.equal(has_flag(parse_argv(['mcp', ...arg.split(' ')]), 'remote'), on, arg);
    }
    assert.throws(() => parse_argv(['mcp', '--allow-remote-embeddings=yes']), /takes true, false, 1 or 0/);
});

test('--allow-remote-embeddings=false keeps ingest off the network', async () => {
    const dirs = with_dirs();
    const real_fetch = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => { calls.push(String(url)); throw new Error('network refused in test'); }) as typeof fetch;
    try {
        for (const value of ['false', '0']) {
            const output: string[] = [];
            const env = { HOME: dirs.home, LONGMEMORY_EMBEDDING_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-fake', LONGMEMORY_EMBEDDING_FALLBACK: 'none', LONGMEMORY_EMBEDDING_MAX_RETRIES: '0' };
            const code = await run_cli_app([`--allow-remote-embeddings=${value}`, 'ingest', 'the deploy window opens at nine', '--json', '--db', join(dirs.home, `${value}.db`), '--cwd', dirs.cwd], env, { stdout: (line) => output.push(line), stderr: (line) => output.push(line), terminal: false });
            assert.equal(code, 0, output.join('\n'));
            assert.match(output.join('\n'), /needs --allow-remote-embeddings/);
        }
        assert.deepEqual(calls, []);
    } finally {
        globalThis.fetch = real_fetch;
        dirs.cleanup();
    }
});
