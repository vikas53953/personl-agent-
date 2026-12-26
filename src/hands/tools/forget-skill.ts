import { ToolRefused } from '../../agent/hands-host.js';
import { findSkill, dropSkill } from '../../skills.js';
import { s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The tool forget_skill. */
export const forgetSkillTool: Tool = async ({ jigri, ownAsks, state }, a) => {
  if (!jigri.skillsOn) throw new ToolRefused('Skills are switched off.');
  const hit = findSkill(jigri.store, s(a.name, 60));
  if (!hit) throw new ToolRefused('There is no skill by that name. Nothing was changed.');
  // The name is one the app holds, so outside text in view does not stop him: his own lines alone are asked.
  await ownAsks(`drop what he taught you under the name ${JSON.stringify(hit.name)}, so you stop doing it that way.`, '/skills forget and its number from /skills', true);
  dropSkill(jigri.store, hit.name);
  state.acted = true;
  jigri.store.audit('skill', 'forgot 1');
  return `Dropped: the skill "${hit.name}". Tell him in a few words.`;
};
