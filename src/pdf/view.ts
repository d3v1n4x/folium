import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { showAddress } from "../address";
import { hidePreview, type Row, showPreview } from "../annotations";
import { type Entry, flatten } from "../bookmarks";
import { History } from "../history";
import type { Result } from "../merge";
import { askPassword, openEditor, openNote } from "../palette";
import { Search } from "../search";
import { type Book, NO_PASSWORD, type Place } from "../viewer";
import type { Mark } from "./changes";
import { LOCKED, PdfDocument, type Target } from "./document";
import {
  GAP, type Layout, layout, pageNumber, rotated, type Rotation, scrollFor, type Spot, spotAt, unrotate, visible,
} from "./layout";
import { inQuad, type Line, onText, type Position, type Quad, quadsBetween, textBetween, words } from "./text";

interface Link { rect: [number, number, number, number]; page: number; top: number; url: string | null }
/** `[left, top, right, bottom]` in points from the page's top left. */
type Rect = [number, number, number, number];
interface Listed { page: number; id: number; rect: Rect; note: string }
interface Match { page: number; quads: Quad[] }
/** `turn` holds the upright bitmap and text, and is rotated as a whole inside `el`. */
interface PageView {
  el: HTMLDivElement;
  turn: HTMLDivElement;
  canvas: HTMLCanvasElement;
  layer: HTMLDivElement | null;
  /** A box over each highlight: tinted when inverted, outlined when selected. */
  outline: HTMLDivElement;
  /** A box over each search match. */
  found: HTMLDivElement;
  rendered: string;
  /** Its text, links and highlights were asked for. */
  asked: boolean;
}

/** Pages kept rendered above and below the visible ones. */
const NEIGHBOURS = 2;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 8;
/** Pixels a press may move and still be a click. */
const DRAG = 4;
/** Shown while the PDF has a password. */
const LOCK = `<svg viewBox="0 0 10 13"><path d="M1 6h8v6H1zM3 6V3.5a2 2 0 0 1 4 0V6" /></svg>`;
const measure = document.createElement("canvas").getContext("2d")!;

/** A box over one quad of a page shown at `scale`. */
function quadBox([ulx, uly, urx, ury, llx, lly]: Quad, scale: number) {
  const box = document.createElement("div");
  const width = Math.hypot(urx - ulx, ury - uly) * scale;
  const height = Math.hypot(llx - ulx, lly - uly) * scale;
  box.style.cssText = `font-size:${height}px;left:${ulx * scale}px;top:${uly * scale}px;width:${width}px;height:${height}px;transform:rotate(${Math.atan2(ury - uly, urx - ulx)}rad)`;
  return box;
}

/** Opens the document, asking for its password when it has one that is not known. */
async function openDocument(path: string): Promise<PdfDocument> {
  const name = path.split(/[\\/]/).pop()!;
  let doc: PdfDocument | undefined;
  /** What is wrong with a password; nothing once the document is open. */
  const attempt = async (password?: string) => {
    try {
      doc = await PdfDocument.open(path, password);
    } catch (error) {
      if (error !== LOCKED) throw error;
      return `Wrong password for ${name}`;
    }
  };
  if (await attempt()) {
    const before = document.activeElement as HTMLElement | null;
    await askPassword(`Password for ${name}`, true, attempt, () => before?.focus());
  }
  if (!doc) throw NO_PASSWORD;
  return doc;
}

/** Continuous vertical scroll over one PDF; only the pages near the viewport exist in the DOM. */
export class PdfView implements Book {
  /** Called after a document got or lost unsaved changes. */
  static onDirty = () => {};
  private readonly marks = new Map<number, Mark[]>();
  /** Counts the changes to each page, so that its bitmap is drawn again. */
  private readonly versions = new Map<number, number>();
  private selected?: Target;
  readonly el = document.createElement("div");
  readonly layer = document.createElement("div");
  private readonly content = document.createElement("div");
  /** "current / total", over the bottom right corner. */
  private readonly counter = document.createElement("div");
  /** The current number, which can be typed over to jump. */
  private readonly number = document.createElement("input");
  private readonly total = document.createTextNode("");
  private typing = false;
  private readonly views = new Map<number, PageView>();
  /** Of the pages in `views`, and after `unmount` of the last ones there. */
  private readonly texts = new Map<number, Line[]>();
  private readonly links = new Map<number, Link[]>();
  history = new History<Spot>();
  private layout?: Layout;
  private width = 0;
  private zoom = 1;
  private rotation: Rotation = 0;
  private x = 0;
  private spot: Spot = { page: 0, part: 0 };
  /** Called after the place changed. */
  onMove = () => {};
  private busy = false;
  private closed = false;
  private frame = 0;
  /** Reports that what is visible is drawn. */
  private drawn = () => {};
  /** The last press moved the page, so the click that follows it does nothing. */
  private dragged = false;
  /** Ends the drag under way. */
  private release = () => {};
  private mounted = new AbortController();
  private search?: Search<Match>;
  private readonly resize = new ResizeObserver(() => this.relayout());

  private constructor(private readonly doc: PdfDocument, private readonly onError: (message: string) => void) {
    doc.onDirty = () => {
      this.showLock();
      PdfView.onDirty();
    };
    doc.onReload = (resized) => this.reload(resized);
    this.el.className = "scroll";
    this.el.tabIndex = -1;
    this.content.className = "pages";
    this.counter.className = "counter";
    this.number.inputMode = "numeric";
    this.number.tabIndex = -1;
    this.total.data = ` / ${this.pageCount}`;
    this.counter.append(this.number, this.total);
    this.counter.insertAdjacentHTML("beforeend", LOCK);
    this.showLock();
    this.listenToNumber();
    this.el.append(this.content);
    this.layer.className = "view";
    this.layer.append(this.el, this.counter);
    this.el.addEventListener("scroll", () => {
      if (this.layout) this.track();
      showAddress(); // the link may have moved away from the pointer
      hidePreview();
      this.schedule();
      this.onMove();
    });
    this.el.addEventListener("mousemove", (e) => {
      const link = e.buttons === 0 ? this.linkAt(e) : undefined;
      this.el.classList.toggle("on-link", link !== undefined);
      // Whether a press here selects text or grabs the page.
      if (e.buttons === 0) this.el.classList.toggle("on-text", this.overText(e));
      showAddress(link?.url);
      showPreview(e.buttons === 0 ? this.markAt(e)?.mark.note : undefined, e.clientX, e.clientY);
    });
    this.el.addEventListener("mouseleave", () => {
      showAddress();
      hidePreview();
    });
    this.el.addEventListener("mousedown", (e) => this.press(e));
    this.el.addEventListener("click", (e) => {
      if (this.dragged || !getSelection()!.isCollapsed) return;
      const link = this.linkAt(e);
      const hit = this.markAt(e);
      this.select(hit && this.doc.target(hit.page, hit.mark.id));
      if (e.ctrlKey && hit?.mark.note && !link?.url) {
        hidePreview();
        openNote(hit.mark.note, () => this.el.focus());
      } else if (!link) return;
      else if (link.url === null) this.follow(link);
      else if (e.ctrlKey) void invoke("open_link", { url: link.url }).catch((error) => this.onError(String(error)));
    });
  }

  /** With a `draft` the tab slept with unsaved changes, which come back. */
  static async open(path: string, onError: (message: string) => void, draft?: string): Promise<PdfView> {
    const doc = await openDocument(path);
    try {
      if (draft !== undefined) await doc.wake(draft);
    } catch (error) {
      doc.close();
      throw error;
    }
    return new PdfView(doc, onError);
  }

  mount(parent: HTMLElement, place: Place = this.place()) {
    this.zoom = place.zoom;
    this.rotation = place.rotation;
    this.x = place.x;
    this.spot = { page: place.page, part: place.part };
    parent.append(this.layer);
    this.relayout();
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.update(); // no frame is waited for
    this.resize.observe(this.el);
    this.mounted = new AbortController();
    // Also a press that would not move the focus, such as on a scrollbar.
    addEventListener("mousedown", (e) => {
      if (this.typing && e.target !== this.number) this.el.focus();
    }, { capture: true, signal: this.mounted.signal });
    this.el.focus();
    return new Promise<void>((resolve) => (this.drawn = resolve));
  }

  /** Takes the view off screen and frees its bitmaps; the document stays open. */
  unmount() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.resize.disconnect();
    this.release();
    this.mounted.abort();
    this.typing = false;
    this.layer.remove();
    showAddress();
    hidePreview();
    for (const [n, view] of this.views) this.drop(n, view);
    this.layout = undefined;
    this.width = 0;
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

  get dirty() {
    return this.doc.dirty;
  }

  get secret() {
    return this.doc.secret;
  }

  private showLock() {
    this.counter.classList.toggle("locked", this.doc.locked);
  }

  /** Removes the password, or asks for a new one when there is none. */
  switchPassword(): Promise<void> {
    if (this.doc.locked) return this.doc.protect(null);
    return askPassword("New password", false, async (typed) => {
      if (!typed) return;
      try {
        await this.doc.protect(typed);
      } catch (error) {
        return String(error);
      }
    }, () => this.el.focus());
  }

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

  takeOver(from: PdfView) {
    return this.doc.follow(from.doc);
  }

  draft() {
    return this.doc.draft();
  }

  /** The document was loaded again: shows what it holds now. */
  private reload(resized: boolean) {
    for (const n of [...this.marks.keys()]) if (!this.views.has(n) && n !== this.selected?.page) this.marks.delete(n);
    if (resized) {
      this.total.data = ` / ${this.pageCount}`;
      this.spot = { ...this.spot, page: Math.min(this.spot.page, this.pageCount - 1) };
      this.texts.clear();
      this.links.clear();
      for (const [n, view] of this.views) this.drop(n, view);
      this.width = 0;
      if (this.layout) this.relayout();
    }
    for (const n of this.views.keys()) this.changed(n);
    for (const n of this.marks.keys()) void this.loadMarks(n);
  }

  async highlights(): Promise<Row[]> {
    const list = await invoke<Listed[]>("highlight_list", { id: this.doc.id });
    /** The texts of the pages looked at so far. */
    const pages = new Map<number, Promise<Record<number, string>>>();
    const textsOf = (page: number) => {
      if (!pages.has(page)) {
        pages.set(page, invoke<Record<number, string>>("highlight_texts", { id: this.doc.id, page }).catch((error) => {
          if (!this.closed) this.onError(`Page ${page + 1}: ${error}`);
          return {};
        }));
      }
      return pages.get(page)!;
    };
    const targets = list.map(({ page, id }) => this.doc.target(page, id));
    return list.map(({ page, id, rect, note }, i) => ({
      text: async () => (await textsOf(page))[id]?.normalize("NFC") ?? "",
      note,
      go: () => this.reveal(page, rect),
      remove: () => this.remove(targets[i]),
    }));
  }

  /** Where a part of a page lies in the scrolled content. */
  private placeRect(n: number, [x0, y0, x1, y1]: Rect) {
    if (!this.layout) return;
    const box = this.layout.boxes[n];
    const scale = this.layout.scales[n];
    const a = rotated(x0 * scale, y0 * scale, box.width, box.height, this.rotation);
    const b = rotated(x1 * scale, y1 * scale, box.width, box.height, this.rotation);
    const left = (this.layout.width - box.width) / 2;
    return {
      left: left + Math.min(a[0], b[0]),
      right: left + Math.max(a[0], b[0]),
      top: box.top + Math.min(a[1], b[1]),
      bottom: box.top + Math.max(a[1], b[1]),
    };
  }

  /** Jumps so that a part of a page is a quarter down the window. */
  private reveal(page: number, rect: Rect) {
    const at = this.placeRect(page, rect);
    if (!at) return;
    const box = this.layout!.boxes[page];
    const offset = Math.max(0, at.top - box.top - this.el.clientHeight / 4);
    this.jump(page, offset / (box.height + GAP));
    if (at.left < this.el.scrollLeft || at.right > this.el.scrollLeft + this.el.clientWidth) {
      this.el.scrollLeft = at.left - this.el.clientWidth / 4;
    }
  }

  private onScreen(page: number, rect: Rect) {
    const at = this.placeRect(page, rect);
    const { scrollTop: top, scrollLeft: left, clientWidth, clientHeight } = this.el;
    return !!at && at.top >= top && at.bottom <= top + clientHeight && at.left >= left && at.right <= left + clientWidth;
  }

  async outline() {
    const tree = await this.doc.outline();
    // The one that starts nearest before, however the entries are ordered.
    let current: Entry | null = null;
    for (const { entry } of flatten(tree)) {
      if (entry.page != null && entry.page <= this.page && entry.page >= (current?.page ?? 0)) current = entry;
    }
    return { tree, current };
  }

  setOutline(tree: Entry[]) {
    return this.doc.setOutline(tree);
  }

  async newEntry(): Promise<Entry> {
    return { title: `Page ${this.page + 1}`, page: this.page, open: true, children: [] };
  }

  visit({ page, top }: Entry) {
    if (page == null || !this.layout) return;
    // As for a link: on a turned page that height is not a vertical position any more.
    const offset = this.rotation === 0 ? (top ?? 0) * this.layout.scales[page] : 0;
    this.jump(page, offset / (this.layout.boxes[page].height + GAP));
  }

  find(query: string, status: (text: string) => void) {
    this.endFind();
    const rectOf = ({ quads }: Match): Rect => {
      const xs = quads.flatMap(([ulx, , urx, , llx]) => [ulx, urx, llx]);
      const ys = quads.flatMap(([, uly, , ury, , lly]) => [uly, ury, lly]);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    };
    const search: Search<Match> = new Search<Match>({
      count: this.pageCount,
      from: this.page,
      find: async (page) => {
        try {
          const found = await invoke<Quad[][]>("page_find", { id: this.doc.id, page, query });
          return found.map((quads) => ({ page, quads }));
        } catch (error) {
          if (!this.closed) this.onError(`Page ${page + 1}: ${error}`);
          return [];
        }
      },
      ahead: (match) => (this.placeRect(match.page, rectOf(match))?.top ?? 0) >= this.el.scrollTop,
      show: (go) => {
        const match = search.current;
        if (go && match && !this.onScreen(match.page, rectOf(match))) this.reveal(match.page, rectOf(match));
        for (const n of this.views.keys()) this.drawFound(n);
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
    for (const n of this.views.keys()) this.drawFound(n);
  }

  private drawFound(n: number) {
    const view = this.views.get(n);
    if (!view || !this.layout) return;
    const scale = this.layout.scales[n];
    const matches = this.search?.units[n] ?? [];
    view.found.replaceChildren(...matches.flatMap((match) => match.quads.map((quad) => {
      const box = quadBox(quad, scale);
      box.classList.toggle("current", match === this.search!.current);
      return box;
    })));
  }

  /** Highlights the selected text, after asking for its note when wanted. */
  highlight(withNote: boolean) {
    const range = this.selection();
    if (!range) return;
    const pages = quadsBetween(this.texts, range.from, range.to);
    if (!pages.size) return;
    const add = (note: string) => {
      getSelection()!.removeAllRanges();
      for (const [page, quads] of pages) {
        void this.change(page, this.doc.add(page, quads, note));
        note = ""; // a selection over several pages keeps its note on the first
      }
    };
    if (withNote) openEditor("", add, () => this.el.focus());
    else add("");
  }

  editNote() {
    const at = this.selected;
    const mark = at && this.marks.get(at.page)?.find((m) => m.id === at.id);
    if (!mark) return;
    openEditor(mark.note, (note) => {
      if (note !== mark.note) void this.change(at.page, this.doc.setNote(at, mark.quads, note));
    }, () => this.el.focus());
  }

  deleteSelected() {
    if (this.selected) this.remove(this.selected);
  }

  private remove(target: Target) {
    if (this.selected?.page === target.page && this.selected.id === target.id) this.select(undefined);
    hidePreview();
    void this.change(target.page, this.doc.remove(target));
  }

  /** Shows a change to a page once it is made. */
  private async change(page: number, made: Promise<void>) {
    try {
      await made;
    } catch (error) {
      return this.onError(String(error));
    }
    this.changed(page);
    await this.loadMarks(page);
  }

  private changed(page: number) {
    this.versions.set(page, (this.versions.get(page) ?? 0) + 1);
    this.schedule();
  }

  private async loadMarks(n: number) {
    try {
      this.marks.set(n, await this.doc.marks(n));
    } catch (error) {
      if (!this.closed) this.onError(`Page ${n + 1}: ${error}`);
      return;
    }
    this.drawMarks(n);
  }

  private select(at: Target | undefined) {
    const before = this.selected;
    this.selected = at;
    if (before) this.drawMarks(before.page);
    if (at) this.drawMarks(at.page);
  }

  private drawMarks(n: number) {
    const view = this.views.get(n);
    if (!view || !this.layout) return;
    const scale = this.layout.scales[n];
    const selected = this.selected?.page === n ? this.selected.id : undefined;
    const marks = this.marks.get(n) ?? [];
    view.outline.replaceChildren(...marks.flatMap((mark) => mark.quads.map((quad) => {
      const box = quadBox(quad, scale);
      box.classList.toggle("selected", mark.id === selected);
      return box;
    })));
  }

  place(): Place {
    return { ...this.spot, x: this.x, zoom: this.zoom, rotation: this.rotation };
  }

  private get pageCount() {
    return this.doc.pages.length;
  }

  /** The page at the top of the view, from 0. */
  get page() {
    return this.spot.page;
  }

  /** A click on the number selects it to be typed over; Enter jumps, losing the focus cancels. */
  private listenToNumber() {
    const { number } = this;
    number.addEventListener("mousedown", (e) => {
      if (this.typing) return;
      e.preventDefault(); // it would put the caret where the click was
      number.focus();
      number.select();
    });
    number.addEventListener("focus", () => (this.typing = true));
    number.addEventListener("blur", () => {
      this.typing = false;
      this.showNumber();
    });
    number.addEventListener("input", () => {
      const digits = number.value.replace(/\D/g, "");
      if (digits !== number.value) number.value = digits;
    });
    number.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.code === "Tab") e.preventDefault();
      if (e.isComposing) return;
      if (e.code === "Escape") this.el.focus();
      else if (e.code === "Enter" || e.code === "NumpadEnter") {
        const page = pageNumber(number.value, this.pageCount);
        this.el.focus();
        if (page !== null) this.jump(page - 1);
      }
    });
    // The number lies over the pages but not inside them.
    number.addEventListener("wheel", (e) => {
      if (!e.ctrlKey) this.el.scrollBy(e.deltaX, e.deltaY);
    }, { passive: true });
  }

  private showNumber() {
    if (!this.typing) this.number.value = String(this.page + 1);
  }

  private track() {
    this.spot = spotAt(this.layout!.boxes, this.el.scrollTop);
    this.x = this.el.scrollLeft / this.layout!.width;
  }

  private overText(e: MouseEvent) {
    const at = this.pointAt(e);
    return !!at && onText(at.x, at.y, this.texts.get(at.n) ?? []);
  }

  /** Grabs the page, unless the press is on text or on a scrollbar. */
  private press(e: MouseEvent) {
    this.release();
    this.dragged = false;
    const frame = this.el.getBoundingClientRect();
    const inside = e.clientX - frame.left < this.el.clientWidth && e.clientY - frame.top < this.el.clientHeight;
    if (e.button !== 0 || !inside || this.overText(e)) return;
    e.preventDefault(); // no text selection; the focus has to be moved by hand then
    getSelection()!.removeAllRanges();
    this.el.focus();
    const { scrollLeft, scrollTop } = this.el;
    const drag = new AbortController();
    const { signal } = drag;
    this.release = () => {
      drag.abort();
      this.el.classList.remove("grabbing");
    };
    // On the window, so that the drag goes on outside the view.
    addEventListener("mousemove", (m) => {
      if (!(m.buttons & 1)) return this.release(); // released where we could not see it
      const [x, y] = [m.clientX - e.clientX, m.clientY - e.clientY];
      if (!this.dragged && Math.hypot(x, y) < DRAG) return;
      this.dragged = true;
      this.el.classList.add("grabbing");
      // Always from the start point, so that rounding does not add up.
      this.el.scrollTo(scrollLeft - x, scrollTop - y);
    }, { signal });
    addEventListener("mouseup", () => this.release(), { signal });
    addEventListener("blur", () => this.release(), { signal });
    addEventListener("wheel", () => {
      this.dragged = true; // the page moved under the pointer
      this.release();
    }, { signal, capture: true, passive: true });
  }

  /** Turns every page a quarter, clockwise for a positive step; only the view changes. */
  rotate() {
    if (!this.layout) return;
    getSelection()!.removeAllRanges();
    this.rotation = ((this.rotation + 1) % 4) as Rotation;
    this.arrange();
    this.el.scrollTop = scrollFor(this.layout.boxes, this.spot);
    this.track();
    this.schedule();
    this.onMove();
  }

  private goto(spot: Spot) {
    if (!this.layout) return;
    this.el.scrollTop = scrollFor(this.layout.boxes, spot);
    this.spot = spotAt(this.layout.boxes, this.el.scrollTop);
    this.schedule();
    this.onMove();
  }

  /** Previous or next page; not a jump. */
  turn(step: number) {
    this.goto({ page: Math.max(0, Math.min(this.spot.page + step, this.pageCount - 1)), part: 0 });
  }

  jump(page: number, part = 0) {
    this.history.jump(this.spot);
    this.goto({ page, part });
  }

  first() {
    this.jump(0);
  }

  last() {
    this.jump(this.pageCount - 1);
  }

  back() {
    const to = this.history.back(this.spot);
    if (to) this.goto(to);
  }

  forward() {
    const to = this.history.forward(this.spot);
    if (to) this.goto(to);
  }

  /** Zooms keeping the point under the mouse in place. */
  zoomBy(factor: number, clientX: number, clientY: number) {
    const zoom = Math.max(MIN_ZOOM, Math.min(this.zoom * factor, MAX_ZOOM));
    if (!this.layout || zoom === this.zoom) return;
    const frame = this.el.getBoundingClientRect();
    const [x, y] = [clientX - frame.left, clientY - frame.top];
    const [n] = visible(this.layout.boxes, this.el.scrollTop + y, 0);
    const left = (layout: Layout) =>
      Math.max(0, (this.el.clientWidth - layout.width) / 2) + (layout.width - layout.boxes[n].width) / 2;
    const box = this.layout.boxes[n];
    const partX = (this.el.scrollLeft + x - left(this.layout)) / box.width;
    const partY = (this.el.scrollTop + y - box.top) / box.height;
    this.zoom = zoom;
    this.arrange();
    const next = this.layout.boxes[n];
    this.el.scrollTop = next.top + partY * next.height - y;
    this.el.scrollLeft = left(this.layout) + partX * next.width - x;
    this.track();
    this.schedule();
    this.onMove();
  }

  /** The page under the pointer and the point there, in points on the upright page. */
  private pointAt(e: MouseEvent) {
    const el = (e.target as Element).closest<HTMLDivElement>(".page");
    if (!el || !this.layout) return;
    const n = Number(el.dataset.page);
    const frame = el.getBoundingClientRect();
    const box = this.layout.boxes[n];
    const scale = this.layout.scales[n];
    const [x, y] = unrotate(e.clientX - frame.left, e.clientY - frame.top, box.width, box.height, this.rotation)
      .map((v) => v / scale);
    return { n, x, y };
  }

  private linkAt(e: MouseEvent): Link | undefined {
    const at = this.pointAt(e);
    if (!at) return;
    const { n, x, y } = at;
    return this.links.get(n)?.find(({ rect: [x0, y0, x1, y1] }) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
  }

  private markAt(e: MouseEvent) {
    const at = this.pointAt(e);
    if (!at) return;
    // The last one is painted on top.
    const mark = this.marks.get(at.n)?.filter((m) => m.quads.some((q) => inQuad(at.x, at.y, q))).pop();
    return mark && { page: at.n, mark };
  }

  private follow(link: Link) {
    // On a turned page the target height is not a vertical position any more: go to the top of the page.
    const top = this.rotation === 0 ? link.top : 0;
    const part = (top * this.layout!.scales[link.page]) / (this.layout!.boxes[link.page].height + GAP);
    this.jump(link.page, part);
  }

  /** Also used when only the device pixel ratio changed. */
  relayout() {
    // clientWidth is rounded and can exceed the real width at fractional scaling: stay 1 px inside.
    const width = this.el.clientWidth - 1;
    if (width <= 0) return;
    if (width !== this.width) {
      // Keep the same point of the same page at the top.
      const spot = this.spot;
      this.width = width;
      this.arrange();
      this.el.scrollTop = scrollFor(this.layout!.boxes, spot);
      this.el.scrollLeft = this.x * this.layout!.width;
      this.spot = spot;
    }
    this.schedule();
  }

  private arrange() {
    this.layout = layout(this.doc.pages, this.width, this.zoom, this.rotation);
    this.content.style.height = `${this.layout.height}px`;
    this.content.style.width = `${this.layout.width}px`;
    for (const [n, view] of this.views) {
      this.position(n, view);
      view.layer?.remove();
      view.layer = null;
      this.drawMarks(n);
      this.drawFound(n);
    }
  }

  private schedule() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.update();
    });
  }

  private wanted(): number[] {
    const [first, last] = visible(this.layout!.boxes, this.el.scrollTop, this.el.clientHeight);
    const order: number[] = [];
    for (let n = first; n <= last; n++) order.push(n);
    for (let d = 1; d <= NEIGHBOURS; d++) order.push(last + d, first - d);
    return order.filter((n) => n >= 0 && n < this.doc.pages.length);
  }

  private update() {
    if (this.closed || !this.layout) return;
    this.showNumber();
    const order = this.wanted();
    const keep = new Set(order);
    const selection = getSelection();
    const range = selection && !selection.isCollapsed ? selection.getRangeAt(0) : null;
    for (const [n, view] of this.views) {
      if (keep.has(n) || range?.intersectsNode(view.el)) continue;
      this.drop(n, view);
    }
    for (const n of order) if (!this.views.has(n)) this.add(n);
    for (const pages of [this.texts, this.links]) for (const n of pages.keys()) if (!this.views.has(n)) pages.delete(n);
    void this.render(); // before the text layers: the page is on its way while they are built
    for (const [n, view] of this.views) if (!view.layer && this.texts.has(n)) this.addText(n, view);
  }

  private drop(n: number, view: PageView) {
    view.el.remove();
    view.canvas.width = 0; // frees the bitmap now, not when the garbage is collected
    this.views.delete(n);
  }

  private add(n: number) {
    const el = document.createElement("div");
    el.className = "page";
    el.dataset.page = String(n);
    const turn = document.createElement("div");
    turn.className = "turn";
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 0;
    const outline = document.createElement("div");
    outline.className = "outline";
    const found = document.createElement("div");
    found.className = "found";
    turn.append(canvas, outline, found);
    el.append(turn);
    const view: PageView = { el, turn, canvas, layer: null, outline, found, rendered: "", asked: false };
    // Keep DOM order equal to page order, so a selection across pages reads correctly.
    let next: number | undefined;
    for (const other of this.views.keys()) if (other > n && (next === undefined || other < next)) next = other;
    this.content.insertBefore(el, next === undefined ? null : this.views.get(next)!.el);
    this.views.set(n, view);
    this.position(n, view);
    this.drawFound(n);
    this.drawMarks(n);
  }

  /** Asks for the text, links and highlights of the pages, once those on screen are drawn. */
  private loadDetails() {
    for (const [n, view] of this.views) {
      if (view.asked) continue;
      view.asked = true;
      void this.loadText(n);
      void this.loadLinks(n);
      if (!this.marks.has(n)) void this.loadMarks(n);
    }
  }

  private position(n: number, view: PageView) {
    const box = this.layout!.boxes[n];
    Object.assign(view.el.style, { top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const [width, height] = this.rotation % 2 ? [box.height, box.width] : [box.width, box.height];
    const shift = ["0, 0", `${box.width}px, 0`, `${box.width}px, ${box.height}px`, `0, ${box.height}px`][this.rotation];
    Object.assign(view.turn.style, {
      width: `${width}px`,
      height: `${height}px`,
      transform: `translate(${shift}) rotate(${this.rotation * 90}deg)`,
    });
  }

  /** Renders one page at a time, always the most needed one, so fast scrolling leaves no queue behind. */
  private async render() {
    if (this.busy || this.closed || !this.layout) return;
    const scaleOf = (n: number) => (this.layout!.scales[n] * devicePixelRatio).toFixed(4);
    const keyOf = (n: number) => `${scaleOf(n)}/${this.versions.get(n) ?? 0}`;
    const ready = (n: number) => this.views.get(n)?.rendered === keyOf(n);
    const [first, last] = visible(this.layout.boxes, this.el.scrollTop, this.el.clientHeight);
    let done = first;
    while (done <= last && ready(done)) done++;
    if (done > last) {
      this.drawn();
      this.loadDetails();
    }
    const n = this.wanted().find((n) => this.views.has(n) && !ready(n));
    if (n === undefined) return;
    this.busy = true;
    const scale = scaleOf(n);
    const key = keyOf(n);
    try {
      const response = await fetch(`${convertFileSrc("render", "page")}?d=${this.doc.id}&p=${n}&s=${scale}`);
      if (!response.ok) throw new Error(await response.text());
      const data = await response.arrayBuffer();
      const view = this.views.get(n);
      if (view && !this.closed) {
        const [width, height] = new Uint32Array(data, 0, 2);
        view.canvas.width = width;
        view.canvas.height = height;
        view.canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(data, 8), width, height), 0, 0);
        view.rendered = key;
      }
    } catch (error) {
      const view = this.views.get(n);
      if (view) view.rendered = key; // do not retry forever
      if (!this.closed) this.onError(`Page ${n + 1}: ${error}`);
    }
    this.busy = false;
    void this.render();
  }

  private async loadLinks(n: number) {
    if (this.links.has(n)) return;
    try {
      const links = await invoke<Link[]>("page_links", { id: this.doc.id, page: n });
      if (this.views.has(n)) this.links.set(n, links);
    } catch (error) {
      if (!this.closed) this.onError(`Page ${n + 1}: ${error}`);
    }
  }

  private async loadText(n: number) {
    if (!this.texts.has(n)) {
      try {
        const text = await invoke<Line[]>("page_text", { id: this.doc.id, page: n });
        if (!this.views.has(n)) return;
        this.texts.set(n, text);
      } catch (error) {
        if (!this.closed) this.onError(`Page ${n + 1}: ${error}`);
        return;
      }
    }
    const view = this.views.get(n);
    if (view && !view.layer && !this.closed) this.addText(n, view);
  }

  /** Transparent spans over the bitmap, one per word, stretched to the word's quad. */
  private addText(n: number, view: PageView) {
    const scale = this.layout!.scales[n];
    const layer = document.createElement("div");
    layer.className = "text";
    this.texts.get(n)!.forEach((line, l) => {
      for (const word of words(line)) {
        const [ulx, uly, urx, ury, llx, lly] = word.quad.map((v) => v * scale);
        const width = Math.hypot(urx - ulx, ury - uly);
        const height = Math.hypot(llx - ulx, lly - uly);
        const span = document.createElement("span");
        span.textContent = word.text;
        span.dataset.page = String(n);
        span.dataset.line = String(l);
        span.dataset.start = String(word.start);
        measure.font = `${height}px sans-serif`;
        const natural = measure.measureText(word.text).width;
        span.style.cssText = `left:${ulx}px;top:${uly}px;font-size:${height}px;transform:rotate(${Math.atan2(ury - uly, urx - ulx)}rad) scaleX(${natural ? width / natural : 1})`;
        layer.append(span);
      }
    });
    const end = document.createElement("div");
    end.className = "end";
    layer.append(end);
    view.turn.append(layer);
    view.layer = layer;
  }

  /** The selected text taken from the page model, so line breaks and spaces are right. */
  selectedText(): string | null {
    const range = this.selection();
    return range && textBetween(this.texts, range.from, range.to);
  }

  /** The selected text as positions in the page model. */
  private selection(): { from: Position; to: Position } | null {
    const selection = getSelection();
    if (!selection || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    const spans = [...this.content.querySelectorAll("span")].filter((s) => range.intersectsNode(s));
    if (!spans.length) return null;
    const position = (span: HTMLSpanElement, node: Node, offset: number, fallback: number): Position => ({
      page: Number(span.dataset.page),
      line: Number(span.dataset.line),
      offset: Number(span.dataset.start) + (node.parentNode === span ? offset : fallback),
    });
    const last = spans[spans.length - 1];
    return {
      from: position(spans[0], range.startContainer, range.startOffset, 0),
      to: position(last, range.endContainer, range.endOffset, last.textContent!.length),
    };
  }
}
