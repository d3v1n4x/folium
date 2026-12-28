import { expect, it } from "vitest";
import { Chord, CLOSE_ALL, keyId } from "./keymap";

it("names a shortcut by physical key", () => {
  expect(keyId({ code: "KeyO", ctrlKey: true, altKey: false, shiftKey: false })).toBe("Ctrl+KeyO");
});

it("reads Ctrl+K then W as one shortcut, with or without Ctrl on the W", () => {
  const chord = new Chord();
  for (const w of ["KeyW", "Ctrl+KeyW"]) {
    expect(chord.press("Ctrl+KeyK", "k")).toBeNull();
    expect(chord.press("Ctrl+ControlLeft", "Control")).toBe("Ctrl+ControlLeft"); // does not break the chord
    expect(chord.press(w, "w")).toBe(CLOSE_ALL);
  }
  expect(chord.press("Ctrl+KeyW", "w")).toBe("Ctrl+KeyW");
});

it("drops the chord on another key or a reset", () => {
  const chord = new Chord();
  chord.press("Ctrl+KeyK", "k");
  expect(chord.press("ArrowLeft", "ArrowLeft")).toBe("ArrowLeft");
  expect(chord.press("KeyW", "w")).toBe("KeyW");
  chord.press("Ctrl+KeyK", "k");
  chord.reset();
  expect(chord.press("Ctrl+KeyW", "w")).toBe("Ctrl+KeyW");
});
