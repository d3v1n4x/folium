import { invoke } from "@tauri-apps/api/core";
import type { Entry } from "../bookmarks";
import { type Kept, keyed, newKey, noted, pack, type Secret, type State, unpack } from "../changes";
import { TabDocument, unchanged } from "../document";
import type { Conflict, Result } from "../merge";
import {
  edits, type Highlight, type Incoming, inOrder, type Mark, merged, passwordConflict, protect, rules, settled,
} from "./changes";
import type { Quad } from "./text";

/** The error of opening a file that needs a password, when none or a wrong one was given. */
export const LOCKED = "password";

/** A highlight as the view knows it. The number follows it when the document is loaded again. */
export interface Target { page: number; id: number }

/** The document of one tab: what the file holds with the tab's own changes on top. */
export class PdfDocument extends TabDocument<Highlight> {
  /** The pages whose highlights are in `state.saved`. */
  private touched = new Set<number>();
  /** The objects of changed highlights whose key is not their number. */
  private objects = new Map<string, number>();
  private readonly targets = new Set<Target>();

  protected readonly rules = rules;
  protected readonly compare = inOrder;

  private constructor(readonly id: number, public pages: [number, number][], password: Secret) {
    super();
    this.state = { ...unchanged(), password: settled(password) };
  }

  /** Without a `password` those the file had since the app started are tried; rejects with `LOCKED` when none fits. */
  static async open(path: string, password: string | null = null): Promise<PdfDocument> {
    const opened = await invoke<{ id: number; pages: [number, number][]; password: Secret }>("open_pdf", { path, password });
    return new PdfDocument(opened.id, opened.pages, opened.password);
  }

  private get password() {
    return this.state.password!;
  }

  /** Has a password, once the unsaved changes are written. */
  get locked() {
    return this.password.mine !== null;
  }

  /** The file has a password or is about to get one, so the unsaved changes must not reach the disk. */
  get secret() {
    return this.locked || this.password.saved !== null;
  }

  /** Sets a password, or removes it with null; rejects with a reason when it cannot be one. */
  async protect(password: string | null) {
    const number = password === null ? null : await invoke<number>("new_password", { id: this.id, password });
    await this.edit(async () => {
      this.state = { ...this.state, password: protect(this.password, number) };
    });
  }

  /** The one about the password comes last. */
  async conflicts() {
    const conflicts = await super.conflicts();
    if (!passwordConflict(this.password)) return conflicts;
    const text = (number: Secret) => (number === null ? null : invoke<string>("password_text", { number }));
    const [local, incoming] = await Promise.all([text(this.password.mine), text(this.password.saved)]);
    return [...conflicts, { local, incoming, caption: "password", typed: false } satisfies Conflict];
  }

  async resolve(results: Result[]) {
    const { password } = this;
    if (passwordConflict(password)) {
      const { saved, mine } = password;
      this.state = { ...this.state, password: results[results.length - 1] === "local" ? { saved, base: saved, mine } : settled(saved) };
    }
    await super.resolve(results);
  }

  close() {
    void invoke("close_pdf", { id: this.id });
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
    const key = this.keyOf(id);
    const change = noted(this.state, key, note, rules());
    if (!change) return false;
    const { marks, old, shown } = change;
    if (!shown) await invoke("delete_highlight", { id: this.id, page, mark: id });
    else if (shown.note !== old.note) await invoke("set_note", { id: this.id, page, mark: id, note: shown.note });
    this.state = { ...this.state, marks };
    if (!marks.has(key)) this.objects.delete(key);
    return true;
  }

  protected async savedOutline() {
    return keyed(await invoke<Entry[]>("pdf_outline", { id: this.id }));
  }

  protected async words({ page, quads }: Highlight) {
    return (await invoke<string>("passage_text", { id: this.id, page, quads })).normalize("NFC");
  }

  /** Loads the document again with these changes; `keys` are the new ones of highlights that got another. */
  protected async rebase(state: State<Highlight>, keys: ReadonlyMap<string, string>) {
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
      if (this.changed) await this.write(force, null);
    });
  }

  /** Writes the document with the changes to another file, also over an existing one, and goes on with that. */
  saveAs(path: string) {
    return this.run(() => this.write(true, path));
  }

  private async write(force: boolean, to: string | null) {
    const { outline } = this.state;
    const password = this.password.mine;
    try {
      await invoke("save_pdf", { id: this.id, force, to, outline: outline?.mine, password });
    } catch (error) {
      // Saving may have changed the document, though not the file.
      await this.rebase(this.state, new Map()).then(() => this.onReload(false), () => {});
      throw error;
    }
    this.state = { ...unchanged(), password: settled(password) };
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
      const { stamp, state } = unpack<unknown, Highlight>(draft);
      await this.goOn(state, await invoke<Incoming>("wake_pdf", { id: this.id, since: stamp, ...this.wanted(state) }));
    });
  }

  /** The changes as text, for `wake`. */
  draft(): Promise<string> {
    return this.run(async () => pack(await invoke("pdf_stamp", { id: this.id }), this.state));
  }

  private wanted({ marks, outline }: State<Highlight>) {
    const pages = [...marks.values()].map(({ base, mine }) => (mine ?? base)!.page);
    return { pages: [...new Set(pages)], outline: outline !== undefined };
  }

  private async goOn(from: State<Highlight>, incoming: Incoming) {
    const { state, keys } = merged(from, incoming);
    await this.rebase(state, keys);
    this.touched = new Set(this.wanted(from).pages);
    const resized = !incoming.sameObjects;
    this.pages = incoming.pages;
    this.onReload(resized);
  }
}
