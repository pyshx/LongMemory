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
 *  file  : src/mcp/security/audit.ts
 *  usage : implements the LongMemory audit component
 */


import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ensure_private_dir, ensure_private_file } from '../../core/security/private_files.js';
import { scan_for_secrets, SecretDetectedError } from '../../core/security/secret_scan.js';
import { match_needles } from '../../stores/sqlite/purge.js';
import type { mcp_tool_name } from './tool_allowlist.js';

export type mcp_audit_entry = {
    id: string;
    tool: mcp_tool_name;
    user_id: string;
    project_id: string | null;
    space: string;
    outcome: 'allowed' | 'denied' | 'error';
    dry_run: boolean | null;
    started_at: number;
    completed_at: number;
    duration_ms: number;
    error: string | null;
};

function withhold_value_holding_secret(value: string): string {
    const ids = scan_for_secrets(value);
    return ids.length ? `withheld: ${new SecretDetectedError(ids).message}` : value;
}

export class mcp_audit_log {
    private readonly values: mcp_audit_entry[] = [];
    private secured = false;

    constructor(private readonly path: string | null = null) {}

    record(entry: Omit<mcp_audit_entry, 'id' | 'duration_ms'>): mcp_audit_entry {
        const value: mcp_audit_entry = {
            ...entry,
            user_id: withhold_value_holding_secret(entry.user_id),
            project_id: entry.project_id && withhold_value_holding_secret(entry.project_id),
            space: withhold_value_holding_secret(entry.space),
            error: entry.error && withhold_value_holding_secret(entry.error),
            id: `mcp-audit:${entry.started_at}:${this.values.length + 1}`,
            duration_ms: Math.max(0, entry.completed_at - entry.started_at),
        };
        this.values.push(value);
        if (this.path) {
            if (!this.secured) {
                ensure_private_dir(dirname(this.path));
                ensure_private_file(this.path);
                this.secured = true;
            }
            appendFileSync(this.path, `${JSON.stringify(value)}\n`, 'utf8');
        }
        return value;
    }

    entries(): readonly mcp_audit_entry[] {
        return [...this.values];
    }
}

export function purge_audit_file(path: string, needles: readonly string[]): number {
    if (!existsSync(path)) return 0;
    const lowered = needles.filter(Boolean).flatMap(match_needles);
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
    const kept = lines.filter((line) => !lowered.some((needle) => line.toLowerCase().includes(needle)));
    const temp = `${path}.${process.pid}.purge`;
    writeFileSync(temp, kept.map((line) => `${line}\n`).join(''), { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, path);
    return lines.length - kept.length;
}
