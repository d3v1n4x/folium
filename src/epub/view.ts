import { invoke } from "@tauri-apps/api/core";
import type { Anchor, EPUB } from "../../vendor/foliate-js/epub.js";
import * as CFI from "../../vendor/foliate-js/epubcfi.js";
import { Overlayer } from "../../vendor/foliate-js/overlayer.js";
import "../../vendor/foliate-js/paginator.js";
import { showAddress } from "../address";
import { hidePreview, type Row, showPreview } from "../annotations";
import type { Entry } from "../bookmarks";
import { History } from "../history";
import type { Result } from "../merge";
import { openEditor, openNote } from "../palette";
import { findAll, Search } from "../search";
import type { Book, Place } from "../viewer";
import { BookDocument, type Mark } from "./document";
import { type Docs, entryAt, order, sectionDoc, textRange, textRects } from "./marks";
import { anchorId, stepsTo } from "./toc";

interface Paginator extends HTMLElement {
  open(book: EPUB): void;
  goTo(target: Anchor): Promise<void>;
  prev(): Promise<void>;
  next(): Promise<void>;
  render(): void;
  destroy(): void;
  getContents(): { doc: Document }[];
}
interface Relocated { range: Range; index: number }
interface Loaded { doc: Document; index: number }
interface Match { index: number; cfi: string }
/** Elements that start a new line of text. */
const BLOCKS = "address,article,aside,blockquote,br,caption,dd,div,dl,dt,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,td,th,tr,ul";

/** Green under the words; the colours come from the stylesheet, which knows about inversion. */
function paint(rects: Iterable<DOMRect>, { selected }: { selected?: boolean } = {}): SVGElement {
  const svg = "http://www.w3.org/2000/svg";
  const group = document.createElementNS(svg, "g");
  group.style.cssText = "fill:var(--mark);fill-opacity:0.4" + (selected ? ";stroke:var(--mark-edge);stroke-width:2" : "");
  for (const { left, top, width, height } of rects) {
    const rect = document.createElementNS(svg, "rect");
    for (const [name, value] of Object.entries({ x: left, y: top, width, height })) rect.setAttribute(name, String(value));
    group.append(rect);
  }
  return group;
}

/** Yellow for a search match, orange for the current one. */
function paintMatch(rects: Iterable<DOMRect>, options: { selected?: boolean } = {}): SVGElement {
  const group = paint(rects);
  group.style.cssText = `fill:var(${options.selected ? "--match-current" : "--match"});fill-opacity:0.45`;
  return group;
}

/** The element a bookmark at this page should point at: the first block that starts on it, else the one cut off. */
function topElement(doc: Document, range: Range): Element | null {
  const body = doc.querySelector("body");
  if (!body) return null;
  const node = range.startContainer;
  const at = node.nodeType === Node.ELEMENT_NODE ? node.childNodes[range.startOffset] ?? node : node;
  const inside = (at.nodeType === Node.ELEMENT_NODE ? (at as Element) : at.parentElement)?.closest(BLOCKS);
  const continued = node.nodeType === Node.TEXT_NODE && node.textContent!.slice(0, range.startOffset).trim() !== "";
  if (inside && inside !== body && !continued && inside.textContent!.trim()) return inside;
  const next = [...body.querySelectorAll(BLOCKS)].find(
    (el) => el.textContent!.trim() && range.comparePoint(el, 0) === 0,
  );
  return next ?? (inside && inside !== body ? inside : null);
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
/** Events inside a page do not reach the app's listeners, so they are repeated on the view. */
const FORWARDED = ["keydown", "keyup", "mousedown", "mouseup", "mousemove", "wheel", "contextmenu"];

/** Two pages of one EPUB side by side. The position is the CFI of what is on screen. */
export class EpubView implements Book {
  readonly el = document.createElement("div");
  readonly layer = this.el;
  history = new History<string>();
  private closed = false;
  /** While `unmount` runs. */
  private leaving = false;
  private pages?: Paginator;
  private cfi?: string;
  private zoom = 1;
  /** The book's own root font size in each loaded page. */
  private readonly baseSize = new WeakMap<Document, number>();
  onMove = () => {};
  /** Called after a book got or lost unsaved changes. */
  static onDirty = () => {};
  private selected?: Mark;
  /** The loaded section and the layer its highlights are drawn on. */
  private page?: Loaded & { overlayer: Overlayer; drawn: string[] };
  /** Reports that the page is drawn. */
  private drawn = () => {};
  /** Section documents, parsed for looking things up in them. */
  private readonly docs: Docs = new Map();
  private search?: Search<Match>;

  private constructor(private readonly doc: BookDocument, private readonly onError: (message: string) => void) {
    this.el.className = "epub";
    this.el.tabIndex = -1;
    doc.onDirty = () => EpubView.onDirty();
    doc.onReload = (other) => (other ? this.reload() : this.draw());
    this.keepSection();
  }

  private get book() {
    return this.doc.book;
  }

  /** The section on screen stays loaded while the view is off it, so coming back only has to lay it out. */
  private keepSection() {
    for (const section of this.book.sections) {
      const { load, unload } = section;
      let source: ReturnType<typeof load> | undefined;
      section.load = () => (source ??= load());
      section.unload = () => {
        if (this.leaving) return;
        source = undefined;
        unload();
      };
    }
  }

  /** With a `draft` the tab slept with unsaved changes, which come back. */
  static async open(path: string, onError: (message: string) => void, draft?: string): Promise<EpubView> {
    const doc = await BookDocument.open(path);
    try {
      if (draft !== undefined) await doc.wake(draft);
    } catch (error) {
      doc.close();
      throw error;
    }
    return new EpubView(doc, onError);
  }

  mount(parent: HTMLElement, place: Place = this.place()) {
    this.zoom = place.zoom;
    this.cfi = place.cfi ?? undefined;
    parent.append(this.el);
    this.layOut();
    this.el.focus();
    return new Promise<void>((resolve) => (this.drawn = resolve));
  }

  private layOut() {
    const pages = document.createElement("foliate-paginator") as Paginator;
    this.pages = pages;
    pages.addEventListener("load", (e) => this.prepare((e as CustomEvent<{ doc: Document; index: number }>).detail));
    pages.addEventListener("create-overlayer", (e) => {
      const { doc, index, attach } = (e as CustomEvent<Loaded & { attach: (o: Overlayer) => void }>).detail;
      const overlayer = new Overlayer();
      attach(overlayer);
      this.page = { doc, index, overlayer, drawn: [] };
      this.draw();
    });
    pages.addEventListener("relocate", (e) => {
      const { range, index } = (e as CustomEvent<Relocated>).detail;
      this.cfi = CFI.joinIndir(this.book.sections[index].cfi, CFI.fromRange(range));
      this.onMove();
    });
    pages.open(this.book);
    this.el.append(pages);
    const target = this.cfi ? this.book.resolveCFI(this.cfi) : this.start();
    void this.goto(target)
      ?.then(() => {
        // Laid out by now, so the fonts it needs are known; `ready` alone would always take a frame.
        const fonts = this.page?.doc.fonts;
        return fonts?.status === "loading" ? fonts.ready : undefined;
      })
      .then(() => this.pages === pages && this.drawn());
  }

  /** A page frame cannot leave the document and come back, so the paginator is rebuilt on every mount. */
  unmount() {
    this.clear();
    this.el.remove();
  }

  private clear() {
    this.leaving = true;
    if (this.pages?.getContents().length) this.pages.destroy();
    this.leaving = false;
    this.pages = undefined;
    this.page = undefined;
    hidePreview();
    this.el.replaceChildren();
    showAddress();
  }

  /** Another program wrote the book: shows it as it is now, at the same place. */
  private reload() {
    const mounted = this.pages !== undefined;
    const focused = this.el.contains(document.activeElement);
    this.clear();
    this.docs.clear();
    this.keepSection();
    if (!mounted) return;
    this.layOut();
    if (focused) this.el.focus();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.unmount();
    this.doc.close();
  }

  focus() {
    this.el.focus();
  }

  place(): Place {
    return { page: 0, part: 0, x: 0, zoom: this.zoom, rotation: 0, cfi: this.cfi };
  }

  relayout() {}

  selectedText() {
    return null; // a page copies its own selection
  }

  get dirty() {
    return this.doc.dirty;
  }

  readonly secret = false;

  save(force: boolean) {
    return this.doc.save(force);
  }

  saveAs(path: string) {
    return this.doc.saveAs(path);
  }

  conflicts() {
    return this.doc.conflicts();
  }

  resolve(results: Result[]) {
    return this.doc.resolve(results);
  }

  takeOver(from: EpubView) {
    return this.doc.follow(from.doc);
  }

  draft() {
    return this.doc.draft();
  }

  async outline() {
    const tree = await this.doc.outline();
    return { tree, current: this.cfi ? await entryAt(this.book, tree, this.cfi, this.docs) : null };
  }

  setOutline(tree: Entry[]) {
    return this.doc.setOutline(tree);
  }

  /** A bookmark at the top of the page: its element gets an invisible id when saved. */
  async newEntry(): Promise<Entry> {
    if (!this.cfi) throw new Error("The page is not ready");
    const { index, anchor } = this.book.resolveCFI(this.cfi);
    const doc = await sectionDoc(this.book, this.docs, index);
    const range = (anchor as (doc: Document) => Range)(doc);
    const { id: path, cfi: base } = this.book.sections[index];
    const element = topElement(doc, range);
    if (!element) return { title: "Bookmark", href: path, children: [] };
    const words = element.textContent!.replace(/\s+/g, " ").trim().normalize("NFC");
    const title = words.length > 60 ? `${words.slice(0, 60).trimEnd()}…` : words || "Bookmark";
    const steps = stepsTo(element);
    const own = element.getAttribute("id");
    const id = own || anchorId(doc, steps);
    const at = doc.createRange();
    at.selectNodeContents(element);
    const start = textRange(at) ?? at;
    start.collapse(true);
    return {
      title,
      href: `${path}#${id}`,
      cfi: CFI.joinIndir(base, CFI.fromRange(start)),
      anchor: own ? undefined : { path, steps, id },
      children: [],
    };
  }

  visit({ cfi, href }: Entry) {
    const target = cfi ? this.book.resolveCFI(cfi) : href ? this.book.resolveHref(href) : null;
    if (target) this.jump(target);
  }

  find(query: string, status: (text: string) => void) {
    this.endFind();
    const from = this.cfi ? this.book.resolveCFI(this.cfi).index : 0;
    const search: Search<Match> = new Search<Match>({
      count: this.book.sections.length,
      from,
      find: (index) => this.matchesIn(index, query),
      ahead: ({ cfi }) => !this.cfi || CFI.compare(CFI.collapse(cfi), CFI.collapse(this.cfi)) >= 0,
      show: (go) => {
        const match = search.current;
        if (go && match && !this.onScreen(match.cfi)) this.jump(this.book.resolveCFI(match.cfi));
        this.draw();
      },
      status,
    });
    this.search = search;
    void search.run();
  }

  findStep(by: number) {
    this.search?.step(by);
  }

  endFind() {
    this.search?.cancel();
    this.search = undefined;
    this.draw();
  }

  private onScreen(cfi: string) {
    return !!this.cfi && CFI.compare(CFI.collapse(cfi), CFI.collapse(this.cfi)) >= 0
      && CFI.compare(CFI.collapse(cfi, true), CFI.collapse(this.cfi, true)) <= 0;
  }

  private async matchesIn(index: number, query: string): Promise<Match[]> {
    const section = this.book.sections[index];
    if (section.linear === "no") return [];
    // Let the page repaint and take input between sections.
    await new Promise((resolve) => setTimeout(resolve));
    try {
      const doc = await sectionDoc(this.book, this.docs, index);
      const walker = doc.createTreeWalker(doc.querySelector("body") ?? doc.documentElement, NodeFilter.SHOW_TEXT);
      const nodes: { node: Node; at: number }[] = [];
      let text = "";
      let block: Element | null = null;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement!.closest("script,style")) continue;
        const parent = node.parentElement!.closest(BLOCKS);
        const broken = (node.previousSibling as Element | null)?.localName === "br";
        if (parent !== block || broken) text += "\n";
        block = parent;
        nodes.push({ node, at: text.length });
        text += node.textContent;
      }
      const point = (offset: number, end: boolean): [Node, number] => {
        let i = nodes.length - 1;
        while (i > 0 && (end ? nodes[i].at >= offset : nodes[i].at > offset)) i--;
        return [nodes[i].node, offset - nodes[i].at];
      };
      return findAll(text, query).map(([start, end]) => {
        const range = doc.createRange();
        range.setStart(...point(start, false));
        range.setEnd(...point(end, true));
        return { index, cfi: CFI.joinIndir(section.cfi, CFI.fromRange(range)) };
      });
    } catch (error) {
      console.warn(error);
      return [];
    }
  }

  highlight(withNote: boolean) {
    const page = this.page;
    const selection = page?.doc.getSelection();
    if (!page || !selection || selection.isCollapsed) return;
    const range = textRange(selection.getRangeAt(0));
    if (!range) return;
    const cfi = CFI.joinIndir(this.book.sections[page.index].cfi, CFI.fromRange(range));
    const text = selection.toString().replace(/\s+/g, " ").trim().normalize("NFC");
    const add = (note: string) => {
      selection.removeAllRanges();
      void this.change(this.doc.add({ cfi, text, note }));
    };
    if (withNote) openEditor("", add, () => this.el.focus());
    else add("");
  }

  editNote() {
    const mark = this.selected && this.doc.current(this.selected);
    if (!mark) return;
    openEditor(mark.note, (note) => {
      if (note !== mark.note) void this.change(this.doc.setNote(mark, note));
    }, () => this.el.focus());
  }

  deleteSelected() {
    if (this.selected) this.remove(this.selected);
  }

  private remove(mark: Mark) {
    hidePreview();
    void this.change(this.doc.remove(mark));
  }

  async highlights(): Promise<Row[]> {
    return this.doc.marks().sort(order).map((mark) => ({
      text: () => mark.text,
      note: mark.note,
      go: () => this.jump(this.book.resolveCFI(mark.cfi)),
      remove: () => this.remove(mark),
    }));
  }

  /** Shows a change once it is made. */
  private async change(made: Promise<void>) {
    try {
      await made;
    } catch (error) {
      return this.onError(String(error));
    }
    this.draw();
  }

  private draw() {
    // It may have another key by now, or be gone.
    this.selected = this.selected && this.doc.current(this.selected);
    const page = this.page;
    if (!page) return;
    for (const key of page.drawn) page.overlayer.remove(key);
    page.drawn = [];
    const add = (key: string, cfi: string, draw: typeof paint, options?: { selected: boolean }) => {
      try {
        const { index, anchor } = this.book.resolveCFI(cfi);
        if (index !== page.index || typeof anchor !== "function") return;
        const range = anchor(page.doc) as Range;
        const boxes = { getClientRects: () => textRects(range) } as unknown as Range;
        page.overlayer.add(key, boxes, draw, options);
        page.drawn.push(key);
      } catch (error) {
        console.warn(error); // the text it pointed at is gone
      }
    };
    // Matches first, so that a click goes to a highlight under one.
    this.search?.units[page.index]?.forEach((match, i) =>
      add(`find-${i}`, match.cfi, paintMatch, { selected: match === this.search!.current }));
    for (const { key, cfi } of this.doc.marks()) add(key, cfi, paint, { selected: key === this.selected?.key });
  }

  private markAt({ clientX: x, clientY: y }: MouseEvent): Mark | undefined {
    const [key] = this.page?.overlayer.hitTest({ x, y }) ?? [];
    return key === undefined ? undefined : this.doc.marks().find((mark) => mark.key === key);
  }

  private start(): Anchor {
    return { index: Math.max(0, this.book.sections.findIndex((s) => s.linear !== "no")) };
  }

  private goto(target: Anchor) {
    return this.pages?.goTo(target).catch((error) => this.onError(String(error)));
  }

  private jump(target: Anchor) {
    if (this.cfi) this.history.jump(this.cfi);
    this.goto(target);
  }

  turn(step: number) {
    const forward = step > 0 !== (this.book.dir === "rtl");
    void (forward ? this.pages?.next() : this.pages?.prev());
  }

  first() {
    this.jump(this.start());
  }

  last() {
    const index = this.book.sections.map((s) => s.linear !== "no").lastIndexOf(true);
    this.jump({ index, anchor: () => 1 });
  }

  back() {
    const to = this.cfi && this.history.back(this.cfi);
    if (to) this.goto(this.book.resolveCFI(to));
  }

  forward() {
    const to = this.cfi && this.history.forward(this.cfi);
    if (to) this.goto(this.book.resolveCFI(to));
  }

  /** Changes the text size; the paginator keeps the current text on screen. */
  zoomBy(factor: number) {
    const zoom = Math.max(MIN_ZOOM, Math.min(this.zoom * factor, MAX_ZOOM));
    if (zoom === this.zoom) return;
    this.zoom = zoom;
    const [page] = this.pages?.getContents() ?? [];
    if (page) {
      this.resize(page.doc);
      this.pages!.render();
    }
    this.onMove();
  }

  private resize(doc: Document) {
    const root = doc.documentElement;
    let base = this.baseSize.get(doc);
    if (base === undefined) {
      base = parseFloat(doc.defaultView!.getComputedStyle(root).fontSize);
      this.baseSize.set(doc, base);
    }
    root.style.setProperty("--folium-zoom", String(this.zoom));
    root.style.setProperty("font-size", `${base * this.zoom}px`, "important");
  }

  /** Runs for every page the paginator loads, before it is laid out. */
  private prepare({ doc, index }: { doc: Document; index: number }) {
    this.resize(doc);
    for (const type of FORWARDED) {
      doc.addEventListener(type, (e) => {
        const Copy = e.type.startsWith("key") ? KeyboardEvent : e.type === "wheel" ? WheelEvent : MouseEvent;
        const copy = new (Copy as unknown as typeof Event)(e.type, e);
        if (copy instanceof MouseEvent) {
          // The app works in window coordinates, not those of the page frame.
          const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
          const { clientX, clientY } = e as MouseEvent;
          Object.defineProperties(copy, { clientX: { value: frame.left + clientX }, clientY: { value: frame.top + clientY } });
        }
        if (!this.el.dispatchEvent(copy)) e.preventDefault();
      }, { passive: false });
    }
    const linkAt = (e: Event) => {
      const a = (e.target as Element).closest?.("a");
      const raw = a?.getAttribute("href") ?? a?.getAttributeNS("http://www.w3.org/1999/xlink", "href");
      if (!raw) return;
      // Resolving is for paths inside the book only: it drops the query of a web address.
      const external = this.book.isExternal(raw);
      return { href: external ? raw : this.book.sections[index].resolveHref(raw), external };
    };
    const follow = (e: MouseEvent) => {
      const link = linkAt(e);
      if (link) e.preventDefault(); // a page must never navigate or open a window by itself
      if (e.type !== "click" || !doc.getSelection()!.isCollapsed) return;
      const mark = this.markAt(e);
      if (mark?.key !== this.selected?.key) {
        this.selected = mark;
        this.draw();
      }
      if (e.ctrlKey && mark?.note && !link?.external) {
        hidePreview();
        openNote(mark.note, () => this.el.focus());
      } else if (!link) return;
      else if (!link.external) {
        const target = this.book.resolveHref(link.href);
        if (target) this.jump(target);
      } else if (e.ctrlKey) {
        void invoke("open_link", { url: link.href }).catch((error) => this.onError(String(error)));
      }
    };
    doc.addEventListener("click", follow);
    doc.addEventListener("auxclick", follow);
    doc.addEventListener("mouseover", (e) => {
      const link = linkAt(e);
      showAddress(link?.external ? link.href : null);
    });
    doc.addEventListener("mousemove", (e) => {
      const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
      const note = e.buttons === 0 ? this.markAt(e)?.note : undefined;
      showPreview(note, frame.left + e.clientX, frame.top + e.clientY);
    });
    doc.documentElement.addEventListener("mouseleave", () => {
      showAddress();
      hidePreview();
    });
  }
}
