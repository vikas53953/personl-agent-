import { clean } from '../../agent/directives.js';
import { ToolRefused } from '../../agent/hands-host.js';
import { errText } from '../../errors.js';
import { sentRow, sentSays } from '../../job-notes.js';
import { plainName } from '../../media.js';
import { unlinked, pdfFits, PdfTooBig, PDF_MAX, PdfNotA4, PdfCut, BlankPdf } from '../../pdf.js';
import { NoBrowser, BrowserSlow, pageText } from '../../picture.js';
import { s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** LB6 (choice 23): how much of a PDF's own text is kept in the chat line later runs read. */
const PDF_TEXT_MAX = 12_000;

/** The tool send_pdf. */
export const sendPdfTool: Tool = async ({ jigri, heldBack, m, job, stopped, handOver, state, t, history, stillTyping }, a) => {
  // S5-L1: a page printed to an A4 PDF by the browser that draws the pictures, under the same lock, and sent as a file is.
  const html = typeof a.html === 'string' ? a.html : '';
  // The name is cleaned as a file's name is, and it always ends in .pdf.
  const stem = s(a.name, 80).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').replace(/\.pdf$/i, '').slice(0, 76).replace(/[. ]+$/, '');
  // A name with no letter or digit in it (dots, dashes, what the cleaning left) names nothing.
  if (!html.trim() || !/[\p{L}\p{N}]/u.test(stem)) throw new ToolRefused('A PDF needs a name and its page.');
  heldBack('file', stem);
  if (!jigri.channel.sendFile || m.channel !== 'telegram') throw new ToolRefused('This chat app cannot take a file from here. Tell him so once.');
  if (!jigri.pdf) throw new ToolRefused('No browser was found on the PC to make a PDF with. Tell him: Edge or Chrome is needed, or AGENT_BROWSER in .env must point to one.');
  const fileName = `${stem}.pdf`;
  const ctl = new AbortController();
  const onStop = () => ctl.abort();
  const flight = job.flight;
  flight?.signal.addEventListener('abort', onStop, { once: true });
  let pdf: Uint8Array;
  try {
    const began = Date.now();
    // LA1 (choice 22): whatever printed it, what goes out holds no live link.
    pdf = unlinked(await jigri.pdf(html, stem, ctl.signal));
    const pages = pdfFits(pdf);
    // How long the print took and how big it came out, for finding slow steps. Numbers only.
    jigri.store.audit('job', `pdf printed in ${Date.now() - began} ms: ${pages} page(s), ${pdf.length} bytes, from a page of ${html.length} chars`);
  } catch (e) {
    // Ended by /stop or with its run: that is not a failure of the page or the PC.
    if (stopped() || ctl.signal.aborted) throw new ToolRefused('He stopped this. Do nothing more.');
    if (e instanceof NoBrowser) throw new ToolRefused('No browser was found on the PC to make a PDF with. Tell him: Edge or Chrome is needed, or AGENT_BROWSER in .env must point to one.');
    if (e instanceof PdfTooBig) {
      jigri.store.audit('error', `pdf: refused as over the limit (${e.why}: ${e.pages} pages, ${e.bytes} bytes)`);
      // LB5: a page cannot hold enough images to reach the limit; what does is effects the browser prints as bitmaps.
      throw new ToolRefused(`The PDF was not sent: it came out bigger than ${PDF_MAX.bytes / (1024 * 1024)} MB, the most that can be sent. Make it shorter or lighter (no shadows, filters, blurs or big gradients: they print as heavy bitmaps; fewer or smaller images), or split it into parts and send each as its own PDF.`);
    }
    if (e instanceof PdfNotA4) {
      jigri.store.audit('error', 'pdf: refused as not A4');
      throw new ToolRefused('The PDF was not sent: its sheets are not A4. Only A4 goes out, upright or on its side. Take the size out of your @page rule, or use @page{size:A4 landscape} for a wide page; a long page then simply runs over several sheets.');
    }
    if (e instanceof PdfCut) {
      jigri.store.audit('error', 'pdf: refused as wider than the sheet');
      throw new ToolRefused('The PDF was not sent: the page is laid out wider than the A4 sheet, so its right side would be cut off. A sheet is narrower than a picture: write it for about 690 px of content width and let text and tables wrap (no fixed widths, no nowrap), or use @page{size:A4 landscape} for a wide table (about 1010 px).');
    }
    if (e instanceof BlankPdf) {
      jigri.store.audit('error', 'pdf: refused as empty (nothing on its pages)');
      throw new ToolRefused('The PDF came out empty: nothing on the page shows in print (it starts hidden, or shows only on a screen or on hover). Write it again with everything visible without animation, or tell him plainly.');
    }
    if (e instanceof BrowserSlow) {
      jigri.store.audit('error', 'pdf: the browser did not finish in time');
      throw new ToolRefused('The PC was too busy to make the PDF this time. Send the very same page once more, unchanged; if it fails again, make it shorter or tell him plainly.');
    }
    jigri.store.audit('error', `pdf: ${errText(e)}`);
    throw new ToolRefused('The PDF could not be made this time. You may try once more with a simpler page; otherwise tell him plainly.');
  } finally {
    flight?.signal.removeEventListener('abort', onStop);
  }
  // A run that failed or was stopped while this was being printed has been given up on: its PDF is not sent.
  if (stopped() || ctl.signal.aborted) throw new ToolRefused('He stopped this. Do nothing more.');
  const caption = clean(s(a.caption, 600)).replace(/https?:\/\/\S+/gi, '').trim();
  await handOver(flight, plainName(fileName), ['file', fileName.replace(/[^\w.\- ]/g, '_')], () => jigri.channel.sendFile!(m.senderId, fileName, pdf, caption || undefined, m.channel, jigri.quoteThing(m)));
  state.delivered++;
  t.answered = true;
  jigri.store.audit('send', `${m.channel} pdf ${pdf.length} bytes`);
  // LB6 (choice 23): the words of the page stay in the line later runs read, so a question about the PDF can be answered
  // from what it says. He is never shown them. S5-L3 (law 4): the line is kept marked, as any answer from outside text is,
  // whenever text he did not write was in view of this run at all (read by it, or still in the chat it was given): what
  // the page says may come from there, and marked it can never act later. Nothing else follows from the PDF.
  const says = clean(pageText(html, PDF_TEXT_MAX, ' / ')).replace(/\s*\n\s*/g, ' ');
  const marked = state.fromUntrusted || state.outside || history.some((h) => h.tainted);
  jigri.store.addMessage(m.channel, { role: 'assistant', text: sentRow('file', plainName(fileName), job.what, job.startedAt, jigri.now(), jigri.tz, says), ...(marked ? { tainted: true } : {}) }, jigri.now());
  stillTyping();
  return sentSays('file', job.startedAt, jigri.now());
};
