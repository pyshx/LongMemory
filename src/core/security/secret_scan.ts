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
 *  file  : src/core/security/secret_scan.ts
 *  usage : refuses text that holds a secret, using the gitleaks rule table plus two chat rules
 */

import { secret_rule_table_data } from './secret_rules.generated.js';

export type regex_source = { readonly source: string; readonly flags: string };
export type secret_allowlist = {
    readonly condition: 'OR' | 'AND';
    readonly regexTarget: 'secret' | 'match' | 'line';
    readonly regexes: readonly regex_source[];
    readonly stopwords: readonly string[];
};
export type secret_rule = {
    readonly id: string;
    readonly regex: regex_source;
    readonly keywords: readonly string[];
    readonly entropy?: number;
    readonly secretGroup?: number;
    readonly allowlists: readonly secret_allowlist[];
};
export type secret_rule_table = {
    readonly version: string;
    readonly sha256: string;
    readonly global_allowlist: secret_allowlist;
    readonly rules: readonly secret_rule[];
};

export const chat_secret_rules: readonly secret_rule[] = [
    {
        id: 'authorization-bearer',
        regex: { source: String.raw`authorization:[ \t]*bearer[ \t]+([A-Za-z0-9._~+/-]{16,}=*)`, flags: 'i' },
        keywords: ['bearer'],
        allowlists: [],
    },
    {
        id: 'chat-credential-assignment',
        regex: { source: String.raw`(?<![A-Za-z0-9:/.-])(?:password|secret|token|api_key) ?[=:] ?["']?(?=[^\s'"<>]*[^\sA-Za-z'"<>])([^\s'"<>]{8,})`, flags: 'i' },
        keywords: ['password', 'secret', 'token', 'api_key'],
        allowlists: [],
    },
];

const compile_allowlist = (list: secret_allowlist) => ({
    ...list,
    regexes: list.regexes.map((r) => new RegExp(r.source, r.flags)),
});

const table: secret_rule_table = secret_rule_table_data;
const global_allowlist = compile_allowlist(table.global_allowlist);
const compiled_rules = [...table.rules, ...chat_secret_rules].map((rule) => ({
    ...rule,
    regex: new RegExp(rule.regex.source, `${rule.regex.flags}g`),
    allowlists: [...rule.allowlists.map(compile_allowlist), global_allowlist],
}));

const shannon_entropy = (value: string): number => {
    const counts = new Map<string, number>();
    for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    let entropy = 0;
    for (const count of counts.values()) {
        const p = count / value.length;
        entropy -= p * Math.log2(p);
    }
    return entropy;
};

const line_at = (text: string, start: number, end: number): string => {
    const line_end = text.indexOf('\n', end);
    return text.slice(text.lastIndexOf('\n', start - 1) + 1, line_end === -1 ? text.length : line_end);
};

type finding = { secret: string; match: string; line: string };

const allows = (list: ReturnType<typeof compile_allowlist>, found: finding): boolean => {
    const target = found[list.regexTarget];
    const lower_secret = found.secret.toLowerCase();
    const checks: boolean[] = [];
    if (list.regexes.length) checks.push(list.regexes.some((r) => r.test(target)));
    if (list.stopwords.length) checks.push(list.stopwords.some((word) => lower_secret.includes(word)));
    return list.condition === 'AND' ? checks.every(Boolean) : checks.some(Boolean);
};

export const scan_for_secrets = (text: string): string[] => {
    const lower = text.toLowerCase();
    const ids = new Set<string>();
    for (const rule of compiled_rules) {
        if (rule.keywords.length && !rule.keywords.some((keyword) => lower.includes(keyword))) continue;
        for (const m of text.matchAll(rule.regex)) {
            const secret = (rule.secretGroup ? m[rule.secretGroup] : m.slice(1).find(Boolean)) ?? m[0];
            const found = { secret, match: m[0], line: line_at(text, m.index, m.index + m[0].length) };
            if (rule.allowlists.some((list) => allows(list, found))) continue;
            if (rule.entropy !== undefined && shannon_entropy(secret) <= rule.entropy) continue;
            ids.add(rule.id);
            break;
        }
    }
    return [...ids];
};

export class SecretDetectedError extends Error {
    readonly rule_ids: readonly string[];
    constructor(rule_ids: readonly string[]) {
        super(`secret detected (${rule_ids.join(', ')})`);
        this.name = 'SecretDetectedError';
        this.rule_ids = rule_ids;
    }
}

// Raw string leaves keep quotes and newlines that JSON would escape; the JSON keeps key and value adjacent.
// Embedding vectors are numbers and never secrets; plans may carry bigint values JSON cannot encode.
export const scannable_texts = (value: unknown): string[] => {
    const leaves: string[] = [];
    const json = JSON.stringify(value, (key, v: unknown) => {
        if (key === 'vector') return undefined;
        if (typeof v === 'string') leaves.push(v);
        return typeof v === 'bigint' ? v.toString() : v;
    });
    return json === undefined ? leaves : [...leaves, json];
};

export const assert_no_secrets = (...texts: string[]): void => {
    const ids = [...new Set(texts.flatMap(scan_for_secrets))];
    if (ids.length) throw new SecretDetectedError(ids);
};
