import type { Highlights } from "./annotations";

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
  /** Has changes that are not saved yet. */
  readonly dirty: boolean;
  /** Writes the unsaved changes; rejects with "changed" when another program wrote the file and `force` is off. */
  save(force: boolean): Promise<void>;
  /** Highlights the selected text, after asking for its note when wanted. */
  highlight(withNote: boolean): void;
  editNote(): void;
  deleteSelected(): void;
  highlights(): Promise<Highlights>;
}
