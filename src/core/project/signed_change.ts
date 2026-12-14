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

type versioned = { readonly version: number; readonly updated_at: number };

export const newer = (left: versioned, right: versioned): boolean =>
    left.version > right.version || left.version === right.version && left.updated_at > right.updated_at;

export type review_rows = ReadonlyArray<readonly [string, unknown]>;

/**
 * One kind's part of a signed change: what it is, the payload the operator signs, and how to
 * read and write it. plan_signed_change owns everything else.
 */
export type signed_change<T extends { readonly approval: verified_approval }> = {
    readonly label: string;
    readonly title: string;
    readonly payload: approval_payload;
    readonly content: review_rows;
    /** The node of the version the change builds on, which must still be the latest at commit. */
    readonly prior_node_id: string | null;
    /** That version, when it reads as approved. */
    readonly approved_prior: T | null;
    readonly last_approved: () => Promise<{ readonly version: number; readonly content: review_rows } | null>;
    readonly latest_node_id: () => Promise<string | null>;
    readonly write: (signature: stored_signature) => Promise<T | null>;
    readonly approvals: approval_verifier;
};

/**
 * Plans a signed change. A change whose payload the prior approval already covers is unchanged.
 * Otherwise the operator reviews it, and the commit runs in this order: the prior must still be
 * the latest version, the signature must verify, then the write, which must read back approved.
 */
export const plan_signed_change = async <T extends { readonly approval: verified_approval }>(change: signed_change<T>): Promise<approval_plan<T>> => {
    const { approved_prior, payload } = change;
    if (approved_prior && same_approval(approved_prior.approval.payload, payload)) return { unchanged: approved_prior };
    const previous = await change.last_approved();
    return {
        request: {
            payload,
            review: {
                title: change.title,
                content: change.content,
                previous_version: previous?.version ?? null,
                changed: previous ? changed_fields(Object.fromEntries(previous.content), Object.fromEntries(change.content)) : [],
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
