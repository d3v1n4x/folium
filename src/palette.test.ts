// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { answered, ask, boxOpen, closeBox, matches, openChoice, openPalette } from "./palette";

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {}; // jsdom has none
});
afterEach(() => closeBox());

const input = () => document.querySelector<HTMLInputElement>(".box input")!;
const rows = () => [...document.querySelectorAll(".box li span")].map((row) => row.textContent);
const press = (code: string) =>
  (document.querySelector(".box input") ?? document.querySelector(".box"))!
    .dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true }));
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

it("lists nothing while the search is empty", () => {
  const open = vi.fn();
  openPalette([{ label: "open", hint: "Ctrl+O", run: open }, { label: "theme", run: () => {} }], () => {});
  expect(rows()).toEqual([]);
  press("ArrowDown");
  press("Enter");
  expect(open).not.toHaveBeenCalled();
  expect(boxOpen()).toBe(true);
  type("ope");
  expect(rows()).toEqual(["open"]);
  expect(document.querySelector(".box small")!.textContent).toBe("Ctrl+O");
  type(" ");
  expect(rows()).toEqual([]);
  type("ope");
  press("Enter");
  expect(open).toHaveBeenCalledOnce();
  expect(boxOpen()).toBe(false);
});

it("goes back with Left to the search and its text", () => {
  let searched = "";
  const search = (text = "") =>
    openPalette([{ label: "theme", run: choose }, { label: "open", run: () => {} }], (typed) => (searched = typed), text);
  const picked = vi.fn();
  const choose = () =>
    openChoice(["auto", "dark"].map((label) => ({ label, run: () => picked(label) })), 1, () => {}, () => search(searched));
  search();
  type("the");
  press("Enter");
  expect(rows()).toEqual(["auto", "dark"]);
  expect(document.querySelector(".selected span")!.textContent).toBe("dark");
  press("ArrowLeft");
  expect(input().value).toBe("the");
  expect(rows()).toEqual(["theme"]);
  press("Enter");
  press("Enter");
  expect(picked.mock.calls).toEqual([["dark"]]);
  expect(boxOpen()).toBe(false);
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
