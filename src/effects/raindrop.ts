import type { Fall, Particle } from "./drift";

/** Blue enough to show on a white page, light enough to show on black; it fades out behind the drop. */
const COLOR = "rgb(112 152 200)";
const FADED = "rgb(112 152 200 / 0)";
let streak: CanvasGradient | undefined;

/**
 * A long thin streak that ends at the drop and lies along its way down, so a breeze tilts it. Draws in CSS pixels
 * scaled by `ratio`; nearer drops are longer, wider and clearer.
 */
export function raindrop(g: CanvasRenderingContext2D, drop: Particle, fall: Fall, ratio: number) {
  const { x, y, depth, vx, vy } = drop;
  const speed = fall.speed + fall.extra * depth;
  const right = speed * fall.slant + vx;
  const down = speed + vy;
  const length = (24 + 16 * depth) * ratio;
  const width = (0.8 + 0.5 * depth) * ratio;
  const sin = right / Math.hypot(right, down);
  const cos = down / Math.hypot(right, down);
  // The streak is a unit square, its bottom edge at the drop.
  g.setTransform(cos * width, -sin * width, sin * length, cos * length, x * ratio, y * ratio);
  if (!streak) {
    streak = g.createLinearGradient(0, -1, 0, 0);
    streak.addColorStop(0, FADED);
    streak.addColorStop(1, COLOR);
  }
  g.globalAlpha = 0.6 + 0.4 * depth;
  g.fillStyle = streak;
  g.fillRect(-0.5, -1, 1, 1);
}
