export type Quad = [number, number, number, number, number, number]; // ul, ur, ll
export interface Line { text: string; quads: Quad[] }
/** A run of non-spaces plus the spaces after it; `start` is its UTF-16 offset in the line. */
export interface Word { text: string; start: number; quad: Quad }

export function words(line: Line): Word[] {
  const out: Word[] = [];
  let start = 0;
  let index = 0; // char (code point) index, matches `quads`
  for (const text of line.text.match(/\S*\s*/gu) ?? []) {
    if (!text) continue;
    const count = [...text].length;
    const first = line.quads[index];
    const last = line.quads[index + count - 1];
    out.push({ text, start, quad: [first[0], first[1], last[2], last[3], first[4], first[5]] });
    start += text.length;
    index += count;
  }
  // Each word ends exactly where the next begins, so the selection has no gaps or double-painted overlaps.
  for (let i = 0; i + 1 < out.length; i++) [out[i].quad[2], out[i].quad[3]] = out[i + 1].quad;
  return out;
}

export interface Position { page: number; line: number; offset: number }

/** One quad per line for what lies between two positions, by page; spaces at either end are left out. */
export function quadsBetween(pages: Map<number, Line[]>, from: Position, to: Position): Map<number, Quad[]> {
  const out = new Map<number, Quad[]>();
  for (let page = from.page; page <= to.page; page++) {
    const lines = pages.get(page) ?? [];
    const first = page === from.page ? from.line : 0;
    const last = page === to.page ? to.line : lines.length - 1;
    for (let n = first; n <= last; n++) {
      const { text, quads } = lines[n];
      const start = page === from.page && n === from.line ? from.offset : 0;
      const end = page === to.page && n === to.line ? to.offset : text.length;
      const chars = [...text]; // one per quad
      let i = [...text.slice(0, start)].length;
      let j = [...text.slice(0, end)].length - 1;
      while (i <= j && !chars[i].trim()) i++;
      while (j >= i && !chars[j].trim()) j--;
      if (i > j) continue;
      const [a, b] = [quads[i], quads[j]];
      if (!out.has(page)) out.set(page, []);
      out.get(page)!.push([a[0], a[1], b[2], b[3], a[4], a[5]]);
    }
  }
  return out;
}

/** Whether a point lies in the bounding box of a quad. */
export function inQuad(x: number, y: number, [ulx, uly, urx, ury, llx, lly]: Quad): boolean {
  const xs = [ulx, urx, llx, urx + llx - ulx];
  const ys = [uly, ury, lly, ury + lly - uly];
  return x >= Math.min(...xs) && x <= Math.max(...xs) && y >= Math.min(...ys) && y <= Math.max(...ys);
}

/** Whether a point is on a line of text: between its first and last character, spaces between words included. */
export function onText(x: number, y: number, lines: Line[]): boolean {
  if (!lines.length) return false;
  const end = { page: 0, line: lines.length - 1, offset: lines[lines.length - 1].text.length };
  const quads = quadsBetween(new Map([[0, lines]]), { page: 0, line: 0, offset: 0 }, end).get(0) ?? [];
  // Measured along the line's own directions: the bounding box of a slanted line is much larger than the line.
  return quads.some(([ulx, uly, urx, ury, llx, lly]) => {
    const [ax, ay, bx, by] = [urx - ulx, ury - uly, llx - ulx, lly - uly];
    const area = ax * by - ay * bx;
    const along = ((x - ulx) * by - (y - uly) * bx) / area;
    const down = ((y - uly) * ax - (x - ulx) * ay) / area;
    return along >= 0 && along <= 1 && down >= 0 && down <= 1;
  });
}

/** Text between two positions, one row per line, NFC. */
export function textBetween(pages: Map<number, Line[]>, from: Position, to: Position): string {
  const out: string[] = [];
  for (let page = from.page; page <= to.page; page++) {
    const lines = pages.get(page) ?? [];
    const first = page === from.page ? from.line : 0;
    const last = page === to.page ? to.line : lines.length - 1;
    for (let line = first; line <= last; line++) {
      const start = page === from.page && line === from.line ? from.offset : 0;
      const end = page === to.page && line === to.line ? to.offset : undefined;
      out.push(lines[line].text.slice(start, end).trimEnd());
    }
  }
  return out.join("\n").normalize("NFC");
}
