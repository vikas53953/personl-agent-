import { ToolRefused } from '../../agent/hands-host.js';
import { TEXT } from '../../app-text.js';
import type { Tool } from '../tool-run.js';

/** The tools propose_mail and propose_event. */
export const proposeTool: Tool = async ({ jigri, state }, a, name) => {
  if (!jigri.google?.connected() && jigri.apps) throw new ToolRefused(`Not this way. Call use_app with ${name === 'propose_mail' ? 'Gmail' : 'Google Calendar'} and the task in plain words, with every detail; he gets a card to approve. Do not tell him to send /connect google.`);
  if (state.write) throw new ToolRefused(TEXT.oneAtATime);
  const json = name === 'propose_mail' ? { to: a.to, subject: a.subject, body: a.body } : { title: a.title, start: a.start, ...(a.end !== undefined ? { end: a.end } : {}), ...(a.where !== undefined ? { where: a.where } : {}) };
  const w = jigri.prepareWrite(`[[${name === 'propose_mail' ? 'SEND_MAIL' : 'ADD_EVENT'} ${JSON.stringify(json)}]]`);
  if (!w.write) throw new ToolRefused(w.lines.join(' ') || TEXT.writeRejected);
  state.write = w.write;
  return 'The app shows him a card with Approve and Cancel under your reply. Nothing is sent or added until he taps Approve, so say that it waits for his tap.';
};
