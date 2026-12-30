import { type Drop, type Entry, flatten, insertAfter, type Line, move, remove } from "./bookmarks";
import { keyId } from "./keymap";
import { closeBox, frame } from "./palette";
import { toast } from "./toast";
import type { Viewer } from "./viewer";

/** Pixels the mouse must travel before a press on a row is a drag rather than a click. */
const DRAG = 4;

/** Adds a bookmark at what is on screen and returns the new tree with the row it landed on. */
export async function addBookmark(view: Viewer) {
  const entry = await view.newEntry();
  const { tree, current } = await view.outline();
  insertAfter(tree, current, entry);
  const row = flatten(tree).findIndex((line) => line.entry === entry);
  await view.setOutline(tree);
  return { title: entry.title, row, tree: (await view.outline()).tree };
}

/** The Ctrl+B panel: the table of contents, edited in place. */
export async function openBookmarks(view: Viewer, onClose: () => void, stillWanted: () => boolean) {
  let { tree, current } = await view.outline();
  if (!stillWanted()) return;
  const listeners = new AbortController();
  const el = frame("bookmarks", () => {
    listeners.abort();
    onClose();
  });
  el.classList.add("toc");
  const list = document.createElement("ul");
  el.append(list);
  el.tabIndex = -1;

  let lines: Line[] = [];
  let selected = 0;
  /** One change at a time: each rebuilds the tree from what the file now holds. */
  let busy = false;

  const select = (i: number) => {
    list.children[selected]?.classList.remove("selected");
    selected = Math.max(0, Math.min(i, lines.length - 1));
    list.children[selected]?.classList.add("selected");
    list.children[selected]?.scrollIntoView({ block: "nearest" });
  };

  const render = (at: number) => {
    lines = flatten(tree);
    list.replaceChildren(...lines.map(({ entry, depth }) => {
      const row = document.createElement("li");
      row.style.setProperty("--depth", String(depth));
      const label = document.createElement("span");
      label.textContent = entry.title;
      row.append(label);
      return row;
    }));
    if (!lines.length) list.append(Object.assign(document.createElement("li"), { className: "empty", textContent: "No bookmarks" }));
    selected = 0;
    if (lines.length) select(at);
  };

  const change = async (job: () => Promise<number>) => {
    if (busy) return;
    busy = true;
    try {
      const at = await job();
      render(at);
    } catch (error) {
      toast(String(error));
      tree = (await view.outline()).tree;
      render(selected);
    }
    busy = false;
  };

  /** Edits the tree, saves it and keeps the cursor on `follow`, or on the same row. */
  const edit = (job: () => boolean, follow?: Entry) =>
    change(async () => {
      if (!job()) return selected;
      const at = follow ? flatten(tree).findIndex((line) => line.entry === follow) : selected;
      await view.setOutline(tree);
      tree = (await view.outline()).tree;
      return at;
    });

  const add = () =>
    change(async () => {
      const added = await addBookmark(view);
      tree = added.tree;
      return added.row;
    });

  const visit = (i: number) => {
    const entry = lines[i]?.entry;
    if (!entry) return;
    closeBox();
    view.visit(entry);
  };

  const rename = () => {
    const entry = lines[selected]?.entry;
    const row = list.children[selected];
    if (!entry || !row) return;
    const input = document.createElement("input");
    input.spellcheck = false;
    input.value = entry.title;
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      const title = input.value.trim();
      input.replaceWith(Object.assign(document.createElement("span"), { textContent: entry.title }));
      if (el.isConnected) el.focus();
      if (commit && title && title !== entry.title) void edit(() => ((entry.title = title), true));
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.code === "Enter" || e.code === "NumpadEnter") finish(true);
      else if (e.code === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(false));
    row.querySelector("span")!.replaceWith(input);
    input.focus();
    input.select();
  };

  // Keys the panel does not use go on to the app, which closes it first.
  el.addEventListener("keydown", (e) => {
    const id = keyId(e);
    const actions: Record<string, () => void> = {
      ArrowDown: () => select(selected + 1),
      ArrowUp: () => select(selected - 1),
      Enter: () => visit(selected),
      NumpadEnter: () => visit(selected),
      KeyE: rename,
      KeyD: () => {
        const entry = lines[selected]?.entry;
        if (entry) void edit(() => (remove(tree, entry), true));
      },
      KeyB: () => void add(),
      "Ctrl+KeyB": closeBox,
      Escape: closeBox,
    };
    if (!actions[id]) return;
    e.preventDefault();
    e.stopPropagation();
    actions[id]();
  });

  // Dragging is done by hand: the webview keeps HTML drag and drop for files.
  let drag: { from: number; x: number; y: number; moved: boolean; over?: { row: number; where: Drop } } | null = null;
  const rowAt = (e: MouseEvent) => {
    const row = (e.target as Element).closest?.("li");
    const i = row && row.parentElement === list ? [...list.children].indexOf(row) : -1;
    return i >= 0 && lines.length ? { row: row!, i } : undefined;
  };
  const clearMarks = () => {
    for (const row of list.children) row.classList.remove("before", "after", "into", "dragged");
  };
  list.addEventListener("mousedown", (e) => {
    const at = rowAt(e);
    if (!at || e.button !== 0 || (e.target as Element).tagName === "INPUT") return;
    e.preventDefault();
    el.focus();
    select(at.i);
    drag = { from: at.i, x: e.clientX, y: e.clientY, moved: false };
  });
  addEventListener("mousemove", (e) => {
    if (!drag) return;
    drag.moved ||= Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > DRAG;
    if (!drag.moved) return;
    clearMarks();
    list.children[drag.from]?.classList.add("dragged");
    drag.over = undefined;
    const at = rowAt(e);
    if (!at || at.i === drag.from) return;
    const { top, height } = at.row.getBoundingClientRect();
    const part = (e.clientY - top) / height;
    const where: Drop = part < 0.3 ? "before" : part > 0.7 ? "after" : "into";
    drag.over = { row: at.i, where };
    at.row.classList.add(where);
  }, { signal: listeners.signal });
  addEventListener("mouseup", () => {
    if (!drag) return;
    const { from, moved, over } = drag;
    drag = null;
    clearMarks();
    if (!moved) return visit(from);
    if (!over) return;
    const entry = lines[from].entry;
    const target = lines[over.row].entry;
    void edit(() => move(tree, entry, target, over.where), entry);
  }, { signal: listeners.signal });

  render(Math.max(0, flatten(tree).findIndex((line) => line.entry === current)));
  el.focus();
}
