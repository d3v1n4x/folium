import { describe, expect, it } from "vitest";
import { inQuad, type Line, onText, type Quad, quadsBetween, textBetween, words } from "./text";

const line = (text: string): Line => ({
  text,
  quads: [...text].map((_, i): Quad => [i, 0, i + 1, 0, i, 10]),
});

describe("words", () => {
  it("splits after spaces and spans the quads of each word", () => {
    expect(words(line("ab  c"))).toEqual([
      { text: "ab  ", start: 0, quad: [0, 0, 4, 0, 0, 10] },
      { text: "c", start: 4, quad: [4, 0, 5, 0, 4, 10] },
    ]);
  });

  it("stretches each word to the start of the next", () => {
    const gap = line("a b");
    gap.quads[2] = [5, 0, 6, 0, 5, 10];
    expect(words(gap)[0].quad).toEqual([0, 0, 5, 0, 0, 10]);
  });

  it("counts chars outside the BMP as one quad", () => {
    expect(words(line("𝑥 y"))[1]).toEqual({ text: "y", start: 3, quad: [2, 0, 3, 0, 2, 10] });
  });
});

describe("onText", () => {
  it("covers a line from its first to its last character, spaces between words included", () => {
    const lines = [line(" ab  c  ")];
    expect(onText(1.5, 5, lines)).toBe(true);
    expect(onText(4, 5, lines)).toBe(true); // between the words
    expect(onText(0.5, 5, lines)).toBe(false); // before the first character
    expect(onText(7, 5, lines)).toBe(false); // after the last one
    expect(onText(1.5, 11, lines)).toBe(false);
  });

  it("follows a rotated line", () => {
    // Read downwards: x 10 to 0 is the height of the line.
    const down: Line = { text: "a b", quads: [0, 1, 2].map((i): Quad => [10, i, 10, i + 1, 0, i]) };
    expect(onText(5, 1.5, [down])).toBe(true);
    expect(onText(5, 3.5, [down])).toBe(false);
    expect(onText(11, 1.5, [down])).toBe(false);
    // At 45 degrees: the corner of the bounding box is not on the line.
    const slanted: Line = { text: "ab", quads: [[0, 0, 5, 5, -1, 1], [5, 5, 10, 10, 4, 6]] };
    expect(onText(4.5, 5.5, [slanted])).toBe(true);
    expect(onText(9, 1, [slanted])).toBe(false);
  });

  it("finds nothing on a page without text", () => {
    expect(onText(1, 1, [])).toBe(false);
    expect(onText(1, 5, [line("   ")])).toBe(false);
  });
});

describe("textBetween", () => {
  const pages = new Map([[0, [line("một hai "), line("ba")]], [1, [line("bốn năm")]]]);

  it("joins lines across pages", () => {
    const text = textBetween(pages, { page: 0, line: 0, offset: 4 }, { page: 1, line: 0, offset: 3 });
    expect(text).toBe("hai\nba\nbốn".normalize("NFC"));
  });

  it("normalizes to NFC", () => {
    const decomposed = new Map([[0, [line("á".normalize("NFD"))]]]);
    const text = textBetween(decomposed, { page: 0, line: 0, offset: 0 }, { page: 0, line: 0, offset: 2 });
    expect(text).toBe("á".normalize("NFC"));
  });
});

describe("quadsBetween", () => {
  const line = (text: string, y: number): Line => ({
    text,
    quads: [...text].map((_, i) => [i, y, i + 1, y, i, y + 1]),
  });
  const pages = new Map([[0, [line("ab cd", 0), line("ef  ", 2)]], [1, [line("gh", 0)]]]);

  it("makes one quad per line, per page, without the outer spaces", () => {
    const quads = quadsBetween(pages, { page: 0, line: 0, offset: 2 }, { page: 1, line: 0, offset: 1 });
    expect(quads.get(0)).toEqual([[3, 0, 5, 0, 3, 1], [0, 2, 2, 2, 0, 3]]);
    expect(quads.get(1)).toEqual([[0, 0, 1, 0, 0, 1]]);
  });

  it("is empty for spaces only", () => {
    expect(quadsBetween(pages, { page: 0, line: 1, offset: 2 }, { page: 0, line: 1, offset: 4 }).size).toBe(0);
  });

  it("hits a point inside a quad", () => {
    expect(inQuad(1.5, 0.5, [1, 0, 2, 0, 1, 1])).toBe(true);
    expect(inQuad(2.5, 0.5, [1, 0, 2, 0, 1, 1])).toBe(false);
  });
});
