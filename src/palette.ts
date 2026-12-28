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

/** An input over the content; Esc or a click outside closes it. */
function box(onClose: () => void) {
  closeBox();
  const el = document.createElement("div");
  el.className = "box";
  const input = document.createElement("input");
  input.spellcheck = false;
  el.append(input);
  const outside = (e: MouseEvent) => {
    if (!el.contains(e.target as Node)) closeBox();
  };
  close = () => {
    close = null;
    removeEventListener("mousedown", outside, true);
    el.remove();
    onClose();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.code === "Escape") closeBox();
  });
  addEventListener("mousedown", outside, true);
  document.body.append(el);
  input.focus();
  return { el, input };
}

export function openPalette(items: Item[], onClose: () => void) {
  const { el, input } = box(onClose);
  const list = document.createElement("ul");
  el.append(list);
  let shown: Item[] = [];
  let selected = 0;
  const run = (item: Item | undefined) => {
    if (!item) return;
    closeBox();
    item.run();
  };
  const select = (i: number) => {
    list.children[selected]?.classList.remove("selected");
    selected = (i + shown.length) % shown.length || 0;
    list.children[selected]?.classList.add("selected");
    list.children[selected]?.scrollIntoView({ block: "nearest" });
  };
  const filter = () => {
    shown = items.filter((item) => matches(input.value, `${item.label} ${item.hint ?? ""}`));
    list.replaceChildren(...shown.map((item) => {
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
    select(0);
  };
  input.addEventListener("input", filter);
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.code === "ArrowDown") select(selected + 1);
    else if (e.code === "ArrowUp") select(selected - 1);
    else if (e.code === "Enter" || e.code === "NumpadEnter") run(shown[selected]);
    else return;
    e.preventDefault();
  });
  filter();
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
