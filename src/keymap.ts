/** Letter shortcuts match `event.code`, so a Vietnamese IME such as Unikey does not change them. */
export function keyId(e: Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey">): string {
  return `${e.ctrlKey ? "Ctrl+" : ""}${e.altKey ? "Alt+" : ""}${e.shiftKey ? "Shift+" : ""}${e.code}`;
}

export const CLOSE_ALL = "Ctrl+KeyK KeyW";

/** Turns Ctrl+K followed by W, with or without Ctrl, into one shortcut. */
export class Chord {
  private armed = false;

  /** The shortcut this key press stands for, or null when it only starts a chord. */
  press(id: string, key: string): string | null {
    if (key === "Control" || key === "Shift" || key === "Alt" || key === "Meta") return id;
    const armed = this.armed;
    this.armed = id === "Ctrl+KeyK";
    if (armed && (id === "KeyW" || id === "Ctrl+KeyW")) return CLOSE_ALL;
    return this.armed ? null : id;
  }

  reset() {
    this.armed = false;
  }
}
