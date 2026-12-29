import type { Particle } from "./drift";

/** Diameter in CSS pixels of the farthest flakes, and how much larger the nearest are. */
const SIZE = 7;
const EXTRA = 7;
/** One hairline colour: blue enough to show on a white page, light enough to show on black. */
const COLOR = "#709dd6";
const LINE = 0.65;

/**
 * One arm of each variant, with a radius of 1: where its side branches leave it and how long they are, and the
 * radius of a hexagon around the centre, if any. Branches stay well short of the next arm, or a flake looks solid.
 */
const VARIANTS: { branches: [at: number, length: number][]; hexagon?: number }[] = [
  { branches: [[0.58, 0.34]] },
  { branches: [[0.42, 0.24], [0.72, 0.26]] },
  { branches: [[0.72, 0.3]] },
  { branches: [[0.7, 0.28]], hexagon: 0.4 },
  { branches: [[0.4, 0.32]] },
];
/** Too small for branches, which would blur it into a dot. */
const STAR = outline([]);
const OUTLINES = VARIANTS.map(({ branches, hexagon }) => outline(branches, hexagon));

function outline(branches: [at: number, length: number][], hexagon?: number): Path2D {
  const path = new Path2D();
  for (let arm = 0; arm < 6; arm++) {
    const turn = (arm * Math.PI) / 3;
    const point = (r: number, a: number) => [r * Math.cos(a), r * Math.sin(a)] as const;
    path.moveTo(0, 0);
    path.lineTo(...point(1, turn));
    for (const [at, length] of branches) {
      const [x, y] = point(at, turn);
      for (const side of [-1, 1]) {
        const [dx, dy] = point(length, turn + (side * Math.PI) / 3);
        path.moveTo(x, y);
        path.lineTo(x + dx, y + dy);
      }
    }
    if (hexagon) {
      path.moveTo(...point(hexagon, turn));
      path.lineTo(...point(hexagon, turn + Math.PI / 3));
    }
  }
  return path;
}

/** A thin crystal, in CSS pixels scaled by `ratio`; nearer flakes are larger, finer in detail and clearer. */
export function snowflake(g: CanvasRenderingContext2D, flake: Particle, ratio: number) {
  const { x, y, depth, shape, angle, tumble, phase } = flake;
  const radius = (SIZE + EXTRA * depth) / 2;
  const scale = radius * ratio;
  g.setTransform(scale, 0, 0, scale, x * ratio, y * ratio);
  // Tumbling about its own axis narrows it, as a thin plate seen from the side.
  g.rotate(phase);
  g.scale(0.72 + 0.28 * Math.cos(tumble), 1);
  g.rotate(angle);
  g.globalAlpha = 0.55 + 0.45 * depth;
  g.strokeStyle = COLOR;
  g.lineWidth = LINE / radius;
  g.stroke(radius < 4.5 ? STAR : OUTLINES[Math.floor(shape * OUTLINES.length)]);
}
