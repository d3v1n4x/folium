import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { History } from "../history";
import { GAP, type Layout, layout, type Rotation, scrollFor, type Spot, spotAt, unrotate, visible } from "./layout";
import { type Line, type Position, textBetween, words } from "./text";

/** Where the file is being read. `x` is the horizontal scroll as a fraction of the content width. */
export interface Place extends Spot { x: number; zoom: number; rotation: Rotation }

interface Opened { id: number; pages: [number, number][] }
interface Link { rect: [number, number, number, number]; page: number; top: number; url: string | null }
/** `turn` holds the upright bitmap and text, and is rotated as a whole inside `el`. */
interface PageView {
  el: HTMLDivElement;
  turn: HTMLDivElement;
  canvas: HTMLCanvasElement;
  layer: HTMLDivElement | null;
  rendered: string;
}

/** Pages kept rendered above and below the visible ones. */
const NEIGHBOURS = 2;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 8;
const measure = document.createElement("canvas").getContext("2d")!;

/** Continuous vertical scroll over one PDF; only the pages near the viewport exist in the DOM. */
export class PdfView {
  readonly el = document.createElement("div");
  private readonly content = document.createElement("div");
  private readonly address = document.createElement("div");
  private readonly views = new Map<number, PageView>();
  private readonly texts = new Map<number, Line[]>();
  private readonly links = new Map<number, Link[]>();
  private readonly history = new History<Spot>();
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
  private readonly resize = new ResizeObserver(() => this.relayout());

  private constructor(private readonly doc: Opened, private readonly onError: (message: string) => void) {
    this.el.className = "scroll";
    this.el.tabIndex = -1;
    this.content.className = "pages";
    this.el.append(this.content);
    this.address.className = "address";
    this.el.addEventListener("scroll", () => {
      if (this.layout) this.track();
      this.address.remove(); // the link may have moved away from the pointer
      this.schedule();
      this.onMove();
    });
    this.el.addEventListener("mousemove", (e) => {
      const link = e.buttons === 0 ? this.linkAt(e) : undefined;
      this.el.classList.toggle("on-link", link !== undefined);
      this.showAddress(link?.url);
    });
    this.el.addEventListener("mouseleave", () => this.address.remove());
    this.el.addEventListener("click", (e) => {
      const link = getSelection()!.isCollapsed ? this.linkAt(e) : undefined;
      if (!link) return;
      if (link.url === null) this.follow(link);
      else if (e.ctrlKey) void invoke("open_link", { url: link.url }).catch((error) => this.onError(String(error)));
    });
  }

  static async open(path: string, onError: (message: string) => void): Promise<PdfView> {
    return new PdfView(await invoke<Opened>("open_pdf", { path }), onError);
  }

  mount(parent: HTMLElement, place: Place = this.place()) {
    this.zoom = place.zoom;
    this.rotation = place.rotation;
    this.x = place.x;
    this.spot = { page: place.page, part: place.part };
    parent.append(this.el);
    this.relayout();
    this.resize.observe(this.el);
    this.el.focus();
  }

  /** Takes the view off screen and frees its bitmaps; the document stays open. */
  unmount() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.resize.disconnect();
    this.el.remove();
    this.address.remove();
    this.content.replaceChildren();
    this.views.clear();
    this.layout = undefined;
    this.width = 0;
  }

  close() {
    this.closed = true;
    this.unmount();
    void invoke("close_pdf", { id: this.doc.id });
  }

  place(): Place {
    return { ...this.spot, x: this.x, zoom: this.zoom, rotation: this.rotation };
  }

  get pageCount() {
    return this.doc.pages.length;
  }

  /** The page at the top of the view, from 0. */
  get page() {
    return this.spot.page;
  }

  private track() {
    this.spot = spotAt(this.layout!.boxes, this.el.scrollTop);
    this.x = this.el.scrollLeft / this.layout!.width;
  }

  /** Scrolls sideways when the page is wider than the window. */
  pan(step: number) {
    this.el.scrollLeft += step * this.el.clientWidth * 0.1;
  }

  /** Turns every page a quarter, clockwise for a positive step; only the view changes. */
  rotate(step: 1 | -1) {
    if (!this.layout) return;
    getSelection()!.removeAllRanges();
    this.rotation = ((this.rotation + step + 4) % 4) as Rotation;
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

  private linkAt(e: MouseEvent): Link | undefined {
    const el = (e.target as Element).closest<HTMLDivElement>(".page");
    if (!el || !this.layout) return;
    const n = Number(el.dataset.page);
    const frame = el.getBoundingClientRect();
    const box = this.layout.boxes[n];
    const scale = this.layout.scales[n];
    const [x, y] = unrotate(e.clientX - frame.left, e.clientY - frame.top, box.width, box.height, this.rotation)
      .map((v) => v / scale);
    return this.links.get(n)?.find(({ rect: [x0, y0, x1, y1] }) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
  }

  private showAddress(url: string | null | undefined) {
    if (!url) return this.address.remove();
    this.address.textContent = url;
    if (!this.address.isConnected) document.body.append(this.address);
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
    const order = this.wanted();
    const keep = new Set(order);
    const selection = getSelection();
    const range = selection && !selection.isCollapsed ? selection.getRangeAt(0) : null;
    for (const [n, view] of this.views) {
      if (keep.has(n) || range?.intersectsNode(view.el)) continue;
      view.el.remove();
      this.views.delete(n);
    }
    for (const n of order) if (!this.views.has(n)) this.add(n);
    for (const [n, view] of this.views) if (!view.layer && this.texts.has(n)) this.addText(n, view);
    void this.render();
  }

  private add(n: number) {
    const el = document.createElement("div");
    el.className = "page";
    el.dataset.page = String(n);
    const turn = document.createElement("div");
    turn.className = "turn";
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 0;
    turn.append(canvas);
    el.append(turn);
    const view: PageView = { el, turn, canvas, layer: null, rendered: "" };
    // Keep DOM order equal to page order, so a selection across pages reads correctly.
    let next: number | undefined;
    for (const other of this.views.keys()) if (other > n && (next === undefined || other < next)) next = other;
    this.content.insertBefore(el, next === undefined ? null : this.views.get(next)!.el);
    this.views.set(n, view);
    this.position(n, view);
    void this.loadText(n);
    void this.loadLinks(n);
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
    const n = this.wanted().find((n) => this.views.has(n) && this.views.get(n)!.rendered !== scaleOf(n));
    if (n === undefined) return;
    this.busy = true;
    const scale = scaleOf(n);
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
        view.rendered = scale;
      }
    } catch (error) {
      const view = this.views.get(n);
      if (view) view.rendered = scale; // do not retry forever
      if (!this.closed) this.onError(`Page ${n + 1}: ${error}`);
    }
    this.busy = false;
    void this.render();
  }

  private async loadLinks(n: number) {
    if (this.links.has(n)) return;
    try {
      this.links.set(n, await invoke<Link[]>("page_links", { id: this.doc.id, page: n }));
    } catch (error) {
      if (!this.closed) this.onError(`Page ${n + 1}: ${error}`);
    }
  }

  private async loadText(n: number) {
    if (!this.texts.has(n)) {
      try {
        this.texts.set(n, await invoke<Line[]>("page_text", { id: this.doc.id, page: n }));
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
    return textBetween(
      this.texts,
      position(spans[0], range.startContainer, range.startOffset, 0),
      position(last, range.endContainer, range.endOffset, last.textContent!.length),
    );
  }
}
