/** Several tabs on one file: what a tab takes over from another tab's save, and what conflicts with its own changes. */

/** Something changed differently here (local) and in the file (incoming), as the conflict window shows it. */
export interface Conflict {
  /** Null when that side deleted it. */
  local: string | null;
  incoming: string | null;
  /** What it is about, when the two sides alone do not say so. */
  caption?: string;
  /** Whether the result can be typed; "names" is one bookmark name a line, none of them empty. */
  typed: false | "names" | "text";
}

export type Result = "local" | "incoming" | { text: string };

/** What a tab did to one item. Null is an item that does not exist. */
export interface Change<T> {
  /** What was saved when the tab first changed it. */
  base: T | null;
  mine: T | null;
  /** A new item: the key of the one another tab saved in exactly the same place. */
  twin?: string;
}

/** By the key of the item: the same in every tab, except for a new one, whose key no saved item may ever have. */
export type Changes<T> = ReadonlyMap<string, Change<T>>;
export type Items<T> = ReadonlyMap<string, T>;

export interface Rules<T> {
  same: (a: T, b: T) => boolean;
  /** New items of two tabs in the same place are one item. */
  place?: (value: T) => string;
}

export interface ItemConflict<T> { key: string; local: T | null; incoming: T | null }

const equal = <T>({ same }: Rules<T>, a: T | null, b: T | null) => (a === null || b === null ? a === b : same(a, b));

/** The changes after the tab set an item to `now`; one that is back to what was saved is no change. */
export function record<T>(saved: Items<T>, changes: Changes<T>, key: string, now: T | null, rules: Rules<T>): Changes<T> {
  const change = changes.get(key);
  const current = saved.get(change?.twin ?? key) ?? null;
  const base = change ? change.base : current;
  const next = new Map(changes);
  if (equal(rules, now, base) || equal(rules, now, current)) next.delete(key);
  else next.set(key, { ...change, base, mine: now });
  return next;
}

/** What the tab shows: the saved items with its own changes on top. */
export function applied<T>(saved: Items<T>, changes: Changes<T>): Map<string, T> {
  const items = new Map(saved);
  for (const [key, { mine, twin }] of changes) {
    if (twin !== undefined) items.delete(twin);
    if (mine === null) items.delete(key);
    else items.set(key, mine);
  }
  return items;
}

/**
 * The tab's changes once the file holds `saved` instead of `before` (empty when that is not known), and those that
 * conflict with it. Everything else is taken over: see `applied`.
 */
export function mergeItems<T>(before: Items<T>, changes: Changes<T>, saved: Items<T>, rules: Rules<T>) {
  const next = new Map<string, Change<T>>();
  const conflicts: ItemConflict<T>[] = [];
  const twins = new Set([...changes.values()].map((change) => change.twin));
  const added = [...saved].filter(([key]) => !before.has(key) && !changes.has(key) && !twins.has(key));
  for (const [key, { base, mine, twin: known }] of changes) {
    let twin = known !== undefined && saved.has(known) ? known : undefined;
    const { place } = rules;
    if (twin === undefined && place && base === null && mine !== null) {
      const i = added.findIndex(([, value]) => place(value) === place(mine));
      if (i >= 0) twin = added.splice(i, 1)[0][0];
    }
    const incoming = saved.get(twin ?? key) ?? null;
    if (equal(rules, incoming, mine)) continue;
    next.set(key, twin === undefined ? { base, mine } : { base, mine, twin });
    if (!equal(rules, incoming, base)) conflicts.push({ key, local: mine, incoming });
  }
  return { changes: next as Changes<T>, conflicts };
}

/** The changes after the conflicts were given these values. */
export function resolveItems<T>(changes: Changes<T>, conflicts: ItemConflict<T>[], values: (T | null)[], rules: Rules<T>) {
  const next = new Map(changes);
  conflicts.forEach(({ key, incoming }, i) => {
    const twin = changes.get(key)?.twin;
    next.delete(key);
    if (!equal(rules, values[i], incoming)) next.set(twin ?? key, { base: incoming, mine: values[i] });
  });
  return next as Changes<T>;
}

/** A conflict between two states of a highlight on these words. */
export const noteConflict = ({ local, incoming }: ItemConflict<{ note: string }>, words: string): Conflict => ({
  local: local && local.note,
  incoming: incoming && incoming.note,
  caption: local?.note && incoming?.note ? undefined : words,
  typed: "text",
});

export function noteResult<T extends { note: string }>({ local, incoming }: ItemConflict<T>, result: Result): T | null {
  if (result === "local") return local;
  if (result === "incoming") return incoming;
  return { ...(incoming ?? local)!, note: result.text.trim() };
}

/** An entry of the table of contents. Its key follows the same rule as that of an item. */
export interface Bookmark<B> {
  key: string;
  title: string;
  /** Where it leads, to recognise the same new bookmark of two tabs. */
  target?: string;
  children: B[];
}

type Side = "base" | "mine" | "saved";
interface Node<B> { entry: B; parent: string | null; at: number }
/** A tree by key; `nodes` is in reading order, null is the top. */
interface Tree<B> { nodes: Map<string, Node<B>>; children: Map<string | null, string[]> }

/** One conflict of the tree. The `lines` are the entries it shows. */
interface Clash {
  about: "title" | "place" | "entry";
  keys: string[];
  lines: string[];
  /** An entry deleted by one side only: who still has it, and the entries that side moved into it. */
  keeper?: "mine" | "saved";
  guests: string[];
}

function indexTree<B extends Bookmark<B>>(entries: B[]): Tree<B> {
  const tree: Tree<B> = { nodes: new Map(), children: new Map() };
  const walk = (level: B[], parent: string | null) => {
    tree.children.set(parent, level.map((entry) => entry.key));
    level.forEach((entry, at) => {
      tree.nodes.set(entry.key, { entry, parent, at });
      walk(entry.children, entry.key);
    });
  };
  walk(entries, null);
  return tree;
}

/** The longest part of `keys` that is in the order of `before`, giving up those in `hint` first. */
function inOrder(keys: string[], before: string[], hint: Set<string>): Set<string> {
  let start = 0;
  let end = keys.length;
  while (start < end && keys[start] === before[start]) start++;
  while (end > start && keys[end - 1] === before[end - 1]) end--;
  const kept = new Set([...keys.slice(0, start), ...keys.slice(end)]);
  const rank = new Map(before.map((key, i) => [key, i]));
  const middle = keys.slice(start, end);
  const best: { weight: number; from: number }[] = [];
  let last = -1;
  middle.forEach((key, i) => {
    let from = -1;
    for (let j = 0; j < i; j++) {
      if (rank.get(middle[j])! < rank.get(key)! && best[j].weight > (best[from]?.weight ?? 0)) from = j;
    }
    best.push({ weight: (best[from]?.weight ?? 0) + keys.length + (hint.has(key) ? 0 : 1), from });
    if (last < 0 || best[i].weight > best[last].weight) last = i;
  });
  for (; last >= 0; last = best[last].from) kept.add(middle[last]);
  return kept;
}

/** The entries that have another parent than before, or another place among those that stayed. */
function movedEntries<B>(before: Tree<B>, now: Tree<B>, hint = new Set<string>()): Set<string> {
  const moved = new Set<string>();
  for (const [parent, keys] of now.children) {
    const stayed = new Set(keys.filter((key) => before.nodes.get(key)?.parent === parent));
    const kept = inOrder([...stayed], (before.children.get(parent) ?? []).filter((key) => stayed.has(key)), hint);
    for (const key of keys) if (before.nodes.has(key) && !kept.has(key)) moved.add(key);
  }
  return moved;
}

/** The tab's tree, where a new bookmark that another tab saved too gets the key it was saved with. */
function adoptKeys<B extends Bookmark<B>>(base: Tree<B>, mine: B[], saved: Tree<B>): B[] {
  const known = new Set(indexTree(mine).nodes.keys());
  const walk = (level: B[], parent: string | null): B[] => level.map((entry) => {
    let { key } = entry;
    if (!base.nodes.has(key) && !saved.nodes.has(key)) {
      const twin = saved.children.get(parent)?.find((other) => {
        const { title, target } = saved.nodes.get(other)!.entry;
        return !base.nodes.has(other) && !known.has(other) && title === entry.title && target === entry.target;
      });
      key = twin ?? key;
      known.add(key);
    }
    return { ...entry, key, children: walk(entry.children, key) };
  });
  return walk(mine, null);
}

/** Puts a tree together from entries that each take their title and place from one of the trees. */
function build<B extends Bookmark<B>>(trees: Record<Side, Tree<B>>, from: Map<string, Record<"title" | "place", Side>>): B[] {
  const lists = new Map<string | null, string[]>([[null, []]]);
  const parents = new Map<string, string | null>();
  /** For an entry that is gone, the last one put in its place. */
  const instead = new Map<string, string>();
  const put = (key: string, tree: Tree<B>) => {
    let ref = key;
    let { parent } = tree.nodes.get(key)!;
    while (parent !== null && !from.has(parent)) {
      ref = parent;
      parent = tree.nodes.get(ref)!.parent;
    }
    if (!lists.has(parent)) lists.set(parent, []);
    const list = lists.get(parent)!;
    const siblings = tree.children.get(parent)!;
    let after: string | undefined;
    for (let i = tree.nodes.get(ref)!.at; after === undefined && i >= 0; i--) {
      const near = from.has(siblings[i]) ? siblings[i] : instead.get(siblings[i]);
      if (near !== undefined && parents.get(near) === parent) after = near;
    }
    list.splice(after === undefined ? 0 : list.lastIndexOf(after) + 1, 0, key);
    parents.set(key, parent);
    if (ref !== key) instead.set(ref, key);
  };
  for (const side of ["saved", "mine", "base"] as const) {
    for (const key of trees[side].nodes.keys()) if (from.get(key)?.place === side) put(key, trees[side]);
  }
  // Places taken from different trees can end up inside each other: cut such a circle open at the top.
  const reached = new Set<string>();
  const reach = (key: string) => {
    reached.add(key);
    lists.get(key)?.forEach(reach);
  };
  lists.get(null)!.forEach(reach);
  for (const key of parents.keys()) {
    if (reached.has(key)) continue;
    const path: string[] = [];
    let at = key;
    for (; !path.includes(at); at = parents.get(at)!) path.push(at);
    const circle = path.slice(path.indexOf(at));
    const cut = circle.find((k) => from.get(k)!.place === "saved") ?? at;
    const list = lists.get(parents.get(cut)!)!;
    list.splice(list.indexOf(cut), 1);
    lists.get(null)!.push(cut);
    parents.set(cut, null);
    reach(cut);
  }
  const assemble = (key: string): B => {
    const { entry } = (trees.saved.nodes.get(key) ?? trees.mine.nodes.get(key) ?? trees.base.nodes.get(key))!;
    const { title } = trees[from.get(key)!.title].nodes.get(key)!.entry;
    return { ...entry, title, children: (lists.get(key) ?? []).map(assemble) };
  };
  return lists.get(null)!.map(assemble);
}

/** The keys on a circle, or between two, when each entry can be under any of its `parents`. */
function circles(parents: Map<string, (string | null)[]>): string[] {
  const left = new Set(parents.keys());
  for (let size = -1; size !== left.size;) {
    size = left.size;
    const used = new Set([...left].flatMap((key) => parents.get(key)!));
    for (const key of left) {
      if (!used.has(key) || !parents.get(key)!.some((parent) => parent !== null && left.has(parent))) left.delete(key);
    }
  }
  return [...left];
}

/** Every conflict between two trees that both come from `base`, in the order of `base`. */
function findClashes<B extends Bookmark<B>>(trees: Record<Side, Tree<B>>, moved: Record<"mine" | "saved", Set<string>>) {
  const { base, mine, saved } = trees;
  const clashes: Clash[] = [];
  const title = (side: Side, key: string) => trees[side].nodes.get(key)!.entry.title;

  // Deleted by one side, changed by the other.
  for (const [keeper, deleter] of [["mine", "saved"], ["saved", "mine"]] as const) {
    const tree = trees[keeper];
    const isNew = (key: string) => !base.nodes.has(key);
    const deleted = (key: string) => !isNew(key) && !trees[deleter].nodes.has(key);
    const byRoot = new Map<string, Clash>();
    for (const key of tree.nodes.keys()) {
      const changed = isNew(key) || moved[keeper].has(key) || (deleted(key) && title(keeper, key) !== title("base", key));
      if (!changed) continue;
      let root = deleted(key) ? key : null;
      let up = tree.nodes.get(key)!.parent;
      // An entry that both sides still have is only a guest: what is above it matters to it alone.
      for (; up !== null && (deleted(up) || isNew(up)); up = tree.nodes.get(up)!.parent) if (deleted(up)) root = up;
      if (root === null) continue;
      if (!byRoot.has(root)) byRoot.set(root, { about: "entry", keys: [], lines: [], keeper, guests: [] });
      const clash = byRoot.get(root)!;
      clash.lines.push(key);
      if (!deleted(key) && !isNew(key)) clash.guests.push(key);
    }
    for (const [root, clash] of byRoot) {
      const walk = (key: string) => {
        if (!deleted(key) && !isNew(key)) return;
        clash.keys.push(key);
        tree.children.get(key)!.forEach(walk);
      };
      walk(root);
      clashes.push(clash);
    }
  }

  const both = [...base.nodes.keys()].filter((key) => mine.nodes.has(key) && saved.nodes.has(key));
  for (const key of both) {
    const names = new Set([title("base", key), title("mine", key), title("saved", key)]);
    if (names.size === 3) clashes.push({ about: "title", keys: [key], lines: [key], guests: [] });
  }

  /** The entry before it, among those that say something about where both sides put it. */
  const before = (tree: Tree<B>, key: string) => {
    const { parent, at } = tree.nodes.get(key)!;
    const usable = (k: string) =>
      mine.nodes.get(k)?.parent === parent && saved.nodes.get(k)?.parent === parent &&
      moved.mine.has(k) === moved.saved.has(k);
    return tree.children.get(parent)!.slice(0, at).reverse().find(usable);
  };
  const places = new Set(both.filter((key) =>
    moved.mine.has(key) && moved.saved.has(key) &&
    (mine.nodes.get(key)!.parent !== saved.nodes.get(key)!.parent || before(mine, key) !== before(saved, key))));

  // Moves that together would put entries inside each other are one conflict.
  const open = new Set(clashes.flatMap((clash) => (clash.about === "entry" ? [...clash.keys, ...clash.guests] : [])));
  let circle: string[] = [];
  for (let size = -1; size !== circle.length;) {
    size = circle.length;
    const parents = new Map<string, (string | null)[]>();
    for (const key of new Set([...mine.nodes.keys(), ...saved.nodes.keys()])) {
      const [here, there] = [mine.nodes.get(key)?.parent, saved.nodes.get(key)?.parent];
      const any = open.has(key) || places.has(key) || circle.includes(key);
      const own = there === undefined || (moved.mine.has(key) && !moved.saved.has(key));
      parents.set(key, (any ? [here, there] : [own ? here : there]).filter((parent) => parent !== undefined));
    }
    const found = circles(parents).filter((key) => both.includes(key) && (moved.mine.has(key) || moved.saved.has(key)));
    circle = [...new Set([...circle, ...found])];
  }
  for (const key of circle) places.delete(key);
  if (circle.length) clashes.push({ about: "place", keys: circle, lines: circle, guests: [] });
  for (const key of places) clashes.push({ about: "place", keys: [key], lines: [key], guests: [] });

  const order = new Map([...base.nodes.keys()].map((key, i) => [key, i]));
  return clashes.sort((a, b) => order.get(a.keys[0])! - order.get(b.keys[0])!);
}

/** Whether an entry has the same parent and the same entry before it in both trees. */
function samePlace<B>(a: Tree<B>, b: Tree<B>, key: string): boolean {
  const [one, other] = [a.nodes.get(key), b.nodes.get(key)];
  return !!one && !!other && one.parent === other.parent &&
    a.children.get(one.parent)![one.at - 1] === b.children.get(other.parent)![other.at - 1];
}

/** Where an entry is, in words. */
function placeText<B extends Bookmark<B>>(tree: Tree<B>, key: string): string {
  const { parent, at } = tree.nodes.get(key)!;
  const name = (k: string) => tree.nodes.get(k)!.entry.title;
  const order = at ? `after ${name(tree.children.get(parent)![at - 1])}` : "first";
  return parent === null ? order : `in ${name(parent)}, ${order}`;
}

/**
 * Merges the bookmarks of a tab, `mine`, that come from `base`, with those the file holds now. `mine` is then what the tab
 * shows, with its own side of every conflict. The new `base`, `mine` and `moves` go into the next merge. `resolve` gives
 * the tree to save, which then has `saved` as its base and no `moves`.
 */
export function mergeTree<B extends Bookmark<B>>(base: B[], mine: B[], saved: B[], moves: string[] = []) {
  const [old, incoming] = [indexTree(base), indexTree(saved)];
  const trees = { base: old, mine: indexTree(adoptKeys(old, mine, incoming)), saved: incoming };
  // The order alone does not always say which entry moved: then it is the one the other side moved or deleted.
  const touched = (tree: Tree<B>, moves: Set<string>) =>
    new Set([...old.nodes.keys()].filter((key) => moves.has(key) || !tree.nodes.has(key)));
  const there = movedEntries(old, incoming, touched(trees.mine, new Set(moves)));
  const here = movedEntries(old, trees.mine, touched(incoming, there));
  for (const key of moves) if (old.nodes.has(key) && trees.mine.nodes.has(key)) here.add(key);
  const moved = { mine: here, saved: movedEntries(old, incoming, touched(trees.mine, here)) };
  let clashes = findClashes(trees, moved);

  /** With `own` the changes of the tab on top of `saved`; without, `saved` with the `base` of what conflicts. */
  const compose = (sides: Side[], own: boolean, titles?: Map<string, string>) => {
    const from = new Map<string, Record<"title" | "place", Side>>();
    for (const key of incoming.nodes.keys()) {
      const deletedHere = old.nodes.has(key) && !trees.mine.nodes.has(key);
      if (!own || !deletedHere) from.set(key, { title: "saved", place: "saved" });
    }
    if (own) {
      for (const [key, { entry }] of trees.mine.nodes) {
        const source = from.get(key);
        if (!source) {
          if (!old.nodes.has(key)) from.set(key, { title: "mine", place: "mine" });
          continue;
        }
        if (old.nodes.has(key) && old.nodes.get(key)!.entry.title !== entry.title) source.title = "mine";
        if (moved.mine.has(key) && !moved.saved.has(key)) source.place = "mine";
      }
    }
    const placed = clashes.flatMap((clash) => (clash.about === "place" ? clash.keys : []));
    clashes.forEach(({ about, keys, guests }, i) => {
      const side = sides[i];
      for (const key of keys) {
        if (about !== "entry") from.get(key)![about] = side;
        else if (trees[side].nodes.has(key)) from.set(key, { title: side, place: side });
        else from.delete(key);
      }
      for (const key of guests) if (!placed.includes(key)) from.get(key)!.place = side;
    });
    if (!own) {
      for (const key of [...from.keys()].filter((key) => from.get(key)!.place === "base")) {
        if (incoming.nodes.has(key) && !moved.saved.has(key)) from.get(key)!.place = "saved";
        // What it was under stays too, even if both sides deleted that: else a move out of it would be forgotten.
        for (let up = old.nodes.get(key)!.parent; up !== null; up = old.nodes.get(up)!.parent) {
          if (!from.has(up)) from.set(up, { title: "base", place: "base" });
        }
      }
    }
    const tree = build(trees, from);
    const rename = (level: B[]) => {
      for (const entry of level) {
        entry.title = titles?.get(entry.key) ?? entry.title;
        rename(entry.children);
      }
    };
    if (titles?.size) rename(tree);
    return tree;
  };

  // An entry that is where the tab has it, or where it was, was not moved there: only others around it were.
  for (let still: string[] = [""]; still.length;) {
    const results = [compose(clashes.map(() => "mine"), true), compose(clashes.map(() => "base"), false)].map(indexTree);
    still = clashes.flatMap(({ keys, guests }) => [...keys, ...guests])
      .filter((key) => moved.saved.has(key) && results.some((tree) => samePlace(tree, incoming, key)));
    for (const key of still) moved.saved.delete(key);
    if (still.length) clashes = findClashes(trees, moved);
  }

  const shown = compose(clashes.map(() => "mine"), true);
  const texts = { ...trees, mine: indexTree(shown) };
  const conflicts = clashes.map(({ about, keys, lines, keeper }): Conflict => {
    const name = (side: Side, key: string) => texts[side].nodes.get(key)!.entry.title;
    if (about === "title") return { local: name("mine", keys[0]), incoming: name("saved", keys[0]), typed: "names" };
    if (about === "entry") {
      const names = lines.map((key) => name(keeper!, key));
      const caption = name("base", keys[0]);
      return {
        local: keeper === "mine" ? names.join("\n") : null,
        incoming: keeper === "saved" ? names.join("\n") : null,
        caption: names.includes(caption) ? undefined : caption,
        typed: "names",
      };
    }
    if (keys.length === 1) {
      const [key] = keys;
      return { local: placeText(texts.mine, key), incoming: placeText(incoming, key), caption: name("mine", key), typed: false };
    }
    const side = (who: "mine" | "saved") =>
      keys.filter((key) => moved[who].has(key)).map((key) => `${name(who, key)}: ${placeText(texts[who], key)}`).join("\n");
    return { local: side("mine"), incoming: side("saved"), typed: false };
  });

  return {
    base: compose(clashes.map(() => "base"), false),
    mine: shown,
    /** Moved here and in conflict, which the trees no longer tell when the entries next to it are gone. */
    moves: clashes.flatMap(({ keys, guests }) => [...keys, ...guests]).filter((key) => here.has(key)),
    conflicts,
    resolve(results: Result[]): B[] {
      const titles = new Map<string, string>();
      const sides = clashes.map(({ lines, keeper }, i): Side => {
        const result = results[i];
        if (typeof result === "string") return result === "local" ? "mine" : "saved";
        result.text.split("\n").forEach((title, k) => title.trim() && lines[k] && titles.set(lines[k], title.trim()));
        return keeper ?? "mine";
      });
      return compose(sides, true, titles);
    },
  };
}
