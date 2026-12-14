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
 *  file  : src/core/security/approval_key.ts
 *  usage : loads the operator's root-owned approval public key
 */


import { createPublicKey } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, type Stats } from 'node:fs';
import { dirname } from 'node:path';
import { key_id_of, key_verifier, rejecting_verifier, type approval_verifier, type installed_key } from './approval.js';

export const approval_key_path = '/usr/local/etc/longmemory/approval.pub';

export type key_problem = 'missing' | 'unreadable' | 'not_regular' | 'not_root_owned' | 'group_or_world_writable' | 'unsafe_directory' | 'bad_pem' | 'not_p256';

export type file_facts = { readonly uid: number; readonly mode: number; readonly is_file: boolean; readonly is_directory: boolean };
export type key_stat = { file(fd: number): file_facts; directory(path: string): file_facts };

const facts = (stat: Stats): file_facts => ({ uid: stat.uid, mode: stat.mode, is_file: stat.isFile(), is_directory: stat.isDirectory() });
const system_stat: key_stat = { file: (fd) => facts(fstatSync(fd)), directory: (path) => facts(lstatSync(path)) };

const closed_to_others = (entry: file_facts): boolean => (entry.mode & 0o022) === 0;
const safe_directory = (entry: file_facts): boolean => entry.is_directory && entry.uid === 0 && closed_to_others(entry);

const ancestors = (path: string): string[] => {
    const found: string[] = [];
    for (let directory = dirname(path); ; directory = dirname(directory)) {
        found.push(directory);
        if (dirname(directory) === directory) return found;
    }
};
const max_key_bytes = 4096;

export const parse_public_key = (pem: string): installed_key | 'bad_pem' | 'not_p256' => {
    if (!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/.test(pem)) return 'bad_pem';
    let public_key;
    try { public_key = createPublicKey({ key: pem, format: 'pem' }); }
    catch { return 'bad_pem'; }
    if (public_key.asymmetricKeyType !== 'ec' || public_key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return 'not_p256';
    return { key_id: key_id_of(public_key), public_key };
};

// Opens without following a final symlink and checks the opened file itself, so a swap between
// the check and the read cannot substitute another file.
export const read_installed_key = (path: string = approval_key_path, stat: key_stat = system_stat): installed_key | key_problem => {
    let fd: number;
    try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
        return code === 'ELOOP' ? 'not_regular' : 'unreadable';
    }
    try {
        const file = stat.file(fd);
        if (!file.is_file) return 'not_regular';
        if (file.uid !== 0) return 'not_root_owned';
        if (!closed_to_others(file)) return 'group_or_world_writable';
        if (!ancestors(path).every((directory) => safe_directory(stat.directory(directory)))) return 'unsafe_directory';
        const bytes = readFileSync(fd);
        if (bytes.length > max_key_bytes) return 'bad_pem';
        return parse_public_key(bytes.toString('utf8'));
    } catch (error) {
        if (typeof (error as NodeJS.ErrnoException).code === 'string') return 'unreadable';
        throw error;
    } finally { closeSync(fd); }
};

export const key_problem_text = (problem: key_problem, path: string = approval_key_path): string => ({
    missing: `no approval key is installed at ${path}`,
    unreadable: `${path} could not be read`,
    not_regular: `${path} is not a regular file`,
    not_root_owned: `${path} is not owned by root`,
    group_or_world_writable: `${path} is writable by its group or by everyone`,
    unsafe_directory: `${dirname(path)} or a directory above it is not owned by root, is a symlink, or is writable by its group or by everyone; every directory from / down to the key must be root-owned and closed to group and world writes`,
    bad_pem: `${path} is not a PEM public key`,
    not_p256: `${path} is not a P-256 public key`,
})[problem];

export const verifier_of = (key: installed_key | key_problem): approval_verifier => typeof key === 'string' ? rejecting_verifier : key_verifier(key);

const recheck_ms = 1_000;
let current: { identity: string; checked_at: number; verifier: approval_verifier } | null = null;

const identity = (): string => {
    try {
        const stat = lstatSync(approval_key_path);
        return `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.uid}:${stat.mode}`;
    } catch { return 'missing'; }
};

const current_verifier = (): approval_verifier => {
    const now = Date.now();
    if (current && now - current.checked_at < recheck_ms) return current.verifier;
    const seen = identity();
    if (current?.identity === seen) {
        current.checked_at = now;
        return current.verifier;
    }
    current = { identity: seen, checked_at: now, verifier: verifier_of(read_installed_key()) };
    return current.verifier;
};

export const installed_verifier: approval_verifier = {
    verify: (payload, signature) => current_verifier().verify(payload, signature),
    key_usable: () => current_verifier() !== rejecting_verifier,
};
