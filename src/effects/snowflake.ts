/** Diameters in CSS pixels, far to near. */
export const SIZES = [14, 18, 24, 32];

/**
 * One arm of each variant, with a radius of 1: where its side branches leave it and how long they are, and the
 * radius of a hexagon around the centre, if any.
 */
const VARIANTS: { branches: [at: number, length: number][]; hexagon?: number }[] = [
  { branches: [[0.45, 0.38], [0.72, 0.22]] },
  { branches: [[0.28, 0.24], [0.5, 0.36], [0.74, 0.22]] },
  { branches: [[0.6, 0.4]], hexagon: 0.28 },
  { branches: [[0.74, 0.26]], hexagon: 0.48 },
  { branches: [[0.34, 0.18], [0.62, 0.44]] },
];
export const SHAPES = VARIANTS.length;

/** A rim that shows on a white page around a core that shows on black. */
const RIM = "#5b83b4";
const CORE = "#eef6ff";

function draw(variant: number, size: number, ratio: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = Math.ceil(size * ratio);
  const g = canvas.getContext("2d")!;
  const rim = 1 + size * 0.03;
  const radius = size / 2 - rim / 2;
  let { branches, hexagon } = VARIANTS[variant];
  // Small flakes keep one pair of side branches per arm, or they blur into a dot.
  if (size < 20) [branches, hexagon] = [branches.slice(-1), undefined];
  g.scale(canvas.width / size, canvas.height / size);
  g.translate(size / 2, size / 2);
  g.beginPath();
  for (let arm = 0; arm < 6; arm++) {
    const turn = (arm * Math.PI) / 3;
    const point = (r: number, a: number) => [r * radius * Math.cos(a), r * radius * Math.sin(a)] as const;
    g.moveTo(0, 0);
    g.lineTo(...point(1, turn));
    for (const [at, length] of branches) {
      const [x, y] = point(at, turn);
      for (const side of [-1, 1]) {
        const [dx, dy] = point(length, turn + (side * Math.PI) / 3);
        g.moveTo(x, y);
        g.lineTo(x + dx, y + dy);
      }
    }
    if (hexagon) {
      g.moveTo(...point(hexagon, turn));
      g.lineTo(...point(hexagon, turn + Math.PI / 3));
    }
  }
  g.lineCap = g.lineJoin = "round";
  g.strokeStyle = RIM;
  g.lineWidth = rim;
  g.stroke();
  g.strokeStyle = CORE;
  g.lineWidth = rim * 0.35;
  g.stroke();
  return canvas;
}

/** Every variant at every size, drawn once: `sprites[variant][size]`. */
export const snowflakes = (ratio: number) => VARIANTS.map((_, variant) => SIZES.map((size) => draw(variant, size, ratio)));
