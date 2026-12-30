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
  Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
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

it("wakes up with what the file got meanwhile, and its conflicts", async () => {
  let view = await open();
  type(view, "x");
  const changes = await view.draft();
  disk["a.txt"] = "một\r\nhai\nba\r\nbốn\r\n";
  view = await open("a.txt", changes);
  expect([textOf(view), view.dirty, await view.conflicts()]).toEqual(["xmột\nhai\nba\nbốn\n", true, []]);
  await view.save(false);
  expect(disk["a.txt"]).toBe("xmột\r\nhai\nba\r\nbốn\r\n");
  disk["a.txt"] = "theirs\r\nhai\nba\r\n!\r\n";
  view = await open("a.txt", changes);
  expect(textOf(view)).toBe("xmột\nhai\nba\n!\n");
  expect(await view.conflicts()).toEqual([{ local: "xmột", incoming: "theirs", caption: undefined, typed: "text" }]);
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

/** Another tab puts this text into the file, which the first one takes over. */
async function saveElsewhere(view: TextView, path: string, change: (text: string) => string) {
  const other = await TextView.open(path, (message) => expect.unreachable(message));
  const text = textOf(other);
  editorOf(other).dispatch({ changes: { from: 0, to: text.length, insert: change(text) } });
  await other.save(false);
  await view.takeOver(other);
  other.close();
}

it("takes over what another tab saved, typing or not, and undoes only its own changes", async () => {
  const dirty = vi.spyOn(TextView, "onDirty");
  const view = await open();
  view.type();
  type(view, "x");
  dirty.mockClear();
  await saveElsewhere(view, "a.txt", (text) => text.replace("ba", "ba\nbốn"));
  expect([textOf(view), view.dirty, view.writing]).toEqual(["xmột\nhai\nba\nbốn\n", true, true]);
  press("KeyZ", CTRL);
  press("KeyZ", CTRL);
  expect([textOf(view), view.dirty]).toEqual(["một\nhai\nba\nbốn\n", false]);
  // Its own change becomes that of the file.
  press("KeyY", CTRL);
  await saveElsewhere(view, "a.txt", (text) => `x${text}`);
  expect([view.dirty, await view.conflicts()]).toEqual([false, []]);
});

it("follows a place noted before other lines came above it", async () => {
  disk["a.txt"] = "một\nhai\nba\nbốn";
  const view = await open();
  const place = { ...view.place(), page: 2, part: 0.5 };
  await saveElsewhere(view, "a.txt", (text) => `0\n00\n${text}`);
  await saveElsewhere(view, "a.txt", (text) => text.replace("0\n", ""));
  expect(view.follow(place)).toEqual({ ...place, page: 3 });
  expect(view.follow(place)).toEqual(place);

  type(view, "x");
  const changes = await view.draft();
  await saveElsewhere(view, "a.txt", (text) => text.replace("hai", "hai\n!"));
  view.close();
  expect((await open("a.txt", changes)).follow({ ...place, page: 4, part: 0 })).toEqual({ ...place, page: 5, part: 0 });
});

it("wakes up with the same branches folded after other rows came above them", async () => {
  disk["a.json"] = '{\n  "a": 1,\n  "b": {\n    "c": 2\n  },\n  "d": 3\n}\n';
  let view = await open("a.json");
  view["tree"]!.folds = [textOf(view).indexOf('"b"')];
  type(view, "4", textOf(view).indexOf("3"));
  const [changes, { history }] = [await view.draft(), view];
  await saveElsewhere(view, "a.json", (text) => text.replace("{", '{\n  "n": null,'));
  view.close();
  view = await open("a.json", changes);
  view.history = history;
  expect(view["tree"]!.folds).toEqual([textOf(view).indexOf('"b"')]);
});

it("is not left with a place behind the end when the text gets shorter off screen", async () => {
  disk["a.json"] = JSON.stringify(Array.from({ length: 50 }, (_, i) => i), null, 1);
  for (const path of ["a.txt", "a.json"]) {
    disk["a.txt"] = "x\n".repeat(50);
    const view = await open(path);
    view["goto"](textOf(view).length);
    view.unmount();
    await saveElsewhere(view, path, () => "[1]");
    expect([textOf(view), view.place().page]).toEqual(["[1]", 0]);
  }
});

it("searches again in what it took over", async () => {
  const view = await open();
  let status = "";
  view.find("a", (text) => (status = text));
  await vi.waitFor(() => expect(status).toBe("1 / 2"));
  view.findStep(1);
  await saveElsewhere(view, "a.txt", (text) => `a a\n${text}`);
  await vi.waitFor(() => expect(status).toBe("4 / 4")); // the current match stays the same one
  view.endFind();
  await saveElsewhere(view, "a.txt", (text) => `a a\n${text}`);
  expect(status).toMatch(/ 4$/);
});

it("keeps the formatted views up to date", async () => {
  disk["a.md"] = "một\n\nhai\n";
  const md = await open("a.md");
  await saveElsewhere(md, "a.md", (text) => `# đầu\n\n${text}`);
  expect(editorOf(md).contentDOM.querySelector(".tok-heading")?.textContent).toBe("đầu");

  disk["a.json"] = '{\n  "a": 1,\n  "b": {\n    "c": 2\n  },\n  "d": 3\n}\n';
  const json = await open("a.json");
  const rows = () => json["tree"]!.rows.map(({ from, head }) => textOf(json).slice(from, head));
  editorOf(json).dispatch({ selection: { anchor: textOf(json).indexOf('"d"') } });
  json.type();
  type(json, "4", textOf(json).indexOf("3"));
  await saveElsewhere(json, "a.json", (text) => text.replace('"a": 1', '"a": 1,\n  "n": null'));
  expect(rows()).toEqual(["{", '"a": 1', '"n": null', '"b": {', '"c": 2', '"d": 43'].map((row) => expect.stringContaining(row)));
  expect([json.writing, json.dirty]).toEqual([true, true]);
  const { state } = editorOf(json);
  expect(state.doc.lineAt(state.selection.main.head).text).toContain('"d": 43');
});
