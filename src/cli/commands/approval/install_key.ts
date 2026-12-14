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
 *  file  : src/cli/commands/approval/install_key.ts
 *  usage : installs the operator's approval public key, root-owned, after the operator confirms its fingerprint
 */


import { closeSync, constants, fchmodSync, fchownSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { key_fingerprint } from '../../../core/security/approval.js';
import { approval_key_path, key_problem_text, parse_public_key, read_installed_key } from '../../../core/security/approval_key.js';
import type { cli_command } from '../../context/cli_context.js';
import { command_flags } from '../../context/cli_context.js';
import { install_key_hint } from '../../context/operator_approval.js';
import { emit } from '../../output/pretty.js';

const max_pem_bytes = 4096;

const read_stdin = (): string => {
    const chunks: Buffer[] = [];
    const buffer = Buffer.alloc(max_pem_bytes + 1);
    let total = 0;
    for (;;) {
        const read = readSync(0, buffer, 0, buffer.length, null);
        if (read === 0) break;
        chunks.push(Buffer.from(buffer.subarray(0, read)));
        total += read;
        if (total > max_pem_bytes) throw new Error('install-key read more than a public key from stdin');
    }
    return Buffer.concat(chunks).toString('utf8');
};

// Asks on the controlling terminal, since stdin carries the key.
const ask_terminal = (question: string): string => {
    const fd = openSync('/dev/tty', 'r+');
    try {
        writeSync(fd, question);
        const buffer = Buffer.alloc(256);
        const read = readSync(fd, buffer, 0, buffer.length, null);
        return buffer.subarray(0, read).toString('utf8').trim();
    } finally { closeSync(fd); }
};

const assert_safe_directory = (path: string): void => {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.uid !== 0 || (stat.mode & 0o022) !== 0) throw new Error(`${path} must be a root-owned directory closed to group and world writes`);
};

// Writes beside the target and renames over it, so a reader sees the old key or the new one.
const write_root_file = (path: string, text: string): void => {
    const temporary = join(dirname(path), `.approval.pub.${process.pid}.tmp`);
    const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    try {
        fchownSync(fd, 0, 0);
        fchmodSync(fd, 0o644);
        writeSync(fd, text);
        fsyncSync(fd);
    } catch (error) {
        closeSync(fd);
        unlinkSync(temporary);
        throw error;
    }
    closeSync(fd);
    renameSync(temporary, path);
};

export const approval_install_key_command: cli_command = async (context) => {
    command_flags(context, []);
    if (process.geteuid?.() !== 0) throw new Error(`install-key writes a root-owned key and must run as root; ${install_key_hint}`);
    if (process.stdin.isTTY) throw new Error(`install-key reads the public key from stdin; ${install_key_hint}`);
    const pem = read_stdin();
    const key = parse_public_key(pem);
    if (typeof key === 'string') throw new Error(`stdin is not a P-256 public key in PEM form (${key})`);
    const fingerprint = key_fingerprint(key.public_key);
    const typed = ask_terminal('Type the first 16 characters of the fingerprint that longmemory approval pubkey printed: ').toLowerCase();
    if (typed !== key.key_id) throw new Error(`the typed fingerprint does not match the key on stdin, whose fingerprint is ${fingerprint}; nothing was installed`);
    const installed = read_installed_key();
    if (typeof installed !== 'string' && installed.key_id === key.key_id && readFileSync(approval_key_path, 'utf8') === pem) {
        emit(context, { ok: true, path: approval_key_path, key_id: key.key_id, fingerprint, unchanged: true }, () => `The approval key ${fingerprint} is already installed at ${approval_key_path}`);
        return;
    }
    mkdirSync(dirname(approval_key_path), { recursive: true, mode: 0o755 });
    assert_safe_directory(dirname(approval_key_path));
    write_root_file(approval_key_path, pem);
    const check = read_installed_key();
    if (typeof check === 'string') throw new Error(`the installed key does not load: ${key_problem_text(check)}`);
    emit(context, { ok: true, path: approval_key_path, key_id: key.key_id, fingerprint, unchanged: false }, () => [
        `Installed the approval key ${fingerprint} at ${approval_key_path}.`,
        'Approvals signed by an earlier key no longer verify; approve those skills and assets again.',
    ].join('\n'));
};
