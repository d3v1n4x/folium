import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { GAP, type Layout, layout, visible } from "./layout";
import { type Line, type Position, textBetween, words } from "./text";

interface Opened { id: number; pages: [number, number][] }
interface PageView { el: HTMLDivElement; canvas: HTMLCanvasElement; layer: HTMLDivElement | null; rendered: string }

/** Pages kept rendered above and below the visible ones. */
const NEIGHBOURS = 2;
const measure = document.createElement("canvas").getContext("2d")!;

/** Continuous vertical scroll over one PDF; only the pages near the viewport exist in the DOM. */
export class PdfView {
  readonly el = document.createElement("div");
  private readonly content = document.createElement("div");
  private readonly views = new Map<number, PageView>();
  private readonly texts = new Map<number, Line[]>();
  private layout?: Layout;
  private width = 0;
  private busy = false;
  private closed = false;
  private frame = 0;
  private readonly resize = new ResizeObserver(() => this.relayout());

  private constructor(private readonly doc: Opened, private readonly onError: (message: string) => void) {
    this.el.className = "scroll";
    this.el.tabIndex = -1;
    this.content.className = "pages";
    this.el.append(this.content);
    this.el.addEventListener("scroll", () => this.schedule());
  }

  static async open(path: string, onError: (message: string) => void): Promise<PdfView> {
    return new PdfView(await invoke<Opened>("open_pdf", { path }), onError);
  }

  mount(parent: HTMLElement) {
    parent.append(this.el);
    this.relayout();
    this.resize.observe(this.el);
    this.el.focus();
  }

  close() {
    this.closed = true;
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.el.remove();
    void invoke("close_pdf", { id: this.doc.id });
  }

  /** Also used when only the device pixel ratio changed. */
  relayout() {
    // clientWidth is rounded and can exceed the real width at fractional scaling: stay 1 px inside.
    const width = this.el.clientWidth - 1;
    if (width <= 0) return;
    if (width !== this.width) {
      // Keep the same point of the same page at the top.
      let page = 0;
      let part = 0;
      if (this.layout) {
        [page] = visible(this.layout.boxes, this.el.scrollTop, this.el.clientHeight);
        const box = this.layout.boxes[page];
        part = (this.el.scrollTop - box.top) / (box.height + GAP);
      }
      this.width = width;
      this.layout = layout(this.doc.pages, width);
      this.content.style.height = `${this.layout.height}px`;
      this.content.style.width = `${this.layout.width}px`;
      for (const [n, view] of this.views) {
        this.place(n, view);
        view.layer?.remove();
        view.layer = null;
      }
      const box = this.layout.boxes[page];
      if (box) this.el.scrollTop = box.top + part * (box.height + GAP);
    }
    this.schedule();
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
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 0;
    el.append(canvas);
    const view: PageView = { el, canvas, layer: null, rendered: "" };
    // Keep DOM order equal to page order, so a selection across pages reads correctly.
    let next: number | undefined;
    for (const other of this.views.keys()) if (other > n && (next === undefined || other < next)) next = other;
    this.content.insertBefore(el, next === undefined ? null : this.views.get(next)!.el);
    this.views.set(n, view);
    this.place(n, view);
    void this.loadText(n);
  }

  private place(n: number, view: PageView) {
    const box = this.layout!.boxes[n];
    Object.assign(view.el.style, { top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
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
    view.el.append(layer);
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
