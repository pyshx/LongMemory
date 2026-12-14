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
 *  file  : src/core/project/signed_change.ts
 *  usage : plans and commits a signed change to a skill or an asset in one fixed order
 */


import {
    changed_fields, same_approval,
    type approval_payload, type approval_plan, type approval_verifier, type stored_signature, type verified_approval,
} from '../security/approval.js';

// Approving unchanged content again re-signs when it shortens the expiry or moves it out by at least a day.
const renewal_step_ms = 86_400_000;
const within_renewal_step = (prior: number, next: number): boolean => next >= prior && next < prior + renewal_step_ms;

type versioned = { readonly version: number; readonly updated_at: number };
type approvable = versioned & { readonly approval: verified_approval | null };

export const newer = (left: versioned, right: versioned): boolean =>
    left.version > right.version || left.version === right.version && left.updated_at > right.updated_at;

export type review_rows = ReadonlyArray<readonly [string, unknown]>;
export type approval_options = { readonly at?: number; readonly days?: number };
export type revoke_options = Pick<approval_options, 'at'>;

export type signed_change<T extends approvable> = {
    readonly label: string;
    readonly title: string;
    readonly payload: approval_payload;
    readonly content: review_rows;
    readonly prior_node_id: string | null;
    readonly approved_prior: T | null;
    readonly last_approved: () => Promise<{ readonly version: number; readonly content: review_rows } | null>;
    readonly latest_node_id: () => Promise<string | null>;
    readonly write: (signature: stored_signature) => Promise<T | null>;
    readonly approvals: approval_verifier;
};

export const plan_signed_change = async <T extends approvable>(change: signed_change<T>): Promise<approval_plan<T>> => {
    const { approved_prior, payload } = change;
    const prior_payload = approved_prior?.approval?.payload;
    const renewal = approved_prior && prior_payload && same_approval(prior_payload, payload) ? { prior: approved_prior, not_after: prior_payload.not_after } : null;
    if (renewal && within_renewal_step(renewal.not_after ?? 0, payload.not_after ?? 0)) return { unchanged: renewal.prior };
    const previous = await change.last_approved();
    return {
        request: {
            payload,
            review: {
                title: change.title,
                content: change.content,
                previous_version: previous?.version ?? null,
                changed: previous ? changed_fields(Object.fromEntries(previous.content), Object.fromEntries(change.content)) : [],
                renews: renewal ? { version: renewal.prior.version, approved_at: renewal.prior.updated_at, not_after: renewal.not_after } : null,
            },
        },
        commit: async (signature) => {
            if (await change.latest_node_id() !== change.prior_node_id) throw new Error(`${change.label} changed during the review; run the command again`);
            if (!change.approvals.verify(payload, signature)) throw new Error('the signature does not verify against the installed approval key');
            const written = await change.write(signature);
            if (written === null) throw new Error(`${change.label} did not read back as approved`);
            return written;
        },
    };
};
