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
 *  file  : src/core/project/project_skills.ts
 *  usage : implements the LongMemory project skills component
 */



import { hash_canonical } from '../hash/content_hash.js';
import {
    approval_expired, approval_not_after, binding_targets, checked_object_id, content_sha256, parse_not_after, parse_signature, stored_approval, unverified_problem, usable_version,
    type approval_op, type approval_payload, type approval_plan, type approval_problem, type approval_verifier, type stored_signature, type verified_approval,
} from '../security/approval.js';
import { deep_freeze } from '../memory/durable_graph.js';
import type { HydroNode } from '../types/hydro_node.js';
import type { memory_asset_binding } from './project_assets.js';
import { skill_event_text } from './project_event_text.js';
import type { project_memory } from './project_memory.js';
import type { memory_partition } from '../create_memory.js';
import { newer, plan_signed_change, type approval_options, type revoke_options, type review_rows } from './signed_change.js';

export type project_skill_visibility = 'private' | 'project' | 'team' | 'restricted';

export type project_skill_status = 'proposed' | 'active' | 'archived';

export const active_skill_status: ReadonlySet<project_skill_status> = new Set(['active']);
export const every_skill_status: ReadonlySet<project_skill_status> = new Set(['proposed', 'active', 'archived']);

export type project_skill_resource = {
    path: string;
    description?: string;
    checksum?: string;
};

export type project_skill_input = {
    skill_id?: string;
    name: string;
    description: string;
    triggers: string[];
    instructions: string[];
    validation?: string[];
    resources?: project_skill_resource[];
    agent_ids?: string[];
    visibility?: project_skill_visibility;
    owner?: string;
    source_type?: string;
    source_id?: string;
    at?: number;
};

export type project_skill_body = {
    skill_id: string;
    node_id: string;
    project_id: string;
    name: string;
    description: string;
    triggers: string[];
    instructions: string[];
    validation: string[];
    resources: project_skill_resource[];
    agent_ids: string[];
    visibility: project_skill_visibility;
    owner: string | null;
    version: number;
    created_at: number;
    updated_at: number;
};

export type project_skill = project_skill_body & (
    | { status: 'active'; approval: verified_approval }
    | { status: 'proposed'; approval: null; approval_problem: approval_problem | null }
    | { status: 'archived'; approval: null });
export type active_project_skill = Extract<project_skill, { status: 'active' }>;

export type skill_approval_change =
    | { kind: 'skill'; op: 'approve'; skill_id: string }
    | { kind: 'skill'; op: 'bind'; skill_id: string; agent_ids: string[] };
export type skill_revoke_change = { kind: 'skill'; skill_id: string };

export type project_skill_match = {
    skill: project_skill;
    score: number;
    matched_triggers: string[];
};

type stored_skill = project_skill_body & { stored_status: unknown; signature: stored_signature | null; not_after: number | null };

const visibilities: readonly project_skill_visibility[] = ['private', 'project', 'team', 'restricted'];
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const resources = (value: unknown): project_skill_resource[] => Array.isArray(value) ? value.filter((item): item is project_skill_resource =>
    !!item && typeof item === 'object' && typeof (item as project_skill_resource).path === 'string') : [];
const tokens = (value: string): Set<string> => new Set(value.toLocaleLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? []);
const clean = (values: string[], name: string): string[] => {
    const result = unique(values);
    if (!result.length) throw new Error(`${name} must contain at least one value`);
    return result;
};
const unique = (values: readonly string[]): string[] => [...new Set(values.map((value) => value.trim()).filter(Boolean))];

const parse_skill = (metadata: Record<string, unknown>, node_id: string, recorded_at: number): stored_skill => ({
    skill_id: String(metadata.skill_id),
    node_id,
    project_id: String(metadata.project_id),
    name: String(metadata.skill_name),
    description: String(metadata.skill_description),
    version: Number(metadata.skill_version),
    stored_status: metadata.skill_status,
    signature: parse_signature(metadata.skill_approval),
    not_after: parse_not_after(metadata.skill_approval),
    triggers: strings(metadata.skill_triggers),
    instructions: strings(metadata.skill_instructions),
    validation: strings(metadata.skill_validation),
    resources: resources(metadata.skill_resources),
    agent_ids: strings(metadata.skill_agent_ids),
    visibility: visibilities.includes(metadata.skill_visibility as project_skill_visibility) ? metadata.skill_visibility as project_skill_visibility : 'project',
    owner: typeof metadata.owner === 'string' ? metadata.owner : null,
    created_at: Number(metadata.skill_created_at ?? recorded_at),
    updated_at: recorded_at,
});

const skill_fields = (skill: project_skill_body) => ({
    name: skill.name, description: skill.description, triggers: skill.triggers, instructions: skill.instructions,
    validation: skill.validation, resources: skill.resources, visibility: skill.visibility, owner: skill.owner,
});

export const skill_bindings = (agent_ids: readonly string[], created_by: string): memory_asset_binding[] => agent_ids.map((agent_id) => ({
    target_type: 'agent', target_id: agent_id, injection_mode: 'direct', priority: 0.9, required: false, enabled: true, created_by,
}));

const skill_payload = (skill: project_skill_body, space: memory_partition, op: approval_op, not_after: number | null): approval_payload => ({
    v: 2, op, kind: 'skill', tenant: space.tenant_id, partition: space.user_id, project: skill.project_id, id: skill.skill_id, version: skill.version,
    content_sha256: content_sha256(skill_fields(skill)),
    injection_mode: op === 'approve' ? 'direct' : null, agents: op === 'approve' ? binding_targets(skill_bindings(skill.agent_ids, '')) : [],
    not_after: op === 'approve' ? not_after : null,
});

type read_skill = {
    readonly stored: stored_skill;
    readonly payload: approval_payload;
    trusted?: { readonly approval: verified_approval | null; readonly expired: boolean; readonly problem: approval_problem | null; readonly skill: project_skill };
};

const read_nodes = new WeakMap<HydroNode, read_skill>();

const read_skill_node = (node: HydroNode, space: memory_partition): read_skill => {
    const cached = read_nodes.get(node);
    if (cached && cached.payload.tenant === space.tenant_id && cached.payload.partition === space.user_id) return cached;
    const stored = deep_freeze(parse_skill(node.metadata, node.id, node.temporal.recorded_at));
    const { stored_status, signature: _signature, not_after, ...body } = stored;
    const read: read_skill = { stored, payload: deep_freeze(skill_payload(body, space, stored_status === 'archived' ? 'revoke' : 'approve', not_after)) };
    if (Object.isFrozen(node) && Object.isFrozen(node.metadata)) read_nodes.set(node, read);
    return read;
};

const trusted_skill = (stored: stored_skill, approval: verified_approval | null, expired: boolean, problem: approval_problem | null): project_skill => {
    const { stored_status, signature: _signature, not_after: _not_after, ...body } = stored;
    if (stored_status === 'archived') return { ...body, status: 'archived', approval: null };
    if (stored_status !== 'active') return { ...body, status: 'proposed', approval: null, approval_problem: null };
    if (!approval) return { ...body, status: 'proposed', approval: null, approval_problem: problem };
    return expired ? { ...body, status: 'proposed', approval: null, approval_problem: 'expired' } : { ...body, status: 'active', approval };
};

const trust_skill = (read: read_skill, verifier: approval_verifier, now: number): project_skill => {
    const approval = read.stored.stored_status === 'active' ? verifier.verify(read.payload, read.stored.signature) : null;
    const expired = approval !== null && approval_expired(read.payload, now);
    const problem = approval ? null : unverified_problem(read.stored.signature, read.stored.not_after, verifier);
    if (read.trusted?.approval !== approval || read.trusted.expired !== expired || read.trusted.problem !== problem) {
        read.trusted = { approval, expired, problem, skill: Object.freeze(trusted_skill(read.stored, approval, expired, problem)) };
    }
    return read.trusted.skill;
};

const skill_nodes = async (manager: project_memory, project_id: string): Promise<HydroNode[]> => {
    const project = manager.getProject(project_id);
    const result = await manager.memory.recall({
        text: '', mode: 'historical', now: Date.now(), valid_time: Date.now(), world_id: project.world_ids.skills,
        permission_context: { project_ids: [project_id] },
    });
    if (!('timeline' in result)) return [];
    return result.timeline.entries.map((entry) => entry.node)
        .filter((node) => node.metadata.project_id === project_id && node.metadata.project_event_kind === 'skill');
};

const stored_skills = async (manager: project_memory, project_id: string): Promise<read_skill[]> =>
    (await skill_nodes(manager, project_id)).map((node) => read_skill_node(node, manager.memory.partition))
        .filter((read) => usable_version(read.stored.version));

export const list_project_skills = async (
    manager: project_memory, project_id: string, statuses: ReadonlySet<project_skill_status>, now = Date.now(),
): Promise<project_skill[]> => {
    const latest = new Map<string, read_skill>();
    for (const read of await stored_skills(manager, project_id)) {
        const prior = latest.get(read.stored.skill_id);
        if (!prior || newer(read.stored, prior.stored)) latest.set(read.stored.skill_id, read);
    }
    return [...latest.values()]
        .map((skill) => trust_skill(skill, manager.approval_verifier, now))
        .filter((skill) => statuses.has(skill.status))
        .sort((left, right) => left.name.localeCompare(right.name));
};

export const get_project_skill = async (manager: project_memory, project_id: string, skill_id: string, now = Date.now()): Promise<project_skill | null> =>
    (await list_project_skills(manager, project_id, every_skill_status, now)).find((skill) => skill.skill_id === skill_id) ?? null;

const last_approved_skill = async (manager: project_memory, project_id: string, skill_id: string, now: number): Promise<active_project_skill | null> => {
    let found: active_project_skill | null = null;
    for (const read of await stored_skills(manager, project_id)) {
        const { stored } = read;
        if (stored.skill_id !== skill_id || stored.stored_status !== 'active' || found && !newer(stored, found)) continue;
        const skill = trust_skill(read, manager.approval_verifier, now);
        if (skill.status === 'active') found = skill;
    }
    return found;
};

type skill_version = Omit<project_skill_body, 'node_id' | 'updated_at'>;

const skill_metadata = (skill: skill_version, status: project_skill_status, signature: stored_signature | null, not_after: number | null): Record<string, unknown> => ({
    skill_id: skill.skill_id, skill_name: skill.name, skill_description: skill.description, skill_version: skill.version, skill_status: status,
    skill_triggers: skill.triggers, skill_instructions: skill.instructions, skill_validation: skill.validation, skill_resources: skill.resources,
    skill_agent_ids: skill.agent_ids, skill_visibility: skill.visibility, skill_created_at: skill.created_at,
    ...signature ? { skill_approval: stored_approval(signature, not_after) } : {},
});

const write_skill = async (
    manager: project_memory, skill: skill_version, status: project_skill_status, signature: stored_signature | null, not_after: number | null,
    event: { at: number; source_type: string; source_id: string; text: string },
): Promise<project_skill> => {
    await manager.ingestProjectEvent(skill.project_id, {
        kind: 'skill', topic: skill.skill_id, text: event.text, at: event.at, subjective: true, replace_current: true,
        ...status === 'archived' ? { status: 'stale' as const } : {},
        source_type: event.source_type, source_id: event.source_id, owner: skill.owner ?? undefined,
        metadata: skill_metadata(skill, status, signature, not_after),
    });
    const written = await get_project_skill(manager, skill.project_id, skill.skill_id, event.at);
    if (!written || written.version !== skill.version) throw new Error(`skill ${skill.skill_id} was not persisted`);
    return written;
};

export const create_project_skill = async (manager: project_memory, project_id: string, input: project_skill_input): Promise<project_skill> => {
    const name = input.name.trim();
    const description = input.description.trim();
    if (!name) throw new Error('skill name is required');
    if (!description) throw new Error('skill description is required');
    const skill_id = checked_object_id(input.skill_id?.trim() || `skill:${hash_canonical([project_id, name]).slice(0, 24)}`, 'skill');
    const prior = await get_project_skill(manager, project_id, skill_id);
    if (prior?.status === 'archived') throw new Error(`skill ${skill_id} is archived and cannot be versioned`);
    const at = input.at ?? Date.now();
    const instructions = clean(input.instructions, 'skill instructions');
    return write_skill(manager, {
        skill_id, project_id, name, description, version: (prior?.version ?? 0) + 1,
        triggers: clean(input.triggers, 'skill triggers'), instructions, validation: unique(input.validation ?? []),
        resources: (input.resources ?? []).map((resource) => ({ ...resource, path: resource.path.trim() })).filter((resource) => resource.path),
        agent_ids: unique(input.agent_ids ?? []), visibility: input.visibility ?? prior?.visibility ?? 'project',
        owner: input.owner ?? null, created_at: prior?.created_at ?? at,
    }, 'proposed', null, null, {
        at, source_type: input.source_type ?? 'skill_library', source_id: input.source_id ?? input.owner ?? 'project-skill',
        text: skill_event_text(name, description, instructions),
    });
};

const review_content = (skill: project_skill_body): review_rows => [
    ...Object.entries(skill_fields(skill)),
    ['agents', skill.agent_ids.length ? skill.agent_ids : 'every agent of the project'],
];

const next_version = (skill: project_skill, agent_ids: string[]): skill_version => ({
    skill_id: skill.skill_id, project_id: skill.project_id, name: skill.name, description: skill.description, triggers: skill.triggers,
    instructions: skill.instructions, validation: skill.validation, resources: skill.resources, agent_ids, visibility: skill.visibility,
    owner: skill.owner, version: skill.version + 1, created_at: skill.created_at,
});

const as_persisted = (planned: skill_version, status: project_skill_status, at: number): stored_skill =>
    parse_skill(JSON.parse(JSON.stringify({ ...skill_metadata(planned, status, null, null), project_id: planned.project_id, owner: planned.owner })) as Record<string, unknown>, '', at);

const last_approved_content = (manager: project_memory, project_id: string, skill_id: string, now: number) => async () => {
    const previous = await last_approved_skill(manager, project_id, skill_id, now);
    return previous && { version: previous.version, content: review_content(previous) };
};

export const plan_skill_change = async (
    manager: project_memory, project_id: string, change: skill_approval_change, { at = Date.now(), days }: approval_options = {},
): Promise<approval_plan<active_project_skill>> => {
    checked_object_id(change.skill_id, 'skill');
    const not_after = approval_not_after(at, days);
    const prior = await get_project_skill(manager, project_id, change.skill_id, at);
    if (!prior || prior.status === 'archived') throw new Error(`skill ${change.skill_id} was not found in project ${project_id}`);
    if (change.op === 'bind' && prior.status !== 'active') throw new Error(`active skill ${change.skill_id} was not found in project ${project_id}`);
    const planned = next_version(prior, change.op === 'bind' ? unique(change.agent_ids) : prior.agent_ids);
    const persisted = as_persisted(planned, 'active', at);
    return plan_signed_change({
        label: `skill ${change.skill_id}`,
        title: `${change.op === 'bind' ? 'Bind' : 'Approve'} skill ${persisted.name} v${persisted.version} (${persisted.skill_id})`,
        payload: skill_payload(persisted, manager.memory.partition, 'approve', not_after),
        content: review_content(persisted),
        prior_node_id: prior.node_id,
        approved_prior: prior.status === 'active' ? prior : null,
        last_approved: last_approved_content(manager, project_id, change.skill_id, at),
        latest_node_id: async () => (await get_project_skill(manager, project_id, change.skill_id, at))?.node_id ?? null,
        write: async (signature) => {
            const written = await write_skill(manager, planned, 'active', signature, not_after, {
                at, source_type: 'operator_approval', source_id: signature.key_id, text: skill_event_text(planned.name, planned.description, planned.instructions),
            });
            return written.status === 'active' ? written : null;
        },
        approvals: manager.approval_verifier,
    });
};

export const plan_skill_revoke = async (
    manager: project_memory, project_id: string, change: skill_revoke_change, { at = Date.now() }: revoke_options = {},
): Promise<approval_plan<project_skill>> => {
    const prior = await get_project_skill(manager, project_id, change.skill_id, at);
    if (!prior || prior.status === 'archived') throw new Error(`skill ${change.skill_id} was not found in project ${project_id}`);
    const planned = next_version(prior, []);
    const persisted = as_persisted(planned, 'archived', at);
    return plan_signed_change({
        label: `skill ${change.skill_id}`,
        title: `Revoke skill ${persisted.name} v${persisted.version} (${persisted.skill_id})`,
        payload: skill_payload(persisted, manager.memory.partition, 'revoke', null),
        content: review_content(persisted),
        prior_node_id: prior.node_id,
        approved_prior: null,
        last_approved: last_approved_content(manager, project_id, change.skill_id, at),
        latest_node_id: async () => (await get_project_skill(manager, project_id, change.skill_id, at))?.node_id ?? null,
        write: async (signature) => {
            const written = await write_skill(manager, planned, 'archived', signature, null, {
                at, source_type: 'operator_approval', source_id: signature.key_id, text: `${planned.name}\n\nArchived skill: ${planned.description}`,
            });
            return written.status === 'archived' ? written : null;
        },
        approvals: manager.approval_verifier,
    });
};

export const archive_project_skill = async (manager: project_memory, project_id: string, skill_id: string, at = Date.now()): Promise<project_skill> => {
    const skill = await get_project_skill(manager, project_id, skill_id);
    if (!skill) throw new Error(`skill ${skill_id} was not found in project ${project_id}`);
    return write_skill(manager, next_version(skill, []), 'archived', null, null, {
        at, source_type: 'skill_library', source_id: skill.owner ?? 'project-skill', text: `${skill.name}\n\nArchived skill: ${skill.description}`,
    });
};

export const match_project_skills = async (manager: project_memory, project_id: string, query: string, agent_id?: string, limit = 5): Promise<project_skill_match[]> =>
    match_skills(await list_project_skills(manager, project_id, active_skill_status), query, agent_id, limit);

export const match_skills = (skills: readonly project_skill[], query: string, agent_id?: string, limit = 5): project_skill_match[] => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('skill match limit must be an integer between 1 and 100');
    const query_tokens = tokens(query);
    return skills
        .filter((skill) => skill.status === 'active')
        .filter((skill) => !agent_id || !skill.agent_ids.length || skill.agent_ids.includes(agent_id))
        .map((skill) => {
            const matched_triggers = skill.triggers.filter((trigger) => {
                const normalized = trigger.toLocaleLowerCase();
                const trigger_tokens = tokens(trigger);
                return query.toLocaleLowerCase().includes(normalized) || [...trigger_tokens].every((token) => query_tokens.has(token));
            });
            const description_overlap = [...tokens(`${skill.name} ${skill.description}`)].filter((token) => query_tokens.has(token)).length;
            return { skill, matched_triggers, score: matched_triggers.length * 2 + description_overlap / Math.max(1, query_tokens.size) };
        })
        .filter((match) => match.score > 0)
        .sort((left, right) => right.score - left.score || right.skill.version - left.skill.version || left.skill.name.localeCompare(right.skill.name))
        .slice(0, limit);
};
