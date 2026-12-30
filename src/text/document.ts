import { historyField, redoDepth, undoDepth } from "@codemirror/commands";
import { EditorState, type Extension, RangeSet, Text } from "@codemirror/state";
import { invoke } from "@tauri-apps/api/core";
import { UNTITLED } from "../tabs";
import { type Ending, type Endings, otherEndings, packSteps, readEndings, unpackSteps, withEndings } from "./endings";

interface File { text: string; encoding: string; hash: string }
/** What a tab started from: the file as it was read or last saved. */
interface Saved extends Endings { doc: Text; encoding: string; hash: string }
/** The undo history of a text that is not in here, and the hash of the file that has it. */
export interface Undo { hash: string; state: Packed }
type Packed = { doc?: string; usual: Ending; steps: ReturnType<typeof packSteps> } & Record<string, unknown>;
interface Draft { saved: File; state: Packed }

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

const savedAs = ({ text, encoding, hash }: File, usual?: Ending): Saved =>
  ({ ...readEndings(text, usual), doc: Text.of(text.split(/\r\n?|\n/)), encoding, hash });

/** The text file of one tab. The editor holds the text itself, whose state goes in and out here. */
export class TextDocument {
  private constructor(private path: string, private saved: Saved) {}

  /** Reads the file; with a `draft` the tab slept with unsaved changes, which come back. */
  static async open(path: string, extensions: Extension, draft?: string) {
    const file = path === UNTITLED ? NEW : await invoke<File>("open_text", { path });
    if (draft === undefined) {
      const doc = new TextDocument(path, savedAs(file));
      const others = otherEndings.init(() => doc.saved.others);
      return { doc, state: EditorState.create({ doc: doc.saved.doc, extensions: [others, extensions] }) };
    }
    const kept: Draft = JSON.parse(draft);
    const state = unpack(kept.state, extensions);
    // While the file is another one now, a save has to ask, so the tab goes on from the old one.
    const { usual } = kept.state;
    const doc = new TextDocument(path, savedAs(kept.saved, usual));
    if (file.text === doc.textOf(state)) doc.saved = savedAs(file, usual);
    return { doc, state };
  }

  private textOf(state: EditorState) {
    return withEndings(state.doc, { usual: this.saved.usual, others: state.field(otherEndings) });
  }

  dirty(state: EditorState) {
    return !state.doc.eq(this.saved.doc) || !RangeSet.eq([state.field(otherEndings)], [this.saved.others]);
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
    this.saved = { ...saved, doc: state.doc, others: state.field(otherEndings), hash: written };
  }

  /** The saved text, the text now and the undo history. */
  draft(state: EditorState): string {
    const { doc, encoding, hash } = this.saved;
    const kept: Draft = { saved: { text: withEndings(doc, this.saved), encoding, hash }, state: pack(state, this.saved) };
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
