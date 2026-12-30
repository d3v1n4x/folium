// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { helpLines } from "./commands";
import {
  answered, ask, askPassword, closeBox, dragsPopup, inside, keepCorners, matches, openChoice, openEditor, openHelp, openList, openNote,
  openSearch,
} from "./palette";

/** What a ResizeObserver would call. */
let resized = () => {};
beforeAll(() => {
  // jsdom has none of these
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.setPointerCapture = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) {
      resized = callback;
    }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => closeBox());

const input = () => document.querySelector<HTMLInputElement>(".box input")!;
const rows = () => [...document.querySelectorAll(".box li span")].map((row) => row.textContent);
const help = () => document.querySelector(".box pre")!;
const press = (code: string, init: KeyboardEventInit = {}) =>
  (document.querySelector(".box input") ?? document.querySelector(".box"))!
    .dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true, ...init }));
const type = (text: string) => {
  input().value = text;
  input().dispatchEvent(new Event("input"));
};

it("filters by words in any order and case", () => {
  expect(matches("", "open")).toBe(true);
  expect(matches("PAGE go", "go to page")).toBe(true);
  expect(matches("đề thi", "ĐỀ THI toán.pdf")).toBe(true);
  expect(matches("de", "đề.pdf")).toBe(false);
  expect(matches("é".normalize("NFD"), "é".normalize("NFC"))).toBe(true);
});

it("shows the help as plain text, filtered by what is typed", () => {
  openHelp(helpLines(), () => {});
  expect(help().textContent).toBe(helpLines().join("\n"));
  expect(help().children.length).toBe(0);
  type("page FIRST");
  expect(help().textContent).toMatch(/^Home +first page$/);
  press("Enter");
  (help() as HTMLElement).click();
  expect(help().isConnected).toBe(true);
  type("nothing like this");
  expect(help().textContent).toBe("");
});

it("closes the help with Esc or a new press of Ctrl+/", () => {
  const closed = vi.fn();
  openHelp([], closed);
  press("Escape");
  openHelp([], closed);
  press("Slash", { ctrlKey: true, repeat: true }); // still held from opening it
  expect(document.querySelector(".box")).not.toBeNull();
  press("Slash", { ctrlKey: true });
  expect(document.querySelector(".box")).toBeNull();
  expect(closed).toHaveBeenCalledTimes(2);
});

it("picks from a list, starting on the current value, where Left does nothing", () => {
  const picked = vi.fn();
  openChoice("theme", ["auto", "dark"].map((label) => ({ label, run: () => picked(label) })), 1, () => {});
  press("ArrowLeft");
  expect(rows()).toEqual(["auto", "dark"]);
  press("Enter");
  expect(picked.mock.calls).toEqual([["dark"]]);
  expect(document.querySelector(".box")).toBeNull();
});

it("keeps a question open on Left", () => {
  void ask("Save?", ["Save", "Discard"], () => {});
  press("ArrowLeft");
  expect(rows()).toEqual(["Save", "Discard"]);
});

it("lets others wait for a question to be answered", async () => {
  let free = false;
  void ask("Save?", ["Save"], () => {});
  const waiting = answered().then(() => (free = true));
  await Promise.resolve();
  expect(free).toBe(false);
  closeBox();
  await waiting;
  expect(free).toBe(true);
});

it("asks one question after another", async () => {
  const question = () => document.querySelector(".box p")?.textContent;
  const answers = ["First?", "Second?", "Third?"].map((q) => ask(q, ["Yes", "No"], () => {}));
  expect(question()).toBe("First?");
  press("Enter");
  expect(await answers[0]).toBe(0);
  await vi.waitFor(() => expect(question()).toBe("Second?"));
  press("Escape");
  expect(await answers[1]).toBeNull();
  await vi.waitFor(() => expect(question()).toBe("Third?"));
  press("ArrowDown");
  press("Enter");
  expect(await answers[2]).toBe(1);
});

it("keeps the keyboard in a question", async () => {
  const other = document.body.appendChild(document.createElement("input"));
  void ask("Save?", ["Save"], () => {});
  other.focus();
  await Promise.resolve();
  expect(document.activeElement).toBe(document.querySelector(".box"));
  closeBox();
  other.focus();
  await Promise.resolve();
  expect(document.activeElement).toBe(other);
  other.remove();
});

it("asks for a password again after a wrong one, hidden, until it is right", async () => {
  const typed: string[] = [];
  const asking = askPassword("Password for a.pdf", true, async (text) => {
    typed.push(text);
    if (text !== "right") return "Wrong password";
  }, () => {});
  const title = () => document.querySelector(".box p")!.textContent;
  expect([title(), input().type]).toEqual(["Password for a.pdf", "password"]);
  type("wrong");
  press("Enter");
  press("Enter"); // still being tried
  await vi.waitFor(() => expect(title()).toBe("Wrong password"));
  expect([typed, input().value]).toEqual([["wrong"], ""]);
  type("right");
  press("Enter");
  await asking;
  expect([typed, document.querySelector(".box")]).toEqual([["wrong", "right"], null]);
});

it("shows a new password while it is typed, and takes none with Esc", async () => {
  const take = vi.fn(async () => {});
  const asking = askPassword("New password", false, take, () => {});
  expect([input().type, input().autocomplete]).toEqual(["text", "off"]);
  type("x");
  press("Escape");
  await asking;
  expect(take).not.toHaveBeenCalled();
  await expect(Promise.all([
    askPassword("Password", true, () => Promise.reject("gone"), () => {}),
    Promise.resolve().then(() => press("Enter")),
  ])).rejects.toBe("gone");
  expect(document.querySelector(".box")).toBeNull();
});

it("replaces with Enter in the second input and all with Ctrl+Enter, after searching", () => {
  const log: string[] = [];
  const add = (what: string) => (text: string | number) => log.push(`${what} ${text}`);
  openSearch(add("find"), add("step"), () => log.push("closed"), { one: add("one"), all: add("all") });
  const [find, other] = document.querySelectorAll<HTMLInputElement>(".box input");
  const press = (on: HTMLElement, code: string, init: KeyboardEventInit = {}) =>
    on.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true, ...init }));
  const done = () => log.splice(0);
  find.value = "a";
  press(find, "Enter");
  press(find, "Enter");
  press(find, "Enter", { shiftKey: true });
  expect(done()).toEqual(["find a", "step 1", "step -1"]);
  find.value = "b";
  press(find, "Tab");
  expect([document.activeElement, done()]).toEqual([other, ["find b"]]);
  other.value = " c ";
  press(other, "Enter");
  press(other, "Enter", { ctrlKey: true });
  press(other, "Enter", { ctrlKey: true, repeat: true });
  press(other, "Tab");
  expect([document.activeElement, done()]).toEqual([find, ["one  c ", "all  c "]]);
  find.value = "d";
  press(find, "Enter", { ctrlKey: true });
  press(other, "Escape");
  expect([document.querySelector(".box"), done()]).toEqual([null, ["find d", "all  c ", "closed"]]);
});

/** `count` highlights, the texts asked for and what was done to them. */
function marks(count: number) {
  const log = { asked: new Set<number>(), gone: [] as number[], removed: [] as number[], closed: vi.fn() };
  openList(Array.from({ length: count }, (_, i) => ({
    text: async () => (log.asked.add(i), `text ${i}`),
    note: i % 2 ? `note\n${i}` : "",
    go: () => log.gone.push(i),
    remove: () => log.removed.push(i),
  })), log.closed);
  return log;
}
const selected = async () => {
  await Promise.resolve(); // the texts arrive
  return document.querySelector(".box li.selected")?.textContent;
};
const times = (n: number, code: string) => {
  for (let i = 0; i < n; i++) press(code);
};

it("starts the highlight list on the first row, with only the rows and texts around the visible ones", async () => {
  const log = marks(500);
  expect(await selected()).toBe("text 0");
  expect(rows().length).toBeLessThan(20);
  times(7, "ArrowDown");
  expect(await selected()).toBe("text 7note 7");
  expect(rows().length).toBeLessThan(20);
  expect(Math.max(...log.asked)).toBeLessThan(30);
  press("Enter");
  expect(log.gone).toEqual([7]);
  expect(document.querySelector(".box")).toBeNull();
});

it("deletes with D, keeping the cursor in place, and closes after the last one", async () => {
  const log = marks(3);
  press("ArrowDown");
  press("KeyD", { key: "đ" });
  press("KeyD", { repeat: true });
  press("KeyD", { ctrlKey: true });
  expect(log.removed).toEqual([1]);
  expect(await selected()).toBe("text 2");
  press("KeyD"); // the last row: the cursor goes to the one before
  expect(await selected()).toBe("text 0");
  expect(log.closed).not.toHaveBeenCalled();
  press("KeyD");
  expect(log.removed).toEqual([1, 2, 0]);
  expect(log.closed).toHaveBeenCalledOnce();
  expect(document.querySelector(".box")).toBeNull();
});

it("closes the list of tabs with a new press of Ctrl+Tab, and no other list", () => {
  const item = { label: "a.pdf", run: () => {} };
  openChoice("tabs", [item], 0, () => {});
  press("Tab", { ctrlKey: true, repeat: true }); // still held from opening it
  dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));
  expect(rows()).toEqual(["a.pdf"]);
  press("Tab", { ctrlKey: true });
  expect(document.querySelector(".box")).toBeNull();
  openChoice("theme", [item], 0, () => {});
  press("Tab", { ctrlKey: true });
  expect(rows()).toEqual(["a.pdf"]);
});

it("keeps a popup wholly inside the window", () => {
  const popup = { width: 300, height: 100.5 };
  const place = (x: number, y: number, window = { width: 800, height: 600 }) => inside({ x, y }, popup, window);
  expect(place(20.4, 30)).toEqual({ x: 20, y: 30 });
  expect(place(-5, -900)).toEqual({ x: 0, y: 0 });
  expect(place(700, 550)).toEqual({ x: 500, y: 499 });
  expect(place(700, 550, { width: 200, height: 90 })).toEqual({ x: 0, y: 0 });
});

const box = () => document.querySelector<HTMLElement>(".box")!;
const rect = (left: number, top: number, width: number, height: number) => new DOMRect(left, top, width, height);
/** Gives an element a scrolled content, with a scrollbar 10 pixels wide at the right. */
function scrolled(el: Element) {
  el.getBoundingClientRect = () => rect(0, 0, 100, 50);
  for (const [name, value] of Object.entries({ clientWidth: 90, clientHeight: 50, scrollHeight: 200 })) {
    Object.defineProperty(el, name, { value });
  }
}

it("is dragged by the border and empty spots, not by rows, inputs, selectable text or scrollbars", () => {
  const starts = (target: Element, clientX = 5, clientY = 5) =>
    dragsPopup({ target, clientX, clientY } as unknown as MouseEvent);
  openChoice("theme", [{ label: "auto", run: () => {} }], 0, () => {});
  expect(starts(box())).toBe(true);
  expect(starts(document.querySelector(".box li span")!)).toBe(false);
  void ask("Save?", ["Save"], () => {});
  expect(starts(document.querySelector(".box p")!)).toBe(true);
  closeBox();
  openSearch(() => {}, () => {}, () => {});
  expect(starts(input())).toBe(false);
  expect(starts(document.querySelector(".box span")!)).toBe(true);
  openHelp(["a"], () => {});
  scrolled(help());
  expect(starts(help())).toBe(true);
  expect(starts(help(), 95)).toBe(false);
  openEditor("", () => {}, () => {});
  expect(starts(document.querySelector(".box textarea")!)).toBe(false);
  closeBox();

  openNote("a note", () => {});
  const note = document.querySelector<HTMLElement>(".box.note div")!;
  const style = vi.spyOn(window, "getComputedStyle").mockReturnValue({ userSelect: "text" } as CSSStyleDeclaration);
  Range.prototype.getClientRects = () => [rect(10, 10, 50, 15)] as unknown as DOMRectList;
  expect(starts(note, 20, 20)).toBe(false);
  expect(starts(note, 80, 20)).toBe(true); // right of the last word
  expect(starts(note, 5, 5)).toBe(true);
  style.mockRestore();
});

it("opens where its kind was last left, and stores a place only after a drag", () => {
  const stored = vi.fn();
  keepCorners({ search: { x: 40, y: 50 }, note: { x: 9999, y: 10 } }, stored);
  const size = (width: number, height: number) => {
    box().getBoundingClientRect = () => rect(parseFloat(box().style.left) || 0, parseFloat(box().style.top) || 0, width, height);
    resized();
  };
  const at = () => [box().style.left, box().style.top];
  const mouse = (type: string, clientX: number, clientY: number) => {
    const e = new MouseEvent(type, { clientX, clientY, bubbles: true, cancelable: true });
    box().dispatchEvent(e);
    return e;
  };
  const search = () => {
    openSearch(() => {}, () => {}, () => {});
    size(300, 40);
  };
  search();
  expect(at()).toEqual(["40px", "50px"]);
  mouse("pointerdown", 45, 55);
  expect(mouse("mousedown", 45, 55).defaultPrevented).toBe(true);
  mouse("lostpointercapture", 45, 55);
  expect(stored).not.toHaveBeenCalled();
  mouse("pointerdown", 45, 55);
  mouse("pointermove", 145, 255);
  expect(stored).not.toHaveBeenCalled();
  mouse("pointermove", 105, -20);
  mouse("lostpointercapture", 105, -20);
  mouse("pointermove", 300, 300);
  expect(stored.mock.calls).toEqual([["search", { x: 100, y: 0 }]]);
  expect(at()).toEqual(["100px", "0px"]);
  expect(document.activeElement).toBe(input());
  closeBox();

  openNote("a note", () => {});
  size(200, 100);
  expect(at()).toEqual([`${innerWidth - 200}px`, "10px"]);
  const width = innerWidth;
  innerWidth = 500;
  dispatchEvent(new Event("resize"));
  expect(at()).toEqual(["300px", "10px"]);
  innerWidth = width;
  dispatchEvent(new Event("resize"));
  expect(at()).toEqual([`${width - 200}px`, "10px"]);

  search();
  expect(at()).toEqual(["100px", "0px"]);
  mouse("pointerdown", 105, 5);
  mouse("pointermove", 125, 5);
  closeBox(); // while still held
  expect(stored.mock.lastCall).toEqual(["search", { x: 120, y: 0 }]);
});
