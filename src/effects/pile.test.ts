import { describe, expect, it } from "vitest";
import { CELL, Pile } from "./pile";

const total = (pile: Pile) => pile.heights.reduce((a, b) => a + b, 0);

describe("Pile", () => {
  it("piles up and slides into a slope", () => {
    const pile = new Pile(100, 60);
    for (let i = 0; i < 50; i++) pile.add(50, 2);
    expect(total(pile)).toBe(100);
    expect(pile.heightAt(50)).toBeGreaterThan(0);
    expect(pile.heightAt(50 + CELL)).toBeGreaterThan(0);
    for (let i = 1; i < pile.heights.length; i++)
      expect(Math.abs(pile.heights[i] - pile.heights[i - 1])).toBeLessThanOrEqual(4);
  });

  it("stops at the maximum height", () => {
    const pile = new Pile(40, 10);
    for (let i = 0; i < 500; i++) pile.add(20, 3);
    expect(Math.max(...pile.heights)).toBe(10);
  });

  it("ignores snow outside the surface", () => {
    const pile = new Pile(40, 10);
    pile.add(-1, 3);
    pile.add(400, 3);
    expect(total(pile)).toBe(0);
  });

  it("removes what is around a point and reports it", () => {
    const pile = new Pile(200, 60);
    pile.heights.fill(10);
    expect(pile.remove(100, 8)).toBe(50);
    expect(pile.heightAt(100)).toBe(0);
    expect(pile.heightAt(100 + 8 + CELL)).toBe(10);
    expect(pile.remove(100, 8)).toBe(0);
    expect(pile.remove(0, 8)).toBe(30);
  });

  it("is touched only where there is snow", () => {
    const pile = new Pile(40, 60);
    pile.heights[0] = 10;
    pile.heights[1] = 1;
    expect(pile.covers(0, 5)).toBe(true);
    expect(pile.covers(0, 30)).toBe(false);
    expect(pile.covers(0, -1)).toBe(false);
    expect(pile.covers(CELL, 0)).toBe(false);
  });

  it("keeps its snow when the window is resized", () => {
    const pile = new Pile(40, 60);
    pile.heights[2] = 7;
    pile.resize(400);
    expect(pile.heights).toHaveLength(100);
    expect(pile.heights[2]).toBe(7);
    pile.resize(8);
    expect(pile.heights).toEqual([0, 0]);
  });
});
