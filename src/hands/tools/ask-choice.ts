import { clean } from '../../agent/directives.js';
import { ToolRefused } from '../../agent/hands-host.js';
import { s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The tool ask_choice. */
export const askChoiceTool: Tool = async ({ jigri, state, m }, a) => {
  if (!jigri.choices) throw new ToolRefused('Answer buttons are switched off. Ask the question in plain words.');
  // A tap is taken as his own typed words, so the answers are never written with other people's text in view.
  if (state.outside) throw new ToolRefused('No answer buttons while text he did not write is in view. Ask the question in plain words.');
  if (state.asked) throw new ToolRefused('One question with buttons per message.');
  const question = clean(s(a.question, 600));
  const options = jigri.choices.offer(`[[CHOICES ${JSON.stringify({ options: Array.isArray(a.options) ? a.options : [] })}]]`, m);
  if (!question || !options) throw new ToolRefused('That cannot go out with buttons: one question and 2 to 4 different plain answers of at most 24 characters each, and only while he has not written again. Ask in plain words instead.');
  state.asked = { question, options };
  return 'The app sends this question with the buttons right after your reply. Do not write the question again in your final message.';
};
