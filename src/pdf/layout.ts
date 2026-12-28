export const GAP = 8;
/** CSS pixels per PDF point at 100%. */
const CSS_PER_POINT = 96 / 72;

export interface Box { top: number; width: number; height: number }
export interface Layout { scales: number[]; boxes: Box[]; width: number; height: number }

/** Stacks the pages at 100%, shrinking those wider than the viewport. */
export function layout(pages: [number, number][], viewWidth: number): Layout {
  const scales: number[] = [];
  const boxes: Box[] = [];
  let top = 0;
  let width = 0;
  for (const [w, h] of pages) {
    const scale = Math.min(CSS_PER_POINT, viewWidth / w);
    const box = { top, width: w * scale, height: h * scale };
    scales.push(scale);
    boxes.push(box);
    top += box.height + GAP;
    width = Math.max(width, box.width);
  }
  return { scales, boxes, width, height: Math.max(0, top - GAP) };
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
