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
import { emit } from '../../output/pretty.js';

// JSON quoting shows control characters as escapes, so stored text cannot repaint the terminal
// and hide what the operator is approving.
const review = (skill: project_skill): string => [
    `Proposed skill ${JSON.stringify(skill.name)} v${skill.version} (${skill.skill_id})`,
    `Description: ${JSON.stringify(skill.description)}`,
    `Triggers: ${skill.triggers.map((trigger) => JSON.stringify(trigger)).join(', ')}`,
    'Instructions:', ...skill.instructions.map((line, index) => `  ${index + 1}. ${JSON.stringify(line)}`),
    ...skill.validation.length ? ['Validation:', ...skill.validation.map((line, index) => `  ${index + 1}. ${JSON.stringify(line)}`)] : [],
    `Agents: ${skill.agent_ids.length ? skill.agent_ids.join(', ') : 'all'}`,
].join('\n');

export const skill_approve_command: cli_command = async (context) => {
    command_flags(context, []);
    const skill_id = require_value(positional(context), 'skill id');
    // Agents run the CLI without a terminal, so this check is what keeps approval with a person.
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('approve needs an interactive terminal');
    const skill = await with_project(context, (project) => project.getSkill(context.project_id, skill_id));
    if (!skill || skill.status !== 'proposed') throw new Error(`proposed skill ${skill_id} was not found in project ${context.project_id}`);
    process.stdout.write(`${review(skill)}\n\n`);
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const typed = await prompt.question(`Type ${skill_id} to approve: `).finally(() => prompt.close());
    if (typed.trim() !== skill_id) throw new Error('approval cancelled: the typed id did not match');
    const approved = await with_project(context, (project) => project.approveSkill(context.project_id, skill_id, skill.version));
    emit(context, { ok: true, project_id: context.project_id, skill: approved }, () => `Approved ${approved.name} v${approved.version}`);
};
