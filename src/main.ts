import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-ext-400.css";
import "@fontsource/jetbrains-mono/vietnamese-400.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import type { Command } from "./commands";
import { rain } from "./effects/rain";
import { createWeather, type Weather } from "./effects/weather";
import { EpubView } from "./epub/view";
import { Chord, CLOSE_ALL, keyId } from "./keymap";
import {
  answered, ask, boxOpen, closeBox, type Item, modal, openChoice, openList, openPageBox, openPalette, openSearch, openSwitch,
  openSwitcher,
} from "./palette";
import { addBookmark, openBookmarks } from "./panel";
import { PdfView } from "./pdf/view";
import { DoubleShift } from "./shift";
import { Tabs, tabNames } from "./tabs";
import { toast } from "./toast";
import type { Place, Viewer } from "./viewer";

interface Saved { path: string; place: Place }
interface Tab extends Saved { view?: Viewer; loading?: Promise<Viewer> }
interface Session { tabs: Saved[]; active: number; invert: boolean; theme: number; weather: boolean; raindrops: boolean }

/** Indexes are what the session stores. */
const THEMES = [null, "dark", "light"] as const;
const THEME_NAMES = ["auto", "dark", "light"];
/** The session stores whether the second is chosen. */
const WEATHERS: Weather[] = ["snow", "rain"];

const tabs = new Tabs<Tab, Saved>();
let invert = false;
let theme = 0;
/** The snow or rain effect over an open file: on or off, and which of the two. */
let weatherOn = false;
let raindrops = false;
/** Nothing is saved before the stored session has been read. */
let restored = false;
let shown: Viewer | null = null;
let stopRain: (() => void) | null = null;
let minimized = false;
let saveTimer = 0;

const weather = createWeather(document.body);
addEventListener("mousemove", weather.move, true);

const placeOf = (tab: Tab) => tab.view?.place() ?? tab.place;
const saved = (tab: Tab): Saved => ({ path: tab.path, place: placeOf(tab) });
const fileName = (path: string) => path.split(/[\\/]/).pop()!;
const isEpub = (path: string) => /\.epub$/i.test(path);
const openView = (path: string): Promise<Viewer> =>
  isEpub(path) ? EpubView.open(path, toast) : PdfView.open(path, toast);
/** The view on screen, when it is a PDF. */
const pdf = () => (shown instanceof PdfView ? shown : null);
const names = () => tabNames(tabs.items.map((tab) => tab.path));
const samePath = (a: Tab, b: Tab) => a.path.toLowerCase() === b.path.toLowerCase();
const mark = (tab: Tab) => (tabs.items.some((t) => samePath(t, tab) && t.view?.dirty) ? "*" : "");

function updateTitle() {
  const tab = tabs.current;
  void getCurrentWindow().setTitle(tab ? names()[tabs.active] + mark(tab) : "folium");
}
PdfView.onDirty = EpubView.onDirty = updateTitle;

/** Saves the file of a view; false when its changes are still only in memory. */
async function saveFile(view: Viewer, name: string, force = false): Promise<boolean> {
  try {
    await view.save(force);
    return true;
  } catch (error) {
    if (String(error) !== "changed") {
      toast(String(error));
      return false;
    }
    const answer = await ask(`${name} was changed by another program`, ["Overwrite", "Cancel"], focusContent);
    return answer === 0 && saveFile(view, name, true);
  }
}

function saveCurrent() {
  const tab = tabs.current;
  const view = tab?.view;
  if (view) void saveFile(view, fileName(tab.path));
}

/** Asks what to do with unsaved changes; false to leave everything open. */
async function settle(tab: Tab): Promise<boolean> {
  const view = tab.view;
  if (!view?.dirty) return true;
  const name = fileName(tab.path);
  const answer = await ask(`Save changes to ${name}?`, ["Save", "Discard"], focusContent);
  if (answer === 0) return saveFile(view, name);
  return answer === 1;
}

/** Settles each unsaved file once. */
async function settleAll() {
  const seen: Tab[] = [];
  for (const tab of tabs.items.filter((t) => t.view?.dirty)) {
    if (seen.some((t) => samePath(t, tab))) continue;
    seen.push(tab);
    if (!(await settle(tab))) return false;
  }
  return true;
}

function save() {
  clearTimeout(saveTimer);
  if (!restored) return Promise.resolve();
  const files = { tabs: tabs.items.map(saved), active: tabs.active };
  const session: Session = { ...files, invert, theme, weather: weatherOn, raindrops };
  return invoke("save_session", { session }).catch((error) => toast(String(error)));
}

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, 300);
}

/** The weather falls only over an open file; it rests while the window is minimized. */
function updateWeather() {
  const state = !weatherOn || !tabs.current ? "off" : minimized ? "paused" : "on";
  weather.set(state, WEATHERS[Number(raindrops)]);
}

function chooseEffect() {
  openSwitch("effect", WEATHERS, weatherOn, Number(raindrops), (on, chosen) => {
    weatherOn = on;
    raindrops = chosen === 1;
    updateWeather();
    saveSoon();
  }, focusContent);
}

/** The rain runs only while nothing is open and the window can be seen. */
function updateRain() {
  if (!tabs.current && !minimized) stopRain ??= rain(document.body);
  else {
    stopRain?.();
    stopRain = null;
  }
}

/** Puts the active tab on screen, or the rain when nothing is open. */
async function show() {
  const tab = tabs.current;
  if (tab) tabs.use(tab);
  if (shown && shown !== tab?.view) {
    shown.unmount();
    shown = null;
  }
  updateTitle();
  updateRain();
  updateWeather();
  if (!tab) return;
  try {
    tab.loading ??= openView(tab.path);
    const view = await tab.loading;
    if (!tabs.items.includes(tab)) return view.close();
    tab.view = view;
    if (tabs.current !== tab || shown === view) return;
    view.onMove = saveSoon;
    shown = view;
    view.mount(document.body, tab.place);
  } catch (error) {
    toast(String(error));
    const i = tabs.items.indexOf(tab);
    if (i < 0) return;
    park();
    tabs.remove(i);
    void show();
    saveSoon();
  }
}

/** Keeps the place of a view that is leaving the screen. */
function park() {
  const tab = tabs.current;
  if (tab) tab.place = placeOf(tab);
}

function activate(i: number) {
  park();
  tabs.active = i;
  void show();
  saveSoon();
}

/** Frees the tab's view and returns what is needed to reopen it. */
function discard(tab: Tab): Saved {
  const last = saved(tab);
  void invoke("remember_place", { ...last });
  tab.view?.close();
  if (shown === tab.view) shown = null;
  tab.view = undefined;
  tab.place = last.place;
  return last;
}

async function closeTab() {
  const tab = tabs.current;
  if (!tab) return;
  if (!(await settle(tab)) || tabs.current !== tab) return;
  // Discarded changes are shared by every tab on the file: the others load it afresh.
  if (tab.view?.dirty) {
    for (const twin of tabs.items.filter((t) => t !== tab && samePath(t, tab) && t.view)) {
      discard(twin);
      twin.loading = undefined;
    }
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

/** A tab that is not added yet, so a broken file never becomes one. */
async function load(path: string, place: Place): Promise<Tab> {
  const tab: Tab = { path, place, loading: openView(path) };
  await tab.loading;
  return tab;
}

/** Opens a tab for each file and shows the first. */
async function openPaths(paths: string[]) {
  const opened: Tab[] = [];
  for (const path of paths) {
    try {
      const twin = tabs.items.find((tab) => tab.path === path);
      const place = twin ? placeOf(twin) : await invoke<Place | null>("file_place", { path });
      opened.push(await load(path, place ?? { page: 0, part: 0, x: 0, zoom: 1, rotation: 0 }));
    } catch (error) {
      toast(String(error));
    }
  }
  if (!opened.length) return;
  park();
  for (const tab of opened) tabs.insert(tab);
  activate(tabs.items.indexOf(opened[0]));
}

async function reopenTab() {
  const closed = tabs.reopen();
  if (!closed) return;
  try {
    const tab = await load(closed.data.path, closed.data.place);
    park();
    const index = Math.min(closed.index, tabs.items.length);
    tabs.insert(tab, index);
    activate(index);
  } catch (error) {
    toast(String(error));
  }
}

async function openDialog() {
  const paths = await open({ multiple: true, filters: [{ name: "Books", extensions: ["pdf", "epub"] }] });
  if (paths) await openPaths(paths);
}

const focusContent = () => shown?.el.focus();

function goToPage() {
  const view = pdf();
  if (view) openPageBox(view.page + 1, view.pageCount, (page) => view.jump(page - 1), focusContent);
}

async function highlightList() {
  const view = shown;
  if (!view) return;
  try {
    const { rows, start } = await view.highlights();
    if (shown !== view || modal()) return;
    if (!rows.length) return toast("No highlights");
    const items = rows.map(({ where, text, note, go }) => ({
      label: text,
      hint: where,
      detail: note.replace(/\s+/g, " "),
      run: go,
    }));
    openList(items, start, focusContent);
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
  const items: Item[] = tabs.byRecency().map((tab) => ({
    label: titles[tabs.items.indexOf(tab)] + mark(tab),
    hint: tab.path.slice(0, -fileName(tab.path).length - 1),
    run: () => activate(tabs.items.indexOf(tab)),
  }));
  openSwitcher(items, focusContent);
}

function setInvert(on: boolean) {
  invert = on;
  document.documentElement.classList.toggle("inverted", on);
}

function chooseTheme() {
  const items = THEME_NAMES.map((label, i) => ({ label, run: () => (setTheme(i), saveSoon()) }));
  openChoice(items, theme, focusContent);
}

/** Applies to the title bar and, through prefers-color-scheme, to the page. */
function setTheme(next: number) {
  theme = next;
  void getCurrentWindow().setTheme(THEMES[theme]).catch((error) => toast(String(error)));
}

const commands: Command[] = [
  { title: "open", key: "Ctrl+KeyO", run: () => void openDialog() },
  { title: "close", key: "Ctrl+KeyW", file: true, run: () => void closeTab() },
  { title: "close all", key: CLOSE_ALL, file: true, run: () => void closeAllTabs() },
  { title: "save", key: "Ctrl+KeyS", file: true, run: saveCurrent },
  { key: "KeyH", file: true, run: () => shown?.highlight(false) },
  { key: "KeyN", file: true, run: () => shown?.highlight(true) },
  { key: "KeyU", file: true, run: () => shown?.editNote() },
  { key: "KeyD", file: true, run: () => shown?.deleteSelected() },
  { title: "highlights", key: "Ctrl+KeyL", file: true, run: () => void highlightList() },
  { title: "search in file", key: "Ctrl+KeyF", file: true, run: searchFile },
  { title: "bookmarks", key: "Ctrl+KeyB", file: true, run: () => void bookmarks() },
  { key: "Ctrl+KeyD", file: true, run: () => void bookmarkHere() },
  { title: "reopen closed tab", key: "Ctrl+Shift+KeyT", run: () => void reopenTab() },
  { title: "go to page", key: "Ctrl+KeyG", file: true, pdf: true, run: goToPage },
  { title: "rotate left", key: "Ctrl+Shift+ArrowLeft", file: true, pdf: true, run: () => pdf()?.rotate(-1) },
  { title: "rotate right", key: "Ctrl+Shift+ArrowRight", file: true, pdf: true, run: () => pdf()?.rotate(1) },
  { title: "invert", key: "KeyI", run: () => (setInvert(!invert), saveSoon()) },
  { title: "theme", run: chooseTheme },
  { title: "effect", run: chooseEffect },
  { title: "quit", key: "Ctrl+KeyQ", run: () => void getCurrentWindow().close() },
  { key: "Ctrl+Tab", file: true, run: switcher },
  { key: "ArrowLeft", file: true, run: () => shown?.turn(-1) },
  { key: "ArrowRight", file: true, run: () => shown?.turn(1) },
  { key: "Shift+ArrowLeft", file: true, run: () => pdf()?.pan(-1) },
  { key: "Shift+ArrowRight", file: true, run: () => pdf()?.pan(1) },
  { key: "Home", file: true, run: () => shown?.first() },
  { key: "End", file: true, run: () => shown?.last() },
  { key: "Alt+ArrowLeft", file: true, run: () => shown?.back() },
  { key: "Alt+ArrowRight", file: true, run: () => shown?.forward() },
];

const available = (command: Command) =>
  (!command.file || tabs.items.length > 0) && !(command.pdf && isEpub(tabs.current!.path));

const chord = new Chord();
addEventListener("mousedown", () => chord.reset(), true);
addEventListener("blur", () => chord.reset());

function palette() {
  chord.reset();
  const actions: Item[] = commands
    .filter((c) => c.title && available(c))
    .map((c) => ({ label: c.title!, hint: c.key?.replace(/Key|Arrow/g, ""), run: c.run }));
  openPalette(actions, focusContent);
}

const doubleShift = new DoubleShift();
addEventListener("keydown", (e) => doubleShift.press(e.key, e.repeat), true);
addEventListener("keyup", (e) => {
  if (doubleShift.release(e.key, e.timeStamp) && !modal()) boxOpen() ? closeBox() : palette();
}, true);
addEventListener("mousedown", () => doubleShift.reset(), true);
addEventListener("wheel", () => doubleShift.reset(), { capture: true, passive: true });

addEventListener("keydown", (e) => {
  if (modal()) return;
  const id = chord.press(keyId(e), e.key);
  if (id === null) return e.preventDefault();
  const command = commands.find((c) => c.key === id);
  if (command) {
    e.preventDefault(); // also keeps an N from being typed into the note editor it opens
    closeBox();
    if (available(command)) command.run();
  } else if (id === "Ctrl+KeyA") e.preventDefault();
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
addEventListener("mousedown", (e) => (e.target as Element).closest(".text")?.classList.add("selecting"));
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
    const { session, missing } = await invoke<{ session: Session; missing: string[] }>("load_session");
    for (const tab of session.tabs) tabs.insert(tab);
    tabs.active = session.active;
    setInvert(session.invert);
    setTheme(session.theme);
    weatherOn = session.weather;
    raindrops = session.raindrops;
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
  updateWeather();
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

// Files from Windows are opened one batch at a time, after the stored session is back.
let opening = restore();
function openLaunched() {
  opening = opening.then(async () => {
    const paths = await invoke<string[]>("launched_files");
    if (!paths.length) return;
    await answered(); // a question or a note being written stays in front
    closeBox();
    await openPaths(paths);
  }).catch((error) => toast(String(error)));
}
void listen("launched", openLaunched).then(openLaunched);

if (import.meta.env.DEV) Object.assign(window, { openPath: (path: string) => openPaths([path]), openPaths });
