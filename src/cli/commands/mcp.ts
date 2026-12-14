/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/____/_/   \__, /
*                      /____/                                 /____/
*
*  cavira oss (c) 2026  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/cli/commands/mcp.ts
*  usage : runs the local MCP server or proxies stdio to a remote server
*/


import { existsSync } from 'node:fs';
import { client_config_path, resolve_client_config, type resolved_client } from '../client/client_config.js';
import { run_remote_mcp_proxy, remote_proxy_error, resolve_proxy_project_id } from '../../mcp/transports/remote_proxy.js';
import { run_mcp_stdio } from '../../mcp/transports/stdio.js';
import { default_mcp_tool_names, mcp_tool_names, type mcp_tool_name } from '../../mcp/security/tool_allowlist.js';
import type { cli_command, cli_context } from '../context/cli_context.js';
import { command_flags, flag, flags, has } from '../context/cli_context.js';
import { cli_error, exit_codes } from '../output/errors.js';
import { emit } from '../output/pretty.js';
import { panel } from '../output/panel.js';

const space_pattern = /^(personal|all|team:[a-z0-9][a-z0-9._-]{0,63})$/;

const allowed_tools = (context: cli_context): mcp_tool_name[] => {
    const requested = flags(context, 'allow-tools').flatMap((value) => value.split(',')).map((name) => name.trim()).filter(Boolean);
    const unknown = requested.find((name) => !(mcp_tool_names as readonly string[]).includes(name));
    if (unknown) throw new cli_error('validation_error', `unknown MCP tool in --allow-tools: ${unknown}`, exit_codes.validation);
    return [...new Set([...default_mcp_tool_names, ...requested as mcp_tool_name[]])];
};

export const local_mcp_config = (context: cli_context, space: string | null) => ({
    db_path: context.db_path,
    project_id: context.project_id,
    user_id: context.user_id,
    tenant_id: context.env.LONGMEMORY_TENANT_ID?.trim() || 'default',
    read_only: has(context, 'read-only'),
    audit_path: flag(context, 'audit') ?? `${context.db_path}.mcp-audit.jsonl`,
    env: context.env,
    requested_space: space,
    space_explicit: space !== null,
    allowed_tools: allowed_tools(context),
    allow_remote_embeddings: has(context, 'allow-remote-embeddings'),
});

// Without --remote a configured server is named on stderr and skipped, and client.json is not parsed.
const resolve_remote = (context: cli_context): resolved_client => {
    if (has(context, 'remote')) {
        const remote = resolve_client_config({ server: flag(context, 'server'), token_file: flag(context, 'token-file') }, context.env);
        if (remote.mode === 'local') {
            throw new cli_error('validation_error', '--remote needs --server with --token-file, LONGMEMORY_SERVER_URL with LONGMEMORY_TOKEN, or a client config from auth:login', exit_codes.validation);
        }
        return remote;
    }
    const remote_flag = ['server', 'token-file', 'space'].find((key) => has(context, key));
    if (remote_flag) throw new cli_error('validation_error', `--${remote_flag} requires --remote`, exit_codes.validation);
    const config_path = context.env.XDG_CONFIG_HOME?.trim() || context.env.HOME?.trim() ? client_config_path(context.env) : null;
    const ignored = [
        ...(config_path && existsSync(config_path) ? [config_path] : []),
        ...['LONGMEMORY_SERVER_URL', 'LONGMEMORY_TOKEN'].filter((key) => context.env[key]?.trim()),
    ];
    if (ignored.length) context.io.stderr(`[longmemory] ignoring remote server config (${ignored.join(', ')}); running local MCP, pass --remote to use the server\n`);
    return { mode: 'local' };
};

export const mcp_command: cli_command = async (context) => {
    command_flags(context, ['read-only', 'audit', 'server', 'token-file', 'space', 'allow-tools', 'remote']);
    const remote = resolve_remote(context);
    const explicit_space = flag(context, 'space')?.trim() || null;
    const space = explicit_space
        ?? context.env.LONGMEMORY_SPACE?.trim()
        ?? (remote.mode === 'remote' ? remote.config.space : null);
    if (space && !space_pattern.test(space)) {
        throw new cli_error('validation_error', `invalid space: ${space}`, exit_codes.validation);
    }
    if (remote.mode === 'remote') {
        // The remote server enforces permissions from the token; silently accepting these
        // local-only flags would let a host believe it is read-only when it is not.
        if (has(context, 'read-only')) {
            throw new cli_error('validation_error', '--read-only is not supported with a remote server; scope the token instead', exit_codes.validation);
        }
        if (flag(context, 'audit') !== undefined) {
            throw new cli_error('validation_error', '--audit is not supported with a remote server; the server owns its audit log', exit_codes.validation);
        }
        if (has(context, 'allow-tools')) {
            throw new cli_error('validation_error', '--allow-tools is not supported with a remote server; the server owns its tool list', exit_codes.validation);
        }
    }
    const local = remote.mode === 'local' ? local_mcp_config(context, space) : null;
    const project_id = remote.mode === 'remote'
        ? resolve_proxy_project_id({ flag_project_id: flag(context, 'project'), env: context.env, config_project_id: remote.config.project_id, cwd: context.cwd })
        : context.project_id;
    const transport = remote.mode === 'remote' ? 'remote' : 'local';

    if (context.dry_run) {
        const result = remote.mode === 'remote'
            ? { ok: true, command: 'mcp', dry_run: true, transport, server_url: remote.config.server_url, space, project_id, user_id: context.user_id }
            : { ok: true, command: 'mcp', dry_run: true, transport, space, db_path: context.db_path, project_id, user_id: context.user_id, read_only: true, allowed_tools: local!.allowed_tools };
        const rows: Array<[string, unknown]> = [
            ...(remote.mode === 'remote'
                ? [['Server', remote.config.server_url] as [string, unknown], ['Permissions', 'server-defined'] as [string, unknown]]
                : [['Database', context.db_path] as [string, unknown], ['Mode', 'read-only preview'] as [string, unknown], ['Tools', local!.allowed_tools.length] as [string, unknown]]),
            ['Transport', transport],
            ['Space', space ?? 'read default'],
            ['Project', project_id],
            ['User', context.user_id],
        ];
        emit(context, result, () => panel(`MCP configuration is valid (${transport}); stdio transport was not started.`, context.colors, {
            title: 'MCP preview', kind: 'warning', width: context.terminal_width,
            rows,
        }));
        return;
    }

    if (remote.mode === 'remote') {
        try {
            await run_remote_mcp_proxy({ server_url: remote.config.server_url, token: remote.config.token, space, project_id, cwd: context.cwd });
        } catch (error) {
            if (error instanceof remote_proxy_error) {
                throw new cli_error(
                    error.code,
                    error.message,
                    error.code === 'authentication_failed' ? exit_codes.permission : exit_codes.generic,
                );
            }
            throw error;
        }
        return;
    }

    await run_mcp_stdio(local!);
};
