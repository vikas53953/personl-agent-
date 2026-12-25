// Skills: a way of doing something that he taught Jigri once, in his own words (docs/skills/goal-and-done.md).
// A skill is a name, when it applies and the steps. It is words only: it gives the brain no tool and no right it
// does not have without it. Kept in the store under one key, so a restart keeps them.
import type { Store } from './store.js';

export interface Skill {
  name: string;
  when: string;
  steps: string;
  /** ISO time it was taught or last changed. */
  at: string;
}

export const SKILLS_MAX = 30;
export const SKILL_STEPS_MAX = 1200;
const NAME_MAX = 40;
const WHEN_MAX = 200;
const KEY = 'skills';

/** Plain text for storing: no tags, no control or direction marks, spaces tidied. */
const plain = (x: unknown, max: number): string =>
  (typeof x === 'string' ? x : '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[<>]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, max);

/** How a name is compared: "Stand-up", "standup" and "stand up" are one skill. */
export const skillKey = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

export function readSkills(store: Store): Skill[] {
  try {
    const raw = JSON.parse(store.getKv(KEY) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((s): s is Skill => !!s && typeof s === 'object' && typeof (s as Skill).name === 'string' && typeof (s as Skill).steps === 'string')
      .map((s) => ({ name: plain(s.name, NAME_MAX), when: plain(s.when, WHEN_MAX), steps: plain(s.steps, SKILL_STEPS_MAX), at: typeof s.at === 'string' ? s.at : '' }))
      .filter((s) => skillKey(s.name) && s.steps)
      .slice(0, SKILLS_MAX);
  } catch {
    return [];
  }
}

const write = (store: Store, list: Skill[]): void => store.setKv(KEY, JSON.stringify(list));

export type Saved = { ok: true; skill: Skill; changed: boolean } | { ok: false; why: string };

/** Checks one skill as the brain gave it. Nothing is stored here. */
export function checkSkill(raw: { name?: unknown; when?: unknown; steps?: unknown }, now: Date): Saved {
  const name = plain(raw.name, NAME_MAX);
  const when = plain(raw.when, WHEN_MAX);
  const steps = plain(raw.steps, SKILL_STEPS_MAX + 1);
  if (!skillKey(name)) return { ok: false, why: 'A skill needs a short name, the word or words he will say for it.' };
  if (!steps) return { ok: false, why: 'A skill needs its steps: what he wants done, in plain words.' };
  if (steps.length > SKILL_STEPS_MAX) return { ok: false, why: `The steps are too long to keep (over ${SKILL_STEPS_MAX} characters). Make them shorter.` };
  return { ok: true, changed: false, skill: { name, when, steps, at: now.toISOString() } };
}

/** The skill the own-words check wrote as one line of JSON. Undefined for NO and for anything it cannot be read from. */
export function skillSaid(text: string): { name?: unknown; when?: unknown; steps?: unknown } | undefined {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json || /^\W*no\b/i.test(text)) return undefined;
  try {
    const o = JSON.parse(json) as { name?: unknown; when?: unknown; steps?: unknown };
    return typeof o.name === 'string' && typeof o.steps === 'string' ? o : undefined;
  } catch {
    return undefined;
  }
}

/** Stores a checked skill. One with the same name is replaced, so teaching it again changes it. */
export function saveSkill(store: Store, skill: Skill): Saved {
  const list = readSkills(store);
  const at = list.findIndex((s) => skillKey(s.name) === skillKey(skill.name));
  if (at < 0 && list.length >= SKILLS_MAX) return { ok: false, why: `He has ${SKILLS_MAX} skills already, the most that are kept. One has to go first.` };
  if (at >= 0) list[at] = skill;
  else list.push(skill);
  write(store, list);
  return { ok: true, skill, changed: at >= 0 };
}

export function findSkill(store: Store, name: string): Skill | undefined {
  const key = skillKey(name);
  return key ? readSkills(store).find((s) => skillKey(s.name) === key) : undefined;
}

export function dropSkill(store: Store, name: string): Skill | undefined {
  const list = readSkills(store);
  const hit = findSkill(store, name);
  if (!hit) return undefined;
  write(store, list.filter((s) => skillKey(s.name) !== skillKey(hit.name)));
  return hit;
}

/** The lines in <context>: names and when they apply, never the steps (those come from use_skill, when one is used). */
export function skillsNote(list: readonly Skill[]): string {
  if (list.length === 0) return 'Skills he taught you: none yet. When he tells you how he wants something done from now on, keep it with save_skill.';
  return [
    'Skills he taught you (his own way of doing these). When his message asks for one, by its name or plainly meaning it, call use_skill first and do it that way. Do not bring them up otherwise.',
    ...list.map((s, i) => `${i + 1}. ${s.name}${s.when ? `: ${s.when}` : ''}`),
  ].join('\n');
}

/** What he sees for /skills. */
export function skillsList(list: readonly Skill[]): string {
  if (list.length === 0) return 'You have not taught me anything yet. Tell me once how you want something done, and I will do it that way from then on.';
  return ['What you taught me:', ...list.map((s, i) => `${i + 1}. ${s.name}: ${s.steps}`), 'To drop one: /skills forget and its number, or just tell me.'].join('\n');
}
