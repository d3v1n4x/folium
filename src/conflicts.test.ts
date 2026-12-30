// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { openConflicts } from "./conflicts";
import type { Conflict } from "./merge";
import { ask, closeBox, modal } from "./palette";

beforeAll(() => {
  // jsdom has none of these
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
});
afterEach(() => closeBox());

const note = (local: string | null, incoming: string | null): Conflict => ({ local, incoming, typed: "text" });
const box = () => document.querySelector<HTMLElement>(".box.conflicts")!;
const area = () => document.querySelector("textarea");
const press = (code: string, init: KeyboardEventInit = {}) =>
  (area() ?? box()).dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true, ...init }));
const ctrl = (code: string) => press(code, { ctrlKey: true });
/** A row as "tick local | result | incoming", the selected one with > before it. */
const rows = () => [...box().querySelectorAll("li")].map((row) => {
  const [tick, ...sides] = [...row.querySelectorAll("span")].map((cell) => cell.textContent);
  return (row.classList.contains("selected") ? ">" : "") + tick + sides.join(" | ");
});
const open = (...conflicts: Conflict[]) => openConflicts(conflicts, () => {});

it("shows what differs, starting from local, with a caption only where one is given", async () => {
  const done = open({ ...note("mine", null), caption: "the words" }, note("", "theirs"));
  expect(box().firstElementChild!.textContent).toBe("localresultincoming");
  expect(rows()).toEqual([">mine | mine | deleted", "empty | empty | theirs"]);
  expect([...box().querySelectorAll("small")].map((caption) => caption.textContent)).toEqual(["the words"]);
  expect(modal()).toBe(true);
  press("Escape");
  expect(await done).toBeNull();
  expect(modal()).toBe(false);
});

it("walks with Up/Down and a click, takes a side with Left/Right and accepts with Enter", async () => {
  const done = open(note("a", "b"), note("c", "d"), note("e", "f"));
  press("ArrowRight");
  press("Enter");
  expect(rows()).toEqual(["✓a | b | b", ">c | c | d", "e | e | f"]);
  press("ArrowUp");
  press("ArrowUp");
  expect(rows()[2]).toBe(">e | e | f");
  press("ArrowRight");
  press("ArrowLeft");
  press("Enter"); // the last one: the cursor stays
  expect(rows()).toEqual(["✓a | b | b", "c | c | d", ">✓e | e | f"]);
  box().querySelectorAll("li")[1].click();
  press("NumpadEnter");
  ctrl("KeyS");
  expect(await done).toEqual(["incoming", "local", "local"]);
  expect(document.querySelector(".box")).toBeNull();
});

it("goes to the first conflict that is not accepted instead of saving", () => {
  void open(note("a", "b"), note("c", "d"), note("e", "f"));
  press("Enter");
  press("ArrowDown");
  press("Enter");
  ctrl("KeyS");
  expect(rows()).toEqual(["✓a | a | b", ">c | c | d", "✓e | e | f"]);
});

it("asks to accept again an accepted result that is changed", async () => {
  const done = open(note("a", "b"));
  press("Enter");
  press("ArrowLeft"); // already local
  expect(rows()).toEqual([">✓a | a | b"]);
  press("ArrowRight");
  ctrl("KeyS");
  expect(rows()).toEqual([">a | b | b"]);
  press("Enter");
  ctrl("KeyS");
  expect(await done).toEqual(["incoming"]);
});

it("accepts one side for all that are left", async () => {
  const done = open(note("a", "b"), note("c", "d"), note("e", "f"));
  press("Enter");
  ctrl("ArrowRight");
  expect(rows()).toEqual(["✓a | a | b", ">✓c | d | d", "✓e | f | f"]);
  ctrl("KeyS");
  expect(await done).toEqual(["local", "incoming", "incoming"]);
  const other = open(note("a", "b"), note("c", "d"));
  ctrl("ArrowLeft");
  ctrl("KeyS");
  expect(await other).toEqual(["local", "local"]);
});

it("types a result: Ctrl+Enter confirms, Esc drops it, and it still has to be accepted", async () => {
  const done = open(note("a", "b"), note(null, "gone"));
  press("KeyE", { key: "e" });
  expect(area()!.value).toBe("a");
  expect(document.activeElement).toBe(area());
  area()!.value = "x";
  press("Escape");
  expect(rows()[0]).toBe(">a | a | b");
  expect(document.activeElement).toBe(box());
  press("KeyE");
  area()!.value = "x\n y";
  press("Enter"); // a new line
  press("ArrowDown"); // moves in the text
  box().querySelectorAll("li")[1].click();
  ctrl("KeyS");
  expect(area()).not.toBeNull();
  ctrl("Enter");
  expect(rows()[0]).toBe(">a | x\n y | b");
  press("Enter");
  press("KeyE"); // deleted here: starts from the other side
  expect(area()!.value).toBe("gone");
  ctrl("Enter");
  press("Enter");
  ctrl("KeyS");
  expect(await done).toEqual([{ text: "x\n y" }, { text: "gone" }]);
});

it("cuts a side that is too long to be drawn, which cannot be typed then", async () => {
  const long = "x".repeat(30_000);
  const done = open(note(long, "short"));
  const [local, , incoming] = rows()[0].split(" | ");
  expect([local, incoming]).toEqual([`>${"x".repeat(20_000)}…`, "short"]);
  press("KeyE");
  expect(area()).toBeNull();
  press("ArrowRight");
  press("KeyE");
  expect(area()!.value).toBe("short");
  press("Escape");
  press("ArrowLeft");
  press("Enter");
  ctrl("KeyS");
  expect(await done).toEqual(["local"]);
});

it("types names that are neither empty nor in more lines, and no result that can only take a side", async () => {
  const done = open({ local: "A\nB", incoming: null, typed: "names" }, { local: "first", incoming: "after A", typed: false });
  press("KeyE");
  expect(press("Enter")).toBe(false); // no new line
  for (const wrong of ["A", "A\n ", "A\nB\nC"]) {
    area()!.value = wrong;
    ctrl("Enter");
    expect(area()).not.toBeNull();
  }
  area()!.value = "A\nZ";
  ctrl("Enter");
  press("Enter");
  press("KeyE");
  expect(area()).toBeNull();
  press("Enter");
  ctrl("KeyS");
  expect(await done).toEqual([{ text: "A\nZ" }, "local"]);
});

it("ignores held keys, except to walk", () => {
  void open(note("a", "b"), note("c", "d"));
  press("Enter", { repeat: true });
  press("ArrowRight", { ctrlKey: true, repeat: true });
  press("KeyS", { ctrlKey: true, repeat: true });
  press("ArrowDown", { repeat: true });
  expect(rows()).toEqual(["a | a | b", ">c | c | d"]);
});

it("keeps the keyboard, and waits for the question on screen", async () => {
  const answer = ask("Save?", ["Save"], () => {});
  void open(note("a", "b"));
  expect(box()).toBeNull();
  closeBox();
  expect(await answer).toBeNull();
  await vi.waitFor(() => expect(box()).not.toBeNull());
  const other = document.body.appendChild(document.createElement("input"));
  other.focus();
  await Promise.resolve();
  expect(document.activeElement).toBe(box());
  press("KeyE");
  other.focus();
  await Promise.resolve();
  expect(document.activeElement).toBe(area());
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); // a click outside
  expect(box().isConnected).toBe(true);
  other.remove();
});
