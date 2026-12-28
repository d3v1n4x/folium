/** What highlights look like outside their page, the same for PDF and EPUB. */
export interface Row {
  /** Page or chapter. */
  where: string;
  text: string;
  note: string;
  go: () => void;
}
export interface Highlights { rows: Row[]; start: number }

/** How far apart two stretches of a document are; 0 when they touch. */
export const gap = (from: number, to: number, viewFrom: number, viewTo: number) =>
  Math.max(0, from - viewTo, viewFrom - to);

/**
 * Where the list's cursor starts: on the selected highlight, otherwise on the nearest to what is on screen.
 * `distances[i]` is how far row i is from it, before or after; of equally near rows the first wins.
 */
export function startCursor(selected: number, distances: number[]): number {
  if (selected >= 0) return selected;
  return Math.max(0, distances.indexOf(Math.min(...distances)));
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
