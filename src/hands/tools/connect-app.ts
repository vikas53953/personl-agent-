import { ToolRefused } from '../../agent/hands-host.js';
import { APPS_PAGE, s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** Does his own message ask to connect this app by name? "connect my slack", "slack jod do". */
function asksToConnect(words: string, label: string): boolean {
  const plain = (t: string): string => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return /\b(?:connect|link|add|hook up|set up|sign (?:me )?in|log (?:me )?in|jod\w*)\b/i.test(words) && !/\b(?:don['\u2019]?t|do not|never|mat)\b/i.test(words) && ` ${plain(words)} `.includes(` ${plain(label)} `);
}

/** The tool connect_app. */
export const connectAppTool: Tool = async ({ jigri, fwd, media, state, ownerText, m, stillTyping }, a) => {
  if (!jigri.apps) throw new ToolRefused('Connected apps are switched off.');
  // Only his own words can start a connection: never a forwarded message, a photo or a file, or text read just before.
  const label = s(a.app, 40).replace(/[^\p{L}\p{N} .&+-]/gu, '').trim();
  if (fwd || media !== undefined) throw new ToolRefused('Not beside a forwarded message, a photo or a file. Tell him he can ask again in a plain message.');
  if (!label) throw new ToolRefused('Which app? Give its name.');
  // With web, mail or calendar text in the chat his last message itself must ask for it and name the app (real Telegram, 26 Dec:
  // "connect my slack" was refused twice after a news answer). The button only opens his own connectors page; he signs in himself.
  if (state.outside && !asksToConnect(ownerText, label)) throw new ToolRefused(`Not now: his last message does not itself ask to connect ${label}, and text he did not write is in this chat. If he wants it, tell him to write "connect ${label}". If he did not ask, say nothing about it.`);
  if (m.channel !== 'telegram') throw new ToolRefused(`The button cannot be shown in this chat app. Tell him to open ${APPS_PAGE} and connect ${label} there.`);
  // From here on the run is not started again: a second start while this is on its way would send a second button (30 Dec 2026).
  state.wanted = true;
  await jigri.channel.send({ channel: m.channel, to: m.senderId, text: `Connect ${label}`, buttons: [{ label: 'Open my connectors', data: 'x', url: APPS_PAGE }] });
  state.delivered++;
  jigri.store.audit('app', 'connect button sent');
  jigri.store.addMessage(m.channel, { role: 'assistant', text: `(sent him the button to connect ${label})` }, jigri.now());
  stillTyping();
  return `The app sent him a button that opens the connectors page of his Claude account. Tell him in a few words of your own: tap it, find ${label}, tap Connect and sign in, then tell you it is done. You cannot sign in for him. When he says it is done, call my_apps.`;
};
