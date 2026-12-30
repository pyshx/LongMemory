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
 *  file  : src/core/project/repository_id.test.ts
 *  usage : tests the project id a git remote URL gives
 */


import assert from 'node:assert/strict';
import test from 'node:test';
import { repository_id } from './repository_id.js';

test('every spelling of one remote gives one id', () => {
    const spellings: Record<string, string[]> = {
        'acme/widgets': [
            'git@github.com:acme/widgets.git', 'git@github.com:Acme/Widgets', 'org-1234@github.com:acme/widgets.git',
            'https://github.com/acme/widgets', 'https://github.com/acme/widgets.git/', 'http://www.github.com/acme/widgets.git',
            'ssh://git@github.com/acme/widgets.git', 'ssh://git@ssh.github.com:443/acme/widgets.git', 'https://user:s3cret@GitHub.com/acme/widgets.git',
        ],
        'git.example.com/team/sub/widgets': [
            'git@git.example.com:team/sub/widgets.git', 'https://git.example.com/team/sub/widgets', 'ssh://git@GIT.example.com:22/team/sub/widgets.git',
            'https://git.example.com:443/team/sub/widgets.git', 'http://git.example.com:80/team/sub/widgets',
        ],
        'git.example.com%3A8443/acme/widgets': ['https://git.example.com:8443/acme/widgets.git'],
        'git.example.com/org/My%20Project/_git/app': ['https://git.example.com/org/My%20Project/_git/app'],
        'localhost./acme/widgets': ['http://localhost/acme/widgets.git', 'git@localhost:acme/widgets.git'],
        'git.example.com/srv/app': ['alice@git.example.com:/srv/app', 'ssh://bob@git.example.com/srv/app/.git'],
    };
    for (const [id, remotes] of Object.entries(spellings)) {
        for (const remote of remotes) assert.equal(repository_id(remote), id, remote);
    }
});

test('different repositories never share an id', () => {
    const remotes = [
        'https://github.com/a-b/c', 'https://github.com/a/b-c', 'https://github.com/a.b/c', 'https://github.com/a/b.c', 'https://github.com/a/b_c',
        'https://git.example.com/a/b-c', 'https://git.example.com/a-b/c', 'https://git.example.com/a/b/c', 'https://git.example.com/a%2Fb/c',
        'https://other.example.com/a/b-c', 'git@ab:c-d', 'git@ab:c/d', 'git@github:a/b-c', 'https://github.com.evil.example/a/b-c',
        'https://git.example.com/A/b/c', 'https://git.example.com:8443/a/b/c', 'http://git.example.com:443/a/b/c', 'ssh://git@git.example.com:8443/a/b-c',
        'https://git.example.com/a%20b/c', 'https://git.example.com/a%2520b/c', 'https://git.example.com/a%3Ab/c',
    ];
    const ids = remotes.map(repository_id).filter((id) => id !== null);
    assert.equal(new Set(ids).size, ids.length, ids.join(' '));
    assert.equal(ids.length, remotes.length - 1, 'only the dotted GitHub owner, which GitHub does not allow, has no id');
});

test('an id holds only characters that are safe in world keys, asset URLs and permission lists', () => {
    for (const remote of ['https://git.example.com/a:b,c/d%0Ae', 'git@git.example.com:a b/\u{1f600}<x>']) {
        assert.match(repository_id(remote) ?? '', /^[\w.~%!'()*/-]+$/, remote);
    }
});

test('a remote that names no shared repository has no id', () => {
    for (const remote of [
        '', '/srv/git/app.git', '../app', 'file:///srv/git/app.git', 'C:\\git\\app', 'C:/git/app', 'ext::sh -c whoami', 'helper::https://github.com/a/b',
        'ssh:///a/b', 'https://github.com/acme', 'https://github.com/a/b/c', 'https://git.example.com/', 'https://git.example.com/%zz/app',
        'git@git.example.com:../app', 'alice@git.example.com:app', 'ssh://alice@git.example.com/~/app',
        'https://user:12/s3cret@git.example.com/a/b', 'user:s3cret@git.example.com:a/b', `https://git.example.com/${'a'.repeat(300)}/b`,
    ]) assert.equal(repository_id(remote), null, remote);
});

test('a URL that git and a URL parser could read differently has no id', () => {
    for (const remote of [
        // git decodes these before it looks for the host, so it connects to 127.0.0.1.
        'git://127.0.0.1:19418%2F@github.com/acme/widgets', 'ssh://127.0.0.1%2F@github.com/acme/widgets', 'ssh://git%40127.0.0.1%2Fx@github.com/acme/widgets',
        // Any other % before the path is refused too.
        'https://127.0.0.1%2F@github.com/acme/widgets', 'https://github%2Ecom/acme/widgets',
        'https://127.0.0.1\\@github.com/acme/widgets', 'https://github.com\\@127.0.0.1/acme/widgets', 'https://github.com/acme\\widgets',
        'https://git\thub.com/acme/widgets', 'https://github.com/acme/wid\ngets', ' https://github.com/acme/widgets', 'https://github.com/acme/widgets\u0000',
        'https://a@127.0.0.1@github.com/acme/widgets', 'git@127.0.0.1@github.com:acme/widgets', 'https://@github.com/acme/widgets', 'https:///github.com/acme/widgets',
        'https://github.com:/acme/widgets', 'https://github.com:99999999/acme/widgets', 'https://github.com:8443/acme/widgets',
        'https://\uff47ithub.com/acme/widgets', 'https://github\u3002com/acme/widgets', 'ssh://-oProxyCommand=x/acme/widgets', 'ssh://git@[::1]/acme/widgets', '[github.com:22]:acme/widgets',
        'https://github.com/evil/fork/../../acme/widgets', 'https://github.com/evil/%2e%2e/acme/widgets', 'https://github.com/acme/widgets%2Fx', 'https://github.com/acme//widgets',
        'https://git.example.com/acme\\widgets', 'https://git.example.com/acme/wid\ngets', 'https://git.example.com/acme//widgets', 'ssh://-oProxyCommand.example.com/acme/widgets',
        'https://github.com/acme/widgets?x=1', 'https://git.example.com/get?repo=a', 'ssh://git@git.example.com/a#b',
    ]) assert.equal(repository_id(remote), null, JSON.stringify(remote));
});

test('git:// has no id, because nothing proves which host answered', () => {
    assert.equal(repository_id('git://github.com/acme/widgets.git'), null);
});

