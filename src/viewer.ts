/** Where a file is being read. `x` is the horizontal scroll as a fraction of the content width. */
export interface Place {
  page: number;
  part: number;
  x: number;
  zoom: number;
  rotation: 0 | 1 | 2 | 3;
  /** EPUB position; a PDF has none. */
  cfi?: string | null;
}

/** What a tab needs from the view of its file, whatever the format. */
export interface Viewer {
  readonly el: HTMLElement;
  /** Called after the place changed. */
  onMove: () => void;
  mount(parent: HTMLElement, place?: Place): void;
  unmount(): void;
  close(): void;
  place(): Place;
  relayout(): void;
  turn(step: number): void;
  first(): void;
  last(): void;
  back(): void;
  forward(): void;
  zoomBy(factor: number, clientX: number, clientY: number): void;
  selectedText(): string | null;
}
