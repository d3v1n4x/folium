import { Facet } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/** Finds the web address of an element that does not show it. */
export const linkFinder = Facet.define<(view: EditorView, el: Element) => string | undefined>();

/** The web address in a line of text that covers the character at `offset`. */
export function linkAt(line: string, offset: number): string | undefined {
  for (const { 0: found, index } of line.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    let url = found;
    // What ends the sentence, or the brackets around the address, is not part of it.
    for (let end = ""; end !== url;) {
      end = url;
      url = url.replace(/[.,;:!?*]+$/, "");
      for (const [open, close] of ["()", "[]", "{}"]) {
        if (url.endsWith(close) && url.split(close).length > url.split(open).length) url = url.slice(0, -1);
      }
    }
    if (offset >= index && offset < index + url.length) return url;
  }
}
