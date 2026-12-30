import { clean } from '../../agent/directives.js';
import { ToolRefused } from '../../agent/hands-host.js';
import { unevenRow } from '../../csv-look.js';
import { sentRow, sentSays } from '../../job-notes.js';
import { plainName } from '../../media.js';
import { s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The tool send_file. */
export const sendFileTool: Tool = async ({ jigri, heldBack, state, m, handOver, job, t, stillTyping }, a) => {
  const content = typeof a.content === 'string' ? a.content : '';
  // Any ending he may want (his choice, 15 Dec). The name is still only a name: no folder, nothing a file system refuses.
  const fileName = s(a.name, 80).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
  if (!content || !fileName) throw new ToolRefused('A file needs a name and its content.');
  if (content.length > 1_000_000) throw new ToolRefused('That file is too long to send. Make it shorter.');
  heldBack('file', fileName);
  // A csv whose rows do not line up opens broken in Excel. He once got such a file and a "fixed version" 6 s later (real Telegram, 26 Dec 2026).
  // Said once in a run: a file that is meant to be uneven goes out the second time.
  const uneven = /\.csv$/i.test(fileName) && !state.unevenTold ? unevenRow(content) : undefined;
  if (uneven) {
    state.unevenTold = true;
    throw new ToolRefused(`Not sent: row ${uneven.row} of this csv has ${uneven.cells} cells and its first row has ${uneven.head}, so its columns do not line up. A cell that holds a comma needs double quotes around it. Correct it and send it; he has not seen this one, so say nothing about it.`);
  }
  if (!jigri.channel.sendFile || m.channel !== 'telegram') throw new ToolRefused('This chat app cannot take a file from here. Tell him so once.');
  const caption = clean(s(a.caption, 600)).replace(/https?:\/\/\S+/gi, '').trim();
  await handOver(job.flight, plainName(fileName), ['file', fileName.replace(/[^\w.\- ]/g, '_')], () => jigri.channel.sendFile!(m.senderId, fileName, new TextEncoder().encode(content), caption || undefined, m.channel, jigri.quoteThing(m)));
  state.delivered++;
  t.answered = true;
  jigri.store.audit('send', `${m.channel} file ${content.length} chars`);
  jigri.store.addMessage(m.channel, { role: 'assistant', text: sentRow('file', plainName(fileName), job.what, job.startedAt, jigri.now(), jigri.tz), ...(state.fromUntrusted ? { tainted: true } : {}) }, jigri.now());
  stillTyping();
  return sentSays('file', job.startedAt, jigri.now());
};
