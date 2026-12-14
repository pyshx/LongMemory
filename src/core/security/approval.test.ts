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
 *  file  : src/core/security/approval.test.ts
 *  usage : tests the approval payload, its content hashes, and the signature verifier
 */


import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { binding_targets, canonical_payload, changed_fields, key_fingerprint, key_id_of, key_verifier, parse_signature, same_approval, strongest_injection_mode, type approval_payload } from './approval.js';
import { software_key } from './software_key.test.js';

const payload: approval_payload = {
    v: 2, op: 'approve', kind: 'skill', tenant: 'default', partition: 'default', project: 'release', id: 'skill:release', version: 2,
    content_sha256: 'a'.repeat(64), injection_mode: 'direct', agents: ['agent:builder:direct:true:false:0.9'], not_after: 1_800_000_000_000,
};

test('a signature verifies only for the exact payload it signed', () => {
    const operator = software_key();
    const signature = operator.sign_payload(payload);
    assert.ok(operator.verifier.verify(payload, signature));
    for (const tampered of [
        { ...payload, version: 3 }, { ...payload, id: 'skill:other' }, { ...payload, project: 'other' }, { ...payload, tenant: 'other' }, { ...payload, partition: 'team:core' },
        { ...payload, content_sha256: 'b'.repeat(64) }, { ...payload, injection_mode: 'summary' as const }, { ...payload, agents: [] },
        { ...payload, kind: 'asset' as const }, { ...payload, op: 'revoke' as const }, { ...payload, not_after: payload.not_after! + 1 }, { ...payload, not_after: null },
    ]) assert.equal(operator.verifier.verify(tampered, signature), null, JSON.stringify(tampered));
    assert.equal(operator.verifier.verify(payload, null), null);
    assert.equal(operator.verifier.verify(payload, { ...signature, der_base64: Buffer.from('garbage').toString('base64') }), null);
});

test('an empty, truncated, oversized, or wrong-curve signature reads as not verified', () => {
    const operator = software_key();
    const good = Buffer.from(operator.sign_payload(payload).der_base64, 'base64');
    const p384 = sign('sha256', Buffer.from(canonical_payload(payload)), { key: generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey, dsaEncoding: 'der' });
    for (const bytes of [Buffer.alloc(0), good.subarray(0, 10), Buffer.concat([Buffer.from([0x30, 0x7f]), good.subarray(2)]), Buffer.alloc(5000, 0x30), p384, Buffer.concat([good, Buffer.from([0])])]) {
        assert.equal(operator.verifier.verify(payload, { key_id: operator.key.key_id, der_base64: bytes.toString('base64') }), null, bytes.toString('hex').slice(0, 32));
    }
});

test('a signature from another key does not verify, even under the installed key id', () => {
    const operator = software_key();
    const attacker = software_key();
    const forged = attacker.sign_payload(payload);
    assert.equal(operator.verifier.verify(payload, forged), null);
    assert.equal(operator.verifier.verify(payload, { ...forged, key_id: operator.key.key_id }), null);
});

test('the fingerprint the operator retypes at install begins with the key id signatures carry', () => {
    const { key } = software_key();
    const fingerprint = key_fingerprint(key.public_key);
    assert.equal(fingerprint, createHash('sha256').update(key.public_key.export({ type: 'spki', format: 'der' })).digest('hex'));
    assert.equal(key.key_id, key_id_of(key.public_key));
    assert.equal(fingerprint.slice(0, 16), key.key_id);
});

test('a cached verdict is the same verdict', () => {
    const operator = software_key();
    const verifier = key_verifier(operator.key);
    const signature = operator.sign_payload(payload);
    const first = verifier.verify(payload, signature);
    assert.ok(first);
    assert.equal(verifier.verify(payload, signature), first);
    assert.equal(verifier.verify({ ...payload, version: 9 }, signature), null);
    assert.equal(verifier.verify({ ...payload, version: 9 }, signature), null);
});

test('the canonical payload sorts keys, so field order cannot change what is signed', () => {
    const reordered = { not_after: payload.not_after, op: 'approve', agents: payload.agents, version: 2, id: 'skill:release', v: 2, kind: 'skill', partition: 'default', tenant: 'default', project: 'release', injection_mode: 'direct', content_sha256: 'a'.repeat(64) } as approval_payload;
    assert.equal(canonical_payload(reordered), canonical_payload(payload));
    assert.ok(same_approval(payload, { ...payload, version: 7, not_after: 1 }));
    assert.ok(!same_approval(payload, { ...payload, op: 'revoke' }));
    assert.ok(!same_approval(payload, { ...payload, agents: [] }));
});

test('binding targets and the strongest mode cover every binding field', () => {
    const binding = { target_type: 'agent' as const, target_id: 'codex', injection_mode: 'summary' as const, priority: 0.5, required: false, enabled: true, created_by: 'alice' };
    assert.deepEqual(binding_targets([binding, { ...binding, target_id: 'claude', injection_mode: 'direct' }]), ['agent:claude:direct:true:false:0.5', 'agent:codex:summary:true:false:0.5']);
    assert.equal(strongest_injection_mode([binding, { ...binding, injection_mode: 'direct', enabled: false }]), 'summary');
    assert.equal(strongest_injection_mode([binding, { ...binding, injection_mode: 'direct' }]), 'direct');
    assert.equal(strongest_injection_mode([]), null);
});

test('a stored signature is parsed, and anything else reads as no signature', () => {
    assert.deepEqual(parse_signature({ key_id: '0123456789abcdef', der_base64: 'MEUCIQ==' }), { key_id: '0123456789abcdef', der_base64: 'MEUCIQ==' });
    for (const value of [null, 'sig', { key_id: 'short', der_base64: 'MEUCIQ==' }, { key_id: '0123456789abcdef', der_base64: 'not base64!' }, { key_id: '0123456789abcdef', der_base64: 'A'.repeat(400) }]) {
        assert.equal(parse_signature(value), null, JSON.stringify(value));
    }
});

test('changed fields name what differs from the previous version', () => {
    assert.deepEqual(changed_fields(null, { name: 'a' }), []);
    assert.deepEqual(changed_fields({ name: 'a', triggers: ['x'] }, { name: 'a', triggers: ['y'], description: 'new' }), ['triggers', 'description']);
});
