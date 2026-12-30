import type { Extension } from "@codemirror/state";
import { json, treeFormat, xml } from "./tree";

/** What each type of text file adds to the plain editor, loaded when the first such file is opened. */
const FORMATS: Record<string, (path: string) => Promise<Extension>> = {
  md: async (path) => (await import("./markdown")).formattedMarkdown(path),
  // The bare languages: their packages would also complete and close tags.
  json: async () => [(await import("@codemirror/lang-json")).jsonLanguage, treeFormat.of(json)],
  xml: async () => [(await import("@codemirror/lang-xml")).xmlLanguage, treeFormat.of(xml)],
};

export const formatOf = async (path: string): Promise<Extension> =>
  (await FORMATS[path.split(".").pop()!.toLowerCase()]?.(path)) ?? [];
