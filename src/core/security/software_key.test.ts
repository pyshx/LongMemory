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
 *  file  : src/core/security/software_key.test.ts
 *  usage : a software P-256 approval key for tests, standing in for the Secure Enclave key
 */


import { generateKeyPairSync, sign } from 'node:crypto';
import { canonical_payload, key_id_of, key_verifier, type approval_payload, type operator_signer, type stored_signature } from './approval.js';

export const software_key = () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const key = { key_id: key_id_of(publicKey), public_key: publicKey };
    const sign_payload = (payload: approval_payload): stored_signature => ({
        key_id: key.key_id,
        der_base64: sign('sha256', Buffer.from(canonical_payload(payload), 'utf8'), { key: privateKey, dsaEncoding: 'der' }).toString('base64'),
    });
    const signed: approval_payload[] = [];
    const signer: operator_signer = async (request) => {
        signed.push(request.payload);
        return sign_payload(request.payload);
    };
    return { key, verifier: key_verifier(key), sign_payload, signer, signed, pem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
};
