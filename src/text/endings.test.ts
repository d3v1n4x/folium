import { history, undo } from "@codemirror/commands";
import { EditorState, Text, type TransactionSpec } from "@codemirror/state";
import { expect, it } from "vitest";
import { keepEndings, otherEndings, readEndings, withEndings } from "./endings";

/** A text being edited, with what would be written. */
function edited(source: string) {
  const { usual, others } = readEndings(source);
  const doc = Text.of(source.split(/\r\n?|\n/));
  let state = EditorState.create({ doc, extensions: [otherEndings.init(() => others), keepEndings, history()] });
  return {
    change: (spec: TransactionSpec) => (state = state.update(spec).state),
    undo: () => undo({ state, dispatch: (tr) => (state = tr.state) }),
    at: (text: string) => state.doc.toString().indexOf(text),
    get written() {
      return withEndings(state.doc, { usual, others: state.field(otherEndings) });
    },
  };
}

const MIXED = "a\r\nb\nc\r\n\n\rd\r\ne";

it("writes an unchanged text as it was", () => {
  for (const text of ["", "x", "a\nb\n", "a\r\nb\r\n", "a\rb", MIXED, "\n\r\n\r", "a\u{2028}b\u{85}\n"]) {
    expect(edited(text).written).toBe(text);
  }
});

it("ends new lines as most of the file does", () => {
  for (const [text, end] of [["a\nb", "\n"], ["a\r\nb", "\r\n"], ["a\rb", "\r"], [MIXED, "\r\n"], ["a", "\r\n"]]) {
    const file = edited(text);
    file.change({ changes: { from: 0, insert: "1\n2" } });
    expect(file.written).toBe(`1${end}2${text}`);
  }
});

it("keeps the line breaks of lines that are not touched", () => {
  const file = edited(MIXED);
  file.change({ changes: { from: file.at("b"), to: file.at("b") + 1, insert: "x\ny" } });
  expect(file.written).toBe("a\r\nx\r\ny\nc\r\n\n\rd\r\ne");
  file.change({ changes: { from: file.at("y") + 1, insert: "!" } });
  file.change({ changes: { from: file.at("c"), insert: "?" } });
  expect(file.written).toBe("a\r\nx\r\ny!\n?c\r\n\n\rd\r\ne");
});

it("writes what was put in place of a line break", () => {
  for (const insert of ["x", "one\ntwo", "\n\n"]) {
    const file = edited("a\r\nb\nc\r\n");
    file.change({ changes: { from: 3, to: 4, insert } });
    expect(file.written).toBe(`a\r\nb${insert.replace(/\n/g, "\r\n")}c\r\n`);
    file.undo();
    expect(file.written).toBe("a\r\nb\nc\r\n");
  }
});

it("brings a removed line break back as it was", () => {
  const file = edited(MIXED);
  file.change({ changes: { from: 1, to: file.at("d") } });
  file.change({ changes: { from: 0, insert: "0" } });
  expect(file.written).toBe("0ad\r\ne");
  while (file.undo());
  expect(file.written).toBe(MIXED);
});
