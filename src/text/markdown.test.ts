// @vitest-environment jsdom
import { EditorState, Prec } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { linkFinder } from "./links";
import { formattedMarkdown, localPath } from "./markdown";

const asked: string[] = [];
const revoked: string[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (_: string, { file, path }: { file: string; path: string }) => {
    asked.push(`${file} ${path}`);
    if (path === "gone.png") throw "not found";
    return new ArrayBuffer(1);
  },
}));
beforeAll(() => {
  URL.createObjectURL = () => "blob:picture";
  URL.revokeObjectURL = (url) => void revoked.push(url);
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

let view: EditorView;
beforeEach(() => {
  asked.length = revoked.length = 0;
});
afterEach(() => view.destroy());

/** With `cursor` the text is being typed in there. */
const show = (doc: string, cursor?: number, extra: object = []) => {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: { anchor: cursor ?? 0 },
      extensions: [EditorView.editable.of(cursor !== undefined), EditorState.allowMultipleSelections.of(true), formattedMarkdown("C:\\a.md"), extra as never],
    }),
  });
};
const lines = () => [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
/** What can be seen of each line: a ghost as the room it takes. */
const seen = () =>
  lines().map((line) => {
    const copy = line.cloneNode(true) as HTMLElement;
    for (const ghost of copy.querySelectorAll(".md-ghost")) ghost.textContent = " ".repeat(ghost.textContent!.length);
    for (const box of copy.querySelectorAll(".md-box")) box.textContent = box.classList.contains("md-ticked") ? "☑" : "☐";
    for (const img of copy.querySelectorAll(".md-picture img")) img.replaceWith("▨");
    return copy.textContent;
  });
const seenOf = (doc: string, cursor?: number) => {
  show(doc, cursor);
  const text = seen();
  view.destroy();
  return text;
};
const cells = () => lines().map((line) => [...line.children].filter((el) => el.matches(".md-cell")).map((el) => el.textContent));

it.each([
  ["# Một", ["Một"]],
  ["###### Sáu ##", ["Sáu"]],
  ["Một\n===", ["Một", "   "]],
  ["a **b** *c* ***d*** __e__ _f_ ~~g~~", ["a b c d e f g"]],
  ["a **b\nc** d", ["a b", "c d"]],
  ["a `b*c*` ``d ` e``", ["a b*c* d ` e"]],
  ["a \\*b\\* 2 * 3 * 4 snake_case_name", ["a *b* 2 * 3 * 4 snake_case_name"]],
  ["[a **b**](https://a.vn/x \"t\") <https://b.vn>", ["a b https://b.vn"]],
  ["[a][x] [X] [x][] [no] [no][y] [^1]\n\n[x]: https://a.vn\n[^1]: note", ["a X x [no] [no][y] [^1]", "", "[x]: https://a.vn", "[^1]: note"]],
  ["[](https://a.vn)", ["[](https://a.vn)"]],
  ["- a\n  * b\n1. c\n2) d", ["• a", "  • b", "1. c", "2) d"]],
  ["- [ ] a\n- [x] b\n1. [X] c", ["  ☐ a", "  ☑ b", "1. ☑ c"]],
  ["> a\n> > b\n> - c", ["  a", "    b", "  • c"]],
  ["```js\n**a**\n```", ["     ", "**a**", "   "]],
  ["a\n\n    **b**", ["a", "", "    **b**"]],
  ["![a](https://a.vn/a.png) ![b](//a.vn/b.png) ![](https://a.vn/c.png)", ["a b ![](https://a.vn/c.png)"]],
  ["a ![b](b.png) c", ["a ▨ c"]],
  ["<b onclick=x>**a**</b>\n\n<script>x</script>\n<img src=x>", ["<b onclick=x>a</b>", "", "<script>x</script>", "<img src=x>"]],
])("hides the markup of %j", (doc, expected) => {
  expect(seenOf(doc)).toEqual(expected);
  expect(asked.some((path) => path.includes("a.vn"))).toBe(false);
});

it("shows the source of the line being edited only", () => {
  const doc = "# a\n**b** *c\nd*\n- [ ] e\n> f";
  const formatted = ["a", "b c", "d", "  ☐ e", "  f"];
  const source = doc.split("\n");
  expect(seenOf(doc)).toEqual(formatted);
  source.forEach((line, i) => {
    const from = source.slice(0, i).join("\n").length + (i ? 1 : 0);
    const expected = formatted.map((shown, n) => (n === i ? line : shown));
    expect(seenOf(doc, from)).toEqual(expected);
    expect(seenOf(doc, from + line.length)).toEqual(expected);
  });
});

it("follows the cursor, a selection over lines and the end of typing", () => {
  const editable = Prec.highest(EditorView.editable.of(false));
  show("*a*\n*b*\n*c*", 0);
  view.dispatch({ selection: { anchor: 5 } });
  expect(seen()).toEqual(["a", "*b*", "c"]);
  view.dispatch({ selection: { anchor: 5, head: 9 } });
  expect(seen()).toEqual(["a", "*b*", "*c*"]);
  view.dispatch({ changes: { from: 4, to: 7, insert: "**x**" }, selection: { anchor: 0 } });
  expect(seen()).toEqual(["*a*", "x", "c"]);
  view.destroy();
  show("*a*", 1, editable);
  expect(seen()).toEqual(["a"]);
});

it("changes no line while a mouse button is down", () => {
  show("*a*\n*b*", 0);
  view.contentDOM.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 2 }));
  view.dispatch({ selection: { anchor: 5 } });
  expect(seen()).toEqual(["*a*", "b"]);
  window.dispatchEvent(new MouseEvent("mouseup"));
  expect(seen()).toEqual(["a", "*b*"]);
});

it("shows the source of a whole code block or table", () => {
  const code = "x\n\n```js\n*a*\n```\n\ny";
  for (const at of [3, 9, 13]) expect(seenOf(code, at)).toEqual(code.split("\n"));
  expect(seenOf(code, 2)[2]).toBe("     ");
  const table = "| a | b |\n|---|---|\n| *c* | d |\n\n*x*";
  for (const at of [0, 12, 25]) expect(seenOf(table, at)).toEqual([...table.split("\n").slice(0, 4), "x"]);
});

it("lines up the cells of a table", () => {
  show("| a | **bb** \\| c |\n|:-:|--:|\n| [đọc](https://a.vn) | |\n || `x` | 3 |\nd");
  expect(cells()).toEqual([["a", "bb | c", ""], [], ["đọc", "", ""], ["", "x", "3"], ["d", "", ""]]);
  const styles = lines().map((line) => [...line.querySelectorAll<HTMLElement>(".md-cell")].map((el) => `${el.style.flexBasis} ${el.style.textAlign}`));
  for (const i of [0, 2, 3, 4]) expect(styles[i]).toEqual(["3ch center", "6ch right", "1ch left"]);
  expect(lines()[1].className).toContain("md-rule");
});

it("keeps a cell in one piece when a part of it is marked", () => {
  const mark = EditorView.decorations.of(() => Decoration.set([Decoration.mark({ class: "match" }).range(3, 9)]));
  show("| ab **cd** | e |\n|---|---|", undefined, mark);
  expect(cells()[0]).toEqual(["ab cd", "e"]);
});

it("keeps a picture in its cell", () => {
  show("| ![p](p.png) | b |\n|---|---|\n| c | |");
  expect(cells()).toEqual([["", "b"], [], ["c", ""]]);
  expect(lines()[0].querySelector(".md-cell .md-picture")).not.toBeNull();
  expect(lines()[2].querySelector<HTMLElement>(".md-cell")!.style.flexBasis).toBe("24ch");
});

it("knows the address of a link by its text", () => {
  show("[a *b*](https://a.vn/x\\_y?a=1&amp;b=2) [f](file:///c:/x) [![p](p.png)](https://b.vn) [r]\n\n[r]: <http://c.vn>");
  const [find] = view.state.facet(linkFinder);
  const found = [...view.contentDOM.querySelectorAll(".md-link")].map((el) => find(view, el));
  expect(found).toEqual(["https://a.vn/x_y?a=1&b=2", undefined, "https://b.vn", "http://c.vn"]);
  expect(find(view, view.contentDOM)).toBeUndefined();
});

it("reads pictures of this computer only", () => {
  expect(["a%20b.png", "../a.png?raw=1", "C:\\a.png", "file:///C:/a.png", "100%.png"].map(localPath))
    .toEqual(["a b.png", "../a.png", "C:\\a.png", "C:/a.png", "100%.png"]);
  for (const web of ["https://a.vn/a.png", "//a.vn/a.png", "\\\\a.vn\\a.png", "file://a.vn/a.png", "data:image/png;base64,x", ""]) {
    expect(localPath(web)).toBeUndefined();
  }
});

it("loads a picture once, keeps it under its source, and shows its text when it is missing", async () => {
  show("![a](a.png)\n\n![nope](gone.png)", 12);
  await vi.waitFor(() => expect(seen()).toEqual(["▨", "", "nope"]));
  view.dispatch({ selection: { anchor: 0 } });
  expect(seen()).toEqual(["![a](a.png)▨", "", "nope"]);
  await vi.waitFor(() => expect(view.contentDOM.querySelector<HTMLImageElement>(".md-picture img")!.src).toBe("blob:picture"));
  expect(asked).toEqual(["C:\\a.md a.png", "C:\\a.md gone.png"]);
  view.destroy();
  await vi.waitFor(() => expect(revoked).toEqual(["blob:picture"]));
});

it("decorates only what is near the screen", () => {
  show("**a** [b](https://a.vn)\n\n".repeat(20000));
  const sizes = view.state.facet(EditorView.decorations).map((set) => (typeof set === "function" ? set(view) : set).size);
  expect(Math.max(...sizes)).toBeGreaterThan(10);
  expect(Math.max(...sizes)).toBeLessThan(5000);
});
