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
 *  file  : src/cli/context/operator_approval.ts
 *  usage : the one operator approval: a terminal review, the typed id, then a Touch ID signature
 */


import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { canonical_payload, max_approval_days, type approval_payload, type approval_request, type operator_signer } from '../../core/security/approval.js';
import { key_problem_text, read_installed_key } from '../../core/security/approval_key.js';
import { inert_line } from '../../core/security/envelope.js';
import { cli_error, exit_codes } from '../output/errors.js';
import { flag, type cli_context } from './cli_context.js';
import { at_operator_terminal } from './operator_terminal.js';

const approval_helper_path = fileURLToPath(new URL('../../../tools/approval-helper/build/longmemory-approval', import.meta.url));

export const install_key_hint = [
    'install it as root, after checking that the openssl fingerprint matches the one approval pubkey printed:',
    '  longmemory approval pubkey > key.pub',
    '  openssl pkey -pubin -in key.pub -outform DER | shasum -a 256',
    '  sudo mkdir -p /usr/local/etc/longmemory && sudo install -o root -g wheel -m 0644 key.pub /usr/local/etc/longmemory/approval.pub',
].join('\n');

const helper_exit: Record<number, string> = {
    2: 'approval cancelled: Touch ID was cancelled or failed',
    3: 'no approval key exists for this user; create one with: longmemory approval pubkey',
};

export const run_helper = (args: readonly string[], input = ''): Promise<string> => new Promise((resolve, reject) => {
    if (!existsSync(approval_helper_path)) {
        reject(new Error(`the approval helper is not built at ${approval_helper_path}; run pnpm build:approval`));
        return;
    }
    const child = spawn(approval_helper_path, args, { stdio: ['pipe', 'pipe', 'inherit'] });
    // A helper that exits before reading its input closes the pipe; its exit code reports why.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input, 'utf8');
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { output += chunk; });
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve(output) : reject(new Error(helper_exit[code ?? 1] ?? `the approval helper failed with exit code ${code}`)));
});

const render_value = (value: unknown, indent: string): string[] => {
    if (typeof value === 'string') return value.includes('\n') ? value.split('\n').map((line) => `${indent}| ${inert_line(line)}`) : [`${indent}${inert_line(value)}`];
    if (Array.isArray(value)) return value.length ? value.flatMap((item, index) => [`${indent}${index + 1}.`, ...render_value(item, `${indent}   `)]) : [`${indent}(none)`];
    if (value && typeof value === 'object') {
        const entries = Object.entries(value);
        return entries.length ? entries.flatMap(([key, item]) => [`${indent}${inert_line(key)}:`, ...render_value(item, `${indent}  `)]) : [`${indent}(none)`];
    }
    return [`${indent}${inert_line(String(value))}`];
};

export const days_flag = (context: cli_context): number | undefined => {
    const raw = flag(context, 'days');
    if (raw === undefined) return undefined;
    const days = Number(raw);
    if (!/^\d+$/.test(raw) || days < 1 || days > max_approval_days) {
        throw new cli_error('validation_error', `--days must be an integer from 1 to ${max_approval_days}`, exit_codes.validation);
    }
    return days;
};

const utc_day = (epoch: number): string => new Date(epoch).toISOString().slice(0, 10);

const signed_fields = (payload: approval_payload): string[] => ([
    ['op', payload.op],
    ['kind', payload.kind],
    ['id', payload.id],
    ['version', String(payload.version)],
    ['project', payload.project],
    ['injection mode', payload.injection_mode ?? 'none'],
    ...payload.agents.map((agent) => ['agent', agent] as const),
    ['content', payload.content_sha256.slice(0, 12)],
    ['not after', payload.not_after === null ? 'never' : utc_day(payload.not_after)],
] satisfies Array<readonly [string, string]>).map(([label, value]) => `  ${label}: ${inert_line(value)}`);

export const review_text = ({ payload, review }: approval_request): string => [
    inert_line(review.title),
    review.renews
        ? `Renewing the approval of v${review.renews.version}, approved ${utc_day(review.renews.approved_at)} and valid until ${review.renews.not_after === null ? 'never' : utc_day(review.renews.not_after)}. This signs that version's content again; it is not compared with any earlier version.`
        : review.previous_version === null
            ? 'No earlier version of this object was approved.'
            : `Last approved version: v${review.previous_version}. Fields that differ from it: ${review.changed.length ? review.changed.map(inert_line).join(', ') : 'none of the reviewed fields'}.`,
    '',
    ...review.content.flatMap(([label, value]) => [`${inert_line(label)}:`, ...render_value(value, '  ')]),
    '',
    'Signed fields:',
    ...signed_fields(payload),
    'Signed payload:',
    `  ${inert_line(canonical_payload(payload))}`,
].join('\n');

const ask = async (question: string): Promise<string> => {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    return new Promise<string>((resolve, reject) => {
        prompt.once('close', () => reject(new Error('approval cancelled: input closed')));
        prompt.question(question).then(resolve, reject);
    }).finally(() => prompt.close());
};

export const open_operator = (action: string): operator_signer => {
    if (!at_operator_terminal()) throw new Error(`${action} needs an interactive terminal`);
    return async (request) => {
        process.stdout.write(`${review_text(request)}\n\n`);
        const key = read_installed_key();
        if (typeof key === 'string') throw new Error(`${key_problem_text(key)}; ${install_key_hint}`);
        const typed = await ask(`Type ${inert_line(request.payload.id)} to ${request.payload.op}: `);
        if (typed.trim() !== request.payload.id) throw new Error('approval cancelled: the typed id did not match');
        const signature = (await run_helper(['sign'], canonical_payload(request.payload))).trim();
        return { key_id: key.key_id, der_base64: signature };
    };
};
