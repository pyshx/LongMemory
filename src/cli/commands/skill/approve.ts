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



import { createInterface } from 'node:readline/promises';
import type { project_skill } from '../../../core/project/project_skills.js';
import type { cli_command } from '../../context/cli_context.js';
import { command_flags, positional, require_value, with_project } from '../../context/cli_context.js';
import { at_operator_terminal, terminal_safe } from '../../context/operator_terminal.js';
import { emit } from '../../output/pretty.js';

const review = (skill: project_skill): string => [
    `Proposed skill ${terminal_safe(skill.name)} v${skill.version} (${terminal_safe(skill.skill_id)})`,
    `Description: ${terminal_safe(skill.description)}`,
    `Triggers: ${skill.triggers.map((trigger) => terminal_safe(trigger)).join(', ')}`,
    'Instructions:', ...skill.instructions.map((line, index) => `  ${index + 1}. ${terminal_safe(line)}`),
    ...skill.validation.length ? ['Validation:', ...skill.validation.map((line, index) => `  ${index + 1}. ${terminal_safe(line)}`)] : [],
    `Agents: ${skill.agent_ids.length ? skill.agent_ids.join(', ') : 'all'}`,
].join('\n');

export const skill_approve_command: cli_command = async (context) => {
    command_flags(context, []);
    const skill_id = require_value(positional(context), 'skill id');
    if (!at_operator_terminal()) throw new Error('approve needs an interactive terminal');
    const skill = await with_project(context, (project) => project.getSkill(context.project_id, skill_id));
    if (!skill || skill.status !== 'proposed') throw new Error(`proposed skill ${skill_id} was not found in project ${context.project_id}`);
    process.stdout.write(`${review(skill)}\n\n`);
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const typed = await new Promise<string>((resolve, reject) => {
        prompt.once('close', () => reject(new Error('approval cancelled: input closed')));
        prompt.question(`Type ${skill_id} to approve: `).then(resolve, reject);
    }).finally(() => prompt.close());
    if (typed.trim() !== skill_id) throw new Error('approval cancelled: the typed id did not match');
    const approved = await with_project(context, (project) => project.approveSkill(context.project_id, skill_id, skill.version));
    emit(context, { ok: true, project_id: context.project_id, skill: approved }, () => `Approved ${approved.name} v${approved.version}`);
};
