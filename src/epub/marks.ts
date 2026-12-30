import type { EPUB } from "../../vendor/foliate-js/epub.js";
import * as CFI from "../../vendor/foliate-js/epubcfi.js";
import { type Entry, flatten } from "../bookmarks";
import type { Rules } from "../merge";

/** The passage as a CFI, its words and the note. */
export interface Highlight { cfi: string; text: string; note: string }

/** In reading order. */
export const order = (a: { cfi: string }, b: { cfi: string }) => CFI.compare(a.cfi, b.cfi);

export const RULES: Required<Rules<Highlight>> = {
  same: (a, b) => a.note === b.note,
  // Without the ids it mentions: elements get one when a bookmark on them is saved.
  place: ({ cfi }) => cfi.replace(/\[(?:\^.|[^\]^])*\]/g, ""),
};

/** The same range with both ends on text, which is all a CFI can record; null when it holds only spaces. */
export function textRange(range: Range): Range | null {
  const walker = range.startContainer.ownerDocument!.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  const root = range.commonAncestorContainer;
  let node: Node | null = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode();
  const out = range.cloneRange();
  let found = false;
  for (; node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    const text = node.textContent!;
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : text.length;
    const part = text.slice(from, to);
    if (!part.trim()) continue;
    if (!found) out.setStart(node, from + part.length - part.trimStart().length);
    out.setEnd(node, from + part.trimEnd().length);
    found = true;
  }
  return found ? out : null;
}

/** Boxes around the text only: a range also reports the whole box of every element it contains. */
export function textRects(range: Range): DOMRect[] {
  const root = range.commonAncestorContainer;
  const walker = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const rects: DOMRect[] = [];
  let node: Node | null = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode();
  for (; node; node = walker.nextNode()) {
    if (!range.intersectsNode(node) || !node.textContent!.trim()) continue;
    const part = root.ownerDocument!.createRange();
    part.selectNodeContents(node);
    if (node === range.startContainer) part.setStart(node, range.startOffset);
    if (node === range.endContainer) part.setEnd(node, range.endOffset);
    rects.push(...part.getClientRects());
  }
  return rects;
}

/**
 * The table of contents entry that starts nearest at or before a position, however the entries are ordered.
 * `docs` keeps the sections already parsed.
 */
export async function entryAt(book: EPUB, toc: Entry[], cfi: string, docs: Docs): Promise<Entry | null> {
  try {
    const { index, anchor } = book.resolveCFI(cfi);
    const doc = await sectionDoc(book, docs, index);
    const range = (anchor as (doc: Document) => Range)(doc);
    // A page may start on the element around its first words: measure from the words.
    const position = textRange(range) ?? range;
    let found: { entry: Entry; index: number; start: Range } | null = null;
    for (const { entry } of flatten(toc)) {
      const target = entry.cfi ? book.resolveCFI(entry.cfi) : entry.href ? book.resolveHref(entry.href) : null;
      if (!target || target.index > index || (found && target.index < found.index)) continue;
      // An entry of an earlier section only competes by its section and its place in it.
      const own = await sectionDoc(book, docs, target.index);
      const at = typeof target.anchor === "function" ? (target.anchor(own) as Node | Range | null | 0) : null;
      const start = own.createRange();
      if (at instanceof Range) start.setStart(at.startContainer, at.startOffset);
      else if (at) start.setStartBefore(at);
      else start.setStart(own.documentElement, 0);
      start.collapse(true);
      if (target.index === index && position.compareBoundaryPoints(Range.START_TO_START, start) < 0) continue;
      if (found && target.index === found.index && start.compareBoundaryPoints(Range.START_TO_START, found.start) < 0) continue;
      found = { entry, index: target.index, start };
    }
    return found?.entry ?? null;
  } catch (error) {
    console.warn(error);
    return null;
  }
}

export type Docs = Map<number, Promise<Document>>;

export function sectionDoc(book: EPUB, docs: Docs, index: number): Promise<Document> {
  if (!docs.has(index)) docs.set(index, book.sections[index].createDocument());
  return docs.get(index)!;
}
