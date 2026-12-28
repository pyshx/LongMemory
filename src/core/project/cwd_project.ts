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
 *  file  : src/core/project/cwd_project.ts
 *  usage : implements the LongMemory cwd project component
 */


import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { git_common_dir, origin_url } from './git_config.js';
import { repository_id } from './repository_id.js';

export type cwd_project = { cwd: string; root: string; project_id: string; project_name: string; source: 'longmemory' | 'git' | 'folder' };

type identity = Pick<cwd_project, 'project_id' | 'project_name'>;

const real_path = (path: string) => existsSync(path) ? realpathSync.native(path) : path;

// The hash keeps two folders of one name apart. A repository id has a slash and this never does.
const folder_identity = (folder: string): identity => {
    const path = real_path(folder);
    const label = basename(path).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'folder';
    return { project_id: `${label}-${createHash('sha256').update(path).digest('hex').slice(0, 12)}`, project_name: basename(path) || 'folder' };
};

const git_identity = (git_root: string): identity => {
    const common_dir = git_common_dir(git_root);
    const remote = origin_url(common_dir);
    const project_id = remote === null ? null : repository_id(remote);
    if (project_id !== null) return { project_id, project_name: basename(project_id) };
    // Worktrees share the common directory, so they share its folder's identity.
    return folder_identity(['.git', '.bare'].includes(basename(common_dir)) ? dirname(common_dir) : common_dir);
};

// `root` is where the local config and database live: the nearest .longmemory folder, else the git
// root, else the folder itself. LongMemory creates .longmemory by itself, and in the home folder it
// is above every other folder, so it never names the project.
export function detect_cwd_project(input = process.cwd()): cwd_project {
    const cwd = resolve(input);
    let cursor = cwd;
    let git_root: string | null = null;
    let memory_root: string | null = null;
    while (true) {
        if (!memory_root && existsSync(resolve(cursor, '.longmemory'))) memory_root = cursor;
        if (!git_root && existsSync(resolve(cursor, '.git'))) git_root = cursor;
        const parent = dirname(cursor);
        if (parent === cursor) break;
        cursor = parent;
    }
    return {
        cwd, root: memory_root ?? git_root ?? cwd,
        ...(git_root ? git_identity(git_root) : folder_identity(cwd)),
        source: memory_root ? 'longmemory' : git_root ? 'git' : 'folder',
    };
}
