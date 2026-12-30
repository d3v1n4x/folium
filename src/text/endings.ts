import { invertedEffects } from "@codemirror/commands";
import { type Extension, type Range, RangeSet, RangeSetBuilder, RangeValue, StateEffect, StateField, type Text } from "@codemirror/state";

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

const restored = StateEffect.define<Kept>({
  map: ([at, kind], changes) => {
    const to = changes.mapPos(at, 1);
    return changes.mapPos(at + 1, -1) > to ? [to, kind] : undefined;
  },
});

/** The unusual line breaks of the text being edited. */
export const otherEndings = StateField.define<RangeSet<Break>>({
  create: () => RangeSet.empty,
  update(value, { changes, effects }) {
    const next = value.map(changes);
    const add = effects.flatMap((effect) => (effect.is(restored) ? [range(effect.value)] : []));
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
interface Steps { done: { effects: StateEffect<unknown>[] }[]; undone: { effects: StateEffect<unknown>[] }[] }

export const packSteps = ({ done, undone }: Steps): Kept[][] =>
  [...done, ...undone].map(({ effects }) => effects.flatMap((effect) => (effect.is(restored) ? [effect.value] : [])));

/** Puts what `packSteps` gave back into a history just made from its JSON. */
export const unpackSteps = ({ done, undone }: Steps, kept: Kept[][]) =>
  [...done, ...undone].forEach(({ effects }, i) => effects.push(...kept[i].map((value) => restored.of(value))));
