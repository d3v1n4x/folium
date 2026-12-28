import { expect, it } from "vitest";
import { DoubleShift } from "./shift";

function tap(s: DoubleShift, time: number) {
  s.press("Shift");
  return s.release("Shift", time);
}

it("fires on the second quick tap", () => {
  const s = new DoubleShift();
  expect(tap(s, 0)).toBe(false);
  expect(tap(s, 300)).toBe(true);
  expect(tap(s, 400)).toBe(false);
});

it("ignores slow taps", () => {
  const s = new DoubleShift();
  tap(s, 0);
  expect(tap(s, 900)).toBe(false);
});

it("is cancelled by another key, as when typing capitals", () => {
  const s = new DoubleShift();
  s.press("Shift");
  s.press("A");
  expect(s.release("Shift", 0)).toBe(false);
  expect(tap(s, 100)).toBe(false);
  s.press("b");
  expect(tap(s, 200)).toBe(false);
});
