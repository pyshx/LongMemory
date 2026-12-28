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
 *  file  : src/cli/commands/project/link.ts
 *  usage : links old projects to the repository that now holds their work
 */


import { existsSync } from 'node:fs';
import { inert_line } from '../../../core/security/envelope.js';
import { SqliteStore } from '../../../stores/sqlite/sqlite_store.js';
import type { cli_command, cli_context } from '../../context/cli_context.js';
import { cli_partition, command_flags, has, positional, require_value, with_project } from '../../context/cli_context.js';
import { cli_error, exit_codes } from '../../output/errors.js';
import { panel } from '../../output/panel.js';
import { emit } from '../../output/pretty.js';
import { table } from '../../output/table.js';

const with_store = <T>(context: cli_context, operation: (store: SqliteStore) => T, readonly = context.dry_run): T => {
    if (!existsSync(context.db_path)) throw new cli_error('database_not_found', 'LongMemory is not initialized for this workspace', exit_codes.database, { db_path: context.db_path }, 'longmemory init');
    const store = new SqliteStore(context.db_path, { ...cli_partition, readonly, startup_integrity_check: false });
    try { return operation(store); } finally { store.close(); }
};

const refuse = (message: string) => new cli_error('validation_error', inert_line(message), exit_codes.validation, {}, 'longmemory project links');

export const project_link_command: cli_command = async (context) => {
    command_flags(context, ['create']);
    const from = require_value(positional(context, 0), 'the old project');
    const to = require_value(positional(context, 1), 'the repository project');
    if (from === to) throw refuse(`cannot link ${from} to itself`);
    const plan = with_store(context, (store) => {
        const links = store.project_links();
        const counts = store.project_entry_counts();
        const current = links.find((link) => link.linked_project_id === from)?.project_id;
        if (!counts.has(from)) throw refuse(`project not found: ${from}`);
        if (current !== undefined && current !== to) throw refuse(`${from} is already linked to ${current}; unlink it first`);
        if (links.some((link) => link.linked_project_id === to)) throw refuse(`${to} is itself linked to another project`);
        if (links.some((link) => link.project_id === from)) throw refuse(`${from} has projects linked to it`);
        if (!counts.has(to)) {
            const similar = [...counts.keys()].find((id) => id !== from && id.toLowerCase() === to.toLowerCase());
            if (similar !== undefined) throw refuse(`${to} differs from ${similar} only by case`);
            if (!has(context, 'create')) throw refuse(`project ${to} does not exist; check the name, or pass --create to create it`);
        }
        return { entries: counts.get(from) ?? 0, creates_project: !counts.has(to), unchanged: current === to };
    }, true);
    if (!context.dry_run && !plan.unchanged) {
        if (plan.creates_project) await with_project({ ...context, project_id: to, project_name: to }, async () => undefined);
        with_store(context, (store) => store.link_project({ linked_project_id: from, project_id: to }, plan.creates_project));
    }
    const result = { ok: true, dry_run: context.dry_run, linked_project_id: from, project_id: to, ...plan };
    emit(context, result, () => panel(`Reads of ${to} ${context.dry_run ? 'would' : 'now'} include ${from}. Restart open sessions to see it.`, context.colors, {
        title: 'Project link', kind: context.dry_run ? 'warning' : 'success', width: context.terminal_width,
        rows: [['Entries', plan.entries], ['New project', plan.creates_project ? inert_line(to) : 'no'], ['Already linked', plan.unchanged ? 'yes' : 'no'], ['Undo', inert_line(`longmemory project unlink ${from}`)]],
    }));
};

export const project_unlink_command: cli_command = async (context) => {
    command_flags(context, []);
    const from = require_value(positional(context, 0), 'the linked project');
    const project_id = with_store(context, (store) => {
        const link = store.project_links().find((item) => item.linked_project_id === from);
        if (link && !context.dry_run) store.unlink_project(from);
        return link?.project_id ?? null;
    });
    const result = { ok: true, dry_run: context.dry_run, linked_project_id: from, project_id, unchanged: project_id === null };
    emit(context, result, () => panel(project_id === null ? `${from} is not linked.` : `Reads of ${project_id} ${context.dry_run ? 'would no longer' : 'no longer'} include ${from}.`, context.colors, {
        title: 'Project link', kind: context.dry_run ? 'warning' : 'success', width: context.terminal_width,
    }));
};

export const project_links_command: cli_command = async (context) => {
    command_flags(context, []);
    const projects = with_store(context, (store) => {
        const targets = new Map(store.project_links().map((link) => [link.linked_project_id, link.project_id]));
        return [...store.project_entry_counts()].map(([project_id, entries]) => ({ project_id, entries, linked_to: targets.get(project_id) ?? null }));
    }, true);
    emit(context, { ok: true, projects }, () => table(projects.map((item) => ({ ...item, project_id: inert_line(item.project_id), linked_to: item.linked_to === null ? '—' : inert_line(item.linked_to) })), [
        { key: 'project_id', label: 'PROJECT', min: 15 }, { key: 'entries', label: 'ENTRIES', width: 9 }, { key: 'linked_to', label: 'LINKED TO', min: 15 },
    ], context.colors, context.terminal_width));
};
