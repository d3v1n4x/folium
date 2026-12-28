/** What highlights look like outside their page, the same for PDF and EPUB. */
export interface Row {
  /** Page or chapter. */
  where: string;
  text: string;
  note: string;
  go: () => void;
}
export interface Highlights { rows: Row[]; start: number }

/**
 * Where the list's cursor starts: on the selected highlight, otherwise on the first of the current page, else the
 * next one after it, else the last. `sides[i]` says whether row i is before (-1), on (0) or after (1) that page.
 */
export function startCursor(selected: number, sides: number[]): number {
  if (selected >= 0) return selected;
  for (const side of [0, 1]) {
    const i = sides.indexOf(side);
    if (i >= 0) return i;
  }
  return Math.max(0, sides.length - 1);
}

let tip: HTMLDivElement | undefined;

export const hidePreview = () => tip?.remove();

/** The start of a note next to the pointer, at window coordinates. */
export function showPreview(note: string | undefined, x: number, y: number) {
  if (!note) return hidePreview();
  tip ??= Object.assign(document.createElement("div"), { className: "tip" });
  tip.textContent = note;
  document.body.append(tip);
  const { width, height } = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(0, Math.min(x + 12, innerWidth - width))}px`;
  tip.style.top = `${y + 16 + height > innerHeight ? y - 12 - height : y + 16}px`;
}
