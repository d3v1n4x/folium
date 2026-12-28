import { describe, expect, it } from "vitest";
import { gap, startCursor } from "./annotations";

/** The view shows 100..200 of the document. */
const start = (...rows: [number, number][]) => startCursor(-1, rows.map(([a, b]) => gap(a, b, 100, 200)));

describe("startCursor", () => {
  it("prefers the selected highlight", () => expect(startCursor(2, [0, 0, 5])).toBe(2));
  it("takes the first on screen", () => expect(start([10, 20], [120, 130], [150, 160])).toBe(1));
  it("takes one that reaches into the screen", () => expect(start([99, 99], [90, 101])).toBe(1));
  it("takes the earlier one when it is nearer", () => expect(start([80, 90], [260, 270])).toBe(0));
  it("takes the later one when it is nearer", () => expect(start([10, 20], [210, 220])).toBe(1));
  it("takes the last when all are behind", () => expect(start([10, 20], [30, 40])).toBe(1));
  it("takes the first when all are ahead", () => expect(start([300, 310], [400, 410])).toBe(0));
});
