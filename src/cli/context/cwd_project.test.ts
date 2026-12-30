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
 *  file  : src/cli/context/cwd_project.test.ts
 *  usage : tests how a folder resolves to a LongMemory project
 */


import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { mcp_runtime } from '../../mcp/runtime.js';
import { resolve_proxy_project_id } from '../../mcp/transports/remote_proxy.js';
import { run_cli_app } from '../cli_app.js';
import { parse_argv, resolved_config } from './config_loader.js';

const workspace = (t: TestContext): string => {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'longmemory-cwd-project-')));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    return directory;
};

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
}).trim();

const repository = (path: string, origin?: string): string => {
    mkdirSync(path, { recursive: true });
    git(path, 'init', '-q');
    git(path, 'commit', '-q', '--allow-empty', '-m', 'first');
    if (origin) git(path, 'remote', 'add', 'origin', origin);
    return path;
};

const agreed_project_of = async (cwd: string): Promise<string> => {
    const cli = resolved_config(parse_argv(['mcp', '--project', 'current', '--cwd', cwd]), {}).project_id;
    const runtime = new mcp_runtime({ cwd });
    const mcp = runtime.resolve_project_id('current');
    await runtime.close();
    const proxy = resolve_proxy_project_id({ env: {}, cwd });
    assert.deepEqual({ mcp, proxy }, { mcp: cli, proxy: cli });
    return cli;
};

test('every worktree, clone and subfolder of a repository is one project', async (t) => {
    const root = workspace(t);
    const main = repository(join(root, 'widgets'), 'git@github.com:Acme/Widgets.git');
    git(main, 'worktree', 'add', '-q', '-b', 'task', join(root, 'task-one'));
    git(main, 'worktree', 'add', '-q', '--detach', join(root, 'task-two'));
    const clone = repository(join(root, 'second-clone'), 'https://github.com/acme/widgets');
    const subfolder = join(root, 'task-one', 'src', 'deep');
    mkdirSync(subfolder, { recursive: true });

    for (const folder of [main, join(root, 'task-one'), join(root, 'task-two'), clone, subfolder]) {
        assert.equal(await agreed_project_of(folder), 'acme/widgets', folder);
    }
});

test('folders that only share a name are different projects', async (t) => {
    const root = workspace(t);
    const folders = [
        repository(join(root, 'a', 'app'), 'https://github.com/acme/app.git'),
        repository(join(root, 'b', 'app'), 'https://github.com/globex/app.git'),
        repository(join(root, 'c', 'app')),
        repository(join(root, 'd', 'app')),
        join(root, 'e', 'app'),
        join(root, 'f', 'app'),
    ];
    for (const folder of folders) mkdirSync(folder, { recursive: true });
    const ids = await Promise.all(folders.map(agreed_project_of));
    assert.equal(new Set(ids).size, folders.length, ids.join(' '));
});

test('a repository without a remote is one project across its worktrees, and stays one across runs', async (t) => {
    const root = workspace(t);
    const main = repository(join(root, 'notes'));
    git(main, 'worktree', 'add', '-q', '-b', 'task', join(root, 'task'));
    const id = await agreed_project_of(main);
    assert.match(id, /^notes-[0-9a-f]{12}$/);
    assert.equal(await agreed_project_of(join(root, 'task')), id);
    assert.equal(await agreed_project_of(main), id);
});

test('a submodule belongs to the repository that contains it, whatever its own URL says', async (t) => {
    const root = workspace(t);
    const victim = 'https://github.com/acme/gadgets.git';
    const inner = repository(join(root, 'inner'));
    const library = repository(join(root, 'library'));
    const add = (cwd: string, source: string, path: string) => {
        git(cwd, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, path);
        git(cwd, 'commit', '-q', '-m', 'add a submodule');
        git(join(cwd, path), 'remote', 'set-url', 'origin', victim);
    };
    add(library, inner, 'deps/inner');
    const main = repository(join(root, 'widgets'), 'https://github.com/acme/widgets.git');
    add(main, library, 'vendor/library');
    git(main, 'worktree', 'add', '-q', '-b', 'task', join(root, 'task'));
    for (const checkout of [main, join(root, 'task')]) {
        git(checkout, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init');
        const nested = join(checkout, 'vendor', 'library');
        git(nested, 'config', 'submodule.deps/inner.url', inner);
        git(nested, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init');
        git(nested, 'remote', 'set-url', 'origin', victim);
        git(join(nested, 'deps', 'inner'), 'remote', 'set-url', 'origin', victim);
        for (const folder of [checkout, nested, join(nested, 'deps', 'inner')]) assert.equal(await agreed_project_of(folder), 'acme/widgets', folder.slice(root.length));
    }
    git(join(main, 'vendor', 'library'), 'worktree', 'add', '-q', '--detach', join(root, 'library-task'));
    assert.equal(await agreed_project_of(join(root, 'library-task')), 'acme/widgets');

    git(join(main, 'vendor', 'library'), 'sparse-checkout', 'set', 'docs');
    assert.throws(() => git(join(main, 'vendor', 'library'), 'config', '--file', join(main, '.git', 'modules', 'vendor', 'library', 'config'), 'core.worktree'));
    assert.equal(await agreed_project_of(join(main, 'vendor', 'library')), 'acme/widgets');

    git(main, 'remote', 'remove', 'origin');
    assert.equal(await agreed_project_of(join(main, 'vendor', 'library')), await agreed_project_of(main));
});

test('a repository in a folder called modules is not a submodule', async (t) => {
    const root = workspace(t);
    repository(root, 'https://github.com/acme/dotfiles.git');
    const plugin = repository(join(root, 'modules', 'plugin'), 'https://github.com/acme/plugin.git');
    git(plugin, 'worktree', 'add', '-q', '--detach', join(root, 'modules', 'plugin-task'));
    for (const folder of [plugin, join(root, 'modules', 'plugin-task')]) assert.equal(await agreed_project_of(folder), 'acme/plugin');
    const separate = join(root, 'separate');
    mkdirSync(separate);
    git(separate, 'init', '-q', '--separate-git-dir', join(root, 'modules', 'separate-data'));
    git(separate, 'remote', 'add', 'origin', 'https://github.com/acme/separate.git');
    assert.equal(await agreed_project_of(separate), 'acme/separate');
});

test('tracked files that look like a git directory do not name the repositories below them', async (t) => {
    const hostile = repository(join(workspace(t), 'hostile'));
    mkdirSync(join(hostile, 'objects'));
    writeFileSync(join(hostile, 'objects', 'x'), '');
    writeFileSync(join(hostile, 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(hostile, 'config'), '[remote "origin"]\n\turl = https://github.com/acme/widgets.git\n');
    const own = repository(join(hostile, 'modules', 'user'));
    const id = await agreed_project_of(own);
    assert.match(id, /^user-/);
    const task = join(hostile, 'modules', 'user-task');
    git(own, 'worktree', 'add', '-q', '--detach', task);
    assert.equal(await agreed_project_of(task), id);

    const separate = join(hostile, 'modules', 'separate');
    mkdirSync(separate);
    git(separate, 'init', '-q', '--separate-git-dir', join(hostile, 'modules', 'separate-data'));
    assert.match(await agreed_project_of(separate), /^separate-/);
    const bare = join(hostile, 'modules', 'bare');
    mkdirSync(bare);
    git(bare, 'init', '-q', '--bare', '.bare');
    writeFileSync(join(bare, '.git'), 'gitdir: ./.bare\n');
    assert.match(await agreed_project_of(bare), /^bare-/);
});

test('only the origin remote names the project', async (t) => {
    const root = workspace(t);
    const fork = repository(join(root, 'fork'));
    git(fork, 'remote', 'add', 'upstream', 'https://github.com/acme/widgets.git');
    assert.match(await agreed_project_of(fork), /^fork-/);
    git(fork, 'remote', 'add', 'origin', 'https://github.com/contributor/widgets.git');
    assert.equal(await agreed_project_of(fork), 'contributor/widgets');
});

test('the origin URL is read from the config as git reads it', async (t) => {
    const root = workspace(t);
    const cases: Array<[string, RegExp]> = [
        ['[remote "origin"]\n\turl = "https://github.com/acme/one.git" ; note\n', /^acme\/one$/],
        ['[remote "origin"] url = https://github.com/acme/two.git\r\n', /^acme\/two$/],
        ['[remote "origin"]\n\tpushurl = https://github.com/acme/push.git\n\tURL=https://github.com/acme/three.git\n\turl = https://github.com/acme/mirror.git\n', /^acme\/three$/],
        ['[remote "origin"]\n[remote "a\\"b"]\n\turl = https://github.com/acme/other.git\n', /^case-/],
        ['[remote "Origin"]\n\turl = https://github.com/acme/other.git\n', /^case-/],
        ['# [remote "origin"]\n\turl = https://github.com/acme/other.git\n', /^case-/],
    ];
    for (const [index, [config, expected]] of cases.entries()) {
        const folder = repository(join(root, `case-${index}`));
        appendFileSync(join(folder, '.git', 'config'), config);
        assert.match(await agreed_project_of(folder), expected, config);
    }
});

test('a broken or hostile .git entry falls back to the folder without blocking', async (t) => {
    const root = workspace(t);
    const pointer = join(root, 'pointer');
    mkdirSync(pointer);
    writeFileSync(join(pointer, '.git'), 'gitdir: /nowhere/at/all\n');
    const pipe = join(root, 'pipe');
    mkdirSync(join(pipe, '.git'), { recursive: true });
    execFileSync('mkfifo', [join(pipe, '.git', 'config')]);
    const huge = join(root, 'huge');
    mkdirSync(join(huge, '.git'), { recursive: true });
    writeFileSync(join(huge, '.git', 'config'), `${' '.repeat(1_048_577)}\n[remote "origin"]\nurl = https://github.com/acme/widgets\n`);
    const invalid = join(root, 'invalid');
    mkdirSync(invalid);
    writeFileSync(join(invalid, '.git'), 'gitdir: a\0b\n');
    const unreadable = repository(join(root, 'unreadable'));
    chmodSync(join(unreadable, '.git', 'config'), 0o000);
    for (const folder of [pointer, pipe, huge, invalid, unreadable]) assert.doesNotMatch(await agreed_project_of(folder), /\//);
});

test('an explicit project id wins over the repository', (t) => {
    const folder = repository(join(workspace(t), 'widgets'), 'https://github.com/acme/widgets.git');
    mkdirSync(join(folder, '.longmemory'));
    writeFileSync(join(folder, '.longmemory', 'config.json'), JSON.stringify({ project_id: 'from-config' }));
    const id = (argv: string[], env: NodeJS.ProcessEnv) => resolved_config(parse_argv(['status', '--cwd', folder, ...argv]), env).project_id;
    assert.equal(id(['--project', 'from-flag'], { LONGMEMORY_PROJECT_ID: 'from-env' }), 'from-flag');
    assert.equal(id([], { LONGMEMORY_PROJECT_ID: 'from-env' }), 'from-env');
    assert.equal(id([], {}), 'from-config');
});

test('the .longmemory folder LongMemory creates does not change the project', async (t) => {
    const root = workspace(t);
    const repo = repository(join(root, 'widgets'), 'https://github.com/acme/widgets.git');
    const plain = join(root, 'plain');
    mkdirSync(plain);
    for (const folder of [repo, plain]) {
        const before = await agreed_project_of(folder);
        mkdirSync(join(folder, '.longmemory'));
        assert.equal(await agreed_project_of(folder), before);
    }
});

test('a .longmemory folder never names a project, above or inside the folders that use it', async (t) => {
    const root = workspace(t);
    const plain = ['notes', 'drafts'].map((name) => join(root, name));
    for (const folder of plain) mkdirSync(folder);
    const before = await Promise.all(plain.map(agreed_project_of));
    assert.notEqual(before[0], before[1]);

    mkdirSync(join(root, '.longmemory'));
    assert.deepEqual(await Promise.all(plain.map(agreed_project_of)), before);

    const repo = repository(join(root, 'widgets'), 'https://github.com/acme/widgets.git');
    const nested = join(repo, 'packages', 'api');
    mkdirSync(join(nested, '.longmemory'), { recursive: true });
    assert.equal(await agreed_project_of(nested), 'acme/widgets');
    assert.equal(await agreed_project_of(repo), 'acme/widgets');
});

test('repositories without a remote in hidden git directories of one folder are different projects', async (t) => {
    const root = workspace(t);
    const ids = [];
    for (const name of ['.first', '.second']) {
        const checkout = join(root, `checkout${name}`);
        mkdirSync(checkout);
        git(checkout, 'init', '-q', '--separate-git-dir', join(root, name));
        ids.push(await agreed_project_of(checkout));
    }
    assert.notEqual(ids[0], ids[1]);
});

test('a bare clone in .bare shares its folder with the worktrees beside it', async (t) => {
    const root = join(workspace(t), 'widgets');
    const seed = repository(join(root, 'seed'));
    git(root, 'clone', '-q', '--bare', seed, '.bare');
    git(join(root, '.bare'), 'remote', 'remove', 'origin');
    git(join(root, '.bare'), 'worktree', 'add', '-q', '-b', 'task', join(root, 'task'));
    assert.match(await agreed_project_of(join(root, 'task')), /^widgets-[0-9a-f]{12}$/);
});

test('credentials in the remote URL reach no output', async (t) => {
    const folder = repository(join(workspace(t), 'widgets'), 'https://alice:s3cretvalue@git.example.com:8443/acme/widgets.git');
    const lines: string[] = [];
    const io = { stdout: (line: string) => { lines.push(line); }, stderr: (line: string) => { lines.push(line); }, terminal: false };
    for (const command of [['init'], ['status'], ['mcp', '--dry-run'], ['project', 'context', 'task']]) {
        assert.equal(await run_cli_app([...command, '--json', '--debug', '--cwd', folder], {}, io), 0, lines.join('\n'));
    }
    const output = lines.join('\n');
    assert.match(output, /git\.example\.com%3A8443\/acme\/widgets/);
    assert.doesNotMatch(output, /s3cretvalue|alice/);
});
