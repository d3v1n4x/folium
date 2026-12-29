/** How what falls over the window moves, apart from how it is drawn. Distances are CSS pixels, times seconds. */

/** How far outside the window a particle is dropped or comes round to the other side: more than the longest raindrop. */
export const MARGIN = 44;
/** How far from the pointer's path a sweep is felt. */
export const REACH = 90;
/** Speed a particle on the path gains per pixel swept. */
const BREEZE = 0.9;
/** The most a breeze can speed a particle up. */
const MAX_PUSH = 110;
/** Time in which a push fades to about a third. */
const SETTLE = 0.8;
/** Steps of this part of the width never line up, and leave no part of it empty for long. */
const GOLDEN = 0.618034;
/** Loosens those steps, as a part of the width, so they show no pattern. */
const JITTER = 0.04;

export interface Point { x: number; y: number }

export interface Particle extends Point {
  /** 0 is small, far and slow; 1 is large, near and faster. */
  depth: number;
  /** 0 to 1, picks how it looks. */
  shape: number;
  angle: number;
  spin: number;
  /** Where it is in its slow tumble, which shows it from the front or from the side. */
  tumble: number;
  /** Where it is in its sway from side to side. */
  phase: number;
  /** Speed given by the breeze, on top of the fall. */
  vx: number;
  vy: number;
}

/** What tells one kind of weather from another in its motion. */
export interface Fall {
  /** Speed of the farthest particles, and how much faster the nearest are. */
  speed: number;
  extra: number;
  /** Speed of the sway from side to side. */
  sway: number;
  /** Pixels all of them go sideways for each pixel down. */
  slant: number;
  /** Whether they come at an even rate and spread evenly over the width, rather than by chance. */
  steady: boolean;
  /** Window width that gets one new particle a second. */
  widthPerSecond: number;
}

export const SNOWFALL: Fall = { speed: 22, extra: 24, sway: 9, slant: 0, steady: false, widthPerSecond: 180 };
export const RAINFALL: Fall = { speed: 900, extra: 500, sway: 0, slant: 0.09, steady: true, widthPerSecond: 2.5 };

export class Drift {
  particles: Particle[] = [];
  private time = 0;
  /** Arrivals still to wait for before the next particle. */
  private due = 0;
  /** Where the last steady arrival was, as a part of the width. */
  private lane = 0;

  constructor(
    private readonly random: () => number = Math.random,
    /** Change it only along with `clear`. */
    public fall: Fall = SNOWFALL,
  ) {}

  clear() {
    this.particles = [];
    this.time = 0;
    this.due = 0;
  }

  /** Lets new particles in above the window, moves all, and drops those that left at the bottom. */
  step(dt: number, width: number, height: number) {
    const { speed, extra, sway, slant, steady, widthPerSecond } = this.fall;
    this.time += dt;
    // Unless steady: random gaps under a slowly swelling rate, so they never come as a wave or in step.
    const swell = steady ? 1 : 1 + 0.6 * Math.sin(this.time * 0.35) * Math.sin(this.time * 0.11 + 1);
    const rate = (swell * width) / widthPerSecond;
    for (this.due -= dt * rate; this.due <= 0; this.due += steady ? 1 : -Math.log(1 - this.random())) {
      // Several steady ones come within one step: each has fallen only since its own moment, or they would form rows.
      this.spawn(width, steady ? dt + this.due / rate : 0);
    }
    const fade = Math.exp(-dt / SETTLE);
    const span = width + 2 * MARGIN;
    this.particles = this.particles.filter((p) => {
      const down = speed + extra * p.depth;
      p.x += (p.vx + down * slant + Math.sin(this.time * 0.9 + p.phase) * sway) * dt;
      p.y += (down + p.vy) * dt;
      p.x = ((((p.x + MARGIN) % span) + span) % span) - MARGIN;
      p.angle += p.spin * dt;
      p.tumble += (0.5 + Math.abs(p.spin)) * dt;
      p.vx *= fade;
      p.vy *= fade;
      return p.y <= height + MARGIN;
    });
  }

  /** A light breeze along the pointer's path: what is near it is pushed the way of the sweep. */
  gust(from: Point, to: Point) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = dx * dx + dy * dy;
    if (!length) return;
    for (const p of this.particles) {
      const along = Math.max(0, Math.min(((p.x - from.x) * dx + (p.y - from.y) * dy) / length, 1));
      const away = Math.hypot(p.x - from.x - along * dx, p.y - from.y - along * dy) / REACH;
      if (away >= 1) continue;
      const gain = BREEZE * (1 - away * away) ** 2;
      p.vx += dx * gain;
      p.vy += dy * gain;
      const over = Math.hypot(p.vx, p.vy) / MAX_PUSH;
      if (over > 1) {
        p.vx /= over;
        p.vy /= over;
      }
    }
  }

  /** `early`: how long before its moment, for a steady one. */
  private spawn(width: number, early: number) {
    const { random } = this;
    const { speed, extra, steady } = this.fall;
    const depth = random() ** 1.5;
    if (steady) this.lane = (this.lane + GOLDEN) % 1;
    const across = steady ? (this.lane + JITTER * random()) % 1 : random();
    this.particles.push({
      x: across * (width + 2 * MARGIN) - MARGIN,
      y: steady ? -(speed + extra * depth) * early : -12 - 24 * random(),
      depth,
      shape: random(),
      angle: random() * Math.PI * 2,
      spin: (random() - 0.5) * 0.8,
      tumble: random() * Math.PI * 2,
      phase: random() * Math.PI * 2,
      vx: 0,
      vy: 0,
    });
  }
}
