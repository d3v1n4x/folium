import { history, undo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { beforeEach, expect, it, vi } from "vitest";
import type { Result } from "../merge";
import { TextDocument } from "./document";
import { keepEndings } from "./endings";

/** The file, by its text. */
let disk = "";
const backend: Record<string, (args: any) => string | object> = {
  open_text: () => ({ text: disk, encoding: "utf8", hash: disk }),
  save_text: ({ text, hash, force }) => {
    if (hash !== disk && !force) throw "changed";
    return (disk = text);
  },
};
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (command: string, args: unknown) => backend[command](args) }));

const EXTENSIONS = [keepEndings, history({ newGroupDelay: -1 })];

/** A tab without a view. */
class Tab {
  private constructor(public doc: TextDocument, public state: EditorState) {}

  static async open(draft?: string) {
    const { doc, state, taken } = await TextDocument.open("a.txt", EXTENSIONS, draft);
    return new Tab(doc, taken ? state.update(taken).state : state);
  }

  apply(spec: TransactionSpec | undefined) {
    if (spec) this.state = this.state.update(spec).state;
  }

  get text() {
    return this.state.doc.toString();
  }

  get dirty() {
    return this.doc.dirty(this.state);
  }

  /** Puts something in place of the first occurrence of a text. */
  type(old: string, insert: string) {
    const from = this.text.indexOf(old);
    expect(from).toBeGreaterThanOrEqual(0);
    this.apply({ changes: { from, to: from + old.length, insert } });
  }

  undo() {
    return undo({ state: this.state, dispatch: (transaction) => (this.state = transaction.state) });
  }

  conflicts() {
    return this.doc.conflicts(this.state).map(({ local, incoming }) => [local, incoming]);
  }

  /** Saves with these results, which the other tabs then take over. */
  async save(others: Tab[], ...results: Result[]) {
    expect(this.conflicts()).toHaveLength(results.length);
    this.apply(this.doc.resolve(this.state, results));
    await this.doc.save(this.state, false);
    for (const other of others) other.apply(other.doc.takeOver(other.state, this.doc));
  }

  async sleep() {
    const { doc, state } = await Tab.open(this.doc.draft(this.state));
    [this.doc, this.state] = [doc, state];
  }
}

const open = async (text: string, count = 2) => {
  disk = text;
  return Promise.all(Array.from({ length: count }, () => Tab.open()));
};
beforeEach(() => (disk = ""));

it("takes over what another tab saved, around its own changes", async () => {
  const [one, two] = await open("a\nb\nc\nd\ne");
  two.type("c", "C");
  one.type("a", "0\nA");
  one.type("\ne", "");
  await one.save([two]);
  expect([two.text, two.dirty, two.conflicts()]).toEqual(["0\nA\nb\nC\nd", true, []]);
  await two.save([one]);
  expect([disk, one.text, one.dirty, two.dirty]).toEqual(["0\nA\nb\nC\nd", disk, false, false]);
});

it("undoes its own changes only", async () => {
  const [one, two] = await open("a\nb\nc\nd\ne");
  two.type("a", "A");
  two.type("e", "E");
  one.type("c", "x\ny");
  await one.save([two]);
  expect(two.text).toBe("A\nb\nx\ny\nd\nE");
  while (two.undo());
  expect([two.text, two.dirty]).toEqual(["a\nb\nx\ny\nd\ne", false]);
  while (one.undo());
  expect(one.text).toBe("a\nb\nc\nd\ne");
});

it("keeps the cursor in its line", async () => {
  const [one, two] = await open("a\nbcd\ne");
  const cursor = (at: number) => two.apply({ selection: { anchor: at } });
  const shown = () => `${two.text.slice(0, two.state.selection.main.head)}|${two.text.slice(two.state.selection.main.head)}`;
  cursor(2);
  one.type("bcd", "new\nbcd");
  await one.save([two]);
  expect(shown()).toBe("a\nnew\n|bcd\ne");
  cursor(8);
  one.type("bcd", "bcd!");
  await one.save([two]);
  expect(shown()).toBe("a\nnew\nbc|d!\ne");
  cursor(two.text.length);
  one.type("!\ne", "!\ne\nlast");
  await one.save([two]);
  expect(shown()).toBe("a\nnew\nbcd!\ne|\nlast");
});

it("remembers a conflict until its own save, and follows it", async () => {
  const [one, two] = await open("a\nb\nc\nd");
  two.type("b", "mine");
  one.type("b", "theirs");
  one.type("d", "D");
  await one.save([two]);
  expect([two.text, two.conflicts()]).toEqual(["a\nmine\nc\nD", [["mine", "theirs"]]]);
  one.type("theirs", "other\nlines");
  await one.save([two]);
  expect(two.conflicts()).toEqual([["mine", "other\nlines"]]);
  await two.sleep();
  expect([two.text, two.conflicts()]).toEqual(["a\nmine\nc\nD", [["mine", "other\nlines"]]]);
  one.type("other\nlines", "b");
  await one.save([two]);
  expect(two.conflicts()).toEqual([]);
  await two.save([one]);
  expect([disk, one.text]).toEqual(["a\nmine\nc\nD", disk]);
});

it("has no conflict left once the text is what the file has", async () => {
  const [one, two] = await open("a\nb\nc");
  two.type("b", "mine");
  one.type("b", "theirs");
  await one.save([two]);
  two.type("mine", "theirs");
  expect(two.dirty).toBe(false);
  two.type("theirs", "again");
  expect([two.dirty, two.conflicts()]).toEqual([true, []]);
});

it("takes over what was in conflict once the own change is undone", async () => {
  const [one, two] = await open("a\nb\nc");
  two.type("b", "mine");
  one.type("b", "theirs");
  await one.save([two]);
  two.undo();
  await two.save([one]);
  expect([two.text, disk, two.dirty]).toEqual(["a\ntheirs\nc", "a\ntheirs\nc", false]);
});

it("saves the results of its conflicts", async () => {
  const cases: [Result, string][] = [
    ["local", "a\nmine\nc"], ["incoming", "a\ntheirs\n2\nc"], [{ text: "both\n\n" }, "a\nboth\n\n\nc"], [{ text: "" }, "a\nc"],
  ];
  for (const [result, text] of cases) {
    const [one, two] = await open("a\nb\nc");
    two.type("b", "mine");
    one.type("b", "theirs\n2");
    await one.save([two]);
    await two.save([one], result);
    expect([disk, two.text, one.text, two.dirty, one.dirty]).toEqual([text, text, text, false, false]);
    two.type("a", "A");
    expect(two.conflicts()).toEqual([]);
  }
});

it("tells apart a deleted line and an empty one", async () => {
  const [one, two] = await open("a\nb\nc");
  two.type("b\n", "");
  one.type("b", "");
  await one.save([two]);
  expect(two.doc.conflicts(two.state)).toEqual([{ local: null, incoming: "", caption: "b", typed: "text" }]);
  await two.save([one], "incoming");
  expect(disk).toBe("a\n\nc");
});

it("shows only what is near the difference in a long line", async () => {
  const long = "😀".repeat(5000);
  for (const [result, middle] of [["local", "mine"], ["incoming", "theirs"], [{ text: "[both]" }, ""]] as [Result, string][]) {
    const [one, two] = await open(`${long}b${long}`);
    two.type("b", "mine");
    one.type("b", "theirs");
    await one.save([two]);
    const [[local, incoming]] = two.conflicts();
    const around = "😀".repeat(50);
    expect([local, incoming]).toEqual([`${around}mine${around}`, `${around}theirs${around}`]);
    await two.save([one], result);
    const typed = `${long.slice(100)}[both]${long.slice(100)}`;
    expect(disk).toBe(middle ? `${long}${middle}${long}` : typed);
  }
});

it("ignores an older file than its own", async () => {
  const [one] = await open("a\nb", 1);
  disk = "a\nb\nc"; // by another program
  const two = await Tab.open();
  expect(two.doc.takeOver(two.state, one.doc)).toBeUndefined();
  expect(two.dirty).toBe(false);
});

it("wakes up with what another program changed, line breaks too", async () => {
  const [tab] = await open("a\r\nb\r\nc\r\nd\r\n", 1);
  tab.type("b", "B\nnew");
  disk = "a\nb\nc\nD\n";
  await tab.sleep();
  expect([tab.text, tab.conflicts()]).toEqual(["a\nB\nnew\nc\nD\n", []]);
  await tab.save([]);
  expect(disk).toBe("a\nB\nnew\nc\nD\n");
  while (tab.undo());
  await tab.save([]);
  expect(disk).toBe("a\nb\nc\nD\n");
});

it("puts removed line breaks back as they were, wherever lines were taken over", async () => {
  for (const asleep of [false, true]) {
    const [one, two] = await open("a\r\nb\nc\rd\r\ne\r\nf\r\ng\r\nh\r\n");
    two.type("b\nc\nd\n", "");
    one.type("a", "a long line\na");
    one.type("f", "another one\nf");
    one.type("h\n", "");
    await one.save([two]);
    if (asleep) await two.sleep();
    two.undo();
    expect([two.text, two.dirty]).toEqual([one.text, false]);
    two.type("\ng\n", "\nG\n");
    await two.save([]);
    expect(disk).toBe("a long line\r\na\r\nb\nc\rd\r\ne\r\nanother one\r\nf\r\nG\r\n");
  }
});

/** Random edits of whole lines in several tabs, whose lines are all different. */
it("loses nothing and mixes nothing up in generated sessions", async () => {
  let seed = 7;
  const random = (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * below);
  };
  let count = 0;
  let settled = 0;
  for (let round = 0; round < 1000; round++) {
    /** How each line of the file ends. */
    const ending = new Map<string, string>();
    const lines = Array.from({ length: random(15) }, () => `l${count++}`);
    for (const line of lines) ending.set(line, ["\r\n", "\r\n", "\r\n", "\n", "\r"][random(5)]);
    const tabs = await open(lines.map((line) => line + ending.get(line)).join(""), 3);
    for (let step = 0; step < 15; step++) {
      const i = random(3);
      const tab = tabs[i];
      const others = tabs.filter((other) => other !== tab);
      const act = random(10);
      const line = tab.state.doc.line(1 + random(tab.state.doc.lines));
      if (act < 3) tab.apply({ changes: { from: line.from, insert: `n${count++}\n` } });
      else if (act < 5 && line.length) tab.apply({ changes: { from: line.from, to: line.to, insert: `n${count++}` } });
      else if (act < 6 && line.number < tab.state.doc.lines) tab.apply({ changes: { from: line.from, to: line.to + 1 } });
      else if (act < 7) {
        const [before, conflicts] = [tab.text, tab.conflicts()];
        await tab.sleep();
        expect([tab.text, tab.conflicts()]).toEqual([before, conflicts]);
      } else if (act < 9) {
        const mine = tab.text.split("\n");
        const incoming = disk.split(/\r\n?|\n/);
        const held = others.map((other) => ({ other, own: other.text.split("\n") }));
        const conflicts = tab.conflicts();
        settled += conflicts.length;
        const results = conflicts.map((): Result => (["local", "incoming"] as const)[random(2)]);
        await tab.save(others, ...results);
        const written = disk.split(/\r\n?|\n/);
        const dropped = conflicts.map((sides, k) => (sides[results[k] === "local" ? 1 : 0] ?? "").split("\n")).flat();
        // Whatever was typed is in the file, unless the other side of a conflict was chosen.
        for (const line of mine) if (line[0] === "n" && !incoming.includes(line) && !dropped.includes(line)) expect(written).toContain(line);
        for (const { other, own } of held) {
          const now = other.text.split("\n");
          for (const line of own) if (line[0] === "n" && !incoming.includes(line)) expect(now).toContain(line);
          const sides = other.conflicts().flat().flatMap((side) => side?.split("\n") ?? []);
          for (const line of written) if (line[0] === "n" && !incoming.includes(line)) expect([...now, ...sides]).toContain(line);
        }
        for (const [, line, end] of disk.matchAll(/([ln]\d+)(\r\n?|\n)/g)) if (ending.has(line)) expect([line, end]).toEqual([line, ending.get(line)]);
      } else tab.undo();
      for (const { doc, state, dirty } of tabs) if (!dirty) expect(doc.conflicts(state)).toEqual([]);
    }
  }
  expect(settled).toBeGreaterThan(100);
}, 60_000);

it("undoes exactly its own changes in generated texts", async () => {
  let seed = 11;
  const random = (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * below);
  };
  let merged = 0;
  for (let round = 0; round < 3000; round++) {
    const text = Array.from({ length: 20 }, (_, i) => `${i}${["\r\n", "\n"][+!random(4)]}`).join("");
    const [one, two] = await open(text);
    const edit = (tab: Tab, word: string) => {
      for (let i = 1 + random(2); i > 0; i--) {
        const { doc } = tab.state;
        const from = doc.line(1 + random(doc.lines)).from + random(2);
        const to = Math.min(doc.length, from + random(6));
        tab.apply({ changes: { from: Math.min(from, to), to, insert: ["", word, `${word}\n`, `\n${word}\n${word}`][random(4)] } });
      }
    };
    edit(one, "one");
    edit(two, "two");
    await one.save([two]);
    if (two.conflicts().length) continue;
    merged++;
    if (random(2)) await two.sleep();
    while (two.undo());
    expect([two.text, two.dirty]).toEqual([one.text, false]);
  }
  expect(merged).toBeGreaterThan(300);
}, 60_000);
