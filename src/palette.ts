export interface Item { label: string; hint?: string; detail?: string; run: () => void }

/** Every word of the query must occur somewhere in the text, in any case. */
export function matches(query: string, text: string): boolean {
  const norm = (s: string) => s.normalize("NFC").toLowerCase();
  const haystack = norm(text);
  return norm(query).split(/\s+/).every((word) => haystack.includes(word));
}

let close: (() => void) | null = null;
let held = false;
let waiting: (() => void)[] = [];

export const boxOpen = () => close !== null;
/** A box that waits for an answer: no shortcut may replace it. */
export const modal = () => held;
export const closeBox = () => close?.();
/** Resolves once no box is waiting for an answer. */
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
        if (item.detail) {
          const detail = document.createElement("p");
          detail.textContent = item.detail;
          row.append(detail);
        }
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
export function openChoice(items: Item[], current: number, onClose: () => void, question?: string) {
  const el = frame(onClose, question !== undefined);
  if (question !== undefined) {
    const title = document.createElement("p");
    title.textContent = question;
    el.append(title);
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

/**
 * A slide switch and, while it is on, the choices with the current one marked. It stays open after a change: Up/Down
 * moves, Enter or a click applies, Left/Right slides the switch.
 */
export function openSwitch(
  title: string,
  choices: string[],
  on: boolean,
  chosen: number,
  onChange: (on: boolean, chosen: number) => void,
  onClose: () => void,
) {
  const el = frame(onClose);
  el.classList.add("switch");
  const list = document.createElement("ul");
  el.append(list);
  const rows = [title, ...choices].map((text, i) => {
    const row = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = text;
    row.append(label, document.createElement("i"));
    row.setAttribute("role", i ? "radio" : "switch");
    row.addEventListener("click", () => {
      selected = i;
      apply();
    });
    list.append(row);
    return row;
  });
  let selected = 0; // the switch, so that Enter right away slides it

  const render = () => {
    if (!on) selected = 0;
    rows.forEach((row, i) => {
      row.hidden = i > 0 && !on;
      row.classList.toggle("selected", i === selected);
      row.setAttribute("aria-checked", String(i ? i - 1 === chosen : on));
    });
  };
  const set = (nextOn: boolean, nextChosen: number) => {
    if (nextOn === on && nextChosen === chosen) return render();
    on = nextOn;
    chosen = nextChosen;
    render();
    onChange(on, chosen);
  };
  const apply = () => (selected ? set(on, selected - 1) : set(!on, chosen));
  const move = (step: number) => {
    const count = on ? rows.length : 1;
    selected = (selected + step + count) % count;
    render();
  };

  el.tabIndex = -1;
  el.addEventListener("keydown", (e) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.code === "ArrowDown") move(1);
    else if (e.code === "ArrowUp") move(-1);
    else if (e.code === "ArrowLeft") set(false, chosen);
    else if (e.code === "ArrowRight") set(true, chosen);
    else if (e.code === "Enter" || e.code === "NumpadEnter") apply();
    else if (e.code === "Escape") closeBox();
  });
  render();
  el.focus();
}

/** A list walked with Up/Down and picked with Enter or a click; Esc closes it. */
export function openList(items: Item[], start: number, onClose: () => void) {
  const el = frame(onClose);
  el.classList.add("marks");
  const rows = list(el);
  rows.show(items, start);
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
  el.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
}

/** Asks one of the choices; null when cancelled with Esc. */
export function ask(question: string, choices: string[], onClose: () => void): Promise<number | null> {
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
