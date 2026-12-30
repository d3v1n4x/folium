import type { Entry } from "../bookmarks";
import {
  type Bookmark, type Change, type Changes, type ItemConflict, type Items, mergeItems, mergeTree, type Rules,
} from "../merge";
import type { Quad } from "./text";

/** The unsaved changes of one tab on a PDF, and how they go on from what another tab or program saved. */

export interface Mark { id: number; quads: Quad[]; note: string }
/** A highlight, by its object number or, for one the file does not have, a key made by `newKey`. */
export interface Highlight { page: number; quads: Quad[]; note: string }
export interface Kept extends Entry, Bookmark<Kept> { key: string; children: Kept[] }

/** The table of contents, once changed; `base` and `moves` as in `mergeTree`. */
export interface Outline { saved: Kept[]; base: Kept[]; mine: Kept[]; moves: string[] }

export interface State {
  /** The highlights the file holds on the pages where some were changed. */
  saved: Items<Highlight>;
  marks: Changes<Highlight>;
  /** None while it is what the file holds. */
  outline?: Outline;
}

/** What the file holds now. */
export interface Incoming {
  pages: [number, number][];
  marks: (Mark & { page: number })[];
  outline: Entry[];
  /** It was only appended to, so an object number still means the same object. */
  sameObjects: boolean;
}

/** A change to one highlight as the document takes it; without a note it is deleted. */
export interface Edit { object: number | null; page: number; quads: Quad[]; note: string | null }

export const newKey = () => `new-${crypto.randomUUID()}`;

/** Points by which two highlights on the same words can differ, one having been written and read again. */
const NEAR = 0.5;
const near = (a: Highlight, b: Highlight) =>
  a.page === b.page && a.quads.length === b.quads.length &&
  a.quads.every((quad, i) => quad.every((v, k) => Math.abs(v - b.quads[i][k]) < NEAR));

export function rules(): Rules<Highlight> {
  const places: Highlight[] = [];
  return {
    same: (a, b) => a.note === b.note,
    place: (value) => {
      const i = places.findIndex((other) => near(other, value));
      return String(i < 0 ? places.push(value) - 1 : i);
    },
  };
}

/** Entries with a key and a target; `renamed` has the keys of new ones that were saved since. */
export const keyed = (tree: Entry[], renamed?: ReadonlyMap<string, string>): Kept[] =>
  tree.map((entry) => {
    const { key = entry.id == null ? newKey() : String(entry.id), page, top } = entry;
    return {
      ...entry,
      key: renamed?.get(key) ?? key,
      target: `${page ?? ""}/${Math.round(top ?? 0)}`,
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
 * Finds what the tab knew again in a file whose objects another program may have renumbered. Each test goes over
 * everything not found yet; what nothing finds gets a key the file does not have.
 */
function findAgain<A extends { key: string }, B extends { key: string }>(
  known: A[], now: B[], tests: ((a: A, b: B) => boolean)[],
): Map<string, string> {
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

function findMarks(state: State, now: Items<Highlight>) {
  const known = new Map(state.saved);
  for (const [key, { base }] of state.marks) if (base && !known.has(key)) known.set(key, base);
  const items = (from: Items<Highlight>) => [...from].map(([key, value]) => ({ key, value }));
  type Item = ReturnType<typeof items>[number];
  const place = (a: Item, b: Item) => near(a.value, b.value);
  const keys = findAgain(items(known), items(now), [
    (a, b) => a.key === b.key && place(a, b),
    (a, b) => place(a, b) && a.value.note === b.value.note,
    place,
  ]);
  // Kept although an earlier save deleted it: its number may be another object now.
  for (const [key, { base }] of state.marks) if (!base && Number(key)) keys.set(key, newKey());
  return keys;
}

function findEntries({ base, mine }: Outline, now: Kept[]) {
  const known = new Map(all(base).map((entry) => [entry.key, entry]));
  const target = (a: Kept, b: Kept) => a.target === b.target;
  const keys = findAgain([...known.values()], all(now), [
    (a, b) => a.key === b.key && target(a, b) && a.title === b.title,
    (a, b) => target(a, b) && a.title === b.title,
    (a, b) => a.key === b.key && target(a, b),
    (a, b) => a.page != null && target(a, b),
  ]);
  for (const { key } of all(mine)) if (!keys.has(key) && Number(key)) keys.set(key, newKey());
  return keys;
}

/** The state of a tab that goes on from what the file holds now, and the new keys of what had to be found again. */
export function merged(state: State, incoming: Incoming): { state: State; keys: ReadonlyMap<string, string> } {
  const saved = new Map(incoming.marks.map(({ id, page, quads, note }) => [String(id), { page, quads, note }]));
  const keys = incoming.sameObjects ? new Map<string, string>() : findMarks(state, saved);
  const to = (key: string) => keys.get(key) ?? key;
  const before = new Map([...state.saved].map(([key, value]) => [to(key), value]));
  const mine = new Map([...state.marks].map(([key, change]): [string, Change<Highlight>] =>
    [to(key), change.twin === undefined ? change : { ...change, twin: to(change.twin) }]));
  const { changes } = mergeItems(before, mine, saved, rules());

  let outline: Outline | undefined;
  if (state.outline) {
    const now = keyed(incoming.outline);
    let from = state.outline;
    if (!incoming.sameObjects) {
      const found = findEntries(from, now);
      const move = (tree: Kept[]): Kept[] => tree.map((entry) => {
        const key = found.get(entry.key) ?? entry.key;
        return { ...entry, key, id: Number(key) || undefined, children: move(entry.children) };
      });
      from = { ...from, base: move(from.base), mine: move(from.mine), moves: from.moves.map((key) => found.get(key) ?? key) };
    }
    const next = { ...from, saved: now };
    const result = { ...next, ...takeOver(next) };
    if (!sameTree(result.mine, now)) outline = result;
  }
  return { state: { saved, marks: changes, outline }, keys };
}

/** What a changed highlight is in the file. */
export const savedKey = (key: string, change: Change<Highlight> | undefined) => change?.twin ?? key;

/** The changes as the document takes them, each with its key. */
export function edits({ saved, marks }: State): [string, Edit][] {
  return [...marks].flatMap(([key, change]): [string, Edit][] => {
    const at = savedKey(key, change);
    const { mine } = change;
    if (!saved.has(at) && !mine) return [];
    const { page, quads } = mine ?? saved.get(at)!;
    return [[key, { object: saved.has(at) ? Number(at) : null, page, quads, note: mine && mine.note }]];
  });
}

/** Highlights changed differently here and in the file, in the order of the pages. */
export function markConflicts({ saved, marks }: State): ItemConflict<Highlight>[] {
  const { conflicts } = mergeItems(saved, marks, saved, rules());
  const at = ({ local, incoming }: ItemConflict<Highlight>) => (local ?? incoming)!;
  return conflicts.sort((a, b) => at(a).page - at(b).page || at(a).quads[0][1] - at(b).quads[0][1]);
}

/** A draft: the state as text, with what the file was when it was written. */
export function pack(stamp: unknown, { saved, marks, outline }: State): string {
  const tree = outline && { base: outline.base, mine: outline.mine, moves: outline.moves };
  return JSON.stringify({ stamp, saved: [...saved], marks: [...marks], outline: tree });
}

export function unpack(draft: string): { stamp: unknown; state: State } {
  const { stamp, saved, marks, outline } = JSON.parse(draft);
  return { stamp, state: { saved: new Map(saved), marks: new Map(marks), outline: outline && { saved: [], ...outline } } };
}
