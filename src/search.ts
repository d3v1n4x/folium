/** NFC lower case with runs of spaces as one, and for each unit the stretch of the source it came from. */
export function fold(source: string) {
  let text = "";
  let space = false;
  const starts: number[] = [];
  const ends: number[] = [];
  // A letter and the marks typed after it compose together.
  for (const { 0: cluster, index } of source.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    let out = /^\s+$/.test(cluster) ? " " : cluster.normalize("NFC").toLowerCase();
    if (out === " " && space) {
      ends[ends.length - 1] = index + cluster.length;
      out = "";
    }
    text += out;
    space = out === " " || (space && !out);
    for (let i = 0; i < out.length; i++) {
      starts.push(index);
      ends.push(index + cluster.length);
    }
  }
  return { text, starts, ends };
}

/** Finds where `query` occurs in a text, ignoring case but not diacritics. */
export function finder(query: string): (source: string) => [number, number][] {
  const needle = fold(query.trim()).text;
  if (!needle) return () => [];
  const words = needle.split(" ").map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
  const pattern = new RegExp(words.join("\\s+"), "giu");
  return (source) => {
    // Without separate marks the text can be searched as it is, which is much faster in a long one.
    if (!/\p{M}/u.test(source)) return Array.from(source.matchAll(pattern), ({ 0: match, index }) => [index, index + match.length]);
    const found: [number, number][] = [];
    const { text, starts, ends } = fold(source);
    for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) {
      found.push([starts[i], ends[i + needle.length - 1]]);
    }
    return found;
  };
}

/** Where `query` occurs in `source`. */
export const findAll = (source: string, query: string) => finder(query)(source);

export interface Source<M> {
  /** Pages or sections, and the one being read. */
  count: number;
  from: number;
  find(unit: number): Promise<M[]>;
  /** Whether a match of the unit being read is at or after what is on screen. */
  ahead(match: M): boolean;
  /** Draws the matches again; `go` brings the current one on screen. */
  show(go: boolean): void;
  status(text: string): void;
}

/** One search: fills unit by unit from where the reader is, so the first match shows long before the last. */
export class Search<M> {
  readonly units: M[][] = [];
  current?: M;
  private cancelled = false;
  private done = false;

  constructor(private readonly source: Source<M>) {}

  private get all(): M[] {
    return this.units.flat();
  }

  async run() {
    const { count, from } = this.source;
    for (let k = 0; k < count && !this.cancelled; k++) {
      const unit = (from + k) % count;
      const found = await this.source.find(unit);
      if (this.cancelled) return;
      this.units[unit] = found;
      const first = this.current ? undefined : k === 0 ? found.find((m) => this.source.ahead(m)) : found[0];
      if (first !== undefined) this.current = first;
      if (found.length) this.source.show(first !== undefined);
      this.report();
    }
    if (this.cancelled) return;
    this.done = true;
    // Only matches behind the reader, in the unit being read.
    if (this.current === undefined && this.all.length) {
      this.current = this.all[0];
      this.source.show(true);
    }
    this.report();
  }

  /** The next or previous match, round and round. */
  step(by: number) {
    const all = this.all;
    if (!all.length) return;
    const at = this.current === undefined ? (by > 0 ? -1 : 0) : all.indexOf(this.current);
    this.current = all[(at + by + all.length) % all.length];
    this.source.show(true);
    this.report();
  }

  /** Leaves out the current match, which `change` makes something else, and goes to the next one. */
  drop(change: (match: M) => void) {
    const { all, current } = this;
    if (current === undefined) return;
    const at = all.indexOf(current);
    const unit = this.units.find((found) => found?.includes(current))!;
    unit.splice(unit.indexOf(current), 1);
    all.splice(at, 1);
    this.current = all[at] ?? all[0];
    change(current);
    this.source.show(true);
    this.report();
  }

  /** Leaves out every match and returns them. */
  dropAll(): M[] {
    const { all } = this;
    this.units.length = 0;
    this.current = undefined;
    this.report();
    return all;
  }

  cancel() {
    this.cancelled = true;
  }

  private report() {
    const all = this.all;
    const at = this.current === undefined ? 0 : all.indexOf(this.current) + 1;
    this.source.status(`${at} / ${all.length}${this.done ? "" : "…"}`);
  }
}
