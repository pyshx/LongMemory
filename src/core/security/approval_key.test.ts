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
 *  file  : src/core/security/approval_key.test.ts
 *  usage : tests that only a root-owned P-256 approval key is trusted
 */


import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { unverified_problem } from './approval.js';
import { key_problem_text, read_installed_key, verifier_of, type file_facts, type key_stat } from './approval_key.js';
import { software_key } from './software_key.test.js';

const root_file: file_facts = { uid: 0, mode: 0o100644, is_file: true, is_directory: false };
const root_directory: file_facts = { uid: 0, mode: 0o40755, is_file: false, is_directory: true };
const stat_as = (file: Partial<file_facts> = {}, directory: Partial<file_facts> = {}): key_stat => ({
    file: () => ({ ...root_file, ...file }),
    directory: () => ({ ...root_directory, ...directory }),
});

const key_dir = (t: { after(fn: () => void): void }) => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-approval-key-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
};

test('a root-owned P-256 public key closed to group and world writes is trusted', (t) => {
    const operator = software_key();
    const path = join(key_dir(t), 'approval.pub');
    writeFileSync(path, operator.pem);
    const key = read_installed_key(path, stat_as());
    assert.ok(typeof key !== 'string', `expected a key, got ${String(key)}`);
    assert.equal(key.key_id, operator.key.key_id);
});

test('a key file not owned by root, or writable by group or world, or in an unsafe directory is refused', (t) => {
    const path = join(key_dir(t), 'approval.pub');
    writeFileSync(path, software_key().pem);
    assert.equal(read_installed_key(path, stat_as({ uid: 501 })), 'not_root_owned');
    assert.equal(read_installed_key(path, stat_as({ mode: 0o100664 })), 'group_or_world_writable');
    assert.equal(read_installed_key(path, stat_as({ mode: 0o100646 })), 'group_or_world_writable');
    assert.equal(read_installed_key(path, stat_as({}, { uid: 501 })), 'unsafe_directory');
    assert.equal(read_installed_key(path, stat_as({}, { mode: 0o40777 })), 'unsafe_directory');
    assert.equal(read_installed_key(path), 'not_root_owned', 'the real owner of a test file is not root');
});

test('a key file that is present but refused reads as no usable key', (t) => {
    const path = join(key_dir(t), 'approval.pub');
    writeFileSync(path, software_key().pem);
    for (const stat of [stat_as({ uid: 501 }), stat_as({}, { mode: 0o40777 })]) {
        const verifier = verifier_of(read_installed_key(path, stat));
        assert.equal(verifier.key_usable?.(), false);
        assert.equal(unverified_problem(null, null, verifier), 'no usable key');
    }
});

test('the key is refused when any directory above it, up to the root, is unsafe', (t) => {
    const path = join(key_dir(t), 'approval.pub');
    writeFileSync(path, software_key().pem);
    const seen: string[] = [];
    const with_ancestor = (unsafe: string, facts: Partial<file_facts>): key_stat => ({
        ...stat_as(),
        directory: (directory) => { seen.push(directory); return { ...root_directory, ...(directory === unsafe ? facts : {}) }; },
    });
    assert.ok(typeof read_installed_key(path, with_ancestor('', {})) !== 'string');
    assert.deepEqual(seen.at(-1), '/', 'the walk reaches the root');
    assert.equal(seen.length, path.split('/').length - 1, 'the walk checks every directory between the key and the root');
    for (const ancestor of [dirname(dirname(path)), '/']) {
        assert.equal(read_installed_key(path, with_ancestor(ancestor, { uid: 501 })), 'unsafe_directory', `${ancestor} owned by a user`);
        assert.equal(read_installed_key(path, with_ancestor(ancestor, { mode: 0o40775 })), 'unsafe_directory', `${ancestor} group writable`);
        assert.equal(read_installed_key(path, with_ancestor(ancestor, { is_directory: false })), 'unsafe_directory', `${ancestor} a symlink`);
    }
    assert.match(key_problem_text('unsafe_directory', path), /every directory from \/ down to the key/);
});

test('a symlink to a key is refused without being followed', (t) => {
    const dir = key_dir(t);
    writeFileSync(join(dir, 'real.pub'), software_key().pem);
    symlinkSync(join(dir, 'real.pub'), join(dir, 'approval.pub'));
    assert.equal(read_installed_key(join(dir, 'approval.pub'), stat_as()), 'not_regular');
});

test('a missing file, a directory, a non-P-256 key, a private key, and garbage are refused', (t) => {
    const dir = key_dir(t);
    assert.equal(read_installed_key(join(dir, 'absent.pub'), stat_as()), 'missing');
    assert.equal(read_installed_key(dir, stat_as({ is_file: false, is_directory: true })), 'not_regular');
    const write = (name: string, text: string) => { writeFileSync(join(dir, name), text); return join(dir, name); };
    const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const ed = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const private_pem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    assert.equal(read_installed_key(write('p384.pub', p384), stat_as()), 'not_p256');
    assert.equal(read_installed_key(write('ed.pub', ed), stat_as()), 'not_p256');
    assert.equal(read_installed_key(write('private.pem', private_pem), stat_as()), 'bad_pem');
    assert.equal(read_installed_key(write('garbage.pub', 'not a key'), stat_as()), 'bad_pem');
    assert.equal(read_installed_key(write('huge.pub', 'A'.repeat(10_000)), stat_as()), 'bad_pem');
});

test('an I/O error reading the key reads as unreadable, and any other error surfaces', (t) => {
    const path = join(key_dir(t), 'approval.pub');
    writeFileSync(path, software_key().pem);
    const io_error = Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    assert.equal(read_installed_key(path, { ...stat_as(), file: () => { throw io_error; } }), 'unreadable');
    assert.throws(() => read_installed_key(path, { ...stat_as(), directory: () => { throw new TypeError('a bug'); } }), TypeError);
});

test('every problem has operator-facing text naming the path', () => {
    for (const problem of ['missing', 'unreadable', 'not_regular', 'not_root_owned', 'group_or_world_writable', 'unsafe_directory', 'bad_pem', 'not_p256'] as const) {
        assert.match(key_problem_text(problem, '/x/approval.pub'), /\/x/);
    }
});
