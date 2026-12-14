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
 *  file  : src/cli/output/pretty.ts
 *  usage : implements the LongMemory pretty component
 */


import type { cli_context } from '../context/cli_context.js';
import { envelope_json, envelope_text } from '../../core/security/envelope.js';
import { render_json, stable_value } from './json.js';

export function banner(context: cli_context): string {
    return [
        `${context.colors.brand('╭┬╮')}  ${context.colors.title('LongMemory')}`,
        `${context.colors.brand('├┼┤')}  ${context.colors.subtitle('Hydrograph memory for agents')}`,
        `${context.colors.brand('╰┴╯')}  ${context.colors.muted('Local-first · project-scoped · immutable')}`,
    ].join('\n');
}

// Commands that print no stored memory text. Every other command, including any added later,
// wraps its output in the stored-data envelope.
const plain_commands: ReadonlySet<string> = new Set([
    'help', 'version', 'doctor', 'status', 'init', 'serve', 'mcp', 'bench', 'tui', 'spaces:list',
    'auth:init', 'auth:login', 'auth:status', 'auth:logout', 'tokens:create', 'tokens:list', 'tokens:revoke',
    'users:create', 'users:list', 'users:disable', 'teams:create', 'teams:list', 'teams:add', 'teams:remove', 'teams:disable',
    'connectors:list', 'connectors:add', 'connectors:status',
]);

const prints_stored_text = (context: cli_context): boolean =>
    !context.args.flags.has('version') && !context.args.flags.has('help') && !plain_commands.has(context.args.command);

const render = (context: cli_context, value: unknown): string => prints_stored_text(context)
    ? envelope_json(stable_value(value), undefined, context.pretty ? 2 : 0)
    : render_json(value, context.pretty);

export function emit(context: cli_context, value: unknown, human: () => string): void {
    if (context.silent) {
        if (context.json) context.io.stdout(render(context, value));
        return;
    }
    if (context.json) context.io.stdout(render(context, value));
    else context.io.stdout(prints_stored_text(context) ? envelope_text(human()) : human());
}

export const section = (context: cli_context, title: string, content: string) => `${context.colors.title(title)}\n${content.split('\n').map((line) => `  ${line}`).join('\n')}`;