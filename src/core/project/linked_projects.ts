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
 *  file  : src/core/project/linked_projects.ts
 *  usage : reads a project together with the projects linked to it
 */


import type { long_memory, public_recall_query } from '../create_memory.js';

export type project_root = { project_id: string; root_world_id: string };

type recall_result = Awaited<ReturnType<long_memory['recall']>>;

// The projects an operator linked to this one. They are only ever read: writes and permission checks
// keep to the project itself.
export async function linked_projects(memory: long_memory, project: project_root): Promise<project_root[]> {
    const linked = await memory.linkedProjects(project.project_id);
    if (!linked.length) return [];
    return (await memory.listWorlds()).flatMap((world) => {
        const project_id = String(world.metadata.project_id);
        return world.metadata.hierarchy === 'project' && linked.includes(project_id) ? [{ project_id, root_world_id: world.id }] : [];
    });
}

// Recalls from the project as if it had no links, then lets each linked project use the tokens and
// result count that are left. A linked entry that repeats one of the project's own is left out.
export async function recall_with_linked(memory: long_memory, project: project_root, query: public_recall_query): Promise<recall_result> {
    let result = await memory.recall({ ...query, world_id: project.root_world_id });
    for (const linked of await linked_projects(memory, project)) {
        const token_budget = 'context' in result && query.token_budget !== undefined ? query.token_budget - result.context.tokens_used - 1 : query.token_budget;
        const k = 'items' in result && query.k !== undefined ? query.k - result.items.length : query.k;
        if ((token_budget ?? 1) <= 0 || (k ?? 1) <= 0) break;
        result = append_recall(result, await memory.recall({
            ...query, token_budget, k, world_id: linked.root_world_id, not_repeating_world_id: project.root_world_id,
            permission_context: { ...query.permission_context, project_ids: [linked.project_id] },
        }));
    }
    return result;
}

// Both results come from one query, so they have one shape. Trace fields other than the candidates
// and their number describe the project's own recall.
function append_recall(own: recall_result, linked: recall_result): recall_result {
    if ('timeline' in own) {
        if (!('timeline' in linked)) return own;
        return {
            timeline: {
                entries: [...own.timeline.entries, ...linked.timeline.entries],
                chains: [...own.timeline.chains, ...linked.timeline.chains],
                world_truth_at_time: [...own.timeline.world_truth_at_time, ...linked.timeline.world_truth_at_time],
                agent_belief_at_time: [...own.timeline.agent_belief_at_time, ...linked.timeline.agent_belief_at_time],
                current_truth: [...own.timeline.current_truth, ...linked.timeline.current_truth],
            },
            trace: own.trace,
        };
    }
    if ('timeline' in linked || !linked.context.items.length) return own;
    const { context } = own;
    return {
        ...own,
        items: [...own.items, ...linked.items],
        context: {
            ...context,
            text: [context.text, linked.context.text].filter(Boolean).join('\n'),
            tokens_used: context.tokens_used + linked.context.tokens_used + Number(context.items.length > 0),
            items: [...context.items, ...linked.context.items],
            evidence: [...context.evidence, ...linked.context.evidence],
            bundled_items: context.bundled_items + linked.context.bundled_items,
        },
        trace: { ...own.trace, retrieved: own.trace.retrieved + linked.trace.retrieved, candidates: [...own.trace.candidates, ...linked.trace.candidates] },
    } as recall_result;
}
