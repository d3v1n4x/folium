import { invertedEffects } from "@codemirror/commands";
import {
  type ChangeSet, type Extension, type Range, RangeSet, RangeSetBuilder, RangeValue, StateEffect, StateField, type Text,
} from "@codemirror/state";

/**
 * The editor knows one kind of line break. A file that mixes them keeps here which of its breaks are not of the usual
 * kind, so that lines nobody touched are written as they were.
 */

const KINDS = ["\n", "\r\n", "\r"] as const;
export type Ending = (typeof KINDS)[number];

/** Lies over the one character that a line break is in the editor. */
class Break extends RangeValue {
  // Goes with that character, and never covers what is typed next to it.
  readonly startSide = 1;
  readonly endSide = -1;

  constructor(readonly ending: Ending) {
    super();
  }

  eq(other: Break) {
    return other.ending === this.ending;
  }
}

type Kept = [at: number, kind: number];
const range = ([at, kind]: Kept): Range<Break> => new Break(KINDS[kind]).range(at, at + 1);

/** What a file has: the usual line break, which new lines get too, and the others. */
export interface Endings { usual: Ending; others: RangeSet<Break> }

/** The kind that most lines end with; that of Windows for a single line. */
function mostly(text: string): Ending {
  const count: Record<Ending, number> = { "\r\n": 0, "\n": 0, "\r": 0 };
  for (const [found] of text.matchAll(/\r\n?|\n/g)) count[found as Ending]++;
  return (Object.keys(count) as Ending[]).reduce((most, kind) => (count[kind] > count[most] ? kind : most));
}

export function readEndings(text: string, usual = mostly(text)): Endings {
  const others = new RangeSetBuilder<Break>();
  let extra = 0;
  for (const { 0: found, index } of text.matchAll(/\r\n?|\n/g)) {
    if (found !== usual) others.add(index - extra, index - extra + 1, new Break(found as Ending));
    extra += found.length - 1;
  }
  return { usual, others: others.finish() };
}

/** The text as the file has it. */
export function withEndings(doc: Text, { usual, others }: Endings): string {
  let text = "";
  let from = 0;
  for (const at = others.iter(); at.value; at.next()) {
    text += doc.sliceString(from, at.from, usual) + at.value.ending;
    from = at.to;
  }
  return text + doc.sliceString(from, doc.length, usual);
}

/** The unusual line breaks by the line they end, counted from 0. */
export function endingsOf(doc: Text, others: RangeSet<Break>): Map<number, Ending> {
  const found = new Map<number, Ending>();
  for (const at = others.iter(); at.value; at.next()) found.set(doc.lineAt(at.from).number - 1, at.value.ending);
  return found;
}

export const fromEndings = (doc: Text, usual: Ending, endings: Map<number, Ending>): RangeSet<Break> =>
  RangeSet.of([...endings].filter(([, ending]) => ending !== usual).map(([line, ending]) => {
    const { to } = doc.line(line + 1);
    return new Break(ending).range(to, to + 1);
  }), true);

/** Sets the unusual line breaks of the changed text. */
export const setEndings = StateEffect.define<RangeSet<Break>>();

/** The places in the new text of the line breaks that a change puts in. */
function breaksOf(changes: ChangeSet): number[] {
  const breaks: number[] = [];
  changes.iterChanges((_from, _to, start, _end, inserted) => {
    let at = start;
    for (const line of inserted.iterLines()) breaks.push((at += line.length + 1) - 1);
    breaks.pop(); // the last line ends without one
  });
  return breaks;
}

/** A line break that undoing brings back. Below zero it is the first, second, ... that the step puts in, see `countSteps`. */
const restored = StateEffect.define<Kept>({
  map: ([at, kind], changes) => {
    if (at < 0) return [at, kind];
    const to = changes.mapPos(at, 1);
    return changes.mapPos(at + 1, -1) > to ? [to, kind] : undefined;
  },
});

/** The unusual line breaks of the text being edited. */
export const otherEndings = StateField.define<RangeSet<Break>>({
  create: () => RangeSet.empty,
  update(value, { changes, effects, newDoc }) {
    for (const effect of effects) if (effect.is(setEndings)) return effect.value;
    let next = value.map(changes);
    if (next.size && !changes.empty) {
      // One that text was put in place of would hide that text.
      let [from, to] = [newDoc.length, 0];
      changes.iterChangedRanges((_from, _to, start, end) => ([from, to] = [Math.min(from, start), Math.max(to, end)]));
      const filter = (at: number, end: number) => end === at + 1 && newDoc.sliceString(at, end) === "\n";
      next = next.update({ filter, filterFrom: from, filterTo: to });
    }
    const add = effects.flatMap((effect) => {
      if (!effect.is(restored)) return [];
      const [place, kind] = effect.value;
      const at = place < 0 ? breaksOf(changes)[-1 - place] : place;
      return newDoc.sliceString(at, at + 1) === "\n" ? [range([at, kind])] : [];
    });
    return add.length ? next.update({ add, sort: true }) : next;
  },
  toJSON(value) {
    const kept: Kept[] = [];
    for (const at = value.iter(); at.value; at.next()) kept.push([at.from, KINDS.indexOf(at.value.ending)]);
    return kept;
  },
  fromJSON: (kept: Kept[]) => RangeSet.of(kept.map(range)),
});

/** Undoing the removal of a line break brings its kind back too. */
export const keepEndings: Extension = [
  otherEndings,
  invertedEffects.of(({ startState, changes }) => {
    const gone: StateEffect<Kept>[] = [];
    const others = startState.field(otherEndings);
    if (others.size) {
      changes.iterChangedRanges((from, to) => others.between(from, to, (at, end, { ending }) => {
        if (at >= from && end <= to) gone.push(restored.of([at, KINDS.indexOf(ending)]));
      }));
    }
    return gone;
  }),
];

/** The steps of the undo history, which leaves their effects out of its JSON. */
interface Step { changes?: ChangeSet; effects: StateEffect<unknown>[] }
interface Steps { done: Step[]; undone: Step[] }

/**
 * To be called before a change that is no step itself: the history would move the places of the line breaks as if they
 * were in the text before the step is undone. Counting them needs no place.
 */
export function countSteps({ done, undone }: Steps) {
  for (const step of [...done, ...undone]) {
    if (!step.changes || !step.effects.some((effect) => effect.is(restored) && effect.value[0] >= 0)) continue;
    const order = new Map(breaksOf(step.changes).map((at, i) => [at, -1 - i]));
    step.effects = step.effects.flatMap((effect): StateEffect<unknown>[] => {
      if (!effect.is(restored) || effect.value[0] < 0) return [effect];
      const place = order.get(effect.value[0]);
      return place === undefined ? [] : [restored.of([place, effect.value[1]])];
    });
  }
}

export const packSteps = ({ done, undone }: Steps): Kept[][] =>
  [...done, ...undone].map(({ effects }) => effects.flatMap((effect) => (effect.is(restored) ? [effect.value] : [])));

/** Puts what `packSteps` gave back into a history just made from its JSON. */
export const unpackSteps = ({ done, undone }: Steps, kept: Kept[][]) =>
  [...done, ...undone].forEach(({ effects }, i) => effects.push(...kept[i].map((value) => restored.of(value))));
