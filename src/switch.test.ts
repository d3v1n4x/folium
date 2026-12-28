// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { answered, ask, boxOpen, closeBox, openSwitch } from "./palette";

afterEach(() => closeBox());

function open(on = false, chosen = 0) {
  const onChange = vi.fn();
  const onClose = vi.fn();
  openSwitch("effect", ["snow", "rain"], on, chosen, onChange, onClose);
  const box = document.querySelector<HTMLElement>(".box")!;
  const rows = () => [...box.querySelectorAll("li")];
  const shown = () => rows().filter((row) => !row.hidden).map((row) => row.textContent);
  const marked = () => rows().slice(1).filter((row) => row.getAttribute("aria-checked") === "true").map((row) => row.textContent);
  const selected = () => box.querySelector(".selected")!.textContent;
  const press = (code: string) => box.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true }));
  return { onChange, onClose, rows, shown, marked, selected, press };
}

it("shows the choices only while on", () => {
  const box = open();
  expect(box.shown()).toEqual(["effect"]);
  box.press("ArrowDown");
  expect(box.selected()).toBe("effect");
  box.press("Enter");
  expect(box.shown()).toEqual(["effect", "snow", "rain"]);
  expect(box.marked()).toEqual(["snow"]);
  expect(box.onChange).toHaveBeenLastCalledWith(true, 0);
  box.press("Enter");
  expect(box.shown()).toEqual(["effect"]);
  expect(box.onChange).toHaveBeenLastCalledWith(false, 0);
});

it("moves with Up/Down, applies with Enter and stays open", () => {
  const box = open(true);
  box.press("ArrowUp");
  expect(box.selected()).toBe("rain");
  expect(box.onChange).not.toHaveBeenCalled();
  box.press("Enter");
  expect(box.onChange).toHaveBeenLastCalledWith(true, 1);
  expect(box.marked()).toEqual(["rain"]);
  expect(boxOpen()).toBe(true);
  box.press("ArrowDown");
  box.press("ArrowDown");
  box.press("NumpadEnter");
  expect(box.onChange).toHaveBeenLastCalledWith(true, 0);
});

it("slides the switch with Left/Right and keeps the choice", () => {
  const box = open(true, 1);
  box.press("ArrowRight");
  expect(box.onChange).not.toHaveBeenCalled();
  box.press("ArrowDown");
  box.press("ArrowLeft");
  expect(box.onChange).toHaveBeenLastCalledWith(false, 1);
  expect(box.selected()).toBe("effect");
  box.press("ArrowRight");
  expect(box.onChange).toHaveBeenLastCalledWith(true, 1);
  expect(box.marked()).toEqual(["rain"]);
});

it("applies a click; Esc or a click outside closes", () => {
  const box = open();
  const click = (row: HTMLElement) => {
    row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    row.click();
  };
  click(box.rows()[0]);
  click(box.rows()[2]);
  expect(box.onChange.mock.calls).toEqual([[true, 0], [true, 1]]);
  expect(boxOpen()).toBe(true);
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  expect(boxOpen()).toBe(false);
  expect(box.onClose).toHaveBeenCalledOnce();

  const again = open(true);
  again.press("Escape");
  expect(boxOpen()).toBe(false);
});

it("lets others wait for a question to be answered", async () => {
  Element.prototype.scrollIntoView = () => {}; // jsdom has none
  let free = false;
  void ask("Save?", ["Save"], () => {});
  const waiting = answered().then(() => (free = true));
  await Promise.resolve();
  expect(free).toBe(false);
  closeBox();
  await waiting;
  expect(free).toBe(true);
});
