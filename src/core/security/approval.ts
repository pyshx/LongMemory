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
 *  file  : src/core/security/approval.ts
 *  usage : the signed operator approval of a skill or asset version, and its verifier
 */


import { createHash, verify, type KeyObject } from 'node:crypto';
import { canonicalize } from '../hash/canonical_json.js';
import type { memory_asset_binding, memory_asset_injection_mode } from '../project/project_assets.js';

export type approval_kind = 'skill' | 'asset';

export type approval_payload = {
    readonly v: 1;
    readonly kind: approval_kind;
    readonly project: string;
    readonly id: string;
    readonly version: number;
    readonly content_sha256: string;
    readonly injection_mode: memory_asset_injection_mode | null;
    readonly agents: readonly string[];
};

export type stored_signature = { readonly key_id: string; readonly der_base64: string };

const verified = Symbol('verified_approval');
export type verified_approval = { readonly [verified]: true; readonly key_id: string; readonly payload: approval_payload };

export interface approval_verifier {
    verify(payload: approval_payload, signature: stored_signature | null): verified_approval | null;
}

export type installed_key = { readonly key_id: string; readonly public_key: KeyObject };

export type approval_review = {
    readonly title: string;
    readonly content: ReadonlyArray<readonly [string, unknown]>;
    readonly previous_version: number | null;
    readonly changed: readonly string[];
};
export type approval_request = { readonly payload: approval_payload; readonly review: approval_review };
export type operator_signer = (request: approval_request) => Promise<stored_signature>;

export type approval_plan<T> =
    | { readonly unchanged: T }
    | { readonly request: approval_request; commit(signature: stored_signature): Promise<T> };

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export const canonical_payload = (payload: approval_payload): string => canonicalize(payload);

/** The SHA-256 of a public key's SPKI DER, which the operator compares when installing it. */
export const key_fingerprint = (public_key: KeyObject): string =>
    createHash('sha256').update(public_key.export({ type: 'spki', format: 'der' })).digest('hex');

export const key_id_of = (public_key: KeyObject): string => key_fingerprint(public_key).slice(0, 16);

export const content_sha256 = (fields: Record<string, unknown>): string => sha256(canonicalize(fields));

// target_type and the last four fields never contain ':', so each tuple parses back to one binding.
export const binding_targets = (bindings: readonly memory_asset_binding[]): string[] => bindings
    .map((binding) => [binding.target_type, binding.target_id, binding.injection_mode, binding.enabled, binding.required, binding.priority].join(':'))
    .sort();

const mode_strength: readonly memory_asset_injection_mode[] = ['direct', 'summary', 'tool', 'reference'];
export const strongest_injection_mode = (bindings: readonly memory_asset_binding[]): memory_asset_injection_mode | null =>
    mode_strength.find((mode) => bindings.some((binding) => binding.enabled && binding.injection_mode === mode)) ?? null;

export const same_approval = (left: approval_payload, right: approval_payload): boolean =>
    canonical_payload({ ...left, version: 0 }) === canonical_payload({ ...right, version: 0 });

// A list of field names whose canonical value differs between two versions, for the review.
export const changed_fields = (previous: Record<string, unknown> | null, next: Record<string, unknown>): string[] =>
    previous ? Object.keys(next).filter((key) => canonicalize(previous[key] ?? null) !== canonicalize(next[key] ?? null)) : [];

const base64 = /^[A-Za-z0-9+/]{1,200}={0,2}$/;
const key_id_shape = /^[0-9a-f]{16}$/;
export const parse_signature = (value: unknown): stored_signature | null => {
    if (!value || typeof value !== 'object') return null;
    const { key_id, der_base64 } = value as Record<string, unknown>;
    if (typeof key_id !== 'string' || !key_id_shape.test(key_id) || typeof der_base64 !== 'string' || !base64.test(der_base64)) return null;
    return { key_id, der_base64 };
};

export const rejecting_verifier: approval_verifier = { verify: () => null };

/** A stored signature is data a database edit can forge, so OpenSSL refusing its bytes is a failed verification. */
const crypto_error = (error: unknown): boolean => /^ERR_(OSSL|CRYPTO)_/.test(String((error as NodeJS.ErrnoException | null)?.code ?? ''));

const verdict_limit = 4096;

export const key_verifier = (key: installed_key): approval_verifier => {
    const verdicts = new Map<string, verified_approval | null>();
    const decide = (payload: approval_payload, signature: stored_signature, message: string): verified_approval | null => {
        let valid: boolean;
        try {
            valid = verify('sha256', Buffer.from(message, 'utf8'), { key: key.public_key, dsaEncoding: 'der' }, Buffer.from(signature.der_base64, 'base64'));
        } catch (error) {
            if (crypto_error(error)) return null;
            throw error;
        }
        if (!valid) return null;
        return Object.freeze({ [verified]: true as const, key_id: key.key_id, payload: Object.freeze({ ...payload, agents: Object.freeze([...payload.agents]) }) });
    };
    const verify_message = (payload: approval_payload, signature: stored_signature): verified_approval | null => {
        const message = canonical_payload(payload);
        const cache_key = `${signature.der_base64}|${message}`;
        const cached = verdicts.get(cache_key);
        if (cached !== undefined) {
            verdicts.delete(cache_key);
            verdicts.set(cache_key, cached);
            return cached;
        }
        const verdict = decide(payload, signature, message);
        if (verdicts.size >= verdict_limit) verdicts.delete(verdicts.keys().next().value as string);
        verdicts.set(cache_key, verdict);
        return verdict;
    };
    // A frozen payload object cannot change, so its verdict for a signature is decided once per key.
    const frozen_verdicts = new WeakMap<approval_payload, { readonly der_base64: string; readonly verdict: verified_approval | null }>();
    return {
        verify(payload, signature) {
            if (!signature || signature.key_id !== key.key_id) return null;
            const remembered = frozen_verdicts.get(payload);
            if (remembered?.der_base64 === signature.der_base64) return remembered.verdict;
            if (!base64.test(signature.der_base64)) return null;
            const verdict = verify_message(payload, signature);
            if (Object.isFrozen(payload) && Object.isFrozen(payload.agents)) frozen_verdicts.set(payload, { der_base64: signature.der_base64, verdict });
            return verdict;
        },
    };
};
