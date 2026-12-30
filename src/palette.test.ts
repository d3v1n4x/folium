// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { helpLines } from "./commands";
import { answered, ask, closeBox, matches, openChoice, openHelp } from "./palette";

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
