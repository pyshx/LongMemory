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
 *  file  : src/cli/commands/skill/reject.ts
 *  usage : archives a proposed skill without approving it
 */



import type { cli_command } from '../../context/cli_context.js';
import { command_flags, positional, require_value, with_project } from '../../context/cli_context.js';
import { open_operator } from '../../context/operator_approval.js';
import { emit } from '../../output/pretty.js';

export const skill_reject_command: cli_command = async (context) => {
    command_flags(context, []);
    const skill_id = require_value(positional(context), 'skill id');
    const sign = open_operator('reject');
    const skill = await with_project(context, async (project) => {
        const proposed = await project.getSkill(context.project_id, skill_id);
        if (!proposed || proposed.status !== 'proposed') throw new Error(`proposed skill ${skill_id} was not found in project ${context.project_id}`);
        return (await project.revokeChange(context.project_id, { kind: 'skill', skill_id }, sign)).skill;
    });
    emit(context, { ok: true, project_id: context.project_id, skill }, () => `Rejected ${skill.name}`);
};
