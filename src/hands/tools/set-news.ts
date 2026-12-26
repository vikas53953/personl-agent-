import { ToolRefused } from '../../agent/hands-host.js';
import { newsTopics, setNewsTopics } from '../../poll.js';
import { readNews } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The same for the news he follows (law 4): the list is written from his own lines and the list he has now, never from what a run passed in. */
const NEWS_CHECK = (now: string[]): string =>
  `This is a check by the app, not a chat turn. Your earlier answers are hidden in this view; only the owner's own lines are shown. Write no directive line. The news topics he follows in his morning brief now: ${now.length ? now.join(', ') : '(none)'}. If his LAST message asks to follow, add, drop or replace news topics, answer with exactly one line and nothing else: NEWS followed by the whole list as it should be now as a JSON array of short topics in plain words, for example NEWS ["bitcoin","Nifty"] (NEWS [] for no news). When his last message asks for no such change, answer with the one word NO.`;

/** The tool set_news. */
export const setNewsTool: Tool = async ({ jigri, fwd, ownerText, checkable, state, m, epoch, hisLines, job, stopped }) => {
  if (fwd || !ownerText || !checkable) throw new ToolRefused('Nothing was changed: this message holds no words of his own. If he wants this he can ask in a plain message.');
  state.wanted = true;
  // Law 4: the list is written from his own typed lines and the list he has now. What this run passed in is not used.
  const r = await jigri.ask(m, epoch, NEWS_CHECK(newsTopics(jigri.store)), false, undefined, hisLines, true, job.check.signal).catch(() => undefined);
  if (stopped()) throw new ToolRefused('He stopped this. Do nothing more.');
  if (r && epoch === jigri.epoch) jigri.store.audit('model', `${r.model} in=${r.inputTokens} out=${r.outputTokens}`);
  const topics = r ? readNews(r.text) : undefined;
  if (!topics) {
    jigri.store.audit('approval', 'hands: a change to his news topics was not found in his own words; nothing changed');
    throw new ToolRefused('Nothing was changed: the app did not find him asking to change the news he follows in his own words, or a topic was not plain words. If he did ask, ask him to name the topics once more in a plain message. If he did not, say nothing about it.');
  }
  setNewsTopics(jigri.store, topics);
  state.acted = true;
  jigri.store.audit('job', 'hands: news topics changed on his ask');
  return `Done: ${topics.length ? `his morning brief now carries news on ${topics.join(', ')}` : 'his morning brief carries no news now'}. Tell him in a few words of your own.`;
};
