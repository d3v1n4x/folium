import { markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { countColumn, type EditorState, type Extension, type Line, Prec, type Range, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { linkFinder } from "./links";

/**
 * Markdown is drawn from its source: what is markup is hidden or replaced, except in the lines being edited. Hidden
 * markup at the start of a line or on a line of its own keeps its room, so that the text around it stays where it is.
 */

type Tree = ReturnType<typeof syntaxTree>;
type Node = ReturnType<Tree["resolveInner"]>;
type Span = [from: number, to: number];

/** Edited, and so shown as source, as a whole. */
const BLOCKS = new Set(["FencedCode", "CodeBlock", "Table"]);
/** Time to parse up to the screen before it is drawn, in ms; what takes longer is drawn as source first. */
const PARSE_TIME = 200;
/** Columns of text that a table column keeps as long as another one is wider. */
const NARROW = 12;
/** Columns that a picture gets in a table. */
const PICTURE_WIDTH = 24;
/** A deeper list or quote does not indent the rows that a long line wraps to. */
const MAX_INDENT = 40;

const HIDDEN = Decoration.replace({});
const GHOST = Decoration.mark({ class: "md-ghost" });
// Inclusive, to go around a picture that is all of the text.
const LINK = Decoration.mark({ class: "md-link", inclusive: true });
const STRIKE = Decoration.mark({ class: "md-strike" });
const CODE = Decoration.mark({ class: "md-inline-code" });

// Addresses

const unescaped = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, "$1").replace(/&amp;/g, "&");
const labelKey = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase();

const definitions = new WeakMap<Text, Map<string, string>>();

/** Where a `[label]: address` line of the file leads. */
function defined(doc: Text, label: string): string | undefined {
  let known = definitions.get(doc);
  if (!known) {
    definitions.set(doc, (known = new Map()));
    for (const line of doc.iterLines()) {
      // `[^1]:` is a footnote.
      const found = line.includes("]:") && /^[\s>]*\[([^\]^][^\]]*)\]:\s*(<[^>]*>|\S+)/.exec(line);
      if (found && !known.has(labelKey(found[1]))) known.set(labelKey(found[1]), found[2]);
    }
  }
  return known.get(labelKey(label));
}

/** What a link or a picture points to, and where its text is; nothing for brackets that are neither. */
function target(node: Node, doc: Text): { address: string; text: Span } | undefined {
  const [open, close] = node.getChildren("LinkMark");
  if (!close) return;
  const text: Span = [open.to, close.from];
  const url = node.getChild("URL");
  const label = node.getChild("LinkLabel");
  const name = label && label.to - label.from > 2 ? doc.sliceString(label.from + 1, label.to - 1) : doc.sliceString(...text);
  const address = url ? doc.sliceString(url.from, url.to) : defined(doc, name);
  return address === undefined ? undefined : { address: unescaped(address.replace(/^<(.*)>$/, "$1")), text };
}

/** The path of a picture on this computer; nothing for one from the web. */
export function localPath(address: string): string | undefined {
  const path = address.replace(/^file:\/\/\/(?=[a-z]:)/i, "").replace(/\?.*$/, "");
  if (!path || /^([a-z][a-z\d+.-]+:|[\\/]{2})/i.test(path)) return;
  try {
    return decodeURIComponent(path);
  } catch {
    return path; // a name with a % in it
  }
}

/** The local picture that is drawn in place of `node`. */
function pictureOf(node: Node, doc: Text): { path: string; alt: string } | undefined {
  const found = target(node, doc);
  const path = found && localPath(found.address);
  if (!path || doc.lineAt(node.from).to < node.to) return;
  return { path, alt: doc.sliceString(...found.text) };
}

// Markup

/** The markup of something within a line, which takes no room when hidden. */
function markup(node: Node, doc: Text): Span[] {
  const { name, from, to } = node;
  switch (name) {
    case "EmphasisMark":
    case "StrikethroughMark":
      return [[from, to]];
    case "CodeMark":
      return node.parent!.name === "InlineCode" ? [[from, to]] : [];
    case "HeaderMark": {
      if (!node.parent!.name.startsWith("ATX")) return [];
      const line = doc.lineAt(from);
      const before = line.text.slice(0, from - line.from);
      const after = line.text.slice(to - line.from);
      return node.prevSibling
        ? [[from - (before.length - before.trimEnd().length), to]]
        : [[from, to + after.length - after.trimStart().length]];
    }
    case "Escape":
      return [[from, from + 1]];
    case "HardBreak":
      return doc.sliceString(from, from + 1) === "\\" ? [[from, from + 1]] : [];
    case "Autolink":
      return node.getChildren("LinkMark").map((mark) => [mark.from, mark.to]);
    case "Link":
    case "Image": {
      const text = target(node, doc)?.text;
      return text && doc.sliceString(...text).trim() ? [[from, text[0]], [text[1], to]] : [];
    }
    default:
      return [];
  }
}

const WIDE = /[\p{Emoji_Presentation}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u{3000}-\u{303f}\u{ff01}-\u{ff60}]/u;

/** The columns that a text takes in a monospace font. */
function width(text: string): number {
  if (/^[ -~]*$/.test(text)) return text.length;
  let columns = 0;
  for (const char of text) {
    if (!/[\p{M}\p{Cf}]/u.test(char)) columns += WIDE.test(char) ? 2 : 1;
  }
  return columns;
}

// Tables

interface Table { widths: number[]; aligned: string[] }
/** Those of large tables, whose part of the syntax tree lives on while other parts of the file change. */
const tables = new WeakMap<object, Table>();

/** The cells of a row by column, and the number of columns; an empty cell has no node. */
function cellsOf(row: Node): { cells: Node[]; count: number } {
  const cells: Node[] = [];
  let column = 0;
  for (let node = row.firstChild; node; node = node.nextSibling) {
    if (node.name === "TableCell") cells[column] = node;
    else if (node.name === "TableDelimiter" && node.prevSibling) column++; // the first one only opens the row
  }
  return { cells, count: column + (row.lastChild?.name === "TableCell" ? 1 : 0) };
}

function measureTable(table: Node, doc: Text): Table {
  const key = table.tree;
  const known = key && tables.get(key);
  if (known) return known;
  const widths: number[] = [];
  let aligned: string[] = [];
  for (let row = table.firstChild; row; row = row.nextSibling) {
    if (row.name === "TableDelimiter") {
      const parts = doc.sliceString(row.from, row.to).replace(/^\s*\||\|\s*$/g, "").split("|").map((part) => part.trim());
      aligned = parts.map((part) => (part.endsWith(":") ? (part.startsWith(":") ? "center" : "right") : "left"));
    } else if (row.name !== "QuoteMark") {
      const { cells, count } = cellsOf(row);
      for (let i = 0; i < count; i++) widths[i] = Math.max(widths[i] ?? 1, cells[i] ? cellWidth(cells[i], doc) : 1);
    }
  }
  const measured = { widths, aligned };
  if (key) tables.set(key, measured);
  return measured;
}

function cellWidth(cell: Node, doc: Text): number {
  let columns = width(doc.sliceString(cell.from, cell.to));
  const visit = (node: Node) => {
    if (node.name === "Image" && pictureOf(node, doc)) {
      columns += PICTURE_WIDTH - width(doc.sliceString(node.from, node.to));
      return;
    }
    for (const span of markup(node, doc)) columns -= width(doc.sliceString(...span));
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
  };
  visit(cell);
  return columns;
}

// Widgets

class Mark extends WidgetType {
  constructor(private readonly look: string, private readonly text = "", private readonly style = "") {
    super();
  }

  eq(other: Mark) {
    return other.look === this.look && other.text === this.text && other.style === this.style;
  }

  toDOM() {
    const el = document.createElement("span");
    el.className = this.look;
    el.textContent = this.text;
    el.style.cssText = this.style;
    return el;
  }

  ignoreEvent() {
    return false; // a click on it is a click on the text
  }
}

const BULLET = Decoration.replace({ widget: new Mark("md-bullet", "•") });
const BOX = Decoration.replace({ widget: new Mark("md-box") });
const TICKED = Decoration.replace({ widget: new Mark("md-box md-ticked") });

/** The pictures of one view, as they were when first shown. */
class Pictures {
  private readonly urls = new Map<string, Promise<string>>();
  readonly sizes = new Map<string, Span>();

  constructor(private readonly file: string) {}

  url(path: string): Promise<string> {
    let url = this.urls.get(path);
    if (!url) {
      // The one kind that a browser does not recognize by itself.
      const type = /\.svg$/i.test(path) ? "image/svg+xml" : "";
      url = invoke<ArrayBuffer>("open_picture", { file: this.file, path }).then((bytes) => URL.createObjectURL(new Blob([bytes], { type })));
      this.urls.set(path, url);
    }
    return url;
  }

  close() {
    for (const url of this.urls.values()) url.then(URL.revokeObjectURL, () => {});
  }
}

/** A picture; `below` its source while that is being edited. */
class Picture extends WidgetType {
  constructor(private readonly path: string, private readonly alt: string, private readonly below: boolean, private readonly all: Pictures) {
    super();
  }

  eq(other: Picture) {
    return other.path === this.path && other.alt === this.alt && other.below === this.below && other.all === this.all;
  }

  toDOM(view: EditorView) {
    const el = document.createElement("span");
    el.className = this.below ? "md-picture md-below" : "md-picture";
    const img = document.createElement("img");
    img.draggable = false;
    const size = this.all.sizes.get(this.path);
    if (size) [img.width, img.height] = size; // no jump while it loads again
    const failed = () => {
      el.classList.add("md-missing");
      el.textContent = this.below ? "" : this.alt || this.path;
      view.requestMeasure();
    };
    img.onload = () => {
      this.all.sizes.set(this.path, [img.naturalWidth, img.naturalHeight]);
      view.requestMeasure();
    };
    img.onerror = failed;
    this.all.url(this.path).then((url) => (img.src = url), failed);
    el.append(img);
    return el;
  }

  ignoreEvent() {
    return false;
  }
}

// Drawing

/** The lines being edited, with the whole of a block that one of them is in. */
function editedLines({ doc, selection }: EditorState, tree: Tree): Span[] {
  return selection.ranges.map((range) => {
    const first = doc.lineAt(range.from);
    const last = doc.lineAt(range.to);
    let { from } = first;
    let { to } = last;
    for (const line of [first, last]) {
      tree.iterate({
        from: line.from,
        to: line.to,
        enter: (node) => {
          if (!BLOCKS.has(node.name)) return;
          from = Math.min(from, doc.lineAt(node.from).from);
          to = Math.max(to, node.to);
          return false;
        },
      });
    }
    return [from, to];
  });
}

/** What a line gets as a whole; `bars` are the columns of its quote marks. */
interface Look { line: Line; classes: Set<string>; indent: number; bars: number[]; style: string }

/** The decorations of what is near the screen; those of table cells apart, as they go around all others. */
function draw({ state: { doc }, visibleRanges }: EditorView, tree: Tree, edited: Span[], pictures: Pictures) {
  const inline: Range<Decoration>[] = [];
  const cells: Range<Decoration>[] = [];
  const looks = new Map<number, Look>();
  const isEdited = (at: number) => edited.some(([from, to]) => at >= from && at <= to);

  const lookOf = (line: Line) => {
    let look = looks.get(line.from);
    if (!look) looks.set(line.from, (look = { line, classes: new Set(), indent: 0, bars: [], style: "" }));
    return look;
  };
  const eachLine = (from: number, to: number, job: (line: Line, from: number, to: number) => void) => {
    for (let at = from; at <= to;) {
      const line = doc.lineAt(at);
      job(line, at, Math.min(to, line.to));
      at = line.to + 1;
    }
  };
  /** In place of markup, so not where that is being edited. */
  const put = (decoration: Decoration, from: number, to: number) =>
    eachLine(from, to, (_, a, b) => {
      if (a < b && !isEdited(a)) inline.push(decoration.range(a, b));
    });
  const style = (decoration: Decoration, from: number, to: number) => {
    if (from < to) inline.push(decoration.range(from, to));
  };
  /** The text of a line starts after `to` and the spaces there. */
  const indent = (line: Line, to: number) => {
    const look = lookOf(line);
    const rest = line.text.slice(to - line.from);
    look.indent = Math.max(look.indent, line.length - rest.trimStart().length);
  };

  const drawRow = (row: Node) => {
    const line = doc.lineAt(row.from);
    if (isEdited(line.from)) return;
    const { widths, aligned } = measureTable(row.parent!, doc);
    const found = cellsOf(row).cells;
    const look = lookOf(line);
    look.classes.add("md-row");
    if (row.name === "TableHeader") look.classes.add("md-head");
    const kind = (i: number) => (i ? "md-cell md-next" : "md-cell");
    // A table too wide for the window takes from its wide columns first.
    const room = (i: number) => (widths[i] > NARROW ? `1000000 ${widths[i]}ch;min-width:${NARROW}ch` : `1 ${widths[i]}ch`);
    const css = (i: number) => `flex:0 ${room(i)};text-align:${aligned[i] ?? "left"}`;
    const blank = (i: number, at: number, side: number) =>
      inline.push(Decoration.widget({ widget: new Mark(kind(i), "", css(i)), side }).range(at));
    let at = line.from;
    let empty: number[] = [];
    widths.forEach((_, i) => {
      const cell = found[i];
      if (!cell) return void empty.push(i);
      if (at < cell.from) inline.push(HIDDEN.range(at, cell.from));
      for (const n of empty) blank(n, cell.from, -1);
      cells.push(Decoration.mark({ class: kind(i), attributes: { style: css(i) }, inclusive: true }).range(cell.from, cell.to));
      at = cell.to;
      empty = [];
    });
    if (at < line.to) inline.push(HIDDEN.range(at, line.to));
    for (const n of empty) blank(n, line.to, 1);
  };

  /** Returns whether to go on inside. Not `fresh` when an earlier range had the node too. */
  const enter = (node: Node, start: number, end: number, fresh: boolean): boolean => {
    const { name, from, to } = node;
    const lines = (job: (line: Line) => void) => eachLine(Math.max(from, start), Math.min(to, end), job);
    const level = /^(?:ATX|Setext)Heading(\d)$/.exec(name)?.[1];
    if (level) lines((line) => lookOf(line).classes.add(`md-h${level}`));
    if (name === "FencedCode" || name === "CodeBlock") lines((line) => lookOf(line).classes.add("md-code"));
    if (name === "ListItem" || name === "Blockquote") lines((line) => indent(line, line.from));
    if (!fresh) return true;

    if (name === "Image") {
      const picture = pictureOf(node, doc);
      if (picture) {
        const below = isEdited(from);
        const widget = new Picture(picture.path, picture.alt, below, pictures);
        inline.push(below ? Decoration.widget({ widget, side: 1 }).range(to) : Decoration.replace({ widget }).range(from, to));
        return below;
      }
    }
    for (const span of markup(node, doc)) put(HIDDEN, ...span);
    switch (name) {
      case "Strikethrough":
        style(STRIKE, from, to);
        break;
      case "InlineCode":
        style(CODE, from, to);
        break;
      case "Link":
      case "Image": {
        const text = target(node, doc)?.text;
        if (text) style(LINK, ...text);
        break;
      }
      case "HeaderMark":
        if (node.parent!.name.startsWith("Setext")) put(GHOST, from, to);
        break;
      case "CodeMark":
        if (node.parent!.name === "FencedCode") put(GHOST, from, doc.lineAt(from).to); // with the language
        break;
      case "ListMark":
        indent(doc.lineAt(from), to);
        if (node.parent!.parent!.name === "BulletList") put(node.nextSibling?.name === "Task" ? GHOST : BULLET, from, to);
        break;
      case "TaskMarker":
        indent(doc.lineAt(from), to);
        put(/x/i.test(doc.sliceString(from, to)) ? TICKED : BOX, from, to);
        break;
      case "QuoteMark": {
        const line = doc.lineAt(from);
        indent(line, to);
        if (!isEdited(from)) lookOf(line).bars.push(countColumn(line.text.slice(0, from - line.from), 4));
        put(GHOST, from, to);
        break;
      }
      case "TableHeader":
      case "TableRow":
        drawRow(node);
        break;
      case "TableDelimiter": {
        if (node.parent!.name !== "Table" || isEdited(from)) break;
        const { widths } = measureTable(node.parent!, doc);
        const look = lookOf(doc.lineAt(from));
        look.classes.add("md-rule");
        look.style = `--width:${widths.reduce((sum, columns) => sum + columns + 2, -1)}ch;`;
        put(GHOST, from, to);
        break;
      }
    }
    return true;
  };

  let done = -1;
  for (const { from, to } of visibleRanges) {
    const before = done;
    tree.iterate({ from, to, enter: (ref) => enter(ref.node, from, to, ref.from > before) });
    done = to;
  }

  for (const { line, classes, indent, bars, style } of looks.values()) {
    let css = style;
    // The browser counts tabs from where the wrapped rows start.
    if (indent && indent <= MAX_INDENT && !line.text.slice(0, indent).includes("\t")) {
      css += `--indent:${indent}ch;`;
      classes.add("md-indent");
    }
    if (bars.length) {
      const bar = "linear-gradient(var(--faint),var(--faint))";
      css += `background-image:${bars.map(() => bar).join()};background-position:${bars.map((at) => `calc(20px + ${at}ch) 0`).join()};`;
      classes.add("md-quote");
    }
    if (classes.size) inline.push(Decoration.line({ class: [...classes].join(" "), attributes: { style: css } }).range(line.from));
  }
  return { inline: Decoration.set(inline, true), cells: Decoration.set(cells, true) };
}

const typing = (state: EditorState) => state.facet(EditorView.editable);

class Formatted {
  inline: DecorationSet = Decoration.none;
  cells: DecorationSet = Decoration.none;
  private edited: Span[] = [];
  /** While a mouse button is down no line changes its state: the text would move away under the pointer. */
  private pressed = false;
  /** What is drawn is no longer what it should be. */
  private stale = false;
  private readonly pictures: Pictures;

  constructor(view: EditorView, file: string) {
    this.pictures = new Pictures(file);
    this.draw(view);
  }

  update({ view, state, startState, changes, docChanged, viewportChanged, selectionSet }: ViewUpdate) {
    if (this.pressed) this.edited = this.edited.map(([from, to]) => [changes.mapPos(from, -1), changes.mapPos(to, 1)]);
    if (docChanged || viewportChanged || selectionSet
      || typing(state) !== typing(startState) || syntaxTree(state) !== syntaxTree(startState)) this.stale = true;
    if (!this.stale) return;
    if (syntaxTree(state).length < view.viewport.to && (docChanged || !viewportChanged)) {
      // The parser is behind, as with a very long table: typing does not wait for it.
      this.inline = this.inline.map(changes);
      this.cells = this.cells.map(changes);
    } else this.draw(view);
  }

  private draw(view: EditorView) {
    this.stale = false;
    const { state } = view;
    const end = view.viewport.to;
    let tree = syntaxTree(state);
    if (tree.length < end) tree = ensureSyntaxTree(state, end, PARSE_TIME) ?? tree;
    if (!this.pressed) this.edited = typing(state) ? editedLines(state, tree) : [];
    ({ inline: this.inline, cells: this.cells } = draw(view, tree, this.edited, this.pictures));
  }

  press(view: EditorView) {
    if (this.pressed) return;
    this.pressed = true;
    const ends = ["mouseup", "dragend"];
    const release = () => {
      for (const end of ends) window.removeEventListener(end, release);
      this.pressed = false;
      this.stale = true;
      view.dispatch({});
    };
    for (const end of ends) window.addEventListener(end, release);
  }

  destroy() {
    this.pictures.close();
  }
}

/** The web address of a formatted link, whose text does not show it. */
function linkOf(view: EditorView, el: Element): string | undefined {
  const link = el.closest(".md-link");
  if (!link) return;
  let address: string | undefined;
  // The outermost: a picture can be the text of a link.
  for (let node: Node | null = syntaxTree(view.state).resolveInner(view.posAtDOM(link), 1); node; node = node.parent) {
    if (node.name === "Link" || node.name === "Image") address = target(node, view.state.doc)?.address ?? address;
  }
  return address && /^https?:\/\//i.test(address) ? address : undefined;
}

/** Shows Markdown formatted; its pictures are relative to `file`. */
export const formattedMarkdown = (file: string): Extension => [
  markdownLanguage,
  linkFinder.of(linkOf),
  ViewPlugin.define((view) => new Formatted(view, file), {
    decorations: (plugin) => plugin.inline,
    // The lowest goes outside: a cell must stay one element whatever is marked in it.
    provide: (plugin) => Prec.lowest(EditorView.decorations.of((view) => view.plugin(plugin)?.cells ?? Decoration.none)),
    eventHandlers: {
      mousedown(_, view) {
        this.press(view);
      },
    },
  }),
];
