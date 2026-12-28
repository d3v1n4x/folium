import { describe, expect, it } from "vitest";
import { GAP, layout, visible } from "./layout";

describe("layout", () => {
  it("renders at 100% and shrinks pages wider than the view", () => {
    const l = layout([[600, 900], [1200, 600]], 1000);
    expect(l.boxes[0]).toEqual({ top: 0, width: 800, height: 1200 });
    expect(l.boxes[1]).toEqual({ top: 1200 + GAP, width: 1000, height: 500 });
    expect(l.height).toBe(1700 + GAP);
  });

  it("finds the pages in view", () => {
    const { boxes } = layout(Array(100).fill([75, 75]), 1000); // 100 px pages
    expect(visible(boxes, 0, 50)).toEqual([0, 0]);
    expect(visible(boxes, 0, 250)).toEqual([0, 2]);
    expect(visible(boxes, 50 * (100 + GAP), 100)).toEqual([50, 50]);
    expect(visible(boxes, 1e9, 100)).toEqual([99, 99]);
  });
});
