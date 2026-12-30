/**
 * Merges the text of a tab with what the file holds now, line by line. A line is compared without its line break; those
 * are looked after in `document.ts`.
 */

/** Lines from the first number up to, not including, the second one. */
export type Lines = [from: number, to: number];

/** Lines that changed, in the old text and in the new one. */
interface Hunk { from: number; to: number; at: number; end: number }

/** A stretch of all three texts. Together the pieces cover them from start to end. */
export interface Piece {
  /** Who changed it: neither, or both alike; the tab; the file; or both, differently. */
  kind: "same" | "mine" | "saved" | "conflict";
  base: Lines;
  mine: Lines;
  saved: Lines;
}

/** A stretch with more lines added and removed than this, and none to cut it at, is taken as changed as a whole. */
const MANY = 2000;

/** The longest run of pairs that rises in both numbers; the first ones rise already. */
function rising(pairs: [number, number][]): [number, number][] {
  const ends: number[] = [];
  const before: number[] = [];
  pairs.forEach(([, at], i) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]][1] < at) low = middle + 1;
      else high = middle;
    }
    before[i] = low ? ends[low - 1] : -1;
    ends[low] = i;
  });
  const run: [number, number][] = [];
  for (let i = ends[ends.length - 1] ?? -1; i >= 0; i = before[i]) run.push(pairs[i]);
  return run.reverse();
}

/** Lines that each text has exactly once, paired. */
function onlyOnce(old: string[], now: string[], { from, to, at, end }: Hunk): [number, number][] {
  const places = (lines: string[], start: number, stop: number) => {
    const found = new Map<string, number>();
    for (let i = start; i < stop; i++) found.set(lines[i], found.has(lines[i]) ? -1 : i);
    return found;
  };
  const there = places(now, at, end);
  return [...places(old, from, to)].flatMap(([line, i]): [number, number][] => {
    const other = there.get(line) ?? -1;
    return i >= 0 && other >= 0 ? [[i, other]] : [];
  });
}

/** The fewest lines removed and added that make one stretch the other (Myers' algorithm), from the last to the first. */
function fewest(old: string[], now: string[], { from, to, at, end }: Hunk): Hunk[] {
  const [height, width] = [to - from, end - at];
  /** How far in the old text each diagonal gets, after each number of steps. */
  const reached: Int32Array[] = [];
  let far = new Int32Array(3);
  const down = (far: Int32Array, steps: number, k: number) =>
    k === -steps || (k !== steps && far[k - 1 + steps + 1] < far[k + 1 + steps + 1]);
  for (let steps = 0; steps <= MANY; steps++) {
    // One more on both sides than there are diagonals.
    const next = new Int32Array(2 * steps + 5);
    for (let k = -steps; k <= steps; k += 2) {
      let i = down(far, steps, k) ? far[k + 1 + steps + 1] : far[k - 1 + steps + 1] + 1;
      while (i < height && i - k < width && old[from + i] === now[at + i - k]) i++;
      next[k + steps + 2] = i;
      if (i < height || i - k < width) continue;
      const hunks: Hunk[] = [];
      let last: Hunk | undefined;
      for (let [step, x, y] = [steps, height, width]; step > 0; step--) {
        const before = reached[step - 1];
        const line = x - y;
        const added = down(before, step, line);
        const start = before[(added ? line + 1 : line - 1) + step + 1];
        const [i, j] = [start, start - (added ? line + 1 : line - 1)];
        const hunk = { from: from + i, to: from + i + (added ? 0 : 1), at: at + j, end: at + j + (added ? 1 : 0) };
        if (last && last.from === hunk.to && last.at === hunk.end) [last.from, last.at] = [hunk.from, hunk.at];
        else hunks.push((last = hunk));
        [x, y] = [i, j];
      }
      return hunks;
    }
    reached.push(next);
    far = next;
  }
  return [{ from, to, at, end }];
}

/** What changed from one text to another. Between two hunks there is always a line that did not. */
function hunksOf(old: string[], now: string[]): Hunk[] {
  const found: Hunk[] = [];
  // Cut at the lines that are there only once, a long file with many changes does not take long either.
  const compare = ({ from, to, at, end }: Hunk) => {
    while (from < to && at < end && old[from] === now[at]) from++, at++;
    while (from < to && at < end && old[to - 1] === now[end - 1]) to--, end--;
    if (from === to && at === end) return;
    const hunk = { from, to, at, end };
    if (from === to || at === end) return void found.push(hunk);
    const fixed = rising(onlyOnce(old, now, hunk));
    if (fixed.length) {
      for (const [i, j] of fixed) {
        compare({ from, to: i, at, end: j });
        [from, at] = [i + 1, j + 1];
      }
      compare({ from, to, at, end });
    } else found.push(...fewest(old, now, hunk).reverse());
  };
  compare({ from: 0, to: old.length, at: 0, end: now.length });

  // Lines added or removed next to equal ones could be any of them: the last ones, so that two tabs that did the same
  // come to the same.
  const hunks: Hunk[] = [];
  for (let hunk = found.pop(); hunk; hunk = found.pop()) {
    let { from, to, at, end } = hunk;
    const next: Hunk | undefined = hunks[hunks.length - 1];
    const limit = next?.from ?? old.length;
    if (from === to) while (to < limit && now[at] === now[end]) from++, to++, at++, end++;
    else if (at === end) while (to < limit && old[from] === old[to]) from++, to++, at++, end++;
    if (next && to === next.from) hunks[hunks.length - 1] = { ...next, from, at };
    else hunks.push({ from, to, at, end });
  }
  return hunks.reverse();
}

const equal = (a: string[], [from, to]: Lines, b: string[], [at, end]: Lines) => {
  if (to - from !== end - at) return false;
  for (let i = from; i < to; i++) if (a[i] !== b[at + i - from]) return false;
  return true;
};

/** Finds what the tab and the file each changed since `base`. Changes with no untouched line between them belong together. */
export function mergeLines(base: string[], mine: string[], saved: string[]): Piece[] {
  const sides = [hunksOf(base, mine), hunksOf(base, saved)];
  const next = [0, 0];
  /** How far the pieces so far go in the three texts. */
  let done = [0, 0, 0];
  const pieces: Piece[] = [];
  const put = (kind: Piece["kind"], lengths: number[]) => {
    const [from, at, start] = done;
    done = done.map((place, i) => place + lengths[i]);
    if (lengths.some((length) => length > 0)) {
      pieces.push({ kind, base: [from, done[0]], mine: [at, done[1]], saved: [start, done[2]] });
    }
  };
  for (;;) {
    const start = Math.min(...sides.map((hunks, side) => hunks[next[side]]?.from ?? base.length));
    const same = start - done[0];
    put("same", [same, same, same]);
    let end = start;
    const grown = [0, 0];
    const changed = [false, false];
    for (let side = 0; side < 2;) {
      const hunk = sides[side][next[side]];
      if (!hunk || hunk.from > end) {
        side++;
        continue;
      }
      next[side]++;
      changed[side] = true;
      grown[side] += hunk.end - hunk.at - (hunk.to - hunk.from);
      // Reaching further, it can touch another one of the other side.
      if (hunk.to > end) [end, side] = [hunk.to, 0];
    }
    if (!changed[0] && !changed[1]) return pieces;
    const size = end - start;
    put(changed[0] ? (changed[1] ? "conflict" : "mine") : "saved", [size, size + grown[0], size + grown[1]]);
    const last = pieces[pieces.length - 1];
    if (last.kind === "conflict" && equal(mine, last.mine, saved, last.saved)) last.kind = "same";
  }
}

/** The lines of a conflict that differ, without the equal ones around them. */
export function differing(mine: string[], saved: string[], piece: Piece): { mine: Lines; saved: Lines } {
  let [from, to] = piece.mine;
  let [at, end] = piece.saved;
  while (from < to && at < end && mine[from] === saved[at]) from++, at++;
  while (from < to && at < end && mine[to - 1] === saved[end - 1]) to--, end--;
  return { mine: [from, to], saved: [at, end] };
}

/** What the tab goes on from: the saved text, but in conflicts still the old one, so that they are found again. */
export const nextBase = (pieces: Piece[], base: string[], saved: string[]): string[] =>
  pieces.flatMap((piece) => (piece.kind === "conflict" ? base.slice(...piece.base) : saved.slice(...piece.saved)));
