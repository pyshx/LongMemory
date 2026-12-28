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
 *  file  : src/core/project/git_config.ts
 *  usage : reads the origin remote of a git checkout without running git
 */


import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

// A checkout is untrusted: a pipe in place of a file would block the read, and a huge one would fill
// memory. A file that cannot be read counts as missing, so a broken checkout never stops a command.
const max_file_bytes = 1_048_576;

const read_small_file = (path: string): string | null => {
    try {
        const stat = statSync(path);
        return stat.isFile() && stat.size <= max_file_bytes ? readFileSync(path, 'utf8') : null;
    } catch {
        return null;
    }
};

const common_dir_of = (git_dir: string): string => {
    const common = read_small_file(resolve(git_dir, 'commondir'))?.trim();
    return common ? resolve(git_dir, common) : git_dir;
};

const is_git_dir = (path: string) => existsSync(resolve(path, 'HEAD')) && (existsSync(resolve(path, 'objects')) || existsSync(resolve(path, 'commondir')));

// git sets core.worktree for every submodule, and moves it to config.worktree when the submodule has
// settings per worktree. Other repositories rarely have it.
const names_its_checkout = (git_dir: string) => ['config', 'config.worktree'].some((file) =>
    /^[ \t]*\[core\][^\n]*(?:\n(?![ \t]*\[)[^\n]*)*?\n[ \t]*worktree[ \t]*=/im.test(read_small_file(resolve(git_dir, file)) ?? ''));

// git keeps a submodule's git directory in modules/ of the repository that contains it, and nests
// them. The outermost one is the repository the user cloned.
const containing_git_dir = (git_dir: string): string => {
    let outermost = git_dir;
    for (let cursor = dirname(git_dir); cursor !== dirname(cursor); cursor = dirname(cursor)) {
        if (basename(cursor) === 'modules' && is_git_dir(dirname(cursor))) outermost = dirname(cursor);
    }
    return outermost;
};

// The directory a repository's worktrees share. In a linked worktree or a submodule .git is a file
// that names the git directory, and a linked worktree's git directory names the common one. A
// submodule gives the directory of the repository that contains it: that repository's authors chose
// the submodule's URL and commit, so the URL does not prove whose content it is.
export function git_common_dir(git_root: string): string {
    const entry = resolve(git_root, '.git');
    const pointer = read_small_file(entry)?.match(/^gitdir: (.+?)\r?\n?$/)?.[1];
    if (!pointer) return common_dir_of(entry);
    const common_dir = common_dir_of(resolve(git_root, pointer));
    // The folders above may hold tracked files made to look like a git directory, so only a submodule
    // is looked up in them.
    return names_its_checkout(common_dir) ? common_dir_of(containing_git_dir(common_dir)) : common_dir;
}

const url_line = /^\s*url\s*=\s*(?:"([^"\\]*)"|([^\s"#;\\]+))\s*(?:[#;].*)?$/i;

// The first URL of the `origin` remote, the one git fetches from. Files named by include.path,
// config.worktree and url.*.insteadOf are not followed, and a value with escapes is not read.
export function origin_url(common_dir: string): string | null {
    let in_origin = false;
    for (const line of (read_small_file(resolve(common_dir, 'config')) ?? '').split('\n')) {
        if (/^\s*\[/.test(line)) in_origin = /^\s*\[remote\s+"origin"\]/.test(line);
        const url = in_origin ? line.replace(/^\s*\[[^\]]*\]/, '').match(url_line) : null;
        if (url) return url[1] ?? url[2];
    }
    return null;
}
