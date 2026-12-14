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
 *  file  : src/core/project/approval_window.test.ts
 *  usage : checks approval expiry, signed revokes, and what row deletes and edits in the database can and cannot do
 */


import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createMemory } from '../create_memory.js';
import { rejecting_verifier, type approval_request } from '../security/approval.js';
import { review_text } from '../../cli/context/operator_approval.js';
import { software_key } from '../security/software_key.test.js';
import { project_memory } from './project_memory.js';

const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
const release_skill = { skill_id: 'skill:rel', name: 'Release checklist', description: 'Steps before a release.', triggers: ['release'], instructions: ['Tag the build.'] };
const wiki = { asset_id: 'asset:wiki', type: 'llm_wiki' as const, name: 'Release wiki', description: 'Pages about releases.', owner_id: 'alice', source_type: 'docs', content_ref: 'longmemory://wiki' };
const day = 86_400_000;
const month_ago = () => Date.now() - 30 * day;

const lane = (t: { after(fn: () => void): void }) => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-approval-window-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const db_path = join(directory, 'memory.db');
    const operator = software_key();
    let current: { memory: ReturnType<typeof createMemory>; manager: project_memory } | null = null;
    const open = async () => {
        const memory = createMemory({ store: 'sqlite', db_path });
        const manager = new project_memory({ memory, ...config, verifier: operator.verifier });
        current = { memory, manager };
        return manager;
    };
    const close = async () => { await current?.memory.close(); current = null; };
    t.after(close);
    const sql = (run: (db: Database.Database) => number): number => {
        const db = new Database(db_path);
        try { return run(db); } finally { db.close(); }
    };
    const delete_skill_rows = (above: number) => sql((db) => db.prepare(`delete from hydro_nodes where json_extract(node_json, '$.metadata.skill_id') = ?
        and json_extract(node_json, '$.metadata.skill_version') > ?`).run(release_skill.skill_id, above).changes);
    const set_skill_field = (version: number, path: string, value: unknown) => sql((db) => db.prepare(`update hydro_nodes set node_json = json_set(node_json, ?, json(?))
        where json_extract(node_json, '$.metadata.skill_id') = ? and json_extract(node_json, '$.metadata.skill_version') = ?`).run(path, JSON.stringify(value), release_skill.skill_id, version).changes);
    const skill_rows = () => {
        const db = new Database(db_path);
        try {
            return db.prepare(`select json_extract(node_json, '$.metadata.skill_version') as version, json_extract(node_json, '$.metadata.skill_status') as status,
                json_extract(node_json, '$.metadata.skill_approval') as approval from hydro_nodes where json_extract(node_json, '$.metadata.skill_id') = ?
                order by version`).all(release_skill.skill_id) as Array<{ version: number; status: string; approval: string | null }>;
        } finally { db.close(); }
    };
    const reopen = async () => {
        await close();
        const manager = await open();
        await manager.openProject(config);
        return manager;
    };
    return { db_path, operator, open, close, reopen, sql, delete_skill_rows, set_skill_field, skill_rows };
};

const matched = async (manager: project_memory) => (await manager.matchSkills('release', 'release checklist')).map((match) => [match.skill.version, match.skill.instructions]);

const approve = (manager: project_memory, operator: ReturnType<typeof software_key>, options?: { at?: number; days?: number }) =>
    manager.approveChange('release', { kind: 'skill', op: 'approve', skill_id: release_skill.skill_id }, operator.signer, options);

const approved_twice = async (manager: project_memory, operator: ReturnType<typeof software_key>, first: { at?: number; days?: number }) => {
    await manager.createProject(config);
    await manager.createSkill('release', { ...release_skill, instructions: ['BAD v1 instruction'] });
    await approve(manager, operator, first);
    await manager.createSkill('release', { ...release_skill, instructions: ['Fixed v3 instruction'] });
    await approve(manager, operator);
    assert.deepEqual(await matched(manager), [[4, ['Fixed v3 instruction']]]);
};

test('an approval signs its expiry; an expired approval reads as proposed and a fresh approval makes it active again', async (t) => {
    const { operator, open } = lane(t);
    const manager = await open();
    await manager.createProject(config);
    await manager.createSkill('release', release_skill);
    const at = month_ago();
    const { skill } = await approve(manager, operator, { at, days: 14 });
    assert.equal(skill.approval.payload.op, 'approve');
    assert.equal(skill.approval.payload.not_after, at + 14 * day);
    const read = await manager.getSkill('release', release_skill.skill_id);
    assert.equal(read?.status, 'proposed');
    assert.equal(read?.status === 'proposed' && read.approval_problem, 'expired');
    assert.deepEqual(await matched(manager), []);
    assert.equal((await manager.getAsset('release', `asset:skill:${release_skill.skill_id}`))?.status, 'candidate');

    const renewed = await approve(manager, operator);
    assert.equal(renewed.unchanged, false);
    assert.equal(renewed.skill.version, 3);
    assert.ok(Math.abs(renewed.skill.approval.payload.not_after! - (Date.now() + 14 * day)) < 60_000, 'the default window is 14 days');
    assert.deepEqual(await matched(manager), [[3, ['Tag the build.']]]);
});

test('approval days outside 1 to 90 are refused before anything is signed', async (t) => {
    const { operator, open } = lane(t);
    const manager = await open();
    await manager.createProject(config);
    await manager.createSkill('release', release_skill);
    for (const days of [0, 91, 1.5, -1]) await assert.rejects(approve(manager, operator, { days }), /approval days must be an integer from 1 to 90/, String(days));
    await assert.rejects(manager.approveChange('release', { kind: 'asset', op: 'register', input: wiki }, operator.signer, { days: 91 }), /approval days/);
    assert.equal(operator.signed.length, 0);
    const { skill } = await approve(manager, operator, { days: 90 });
    assert.ok(Math.abs(skill.approval.payload.not_after! - (Date.now() + 90 * day)) < 60_000);
});

test('rollback by row delete within the window revives the older approval (known residual)', async (t) => {
    const { operator, open, close, reopen, delete_skill_rows } = lane(t);
    await approved_twice(await open(), operator, {});
    await close();
    assert.equal(delete_skill_rows(2), 2);
    assert.deepEqual(await matched(await reopen()), [[2, ['BAD v1 instruction']]],
        'a row delete rolls back to the newest surviving signed row; its not_after bounds how long that works');
});

test('the same rollback after the older approval expired reads as proposed', async (t) => {
    const { operator, open, close, reopen, delete_skill_rows } = lane(t);
    await approved_twice(await open(), operator, { at: month_ago(), days: 14 });
    await close();
    assert.equal(delete_skill_rows(2), 2);
    const manager = await reopen();
    const read = await manager.getSkill('release', release_skill.skill_id);
    assert.equal(read?.status === 'proposed' && read.approval_problem, 'expired');
    assert.deepEqual(await matched(manager), []);
});

test('a signed revoke archives the skill; deleting it revives the approval only within its window', async (t) => {
    for (const first of [{}, { at: month_ago(), days: 14 }]) {
        const { operator, open, close, reopen, delete_skill_rows, skill_rows } = lane(t);
        const manager = await open();
        await manager.createProject(config);
        await manager.createSkill('release', release_skill);
        await approve(manager, operator, first);
        const { skill } = await manager.revokeChange('release', { kind: 'skill', skill_id: release_skill.skill_id }, operator.signer);
        assert.equal(skill.status, 'archived');
        assert.equal(operator.signed.at(-1)?.op, 'revoke');
        assert.equal(operator.signed.at(-1)?.not_after, null);
        assert.deepEqual(await matched(manager), []);
        await close();
        const tombstone = skill_rows().at(-1)!;
        assert.equal(tombstone.status, 'archived');
        assert.ok(tombstone.approval && JSON.parse(tombstone.approval).der_base64, 'the archived row carries the revoke signature');
        assert.equal((await (await reopen()).getSkill('release', release_skill.skill_id))?.status, 'archived', 'a present tombstone revokes');
        await close();

        assert.equal(delete_skill_rows(2), 1);
        const revived = await reopen();
        if (first.at === undefined) assert.deepEqual(await matched(revived), [[2, ['Tag the build.']]], 'within the window the deleted tombstone revives the approval (known residual)');
        else {
            assert.deepEqual(await matched(revived), [], 'past the window it does not');
            assert.equal((await revived.getSkill('release', release_skill.skill_id))?.status, 'proposed');
        }
        await close();
    }
});

test('an owner changed in the database invalidates the approval', async (t) => {
    const { operator, open, close, reopen, set_skill_field } = lane(t);
    const manager = await open();
    await manager.createProject(config);
    await manager.createSkill('release', { ...release_skill, owner: 'alice' });
    await approve(manager, operator);
    assert.deepEqual(await matched(manager), [[2, ['Tag the build.']]]);
    await close();
    assert.equal(set_skill_field(2, '$.metadata.owner', 'attacker'), 1);
    const read = await (await reopen()).getSkill('release', release_skill.skill_id);
    assert.equal(read?.owner, 'attacker');
    assert.equal(read?.status === 'proposed' && read.approval_problem, 'signature invalid');
});

test('rows whose version is not a safe integer of at least 1 are ignored, neither hiding other rows nor throwing', async (t) => {
    for (const bad of ['x', 2.5, 0, -3, 1e300, null]) {
        const { operator, open, close, reopen, set_skill_field } = lane(t);
        const manager = await open();
        await manager.createProject(config);
        await manager.createSkill('release', release_skill);
        await approve(manager, operator);
        await manager.createSkill('release', { ...release_skill, instructions: ['Unapproved edit.'] });
        await close();
        assert.equal(set_skill_field(1, '$.metadata.skill_version', bad), 1);
        const reread = await reopen();
        const read = await reread.getSkill('release', release_skill.skill_id);
        assert.equal(read?.version, 3, String(bad));
        assert.equal(read?.status, 'proposed', String(bad));
        assert.deepEqual(await matched(reread), [], String(bad));
        await close();
        assert.equal(set_skill_field(3, '$.metadata.skill_version', bad), 1);
        const bumped = await reopen();
        assert.deepEqual(await matched(bumped), [[2, ['Tag the build.']]], `${String(bad)}: the surviving approved row still decides`);
        assert.ok((await bumped.listSkills('release', true)).every((skill) => Number.isSafeInteger(skill.version)));
        await close();
    }
});

test('skill and asset ids outside a-z, 0-9, and :._- or over 128 characters are refused at creation and at approval', async (t) => {
    const { operator, open } = lane(t);
    const manager = await open();
    await manager.createProject(config);
    for (const id of ['Skill:Upper', 'skill rel', 'skill:\u202erel', 'skill/rel', 'x'.repeat(129)]) {
        await assert.rejects(manager.createSkill('release', { ...release_skill, skill_id: id }), /skill id must be 1 to 128 characters/, id);
        await assert.rejects(manager.approveChange('release', { kind: 'skill', op: 'approve', skill_id: id }, operator.signer), /skill id must be/, id);
        await assert.rejects(manager.registerAsset('release', { ...wiki, asset_id: id }), /asset id must be/, id);
        await assert.rejects(manager.approveChange('release', { kind: 'asset', op: 'register', input: { ...wiki, asset_id: id } }, operator.signer), /asset id must be/, id);
    }
    assert.equal(operator.signed.length, 0);
    assert.match((await manager.createSkill('release', { ...release_skill, skill_id: undefined })).skill_id, /^skill:[0-9a-f]{24}$/);
    assert.match((await manager.registerAsset('release', { ...wiki, asset_id: undefined })).asset_id, /^asset:llm_wiki:[0-9a-f]{24}$/);
    assert.equal((await manager.createSkill('release', { ...release_skill, skill_id: `skill:${'a'.repeat(122)}` })).version, 1);
});

test('an agent archive stays unsigned and still archives', async (t) => {
    const { operator, open, close, skill_rows } = lane(t);
    const manager = await open();
    await manager.createProject(config);
    await manager.createSkill('release', release_skill);
    await approve(manager, operator);
    const signed = operator.signed.length;
    const archived = await manager.archiveSkill('release', release_skill.skill_id);
    assert.equal(archived.status, 'archived');
    assert.equal(operator.signed.length, signed, 'no signer is asked');
    assert.deepEqual(await matched(manager), []);
    await close();
    assert.equal(skill_rows().at(-1)?.approval, null);
});

test('an asset approval expires, and a signed revoke archives the asset', async (t) => {
    const { operator, open } = lane(t);
    const manager = await open();
    await manager.createProject(config);
    const { asset } = await manager.approveChange('release', { kind: 'asset', op: 'register', input: wiki }, operator.signer, { at: month_ago(), days: 1 });
    assert.equal(asset.status, 'approved');
    const expired = await manager.getAsset('release', wiki.asset_id);
    assert.equal(expired?.status, 'candidate');
    assert.equal(expired?.status === 'candidate' && expired.approval_problem, 'expired');
    const renewed = await manager.approveChange('release', { kind: 'asset', op: 'govern', asset_id: wiki.asset_id, patch: {} }, operator.signer);
    assert.equal((await manager.getAsset('release', wiki.asset_id))?.status, 'approved');
    const { asset: revoked } = await manager.revokeChange('release', { kind: 'asset', asset_id: wiki.asset_id }, operator.signer);
    assert.equal(revoked.status, 'archived');
    assert.equal(revoked.version, renewed.asset.version + 1);
    assert.equal(operator.signed.at(-1)?.op, 'revoke');
    await assert.rejects(manager.revokeChange('release', { kind: 'asset', asset_id: wiki.asset_id }, operator.signer), /was not found/);
    await assert.rejects(manager.revokeChange('release', { kind: 'asset', asset_id: 'asset:skill:skill:rel' }, operator.signer), /archive the skill instead/);
});

test('approving unchanged content again renews its expiry, an approval that would not move it by a day writes nothing, and a shorter window re-signs', async (t) => {
    const { operator, open } = lane(t);
    const manager = await open();
    await manager.createProject(config);
    await manager.createSkill('release', release_skill);
    const first = await approve(manager, operator, { at: Date.now() - 10 * day, days: 14 });
    assert.equal(first.unchanged, false);
    const renewed = await approve(manager, operator, { days: 30 });
    assert.equal(renewed.unchanged, false);
    assert.equal(renewed.skill.approval.payload.not_after! > first.skill.approval.payload.not_after!, true);
    const again = await approve(manager, operator, { days: 30 });
    assert.equal(again.unchanged, true);
    assert.equal(again.skill.version, renewed.skill.version);
    const shorter = await approve(manager, operator, { days: 1 });
    assert.equal(shorter.unchanged, false);
    assert.equal(shorter.skill.approval.payload.not_after! < renewed.skill.approval.payload.not_after!, true);
});

test('a change planned at a past time judges the prior approval at that time, not at the wall clock', async (t) => {
    const { operator, open } = lane(t);
    const manager = await open();
    await manager.createProject(config);
    await manager.createSkill('release', release_skill);
    const signed_at = month_ago();
    const later = signed_at + day / 2;
    const first = await approve(manager, operator, { at: signed_at, days: 14 });
    assert.equal((await manager.getSkill('release', release_skill.skill_id))?.status, 'proposed', 'the approval has expired by now');
    const again = await approve(manager, operator, { at: later, days: 14 });
    assert.equal(again.unchanged, true);
    assert.equal(again.skill.version, first.skill.version);
    const bound = await manager.approveChange('release', { kind: 'skill', op: 'bind', skill_id: release_skill.skill_id, agent_ids: ['codex'] }, operator.signer, { at: later, days: 14 });
    assert.equal(bound.skill.agent_ids.join(), 'codex');

    const { asset } = await manager.approveChange('release', { kind: 'asset', op: 'register', input: wiki }, operator.signer, { at: signed_at, days: 14 });
    const governed = await manager.approveChange('release', { kind: 'asset', op: 'govern', asset_id: wiki.asset_id, patch: {} }, operator.signer, { at: later, days: 14 });
    assert.equal(governed.unchanged, true);
    assert.equal(governed.asset.version, asset.version);
});

test('an asset source type changed in the database invalidates its approval', async (t) => {
    const { operator, open, reopen, sql } = lane(t);
    const manager = await open();
    await manager.createProject(config);
    await manager.approveChange('release', { kind: 'asset', op: 'register', input: wiki }, operator.signer);
    assert.equal((await manager.getAsset('release', wiki.asset_id))?.status, 'approved');
    assert.equal(sql((db) => db.prepare(`update hydro_nodes set node_json = json_set(node_json, '$.metadata.asset_source_type', 'operator_approval')
        where json_extract(node_json, '$.metadata.asset_id') = ?`).run(wiki.asset_id).changes), 1);
    const asset = await (await reopen()).getAsset('release', wiki.asset_id);
    assert.equal(asset?.status, 'candidate');
    assert.equal(asset?.status === 'candidate' && asset.approval_problem, 'signature invalid');
});

test('the approval problem says whether the key is missing, the approval is in the old format, or its signature is invalid', async (t) => {
    const { db_path, operator, open, close, reopen, set_skill_field } = lane(t);
    const manager = await open();
    await manager.createProject(config);
    await manager.createSkill('release', release_skill);
    await approve(manager, operator);
    await close();
    const memory = createMemory({ store: 'sqlite', db_path });
    t.after(() => memory.close());
    const keyless = new project_memory({ memory, ...config, verifier: rejecting_verifier });
    await keyless.openProject(config);
    const without_key = await keyless.getSkill('release', release_skill.skill_id);
    assert.equal(without_key?.status === 'proposed' && without_key.approval_problem, 'no usable key');
    await memory.close();
    assert.equal(set_skill_field(2, '$.metadata.skill_approval.not_after', null), 1);
    const old_format = await (await reopen()).getSkill('release', release_skill.skill_id);
    assert.equal(old_format?.status === 'proposed' && old_format.approval_problem, 'old approval format');
});

test('a renewal review names the version and date it renews and makes no claim about what changed', async (t) => {
    const { operator, open } = lane(t);
    const manager = await open();
    await manager.createProject(config);
    await manager.createSkill('release', release_skill);
    const first = await approve(manager, operator, { at: Date.now() - 10 * day, days: 14 });
    const seen: approval_request[] = [];
    await manager.approveChange('release', { kind: 'skill', op: 'approve', skill_id: release_skill.skill_id }, (request) => {
        seen.push(request);
        return operator.signer(request);
    }, { days: 30 });
    const [request] = seen;
    assert.ok(request);
    const review = request.review;
    assert.deepEqual(review.renews, { version: first.skill.version, approved_at: first.skill.updated_at, not_after: first.skill.approval.payload.not_after });
    const text = review_text(request);
    assert.match(text, new RegExp(`Renewing the approval of v${first.skill.version}, approved \\d{4}-\\d{2}-\\d{2}`));
    assert.doesNotMatch(text, /nothing/);
});
