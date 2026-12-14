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
 *  file  : src/cli/commands/purge.ts
 *  usage : implements the LongMemory purge component
 */

import { existsSync } from 'node:fs';
import type { cli_command, cli_context } from '../context/cli_context.js';
import { command_flags, flag, has, positional, require_value } from '../context/cli_context.js';
import { cli_error, exit_codes } from '../output/errors.js';
import { emit } from '../output/pretty.js';
import { panel } from '../output/panel.js';
import { purge_audit_file } from '../../mcp/security/audit.js';
import { purge_busy_error, purge_database, type purge_selector } from '../../stores/sqlite/purge.js';

const usage = 'longmemory purge <id> | --project <p> | --match <text> [--audit <path>] [--json]';

function parse_selector(context: cli_context): purge_selector {
    const given = [positional(context) !== undefined, has(context, 'project'), has(context, 'match')].filter(Boolean).length;
    if (given !== 1) throw new cli_error('validation_error', 'purge needs exactly one selector', exit_codes.validation, {}, usage);
    if (has(context, 'project')) return { kind: 'project', project_id: require_value(context.project_id, '--project') };
    if (has(context, 'match')) return { kind: 'match', text: require_value(flag(context, 'match'), '--match') };
    return { kind: 'id', id: require_value(positional(context), 'memory id') };
}

const selector_value = (selector: purge_selector) =>
    selector.kind === 'id' ? selector.id : selector.kind === 'project' ? selector.project_id : selector.text;

export const purge_command: cli_command = async (context) => {
    command_flags(context, ['match', 'audit']);
    const selector = parse_selector(context);
    if (!existsSync(context.db_path)) {
        throw new cli_error('database_not_found', 'No database to purge', exit_codes.database, { db_path: context.db_path });
    }
    let report;
    try {
        report = purge_database(context.db_path, selector, { dry_run: context.dry_run });
    } catch (error) {
        if (!(error instanceof purge_busy_error)) throw error;
        throw new cli_error('database_busy', error.message, exit_codes.conflict, { db_path: context.db_path }, 'Stop the MCP server or other LongMemory command using this database, then retry.');
    }
    const audit_path = flag(context, 'audit') ?? `${context.db_path}.mcp-audit.jsonl`;
    const audit_lines = context.dry_run ? 0 : purge_audit_file(audit_path, [...report.node_ids, selector_value(selector)]);
    const result = { ok: true, dry_run: context.dry_run, selector, node_ids: report.node_ids, counts: report.counts, audit: { path: audit_path, removed_lines: audit_lines } };
    const rows = Object.entries(report.counts).map(([table, count]): [string, string] => [table, String(count)]);
    emit(context, result, () => panel(`${report.node_ids.length} memories ${context.dry_run ? 'would be purged' : 'purged'}`, context.colors, {
        title: 'Purge', kind: context.dry_run ? 'warning' : 'success', width: context.terminal_width,
        rows: [...rows, ['audit jsonl lines', String(audit_lines)]],
    }));
};
