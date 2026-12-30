import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-ext-400.css";
import "@fontsource/jetbrains-mono/vietnamese-400.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save as chooseFile } from "@tauri-apps/plugin-dialog";
import { commandFor, helpLines, type Title } from "./commands";
import { openConflicts } from "./conflicts";
import { deleteRow, type Draft, hideDraft, readDraft, rowOf, writeDraft } from "./drafts";
import { rain } from "./effects/rain";
import { EpubView } from "./epub/view";
import {
  answered, ask, closeBox, type Corner, keepCorners, type Kind, modal, openChoice, openHelp, openList, openSearch,
  type Replace,
} from "./palette";
import { addBookmark, openBookmarks } from "./panel";
import { PdfView } from "./pdf/view";
import { Tabs, openTab, samePath, tabNames, unnamed, unsaved, UNTITLED, unused } from "./tabs";
import { toast } from "./toast";
import { isBook, isEditable, NO_PASSWORD, type Place, type Viewer } from "./viewer";

interface Saved { path: string; place: Place }
/** The number of the unsaved changes kept in the database while the tab sleeps. */
interface Stored extends Saved { draft?: number | null }
/** Its `path` is `UNTITLED` until the first save. Without `loading` and `view` the tab is asleep. */
interface Tab extends Saved {
  /** Its unsaved changes, kept while it sleeps. */
  draft?: Draft | null;
  loading?: Promise<Viewer>;
  view?: Viewer;
  history?: Viewer["history"];
  /** When its view was last on screen, loaded or saved. */
  left?: number;
  /** Its file could not be loaded; the tab is there for its unsaved changes. */
  failed?: boolean;
  /** Made for a file that has not been on screen yet: it goes for good when that does not open. */
  fresh?: boolean;
}
interface Session { tabs: Stored[]; active: number; invert: boolean; theme: number }
interface Restored { session: Session; missing: string[]; kept: string[]; popups: Partial<Record<Kind, Corner>> }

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
const isPdf = (path: string) => /\.pdf$/i.test(path);
const typeOf = (path: string) => path.split(".").pop()!.toLowerCase();
/** The types a file can be saved as; a text file can become another of its group. */
const TYPES = [{ txt: "Text", md: "Markdown", json: "JSON", xml: "XML" }, { pdf: "PDF" }, { epub: "EPUB" }] as Record<string, string>[];
const isText = (path: string) => path === UNTITLED || typeOf(path) in TYPES[0];
const newPlace = (): Place => ({ page: 0, part: 0, x: 0, zoom: 1, rotation: 0 });
async function viewFor(path: string) {
  if (!isText(path)) return isPdf(path) ? PdfView : EpubView;
  const { TextView } = await import("./text/view"); // the editor is only loaded when it is needed
  TextView.onDirty = changed;
  return TextView;
}
async function openView({ path, draft }: Tab): Promise<Viewer> {
  const changes = draft == null ? undefined : await readDraft(draft);
  return (await viewFor(path)).open(path, toast, changes);
}
/** The view on screen, when it is a PDF. */
const pdf = () => (shown instanceof PdfView ? shown : null);
/** The view on screen, unless it is a text file. */
const book = () => (shown && isBook(shown) ? shown : null);
/** The view on screen, when it is a text file. */
const editable = () => (shown && isEditable(shown) ? shown : null);
const names = () => tabNames(tabs.items.map((tab) => tab.path));
/** The other tabs on the file of a tab. */
const twins = (tab: Tab) => tabs.items.filter((t) => t !== tab && samePath(t.path, tab.path));
const mark = (tab: Tab) => (unsaved(tab) ? "*" : "");

function updateTitle() {
  const tab = tabs.current;
  void getCurrentWindow().setTitle(tab ? names()[tabs.active] + mark(tab) : "folium");
}
/** A file got or lost unsaved changes. */
function changed() {
  tabs.items.forEach(tidyDraft);
  updateTitle();
}
PdfView.onDirty = EpubView.onDirty = changed;

/** Forgets the changes kept for a tab: they are saved, discarded or taken back. */
function dropDraft(tab: Tab) {
  if (tab.draft == null) return;
  const row = rowOf(tab.draft);
  if (row !== null) void deleteRow(row).catch((error) => toast(String(error)));
  tab.draft = undefined;
  saveSoon();
}

/** Forgets the changes kept for a loaded tab that has none any more, or may not have them in the database. */
function tidyDraft(tab: Tab) {
  const { view } = tab;
  if (view && (!view.dirty || (view.secret && rowOf(tab.draft) !== null))) dropDraft(tab);
}

/** The last save, over once it settles; never rejects. One at a time, as each may change what the next one meets. */
let saving: Promise<unknown> = Promise.resolve();

/** Saves the changes of a tab, waking it first; false when they are still unsaved. */
function saveTab(tab: Tab, how: (tab: Tab) => Promise<boolean> = write): Promise<boolean> {
  const done = saving.then(() => how(tab)).catch((error) => {
    if (error !== NO_PASSWORD) toast(String(error));
    return false;
  });
  saving = done;
  return done;
}

/** Asks for a file and writes the tab with its changes to that one, which is the file of the tab from then on. */
async function writeAs(tab: Tab): Promise<boolean> {
  const own = unnamed(tab) ? "txt" : typeOf(tab.path);
  const group = TYPES.find((types) => own in types)!;
  const types = [own, ...Object.keys(group).filter((type) => type !== own)]; // the dialog starts with the first
  const path = await chooseFile({
    defaultPath: unnamed(tab) ? undefined : tab.path,
    filters: types.map((type) => ({ name: group[type], extensions: [type] })),
  });
  if (path === null) return false;
  if (!types.includes(typeOf(path))) throw `${fileName(path)}: only possible as ${types.join(", ")}`;
  if (openTab(tabs.items.filter((t) => t !== tab), path)) throw `${fileName(path)} is open in another tab`;
  if (samePath(path, tab.path)) return write(tab);
  await load(tab);
  const { view } = tab;
  if (!view) return false; // the tab was closed meanwhile
  tab.left = performance.now(); // it must not fall asleep during the save
  await view.saveAs(path);
  tab.path = path;
  dropDraft(tab); // it is about the file before
  changed();
  saveSoon();
  return true;
}

async function write(tab: Tab, force = false): Promise<boolean> {
  if (unnamed(tab)) return writeAs(tab);
  await load(tab);
  const { view } = tab;
  if (!view) return false; // the tab was closed meanwhile
  tab.left = performance.now(); // it must not fall asleep during the save
  const conflicts = await view.conflicts();
  if (conflicts.length) {
    const results = await openConflicts(conflicts, focusContent);
    if (!results) return false;
    await view.resolve(results);
  }
  followPlace(tab);
  try {
    await view.save(force);
  } catch (error) {
    if (String(error) !== "changed") throw error;
    const question = `${fileName(tab.path)} was changed by another program`;
    const answer = await ask(question, ["Overwrite", "Cancel"], focusContent);
    return answer === 0 && (await write(tab, true));
  } finally {
    await tellTwins(tab, view); // also after a failure: the bookmarks of an EPUB can be saved without its highlights
  }
  return true;
}

/** The other tabs on a saved file take over what does not conflict with their own changes. */
async function tellTwins(tab: Tab, view: Viewer) {
  for (const twin of twins(tab)) {
    try {
      // Also one that is still loading: it may have read the file before the save.
      const other = await twin.loading?.catch(() => undefined);
      if (other && twin.loading) {
        await other.takeOver(view);
        followPlace(twin);
      } else if (view.secret) await hideTwin(twin);
    } catch (error) {
      toast(String(error));
    }
  }
}

/** A text got other lines from its file: the place kept for a tab off screen goes with its own line. */
function followPlace(tab: Tab) {
  const { view } = tab;
  if (!view || !isEditable(view)) return;
  const place = view.follow(tab.place);
  if (view !== shown) tab.place = place;
}

/** The file of a sleeping tab has a password now: its changes leave the database. */
async function hideTwin(tab: Tab) {
  const { draft } = tab;
  if (rowOf(draft) === null) return;
  const hidden = await hideDraft(draft!);
  if (tab.draft === draft) tab.draft = hidden;
  saveSoon();
}

function saveCurrent(how?: typeof writeAs) {
  const tab = tabs.current;
  if (tab) void saveTab(tab, how);
}

/** Asks what to do with unsaved changes; false to leave everything open. */
async function settle(tab: Tab): Promise<boolean> {
  if (!unsaved(tab)) return true;
  await Promise.all([sleeping, saving]); // it may be this tab that is being saved
  if (!unsaved(tab)) return true;
  // The tabs on a file have changes of their own, so it matters which one is asked about.
  const name = names()[tabs.items.indexOf(tab)];
  const answer = await ask(`Save changes to ${name}?`, ["Save", "Discard"], focusContent);
  if (answer === 0) return saveTab(tab);
  return answer === 1;
}

/** Settles each tab with unsaved changes. */
async function settleAll() {
  for (const tab of tabs.items.filter(unsaved)) if (!(await settle(tab))) return false;
  return true;
}

/** The last write of the session, over once it settles: an older one must not come after it. */
let storing: Promise<unknown> = Promise.resolve();

/** Writes the session; rejects when it cannot. */
function store(): Promise<unknown> {
  clearTimeout(saveTimer);
  if (!restored) return Promise.resolve();
  const files = { tabs: tabs.items.map((tab) => ({ ...saved(tab), draft: rowOf(tab.draft) })), active: tabs.active };
  const session: Session = { ...files, invert, theme };
  const stored = storing.then(() => invoke("save_session", { session }));
  storing = stored.catch(() => {});
  return stored;
}

const save = () => store().catch((error) => toast(String(error)));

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
  const loading = (tab.loading ??= openView(tab));
  let view: Viewer;
  try {
    view = await loading;
  } catch (error) {
    if (tab.loading === loading) tab.loading = undefined;
    throw error;
  }
  if (tab.loading !== loading) return view.close(); // the tab was closed meanwhile
  if (tab.view) return;
  tab.view = view;
  tab.failed = tab.fresh = false;
  tab.left = performance.now();
  if (tab.history) view.history = tab.history;
  followPlace(tab);
  tidyDraft(tab); // the file can have the same changes by now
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
    return shown.focus();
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
    const active = tabs.current === tab;
    let next = tabs.items.find((t) => t.view && t.view === leaving);
    if (tab.draft != null) {
      // It never goes with unsaved changes: it stays asleep.
      toast(`${fileName(tab.path)}: ${error}. Its unsaved changes are kept.`);
      tab.failed = true;
      next ??= tabs.byRecency().find((t) => !t.failed);
      if (!active || !next) return;
    } else if (error === NO_PASSWORD && !tab.fresh) tabs.close(i, discard(tab));
    else {
      if (error !== NO_PASSWORD) toast(String(error));
      remove(tab);
    }
    if (active && next) tabs.active = tabs.items.indexOf(next);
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
  return last;
}

/** Frees a tab for good. */
function remove(tab: Tab) {
  discard(tab);
  tabs.remove(tabs.items.indexOf(tab));
}

/** How long a tab stays awake after leaving the screen. */
let sleepAfter = 5 * 60_000;
const sleepSoon = () => {
  if (!falling) sleeping = sleepTabs();
};
let sleepTimer = window.setInterval(sleepSoon, 10_000);
let falling = false;
/** The last run of `sleepTabs`; never rejects. */
let sleeping: Promise<void> = Promise.resolve();

/** Keeps the unsaved changes of a tab for when it is asleep; rejects when that fails. */
async function keepDraft(tab: Tab, view: Viewer) {
  tab.draft = await writeDraft(view, tab.path, tab.draft);
  await store(); // from here on a crash does not lose those in the database
}

/** Frees the tabs not used for a while, keeping their changes; when that fails a tab stays awake. */
async function sleepTabs() {
  falling = true;
  const messages: string[] = [];
  for (const tab of unused(tabs.items, tabs.current, performance.now() - sleepAfter)) {
    const { view, left } = tab;
    // Not while questions about unsaved changes are answered, and the user may take the tab back anytime.
    const idle = () =>
      !modal() && !closing && tab.view === view && tab.left === left && tabs.items.includes(tab) && tabs.current !== tab;
    if (!view || !idle()) continue;
    try {
      if (view.dirty) await keepDraft(tab, view);
      if (idle()) discard(tab);
    } catch (error) {
      tab.left = performance.now(); // try again after as long
      messages.push(`${fileName(tab.path)}: ${error}. Its changes are kept.`);
    }
  }
  if (messages.length) toast(messages.join(" "));
  falling = false;
}

async function closeTab() {
  const tab = tabs.current;
  if (!tab) return;
  if (!(await settle(tab)) || tabs.current !== tab) return;
  dropDraft(tab);
  if (unnamed(tab)) remove(tab); // there is nothing to reopen
  else tabs.close(tabs.active, discard(tab));
  void show();
  saveSoon();
}

async function closeAllTabs() {
  if (!(await settleAll())) return;
  tabs.items.forEach(dropDraft);
  tabs.items.filter(unnamed).forEach(remove); // there is nothing to reopen
  const current = tabs.current;
  if (current) {
    const data = tabs.items.map((tab) => (tab === current ? saved(tab) : discard(tab)));
    discard(current); // last, so its place is the one remembered for a file open twice
    tabs.closeAll(data);
  }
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
        tab = { path, place: place ?? newPlace() };
        tabs.insert(tab);
        if (first) tab.fresh = true;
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

async function newFile() {
  const tab: Tab = { path: UNTITLED, place: newPlace() };
  tabs.insert(tab);
  await activate(tabs.items.indexOf(tab));
  if (tab.view && tab.view === shown) editable()?.type();
}

function reopenTab() {
  const closed = tabs.reopen();
  if (!closed) return;
  const index = Math.min(closed.index, tabs.items.length);
  tabs.insert(closed.data, index);
  void activate(index);
}

async function openDialog() {
  const paths = await open({
    multiple: true,
    filters: [{ name: "Books and text files", extensions: ["pdf", "epub", "txt", "md", "json", "xml"] }],
  });
  if (paths) await inTurn(() => openPaths(paths));
}

const focusContent = () => shown?.focus();

async function switchPassword() {
  try {
    await pdf()?.switchPassword();
  } catch (error) {
    toast(String(error));
  }
}

async function highlightList() {
  const view = book();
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

function searchFile(replace?: Replace) {
  const view = shown;
  if (!view) return;
  const status = openSearch(
    (query) => view.find(query, status),
    (by) => view.findStep(by),
    () => {
      view.endFind();
      focusContent();
    },
    replace,
  );
}

function replaceInFile() {
  const view = editable();
  if (view) searchFile({ one: (text) => view.replace(text), all: (text) => void view.replaceAll(text) });
}

async function bookmarks() {
  const view = book();
  if (!view) return;
  try {
    await openBookmarks(view, focusContent, () => shown === view && !modal());
  } catch (error) {
    toast(String(error));
  }
}

async function bookmarkHere() {
  const view = book();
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
  highlight: () => book()?.highlight(false),
  "highlight with note": () => book()?.highlight(true),
  "edit note, or rename bookmark": () => book()?.editNote(),
  "delete highlight or bookmark": () => book()?.deleteSelected(),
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
  search: () => searchFile(),
  "find and replace": replaceInFile,
  "new text file": () => void inTurn(newFile),
  open: () => void openDialog(),
  save: () => saveCurrent(),
  "save as": () => saveCurrent(writeAs),
  quit: () => void getCurrentWindow().close(),
  "set or remove password": () => void switchPassword(),
  "close tab": () => void closeTab(),
  "close all tabs": () => void closeAllTabs(),
  "reopen closed tab": reopenTab,
  "switch tab": switcher,
  help,
};

/** Commands that a key held down does not repeat. */
const ONCE: Title[] = ["help", "new text file", "save as", "switch tab", "set or remove password"];

addEventListener("keydown", (e) => {
  if (modal()) return;
  const command = commandFor(e, shown?.writing);
  if (command) {
    e.preventDefault(); // also keeps an N from being typed into the note editor it opens
    if (ONCE.includes(command.title) && e.repeat) return; // still held from closing it, or from removing the password
    closeBox();
    const path = tabs.current?.path;
    const available = path === undefined
      ? !command.file
      : !(command.pdf && !isPdf(path)) && !(isText(path) ? command.book : command.text);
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
    const { session, missing, kept, popups } = await invoke<Restored>("load_session");
    keepCorners(popups, (kind, corner) =>
      void invoke("save_popup", { kind, corner }).catch((error) => toast(String(error))));
    for (const tab of session.tabs) tabs.insert(tab);
    tabs.active = session.active;
    setInvert(session.invert);
    theme = session.theme; // the window was made with it
    const list = (what: string, paths: string[]) => (paths.length ? [`${what}: ${paths.map(fileName).join(", ")}`] : []);
    const gone = [...list("Missing, not restored", missing), ...list("Missing, unsaved changes kept", kept)];
    if (gone.length) toast(gone.join(". "));
    for (const tab of tabs.items) tab.failed = kept.includes(tab.path);
    // Already told about: another tab comes on screen, if there is one.
    if (tabs.current?.failed) tabs.active = Math.max(0, tabs.items.findIndex((tab) => !tab.failed));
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
  if (await settleAll()) {
    const discarded = tabs.items.filter((tab) => unnamed(tab) && unsaved(tab));
    tabs.items.forEach(dropDraft);
    for (const tab of discarded) tabs.remove(tabs.items.indexOf(tab));
    await save();
  } else event.preventDefault();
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
    sleepTimer = window.setInterval(sleepSoon, ms / 10);
  };
  Object.assign(window, { openPath: (path: string) => opened([path]), openPaths: opened, sleepAfter: sleepSooner });
}
