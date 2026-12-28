export interface Item { label: string; hint?: string; run: () => void }

/** Every word of the query must occur somewhere in the text, in any case. */
export function matches(query: string, text: string): boolean {
  const norm = (s: string) => s.normalize("NFC").toLowerCase();
  const haystack = norm(text);
  return norm(query).split(/\s+/).every((word) => haystack.includes(word));
}

let close: (() => void) | null = null;

export const boxOpen = () => close !== null;
export const closeBox = () => close?.();

/** An empty box over the content; a click outside closes it. */
function frame(onClose: () => void) {
  closeBox();
  const el = document.createElement("div");
  el.className = "box";
  const outside = (e: MouseEvent) => {
    if (!el.contains(e.target as Node)) closeBox();
  };
  close = () => {
    close = null;
    removeEventListener("mousedown", outside, true);
    el.remove();
    onClose();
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

export function openPalette(items: Item[], onClose: () => void) {
  const { el, input } = box(onClose);
  const rows = list(el);
  const filter = () => rows.show(items.filter((item) => matches(input.value, `${item.label} ${item.hint ?? ""}`)));
  input.addEventListener("input", filter);
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.code === "ArrowDown") rows.move(1);
    else if (e.code === "ArrowUp") rows.move(-1);
    else if (e.code === "Enter" || e.code === "NumpadEnter") rows.enter();
    else return;
    e.preventDefault();
  });
  filter();
}

/** A short list to pick from, starting on the current value. */
export function openChoice(items: Item[], current: number, onClose: () => void) {
  const el = frame(onClose);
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

export function openPageBox(current: number, total: number, onPage: (page: number) => void, onClose: () => void) {
  const { el, input } = box(onClose);
  el.classList.add("goto");
  input.inputMode = "numeric";
  const count = document.createElement("span");
  count.textContent = `${current} / ${total}`;
  el.append(count);
  input.addEventListener("keydown", (e) => {
    if (e.code !== "Enter" && e.code !== "NumpadEnter") return;
    const page = Number(input.value.trim());
    closeBox();
    if (Number.isInteger(page) && page >= 1) onPage(Math.min(page, total));
  });
}
