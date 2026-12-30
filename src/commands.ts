import { keyId } from "./keymap";

interface Command {
  title: string;
  key: string; // a `keyId`
  /** Needs an open file. */
  file?: boolean;
  /** Means nothing for an EPUB. */
  pdf?: boolean;
}

/** One registry for the keymap and the help; `main.ts` has what each command does. */
export const COMMANDS = [
  { title: "highlight", key: "KeyH", file: true },
  { title: "highlight with note", key: "KeyN", file: true },
  { title: "edit note, or rename bookmark", key: "KeyE", file: true },
  { title: "delete highlight or bookmark", key: "KeyD", file: true },
  { title: "add bookmark", key: "KeyB", file: true },
  { title: "invert", key: "KeyI" },
  { title: "theme", key: "KeyT" },
  { title: "rotate right", key: "KeyR", file: true, pdf: true },
  { title: "previous page", key: "ArrowLeft", file: true },
  { title: "next page", key: "ArrowRight", file: true },
  { title: "first page", key: "Home", file: true },
  { title: "last page", key: "End", file: true },
  { title: "back", key: "Alt+ArrowLeft", file: true },
  { title: "forward", key: "Alt+ArrowRight", file: true },
  { title: "bookmarks", key: "Ctrl+KeyB", file: true },
  { title: "highlight list", key: "Ctrl+KeyL", file: true },
  { title: "search", key: "Ctrl+KeyF", file: true },
  { title: "open", key: "Ctrl+KeyO" },
  { title: "save", key: "Ctrl+KeyS", file: true },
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
  ["Ctrl+wheel", "zoom (text size in an EPUB)"],
  ["Drag", "grab the page, or select text (PDF)"],
  ["Ctrl+click", "open an external link, or show a whole note"],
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

export const commandFor = (e: Parameters<typeof keyId>[0]): (Command & { title: Title }) | undefined =>
  COMMANDS.find((command) => command.key === keyId(e));

/** Every command, mouse action and key of the conflict window, one per line, whatever is open. */
export function helpLines(): string[] {
  const commands = COMMANDS.map((c: Command) => [
    c.key.replace(/Key|Arrow/g, "").replace("Slash", "/"),
    c.title + (c.pdf ? " (PDF)" : ""),
  ]);
  return [...commands, ...MOUSE, ...CONFLICTS].map(([keys, what]) => keys.padEnd(17) + what);
}
