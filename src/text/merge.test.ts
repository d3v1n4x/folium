import { describe, expect, it } from "vitest";
import { differing, mergeLines, nextBase, type Piece } from "./merge";

const linesOf = (text: string) => (text ? text.split(" ") : []);
/** The text after a merge, with the tab's side of each conflict or the results given. */
const merged = (pieces: Piece[], mine: string[], saved: string[], results?: string[][]) => {
  let i = 0;
  return pieces.flatMap((piece) => {
    if (piece.kind === "saved") return saved.slice(...piece.saved);
    if (piece.kind !== "conflict" || !results) return mine.slice(...piece.mine);
    const parts = differing(mine, saved, piece);
    return [...mine.slice(piece.mine[0], parts.mine[0]), ...results[i++], ...mine.slice(parts.mine[1], piece.mine[1])];
  });
};
const sidesOf = (pieces: Piece[], mine: string[], saved: string[]) =>
  pieces.filter(({ kind }) => kind === "conflict").map((piece) => {
    const parts = differing(mine, saved, piece);
    return [mine.slice(...parts.mine), saved.slice(...parts.saved)];
  });

/** What must hold for any three texts: nothing either side did is lost, or taken for the other's. */
function check(base: string[], mine: string[], saved: string[]) {
  const pieces = mergeLines(base, mine, saved);
  let end = [0, 0, 0];
  for (const piece of pieces) {
    expect([piece.base[0], piece.mine[0], piece.saved[0]]).toEqual(end);
    end = [piece.base[1], piece.mine[1], piece.saved[1]];
    const [old, ours, theirs] = [base.slice(...piece.base), mine.slice(...piece.mine), saved.slice(...piece.saved)];
    if (piece.kind === "same") expect(ours).toEqual(theirs);
    else expect(ours).not.toEqual(theirs);
    if (piece.kind === "mine") expect(theirs).toEqual(old);
    if (piece.kind === "saved") expect(ours).toEqual(old);
  }
  expect(end).toEqual([base.length, mine.length, saved.length]);
  return pieces;
}

const merge = (...texts: [base: string, mine: string, saved: string]) => {
  const [base, mine, saved] = texts.map(linesOf);
  const pieces = check(base, mine, saved);
  return [merged(pieces, mine, saved).join(" "), sidesOf(pieces, mine, saved).map((side) => side.map((lines) => lines.join(" ")))];
};

describe("lines", () => {
  it.each<[string, string, string, string, string]>([
    ["a b c", "a b c", "A b C n", "A b C n", "everything, by a tab without changes"],
    ["a b c", "A b c", "a b c", "A b c", "nothing, from an unchanged file"],
    ["a b c", "A b c", "a b C", "A b C", "distant lines"],
    ["a b c", "a B c", "a B c", "a B c", "the same change"],
    ["a b c d e", "A b c D e", "a b c D e", "A b c D e", "the same change besides another"],
    ["a b c", "a c", "a c", "a c", "the same deletion"],
    ["a b", "a n b", "a n b", "a n b", "the same insertion"],
    ["a a", "a a a", "a a a", "a a a", "the same insertion among equal lines"],
    ["a b c d", "n a b c d", "a b c d m", "n a b c d m", "insertions at both ends"],
    ["a b c", "b c", "a b", "b", "deletions at both ends"],
    ["a b c", "A b c", "a b", "A b", "a change and a deletion at the ends"],
    ["a b c", "a b c n", "A b c", "A b c n", "a line added at the end"],
    ["a b c", "n b c", "a b c m", "n b c m", "the first line changed and one added at the end"],
    ["a - b -", "a - b - c -", "a - B -", "a - B - c -", "a paragraph added after a changed one"],
    ["", "", "a b", "a b", "a text put into an empty one"],
    ["a b c d e", "a x y b c d e", "a b c e", "a x y b c e", "an insertion and a distant deletion"],
    ["constructor __proto__ toString", "constructor __proto__ x", "y __proto__ toString", "y __proto__ x", "names of JavaScript"],
  ])("merges %j, %j and %j into %j", (base, mine, saved, result) => {
    expect(merge(base, mine, saved)).toEqual([result, []]);
  });

  it.each([
    ["a b c", "a B c", "a X c", [["B", "X"]], "one line changed differently"],
    ["a b c d", "a B c d", "a b C d", [["B c", "b C"]], "adjacent lines"],
    ["a b c", "a n b c", "a m b c", [["n", "m"]], "insertions at one place"],
    ["a b c", "a b c n", "a b c m", [["n", "m"]], "lines added at the end"],
    ["a b c", "n a b c", "m a b c", [["n", "m"]], "lines added at the start"],
    ["a b c", "a c", "a B c", [["", "B"]], "a deleted line that the other changed"],
    ["a b c d", "a c d", "a b d", [["c", "b"]], "adjacent deletions"],
    ["a b c", "a n b c", "A b c", [["a n", "A"]], "an insertion next to a changed line"],
    ["a b c", "x", "a b C", [["x", "a b C"]], "a text replaced as a whole"],
    ["a b c", "", "a B c", [["", "a B c"]], "a text deleted as a whole"],
    ["", "n", "m", [["n", "m"]], "the first lines"],
    ["a b c d", "a X Y d", "a X Z d", [["Y", "Z"]], "a block that is partly the same"],
    ["a b c d e", "A b c d E", "X b c d Y", [["A", "X"], ["E", "Y"]], "both ends"],
  ])("finds what conflicts in %j, %j and %j", (base, mine, saved, conflicts) => {
    expect(merge(base, mine, saved)).toEqual([mine, conflicts]);
    expect(merge(base, saved, mine)).toEqual([saved, conflicts.map(([local, incoming]) => [incoming, local])]);
  });

  it("puts the results in place of what differs only", () => {
    const [base, mine, saved] = ["a b c d e", "A X Y d e", "a X Z d E"].map(linesOf);
    const pieces = check(base, mine, saved);
    expect(sidesOf(pieces, mine, saved)).toEqual([[["A", "X", "Y"], ["a", "X", "Z"]]]);
    expect(merged(pieces, mine, saved, [["1", "2"]])).toEqual(["1", "2", "d", "E"]);
  });

  it("follows later saves: another incoming side, then none", () => {
    const [base, mine] = ["a b c d e", "a B c d e"].map(linesOf);
    const again = (from: string[], saved: string) => {
      const pieces = check(from, mine, linesOf(saved));
      return { base: nextBase(pieces, from, linesOf(saved)), sides: sidesOf(pieces, mine, linesOf(saved)) };
    };
    const first = again(base, "a X c d e");
    expect([first.base, first.sides]).toEqual([base, [[["B"], ["X"]]]]);
    expect(again(first.base, "a X c d e")).toEqual(first);
    expect(again(first.base, "a Z c d e").sides).toEqual([[["B"], ["Z"]]]);
    expect(again(first.base, "a b c d e").sides).toEqual([]);
    expect(again(first.base, "a B c d e").sides).toEqual([]);
  });
});

/** A generator that gives the same numbers in each run. */
function randomFrom(seed: number) {
  return (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * below);
  };
}

describe("generated texts", () => {
  it("merges changes of different lines as if one had made them all", () => {
    const random = randomFrom(1);
    for (let round = 0; round < 3000; round++) {
      const base = Array.from({ length: random(12) }, (_, i) => `${i}`);
      /** For each line, and the end: what comes before it, what it becomes, and where that is a change. */
      const edits = [0, 1].map((side) => Array.from({ length: base.length + 1 }, (_, i) => {
        const act = random(8);
        const before = act === 0 ? [`new${i}/${side}`] : [];
        const line = base.slice(i, i + 1).flatMap((line) => (act === 1 ? [] : act === 2 ? [`${i}/${side}`] : [line]));
        const changed = act === 0 || (act < 3 && i < base.length);
        return { before, line, changed, start: i, end: act === 0 ? i : i + 1 };
      }));
      const textOf = (side: number) => edits[side].flatMap(({ before, line }) => [...before, ...line]);
      const touched = (side: number) => edits[side].filter(({ changed }) => changed);
      const apart = touched(0).every((a) => touched(1).every((b) => a.end < b.start || b.end < a.start));
      const [mine, saved] = [textOf(0), textOf(1)];
      const pieces = check(base, mine, saved);
      const conflicts = sidesOf(pieces, mine, saved);
      if (apart) {
        const both = edits[0].flatMap((mine, i) => {
          const saved = edits[1][i];
          return [...mine.before, ...saved.before, ...(mine.changed ? mine : saved).line];
        });
        expect([merged(pieces, mine, saved), conflicts]).toEqual([both, []]);
      } else if (!touched(0).some((a) => touched(1).some((b) => JSON.stringify(a) === JSON.stringify(b)))) {
        expect(conflicts.length).toBeGreaterThan(0); // no deletion made by both
      }
    }
  });

  it("loses nothing among many equal lines, through several saves", () => {
    const random = randomFrom(2);
    const line = () => "ab-"[random(3)];
    const edited = (text: string[]) => {
      const next = [...text];
      for (let i = random(4); i > 0; i--) next.splice(random(next.length + 1), random(3), ...Array.from({ length: random(3) }, line));
      return next;
    };
    for (let round = 0; round < 5000; round++) {
      const start = Array.from({ length: random(15) }, line);
      let [base, mine, saved] = [start, edited(start), start];
      for (let save = 0; save < 3; save++) {
        saved = edited(saved);
        const pieces = check(base, mine, saved);
        // The other way round it is the same.
        expect(check(base, saved, mine).map(({ kind }) => kind)).toEqual(
          pieces.map(({ kind }) => (kind === "mine" ? "saved" : kind === "saved" ? "mine" : kind)));
        // Taking the file's side everywhere where it changed something leaves only the tab's other changes.
        const conflicts = sidesOf(pieces, mine, saved);
        const taken = merged(pieces, mine, saved, conflicts.map(([, incoming]) => incoming));
        const only = pieces.flatMap((piece) => (piece.kind === "mine" ? mine.slice(...piece.mine) : saved.slice(...piece.saved)));
        expect(taken).toEqual(only);
        [base, mine] = [nextBase(pieces, base, saved), edited(merged(pieces, mine, saved))];
        if (!conflicts.length) expect(base).toEqual(saved);
      }
    }
  });

  it("finds a change that both made once, whatever else one of them did far away", () => {
    const random = randomFrom(3);
    for (let round = 0; round < 3000; round++) {
      const line = () => "ab-"[random(3)];
      const near = Array.from({ length: 8 }, line);
      const base = [...near, "x", "y", "z", ...Array.from({ length: 4 }, line)];
      const saved = [...near];
      saved.splice(random(9), random(3), ...Array.from({ length: random(3) }, line));
      saved.push(...base.slice(8));
      const mine = [...saved, "end"];
      const pieces = check(base, mine, saved);
      expect([merged(pieces, mine, saved), sidesOf(pieces, mine, saved)]).toEqual([mine, []]);
    }
  });

  it("is quick in a long file, also with few different lines", () => {
    for (const text of [(i: number) => `line ${i}`, (i: number) => (i % 7 ? "}" : `"${i % 100}"`), () => ""]) {
      const base = Array.from({ length: 200_000 }, (_, i) => text(i));
      const at = (places: number[], word: string) => base.map((line, i) => (places.includes(i) ? word : line));
      const [mine, saved] = [at([5, 100_000], "mine"), at([50, 199_990], "saved")];
      const start = performance.now();
      const pieces = check(base, mine, saved);
      expect(performance.now() - start).toBeLessThan(5000);
      expect(sidesOf(pieces, mine, saved)).toEqual([]);
    }
  }, 60_000);
});
