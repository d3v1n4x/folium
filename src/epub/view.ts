import { invoke } from "@tauri-apps/api/core";
import { type Anchor, EPUB } from "../../vendor/foliate-js/epub.js";
import * as CFI from "../../vendor/foliate-js/epubcfi.js";
import "../../vendor/foliate-js/paginator.js";
import { BlobReader, BlobWriter, configure, TextWriter, ZipReader } from "../../vendor/foliate-js/vendor/zip.js";
import { showAddress } from "../address";
import { History } from "../history";
import type { Place, Viewer } from "../viewer";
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

  private constructor(private readonly book: EPUB, private readonly onError: (message: string) => void) {
    this.el.className = "epub";
    this.el.tabIndex = -1;
  }

  static async open(path: string, onError: (message: string) => void): Promise<EpubView> {
    return new EpubView(await readBook(path), onError);
  }

  mount(parent: HTMLElement, place: Place = this.place()) {
    this.zoom = place.zoom;
    this.cfi = place.cfi ?? undefined;
    parent.append(this.el);
    const pages = document.createElement("foliate-paginator") as Paginator;
    this.pages = pages;
    pages.addEventListener("load", (e) => this.prepare((e as CustomEvent<{ doc: Document; index: number }>).detail));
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
    this.el.replaceChildren();
    this.el.remove();
    showAddress();
  }

  close() {
    this.unmount();
    this.book.destroy();
  }

  place(): Place {
    return { page: 0, part: 0, x: 0, zoom: this.zoom, rotation: 0, cfi: this.cfi };
  }

  relayout() {}

  selectedText() {
    return null; // a page copies its own selection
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
      if (!link) return;
      e.preventDefault(); // a page must never navigate or open a window by itself
      if (e.type !== "click" || !doc.getSelection()!.isCollapsed) return;
      if (!link.external) {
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
    doc.documentElement.addEventListener("mouseleave", () => showAddress());
  }
}
