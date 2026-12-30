import type { Entry } from "./bookmarks";
import { changedOutline, type Kept, keyed, markConflicts, sameTree, savedKey, type State } from "./changes";
import { type Conflict, mergeTree, noteConflict, noteResult, resolveItems, type Result, type Rules } from "./merge";

export const unchanged = <T>(): State<T> => ({ saved: new Map(), marks: new Map() });

/** The document of one tab, PDF or EPUB: what is saved with the tab's own changes on top. */
export abstract class TabDocument<T extends { note: string }> {
  /** Called after it got or lost unsaved changes. */
  onDirty = () => {};
  /** Called after what it holds changed other than by an edit; `other` when the file itself may be another. */
  onReload = (_other: boolean) => {};
  protected state = unchanged<T>();
  /** Changes on their way, which count as unsaved. */
  private pending = 0;
  /** One job at a time: a change made during a save goes on top of what was written. */
  private last: Promise<unknown> = Promise.resolve();
  /** The table of contents last handed out, and the keys that new entries got when saved. */
  private given?: Kept[];
  protected readonly renamed = new Map<string, string>();
  /** The conflicts last handed out. */
  private open?: { marks: ReturnType<typeof markConflicts<T>>; outline?: ReturnType<typeof mergeTree<Kept>> };

  protected abstract rules(): Rules<T>;
  protected abstract compare(a: T, b: T): number;
  protected abstract savedOutline(): Promise<Kept[]>;
  /** The highlighted words. */
  protected abstract words(mark: T): Promise<string>;
  /** Shows these changes instead; `keys` are the new ones of highlights that got another. */
  protected abstract rebase(state: State<T>, keys: ReadonlyMap<string, string>): Promise<void>;

  get dirty() {
    return this.pending > 0 || this.changed;
  }

  protected get changed() {
    const { marks, outline, password } = this.state;
    return marks.size > 0 || outline !== undefined || (password !== undefined && password.mine !== password.saved);
  }

  protected run<R>(job: () => Promise<R>): Promise<R> {
    const result = this.last.then(job);
    this.last = result.catch(() => {});
    return result;
  }

  protected async edit(job: () => Promise<void>) {
    this.pending++;
    this.onDirty();
    try {
      await this.run(job);
    } finally {
      this.pending--;
      this.onDirty();
    }
  }

  outline(): Promise<Entry[]> {
    return this.run(async () => {
      this.given = this.state.outline?.mine ?? (await this.savedOutline());
      return structuredClone(this.given);
    });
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
      const marks = markConflicts(this.state, this.rules(), this.compare);
      const tree = outline && outline.base !== outline.saved
        ? mergeTree(outline.base, outline.mine, outline.saved, outline.moves)
        : undefined;
      this.open = { marks, outline: tree };
      const shown = await Promise.all(marks.map(async (conflict) =>
        noteConflict(conflict, await this.words((conflict.local ?? conflict.incoming)!))));
      return [...shown, ...(tree?.conflicts ?? [])];
    });
  }

  /** Makes one result for each of the `conflicts` last handed out the changes of this tab. */
  resolve(results: Result[]) {
    return this.run(async () => {
      const { marks, outline: tree } = this.open!;
      const { outline } = this.state;
      const values = marks.map((conflict, i) => noteResult(conflict, results[i]));
      const mine = tree?.resolve(results.slice(marks.length));
      const keys = new Map(marks.map(({ key }) => [key, savedKey(key, this.state.marks.get(key))]));
      await this.rebase({
        ...this.state,
        marks: resolveItems(this.state.marks, marks, values, this.rules()),
        outline: mine ? changedOutline({ saved: outline!.saved, base: outline!.saved, mine, moves: [] }, mine) : outline,
      }, keys);
      this.onReload(false);
    });
  }
}
