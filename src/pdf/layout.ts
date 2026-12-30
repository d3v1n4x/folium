export const GAP = 8;
/** CSS pixels per PDF point at 100%. */
const CSS_PER_POINT = 96 / 72;

export interface Box { top: number; width: number; height: number }
export interface Layout { scales: number[]; boxes: Box[]; width: number; height: number }

/** Quarter turns clockwise. */
export type Rotation = 0 | 1 | 2 | 3;

/** A point in a turned box of `width` x `height`, expressed in the coordinates of the upright page. */
export function unrotate(x: number, y: number, width: number, height: number, rotation: Rotation): [number, number] {
  if (rotation === 1) return [y, width - x];
  if (rotation === 2) return [width - x, height - y];
  if (rotation === 3) return [height - y, x];
  return [x, y];
}

/** The reverse of `unrotate`: where a point of the upright page shows in its turned box. */
export function rotated(x: number, y: number, width: number, height: number, rotation: Rotation): [number, number] {
  if (rotation === 1) return [width - y, x];
  if (rotation === 2) return [width - x, height - y];
  if (rotation === 3) return [y, height - x];
  return [x, y];
}

/** Stacks the pages at 100%, shrinking those wider than the viewport, then applies the zoom. */
export function layout(pages: [number, number][], viewWidth: number, zoom = 1, rotation: Rotation = 0): Layout {
  const scales: number[] = [];
  const boxes: Box[] = [];
  let top = 0;
  let width = 0;
  for (const page of pages) {
    const [w, h] = rotation % 2 ? [page[1], page[0]] : page;
    const scale = Math.min(CSS_PER_POINT, viewWidth / w) * zoom;
    const box = { top, width: w * scale, height: h * scale };
    scales.push(scale);
    boxes.push(box);
    top += box.height + GAP;
    width = Math.max(width, box.width);
  }
  return { scales, boxes, width, height: Math.max(0, top - GAP) };
}

/** The page a typed number means, from 1; null when it means none. */
export function pageNumber(text: string, count: number): number | null {
  const page = /^\d+$/.test(text) ? Number(text) : 0;
  return page ? Math.min(page, count) : null;
}

/** First and last page index intersecting the viewport. */
export function visible(boxes: Box[], scrollTop: number, viewHeight: number): [number, number] {
  let lo = 0;
  let hi = boxes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (boxes[mid].top + boxes[mid].height > scrollTop) hi = mid;
    else lo = mid + 1;
  }
  let last = lo;
  while (last + 1 < boxes.length && boxes[last + 1].top < scrollTop + viewHeight) last++;
  return [lo, last];
}

/** `part` is the distance below the page's top as a fraction of its height, so it survives zoom and resizing. */
export interface Spot { page: number; part: number }

export function spotAt(boxes: Box[], scrollTop: number): Spot {
  const [page] = visible(boxes, scrollTop, 0);
  return { page, part: (scrollTop - boxes[page].top) / (boxes[page].height + GAP) };
}

export function scrollFor(boxes: Box[], { page, part }: Spot): number {
  const box = boxes[Math.max(0, Math.min(page, boxes.length - 1))];
  return box.top + part * (box.height + GAP);
}
