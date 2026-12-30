import { describe, expect, it } from "vitest";
import {
  applied, type Bookmark, type Changes, type Items, mergeItems, mergeTree, noteConflict, noteResult, record, resolveItems,
  type Result,
} from "./merge";

describe("items", () => {
  interface Mark { passage: string; note: string }
  const rules = { same: (a: Mark, b: Mark) => a.note === b.note, place: (mark: Mark) => mark.passage };
  const file = (marks: Record<string, string>): Items<Mark> =>
    new Map(Object.entries(marks).map(([key, text]) => {
      const [passage, note] = text.split(":");
      return [key, { passage, note }];
    }));
  const none: Changes<Mark> = new Map();
  /** The changes that turn `saved` into this, null deleting an item. */
  const change = (saved: Items<Mark>, marks: Record<string, string | null>, from = none) =>
    Object.entries(marks).reduce((changes, [key, text]) =>
      record(saved, changes, key, text === null ? null : file({ key: text }).get("key")!, rules), from);
  const notes = (saved: Items<Mark>, changes: Changes<Mark>) =>
    Object.fromEntries([...applied(saved, changes)].map(([key, { passage, note }]) => [key, `${passage}:${note}`]));

  const before = file({ 1: "one:a", 2: "two:b", 3: "three:" });

  it("remembers what was saved first, and forgets what is back to it", () => {
    let changes = change(before, { 1: "one:x" });
    changes = change(before, { 1: "one:y" }, changes);
    expect(changes.get("1")).toEqual({ base: before.get("1"), mine: { passage: "one", note: "y" } });
    expect(change(before, { 1: "one:a" }, changes).size).toBe(0);
    expect(change(before, { n: null }, change(before, { n: "new:" })).size).toBe(0);
  });

  it("takes over what the tab did not change and keeps what it did", () => {
    const mine = change(before, { 1: "one:x", n: "new:n" });
    const saved = file({ 1: "one:a", 2: "two:other", 4: "four:d" });
    const { changes, conflicts } = mergeItems(before, mine, saved, rules);
    expect(conflicts).toEqual([]);
    expect(changes).toEqual(mine);
    expect(notes(saved, changes)).toEqual({ 1: "one:x", 2: "two:other", 4: "four:d", n: "new:n" });
  });

  it("has no conflict, and no change left, when both did the same", () => {
    const mine = change(before, { 1: "one:x", 2: null, n: "new:n" });
    const saved = file({ 1: "one:x", 3: "three:", 4: "new:n" });
    const { changes, conflicts } = mergeItems(before, mine, saved, rules);
    expect(conflicts).toEqual([]);
    expect(changes.size).toBe(0);
    expect(notes(saved, changes)).toEqual({ 1: "one:x", 3: "three:", 4: "new:n" });
  });

  it("conflicts on a note changed differently and on a deletion against a change", () => {
    const mine = change(before, { 1: "one:x", 2: null, 3: "three:c" });
    const saved = file({ 1: "one:y", 2: "two:z" });
    const { changes, conflicts } = mergeItems(before, mine, saved, rules);
    expect(conflicts.map(({ key, local, incoming }) => [key, local?.note, incoming?.note])).toEqual([
      ["1", "x", "y"], ["2", undefined, "z"], ["3", "c", undefined],
    ]);
    expect(notes(saved, changes)).toEqual({ 1: "one:x", 3: "three:c" });
    const words = conflicts.map((conflict) => noteConflict(conflict, "words"));
    expect(words).toEqual([
      { local: "x", incoming: "y", caption: undefined, typed: "text" },
      { local: null, incoming: "z", caption: "words", typed: "text" },
      { local: "c", incoming: null, caption: "words", typed: "text" },
    ]);
  });

  it("conflicts on one new passage with different notes, whatever the keys", () => {
    const mine = change(before, { n: "new:mine" });
    const first = file({ 1: "one:a", 4: "new:theirs" });
    const merged = mergeItems(before, mine, first, rules);
    expect(merged.conflicts.map(({ key, incoming }) => [key, incoming?.note])).toEqual([["n", "theirs"]]);
    expect(notes(first, merged.changes)).toEqual({ 1: "one:a", n: "new:mine" });

    // Deleted there again: no conflict. The same note there: no change left. Resolved: it becomes that highlight.
    expect(mergeItems(first, merged.changes, before, rules).conflicts).toEqual([]);
    const same = file({ 1: "one:a", 4: "new:mine" });
    expect(mergeItems(first, merged.changes, same, rules).changes.size).toBe(0);
    const resolved = resolveItems(merged.changes, merged.conflicts, [{ passage: "new", note: "both" }], rules);
    expect(notes(first, resolved)).toEqual({ 1: "one:a", 4: "new:both" });
    expect(mergeItems(first, resolved, first, rules).conflicts).toEqual([]);
  });

  it("does not take an older highlight on the same passage for a new one", () => {
    const mine = change(before, { n: "one:again" });
    expect(mergeItems(before, mine, before, rules)).toEqual({ changes: mine, conflicts: [] });
  });

  it("follows later saves: another incoming side, then none", () => {
    const mine = change(before, { 1: "one:x" });
    const first = file({ 1: "one:y" });
    const one = mergeItems(before, mine, first, rules);
    const second = file({ 1: "one:z" });
    const two = mergeItems(first, one.changes, second, rules);
    expect(two.conflicts.map((conflict) => conflict.incoming?.note)).toEqual(["z"]);
    const three = mergeItems(second, two.changes, before, rules);
    expect(three.conflicts).toEqual([]);
    expect(notes(before, three.changes)[1]).toBe("one:x");
    expect(mergeItems(second, two.changes, file({ 1: "one:x" }), rules).changes.size).toBe(0);
  });

  it("applies the results: equal to incoming leaves no change", () => {
    const mine = change(before, { 1: "one:x", 2: null, 3: "three:c" });
    const saved = file({ 1: "one:y", 2: "two:z" });
    const { changes, conflicts } = mergeItems(before, mine, saved, rules);
    const apply = (...results: Result[]) =>
      resolveItems(changes, conflicts, results.map((result, i) => noteResult(conflicts[i], result)), rules);
    expect(apply("incoming", "incoming", "incoming").size).toBe(0);
    expect(apply({ text: "y" }, "incoming", "incoming").size).toBe(0);
    const local = apply("local", "local", "local");
    expect(notes(saved, local)).toEqual({ 1: "one:x", 3: "three:c" });
    expect(mergeItems(saved, local, saved, rules)).toEqual({ changes: local, conflicts: [] });
    expect(notes(saved, apply({ text: " typed\n" }, { text: "back" }, { text: "" })))
      .toEqual({ 1: "one:typed", 2: "two:back", 3: "three:" });
  });
});

describe("bookmarks", () => {
  interface Entry extends Bookmark<Entry> {}
  /** Written "a b=Name(c d)"; without a name it is the key in capitals. */
  const tree = (text: string): Entry[] => {
    const tokens = text.match(/[()]|[^\s()]+/g) ?? [];
    const level = (): Entry[] => {
      const out: Entry[] = [];
      for (let token = tokens.shift(); token && token !== ")"; token = tokens.shift()) {
        if (token === "(") out[out.length - 1].children = level();
        else {
          const [key, title] = token.split("=");
          out.push({ key, title: title ?? key.toUpperCase(), children: [] });
        }
      }
      return out;
    };
    return level();
  };
  const show = (entries: Entry[]): string => entries.map(({ key, title, children }) =>
    key + (title === key.toUpperCase() ? "" : `=${title}`) + (children.length ? `(${show(children)})` : "")).join(" ");
  const merge = (base: string, mine: string, saved: string) => {
    const merged = mergeTree(tree(base), tree(mine), tree(saved));
    // Whatever was merged stays merged.
    const again = mergeTree(merged.base, merged.mine, tree(saved), merged.moves);
    expect([show(again.mine), again.conflicts]).toEqual([show(merged.mine), merged.conflicts]);
    const resolved = (...results: Result[]) => show(merged.resolve(results));
    const sides = merged.conflicts.map(({ local, incoming, caption }) => [local, incoming, ...(caption ? [caption] : [])]);
    return { tree: show(merged.mine), sides, conflicts: merged.conflicts, resolved, merged };
  };

  it.each([
    ["a b c", "a b c", "a=X c n", "a=X c n", "everything, by a tab without changes"],
    ["a b c", "a=X b c", "a b=Y c", "a=X b=Y c", "names of different entries"],
    ["a b c", "a=X b c", "a=X b c", "a=X b c", "the same name"],
    ["a b c d", "c a b d", "c a b d", "c a b d", "the same move"],
    ["a b c", "a c", "a c", "a c", "the same deletion"],
    ["a b(c)", "a=X b(c)", "b(c a)", "b(c a=X)", "a name and a move of one entry"],
    ["a b c", "a n b c", "a m b c", "a n m b c", "new ones at one place"],
    ["a b c", "a b n c", "a c", "a n c", "a new one after a deleted one"],
    ["a b c", "b n c", "a m b c", "m b n c", "a deletion next to a new one"],
    ["a b c d", "b c a d", "a b d", "b a d", "a move after a deleted one"],
    ["a(b c) d", "a(b n c) d", "d a(c)", "d a(n c)", "a new child where the parent moved and its neighbour went"],
    ["a(b c) d", "a(c) d(b)", "a=X(b c) d", "a=X(c) d(b)", "a move out of a renamed one"],
    ["a(b) c", "b c", "a(b) c n", "b c n", "a deleted parent whose child was moved out"],
    ["a(b c) d", "d", "a(b c) d=X", "d=X", "a deleted branch"],
    ["a b c d e", "e a b c d", "a c b d e", "e a c b d", "moves of different entries"],
    ["a b c d", "a(d) b c", "a b(c) d", "a(d) b(c)", "moves to different parents"],
    ["", "n", "m", "n m", "the first ones"],
  ])("merges %j, %j and %j without a conflict", (base, mine, saved, result) => {
    const { tree: merged, sides } = merge(base, mine, saved);
    expect([merged, sides]).toEqual([result, []]);
  });

  it("takes one new bookmark added by both once", () => {
    const at = (key: string, title: string, target: string): Entry => ({ key, title, target, children: [] });
    const saved = [...tree("a"), at("7", "Page 5", "5")];
    const same = mergeTree(tree("a"), [...tree("a"), at("new", "Page 5", "5")], saved);
    expect(show(same.mine)).toBe("a 7=Page 5");
    const other = mergeTree(tree("a"), [...tree("a"), at("new", "Page 5", "6")], saved);
    expect(show(other.mine)).toBe("a new=Page 5 7=Page 5");
    expect(other.conflicts).toEqual([]);
  });

  it("conflicts on a name changed differently", () => {
    const { tree: merged, sides, resolved } = merge("a b c", "a b=X c", "a b=Y c n");
    expect([merged, sides]).toEqual(["a b=X c n", [["X", "Y"]]]);
    expect(resolved("local")).toBe("a b=X c n");
    expect(resolved("incoming")).toBe("a b=Y c n");
    expect(resolved({ text: " Z " })).toBe("a b=Z c n");
  });

  it("conflicts on a move to different places, which cannot be typed", () => {
    const { tree: merged, sides, conflicts, resolved } = merge("a b c d", "b a c d", "b c d(a)");
    expect([merged, sides]).toEqual(["b a c d", [["after B", "in D, first", "A"]]]);
    expect(conflicts[0].typed).toBe(false);
    expect(resolved("local")).toBe("b a c d");
    expect(resolved("incoming")).toBe("b c d(a)");
  });

  it("knows which of two neighbours moved from what the other side moved", () => {
    expect(merge("a b c", "b a c", "b c a").sides).toEqual([["after B", "after C", "A"]]);
    expect(merge("a b c", "b c a", "b a c").sides).toEqual([["after C", "after B", "A"]]);
  });

  it("conflicts on both the name and the place of one entry", () => {
    const { sides, resolved } = merge("a b c d", "b a=X c d", "b c d a=Y");
    expect(sides).toHaveLength(2);
    expect(resolved("local", "incoming")).toBe("b c d a=X");
  });

  it("conflicts when one side deleted what the other renamed or moved", () => {
    const renamed = merge("a b c", "a b=X c", "a c");
    expect([renamed.tree, renamed.sides]).toEqual(["a b=X c", [["X", null, "B"]]]);
    expect(renamed.resolved("local")).toBe("a b=X c");
    expect(renamed.resolved("incoming")).toBe("a c");
    expect(renamed.resolved({ text: "Z" })).toBe("a b=Z c");
    const moved = merge("a b c", "a c", "b a c");
    expect([moved.tree, moved.sides]).toEqual(["a c", [[null, "B"]]]);
    expect(moved.resolved("incoming")).toBe("b a c");
    expect(moved.resolved("local")).toBe("a c");
  });

  it("counts the children of a deleted entry as part of it", () => {
    const { tree: merged, sides, resolved } = merge("a(b(c) d) e", "e", "a(b=X(c n) d) e");
    expect([merged, sides]).toEqual(["e", [[null, "X\nN", "A"]]]);
    expect(resolved("incoming")).toBe("a(b=X(c n) d) e");
    expect(resolved({ text: "Y\nM" })).toBe("a(b=Y(c n=M) d) e");
    expect(resolved("local")).toBe("e");
  });

  it("does not lose an entry moved into a deleted one", () => {
    const { tree: merged, sides, resolved } = merge("a b c", "a(c) b", "b c");
    expect([merged, sides]).toEqual(["a(c) b", [["C", null, "A"]]]);
    expect(resolved("local")).toBe("a(c) b");
    expect(resolved("incoming")).toBe("b c");
  });

  it("makes one conflict of moves into each other", () => {
    const { tree: merged, sides, resolved } = merge("a b c", "b(a) c", "a(b) c");
    expect([merged, sides]).toEqual(["b(a) c", [["A: in B, first", "B: in A, first"]]]);
    expect(resolved("local")).toBe("b(a) c");
    expect(resolved("incoming")).toBe("a(b) c");
  });

  it("follows later saves: another incoming side, then none", () => {
    const { merged } = merge("a b(c)", "a=X b(c)", "a=Y b=N(c)");
    const next = mergeTree(merged.base, merged.mine, tree("a=Z b=N(c) d"));
    expect(next.conflicts.map((conflict) => conflict.incoming)).toEqual(["Z"]);
    expect(show(next.mine)).toBe("a=X b=N(c) d");
    const back = mergeTree(next.base, next.mine, tree("a b=N(c) d"));
    expect([show(back.mine), back.conflicts]).toEqual(["a=X b=N(c) d", []]);
    const same = mergeTree(next.base, next.mine, tree("a=X b=N(c) d"));
    expect([show(same.base), show(same.mine), same.conflicts]).toEqual(["a=X b=N(c) d", "a=X b=N(c) d", []]);
  });

  it("remembers a move next to entries that are all gone", () => {
    const { merged, sides } = merge("a b", "b a", "c");
    expect(sides).toHaveLength(1);
    const next = mergeTree(merged.base, merged.mine, tree("c d"), merged.moves);
    expect(next.conflicts).toEqual(merged.conflicts);
  });

  it("keeps the sides of a deletion through a later save", () => {
    const { merged } = merge("a b(c) d", "a d", "a b(c=X) d");
    const next = mergeTree(merged.base, merged.mine, tree("a=N b(c=X e) d"));
    expect(next.conflicts.map(({ local, incoming }) => [local, incoming])).toEqual([[null, "X\nE"]]);
    expect(show(next.mine)).toBe("a=N d");
    expect(show(next.resolve(["incoming"]))).toBe("a=N b(c=X e) d");
  });

  it.each([
    ["a b(d(e) c) f g(h) n", "a b f g(h)", "g(h) n a b(d(e) c) f=T"],
    ["a b(c d(e)) f g(h)", "a b(c d(g(h) e)) f", "f g(h(n(m))) a b(c d(e))"],
    ["a f b(c d(e)) g(h)", "a=T m(n) g(h f)", "b(c d(e)) g(h) a f"],
    ["a(g(h)) f", "a g=T(h) f", "f a g(h)"],
    ["a b(e) h", "a b e h", "h a b e"],
    ["c e f h", "c h e f", "f h c e"],
    ["a f e g", "a g(f)", "e g a f"],
  ])("has no conflict on an entry that is where it was, or where both put it: %j, %j and %j", (base, mine, saved) => {
    expect(merge(base, mine, saved).sides).toEqual([]);
  });

  it.each([
    ["a d b c", "a c d", "c b a", ["D", "B"]],
    ["c a d b", "d c a", "b a c(d)", ["D", "B"]],
    ["d(c) a e b", "e d", "b(e) a d", ["A", "E", "B\nE"]],
  ])("keeps every conflict of %j, %j and %j through a second merge", (base, mine, saved, about) => {
    const { merged } = merge(base, mine, saved);
    expect(merged.conflicts.map(({ local, incoming, caption }) => caption ?? local ?? incoming)).toEqual(about);
  });

  // The same trees in every run. It only computes, so the time limit must not depend on how busy the computer is.
  it("holds for any trees", { timeout: 60_000 }, () => {
    let seed = 1;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const flat = (entries: Entry[]): Entry[] => entries.flatMap((entry) => [entry, ...flat(entry.children)]);
    const copy = (entries: Entry[]) => structuredClone(entries);
    let name = 0;
    /** Some renames, moves, deletions and additions. */
    const edited = (from: Entry[], count: number) => {
      const entries = copy(from);
      for (let i = 0; i < count; i++) {
        const all = flat(entries);
        const entry = all[random(all.length)];
        const action = random(4);
        if (action === 0 && entry) entry.title = `T${random(3)}`;
        const take = () => {
          for (const level of [entries, ...all.map((e) => e.children)]) {
            if (level.includes(entry)) level.splice(level.indexOf(entry), 1);
          }
        };
        if (action === 1 && entry) take();
        if (action === 2 && entry) take();
        if (action === 2 && entry || action === 3) {
          const room = [entries, ...flat(entries).map((e) => e.children)];
          const level = room[random(room.length)];
          level.splice(random(level.length + 1), 0, action === 2 ? entry : { key: `n${name++}`, title: `N${name}`, children: [] });
        }
      }
      return entries;
    };
    const keys = (entries: Entry[]) => flat(entries).map((entry) => entry.key).sort();
    const failures: string[] = [];
    for (let i = 0; i < 4000; i++) {
      const base = edited(tree("a b(c d(e)) f g(h)"), random(4));
      const mine = edited(base, 1 + random(4));
      const saved = edited(base, 1 + random(4));
      const what = [base, mine, saved].map(show).join(" | ");
      const check = (label: string, ok: boolean) => ok || failures.push(`${label}: ${what}`);
      check("only mine", show(mergeTree(base, mine, base).mine) === show(mine));
      check("only saved", show(mergeTree(base, base, saved).mine) === show(saved));
      check("same", show(mergeTree(base, mine, mine).mine) === show(mine) && !mergeTree(base, mine, mine).conflicts.length);
      const merged = mergeTree(base, mine, saved);
      const again = mergeTree(merged.base, merged.mine, saved, merged.moves);
      check("again", show(again.mine) === show(merged.mine));
      check("again, conflicts", again.conflicts.length >= merged.conflicts.length); // never fewer, or a side is lost unseen
      const results = merged.conflicts.map((): Result => (random(2) ? "local" : "incoming"));
      const resolved = merged.resolve(results);
      check("resolved", !mergeTree(saved, resolved, saved).conflicts.length);
      const [mineKeys, savedKeys] = [keys(mine), keys(saved)];
      const own = new Map(flat(base).map((entry) => [entry.key, entry.title]));
      const titles = new Map(flat(merged.mine).map((entry) => [entry.key, entry.title]));
      for (const { key, title } of flat(mine)) {
        check("own name", title === own.get(key) || !titles.has(key) || titles.get(key) === title);
      }
      for (const [label, result] of [["merged", merged.mine], ["resolved", resolved]] as const) {
        const got = keys(result);
        check(`${label}, twice`, new Set(got).size === got.length);
        check(`${label}, lost`, mineKeys.every((key) => !savedKeys.includes(key) || got.includes(key)));
      }
    }
    expect([failures.length, ...failures.slice(0, 6)]).toEqual([0]);
  });
});
