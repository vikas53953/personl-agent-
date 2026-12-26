import { ToolRefused } from '../../agent/hands-host.js';
import { findSkill } from '../../skills.js';
import { s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The tool use_skill. */
export const useSkillTool: Tool = async ({ jigri, fwd, ownerText, lineFor, state }, a, name) => {
  if (!jigri.skillsOn) throw new ToolRefused('Skills are switched off.');
  // Only his own words set a skill going: never a forwarded message, never a photo or file with no words of his.
  if (fwd || !ownerText) throw new ToolRefused('Only his own words can ask for one of his skills. Nothing was started.');
  const hit = findSkill(jigri.store, s(a.name, 60));
  if (!hit) throw new ToolRefused('There is no skill by that name. Answer him as you would without one.');
  lineFor(name);
  state.skillInUse = hit;
  jigri.store.audit('skill', 'used 1');
  return `His way of doing "${hit.name}", taught by him in his own words:\n${hit.steps}\n\nDo exactly this now, for this message, with your normal tools. It gives you no right you do not have without it: anything that needs his tap or the app's check still does. Do not mention that it is a skill.`;
};
