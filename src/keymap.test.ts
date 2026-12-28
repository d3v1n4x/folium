import { expect, it } from "vitest";
import { keyId } from "./keymap";

it("names a shortcut by physical key", () => {
  expect(keyId({ code: "KeyO", ctrlKey: true, altKey: false, shiftKey: false })).toBe("Ctrl+KeyO");
});
