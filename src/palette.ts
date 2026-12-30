import type { Row } from "./annotations";
import { keyId } from "./keymap";

export interface Item { label: string; hint?: string; run: () => void }
/** Each kind of popup has a place of its own. */
export type Kind =
  | "bookmarks" | "conflicts" | "editor" | "help" | "highlights" | "note" | "password" | "question" | "replace"
  | "search" | "tabs" | "theme";
/** The top left corner of a popup, in window pixels. */
export interface Corner { x: number; y: number }
type Corners = Partial<Record<Kind, Corner>>;
interface Size { width: number; height: number }

/** Every word of the query must occur somewhere in the text, in any case. */
export function matches(query: string, text: string): boolean {
  const norm = (s: string) => s.normalize("NFC").toLowerCase();
  const haystack = norm(text);
  return norm(query).split(/\s+/).every((word) => haystack.includes(word));
}

/** The nearest whole pixel to `want` where a popup of this size is wholly inside the window. */
export function inside(want: Corner, popup: Size, window: Size): Corner {
  const fit = (at: number, size: number, room: number) => Math.max(0, Math.min(Math.round(at), Math.floor(room - size)));
  return { x: fit(want.x, popup.width, window.width), y: fit(want.y, popup.height, window.height) };
}

/** Whether a press on a popup drags it: not on a row, an input, text that can be selected or a scrollbar. */
export function dragsPopup({ target, clientX: x, clientY: y }: MouseEvent): boolean {
  const on = target as Element;
  if (on.closest("li:not(.empty), input, textarea")) return false;
  if (!on.matches(".box") && (on.scrollHeight > on.clientHeight || on.scrollWidth > on.clientWidth)) {
    const { left, top } = on.getBoundingClientRect();
    if (x >= left + on.clientLeft + on.clientWidth || y >= top + on.clientTop + on.clientHeight) return false;
  }
  if (getComputedStyle(on).userSelect !== "text") return true;
  const text = document.createRange();
  text.selectNodeContents(on);
  return ![...text.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
}

/** Where each kind of popup was last left; without an entry it opens where the stylesheet puts it. */
let corners: Corners = {};
let storeCorner = (_kind: Kind, _corner: Corner) => {};
export function keepCorners(stored: Corners, store: typeof storeCorner) {
  corners = { ...stored };
  storeCorner = store;
}

let close: (() => void) | null = null;
let held = false;
let waiting: (() => void)[] = [];

/** A box that waits for an answer: no shortcut may replace it. */
export const modal = () => held;
export const closeBox = () => close?.();
/** Resolves once the box waiting for an answer is gone; another waiter may have opened the next one by then. */
export const answered = () => (held ? new Promise<void>((resolve) => waiting.push(resolve)) : Promise.resolve());

/** Keeps a popup inside the window, where its kind was last left, and lets it be dragged. Returns what ends that. */
function movable(el: HTMLElement, kind: Kind) {
  const put = () => {
    for (const side of ["left", "top", "right", "transform"]) el.style.removeProperty(side);
    const box = el.getBoundingClientRect();
    const { x, y } = inside(corners[kind] ?? { x: box.left, y: box.top }, box, { width: innerWidth, height: innerHeight });
    Object.assign(el.style, { left: `${x}px`, top: `${y}px`, right: "auto", transform: "none" });
    return { x, y };
  };
  /** From the pointer to the corner, while dragging. */
  let grip: Corner | null = null;
  let moved = false;
  const drop = () => {
    if (moved) storeCorner(kind, corners[kind]!);
    grip = null;
    moved = false;
  };
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !dragsPopup(e)) return;
    const { left, top } = el.getBoundingClientRect();
    grip = { x: left - e.clientX, y: top - e.clientY };
    el.setPointerCapture(e.pointerId); // the drag goes on over a book page and outside the window
  });
  el.addEventListener("mousedown", (e) => grip && e.preventDefault()); // the focus stays where it is
  el.addEventListener("pointermove", (e) => {
    if (!grip) return;
    moved = true;
    corners[kind] = { x: e.clientX + grip.x, y: e.clientY + grip.y };
    corners[kind] = put();
  });
  el.addEventListener("lostpointercapture", drop);
  // Its content comes after the box, and may change its size at any time.
  const size = new ResizeObserver(put);
  size.observe(el);
  addEventListener("resize", put);
  return () => {
    drop();
    size.disconnect();
    removeEventListener("resize", put);
  };
}

/** An empty box over the content; a click outside closes it, unless it keeps itself. */
export function frame(kind: Kind, onClose: () => void, keep = false) {
  closeBox();
  const el = document.createElement("div");
  el.className = "box";
  const outside = (e: MouseEvent) => {
    if (el.contains(e.target as Node)) return;
    if (!keep) return closeBox();
    e.preventDefault(); // the focus stays in the box
    e.stopPropagation();
  };
  document.body.append(el);
  const settle = movable(el, kind);
  held = keep;
  close = () => {
    close = null;
    held = false;
    removeEventListener("mousedown", outside, true);
    settle();
    el.remove();
    onClose();
    for (const resolve of waiting.splice(0)) resolve();
  };
  addEventListener("mousedown", outside, true);
  return el;
}

/** An input over the content; Esc or a click outside closes it. */
function box(kind: Kind, onClose: () => void) {
  const el = frame(kind, onClose);
  const input = document.createElement("input");
  input.spellcheck = false;
  el.append(input);
  el.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.code === "Escape") closeBox();
  });
  input.focus();
  return { el, input };
}

const run = (item: Item | undefined) => {
  if (!item) return;
  closeBox();
  item.run();
};

/** Rows for the items, one of them selected. */
function list(parent: HTMLElement) {
  const el = document.createElement("ul");
  parent.append(el);
  let items: Item[] = [];
  let selected = 0;
  const select = (i: number) => {
    el.children[selected]?.classList.remove("selected");
    selected = (i + items.length) % items.length || 0;
    el.children[selected]?.classList.add("selected");
    el.children[selected]?.scrollIntoView({ block: "nearest" });
  };
  return {
    show(next: Item[], start = 0) {
      items = next;
      el.replaceChildren(...items.map((item) => {
        const row = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = item.label;
        const hint = document.createElement("small");
        hint.textContent = item.hint ?? "";
        row.append(label, hint);
        row.addEventListener("click", () => run(item));
        return row;
      }));
      selected = 0;
      select(start);
    },
    move: (step: number) => select(selected + step),
    enter: () => run(items[selected]),
  };
}

/** Plain text to read, filtered by what is typed; Esc or Ctrl+/ closes it. */
export function openHelp(lines: string[], onClose: () => void) {
  const { el, input } = box("help", onClose);
  const text = document.createElement("pre");
  el.append(text);
  const filter = () => (text.textContent = lines.filter((line) => matches(input.value, line)).join("\n"));
  input.addEventListener("input", filter);
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.ctrlKey && e.code === "Slash") {
      if (!e.repeat) closeBox();
    } else if (e.code === "ArrowDown") text.scrollBy(0, 40);
    else if (e.code === "ArrowUp") text.scrollBy(0, -40);
    else if (e.code !== "Tab") return;
    e.preventDefault();
  });
  text.addEventListener("mousedown", (e) => e.preventDefault()); // the focus stays in the input
  filter();
}

/** A short list to pick from, starting on the current value. The list of tabs also closes with the keys that open it. */
export function openChoice(kind: Kind, items: Item[], current: number, onClose: () => void, question?: string) {
  const el = frame(kind, onClose, question !== undefined);
  if (question !== undefined) {
    const title = document.createElement("p");
    title.textContent = question;
    el.append(title);
  }
  // A view that gets on screen meanwhile takes the focus.
  el.addEventListener("focusout", () => queueMicrotask(() => el.isConnected && el.focus()));
  const rows = list(el);
  rows.show(items, current);
  el.tabIndex = -1;
  el.addEventListener("keydown", (e) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.code === "ArrowDown") rows.move(1);
    else if (e.code === "ArrowUp") rows.move(-1);
    else if (e.code === "Enter" || e.code === "NumpadEnter") rows.enter();
    else if (e.code === "Escape") closeBox();
    else if (kind === "tabs" && keyId(e) === "Ctrl+Tab" && !e.repeat) closeBox();
  });
  el.focus();
}

/** Height of a row of the highlight list, in pixels, and how many show at once. */
const ROW = 46;
const SHOWN = 5;

/** The highlights, walked with Up/Down; Enter or a click jumps, D deletes, Esc closes. */
export function openList(rows: Row[], onClose: () => void) {
  const el = frame("highlights", onClose);
  el.classList.add("marks");
  el.style.setProperty("--row", `${ROW}px`);
  const view = document.createElement("div");
  const all = document.createElement("ul"); // as tall as every row, holding only those around the visible ones
  view.append(all);
  el.append(view);
  let selected = 0;

  const draw = () => {
    view.style.height = `${Math.min(rows.length, SHOWN) * ROW}px`;
    all.style.height = `${rows.length * ROW}px`;
    const first = Math.max(0, Math.floor(view.scrollTop / ROW) - SHOWN);
    all.replaceChildren(...rows.slice(first, first + 3 * SHOWN).map((row, k) => {
      const i = first + k;
      const li = document.createElement("li");
      li.style.top = `${i * ROW}px`;
      li.classList.toggle("selected", i === selected);
      const text = document.createElement("span");
      void Promise.resolve(row.text()).then((found) => (text.textContent = found));
      li.append(text);
      if (row.note) li.append(Object.assign(document.createElement("small"), { textContent: row.note.replace(/\s+/g, " ") }));
      li.addEventListener("click", () => go(i));
      return li;
    }));
  };
  const select = (i: number) => {
    selected = (i + rows.length) % rows.length;
    const top = selected * ROW;
    view.scrollTop = Math.max(top - (SHOWN - 1) * ROW, Math.min(view.scrollTop, top));
    draw();
  };
  const go = (i: number) => {
    closeBox();
    rows[i].go();
  };
  const remove = () => {
    rows.splice(selected, 1)[0].remove();
    if (rows.length) select(Math.min(selected, rows.length - 1));
    else closeBox();
  };

  view.addEventListener("scroll", draw);
  el.tabIndex = -1;
  el.addEventListener("keydown", (e) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.code === "ArrowDown") select(selected + 1);
    else if (e.code === "ArrowUp") select(selected - 1);
    else if (e.code === "Enter" || e.code === "NumpadEnter") go(selected);
    else if (keyId(e) === "KeyD" && !e.repeat) remove();
    else if (e.code === "Escape") closeBox();
  });
  draw();
  el.focus();
}

/** Asks one of the choices, after the question on screen if there is one; null when cancelled with Esc. */
export async function ask(question: string, choices: string[], onClose: () => void): Promise<number | null> {
  while (modal()) await answered();
  return new Promise((resolve) => {
    let chosen: number | null = null;
    const items = choices.map((label, i) => ({ label, run: () => (chosen = i) }));
    // The box closes before the chosen item runs.
    openChoice("question", items, 0, () => queueMicrotask(() => (onClose(), resolve(chosen))), question);
  });
}

/**
 * Asks for a password, after the question on screen if there is one; `hidden` while it is typed. Enter gives it to `take`,
 * whose answer is what is wrong with it: then it can be typed again. Resolves once taken, or with Esc.
 */
export async function askPassword(
  question: string, hidden: boolean, take: (password: string) => Promise<string | void>, onClose: () => void,
): Promise<void> {
  while (modal()) await answered();
  return new Promise((resolve, reject) => {
    let failure: { error: unknown } | null = null;
    // Before what follows takes the focus.
    const el = frame("password", () => queueMicrotask(() => {
      onClose();
      if (failure) reject(failure.error);
      else resolve();
    }), true);
    const title = document.createElement("p");
    title.textContent = question;
    const input = document.createElement("input");
    input.type = hidden ? "password" : "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    el.append(title, input);
    // A view that gets on screen meanwhile takes the focus.
    input.addEventListener("focusout", () => queueMicrotask(() => input.isConnected && input.focus()));
    let busy = false;
    input.addEventListener("keydown", async (e) => {
      e.stopPropagation();
      if (e.code === "Tab" || busy) e.preventDefault();
      if (e.isComposing || busy) return;
      if (e.code === "Escape") closeBox();
      if (e.code !== "Enter" && e.code !== "NumpadEnter") return;
      busy = true;
      try {
        const wrong = await take(input.value);
        if (wrong === undefined) return closeBox();
        title.textContent = wrong;
        if (hidden) input.value = "";
      } catch (error) {
        failure = { error };
        closeBox();
      } finally {
        busy = false;
      }
    });
    input.focus();
  });
}

/** Ctrl+Enter confirms, Enter is a new line, Esc cancels. */
export function openEditor(text: string, onDone: (text: string) => void, onClose: () => void) {
  const el = frame("editor", onClose, true);
  const area = document.createElement("textarea");
  area.spellcheck = false;
  area.rows = 8;
  area.value = text;
  el.append(area);
  area.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.code === "Escape") closeBox();
    else if (e.ctrlKey && (e.code === "Enter" || e.code === "NumpadEnter")) {
      e.preventDefault();
      const value = area.value.trim();
      closeBox();
      onDone(value);
    }
  });
  area.focus();
}

/** A whole note; Esc or a click outside closes it. */
export function openNote(text: string, onClose: () => void) {
  const el = frame("note", onClose);
  el.classList.add("note");
  const body = document.createElement("div");
  body.textContent = text;
  body.tabIndex = -1; // scrolled with the keyboard
  el.append(body);
  el.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.code === "Escape") closeBox();
  });
  body.focus();
}

/** Replaces the current match, or every one. */
export interface Replace { one(text: string): void; all(text: string): void }

/**
 * Enter searches, then Enter / Shift+Enter walk the matches. With `replace` there is a second input, for the replacement:
 * Enter there replaces the current match, and Ctrl+Enter in either every match. Returns where to write "current / total".
 */
export function openSearch(
  onFind: (query: string) => void, onStep: (by: number) => void, onClose: () => void, replace?: Replace,
) {
  const { el, input } = box(replace ? "replace" : "search", onClose);
  el.classList.add("find");
  const count = document.createElement("span");
  el.append(count);
  let searched: string | null = null;
  /** False when that was searched already. */
  const search = () => {
    if (input.value === searched) return false;
    searched = input.value;
    count.textContent = "";
    onFind(searched);
    return true;
  };
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.ctrlKey && e.code === (replace ? "KeyH" : "KeyF")) {
      e.preventDefault();
      return input.select();
    }
    if ((e.code !== "Enter" && e.code !== "NumpadEnter") || (replace && e.ctrlKey)) return;
    e.preventDefault();
    if (!search()) onStep(e.shiftKey ? -1 : 1);
  });
  if (replace) {
    el.classList.add("replace");
    const other = document.createElement("input");
    other.spellcheck = false;
    input.placeholder = "find";
    other.placeholder = "replace with";
    el.append(other);
    other.addEventListener("focus", search); // what Enter replaces can be seen before
    el.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.code === "Tab") {
        e.preventDefault();
        (e.target === input ? other : input).focus();
      } else if (e.code === "Enter" || e.code === "NumpadEnter") {
        e.preventDefault();
        if (e.ctrlKey) {
          if (e.repeat) return;
          search();
          replace.all(other.value);
        } else if (e.target === other) replace.one(other.value);
      }
    });
  }
  return (text: string) => (count.textContent = text);
}
