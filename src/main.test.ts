// @vitest-environment jsdom
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

// The app is loaded anew for each test.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
const until = (check: () => void) => vi.waitFor(check, 10_000);

/** What outlives the app: the files and the database. */
let disk: Record<string, string>;
let drafts: Map<number, string>;
let session: { tabs: { path: string; place: { page: number }; draft?: number | null }[]; active: number; invert: boolean; theme: number };
/** What the Windows dialog for saving answers, and the title of the window. */
let chosen: (string | null)[];
/** What the last of those dialogs was given. */
let offered: { defaultPath?: string; filters: { extensions: string[] }[] };
/** Why a text file cannot be written. */
let refusal: string | null;
let title: string;
let quit: () => Promise<boolean>;

const backend: Record<string, (args: any) => unknown> = {
  load_session: () => ({ session: structuredClone(session), missing: [], kept: [], popups: {} }),
  save_session: (args) => void (session = structuredClone(args.session)),
  save_draft: ({ id, changes }) => {
    const row = id ?? Math.max(0, ...drafts.keys()) + 1;
    drafts.set(row, changes);
    return row;
  },
  load_draft: ({ id }) => drafts.get(id),
  delete_draft: ({ id }) => void drafts.delete(id),
  open_text: ({ path }) => ({ text: disk[path], encoding: "utf8", hash: disk[path] }),
  save_text: ({ path, text }) => {
    if (refusal) throw refusal;
    return (disk[path] = text);
  },
  launched_files: () => [],
  file_place: () => null,
  remember_place: () => {},
};
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (command: string, args: unknown) => backend[command](args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => {} }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null, save: async (options: typeof offered) => ((offered = options), chosen.shift()) }));
vi.mock("./epub/view", () => ({ EpubView: class {} }));
/** A PDF that only knows where it was saved. */
vi.mock("./pdf/view", () => ({
  PdfView: class {
    static open = async () => ({
      layer: document.createElement("div"), history: {}, place: () => ({ page: 4 }), focus() {}, unmount() {}, close() {},
      mount: async () => {}, saveAs: async (path: string) => void (disk[path] = "pdf"),
    });
  },
}));
vi.mock("./effects/rain", () => ({ rain: () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setTitle: async (text: string) => (title = text),
    setTheme: async () => {},
    onResized: async () => {},
    /** Closing resolves to whether the window went. */
    onCloseRequested: async (handler: (event: { preventDefault(): void }) => Promise<void>) => {
      quit = async () => {
        let gone = true;
        await handler({ preventDefault: () => (gone = false) });
        return gone;
      };
    },
  }),
}));

beforeAll(() => {
  // jsdom has none of these
  Object.defineProperty(document, "fonts", { value: { load: async () => [], ready: Promise.resolve() } });
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("matchMedia", () => ({ addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  for (const name of ["setTimeout", "setInterval"] as const) {
    const real = window[name].bind(window) as (job: () => void, ms?: number) => ReturnType<typeof setTimeout>;
    vi.stubGlobal(name, (job: () => void, ms?: number) => {
      const timer = real(job, ms);
      // jsdom draws its frames with this function too: without that timer there would never be another one.
      if (!/[\\/]jsdom[\\/]/.test(new Error().stack!.split("\n")[2])) timers.push(timer);
      return timer;
    });
  }
});

const app = window as unknown as { openPath(path: string): Promise<void>; sleepAfter(ms: number): void };
let listeners: [string, EventListener][] = [];
/** Those of the app and its libraries. */
let timers: ReturnType<typeof setTimeout>[] = [];
/** Starts the app; one that runs already is gone as in a crash. */
async function start() {
  for (const [type, listener] of listeners) removeEventListener(type, listener);
  timers.forEach(clearTimeout);
  timers = [];
  document.body.replaceChildren();
  vi.resetModules();
  title = "";
  const add = vi.spyOn(window, "addEventListener");
  await import("./main");
  listeners = add.mock.calls.map(([type, listener]) => [type, listener as EventListener]);
  add.mockRestore();
  await until(() => expect(title).not.toBe(""));
}
beforeEach(async () => {
  [disk, drafts, chosen, refusal] = [{ "C:\\a.txt": "a" }, new Map(), [], null];
  session = { tabs: [], active: 0, invert: false, theme: 0 };
  await start();
});

const press = (code: string, init: KeyboardEventInit = {}) =>
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true, ...init }));
const ctrl = (key: string, shiftKey = false) => press(`Key${key}`, { ctrlKey: true, shiftKey });
const content = () => document.querySelector(".view:not([inert]) .cm-content");
const titled = (text: string) => until(() => expect(title).toBe(text));
const asked = (text: string) => until(() => expect(document.querySelector(".box p")?.textContent).toBe(text));
const paths = () => session.tabs.map((tab) => tab.path);

async function type(text: string) {
  const { EditorView } = await import("@codemirror/view");
  const view = EditorView.findFromDOM(content() as HTMLElement)!;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}
async function newFile(text = "") {
  const before = document.querySelector(".view:not([inert])");
  ctrl("N");
  await until(() => {
    expect(document.querySelector(".view:not([inert])")).not.toBe(before);
    expect(content()?.getAttribute("contenteditable")).toBe("true");
  });
  if (text) await type(text);
}

it("opens a new empty tab, ready for typing, that closes without a question", async () => {
  await newFile();
  expect([title, document.activeElement]).toEqual(["untitled", content()]);
  await type("x");
  expect(title).toBe("untitled*");
  await type("");
  expect(title).toBe("untitled");
  ctrl("W");
  await titled("folium");
  ctrl("T", true);
  expect(title).toBe("folium");
});

it("asks for the name on the first save, and is that file from then on", async () => {
  await newFile("# một");
  chosen = [null, "C:\\b.log", "C:\\b.md"];
  ctrl("S");
  await until(() => expect(chosen.length).toBe(2));
  ctrl("S");
  await until(() => expect(document.querySelector(".toast")?.textContent).toMatch(/^b\.log: only/));
  expect([title, Object.keys(disk)]).toEqual(["untitled*", ["C:\\a.txt"]]);
  ctrl("S");
  await titled("b.md");
  expect(disk["C:\\b.md"]).toBe("# một");
  expect(document.querySelector(".tok-heading")).not.toBeNull();
  await type("hai");
  expect(title).toBe("b.md*");
  ctrl("S");
  await titled("b.md");
  expect(disk["C:\\b.md"]).toBe("hai");
  // Closed as any file, it can be reopened.
  ctrl("W");
  await titled("folium");
  ctrl("T", true);
  await until(() => expect([title, content()?.textContent]).toEqual(["b.md", "hai"]));
});

it("is not saved over a file open in another tab", async () => {
  await app.openPath("C:\\a.txt");
  await newFile("new");
  chosen = ["c:\\A.TXT"];
  ctrl("S");
  await until(() => expect(document.querySelector(".toast")?.textContent).toBe("A.TXT is open in another tab"));
  expect([title, disk]).toEqual(["untitled*", { "C:\\a.txt": "a" }]);
});

it("sleeps with its text, which also survives a crash", async () => {
  await newFile("một");
  await newFile("hai");
  await titled("untitled (2)*");
  await app.openPath("C:\\a.txt");
  app.sleepAfter(1);
  await until(() => expect(session.tabs.map((tab) => tab.draft != null)).toEqual([true, true, false]));
  await start(); // after a crash
  await titled("a.txt");
  ctrl("W");
  await titled("untitled (2)*");
  await until(() => expect(content()?.textContent).toBe("hai"));
  chosen = ["C:\\hai.txt"];
  ctrl("S");
  await titled("hai.txt");
  expect([disk["C:\\hai.txt"], drafts.size]).toEqual(["hai", 1]);
  ctrl("W");
  await titled("untitled*");
  await until(() => expect(content()?.textContent).toBe("một"));
});

it("is gone once discarded, whichever way it is closed", async () => {
  await app.openPath("C:\\a.txt");
  await newFile("một");
  ctrl("W");
  await asked("Save changes to untitled?");
  press("ArrowDown");
  press("Enter");
  await titled("a.txt");

  await newFile("hai");
  ctrl("W", true);
  await asked("Save changes to untitled?");
  press("ArrowDown");
  press("Enter");
  await titled("folium");
  ctrl("T", true);
  await titled("a.txt");
  ctrl("T", true);
  expect(title).toBe("a.txt");

  await newFile("ba");
  const gone = quit();
  await asked("Save changes to untitled?");
  press("ArrowDown");
  press("Enter");
  expect([await gone, paths(), drafts.size]).toEqual([true, ["C:\\a.txt"], 0]);
});

it("is saved when it is closed, or stays when no name is given", async () => {
  await newFile("một");
  chosen = [null, "C:\\b.txt"];
  ctrl("W");
  await asked("Save changes to untitled?");
  press("Enter");
  await until(() => expect(chosen.length).toBe(1));
  expect(title).toBe("untitled*");
  const gone = quit();
  await asked("Save changes to untitled?");
  press("Enter");
  expect([await gone, disk["C:\\b.txt"], paths()]).toEqual([true, "một", ["C:\\b.txt"]]);
});

/** Opens a file that is open already in one more tab. */
async function openAgain(path: string) {
  const name = path.split("\\").pop();
  const opened = app.openPath(path);
  await asked(`${name} is already open`);
  press("ArrowDown");
  press("Enter");
  await opened;
}
/** Goes to the tab used before this one. */
function switchBack() {
  press("Tab", { ctrlKey: true });
  press("ArrowDown");
  press("Enter");
}
/** Once the tab is drawn with this text, and the one before it gone. */
const drawn = (name: string, text: string) => until(() =>
  expect([title, document.querySelectorAll(".view").length, content()?.textContent]).toEqual([name, 1, text]));
const sides = () => [...document.querySelectorAll(".box.conflicts li")].map((row) => row.textContent);

it("gives another tab on a text file what it saves, and settles conflicts in the window", async () => {
  disk["C:\\a.txt"] = "1\n2\n3\n4\n5";
  await app.openPath("C:\\a.txt");
  await openAgain("C:\\a.txt");
  await drawn("a.txt (2)", "12345");
  await type("1\n2\n3\n4\nmine");
  switchBack();
  await drawn("a.txt (1)", "12345");
  await type("first\n2\n3\n4\n5");
  ctrl("S");
  await titled("a.txt (1)");
  switchBack();
  await drawn("a.txt (2)*", "first234mine");
  ctrl("S");
  await titled("a.txt (2)");
  expect(disk["C:\\a.txt"]).toBe("first\n2\n3\n4\nmine");

  // Now the same line.
  await type("first\n2\n3\n4\nagain");
  switchBack();
  await drawn("a.txt (1)", "first234mine");
  await type("first\n2\n3\n4\nother");
  ctrl("S");
  await titled("a.txt (1)");
  switchBack();
  await drawn("a.txt (2)*", "first234again");
  ctrl("S");
  await until(() => expect(sides()).toEqual(["againagainother"]));
  press("Escape");
  await until(() => expect(document.querySelector(".box")).toBeNull());
  expect([title, content()?.textContent, disk["C:\\a.txt"]]).toEqual(["a.txt (2)*", "first234again", "first\n2\n3\n4\nother"]);
  ctrl("S");
  await until(() => expect(sides()).toHaveLength(1));
  press("ArrowRight");
  press("Enter");
  ctrl("S");
  await titled("a.txt (2)");
  expect(content()?.textContent).toBe("first234other");
});

it("wakes up with what another tab saved, also after a crash, where it was read", async () => {
  disk["C:\\a.txt"] = "1\n2\n3\n4\n5";
  await app.openPath("C:\\a.txt");
  await openAgain("C:\\a.txt");
  await drawn("a.txt (2)", "12345");
  await type("1\n2\n3\n4\nmine");
  switchBack();
  await drawn("a.txt (1)", "12345");
  app.sleepAfter(1);
  await until(() => expect(session.tabs.map((tab) => tab.draft != null)).toEqual([false, true]));
  await type("0\n1\n2\n3\n4\n5");
  ctrl("S");
  await titled("a.txt (1)");
  session.tabs[1].place.page = 2;
  await start();
  await titled("a.txt (1)");
  switchBack();
  await drawn("a.txt (2)*", "01234mine");
  await until(() => expect(session.tabs[1].place.page).toBe(3));
  ctrl("S");
  await titled("a.txt (2)");
  expect([disk["C:\\a.txt"], drafts.size]).toEqual(["0\n1\n2\n3\n4\nmine", 0]);
});

const toasted = (text: string) => until(() => expect(document.querySelector(".toast")?.textContent).toBe(text));

it("saves as another file, which the tab goes on with", async () => {
  disk["C:\\a.txt"] = "1\n2\n3";
  await app.openPath("C:\\a.txt");
  await openAgain("C:\\a.txt");
  await drawn("a.txt (2)", "123");
  await type("# mine\n2\n3");
  chosen = [null, "C:\\b.pdf", "c:\\A.txt"];
  ctrl("S", true);
  await until(() => expect(chosen.length).toBe(2));
  expect([offered.defaultPath, offered.filters.flatMap((filter) => filter.extensions)]).toEqual(["C:\\a.txt", ["txt", "md", "json", "xml"]]);
  ctrl("S", true);
  await toasted("b.pdf: only possible as txt, md, json, xml");
  ctrl("S", true);
  await toasted("A.txt is open in another tab");
  refusal = "locked";
  chosen = ["C:\\b.md"];
  ctrl("S", true);
  await toasted("locked");
  expect([title, disk]).toEqual(["a.txt (2)*", { "C:\\a.txt": "1\n2\n3" }]);

  refusal = null;
  chosen = ["C:\\b.md"];
  ctrl("S", true);
  await titled("b.md");
  expect(disk).toEqual({ "C:\\a.txt": "1\n2\n3", "C:\\b.md": "# mine\n2\n3" });
  expect(document.querySelector(".tok-heading")).not.toBeNull();
  await until(() => expect(paths()).toEqual(["C:\\a.txt", "C:\\b.md"]));
  await type("later");
  ctrl("S");
  await titled("b.md");
  expect(disk).toEqual({ "C:\\a.txt": "1\n2\n3", "C:\\b.md": "later" });
  switchBack();
  await drawn("a.txt", "123");
});

it("forgets what a tab kept while it slept once that is in another file", async () => {
  await app.openPath("C:\\a.txt");
  await type("mine");
  await newFile();
  app.sleepAfter(1);
  await until(() => expect(drafts.size).toBe(1));
  app.sleepAfter(60_000);
  switchBack();
  await until(() => expect(content()?.textContent).toBe("mine"));
  chosen = ["C:\\b.txt"];
  ctrl("S", true);
  await titled("b.txt");
  expect([drafts.size, disk]).toEqual([0, { "C:\\a.txt": "a", "C:\\b.txt": "mine" }]);
});

it("saves a PDF as a PDF only", async () => {
  await app.openPath("C:\\a.pdf");
  await titled("a.pdf");
  chosen = ["C:\\b.txt", "C:\\b.pdf"];
  ctrl("S", true);
  await toasted("b.txt: only possible as pdf");
  ctrl("S", true);
  await titled("b.pdf");
  expect(disk).toEqual({ "C:\\a.txt": "a", "C:\\b.pdf": "pdf" });
  await until(() => expect(session.tabs).toEqual([{ path: "C:\\b.pdf", place: { page: 4 }, draft: null }]));
});
