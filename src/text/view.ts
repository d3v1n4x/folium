import {
  history, indentLess, insertNewlineKeepIndent, insertTab, redo, selectAll, standardKeymap, undo,
} from "@codemirror/commands";
import { syntaxHighlighting } from "@codemirror/language";
import { Compartment, type Extension, type Range } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import { invoke } from "@tauri-apps/api/core";
import { showAddress } from "../address";
import { History } from "../history";
import { keyId } from "../keymap";
import { finder, Search } from "../search";
import type { Editable, Place } from "../viewer";
import { TextDocument, type Undo } from "./document";
import { keepEndings } from "./endings";
import { formatOf } from "./formats";
import { linkAt, linkFinder } from "./links";
import { follow, type Match, replacing } from "./replace";

/** What a tab keeps while it sleeps, besides its unsaved changes. */
interface Kept { jumps: History<number>; undo?: Undo }

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
/** Lines searched in one go. */
const UNIT = 5000;

const MATCH = Decoration.mark({ class: "match" });
const CURRENT = Decoration.mark({ class: "match current" });

const KEYS = keymap.of([
  { key: "Mod-z", run: undo, preventDefault: true },
  { key: "Mod-y", run: redo, preventDefault: true },
  { key: "Enter", run: insertNewlineKeepIndent, shift: insertNewlineKeepIndent },
  { key: "Tab", run: insertTab, shift: indentLess, preventDefault: true },
  ...standardKeymap,
]);

/** One text file, scrolled like a page until typing starts. A place in it is a position in the text. */
export class TextView implements Editable {
  /** Called after a file got or lost unsaved changes. */
  static onDirty = () => {};
  /** Everything on screen. */
  readonly layer = document.createElement("div");
  readonly secret = false;
  writing = false;
  dirty = false;
  onMove = () => {};
  private readonly editor: EditorView;
  /** Scrolls; has the keyboard while not typing. */
  private readonly el: HTMLElement;
  private readonly editable = new Compartment();
  private readonly format = new Compartment();
  private readonly extensions: Extension;
  private doc!: TextDocument;
  private jumps = new History<number>();
  private zoom = 1;
  /** The first visible row, by where it starts, and whether it may be another one by now. */
  private top = 0;
  private moved = false;
  private search?: Search<Match>;
  /** Over once every match is found. */
  private searched?: Promise<void>;

  private constructor(format: Extension, private readonly onError: (message: string) => void) {
    this.extensions = [
      keepEndings,
      history(),
      KEYS,
      this.editable.of(EditorView.editable.of(false)),
      EditorView.lineWrapping,
      drawSelection(),
      syntaxHighlighting(classHighlighter),
      this.format.of(format),
      EditorView.decorations.of((view) => this.matches(view)),
      EditorView.updateListener.of((update) => this.updated(update)),
      EditorView.domEventHandlers({
        // Without a selection these would take the whole line.
        copy: (_, view) => view.state.selection.main.empty,
        cut: (_, view) => !this.writing || view.state.selection.main.empty,
        paste: () => !this.writing,
        drop: () => !this.writing,
      }),
    ];
    this.layer.className = "view source";
    this.editor = new EditorView({ parent: this.layer });
    this.el = this.editor.scrollDOM;
    this.el.tabIndex = -1;
    this.el.addEventListener("keydown", (e) => this.press(e));
    this.el.addEventListener("scroll", () => {
      this.moved = true;
      showAddress(); // the link may have moved away from the pointer
      this.onMove();
    });
    this.el.addEventListener("mousemove", (e) => {
      const url = e.buttons === 0 ? this.linkUnder(e) : undefined;
      this.el.classList.toggle("on-link", url !== undefined);
      showAddress(url);
    });
    this.el.addEventListener("mouseleave", () => showAddress());
    this.el.addEventListener("click", (e) => {
      const url = e.ctrlKey ? this.linkUnder(e) : undefined;
      if (url) void invoke("open_link", { url }).catch((error) => this.onError(String(error)));
      else if (!e.ctrlKey && this.editor.contentDOM.contains(e.target as Node) && this.editor.state.selection.main.empty) {
        this.type();
      }
    });
  }

  /** With a `draft` the tab slept with unsaved changes, which come back. */
  static async open(path: string, onError: (message: string) => void, draft?: string): Promise<TextView> {
    // The font first: rows of another width would move the place.
    const [format] = await Promise.all([formatOf(path), document.fonts.load("13px 'JetBrains Mono'", "aāạ")]);
    const view = new TextView(format, onError);
    const { doc, state } = await TextDocument.open(path, view.extensions, draft);
    view.doc = doc;
    view.editor.setState(state);
    view.dirty = doc.dirty(state);
    return view;
  }

  mount(parent: HTMLElement, place: Place = this.place()) {
    const { doc } = this.editor.state;
    const line = doc.line(Math.min(place.page + 1, doc.lines));
    parent.append(this.layer);
    this.setZoom(place.zoom);
    this.goto(line.from + Math.round(place.part * line.length));
    this.focus();
    return new Promise<void>((resolve) =>
      this.editor.requestMeasure({ read: () => {}, write: () => requestAnimationFrame(() => resolve()) }));
  }

  unmount() {
    this.layer.remove();
    showAddress();
  }

  close() {
    this.unmount();
    this.editor.destroy();
  }

  focus() {
    if (this.writing) this.editor.focus();
    else this.el.focus({ preventScroll: true });
  }

  get history(): Kept {
    return { jumps: this.jumps, undo: this.doc.undo(this.editor.state) };
  }

  set history({ jumps, undo }: Kept) {
    this.jumps = jumps;
    if (undo) this.editor.setState(this.doc.withUndo(this.editor.state, undo, this.extensions));
  }

  /** `page` is the first visible line, `part` how far into it the first visible row starts. */
  place(): Place {
    if (this.moved && this.layer.isConnected) {
      const { left } = this.editor.contentDOM.getBoundingClientRect();
      const y = this.el.getBoundingClientRect().top + this.editor.defaultLineHeight / 2;
      this.top = this.editor.posAtCoords({ x: left, y }, false);
      this.moved = false;
    }
    const line = this.editor.state.doc.lineAt(this.top);
    return { page: line.number - 1, part: (this.top - line.from) / (line.length || 1), x: 0, zoom: this.zoom, rotation: 0 };
  }

  relayout() {
    this.editor.requestMeasure();
  }

  /** Previous or next screen; not a jump. */
  turn(step: number) {
    this.el.scrollBy(0, step * (this.el.clientHeight - this.editor.defaultLineHeight));
  }

  first() {
    this.jump(0);
  }

  last() {
    this.jump(this.editor.state.doc.length);
  }

  back() {
    const to = this.jumps.back(this.spot);
    if (to !== undefined) this.goto(to);
  }

  forward() {
    const to = this.jumps.forward(this.spot);
    if (to !== undefined) this.goto(to);
  }

  private get spot() {
    this.place();
    return this.top;
  }

  private jump(to: number, down = 0) {
    this.jumps.jump(this.spot);
    this.goto(to, down);
  }

  /** Scrolls so that a position is at the top of the window, or `down` pixels under it. */
  private goto(to: number, down = 0) {
    this.top = Math.min(to, this.editor.state.doc.length);
    this.moved = down !== 0;
    const yMargin = this.top ? down : this.el.clientHeight; // the space above the first line too
    this.editor.dispatch({ effects: EditorView.scrollIntoView(this.top, { y: "start", yMargin }) });
    this.onMove();
  }

  private onScreen(at: number) {
    const spot = this.editor.coordsAtPos(at);
    const { top, bottom } = this.el.getBoundingClientRect();
    return !!spot && spot.top >= top && spot.bottom <= bottom;
  }

  /** Changes the text size, keeping the row under the mouse in place. */
  zoomBy(factor: number, clientX: number, clientY: number) {
    const zoom = Math.max(MIN_ZOOM, Math.min(this.zoom * factor, MAX_ZOOM));
    if (zoom === this.zoom) return;
    const at = this.editor.posAtCoords({ x: clientX, y: clientY }, false);
    const row = this.editor.coordsAtPos(at);
    this.setZoom(zoom);
    this.goto(at, (row?.top ?? clientY) - this.el.getBoundingClientRect().top);
  }

  private setZoom(zoom: number) {
    this.zoom = zoom;
    this.layer.style.setProperty("--zoom", String(zoom));
  }

  selectedText() {
    const { state } = this.editor;
    const { from, to } = state.selection.main;
    return from === to ? null : state.sliceDoc(from, to);
  }

  /** The keys that work while not typing, and Esc, which stops it; the editor has its own. */
  private press(e: KeyboardEvent) {
    if (e.isComposing) return;
    const id = keyId(e);
    if (this.writing) {
      if (id === "Escape") this.stopTyping();
      return;
    }
    const type = () => this.type();
    const actions: Record<string, () => void> = {
      Enter: type,
      NumpadEnter: type,
      "Ctrl+KeyZ": () => undo(this.editor),
      "Ctrl+KeyY": () => redo(this.editor),
      "Ctrl+KeyA": () => selectAll(this.editor),
    };
    if (!actions[id]) return;
    e.preventDefault(); // the Enter would be typed
    actions[id]();
  }

  /** Starts typing, where the cursor is if that can be seen. */
  type() {
    if (this.writing) return;
    this.writing = true;
    const { head } = this.editor.state.selection.main;
    this.editor.dispatch({
      effects: this.editable.reconfigure(EditorView.editable.of(true)),
      selection: this.onScreen(head) ? undefined : { anchor: this.spot },
    });
    this.editor.focus();
  }

  private stopTyping() {
    this.writing = false;
    this.focus();
    this.editor.dispatch({ effects: this.editable.reconfigure(EditorView.editable.of(false)) });
  }

  private updated({ docChanged }: ViewUpdate) {
    if (!docChanged) return;
    this.moved = true;
    this.check();
  }

  /** Tells when there are unsaved changes, or none any more. */
  private check() {
    const dirty = this.doc.dirty(this.editor.state);
    if (dirty === this.dirty) return;
    this.dirty = dirty;
    TextView.onDirty();
  }

  async save(force: boolean) {
    await this.doc.save(this.editor.state, force);
    this.check(); // more may have been typed meanwhile
  }

  /** From then on it is shown as a file of the new type. */
  async saveAs(path: string) {
    const format = await formatOf(path);
    await this.doc.saveAs(this.editor.state, path);
    this.editor.dispatch({ effects: this.format.reconfigure(format) });
    this.check();
  }

  // Until slice 33 a save that would overwrite what another tab wrote asks, like for another program.
  conflicts = async () => [];
  resolve = async () => {};
  takeOver = async () => {};

  async draft() {
    return this.doc.draft(this.editor.state);
  }

  private linkUnder({ clientX: x, clientY: y, target }: MouseEvent) {
    for (const find of this.editor.state.facet(linkFinder)) {
      const url = find(this.editor, target as Element);
      if (url) return url;
    }
    const at = this.editor.posAtCoords({ x, y });
    if (at === null) return;
    const line = this.editor.state.doc.lineAt(at);
    // Only what is near: a file can be one line of megabytes.
    const from = Math.max(line.from, at - 2000);
    return linkAt(this.editor.state.sliceDoc(from, Math.min(line.to, at + 2000)), at - from);
  }

  find(query: string, status: (text: string) => void) {
    this.endFind();
    const { doc } = this.editor.state;
    const from = this.spot;
    const find = finder(query);
    const search: Search<Match> = new Search<Match>({
      count: Math.ceil(doc.lines / UNIT),
      from: Math.floor((doc.lineAt(from).number - 1) / UNIT),
      find: async (unit) => {
        await new Promise((resolve) => setTimeout(resolve)); // the window stays alive in a long file
        const { doc } = this.editor.state; // matches may have been replaced meanwhile
        const found: Match[] = [];
        let { from } = doc.line(unit * UNIT + 1);
        for (const line of doc.iterLines(unit * UNIT + 1, Math.min((unit + 1) * UNIT, doc.lines) + 1)) {
          for (const [a, b] of find(line)) found.push({ from: from + a, to: from + b });
          from += line.length + 1;
        }
        return found;
      },
      ahead: (match) => match.from >= from,
      show: (go) => {
        const match = search.current;
        if (go && match) {
          // Typing starts there then.
          this.editor.dispatch({ selection: { anchor: match.from } });
          if (!this.onScreen(match.from)) this.jump(match.from, this.el.clientHeight / 4);
        } else this.editor.dispatch({}); // draws the matches again
      },
      status,
    });
    this.search = search;
    this.searched = search.run();
  }

  findStep(by: number) {
    this.search?.step(by);
  }

  replace(text: string) {
    const { search } = this;
    search?.drop((match) => {
      const change = replacing(this.editor.state, [match], text);
      follow(search.units.flat(), change.changes);
      this.editor.dispatch(change);
    });
  }

  async replaceAll(text: string) {
    const { search } = this;
    await this.searched;
    if (!search || this.search !== search) return; // closed, or another search meanwhile
    this.editor.dispatch(replacing(this.editor.state, search.dropAll(), text));
  }

  endFind() {
    if (!this.search) return;
    this.search.cancel();
    this.search = undefined;
    this.editor.dispatch({});
  }

  /** Marks the matches that are near the screen. */
  private matches({ state, visibleRanges }: EditorView) {
    if (!this.search) return Decoration.none;
    const { units, current } = this.search;
    const found: Range<Decoration>[] = [];
    for (const { from, to } of visibleRanges) {
      const unit = (at: number) => Math.floor((state.doc.lineAt(at).number - 1) / UNIT);
      for (let n = unit(from); n <= unit(to); n++) {
        for (const match of units[n] ?? []) {
          if (match.to > from && match.from < to) found.push((match === current ? CURRENT : MATCH).range(match.from, match.to));
        }
      }
    }
    return Decoration.set(found, true);
  }
}
