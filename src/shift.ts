const WINDOW_MS = 500;

/** Detects Shift tapped twice with no other key or mouse press in between. */
export class DoubleShift {
  private down = false;
  private last = -Infinity;

  press(key: string, repeat = false) {
    if (key !== "Shift") this.reset();
    else if (!repeat) this.down = true;
  }

  /** True when this release completes the second tap. */
  release(key: string, time: number): boolean {
    if (key !== "Shift" || !this.down) return false;
    this.down = false;
    const second = time - this.last <= WINDOW_MS;
    this.last = second ? -Infinity : time;
    return second;
  }

  reset() {
    this.down = false;
    this.last = -Infinity;
  }
}
