import { expect, it } from "vitest";
import { matches } from "./palette";

it("filters by words in any order and case", () => {
  expect(matches("", "open")).toBe(true);
  expect(matches("PAGE go", "go to page")).toBe(true);
  expect(matches("đề thi", "ĐỀ THI toán.pdf")).toBe(true);
  expect(matches("de", "đề.pdf")).toBe(false);
  expect(matches("é".normalize("NFD"), "é".normalize("NFC"))).toBe(true);
});
