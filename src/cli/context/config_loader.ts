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
 *  file  : src/cli/context/config_loader.ts
 *  usage : implements the LongMemory config loader component
 */


import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { ensure_private_dir, ensure_private_file } from '../../core/security/private_files.js';
import { detect_cwd_project } from '../../core/project/cwd_project.js';

export type cli_value = string | boolean | string[];
export type parsed_cli = { command: string; flags: Map<string, cli_value>; positionals: string[] };
export type local_cli_config = {
    db_path?: string; project_id?: string; project_name?: string; user_id?: string; token_budget?: number;
    connectors?: Record<string, Record<string, unknown>>;
};

export const output_flags = ['json', 'jsonl', 'pretty', 'compact', 'no-color', 'silent'] as const;

const bool_flags = new Set([...output_flags, 'interactive', 'dry-run', 'help', 'version', 'debug', 'mcp-http', 'read-only', 'all', 'proposed', 'stdin', 'force', 'create', 'adopt-default', 'remote', 'allow-remote-embeddings', 'allow-remote-transcription']);
const global_flags = new Set(['db', 'project', 'user', 'control-db', ...output_flags, 'interactive', 'dry-run', 'token-budget', 'cwd', 'help', 'version', 'debug', 'allow-remote-embeddings']);

export function parse_argv(argv: string[]): parsed_cli {
    const flags = new Map<string, cli_value>();
    const words: string[] = [];
    for (let index = 0; index < argv.length; index++) {
        const item = argv[index];
        if (item === '--') { words.push(...argv.slice(index + 1)); break; }
        if (!item.startsWith('--')) { words.push(item); continue; }
        const split = item.indexOf('=');
        const key = item.slice(2, split < 0 ? undefined : split);
        if (!key) throw new Error('flag names cannot be empty');
        if (split >= 0 && bool_flags.has(key)) {
            const text = item.slice(split + 1);
            if (text === 'false' || text === '0') { flags.delete(key); continue; }
            if (text !== 'true' && text !== '1') throw new Error(`--${key} takes true, false, 1 or 0`);
            flags.set(key, true);
            continue;
        }
        if (split < 0 && !bool_flags.has(key) && (!argv[index + 1] || argv[index + 1].startsWith('--'))) throw new Error(`--${key} requires a value`);
        const value: string | boolean = split >= 0 ? item.slice(split + 1)
            : bool_flags.has(key) ? true : argv[++index];
        const prior = flags.get(key);
        flags.set(key, prior === undefined ? value : Array.isArray(prior) ? [...prior, String(value)] : [String(prior), String(value)]);
    }
    const group = ['project', 'connectors', 'agent', 'memory', 'maintenance', 'skill', 'code', 'session', 'asset', 'auth', 'users', 'teams', 'tokens', 'spaces', 'approval'].includes(words[0]) && words[1] ? `${words.shift()}:${words.shift()}` : words.shift() ?? 'status';
    return { command: group, flags, positionals: words };
}

export const flag_value = (args: parsed_cli, key: string) => {
    const value = args.flags.get(key);
    return Array.isArray(value) ? value.at(-1) : typeof value === 'string' ? value : undefined;
};
export const has_flag = (args: parsed_cli, key: string) => args.flags.has(key);
export const assert_known_global = (args: parsed_cli, local: readonly string[]) => {
    const allowed = new Set([...global_flags, ...local]);
    const unknown = [...args.flags.keys()].find((key) => !allowed.has(key));
    if (unknown) throw new Error(`unknown flag: --${unknown}`);
};

export function load_local_config(root: string): local_cli_config {
    const path = resolve(root, '.longmemory', 'config.json');
    if (!existsSync(path)) return {};
    try { return JSON.parse(readFileSync(path, 'utf8')) as local_cli_config; }
    catch (error) { throw new Error(`invalid LongMemory config at ${path}: ${error instanceof Error ? error.message : String(error)}`); }
}

export function save_local_config(root: string, config: local_cli_config): string {
    const path = resolve(root, '.longmemory', 'config.json');
    ensure_private_dir(dirname(path));
    chmodSync(dirname(path), 0o700);
    ensure_private_file(path);
    writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    return path;
}

const default_db_path = '.longmemory/project.db';

const expand_home = (path: string, env: NodeJS.ProcessEnv) => {
    if (path !== '~' && !path.startsWith('~/')) return path;
    const home = env.HOME?.trim();
    if (!home) throw new Error(`HOME is not set, so ${path} cannot be expanded`);
    return join(home, path.slice(1));
};

// A relative db path would follow whatever directory the host launched the CLI from.
const db_path = (requested: string, root: string, env: NodeJS.ProcessEnv) => {
    if (requested === ':memory:') return requested;
    const path = expand_home(requested, env);
    if (!isAbsolute(path) && normalize(path) !== default_db_path) throw new Error(`database path must be absolute or start with ~/: ${requested}`);
    return resolve(root, path);
};

export function resolved_config(args: parsed_cli, env: NodeJS.ProcessEnv) {
    const detected = detect_cwd_project(flag_value(args, 'cwd') ?? process.cwd());
    const local = load_local_config(detected.root);
    const budget = Number(flag_value(args, 'token-budget') ?? env.LONGMEMORY_TOKEN_BUDGET ?? local.token_budget ?? 2048);
    if (!Number.isInteger(budget) || budget < 64) throw new Error('--token-budget must be an integer of at least 64');
    const requested_project = flag_value(args, 'project') ?? env.LONGMEMORY_PROJECT_ID ?? local.project_id;
    const requested_db = flag_value(args, 'db') ?? env.LONGMEMORY_DB_PATH ?? local.db_path ?? default_db_path;
    const requested_control = flag_value(args, 'control-db') ?? env.LONGMEMORY_CONTROL_DB ?? 'longmemory-control.db';
    return {
        detected, local,
        cwd: detected.cwd,
        db_path: db_path(requested_db, detected.root, env),
        control_db_path: requested_control === ':memory:' ? requested_control : resolve(detected.root, expand_home(requested_control, env)),
        project_id: !requested_project || requested_project === 'current' ? detected.project_id : requested_project,
        project_name: local.project_name ?? detected.project_name,
        user_id: flag_value(args, 'user') ?? env.LONGMEMORY_USER_ID ?? local.user_id ?? 'default',
        token_budget: budget,
    };
}