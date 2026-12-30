import { keyId } from "./keymap";

interface Command {
  title: string;
  key: string; // a `keyId`
  /** Needs an open file. */
  file?: boolean;
  /** Means nothing for an EPUB or a text file. */
  pdf?: boolean;
  /** Means nothing for a text file. */
  book?: boolean;
  /** Only for a text file. */
  text?: boolean;
}

/** One registry for the keymap and the help; `main.ts` has what each command does. */
export const COMMANDS = [
  { title: "highlight", key: "KeyH", file: true, book: true },
  { title: "highlight with note", key: "KeyN", file: true, book: true },
  { title: "edit note, or rename bookmark", key: "KeyE", file: true, book: true },
  { title: "delete highlight or bookmark", key: "KeyD", file: true, book: true },
  { title: "add bookmark", key: "KeyB", file: true, book: true },
  { title: "invert", key: "KeyI", book: true },
  { title: "theme", key: "KeyT" },
  { title: "rotate right", key: "KeyR", file: true, pdf: true },
  { title: "previous page", key: "ArrowLeft", file: true },
  { title: "next page", key: "ArrowRight", file: true },
  { title: "first page", key: "Home", file: true },
  { title: "last page", key: "End", file: true },
  { title: "back", key: "Alt+ArrowLeft", file: true },
  { title: "forward", key: "Alt+ArrowRight", file: true },
  { title: "bookmarks", key: "Ctrl+KeyB", file: true, book: true },
  { title: "highlight list", key: "Ctrl+KeyL", file: true, book: true },
  { title: "search", key: "Ctrl+KeyF", file: true },
  { title: "find and replace", key: "Ctrl+KeyH", file: true, text: true },
  { title: "new text file", key: "Ctrl+KeyN" },
  { title: "open", key: "Ctrl+KeyO" },
  { title: "save", key: "Ctrl+KeyS", file: true },
  { title: "save as", key: "Ctrl+Shift+KeyS", file: true },
  { title: "quit", key: "Ctrl+KeyQ" },
  { title: "set or remove password", key: "Ctrl+KeyP", file: true, pdf: true },
  { title: "close tab", key: "Ctrl+KeyW", file: true },
  { title: "close all tabs", key: "Ctrl+Shift+KeyW", file: true },
  { title: "reopen closed tab", key: "Ctrl+Shift+KeyT" },
  { title: "switch tab", key: "Ctrl+Tab", file: true },
  { title: "help", key: "Ctrl+Slash" },
] as const satisfies readonly Command[];

export type Title = (typeof COMMANDS)[number]["title"];

const MOUSE = [
  ["Ctrl+wheel", "zoom (text size in an EPUB or a text file)"],
  ["Drag", "grab the page, or select text (PDF)"],
  ["Ctrl+click", "open an external link, or show a whole note"],
];

/** Text files, where the commands without Ctrl or Alt wait until typing is over. */
const TEXT = [
  ["Enter", "text file: start typing (as a click does)"],
  ["Esc", "text file: stop typing"],
  ["Ctrl+Z", "text file: undo"],
  ["Ctrl+Y", "text file: redo"],
  ["Ctrl+A", "text file: select all"],
  ["Up/Down", "JSON or XML: go to the row above / below"],
  ["Left/Right", "JSON or XML: fold / unfold the row"],
  ["D", "JSON or XML: delete the row"],
  ["Enter", "JSON or XML, while typing: add a row below"],
  ["Shift+Enter", "JSON or XML, while typing: start a new line in the row"],
  ["Tab", "find and replace: go to the replacement, or back"],
  ["Enter", "find and replace: next match; in the replacement, replace the match and go to the next"],
  ["Ctrl+Enter", "find and replace: replace all"],
];

/** The window that settles what two tabs on a file changed differently, before a save. */
const CONFLICTS = [
  ["Up/Down", "conflicts: go to another one"],
  ["Left/Right", "conflicts: take local / incoming as the result"],
  ["E", "conflicts: edit the result (Ctrl+Enter confirms)"],
  ["Enter", "conflicts: accept the result"],
  ["Ctrl+Left/Right", "conflicts: accept that side for all that are left"],
  ["Ctrl+S", "conflicts: save once all are accepted"],
  ["Esc", "conflicts: cancel the save"],
];

/** The command of a key; while typing in a text file only those with Ctrl or Alt are. */
export function commandFor(e: Parameters<typeof keyId>[0], typing = false): (Command & { title: Title }) | undefined {
  const id = keyId(e);
  return typing && !/^(Ctrl|Alt)\+/.test(id) ? undefined : COMMANDS.find((command) => command.key === id);
}

/** Every command, mouse action and key of text files and the conflict window, one per line, whatever is open. */
export function helpLines(): string[] {
  const commands = COMMANDS.map((c: Command) => [
    c.key.replace(/Key|Arrow/g, "").replace("Slash", "/"),
    c.title + (c.pdf ? " (PDF)" : c.text ? " (text file)" : ""),
  ]);
  return [...commands, ...MOUSE, ...TEXT, ...CONFLICTS].map(([keys, what]) => keys.padEnd(17) + what);
}
