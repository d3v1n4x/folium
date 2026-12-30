// @vitest-environment jsdom
import { undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { UNTITLED } from "../tabs";
import { follow, replacing } from "./replace";
import { TextView } from "./view";

let disk: Record<string, string>;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, { path, text }: { path: string; text: string }) => {
    if (command === "save_text") disk[path] = text;
    return { text: disk[path], encoding: "utf8", hash: "" };
  },
}));

beforeAll(() => {
  // jsdom has none of these
  Object.defineProperty(document, "fonts", { value: { load: async () => [], ready: Promise.resolve() } });
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
beforeEach(() => document.body.replaceChildren());

const open = async (text: string) => {
  disk = { "a.txt": text };
  const view = await TextView.open("a.txt", (message) => expect.unreachable(message));
  void view.mount(document.body);
  return view;
};
const textOf = (view: TextView) => view["editor"].state.doc.toString();
/** Searches to the end; returns what the box says at any time. */
const find = async (view: TextView, query: string) => {
  let status = "";
  view.find(query, (text) => (status = text));
  await view["searched"];
  return () => status;
};

it("moves the other matches along, also those next to the replaced one", () => {
  const state = EditorState.create({ doc: "abababab" });
  const at = (from: number) => ({ from, to: from + 2 });
  for (const insert of ["", "x", "long one"]) {
    const others = [at(0), at(2), at(6)];
    const change = replacing(state, [at(4)], insert);
    follow(others, change.changes);
    expect(change.state.doc.toString()).toBe(`abab${insert}ab`);
    expect(others.map(({ from, to }) => change.state.sliceDoc(from, to))).toEqual(["ab", "ab", "ab"]);
  }
});

it("replaces one match after another, each one step to undo", async () => {
  const view = await open("Đọc đọc\r\nsách đọc\r\n");
  const status = await find(view, "đọc");
  view.findStep(1);
  expect(status()).toBe("2 / 3");
  view.replace("$& xem");
  expect([textOf(view), status()]).toEqual(["Đọc $& xem\nsách đọc\n", "2 / 2"]);
  view.replace("");
  expect([textOf(view), status()]).toEqual(["Đọc $& xem\nsách \n", "1 / 1"]); // round to the first one
  undo(view["editor"]);
  expect(textOf(view)).toBe("Đọc $& xem\nsách đọc\n");
  undo(view["editor"]);
  expect([textOf(view), view.dirty]).toEqual(["Đọc đọc\nsách đọc\n", false]);
});

it("replaces each match once when the replacement has the searched text", async () => {
  const view = await open("aa a");
  const status = await find(view, "a");
  expect(status()).toBe("1 / 3");
  for (let i = 0; i < 5; i++) view.replace("aa");
  expect([textOf(view), status()]).toEqual(["aaaa aa", "0 / 0"]);
});

it("replaces all in one step, leaving the line breaks as they were", async () => {
  const lines = Array.from({ length: 12000 }, (_, i) => (i % 4000 ? "x" : "ab ab"));
  const view = await open(lines.join("\r\n") + "\nab\r\n");
  let status = "";
  view.find("AB", (text) => (status = text));
  await view.replaceAll("abab"); // waits until every match is found
  expect(status).toBe("0 / 0");
  const all = lines.join("\r\n").replace(/ab/g, "abab") + "\nabab\r\n";
  await view.save(false);
  expect(disk["a.txt"]).toBe(all);
  undo(view["editor"]);
  await view.save(false);
  expect(disk["a.txt"]).toBe(lines.join("\r\n") + "\nab\r\n");
});

it("replaces what is left, and nothing once the search is over", async () => {
  const view = await open("a a a");
  await find(view, "a");
  view.replace("aa");
  await view.replaceAll("b");
  expect(textOf(view)).toBe("aa b b");
  await view.replaceAll("c");
  view.replace("c");
  await find(view, "b");
  const late = view.replaceAll("c");
  view.endFind();
  await late;
  view.replace("c");
  expect(textOf(view)).toBe("aa b b");
});

it("starts empty without a file, and goes on as the file it is saved to", async () => {
  disk = {};
  const view = await TextView.open(UNTITLED, (message) => expect.unreachable(message));
  void view.mount(document.body);
  view.type();
  expect([textOf(view), view.dirty, view.writing]).toEqual(["", false, true]);
  view["editor"].dispatch({ changes: { from: 0, insert: "# một\nhai" } });
  const marked = () => document.querySelector(".tok-heading") !== null;
  expect([view.dirty, marked()]).toEqual([true, false]);
  await view.saveAs("b.md");
  expect(disk).toEqual({ "b.md": "# một\r\nhai" });
  expect([view.dirty, view.writing, marked()]).toEqual([false, true, true]);
  undo(view["editor"]);
  await view.save(false);
  expect(disk).toEqual({ "b.md": "" });
});
