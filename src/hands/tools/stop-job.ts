import { ToolRefused } from '../../agent/hands-host.js';
import type { Job } from '../../app.js';
import { SOMETHING_ELSE } from '../../choices.js';
import { stopSays, STOP_SAYS_NO_TEXT } from '../../stop-says.js';
import { STOP_JOB_OUTSIDE, alreadySent } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The tool stop_job. */
export const stopJobTool: Tool = async ({ jigri, fwd, ownerText, m, media, state, others, job, shownErrand, ownYes, own }, a) => {
  // Only his own words can end his work: never a forwarded message, never a photo or file with no words of his.
  // A tap on the app's own "Something else" button under some question is not him asking to end work.
  if (fwd || !ownerText || (m.viaTap === true && ownerText.toLowerCase() === SOMETHING_ELSE.toLowerCase())) throw new ToolRefused('Only his own words can stop your work. Nothing was stopped.');
  // Law 4, in spirit: text this very run read (a web page, mail or calendar result), a photo or a file may be what asks
  // to end his work, and the app cannot tell here, so it stops nothing. /stop is his own and always works.
  if (media !== undefined || state.lookedUp) throw new ToolRefused(STOP_JOB_OUTSIDE);
  const n = typeof a.n === 'number' ? a.n : undefined;
  // By the numbers of the list this run was shown. Decided here, not by the model: only runs of the paired owner, and never this run itself.
  const picked = (n === undefined ? others : [others[n - 1]]).filter((j): j is Job => j !== undefined && j !== job);
  const running = (): Job[] => picked.filter((j) => jigri.jobs.has(j) && !j.cancelled && j.flight !== undefined && jigri.gate.isPaired(j.m.channel) && jigri.gate.isOwner(j.m.channel, j.m.senderId));
  // S6-E8: the errand is the last number of the list it was shown, and goes with "all of it" too.
  const errandRuns = (): boolean => shownErrand !== undefined && (n === undefined || n === others.length + 1) && jigri.errand === shownErrand && !shownErrand.e.over;
  // 26 Dec 2026, as for a cancelled reminder (25 Dec): an earlier answer written from the web that is still in the chat (his
  // morning brief is one, for about 20 messages) is no reason to refuse a "stop that" he types now. The check reads his own
  // typed lines alone and goes by the last one; only its plain yes ends the work. Asked only while there is work to end.
  if (state.outside && (running().length > 0 || errandRuns())) {
    const works = [...running().map((j) => j.what), ...(errandRuns() ? [shownErrand!.outside ? 'the errand on a website' : `the errand ${JSON.stringify(shownErrand!.e.what)}`] : [])];
    if (!(await ownYes(`stop, cancel or replace this work of yours that is still going on: ${works.join('; and ')}. (He sees that work going on, so "stop that", "not needed" or "do X instead" can mean it. A last message that is about something else does not ask for it.)`, true))) {
      jigri.store.audit('approval', 'hands: a stop was not found in his own words; nothing stopped');
      throw new ToolRefused(STOP_JOB_OUTSIDE);
    }
  }
  // Looked at after the check, which takes a few seconds: work that finished meanwhile is not called stopped.
  const mine = running();
  const errandToo = shownErrand !== undefined && errandRuns();
  if (mine.length === 0 && !errandToo) throw new ToolRefused(others.length === 0 && !shownErrand ? 'Nothing else is running now, so there is nothing to stop.' : 'That work is no longer running: it has finished or was stopped already. Nothing was stopped.');
  const told: string[] = [];
  if (errandToo) {
    shownErrand.status?.settle();
    void shownErrand.e.stop('you asked me to stop it', { fast: true });
    told.push(shownErrand.outside ? 'Stopped: the errand.' : `Stopped: the errand "${shownErrand.e.what}".`);
  }
  for (const j of mine) {
    jigri.endJob(j);
    // The app says it in its own line under the reply, so work of his is never stopped unseen.
    told.push(jigri.feel.poke && j.sent.length > 0 ? alreadySent(j.sent) : (stopSays(j.turn.m) ?? STOP_SAYS_NO_TEXT), ...j.done.splice(0));
  }
  own.lines.push(...told);
  jigri.store.audit('stop', `hands: ${mine.length} run(s)${errandToo ? ' and the errand' : ''} stopped on his ask`);
  if (jigri.feel.poke && mine.length === 1 && !errandToo && mine[0]!.sent.length > 0)
    return `He had asked for: ${mine[0]!.what}. Already out in the chat, too late to stop: ${mine[0]!.sent.join(', ')}. Nothing more comes from that work. Say what is true in one short line of your own: when what he wants stopped is what had gone out, that it was too late ("too late, it had just gone out"); when it is a part that had not, that this part is stopped. If he wants something else instead, do it now.`;
  if (jigri.feel.poke && mine.length + (errandToo ? 1 : 0) === 1)
    return `Stopped, it sends nothing more: ${told.join(' | ')} Say so in one short line of your own ("ok, dropped it"), one bubble, in words that say it is stopped, nothing else about it. What that work had already sent stays in the chat. If he wants something else instead, do it now and say in a few words that the first one is dropped.`;
  return `Stopped. The app shows him this under your reply, so do not repeat it: ${told.join(' | ')}. What that work had already sent stays in the chat. If he wants something else instead, do it now.`;
};
