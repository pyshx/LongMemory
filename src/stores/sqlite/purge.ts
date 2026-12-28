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
 *  file  : src/stores/sqlite/purge.ts
 *  usage : implements the LongMemory purge component
 */

import Database from 'better-sqlite3';
import { join_continuation_line } from '../../core/engine/claim_extractor.js';

export type purge_selector =
    | { kind: 'id'; id: string }
    | { kind: 'project'; project_id: string }
    | { kind: 'match'; text: string };

export type purge_report = { node_ids: string[]; counts: Record<string, number> };

export class purge_busy_error extends Error {
    constructor(db_path: string) {
        super(`purge refused: another process (an MCP server or another LongMemory command) holds ${db_path}; stop it and retry`);
    }
}

type purge_state = { exact_keys: Set<string>; lowercase_needles: string[] };

type purge_rule = { table: string; id?: string; context?: string; collect?: string[]; exact?: string[]; scan?: string[] };

const node_rule: purge_rule = { table: 'hydro_nodes', id: 'node_id', collect: ['grounding_ref', `json_extract(content_json, '$.raw')`],
    exact: ['node_id', `json_extract(node_json, '$.metadata.project_id')`], scan: ['node_json', 'content_json', 'facets_json'] };

const sole_project_of_world = `CASE json_array_length(world_json, '$.contracts.source_permission.project_ids')
    WHEN 1 THEN json_extract(world_json, '$.contracts.source_permission.project_ids[0]') END`;

const named_leaf_world = `CASE WHEN parent_world_id IS NOT NULL AND json_extract(world_json, '$.metadata.hierarchy') IS NULL
    AND NOT EXISTS (SELECT 1 FROM worlds AS child WHERE child.tenant_id = worlds.tenant_id AND child.user_id = worlds.user_id
        AND child.parent_world_id = worlds.world_id) THEN name END`;

const dependent_rules: readonly purge_rule[] = [
    { table: 'grounded_facts', id: 'fact_ref', exact: ['fact_ref'], scan: ['statement', 'fact_json'] },
    { table: 'entities', id: 'entity_id', context: `json_extract(entity_json, '$.metadata.context')`, exact: ['entity_id'],
        scan: ['entity_json', `(SELECT group_concat(alias, char(31)) FROM entity_aliases a
            WHERE a.tenant_id = entities.tenant_id AND a.user_id = entities.user_id AND a.entity_id = entities.entity_id)`] },
    { table: 'entity_aliases', exact: ['entity_id'] },
    { table: 'hydro_edges', id: 'edge_id', exact: ['from_id', 'to_id'], scan: ['edge_json'] },
    { table: 'worlds', id: 'world_id', exact: [sole_project_of_world], scan: [named_leaf_world] },
    { table: 'world_node_refs', exact: ['node_id', 'world_id'] },
    { table: 'world_edge_refs', exact: ['edge_id', 'world_id'] },
    { table: 'memory_contracts', exact: ['node_id'] },
    { table: 'contradictions', id: 'contradiction_id', exact: ['node_a', 'node_b'], scan: ['contradiction_json'] },
    { table: 'audit_log', scan: ['affected_node_ids_json', 'summary', 'audit_json'] },
    { table: 'sketch_operations', scan: ['operation_json'] },
    { table: 'project_links', exact: ['project_id', 'linked_project_id'] },
    { table: 'cold_logs', exact: [`json_extract(payload_json, '$.text')`], scan: ['payload_json'] },
];

const text = (value: unknown): value is string => typeof value === 'string';

export const match_needles = (needle: string): string[] => {
    const lowered = needle.toLowerCase();
    const forms = [lowered, lowered.split('\n').reduce(join_continuation_line)];
    return [...new Set(forms.flatMap((form) => [form, JSON.stringify(form).slice(1, -1)]))];
};

function purged_text_holds_entity_context(raw: unknown, state: purge_state): boolean {
    const tokens = text(raw) ? JSON.parse(raw) as unknown : null;
    if (!Array.isArray(tokens) || tokens.length === 0) return false;
    return [...state.exact_keys].some((key) => tokens.every((token) => text(token) && key.toLowerCase().includes(token)));
}

function apply_rule(db: Database.Database, rule: purge_rule, state: purge_state): string[] {
    // Purge opens the database without migrating it, so a table a later version added may be missing.
    if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(rule.table)) return [];
    const { collect = [], exact = [], scan = [] } = rule;
    const columns = [rule.id ?? 'NULL', rule.context ?? 'NULL', ...collect, ...exact, ...scan];
    const rows = db.prepare(`SELECT rowid, ${columns.join(', ')} FROM ${rule.table}`).raw().all() as unknown[][];
    const remove = db.prepare(`DELETE FROM ${rule.table} WHERE rowid = ?`);
    const removed: string[] = [];
    for (const [rowid, id, context, ...values] of rows) {
        const hit = values.slice(collect.length, collect.length + exact.length).some((value) => text(value) && state.exact_keys.has(value))
            || values.slice(collect.length + exact.length).some((value) => text(value) && state.lowercase_needles.some((needle) => value.toLowerCase().includes(needle)))
            || purged_text_holds_entity_context(context, state);
        if (!hit) continue;
        remove.run(rowid);
        removed.push(String(id ?? rowid));
        for (const value of values.slice(0, collect.length)) if (text(value)) state.exact_keys.add(value);
        if (rule.id && text(id)) { state.exact_keys.add(id); state.lowercase_needles.push(id.toLowerCase()); }
    }
    return removed;
}

function initial_state(selector: purge_selector): purge_state {
    if (selector.kind === 'match') return { exact_keys: new Set(), lowercase_needles: match_needles(selector.text) };
    return { exact_keys: new Set([selector.kind === 'id' ? selector.id : selector.project_id]), lowercase_needles: [] };
}

const busy = (error: unknown) => error instanceof Error && 'code' in error && String(error.code).startsWith('SQLITE_BUSY');

export function purge_database(db_path: string, selector: purge_selector, options: { dry_run?: boolean } = {}): purge_report {
    const db = new Database(db_path, { timeout: 0 });
    try {
        // Leaving WAL needs every other connection closed, so SQLITE_BUSY here is how we learn another process holds the db.
        if (db.pragma('journal_mode = DELETE', { simple: true }) !== 'delete') throw new purge_busy_error(db_path);
        db.pragma('foreign_keys = OFF');
        db.pragma('secure_delete = ON');
        db.exec('BEGIN EXCLUSIVE');
        const state = initial_state(selector);
        let report: purge_report;
        try {
            const node_ids = apply_rule(db, node_rule, state);
            const counts = Object.fromEntries(dependent_rules.map((rule) => [rule.table, apply_rule(db, rule, state).length]));
            report = { node_ids, counts: { [node_rule.table]: node_ids.length, ...counts } };
            db.exec(options.dry_run ? 'ROLLBACK' : 'COMMIT');
        } catch (error) {
            if (db.inTransaction) db.exec('ROLLBACK');
            throw error;
        }
        if (!options.dry_run) db.exec('VACUUM');
        return report;
    } catch (error) {
        throw busy(error) ? new purge_busy_error(db_path) : error;
    } finally {
        try { db.pragma('journal_mode = WAL'); } finally { db.close(); }
    }
}
