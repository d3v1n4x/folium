/** Pixels per column. */
export const CELL = 4;
/** The largest height difference between neighbouring columns. */
const SLOPE = 2;
/** Thinner snow than this cannot be touched. */
const TOUCH = 3;

/** Snow lying on a flat surface, as the height of each column in pixels. */
export class Pile {
  heights: number[] = [];

  constructor(width: number, private readonly max: number) {
    this.resize(width);
  }

  resize(width: number) {
    const count = Math.max(1, Math.ceil(width / CELL));
    while (this.heights.length < count) this.heights.push(0);
    this.heights.length = count;
  }

  heightAt(x: number): number {
    return this.heights[Math.floor(x / CELL)] ?? 0;
  }

  /** Whether the point `above` pixels over the surface at `x` is in the snow. */
  covers(x: number, above: number): boolean {
    const height = this.heightAt(x);
    return height >= TOUCH && above >= 0 && above <= height + CELL;
  }

  /** Drops snow at `x`; it slides to where the pile is lower, and what exceeds the maximum is lost. */
  add(x: number, amount: number) {
    const h = this.heights;
    let i = Math.floor(x / CELL);
    if (i < 0 || i >= h.length) return;
    for (;;) {
      if (i > 0 && h[i] - h[i - 1] >= SLOPE) i--;
      else if (i < h.length - 1 && h[i] - h[i + 1] >= SLOPE) i++;
      else break;
    }
    h[i] = Math.min(this.max, h[i] + amount);
  }

  /** Clears the columns within `radius` of `x` and returns how much snow that was. */
  remove(x: number, radius: number): number {
    const from = Math.max(0, Math.floor((x - radius) / CELL));
    const to = Math.min(this.heights.length - 1, Math.floor((x + radius) / CELL));
    let removed = 0;
    for (let i = from; i <= to; i++) {
      removed += this.heights[i];
      this.heights[i] = 0;
    }
    return removed;
  }
}
