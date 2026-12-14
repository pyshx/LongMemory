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
 *  file  : src/core/security/private_files.ts
 *  usage : creates folders and files that only their owner can read
 */


import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// Each folder this call creates is chmod 0700 after mkdir, so a loose umask cannot widen it.
// Folders that already exist keep their mode because they may be shared, such as /tmp.
export function ensure_private_dir(dir: string): void {
    const missing: string[] = [];
    for (let current = resolve(dir); !existsSync(current); current = dirname(current)) missing.unshift(current);
    for (const path of missing) {
        try {
            mkdirSync(path, { mode: 0o700 });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
            throw error;
        }
        chmodSync(path, 0o700);
    }
}

export function ensure_private_file(path: string): void {
    closeSync(openSync(path, 'a', 0o600));
    chmodSync(path, 0o600);
}

export function secure_sqlite_sidecars(path: string): void {
    for (const sidecar of [`${path}-wal`, `${path}-shm`]) {
        try {
            chmodSync(sidecar, 0o600);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
    }
}
