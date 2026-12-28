import type { EPUB, TocItem } from "../../vendor/foliate-js/epub.js";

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

const flatten = (items: TocItem[]): TocItem[] => items.flatMap((item) => [item, ...flatten(item.subitems ?? [])]);

/** The last table of contents entry at or before a position. `docs` keeps the sections already parsed. */
export async function chapterAt(book: EPUB, cfi: string, docs: Map<number, Promise<Document>>): Promise<string> {
  try {
    const { index, anchor } = book.resolveCFI(cfi);
    if (!docs.has(index)) docs.set(index, book.sections[index].createDocument());
    const doc = await docs.get(index)!;
    const range = (anchor as (doc: Document) => Range)(doc);
    let label = "";
    for (const item of flatten(book.toc ?? [])) {
      const target = item.href ? book.resolveHref(item.href) : null;
      if (!target || target.index > index) continue;
      if (target.index === index && typeof target.anchor === "function") {
        const element = target.anchor(doc) as Node | null | 0;
        if (element && range.comparePoint(element, 0) > 0) continue;
      }
      label = item.label.trim();
    }
    return label;
  } catch (error) {
    console.warn(error);
    return "";
  }
}
