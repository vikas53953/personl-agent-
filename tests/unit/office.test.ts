import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { OFFICE_TEXT_MAX, officeText, readOffice } from '../../src/office.js';
import { MEDIA_TEXT, declaredKind, load, mediaNote } from '../../src/media.js';

// Feature 9 (his choices of 15 Dec, "any kind of file"): Word, Excel and PowerPoint files. The three fixtures were written by
// python-docx, openpyxl and python-pptx; every name and number in them is made up.
const fixture = (name: string): Uint8Array => readFileSync(new URL(`../../../tests/golden/fixtures/${name}`, import.meta.url));

/** A zip with these parts, packed. */
function zip(parts: Record<string, string>): Uint8Array {
  const files: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(parts)) {
    const raw = Buffer.from(text);
    const packed = deflateRawSync(raw);
    const n = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(n.length, 28);
    entry.writeUInt32LE(at, 42);
    files.push(head, n, packed);
    list.push(entry, n);
    at += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...files, dir, end]);
}
const OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const top = (main: string) => `<Relationships><Relationship Id="rId1" Type="${OFFICE_REL}/officeDocument" Target="${main}"/></Relationships>`;
const wordFile = (body: string) => zip({ '_rels/.rels': top('word/document.xml'), 'word/document.xml': `<w:document><w:body>${body}</w:body></w:document>` });

test('OF-1: a Word file: paragraphs, a table, the header, and the picture that was not read', () => {
  const r = officeText(fixture('change-minutes.docx'));
  assert.equal(r?.kind, 'Word');
  assert.match(r!.text, /Move the Pune branch to the new policy set on 9 Jan 2027\./);
  assert.match(r!.text, /Rollback plan \| Ravi \| 7 Jan\nVPN test \| Meera \| 8 Jan/);
  assert.match(r!.text, /ticket & informs/);
  assert.match(r!.text, /\[Header\]\nMade-up test file/);
  assert.match(r!.text, /\[Not read in this file: 1 picture\.\]$/);
});

test('OF-2: an Excel file: dates, percents, rows and empty cells in their place, a sum without a value, a hidden sheet named as one', () => {
  const t = officeText(fixture('branch-links.xlsx'))!.text;
  assert.match(t, /\[Sheet "Links 2026"; each line/);
  assert.match(t, /3: Delhi \| Broadband \| 7250\.5 \| 2027-01-15 \| 98\.2%/);
  assert.match(t, /6: Total \|  \| =SUM\(C2:C4\)/);
  assert.match(t, /2:  \| Delhi link is slow after 6 pm \|  \| ask the ISP/);
  assert.match(t, /\[Sheet "Old", hidden;/);
});

test('OF-3: a PowerPoint file: slides in order, their table and notes', () => {
  const t = officeText(fixture('sdwan-rollout.pptx'))!.text;
  assert.match(t, /\[Slide 1\]\nSD-WAN rollout\n42 branches in 3 waves/);
  assert.match(t, /Notes: Say that wave 1 depends on the router delivery\./);
  assert.match(t, /Support, 3 years \| 31\.5/);
  assert.ok(t.indexOf('[Slide 2]') < t.indexOf('[Slide 3]'));
});

test('OF-4: words that were deleted, moved away or kept twice for older programs are not read twice or at all', () => {
  const t = officeText(
    wordFile('<w:p><w:r><w:t>kept</w:t></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del><w:moveFrom><w:r><w:t>moved</w:t></w:r></w:moveFrom></w:p><mc:AlternateContent><mc:Choice><w:p><w:r><w:t>box</w:t></w:r></w:p></mc:Choice><mc:Fallback><w:p><w:r><w:t>box</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent><w:p><w:r><w:t xml:space="preserve">5 &lt; 6 &#x20B9;7</w:t></w:r></w:p>'),
  )!.text;
  assert.equal(t, 'kept\nbox\n5 < 6 ₹7');
});

test('OF-5: a file that is old, locked, broken, another kind of zip, or that unpacks to too much is not read, and nothing is thrown', () => {
  const bomb = wordFile(`<w:p><w:r><w:t>${'a'.repeat(40 * 1024 * 1024)}</w:t></w:r></w:p>`);
  assert.ok(bomb.length < 100_000);
  // It says how much it unpacks to: the start is read. It hides that: it is not read.
  assert.match(officeText(bomb)!.text, /Only this much of it was read/);
  const at = Buffer.from(bomb).indexOf(Buffer.from([0x50, 0x4b, 1, 2]), Buffer.from(bomb).indexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 4);
  const hiding = Buffer.from(bomb);
  hiding.writeUInt32LE(1000, at + 24);
  assert.equal(officeText(hiding), undefined);
  assert.equal(officeText(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])), undefined);
  assert.equal(officeText(zip({ 'a.txt': 'hello' })), undefined);
  assert.equal(officeText(zip({ '_rels/.rels': top('../../etc/passwd') })), undefined);
  const whole = fixture('change-minutes.docx');
  for (let i = 1; i < 40; i++) officeText(whole.slice(0, Math.floor((whole.length * i) / 40)));
  for (let i = 0; i < 200; i++) {
    const b = Uint8Array.from(whole);
    b[(i * 7919) % b.length] = (i * 31) % 256;
    officeText(b);
  }
});

test('OF-6: a long file is cut and says so; an entity of the file\'s own is not expanded', () => {
  const t = officeText(wordFile('<w:p><w:r><w:t>one line of words</w:t></w:r></w:p>'.repeat(30_000)))!.text;
  assert.ok(t.length < OFFICE_TEXT_MAX + 200);
  assert.match(t, /\[The file goes on from here\. Only this much of it was read\.\]$/);
  assert.equal(officeText(wordFile('<!DOCTYPE x [<!ENTITY a "boom">]><w:p><w:r><w:t>&a;</w:t></w:r></w:p>'))!.text.includes('boom</'), false);
});

test('OF-7: it reaches the model as text from a file, named for what it is', async () => {
  const name = 'branch-links.xlsx';
  const bytes = fixture(name);
  assert.equal(declaredKind('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name), 'office');
  assert.equal(declaredKind(undefined, name), 'office');
  assert.equal(declaredKind('application/octet-stream', 'a.pptx'), 'office');
  assert.equal(declaredKind('image/png', 'a.docx'), 'image');
  const r = await load([{ kind: 'office', name, download: async () => bytes }]);
  assert.ok('attachments' in r);
  const a = r.attachments[0]!;
  assert.deepEqual([a.kind, a.office, a.name], ['text', 'Excel', name]);
  assert.match(mediaNote([a], 'which renews first?', false, ''), /came with an Excel file, attached/);
  assert.match(mediaNote([a], '', false, ''), /not his words/);
});

const sheetFile = (rows: string, styles = '', more: Record<string, string> = {}) =>
  zip({
    '_rels/.rels': top('xl/workbook.xml'),
    'xl/workbook.xml': '<workbook><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Type="${OFFICE_REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${OFFICE_REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
    'xl/styles.xml': styles,
    ...more,
  });
const slideFile = (slide: string, notes: string) =>
  zip({
    '_rels/.rels': top('ppt/presentation.xml'),
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': `<Relationships><Relationship Id="rId1" Type="${OFFICE_REL}/slide" Target="slides/slide1.xml"/></Relationships>`,
    'ppt/slides/slide1.xml': slide,
    'ppt/slides/_rels/slide1.xml.rels': `<Relationships><Relationship Id="rId1" Type="${OFFICE_REL}/notesSlide" Target="../notesSlides/n1.xml"/></Relationships>`,
    'ppt/notesSlides/n1.xml': notes,
  });

// The checker's read of ab6125f, 26 Dec: files of 1 to 12 KB that held the whole bot for more than 8 s.
test('OF-8: a small file made to be slow is through in no time', () => {
  const files = {
    'a cell of spaces': sheetFile(`<row r="1"><c r="A1" t="str"><v>x${' '.repeat(150_000)}y</v></c></row>`),
    'a comment that never ends': wordFile('<!--'.repeat(250_000)),
    'a mark that never ends': wordFile('<!'.repeat(250_000)),
    'one long name': wordFile(`<${'a'.repeat(500_000)}`),
    'slides that never end': slideFile('<sld '.repeat(150_000), ''),
    'notes of digits': slideFile('<p:sld/>', `<a:p><a:r><a:t>${'1'.repeat(170_000)}x</a:t></a:r></a:p>`),
    'a quote that never ends': wordFile('<a b="'.repeat(150_001)),
  };
  for (const [name, bytes] of Object.entries(files)) {
    const from = performance.now();
    officeText(bytes);
    assert.ok(performance.now() - from < 1500, `${name}: ${Math.round(performance.now() - from)} ms`);
  }
});

test('OF-8b: the slow fixture of chat 186 is read', () => {
  const from = performance.now();
  assert.match(officeText(fixture('slow-notes.docx'))!.text, /Monday at 4 pm/);
  assert.ok(performance.now() - from < 1500);
});

test('OF-9: a file is read beside the bot: it goes on meanwhile, and a read that takes too long or that he stops is ended', async () => {
  const big = wordFile('<w:p><w:r><w:t>x</w:t></w:r></w:p>'.repeat(300_000));
  let ticks = 0;
  const tick = setInterval(() => ticks++, 5);
  assert.equal(((await readOffice(fixture('change-minutes.docx'))) as { kind: string }).kind, 'Word');
  clearInterval(tick);
  assert.ok(ticks > 0, 'the bot stood still while the file was read');
  assert.equal(await readOffice(big, undefined, 1), 'slow');
  assert.equal(await readOffice(big, AbortSignal.abort()), 'slow');
  const r = await load([{ kind: 'office', name: 'a.docx', download: async () => big }], AbortSignal.abort());
  assert.deepEqual(r, { refuse: MEDIA_TEXT.officeSlow });
  assert.equal(await readOffice(new Uint8Array([1, 2, 3])), undefined);
});

test('OF-10: what is not read is named; endnotes and hidden words are read', () => {
  const t = officeText(sheetFile('<row r="1"><c r="A1"><v>1</v></c></row>', '', { 'xl/charts/chart1.xml': '<c/>', 'xl/charts/chart2.xml': '<c/>', 'xl/embeddings/a.xlsx': '', 'xl/comments1.xml': '<c/>', 'xl/diagrams/data1.xml': '<d/>' }))!.text;
  assert.match(t, /\[Not read in this file: 2 charts, 1 SmartArt drawing, the comments on cells\.\]$/);
  assert.equal(officeText(sheetFile('<row r="1"><c r="A1"><v>1</v></c></row>'))!.text.includes('Not read'), false);
  const end = zip({
    '_rels/.rels': top('word/document.xml'),
    'word/document.xml': '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>secret</w:t></w:r><w:r><w:t> open</w:t></w:r></w:p>',
    'word/_rels/document.xml.rels': `<Relationships><Relationship Id="rId1" Type="${OFFICE_REL}/endnotes" Target="endnotes.xml"/></Relationships>`,
    'word/endnotes.xml': '<w:p><w:r><w:t>see the audit of 2025</w:t></w:r></w:p>',
  });
  assert.equal(officeText(end)!.text, '[hidden: secret] open\n\n[Endnotes]\nsee the audit of 2025');
});

test('OF-11: a length of time reads as one, a month alone as a date; a hidden row and a far column say so', () => {
  const styles = '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="[h]:mm"/><numFmt numFmtId="165" formatCode="mmm"/><numFmt numFmtId="166" formatCode="[Red]0.00"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="46"/><xf numFmtId="165"/><xf numFmtId="166"/></cellXfs></styleSheet>';
  const t = officeText(sheetFile('<row r="1"><c r="A1" s="1"><v>1.5</v></c><c r="B1" s="2"><v>1.500011574</v></c><c r="C1" s="3"><v>46000</v></c><c r="D1" s="4"><v>2.5</v></c></row><row r="2" hidden="1"><c r="A2"><v>7</v></c><c r="CA2"><v>8</v></c></row>', styles))!.text;
  assert.match(t, /1: 36:00 \| 36:00:01 \| 2025-12-09 \| 2\.5$/m);
  assert.match(t, /^2 \(hidden\): 7 \|.*\| \[column CA\] 8$/m);
});
