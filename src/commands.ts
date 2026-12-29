/** One registry for the keymap and the Shift Shift search, which finds every command by its title. */
export interface Command {
  key?: string; // a `keyId`
  title: string;
  /** Needs an open file. */
  file?: boolean;
  /** Means nothing for an EPUB. */
  pdf?: boolean;
  run: () => void;
  /** What the search runs instead, when `run` only works with its keys held. */
  pick?: () => void;
}
