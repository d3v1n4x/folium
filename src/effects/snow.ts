import { CELL, Pile } from "./pile";

const GROUND_MAX = 50;
const LEDGE_MAX = 14;
const GRAVITY = 900;
/** Snow one flake adds to a column of a pile. */
const FLAKE = 6;
/** Half the width a sweeping pointer clears. */
const SWEEP = 14;
const FILL = "#bcd4ec";
const EDGE = "#7f9cbc";

interface Flake { x: number; y: number; r: number; vx: number; vy: number; phase: number; loose: boolean }
/** A surface snow lies on: the window bottom, or the top edge of a box. */
interface Surface { left: number; top: number; pile: Pile }
interface Ball { x: number; y: number; vx: number; vy: number; volume: number; held: boolean; at: number }

/** "paused" keeps the snow but runs nothing; "off" forgets it. */
export type SnowState = "off" | "paused" | "on";

const radius = (ball: Ball) => Math.min(40, 4 + Math.sqrt(ball.volume) / 2);

/**
 * Snow over the whole window. The canvas lets the pointer through; the caller passes mouse events on, and `press`
 * takes only those that start on a pile.
 */
export function createSnow(parent: HTMLElement) {
  const canvas = document.createElement("canvas");
  canvas.className = "snow";
  const g = canvas.getContext("2d")!;
  const ground: Surface = { left: 0, top: 0, pile: new Pile(innerWidth, GROUND_MAX) };
  const ledges = new Map<Element, Surface>();
  let flakes: Flake[] = [];
  let ball: Ball | null = null;
  let state: SnowState = "off";
  let frame = 0;
  let last = 0;
  let due = 0;
  let wind = 0;
  let pointer: { x: number; y: number } | null = null;
  /** The press was taken, so the click that follows it is too. */
  let taken = false;

  const surfaces = () => [...ledges.values(), ground];
  const under = (x: number, y: number) => surfaces().find((s) => s.pile.covers(x - s.left, s.top - y));

  function measure() {
    const ratio = devicePixelRatio;
    const width = Math.round(innerWidth * ratio);
    const height = Math.round(innerHeight * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    ground.top = innerHeight;
    ground.pile.resize(innerWidth);
    const boxes = new Set(document.querySelectorAll(".box"));
    for (const [el, ledge] of ledges) {
      if (boxes.has(el)) continue;
      // The box is gone: its snow falls.
      for (let x = 0; x < ledge.pile.heights.length * CELL; x += CELL * 3) {
        const volume = ledge.pile.remove(x, CELL);
        if (volume) spill(ledge.left + x, ledge.top, volume, 0, 0);
      }
      ledges.delete(el);
    }
    for (const el of boxes) {
      const { left, top, width } = el.getBoundingClientRect();
      let ledge = ledges.get(el);
      if (!ledge) ledges.set(el, (ledge = { left, top, pile: new Pile(width, LEDGE_MAX) }));
      ledge.left = left;
      ledge.top = top;
      ledge.pile.resize(width);
    }
  }

  /** Turns removed snow into flakes that only the ground catches. */
  function spill(x: number, y: number, volume: number, up: number, push: number) {
    for (let n = Math.min(40, Math.ceil(volume / FLAKE)); n > 0; n--) {
      flakes.push({
        x: x + (Math.random() - 0.5) * SWEEP * 2,
        y: y - Math.random() * 8,
        r: 1 + Math.random() * 1.5,
        vx: push + (Math.random() - 0.5) * 160,
        vy: -up * (0.4 + Math.random() * 0.6),
        phase: Math.random() * 7,
        loose: true,
      });
    }
  }

  function burst(b: Ball) {
    for (let n = Math.min(10, Math.ceil(b.volume / FLAKE / 8) + 1); n > 0; n--)
      spill(b.x, b.y, FLAKE * 8, 300, b.vx * 0.2);
  }

  /** Adds new snow at a steady rate for the window's width. */
  function snowfall(dt: number) {
    for (due += (dt * innerWidth) / 28; due >= 1; due--) {
      if (flakes.length > 1500) continue;
      flakes.push({
        x: Math.random() * innerWidth,
        y: -4,
        r: 1 + Math.random() * 1.5,
        vx: 0,
        vy: 40 + Math.random() * 50,
        phase: Math.random() * 7,
        loose: false,
      });
    }
  }

  /** Moves a flake; false once it has landed. */
  function fall(f: Flake, dt: number, time: number): boolean {
    const before = f.y;
    if (f.loose) {
      f.vy = Math.min(f.vy + GRAVITY * dt, 400);
      f.vx *= Math.exp(-dt);
    }
    f.x += (f.vx + wind * (0.4 + f.r / 5) + Math.sin(time / 700 + f.phase) * 12) * dt;
    f.y += f.vy * dt;
    f.x = ((f.x % innerWidth) + innerWidth) % innerWidth;
    if (!f.loose) {
      for (const s of ledges.values()) {
        const x = f.x - s.left;
        if (x < 0 || x >= s.pile.heights.length * CELL) continue;
        const surface = s.top - s.pile.heightAt(x);
        if (before <= surface && f.y >= surface) {
          s.pile.add(x, FLAKE / 2);
          return false;
        }
      }
    }
    if (f.vy > 0 && f.y >= ground.top - ground.pile.heightAt(f.x)) {
      ground.pile.add(f.x, FLAKE);
      return false;
    }
    return true;
  }

  /** A thrown ball flies until it hits the ground or a side. */
  function fly(b: Ball, dt: number) {
    b.vy += GRAVITY * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    const r = radius(b);
    if (b.y + r < ground.top && b.x > r && b.x < innerWidth - r) return;
    b.x = Math.max(r, Math.min(b.x, innerWidth - r));
    b.y = Math.min(b.y, ground.top - r);
    ball = null;
    burst(b);
  }

  function circle(x: number, y: number, r: number) {
    g.moveTo(x + r, y);
    g.arc(x, y, r, 0, Math.PI * 2);
  }

  function draw() {
    g.clearRect(0, 0, innerWidth, innerHeight);
    g.fillStyle = FILL;
    g.strokeStyle = EDGE;
    g.lineWidth = 1;
    for (const { left, top, pile } of surfaces()) {
      const h = pile.heights;
      const at = (i: number) => left + i * CELL + CELL / 2;
      // Each run of columns with snow is its own mound.
      for (let i = 0; i < h.length; i++) {
        if (h[i] < 1) continue;
        g.beginPath();
        g.moveTo(at(i) - CELL, top);
        for (; i < h.length && h[i] >= 1; i++) g.lineTo(at(i), top - h[i]);
        g.lineTo(at(i), top);
        g.fill();
        g.stroke();
      }
    }
    g.beginPath();
    for (const f of flakes) circle(f.x, f.y, f.r);
    if (ball) circle(ball.x, ball.y, radius(ball));
    g.fill();
    g.stroke();
  }

  function tick(time: number) {
    frame = requestAnimationFrame(tick);
    const dt = Math.max(0, Math.min((time - last) / 1000, 0.05));
    last = time;
    measure();
    wind *= Math.exp(-1.5 * dt);
    snowfall(dt);
    flakes = flakes.filter((f) => fall(f, dt, time));
    if (ball && !ball.held) fly(ball, dt);
    draw();
  }

  function run() {
    cancelAnimationFrame(frame);
    if (state !== "on" || document.hidden) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
  document.addEventListener("visibilitychange", run);

  function release() {
    if (ball) ball.held = false;
  }

  return {
    set(next: SnowState) {
      if (next === state) return;
      state = next;
      release();
      pointer = null;
      if (state === "off") {
        canvas.remove();
        flakes = [];
        ball = null;
        wind = 0;
        ground.pile.heights.fill(0);
        ledges.clear();
      } else if (!canvas.isConnected) parent.append(canvas);
      run();
    },

    press(e: MouseEvent) {
      taken = false;
      if (state !== "on" || e.button !== 0) return;
      const surface = under(e.clientX, e.clientY);
      if (!surface) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      taken = true;
      if (ball) burst(ball); // one still in the air
      const volume = surface.pile.remove(e.clientX - surface.left, SWEEP);
      ball = { x: e.clientX, y: e.clientY, vx: 0, vy: 0, volume, held: true, at: e.timeStamp };
    },

    click(e: MouseEvent) {
      if (!taken) return;
      taken = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    },

    move(e: MouseEvent) {
      if (state !== "on") return;
      const { clientX: x, clientY: y } = e;
      const dx = pointer ? x - pointer.x : 0;
      const dy = pointer ? y - pointer.y : 0;
      pointer = { x, y };
      wind = Math.max(-300, Math.min(wind + dx * 0.8, 300));
      if (ball?.held) {
        if (!(e.buttons & 1)) return release(); // let go outside the window
        const dt = Math.max(8, e.timeStamp - ball.at) / 1000;
        ball.vx = (ball.vx + dx / dt) / 2;
        ball.vy = (ball.vy + dy / dt) / 2;
        ball.at = e.timeStamp;
        ball.x = x;
        ball.y = y;
        // Rolling through a pile picks it up.
        const surface = under(x, y + radius(ball)) ?? under(x, y);
        if (surface) ball.volume += surface.pile.remove(x - surface.left, radius(ball));
        return;
      }
      if (e.buttons !== 0 || (!dx && !dy)) return;
      const surface = under(x, y);
      if (!surface) return;
      const volume = surface.pile.remove(x - surface.left, SWEEP);
      // The ground pile is flung up; snow swept off a ledge just drops.
      spill(x, y, volume, surface === ground ? 350 : 0, dx * 6);
    },

    release(e: MouseEvent) {
      if (!ball?.held || e.button !== 0) return;
      // A ball that rested before the release is dropped, not thrown.
      if (e.timeStamp - ball.at > 80) ball.vx = ball.vy = 0;
      release();
    },
  };
}
