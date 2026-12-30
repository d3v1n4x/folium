import type { Entry } from "./bookmarks";
import {
  type Bookmark, type Change, type Changes, type ItemConflict, type Items, mergeItems, mergeTree, record, type Rules,
} from "./merge";

/**
 * The unsaved changes of one tab on a PDF or an EPUB, and how they go on from what another tab or program saved. `T` is
 * a highlight; its key is the one the file knows it by or, for one the file does not have, made by `newKey`.
 */

export interface Kept extends Entry, Bookmark<Kept> { key: string; children: Kept[] }

/** The table of contents, once changed; `base` and `moves` as in `mergeTree`. */
export interface Outline { saved: Kept[]; base: Kept[]; mine: Kept[]; moves: string[] }

/** The password of a PDF: what the file has, what it had when the tab changed it, and what the tab makes it. */
export interface Password { saved: Secret; base: Secret; mine: Secret }
/** The number that the Rust side gave a password, which itself stays there; null for none. */
export type Secret = number | null;

export interface State<T> {
  /** The highlights that are saved, at least those next to changed ones. */
  saved: Items<T>;
  marks: Changes<T>;
  /** None while it is what the file holds. */
  outline?: Outline;
  /** Only a PDF has one. */
  password?: Password;
}

export const newKey = () => `new-${crypto.randomUUID()}`;

/** Entries with a key and a target; `renamed` has the keys of new ones that were saved since. */
export const keyed = (tree: Entry[], renamed?: ReadonlyMap<string, string>): Kept[] =>
  tree.map((entry) => {
    const { key = entry.id == null ? newKey() : String(entry.id), href, page, top } = entry;
    return {
      ...entry,
      key: renamed?.get(key) ?? key,
      target: href ?? `${page ?? ""}/${Math.round(top ?? 0)}`,
      children: keyed(entry.children, renamed),
    };
  });

/** The same entries, names and order. */
export const sameTree = (a: Kept[], b: Kept[]): boolean =>
  a.length === b.length &&
  a.every(({ key, title, children }, i) => key === b[i].key && title === b[i].title && sameTree(children, b[i].children));

/** The outline after the tab changed it to `mine`; none when that is what the file holds. */
export function changedOutline(outline: Outline, mine: Kept[]): Outline | undefined {
  let next = { ...outline, mine };
  if (next.base !== next.saved) next = { ...next, ...takeOver(next) };
  return sameTree(next.mine, next.saved) ? undefined : next;
}

const takeOver = ({ base, mine, saved, moves }: Outline) => {
  const merged = mergeTree(base, mine, saved, moves);
  return { base: merged.base, mine: merged.mine, moves: merged.moves };
};

const all = (tree: Kept[]): Kept[] => tree.flatMap((entry) => [entry, ...all(entry.children)]);

/**
 * Finds what the tab knew again among what is saved now, when the keys may be others. Each test goes over everything not
 * found yet; what nothing finds gets a key the file does not have.
 */
function findAgain<A extends { key: string }>(known: A[], now: A[], tests: ((a: A, b: A) => boolean)[]): Map<string, string> {
  const found = new Map<string, string>();
  const left = new Set(now);
  for (const test of tests) {
    for (const item of known) {
      if (found.has(item.key)) continue;
      const match = [...left].find((other) => test(item, other));
      if (!match) continue;
      left.delete(match);
      found.set(item.key, match.key);
    }
  }
  for (const { key } of known) if (!found.has(key)) found.set(key, newKey());
  return found;
}

function findMarks<T>({ saved, marks }: State<T>, now: Items<T>, { same, place }: Required<Rules<T>>) {
  const known = new Map(saved);
  for (const [key, { base }] of marks) if (base && !known.has(key)) known.set(key, base);
  const items = (from: Items<T>) => [...from].map(([key, value]) => ({ key, value, at: place(value) }));
  const keys = findAgain(items(known), items(now), [
    (a, b) => a.key === b.key && a.at === b.at,
    (a, b) => a.at === b.at && same(a.value, b.value),
    (a, b) => a.at === b.at,
  ]);
  // Kept although an earlier save deleted it: its number may be another object now.
  for (const [key, { base }] of marks) if (!base && Number(key)) keys.set(key, newKey());
  return keys;
}

function findEntries({ base, mine }: Outline, now: Kept[]) {
  const known = new Map(all(base).map((entry) => [entry.key, entry]));
  const target = (a: Kept, b: Kept) => a.target === b.target;
  const keys = findAgain([...known.values()], all(now), [
    (a, b) => a.key === b.key && target(a, b) && a.title === b.title,
    (a, b) => target(a, b) && a.title === b.title,
    (a, b) => a.key === b.key && target(a, b),
    (a, b) => (a.page != null || a.href != null) && target(a, b),
  ]);
  for (const { key } of all(mine)) if (!keys.has(key) && Number(key)) keys.set(key, newKey());
  return keys;
}

/**
 * The changed highlights of a tab that goes on from those saved `now`, and the new keys of what had to be found again:
 * without `sameKeys` a key may mean another highlight than before.
 */
export function mergedMarks<T>(state: State<T>, now: Items<T>, sameKeys: boolean, rules: Required<Rules<T>>) {
  const keys = sameKeys ? new Map<string, string>() : findMarks(state, now, rules);
  const to = (key: string) => keys.get(key) ?? key;
  const before = new Map([...state.saved].map(([key, value]) => [to(key), value]));
  const mine = new Map([...state.marks].map(([key, change]): [string, Change<T>] =>
    [to(key), change.twin === undefined ? change : { ...change, twin: to(change.twin) }]));
  const { changes } = mergeItems(before, mine, now, rules);
  return { marks: changes, keys: keys as ReadonlyMap<string, string> };
}

/** The same for the table of contents; none when the tab has no change to it left. */
export function mergedOutline(outline: Outline, now: Kept[], sameKeys: boolean): Outline | undefined {
  let from = outline;
  if (!sameKeys) {
    const found = findEntries(from, now);
    const move = (tree: Kept[]): Kept[] => tree.map((entry) => {
      const key = found.get(entry.key) ?? entry.key;
      return { ...entry, key, id: Number(key) || undefined, children: move(entry.children) };
    });
    from = { ...from, base: move(from.base), mine: move(from.mine), moves: from.moves.map((key) => found.get(key) ?? key) };
  }
  const next = { ...from, saved: now };
  const result = { ...next, ...takeOver(next) };
  return sameTree(result.mine, now) ? undefined : result;
}

/** What a changed highlight is in the file. */
export const savedKey = <T>(key: string, change: Change<T> | undefined) => change?.twin ?? key;

/**
 * A highlight given another note, or deleted; nothing when there is none. `old` is what the tab showed and `shown` what
 * it shows then: a change taken back leaves what another tab saved, if that did.
 */
export function noted<T extends { note: string }>(
  { saved, marks }: State<T>, key: string, note: string | null, rules: Rules<T>,
): { marks: Changes<T>; old: T; shown: T | null } | null {
  const change = marks.get(key);
  const old = change ? change.mine : saved.get(key);
  if (!old) return null;
  const next = record(saved, marks, key, note === null ? null : { ...old, note }, rules);
  const shown = next.has(key) ? next.get(key)!.mine : saved.get(savedKey(key, change)) ?? null;
  return { marks: next, old, shown };
}

/** Highlights changed differently here and in the file, in reading order. */
export function markConflicts<T>({ saved, marks }: State<T>, rules: Rules<T>, compare: (a: T, b: T) => number) {
  const at = ({ local, incoming }: ItemConflict<T>) => (local ?? incoming)!;
  return mergeItems(saved, marks, saved, rules).conflicts.sort((a, b) => compare(at(a), at(b)));
}

/** A draft: the state as text, with what tells later whether the keys still mean the same. */
export function pack<T>(stamp: unknown, { saved, marks, outline, password }: State<T>): string {
  const tree = outline && { base: outline.base, mine: outline.mine, moves: outline.moves };
  return JSON.stringify({ stamp, saved: [...saved], marks: [...marks], outline: tree, password });
}

export function unpack<S, T>(draft: string): { stamp: S; state: State<T> } {
  const { stamp, saved, marks, outline, password } = JSON.parse(draft);
  const state = { saved: new Map(saved), marks: new Map(marks), outline: outline && { saved: [], ...outline }, password };
  return { stamp, state: state as State<T> };
}
