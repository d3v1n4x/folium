import { expect, it } from "vitest";
import { commandFor, COMMANDS, helpLines } from "./commands";

const press = (code: string, held: { ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean } = {}) =>
  commandFor({ code, ctrlKey: false, altKey: false, shiftKey: false, ...held })?.title;

it("gives every command a key of its own, and no function key", () => {
  const keys = COMMANDS.map((c) => c.key);
  expect(keys.every((key) => /^(Ctrl\+)?(Alt\+)?(Shift\+)?\w+$/.test(key))).toBe(true);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys.filter((key) => /\bF\d+$/.test(key))).toEqual([]);
});

it("lists every command in the help, then the mouse actions, text files and the conflict window", () => {
  const lines = helpLines();
  COMMANDS.forEach((c, i) => expect(lines[i]).toContain(c.title));
  expect(lines[0]).toMatch(/^H +highlight$/);
  expect(lines).toContainEqual(expect.stringMatching(/^R +rotate right \(PDF\)$/));
  expect(lines).toContainEqual(expect.stringMatching(/^Ctrl\+Shift\+W +close all tabs$/));
  expect(lines).toContainEqual(expect.stringMatching(/^Alt\+Left +back$/));
  expect(lines).toContainEqual(expect.stringMatching(/^Ctrl\+\/ +help$/));
  expect(lines.slice(COMMANDS.length).map((line) => line.split(/ {2,}/)[0]))
    .toEqual([
      "Ctrl+wheel", "Drag", "Ctrl+click",
      "Enter", "Esc", "Ctrl+Z", "Ctrl+Y", "Ctrl+A", "Up/Down", "Left/Right", "D", "Enter", "Shift+Enter", "Tab", "Enter", "Ctrl+Enter",
      "Up/Down", "Left/Right", "E", "Enter", "Ctrl+Left/Right", "Ctrl+S", "Esc",
    ]);
});

it("finds a command by its exact keys", () => {
  expect(press("KeyB")).toBe("add bookmark");
  expect(press("KeyB", { ctrlKey: true })).toBe("bookmarks");
  expect(press("KeyP", { ctrlKey: true })).toBe("set or remove password");
  expect(press("KeyW", { ctrlKey: true, shiftKey: true })).toBe("close all tabs");
  expect(press("KeyS", { ctrlKey: true, shiftKey: true })).toBe("save as");
  for (const old of ["F2", "Delete", "KeyU"]) expect(press(old)).toBeUndefined();
  for (const old of ["KeyD", "KeyG"]) expect(press(old, { ctrlKey: true })).toBeUndefined();
});
