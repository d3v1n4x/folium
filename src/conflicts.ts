import { keyId } from "./keymap";
import type { Conflict, Result } from "./merge";
import { answered, closeBox, frame, modal } from "./palette";

/** Characters that are shown of a side; laying out a line of many more takes minutes. */
const LONG = 20_000;

/** Lets the user settle every conflict, after the question on screen if there is one; null when cancelled with Esc. */
export async function openConflicts(conflicts: Conflict[], onClose: () => void): Promise<Result[] | null> {
  while (modal()) await answered();
  return new Promise((resolve) => {
    let saved: Result[] | null = null;
    const el = frame("conflicts", () => queueMicrotask(() => (onClose(), resolve(saved))), true);
    el.classList.add("conflicts");
    const head = document.createElement("div");
    head.append(...["", "local", "result", "incoming"].map((name) =>
      Object.assign(document.createElement("span"), { textContent: name })));
    const list = document.createElement("ul");
    el.append(head, list);
    el.tabIndex = -1;

    const states = conflicts.map((): { result: Result; accepted: boolean } => ({ result: "local", accepted: false }));
    let selected = 0;
    /** The result being typed. */
    let area: HTMLTextAreaElement | null = null;

    const textOf = (i: number) => {
      const { result } = states[i];
      return typeof result === "string" ? conflicts[i][result] : result.text;
    };
    const cell = (text: string | null) => {
      const span = document.createElement("span");
      const cut = text && text.length > LONG ? `${text.slice(0, LONG)}…` : text;
      span.textContent = cut || (text === null ? "deleted" : "empty");
      span.classList.toggle("nothing", !text);
      return span;
    };
    const rows = conflicts.map(({ local, incoming, caption }, i) => {
      const row = document.createElement("li");
      const tick = document.createElement("span");
      row.append(tick, cell(local), cell(null), cell(incoming));
      if (caption) row.prepend(Object.assign(document.createElement("small"), { textContent: caption }));
      row.addEventListener("click", () => !area && select(i));
      list.append(row);
      return { row, tick };
    });
    const draw = (i: number) => {
      const { row, tick } = rows[i];
      tick.textContent = states[i].accepted ? "✓" : "";
      tick.nextElementSibling!.nextElementSibling!.replaceWith(area && i === selected ? area : cell(textOf(i)));
      row.classList.toggle("selected", i === selected);
    };
    const select = (i: number) => {
      const before = selected;
      selected = (i + conflicts.length) % conflicts.length;
      draw(before);
      draw(selected);
      rows[selected].row.scrollIntoView({ block: "nearest" });
    };
    /** A result that changes has to be accepted again. */
    const put = (result: Result) => {
      if (states[selected].result !== result) states[selected] = { result, accepted: false };
      draw(selected);
    };
    const accept = () => {
      states[selected].accepted = true;
      select(Math.min(selected + 1, conflicts.length - 1));
    };
    const acceptRest = (result: Result) => states.forEach((state, i) => {
      if (state.accepted) return;
      states[i] = { result, accepted: true };
      draw(i);
    });
    const save = () => {
      const open = states.findIndex((state) => !state.accepted);
      if (open >= 0) return select(open);
      saved = states.map((state) => state.result);
      closeBox();
    };

    const type = () => {
      const i = selected;
      const { local, incoming, typed } = conflicts[i];
      if (!typed) return;
      const names = typed === "names";
      const text = textOf(i) ?? local ?? incoming ?? "";
      if (text.length > LONG) return; // only a side can be taken then
      const lines = (value: string) => value.split("\n").map((line) => line.trim());
      const input = document.createElement("textarea");
      input.spellcheck = false;
      input.value = text;
      const finish = () => {
        area = null;
        draw(i);
        el.focus();
      };
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.isComposing) return;
        const enter = e.code === "Enter" || e.code === "NumpadEnter";
        if (e.code === "Escape") finish();
        else if (enter && e.ctrlKey) {
          e.preventDefault();
          const { value } = input;
          // A name can be neither empty nor in two lines.
          if (names && (lines(value).includes("") || lines(value).length !== lines(text).length)) return;
          if (value !== textOf(i)) states[i] = { result: { text: value }, accepted: false };
          finish();
        } else if (enter && names) e.preventDefault();
      });
      area = input;
      draw(i);
      input.focus();
    };

    // A view that gets on screen meanwhile takes the focus.
    el.addEventListener("focusout", () => queueMicrotask(() => {
      const wanted = area ?? el;
      if (el.isConnected && document.activeElement !== wanted) wanted.focus();
    }));
    const actions: Record<string, () => void> = {
      ArrowDown: () => select(selected + 1),
      ArrowUp: () => select(selected - 1),
      ArrowLeft: () => put("local"),
      ArrowRight: () => put("incoming"),
      "Ctrl+ArrowLeft": () => acceptRest("local"),
      "Ctrl+ArrowRight": () => acceptRest("incoming"),
      KeyE: type,
      Enter: accept,
      NumpadEnter: accept,
      "Ctrl+KeyS": save,
      Escape: closeBox,
    };
    el.addEventListener("keydown", (e) => {
      e.stopPropagation();
      e.preventDefault();
      // Held keys only walk: the Ctrl+S that opened the window or a held Enter must not settle anything.
      if (!e.repeat || e.code === "ArrowDown" || e.code === "ArrowUp") actions[keyId(e)]?.();
    });
    conflicts.forEach((_, i) => draw(i));
    el.focus();
  });
}
