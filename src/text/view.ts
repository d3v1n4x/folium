import {
  history, indentLess, insertNewlineKeepIndent, insertTab, redo, selectAll, standardKeymap, undo,
} from "@codemirror/commands";
import { syntaxHighlighting } from "@codemirror/language";
import { type ChangeDesc, ChangeSet, Compartment, type Extension, type Text, type TransactionSpec } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import { invoke } from "@tauri-apps/api/core";
import { showAddress } from "../address";
import { History } from "../history";
import { keyId } from "../keymap";
import type { Result } from "../merge";
import { finder, Search } from "../search";
import type { Editable, Place, Viewer } from "../viewer";
import { TextDocument, type Undo } from "./document";
import { keepEndings } from "./endings";
import { formatOf } from "./formats";
import { linkAt, linkFinder } from "./links";
import { follow, type Match, replacing } from "./replace";
import { LIMIT, readable, rowsOf, treeFormat } from "./tree";
import { type Mark, TreeView } from "./tree-view";

/** What a tab keeps while it sleeps, besides its unsaved changes. */
interface Kept { jumps: History<number>; undo?: Undo; folds?: number[] }
/** What shows the text: the editor, or a tree. */
type Page = Pick<TreeView, "scrollDOM" | "contentDOM" | "defaultLineHeight" | "coordsAtPos" | "posAtCoords" | "focus">;

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
/** Lines searched in one go. */
const UNIT = 5000;

/** Characters from which a line is slow to draw as a whole. */
const HUGE = 100_000;

const MATCH = "match";
const CURRENT = "match current";

/** Hides all of the text, so that an editor under a tree has nothing to draw. */
const COVER = EditorView.decorations.compute(["doc"], ({ doc }) =>
  doc.length ? Decoration.set(Decoration.replace({ block: true }).range(0, doc.length)) : Decoration.none);

const KEYS = keymap.of([
  { key: "Mod-z", run: undo, preventDefault: true },
  { key: "Mod-y", run: redo, preventDefault: true },
  { key: "Enter", run: insertNewlineKeepIndent, shift: insertNewlineKeepIndent },
  { key: "Tab", run: insertTab, shift: indentLess, preventDefault: true },
  ...standardKeymap,
]);

/** A place of the reader as a position in the text, and back. */
function positionOf(doc: Text, { page, part }: Place) {
  const line = doc.line(Math.min(page + 1, doc.lines));
  return line.from + Math.round(part * line.length);
}
function placeAt(doc: Text, at: number) {
  const line = doc.lineAt(at);
  return { page: line.number - 1, part: (at - line.from) / (line.length || 1) };
}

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
  /** Over the editor, while the text is one that can be shown as a tree. */
  private tree?: TreeView;
  private readonly editable = new Compartment();
  private readonly format = new Compartment();
  private readonly cover = new Compartment();
  private readonly extensions: Extension;
  private doc!: TextDocument;
  private jumps = new History<number>();
  private zoom = 1;
  /** The first visible row, by where it starts, and whether it may be another one by now. */
  private top = 0;
  private moved = false;
  /** What was taken over since `follow`, and the text before that. */
  private taken?: { doc: Text; changes: ChangeDesc };
  private search?: Search<Match>;
  /** Over once every match is found. */
  private searched?: Promise<void>;
  /** Searches again, from a place in the text when it is given. */
  private repeat = (_from?: number) => {};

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
      this.cover.of([]),
      EditorView.decorations.of((view) => Decoration.set(view.visibleRanges.flatMap(({ from, to }) =>
        this.marks(from, to).map((mark) => Decoration.mark({ class: mark.class }).range(mark.from, mark.to))), true)),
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
    this.listen(this.editor);
  }

  private get page(): Page {
    return this.tree ?? this.editor;
  }

  /** Scrolls; has the keyboard while not typing. */
  private get el() {
    return this.page.scrollDOM;
  }

  private listen({ scrollDOM: el }: Page) {
    el.tabIndex = -1;
    el.addEventListener("keydown", (e) => this.press(e));
    el.addEventListener("scroll", () => {
      this.moved = true;
      showAddress(); // the link may have moved away from the pointer
      this.onMove();
    });
    el.addEventListener("mousemove", (e) => {
      const url = e.buttons === 0 ? this.linkUnder(e) : undefined;
      el.classList.toggle("on-link", url !== undefined);
      showAddress(url);
    });
    el.addEventListener("mouseleave", () => showAddress());
    el.addEventListener("click", (e) => {
      const url = e.ctrlKey ? this.linkUnder(e) : undefined;
      if (url) void invoke("open_link", { url }).catch((error) => this.onError(String(error)));
      else if (!this.tree && !e.ctrlKey && this.editor.contentDOM.contains(e.target as Node) && this.editor.state.selection.main.empty) {
        this.type();
      }
    });
  }

  /** With a `draft` the tab slept with unsaved changes, which come back. */
  static async open(path: string, onError: (message: string) => void, draft?: string): Promise<TextView> {
    // The font first: rows of another width would move the place.
    const [format] = await Promise.all([formatOf(path), document.fonts.load("13px 'JetBrains Mono'", "aāạ")]);
    const view = new TextView(format, onError);
    const { doc, state, taken } = await TextDocument.open(path, view.extensions, draft);
    view.doc = doc;
    view.editor.setState(state);
    if (taken) view.take(taken);
    view.dirty = doc.dirty(view.editor.state);
    view.choose();
    return view;
  }

  /** Shows the text as a tree when it is of a type that has one, not too large and not too broken. */
  private choose() {
    const { state } = this.editor;
    const { length } = state.doc;
    const fits = state.facet(treeFormat).length > 0 && length <= LIMIT && readable(this.tree?.rows ?? rowsOf(state), length);
    if (fits === !!this.tree) return;
    const at = this.spot;
    const focused = this.layer.contains(document.activeElement);
    this.tree?.close();
    this.tree = fits
      ? new TreeView(this.editor, { marks: (from, to) => this.marks(from, to), type: () => this.type(), stopTyping: () => this.stopTyping() })
      : undefined;
    this.editor.dom.hidden = fits;
    this.editor.dispatch({ effects: this.cover.reconfigure(fits ? COVER : []) });
    if (this.tree) {
      this.listen(this.tree);
      this.layer.append(this.tree.scrollDOM);
    }
    this.relayout();
    this.goto(at);
    if (this.writing) this.tree?.type();
    if (focused) this.focus();
  }

  mount(parent: HTMLElement, place: Place = this.place()) {
    parent.append(this.layer);
    this.setZoom(place.zoom);
    this.goto(positionOf(this.editor.state.doc, place));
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
    this.tree?.close();
    this.editor.destroy();
  }

  focus() {
    if (this.writing || this.tree) this.page.focus();
    else this.el.focus({ preventScroll: true });
  }

  get history(): Kept {
    return { jumps: this.jumps, undo: this.doc.undo(this.editor.state), folds: this.tree?.folds };
  }

  set history({ jumps, undo, folds }: Kept) {
    this.jumps = jumps;
    if (this.tree && folds) this.tree.folds = folds.map((at) => this.taken?.changes.mapPos(at, 1) ?? at);
    if (!undo) return;
    this.editor.setState(this.doc.withUndo(this.editor.state, undo, this.extensions));
    if (this.tree) this.editor.dispatch({ effects: this.cover.reconfigure(COVER) });
  }

  /** `page` is the first visible line, `part` how far into it the first visible row starts. */
  place(): Place {
    if (this.moved && this.layer.isConnected) {
      const { left } = this.page.contentDOM.getBoundingClientRect();
      const y = this.el.getBoundingClientRect().top + this.page.defaultLineHeight / 2;
      this.top = this.page.posAtCoords({ x: left, y }, false);
      this.moved = false;
    }
    return { ...placeAt(this.editor.state.doc, this.top), x: 0, zoom: this.zoom, rotation: 0 };
  }

  follow(place: Place): Place {
    const { taken } = this;
    if (!taken) return place;
    this.taken = undefined;
    return { ...place, ...placeAt(this.editor.state.doc, taken.changes.mapPos(positionOf(taken.doc, place), 1)) };
  }

  relayout() {
    this.tree?.relayout();
    this.editor.requestMeasure();
  }

  /** Previous or next screen; not a jump. */
  turn(step: number) {
    this.el.scrollBy(0, step * (this.el.clientHeight - this.page.defaultLineHeight));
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
    if (this.tree) this.tree.goto(this.top, down);
    const yMargin = this.top ? down : this.el.clientHeight; // the space above the first line too
    this.editor.dispatch({ effects: EditorView.scrollIntoView(this.top, { y: "start", yMargin }) });
    this.onMove();
  }

  private onScreen(at: number) {
    const spot = this.page.coordsAtPos(at);
    const { top, bottom } = this.el.getBoundingClientRect();
    return !!spot && spot.top >= top && spot.bottom <= bottom;
  }

  /** Changes the text size, keeping the row under the mouse in place. */
  zoomBy(factor: number, clientX: number, clientY: number) {
    const zoom = Math.max(MIN_ZOOM, Math.min(this.zoom * factor, MAX_ZOOM));
    if (zoom === this.zoom) return;
    const at = this.page.posAtCoords({ x: clientX, y: clientY }, false);
    const row = this.page.coordsAtPos(at);
    this.setZoom(zoom);
    this.goto(at, (row?.top ?? clientY) - this.el.getBoundingClientRect().top);
  }

  private setZoom(zoom: number) {
    this.zoom = zoom;
    this.layer.style.setProperty("--zoom", String(zoom));
    this.tree?.relayout();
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
    if (this.tree?.press(id)) {
      e.preventDefault();
      e.stopPropagation(); // left and right would turn the page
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
      effects: this.tree ? [] : this.editable.reconfigure(EditorView.editable.of(true)),
      selection: this.onScreen(head) ? undefined : { anchor: this.spot },
    });
    this.tree?.type();
    this.page.focus();
  }

  private stopTyping() {
    if (!this.writing) return;
    this.writing = false;
    this.tree?.leave();
    this.focus();
    this.choose();
    this.editor.dispatch({ effects: this.editable.reconfigure(EditorView.editable.of(false)) });
  }

  private updated(update: ViewUpdate) {
    this.tree?.update(update);
    if (!update.docChanged) return;
    this.top = update.changes.mapPos(this.top, 1);
    if (this.taken) this.taken.changes = this.taken.changes.composeDesc(update.changes);
    if (!this.tree) this.redrawSplit(update);
    this.moved = true;
    this.check();
    if (!this.writing) this.choose();
  }

  /** Draws a huge line afresh when it was split or joined: the editor would first draw all of it, for seconds. */
  private redrawSplit({ startState, state, changes }: ViewUpdate) {
    if (startState.doc.lines === state.doc.lines) return;
    let huge = false;
    changes.iterChangedRanges((_from, _to, from, to) => {
      huge ||= [from, to].some((at) => state.doc.lineAt(at).length > HUGE);
    });
    if (!huge) return;
    const { scrollTop } = this.el;
    this.editor.setState(state);
    this.el.scrollTop = scrollTop;
    if (!this.taken) this.editor.dispatch({ effects: EditorView.scrollIntoView(state.selection.main.head) });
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

  /** Shows it as a file of the new type from then on. */
  async saveAs(path: string) {
    const format = await formatOf(path);
    await this.doc.saveAs(this.editor.state, path);
    this.editor.dispatch({ effects: this.format.reconfigure(format) });
    this.choose();
    this.check();
  }

  async conflicts() {
    const conflicts = this.doc.conflicts(this.editor.state);
    if (!conflicts.length) await this.resolve([]);
    return conflicts;
  }

  async resolve(results: Result[]) {
    this.take(this.doc.resolve(this.editor.state, results));
  }

  async takeOver(from: Viewer) {
    this.take(this.doc.takeOver(this.editor.state, (from as TextView).doc));
  }

  /** Puts into the text what the file got from others. */
  private take(change?: TransactionSpec) {
    if (!change) return;
    const { doc } = this.editor.state;
    this.taken ??= { doc, changes: ChangeSet.empty(doc.length) };
    const match = this.search?.current;
    const taking = this.editor.state.update(change);
    this.editor.dispatch(taking);
    this.check();
    // The matches are others now, but the current one stays.
    if (this.search) this.repeat(match && taking.changes.mapPos(match.from, 1));
  }

  async draft() {
    return this.doc.draft(this.editor.state);
  }

  private linkUnder({ clientX: x, clientY: y, target }: MouseEvent) {
    for (const find of this.editor.state.facet(linkFinder)) {
      const url = find(this.editor, target as Element);
      if (url) return url;
    }
    const at = this.page.posAtCoords({ x, y });
    if (at === null) return;
    const line = this.editor.state.doc.lineAt(at);
    // Only what is near: a file can be one line of megabytes.
    const from = Math.max(line.from, at - 2000);
    return linkAt(this.editor.state.sliceDoc(from, Math.min(line.to, at + 2000)), at - from);
  }

  find(query: string, status: (text: string) => void, from = this.spot) {
    this.endFind();
    this.repeat = (at) => this.find(query, status, at);
    const { doc } = this.editor.state;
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
          this.tree?.unfold(match.from);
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

  /** The matches in a stretch of the text. */
  private marks(from: number, to: number): Mark[] {
    if (!this.search) return [];
    const { units, current } = this.search;
    const unit = (at: number) => Math.floor((this.editor.state.doc.lineAt(at).number - 1) / UNIT);
    const near = units.slice(unit(from), unit(to) + 1).flatMap((found) => found ?? []);
    return near.filter((match) => match.to > from && match.from < to)
      .map((match) => ({ from: match.from, to: match.to, class: match === current ? CURRENT : MATCH }));
  }
}
