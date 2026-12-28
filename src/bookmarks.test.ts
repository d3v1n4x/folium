import { describe, expect, it } from "vitest";
import { type Entry, flatten, insertAfter, move, remove } from "./bookmarks";

const entry = (title: string, ...children: Entry[]): Entry => ({ title, children });
const shape = (tree: Entry[]) => flatten(tree).map((line) => ".".repeat(line.depth) + line.entry.title).join(" ");
const make = () => {
  const [a1, a2] = [entry("a1"), entry("a2")];
  const a = entry("a", a1, a2);
  const b = entry("b");
  return { tree: [a, b], a, a1, a2, b };
};

describe("bookmarks", () => {
  it("adds after the section being read, at its level", () => {
    const { tree, a1, a } = make();
    insertAfter(tree, a1, entry("x"));
    insertAfter(tree, a, entry("y"));
    insertAfter(tree, null, entry("z"));
    expect(shape(tree)).toBe("z a .a1 .x .a2 y b");
  });
  it("removes an entry with its children", () => {
    const { tree, a } = make();
    remove(tree, a);
    expect(shape(tree)).toBe("b");
  });
  it("reorders and changes the hierarchy", () => {
    const { tree, a, a1, a2, b } = make();
    expect(move(tree, b, a1, "before")).toBe(true);
    expect(shape(tree)).toBe("a .b .a1 .a2");
    move(tree, a2, a, "before");
    move(tree, a1, b, "into");
    expect(shape(tree)).toBe("a2 a .b ..a1");
    move(tree, a2, a, "after");
    expect(shape(tree)).toBe("a .b ..a1 a2");
  });
  it("never puts an entry inside itself", () => {
    const { tree, a, a1 } = make();
    expect(move(tree, a, a1, "into")).toBe(false);
    expect(move(tree, a, a, "after")).toBe(false);
    expect(shape(tree)).toBe("a .a1 .a2 b");
  });
});
