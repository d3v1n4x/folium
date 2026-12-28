import { Drift, type Point, RAINFALL, SNOWFALL } from "./drift";
import { raindrop } from "./raindrop";
import { SHAPES, SIZES, snowflakes } from "./snowflake";

/** A pointer that was still, or away, for longer than this starts a new sweep. */
const SWEEP_GAP_MS = 150;

/** "paused" keeps what is falling but runs nothing; "off" forgets it. */
export type WeatherState = "off" | "paused" | "on";
/** What falls. Not to be taken for the Matrix rain of `rain.ts`. */
export type Weather = "snow" | "rain";

/**
 * Snow or raindrops falling over the whole window. The canvas lets the pointer through and nothing is ever taken from it; the
 * caller passes pointer moves on, which stir a light breeze.
 */
export function createWeather(parent: HTMLElement) {
  const canvas = document.createElement("canvas");
  canvas.className = "weather";
  const g = canvas.getContext("2d")!;
  const drift = new Drift();
  let sprites: HTMLCanvasElement[][] = [];
  let spritesRatio = 0;
  let state: WeatherState = "off";
  let kind: Weather = "snow";
  let frame = 0;
  let last = 0;
  let pointer: (Point & { at: number }) | null = null;

  function draw() {
    const ratio = devicePixelRatio;
    const width = Math.round(innerWidth * ratio);
    const height = Math.round(innerHeight * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, width, height);
    if (kind === "rain") {
      for (const drop of drift.particles) raindrop(g, drop, drift.fall, ratio);
      return;
    }
    if (spritesRatio !== ratio) sprites = snowflakes((spritesRatio = ratio));
    g.globalAlpha = 0.9;
    for (const { x, y, angle, depth, shape } of drift.particles) {
      const i = Math.min(SIZES.length - 1, Math.floor(depth * SIZES.length));
      const size = SIZES[i];
      const cos = Math.cos(angle) * ratio;
      const sin = Math.sin(angle) * ratio;
      g.setTransform(cos, sin, -sin, cos, x * ratio, y * ratio);
      g.drawImage(sprites[Math.floor(shape * SHAPES)][i], -size / 2, -size / 2, size, size);
    }
  }

  function tick(time: number) {
    frame = requestAnimationFrame(tick);
    const dt = Math.max(0, Math.min((time - last) / 1000, 0.05));
    last = time;
    drift.step(dt, innerWidth, innerHeight);
    draw();
  }

  function run() {
    cancelAnimationFrame(frame);
    if (state !== "on" || document.hidden) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
  document.addEventListener("visibilitychange", run);

  return {
    set(next: WeatherState, weather: Weather) {
      if (next === state && weather === kind) return;
      if (weather !== kind) {
        // The other weather starts afresh, from above.
        kind = weather;
        drift.fall = weather === "rain" ? RAINFALL : SNOWFALL;
        drift.clear();
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, canvas.width, canvas.height);
      }
      state = next;
      pointer = null;
      if (state === "off") {
        canvas.remove();
        drift.clear();
        // A canvas keeps its last picture, which would show for a frame when switched on again.
        canvas.width = 0;
      } else if (!canvas.isConnected) parent.append(canvas);
      run();
    },

    move(e: MouseEvent) {
      if (state !== "on") return;
      const next = { x: e.clientX, y: e.clientY, at: e.timeStamp };
      if (pointer && next.at - pointer.at < SWEEP_GAP_MS) drift.gust(pointer, next);
      pointer = next;
    },
  };
}
