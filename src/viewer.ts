import type { Row } from "./annotations";
import type { Entry } from "./bookmarks";
import type { Conflict, Result } from "./merge";

/** Where a file is being read. In a text file `page` is a line and `zoom` the text size. `x` is the horizontal scroll as a fraction of the content width. */
export interface Place {
  page: number;
  part: number;
  x: number;
  zoom: number;
  rotation: 0 | 1 | 2 | 3;
  /** EPUB position; a PDF has none. */
  cfi?: string | null;
}

/** Why a file did not open: its password was asked for, and Esc was the answer. */
export const NO_PASSWORD = "its password was not given";

/** What a tab needs from the view of its file, whatever the format. */
export interface Viewer {
  /** Everything of the view that is on screen; fills the window. */
  readonly layer: HTMLElement;
  /** Jumps so far, and what can be undone. A tab keeps it when its view is closed, and gives it to the next one. */
  history: object;
  /** Called after the place changed. */
  onMove: () => void;
  /** Resolves once what is visible is drawn; never when the view is taken off screen before. */
  mount(parent: HTMLElement, place?: Place): Promise<void>;
  unmount(): void;
  close(): void;
  /** Takes the keyboard. */
  focus(): void;
  /** Bare keys are being typed into the file, so they are no commands. */
  readonly writing?: boolean;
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
  /** Those may not be written to the disk, other than by `save`. */
  readonly secret: boolean;
  /** Writes the unsaved changes; rejects with "changed" when another program wrote the file and `force` is off. */
  save(force: boolean): Promise<void>;
  /** Writes the file with the unsaved changes to another one, also over an existing one, and goes on with that. */
  saveAs(path: string): Promise<void>;
  /** What was changed differently here and in the file; to be settled with `resolve` before a save. */
  conflicts(): Promise<Conflict[]>;
  resolve(results: Result[]): Promise<void>;
  /** Takes over what another tab on the file saved. */
  takeOver(from: Viewer): Promise<void>;
  /** The unsaved changes as text, to open the file with later. */
  draft(): Promise<string>;
  /** Searches the file; matches are highlighted and `status` gets "current / total". */
  find(query: string, status: (text: string) => void): void;
  findStep(by: number): void;
  endFind(): void;
}

/** What only a PDF and an EPUB have. */
export interface Book extends Viewer {
  /** Highlights the selected text, after asking for its note when wanted. */
  highlight(withNote: boolean): void;
  editNote(): void;
  deleteSelected(): void;
  /** Every highlight in reading order. */
  highlights(): Promise<Row[]>;
  /** The table of contents, and the entry of the section being read. */
  outline(): Promise<{ tree: Entry[]; current: Entry | null }>;
  /** Takes over an edited tree; it is written on save. */
  setOutline(tree: Entry[]): Promise<void>;
  /** A bookmark at what is on screen. */
  newEntry(): Promise<Entry>;
  visit(entry: Entry): void;
}

export const isBook = (view: Viewer): view is Book => "outline" in view;

/** What only a text file has. */
export interface Editable extends Viewer {
  /** Starts typing. */
  type(): void;
  /** Where a place noted before is now, after what was taken over since the last call. */
  follow(place: Place): Place;
  /** Replaces the current match of `find` and goes to the next one. */
  replace(text: string): void;
  /** Replaces every match that is left. */
  replaceAll(text: string): Promise<void>;
}

export const isEditable = (view: Viewer): view is Editable => "replaceAll" in view;
