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
 *  file  : src/core/project/signed_change.test.ts
 *  usage : tests the signed change order for assets and the review an operator signs
 */


import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemory } from '../create_memory.js';
import { software_key } from '../security/software_key.test.js';
import type { approval_request } from '../security/approval.js';
import { project_memory } from './project_memory.js';
import type { asset_approval_input } from './project_assets.js';

const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
const wiki: asset_approval_input = {
    asset_id: 'asset:wiki', type: 'llm_wiki', name: 'Wiki', description: 'Pages', owner_id: 'alice', source_type: 'docs',
    content_ref: 'longmemory://wiki', visibility: 'project', payload: { pages: ['release'] },
};

const open_project = async () => {
    const operator = software_key();
    const memory = createMemory({ store: 'memory' });
    const manager = new project_memory({ memory, ...config, verifier: operator.verifier });
    await manager.createProject(config);
    return { manager, operator, close: () => memory.close() };
};

test('an asset first registered by someone else during the review makes the signed register refuse', async () => {
    const { manager, operator, close } = await open_project();
    await assert.rejects(manager.approveChange('release', { kind: 'asset', op: 'register', input: wiki }, async (request) => {
        await manager.registerAsset('release', { ...wiki, description: 'Pages an agent rewrote.' });
        return operator.signer(request);
    }), /asset asset:wiki changed during the review/);
    const current = await manager.getAsset('release', 'asset:wiki');
    assert.equal(current?.status, 'draft');
    assert.equal(current?.description, 'Pages an agent rewrote.');
    await close();
});

test('a signature from another key writes no asset version', async () => {
    const { manager, close } = await open_project();
    const attacker = software_key();
    await assert.rejects(manager.approveChange('release', { kind: 'asset', op: 'register', input: wiki }, attacker.signer), /does not verify/);
    assert.equal(await manager.getAsset('release', 'asset:wiki'), null);
    await close();
});

test('the asset review shows every field the signature covers, so none can change unseen', async () => {
    const { manager, operator, close } = await open_project();
    let request = null as approval_request | null;
    await manager.approveChange('release', { kind: 'asset', op: 'register', input: wiki }, async (seen) => { request = seen; return operator.signer(seen); });
    const labels = request!.review.content.map(([label]) => label);
    for (const field of ['type', 'name', 'description', 'owner_id', 'content_ref', 'source_ref', 'visibility', 'team_ids', 'acl', 'labels', 'confidence', 'expires_at', 'payload', 'metadata', 'bindings']) {
        assert.ok(labels.includes(field), `the review must show ${field}`);
    }
    const changed = await manager.approveChange('release', { kind: 'asset', op: 'govern', asset_id: 'asset:wiki', patch: { metadata: { owner_note: 'moved' } } }, async (seen) => { request = seen; return operator.signer(seen); });
    assert.equal(changed.asset.status, 'approved');
    assert.deepEqual(request!.review.changed, ['metadata']);
    await close();
});
