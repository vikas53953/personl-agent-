import { clean } from '../../agent/directives.js';
import { ToolRefused } from '../../agent/hands-host.js';
import { errText } from '../../errors.js';
import { sentRow, sentSays } from '../../job-notes.js';
import { NoBrowser, BlankPicture } from '../../picture.js';
import { s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The tool send_picture. */
export const sendPictureTool: Tool = async ({ jigri, m, heldBack, job, stopped, handOver, state, t, stillTyping }, a) => {
  const html = typeof a.html === 'string' ? a.html : '';
  if (!html.trim()) throw new ToolRefused('No page given to draw.');
  if (!jigri.channel.sendPhoto || m.channel !== 'telegram') throw new ToolRefused('This chat app cannot take a picture from here. Tell him so once.');
  if (!jigri.picture) throw new ToolRefused('No browser was found on the PC to draw with. Tell him: Edge or Chrome is needed, or AGENT_BROWSER in .env must point to one.');
  heldBack('picture', s(a.caption, 600));
  const ctl = new AbortController();
  const onStop = () => ctl.abort();
  const flight = job.flight;
  flight?.signal.addEventListener('abort', onStop, { once: true });
  let png: Uint8Array;
  try {
    const began = Date.now();
    png = await jigri.picture(html, typeof a.width === 'number' ? a.width : undefined, typeof a.height === 'number' ? a.height : undefined, ctl.signal);
    // How long the drawing took and how big the page was, for finding slow steps. Numbers only.
    jigri.store.audit('job', `picture drawn in ${Date.now() - began} ms from a page of ${html.length} chars`);
  } catch (e) {
    // Stopped by him or with its run: that is not a failure of the page or the PC.
    if (stopped() || ctl.signal.aborted) throw new ToolRefused('He stopped this. Do nothing more.');
    if (e instanceof NoBrowser) throw new ToolRefused('No browser was found on the PC to draw with. Tell him: Edge or Chrome is needed, or AGENT_BROWSER in .env must point to one.');
    if (e instanceof BlankPicture && e.unpainted) {
      jigri.store.audit('error', 'picture: the browser had not drawn the page after every try');
      throw new ToolRefused('The PC was too busy to draw the picture this time; the page itself is fine. Send the very same page once more, unchanged.');
    }
    if (e instanceof BlankPicture) jigri.store.audit('error', 'picture: refused as empty (one flat colour)');
    if (e instanceof BlankPicture) throw new ToolRefused('The picture came out empty: nothing on the page shows in a still frame (it starts hidden, off screen, or only shows on hover). Draw it again with everything visible without animation, or tell him plainly.');
    jigri.store.audit('error', `picture: ${errText(e)}`);
    throw new ToolRefused('The picture could not be drawn this time. You may try once more with a simpler page; otherwise tell him plainly.');
  } finally {
    flight?.signal.removeEventListener('abort', onStop);
  }
  // A run that failed while this was being drawn has been given up on: its picture is not sent, the next try draws its own.
  if (stopped() || ctl.signal.aborted) throw new ToolRefused('He stopped this. Do nothing more.');
  // A caption is a short line of the model's own; a link in it is never needed and is taken out.
  const caption = clean(s(a.caption, 600)).replace(/https?:\/\/\S+/gi, '').trim();
  // Every status line now sits above the picture: the channel notes that itself, as for every message out.
  try {
    await handOver(flight, 'the picture', ['picture', caption], () => jigri.channel.sendPhoto!(m.senderId, png, caption || undefined, m.channel, jigri.quoteThing(m)));
  } catch (e) {
    if (e instanceof ToolRefused) throw e;
    // The picture was drawn and the chat app did not take it: said in the log, so a lost picture is never silent.
    jigri.store.audit('error', `picture: drawn (${png.length} bytes) but not sent: ${e instanceof Error && /^telegram \w+ failed$/.test(e.message) ? 'no connection to the chat app' : errText(e)}`);
    throw e;
  }
  state.delivered++;
  t.answered = true;
  jigri.store.audit('send', `${m.channel} picture ${png.length} bytes`);
  jigri.store.addMessage(m.channel, { role: 'assistant', text: sentRow('picture', caption, job.what, job.startedAt, jigri.now(), jigri.tz), ...(state.fromUntrusted ? { tainted: true } : {}) }, jigri.now());
  stillTyping();
  return sentSays('picture', job.startedAt, jigri.now());
};
