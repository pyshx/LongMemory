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
 *  file  : src/cli/cli_app.ts
 *  usage : implements the LongMemory cli app component
 */


import { create_cli_context, default_io, type cli_command, type cli_io } from './context/cli_context.js';
import { parse_argv } from './context/config_loader.js';
import { render_error, cli_error, exit_codes } from './output/errors.js';
import { banner, emit } from './output/pretty.js';
import { panel } from './output/panel.js';
import package_json from '../../package.json' with { type: 'json' };

type cli_command_loader = () => Promise<cli_command>;

type cli_entry = { load: cli_command_loader; plain?: true };

const commands = new Map<string, cli_entry>([
    ['init', { load: async () => (await import('./commands/init.js')).init_command, plain: true }],
    ['status', { load: async () => (await import('./commands/status.js')).status_command }],
    ['doctor', { load: async () => (await import('./commands/doctor.js')).doctor_command, plain: true }],
    ['serve', { load: async () => (await import('./commands/serve.js')).serve_command, plain: true }],
    ['mcp', { load: async () => (await import('./commands/mcp.js')).mcp_command, plain: true }],
    ['ingest', { load: async () => (await import('./commands/ingest.js')).ingest_command }],
    ['recall', { load: async () => (await import('./commands/recall.js')).recall_command }],
    ['explain', { load: async () => (await import('./commands/explain.js')).explain_command }],
    ['purge', { load: async () => (await import('./commands/purge.js')).purge_command }],
    ['timeline', { load: async () => (await import('./commands/timeline.js')).timeline_command }],
    ['memory:list', { load: async () => (await import('./commands/memory/list.js')).memory_list_command }],
    ['maintenance:decay', { load: async () => (await import('./commands/maintenance/decay.js')).maintenance_decay_command }],
    ['maintenance:reinforce', { load: async () => (await import('./commands/maintenance/reinforce.js')).maintenance_reinforce_command }],
    ['bench', { load: async () => (await import('./commands/bench.js')).bench_command, plain: true }],
    ['project:init', { load: async () => (await import('./commands/project/init.js')).project_init_command }],
    ['project:context', { load: async () => (await import('./commands/project/context.js')).project_context_command }],
    ['project:handoff', { load: async () => (await import('./commands/project/handoff.js')).project_handoff_command }],
    ['project:decisions', { load: async () => (await import('./commands/project/decisions.js')).project_decisions_command }],
    ['project:tasks', { load: async () => (await import('./commands/project/tasks.js')).project_tasks_command }],
    ['project:conflicts', { load: async () => (await import('./commands/project/conflicts.js')).project_conflicts_command }],
    ['project:link', { load: async () => (await import('./commands/project/link.js')).project_link_command }],
    ['project:unlink', { load: async () => (await import('./commands/project/link.js')).project_unlink_command }],
    ['project:links', { load: async () => (await import('./commands/project/link.js')).project_links_command }],
    ['skill:create', { load: async () => (await import('./commands/skill/create.js')).skill_create_command }],
    ['skill:list', { load: async () => (await import('./commands/skill/list.js')).skill_list_command }],
    ['skill:match', { load: async () => (await import('./commands/skill/match.js')).skill_match_command }],
    ['skill:bind', { load: async () => (await import('./commands/skill/bind.js')).skill_bind_command }],
    ['skill:archive', { load: async () => (await import('./commands/skill/archive.js')).skill_archive_command }],
    ['skill:approve', { load: async () => (await import('./commands/skill/approve.js')).skill_approve_command }],
    ['skill:reject', { load: async () => (await import('./commands/skill/reject.js')).skill_reject_command }],
    ['approval:pubkey', { load: async () => (await import('./commands/approval/pubkey.js')).approval_pubkey_command }],
    ['code:search', { load: async () => (await import('./commands/code/search.js')).code_search_command }],
    ['code:callers', { load: async () => (await import('./commands/code/callers.js')).code_callers_command }],
    ['code:callees', { load: async () => (await import('./commands/code/callees.js')).code_callees_command }],
    ['code:impact', { load: async () => (await import('./commands/code/impact.js')).code_impact_command }],
    ['session:import', { load: async () => (await import('./commands/session/import.js')).session_import_command }],
    ['session:list', { load: async () => (await import('./commands/session/list.js')).session_list_command }],
    ['session:discover', { load: async () => (await import('./commands/session/discover.js')).session_discover_command }],
    ['session:wiki', { load: async () => (await import('./commands/session/wiki.js')).session_wiki_command }],
    ['asset:register', { load: async () => (await import('./commands/asset/register.js')).asset_register_command }],
    ['asset:govern', { load: async () => (await import('./commands/asset/govern.js')).asset_govern_command }],
    ['asset:list', { load: async () => (await import('./commands/asset/list.js')).asset_list_command }],
    ['asset:loadout', { load: async () => (await import('./commands/asset/loadout.js')).asset_loadout_command }],
    ['connectors:list', { load: async () => (await import('./commands/connectors/list.js')).connectors_list_command }],
    ['connectors:add', { load: async () => (await import('./commands/connectors/add.js')).connectors_add_command }],
    ['connectors:sync', { load: async () => (await import('./commands/connectors/sync.js')).connectors_sync_command }],
    ['connectors:status', { load: async () => (await import('./commands/connectors/status.js')).connectors_status_command }],
    ['auth:init', { load: async () => (await import('./commands/auth/init.js')).auth_init_command }],
    ['auth:login', { load: async () => (await import('./commands/auth/login.js')).auth_login_command }],
    ['auth:status', { load: async () => (await import('./commands/auth/status.js')).auth_status_command }],
    ['auth:logout', { load: async () => (await import('./commands/auth/logout.js')).auth_logout_command, plain: true }],
    ['users:create', { load: async () => (await import('./commands/users/create.js')).users_create_command }],
    ['users:list', { load: async () => (await import('./commands/users/list.js')).users_list_command }],
    ['users:disable', { load: async () => (await import('./commands/users/disable.js')).users_disable_command }],
    ['teams:create', { load: async () => (await import('./commands/teams/create.js')).teams_create_command }],
    ['teams:list', { load: async () => (await import('./commands/teams/list.js')).teams_list_command }],
    ['teams:add', { load: async () => (await import('./commands/teams/add.js')).teams_add_command }],
    ['teams:remove', { load: async () => (await import('./commands/teams/remove.js')).teams_remove_command }],
    ['teams:disable', { load: async () => (await import('./commands/teams/disable.js')).teams_disable_command }],
    ['tokens:create', { load: async () => (await import('./commands/tokens/create.js')).tokens_create_command }],
    ['tokens:list', { load: async () => (await import('./commands/tokens/list.js')).tokens_list_command }],
    ['tokens:revoke', { load: async () => (await import('./commands/tokens/revoke.js')).tokens_revoke_command }],
    ['spaces:list', { load: async () => (await import('./commands/spaces/list.js')).spaces_list_command }],
    ['agent:preflight', { load: async () => (await import('./commands/agent/preflight.js')).agent_preflight_command }],
    ['agent:context', { load: async () => (await import('./commands/agent/context.js')).agent_context_command }],
    ['agent:after-run', { load: async () => (await import('./commands/agent/after_run.js')).agent_after_run_command }],
    ['agent:remember-failure', { load: async () => (await import('./commands/agent/remember_failure.js')).agent_remember_failure_command }],
    ['agent:manifest', { load: async () => (await import('./commands/agent/manifest.js')).agent_manifest_command }],
    ['detect', { load: async () => (await import('./commands/porter/detect.js')).detect_command }],
    ['port', { load: async () => (await import('./commands/porter/port.js')).port_command }],
    ['verify', { load: async () => (await import('./commands/porter/verify.js')).verify_command }],
    ['tui', { load: async () => (await import('./commands/porter/tui.js')).tui_command, plain: true }],
]);

const help = {
    ok: true,
    name: 'longmemory',
    subtitle: 'Hydrograph memory for agents',
    usage: 'longmemory <command> [arguments] [flags]',
    global_flags: ['--db <path>', '--project <id>', '--user <id>', '--control-db <path>', '--json', '--jsonl', '--pretty', '--compact', '--no-color', '--silent', '--interactive', '--dry-run', '--token-budget <number>', '--cwd <path>'],
    commands: [
        'status', 'init', 'doctor', 'serve [--host <host>] [--port <port>] [--mcp-http] [--allow-remote-embeddings]', 'mcp [--read-only] [--allow-tools <a,b>] [--allow-remote-embeddings] [--remote [--server <url> --token-file <path>] [--space <space>]]',
        'ingest "memory" [--stdin] [--type <type>] [--source <source>]', 'recall "query" [--mode <mode>]', 'explain <memory-id>',
        'purge <memory-id> | --project <id> | --match <text> [--audit <path>]',
        'timeline <entity|project|memory>', 'memory list [--limit <n>] [--status <status>]',
        'maintenance decay [--limit <n>] [--all]', 'maintenance reinforce <memory-id>',
        'bench', 'project <init|context|handoff|decisions|tasks|conflicts|links>', 'project link <old> <repository> [--create]', 'project unlink <old>',
        'skill <create|list|match|bind|approve|reject|archive>',
        'approval pubkey',
        'code <search|callers|callees|impact>',
        'session <import|list|discover|wiki>',
        'asset <register|govern|list|loadout>',
        'connectors <list|add|sync [--allow-remote-transcription]|status>', 'agent <preflight|context|after-run|remember-failure|manifest>',
        'auth init --user <id> [--name <name>] [--adopt-default] [--write-token <path>]',
        'auth <login|status|logout> [--server <url>] [--token-file <path>] [--stdin] [--space <space>]',
        'users <create|list|disable>', 'teams <create|list|add|remove|disable>',
        'tokens <create|list|revoke>', 'spaces list [--user <id>]',
        'detect', 'port --from <harness> --to longmemory (--all | --id <id>...) [--force] [--jsonl]',
        'session wiki --from <harness> (--all | --id <id>...) [--name <name>] [--agent <id>]',
        'verify --from <harness> [--sample <n>]', 'tui',
    ],
};

const human_help = (context: ReturnType<typeof create_cli_context>) => [
    banner(context), '', panel('Fast local memory for coding agents and terminal-first developers.', context.colors, { title: 'longmemory', kind: 'info', width: context.terminal_width }), '',
    context.colors.title('Usage'), '  longmemory <command> [arguments] [flags]', '', context.colors.title('Start here'),
    '  longmemory tui', '  longmemory detect', '  longmemory project context "your task"', '  longmemory agent preflight "your task" --json', '',
    context.colors.title('Commands'), ...help.commands.map((command) => `  ${context.colors.info(command)}`), '',
    context.colors.muted('Run with --json for stable machine output. Interactive prompts are opt-in only.'),
].join('\n');

export const resolve_cli_argv = (argv: string[], terminal: boolean): string[] => argv.length === 0 && terminal ? ['tui'] : argv;

export async function run_cli_app(argv = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env, io: cli_io = default_io()): Promise<number> {
    let context: ReturnType<typeof create_cli_context> | null = null;
    try {
        const args = parse_argv(resolve_cli_argv(argv, io.terminal ?? Boolean(process.stdout.isTTY)));
        const entry = commands.get(args.command);
        const help_or_version = ['help', 'version'].includes(args.command) || args.flags.has('help') || args.flags.has('version');
        context = create_cli_context(args, env, io, !help_or_version && entry?.plain !== true);
        if (args.command === 'version' || args.flags.has('version')) {
            emit(context, { ok: true, name: package_json.name, version: package_json.version }, () => `longmemory ${package_json.version}`);
            return context.exit_code;
        }
        if (args.command === 'help' || args.flags.has('help')) {
            emit(context, help, () => human_help(context!));
            return context.exit_code;
        }
        if (!entry) throw new cli_error('unknown_command', `Unknown command: ${args.command}`, exit_codes.validation, { commands: [...commands.keys()] }, 'longmemory help', 'Choose a registered command.');
        if (context.human && !context.silent && args.command !== 'mcp' && args.command !== 'tui') io.stdout(banner(context));
        const command = await entry.load();
        await command(context);
        return context.exit_code;
    } catch (error) {
        const value = !context && error instanceof Error
            ? new cli_error('validation_error', error.message, exit_codes.validation, {}, 'longmemory help', 'Correct the command arguments.')
            : error;
        return render_error(context, io, value);
    }
}

export const registered_commands = () => [...commands].map(([name, { plain }]) => ({ name, plain: plain === true }));
export const register_cli_command = (name: string, command: cli_command) => commands.set(name, { load: async () => command });