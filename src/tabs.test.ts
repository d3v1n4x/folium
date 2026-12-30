import { describe, expect, it } from "vitest";
import { Tabs, openTab, tabNames } from "./tabs";

it("numbers tabs with equal file names", () => {
  expect(tabNames(["C:\\a\\x.pdf", "C:\\y.pdf", "D:\\b\\X.pdf"])).toEqual(["x.pdf (1)", "y.pdf", "X.pdf (2)"]);
});

it("finds the most recently used tab on a file, whatever the case of the path", () => {
  const tabs = new Tabs<{ path: string }, string>();
  const [first, other, second] = ["C:\\Sách\\a.pdf", "C:\\b\\a.pdf", "c:\\SÁCH\\A.PDF"].map((path) => ({ path }));
  for (const tab of [first, other, second]) tabs.insert(tab);
  const find = (path: string) => openTab(tabs.byRecency(), path);
  expect(find("C:\\sách\\a.pdf")).toBe(first); // never used: tab order
  tabs.use(first);
  tabs.use(second);
  tabs.use(other);
  expect(find("C:\\sách\\a.pdf")).toBe(second);
  expect(find("C:\\b\\A.pdf")).toBe(other);
  expect(find("C:\\a.pdf")).toBeUndefined();
  tabs.remove(2);
  expect(find("C:\\sách\\a.pdf")).toBe(first);
});

describe("Tabs", () => {
  const make = (...names: string[]) => {
    const tabs = new Tabs<string, string>();
    for (const name of names) tabs.insert(name);
    return tabs;
  };

  it("orders by most recent use", () => {
    const tabs = make("a", "b", "c");
    tabs.use("a");
    tabs.use("c");
    expect(tabs.byRecency()).toEqual(["c", "a", "b"]);
    tabs.remove(2);
    expect(tabs.byRecency()).toEqual(["a", "b"]);
  });

  it("reopens closed tabs, last closed first, where they were", () => {
    const tabs = make("a", "b", "c");
    tabs.active = 2;
    tabs.close(1, "b");
    expect(tabs.current).toBe("c");
    tabs.close(0, "a");
    for (let closed = tabs.reopen(); closed; closed = tabs.reopen()) tabs.insert(closed.data, closed.index);
    expect(tabs.items).toEqual(["a", "b", "c"]);
    expect(tabs.current).toBe("c");
  });

  it("reopens tabs closed all at once, the active one first, in their old order", () => {
    const tabs = make("a", "b", "c", "d");
    tabs.active = 2;
    tabs.closeAll([...tabs.items]);
    expect(tabs.items).toEqual([]);
    const order: string[] = [];
    for (let closed = tabs.reopen(); closed; closed = tabs.reopen()) {
      order.push(closed.data);
      tabs.insert(closed.data, Math.min(closed.index, tabs.items.length));
    }
    expect(order).toEqual(["c", "a", "b", "d"]);
    expect(tabs.items).toEqual(["a", "b", "c", "d"]);
  });
});
