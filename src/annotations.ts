/** A row of the highlight list, the same for PDF and EPUB. */
export interface Row {
  /** The highlighted text, looked up when the row is about to be seen. */
  text: () => string | Promise<string>;
  note: string;
  go: () => void;
  remove: () => void;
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
