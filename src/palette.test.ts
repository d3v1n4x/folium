// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { helpLines } from "./commands";
import { answered, ask, closeBox, matches, openChoice, openHelp, openList } from "./palette";

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {}; // jsdom has none
});
afterEach(() => closeBox());

const input = () => document.querySelector<HTMLInputElement>(".box input")!;
const rows = () => [...document.querySelectorAll(".box li span")].map((row) => row.textContent);
const help = () => document.querySelector(".box pre")!;
const press = (code: string, init: KeyboardEventInit = {}) =>
  (document.querySelector(".box input") ?? document.querySelector(".box"))!
    .dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true, ...init }));
const type = (text: string) => {
  input().value = text;
  input().dispatchEvent(new Event("input"));
};

it("filters by words in any order and case", () => {
  expect(matches("", "open")).toBe(true);
  expect(matches("PAGE go", "go to page")).toBe(true);
  expect(matches("đề thi", "ĐỀ THI toán.pdf")).toBe(true);
  expect(matches("de", "đề.pdf")).toBe(false);
  expect(matches("é".normalize("NFD"), "é".normalize("NFC"))).toBe(true);
});

it("shows the help as plain text, filtered by what is typed", () => {
  openHelp(helpLines(), () => {});
  expect(help().textContent).toBe(helpLines().join("\n"));
  expect(help().children.length).toBe(0);
  type("page FIRST");
  expect(help().textContent).toMatch(/^Home +first page$/);
  press("Enter");
  (help() as HTMLElement).click();
  expect(help().isConnected).toBe(true);
  type("nothing like this");
  expect(help().textContent).toBe("");
});

it("closes the help with Esc or a new press of Ctrl+/", () => {
  const closed = vi.fn();
  openHelp([], closed);
  press("Escape");
  openHelp([], closed);
  press("Slash", { ctrlKey: true, repeat: true }); // still held from opening it
  expect(document.querySelector(".box")).not.toBeNull();
  press("Slash", { ctrlKey: true });
  expect(document.querySelector(".box")).toBeNull();
  expect(closed).toHaveBeenCalledTimes(2);
});

it("picks from a list, starting on the current value, where Left does nothing", () => {
  const picked = vi.fn();
  openChoice(["auto", "dark"].map((label) => ({ label, run: () => picked(label) })), 1, () => {});
  press("ArrowLeft");
  expect(rows()).toEqual(["auto", "dark"]);
  press("Enter");
  expect(picked.mock.calls).toEqual([["dark"]]);
  expect(document.querySelector(".box")).toBeNull();
});

it("keeps a question open on Left", () => {
  void ask("Save?", ["Save", "Discard"], () => {});
  press("ArrowLeft");
  expect(rows()).toEqual(["Save", "Discard"]);
});

it("lets others wait for a question to be answered", async () => {
  let free = false;
  void ask("Save?", ["Save"], () => {});
  const waiting = answered().then(() => (free = true));
  await Promise.resolve();
  expect(free).toBe(false);
  closeBox();
  await waiting;
  expect(free).toBe(true);
});

it("asks one question after another", async () => {
  const question = () => document.querySelector(".box p")?.textContent;
  const answers = ["First?", "Second?", "Third?"].map((q) => ask(q, ["Yes", "No"], () => {}));
  expect(question()).toBe("First?");
  press("Enter");
  expect(await answers[0]).toBe(0);
  await vi.waitFor(() => expect(question()).toBe("Second?"));
  press("Escape");
  expect(await answers[1]).toBeNull();
  await vi.waitFor(() => expect(question()).toBe("Third?"));
  press("ArrowDown");
  press("Enter");
  expect(await answers[2]).toBe(1);
});

it("keeps the keyboard in a question", async () => {
  const other = document.body.appendChild(document.createElement("input"));
  void ask("Save?", ["Save"], () => {});
  other.focus();
  await Promise.resolve();
  expect(document.activeElement).toBe(document.querySelector(".box"));
  closeBox();
  other.focus();
  await Promise.resolve();
  expect(document.activeElement).toBe(other);
  other.remove();
});

/** `count` highlights, the texts asked for and what was done to them. */
function marks(count: number) {
  const log = { asked: new Set<number>(), gone: [] as number[], removed: [] as number[], closed: vi.fn() };
  openList(Array.from({ length: count }, (_, i) => ({
    text: async () => (log.asked.add(i), `text ${i}`),
    note: i % 2 ? `note\n${i}` : "",
    go: () => log.gone.push(i),
    remove: () => log.removed.push(i),
  })), log.closed);
  return log;
}
const selected = async () => {
  await Promise.resolve(); // the texts arrive
  return document.querySelector(".box li.selected")?.textContent;
};
const times = (n: number, code: string) => {
  for (let i = 0; i < n; i++) press(code);
};

it("starts the highlight list on the first row, with only the rows and texts around the visible ones", async () => {
  const log = marks(500);
  expect(await selected()).toBe("text 0");
  expect(rows().length).toBeLessThan(20);
  times(7, "ArrowDown");
  expect(await selected()).toBe("text 7note 7");
  expect(rows().length).toBeLessThan(20);
  expect(Math.max(...log.asked)).toBeLessThan(30);
  press("Enter");
  expect(log.gone).toEqual([7]);
  expect(document.querySelector(".box")).toBeNull();
});

it("deletes with D, keeping the cursor in place, and closes after the last one", async () => {
  const log = marks(3);
  press("ArrowDown");
  press("KeyD", { key: "đ" });
  press("KeyD", { repeat: true });
  press("KeyD", { ctrlKey: true });
  expect(log.removed).toEqual([1]);
  expect(await selected()).toBe("text 2");
  press("KeyD"); // the last row: the cursor goes to the one before
  expect(await selected()).toBe("text 0");
  expect(log.closed).not.toHaveBeenCalled();
  press("KeyD");
  expect(log.removed).toEqual([1, 2, 0]);
  expect(log.closed).toHaveBeenCalledOnce();
  expect(document.querySelector(".box")).toBeNull();
});
