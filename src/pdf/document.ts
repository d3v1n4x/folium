import { invoke } from "@tauri-apps/api/core";
import type { Entry } from "../bookmarks";
import { type Conflict, mergeTree, noteConflict, noteResult, record, resolveItems, type Result } from "../merge";
import {
  changedOutline, edits, type Incoming, type Kept, keyed, type Mark, markConflicts, merged, newKey, pack,
  rules, sameTree, savedKey, type State, unpack,
} from "./changes";
import type { Quad } from "./text";

/** A highlight as the view knows it. The number follows it when the document is loaded again. */
export interface Target { page: number; id: number }

const unchanged = (): State => ({ saved: new Map(), marks: new Map() });

/** The document of one tab: what the file holds with the tab's own changes on top. */
export class PdfDocument {
  /** Called after it got or lost unsaved changes. */
  onDirty = () => {};
  /** Called after it was loaded again; `resized` when its pages may be others. */
  onReload = (_resized: boolean) => {};
  private state = unchanged();
  /** The pages whose highlights are in `state.saved`. */
  private touched = new Set<number>();
  /** The objects of changed highlights whose key is not their number. */
  private objects = new Map<string, number>();
  /** Changes on their way, which count as unsaved. */
  private pending = 0;
  /** One job at a time: a change made during a save goes on top of what was written. */
  private last: Promise<unknown> = Promise.resolve();
  private readonly targets = new Set<Target>();
  /** The table of contents last handed out, and the keys that new entries got when saved. */
  private given?: Kept[];
  private readonly renamed = new Map<string, string>();
  /** The conflicts last handed out. */
  private open?: { marks: ReturnType<typeof markConflicts>; outline?: ReturnType<typeof mergeTree<Kept>> };

  constructor(readonly id: number, public pages: [number, number][]) {}

  static async open(path: string): Promise<PdfDocument> {
    const { id, pages } = await invoke<{ id: number; pages: [number, number][] }>("open_pdf", { path });
    return new PdfDocument(id, pages);
  }

  close() {
    void invoke("close_pdf", { id: this.id });
  }

  get dirty() {
    return this.pending > 0 || this.state.marks.size > 0 || this.state.outline !== undefined;
  }

  private run<T>(job: () => Promise<T>): Promise<T> {
    const result = this.last.then(job);
    this.last = result.catch(() => {});
    return result;
  }

  private async edit(job: () => Promise<void>) {
    this.pending++;
    this.onDirty();
    try {
      await this.run(job);
    } finally {
      this.pending--;
      this.onDirty();
    }
  }

  target(page: number, id: number): Target {
    const target = { page, id };
    this.targets.add(target);
    return target;
  }

  marks(page: number): Promise<Mark[]> {
    return this.run(() => invoke<Mark[]>("page_marks", { id: this.id, page }));
  }

  add(page: number, quads: Quad[], note: string) {
    return this.edit(() => this.insert(page, quads, note));
  }

  /** Changes the note. A highlight that is gone by now is made again, so that the note is not lost. */
  setNote(target: Target, quads: Quad[], note: string) {
    return this.edit(async () => {
      if (!(await this.put(target, note))) await this.insert(target.page, quads, note);
    });
  }

  remove(target: Target) {
    return this.edit(async () => void (await this.put(target, null)));
  }

  private async insert(page: number, quads: Quad[], note: string) {
    await this.touch(page);
    const object = await invoke<number>("add_highlight", { id: this.id, page, quads, note });
    const key = newKey();
    this.objects.set(key, object);
    this.state = { ...this.state, marks: new Map(this.state.marks).set(key, { base: null, mine: { page, quads, note } }) };
  }

  /** Remembers what the file holds on a page before its first change. */
  private async touch(page: number) {
    if (this.touched.has(page)) return;
    const saved = new Map(this.state.saved);
    for (const { id, quads, note } of await invoke<Mark[]>("page_marks", { id: this.id, page })) {
      saved.set(String(id), { page, quads, note });
    }
    this.state = { ...this.state, saved };
    this.touched.add(page);
  }

  private keyOf(object: number) {
    for (const [key, id] of this.objects) if (id === object) return key;
    return String(object);
  }

  /** Gives a highlight another note, or deletes it; false when there is none. */
  private async put({ page, id }: Target, note: string | null) {
    await this.touch(page);
    const { saved, marks } = this.state;
    const key = this.keyOf(id);
    const change = marks.get(key);
    const old = change ? change.mine : saved.get(key);
    if (!old) return false;
    const next = record(saved, marks, key, note === null ? null : { ...old, note }, rules());
    // A change taken back leaves what another tab saved, if that did.
    const shown = next.get(key)?.mine ?? (next.has(key) ? null : saved.get(savedKey(key, change)));
    if (!shown) await invoke("delete_highlight", { id: this.id, page, mark: id });
    else if (shown.note !== old.note) await invoke("set_note", { id: this.id, page, mark: id, note: shown.note });
    this.state = { ...this.state, marks: next };
    if (!next.has(key)) this.objects.delete(key);
    return true;
  }

  outline(): Promise<Entry[]> {
    return this.run(async () => {
      this.given = this.state.outline?.mine ?? (await this.savedOutline());
      return structuredClone(this.given);
    });
  }

  private async savedOutline() {
    return keyed(await invoke<Entry[]>("pdf_outline", { id: this.id }));
  }

  /** Takes over a tree made from the one last handed out. */
  setOutline(tree: Entry[]) {
    return this.edit(async () => {
      const saved = this.state.outline?.saved ?? (await this.savedOutline());
      const outline = this.state.outline ?? { saved, base: saved, mine: saved, moves: [] };
      let mine = keyed(tree, this.renamed);
      const given = this.given && keyed(this.given, this.renamed);
      // Another tab saved in between.
      if (given && !sameTree(given, outline.mine)) mine = mergeTree(given, mine, outline.mine).mine;
      this.state = { ...this.state, outline: changedOutline(outline, mine) };
    });
  }

  /** What was changed differently here and in the file; to be settled with `resolve` before a save. */
  conflicts(): Promise<Conflict[]> {
    return this.run(async () => {
      const { outline } = this.state;
      const marks = markConflicts(this.state);
      const tree = outline && outline.base !== outline.saved
        ? mergeTree(outline.base, outline.mine, outline.saved, outline.moves)
        : undefined;
      this.open = { marks, outline: tree };
      const shown = await Promise.all(marks.map(async (conflict) => {
        const { page, quads } = (conflict.local ?? conflict.incoming)!;
        const words = await invoke<string>("passage_text", { id: this.id, page, quads });
        return noteConflict(conflict, words.normalize("NFC"));
      }));
      return [...shown, ...(tree?.conflicts ?? [])];
    });
  }

  /** Makes one result for each of the `conflicts` last handed out the changes of this tab. */
  resolve(results: Result[]) {
    return this.run(async () => {
      const { marks, outline: tree } = this.open!;
      const { saved, outline } = this.state;
      const values = marks.map((conflict, i) => noteResult(conflict, results[i]));
      const mine = tree?.resolve(results.slice(marks.length));
      const keys = new Map(marks.map(({ key }) => [key, savedKey(key, this.state.marks.get(key))]));
      await this.rebase({
        saved,
        marks: resolveItems(this.state.marks, marks, values, rules()),
        outline: mine ? changedOutline({ saved: outline!.saved, base: outline!.saved, mine, moves: [] }, mine) : outline,
      }, keys);
      this.onReload(false);
    });
  }

  /** Loads the document again with these changes; `keys` are the new ones of highlights that got another. */
  private async rebase(state: State, keys: ReadonlyMap<string, string>) {
    const list = edits(state);
    const objects = await invoke<(number | null)[]>("rebase_pdf", { id: this.id, edits: list.map(([, edit]) => edit) });
    const before = [...this.targets].map((target) => [target, this.keyOf(target.id)] as const);
    this.state = state;
    this.objects = new Map(list.flatMap(([key], i) => (objects[i] === null ? [] : [[key, objects[i]] as const])));
    for (const [target, old] of before) {
      const key = keys.get(old) ?? old;
      target.id = this.objects.get(key) ?? (Number(key) || 0); // 0 is no object
    }
    this.onDirty();
  }

  /** Writes the changes; rejects with "changed" when another program wrote the file and `force` is off. */
  save(force: boolean) {
    return this.run(async () => {
      const { marks, outline } = this.state;
      if (!marks.size && !outline) return;
      try {
        await invoke("save_pdf", { id: this.id, force, outline: outline?.mine });
      } catch (error) {
        // Saving may have changed the document, though not the file.
        await this.rebase(this.state, new Map()).then(() => this.onReload(false), () => {});
        throw error;
      }
      this.state = unchanged();
      this.touched.clear();
      this.objects.clear();
      this.onDirty();
      if (!outline) return;
      const pair = (written: Kept[], now: Kept[]) => written.forEach((entry, i) => {
        if (!now[i]) return;
        if (entry.key !== now[i].key) this.renamed.set(entry.key, now[i].key);
        pair(entry.children, now[i].children);
      });
      pair(outline.mine, await this.savedOutline());
    });
  }

  /** Takes over what another tab saved. */
  follow(from: PdfDocument) {
    return this.run(async () => {
      const incoming = await invoke<Incoming | null>("follow_pdf", { id: this.id, from: from.id, ...this.wanted(this.state) });
      if (incoming) await this.goOn(this.state, incoming);
    });
  }

  /** Puts the changes of a tab that slept back, on what the file holds now. */
  wake(draft: string) {
    return this.run(async () => {
      const { stamp, state } = unpack(draft);
      await this.goOn(state, await invoke<Incoming>("wake_pdf", { id: this.id, since: stamp, ...this.wanted(state) }));
    });
  }

  /** The changes as text, for `wake`. */
  draft(): Promise<string> {
    return this.run(async () => pack(await invoke("pdf_stamp", { id: this.id }), this.state));
  }

  private wanted({ marks, outline }: State) {
    const pages = [...marks.values()].map(({ base, mine }) => (mine ?? base)!.page);
    return { pages: [...new Set(pages)], outline: outline !== undefined };
  }

  private async goOn(from: State, incoming: Incoming) {
    const { state, keys } = merged(from, incoming);
    await this.rebase(state, keys);
    this.touched = new Set(this.wanted(from).pages);
    const resized = !incoming.sameObjects;
    this.pages = incoming.pages;
    this.onReload(resized);
  }
}
