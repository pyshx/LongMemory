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
import { canonical_payload, type approval_request, type operator_signer } from '../../core/security/approval.js';
import { key_problem_text, read_installed_key } from '../../core/security/approval_key.js';
import { at_operator_terminal, terminal_safe } from './operator_terminal.js';

// Fixed beside the installed package: no flag or variable can point the CLI at another helper.
export const approval_helper_path = fileURLToPath(new URL('../../../tools/approval-helper/build/longmemory-approval', import.meta.url));

export const install_key_hint = 'install it with: longmemory approval pubkey | sudo longmemory approval install-key';

const helper_exit: Record<number, string> = {
    2: 'approval cancelled: Touch ID was cancelled or failed',
    3: 'no approval key exists for this user; create one with: longmemory approval pubkey',
};

export const run_helper = (args: readonly string[]): Promise<string> => new Promise((resolve, reject) => {
    if (!existsSync(approval_helper_path)) {
        reject(new Error(`the approval helper is not built at ${approval_helper_path}; run pnpm build:approval`));
        return;
    }
    const child = spawn(approval_helper_path, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { output += chunk; });
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve(output) : reject(new Error(helper_exit[code ?? 1] ?? `the approval helper failed with exit code ${code}`)));
});

const render_value = (value: unknown, indent: string): string[] => {
    if (typeof value === 'string') return value.includes('\n') ? value.split('\n').map((line) => `${indent}| ${terminal_safe(line)}`) : [`${indent}${terminal_safe(value)}`];
    if (Array.isArray(value)) return value.length ? value.flatMap((item, index) => [`${indent}${index + 1}.`, ...render_value(item, `${indent}   `)]) : [`${indent}(none)`];
    if (value && typeof value === 'object') {
        const entries = Object.entries(value);
        return entries.length ? entries.flatMap(([key, item]) => [`${indent}${terminal_safe(key)}:`, ...render_value(item, `${indent}  `)]) : [`${indent}(none)`];
    }
    return [`${indent}${String(value)}`];
};

const render_review = ({ payload, review }: approval_request): string => [
    terminal_safe(review.title),
    review.previous_version === null
        ? 'No earlier version of this object was approved.'
        : `Last approved version: v${review.previous_version}. Changed since then: ${review.changed.length ? review.changed.join(', ') : 'nothing'}.`,
    '',
    ...review.content.flatMap(([label, value]) => [`${label}:`, ...render_value(value, '  ')]),
    '',
    'Signed payload:',
    `  ${terminal_safe(canonical_payload(payload))}`,
    `Touch ID will name ${payload.kind} ${terminal_safe(payload.id)} v${payload.version} and content ${payload.content_sha256.slice(0, 12)}.`,
].join('\n');

const ask = async (question: string): Promise<string> => {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    return new Promise<string>((resolve, reject) => {
        prompt.once('close', () => reject(new Error('approval cancelled: input closed')));
        prompt.question(question).then(resolve, reject);
    }).finally(() => prompt.close());
};

// The only signer production code passes to approveChange. It refuses before anything is read
// unless the operator sits at a terminal and a root-owned approval key is installed; the core
// then verifies the signature it returns against that key before it writes.
export const open_operator = (action: string): operator_signer => {
    if (!at_operator_terminal()) throw new Error(`${action} needs an interactive terminal`);
    const key = read_installed_key();
    if (typeof key === 'string') throw new Error(`${key_problem_text(key)}; ${install_key_hint}`);
    return async (request) => {
        process.stdout.write(`${render_review(request)}\n\n`);
        const typed = await ask(`Type ${request.payload.id} to approve: `);
        if (typed.trim() !== request.payload.id) throw new Error('approval cancelled: the typed id did not match');
        const signature = (await run_helper(['sign', Buffer.from(canonical_payload(request.payload), 'utf8').toString('base64')])).trim();
        return { key_id: key.key_id, der_base64: signature };
    };
};
