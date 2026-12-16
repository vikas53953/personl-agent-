import { pathToFileURL } from 'node:url';
import { HTML_MAX, MOTION, NoBrowser, POLICY, TooBig, VIRTUAL_MS, browserOnce, findBrowser, lockedArgs, pageKind, type Motion, type PageKind } from './picture.js';

/**
 * Hands: prints a page the model wrote to an A4 PDF, with the browser the PC already has and the
 * same lock a picture is drawn under (picture.ts): the same flags, the same policy, the same working
 * folder, the same queue. No network, no scripts, nothing fetched, no shell.
 *
 * A picture is a screenshot of a sandboxed frame inside a fixed page. A print cannot be: a frame is
 * printed as one box, cut straight through its lines at every page end. So the model's page has to be
 * the page that is printed, and it is handed to the browser as a web archive (MHTML) that holds that
 * one page and nothing else. The browser opens every archive as a sandboxed document:
 * - no script runs, with or without the policy;
 * - nothing that is not in the archive is loaded;
 * - the page cannot send the browser on to another address or to a file on the PC. (Measured: the same
 *   page as a plain .html file with a refresh line in it was printed as the file that line pointed to.)
 * The picture's own policy still stands in front of everything the model wrote.
 */

export const PDF_MAX = { pages: 20, bytes: 10 * 1024 * 1024 } as const;

/** Prints the page and returns the PDF bytes. `title` is what a PDF reader shows as the document's name. */
export type Printer = (html: string, title?: string, signal?: AbortSignal) => Promise<Uint8Array>;

/** The print came out with nothing on its pages. It is never sent. */
export class BlankPdf extends Error {
  constructor() {
    super('the PDF came out empty: nothing of the page shows in print');
  }
}

/** The print is over a limit: too many pages (`pages`) or too big a file (`bytes`). It is never sent. */
export class PdfTooBig extends Error {
  constructor(
    readonly why: 'pages' | 'bytes',
    readonly pages: number,
    readonly bytes: number,
  ) {
    super(`the PDF is over the limit: ${why}`);
  }
}

/**
 * What the app puts in front of the model's page for a print. A4 with a margin unless the page's own
 * @page rule says otherwise (the browser's own default is US Letter), and backgrounds printed as drawn.
 */
const PRINT_CSS = '@page{size:A4;margin:14mm}html{-webkit-print-color-adjust:exact;print-color-adjust:exact}';

const esc = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The page as it is printed: the app's own head first (the policy, the title, the print defaults, the
 * motion style), then the model's page as it was written. The model's markup is never patched or
 * searched, and nothing in it can move or undo what stands before it: its own doctype, <html> and <head>
 * tags are taken as part of the page already open. The title comes first, so it is the document's title
 * whatever the page names itself; without one the browser would write the working folder's path into the PDF.
 */
export function wrapPrint(html: string, title = '', motion: Motion = 'end'): string {
  return `<!doctype html><html><head><meta charset="utf-8">${POLICY}<title>${esc(title)}</title><style>${PRINT_CSS}${MOTION[motion]}</style>${html}`;
}

const BOUNDARY = '----MultipartBoundary--jigriPrintPageJigriPrintPageJigriPrintPage----';
/** The archive's page has to have an address. This one is the page's own and leads nowhere. */
const PAGE_URL = 'https://page.invalid/';

/**
 * The page as a web archive of one part. The part is base64, so nothing the model wrote can end the
 * part, start another one or pass for a header. Written the way the browser writes its own archives.
 */
export function archive(page: string): string {
  const body = Buffer.from(page, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return [
    'From: <Saved by Blink>',
    `Snapshot-Content-Location: ${PAGE_URL}`,
    'Subject: page',
    'MIME-Version: 1.0',
    'Content-Type: multipart/related;',
    '\ttype="text/html";',
    `\tboundary="${BOUNDARY}"`,
    '',
    '',
    `--${BOUNDARY}`,
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    `Content-Location: ${PAGE_URL}`,
    '',
    body,
    `--${BOUNDARY}--`,
    '',
  ].join('\r\n');
}

/** The arguments the browser is started with for a print: the picture's lock, then what a print needs. */
export function printArgs(pagePath: string, pdfPath: string, profileDir: string): string[] {
  return [
    ...lockedArgs(profileDir),
    // No date, title, address or page number in the margins. The second is the name older browsers know; a flag a browser does not know is passed over.
    '--no-pdf-header-footer',
    '--print-to-pdf-no-header',
    `--virtual-time-budget=${VIRTUAL_MS}`,
    `--print-to-pdf=${pdfPath}`,
    pathToFileURL(pagePath).href,
  ];
}

/** What a PDF holds, read from its bytes without opening it. */
export interface PdfSeen {
  /** How many pages. 0 when the bytes are not a PDF. */
  pages: number;
  /** Something is drawn on some page (a blank page has an empty drawing list). */
  drawn: boolean;
  /** It holds letters or images, not only boxes and colours. */
  marks: boolean;
  /** Every page is A4, upright or on its side. Not a reason to refuse a print: the page's own @page rule may ask for another sheet. */
  a4: boolean;
}

/**
 * Reads what the browser wrote. The browser writes every page, font and image as an object of its own in
 * plain text and packs only their content, so counting them needs no PDF reader. A few words of the page
 * do stand in the file as plain text (an image's alt text, the page's language). Words there that look like
 * a page can only ever make the count come out higher, so a PDF that would have fitted is refused; never
 * lower, so nothing over the limit gets through.
 */
export function pdfSeen(pdf: Uint8Array): PdfSeen {
  const s = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength).toString('latin1');
  if (!s.startsWith('%PDF')) return { pages: 0, drawn: false, marks: false, a4: false };
  const pages = s.match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0;
  const boxes = [...s.matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map((m) => [Number(m[1]), Number(m[2])].sort((a, b) => a - b));
  // A4 is 595 x 842 points.
  const a4 = boxes.length > 0 && boxes.every(([w, h]) => Math.abs(w! - 595) <= 2 && Math.abs(h! - 842) <= 2);
  return { pages, drawn: /\/Length\s+[1-9]/.test(s), marks: /\/Type\s*\/Font\b|\/Subtype\s*\/Image\b/.test(s), a4 };
}

/** How many pages the PDF has. Throws PdfTooBig when it is over a limit: such a file is never sent. */
export function pdfFits(pdf: Uint8Array): number {
  const { pages } = pdfSeen(pdf);
  if (pages === 0) throw new Error('the browser made no PDF');
  if (pdf.length > PDF_MAX.bytes) throw new PdfTooBig('bytes', pages, pdf.length);
  if (pages > PDF_MAX.pages) throw new PdfTooBig('pages', pages, pdf.length);
  return pages;
}

/**
 * Prints once with animations shown finished, as a picture is drawn. A second print is made in two cases:
 * - a moving page whose print holds no letter and no image (an endless animation that ends where it is
 *   invisible) is printed with motion off, and the fuller of the two is kept;
 * - a page with words or images whose print holds nothing at all is printed once more as it is.
 * A print with nothing on its pages is refused with BlankPdf, so it is never sent.
 */
export async function printBest(print: (motion: Motion) => Promise<Uint8Array>, page: PageKind = {}): Promise<Uint8Array> {
  let pdf = await print('end');
  let seen = pdfSeen(pdf);
  if (page.content && !seen.marks && (page.moving || !seen.drawn)) {
    const second = await print(page.moving ? 'off' : 'end');
    const seen2 = pdfSeen(second);
    if (seen2.marks || (seen2.drawn && !seen.drawn)) [pdf, seen] = [second, seen2];
  }
  if (!seen.drawn) throw new BlankPdf();
  return pdf;
}

/**
 * Prints the page with the PC's own browser and returns the PDF bytes. Everything written to disk is removed again.
 * A file over the size limit is not read at all.
 */
export function browserPrinter(bin: string | undefined = findBrowser()): Printer {
  return async (html, title, signal) => {
    if (!bin) throw new NoBrowser();
    if (html.length > HTML_MAX) throw new Error('the page is too long to print');
    const once = async (motion: Motion): Promise<Uint8Array> => {
      let pdf: Uint8Array | undefined;
      try {
        pdf = await browserOnce(bin, { name: 'page.mhtml', text: archive(wrapPrint(html, title, motion)) }, 'page.pdf', printArgs, signal, PDF_MAX.bytes);
      } catch (e) {
        if (e instanceof TooBig) throw new PdfTooBig('bytes', 0, e.bytes);
        throw e;
      }
      if (!pdf || pdfSeen(pdf).pages === 0) throw new Error('the browser made no PDF');
      return pdf;
    };
    return printBest(once, pageKind(html));
  };
}
