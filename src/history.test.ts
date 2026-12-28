import { expect, it } from "vitest";
import { History } from "./history";

it("goes back and forward through jumps", () => {
  const h = new History<number>();
  expect(h.back(1)).toBeUndefined();
  h.jump(1); // to 5
  h.jump(5); // to 9
  expect(h.back(9)).toBe(5);
  expect(h.back(5)).toBe(1);
  expect(h.forward(1)).toBe(5);
  expect(h.forward(5)).toBe(9);
  expect(h.forward(9)).toBeUndefined();
});

it("drops the forward entries after a new jump", () => {
  const h = new History<number>();
  h.jump(1);
  h.back(2);
  h.jump(1);
  expect(h.forward(3)).toBeUndefined();
});
