import { indentLess, insertNewlineKeepIndent, insertTab, isolateHistory, redo, selectAll, standardKeymap, undo } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { type Annotation, type ChangeDesc, type ChangeSpec, EditorState, type Range, Transaction } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import { type Added, after, type Row, rowAt, rowsOf, treeFormat } from "./tree";

/** What the tree needs from the view it is in. */
export interface Host {
  /** The matches of the search in a stretch of the text. */
  marks(from: number, to: number): Mark[];
  type(): void;
  stopTyping(): void;
}
export interface Mark { from: number; to: number; class: string }

/** Where an editor starts: a stretch of the source. */
interface Stretch {
  from: number;
  to: number;
  depth: number;
  attribute: boolean;
  /** The first line of an open branch, whose other rows are not in it. */
  open?: boolean;
  /** The name in its closing tag, which follows the one in the opening tag. */
  name?: { from: number; to: number };
  /** Not in the source before something is typed; it is shown below the row that starts at `below`. */
  added?: Added & { below: number };
}
/** The row being edited, in an editor of its own. */
interface Typing extends Stretch {
  /** The last row in the stretch, or -1. */
  row: number;
  view: EditorView;
  el: HTMLElement;
}

/** In `shown`, the row being edited. */
const TYPING = -1;
/** Rows drawn above and below the screen. */
const SPARE = 5;
/** Characters of a row that are drawn while it is not edited: laying out a very long one takes seconds. */
const LONG = 5000;
/** Pixels above the first row, and at both sides. */
const PAD = 12;
const SIDE = 20;

const tagName = (text: string) => /^<([^\s/>]*)/.exec(text)?.[1];

function span(className: string, textContent: string) {
  return Object.assign(document.createElement("span"), { className, textContent });
}

/** A text shown as rows that fold. The editor given still holds the text: this draws it, and changes it there. */
export class TreeView {
  readonly scrollDOM: HTMLElement = document.createElement("div");
  readonly contentDOM: HTMLElement = document.createElement("div");
  defaultLineHeight = 21;
  rows: Row[];
  /** Where the folded branches start. */
  private folded = new Set<number>();
  /** The rows that are not inside a folded branch, and where each starts on the page; one more for the end. */
  private shown: number[] = [];
  private tops = new Float64Array(1);
  private readonly drawn = new Map<number, HTMLElement>();
  /** Where the text of a drawn node starts in the source. */
  private readonly starts = new WeakMap<Node, number>();
  private typing?: Typing;
  /** What the row being edited is doing to the text: changing its part, or adding itself. */
  private own?: "change" | "add";
  /** A place in the text that is followed while something is deleted. */
  private kept = 0;
  private charWidth = 8;
  private readonly ruler = span("ruler", "0".repeat(100));
  private readonly sizes = new ResizeObserver((entries) => {
    if (entries.some(({ target }) => target === this.scrollDOM)) this.relayout();
    else this.draw();
  });

  constructor(private readonly editor: EditorView, private readonly host: Host) {
    this.scrollDOM.className = "tree";
    this.scrollDOM.tabIndex = -1;
    this.scrollDOM.append(this.contentDOM, this.ruler);
    this.scrollDOM.addEventListener("scroll", () => this.draw());
    this.contentDOM.addEventListener("mousedown", (e) => this.grab(e));
    this.sizes.observe(this.scrollDOM);
    this.rows = rowsOf(editor.state);
    this.arrange();
  }

  close() {
    this.drop();
    this.sizes.disconnect();
    this.scrollDOM.remove();
  }

  focus() {
    if (this.typing) this.typing.view.focus();
    else this.scrollDOM.focus({ preventScroll: true });
  }

  /** The folded branches, to fold them again in the same text. */
  get folds(): number[] {
    return [...this.folded];
  }

  set folds(folds: number[]) {
    this.folded = new Set(folds);
    this.arrange();
  }

  private get state() {
    return this.editor.state;
  }

  private get text() {
    return this.state.doc.toString();
  }

  private isFolded(row: Row) {
    return row.branch && this.folded.has(row.from);
  }

  // Where the rows are

  /** Decides which rows are shown, and how high they are. */
  private arrange() {
    const { typing, rows } = this;
    this.shown = [];
    let placed = !typing;
    let edited = -1;
    if (typing) typing.row = -1;
    for (let i = 0; i < rows.length;) {
      const row = rows[i];
      if (typing && !placed && (typing.added ? row.from > typing.added.below : row.from >= typing.from)) {
        this.shown.push(TYPING);
        placed = true;
      }
      if (typing && !typing.added && row.from >= typing.from && row.from < typing.to && !(row.attribute && row.parent === edited)) {
        // One row for all there is in it: a new branch is drawn once typing is over.
        if (edited < 0) [edited, typing.depth] = [i, row.depth];
        if (row.depth <= typing.depth) typing.row = i;
        i++;
        continue;
      }
      this.shown.push(i);
      i = this.isFolded(row) ? after(rows, i) : i + 1;
    }
    if (!placed) this.shown.push(TYPING);
    this.measure();
  }

  /** The heights, as far as they can be told without drawing. */
  private measure() {
    const { text, shown, charWidth, defaultLineHeight } = this;
    const { clientWidth } = this.scrollDOM;
    const tops = new Float64Array(shown.length + 1);
    tops[0] = PAD;
    let newline = -1;
    shown.forEach((index, i) => {
      let height = defaultLineHeight;
      if (index === TYPING) height = this.typing!.el.offsetHeight || height;
      else if (clientWidth) {
        const row = this.rows[index];
        const indent = Math.min(row.depth * 2 * charWidth, clientWidth / 2) + 2 * charWidth;
        const columns = Math.max(1, Math.floor((clientWidth - 2 * SIDE - indent) / charWidth));
        const linesOf = (length: number) => Math.max(1, Math.ceil(length / columns));
        if (newline < row.from) newline = text.indexOf("\n", row.from) >>> 0; // none is far away
        const pieces = this.pieces(row);
        if (newline >= row.head) height *= linesOf(pieces.reduce((sum, [from, to]) => sum + to - from, 0));
        else {
          const source = pieces.map(([from, to]) => text.slice(from, to)).join("");
          height *= source.split("\n").reduce((sum, line) => sum + linesOf(line.length), 0);
        }
      }
      tops[i + 1] = tops[i] + height;
    });
    this.tops = tops;
  }

  /** The parts of the source that a row shows. */
  private pieces(row: Row): [from: number, to: number][] {
    const { from, head, cut, tail, to } = row;
    const parts: [number, number][] = cut ? [[from, cut[0]], [cut[1], head]] : [[from, head]];
    if (this.isFolded(row) && head < to && tail !== undefined) parts.push([tail, to]);
    return parts.map(([from, to]) => [from, Math.min(to, from + LONG)]);
  }

  /** The shown row at a height on the page. */
  private indexAt(y: number) {
    let low = 0;
    let high = this.shown.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.tops[middle + 1] <= y) low = middle + 1;
      else high = middle;
    }
    return Math.max(0, Math.min(low, this.shown.length - 1));
  }

  /** The shown row that a place in the text is in. */
  private find(at: number): number {
    const { typing, shown, rows } = this;
    if (typing && !typing.added && at >= typing.from && at <= typing.to) return shown.indexOf(TYPING);
    if (at >= this.state.doc.length) return Math.max(0, shown.length - 1);
    let index = rowAt(rows, at);
    while (index > 0 && !shown.includes(index)) index = rows[index].parent;
    return Math.max(0, shown.indexOf(index));
  }

  private startOf(i: number) {
    const index = this.shown[i];
    return (index === TYPING ? this.typing!.from : this.rows[index]?.from) ?? 0;
  }

  // Drawing

  /** Reads the sizes again after the window or the text size changed. */
  relayout() {
    const { width, height } = this.ruler.getBoundingClientRect();
    if (!height) return; // not on screen
    this.charWidth = width / 100;
    this.defaultLineHeight = height;
    this.stay(() => this.measure());
    this.redraw();
  }

  /** Changes the rows while one of them, mostly the first on screen, stays where it is. */
  private stay(action: () => void, at = this.startOf(this.indexAt(this.scrollDOM.scrollTop)), changes?: ChangeDesc) {
    const { scrollTop } = this.scrollDOM;
    const top = this.tops[this.find(at)];
    action();
    this.stretch();
    if (scrollTop) this.scrollDOM.scrollTop = scrollTop + this.tops[this.find(changes ? changes.mapPos(at, 1) : at)] - top;
  }

  private stretch() {
    this.contentDOM.style.height = `${this.tops[this.shown.length] + PAD}px`;
  }

  /** Draws every row near the screen again. */
  private redraw() {
    for (const el of this.drawn.values()) if (el !== this.typing?.el) el.remove();
    this.drawn.clear();
    this.draw();
  }

  /** Draws the rows that came near the screen, and moves them when one is higher than was thought. */
  private draw() {
    const { scrollDOM, drawn, shown } = this;
    if (!scrollDOM.isConnected) return;
    this.stretch();
    for (let round = 0; round < 5; round++) {
      const first = Math.max(0, this.indexAt(scrollDOM.scrollTop) - SPARE);
      const last = Math.min(shown.length - 1, this.indexAt(scrollDOM.scrollTop + scrollDOM.clientHeight) + SPARE);
      for (const [i, el] of drawn) {
        if ((i >= first && i <= last) || el === this.typing?.el) continue;
        el.remove();
        drawn.delete(i);
      }
      if (this.typing) this.put(shown.indexOf(TYPING)); // it has the keyboard
      const { main } = this.state.selection;
      const current = !this.typing && main.empty ? this.find(main.head) : -1;
      for (let i = first; i <= last; i++) this.put(i, i === current);
      const heights = new Map([...drawn].map(([i, el]) => [i, el.getBoundingClientRect().height]));
      const height = (i: number) => this.tops[i + 1] - this.tops[i];
      for (const [i, real] of heights) if (!real || Math.abs(real - height(i)) < 0.5) heights.delete(i);
      if (!heights.size) return;
      this.stay(() => {
        const all = shown.map((_, i) => heights.get(i) ?? height(i));
        all.forEach((height, i) => (this.tops[i + 1] = this.tops[i] + height));
      });
      for (const [i, el] of drawn) el.style.top = `${this.tops[i]}px`;
    }
  }

  private put(i: number, current = false) {
    if (this.drawn.has(i)) return;
    const row = this.shown[i] === TYPING ? this.typing! : this.rows[this.shown[i]];
    const el = "el" in row ? row.el : this.rowElement(row);
    el.classList.toggle("current", current);
    el.style.top = `${this.tops[i]}px`;
    el.style.setProperty("--depth", String(row.depth));
    this.drawn.set(i, el);
    if (!el.isConnected) this.contentDOM.append(el);
  }

  private rowElement(row: Row) {
    const el = document.createElement("div");
    el.className = "row";
    el.classList.toggle("broken", row.broken);
    const folded = this.isFolded(row);
    if (row.branch) el.append(span("fold", folded ? "▸" : "▾"));
    this.pieces(row).forEach(([from, to], i, { length }) => {
      el.append(...this.spans(from, to));
      // What is folded is before the end, if that is shown.
      if (to - from === LONG || (folded && i === Math.max(0, length - 2))) el.append(span("tok-comment", "…"));
    });
    return el;
  }

  /** A stretch of the source, coloured. */
  private spans(from: number, to: number): HTMLElement[] {
    const marks = this.marks(from, to);
    const { main } = this.state.selection;
    if (!main.empty) marks.push({ from: main.from, to: main.to, class: "selected" });
    const near = marks.filter((mark) => mark.to > from && mark.from < to);
    const edges = near.flatMap((mark) => [Math.max(from, mark.from), Math.min(to, mark.to)]);
    const sorted = [...new Set([from, to, ...edges])].sort((a, b) => a - b);
    return sorted.slice(1).map((end, i) => {
      const start = sorted[i];
      const classes = near.filter((mark) => mark.from <= start && mark.to >= end).map((mark) => mark.class);
      const el = span(classes.join(" "), this.state.sliceDoc(start, end));
      this.starts.set(el.firstChild!, start);
      return el;
    });
  }

  /** The colours and matches in a stretch of the source. */
  private marks(from: number, to: number): Mark[] {
    const marks: Mark[] = [];
    highlightTree(syntaxTree(this.state), classHighlighter, (from, to, name) => marks.push({ from, to, class: name }), from, to);
    return [...marks, ...this.host.marks(from, to)];
  }

  // Places, told like an `EditorView` does

  posAtCoords(coords: { x: number; y: number }, precise: false): number;
  posAtCoords(coords: { x: number; y: number }): number | null;
  posAtCoords({ x, y }: { x: number; y: number }, precise = true): number | null {
    const i = this.indexAt(y - this.scrollDOM.getBoundingClientRect().top + this.scrollDOM.scrollTop);
    if (this.shown[i] === TYPING) {
      const { added, from, view } = this.typing!;
      if (added) return precise ? null : from;
      const at = precise ? view.posAtCoords({ x, y }) : view.posAtCoords({ x, y }, false);
      return at === null ? null : at + from;
    }
    const caret = document.caretRangeFromPoint?.(x, y);
    const start = caret && this.starts.get(caret.startContainer);
    if (start != null && this.drawn.get(i)?.contains(caret!.startContainer)) return start + caret!.startOffset;
    return precise ? null : this.startOf(i);
  }

  coordsAtPos(at: number): { top: number; bottom: number } | null {
    const i = this.find(at);
    const { typing } = this;
    if (this.shown[i] === TYPING && !typing!.added) return typing!.view.coordsAtPos(at - typing!.from);
    for (const { firstChild: text } of this.drawn.get(i)?.children ?? []) {
      const start = text && this.starts.get(text);
      if (start == null || at < start || at >= start + text!.textContent!.length) continue;
      const range = document.createRange();
      range.setStart(text!, at - start);
      range.setEnd(text!, at - start + 1);
      return range.getBoundingClientRect();
    }
    const top = this.scrollDOM.getBoundingClientRect().top - this.scrollDOM.scrollTop + this.tops[i];
    return { top, bottom: top + this.defaultLineHeight };
  }

  /** Scrolls so that a place in the text is at the top of the window, or `down` pixels under it. */
  goto(at: number, down = 0) {
    const { scrollDOM } = this;
    this.stretch();
    scrollDOM.scrollTop = at ? this.tops[this.find(at)] - down : 0;
    this.draw();
    const top = at ? this.coordsAtPos(at)?.top : undefined;
    if (top === undefined) return;
    // It may be further down in a long row.
    scrollDOM.scrollTop += top - scrollDOM.getBoundingClientRect().top - down;
    this.draw();
  }

  /** Unfolds the branches that hide a place in the text. */
  unfold(at: number) {
    let hidden = false;
    for (let i = this.rows[rowAt(this.rows, at)]?.parent ?? -1; i >= 0; i = this.rows[i].parent) {
      hidden = this.folded.delete(this.rows[i].from) || hidden;
    }
    if (hidden) this.renew();
  }

  /** Shows the rows as they are after `change`. */
  private renew(change = () => {}, at?: number, changes?: ChangeDesc) {
    this.stay(() => {
      change();
      this.arrange();
    }, at, changes);
    this.redraw();
  }

  // Walking and changing

  /** The row the cursor is in, or the first one on screen when that is scrolled away. */
  private get current() {
    if (this.typing) return this.shown.indexOf(TYPING);
    const i = this.find(this.state.selection.main.head);
    const { scrollTop, clientHeight } = this.scrollDOM;
    if (this.tops[i + 1] > scrollTop && this.tops[i] < scrollTop + clientHeight) return i;
    return this.indexAt(scrollTop + this.defaultLineHeight / 2);
  }

  /** The keys that work while not typing; whether this is one. */
  press(id: string): boolean {
    const actions: Record<string, () => void> = {
      ArrowUp: () => this.move(-1),
      ArrowDown: () => this.move(1),
      ArrowLeft: () => this.fold(this.current, true),
      ArrowRight: () => this.fold(this.current, false),
      KeyD: () => this.remove(),
    };
    actions[id]?.();
    return id in actions;
  }

  private select(at: number) {
    this.editor.dispatch({ selection: { anchor: Math.min(at, this.state.doc.length) } });
  }

  private fold(i: number, folded: boolean) {
    const row = this.rows[this.shown[i]];
    if (!row) return;
    this.select(row.from);
    if (!row.branch || this.folded.has(row.from) === folded) return;
    this.renew(() => (folded ? this.folded.add(row.from) : this.folded.delete(row.from)), row.from);
  }

  /** Scrolls no further than needed to see the current row. */
  private see(i = this.current) {
    const { scrollDOM } = this;
    const { scrollTop, clientHeight } = scrollDOM;
    const top = i ? this.tops[i] : 0;
    const bottom = this.tops[i + 1] + (i === this.shown.length - 1 ? PAD : 0);
    if (top < scrollTop || bottom - top > clientHeight) scrollDOM.scrollTop = top;
    else if (bottom > scrollTop + clientHeight) scrollDOM.scrollTop = bottom - clientHeight;
    this.draw();
  }

  /** To the row above or below, where typing goes on, under or over where the cursor was. */
  private move(by: number, x = 0) {
    const to = this.current + by;
    if (to < 0 || to >= this.shown.length) return;
    this.kept = this.startOf(to);
    const { typing } = this;
    this.leave();
    this.select(this.kept);
    const i = this.find(this.kept);
    if (typing) this.type();
    this.see(i);
    if (!typing) return;
    this.focus();
    const { view } = this.typing!;
    const row = view.contentDOM.getBoundingClientRect();
    view.dispatch({ selection: { anchor: view.posAtCoords({ x, y: by > 0 ? row.top + 2 : row.bottom - 2 }, false) } });
  }

  /** Deletes the current row, with what is under it. */
  private remove() {
    const i = this.current;
    const index = this.shown[i];
    const row = this.rows[index];
    if (!row) return;
    const last = this.rows[after(this.rows, index)]?.parent !== row.parent;
    this.kept = last ? this.startOf(Math.max(0, i - 1)) : row.to;
    this.erase(row);
    this.select(this.kept);
    this.see();
  }

  private erase({ from, to, attribute }: Pick<Row, "from" | "to" | "attribute">) {
    const [start, end] = this.state.facet(treeFormat)[0].remove(this.text, from, to, attribute);
    this.editor.dispatch({ changes: { from: start, to: end } });
  }

  /** The mouse folds, selects, or tells where to type. */
  private grab(e: MouseEvent) {
    const on = e.target as HTMLElement;
    if (e.button !== 0 || e.ctrlKey || this.typing?.el.contains(on)) return;
    e.preventDefault(); // the selection is drawn here
    const fold = on.className === "fold";
    const i = this.indexAt(e.clientY - this.scrollDOM.getBoundingClientRect().top + this.scrollDOM.scrollTop);
    this.kept = fold ? this.startOf(i) : this.posAtCoords({ x: e.clientX, y: e.clientY }, false);
    this.host.stopTyping();
    this.select(this.kept);
    if (fold) return this.fold(this.find(this.kept), on.textContent === "▾");
    const anchor = this.kept;
    const over = new AbortController();
    addEventListener("mousemove", ({ clientX: x, clientY: y }) => {
      const { top, bottom } = this.scrollDOM.getBoundingClientRect();
      this.scrollDOM.scrollTop += Math.min(0, y - top) + Math.max(0, y - bottom);
      const head = this.posAtCoords({ x, y: Math.max(top, Math.min(y, bottom - 1)) }, false);
      if (head !== this.state.selection.main.head) this.editor.dispatch({ selection: { anchor, head } });
    }, over);
    addEventListener("mouseup", () => {
      over.abort();
      if (this.state.selection.main.empty) this.host.type();
    }, over);
  }

  // Typing

  /** Puts an editor in the row the cursor is in. */
  type() {
    if (this.typing) return;
    const row = this.rows[this.shown[this.find(this.state.selection.main.head)]];
    if (!row) return this.start({ from: 0, to: this.state.doc.length, depth: 0, attribute: false });
    const { from, to, head, tail, depth, attribute } = row;
    if (this.isFolded(row) || head === to) return this.start({ from, to, depth, attribute });
    const name = tagName(this.state.sliceDoc(from, head));
    const closing = name && tail !== undefined && this.state.sliceDoc(tail + 2, tail + 2 + name.length) === name;
    this.start({
      from, to: head, depth, attribute, open: true,
      name: closing ? { from: tail + 2, to: tail + 2 + name.length } : undefined,
    });
  }

  private start(where: Stretch) {
    const { from, to, added } = where;
    const doc = added ? "" : this.state.sliceDoc(from, to);
    const inside = (at: number) => Math.max(0, Math.min(at - from, doc.length));
    const { anchor, head } = this.state.selection.main;
    const el = document.createElement("div");
    el.className = "row typing";
    const view = new EditorView({
      parent: el,
      state: EditorState.create({
        doc,
        selection: { anchor: inside(anchor), head: inside(head) },
        extensions: [
          this.keys(),
          EditorView.lineWrapping,
          drawSelection(),
          EditorView.decorations.of((view) => this.decorations(view)),
          EditorView.domEventHandlers({
            // Without a selection these would take the whole line.
            copy: (_, view) => view.state.selection.main.empty,
            cut: (_, view) => view.state.selection.main.empty,
          }),
        ],
      }),
      dispatchTransactions: (transactions, view) => {
        for (const transaction of transactions) this.forward(transaction);
        view.update(transactions);
      },
    });
    this.sizes.observe(el);
    this.renew(() => (this.typing = { ...where, row: -1, view, el }));
    view.dispatch({}); // the colours
  }

  private keys() {
    const all = (view: EditorView) => {
      const { from, to } = view.state.selection.main;
      if (from > 0 || to < view.state.doc.length) return selectAll(view);
      // The whole row is selected already: now the whole file.
      this.host.stopTyping();
      return selectAll(this.editor);
    };
    const go = (by: number) => (view: EditorView) => {
      const { main } = view.state.selection;
      const [here, there] = [main.head, view.moveVertically(main, by > 0).head].map((at) => view.coordsAtPos(at));
      if (here && there && Math.abs(there.top - here.top) > 2) return false; // another line of the same row
      this.move(by, here?.left);
      return true;
    };
    return keymap.of([
      { key: "Mod-z", run: () => undo(this.editor), preventDefault: true },
      { key: "Mod-y", run: () => redo(this.editor), preventDefault: true },
      { key: "Mod-a", run: all },
      { key: "ArrowUp", run: go(-1) },
      { key: "ArrowDown", run: go(1) },
      { key: "Enter", run: () => this.add(), shift: insertNewlineKeepIndent },
      { key: "Tab", run: insertTab, shift: indentLess, preventDefault: true },
      ...standardKeymap,
    ]);
  }

  private decorations(view: EditorView) {
    const { typing } = this;
    if (typing?.view !== view || typing.added) return Decoration.none;
    const marks: Range<Decoration>[] = [];
    for (const { from, to } of view.visibleRanges) {
      for (const mark of this.marks(from + typing.from, to + typing.from)) {
        const start = Math.max(from, mark.from - typing.from);
        const end = Math.min(to, mark.to - typing.from);
        if (start < end) marks.push(Decoration.mark({ class: mark.class }).range(start, end));
      }
    }
    return Decoration.set(marks, true);
  }

  /** Makes a change of the row being edited in the text itself. */
  private forward(transaction: Transaction) {
    const { docChanged, startState, newDoc, newSelection, selection, changes } = transaction;
    const typing = this.typing!;
    if (!docChanged && (typing.added || !selection)) return;
    const specs: ChangeSpec[] = [];
    const event = transaction.annotation(Transaction.userEvent);
    const annotations: Annotation<unknown>[] = event ? [Transaction.userEvent.of(event)] : [];
    this.own = typing.added ? "add" : "change";
    if (typing.added) {
      const typed = newDoc.toString();
      if (!typed.trim()) return void (this.own = undefined);
      const { from, to, before, after, attribute } = typing.added.slot(typed);
      specs.push({ from, to, insert: before + typed + after });
      annotations.push(isolateHistory.of("before"));
      Object.assign(typing, { from: from + before.length, attribute, added: undefined });
    } else if (docChanged) {
      changes.iterChanges((from, to, _from, _to, insert) =>
        specs.push({ from: typing.from + from, to: typing.from + to, insert }));
      const { name } = typing;
      if (name) {
        // Without a name for a moment, the closing tag keeps the last one.
        const old = this.state.sliceDoc(name.from, name.to);
        const typed = tagName(newDoc.sliceString(0, 1000)) || old;
        if (typed !== old) specs.push({ from: name.from, to: name.to, insert: typed });
        const from = name.from + newDoc.length - startState.doc.length;
        typing.name = { from, to: from + typed.length };
      }
    }
    typing.to = typing.from + newDoc.length;
    const { anchor, head } = newSelection.main;
    try {
      this.editor.dispatch({
        changes: specs, annotations, selection: { anchor: typing.from + anchor, head: typing.from + head },
      });
    } finally {
      this.own = undefined;
    }
  }

  /** Starts a row below the one being edited. */
  private add() {
    const { row, added, open: first } = this.typing!;
    const above = this.rows[row];
    if (added || !above) return true;
    const open = !this.isFolded(above) && (first || above.head === above.to);
    const next = this.state.facet(treeFormat)[0].below(this.text, this.rows, row, open);
    if (!next) return true;
    const below = this.rows[open ? row : after(this.rows, row) - 1].from;
    this.leave();
    this.select(above.from);
    this.start({ from: below, to: below, depth: next.depth, attribute: false, added: { ...next, below } });
    this.see();
    this.focus();
    return true;
  }

  private drop() {
    const { typing } = this;
    if (!typing) return;
    this.typing = undefined;
    this.sizes.unobserve(typing.el);
    typing.view.destroy();
    typing.el.remove();
  }

  /** Ends the typing in a row, which disappears when nothing is left in it. */
  leave() {
    const { typing } = this;
    if (!typing) return;
    const { from, to, added, attribute } = typing;
    this.renew(() => this.drop());
    if (!added && !this.state.sliceDoc(from, to).trim() && this.text.trim()) this.erase({ from, to, attribute });
  }

  /** Follows a change of the text, of the selection or of the matches. */
  update({ docChanged, selectionSet, changes, transactions }: ViewUpdate) {
    const { typing, own } = this;
    const focused = this.scrollDOM.contains(document.activeElement);
    if (docChanged) {
      this.kept = changes.mapPos(this.kept, 1);
      const stays = own === "change" ? typing!.from : -1;
      this.folded = new Set([...this.folded].map((at) => (at === stays ? at : changes.mapPos(at, 1))));
      const read = () => (this.rows = rowsOf(this.state));
      if (own) this.renew(read, typing!.from);
      else this.renew(() => (read(), this.drop()), undefined, changes);
    } else if (own || !selectionSet) this.redraw();
    if (typing && !own && (docChanged || selectionSet)) {
      // Undone, replaced or found: typing goes on where the cursor is now.
      this.leave();
      this.type();
      if (focused) this.focus();
    } else if (selectionSet && !docChanged && !own) this.redraw();
    if (!own) this.typing?.view.dispatch({}); // the matches
    if (transactions.some((each) => each.isUserEvent("undo") || each.isUserEvent("redo"))) this.see();
  }
}
