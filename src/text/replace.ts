import type { ChangeDesc, EditorState } from "@codemirror/state";

/** A place where the text searched for is. */
export interface Match { from: number; to: number }

/** Puts `insert` in place of the matches, which are in order, as one step to undo. */
export const replacing = (state: EditorState, matches: Match[], insert: string) =>
  state.update({
    changes: matches.map(({ from, to }) => ({ from, to, insert })),
    userEvent: "input.replace",
  });

/** Moves the matches that were left alone to where they are after a change. */
export function follow(matches: Match[], changes: ChangeDesc) {
  for (const match of matches) {
    match.from = changes.mapPos(match.from, 1);
    match.to = changes.mapPos(match.to, -1);
  }
}
