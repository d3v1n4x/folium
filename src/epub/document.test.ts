// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Entry, flatten, insertAfter, move, remove } from "../bookmarks";
import type { Result } from "../merge";
import { BookDocument } from "./document";
import type { Highlight } from "./marks";
import { anchorId, elementAt } from "./toc";

/** A stand-in for the Rust side: the book on disk, the highlights in the database and the books held in memory. */
type Files = Record<string, string>;
let disk: Files;
/** The books saved under another name. */
let copies: Record<string, Files>;
let database: { hash: string; path: string; highlights: Highlight[] }[];
const held = new Map<number, Files>();
let last = 0;
/** What the next save of the file, or of the highlights, does instead of writing. */
let refusal: string | null;
let broken: string | null;
/** Holds a save back until it is over. */
let hold: Promise<void> | null;

const hashOf = (files: Files) => JSON.stringify(files);
const stored = (hash: string, path: string) =>
  database.find((book) => book.hash === hash) ?? database.find((book) => book.path === path);

const backend: Record<string, (args: any) => unknown> = {
  open_book: ({ path }) => {
    const id = ++last;
    const files = copies[path] ?? disk;
    held.set(id, { ...files });
    return { id, entries: Object.entries(files).map(([name, text]) => [name, text.length]) };
  },
  book_entry: ({ id, index }) => new TextEncoder().encode(Object.values(held.get(id)!)[index]),
  close_book: ({ id }) => void held.delete(id),
  book_highlights: ({ id, path }) => {
    const hash = hashOf(held.get(id)!);
    return { hash, highlights: stored(hash, path)?.highlights ?? [] };
  },
  save_highlights: ({ hash, path, highlights }) => {
    if (broken) throw broken;
    const book = stored(hash, path);
    if (book) Object.assign(book, { hash, path, highlights });
    else database.push({ hash, path, highlights });
  },
  copy_epub: ({ id, path, files }) => {
    if (refusal) throw refusal;
    copies[path] = { ...held.get(id)!, ...files };
    return hashOf(copies[path]);
  },
  copy_highlights: ({ from, hash, path, highlights }) => {
    if (broken) throw broken;
    // The database side has its own tests; here every path has its entry.
    database = [from, { hash, path, highlights }, ...database.filter((book) => ![from.path, path].includes(book.path))];
  },
  save_epub: async ({ path, hash, force, files }) => {
    if (hold) await hold;
    if (refusal) throw refusal;
    if (copies[path]) return hashOf((copies[path] = { ...copies[path], ...files }));
    if (!force && hash !== hashOf(disk)) throw "changed";
    disk = { ...disk, ...files };
    return hashOf(disk);
  },
};
vi.mock("@tauri-apps/api/core", () => ({
  // As over the real bridge: later, and with copies.
  invoke: async (command: string, args: unknown) => {
    const sent = JSON.parse(JSON.stringify(args));
    await Promise.resolve();
    return structuredClone(await backend[command](sent));
  },
}));

const XHTML = "http://www.w3.org/1999/xhtml";
const page = (body: string) => `<html xmlns="${XHTML}" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`;
const link = (name: string, title: string, children = "") => `<li><a href="${name}">${title}</a>${children}</li>`;
const nav = (items: string) => page(`<nav epub:type="toc"><ol>${items}</ol></nav>`);
const chapter = "ops/one.xhtml";

const mark = (x: number, note: string, id = ""): Highlight =>
  ({ cfi: `epubcfi(/6/2!/4/4${id},/1:${x},/1:${x + 5})`, text: `words ${x}`, note });

beforeEach(() => {
  refusal = broken = hold = null;
  closeAll();
  copies = {};
  disk = {
    mimetype: "application/epub+zip",
    "META-INF/container.xml": `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="ops/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    "ops/book.opf": `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">t</dc:identifier><dc:title>t</dc:title></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="one.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
    "ops/nav.xhtml": nav(link("one.xhtml", "One", `<ol>${link("one.xhtml#sub", "Sub")}</ol>`) + link("two.xhtml", "Two")),
    [chapter]: page(`<h1 id="sub">Một</h1><p>Đoạn hai</p><p>Đoạn ba</p>`),
    "ops/two.xhtml": page("<p>Hai</p>"),
  };
  database = [{ hash: hashOf(disk), path: "a.epub", highlights: [mark(0, "a"), mark(20, "b"), mark(30, "c")] }];
});

const opened: BookDocument[] = [];
const open = async (draft?: string, path = "a.epub") => {
  const doc = await BookDocument.open(path);
  if (draft !== undefined) await doc.wake(draft);
  opened.push(doc);
  return doc;
};
const closeAll = () => opened.splice(0).forEach((doc) => doc.close());

const show = (marks: Highlight[]) => marks.map(({ text, note }) => `${text.slice(6)}:${note}`).sort();
const seen = (doc: BookDocument) => show(doc.marks());
const saved = () => show(database[0].highlights);
const at = (doc: BookDocument, x: number) => doc.marks().find((m) => m.text === `words ${x}`)!;
const note = (doc: BookDocument, x: number, text: string) => doc.setNote(at(doc, x), text);
const names = (tree: Entry[]): string =>
  tree.map(({ title, children }) => title + (children.length ? `(${names(children)})` : "")).join(" ");
const bookmarks = async (doc: BookDocument) => names(await doc.outline());
/** The table of contents of the file, as another reader sees it. */
const written = (files = disk) => {
  const list = (ol: Element): string => [...ol.children].map((li) =>
    li.children[0].textContent! + (li.children[1] ? `(${list(li.children[1])})` : "")).join(" ");
  return list(new DOMParser().parseFromString(files["ops/nav.xhtml"], "application/xml").querySelector("nav > ol")!);
};
const change = async (doc: BookDocument, job: (tree: Entry[], entry: (title: string) => Entry) => void) => {
  const tree = await doc.outline();
  job(tree, (title) => flatten(tree).find((line) => line.entry.title === title)!.entry);
  await doc.setOutline(tree);
};
/** A bookmark on the n-th element of the first chapter, as the view makes it. */
const bookmark = async (doc: BookDocument, title: string, n: number): Promise<Entry> => {
  const steps = [1, n];
  const page = await doc.book.sections[0].createDocument();
  const own = elementAt(page, steps)!.getAttribute("id");
  const id = own || anchorId(page, steps);
  return { title, href: `${chapter}#${id}`, anchor: own ? undefined : { path: chapter, steps, id }, children: [] };
};
/** Saves as the app does, with these results for the conflicts, and returns what was shown. */
const save = async (doc: BookDocument, others: BookDocument[] = [], ...results: Result[]) => {
  const conflicts = await doc.conflicts();
  expect(conflicts.length).toBe(results.length);
  if (conflicts.length) await doc.resolve(results);
  await doc.save(false);
  for (const other of others) await other.follow(doc);
  return conflicts.map(({ local, incoming, caption }) => [local, incoming, ...(caption ? [caption] : [])]);
};
/** Another program puts a paragraph before the others and renames the second chapter. */
const rewriteByAnother = () => {
  disk = {
    ...disk,
    [chapter]: disk[chapter].replace("<p>", "<p>Mới</p><p>"),
    "ops/nav.xhtml": disk["ops/nav.xhtml"].replace("Two", "Deux"),
  };
};

describe("one tab", () => {
  it("is unsaved from the moment of a change until it is written or taken back", async () => {
    const doc = await open();
    const adding = doc.add(mark(40, "n"));
    expect(doc.dirty).toBe(true);
    await adding;
    expect(saved()).toEqual(["0:a", "20:b", "30:c"]);
    await doc.remove(at(doc, 40));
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
    await doc.add(mark(40, "n"));
    const added = await bookmark(doc, "New", 1);
    await change(doc, (tree, entry) => insertAfter(tree, entry("One"), added));
    await save(doc);
    expect(doc.dirty).toBe(false);
    expect([saved(), written()]).toEqual([["0:a", "20:b", "30:c", "40:n"], "One(Sub) New Two"]);
    expect(disk[chapter]).toContain(`<p id="folium-1-1">Đoạn hai</p>`);
    await note(doc, 40, "m");
    await change(doc, (tree, entry) => remove(tree, entry("New")));
    await save(doc);
    expect([saved(), written()]).toEqual([["0:a", "20:b", "30:c", "40:m"], "One(Sub) Two"]);
    closeAll();
    const again = await open();
    expect([seen(again), await bookmarks(again)]).toEqual([["0:a", "20:b", "30:c", "40:m"], "One(Sub) Two"]);
  });

  it("does not touch the file when only highlights changed, even one that is locked", async () => {
    const doc = await open();
    const before = disk;
    refusal = "locked";
    await note(doc, 0, "x");
    await save(doc);
    expect([saved(), doc.dirty, disk]).toEqual([["0:x", "20:b", "30:c"], false, before]);
  });

  it("keeps the changes of a refused save, writing none of them, and writes them once", async () => {
    const doc = await open();
    await doc.add(mark(40, "n"));
    await doc.remove(at(doc, 0));
    await change(doc, (tree) => tree.push({ title: "New", href: chapter, children: [] }));
    refusal = "locked";
    for (let i = 0; i < 2; i++) await expect(doc.save(false)).rejects.toBe("locked");
    expect([doc.dirty, seen(doc), await bookmarks(doc)]).toEqual([true, ["20:b", "30:c", "40:n"], "One(Sub) Two New"]);
    expect([saved(), written()]).toEqual([["0:a", "20:b", "30:c"], "One(Sub) Two"]);
    refusal = null;
    await save(doc);
    expect([saved(), written()]).toEqual([["20:b", "30:c", "40:n"], "One(Sub) Two New"]);
  });

  it("keeps the highlights when only they could not be saved, and tells the others of the file", async () => {
    const [a, b] = [await open(), await open()];
    await note(a, 0, "x");
    await change(a, (_, entry) => (entry("Two").title = "Zwei"));
    broken = "disk full";
    await expect(a.save(false)).rejects.toBe("disk full");
    await b.follow(a);
    expect([a.dirty, seen(a), written(), await bookmarks(b), seen(b)])
      .toEqual([true, ["0:x", "20:b", "30:c"], "One(Sub) Zwei", "One(Sub) Zwei", ["0:a", "20:b", "30:c"]]);
    broken = null;
    await save(a, [b]);
    expect([saved(), a.dirty]).toEqual([["0:x", "20:b", "30:c"], false]);
  });

  it("keeps edits made during a save, on top of what was written", async () => {
    const doc = await open();
    await doc.add(mark(40, "n"));
    await change(doc, (tree) => tree.push({ title: "New", href: chapter, children: [] }));
    const tree = await doc.outline();
    let go = () => {};
    hold = new Promise((resolve) => (go = resolve));
    const saving = doc.save(false);
    const edits = [note(doc, 40, "late"), doc.add(mark(60, "later"))];
    flatten(tree).find(({ entry }) => entry.title === "New")!.entry.title = "Newer";
    edits.push(doc.setOutline(tree));
    go();
    hold = null;
    await saving;
    expect(doc.dirty).toBe(true);
    await Promise.all(edits);
    expect([saved(), written()]).toEqual([["0:a", "20:b", "30:c", "40:n"], "One(Sub) Two New"]);
    await save(doc);
    expect([saved(), written()]).toEqual([["0:a", "20:b", "30:c", "40:late", "60:later"], "One(Sub) Two Newer"]);
    expect(doc.dirty).toBe(false);
  });

  it("asks before writing over another program, then keeps what else that wrote and shows it", async () => {
    const doc = await open();
    await change(doc, (_, entry) => (entry("Sub").title = "Unter"));
    rewriteByAnother();
    const before = disk;
    await expect(doc.save(false)).rejects.toBe("changed");
    expect(disk).toEqual(before);
    const reloads: boolean[] = [];
    doc.onReload = (other) => reloads.push(other);
    await doc.save(true);
    expect([written(), disk[chapter], reloads]).toEqual(["One(Unter) Two", before[chapter], [true]]);
    expect((await doc.book.sections[0].createDocument()).documentElement.textContent).toContain("Mới");
  });
});

describe("several tabs", () => {
  it("see nothing of each other before a save, then what does not conflict", async () => {
    const [a, b, c] = [await open(), await open(), await open()];
    await a.add(mark(40, "from a"));
    await note(a, 0, "a!");
    await change(a, (tree, entry) => remove(tree, entry("Two")));
    await b.add(mark(60, "from b"));
    await b.remove(at(b, 20));
    await change(b, (_, entry) => (entry("Sub").title = "Unter"));
    expect([seen(b), a.dirty, b.dirty, c.dirty]).toEqual([["0:a", "30:c", "60:from b"], true, true, false]);
    await save(a, [b, c]);
    expect(seen(b)).toEqual(["0:a!", "30:c", "40:from a", "60:from b"]);
    expect(await bookmarks(b)).toBe("One(Unter)");
    expect([a.dirty, b.dirty, c.dirty]).toEqual([false, true, false]);
    expect([seen(c), await bookmarks(c)]).toEqual([["0:a!", "20:b", "30:c", "40:from a"], "One(Sub)"]);
    const late = await open(); // opened after the save, while the others are
    expect([seen(late), await bookmarks(late)]).toEqual([seen(c), "One(Sub)"]);
    await save(b, [a, c, late]);
    for (const doc of [a, b, c, late]) {
      expect([seen(doc), await bookmarks(doc), doc.dirty]).toEqual([["0:a!", "30:c", "40:from a", "60:from b"], "One(Unter)", false]);
    }
    expect([saved(), written()]).toEqual([seen(a), "One(Unter)"]);
  });

  it("have no conflict after the same changes", async () => {
    const [a, b] = [await open(), await open()];
    for (const [doc, id] of [[a, ""], [b, "[folium-1-1]"]] as const) {
      await doc.add(mark(40, "n", id)); // one page was read before its element had an id
      await note(doc, 0, "x");
      await doc.remove(at(doc, 20));
      const added = await bookmark(doc, "Đoạn hai", 1);
      await change(doc, (tree) => tree.push(added));
    }
    await save(a, [b]);
    expect([b.dirty, seen(b), await bookmarks(b)]).toEqual([false, ["0:x", "30:c", "40:n"], "One(Sub) Two Đoạn hai"]);
  });

  it("point two bookmarks on one element at the same id", async () => {
    const [a, b] = [await open(), await open()];
    const [one, two] = [await bookmark(a, "A", 1), await bookmark(b, "B", 1)];
    await change(a, (tree) => tree.push(one));
    await change(b, (tree) => tree.push(two));
    await save(a, [b]);
    await save(b, [a]);
    expect(written()).toMatch(/^One\(Sub\) Two (A B|B A)$/);
    expect(disk["ops/nav.xhtml"].match(/one\.xhtml#folium-1-1"/g)).toHaveLength(2);
    expect(disk[chapter].match(/id="folium-1-1"/g)).toHaveLength(1);
  });

  it("settle what conflicts when they save, whatever side is taken", async () => {
    const original = { disk, database: structuredClone(database) };
    const start = async () => {
      closeAll();
      disk = original.disk;
      database = structuredClone(original.database);
      const [a, b] = [await open(), await open()];
      await note(a, 0, "A");
      await a.remove(at(a, 20));
      await a.add(mark(40, "new A"));
      await a.remove(at(a, 30));
      await change(a, (_, entry) => (entry("Two").title = "Two A"));
      await note(b, 0, "B");
      await note(b, 20, "B2");
      await b.add(mark(40, "new B"));
      await note(b, 30, "");
      await change(b, (_, entry) => (entry("Two").title = "Two B"));
      await save(a, [b]);
      return [a, b];
    };
    let [a, b] = await start();
    expect(seen(b)).toEqual(["0:B", "20:B2", "30:", "40:new B"]);
    const shown = await save(b, [a], "local", "local", "local", "local", "local");
    expect(shown).toEqual([
      ["B", "A"], ["B2", null, "words 20"], ["", null, "words 30"], ["new B", "new A"], ["Two B", "Two A"],
    ]);
    expect([saved(), written()]).toEqual([["0:B", "20:B2", "30:", "40:new B"], "One(Sub) Two B"]);
    expect([seen(a), await bookmarks(a), a.dirty]).toEqual([saved(), written(), false]);
    await note(a, 40, "later"); // both still know it as one
    await save(a, [b]);
    expect([seen(b), b.dirty]).toEqual([["0:B", "20:B2", "30:", "40:later"], false]);

    [a, b] = await start();
    const before = [disk, structuredClone(database)];
    await save(b, [a], "incoming", "incoming", "incoming", "incoming", "incoming");
    expect([b.dirty, disk, database]).toEqual([false, ...before]);
    expect([seen(b), await bookmarks(b)]).toEqual([saved(), written()]);

    [a, b] = await start();
    await b.resolve((await b.conflicts()).map((_, i): Result => ({ text: `typed ${i}` })));
    refusal = "locked";
    await expect(b.save(false)).rejects.toBe("locked");
    refusal = null;
    await save(b, [a]); // not asked again
    expect([saved(), written()]).toEqual([["0:typed 0", "20:typed 1", "30:typed 2", "40:typed 3"], "One(Sub) typed 4"]);
  });

  it("keep a conflict when the save is cancelled, and follow later saves", async () => {
    const [a, b] = [await open(), await open()];
    await note(b, 0, "B");
    await note(a, 0, "A");
    await save(a, [b]);
    expect((await b.conflicts()).map(({ local, incoming }) => [local, incoming])).toEqual([["B", "A"]]);
    expect([seen(b), saved(), b.dirty]).toEqual([["0:B", "20:b", "30:c"], ["0:A", "20:b", "30:c"], true]);
    await note(a, 0, "A2");
    await save(a, [b]);
    expect((await b.conflicts()).map(({ incoming }) => incoming)).toEqual(["A2"]);
    await note(a, 0, "a");
    await save(a, [b]);
    expect(await b.conflicts()).toEqual([]);
    await save(b, [a]);
    expect(seen(a)).toEqual(["0:B", "20:b", "30:c"]);
  });

  it("show what another tab saved once a conflicting change is taken back", async () => {
    const [a, b] = [await open(), await open()];
    await note(b, 0, "B");
    await b.add(mark(40, "mine"));
    await note(a, 0, "A");
    await a.add(mark(40, "theirs"));
    await save(a, [b]);
    await note(b, 0, "a");
    await b.remove(at(b, 40));
    expect([seen(b), b.dirty]).toEqual([["0:A", "20:b", "30:c", "40:theirs"], false]);
  });

  it("do not lose a note written while its highlight was deleted", async () => {
    const [a, b] = [await open(), await open()];
    const editing = at(b, 20);
    await a.remove(at(a, 20));
    await save(a, [b]);
    await b.setNote(editing, "written meanwhile");
    await save(b, [a]);
    expect(seen(a)).toEqual(["0:a", "20:written meanwhile", "30:c"]);
  });

  it("do not undo what came in while the bookmarks were open", async () => {
    const [a, b] = [await open(), await open()];
    const tree = await b.outline();
    await change(a, (tree, entry) => {
      insertAfter(tree, entry("Two"), { title: "From A", href: chapter, children: [] });
      entry("One").title = "Eins";
    });
    await save(a, [b]);
    move(tree, tree[1], tree[0], "before");
    await b.setOutline(tree);
    await save(b, [a]);
    expect(written()).toBe("Two Eins(Sub) From A");
  });

  it("go on from what another program wrote once one of them has", async () => {
    const [a, b] = [await open(), await open()];
    await note(a, 0, "A");
    await change(a, (_, entry) => (entry("Sub").title = "Unter"));
    rewriteByAnother();
    const late = await open();
    expect(await bookmarks(late)).toBe("One(Sub) Deux");
    await b.add(mark(40, "from b"));
    await save(b, [a, late]); // highlights only, so nothing is asked
    expect([seen(late), await bookmarks(late)]).toEqual([["0:a", "20:b", "30:c", "40:from b"], "One(Sub) Deux"]);
    await change(late, (_, entry) => (entry("Deux").title = "Drei"));
    await save(late, [a, b]);
    expect([seen(a), await bookmarks(a)]).toEqual([["0:A", "20:b", "30:c", "40:from b"], "One(Unter) Drei"]);
    for (const doc of [a, b]) {
      expect((await doc.book.sections[0].createDocument()).documentElement.textContent).toContain("Mới");
    }
    await save(a, [b, late]);
    expect([saved(), written(), disk[chapter].includes("Mới")])
      .toEqual([["0:A", "20:b", "30:c", "40:from b"], "One(Unter) Drei", true]);
  });
});

describe("saved as another file", () => {
  const stored = (path: string) => show(database.find((book) => book.path === path)!.highlights);

  it("goes on with that, and leaves the old file and the other tabs on it as they were", async () => {
    const [a, b] = [await open(), await open()];
    const before = disk;
    await note(a, 0, "x");
    await a.add(mark(40, "n"));
    const added = await bookmark(a, "New", 1);
    await change(a, (tree) => tree.push(added));
    await note(b, 0, "b");
    await a.saveAs("b.epub");
    expect([a.dirty, seen(a), await bookmarks(a)]).toEqual([false, ["0:x", "20:b", "30:c", "40:n"], "One(Sub) Two New"]);
    expect([stored("b.epub"), written(copies["b.epub"])]).toEqual([seen(a), "One(Sub) Two New"]);
    expect(copies["b.epub"][chapter]).toContain('id="folium-1-1"');
    expect([disk, stored("a.epub"), seen(b)]).toEqual([before, ["0:a", "20:b", "30:c"], ["0:b", "20:b", "30:c"]]);

    // Each is a book of its own from then on.
    await note(a, 0, "y");
    await change(a, (_, entry) => (entry("Two").title = "Zwei"));
    await save(a);
    await save(b);
    expect([stored("b.epub")[0], written(copies["b.epub"]), stored("a.epub")[0], disk]).toEqual(["0:y", "One(Sub) Zwei New", "0:b", before]);
    const late = await open(undefined, "b.epub");
    expect([seen(late), await bookmarks(late)]).toEqual([seen(a), await bookmarks(a)]);
  });

  it("is an equal book without changes to its contents", async () => {
    const doc = await open();
    await doc.saveAs("b.epub");
    expect([copies["b.epub"], stored("b.epub"), stored("a.epub")]).toEqual([disk, ["0:a", "20:b", "30:c"], ["0:a", "20:b", "30:c"]]);
  });

  it("has the bookmarks saved since the book was read, by this tab or another, also when the old file is gone", async () => {
    const [a, b] = [await open(), await open()];
    const added = await bookmark(a, "New", 1);
    await change(a, (tree) => tree.push(added));
    await save(a, [b]);
    disk = {};
    for (const [doc, path] of [[a, "b.epub"], [b, "c.epub"], [a, "d.epub"]] as const) {
      await doc.saveAs(path);
      expect(written(copies[path])).toBe("One(Sub) Two New");
      expect(copies[path][chapter]).toContain('id="folium-1-1"');
    }
  });

  it("takes the side of the tab in a conflict with the old file, and asks nothing later", async () => {
    const [a, b] = [await open(), await open()];
    await note(b, 0, "B");
    await b.remove(at(b, 20));
    await b.add(mark(40, "mine"));
    await change(b, (_, entry) => (entry("Two").title = "Two B"));
    await note(a, 0, "A");
    await note(a, 20, "A");
    await note(a, 30, "A");
    await a.add(mark(40, "theirs"));
    await change(a, (_, entry) => (entry("Two").title = "Two A"));
    await save(a, [b]);
    await b.saveAs("b.epub");
    expect([stored("b.epub"), written(copies["b.epub"]), b.dirty]).toEqual([["0:B", "30:A", "40:mine"], "One(Sub) Two B", false]);
    expect(await b.conflicts()).toEqual([]);
    expect([stored("a.epub"), written()]).toEqual([["0:A", "20:A", "30:A", "40:theirs"], "One(Sub) Two A"]);
  });

  it("stays with the old file and its changes when that fails", async () => {
    const doc = await open();
    await note(doc, 0, "x");
    await change(doc, (_, entry) => (entry("Two").title = "Zwei"));
    refusal = "locked";
    await expect(doc.saveAs("b.epub")).rejects.toBe("locked");
    refusal = null;
    broken = "disk full";
    await expect(doc.saveAs("b.epub")).rejects.toBe("disk full");
    broken = null;
    expect([doc.dirty, saved(), written()]).toEqual([true, ["0:a", "20:b", "30:c"], "One(Sub) Two"]);
    await save(doc);
    expect([saved(), written()]).toEqual([["0:x", "20:b", "30:c"], "One(Sub) Zwei"]);
  });
});

describe("asleep", () => {
  /** A tab with one change of every kind, as a draft; no tab is left on the book. */
  const sleep = async () => {
    const doc = await open();
    await note(doc, 0, "mine");
    await doc.remove(at(doc, 20));
    await doc.add(mark(40, "new"));
    const added = await bookmark(doc, "New", 2);
    await change(doc, (tree, entry) => {
      entry("Sub").title = "Unter";
      tree.push(added);
    });
    const draft = await doc.draft();
    closeAll();
    return draft;
  };
  const result = async (doc: BookDocument) => [seen(doc), await bookmarks(doc)];
  const all = [["0:mine", "30:c", "40:new"], "One(Unter) Two New"];

  it("wakes up with its changes, which can be saved", async () => {
    const draft = await sleep();
    expect([saved(), written()]).toEqual([["0:a", "20:b", "30:c"], "One(Sub) Two"]);
    const doc = await open(draft);
    expect([doc.dirty, await result(doc)]).toEqual([true, all]);
    expect(await doc.conflicts()).toEqual([]);
    expect(await result(await open(await doc.draft()))).toEqual(all);
    await save(doc);
    expect([saved(), written()]).toEqual(all);
    expect(disk[chapter]).toContain(`<p id="folium-1-2">Đoạn ba</p>`);
  });

  it("is saved already when the book has the same changes", async () => {
    const draft = await sleep();
    await save(await open(draft));
    closeAll();
    const doc = await open(draft);
    expect([doc.dirty, await result(doc)]).toEqual([false, all]);
  });

  it.each([true, false])("takes over what another tab saved, which is still open: %s", async (stays) => {
    const draft = await sleep();
    const other = await open();
    await note(other, 0, "theirs");
    await note(other, 30, "other");
    await change(other, (_, entry) => (entry("Two").title = "Zwei"));
    await save(other);
    if (!stays) closeAll();
    const doc = await open(await (await open(draft)).draft());
    expect(await result(doc)).toEqual([["0:mine", "30:other", "40:new"], "One(Unter) Zwei New"]);
    expect(await save(doc, [], "incoming")).toEqual([["mine", "theirs"]]);
    expect([saved(), written()]).toEqual([["0:theirs", "30:other", "40:new"], "One(Unter) Zwei New"]);
  });

  it("wakes up on a book another program wrote", async () => {
    const draft = await sleep();
    rewriteByAnother();
    const doc = await open(draft);
    expect(await result(doc)).toEqual([all[0], "One(Unter) Deux New"]);
    expect(await doc.conflicts()).toEqual([]);
    await save(doc);
    expect([saved(), written(), disk[chapter].includes("Mới")]).toEqual([all[0], "One(Unter) Deux New", true]);
  });

  it("adds what it does not find again as new", async () => {
    const draft = await sleep();
    database[0].highlights.shift(); // the one with the changed note
    disk["ops/nav.xhtml"] = nav(link("one.xhtml", "One") + link("two.xhtml", "Two"));
    const doc = await open(draft);
    expect(await result(doc)).toEqual(all);
    expect(await save(doc, [], "local", "local")).toEqual([["mine", null, "words 0"], ["Unter", null, "Sub"]]);
    expect([saved(), written()]).toEqual(all);
  });
});
