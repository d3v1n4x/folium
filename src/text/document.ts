import { historyField, isolateHistory, redoDepth, undoDepth } from "@codemirror/commands";
import {
  EditorSelection, EditorState, type Extension, RangeSet, Text, Transaction, type TransactionSpec,
} from "@codemirror/state";
import { invoke } from "@tauri-apps/api/core";
import type { Conflict, Result } from "../merge";
import { UNTITLED } from "../tabs";
import {
  countSteps, type Ending, type Endings, endingsOf, fromEndings, otherEndings, packSteps, readEndings, setEndings, unpackSteps, withEndings,
} from "./endings";
import { differing, type Lines, mergeLines, nextBase, type Piece } from "./merge";

interface File { text: string; encoding: string; hash: string }
/** The file as it was read or last saved. A higher `time` is a later state of it. */
interface Saved extends Endings { doc: Text; encoding: string; hash: string; time: number }
/** The undo history of a text that is not in here, and the hash of the file that has it. */
export interface Undo { hash: string; state: Packed }
type Packed = { doc?: string; usual: Ending; steps: ReturnType<typeof packSteps> } & Record<string, unknown>;
/** The `base` only when it is not the saved text. */
interface Draft { saved: File; base?: string; state: Packed }

/** What a tab without a file starts from. */
const NEW: File = { text: "", encoding: "utf8", hash: "" };

const FIELDS = { history: historyField, others: otherEndings };

function pack(state: EditorState, { usual }: Endings): Packed {
  // The type of the history is not public.
  const steps = packSteps(state.field(historyField) as Parameters<typeof packSteps>[0]);
  return { ...state.toJSON(FIELDS), usual, steps };
}

function unpack({ steps, usual: _, ...json }: Packed, extensions: Extension): EditorState {
  const state = EditorState.fromJSON(json, { extensions }, FIELDS);
  unpackSteps(state.field(historyField) as Parameters<typeof unpackSteps>[0], steps);
  return state;
}

let clock = 0;

const savedAs = ({ text, encoding, hash }: File, time: number, usual?: Ending): Saved =>
  ({ ...readEndings(text, usual), doc: Text.of(text.split(/\r\n?|\n/)), encoding, hash, time });

/** The change that puts other lines in place of some, without touching the characters that stay. */
function replaceLines(doc: Text, [from, to]: Lines, lines: string[]) {
  // The last line has no line break after it, so the one before it comes and goes with it.
  const last = to === doc.lines;
  const start = last && from > 0 ? doc.line(from).to : doc.line(from + 1).from;
  const end = last ? doc.length : doc.line(to + 1).from;
  const text = lines.join("\n");
  const insert = !lines.length || (last && from === 0) ? text : last ? `\n${text}` : `${text}\n`;
  const old = doc.sliceString(start, end);
  const most = Math.min(old.length, insert.length);
  // Neither end may come in the middle of a character that is a pair of units.
  let head = 0;
  while (head < most && old[head] === insert[head]) head++;
  if (head && old.charCodeAt(head - 1) >> 10 === 0x36) head--;
  let tail = 0;
  while (tail < most - head && old[old.length - 1 - tail] === insert[insert.length - 1 - tail]) tail++;
  if (tail && old.charCodeAt(old.length - tail) >> 10 === 0x37) tail--;
  return { from: start + head, to: end - tail, insert: insert.slice(head, insert.length - tail) };
}

/** Lines in a conflict as the window shows them; null when there are none. */
const shownAs = (lines: string[]) => (lines.length ? lines.join("\n") : null);

/** Characters from which the two sides of a conflict are shown only around what differs, and how many of those are kept. */
const LONG = 2000;
const AROUND = 100;

/** How much both sides of a conflict have in common at the start and at the end that is not shown. */
function leftOut(local: string | null, incoming: string | null): [head: number, tail: number] {
  if (local === null || incoming === null || Math.max(local.length, incoming.length) <= LONG) return [0, 0];
  const least = Math.min(local.length, incoming.length);
  let head = 0;
  while (head < least && local[head] === incoming[head]) head++;
  let tail = 0;
  while (tail < least - head && local[local.length - 1 - tail] === incoming[incoming.length - 1 - tail]) tail++;
  [head, tail] = [Math.max(0, head - AROUND), Math.max(0, tail - AROUND)];
  // Not from the middle of a character that is a pair of units.
  if (local.charCodeAt(head) >> 10 === 0x37) head--;
  if (tail && local.charCodeAt(local.length - tail) >> 10 === 0x37) tail--;
  return [Math.max(0, head), tail];
}

/** The lines for a result that was typed in place of what was shown. */
function typedLines(mine: string[], theirs: string[], typed: string): string[] {
  const local = shownAs(mine) ?? "";
  const [head, tail] = leftOut(shownAs(mine), shownAs(theirs));
  const text = local.slice(0, head) + typed + local.slice(local.length - tail);
  return text ? text.split("\n") : [];
}

/**
 * The change that puts into the text what only the file changed, and the results of the conflicts if there are any. It is
 * no step to undo: that would take back what another tab did.
 */
function taking(state: EditorState, pieces: Piece[], saved: Saved, results?: Result[]): TransactionSpec {
  const { doc } = state;
  const [mine, theirs] = [doc.toJSON(), saved.doc.toJSON()];
  const [ours, given] = [endingsOf(doc, state.field(otherEndings)), endingsOf(saved.doc, saved.others)];
  const specs: ReturnType<typeof replaceLines>[] = [];
  /** The line breaks of the new text, which has `line` lines so far. */
  const endings = new Map<number, Ending>();
  let line = 0;
  const keep = ([from, to]: Lines, kinds: Map<number, Ending>) => {
    for (let i = from; kinds.size && i < to; i++) if (kinds.has(i)) endings.set(line + i - from, kinds.get(i)!);
    line += to - from;
  };
  const put = (lines: Lines, text: string[]) => specs.push(replaceLines(doc, lines, text));
  let conflict = 0;
  for (const piece of pieces) {
    const result = piece.kind === "conflict" && results ? results[conflict++] : "local";
    if (piece.kind === "same" || piece.kind === "saved") {
      if (piece.kind === "saved") put(piece.mine, theirs.slice(...piece.saved));
      keep(piece.saved, given);
      // The last line of the file ends without a break, but here others can come after it.
      const end = piece.mine[1] - 1;
      if (piece.kind === "same" && end >= piece.mine[0] && piece.saved[1] === theirs.length && ours.has(end)) {
        endings.set(line - 1, ours.get(end)!);
      }
    } else if (result === "local") keep(piece.mine, ours);
    else {
      const parts = differing(mine, theirs, piece);
      keep([piece.mine[0], parts.mine[0]], ours);
      const incoming = theirs.slice(...parts.saved);
      if (result === "incoming") {
        put(parts.mine, incoming);
        keep(parts.saved, given);
      } else {
        const typed = typedLines(mine.slice(...parts.mine), incoming, result.text);
        put(parts.mine, typed);
        line += typed.length;
      }
      keep([parts.mine[1], piece.mine[1]], ours);
    }
  }
  const changes = state.changes(specs);
  const newDoc = changes.apply(doc);
  endings.delete(newDoc.lines - 1); // nothing ends the last line
  // A place stays with its line when others come before that, or after the last one.
  const after = specs.some(({ from, insert }) => from === doc.length && insert.startsWith("\n"));
  const place = (at: number) => changes.mapPos(at, after && at === doc.length ? -1 : 1);
  const { anchor, head } = state.selection.main;
  countSteps(state.field(historyField) as Parameters<typeof countSteps>[0]);
  return {
    changes,
    selection: EditorSelection.single(place(anchor), place(head)),
    effects: setEndings.of(fromEndings(newDoc, saved.usual, endings)),
    annotations: [Transaction.addToHistory.of(false), isolateHistory.of("full")],
  };
}

/** The text file of one tab. The editor holds the text itself, whose state goes in and out here. */
export class TextDocument {
  /** The conflicts last handed out, and the text they are in. */
  private open?: { doc: Text; pieces: Piece[] };

  /** The changes of the tab are those since `base`: the saved text, but in a conflict the one before it. */
  private constructor(private path: string, private saved: Saved, private base = saved.doc) {}

  /**
   * Reads the file; with a `draft` the tab slept with unsaved changes, which come back. `taken` is then the change that
   * puts into the text what the file got meanwhile.
   */
  static async open(path: string, extensions: Extension, draft?: string) {
    const time = ++clock; // from before reading: what another tab writes meanwhile is later
    const file = path === UNTITLED ? NEW : await invoke<File>("open_text", { path });
    if (draft === undefined) {
      const doc = new TextDocument(path, savedAs(file, time));
      const others = otherEndings.init(() => doc.saved.others);
      return { doc, state: EditorState.create({ doc: doc.saved.doc, extensions: [others, extensions] }) };
    }
    const kept: Draft = JSON.parse(draft);
    const state = unpack(kept.state, extensions);
    const { usual } = kept.state;
    const saved = savedAs(kept.saved, time, usual);
    const doc = new TextDocument(path, saved, kept.base === undefined ? saved.doc : Text.of(kept.base.split("\n")));
    if (file.hash === saved.hash) return { doc, state };
    // A text without line breaks does not say which are usual.
    return { doc, state, taken: doc.follow(state, savedAs(file, time, /[\r\n]/.test(file.text) ? undefined : usual)) };
  }

  /** Goes on from what another tab saved. Returns the change that puts it into the text, or nothing when it is not new. */
  takeOver(state: EditorState, { saved }: TextDocument): TransactionSpec | undefined {
    return saved.time > this.saved.time ? this.follow(state, saved) : undefined;
  }

  private follow(state: EditorState, saved: Saved): TransactionSpec {
    const [base, theirs] = [this.base.toJSON(), saved.doc.toJSON()];
    const pieces = mergeLines(base, state.doc.toJSON(), theirs);
    this.base = pieces.some(({ kind }) => kind === "conflict") ? Text.of(nextBase(pieces, base, theirs)) : saved.doc;
    this.saved = saved;
    return taking(state, pieces, saved);
  }

  /** The lines changed differently here and in the file; to be settled with `resolve`, also when there are none. */
  conflicts(state: EditorState): Conflict[] {
    const [base, mine, theirs] = [this.base, state.doc, this.saved.doc].map((doc) => doc.toJSON());
    const pieces = this.base === this.saved.doc ? [] : mergeLines(base, mine, theirs);
    this.open = { doc: state.doc, pieces };
    return pieces.filter(({ kind }) => kind === "conflict").map((piece) => {
      const parts = differing(mine, theirs, piece);
      const [local, incoming] = [shownAs(mine.slice(...parts.mine)), shownAs(theirs.slice(...parts.saved))];
      const caption = local?.trim() || incoming?.trim() ? undefined : base.slice(...piece.base).join("\n");
      const [head, tail] = leftOut(local, incoming);
      const shown = (text: string | null) => text && text.slice(head, text.length - tail);
      return { local: shown(local), incoming: shown(incoming), caption, typed: "text" };
    });
  }

  /** Makes one result for each of the `conflicts` last handed out the text of this tab. */
  resolve(state: EditorState, results: Result[]): TransactionSpec | undefined {
    const { doc, pieces } = this.open!;
    if (!state.doc.eq(doc)) throw "The text was changed meanwhile, save again";
    this.base = this.saved.doc;
    return pieces.length ? taking(state, pieces, this.saved, results) : undefined;
  }

  private textOf(state: EditorState) {
    return withEndings(state.doc, { usual: this.saved.usual, others: state.field(otherEndings) });
  }

  dirty(state: EditorState) {
    if (!state.doc.eq(this.saved.doc)) return true;
    this.base = this.saved.doc; // no change is left that could be in a conflict
    return !RangeSet.eq([state.field(otherEndings)], [this.saved.others]);
  }

  /** Writes the text; rejects with "changed" when another program wrote the file and `force` is off. */
  async save(state: EditorState, force: boolean) {
    if (this.dirty(state)) await this.write(state, this.path, force);
  }

  /** Writes the text to another file, also over an existing one, and goes on with that. */
  async saveAs(state: EditorState, path: string) {
    await this.write(state, path, true);
    this.path = path;
  }

  private async write(state: EditorState, path: string, force: boolean) {
    const { saved } = this;
    const { hash, encoding } = saved;
    const written = await invoke<string>("save_text", { path, hash, force, encoding, text: this.textOf(state) });
    this.saved = { ...saved, doc: state.doc, others: state.field(otherEndings), hash: written, time: ++clock };
    this.base = state.doc;
  }

  /** The saved text, the text now and the undo history. */
  draft(state: EditorState): string {
    const { doc, encoding, hash } = this.saved;
    const base = this.base === doc ? undefined : this.base.toString();
    const kept: Draft = { saved: { text: withEndings(doc, this.saved), encoding, hash }, base, state: pack(state, this.saved) };
    return JSON.stringify(kept);
  }

  /** The undo history of a text without unsaved changes, whose tab has no draft to keep it. */
  undo(state: EditorState): Undo | undefined {
    if (this.dirty(state) || (!undoDepth(state) && !redoDepth(state))) return;
    return { hash: this.saved.hash, state: { ...pack(state, this.saved), doc: undefined } };
  }

  /** The state with that history, if it is of this text. */
  withUndo(state: EditorState, undo: Undo, extensions: Extension): EditorState {
    if (undo.hash !== this.saved.hash || this.dirty(state)) return state;
    const next = unpack({ ...undo.state, doc: state.doc.toString() }, extensions);
    this.saved = { ...this.saved, usual: undo.state.usual, others: next.field(otherEndings) };
    return next;
  }
}
