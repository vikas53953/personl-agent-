/** The rows of a comma separated file, as a spreadsheet reads them: a quoted cell may hold commas, line ends and doubled quotes. */
function csvRows(text: string): number[] {
  const rows: number[] = [];
  let cells = 1;
  let filled = false;
  let quoted = false;
  let cellStart = true;
  const end = (): void => {
    if (filled) rows.push(cells);
    cells = 1;
    filled = false;
    cellStart = true;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') continue;
      if (text[i + 1] === '"') i++;
      else quoted = false;
    } else if (c === '\n') end();
    else if (c === '\r') continue;
    else if (c === ',') {
      cells++;
      filled = true;
      cellStart = true;
    } else {
      if (c === '"' && cellStart) quoted = true;
      filled = true;
      cellStart = false;
    }
  }
  end();
  return rows;
}

/** The first row (counted from 1, empty lines left out) that has more or fewer cells than the first one, or undefined when all line up. */
export function unevenRow(text: string): { row: number; cells: number; head: number } | undefined {
  const rows = csvRows(text.replace(/^\uFEFF/, ''));
  const head = rows[0];
  // One cell in the first row: a title line, a list, or another sign between the cells. Nothing to compare with.
  if (head === undefined || head < 2) return undefined;
  const at = rows.findIndex((n) => n !== head);
  return at < 0 ? undefined : { row: at + 1, cells: rows[at]!, head };
}
