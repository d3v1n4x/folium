import { ensureSyntaxTree } from "@codemirror/language";
import { type EditorState, Facet } from "@codemirror/state";
import type { Tree, TreeCursor } from "@lezer/common";

/** One line of the tree: a stretch of the source. Rows are in the order of the source, a branch before its children. */
export interface Row {
  from: number;
  /** Where its own source ends when it is open: after the opening bracket or tag, or like `to` when all of it is shown. */
  head: number;
  /** With everything under it. */
  to: number;
  /** The attributes in its opening tag, which are rows of their own. */
  cut?: [from: number, to: number];
  /** Where its closing bracket or tag starts; not for an element that holds only text. */
  tail?: number;
  depth: number;
  /** The index of the branch it is in, or -1. */
  parent: number;
  /** Can be folded. */
  branch: boolean;
  attribute: boolean;
  broken: boolean;
}

/** Where a new row goes: it replaces a stretch (mostly an empty one), with what separates it from its neighbours. */
interface Slot { from: number; to: number; before: string; after: string }
/** A row that is not in the source yet. What is typed first can decide where it goes. */
export interface Added { depth: number; slot(typed: string): Slot & { attribute: boolean } }

interface Format {
  read(tree: Tree, text: string): Row[];
  /** A new row right below one, which is shown `open` or not. */
  below(text: string, rows: Row[], index: number, open: boolean): Added | undefined;
  /** What to delete so that a stretch is gone, together with its separator. */
  remove(text: string, from: number, to: number, attribute: boolean): [from: number, to: number];
}
/** Given by the types of file that are shown as a tree. */
export const treeFormat = Facet.define<Format>();

/** Characters above which a file is shown as source: every key typed reads the rows again, 30 ms for a million. */
export const LIMIT = 1_500_000;
/** The same for rows, when they are very short. */
const MAX_ROWS = 200_000;
const MAX_DEPTH = 500;

/** The rows of the text now, however broken. */
export function rowsOf(state: EditorState): Row[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 10_000);
  return tree ? state.facet(treeFormat)[0].read(tree, state.doc.toString()) : [];
}

/** Whether these rows say more than the coloured source would. */
export function readable(rows: Row[], length: number): boolean {
  if (!rows.length) return length < 100; // nothing but space
  if (rows.length > MAX_ROWS) return false;
  const broken = rows.filter((row) => row.broken);
  const lost = broken.reduce((sum, { from, head }) => sum + head - from, 0);
  return broken.length <= rows.length / 2 || (broken.length < rows.length && lost <= length / 2);
}

/** The last row that starts at or before a position and reaches it, or the last one before. */
export function rowAt(rows: Row[], at: number): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle].from <= at) low = middle + 1;
    else high = middle;
  }
  let index = Math.max(0, low - 1);
  while (rows[index] && rows[index].to < at && rows[index].parent >= 0) index = rows[index].parent;
  return index;
}

/** The index of the next row that is not inside this one. */
export function after(rows: Row[], index: number): number {
  let next = index + 1;
  while (next < rows.length && rows[next].depth > rows[index].depth) next++;
  return next;
}

const isSpace = (char: string | undefined) => char === " " || char === "\n" || char === "\t" || char === "\r";
/** Where the space that ends at a position starts, and where the one that starts there ends. */
function spaceStart(text: string, at: number) {
  while (at > 0 && isSpace(text[at - 1])) at--;
  return at;
}
function spaceEnd(text: string, at: number) {
  while (isSpace(text[at])) at++;
  return at;
}
/** The space before a position, without empty lines. */
const spaceBefore = (text: string, at: number) => text.slice(spaceStart(text, at), at).replace(/^[^]*\n/, "\n");
/** The space between a row and the one before, taken from the row after it when there is one. */
const between = (text: string, row: Row, next?: Row) => spaceBefore(text, (next ?? row).from);

function childrenOf(rows: Row[], index: number): Row[] {
  const children: Row[] = [];
  for (let i = index + 1; i < rows.length && rows[i].parent >= index; i++) if (rows[i].parent === index) children.push(rows[i]);
  return children;
}
function siblingAfter(rows: Row[], index: number): Row | undefined {
  const next = rows[after(rows, index)];
  return next?.parent === rows[index].parent ? next : undefined;
}

/** What goes around the first child of an empty branch: lines of its own if the branch itself starts a line. */
function inside(text: string, rows: Row[], index: number): [before: string, after: string] {
  const row = rows[index];
  const own = spaceBefore(text, row.from);
  if (row.parent < 0) return ["\n  ", "\n"];
  if (!own.startsWith("\n")) return NOTHING;
  const outer = spaceBefore(text, rows[row.parent].from).replace("\n", "");
  const indent = own.slice(1);
  const unit = indent.startsWith(outer) ? indent.slice(outer.length) : "";
  return [own + (unit || "  "), own];
}

const NOTHING: [string, string] = ["", ""];

/** Collects rows while walking the syntax tree. */
class Rows extends Array<Row> {
  add(from: number, to: number, parent: number, more: Partial<Row> = {}): number {
    const depth = parent < 0 ? 0 : this[parent].depth + 1;
    return this.push({ from, head: to, to, depth, parent, branch: false, attribute: false, broken: false, ...more }) - 1;
  }
}

/** Whether there is an error directly under a node. */
function hasError(cursor: TreeCursor): boolean {
  let found = false;
  if (cursor.firstChild()) {
    do found ||= cursor.type.isError || cursor.name === "InvalidEntity" || hasError(cursor);
    while (!found && cursor.nextSibling());
    cursor.parent();
  }
  return found;
}

function readJson(tree: Tree, text: string): Row[] {
  const rows = new Rows();
  const cursor = tree.cursor();

  /** What is between two items, or before the `first` or after the `last`: a comma, and anything else is broken. */
  function gap(from: number, to: number, parent: number, first: boolean, last: boolean) {
    from = spaceEnd(text, from);
    to = spaceStart(text, to);
    if (from >= to) return;
    if (!first && text[from] === ",") {
      const next = spaceEnd(text, from + 1);
      if (next < to || !last) from = next;
      if (from >= to) return;
    }
    if (!last && text[to - 1] === ",") to = Math.max(spaceStart(text, to - 1), from + 1);
    if (from < to) rows.add(from, to, parent, { broken: true });
  }

  /** The rows of what the cursor is on, which start at `from`; returns where they end. */
  function value(from: number, parent: number, broken: boolean): number {
    const { to } = cursor;
    // A value too deep to go into is shown whole.
    if ((cursor.name !== "Object" && cursor.name !== "Array") || rows[parent]?.depth >= MAX_DEPTH) {
      rows.add(from, to, parent, { broken });
      return to;
    }
    const index = rows.add(from, to, parent, { head: cursor.from + 1, branch: true, broken });
    const row = rows[index];
    items(cursor.from + 1, index);
    if (row.tail === undefined) row.broken = true;
    else if (rows.length === index + 1) row.head = to;
    return to;
  }

  function property(parent: number): number {
    const { from, to } = cursor;
    let broken = false;
    let last = "";
    cursor.firstChild();
    do {
      broken ||= cursor.type.isError;
      last = cursor.name;
      if (last === "Object" || last === "Array") {
        const end = value(from, parent, broken);
        cursor.parent();
        return end;
      }
    } while (cursor.nextSibling());
    cursor.parent();
    rows.add(from, to, parent, { broken: broken || last === ":" || last === "PropertyName" });
    return to;
  }

  /** The children of the node the cursor is on, whose opening bracket ends at `at`. */
  function items(at: number, parent: number) {
    const { to } = cursor;
    let first = true;
    if (cursor.firstChild()) {
      do {
        const { name, from } = cursor;
        if (/^[{[,]$/.test(name) || cursor.type.isError) continue;
        if (name === "}" || name === "]") {
          gap(at, from, parent, first, true);
          rows[parent].tail = from;
          at = to;
          continue;
        }
        gap(at, from, parent, first || parent < 0, parent < 0);
        at = name === "Property" ? property(parent) : value(from, parent, parent < 0 && !first);
        first = false;
      } while (cursor.nextSibling());
      cursor.parent();
    }
    gap(at, to, parent, first || parent < 0, true);
  }

  items(0, -1);
  return rows;
}

export const json: Format = {
  read: readJson,
  below(text, rows, index, open) {
    const row = rows[index];
    const slot = (from: number, to: number, before: string, after: string) => () => ({ from, to, before, after, attribute: false });
    if (row.branch && open) {
      const [first, second] = childrenOf(rows, index);
      const depth = row.depth + 1;
      if (first) return { depth, slot: slot(first.from, first.from, "", "," + between(text, first, second)) };
      return { depth, slot: slot(spaceStart(text, row.to - 1), row.to - 1, ...inside(text, rows, index)) };
    }
    if (row.parent < 0) return; // a file has one value
    return { depth: row.depth, slot: slot(row.to, row.to, "," + between(text, row, siblingAfter(rows, index)), "") };
  },
  remove(text, from, to) {
    const start = spaceStart(text, from);
    const end = spaceEnd(text, to);
    const [before, next] = [text[start - 1], text[end]];
    const closes = next === undefined || next === "}" || next === "]";
    if (next === ",") return [from, spaceEnd(text, end + 1)];
    if (before === "," && closes) return [start - 1, to];
    if ((before === "{" || before === "[") && closes) return [start, end];
    return [before === "{" || before === "[" || !start ? from : start, to];
  },
};

function readXml(tree: Tree, text: string): Row[] {
  const rows = new Rows();
  const cursor = tree.cursor();

  /** The attributes in the tag the cursor is on. */
  function tag(index: number) {
    const row = rows[index];
    let name = cursor.from;
    if (!cursor.firstChild()) return;
    do {
      if (cursor.name === "TagName") name = cursor.to;
      else if (cursor.type.isError) row.broken = true;
      else if (cursor.name === "Attribute") {
        const { from } = cursor;
        rows.add(from, spaceStart(text, cursor.to), index, { attribute: true, broken: hasError(cursor) });
      } else if (cursor.name.endsWith("EndTag") && rows.length > index + 1) row.cut = [name, cursor.from];
    } while (cursor.nextSibling());
    cursor.parent();
    // Then the whole tag shows what is wrong.
    if (row.broken) row.cut = undefined;
  }

  function element(parent: number, broken: boolean) {
    const { from, to } = cursor;
    const index = rows.add(from, to, parent, { broken });
    const row = rows[index];
    // One too deep to go into is shown whole.
    if (row.depth > MAX_DEPTH || !cursor.firstChild()) return;
    const paired = cursor.name === "OpenTag";
    const head = cursor.to;
    tag(index);
    const content = rows.length;
    nodes(index);
    cursor.parent();
    const only = rows.length === content + 1 && text[rows[content].from] !== "<";
    const closed = !paired || row.tail !== undefined;
    row.broken ||= !closed;
    if (closed && only) {
      row.broken ||= rows.pop()!.broken;
      row.tail = undefined;
    } else if (rows.length > content) row.head = head;
    row.branch = rows.length > index + 1 || row.tail !== undefined;
    if (row.broken && row.head === to) row.cut = undefined;
  }

  /** The cursor and the nodes after it, up to the end of their parent. */
  function nodes(parent: number) {
    let start = -1;
    let end = 0;
    let broken = false;
    let roots = 0;
    const flush = () => {
      if (start < 0) return;
      const from = spaceEnd(text, start);
      // Text has no place outside of the root element.
      if (from < end) rows.add(from, spaceStart(text, end), parent, { broken: broken || parent < 0 });
      start = -1;
      broken = false;
    };
    do {
      const { name, from, to } = cursor;
      if (name === "OpenTag" || name === "SelfClosingTag") continue;
      if (cursor.type.isError && from === to) continue;
      if (/^(Text|EntityReference|CharacterReference|InvalidEntity)$/.test(name) || cursor.type.isError) {
        if (start < 0) start = from;
        end = to;
        broken ||= name === "InvalidEntity" || cursor.type.isError;
        continue;
      }
      flush();
      if (name === "Element") element(parent, parent < 0 && roots++ > 0);
      else if (name === "CloseTag") {
        if (parent >= 0) rows[parent].tail = from;
      } else if (from < to) rows.add(from, to, parent, { broken: name === "MismatchedCloseTag" || hasError(cursor) });
    } while (cursor.nextSibling());
    flush();
  }

  if (cursor.firstChild()) nodes(-1);
  return rows;
}

export const xml: Format = {
  read: readXml,
  below(text, rows, index, open) {
    const at = (from: number, to: number, before: string, after: string, attribute = false) => ({ from, to, before, after, attribute });
    const node = (i: number) => {
      const row = rows[i];
      return at(row.to, row.to, between(text, row, siblingAfter(rows, i)) || (row.parent < 0 ? "\n" : ""), "");
    };
    /** Under an open element, after its attributes. */
    const child = (i: number, typed: string) => {
      const row = rows[i];
      const [first, second] = childrenOf(rows, i).filter((each) => !each.attribute);
      if (first) return at(first.from, first.from, "", between(text, first, second));
      if (row.tail === undefined) return node(i);
      return at(spaceStart(text, row.tail), row.tail, ...(typed.startsWith("<") ? inside(text, rows, i) : NOTHING));
    };
    const row = rows[index];
    if (row.attribute) {
      const slot = (typed: string) =>
        typed.startsWith("<") ? child(row.parent, typed) : at(row.to, row.to, spaceBefore(text, row.from) || " ", "", true);
      return { depth: row.depth, slot };
    }
    if (!row.branch || !open) return { depth: row.depth, slot: () => node(index) };
    const [first, second] = childrenOf(rows, index).filter((each) => each.attribute);
    const slot = (typed: string) => first && !typed.startsWith("<")
      ? at(first.from, first.from, "", between(text, first, second) || " ", true)
      : child(index, typed);
    return { depth: row.depth + 1, slot };
  },
  remove(text, from, to, attribute) {
    const start = spaceStart(text, from);
    if (attribute) return [start, to];
    const end = spaceEnd(text, to);
    if (!start) return [from, end];
    const before = text.slice(text.lastIndexOf("<", start - 1), start);
    const opens = /^<[^/!?]/.test(before) && before.endsWith(">") && !before.endsWith("/>");
    if (opens && text.startsWith("</", end)) return [start, end];
    return [end > to || end === text.length || text[to] === "<" ? start : from, to];
  },
};
