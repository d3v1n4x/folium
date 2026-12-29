import { describe, expect, it } from "vitest";
import { Drift, MARGIN, type Particle, RAINFALL, REACH } from "./drift";

/** The same numbers on every run. */
function seeded(seed = 1) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

const flake = (x: number, y: number): Particle => ({ x, y, depth: 0, shape: 0, angle: 0, spin: 0, tumble: 0, phase: 0, vx: 0, vy: 0 });

function run(drift: Drift, seconds: number, width = 1200, height = 800) {
  for (let i = 0; i < seconds * 60; i++) drift.step(1 / 60, width, height);
}

/** A drift holding only the given flakes: a window of no width lets no new ones in. */
function holding(...flakes: Particle[]) {
  const drift = new Drift(seeded());
  drift.step(0, 0, 800); // takes the first arrival, which needs no waiting
  drift.particles = flakes;
  return drift;
}

describe("Drift", () => {
  it("starts empty and lets flakes in gradually from above", () => {
    const drift = new Drift(seeded());
    expect(drift.particles).toHaveLength(0);
    run(drift, 1);
    const early = drift.particles.length;
    expect(early).toBeLessThan(20);
    expect(Math.max(...drift.particles.map((p) => p.y))).toBeLessThan(60);
    run(drift, 60);
    expect(drift.particles.length).toBeGreaterThan(early * 5);
    const rows = drift.particles.map((p) => p.y);
    expect(Math.min(...rows)).toBeLessThan(200);
    expect(Math.max(...rows)).toBeGreaterThan(600);
  });

  it("does not let them in at a steady beat", () => {
    const drift = new Drift(seeded());
    const gaps: number[] = [];
    let since = 0;
    let count = 0;
    for (let i = 0; i < 1800; i++) {
      drift.step(1 / 60, 1200, 1e6);
      since++;
      if (drift.particles.length > count) {
        gaps.push(since);
        since = 0;
        count = drift.particles.length;
      }
    }
    expect(Math.max(...gaps)).toBeGreaterThan(Math.min(...gaps) * 5);
  });

  it("falls slowly and drops what left at the bottom", () => {
    const drift = holding(flake(100, 100), flake(200, 800 + MARGIN - 1));
    run(drift, 1, 0.001);
    expect(drift.particles).toHaveLength(1);
    expect(drift.particles[0].y).toBeGreaterThan(115);
    expect(drift.particles[0].y).toBeLessThan(150);
  });

  it("lets rain fall fast, all of it at the same slight slant", () => {
    const far = flake(100, 100);
    const close = { ...flake(500, 100), depth: 1 };
    const rain = holding(far, close);
    rain.fall = RAINFALL;
    rain.step(0.1, 1200, 800);
    expect(far.y - 100).toBeCloseTo(90);
    expect(close.y - 100).toBeCloseTo(140);
    expect((far.x - 100) / (far.y - 100)).toBeCloseTo(RAINFALL.slant);
    expect((close.x - 500) / (close.y - 100)).toBeCloseTo(RAINFALL.slant);
  });

  it("lets rain fall on every part of the width within a second, top and bottom", () => {
    const shower = new Drift(seeded(), RAINFALL);
    const low = new Set<number>();
    const start = new Set<number>();
    for (let i = 0; i < 180; i++) {
      shower.step(1 / 60, 1200, 800);
      for (const { x, y } of shower.particles) {
        if (i < 60) start.add(Math.floor(x / 20));
        // Low on the window too, where the slant has carried them along.
        if (i >= 120 && y >= 600) low.add(Math.floor(x / 40));
      }
    }
    for (let part = 0; part < 60; part++) expect(start).toContain(part);
    for (let part = 0; part < 30; part++) expect(low).toContain(part);
  });

  it("keeps the number of raindrops steady", () => {
    const shower = new Drift(seeded(), RAINFALL);
    run(shower, 1.5);
    const counts: number[] = [];
    for (let i = 0; i < 600; i++) {
      shower.step(1 / 60, 1200, 800);
      counts.push(shower.particles.length);
    }
    expect(Math.min(...counts)).toBeGreaterThan(150);
    expect(Math.max(...counts)).toBeLessThan(450);
    expect(Math.max(...counts)).toBeLessThan(Math.min(...counts) * 1.15);
  });

  it("does not let raindrops arrive in rows, however long a frame takes", () => {
    const shower = new Drift(seeded(), RAINFALL);
    shower.step(0.05, 1200, 800);
    const rows = shower.particles.map((p) => p.y).sort((a, b) => a - b);
    expect(rows.length).toBeGreaterThan(10);
    expect(rows[0]).toBeLessThan(6);
    expect(rows[rows.length - 1]).toBeGreaterThan(40);
    expect(new Set(rows).size).toBe(rows.length);
  });

  it("pushes only what is near the pointer's path, the way of the sweep", () => {
    const near = flake(300, 320);
    const far = flake(300, 300 + REACH + 1);
    const beyond = flake(700, 300);
    const drift = holding(near, far, beyond);
    drift.gust({ x: 250, y: 300 }, { x: 350, y: 300 });
    expect(near.vx).toBeGreaterThan(0);
    expect(near.vy).toBe(0);
    expect(far).toEqual(flake(300, 300 + REACH + 1));
    expect(beyond).toEqual(flake(700, 300));
  });

  it("settles back into the natural fall, moved only slightly", () => {
    const pushed = flake(300, 300);
    const calm = flake(300, 300);
    const gusted = holding(pushed);
    // A long hard sweep, back over the same spot many times.
    for (let i = 0; i < 20; i++) gusted.gust({ x: 100, y: 300 }, { x: 500, y: 300 });
    run(gusted, 6, 800);
    run(holding(calm), 6, 800);
    expect(Math.abs(pushed.vx)).toBeLessThan(0.2);
    expect(pushed.x - calm.x).toBeGreaterThan(20);
    expect(pushed.x - calm.x).toBeLessThan(100);
  });
});
