/** One registry for the keymap and the Shift Shift palette: a command with a title is listed there. */
export interface Command {
  key?: string; // a `keyId`
  title?: string;
  /** Needs an open file. */
  file?: boolean;
  /** Means nothing for an EPUB. */
  pdf?: boolean;
  run: () => void;
}
