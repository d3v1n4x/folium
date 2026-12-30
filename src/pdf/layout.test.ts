import { describe, expect, it } from "vitest";
import { GAP, layout, pageNumber, rotated, scrollFor, spotAt, unrotate, visible } from "./layout";

describe("layout", () => {
  it("renders at 100% and shrinks pages wider than the view", () => {
    const l = layout([[600, 900], [1200, 600]], 1000);
    expect(l.boxes[0]).toEqual({ top: 0, width: 800, height: 1200 });
    expect(l.boxes[1]).toEqual({ top: 1200 + GAP, width: 1000, height: 500 });
    expect(l.height).toBe(1700 + GAP);
  });

  it("keeps the same spot across zoom", () => {
    const pages: [number, number][] = Array(10).fill([75, 75]);
    const small = layout(pages, 1000);
    const big = layout(pages, 1000, 2);
    expect(big.boxes[0].height).toBe(200);
    const spot = spotAt(small.boxes, 3 * (100 + GAP) + 27);
    expect(spot).toEqual({ page: 3, part: 27 / (100 + GAP) });
    expect(scrollFor(big.boxes, spot)).toBeCloseTo(3 * (200 + GAP) + (27 / 108) * 208);
  });

  it("swaps the sides of turned pages", () => {
    expect(layout([[150, 75]], 1000, 1, 1).boxes[0]).toEqual({ top: 0, width: 100, height: 200 });
    expect(layout([[150, 75]], 1000, 1, 2).boxes[0]).toEqual({ top: 0, width: 200, height: 100 });
  });

  it("maps a point on a turned page back to the upright one", () => {
    // Upright page 200 x 100, point (10, 20).
    expect(unrotate(10, 20, 200, 100, 0)).toEqual([10, 20]);
    expect(unrotate(80, 10, 100, 200, 1)).toEqual([10, 20]);
    expect(unrotate(190, 80, 200, 100, 2)).toEqual([10, 20]);
    expect(unrotate(20, 190, 100, 200, 3)).toEqual([10, 20]);
  });

  it("finds the pages in view", () => {
    const { boxes } = layout(Array(100).fill([75, 75]), 1000); // 100 px pages
    expect(visible(boxes, 0, 50)).toEqual([0, 0]);
    expect(visible(boxes, 0, 250)).toEqual([0, 2]);
    expect(visible(boxes, 50 * (100 + GAP), 100)).toEqual([50, 50]);
    expect(visible(boxes, 1e9, 100)).toEqual([99, 99]);
  });
});

describe("rotated", () => {
  it("is the reverse of unrotate", () => {
    for (const rotation of [0, 1, 2, 3] as const) {
      const [x, y] = rotated(3, 7, 100, 200, rotation);
      expect(unrotate(x, y, 100, 200, rotation)).toEqual([3, 7]);
    }
  });
});

it("reads a typed page number, up to the last page", () => {
  expect(pageNumber("7", 12)).toBe(7);
  expect(pageNumber("007", 12)).toBe(7);
  expect(pageNumber("12", 12)).toBe(12);
  expect(pageNumber("13", 12)).toBe(12);
  expect(pageNumber("9".repeat(400), 12)).toBe(12);
  for (const none of ["", "0", " ", "-3", "1.5", "2e1", "x"]) expect(pageNumber(none, 12)).toBeNull();
});
