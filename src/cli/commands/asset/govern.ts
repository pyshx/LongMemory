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
 *  file  : src/cli/commands/asset/govern.ts
 *  usage : implements the LongMemory govern component
 */


import type { memory_asset_input, memory_asset_status } from '../../../core/project/project_assets.js';
import type { cli_command } from '../../context/cli_context.js';
import { command_flags, flag, list_flag, positional, require_value, with_project } from '../../context/cli_context.js';
import { days_flag, open_operator } from '../../context/operator_approval.js';
import { emit } from '../../output/pretty.js';
import { asset_signer, binding_flags, direct_binding, json_object, write_asset, type asset_write } from './common.js';

export const asset_govern_command: cli_command = async (context) => {
    command_flags(context, ['patch-json', 'status', 'visibility', 'teams', 'labels', 'agents', 'tasks', 'frameworks', 'mode', 'priority', 'created-by', 'days']);
    const asset_id = require_value(positional(context), 'asset id');
    const { status: structured_status, ...structured } = json_object<memory_asset_input>(flag(context, 'patch-json'), 'patch-json');
    const status = (flag(context, 'status') ?? structured_status) as memory_asset_status | undefined;
    const patch = {
        ...structured,
        visibility: (flag(context, 'visibility') ?? structured.visibility) as memory_asset_input['visibility'],
        team_ids: list_flag(context, 'teams').length ? list_flag(context, 'teams') : structured.team_ids,
        labels: list_flag(context, 'labels').length ? list_flag(context, 'labels') : structured.labels,
        bindings: binding_flags(context).length ? binding_flags(context) : structured.bindings,
    };
    const days = days_flag(context);
    if (status === 'archived') {
        if (Object.values(patch).some((value) => value !== undefined)) throw new Error('asset govern --status archived takes no other changes');
        if (days !== undefined) throw new Error('asset govern --status archived takes no --days; a revoke has no expiry');
        const sign = open_operator('asset govern --status archived');
        const { asset } = await with_project(context, (project) => project.revokeChange(context.project_id, { kind: 'asset', asset_id }, sign));
        emit(context, { ok: true, project_id: context.project_id, unchanged: false, asset }, () => `Governed ${asset.name} v${asset.version} · ${asset.status}`);
        return;
    }
    const write: asset_write = { op: 'govern', asset_id, patch, status };
    const sign = asset_signer('asset govern --status approved', status, direct_binding(patch.bindings));
    const { asset, unchanged } = await with_project(context, (project) => write_asset(project, context.project_id, write, sign, days));
    emit(context, { ok: true, project_id: context.project_id, unchanged, asset }, () => `Governed ${asset.name} v${asset.version} · ${asset.status}`);
};