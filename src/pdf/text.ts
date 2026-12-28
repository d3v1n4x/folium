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
