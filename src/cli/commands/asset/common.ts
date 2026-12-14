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
 *  file  : src/cli/commands/asset/common.ts
 *  usage : implements the LongMemory common component
 */


import type {
    asset_approval_input, memory_asset, memory_asset_binding, memory_asset_input, memory_asset_loadout_input, memory_asset_patch, memory_asset_status,
} from '../../../core/project/project_assets.js';
import type { project_memory } from '../../../core/project/project_memory.js';
import type { operator_signer } from '../../../core/security/approval.js';
import type { cli_context } from '../../context/cli_context.js';
import { flag, list_flag } from '../../context/cli_context.js';
import { open_operator } from '../../context/operator_approval.js';

export const json_object = <T extends Record<string, unknown>>(raw: string | undefined, name: string): Partial<T> => {
    if (!raw) return {};
    try {
        const value = JSON.parse(raw) as unknown;
        if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('expected a JSON object');
        return value as Partial<T>;
    } catch (error) { throw new Error(`--${name} must be a JSON object: ${error instanceof Error ? error.message : String(error)}`); }
};

export type asset_write =
    | { op: 'register'; input: asset_approval_input; status: memory_asset_status | undefined }
    | { op: 'govern'; asset_id: string; patch: Omit<memory_asset_patch, 'status'>; status: memory_asset_status | undefined };

const bindings_of = (write: asset_write) => write.op === 'register' ? write.input.bindings : write.patch.bindings;

// The one routing rule for CLI asset writes: approving, or binding for direct injection, needs the
// operator, so this opens the operator approval, and refuses, before the command reads anything.
// action names the command in that refusal. Anything else is a plain write and needs no signer.
export const asset_signer = (action: string, write: asset_write): operator_signer | null => {
    const direct = bindings_of(write)?.some((binding) => binding.injection_mode === 'direct') ?? false;
    if (write.status !== 'approved' && !direct) return null;
    if (write.status !== undefined && write.status !== 'approved') throw new Error('a direct binding is approved with the asset; pass --status approved');
    return open_operator(action);
};

export const write_asset = async (
    project: project_memory, project_id: string, write: asset_write, sign: operator_signer | null,
): Promise<{ asset: memory_asset; unchanged: boolean }> => {
    if (sign) {
        return project.approveChange(project_id, write.op === 'register'
            ? { kind: 'asset', op: 'register', input: write.input }
            : { kind: 'asset', op: 'govern', asset_id: write.asset_id, patch: write.patch }, sign);
    }
    if (write.status === 'approved') throw new Error('approving an asset needs the operator approval');
    const status = write.status;
    return {
        asset: write.op === 'register'
            ? await project.registerAsset(project_id, { ...write.input, status })
            : await project.governAsset(project_id, write.asset_id, { ...write.patch, status }),
        unchanged: false,
    };
};

export const binding_flags = (context: cli_context): memory_asset_binding[] => {
    const mode = (flag(context, 'mode') ?? 'reference') as memory_asset_binding['injection_mode'];
    const priority = Number(flag(context, 'priority') ?? 0.5);
    const created_by = flag(context, 'created-by') ?? context.user_id;
    const values: memory_asset_binding[] = [];
    for (const target_id of list_flag(context, 'agents')) values.push({ target_type: 'agent', target_id, injection_mode: mode, priority, required: false, enabled: true, created_by });
    for (const target_id of list_flag(context, 'tasks')) values.push({ target_type: 'task', target_id, injection_mode: mode, priority, required: false, enabled: true, created_by });
    for (const target_id of list_flag(context, 'frameworks')) values.push({ target_type: 'framework', target_id, injection_mode: mode, priority, required: false, enabled: true, created_by });
    return values;
};

export const loadout_flags = (context: cli_context, query: string): memory_asset_loadout_input => ({
    query, user_id: flag(context, 'subject-user') ?? context.user_id, team_ids: list_flag(context, 'teams'), roles: list_flag(context, 'roles'),
    agent_id: flag(context, 'agent'), task_id: flag(context, 'task'), framework: flag(context, 'framework'),
    include_unbound: flag(context, 'include-unbound') === 'true', token_budget: context.token_budget,
    asset_types: list_flag(context, 'types') as memory_asset_input['type'][],
});