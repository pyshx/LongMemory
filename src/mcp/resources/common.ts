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
 *  file  : src/mcp/resources/common.ts
 *  usage : implements the LongMemory common component
 */


import type { ReadResourceResult as read_resource_result } from '@modelcontextprotocol/sdk/types.js';
import { envelope_json } from '../../core/security/envelope.js';

export const json_resource = (uri: URL | string, value: unknown): read_resource_result => ({
    contents: [{ uri: String(uri), mimeType: 'text/plain', text: envelope_json(value) }],
});

// A resource read must never create a project hierarchy. Every project-scoped resource returns
// this shape when the root world is absent so callers see a normal empty answer instead of a write.
export const missing_project_resource = (
    uri: URL | string,
    project_id: string,
    space: { id: string; label: string },
    empty: Record<string, unknown> = {},
): read_resource_result => json_resource(uri, {
    project_id,
    project_missing: true,
    space: space.id,
    space_label: space.label,
    ...empty,
});

// The SDK matches a resource template against the raw URI, so a value arrives percent-encoded. One
// that is not valid encoding stays as it is and names nothing.
export const variable = (values: Record<string, string | string[]>, key: string): string => {
    const matched = values[key];
    const value = (Array.isArray(matched) ? matched[0] : matched) ?? '';
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
};
