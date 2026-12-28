import { describe, expect, it } from "vitest";
import { startCursor } from "./annotations";

describe("startCursor", () => {
  it("prefers the selected highlight", () => expect(startCursor(2, [0, 0, 1])).toBe(2));
  it("takes the first of the current page", () => expect(startCursor(-1, [-1, 0, 0, 1])).toBe(1));
  it("takes the next one after an empty page", () => expect(startCursor(-1, [-1, -1, 1, 1])).toBe(2));
  it("takes the last when all are behind", () => expect(startCursor(-1, [-1, -1])).toBe(1));
});
