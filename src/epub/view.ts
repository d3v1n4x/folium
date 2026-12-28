import { invoke } from "@tauri-apps/api/core";
import { type Anchor, EPUB } from "../../vendor/foliate-js/epub.js";
import * as CFI from "../../vendor/foliate-js/epubcfi.js";
import { Overlayer } from "../../vendor/foliate-js/overlayer.js";
import "../../vendor/foliate-js/paginator.js";
import { BlobReader, BlobWriter, configure, TextWriter, ZipReader } from "../../vendor/foliate-js/vendor/zip.js";
import { showAddress } from "../address";
import { type Highlights, hidePreview, showPreview, startCursor } from "../annotations";
import { History } from "../history";
import { openEditor, openNote } from "../palette";
import type { Place, Viewer } from "../viewer";
import { chapterAt, textRange, textRects } from "./marks";
import { hasDrm, scalable, scalableMarkup } from "./book";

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
interface Stored { cfi: string; text: string; note: string }
interface Mark extends Stored { id: number }
/** What the tabs on one book share: its highlights and whether they are saved. */
interface Shared {
  path: string;
  hash: string;
  refs: number;
  dirty: boolean;
  marks: Mark[];
  nextId: number;
}
const books = new Map<string, Shared>();

async function share(path: string): Promise<Shared> {
  const key = path.toLowerCase();
  if (!books.has(key)) {
    const { hash, highlights } = await invoke<{ hash: string; highlights: Stored[] }>("book_highlights", { path });
    const marks = highlights.map((mark, id) => ({ ...mark, id }));
    // Another tab may have loaded it in the meantime.
    if (!books.has(key)) books.set(key, { path, hash, refs: 0, dirty: false, marks, nextId: marks.length });
  }
  return books.get(key)!;
}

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

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
/** Events inside a page do not reach the app's listeners, so they are repeated on the view. */
const FORWARDED = ["keydown", "keyup", "mousedown", "mouseup", "wheel", "contextmenu"];

async function readBook(path: string): Promise<EPUB> {
  const data = await invoke<ArrayBuffer>("read_file", { path });
  configure({ useWebWorkers: false });
  const entries = await new ZipReader(new BlobReader(new Blob([data]))).getEntries();
  const files = new Map(entries.map((entry) => [entry.filename, entry]));
  const loadText = async (name: string) => (await files.get(name)?.getData<string>(new TextWriter())) ?? null;
  const loadBlob = async (name: string, type?: string) =>
    (await files.get(name)?.getData<Blob>(new BlobWriter(type))) ?? null;
  const getSize = (name: string) => files.get(name)?.uncompressedSize ?? 0;

  if (files.has("META-INF/rights.xml") || hasDrm((await loadText("META-INF/encryption.xml")) ?? "")) {
    throw new Error("DRM-protected EPUB is not supported");
  }
  const book = await new EPUB({ loadText, loadBlob, getSize }).init();
  if (!book.sections.length) throw new Error("This EPUB has no pages");
  book.transformTarget.addEventListener("data", (e) => {
    const { detail } = e as CustomEvent<{ data: unknown; type: string }>;
    const transform =
      detail.type === "text/css" ? scalable : /x?html/.test(detail.type) ? scalableMarkup : undefined;
    if (!transform) return;
    detail.data = Promise.resolve(detail.data).then((data) => (typeof data === "string" ? transform(data) : data));
  });
  return book;
}

/** Two pages of one EPUB side by side. The position is the CFI of what is on screen. */
export class EpubView implements Viewer {
  readonly el = document.createElement("div");
  private readonly history = new History<string>();
  private pages?: Paginator;
  private cfi?: string;
  private zoom = 1;
  /** The book's own root font size in each loaded page. */
  private readonly baseSize = new WeakMap<Document, number>();
  onMove = () => {};
  /** Called after a book got or lost unsaved changes. */
  static onDirty = () => {};
  private selected?: number;
  /** The loaded section and the layer its highlights are drawn on. */
  private page?: Loaded & { overlayer: Overlayer; drawn: number[] };

  private constructor(
    private readonly book: EPUB,
    private readonly shared: Shared,
    private readonly onError: (message: string) => void,
  ) {
    shared.refs++;
    this.el.className = "epub";
    this.el.tabIndex = -1;
  }

  static async open(path: string, onError: (message: string) => void): Promise<EpubView> {
    const book = await readBook(path);
    return new EpubView(book, await share(path), onError);
  }

  mount(parent: HTMLElement, place: Place = this.place()) {
    this.zoom = place.zoom;
    this.cfi = place.cfi ?? undefined;
    parent.append(this.el);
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
    this.el.focus();
    this.goto(this.cfi ? this.book.resolveCFI(this.cfi) : this.start());
  }

  /** A page frame cannot leave the document and come back, so the paginator is rebuilt on every mount. */
  unmount() {
    if (this.pages?.getContents().length) this.pages.destroy();
    this.pages = undefined;
    this.page = undefined;
    hidePreview();
    this.el.replaceChildren();
    this.el.remove();
    showAddress();
  }

  close() {
    this.unmount();
    if (--this.shared.refs === 0) books.delete(this.shared.path.toLowerCase());
    this.book.destroy();
  }

  place(): Place {
    return { page: 0, part: 0, x: 0, zoom: this.zoom, rotation: 0, cfi: this.cfi };
  }

  relayout() {}

  selectedText() {
    return null; // a page copies its own selection
  }

  get dirty() {
    return this.shared.dirty;
  }

  async save() {
    const { path, hash, marks, dirty } = this.shared;
    if (!dirty) return;
    const highlights = marks.map(({ cfi, text, note }) => ({ cfi, text, note }));
    await invoke("save_highlights", { path, hash, highlights });
    this.shared.dirty = false;
    EpubView.onDirty();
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
      this.shared.marks.push({ id: this.shared.nextId++, cfi, text, note });
      this.changed();
    };
    if (withNote) openEditor("", add, () => this.el.focus());
    else add("");
  }

  editNote() {
    const mark = this.shared.marks.find((m) => m.id === this.selected);
    if (!mark) return;
    openEditor(mark.note, (note) => {
      if (note === mark.note) return;
      mark.note = note;
      this.changed();
    }, () => this.el.focus());
  }

  deleteSelected() {
    const i = this.shared.marks.findIndex((m) => m.id === this.selected);
    if (i < 0) return;
    this.selected = undefined;
    hidePreview();
    this.shared.marks.splice(i, 1);
    this.changed();
  }

  async highlights(): Promise<Highlights> {
    const marks = [...this.shared.marks].sort((a, b) => CFI.compare(a.cfi, b.cfi));
    const docs = new Map<number, Promise<Document>>();
    const rows = await Promise.all(marks.map(async (mark) => ({
      where: await chapterAt(this.book, mark.cfi, docs),
      text: mark.text,
      note: mark.note,
      go: () => this.jump(this.book.resolveCFI(mark.cfi)),
    })));
    // Before, on or after the two pages on screen.
    const sides = marks.map(({ cfi }) => {
      if (!this.cfi || CFI.compare(CFI.collapse(cfi, true), CFI.collapse(this.cfi)) <= 0) return this.cfi ? -1 : 1;
      return CFI.compare(CFI.collapse(cfi), CFI.collapse(this.cfi, true)) >= 0 ? 1 : 0;
    });
    return { rows, start: startCursor(marks.findIndex((m) => m.id === this.selected), sides) };
  }

  private changed() {
    this.shared.dirty = true;
    this.draw();
    EpubView.onDirty();
  }

  private draw() {
    const page = this.page;
    if (!page) return;
    for (const id of page.drawn) page.overlayer.remove(id);
    page.drawn = [];
    for (const { id, cfi } of this.shared.marks) {
      try {
        const { index, anchor } = this.book.resolveCFI(cfi);
        if (index !== page.index || typeof anchor !== "function") continue;
        const range = anchor(page.doc) as Range;
        const boxes = { getClientRects: () => textRects(range) } as unknown as Range;
        page.overlayer.add(id, boxes, paint, { selected: id === this.selected });
        page.drawn.push(id);
      } catch (error) {
        console.warn(error); // the text it pointed at is gone
      }
    }
  }

  private markAt({ clientX: x, clientY: y }: MouseEvent): Mark | undefined {
    const [id] = this.page?.overlayer.hitTest({ x, y }) ?? [];
    return this.shared.marks.find((m) => m.id === id);
  }

  private start(): Anchor {
    return { index: Math.max(0, this.book.sections.findIndex((s) => s.linear !== "no")) };
  }

  private goto(target: Anchor) {
    this.pages?.goTo(target).catch((error) => this.onError(String(error)));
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
        if (!this.el.dispatchEvent(new (Copy as unknown as typeof Event)(e.type, e))) e.preventDefault();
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
      if (mark?.id !== this.selected) {
        this.selected = mark?.id;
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
