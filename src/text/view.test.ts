// @vitest-environment jsdom
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { commandFor } from "../commands";
import { TextView } from "./view";

/** The files on disk. */
let disk: Record<string, string>;
const hash = (text: string) => `#${text}`;
const backend: Record<string, (args: any) => unknown> = {
  open_text: ({ path }) => {
    if (!(path in disk)) throw "not found";
    return { text: disk[path], encoding: "utf8", hash: hash(disk[path]) };
  },
  save_text: (file) => {
    if (!file.force && hash(disk[file.path]) !== file.hash) throw "changed";
    disk[file.path] = file.text;
    return hash(file.text);
  },
};
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (command: string, args: unknown) => backend[command](args) }));

beforeAll(() => {
  // jsdom has none of these
  Object.defineProperty(document, "fonts", { value: { load: async () => [], ready: Promise.resolve() } });
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
beforeEach(() => {
  document.body.replaceChildren();
  disk = { "a.txt": "một\r\nhai\nba\r\n" };
});

const open = async (path = "a.txt", draft?: string) => {
  const view = await TextView.open(path, (message) => expect.unreachable(message), draft);
  void view.mount(document.body);
  return view;
};
const editorOf = (view: TextView) => view["editor"];
const textOf = (view: TextView) => editorOf(view).state.doc.toString();
const type = (view: TextView, insert: string, at = 0) =>
  editorOf(view).dispatch({ changes: { from: at, insert }, userEvent: "input.type" });
const CTRL = { ctrlKey: true };
const press = (code: string, init: KeyboardEventInit = {}, on = document.activeElement!) => {
  const key = code.replace("Key", "");
  const e = new KeyboardEvent("keydown", {
    code, key: key.length === 1 ? key.toLowerCase() : key, keyCode: key.charCodeAt(0), bubbles: true, cancelable: true, ...init,
  });
  on.dispatchEvent(e);
  return e;
};
/** What the key does in the app: the title of a command, if it is one now. */
const command = (view: TextView, code: string, init = {}) =>
  commandFor({ code, ctrlKey: false, altKey: false, shiftKey: false, ...init }, view.writing)?.title;

it("opens not typing; Enter starts it and Esc stops it", async () => {
  const view = await open();
  const { contentDOM, scrollDOM } = editorOf(view);
  const editable = () => contentDOM.getAttribute("contenteditable");
  expect([view.writing, editable(), document.activeElement === scrollDOM]).toEqual([false, "false", true]);
  expect([command(view, "KeyT"), command(view, "Home"), command(view, "ArrowLeft")]).toEqual(["theme", "first page", "previous page"]);

  expect(press("Enter").defaultPrevented).toBe(true); // it is not typed
  expect([view.writing, editable(), document.activeElement === scrollDOM]).toEqual([true, "true", false]);
  for (const code of ["KeyT", "Home", "ArrowLeft", "KeyD"]) expect(command(view, code)).toBeUndefined();
  expect(command(view, "KeyS", CTRL)).toBe("save");
  expect(command(view, "ArrowLeft", { altKey: true })).toBe("back");
  expect(command(view, "KeyW", { ...CTRL, shiftKey: true })).toBe("close all tabs");

  press("Escape", {}, contentDOM);
  expect([view.writing, editable(), document.activeElement === scrollDOM]).toEqual([false, "false", true]);
  expect(textOf(view)).toBe("một\nhai\nba\n");
});

it("starts typing on a click, but not at the end of a selection", async () => {
  const view = await open();
  const click = () => editorOf(view).contentDOM.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  editorOf(view).dispatch({ selection: { anchor: 0, head: 3 } });
  click();
  expect([view.writing, view.selectedText()]).toEqual([false, "một"]);
  editorOf(view).dispatch({ selection: { anchor: 1 } });
  click();
  expect([view.writing, view.selectedText()]).toEqual([true, null]);
});

it("opens the address behind a formatted link with Ctrl+click only", async () => {
  const opened = vi.fn();
  backend.open_link = ({ url }) => opened(url);
  disk["a.md"] = "[**một**](https://a.vn/x)";
  const view = await open("a.md");
  const click = (init = {}) =>
    editorOf(view).contentDOM.querySelector(".md-link *")!.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  click(CTRL);
  expect([opened.mock.calls, view.writing]).toEqual([[["https://a.vn/x"]], false]);
  click();
  expect([opened.mock.calls.length, view.writing]).toEqual([1, true]);
});

it("undoes, redoes and selects all, typing or not", async () => {
  const view = await open();
  for (const typing of [false, true]) {
    if (typing) view["type"]();
    editorOf(view).contentDOM.focus();
    view.focus();
    type(view, "x");
    press("KeyZ", CTRL);
    expect([textOf(view)[0], view.dirty]).toEqual(["m", false]);
    press("KeyY", CTRL);
    expect([textOf(view)[0], view.dirty]).toEqual(["x", true]);
    press("KeyA", CTRL);
    expect(view.selectedText()).toBe(textOf(view));
    press("KeyZ", CTRL);
  }
});

it("saves the text with its line breaks, and asks before it overwrites another program", async () => {
  const dirty = vi.spyOn(TextView, "onDirty");
  const view = await open();
  await view.save(false);
  type(view, "0\n");
  type(view, "1");
  expect([view.dirty, dirty.mock.calls.length]).toEqual([true, 1]);
  await view.save(false);
  expect([disk["a.txt"], view.dirty, dirty.mock.calls.length]).toEqual(["10\r\nmột\r\nhai\nba\r\n", false, 2]);
  type(view, "2");
  disk["a.txt"] = "theirs";
  await expect(view.save(false)).rejects.toBe("changed");
  expect([disk["a.txt"], view.dirty]).toEqual(["theirs", true]);
  await view.save(true);
  expect([disk["a.txt"], view.dirty]).toEqual(["210\r\nmột\r\nhai\nba\r\n", false]);
});

it("keeps what is typed during a save as unsaved", async () => {
  const view = await open();
  type(view, "a");
  const saving = view.save(false);
  type(view, "b");
  await saving;
  expect([disk["a.txt"].slice(0, 2), view.dirty]).toEqual(["am", true]);
});

it("wakes up with its unsaved changes and the undo history", async () => {
  let view = await open();
  // Takes the odd line break away too.
  editorOf(view).dispatch({ changes: { from: 3, to: 8, insert: "!" }, userEvent: "input.paste" });
  editorOf(view).dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.paste" });
  editorOf(view).dispatch({ selection: { anchor: 2 } });
  const changes = await view.draft();
  view.close();

  view = await open("a.txt", changes);
  expect([textOf(view), view.dirty, view.writing]).toEqual(["xmột!ba\n", true, false]);
  expect(editorOf(view).state.selection.main.head).toBe(2);
  press("KeyZ", CTRL);
  press("KeyZ", CTRL);
  expect([textOf(view), view.dirty]).toEqual(["một\nhai\nba\n", false]);
  press("KeyY", CTRL);
  await view.save(false);
  press("KeyZ", CTRL);
  await view.save(false);
  expect(disk["a.txt"]).toBe("một\r\nhai\nba\r\n");
});

it("wakes up over a file that was changed meanwhile, and asks when saving", async () => {
  let view = await open();
  type(view, "x");
  const changes = await view.draft();
  disk["a.txt"] = "theirs";
  view = await open("a.txt", changes);
  expect([textOf(view)[0], view.dirty]).toEqual(["x", true]);
  await expect(view.save(false)).rejects.toBe("changed");
  // The same change was saved by another tab.
  disk["a.txt"] = "xmột\r\nhai\nba\r\n";
  expect((await open("a.txt", changes)).dirty).toBe(false);
  delete disk["a.txt"];
  await expect(TextView.open("a.txt", () => {}, changes)).rejects.toBe("not found");
});

it("can still undo after sleeping without unsaved changes", async () => {
  let view = await open();
  type(view, "x");
  await view.save(false);
  const { history } = view;
  view.close();
  view = await open();
  view.history = history;
  expect(view.dirty).toBe(false);
  press("KeyZ", CTRL);
  expect([textOf(view)[0], view.dirty]).toEqual(["m", true]);

  // Not when it is another text now.
  disk["a.txt"] = "theirs";
  view = await open();
  view.history = history;
  press("KeyZ", CTRL);
  expect([textOf(view), view.dirty]).toEqual(["theirs", false]);
});

it("splits and joins a huge line", async () => {
  const long = "ab ".repeat(50_000);
  disk["a.txt"] = long;
  const view = await open();
  view.type();
  editorOf(view).dispatch({ selection: { anchor: 70_000 } });
  press("Enter");
  expect(textOf(view)).toBe(`${long.slice(0, 70_000)}\n${long.slice(70_000)}`);
  expect(editorOf(view).state.selection.main.head).toBe(70_001);
  press("KeyZ", CTRL);
  expect([textOf(view) === long, view.dirty, view.writing]).toEqual([true, false, true]);
});

it("searches like in the other files", async () => {
  disk["a.txt"] = Array.from({ length: 2500 }, (_, i) => (i % 1000 === 500 ? "ĐỌC  sách đọc" : "x")).join("\n");
  const view = await open();
  let status = "";
  view.find("đọc", (text) => (status = text));
  await vi.waitFor(() => expect(status).toBe("1 / 4"));
  view.findStep(-1);
  expect(status).toBe("4 / 4");
  const { state } = editorOf(view);
  expect(state.doc.lineAt(state.selection.main.head).number).toBe(1501);
  view.find("doc", (text) => (status = text));
  await vi.waitFor(() => expect(status).toBe("0 / 0"));
  view.endFind();
});
