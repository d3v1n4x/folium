import { type Entry, flatten } from "../bookmarks";

const XHTML = "http://www.w3.org/1999/xhtml";
const OPS = "http://www.idpf.org/2007/ops";
const NCX = "http://www.daisy.org/z3986/2005/ncx/";
const OPF = "http://www.idpf.org/2007/opf";
const NCX_TYPE = "application/x-dtbncx+xml";

/** The text of an entry of the book, or null when there is none. */
export type Read = (path: string) => Promise<string | null>;

/** `href` (path in the book, maybe with a fragment) as written in the file `from`. */
export function relative(from: string, href: string): string {
  if (/^\w+:/.test(href)) return href; // a web address stays as it is
  const [path, ...fragment] = href.split("#");
  const base = from.split("/").slice(0, -1);
  const to = path.split("/");
  while (base.length && to.length > 1 && base[0] === to[0]) {
    base.shift();
    to.shift();
  }
  const up = base.map(() => "..");
  return encodeURI([...up, ...to].join("/")) + (fragment.length ? `#${fragment.join("#")}` : "");
}

const resolve = (from: string, href: string) =>
  decodeURI(new URL(href, `zip:///${from}`).pathname.slice(1));

function parse(source: string, path: string): Document {
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error(`Cannot edit ${path}: it is not valid XML`);
  return doc;
}

const serialize = (doc: Document) =>
  `<?xml version="1.0" encoding="utf-8"?>\n${new XMLSerializer().serializeToString(doc).replace(/^<\?xml[^>]*\?>\s*/, "")}`;

function element(parent: Element, ns: string, name: string, text?: string): Element {
  const el = parent.appendChild(parent.ownerDocument.createElementNS(ns, name));
  if (text !== undefined) el.textContent = text;
  return el;
}

/** The list of a navigation document. A heading leads nowhere, so it is not a link. */
function fillList(list: Element, tree: Entry[], path: string) {
  for (const { title, href, children } of tree) {
    const item = element(list, XHTML, "li");
    const link = element(item, XHTML, href ? "a" : "span", title);
    if (href) link.setAttribute("href", relative(path, href));
    if (children.length) fillList(element(item, XHTML, "ol"), children, path);
  }
}

export function writeNav(source: string, path: string, tree: Entry[]): string {
  const doc = parse(source, path);
  const navs = [...doc.getElementsByTagNameNS(XHTML, "nav")];
  let nav: Element | undefined = navs.find((n) => n.getAttributeNS(OPS, "type")?.split(/\s+/).includes("toc"));
  if (!nav) {
    const body = doc.getElementsByTagNameNS(XHTML, "body")[0];
    nav = element(body, XHTML, "nav");
    nav.setAttributeNS(OPS, "epub:type", "toc");
  }
  let list: Element | undefined = [...nav.children].find((child) => child.localName === "ol");
  list ??= element(nav, XHTML, "ol");
  list.replaceChildren();
  fillList(list, tree, path);
  return serialize(doc);
}

export function writeNcx(source: string, path: string, tree: Entry[]): string {
  const doc = parse(source, path);
  let map = doc.getElementsByTagNameNS(NCX, "navMap")[0];
  map ??= element(doc.documentElement, NCX, "navMap");
  map.replaceChildren();
  let order = 0;
  // Every point needs a target: a heading takes that of what follows under it.
  const target = (entry: Entry): string | undefined => entry.href ?? entry.children.map(target).find(Boolean);
  const fill = (parent: Element, entries: Entry[]) => {
    for (const entry of entries) {
      const href = target(entry);
      if (!href) continue;
      const point = element(parent, NCX, "navPoint");
      point.setAttribute("id", `folium-${++order}`);
      point.setAttribute("playOrder", String(order));
      element(element(point, NCX, "navLabel"), NCX, "text", entry.title);
      element(point, NCX, "content").setAttribute("src", relative(path, href));
      fill(point, entry.children);
    }
  };
  fill(map, tree);
  return serialize(doc);
}

/** The entries to rewrite, so that the book's standard navigation says what `tree` does. */
export async function tocFiles(read: Read, tree: Entry[]): Promise<Record<string, string>> {
  const container = parse((await read("META-INF/container.xml")) ?? "", "container.xml");
  const opfPath = container.getElementsByTagName("rootfile")[0].getAttribute("full-path")!;
  const opf = parse((await read(opfPath)) ?? "", opfPath);
  const items = [...opf.getElementsByTagNameNS(OPF, "item")];
  const pathOf = (item?: Element) => item && resolve(opfPath, item.getAttribute("href")!);
  const nav = pathOf(items.find((i) => i.getAttribute("properties")?.split(/\s+/).includes("nav")));
  const ncx = pathOf(items.find((i) => i.getAttribute("media-type") === NCX_TYPE));
  const out: Record<string, string> = {};
  if (nav) out[nav] = writeNav((await read(nav)) ?? "", nav, tree);
  if (ncx) out[ncx] = writeNcx((await read(ncx)) ?? "", ncx, tree);
  if (nav || ncx) return out;

  // The book has no table of contents: add the kind its version calls for.
  const version3 = opf.documentElement.getAttribute("version")?.startsWith("3") ?? false;
  const name = version3 ? "folium-nav.xhtml" : "folium-toc.ncx";
  const path = resolve(opfPath, name);
  const manifest = opf.getElementsByTagNameNS(OPF, "manifest")[0];
  const item = element(manifest, OPF, "item");
  item.setAttribute("id", "folium-toc");
  item.setAttribute("href", name);
  item.setAttribute("media-type", version3 ? "application/xhtml+xml" : NCX_TYPE);
  if (version3) item.setAttribute("properties", "nav");
  else opf.getElementsByTagNameNS(OPF, "spine")[0].setAttribute("toc", "folium-toc");
  out[path] = version3
    ? writeNav(`<html xmlns="${XHTML}" xmlns:epub="${OPS}"><head><title>Contents</title></head><body/></html>`, path, tree)
    : writeNcx(`<ncx xmlns="${NCX}" version="2005-1"><head/><docTitle><text>Contents</text></docTitle></ncx>`, path, tree);
  out[opfPath] = serialize(opf);
  return out;
}

/** The element reached by taking the `steps`-th child element at each level, from the document element. */
export const elementAt = (doc: Document, steps: number[]) =>
  steps.reduce<Element | undefined>((el, i) => el?.children[i], doc.documentElement);

export function stepsTo(el: Element): number[] {
  const steps: number[] = [];
  for (; el.parentElement; el = el.parentElement) steps.unshift([...el.parentElement.children].indexOf(el));
  return steps;
}

/** The id a new bookmark gives its element: the same from every tab. */
export function anchorId(doc: Document, steps: number[]): string {
  let id = `folium-${steps.join("-")}`;
  while (doc.getElementById(id)) id += "x"; // of an element that was there before the chapter changed
  return id;
}

/**
 * Chapters with the ids that new bookmarks point at; one that cannot be rewritten safely is left alone. An entry whose
 * element has an id by now points at that one.
 */
export async function anchoredChapters(read: Read, tree: Entry[]): Promise<Record<string, string>> {
  const wanted = new Map<string, Entry[]>();
  for (const { entry } of flatten(tree)) {
    const path = entry.anchor?.path;
    if (path !== undefined) wanted.set(path, [...(wanted.get(path) ?? []), entry]);
  }
  const out: Record<string, string> = {};
  for (const [path, entries] of wanted) {
    const source = await read(path);
    const encoding = source?.match(/^<\?xml[^>]*encoding\s*=\s*["']([^"']*)/)?.[1];
    if (!source || (encoding && !/^utf-?8$/i.test(encoding))) continue;
    const doc = new DOMParser().parseFromString(source, "application/xhtml+xml");
    if (doc.getElementsByTagName("parsererror").length) continue;
    let changed = false;
    for (const entry of entries) {
      const { steps, id } = entry.anchor!;
      if (doc.getElementById(id)) continue; // another tab has saved a bookmark on it
      const el = elementAt(doc, steps);
      const own = el?.getAttribute("id");
      if (own) entry.href = `${path}#${own}`;
      else if (el) {
        el.setAttribute("id", id);
        changed = true;
      }
    }
    if (changed) out[path] = serialize(doc);
  }
  return out;
}
