import { ToolRefused } from '../../agent/hands-host.js';
import { takeSay } from '../../voice/voice.js';
import type { Tool } from '../tool-run.js';

/** The tool say. */
export const sayTool: Tool = async ({ t, state }, a) => {
  if (!t.speech?.wanted) throw new ToolRefused('No voice note goes out with this answer. Just write.');
  const say = takeSay(`[[SAY ${JSON.stringify({ lang: a.lang, text: a.text })}]]`).say;
  if (!say) throw new ToolRefused('Those words cannot be spoken: plain words only, not too long, "hi" in Devanagari or "en" in English, with no link, address or code.');
  state.spoken = say;
  return 'Those words will be spoken to him after your text.';
};
