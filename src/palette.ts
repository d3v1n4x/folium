import type { Row } from "./annotations";
import { keyId } from "./keymap";

export interface Item { label: string; hint?: string; run: () => void }

/** Every word of the query must occur somewhere in the text, in any case. */
export function matches(query: string, text: string): boolean {
  const norm = (s: string) => s.normalize("NFC").toLowerCase();
  const haystack = norm(text);
  return norm(query).split(/\s+/).every((word) => haystack.includes(word));
}

let close: (() => void) | null = null;
let held = false;
let waiting: (() => void)[] = [];

/** A box that waits for an answer: no shortcut may replace it. */
export const modal = () => held;
export const closeBox = () => close?.();
/** Resolves once the box waiting for an answer is gone; another waiter may have opened the next one by then. */
export const answered = () => (held ? new Promise<void>((resolve) => waiting.push(resolve)) : Promise.resolve());

/** An empty box over the content; a click outside closes it, unless it keeps itself. */
export function frame(onClose: () => void, keep = false) {
  closeBox();
  const el = document.createElement("div");
  el.className = "box";
  const outside = (e: MouseEvent) => {
    if (el.contains(e.target as Node)) return;
    if (!keep) return closeBox();
    e.preventDefault(); // the focus stays in the box
    e.stopPropagation();
  };
  held = keep;
  close = () => {
    close = null;
    held = false;
    removeEventListener("mousedown", outside, true);
    el.remove();
    onClose();
    for (const resolve of waiting.splice(0)) resolve();
  };
  addEventListener("mousedown", outside, true);
  document.body.append(el);
  return el;
}

/** An input over the content; Esc or a click outside closes it. */
function box(onClose: () => void) {
  const el = frame(onClose);
  const input = document.createElement("input");
  input.spellcheck = false;
  el.append(input);
  input.addEventListener("keydown", (e) => {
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

/** A menu driven while Ctrl is held: Tab or Up/Down moves, releasing Ctrl runs the selection, Esc cancels. */
export function openSwitcher(items: Item[], onClose: () => void) {
  const listeners = new AbortController();
  const el = frame(() => {
    listeners.abort();
    onClose();
  });
  const rows = list(el);
  rows.show(items, 1); // the previously used one
  // Takes the keyboard out of a book page, which would otherwise swallow the keys.
  el.tabIndex = -1;
  el.focus();
  const options = { capture: true, signal: listeners.signal };
  addEventListener("keydown", (e) => {
    if (e.key === "Control" || e.key === "Shift") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.code === "Tab" || e.code === "ArrowDown") rows.move(1);
    else if (e.code === "ArrowUp") rows.move(-1);
    else if (e.code === "Escape") closeBox();
  }, options);
  addEventListener("keyup", (e) => {
    if (e.key === "Control") rows.enter();
  }, options);
  addEventListener("blur", closeBox, { signal: listeners.signal });
}

/** Plain text to read, filtered by what is typed; Esc or Ctrl+/ closes it. */
export function openHelp(lines: string[], onClose: () => void) {
  const { el, input } = box(onClose);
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

/** A short list to pick from, starting on the current value. */
export function openChoice(items: Item[], current: number, onClose: () => void, question?: string) {
  const el = frame(onClose, question !== undefined);
  if (question !== undefined) {
    const title = document.createElement("p");
    title.textContent = question;
    el.append(title);
    // A view that gets on screen meanwhile takes the focus.
    el.addEventListener("focusout", () => queueMicrotask(() => el.isConnected && el.focus()));
  }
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
  });
  el.focus();
}

/** Height of a row of the highlight list, in pixels, and how many show at once. */
const ROW = 46;
const SHOWN = 5;

/** The highlights, walked with Up/Down; Enter or a click jumps, D deletes, Esc closes. */
export function openList(rows: Row[], onClose: () => void) {
  const el = frame(onClose);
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
    openChoice(items, 0, () => queueMicrotask(() => (onClose(), resolve(chosen))), question);
  });
}

/** Ctrl+Enter confirms, Enter is a new line, Esc cancels. */
export function openEditor(text: string, onDone: (text: string) => void, onClose: () => void) {
  const el = frame(onClose, true);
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
  const el = frame(onClose);
  el.classList.add("note");
  el.textContent = text;
  el.tabIndex = -1;
  el.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.code === "Escape") closeBox();
  });
  el.focus();
}

/** Enter searches, then Enter / Shift+Enter walk the matches. Returns where to write "current / total". */
export function openSearch(onFind: (query: string) => void, onStep: (by: number) => void, onClose: () => void) {
  const { el, input } = box(onClose);
  el.classList.add("find");
  const count = document.createElement("span");
  el.append(count);
  let searched: string | null = null;
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.ctrlKey && e.code === "KeyF") {
      e.preventDefault();
      return input.select();
    }
    if (e.code !== "Enter" && e.code !== "NumpadEnter") return;
    e.preventDefault();
    if (input.value === searched) return onStep(e.shiftKey ? -1 : 1);
    searched = input.value;
    count.textContent = "";
    onFind(searched);
  });
  return (text: string) => (count.textContent = text);
}
