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
 *  file  : src/cli/commands/approval/pubkey.ts
 *  usage : prints the operator's approval public key, creating the Secure Enclave key on first use
 */


import { createHash, createPublicKey } from 'node:crypto';
import type { cli_command } from '../../context/cli_context.js';
import { command_flags } from '../../context/cli_context.js';
import { install_key_hint, run_helper } from '../../context/operator_approval.js';

export const fingerprint_of = (pem: string): string =>
    createHash('sha256').update(createPublicKey(pem).export({ type: 'spki', format: 'der' })).digest('hex');

// The PEM goes to stdout for install-key to read; the fingerprint goes to the terminal on stderr,
// so the operator can retype it to install-key.
export const approval_pubkey_command: cli_command = async (context) => {
    command_flags(context, []);
    if (process.geteuid?.() === 0) throw new Error('run approval pubkey as yourself, not as root: the key belongs to your user');
    const pem = await run_helper(['pubkey']);
    context.io.stderr(`Approval key fingerprint: ${fingerprint_of(pem)}\nTo trust it, ${install_key_hint}`);
    process.stdout.write(pem.endsWith('\n') ? pem : `${pem}\n`);
};
