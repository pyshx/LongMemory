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
 *  file  : src/core/project/project_assets.ts
 *  usage : implements the LongMemory project assets component
 */


import { hash_canonical } from '../hash/content_hash.js';
import { count_tokens } from '../recall/context_builder.js';
import {
    approval_expired, approval_not_after, binding_targets, checked_object_id, content_sha256, parse_not_after, parse_signature, stored_approval, unverified_problem,
    strongest_injection_mode, usable_version,
    type approval_op, type approval_payload, type approval_plan, type approval_problem, type stored_signature, type verified_approval,
} from '../security/approval.js';
import type { HydroNode } from '../types/hydro_node.js';
import { asset_event_text } from './project_event_text.js';
import type { project_memory } from './project_memory.js';
import type { memory_partition } from '../create_memory.js';
import { newer, plan_signed_change, type approval_options, type revoke_options, type review_rows } from './signed_change.js';
import { every_skill_status, get_project_skill, list_project_skills, skill_bindings, type project_skill } from './project_skills.js';

export type memory_asset_type = 'chat_memory' | 'skill' | 'llm_wiki' | 'code_graph';
export type memory_asset_status = 'draft' | 'candidate' | 'approved' | 'deprecated' | 'archived' | 'failed';
export type memory_asset_visibility = 'private' | 'project' | 'team' | 'restricted' | 'agent' | 'task';
export type memory_asset_permission = 'read' | 'use' | 'assign' | 'share' | 'manage';
export type memory_asset_subject = 'user' | 'team' | 'role' | 'agent' | 'task' | 'framework';
export type memory_asset_injection_mode = 'direct' | 'summary' | 'tool' | 'reference';
export type memory_asset_target = 'agent' | 'task' | 'framework';

export type memory_asset_acl = {
    subject_type: memory_asset_subject;
    subject_id: string;
    permissions: memory_asset_permission[];
    effect: 'allow' | 'deny';
};

export type memory_asset_binding = {
    target_type: memory_asset_target;
    target_id: string;
    injection_mode: memory_asset_injection_mode;
    priority: number;
    required: boolean;
    enabled: boolean;
    created_by: string;
};

export type unsigned_asset_status = Exclude<memory_asset_status, 'approved'>;

export type memory_asset_input = {
    asset_id?: string;
    type: memory_asset_type;
    name: string;
    description: string;
    owner_id: string;
    source_type: string;
    source_ref?: string | null;
    content_ref: string;
    status?: unsigned_asset_status;
    visibility?: memory_asset_visibility;
    team_ids?: string[];
    acl?: memory_asset_acl[];
    bindings?: memory_asset_binding[];
    confidence?: number;
    expires_at?: number | null;
    labels?: string[];
    payload?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    at?: number;
};

export type memory_asset_body = {
    asset_id: string;
    node_id: string;
    project_id: string;
    type: memory_asset_type;
    name: string;
    description: string;
    owner_id: string;
    source_type: string;
    source_ref: string | null;
    content_ref: string;
    visibility: memory_asset_visibility;
    team_ids: string[];
    acl: memory_asset_acl[];
    bindings: memory_asset_binding[];
    confidence: number;
    expires_at: number | null;
    labels: string[];
    payload: Record<string, unknown>;
    metadata: Record<string, unknown>;
    version: number;
    created_at: number;
    updated_at: number;
};

export type memory_asset = memory_asset_body & (
    | { status: 'approved'; approval: verified_approval }
    | { status: unsigned_asset_status; approval: null; approval_problem: approval_problem | null });
export type approved_memory_asset = Extract<memory_asset, { status: 'approved' }>;

export type asset_approval_input = Omit<memory_asset_input, 'status'>;
export type asset_approval_change =
    | { kind: 'asset'; op: 'register'; input: asset_approval_input }
    | { kind: 'asset'; op: 'govern'; asset_id: string; patch: Omit<memory_asset_patch, 'status'> };
export type asset_revoke_change = { kind: 'asset'; asset_id: string };

export type memory_asset_access = {
    user_id?: string;
    team_ids?: string[];
    roles?: string[];
    agent_id?: string;
    task_id?: string;
    framework?: string;
};

export type memory_asset_decision = {
    allowed: boolean;
    permission: memory_asset_permission;
    reason: string;
    matched_acl: memory_asset_acl | null;
};

export type memory_asset_loadout_input = memory_asset_access & {
    query: string;
    token_budget?: number;
    include_unbound?: boolean;
    asset_types?: memory_asset_type[];
    now?: number;
};

export type memory_asset_loadout_item = {
    asset: memory_asset;
    binding: memory_asset_binding | null;
    score: number;
    estimated_tokens: number;
    context: Record<string, unknown>;
    annotations: { audience: ['assistant']; priority: number; last_modified: string };
};

export type memory_asset_loadout = {
    project_id: string;
    query: string;
    selected: memory_asset_loadout_item[];
    excluded: Array<{ asset_id: string; reason: string }>;
    tokens_used: number;
    token_budget: number;
    within_budget: boolean;
};

const asset_types: memory_asset_type[] = ['chat_memory', 'skill', 'llm_wiki', 'code_graph'];
const asset_statuses: memory_asset_status[] = ['draft', 'candidate', 'approved', 'deprecated', 'archived', 'failed'];
const unsigned_statuses = asset_statuses.filter((status): status is unsigned_asset_status => status !== 'approved');
const visibilities: memory_asset_visibility[] = ['private', 'project', 'team', 'restricted', 'agent', 'task'];
const permissions: memory_asset_permission[] = ['read', 'use', 'assign', 'share', 'manage'];
const subjects: memory_asset_subject[] = ['user', 'team', 'role', 'agent', 'task', 'framework'];
const injection_modes: memory_asset_injection_mode[] = ['direct', 'summary', 'tool', 'reference'];
const targets: memory_asset_target[] = ['agent', 'task', 'framework'];

const transitions: Record<memory_asset_status, ReadonlySet<unsigned_asset_status>> = {
    draft: new Set(['draft', 'candidate', 'archived', 'failed']),
    candidate: new Set(['draft', 'candidate', 'archived', 'failed']),
    approved: new Set(['candidate', 'deprecated', 'archived', 'failed']),
    deprecated: new Set(['deprecated', 'archived']),
    archived: new Set(['archived']),
    failed: new Set(['draft', 'candidate', 'failed', 'archived']),
};
const approvable: ReadonlySet<memory_asset_status> = new Set(['draft', 'candidate', 'approved', 'deprecated']);

export type memory_asset_patch = Partial<Pick<memory_asset_input,
    'status' | 'visibility' | 'team_ids' | 'acl' | 'bindings' | 'confidence' | 'expires_at' | 'labels' | 'metadata' | 'description'>>;

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const clean_strings = (values: string[] = []): string[] => [...new Set(values.map((value) => value.trim()).filter(Boolean))];
const clamp = (value: number, name: string): number => {
    if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${name} must be between 0 and 1`);
    return value;
};
const enum_value = <T extends string>(value: unknown, values: readonly T[], fallback: T): T => values.includes(value as T) ? value as T : fallback;
const required_enum = <T extends string>(value: unknown, values: readonly T[], name: string): T => {
    if (!values.includes(value as T)) throw new Error(`${name} must be one of ${values.join(', ')}`);
    return value as T;
};

const normalize_acl = (values: memory_asset_acl[] = []): memory_asset_acl[] => values.map((acl, index) => {
    const subject_type = required_enum(acl.subject_type, subjects, `asset ACL ${index} subject_type`);
    const subject_id = acl.subject_id?.trim();
    if (!subject_id) throw new Error(`asset ACL ${index} subject_id is required`);
    const acl_permissions = clean_strings(acl.permissions).map((permission) => required_enum(permission, permissions, `asset ACL ${index} permission`));
    if (!acl_permissions.length) throw new Error(`asset ACL ${index} permissions are required`);
    if (!['allow', 'deny'].includes(acl.effect)) throw new Error(`asset ACL ${index} effect must be allow or deny`);
    return { subject_type, subject_id, permissions: acl_permissions, effect: acl.effect };
});

const normalize_bindings = (values: memory_asset_binding[] = []): memory_asset_binding[] => values.map((binding, index) => {
    const target_type = required_enum(binding.target_type, targets, `asset binding ${index} target_type`);
    const target_id = binding.target_id?.trim();
    if (!target_id) throw new Error(`asset binding ${index} target_id is required`);
    return {
        target_type, target_id, injection_mode: required_enum(binding.injection_mode, injection_modes, `asset binding ${index} injection_mode`),
        priority: clamp(binding.priority, `asset binding ${index} priority`), required: Boolean(binding.required),
        enabled: binding.enabled !== false, created_by: binding.created_by?.trim() || 'system',
    };
});

const acls_from = (value: unknown): memory_asset_acl[] => Array.isArray(value) ? value.flatMap((item) => {
    const acl = record(item);
    const subject_type = enum_value(acl.subject_type, subjects, 'user');
    const subject_id = typeof acl.subject_id === 'string' ? acl.subject_id : '';
    const acl_permissions = strings(acl.permissions).map((permission) => enum_value(permission, permissions, 'read'));
    if (!subject_id || !acl_permissions.length) return [];
    return [{ subject_type, subject_id, permissions: acl_permissions, effect: acl.effect === 'deny' ? 'deny' as const : 'allow' as const }];
}) : [];

const bindings_from = (value: unknown): memory_asset_binding[] => Array.isArray(value) ? value.flatMap((item) => {
    const binding = record(item);
    if (typeof binding.target_id !== 'string') return [];
    return [{
        target_type: enum_value(binding.target_type, targets, 'agent'), target_id: binding.target_id,
        injection_mode: enum_value(binding.injection_mode, injection_modes, 'reference'),
        priority: typeof binding.priority === 'number' ? binding.priority : 0.5,
        required: Boolean(binding.required), enabled: binding.enabled !== false,
        created_by: typeof binding.created_by === 'string' ? binding.created_by : 'system',
    }];
}) : [];

type stored_asset = memory_asset_body & { stored_status: memory_asset_status; signature: stored_signature | null; not_after: number | null };

const parse_asset = (metadata: Record<string, unknown>, node_id: string, recorded_at: number): stored_asset => ({
    asset_id: String(metadata.asset_id), node_id, project_id: String(metadata.project_id),
    type: enum_value(metadata.asset_type, asset_types, 'chat_memory'), name: String(metadata.asset_name ?? ''),
    description: String(metadata.asset_description ?? ''), owner_id: String(metadata.asset_owner_id ?? ''),
    source_type: String(metadata.asset_source_type ?? ''), source_ref: typeof metadata.asset_source_ref === 'string' ? metadata.asset_source_ref : null,
    content_ref: String(metadata.asset_content_ref ?? ''), version: Number(metadata.asset_version ?? 1),
    stored_status: enum_value(metadata.asset_status, asset_statuses, 'draft'), signature: parse_signature(metadata.asset_approval), not_after: parse_not_after(metadata.asset_approval),
    visibility: enum_value(metadata.asset_visibility, visibilities, 'private'),
    team_ids: strings(metadata.asset_team_ids), acl: acls_from(metadata.asset_acl), bindings: bindings_from(metadata.asset_bindings),
    confidence: typeof metadata.asset_confidence === 'number' ? metadata.asset_confidence : 0.5,
    expires_at: typeof metadata.asset_expires_at === 'number' ? metadata.asset_expires_at : null,
    labels: strings(metadata.asset_labels), payload: record(metadata.asset_payload), metadata: record(metadata.asset_metadata),
    created_at: Number(metadata.asset_created_at ?? recorded_at), updated_at: recorded_at,
});

const asset_fields = (asset: memory_asset_body) => ({
    type: asset.type, name: asset.name, description: asset.description, owner_id: asset.owner_id, content_ref: asset.content_ref,
    source_type: asset.source_type, source_ref: asset.source_ref, visibility: asset.visibility, team_ids: asset.team_ids, acl: asset.acl, labels: asset.labels,
    confidence: asset.confidence, expires_at: asset.expires_at, payload: asset.payload, metadata: asset.metadata,
});

const asset_payload = (asset: memory_asset_body, space: memory_partition, op: approval_op, not_after: number | null): approval_payload => ({
    v: 2, op, kind: 'asset', tenant: space.tenant_id, partition: space.user_id, project: asset.project_id, id: asset.asset_id, version: asset.version,
    content_sha256: content_sha256(asset_fields(asset)),
    injection_mode: op === 'approve' ? strongest_injection_mode(asset.bindings) : null, agents: op === 'approve' ? binding_targets(asset.bindings) : [],
    not_after: op === 'approve' ? not_after : null,
});

const trust_asset = (stored: stored_asset, manager: project_memory, now: number): memory_asset => {
    const { stored_status, signature, not_after, ...body } = stored;
    if (stored_status !== 'approved') return { ...body, status: stored_status, approval: null, approval_problem: null };
    const payload = asset_payload(body, manager.memory.partition, 'approve', not_after);
    const approval = manager.approval_verifier.verify(payload, signature);
    if (!approval) return { ...body, status: 'candidate', approval: null, approval_problem: unverified_problem(signature, not_after, manager.approval_verifier) };
    return approval_expired(payload, now) ? { ...body, status: 'candidate', approval: null, approval_problem: 'expired' } : { ...body, status: 'approved', approval };
};

const skill_asset_prefix = 'asset:skill:';
const skill_asset_id = (skill_id: string): string => `${skill_asset_prefix}${skill_id}`;

const skill_asset = (skill: project_skill): memory_asset => {
    const asset_id = skill_asset_id(skill.skill_id);
    const body: memory_asset_body = {
        asset_id, node_id: skill.node_id, project_id: skill.project_id, type: 'skill', name: skill.name, description: skill.description,
        owner_id: skill.owner ?? 'project', source_type: 'skill_library', source_ref: null,
        content_ref: `longmemory://project/${encodeURIComponent(skill.project_id)}/asset/${encodeURIComponent(asset_id)}`,
        visibility: skill.visibility, team_ids: [], acl: [], bindings: skill.status === 'archived' ? [] : skill_bindings(skill.agent_ids, skill.owner ?? 'project'),
        confidence: 1, expires_at: null, labels: skill.triggers,
        payload: { skill_id: skill.skill_id, triggers: skill.triggers, instructions: skill.instructions, validation: skill.validation, resources: skill.resources },
        metadata: { skill_version: skill.version }, version: skill.version, created_at: skill.created_at, updated_at: skill.updated_at,
    };
    if (skill.status === 'active') return { ...body, status: 'approved', approval: skill.approval };
    if (skill.status === 'archived') return { ...body, status: 'archived', approval: null, approval_problem: null };
    return { ...body, status: 'candidate', approval: null, approval_problem: skill.approval_problem };
};

const asset_nodes = async (manager: project_memory, project_id: string): Promise<HydroNode[]> => {
    const project = manager.getProject(project_id);
    const result = await manager.memory.recall({
        text: '', mode: 'historical', now: Date.now(), valid_time: Date.now(), world_id: project.world_ids.assets,
        permission_context: { project_ids: [project_id] },
    });
    if (!('timeline' in result)) return [];
    return result.timeline.entries.map((entry) => entry.node)
        .filter((node) => node.metadata.project_id === project_id && node.metadata.project_event_kind === 'asset');
};

const stored_assets = async (manager: project_memory, project_id: string): Promise<stored_asset[]> =>
    (await asset_nodes(manager, project_id)).map((node) => parse_asset(node.metadata, node.id, node.temporal.recorded_at))
        .filter((asset) => usable_version(asset.version));

export async function list_memory_assets(
    manager: project_memory, project_id: string, include_terminal = false, skills?: readonly project_skill[], now = Date.now(),
): Promise<memory_asset[]> {
    const derived = (skills ?? await list_project_skills(manager, project_id, every_skill_status, now)).map(skill_asset);
    const latest = new Map<string, stored_asset>();
    const shadowed = new Set(derived.map((asset) => asset.asset_id));
    for (const asset of await stored_assets(manager, project_id)) {
        if (shadowed.has(asset.asset_id)) continue;
        const prior = latest.get(asset.asset_id);
        if (!prior || newer(asset, prior)) latest.set(asset.asset_id, asset);
    }
    return [...[...latest.values()].map((asset) => trust_asset(asset, manager, now)), ...derived]
        .filter((asset) => include_terminal || !['archived', 'failed'].includes(asset.status))
        .sort((left, right) => left.type.localeCompare(right.type) || left.name.localeCompare(right.name));
}

export const get_memory_asset = async (manager: project_memory, project_id: string, asset_id: string, now = Date.now()): Promise<memory_asset | null> =>
    (await list_memory_assets(manager, project_id, true, undefined, now)).find((asset) => asset.asset_id === asset_id) ?? null;

const last_approved_asset = async (manager: project_memory, project_id: string, asset_id: string, now: number): Promise<approved_memory_asset | null> => {
    let found: approved_memory_asset | null = null;
    for (const stored of await stored_assets(manager, project_id)) {
        if (stored.asset_id !== asset_id || stored.stored_status !== 'approved' || found && !newer(stored, found)) continue;
        const asset = trust_asset(stored, manager, now);
        if (asset.status === 'approved') found = asset;
    }
    return found;
};

type asset_version = Omit<memory_asset_body, 'node_id' | 'updated_at'>;

const next_asset_version = async (
    manager: project_memory, project_id: string, input: asset_approval_input, access: memory_asset_access | undefined, at: number,
): Promise<{ prior: memory_asset | null; next: asset_version }> => {
    const type = required_enum(input.type, asset_types, 'asset type');
    const name = input.name.trim();
    const description = input.description.trim();
    const owner_id = input.owner_id.trim();
    const content_ref = input.content_ref.trim();
    if (!name || !description || !owner_id || !content_ref) throw new Error('asset name, description, owner_id, and content_ref are required');
    const asset_id = input.asset_id?.trim() || `asset:${type}:${hash_canonical([project_id, type, name, content_ref]).slice(0, 24)}`;
    const skill_id = asset_id.startsWith(skill_asset_prefix) ? asset_id.slice(skill_asset_prefix.length) : null;
    if (skill_id && await get_project_skill(manager, project_id, skill_id, at)) throw new Error(`asset ${asset_id} follows skill ${skill_id}; change the skill instead`);
    const prior = await get_memory_asset(manager, project_id, asset_id, at);
    if (!prior) checked_object_id(asset_id, 'asset');
    if (prior && access) {
        const decision = decide_memory_asset_access(prior, access, 'manage');
        if (!decision.allowed) throw new Error(`permission denied for asset ${asset_id}: ${decision.reason}`);
    }
    if (!Number.isFinite(at)) throw new Error('asset timestamp must be finite');
    const expires_at = input.expires_at === undefined ? prior?.expires_at ?? null : input.expires_at;
    if (expires_at !== null && (!Number.isFinite(expires_at) || expires_at <= at)) throw new Error('asset expires_at must be after its update time');
    return {
        prior,
        next: {
            asset_id, project_id, type, name, description, owner_id: prior?.owner_id ?? owner_id,
            source_type: input.source_type.trim() || prior?.source_type || 'asset_registry',
            source_ref: input.source_ref === undefined ? prior?.source_ref ?? null : input.source_ref,
            content_ref, version: (prior?.version ?? 0) + 1,
            visibility: required_enum(input.visibility ?? prior?.visibility ?? 'private', visibilities, 'asset visibility'), team_ids: clean_strings(input.team_ids ?? prior?.team_ids),
            acl: normalize_acl(input.acl ?? prior?.acl), bindings: normalize_bindings(input.bindings ?? prior?.bindings),
            confidence: clamp(input.confidence ?? prior?.confidence ?? 0.5, 'asset confidence'), expires_at,
            labels: clean_strings(input.labels ?? prior?.labels), payload: input.payload ?? prior?.payload ?? {}, metadata: input.metadata ?? prior?.metadata ?? {},
            created_at: prior?.created_at ?? at,
        },
    };
};

const asset_metadata = (asset: asset_version, status: memory_asset_status, signature: stored_signature | null, not_after: number | null): Record<string, unknown> => ({
    asset_id: asset.asset_id, asset_type: asset.type, asset_name: asset.name, asset_description: asset.description, asset_owner_id: asset.owner_id,
    asset_source_type: asset.source_type, asset_source_ref: asset.source_ref, asset_content_ref: asset.content_ref,
    asset_version: asset.version, asset_status: status, asset_visibility: asset.visibility, asset_team_ids: asset.team_ids,
    asset_acl: asset.acl, asset_bindings: asset.bindings, asset_confidence: asset.confidence, asset_expires_at: asset.expires_at,
    asset_labels: asset.labels, asset_payload: asset.payload, asset_metadata: asset.metadata, asset_created_at: asset.created_at,
    ...signature ? { asset_approval: stored_approval(signature, not_after) } : {},
});

const write_asset = async (
    manager: project_memory, asset: asset_version, status: memory_asset_status, signature: stored_signature | null, not_after: number | null, at: number,
): Promise<memory_asset> => {
    await manager.ingestProjectEvent(asset.project_id, {
        kind: 'asset', topic: asset.asset_id, text: asset_event_text(asset.type, asset.name, asset.description), at, subjective: true, replace_current: true,
        source_type: 'asset_registry', source_id: asset.source_type, owner: asset.owner_id,
        metadata: asset_metadata(asset, status, signature, not_after),
    });
    const written = await get_memory_asset(manager, asset.project_id, asset.asset_id, at);
    if (!written || written.version !== asset.version) throw new Error(`asset ${asset.asset_id} was not persisted`);
    return written;
};

export async function register_memory_asset(manager: project_memory, project_id: string, input: memory_asset_input, access?: memory_asset_access): Promise<memory_asset> {
    if ((input.status as memory_asset_status | undefined) === 'approved') throw new Error('only an operator approval can approve an asset');
    if (input.bindings?.some((binding) => binding.injection_mode === 'direct')) throw new Error('direct bindings need operator approval');
    const at = input.at ?? Date.now();
    const { prior, next } = await next_asset_version(manager, project_id, input, access, at);
    const status = required_enum(input.status ?? (prior?.status === 'approved' ? 'candidate' : prior?.status ?? 'draft'), unsigned_statuses, 'asset status');
    if (prior && !transitions[prior.status].has(status)) throw new Error(`invalid asset status transition: ${prior.status} -> ${status}`);
    return write_asset(manager, next, status, null, null, at);
}

const governed_input = (asset: memory_asset, patch: memory_asset_patch & { at?: number }): memory_asset_input => ({
    asset_id: asset.asset_id, type: asset.type, name: asset.name, description: patch.description ?? asset.description,
    owner_id: asset.owner_id, source_type: asset.source_type, source_ref: asset.source_ref, content_ref: asset.content_ref,
    status: patch.status, visibility: patch.visibility, team_ids: patch.team_ids, acl: patch.acl, bindings: patch.bindings,
    confidence: patch.confidence, expires_at: patch.expires_at, labels: patch.labels, metadata: patch.metadata, at: patch.at,
});

export const govern_memory_asset = async (
    manager: project_memory,
    project_id: string,
    asset_id: string,
    patch: memory_asset_patch & { at?: number },
): Promise<memory_asset> => {
    const asset = await get_memory_asset(manager, project_id, asset_id);
    if (!asset) throw new Error(`asset ${asset_id} was not found in project ${project_id}`);
    return register_memory_asset(manager, project_id, governed_input(asset, patch));
};

const review_content = (asset: memory_asset_body): review_rows => [...Object.entries(asset_fields(asset)), ['bindings', asset.bindings]];

const as_persisted = (next: asset_version, status: memory_asset_status, at: number): memory_asset_body => {
    const { stored_status: _stored_status, signature: _signature, not_after: _not_after, ...body } =
        parse_asset(JSON.parse(JSON.stringify({ ...asset_metadata(next, status, null, null), project_id: next.project_id })) as Record<string, unknown>, '', at);
    return body;
};

const last_approved_content = (manager: project_memory, project_id: string, asset_id: string, now: number) => async () => {
    const previous = await last_approved_asset(manager, project_id, asset_id, now);
    return previous && { version: previous.version, content: review_content(previous) };
};

export const plan_asset_change = async (
    manager: project_memory, project_id: string, change: asset_approval_change, { at = Date.now(), days }: approval_options = {},
): Promise<approval_plan<approved_memory_asset>> => {
    const not_after = approval_not_after(at, days);
    let input: asset_approval_input;
    if (change.op === 'register') input = change.input;
    else {
        const asset = await get_memory_asset(manager, project_id, change.asset_id, at);
        if (!asset) throw new Error(`asset ${change.asset_id} was not found in project ${project_id}`);
        input = governed_input(asset, { ...change.patch, at });
    }
    const { prior, next } = await next_asset_version(manager, project_id, { ...input, at }, undefined, at);
    checked_object_id(next.asset_id, 'asset');
    if (prior && !approvable.has(prior.status)) throw new Error(`asset ${next.asset_id} is ${prior.status} and cannot be approved`);
    const body = as_persisted(next, 'approved', at);
    return plan_signed_change({
        label: `asset ${next.asset_id}`,
        title: `Approve ${body.type} asset ${body.name} v${body.version} (${body.asset_id})`,
        payload: asset_payload(body, manager.memory.partition, 'approve', not_after),
        content: review_content(body),
        prior_node_id: prior?.node_id ?? null,
        approved_prior: prior?.status === 'approved' ? prior : null,
        last_approved: last_approved_content(manager, project_id, next.asset_id, at),
        latest_node_id: async () => (await get_memory_asset(manager, project_id, next.asset_id, at))?.node_id ?? null,
        write: async (signature) => {
            const written = await write_asset(manager, next, 'approved', signature, not_after, at);
            return written.status === 'approved' ? written : null;
        },
        approvals: manager.approval_verifier,
    });
};

export const plan_asset_revoke = async (
    manager: project_memory, project_id: string, change: asset_revoke_change, { at = Date.now() }: revoke_options = {},
): Promise<approval_plan<memory_asset>> => {
    if (change.asset_id.startsWith(skill_asset_prefix)) throw new Error(`asset ${change.asset_id} follows a skill; archive the skill instead`);
    const prior = await get_memory_asset(manager, project_id, change.asset_id, at);
    if (!prior || prior.status === 'archived') throw new Error(`asset ${change.asset_id} was not found in project ${project_id}`);
    const { next } = await next_asset_version(manager, project_id, governed_input(prior, { at }), undefined, at);
    const body = as_persisted(next, 'archived', at);
    return plan_signed_change({
        label: `asset ${change.asset_id}`,
        title: `Revoke ${body.type} asset ${body.name} v${body.version} (${body.asset_id})`,
        payload: asset_payload(body, manager.memory.partition, 'revoke', null),
        content: review_content(body),
        prior_node_id: prior.node_id,
        approved_prior: null,
        last_approved: last_approved_content(manager, project_id, change.asset_id, at),
        latest_node_id: async () => (await get_memory_asset(manager, project_id, change.asset_id, at))?.node_id ?? null,
        write: async (signature) => {
            const written = await write_asset(manager, next, 'archived', signature, null, at);
            return written.status === 'archived' ? written : null;
        },
        approvals: manager.approval_verifier,
    });
};

const subject_match = (acl: memory_asset_acl, context: memory_asset_access): boolean => {
    if (acl.subject_type === 'user') return acl.subject_id === context.user_id;
    if (acl.subject_type === 'team') return context.team_ids?.includes(acl.subject_id) ?? false;
    if (acl.subject_type === 'role') return context.roles?.includes(acl.subject_id) ?? false;
    if (acl.subject_type === 'agent') return acl.subject_id === context.agent_id;
    if (acl.subject_type === 'task') return acl.subject_id === context.task_id;
    return acl.subject_id.toLocaleLowerCase() === context.framework?.toLocaleLowerCase();
};

const binding_match = (binding: memory_asset_binding, context: memory_asset_access): boolean => binding.enabled && (
    binding.target_type === 'agent' ? binding.target_id === context.agent_id
        : binding.target_type === 'task' ? binding.target_id === context.task_id
            : binding.target_id.toLocaleLowerCase() === context.framework?.toLocaleLowerCase()
);

export function decide_memory_asset_access(asset: memory_asset, context: memory_asset_access, permission: memory_asset_permission): memory_asset_decision {
    const matched = asset.acl.filter((acl) => acl.permissions.includes(permission) && subject_match(acl, context));
    const denied = matched.find((acl) => acl.effect === 'deny');
    if (denied) return { allowed: false, permission, reason: `denied by ${denied.subject_type}:${denied.subject_id}`, matched_acl: denied };
    if (context.user_id && context.user_id === asset.owner_id) return { allowed: true, permission, reason: 'asset owner', matched_acl: null };
    const allowed = matched.find((acl) => acl.effect === 'allow');
    if (allowed) return { allowed: true, permission, reason: `allowed by ${allowed.subject_type}:${allowed.subject_id}`, matched_acl: allowed };
    if (!['read', 'use'].includes(permission)) return { allowed: false, permission, reason: `${permission} requires owner or explicit ACL`, matched_acl: null };
    if (asset.visibility === 'project') return { allowed: true, permission, reason: 'project visibility', matched_acl: null };
    if (asset.visibility === 'team' && asset.team_ids.some((team_id) => context.team_ids?.includes(team_id))) return { allowed: true, permission, reason: 'team visibility', matched_acl: null };
    if (asset.visibility === 'agent' && asset.bindings.some((binding) => binding.target_type === 'agent' && binding_match(binding, context))) return { allowed: true, permission, reason: 'agent binding', matched_acl: null };
    if (asset.visibility === 'task' && asset.bindings.some((binding) => binding.target_type === 'task' && binding_match(binding, context))) return { allowed: true, permission, reason: 'task binding', matched_acl: null };
    return { allowed: false, permission, reason: `${asset.visibility} visibility did not grant access`, matched_acl: null };
}

const tokenize = (value: string): Set<string> => new Set(value.toLocaleLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? []);
const context_for = (asset: memory_asset, binding: memory_asset_binding | null): Record<string, unknown> => {
    const mode = binding?.injection_mode ?? 'reference';
    const base = { asset_id: asset.asset_id, type: asset.type, name: asset.name, description: asset.description, content_ref: asset.content_ref, version: asset.version };
    if (mode === 'direct') return { ...base, mode, payload: asset.payload };
    if (mode === 'summary') return { ...base, mode, summary: asset.payload.summary ?? asset.description };
    if (mode === 'tool') return { ...base, mode, instruction: 'Discover and call the referenced LongMemory tool only when needed.' };
    return { ...base, mode };
};

export async function resolve_memory_asset_loadout(
    manager: project_memory, project_id: string, input: memory_asset_loadout_input, skills?: readonly project_skill[],
): Promise<memory_asset_loadout> {
    const token_budget = input.token_budget ?? 2_048;
    if (!Number.isInteger(token_budget) || token_budget < 64 || token_budget > 32_768) throw new Error('asset loadout token_budget must be an integer between 64 and 32768');
    const now = input.now ?? Date.now();
    const query_tokens = tokenize(input.query);
    const excluded: memory_asset_loadout['excluded'] = [];
    const candidates: memory_asset_loadout_item[] = [];
    for (const asset of await list_memory_assets(manager, project_id, true, skills)) {
        if (input.asset_types?.length && !input.asset_types.includes(asset.type)) { excluded.push({ asset_id: asset.asset_id, reason: 'asset type not requested' }); continue; }
        if (asset.status !== 'approved') { excluded.push({ asset_id: asset.asset_id, reason: `asset status is ${asset.status}` }); continue; }
        if (asset.expires_at !== null && asset.expires_at <= now) { excluded.push({ asset_id: asset.asset_id, reason: 'asset expired' }); continue; }
        const access = decide_memory_asset_access(asset, input, 'use');
        if (!access.allowed) { excluded.push({ asset_id: asset.asset_id, reason: access.reason }); continue; }
        const matching = asset.bindings.filter((binding) => binding_match(binding, input)).sort((left, right) => Number(right.required) - Number(left.required) || right.priority - left.priority);
        const binding = matching[0] ?? null;
        const asset_tokens = tokenize(`${asset.name} ${asset.description} ${asset.labels.join(' ')}`);
        const overlap = [...asset_tokens].filter((token) => query_tokens.has(token)).length / Math.max(1, query_tokens.size);
        if (!binding && asset.bindings.some((candidate) => candidate.enabled)) { excluded.push({ asset_id: asset.asset_id, reason: 'asset is bound to a different target' }); continue; }
        if (!binding && !input.include_unbound) { excluded.push({ asset_id: asset.asset_id, reason: 'asset is not bound to this target' }); continue; }
        if (!binding && overlap === 0) { excluded.push({ asset_id: asset.asset_id, reason: 'unbound asset is not relevant to the query' }); continue; }
        const context = context_for(asset, binding);
        const estimated_tokens = count_tokens(JSON.stringify(context));
        const priority = binding?.priority ?? 0.25;
        candidates.push({
            asset, binding, score: priority + overlap + (binding?.required ? 1 : 0) + asset.confidence * 0.25,
            estimated_tokens, context,
            annotations: { audience: ['assistant'], priority, last_modified: new Date(asset.updated_at).toISOString() },
        });
    }
    candidates.sort((left, right) => Number(right.binding?.required) - Number(left.binding?.required) || right.score - left.score || left.asset.asset_id.localeCompare(right.asset.asset_id));
    const selected: memory_asset_loadout_item[] = [];
    let tokens_used = 0;
    for (const item of candidates) {
        if (tokens_used + item.estimated_tokens > token_budget) { excluded.push({ asset_id: item.asset.asset_id, reason: 'token budget exceeded' }); continue; }
        selected.push(item);
        tokens_used += item.estimated_tokens;
    }
    return { project_id, query: input.query, selected, excluded, tokens_used, token_budget, within_budget: tokens_used <= token_budget };
}
