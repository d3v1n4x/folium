/** Letter shortcuts match `event.code`, so a Vietnamese IME such as Unikey does not change them. */
export function keyId(e: Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey">): string {
  return `${e.ctrlKey ? "Ctrl+" : ""}${e.altKey ? "Alt+" : ""}${e.shiftKey ? "Shift+" : ""}${e.code}`;
}
