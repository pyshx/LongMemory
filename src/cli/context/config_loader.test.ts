import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run_cli_app } from '../cli_app.js';
import { parse_argv, resolved_config } from './config_loader.js';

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
