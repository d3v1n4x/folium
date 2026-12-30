import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Entry, flatten, insertAfter, move, remove } from "../bookmarks";
import type { Result } from "../merge";
import type { Edit, Mark } from "./changes";
import { LOCKED, PdfDocument } from "./document";
import type { Quad } from "./text";

/** A stand-in for the Rust side: files of numbered objects, and a document for each tab. */
interface Item { id?: number | null; title: string; page?: number | null; top?: number; children: Item[] }
interface File { next: number; pages: number; marks: Map<number, { page: number; quads: Quad[]; note: string }>; outline: Item[]; password: number | null }
let disk: File;
/** The files saved under another name. */
let copies: Record<string, File>;
let docs: Map<number, { live: File; file: File; next?: File }>;
/** The passwords given since the app started; a file and a document have their place here. */
let passwords: string[];
/** What the next save does instead of writing. */
let refusal: string | null;
/** Holds a save back until it is called. */
let hold: Promise<void> | null;

const copy = (file: File) => structuredClone(file);
const find = (file: File, id: number, page: number) => {
  const mark = file.marks.get(id);
  if (!mark || mark.page !== page) throw new Error("Highlight not found");
  return mark;
};
const add = (file: File, page: number, quads: Quad[], note: string) => {
  file.marks.set(file.next, { page, quads, note });
  return file.next++;
};
const incoming = (file: File, pages: number[], sameObjects: boolean) => ({
  pages: Array.from({ length: file.pages }, () => [100, 100]),
  marks: [...file.marks].filter(([, mark]) => pages.includes(mark.page)).map(([id, mark]) => ({ id, ...mark })),
  outline: file.outline,
  sameObjects,
  password: file.password,
});
const stampOf = (file: File) => file.next;

const backend: Record<string, (args: any) => unknown> = {
  open_pdf: ({ password }) => {
    if (disk.password !== null && password !== passwords[disk.password]) throw LOCKED;
    const id = docs.size + 1;
    docs.set(id, { live: copy(disk), file: copy(disk) });
    return { id, pages: Array.from({ length: disk.pages }, () => [100, 100]), password: disk.password };
  },
  new_password: ({ password }) => {
    if (password.length > 5) throw "Too long";
    return passwords.includes(password) ? passwords.indexOf(password) : passwords.push(password) - 1;
  },
  password_text: ({ number }) => passwords[number],
  page_marks: ({ id, page }) =>
    [...docs.get(id)!.live.marks].filter(([, mark]) => mark.page === page).map(([id, { quads, note }]) => ({ id, quads, note })),
  add_highlight: ({ id, page, quads, note }) => add(docs.get(id)!.live, page, quads, note),
  set_note: ({ id, page, mark, note }) => void (find(docs.get(id)!.live, mark, page).note = note),
  delete_highlight: ({ id, page, mark }) => (find(docs.get(id)!.live, mark, page), void docs.get(id)!.live.marks.delete(mark)),
  passage_text: ({ page, quads }) => `words ${page}/${quads[0][0]}`,
  pdf_outline: ({ id }) => docs.get(id)!.live.outline,
  pdf_stamp: ({ id }) => stampOf(docs.get(id)!.file),
  save_pdf: async ({ id, to, outline, password }) => {
    const doc = docs.get(id)!;
    const number = (items: Item[]): Item[] =>
      items.map(({ id, title, page, top, children }) => ({ id: id ?? doc.live.next++, title, page, top, children: number(children) }));
    if (outline) doc.live.outline = number(outline);
    if (hold) await hold;
    if (refusal) throw refusal;
    const written = { ...copy(doc.live), password };
    if (to) copies[to] = written;
    else disk = written;
    doc.file = copy(written);
  },
  follow_pdf: ({ id, from, pages }) => {
    const doc = docs.get(id)!;
    const { file } = docs.get(from)!;
    const held = ({ marks, outline, password }: File) => JSON.stringify([...marks, outline, password]);
    if (held(file) === held(doc.file)) return null;
    doc.next = copy(file);
    return incoming(file, pages, true);
  },
  wake_pdf: ({ id, since, pages }) => incoming(docs.get(id)!.file, pages, since <= stampOf(docs.get(id)!.file)),
  rebase_pdf: ({ id, edits }) => {
    const doc = docs.get(id)!;
    const file = doc.next ?? doc.file;
    const live = copy(file);
    const objects = (edits as Edit[]).map(({ object, page, quads, note }) => {
      if (object === null) return page < live.pages ? add(live, page, quads, note!) : (() => { throw new Error("no page"); })();
      const mark = find(live, object, page);
      if (note === null) live.marks.delete(object);
      else mark.note = note;
      return note === null ? null : object;
    });
    docs.set(id, { live, file });
    return objects;
  },
  close_pdf: () => {},
};
vi.mock("@tauri-apps/api/core", () => ({
  // As over the real bridge: later, and with copies.
  invoke: async (command: string, args: unknown) => {
    const sent = JSON.parse(JSON.stringify(args));
    await Promise.resolve();
    return structuredClone(await backend[command](sent));
  },
}));

const at = (x: number): Quad[] => [[x, 0, x + 10, 0, x, 10]];
beforeEach(() => {
  docs = new Map();
  refusal = hold = null;
  passwords = [];
  copies = {};
  disk = {
    password: null,
    next: 20,
    pages: 3,
    marks: new Map([[1, { page: 0, quads: at(0), note: "a" }], [2, { page: 0, quads: at(20), note: "b" }], [3, { page: 1, quads: at(0), note: "c" }]]),
    outline: [
      { id: 10, title: "One", page: 0, children: [{ id: 11, title: "Sub", page: 1, children: [] }] },
      { id: 12, title: "Two", page: 2, children: [] },
    ],
  };
});

const open = async (draft?: string) => {
  const doc = await PdfDocument.open("a.pdf");
  if (draft !== undefined) await doc.wake(draft);
  return doc;
};
const seen = async (doc: PdfDocument, page = 0) =>
  (await doc.marks(page)).map(({ quads, note }) => `${quads[0][0]}:${note}`).sort();
const saved = (page = 0) =>
  [...disk.marks.values()].filter((mark) => mark.page === page).map(({ quads, note }) => `${quads[0][0]}:${note}`).sort();
const markAt = async (doc: PdfDocument, x: number, page = 0) =>
  (await doc.marks(page)).find(({ quads }) => Math.abs(quads[0][0] - x) < 1) as Mark;
const target = async (doc: PdfDocument, x: number, page = 0) => doc.target(page, (await markAt(doc, x, page)).id);
const note = async (doc: PdfDocument, x: number, text: string, page = 0) => doc.setNote(await target(doc, x, page), at(x), text);
const names = (tree: Item[] | Entry[]): string =>
  tree.map(({ title, children }) => title + (children.length ? `(${names(children)})` : "")).join(" ");
const bookmarks = async (doc: PdfDocument) => names(await doc.outline());
const change = async (doc: PdfDocument, job: (tree: Entry[], entry: (title: string) => Entry) => void) => {
  const tree = await doc.outline();
  job(tree, (title) => flatten(tree).find((line) => line.entry.title === title)!.entry);
  await doc.setOutline(tree);
};
/** Saves as the app does, with these results for the conflicts, and returns what was shown. */
const save = async (doc: PdfDocument, others: PdfDocument[] = [], ...results: Result[]) => {
  const conflicts = await doc.conflicts();
  expect(conflicts.length).toBe(results.length);
  if (conflicts.length) await doc.resolve(results);
  await doc.save(false);
  for (const other of others) await other.follow(doc);
  return conflicts.map(({ local, incoming, caption }) => [local, incoming, ...(caption ? [caption] : [])]);
};

describe("one tab", () => {
  it("is unsaved from the moment of a change until it is written or taken back", async () => {
    const doc = await open();
    const adding = doc.add(0, at(40), "n");
    expect(doc.dirty).toBe(true);
    await adding;
    expect(saved()).toEqual(["0:a", "20:b"]);
    await doc.remove(await target(doc, 40));
    expect(doc.dirty).toBe(false);
    await note(doc, 0, "x");
    await note(doc, 0, "a");
    expect(doc.dirty).toBe(false);
    await change(doc, (_, entry) => (entry("Two").title = "Zwei"));
    expect(doc.dirty).toBe(true);
    await change(doc, (_, entry) => (entry("Zwei").title = "Two"));
    expect(doc.dirty).toBe(false);
  });

  it("writes highlights and bookmarks, new ones changed again after a save", async () => {
    const doc = await open();
    await doc.add(0, at(40), "n");
    await change(doc, (tree, entry) => insertAfter(tree, entry("One"), { title: "New", page: 1, children: [] }));
    await save(doc);
    expect(doc.dirty).toBe(false);
    expect([saved(), names(disk.outline)]).toEqual([["0:a", "20:b", "40:n"], "One(Sub) New Two"]);
    await note(doc, 40, "m");
    await change(doc, (tree, entry) => remove(tree, entry("New")));
    await save(doc);
    expect([saved(), names(disk.outline)]).toEqual([["0:a", "20:b", "40:m"], "One(Sub) Two"]);
  });

  it("keeps the changes of a refused save, and writes them once", async () => {
    const doc = await open();
    await doc.add(0, at(40), "n");
    await doc.remove(await target(doc, 0));
    await change(doc, (tree) => tree.push({ title: "New", page: 1, children: [] }));
    const kept = doc.target(0, (await markAt(doc, 40)).id);
    refusal = "locked";
    for (let i = 0; i < 2; i++) await expect(doc.save(false)).rejects.toBe("locked");
    expect([doc.dirty, await seen(doc), await bookmarks(doc)]).toEqual([true, ["20:b", "40:n"], "One(Sub) Two New"]);
    refusal = null;
    await doc.setNote(kept, at(40), "m");
    await save(doc);
    expect([saved(), names(disk.outline)]).toEqual([["20:b", "40:m"], "One(Sub) Two New"]);
  });

  it("keeps edits made during a save, on top of what was written", async () => {
    const doc = await open();
    await doc.add(0, at(40), "n");
    await change(doc, (tree) => tree.push({ title: "New", page: 1, children: [] }));
    const tree = await doc.outline();
    const added = await target(doc, 40);
    let go = () => {};
    hold = new Promise((resolve) => (go = resolve));
    const saving = doc.save(false);
    const edits = [doc.setNote(added, at(40), "late"), doc.add(0, at(60), "later")];
    flatten(tree).find(({ entry }) => entry.title === "New")!.entry.title = "Newer";
    edits.push(doc.setOutline(tree));
    go();
    hold = null;
    await saving;
    expect(doc.dirty).toBe(true);
    await Promise.all(edits);
    expect([saved(), names(disk.outline)]).toEqual([["0:a", "20:b", "40:n"], "One(Sub) Two New"]);
    await save(doc);
    expect([saved(), names(disk.outline)]).toEqual([["0:a", "20:b", "40:late", "60:later"], "One(Sub) Two Newer"]);
    expect(doc.dirty).toBe(false);
  });
});

describe("several tabs", () => {
  it("see nothing of each other before a save, then what does not conflict", async () => {
    const [a, b, c] = [await open(), await open(), await open()];
    await a.add(0, at(40), "from a");
    await note(a, 0, "a!");
    await change(a, (tree, entry) => remove(tree, entry("Two")));
    await b.add(0, at(60), "from b"); // the same object number as the one of a
    await b.remove(await target(b, 20));
    await change(b, (_, entry) => (entry("Sub").title = "Unter"));
    expect(await seen(b)).toEqual(["0:a", "60:from b"]);
    await save(a, [b, c]);
    expect(await seen(b)).toEqual(["0:a!", "40:from a", "60:from b"]);
    expect(await bookmarks(b)).toBe("One(Unter)");
    expect([a.dirty, b.dirty, c.dirty]).toEqual([false, true, false]);
    expect([await seen(c), await bookmarks(c)]).toEqual([["0:a!", "20:b", "40:from a"], "One(Sub)"]);
    await save(b, [a, c]);
    for (const doc of [a, b, c]) {
      expect([await seen(doc), await bookmarks(doc)]).toEqual([["0:a!", "40:from a", "60:from b"], "One(Unter)"]);
      expect(doc.dirty).toBe(false);
    }
    expect(saved()).toEqual(["0:a!", "40:from a", "60:from b"]);
  });

  it("have no conflict after the same changes", async () => {
    const [a, b] = [await open(), await open()];
    for (const doc of [a, b]) {
      await doc.add(0, at(40), "n");
      await note(doc, 0, "x");
      await doc.remove(await target(doc, 20));
      await change(doc, (tree) => tree.push({ title: "Page 2", page: 1, children: [] }));
    }
    await save(a, [b]);
    expect([b.dirty, await seen(b), await bookmarks(b)]).toEqual([false, ["0:x", "40:n"], "One(Sub) Two Page 2"]);
  });

  it("settle what conflicts when they save, whatever side is taken", async () => {
    const start = async () => {
      const [a, b] = [await open(), await open()];
      await note(a, 0, "A");
      await a.remove(await target(a, 20));
      await a.add(1, at(40), "new A");
      await a.remove(await target(a, 0, 1));
      await change(a, (_, entry) => (entry("Two").title = "Two A"));
      await note(b, 0, "B");
      await note(b, 20, "B2");
      await b.add(1, at(40.1), "new B");
      await note(b, 0, "", 1);
      await change(b, (_, entry) => (entry("Two").title = "Two B"));
      await save(a, [b]);
      return [a, b];
    };
    const original = copy(disk);
    let [a, b] = await start();
    expect([await seen(b), await seen(b, 1)]).toEqual([["0:B", "20:B2"], ["0:", "40:new B"]]);
    const shown = await save(b, [a], "local", "local", "local", "local", "local");
    expect(shown.sort()).toEqual([
      ["", null, "words 1/0"], ["B", "A"], ["B2", null, "words 0/20"], ["Two B", "Two A"], ["new B", "new A"],
    ]);
    expect([saved(), saved(1), names(disk.outline)]).toEqual([["0:B", "20:B2"], ["0:", "40:new B"], "One(Sub) Two B"]);
    expect([await seen(a), await seen(a, 1), a.dirty]).toEqual([saved(), saved(1), false]);

    disk = copy(original);
    [a, b] = await start();
    const before = copy(disk);
    await save(b, [a], "incoming", "incoming", "incoming", "incoming", "incoming");
    expect([b.dirty, disk]).toEqual([false, before]);
    expect([await seen(b), await seen(b, 1)]).toEqual([saved(), saved(1)]);

    disk = copy(original);
    [a, b] = await start();
    const conflicts = await b.conflicts();
    const typed = conflicts.map((_, i): Result => ({ text: `typed ${i}` }));
    await b.resolve(typed);
    refusal = "locked";
    await expect(b.save(false)).rejects.toBe("locked");
    refusal = null;
    await save(b, [a]); // not asked again
    expect([...saved(), ...saved(1), disk.outline[1].title].every((text) => text.includes("typed"))).toBe(true);
    expect([saved().length, saved(1).length]).toEqual([2, 2]);
  });

  it("keep a conflict when the save is cancelled, and follow later saves", async () => {
    const [a, b] = [await open(), await open()];
    await note(b, 0, "B");
    await note(a, 0, "A");
    await save(a, [b]);
    expect((await b.conflicts()).map(({ local, incoming }) => [local, incoming])).toEqual([["B", "A"]]);
    expect([await seen(b), saved(), b.dirty]).toEqual([["0:B", "20:b"], ["0:A", "20:b"], true]);
    await note(a, 0, "A2");
    await save(a, [b]);
    expect((await b.conflicts()).map(({ incoming }) => incoming)).toEqual(["A2"]);
    await note(a, 0, "a");
    await save(a, [b]);
    expect(await b.conflicts()).toEqual([]);
    await save(b, [a]);
    expect(await seen(a)).toEqual(["0:B", "20:b"]);
  });

  it("show what another tab saved once a conflicting change is taken back", async () => {
    const [a, b] = [await open(), await open()];
    await note(b, 0, "B");
    await b.add(0, at(40), "mine");
    await note(a, 0, "A");
    await a.add(0, at(40), "theirs");
    await save(a, [b]);
    await note(b, 0, "a");
    await b.remove(await target(b, 40));
    expect([await seen(b), b.dirty]).toEqual([["0:A", "20:b", "40:theirs"], false]);
  });

  it("follow a highlight that gets another number, also in an open editor", async () => {
    const [a, b] = [await open(), await open()];
    await b.add(0, at(60), "b");
    const [own, other] = [await target(b, 60), await target(b, 20)];
    await a.add(0, at(40), "a");
    await a.remove(await target(a, 20));
    await save(a, [b]);
    expect((await markAt(b, 60)).id).toBe(own.id);
    await b.setNote(own, at(60), "b2");
    await b.setNote(other, at(20), "written while it was deleted");
    expect(await seen(b)).toEqual(["0:a", "20:written while it was deleted", "40:a", "60:b2"]);
  });

  it("do not undo what came in while the bookmarks were open", async () => {
    const [a, b] = [await open(), await open()];
    const tree = await b.outline();
    await change(a, (tree, entry) => {
      insertAfter(tree, entry("Two"), { title: "From A", page: 1, children: [] });
      entry("One").title = "Eins";
    });
    await save(a, [b]);
    move(tree, tree[1], tree[0], "before");
    await b.setOutline(tree);
    expect(await bookmarks(b)).toBe("Two Eins(Sub) From A");
    await save(b, [a]);
    expect(names(disk.outline)).toBe("Two Eins(Sub) From A");
  });
});

describe("saved as another file", () => {
  it("has the changes, those in a conflict too, and the old file stays as it was", async () => {
    const [a, b] = [await open(), await open()];
    await note(b, 0, "B");
    await b.add(1, at(40), "new");
    await change(b, (_, entry) => (entry("Two").title = "Two B"));
    await b.protect("one");
    await note(a, 0, "A");
    await change(a, (_, entry) => (entry("Two").title = "Two A"));
    await save(a, [b]);
    const before = copy(disk);
    await b.saveAs("b.pdf");
    const marks = [...copies["b.pdf"].marks.values()].map((mark) => mark.note).sort();
    expect([marks, names(copies["b.pdf"].outline), passwords[copies["b.pdf"].password!]]).toEqual([["B", "b", "c", "new"], "One(Sub) Two B", "one"]);
    expect([b.dirty, b.locked, await b.conflicts(), disk]).toEqual([false, true, [], before]);
  });

  it("is written without changes too, and keeps them when that fails", async () => {
    const doc = await open();
    const before = copy(disk);
    await doc.saveAs("b.pdf");
    expect(copies["b.pdf"]).toEqual(before);
    await note(doc, 0, "x");
    refusal = "locked";
    await expect(doc.saveAs("c.pdf")).rejects.toBe("locked");
    expect([doc.dirty, await seen(doc), copies["c.pdf"]]).toEqual([true, ["0:x", "20:b"], undefined]);
  });
});

describe("asleep", () => {
  /** A tab with one change of every kind, as a draft. */
  const sleep = async () => {
    const doc = await open();
    await note(doc, 0, "mine");
    await doc.remove(await target(doc, 20));
    await doc.add(2, at(40), "new");
    await change(doc, (tree, entry) => {
      entry("Sub").title = "Unter";
      tree.push({ title: "New", page: 1, children: [] });
    });
    return doc.draft();
  };
  const result = async (doc: PdfDocument) => [await seen(doc), await seen(doc, 2), await bookmarks(doc)];
  const all = [["0:mine"], ["40:new"], "One(Unter) Two New"];

  it("wakes up with its changes, which can be saved", async () => {
    const doc = await open(await sleep());
    expect([doc.dirty, await result(doc)]).toEqual([true, all]);
    expect(await doc.conflicts()).toEqual([]);
    expect(await result(await open(await doc.draft()))).toEqual(all);
    await save(doc);
    expect([saved(), saved(2), names(disk.outline)]).toEqual(all);
  });

  it("is saved already when the file has the same changes", async () => {
    const draft = await sleep();
    await save(await open(draft));
    const doc = await open(draft);
    expect([doc.dirty, await result(doc)]).toEqual([false, all]);
  });

  it("takes over what another tab saved, and remembers a conflict through another sleep", async () => {
    const draft = await sleep();
    const other = await open();
    await note(other, 0, "theirs");
    await note(other, 0, "other page", 1);
    await change(other, (_, entry) => (entry("Two").title = "Zwei"));
    await save(other);
    const doc = await open(await (await open(draft)).draft());
    expect([await seen(doc), await seen(doc, 1), await bookmarks(doc)]).toEqual([["0:mine"], ["0:other page"], "One(Unter) Zwei New"]);
    expect(await save(doc, [other], "incoming")).toEqual([["mine", "theirs"]]);
    expect([saved(), names(disk.outline)]).toEqual([["0:theirs"], "One(Unter) Zwei New"]);
  });

  /** Another program wrote the file: every object has another number, some that of another one before. */
  const renumber = () => {
    const swap: Record<number, number> = { 1: 2, 2: 3, 3: 1, 10: 12, 11: 10, 12: 11 };
    const outline = (items: Item[]): Item[] => items.map((item) => ({ ...item, id: swap[item.id!], children: outline(item.children) }));
    disk = {
      ...disk,
      next: 13, // not only appended to
      marks: new Map([...disk.marks].map(([id, mark]) => [swap[id], { ...mark, quads: at(mark.quads[0][0] + 0.2) }])),
      outline: outline(disk.outline),
    };
  };

  it("finds its highlights and bookmarks again after another program renumbered them", async () => {
    const draft = await sleep();
    renumber();
    const doc = await open(draft);
    expect(await doc.conflicts()).toEqual([]);
    await save(doc);
    expect([saved(), saved(1), saved(2), names(disk.outline)]).toEqual([["0.2:mine"], ["0.2:c"], ["40:new"], "One(Unter) Two New"]);
  });

  it("adds what it does not find again as new", async () => {
    const draft = await sleep();
    renumber();
    disk.marks.delete(2); // the one with the changed note
    disk.outline[0].children = [];
    const doc = await open(draft);
    expect(await result(doc)).toEqual(all);
    expect(await save(doc, [], "local", "local")).toEqual([["mine", null, "words 0/0"], ["Unter", null, "Sub"]]);
    expect([saved(), saved(1), names(disk.outline)]).toEqual([["0:mine"], ["0.2:c"], "One(Unter) Two New"]);
  });

  it("fails to wake up rather than dropping a change whose page is gone", async () => {
    const draft = await sleep();
    disk.pages = 2;
    await expect(open(draft)).rejects.toThrow("no page");
  });
});

describe("a password", () => {
  const opened = (password: string) => PdfDocument.open("a.pdf", password);
  /** The file as another program or an earlier run left it. */
  const locked = (password: string) => (disk.password = passwords.push(password) - 1);

  it("is needed to open the file", async () => {
    locked("one");
    await expect(open()).rejects.toBe(LOCKED);
    await expect(opened("two")).rejects.toBe(LOCKED);
    const doc = await opened("one");
    expect([doc.locked, doc.secret, doc.dirty]).toEqual([true, true, false]);
    await note(doc, 0, "x");
    await save(doc);
    expect([disk.password, saved()]).toEqual([0, ["0:x", "20:b"]]);
  });

  it("is set and removed like any change", async () => {
    const doc = await open();
    expect([doc.locked, doc.secret]).toEqual([false, false]);
    await expect(doc.protect("too long")).rejects.toBe("Too long");
    expect(doc.dirty).toBe(false);
    const setting = doc.protect("one");
    await setting;
    expect([doc.locked, doc.secret, doc.dirty, disk.password]).toEqual([true, true, true, null]);
    await doc.protect(null);
    expect([doc.locked, doc.secret, doc.dirty]).toEqual([false, false, false]);
    await doc.protect("one");
    refusal = "locked";
    await expect(doc.save(false)).rejects.toBe("locked");
    expect([doc.locked, doc.dirty, disk.password]).toEqual([true, true, null]);
    refusal = null;
    await save(doc);
    expect([doc.locked, doc.dirty, disk.password]).toEqual([true, false, 0]);

    await doc.protect(null);
    expect([doc.locked, doc.secret, doc.dirty, disk.password]).toEqual([false, true, true, 0]);
    await doc.protect("one");
    expect(doc.dirty).toBe(false);
    await doc.protect(null);
    await save(doc);
    expect([doc.secret, doc.dirty, disk.password]).toEqual([false, false, null]);
  });

  it("goes to the other tabs, and stays when they save", async () => {
    const [a, b] = [await open(), await open()];
    await note(b, 0, "b");
    await a.protect("one");
    await save(a, [b]);
    expect([b.locked, b.dirty]).toEqual([true, true]);
    await save(b, [a]);
    expect([disk.password, saved()]).toEqual([0, ["0:b", "20:b"]]);
    await b.protect(null);
    await save(b, [a]);
    expect([a.locked, a.dirty, disk.password]).toEqual([false, false, null]);
  });

  it("does not conflict when both tabs set or remove the same", async () => {
    for (const password of ["one", null]) {
      const [a, b] = password ? [await open(), await open()] : [await opened("one"), await opened("one")];
      for (const doc of [a, b]) await doc.protect(password);
      await save(a, [b]);
      expect([b.locked, b.dirty]).toEqual([password !== null, false]);
    }
  });

  it("conflicts when it was set or removed differently, along with other conflicts", async () => {
    const start = async () => {
      const [a, b] = [await open(), await open()];
      await note(a, 0, "A");
      await a.protect("one");
      await note(b, 0, "B");
      await b.protect("two");
      await save(a, [b]);
      return [a, b];
    };
    const original = copy(disk);
    let [a, b] = await start();
    const shown = [["B", "A"], ["two", "one", "password"]];
    expect((await b.conflicts())[1].typed).toBe(false);
    expect(await save(b, [a], "incoming", "local")).toEqual(shown);
    expect([passwords[disk.password!], a.locked, a.dirty, saved()[0]]).toEqual(["two", true, false, "0:A"]);

    disk = copy(original);
    [a, b] = await start();
    expect(await save(b, [a], "local", "incoming")).toEqual(shown);
    expect([passwords[disk.password!], saved()[0]]).toEqual(["one", "0:B"]);

    // One removes it, while the other removes it and sets another.
    [a, b] = [await opened("one"), await opened("one")];
    await a.protect(null);
    await b.protect(null);
    await b.protect("two");
    await save(a, [b]);
    expect(await save(b, [a], "incoming")).toEqual([["two", null, "password"]]);
    expect([disk.password, b.locked, b.dirty]).toEqual([null, false, false]);
  });

  it("comes back with a draft, which has only its number", async () => {
    let doc = await open();
    await doc.protect("one");
    const draft = await doc.draft();
    expect(draft).not.toContain("one");
    doc = await open(draft);
    expect([doc.locked, doc.dirty]).toEqual([true, true]);
    await save(doc);
    expect(disk.password).toBe(0);

    await doc.protect(null);
    const removed = await doc.draft();
    disk.password = passwords.push("other") - 1; // set by another program
    doc = await opened("other");
    await doc.wake(removed);
    expect(await save(doc, [], "local")).toEqual([[null, "other", "password"]]);
    expect(disk.password).toBeNull();
  });

  it("is not in a draft from before it was known", async () => {
    let doc = await open();
    await note(doc, 0, "x");
    const { password: _, ...old } = JSON.parse(await doc.draft());
    doc = await open(JSON.stringify(old));
    await save(doc);
    expect([saved()[0], disk.password]).toEqual(["0:x", null]);
  });
});
