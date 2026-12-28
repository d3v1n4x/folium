import type { Fall, Particle } from "./drift";

/** Blue enough to show on a white page, light enough to show on black. */
const COLOR = "#6a93c8";

/**
 * A thin short streak that ends at the drop and lies along its way down, so a breeze tilts it. Draws in CSS pixels
 * scaled by `ratio`; nearer drops are longer, wider and clearer.
 */
export function raindrop(g: CanvasRenderingContext2D, drop: Particle, fall: Fall, ratio: number) {
  const { x, y, depth, vx, vy } = drop;
  const down = fall.speed + fall.extra * depth + vy;
  const length = 9 + 9 * depth;
  const along = length / Math.hypot(vx, down);
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.globalAlpha = 0.45 + 0.35 * depth;
  g.strokeStyle = COLOR;
  g.lineWidth = 1 + 0.6 * depth;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(x - vx * along, y - down * along);
  g.lineTo(x, y);
  g.stroke();
}
