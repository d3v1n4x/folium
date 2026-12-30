import { invoke } from "@tauri-apps/api/core";
import { EPUB, type TocItem } from "../../vendor/foliate-js/epub.js";
import { type Entry, flatten } from "../bookmarks";
import { type Kept, keyed, mergedMarks, mergedOutline, newKey, noted, pack, savedKey, type State, unpack } from "../changes";
import { TabDocument } from "../document";
import { applied, type Items } from "../merge";
import { hasDrm, scalable, scalableMarkup } from "./book";
import { type Highlight, order, RULES } from "./marks";
import { anchoredChapters, type Read, tocFiles } from "./toc";

/** A highlight as the view knows it. */
export interface Mark extends Highlight { key: string }

/** What the file holds. Never changed, only replaced, so the tabs on a book can share it. */
interface Contents {
  hash: string;
  toc: Kept[];
  /** Another one when another program wrote the file: the keys of its entries, and its chapters, may be others then. */
  origin: string;
  /** Tells the later of two. */
  at: number;
}

/** What is saved of a book: its file, and its highlights in the database. */
interface Saved {
  file: Contents;
  marks: { items: Items<Highlight>; origin: string };
}
type Origins = Record<keyof Saved, string>;

/** What was last read or saved of each book that is open in a tab. */
const books = new Map<string, { saved: Saved; refs: number }>();
let clock = 0;

/** One more tab, or one less, is on the book at `path`. */
function share(path: string, saved: Saved) {
  const key = path.toLowerCase();
  books.set(key, { saved, refs: (books.get(key)?.refs ?? 0) + 1 });
}
function unshare(path: string) {
  const key = path.toLowerCase();
  if (--books.get(key)!.refs === 0) books.delete(key);
}

const entries = (items: TocItem[]): Entry[] =>
  items.map(({ label, href, subitems }) => ({ title: label ?? "", href, children: entries(subitems ?? []) }));

/** Reads a book from disk into memory; its files are then read by name until `close`. */
async function openFiles(path: string) {
  const { id, entries } = await invoke<{ id: number; entries: [name: string, size: number][] }>("open_book", { path });
  const files = new Map(entries.map(([name, size], index) => [name, { index, size }]));
  const load = (name: string) => {
    const file = files.get(name);
    return file ? invoke<ArrayBuffer>("book_entry", { id, index: file.index }) : null;
  };
  return {
    id,
    has: (name: string) => files.has(name),
    loadText: async (name: string) => {
      const data = await load(name);
      return data && new TextDecoder().decode(data);
    },
    loadBlob: async (name: string, type?: string) => {
      const data = await load(name);
      return data && new Blob([data], { type });
    },
    getSize: (name: string) => files.get(name)?.size ?? 0,
    close: () => void invoke("close_book", { id }),
  };
}
type Files = Awaited<ReturnType<typeof openFiles>>;

async function readBook(files: Files): Promise<EPUB> {
  if (files.has("META-INF/rights.xml") || hasDrm((await files.loadText("META-INF/encryption.xml")) ?? "")) {
    throw new Error("DRM-protected EPUB is not supported");
  }
  const book = await new EPUB(files).init();
  if (!book.sections.length) throw new Error("This EPUB has no pages");
  book.transformTarget.addEventListener("data", (e) => {
    const { detail } = e as CustomEvent<{ data: unknown; type: string }>;
    const transform =
      detail.type === "text/css" ? scalable : /x?html/.test(detail.type) ? scalableMarkup : undefined;
    if (!transform) return;
    detail.data = Promise.resolve(detail.data).then((data) => (typeof data === "string" ? transform(data) : data));
  });
  return book;
}

/** The files of a book to rewrite for this table of contents, with the ids its bookmarks need. */
const tableOfContents = async (read: Read, toc: Kept[]) =>
  ({ ...(await anchoredChapters(read, toc)), ...(await tocFiles(read, toc)) });

/** The book of one tab. Highlights are saved in the database, the table of contents in the file. */
export class BookDocument extends TabDocument<Highlight> {
  protected readonly rules = () => RULES;
  protected readonly compare = order;
  private closed = false;
  /** The `origin` and the hash of what `book` was read from. */
  private read: string;
  private held: string;

  private constructor(private path: string, private files: Files, public book: EPUB, private saved: Saved) {
    super();
    this.state = { saved: saved.marks.items, marks: new Map() };
    this.read = saved.file.origin;
    this.held = saved.file.hash;
  }

  static async open(path: string): Promise<BookDocument> {
    const at = ++clock; // a save that ends from here on is later
    const files = await openFiles(path);
    try {
      // Finding the highlights hashes the whole book; meanwhile its contents are read.
      const [{ hash, highlights }, book] = await Promise.all([
        invoke<{ hash: string; highlights: Highlight[] }>("book_highlights", { id: files.id, path }),
        readBook(files),
      ]);
      const known = books.get(path.toLowerCase());
      const saved: Saved = known?.saved.file.hash === hash ? known.saved : {
        file: { hash, toc: keyed(entries(book.toc ?? [])), origin: newKey(), at },
        marks: { items: new Map(highlights.map((mark) => [newKey(), mark])), origin: newKey() },
      };
      share(path, saved);
      return new BookDocument(path, files, book, saved);
    } catch (error) {
      files.close();
      throw error;
    }
  }

  close() {
    this.closed = true;
    unshare(this.path);
    this.book.destroy();
    this.files.close();
  }

  /** The highlights as this tab shows them. */
  marks(): Mark[] {
    return [...applied(this.state.saved, this.state.marks)].map(([key, mark]) => ({ ...mark, key }));
  }

  /** The highlight as it is now: under another key when it was saved or read again, nothing when it is gone. */
  current(mark: Mark): Mark | undefined {
    const marks = this.marks();
    return marks.find((other) => other.key === mark.key) ?? marks.find((other) => RULES.place(other) === RULES.place(mark));
  }

  add(mark: Highlight) {
    return this.edit(async () => this.insert(mark));
  }

  /** Changes the note. A highlight that is gone by now is made again, so that the note is not lost. */
  setNote(mark: Mark, note: string) {
    return this.edit(async () => {
      if (!this.put(mark, note)) this.insert({ cfi: mark.cfi, text: mark.text, note });
    });
  }

  remove(mark: Mark) {
    return this.edit(async () => void this.put(mark, null));
  }

  private insert(mark: Highlight) {
    this.state = { ...this.state, marks: new Map(this.state.marks).set(newKey(), { base: null, mine: mark }) };
  }

  /** Gives a highlight another note, or deletes it; false when there is none. */
  private put(mark: Mark, note: string | null) {
    const now = this.current(mark);
    const change = now && noted(this.state, now.key, note, RULES);
    if (change) this.state = { ...this.state, marks: change.marks };
    return !!change;
  }

  protected async savedOutline() {
    return this.saved.file.toc;
  }

  protected async words({ text }: Highlight) {
    return text;
  }

  protected async rebase(state: State<Highlight>) {
    this.state = state;
    this.onDirty();
  }

  /**
   * Writes the changes, those of the table of contents first, as only the file can refuse; rejects with "changed" when
   * another program wrote the file and `force` is off.
   */
  save(force: boolean) {
    return this.run(async () => {
      const { marks, outline } = this.state;
      if (!marks.size && !outline) return;
      if (outline) {
        const file = await this.writeOutline(outline.mine, force);
        this.state = { ...this.state, outline: undefined };
        this.publish({ ...this.saved, file });
      }
      const items = this.items();
      // Also after a change to the file alone, so the stored hash follows it.
      const { hash } = this.saved.file;
      await invoke("save_highlights", { path: this.path, hash, highlights: [...items.values()] });
      this.state = { saved: items, marks: new Map() };
      this.publish({ ...this.saved, marks: { ...this.saved.marks, items } });
      this.onDirty();
      await this.readAgain();
    });
  }

  /** The highlights with the changes, as they are to be saved. */
  private items(): Items<Highlight> {
    const items = new Map(this.saved.marks.items);
    for (const [key, change] of this.state.marks) {
      if (change.mine) items.set(savedKey(key, change), change.mine);
      else items.delete(savedKey(key, change));
    }
    return items;
  }

  /** Writes the book with the changes to another file, also over an existing one, and goes on with that. */
  saveAs(path: string) {
    return this.run(async () => {
      const { outline } = this.state;
      const { hash, toc } = this.saved.file;
      const tree = structuredClone(outline?.mine ?? toc);
      // The copy is made of the book in memory, which does not have the bookmarks saved since it was read.
      const files = outline || this.held !== hash ? await tableOfContents(this.files.loadText, tree) : {};
      const written = await invoke<string>("copy_epub", { id: this.files.id, path, files });
      const items = this.items();
      const from = { hash, path: this.path, highlights: [...this.saved.marks.items.values()] };
      await invoke("copy_highlights", { from, hash: written, path, highlights: [...items.values()] });
      const saved: Saved = {
        file: { hash: written, toc: keyed(tree), origin: this.read, at: ++clock },
        marks: { ...this.saved.marks, items },
      };
      if (!this.closed) {
        unshare(this.path);
        share(path, saved);
      }
      this.path = path;
      this.saved = saved;
      this.state = { saved: items, marks: new Map() };
      this.onDirty();
    });
  }

  /** Writes the table of contents, and the ids new bookmarks need, into the book as it is on disk now. */
  private async writeOutline(tree: Kept[], force: boolean): Promise<Contents> {
    const { path } = this;
    const { hash, origin } = this.saved.file;
    const toc = structuredClone(tree);
    const disk = await openFiles(path);
    let files;
    try {
      files = await tableOfContents(disk.loadText, toc);
    } finally {
      disk.close();
    }
    const written = await invoke<string>("save_epub", { path, hash, force, files });
    // These may mean another place in chapters another program wrote.
    if (force) for (const { entry } of flatten(toc)) {
      delete entry.anchor;
      delete entry.cfi;
    }
    return { hash: written, toc: keyed(toc), origin: force ? newKey() : origin, at: ++clock };
  }

  private publish(saved: Saved) {
    this.saved = saved;
    const shared = books.get(this.path.toLowerCase());
    if (shared) shared.saved = saved;
  }

  /** Takes over what another tab saved. */
  follow(from: BookDocument) {
    return this.run(async () => {
      const { file, marks } = from.saved;
      // Its file is the older one when it has not written it since another program did.
      const saved = { file: file.at > this.saved.file.at ? file : this.saved.file, marks };
      if (saved.file === this.saved.file && marks === this.saved.marks) return;
      this.goOn(this.state, saved, this.origins);
      this.onReload(false);
      await this.readAgain();
    });
  }

  /** Puts the changes of a tab that slept back, on what is saved now. */
  wake(draft: string) {
    return this.run(async () => {
      const { stamp, state } = unpack<Origins, Highlight>(draft);
      this.goOn(state, this.saved, stamp);
    });
  }

  /** The changes as text, for `wake`. */
  draft(): Promise<string> {
    return this.run(async () => pack(this.origins, this.state));
  }

  private get origins(): Origins {
    return { file: this.saved.file.origin, marks: this.saved.marks.origin };
  }

  private goOn(from: State<Highlight>, saved: Saved, since: Origins) {
    const { items, origin } = saved.marks;
    const { marks } = mergedMarks(from, items, since.marks === origin, RULES);
    const outline = from.outline && mergedOutline(from.outline, saved.file.toc, since.file === saved.file.origin);
    this.saved = saved;
    this.state = { saved: items, marks, outline };
    this.onDirty();
  }

  /** Reads the chapters again when another program wrote them; until that works the old ones stay. */
  private async readAgain() {
    const { origin, hash } = this.saved.file;
    if (this.read === origin) return;
    let files: Files | undefined;
    try {
      files = await openFiles(this.path);
      const book = await readBook(files);
      if (this.closed) return files.close();
      const old = { files: this.files, book: this.book };
      Object.assign(this, { files, book, read: origin, held: hash });
      this.onReload(true);
      old.book.destroy();
      old.files.close();
    } catch (error) {
      files?.close();
      console.warn(error);
    }
  }
}
