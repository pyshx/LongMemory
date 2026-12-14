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
 *  file  : src/cli/commands/skill/approve.ts
 *  usage : approves a proposed skill after the operator types its id at a terminal
 */



import type { cli_command } from '../../context/cli_context.js';
import { command_flags, positional, require_value, with_project } from '../../context/cli_context.js';
import { days_flag, open_operator } from '../../context/operator_approval.js';
import { emit } from '../../output/pretty.js';

export const skill_approve_command: cli_command = async (context) => {
    command_flags(context, ['days']);
    const skill_id = require_value(positional(context), 'skill id');
    const days = days_flag(context);
    const sign = open_operator('approve');
    const { skill, unchanged } = await with_project(context, (project) => project.approveChange(context.project_id, { kind: 'skill', op: 'approve', skill_id }, sign, { days }));
    emit(context, { ok: true, project_id: context.project_id, unchanged, skill }, () => `${unchanged ? 'Already approved' : 'Approved'} ${skill.name} v${skill.version}`);
};
