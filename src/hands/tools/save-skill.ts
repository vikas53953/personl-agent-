import { ToolRefused } from '../../agent/hands-host.js';
import { checkSkill, saveSkill } from '../../skills.js';
import type { Tool } from '../tool-run.js';

/** The tool save_skill. */
export const saveSkillTool: Tool = async ({ jigri, m, wordless, checkable, state, history, ownSkill, ownAsks }, a) => {
  if (!jigri.skillsOn) throw new ToolRefused('Skills are switched off.');
  const noWords = m.viaTap === true ? 'his message is a tap, not words he typed' : wordless();
  if (noWords || !checkable) throw new ToolRefused(`Nothing was kept: ${noWords ?? 'his message has no words of his own'}. If he himself wants this kept, he can say it in a plain message of his own. If he did not ask, say nothing about it.`);
  const inView = state.outside || history.some((h) => h.tainted);
  // With text he did not write in view, this run may have its steps from that text. So they are not used: the
  // text-only brain, which sees his own typed lines and nothing else, writes the skill from those, or says no.
  const checked = checkSkill(inView ? await ownSkill() : { name: a.name, when: a.when, steps: a.steps }, jigri.now());
  if (!checked.ok) throw new ToolRefused(`Nothing was kept: ${checked.why}`);
  const sk = checked.skill;
  // The same check as for a reminder: his own typed lines alone must ask for exactly this.
  if (!inView) await ownAsks(`keep this as his way of doing something from now on, named ${JSON.stringify(sk.name)}${sk.when ? `, for when ${JSON.stringify(sk.when)}` : ''}: ${JSON.stringify(sk.steps)}.`, 'the same words again in a plain message of his own');
  const saved = saveSkill(jigri.store, sk);
  if (!saved.ok) throw new ToolRefused(`Nothing was kept: ${saved.why}`);
  state.acted = true;
  jigri.store.audit('skill', saved.changed ? 'changed 1' : 'saved 1');
  return `${saved.changed ? 'Changed' : 'Kept'}: the skill "${sk.name}". Tell him in a few words of your own that you have it${saved.changed ? ' the new way' : ''}; do not read the steps back unless he asks.`;
};
