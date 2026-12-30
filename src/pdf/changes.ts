import type { Entry } from "../bookmarks";
import { keyed, mergedMarks, mergedOutline, type Password, savedKey, type Secret, type State } from "../changes";
import type { Rules } from "../merge";
import type { Quad } from "./text";

/** What is particular to a PDF in the unsaved changes of a tab: highlights and bookmarks go by their object number. */

export interface Mark { id: number; quads: Quad[]; note: string }
export interface Highlight { page: number; quads: Quad[]; note: string }

/** What the file holds now. */
export interface Incoming {
  pages: [number, number][];
  marks: (Mark & { page: number })[];
  outline: Entry[];
  /** It was only appended to, so an object number still means the same object. */
  sameObjects: boolean;
  password: Secret;
}

/** A change to one highlight as the document takes it; without a note it is deleted. */
export interface Edit { object: number | null; page: number; quads: Quad[]; note: string | null }

/** Points by which two highlights on the same words can differ, one having been written and read again. */
const NEAR = 0.5;
const near = (a: Highlight, b: Highlight) =>
  a.page === b.page && a.quads.length === b.quads.length &&
  a.quads.every((quad, i) => quad.every((v, k) => Math.abs(v - b.quads[i][k]) < NEAR));

export function rules(): Required<Rules<Highlight>> {
  const places: Highlight[] = [];
  return {
    same: (a, b) => a.note === b.note,
    place: (value) => {
      const i = places.findIndex((other) => near(other, value));
      return String(i < 0 ? places.push(value) - 1 : i);
    },
  };
}

/** In the order of the pages. */
export const inOrder = (a: Highlight, b: Highlight) => a.page - b.page || a.quads[0][1] - b.quads[0][1];

/** The file has this password and the tab does not change it. */
export const settled = (saved: Secret): Password => ({ saved, base: saved, mine: saved });

/** After the tab made the password another one; taken back, it is what the file has. */
export const protect = (password: Password, mine: Secret): Password =>
  mine === password.base || mine === password.saved ? settled(password.saved) : { ...password, mine };

/** After the file got this password. */
const mergedPassword = (password: Password, saved: Secret): Password =>
  password.mine === password.saved || password.mine === saved ? settled(saved) : { ...password, saved };

/** Set or removed differently here and in the file. */
export const passwordConflict = ({ saved, base, mine }: Password) => mine !== saved && base !== saved;

/** The state of a tab that goes on from what the file holds now, and the new keys of what had to be found again. */
export function merged(state: State<Highlight>, { marks: now, outline, sameObjects, password }: Incoming) {
  const saved = new Map(now.map(({ id, page, quads, note }) => [String(id), { page, quads, note }]));
  const { marks, keys } = mergedMarks(state, saved, sameObjects, rules());
  const next: State<Highlight> = {
    saved, marks, outline: state.outline && mergedOutline(state.outline, keyed(outline), sameObjects),
    password: state.password ? mergedPassword(state.password, password) : settled(password),
  };
  return { state: next, keys };
}

/** The changes as the document takes them, each with its key. */
export function edits({ saved, marks }: State<Highlight>): [string, Edit][] {
  return [...marks].flatMap(([key, change]): [string, Edit][] => {
    const at = savedKey(key, change);
    const { mine } = change;
    if (!saved.has(at) && !mine) return [];
    const { page, quads } = mine ?? saved.get(at)!;
    return [[key, { object: saved.has(at) ? Number(at) : null, page, quads, note: mine && mine.note }]];
  });
}
