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
 *  file  : src/cli/commands/session/wiki.ts
 *  usage : implements the LongMemory wiki component
 */


import type { memory_asset_status } from '../../../core/project/project_assets.js';
import type { cli_command } from '../../context/cli_context.js';
import { command_flags, flag, flags, has, with_project } from '../../context/cli_context.js';
import { open_operator } from '../../context/operator_approval.js';
import { emit } from '../../output/pretty.js';
import { panel } from '../../output/panel.js';
import { plan_session_wiki } from '../../porter/wiki.js';
import { write_asset } from '../asset/common.js';
import { parse_harness } from '../porter/common.js';

const statuses: memory_asset_status[] = ['draft', 'candidate', 'approved'];

export const session_wiki_command: cli_command = async (context) => {
    command_flags(context, ['from', 'id', 'all', 'name', 'owner', 'agent', 'status']);
    const harness = parse_harness(flag(context, 'from'));
    const ids = flags(context, 'id').filter(Boolean);
    const all = has(context, 'all');
    if (!all && !ids.length) throw new Error('one of --all or --id <session-id> is required');
    const status = flag(context, 'status') as memory_asset_status | undefined;
    if (status !== undefined && !statuses.includes(status)) throw new Error(`--status must be one of ${statuses.join(', ')}`);
    const agent_id = flag(context, 'agent');
    if (agent_id !== undefined && status !== undefined && status !== 'approved') throw new Error('--agent binds the wiki for direct injection, which is approved with it; pass --status approved');
    const sign = status === 'approved' || agent_id !== undefined ? open_operator(`session wiki ${status === 'approved' ? '--status approved' : '--agent'}`) : null;
    const result = await with_project(context, async (project) => {
        const plan = await plan_session_wiki(project, context.project_id, harness, {
            all, ids, name: flag(context, 'name'), owner_id: flag(context, 'owner') ?? context.user_id, agent_id, env: context.env,
        });
        const counts = { sessions: plan.sessions, turns: plan.turns, revision: plan.revision };
        if (!sign && plan.prior?.metadata.source_revision === plan.revision) return { ...counts, asset: plan.prior, status: 'skipped' as const };
        const { asset, unchanged } = await write_asset(project, context.project_id, { op: 'register', input: plan.input, status: status ?? (plan.prior ? undefined : 'candidate') }, sign);
        return { ...counts, asset, status: unchanged ? 'skipped' as const : plan.prior ? 'updated' as const : 'created' as const };
    });
    emit(context, { ok: true, project_id: context.project_id, harness, ...result }, () => panel(`Converted ${result.sessions} conversation${result.sessions === 1 ? '' : 's'} and ${result.turns} turns.`, context.colors, {
        title: `AI Wiki ${result.status}`, kind: result.status === 'skipped' ? 'muted' : 'success', width: context.terminal_width,
        rows: [['asset', result.asset.asset_id], ['name', result.asset.name], ['version', result.asset.version], ['status', result.asset.status], ['visibility', result.asset.visibility]],
    }));
};
