import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-ext-400.css";
import "@fontsource/jetbrains-mono/vietnamese-400.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { commandFor, helpLines, type Title } from "./commands";
import { rain } from "./effects/rain";
import { EpubView } from "./epub/view";
import {
  answered, ask, closeBox, type Corner, keepCorners, type Kind, modal, openChoice, openHelp, openList, openSearch,
} from "./palette";
import { addBookmark, openBookmarks } from "./panel";
import { PdfView } from "./pdf/view";
import { Tabs, heldByAnother, openTab, samePath, tabNames, unused } from "./tabs";
import { toast } from "./toast";
import type { Place, Viewer } from "./viewer";

interface Saved { path: string; place: Place }
/** Without `loading` and `view` the tab is asleep. */
interface Tab extends Saved {
  loading?: Promise<Viewer>;
  view?: Viewer;
  history?: Viewer["history"];
  /** When its view was last on screen, or loaded. */
  left?: number;
}
interface Session { tabs: Saved[]; active: number; invert: boolean; theme: number }
interface Restored { session: Session; missing: string[]; popups: Partial<Record<Kind, Corner>> }

/** Indexes are what the session stores. */
const THEMES = [null, "dark", "light"] as const;
const THEME_NAMES = ["auto", "dark", "light"];

const tabs = new Tabs<Tab, Saved>();
let invert = false;
let theme = 0;
/** Nothing is saved before the stored session has been read. */
let restored = false;
/** The view of the active tab, from when it starts drawing. */
let shown: Viewer | null = null;
/** The view before it, on screen until the active tab is drawn. */
let leaving: Viewer | null = null;
let stopRain: (() => void) | null = null;
let minimized = false;
let saveTimer = 0;

/** A view knows its place only from when it is on screen. */
const placeOf = (tab: Tab) => (tab.view && tab.view === shown ? shown.place() : tab.place);
const saved = (tab: Tab): Saved => ({ path: tab.path, place: placeOf(tab) });
const fileName = (path: string) => path.split(/[\\/]/).pop()!;
const isEpub = (path: string) => /\.epub$/i.test(path);
const openView = (path: string): Promise<Viewer> =>
  isEpub(path) ? EpubView.open(path, toast) : PdfView.open(path, toast);
/** The view on screen, when it is a PDF. */
const pdf = () => (shown instanceof PdfView ? shown : null);
const names = () => tabNames(tabs.items.map((tab) => tab.path));
const mark = (tab: Tab) => (tabs.items.some((t) => samePath(t.path, tab.path) && t.view?.dirty) ? "*" : "");

function updateTitle() {
  const tab = tabs.current;
  void getCurrentWindow().setTitle(tab ? names()[tabs.active] + mark(tab) : "folium");
}
PdfView.onDirty = EpubView.onDirty = updateTitle;

/** Saves the file of a view; false when its changes are still only in memory. */
async function saveFile(view: Viewer, path: string, force = false): Promise<boolean> {
  try {
    await view.save(force);
    refused.delete(path.toLowerCase());
    return true;
  } catch (error) {
    if (String(error) !== "changed") {
      toast(String(error));
      return false;
    }
    const question = `${fileName(path)} was changed by another program`;
    const answer = await ask(question, ["Overwrite", "Cancel"], focusContent);
    return answer === 0 && saveFile(view, path, true);
  }
}

function saveCurrent() {
  const tab = tabs.current;
  const view = tab?.view;
  if (view) void saveFile(view, tab.path);
}

/** Asks what to do with unsaved changes; false to leave everything open. */
async function settle(tab: Tab): Promise<boolean> {
  if (tab.view?.dirty) await autosave; // it may be this file that is being saved
  const view = tab.view;
  if (!view?.dirty) return true;
  const answer = await ask(`Save changes to ${fileName(tab.path)}?`, ["Save", "Discard"], focusContent);
  if (answer === 0) return saveFile(view, tab.path);
  return answer === 1;
}

/** Above 0 while `settleAll` runs: what was discarded must not be saved by a tab going to sleep. */
let settling = 0;

/** Settles each unsaved file once. */
async function settleAll() {
  settling++;
  try {
    const seen: Tab[] = [];
    for (const tab of tabs.items.filter((t) => t.view?.dirty)) {
      if (seen.some((t) => samePath(t.path, tab.path))) continue;
      seen.push(tab);
      if (!(await settle(tab))) return false;
    }
    return true;
  } finally {
    settling--;
  }
}

function save() {
  clearTimeout(saveTimer);
  if (!restored) return Promise.resolve();
  const files = { tabs: tabs.items.map(saved), active: tabs.active };
  const session: Session = { ...files, invert, theme };
  return invoke("save_session", { session }).catch((error) => toast(String(error)));
}

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, 300);
}

/** The rain runs only while nothing is open and the window can be seen. */
function updateRain() {
  if (!tabs.current && !minimized) stopRain ??= rain(document.body);
  else {
    stopRain?.();
    stopRain = null;
  }
}

/** Loads the file of a tab, unless it is loaded already. */
async function load(tab: Tab) {
  const loading = (tab.loading ??= openView(tab.path));
  const view = await loading;
  if (tab.loading !== loading) return view.close(); // the tab was closed meanwhile
  if (tab.view) return;
  tab.view = view;
  tab.left = performance.now();
  if (tab.history) view.history = tab.history;
}

/** Takes the view of the active tab away, but leaves the last one that was drawn on screen, out of reach. */
function leave() {
  const tab = tabs.items.find((t) => t.view && t.view === shown);
  if (tab) {
    tab.place = placeOf(tab);
    tab.left = performance.now();
  }
  if (leaving) shown?.unmount();
  else if (shown) {
    leaving = shown;
    leaving.layer.inert = true;
  }
  shown = null;
}

function removeLeaving() {
  if (!leaving) return;
  leaving.unmount();
  leaving.layer.inert = false;
  leaving = null;
}

/** Puts the active tab on screen as soon as it is drawn, or the rain when nothing is open. */
async function show() {
  const tab = tabs.current;
  if (tab) tabs.use(tab);
  if (shown && shown !== tab?.view) leave();
  updateTitle();
  updateRain();
  if (!tab) return removeLeaving();
  if (leaving && leaving === tab.view) {
    shown = leaving;
    leaving = null;
    shown.layer.inert = false;
    return shown.el.focus();
  }
  try {
    await load(tab);
    const { view } = tab;
    if (!view || tabs.current !== tab || shown === view) return;
    view.onMove = saveSoon;
    shown = view;
    void view.mount(document.body, tab.place).then(() => {
      if (shown === view) removeLeaving();
    });
  } catch (error) {
    const i = tabs.items.indexOf(tab);
    if (i < 0) return;
    toast(String(error));
    const before = tabs.items.find((t) => t.view && t.view === leaving);
    const active = tabs.current === tab;
    discard(tab);
    tabs.remove(i);
    if (active && before) tabs.active = tabs.items.indexOf(before);
    void show();
    saveSoon();
  }
}

/** Resolves once the tab is loaded, or gone because it could not be. */
function activate(i: number) {
  tabs.active = i;
  saveSoon();
  return show();
}

/** Frees the tab's file and returns what is needed to reopen it. */
function discard(tab: Tab): Saved {
  const last = saved(tab);
  void invoke("remember_place", { ...last });
  tab.view?.close();
  if (shown === tab.view) shown = null;
  if (leaving === tab.view) leaving = null;
  tab.history = tab.view?.history ?? tab.history;
  tab.view = tab.loading = undefined;
  tab.place = last.place;
  if (!heldByAnother(tabs.items, tab)) refused.delete(tab.path.toLowerCase());
  return last;
}

/** How long a tab stays awake after leaving the screen. */
let sleepAfter = 5 * 60_000;
let sleepTimer = window.setInterval(sleepTabs, 10_000);
let falling = false;
/** The save before sleep under way, or the last one; never rejects. */
let autosave: Promise<unknown> = Promise.resolve();
/** Files (in lower case) whose save before sleep failed, said once until one succeeds. */
const refused = new Set<string>();

/** Frees the tabs not used for a while, saving their changes first. One that cannot be saved stays awake. */
async function sleepTabs() {
  if (falling) return;
  falling = true;
  const messages: string[] = [];
  for (const tab of unused(tabs.items, tabs.current, performance.now() - sleepAfter)) {
    const { view } = tab;
    // While questions about unsaved changes are answered nothing is saved, and the user may take the tab back anytime.
    const idle = () =>
      !modal() && !settling && !closing && tab.view === view && tabs.items.includes(tab) && tabs.current !== tab;
    if (!view || !idle()) continue;
    if (view.dirty && !heldByAnother(tabs.items, tab)) {
      const key = tab.path.toLowerCase();
      const saving = view.save(false);
      autosave = saving.catch(() => {});
      try {
        await saving;
        refused.delete(key);
      } catch (error) {
        tab.left = performance.now(); // try again after as long
        const changed = "Cannot save: the file was changed by another program";
        const reason = String(error) === "changed" ? changed : String(error);
        if (!refused.has(key)) messages.push(`${fileName(tab.path)}: ${reason}. Its changes are kept.`);
        refused.add(key);
        continue;
      }
    }
    // Changed again during the save: it stays for the next time.
    if (idle() && (!view.dirty || heldByAnother(tabs.items, tab))) discard(tab);
  }
  if (messages.length) toast(messages.join(" "));
  falling = false;
}

async function closeTab() {
  const tab = tabs.current;
  if (!tab) return;
  if (!(await settle(tab)) || tabs.current !== tab) return;
  // Discarded changes are shared by every tab on the file: the others load it afresh.
  if (tab.view?.dirty) {
    for (const twin of tabs.items.filter((t) => t !== tab && samePath(t.path, tab.path))) discard(twin);
  }
  tabs.close(tabs.active, discard(tab));
  void show();
  saveSoon();
}

async function closeAllTabs() {
  if (!(await settleAll())) return;
  const current = tabs.current;
  if (!current) return;
  const data = tabs.items.map((tab) => (tab === current ? saved(tab) : discard(tab)));
  discard(current); // last, so its place is the one remembered for a file open twice
  tabs.closeAll(data);
  void show();
  saveSoon();
}

/** Opens each file, asking about those already open. The first one that loads is shown; the others start asleep. */
async function openPaths(paths: string[]) {
  while (modal()) await answered(); // a question or a note being written stays in front
  closeBox();
  let first = true;
  for (const path of paths) {
    try {
      let tab: Tab | undefined;
      const twin = openTab(tabs.byRecency(), path);
      if (twin) {
        const answer = await ask(`${fileName(path)} is already open`, ["Use open tab", "New tab"], focusContent);
        if (answer === null) continue;
        // The tab may be gone: it could have been closing when its file was asked for.
        if (answer === 0 && tabs.items.includes(twin)) tab = twin;
      }
      if (!tab) {
        const place = twin ? placeOf(twin) : await invoke<Place | null>("file_place", { path });
        tab = { path, place: place ?? { page: 0, part: 0, x: 0, zoom: 1, rotation: 0 } };
        tabs.insert(tab);
      }
      if (!first) continue;
      await activate(tabs.items.indexOf(tab));
      first = !tabs.items.includes(tab);
    } catch (error) {
      toast(String(error));
    }
  }
  saveSoon();
}

function reopenTab() {
  const closed = tabs.reopen();
  if (!closed) return;
  const index = Math.min(closed.index, tabs.items.length);
  tabs.insert(closed.data, index);
  void activate(index);
}

async function openDialog() {
  const paths = await open({ multiple: true, filters: [{ name: "Books", extensions: ["pdf", "epub"] }] });
  if (paths) await inTurn(() => openPaths(paths));
}

const focusContent = () => shown?.el.focus();

async function highlightList() {
  const view = shown;
  if (!view) return;
  try {
    const rows = await view.highlights();
    if (shown !== view || modal()) return;
    if (!rows.length) return toast("No highlights");
    openList(rows, focusContent);
  } catch (error) {
    toast(String(error));
  }
}

function searchFile() {
  const view = shown;
  if (!view) return;
  const status = openSearch(
    (query) => view.find(query, status),
    (by) => view.findStep(by),
    () => {
      view.endFind();
      focusContent();
    },
  );
}

async function bookmarks() {
  const view = shown;
  if (!view) return;
  try {
    await openBookmarks(view, focusContent, () => shown === view && !modal());
  } catch (error) {
    toast(String(error));
  }
}

async function bookmarkHere() {
  const view = shown;
  if (!view) return;
  try {
    const { title } = await addBookmark(view);
    toast(`Bookmark added: ${title}`);
  } catch (error) {
    toast(String(error));
  }
}

/** The open tabs, most recently used first. */
function switcher() {
  const titles = names();
  const items = tabs.byRecency().map((tab) => ({
    label: titles[tabs.items.indexOf(tab)] + mark(tab),
    hint: tab.path.slice(0, -fileName(tab.path).length - 1),
    run: () => {
      const i = tabs.items.indexOf(tab);
      if (i >= 0) void activate(i); // it is gone when its file could not be opened meanwhile
    },
  }));
  openChoice("tabs", items, 0, focusContent);
}

function setInvert(on: boolean) {
  invert = on;
  document.documentElement.classList.toggle("inverted", on);
}

function chooseTheme() {
  const items = THEME_NAMES.map((label, i) => ({ label, run: () => (setTheme(i), saveSoon()) }));
  openChoice("theme", items, theme, focusContent);
}

/** Applies to the title bar and, through prefers-color-scheme, to the page. */
function setTheme(next: number) {
  theme = next;
  void getCurrentWindow().setTheme(THEMES[theme]).catch((error) => toast(String(error)));
}

function help() {
  // The filter takes the selection away from a PDF page; a book page is a document with its own.
  const selection = getSelection()!;
  const range = selection.isCollapsed ? null : selection.getRangeAt(0).cloneRange();
  openHelp(helpLines(), () => {
    focusContent();
    if (!range) return;
    selection.removeAllRanges();
    selection.addRange(range);
  });
}

const actions: Record<Title, () => void> = {
  highlight: () => shown?.highlight(false),
  "highlight with note": () => shown?.highlight(true),
  "edit note, or rename bookmark": () => shown?.editNote(),
  "delete highlight or bookmark": () => shown?.deleteSelected(),
  "add bookmark": () => void bookmarkHere(),
  invert: () => (setInvert(!invert), saveSoon()),
  theme: chooseTheme,
  "rotate right": () => pdf()?.rotate(),
  "previous page": () => shown?.turn(-1),
  "next page": () => shown?.turn(1),
  "first page": () => shown?.first(),
  "last page": () => shown?.last(),
  back: () => shown?.back(),
  forward: () => shown?.forward(),
  bookmarks: () => void bookmarks(),
  "highlight list": () => void highlightList(),
  search: searchFile,
  open: () => void openDialog(),
  save: saveCurrent,
  quit: () => void getCurrentWindow().close(),
  "close tab": () => void closeTab(),
  "close all tabs": () => void closeAllTabs(),
  "reopen closed tab": reopenTab,
  "switch tab": switcher,
  help,
};

addEventListener("keydown", (e) => {
  if (modal()) return;
  const command = commandFor(e);
  if (command) {
    e.preventDefault(); // also keeps an N from being typed into the note editor it opens
    if ((command.title === "help" || command.title === "switch tab") && e.repeat) return; // still held from closing it
    closeBox();
    const available = (!command.file || tabs.items.length > 0) && !(command.pdf && isEpub(tabs.current!.path));
    if (available) actions[command.title]();
  } else if (e.ctrlKey && e.code === "KeyA") e.preventDefault();
});

addEventListener("wheel", (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  shown?.zoomBy(Math.exp(-e.deltaY / 1000), e.clientX, e.clientY);
}, { passive: false });

addEventListener("copy", (e) => {
  const text = shown?.selectedText();
  if (text == null) return;
  e.clipboardData!.setData("text/plain", text);
  e.preventDefault();
});

// While dragging, a layer under the words catches the pointer so the selection does not jump around.
addEventListener("mousedown", (e) => {
  if (e.defaultPrevented) return; // the page was grabbed instead
  (e.target as Element).closest(".text")?.classList.add("selecting");
});
addEventListener("mouseup", () => {
  for (const layer of document.querySelectorAll(".text.selecting")) layer.classList.remove("selecting");
});
addEventListener("contextmenu", (e) => e.preventDefault());

// Moving to a screen with another scale factor changes the needed bitmap size.
function watchPixelRatio() {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => {
    shown?.relayout();
    watchPixelRatio();
  }, { once: true });
}
watchPixelRatio();

async function restore() {
  try {
    const { session, missing, popups } = await invoke<Restored>("load_session");
    keepCorners(popups, (kind, corner) =>
      void invoke("save_popup", { kind, corner }).catch((error) => toast(String(error))));
    for (const tab of session.tabs) tabs.insert(tab);
    tabs.active = session.active;
    setInvert(session.invert);
    theme = session.theme; // the window was made with it
    if (missing.length) toast(`Missing, not restored: ${missing.map(fileName).join(", ")}`);
  } catch (error) {
    toast(String(error));
  }
  restored = true;
  await show();
}

// WebView2 does not report a minimized window as hidden, so ask the window itself.
void getCurrentWindow().onResized(async () => {
  minimized = await getCurrentWindow().isMinimized();
  updateRain();
});

// The rain keeps a faded trail in the old colours, so start it again when the theme changes.
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  stopRain?.();
  stopRain = null;
  updateRain();
});

let closing = false;
void getCurrentWindow().onCloseRequested(async (event) => {
  if (closing) return event.preventDefault();
  closing = true;
  if (await settleAll()) await save();
  else event.preventDefault();
  closing = false;
});

// Files are opened one batch at a time, after the stored session is back.
let opening = restore();
function inTurn(job: () => Promise<void>) {
  opening = opening.then(job).catch((error) => toast(String(error)));
  return opening;
}
const openLaunched = () => inTurn(async () => {
  const paths = await invoke<string[]>("launched_files");
  if (paths.length) await openPaths(paths);
});
void listen("launched", openLaunched).then(openLaunched);

if (import.meta.env.DEV) {
  const opened = (paths: string[]) => inTurn(() => openPaths(paths));
  const sleepSooner = (ms: number) => {
    sleepAfter = ms;
    clearInterval(sleepTimer);
    sleepTimer = window.setInterval(sleepTabs, ms / 10);
  };
  Object.assign(window, { openPath: (path: string) => opened([path]), openPaths: opened, sleepAfter: sleepSooner });
}
