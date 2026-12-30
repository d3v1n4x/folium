/** The table of contents and the user's bookmarks: one tree, the same for PDF and EPUB. */
export interface Entry {
  title: string;
  children: Entry[];
  /** Tells it from the others while the file is open; none yet when just added. */
  key?: string;
  /** PDF: the object it is stored as (none when new), where it leads and whether readers show its children. */
  id?: number | null;
  page?: number | null;
  top?: number;
  open?: boolean;
  /** EPUB: path in the book and fragment; `cfi` leads there until the file is saved. */
  href?: string | null;
  cfi?: string;
  /** EPUB: the id to give an element of a chapter on save; `steps` leads to it from the document element. */
  anchor?: { path: string; steps: number[]; id: string };
}

export interface Line { entry: Entry; depth: number; siblings: Entry[] }

/** Every entry in reading order. */
export function flatten(tree: Entry[], depth = 0): Line[] {
  return tree.flatMap((entry) => [{ entry, depth, siblings: tree }, ...flatten(entry.children, depth + 1)]);
}

const lineOf = (tree: Entry[], entry: Entry) => flatten(tree).find((line) => line.entry === entry);

/** Puts a new entry right after the section being read, at its level; first when nothing has been reached. */
export function insertAfter(tree: Entry[], current: Entry | null, entry: Entry) {
  const at = current && lineOf(tree, current);
  if (at) at.siblings.splice(at.siblings.indexOf(current) + 1, 0, entry);
  else tree.unshift(entry);
}

/** Takes an entry and its children out. */
export function remove(tree: Entry[], entry: Entry) {
  const at = lineOf(tree, entry);
  at?.siblings.splice(at.siblings.indexOf(entry), 1);
}

export type Drop = "before" | "after" | "into";

/** Moves an entry next to or under another; false when that is itself or one of its children. */
export function move(tree: Entry[], entry: Entry, target: Entry, where: Drop): boolean {
  if (entry === target || lineOf(entry.children, target)) return false;
  remove(tree, entry);
  if (where === "into") {
    target.children.push(entry);
    target.open = true;
    return true;
  }
  const at = lineOf(tree, target)!;
  at.siblings.splice(at.siblings.indexOf(target) + (where === "after" ? 1 : 0), 0, entry);
  return true;
}
