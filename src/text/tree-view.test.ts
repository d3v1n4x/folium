// @vitest-environment jsdom
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { UNTITLED } from "../tabs";
import { LIMIT } from "./tree";
import { TextView } from "./view";

let disk: Record<string, string>;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, { path, text }: { path: string; text: string }) =>
    command === "open_text" ? { text: disk[path], encoding: "utf8", hash: disk[path] } : (disk[path] = text),
}));

beforeAll(() => {
  // jsdom has none of these
  Object.defineProperty(document, "fonts", { value: { load: async () => [], ready: Promise.resolve() } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { value: 600 });
  Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
beforeEach(() => document.body.replaceChildren());

const PRETTY = '{\r\n  "a": 1,\r\n  "b": [\r\n    true,\r\n    false\r\n  ],\r\n  "c": "x"\r\n}\r\n';

async function open(path: string, text: string) {
  document.body.replaceChildren();
  disk = { [path]: text };
  const view = await TextView.open(path, (message) => expect.unreachable(message));
  void view.mount(document.body);
  return view;
}
const treeOf = (view: TextView) => view["tree"]!;
const typingIn = (view: TextView) => treeOf(view)["typing"]?.view;
const textOf = (view: TextView) => view["editor"].state.doc.toString();
/** The rows drawn, from top to bottom, the one being edited in brackets. */
const rows = (view: TextView) => [...treeOf(view)["drawn"]].sort(([a], [b]) => a - b).map(([, el]) => {
  const text = (el.querySelector(".cm-content") ?? el).textContent!.replace(/^[▸▾]/, "");
  return el.classList.contains("typing") ? `[${text}]` : text;
});
const current = () => document.querySelector(".row.current")?.textContent?.replace(/^[▸▾]/, "");
const press = (code: string, init: KeyboardEventInit = {}) => {
  const key = code.replace("Key", "");
  const e = new KeyboardEvent("keydown", {
    code, key: key.length === 1 ? key.toLowerCase() : key, keyCode: { Enter: 13, ArrowUp: 38, ArrowDown: 40 }[code] ?? key.charCodeAt(0),
    bubbles: true, cancelable: true, ...init,
  });
  document.activeElement!.dispatchEvent(e);
};
const CTRL = { ctrlKey: true };
/** Walks to the row that starts with a text. */
function go(view: TextView, start: string) {
  view["editor"].dispatch({ selection: { anchor: textOf(view).indexOf(start) } });
}
/** Types over all of the row being edited. */
function type(view: TextView, insert: string) {
  const editor = typingIn(view)!;
  editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert }, selection: { anchor: insert.length }, userEvent: "input.type" });
}
async function saved(view: TextView, path: string) {
  await view.save(false);
  return disk[path];
}

it("walks, folds and unfolds while not typing", async () => {
  const view = await open("a.json", PRETTY);
  expect(rows(view)).toEqual(["{", '"a": 1', '"b": [', "true", "false", '"c": "x"']);
  expect([view.writing, current()]).toEqual([false, "{"]);
  press("ArrowUp");
  press("ArrowDown");
  press("ArrowDown");
  expect(current()).toBe('"b": [');
  press("ArrowLeft");
  expect(rows(view)).toEqual(["{", '"a": 1', '"b": […]', '"c": "x"']);
  press("ArrowDown");
  expect(current()).toBe('"c": "x"');
  press("ArrowUp");
  press("ArrowRight");
  expect(rows(view)).toHaveLength(6);
  expect(view.dirty).toBe(false);
});

it("changes only the bytes of the value that is edited", async () => {
  for (const text of [PRETTY, PRETTY.replace(/\s+/g, "")]) {
    const view = await open("a.json", text);
    go(view, "true");
    press("Enter");
    expect([view.writing, rows(view)[3]]).toEqual([true, "[true]"]);
    type(view, "null");
    expect(await saved(view, "a.json")).toBe(text.replace("true", "null"));
    press("Escape");
    expect([view.writing, rows(view)[3], current()]).toEqual([false, "null", "null"]);
    press("KeyZ", CTRL);
    expect([textOf(view).includes("true"), view.dirty]).toEqual([true, true]);
  }
});

it("edits the whole source of a folded branch, and only the first line of an open one", async () => {
  const view = await open("a.json", PRETTY);
  go(view, '"b"');
  press("Enter");
  expect(rows(view)[2]).toBe('["b": []');
  type(view, '"bb": [');
  expect(rows(view)).toEqual(["{", '"a": 1', '["bb": []', "true", "false", '"c": "x"']);
  press("Escape");
  press("ArrowLeft");
  press("Enter");
  expect(typingIn(view)!.state.doc.toString()).toBe('"bb": [\n    true,\n    false\n  ]');
  type(view, '"b": {"n": 1}');
  press("Escape");
  press("ArrowRight");
  expect(rows(view)).toEqual(["{", '"a": 1', '"b": {', '"n": 1', '"c": "x"']);
  expect(await saved(view, "a.json")).toBe('{\r\n  "a": 1,\r\n  "b": {"n": 1},\r\n  "c": "x"\r\n}\r\n');
});

it("adds rows with Enter, and leaves none that stay empty", async () => {
  const view = await open("a.json", '{\n  "a": 1\n}');
  go(view, '"a"');
  press("Enter");
  press("Enter");
  expect([rows(view), view.dirty]).toEqual([["{", '"a": 1', "[]"], false]);
  type(view, '"b": 2');
  expect(textOf(view)).toBe('{\n  "a": 1,\n  "b": 2\n}');
  press("Enter");
  type(view, '"c": 3');
  press("Enter");
  press("Escape");
  expect(rows(view)).toEqual(["{", '"a": 1', '"b": 2', '"c": 3']);
  // Each row is one step to undo.
  press("KeyZ", CTRL);
  expect(textOf(view)).toBe('{\n  "a": 1,\n  "b": 2\n}');
  go(view, '"a"');
  press("Enter");
  type(view, "");
  press("Escape");
  expect([textOf(view), rows(view)]).toEqual(['{\n  "b": 2\n}', ["{", '"b": 2']]);
});

it("deletes rows with D", async () => {
  const view = await open("a.json", PRETTY);
  go(view, '"b"');
  press("KeyD");
  expect([rows(view), current()]).toEqual([["{", '"a": 1', '"c": "x"'], '"c": "x"']);
  press("KeyD");
  expect(current()).toBe('"a": 1');
  press("KeyD");
  expect([textOf(view), current()]).toEqual(["{}\n", "{}"]);
  for (let i = 0; i < 3; i++) press("KeyZ", CTRL);
  expect([await saved(view, "a.json"), view.dirty]).toEqual([PRETTY, false]);
});

it("deletes only the first line of an open branch that is left empty", async () => {
  const view = await open("a.json", '{"a": [1, [2, 3], 4]}');
  view["editor"].dispatch({ selection: { anchor: 10 } });
  press("Enter");
  type(view, "");
  press("Escape");
  expect(textOf(view)).toBe('{"a": [1,2, 3], 4]}');
  expect(rows(view)).toEqual(["{", '"a": [', "1", "2", "3", "4]"]);
  expect(document.querySelector(".row.broken")!.textContent).toBe("4]");
});

it("goes on typing where an undo changed the text", async () => {
  const view = await open("a.json", PRETTY);
  go(view, "true");
  press("Enter");
  type(view, "0");
  press("Escape");
  go(view, '"c"');
  press("Enter");
  press("KeyZ", CTRL);
  expect([view.writing, rows(view)[3]]).toEqual([true, "[true]"]);
  type(view, "1");
  expect(textOf(view)).toContain("    1,\n    false");
});

it("keeps a row red while it is wrong, and the rest a tree", async () => {
  const view = await open("a.json", PRETTY);
  go(view, "true");
  press("Enter");
  type(view, "tr");
  press("Escape");
  expect(document.querySelector(".row.broken")!.textContent).toBe("tr");
  expect(rows(view)).toHaveLength(6);
  expect(await saved(view, "a.json")).toBe(PRETTY.replace("true", "tr"));
});

it("shows coloured source while there is no tree in the text", async () => {
  const view = await open("a.json", "hello world");
  expect(view["tree"]).toBeUndefined();
  press("Enter");
  view["editor"].dispatch({ changes: { from: 0, to: 11, insert: '{"a": 1}' } });
  expect(view["tree"]).toBeUndefined();
  press("Escape");
  expect(rows(view)).toEqual(["{", '"a": 1']);
  expect((await open("a.json", `"${"x".repeat(LIMIT)}"`))["tree"]).toBeUndefined();
  expect((await open("a.txt", "{}"))["tree"]).toBeUndefined();
});

it("turns into a tree when a new file is saved as JSON, and goes on typing", async () => {
  disk = {};
  const view = await TextView.open(UNTITLED, (message) => expect.unreachable(message));
  void view.mount(document.body);
  view.type();
  view["editor"].dispatch({ changes: { from: 0, insert: '{"a": 1}' }, selection: { anchor: 6 } });
  await view.saveAs("b.json");
  expect([view.writing, rows(view), disk["b.json"]]).toEqual([true, ["{", '["a": 1]'], '{"a": 1}']);
  type(view, '"a": 2');
  expect(textOf(view)).toBe('{"a": 2}');
});

it("replaces in the tree, one match or all, also in folded branches", async () => {
  const view = await open("a.json", '{"a": "x", "b": ["x", "y x"]}');
  go(view, '"b"');
  press("ArrowLeft");
  view.find("x", () => {});
  await view["searched"];
  view.replace("z");
  expect(rows(view)).toEqual(["{", '"a": "z"', '"b": [', '"x"', '"y x"']);
  await view.replaceAll("w");
  expect(rows(view)).toEqual(["{", '"a": "z"', '"b": [', '"w"', '"y w"']);
  view.endFind();
  press("KeyZ", CTRL);
  expect(textOf(view)).toBe('{"a": "z", "b": ["x", "y x"]}');
});

it("starts an empty file with its first row", async () => {
  const view = await open("a.json", "");
  press("Enter");
  type(view, "{}");
  press("Enter");
  type(view, '"a": 1');
  expect(textOf(view)).toBe('{\n  "a": 1\n}');
});

it("renames an element in both its tags", async () => {
  const view = await open("a.xml", '<a x="1">\n  <b>t</b>\n</a>\n');
  expect(rows(view)).toEqual(["<a>", 'x="1"', "<b>t</b>"]);
  press("Enter");
  expect(rows(view)).toEqual(['[<a x="1">]', 'x="1"', "<b>t</b>"]);
  for (const typed of ["<", "<n", '<n x="2">']) type(view, typed);
  press("Escape");
  expect([textOf(view), rows(view)[1]]).toEqual(['<n x="2">\n  <b>t</b>\n</n>\n', 'x="2"']);
});

it("unfolds a branch with a match, and marks it", async () => {
  const view = await open("a.json", PRETTY);
  go(view, '"b"');
  press("ArrowLeft");
  let status = "";
  view.find("false", (text) => (status = text));
  await vi.waitFor(() => expect(status).toBe("1 / 1"));
  expect(document.querySelector(".match.current")!.textContent).toBe("false");
  view.endFind();
  expect(document.querySelector(".match")).toBeNull();
});

it("selects and copies the source", async () => {
  const view = await open("a.json", PRETTY);
  press("KeyA", CTRL);
  expect(view.selectedText()).toBe(PRETTY.replace(/\r/g, ""));
  expect(document.querySelectorAll(".row .selected").length).toBeGreaterThan(5);
});

it("wakes up with its changes, folds and undo", async () => {
  let view = await open("a.json", PRETTY);
  go(view, '"b"');
  press("ArrowLeft");
  go(view, '"a"');
  press("Enter");
  type(view, '"a": 10');
  const { history } = view;
  const changes = await view.draft();
  view.close();
  view = await TextView.open("a.json", () => {}, changes);
  view.history = history;
  void view.mount(document.body);
  expect(rows(view)).toEqual(["{", '"a": 10', '"b": […]', '"c": "x"']);
  press("KeyZ", CTRL);
  expect([rows(view)[1], view.dirty]).toEqual(['"a": 1', false]);
});
