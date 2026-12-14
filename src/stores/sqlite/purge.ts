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

export type purge_selector =
    | { kind: 'id'; id: string }
    | { kind: 'project'; project_id: string }
    | { kind: 'match'; text: string };

export type purge_report = { node_ids: string[]; counts: Record<string, number> };

export class purge_busy_error extends Error {
    constructor(readonly db_path: string) {
        super(`purge refused: another process (an MCP server or another LongMemory command) holds ${db_path}; stop it and retry`);
    }
}

// keys: exact values that select a row; needles: lowercased text that selects a row when found inside a scanned column.
type purge_state = { keys: Set<string>; needles: string[]; node_ids: string[] };

type purge_rule = {
    table: string;
    id?: string;
    exact?: string[];
    scan?: string[];
    collect?: string[];
    context?: string;
};

const rules: readonly purge_rule[] = [
    {
        table: 'hydro_nodes', id: 'node_id',
        exact: ['node_id', `json_extract(node_json, '$.metadata.project_id')`],
        scan: ['node_json', 'content_json', 'facets_json'],
        collect: ['grounding_ref', `json_extract(content_json, '$.raw')`],
    },
    { table: 'grounded_facts', id: 'fact_ref', exact: ['fact_ref'], scan: ['statement', 'fact_json'] },
    {
        table: 'entities', id: 'entity_id', exact: ['entity_id'],
        scan: ['entity_json', `(SELECT group_concat(alias, char(31)) FROM entity_aliases a
            WHERE a.tenant_id = entities.tenant_id AND a.user_id = entities.user_id AND a.entity_id = entities.entity_id)`],
        context: `json_extract(entity_json, '$.metadata.context')`,
    },
    { table: 'entity_aliases', exact: ['entity_id'] },
    { table: 'hydro_edges', id: 'edge_id', exact: ['from_id', 'to_id'], scan: ['edge_json'] },
    { table: 'world_node_refs', exact: ['node_id'] },
    { table: 'world_edge_refs', exact: ['edge_id'] },
    { table: 'memory_contracts', exact: ['node_id'] },
    { table: 'contradictions', id: 'contradiction_id', exact: ['node_a', 'node_b'], scan: ['contradiction_json'] },
    { table: 'audit_log', scan: ['affected_node_ids_json', 'summary', 'audit_json'] },
    { table: 'sketch_operations', scan: ['operation_json'] },
    { table: 'cold_logs', exact: [`json_extract(payload_json, '$.text')`], scan: ['payload_json'] },
];

const text = (value: unknown): value is string => typeof value === 'string';

// An entity keeps the lowercased tokens of the text that created it, so it goes when a purged text holds all of them.
function context_hit(raw: unknown, state: purge_state): boolean {
    if (!text(raw)) return false;
    const tokens = JSON.parse(raw) as unknown;
    if (!Array.isArray(tokens) || tokens.length === 0) return false;
    return [...state.keys].some((key) => {
        const lowered = key.toLowerCase();
        return tokens.every((token) => text(token) && lowered.includes(token));
    });
}

function apply_rule(db: Database.Database, rule: purge_rule, state: purge_state): number {
    const exact = rule.exact ?? [];
    const scan = rule.scan ?? [];
    const collect = [...(rule.id ? [rule.id] : []), ...(rule.collect ?? [])];
    const columns = [...exact, ...scan, ...collect, rule.context ?? 'NULL'];
    const rows = db.prepare(`SELECT rowid, ${columns.join(', ')} FROM ${rule.table}`).raw().all() as unknown[][];
    const remove = db.prepare(`DELETE FROM ${rule.table} WHERE rowid = ?`);
    let count = 0;
    for (const [rowid, ...values] of rows) {
        const exact_values = values.slice(0, exact.length);
        const scan_values = values.slice(exact.length, exact.length + scan.length);
        const collected = values.slice(exact.length + scan.length, -1);
        const hit = exact_values.some((value) => text(value) && state.keys.has(value))
            || scan_values.some((value) => text(value) && state.needles.some((needle) => value.toLowerCase().includes(needle)))
            || context_hit(values.at(-1), state);
        if (!hit) continue;
        remove.run(rowid);
        count += 1;
        collected.forEach((value, index) => {
            if (!text(value)) return;
            state.keys.add(value);
            if (index === 0 && rule.id) state.needles.push(value.toLowerCase());
            if (index === 0 && rule.table === 'hydro_nodes') state.node_ids.push(value);
        });
    }
    return count;
}

function initial_state(selector: purge_selector): purge_state {
    if (selector.kind === 'match') return { keys: new Set(), needles: [selector.text.toLowerCase()], node_ids: [] };
    return { keys: new Set([selector.kind === 'id' ? selector.id : selector.project_id]), needles: [], node_ids: [] };
}

const busy = (error: unknown) => error instanceof Error && 'code' in error && String(error.code).startsWith('SQLITE_BUSY');

export function purge_database(db_path: string, selector: purge_selector, options: { dry_run?: boolean } = {}): purge_report {
    const db = new Database(db_path, { fileMustExist: true, timeout: 0 });
    try {
        // Leaving WAL needs every other connection closed, so SQLITE_BUSY here is how we learn another process holds the db.
        if (db.pragma('journal_mode = DELETE', { simple: true }) !== 'delete') throw new purge_busy_error(db_path);
        db.pragma('foreign_keys = OFF');
        db.pragma('secure_delete = ON');
        db.exec('BEGIN EXCLUSIVE');
        const state = initial_state(selector);
        const counts: Record<string, number> = {};
        try {
            for (const rule of rules) counts[rule.table] = apply_rule(db, rule, state);
            db.exec(options.dry_run ? 'ROLLBACK' : 'COMMIT');
        } catch (error) {
            if (db.inTransaction) db.exec('ROLLBACK');
            throw error;
        }
        if (!options.dry_run) db.exec('VACUUM');
        return { node_ids: state.node_ids, counts };
    } catch (error) {
        throw busy(error) ? new purge_busy_error(db_path) : error;
    } finally {
        try { db.pragma('journal_mode = WAL'); } finally { db.close(); }
    }
}
