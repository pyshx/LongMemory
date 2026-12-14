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
 *  file  : src/core/security/secret_scan.test.ts
 *  usage : one sampled positive and one prose negative per gitleaks rule, the chat rules, and the write paths
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { public_permission } from '../connectors/permission.js';
import type { HydrographImportPlan } from '../connectors/source_event.js';
import { createMemory } from '../create_memory.js';
import { project_memory } from '../project/project_memory.js';
import { secret_rule_table_data } from './secret_rules.generated.js';
import { assert_no_secrets, scan_for_secrets, scannable_texts, SecretDetectedError } from './secret_scan.js';

const prng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const seed_of = (text: string) => [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261);

const range = (from: string, to: string) => Array.from({ length: to.charCodeAt(0) - from.charCodeAt(0) + 1 }, (_, i) => String.fromCharCode(from.charCodeAt(0) + i));
const PRINTABLE = range(' ', '~');
const DIGITS = range('0', '9');
const WORD = [...range('a', 'z'), ...range('A', 'Z'), ...DIGITS, '_'];
const ESCAPE_SETS: Record<string, string[]> = {
    d: DIGITS, w: WORD, s: [' '], S: WORD, D: range('a', 'z'), W: ['-', '.', ' '], n: ['\n'], r: ['\r'], t: ['\t'], f: ['\f'], v: ['\v'],
};

type sample_node =
    | { kind: 'chars'; chars: string[] }
    | { kind: 'seq'; items: sample_node[] }
    | { kind: 'alt'; options: sample_node[] }
    | { kind: 'repeat'; node: sample_node; min: number; max: number; lazy: boolean };

const parse_re2_subset = (src: string): sample_node => {
    let i = 0;
    const escape = (): string[] => {
        const c = src[++i]!;
        i++;
        if (c === 'x') { i += 2; return [String.fromCharCode(parseInt(src.slice(i - 2, i), 16))]; }
        if (c === 'b' || c === 'B') return [];
        return ESCAPE_SETS[c] ?? [c];
    };
    const klass = (): string[] => {
        i++;
        const negate = src[i] === '^';
        if (negate) i++;
        const chars = new Set<string>();
        while (src[i] !== ']') {
            const from = src[i] === '\\' ? escape() : [src[i++]!];
            if (src[i] === '-' && src[i + 1] !== ']' && from.length === 1) {
                i++;
                const to = src[i] === '\\' ? escape() : [src[i++]!];
                range(from[0]!, to[0]!).forEach((c) => chars.add(c));
            } else from.forEach((c) => chars.add(c));
        }
        i++;
        return negate ? PRINTABLE.filter((c) => !chars.has(c)) : [...chars];
    };
    const atom = (): sample_node => {
        const c = src[i]!;
        if (c === '(') {
            const prefix = /^\((?:\?(?::|i:|-i:|s:|<[A-Za-z]\w*>))?/.exec(src.slice(i))![0];
            i += prefix.length;
            const inner = alternation();
            i++;
            return inner;
        }
        if (c === '[') return { kind: 'chars', chars: klass() };
        if (c === '\\') {
            const chars = escape();
            return chars.length ? { kind: 'chars', chars } : { kind: 'seq', items: [] };
        }
        i++;
        if (c === '^' || c === '$') return { kind: 'seq', items: [] };
        // gitleaks often leaves a hostname dot unescaped, so `.` yields a literal dot half the time.
        if (c === '.') return { kind: 'chars', chars: [...WORD.map(() => '.'), ...WORD] };
        return { kind: 'chars', chars: [c] };
    };
    const sequence = (): sample_node => {
        const items: sample_node[] = [];
        while (i < src.length && src[i] !== '|' && src[i] !== ')') {
            let node = atom();
            const q = /^(?:\*|\+|\?|\{(\d+)(,(\d*))?\})/.exec(src.slice(i));
            if (q) {
                i += q[0].length;
                const [min, max] = q[0] === '*' ? [0, Infinity] : q[0] === '+' ? [1, Infinity] : q[0] === '?' ? [0, 1]
                    : [Number(q[1]), q[2] === undefined ? Number(q[1]) : q[3] ? Number(q[3]) : Infinity];
                const lazy = src[i] === '?';
                if (lazy) i++;
                node = { kind: 'repeat', node, min, max, lazy };
            }
            items.push(node);
        }
        return { kind: 'seq', items };
    };
    const alternation = (): sample_node => {
        const options = [sequence()];
        while (src[i] === '|') { i++; options.push(sequence()); }
        return options.length === 1 ? options[0]! : { kind: 'alt', options };
    };
    return alternation();
};

const generate = (node: sample_node, random: () => number): string => {
    const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
    switch (node.kind) {
        case 'chars': return pick(node.chars);
        case 'seq': return node.items.map((item) => generate(item, random)).join('');
        case 'alt': return generate(pick(node.options), random);
        case 'repeat': {
            const count = node.lazy ? node.min
                : node.min === 0 ? Math.floor(random() * (Math.min(node.max, 3) + 1))
                : Math.max(node.min, Math.min(node.max, 24));
            return Array.from({ length: count }, () => generate(node.node, random)).join('');
        }
    }
};

// gitleaks needs a keyword anywhere in the text, and a few shapes (airtable, facebook) do not contain theirs.
const sample_rule = (id: string, source: string, keywords: readonly string[]): string | null => {
    const tree = parse_re2_subset(source);
    for (let attempt = 0; attempt < 300; attempt++) {
        const shape = generate(tree, prng(seed_of(`${id}#${attempt}`)));
        const lower = shape.toLowerCase();
        const sample = keywords.length && !keywords.some((k) => lower.includes(k)) ? `${keywords[0]}\n${shape}` : shape;
        if (scan_for_secrets(sample).includes(id)) return sample;
    }
    return null;
};

test('every generated rule fires on a sample drawn from its own regex', () => {
    const missed: string[] = [];
    for (const rule of secret_rule_table_data.rules) {
        if (sample_rule(rule.id, rule.regex.source, rule.keywords) === null) missed.push(rule.id);
    }
    assert.deepEqual(missed, []);
});

test('no generated rule fires on prose that only names its keyword', () => {
    const fired = secret_rule_table_data.rules
        .filter((rule) => rule.keywords.length)
        .filter((rule) => scan_for_secrets(`We talked about the ${rule.keywords[0]} setup in the review and agreed to document it.`).includes(rule.id))
        .map((rule) => rule.id);
    assert.deepEqual(fired, []);
});

test('the table records the vendored gitleaks version and 221 rules', () => {
    assert.equal(secret_rule_table_data.version, 'v8.30.1');
    assert.equal(secret_rule_table_data.rules.length, 221);
});

const random_chars = (seed: string, alphabet: string[], length: number) => {
    const random = prng(seed_of(seed));
    return Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)]).join('');
};
const ALNUM = [...range('a', 'z'), ...range('A', 'Z'), ...DIGITS];

test('a GitHub personal access token is reported as github-pat', () => {
    const token = `ghp_${random_chars('github', ALNUM, 36)}`;
    assert.deepEqual(scan_for_secrets(`push with ${token} please`), ['github-pat']);
});

test('an AWS access key id is reported as aws-access-token', () => {
    const key = `AKIA${random_chars('aws', [...range('A', 'Z'), ...range('2', '7')], 16)}`;
    assert.ok(scan_for_secrets(`the deploy user is ${key}`).includes('aws-access-token'));
});

test('an Authorization bearer header is reported, a placeholder is not', () => {
    const token = random_chars('bearer', ALNUM, 40);
    assert.ok(scan_for_secrets(`Authorization: Bearer ${token}`).includes('authorization-bearer'));
    assert.ok(!scan_for_secrets('Authorization: Bearer <token>').includes('authorization-bearer'));
    assert.ok(!scan_for_secrets('send an Authorization: Bearer header on every call').includes('authorization-bearer'));
});

test('a credential assignment in chat is reported, prose after a colon is not', () => {
    const value = `${random_chars('chat', ALNUM, 10)}7!`;
    for (const text of [`password=${value}`, `api_key: ${value}`, `TOKEN:${value}`, `secret = ${value}`, `DB_PASSWORD=${value}`, `password=$${value}`, `token={${value}`, `secret=[${value}`, `api_key=%${value}`, 'password=$KBwx745xCXKsaU']) {
        assert.ok(scan_for_secrets(text).includes('chat-credential-assignment'), text);
    }
    for (const text of ['Password: rotated every 90 days', 'secret: kubernetes', 'token: refreshTokenExpiry', 'password: <redacted>', 'project:h-skill-secret:skills:deploy-1', 'asset:lane-token:v2/2026-12-15',
        'password: process.env.DB_PASSWORD', 'secret=v2/payments/stripe', 'password=[REDACTED]', 'token: ${GITHUB_TOKEN}', 'api_key=%API_KEY%', 'password=$DB_PASSWORD', 'secret: {{ vault_secret }}', 'token={{vault_token_v2}}']) {
        assert.deepEqual(scan_for_secrets(text), [], text);
    }
});

test('code that reads a credential and pure dates or numbers are storable', () => {
    for (const text of ['const password = getPassword(user);', 'token: getToken()', 'password: user.password!', 'api_key=os.environ["KEY"]', 'secret = config.get("db")',
        'token = 2024-12-15', 'secret: 1234-5678', 'password: 12:30:00']) {
        assert.deepEqual(scan_for_secrets(text), [], text);
    }
});

test('a credential after a quoted key, padded separators, or fullwidth forms is reported', () => {
    const value = `${random_chars('padded', ALNUM, 10)}7!`;
    for (const text of [`{"password": "${value}"}`, `{'api_key':'${value}'}`, `password\t=\t${value}`, `password  =  ${value}`, `secret:     ${value}`, `token\uFF1A${value}`]) {
        assert.ok(scan_for_secrets(text).includes('chat-credential-assignment'), text);
    }
    const fullwidth = [...`ghp_${random_chars('fullwidth', ALNUM, 36)}`].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join('');
    assert.deepEqual(scan_for_secrets(`push with ${fullwidth} please`), ['github-pat']);
});

test('a string under a key named vector is scanned, a number vector is not', () => {
    const token = `glpat-${random_chars('vector', ALNUM, 20)}`;
    for (const value of [{ payload: { vector: `CI uses ${token}` } }, { metadata: { vector: [token] } }]) {
        assert.ok(scannable_texts(value).flatMap(scan_for_secrets).includes('gitlab-pat'), JSON.stringify(Object.keys(value)));
    }
    assert.deepEqual(scannable_texts({ vector: [0.1, 0.2] }), ['{}']);
});

const ENGINEERING_NOTES = [
    'Rotate the deploy token every 90 days and record the rotation in the runbook.',
    'The password reset flow sends a one-time link that expires after 15 minutes.',
    'Store the API key in the secret manager, never in the repository.',
    'Token refresh happens in the background when the access token is within 5 minutes of expiry.',
    'We moved the signing key to the HSM; the old key stays for verification until March.',
    'The secret scanning job runs on every push and blocks merges on a finding.',
    'Password hashing uses argon2id with the parameters from the security review.',
    'Each tenant gets its own encryption key, derived from the master key with HKDF.',
    'Kubernetes secrets are mounted as files, not environment variables.',
    'The token bucket rate limiter allows bursts of 20 requests per second.',
    'If the key is missing, the client falls back to anonymous mode and logs a warning.',
    'Tokenizer changes broke the search index; reindex after the deploy.',
    'Password policy: at least 12 characters, checked against the breached list.',
    'The primary key of the events table is (tenant_id, event_id).',
    'Secret rotation for the database user is automated by the operator.',
    'Use a short-lived token from the OIDC provider instead of a long-lived key.',
    'The cache key includes the locale so translated pages do not collide.',
    'We never log the password field; the logger redacts it by name.',
    'A leaked token must be revoked first, then rotated, then audited.',
    'Keyboard shortcuts: press the key twice to open the command palette.',
];

test('ordinary engineering notes about tokens, passwords, secrets and keys are storable', () => {
    for (const note of ENGINEERING_NOTES) assert.deepEqual(scan_for_secrets(note), [], note);
});

test('a quoted secret is found in raw string leaves that JSON would escape', () => {
    const value = `password = "${random_chars('quoted', ALNUM, 6)}7!x"`;
    assert.deepEqual(scan_for_secrets(value), ['chat-credential-assignment']);
    assert.ok(scannable_texts({ nested: { value } }).flatMap(scan_for_secrets).includes('chat-credential-assignment'));
});

test('the error names rule ids and never the value', () => {
    const token = `ghp_${random_chars('error', ALNUM, 36)}`;
    assert.throws(() => assert_no_secrets('fine', token), (error) =>
        error instanceof SecretDetectedError && error.message === 'secret detected (github-pat)' && error.rule_ids.join() === 'github-pat');
});

const counting_memory = () => {
    const calls: string[] = [];
    const memory = createMemory({ store: 'memory', embedding_provider: (text) => { calls.push(text); return new Array(8).fill(0.1); } });
    return { memory, calls };
};

test('ingest refuses a secret before embedding and stores nothing', async () => {
    const { memory, calls } = counting_memory();
    const before = (await memory.getStats()).nodes;
    const token = `ghp_${random_chars('ingest', ALNUM, 36)}`;
    await assert.rejects(memory.ingest({ user_id: 'default', text: `deploy with ${token}` }), { name: 'SecretDetectedError', message: 'secret detected (github-pat)' });
    await assert.rejects(memory.ingest({ user_id: 'default', text: 'harmless', metadata: { note: token } }), { message: 'secret detected (github-pat)' });
    await assert.rejects(memory.ingest({ user_id: 'default', text: 'harmless', source_ref: `https://x:${token}@git.example.test` }), { message: 'secret detected (github-pat)' });
    assert.equal((await memory.getStats()).nodes, before);
    assert.equal(calls.length, 0);
    await memory.close();
});

test('applyImportPlan refuses a secret in node metadata before embedding', async () => {
    const { memory, calls } = counting_memory();
    const at = Date.UTC(2026, 0, 1);
    const token = `ghp_${random_chars('import', ALNUM, 36)}`;
    const plan: HydrographImportPlan = {
        connector_id: 'test', source_type: 'test', sync_item_id: 'plan-secret', recorded_at: at,
        worlds_to_create: [{ key: 'docs', name: 'Docs', parent_key: null, zone: 'endocortex', contracts: {}, metadata: {}, created_at: at }],
        nodes_to_create: [{
            key: 'n', id: 'test:n', source_type: 'test', external_id: 'n', title: 'n', content: 'plain content',
            world_key: 'docs', zone: 'endocortex', facet: 'semantic', valid_from: at, valid_to: null, observed_at: at, recorded_at: at,
            version: '1', checksum: 'n', url: null, timestamp_seconds: null, permission: public_permission(), contract: {},
            provenance: { connector_id: 'test', source_type: 'test', external_id: 'n', url: null, version: '1', checksum: 'n', recorded_at: at, metadata: {} },
            entities: [], grounding_source: { id: 'test', kind: 'manual', reliability: 0.9 }, metadata: { header: token },
        }],
        edges_to_create: [], entities_to_resolve: [], grounding_refs: [], contracts: [], provenance: [],
        deletion_or_supersession_actions: [], checksum: 'plan-secret', warnings: [],
    };
    await assert.rejects(memory.applyImportPlan(plan), { message: 'secret detected (github-pat)' });
    assert.equal((await memory.explain('test:n')).node, null);
    assert.equal(calls.length, 0);
    await memory.close();
});

test('project writes refuse a secret before embedding it', async () => {
    const { memory, calls } = counting_memory();
    const project = new project_memory({ project_id: 'p', tenant_id: 'default', name: 'p', memory });
    await project.createProject({ tenant_id: 'default', project_id: 'p', name: 'p' });
    const token = `ghp_${random_chars('project', ALNUM, 36)}`;
    await assert.rejects(project.ingestProjectEvent('p', { kind: 'decision', text: `use ${token} for the deploy`, topic: 'deploy' }), { message: 'secret detected (github-pat)' });
    await assert.rejects(project.createSkill('p', { name: 'Deploy', description: 'Deploy the stack', triggers: ['deploy'], instructions: [`use ${token}`] }), { message: 'secret detected (github-pat)' });
    assert.ok(calls.every((text) => !text.includes(token)));
    await memory.close();
});

test('vector-named fields and entity mentions refuse a secret before storing', async () => {
    const { memory, calls } = counting_memory();
    const token = `ghp_${random_chars('mention', ALNUM, 36)}`;
    await assert.rejects(memory.ingest({ user_id: 'default', text: 'harmless note', metadata: { vector: `deploy ${token}` } }), { message: 'secret detected (github-pat)' });
    await assert.rejects(memory.resolveEntity({ name: 'deploy box', context: [`uses ${token}`] }), { message: 'secret detected (github-pat)' });
    assert.equal((await memory.getStats()).nodes, 0);
    assert.equal(calls.length, 0);
    await memory.close();
});
