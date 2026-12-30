/** File names, with a number for each tab whose name another tab also has. */
export function tabNames(paths: string[]): string[] {
  const names = paths.map((path) => path.split(/[\\/]/).pop()!);
  const key = (name: string) => name.toLowerCase(); // Windows file names ignore case
  const total = new Map<string, number>();
  for (const name of names) total.set(key(name), (total.get(key(name)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return names.map((name) => {
    if (total.get(key(name)) === 1) return name;
    seen.set(key(name), (seen.get(key(name)) ?? 0) + 1);
    return `${name} (${seen.get(key(name))})`;
  });
}

/** Windows paths ignore case. */
export const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The tab to use for a file, from tabs with the most recently used first. */
export const openTab = <T extends { path: string }>(recent: T[], path: string) => recent.find((tab) => samePath(tab.path, path));

interface Loadable { path: string; view?: unknown; left?: number }

/** The loaded tabs that left the screen at `before` or earlier; the one on screen never counts. */
export const unused = <T extends Loadable>(tabs: T[], current: T | undefined, before: number) =>
  tabs.filter((tab) => tab !== current && tab.view !== undefined && tab.left! <= before);

/** Whether a tab has unsaved changes: in its view or, while it has none, in a draft. */
export const unsaved = ({ view, draft }: { view?: { dirty: boolean }; draft?: number | null }) =>
  view ? view.dirty : draft != null;

/** Whether another loaded tab is on the same file. For an EPUB it then holds the same unsaved changes. */
export const heldByAnother = <T extends Loadable>(tabs: T[], tab: T) =>
  tabs.some((other) => other !== tab && other.view !== undefined && samePath(other.path, tab.path));

/** Open tabs in order, which one is active, how recently each was used and which were closed. */
export class Tabs<T, C> {
  readonly items: T[] = [];
  active = 0;
  private recent: T[] = [];
  private readonly closed: { data: C; index: number }[] = [];

  get current(): T | undefined {
    return this.items[this.active];
  }

  use(tab: T) {
    this.recent = [tab, ...this.recent.filter((t) => t !== tab && this.items.includes(t))];
  }

  /** Most recently used first; tabs never used follow in tab order. */
  byRecency(): T[] {
    const used = this.recent.filter((t) => this.items.includes(t));
    return [...used, ...this.items.filter((t) => !used.includes(t))];
  }

  insert(tab: T, index = this.items.length) {
    const current = this.current;
    this.items.splice(index, 0, tab);
    if (current !== undefined) this.active = this.items.indexOf(current);
  }

  /** The active tab stays active; if it is the removed one, its neighbour takes over. */
  remove(index: number) {
    this.items.splice(index, 1);
    if (index < this.active) this.active--;
    this.active = Math.max(0, Math.min(this.active, this.items.length - 1));
  }

  /** Removes a tab and remembers `data` and its place among the others, to reopen it. */
  close(index: number, data: C) {
    this.closed.push({ data, index });
    this.remove(index);
  }

  /** Closes every tab, `data` in tab order. Reopening brings the active one back first, then the others from the left. */
  closeAll(data: C[]) {
    const others = data.map((_, i) => i).filter((i) => i !== this.active).reverse();
    for (const index of data.length ? [...others, this.active] : []) this.closed.push({ data: data[index], index });
    this.items.length = 0;
    this.active = 0;
  }

  /** The most recently closed tab not yet reopened. */
  reopen() {
    return this.closed.pop();
  }
}
