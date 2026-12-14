#!/usr/bin/env node
// Generates src/core/security/secret_rules.generated.ts from the vendored gitleaks rules file.
// Usage: node tools/gen-secret-rules.mjs [--check]
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = 'v8.30.1';
const SOURCE = join(ROOT, 'vendor/gitleaks/gitleaks-v8.30.1.toml');
const SHA256 = 'e163e53b9e7e8a8511e77271e2b323ed057759542a6d988258afe3a1fa329caf';
const OUTPUT = join(ROOT, 'src/core/security/secret_rules.generated.ts');
const EXPECTED_RULES = 221;

const SECTION_KEYS = {
    root: ['title', 'minVersion'],
    allowlist: ['description', 'paths', 'regexes', 'stopwords'],
    rules: ['id', 'description', 'regex', 'entropy', 'keywords', 'path', 'secretGroup'],
    'rules.allowlists': ['description', 'condition', 'paths', 'regexTarget', 'regexes', 'stopwords'],
};

function parse_toml(text) {
    let i = 0;
    const fail = (why) => { throw new Error(`gitleaks toml: ${why} at offset ${i}: ${JSON.stringify(text.slice(i, i + 40))}`); };
    const skip = (newlines) => {
        for (;;) {
            if (text[i] === ' ' || text[i] === '\t' || (newlines && (text[i] === '\n' || text[i] === '\r'))) i++;
            else if (text[i] === '#') while (i < text.length && text[i] !== '\n') i++;
            else return;
        }
    };
    const value = () => {
        if (text.startsWith("'''", i)) {
            const end = text.indexOf("'''", i + 3);
            const body = text.slice(i + 3, end);
            if (end < 0 || body.includes('\n')) fail('unsupported multi-line literal');
            i = end + 3;
            return body;
        }
        if (text[i] === '"') {
            let out = '';
            for (i++; text[i] !== '"'; i++) {
                if (text[i] === '\n' || i >= text.length) fail('unterminated string');
                if (text[i] === '\\') {
                    i++;
                    if (text[i] !== '\\' && text[i] !== '"') fail('unsupported string escape');
                }
                out += text[i];
            }
            i++;
            return out;
        }
        if (text[i] === '[') {
            const items = [];
            for (i++; ; ) {
                skip(true);
                if (text[i] === ']') { i++; return items; }
                items.push(value());
                skip(true);
                if (text[i] === ',') i++;
                else if (text[i] !== ']') fail('expected , or ]');
            }
        }
        const number = /^-?\d+(?:\.\d+)?/.exec(text.slice(i, i + 32));
        if (!number) fail('unsupported value');
        i += number[0].length;
        return Number(number[0]);
    };

    const doc = { root: {}, allowlist: null, rules: [] };
    let target = doc.root;
    let section = 'root';
    for (skip(true); i < text.length; skip(true)) {
        const header = /^\[\[?([a-z.]+)\]\]?/.exec(text.slice(i, i + 40));
        if (header) {
            i += header[0].length;
            const key = header[0].startsWith('[[') ? `[[${header[1]}]]` : `[${header[1]}]`;
            if (key === '[allowlist]' && !doc.allowlist) target = doc.allowlist = {};
            else if (key === '[[rules]]') doc.rules.push(target = { allowlists: [] });
            else if (key === '[[rules.allowlists]]' && doc.rules.length) doc.rules.at(-1).allowlists.push(target = {});
            else fail(`unknown section ${key}`);
            section = header[1];
        } else {
            const key = /^[A-Za-z]+/.exec(text.slice(i, i + 40))?.[0];
            if (!key || !SECTION_KEYS[section].includes(key)) fail(`unknown key in [${section}]`);
            if (key in target) fail(`duplicate key ${key}`);
            i += key.length;
            skip(false);
            if (text[i] !== '=') fail('expected =');
            i++;
            skip(false);
            target[key] = value();
        }
        skip(false);
        if (i < text.length && text[i] !== '\n' && text[i] !== '\r') fail('trailing content');
    }
    return doc;
}

// RE2 syntax to JS (Node 24 regex modifiers). Leading (?i) becomes the i flag; a mid-pattern (?i)
// becomes (?i: ... ) closed at each | and at the end of its enclosing group, since RE2 flags last that long.
function go_regex_to_js(pattern) {
    let flags = '';
    let src = pattern;
    if (src.startsWith('(?i)')) { flags = 'i'; src = src.slice(4); }
    const fail = (why, at) => { throw new Error(`regex ${JSON.stringify(pattern)}: ${why} at ${at}`); };
    let out = '';
    const open_wraps = [0];
    for (let i = 0; i < src.length; i++) {
        const c = src[i];
        if (c === '\\') {
            const n = src[i + 1];
            if (n === 'z') out += '$';
            else if ('AQEpPCx'.includes(n) && !(n === 'x' && /^[0-9a-fA-F]{2}$/.test(src.slice(i + 2, i + 4)))) fail(`unsupported escape \\${n}`, i);
            else out += c + n;
            i++;
        } else if (c === '[') {
            out += '[';
            i++;
            if (src[i] === '^') { out += '^'; i++; }
            if (src[i] === ']') { out += '\\]'; i++; }
            for (; src[i] !== ']'; i++) {
                if (i >= src.length) fail('unterminated class', i);
                if (src[i] === '\\') { out += src[i] + src[i + 1]; i++; continue; }
                const posix = /^\[:([a-z]+):\]/.exec(src.slice(i));
                if (posix) {
                    if (posix[1] !== 'alnum') fail(`unsupported class ${posix[0]}`, i);
                    out += 'a-zA-Z0-9';
                    i += posix[0].length - 1;
                    continue;
                }
                out += src[i];
            }
            out += ']';
        } else if (c === '(') {
            const rest = src.slice(i);
            if (rest.startsWith('(?i)')) {
                out += '(?i:';
                open_wraps[open_wraps.length - 1]++;
                i += 3;
            } else if (rest.startsWith('(?P<')) {
                out += '(?<';
                open_wraps.push(0);
                i += 3;
            } else if (rest.startsWith('(?') && !/^\(\?(?::|i:|-i:|s:)/.test(rest)) {
                fail('unsupported group', i);
            } else {
                out += c;
                open_wraps.push(0);
            }
        } else if (c === '|') {
            const n = open_wraps.at(-1);
            out += ')'.repeat(n) + '|' + '(?i:'.repeat(n);
        } else if (c === ')') {
            if (open_wraps.length < 2) fail('unbalanced )', i);
            out += ')'.repeat(open_wraps.pop()) + ')';
        } else {
            out += c;
        }
    }
    if (open_wraps.length !== 1) fail('unbalanced (', src.length);
    out += ')'.repeat(open_wraps[0]);
    try {
        new RegExp(out, flags);
    } catch (error) {
        fail(`does not compile as JS (${error.message})`, 0);
    }
    return { source: out, flags };
}

const TARGETS = { undefined: 'secret', secret: 'secret', match: 'match', line: 'line' };

function convert_allowlist(raw) {
    const condition = raw.condition ?? 'OR';
    const regexTarget = TARGETS[raw.regexTarget];
    if (!['OR', 'AND'].includes(condition) || !regexTarget) throw new Error(`unsupported allowlist ${JSON.stringify(raw)}`);
    // Memory text has no file path: a path criterion never matches, so an AND list with paths never allows.
    if (raw.paths && condition === 'AND') return null;
    const regexes = (raw.regexes ?? []).map(go_regex_to_js);
    const stopwords = raw.stopwords ?? [];
    if (!regexes.length && !stopwords.length) return null;
    return { condition, regexTarget, regexes, stopwords };
}

function build() {
    const bytes = readFileSync(SOURCE);
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (hash !== SHA256) throw new Error(`${SOURCE} has sha256 ${hash}, expected ${SHA256}`);
    const doc = parse_toml(bytes.toString('utf8'));
    const rules = doc.rules
        .filter((rule) => rule.regex !== undefined)
        .map((rule) => ({
            id: rule.id,
            regex: go_regex_to_js(rule.regex),
            keywords: rule.keywords ?? [],
            ...(rule.entropy !== undefined && { entropy: rule.entropy }),
            ...(rule.secretGroup !== undefined && { secretGroup: rule.secretGroup }),
            allowlists: rule.allowlists.map(convert_allowlist).filter(Boolean),
        }));
    if (rules.length !== EXPECTED_RULES) throw new Error(`expected ${EXPECTED_RULES} rules, got ${rules.length}`);
    const global = convert_allowlist({ regexes: doc.allowlist.regexes, stopwords: doc.allowlist.stopwords });
    const lines = [
        '// Generated by tools/gen-secret-rules.mjs from vendor/gitleaks. Do not edit.',
        '',
        'export const secret_rule_table_data = {',
        `    version: ${JSON.stringify(VERSION)},`,
        `    sha256: ${JSON.stringify(SHA256)},`,
        `    global_allowlist: ${JSON.stringify(global)},`,
        '    rules: [',
        ...rules.map((rule) => `        ${JSON.stringify(rule)},`),
        '    ],',
        '} as const;',
        '',
    ];
    return { content: lines.join('\n'), count: rules.length };
}

const { content, count } = build();
if (process.argv.includes('--check')) {
    let current = '';
    try { current = readFileSync(OUTPUT, 'utf8'); } catch {}
    if (current !== content) {
        console.error(`${OUTPUT} is stale; run node tools/gen-secret-rules.mjs`);
        process.exit(1);
    }
    console.log(`${count} rules compiled`);
} else {
    writeFileSync(OUTPUT, content);
    console.log(`${count} rules compiled, wrote ${OUTPUT}`);
}
