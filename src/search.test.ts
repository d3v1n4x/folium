import { describe, expect, it } from "vitest";
import { findAll, Search } from "./search";

const found = (source: string, query: string) => findAll(source, query).map(([a, b]) => source.slice(a, b));

describe("findAll", () => {
  it("ignores case", () => expect(found("Đường ĐƯỜNG đường", "đường")).toEqual(["Đường", "ĐƯỜNG", "đường"]));
  it("keeps diacritics apart", () => {
    expect(found("Đường duong dương", "duong")).toEqual(["duong"]);
    expect(found("ma má mà", "má")).toEqual(["má"]);
  });
  it("matches decomposed text and runs of spaces", () => {
    const text = "a " + "Tiếng".normalize("NFD") + " \n  Việt b";
    expect(found(text, "TIẾNG  việt")).toEqual([text.slice(2, -2)]);
  });
  it("takes signs and spaces in the query as they are", () => {
    expect(found("a.b axb (A.B)  [c]\\d", "a.b")).toEqual(["a.b", "A.B"]);
    expect(found("a.b axb (A.B)  [c]\\d", " (a.b) [C]\\")).toEqual(["(A.B)  [c]\\"]);
    expect(found("e\u{301} e", "e")).toEqual(["e"]);
  });
  it("finds nothing for an empty query", () => expect(found("abc", "  ")).toEqual([]));
});

describe("Search", () => {
  const make = (pages: number[][], from: number, at: number) => {
    const shown: (number | undefined)[] = [];
    let status = "";
    const search: Search<number> = new Search<number>({
      count: pages.length,
      from,
      find: async (unit) => pages[unit],
      ahead: (m) => m >= at,
      show: (go) => go && shown.push(search.current),
      status: (text) => (status = text),
    });
    return { search, shown, status: () => status };
  };

  it("starts at the first match from where the reader is, and wraps", async () => {
    const { search, shown, status } = make([[1], [10, 12], [20]], 1, 11);
    await search.run();
    expect(shown).toEqual([12]);
    expect(status()).toBe("3 / 4");
    for (const by of [1, 1, 1, -1]) search.step(by);
    expect(shown).toEqual([12, 20, 1, 10, 1]);
  });
  it("goes back to a match behind when there is no other", async () => {
    const { search, shown } = make([[1], []], 0, 5);
    await search.run();
    expect(shown).toEqual([1]);
  });
  it("reports nothing found", async () => {
    const { search, status } = make([[], []], 0, 0);
    await search.run();
    search.step(1);
    expect(status()).toBe("0 / 0");
  });
});
