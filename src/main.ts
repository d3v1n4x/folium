import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-ext-400.css";
import "@fontsource/jetbrains-mono/vietnamese-400.css";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import type { Command } from "./commands";
import { rain } from "./effects/rain";
import { keyId } from "./keymap";
import { boxOpen, closeBox, type Item, openPageBox, openPalette } from "./palette";
import { type Place, PdfView } from "./pdf/view";
import { DoubleShift } from "./shift";
import { toast } from "./toast";

interface Tab { path: string; place: Place; view?: PdfView; loading?: Promise<PdfView> }
interface Session { tabs: { path: string; place: Place }[]; active: number; invert: boolean }

const tabs: Tab[] = [];
let active = 0;
let invert = false;
/** Nothing is saved before the stored session has been read. */
let restored = false;
let shown: PdfView | null = null;
let stopRain: (() => void) | null = null;
let minimized = false;
let saveTimer = 0;

const current = () => tabs[active] as Tab | undefined;
const placeOf = (tab: Tab) => tab.view?.place() ?? tab.place;
const fileName = (path: string) => path.split(/[\\/]/).pop()!;

function save() {
  clearTimeout(saveTimer);
  if (!restored) return Promise.resolve();
  const session: Session = { tabs: tabs.map((tab) => ({ path: tab.path, place: placeOf(tab) })), active, invert };
  return invoke("save_session", { session }).catch((error) => toast(String(error)));
}

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, 300);
}

/** The rain runs only while nothing is open and the window can be seen. */
function updateRain() {
  if (!current() && !minimized) stopRain ??= rain(document.body);
  else {
    stopRain?.();
    stopRain = null;
  }
}

/** Puts the active tab on screen, or the rain when nothing is open. */
async function show() {
  const tab = current();
  if (shown && shown !== tab?.view) {
    shown.unmount();
    shown = null;
  }
  void getCurrentWindow().setTitle(tab ? fileName(tab.path) : "folium");
  updateRain();
  if (!tab) return;
  try {
    tab.loading ??= PdfView.open(tab.path, toast);
    const view = await tab.loading;
    if (!tabs.includes(tab)) return view.close();
    tab.view = view;
    if (current() !== tab || shown === view) return;
    view.onMove = saveSoon;
    shown = view;
    view.mount(document.body, tab.place);
  } catch (error) {
    toast(String(error));
    const i = tabs.indexOf(tab);
    if (i >= 0) remove(i);
  }
}

/** Keeps the place of a view that is leaving the screen. */
function park() {
  const tab = current();
  if (tab) tab.place = placeOf(tab);
}

function activate(i: number) {
  park();
  active = i;
  void show();
  saveSoon();
}

function remove(i: number) {
  park();
  tabs.splice(i, 1);
  if (i < active) active--;
  active = Math.max(0, Math.min(active, tabs.length - 1));
  void show();
  saveSoon();
}

function closeTab() {
  const tab = current();
  if (!tab) return;
  void invoke("remember_place", { path: tab.path, place: placeOf(tab) });
  tab.view?.close();
  if (shown === tab.view) shown = null;
  remove(active);
}

async function openPath(path: string) {
  try {
    const twin = tabs.find((tab) => tab.path === path);
    const place = twin ? placeOf(twin) : await invoke<Place | null>("file_place", { path });
    const tab: Tab = { path, place: place ?? { page: 0, part: 0, zoom: 1 } };
    // Open before adding, so a broken file never becomes a tab.
    tab.loading = PdfView.open(path, toast);
    await tab.loading;
    tabs.push(tab);
    activate(tabs.length - 1);
  } catch (error) {
    toast(String(error));
  }
}

async function openDialog() {
  const path = await open({ filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (path) await openPath(path);
}

const focusContent = () => shown?.el.focus();

function goToPage() {
  const view = shown;
  if (view) openPageBox(view.page + 1, view.pageCount, (page) => view.jump(page - 1), focusContent);
}

function setInvert(on: boolean) {
  invert = on;
  document.documentElement.classList.toggle("inverted", on);
}

const commands: Command[] = [
  { title: "open", key: "Ctrl+KeyO", run: () => void openDialog() },
  { title: "close", key: "Ctrl+KeyW", file: true, run: closeTab },
  { title: "go to page", key: "Ctrl+KeyG", file: true, run: goToPage },
  { title: "invert", key: "KeyI", run: () => (setInvert(!invert), saveSoon()) },
  { key: "Ctrl+Tab", file: true, run: () => activate((active + 1) % tabs.length) },
  { key: "ArrowLeft", file: true, run: () => shown?.turn(-1) },
  { key: "ArrowRight", file: true, run: () => shown?.turn(1) },
  { key: "Home", file: true, run: () => shown?.jump(0) },
  { key: "End", file: true, run: () => shown?.jump(shown.pageCount - 1) },
  { key: "Alt+ArrowLeft", file: true, run: () => shown?.back() },
  { key: "Alt+ArrowRight", file: true, run: () => shown?.forward() },
];

const available = (command: Command) => !command.file || tabs.length > 0;

function palette() {
  const files: Item[] = tabs.map((tab, i) => ({
    label: fileName(tab.path),
    hint: tab.path.slice(0, -fileName(tab.path).length - 1),
    run: () => activate(i),
  }));
  const actions: Item[] = commands
    .filter((c) => c.title && available(c))
    .map((c) => ({ label: c.title!, hint: c.key?.replace("Key", ""), run: c.run }));
  openPalette([...files, ...actions], focusContent);
}

const doubleShift = new DoubleShift();
addEventListener("keydown", (e) => doubleShift.press(e.key, e.repeat), true);
addEventListener("keyup", (e) => {
  if (doubleShift.release(e.key, e.timeStamp)) boxOpen() ? closeBox() : palette();
}, true);
addEventListener("mousedown", () => doubleShift.reset(), true);
addEventListener("wheel", () => doubleShift.reset(), { capture: true, passive: true });

addEventListener("keydown", (e) => {
  const id = keyId(e);
  const command = commands.find((c) => c.key === id);
  if (command) {
    e.preventDefault();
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
    tabs.push(...session.tabs);
    active = session.active;
    setInvert(session.invert);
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

void getCurrentWindow().onCloseRequested(async () => {
  await save();
});
void restore();

if (import.meta.env.DEV) Object.assign(window, { openPath });
