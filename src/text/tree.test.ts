import { jsonLanguage } from "@codemirror/lang-json";
import { xmlLanguage } from "@codemirror/lang-xml";
import { EditorState } from "@codemirror/state";
import { expect, it } from "vitest";
import { json, readable, type Row, rowAt, rowsOf, treeFormat, xml } from "./tree";

const isXml = (text: string) => text.trimStart().startsWith("<");
const rowsIn = (text: string) =>
  rowsOf(EditorState.create({ doc: text, extensions: isXml(text) ? [xmlLanguage, treeFormat.of(xml)] : [jsonLanguage, treeFormat.of(json)] }));
const own = (text: string, { from, head, cut }: Row) => (cut ? text.slice(from, cut[0]) + text.slice(cut[1], head) : text.slice(from, head));
/** Each row indented by its depth, broken ones with a `!`. */
const tree = (text: string) => rowsIn(text).map((row) => "  ".repeat(row.depth) + (row.broken ? "!" : "") + own(text, row));
const index = (text: string, start: string) => rowsIn(text).findIndex((row) => own(text, row).startsWith(start));

/** Types a new row below the one that starts with `below`. */
function add(text: string, below: string, typed: string, open = true) {
  const slot = (isXml(text) ? xml : json).below(text, rowsIn(text), index(text, below), open)?.slot(typed);
  return slot && text.slice(0, slot.from) + slot.before + typed + slot.after + text.slice(slot.to);
}
function remove(text: string, start: string) {
  const { from, to, attribute } = rowsIn(text)[index(text, start)];
  const [a, b] = (isXml(text) ? xml : json).remove(text, from, to, attribute);
  return text.slice(0, a) + text.slice(b);
}

it("shows JSON as a tree, whatever its layout", () => {
  const rows = ['{', '  "a": 1', '  "b": [', "    true", "    {}", '  "c": {', '    "d": "x, y"', '  "e": []'];
  const value = { a: 1, b: [true, {}], c: { d: "x, y" }, e: [] };
  expect(tree(JSON.stringify(value, null, 2))).toEqual(rows);
  expect(tree(JSON.stringify(value)).map((row) => row.replace(":", ": "))).toEqual(rows);
  expect(tree(' "x" ')).toEqual(['"x"']);
  expect(tree(" \n")).toEqual([]);
});

it("shows XML as a tree", () => {
  expect(tree(`<?xml version="1.0"?>
<!DOCTYPE a>
<a x="1" y='2'>
  <b>text &amp; more</b>
  <c z="3" />
  <!-- note --><![CDATA[1 < 2]]>
  mixed <i>text</i> here
  <?do it?>
  <e></e>
</a>`)).toEqual([
    '<?xml version="1.0"?>', "<!DOCTYPE a>", "<a>", '  x="1"', "  y='2'", "  <b>text &amp; more</b>", "  <c/>", '    z="3"',
    "  <!-- note -->", "  <![CDATA[1 < 2]]>", "  mixed", "  <i>text</i>", "  here", "  <?do it?>", "  <e></e>",
  ]);
});

it("shows what is wrong as it is, and the rest still as a tree", () => {
  expect(tree('{"a": tru, "b" 2, "c":, "d": {"e": 1} x, "f": 3}')).toEqual([
    "{", '  !"a": tru', '  !"b" 2', '  !"c":', '  "d": {', '    "e": 1', "  !x", '  "f": 3',
  ]);
  expect(tree("[1,,2,]")).toEqual(["[", "  1", "  !,", "  2", "  !,"]);
  expect(tree("[x, 1, tr, 2, y]")).toEqual(["[", "  !x", "  1", "  !tr", "  2", "  !y"]);
  expect(tree("[1 2]")).toEqual(["[", "  1", "  !2"]);
  expect(tree('{"a": 1')).toEqual(["!{", '  "a": 1']);
  expect(tree("{} [] ")).toEqual(["{}", "![]"]);
  expect(tree("<a><b></a>")).toEqual(["<a>", "  !<b>"]);
  expect(tree("<a>x</b></a>")).toEqual(["<a>", "  x", "  !</b>"]);
  expect(tree('<a x= y="1"><b/></a>')).toEqual(["<a>", "  !x=", '  y="1"', "  <b/>"]);
  expect(tree("<a>x & y</a>")).toEqual(["!<a>x & y</a>"]);
  expect(tree("<a/>text<b/>")).toEqual(["<a/>", "!text", "!<b/>"]);
});

it("shows every character that is not space or a separator, however broken the file", () => {
  const files = ['{"a": [1, {"b": "x"}], "c": tru}', '<r a="1"><b>t</b><c d="2"/><!--n--></r>'];
  for (const file of files) {
    for (let i = 0; i < file.length; i++) {
      for (const text of [file.slice(0, i) + file.slice(i + 1), file.slice(0, i) + "\"" + file.slice(i), file.slice(0, i)]) {
        if (!text) continue;
        const hidden = [...text];
        for (const { from, head, cut, tail, to } of rowsIn(text)) {
          hidden.fill(" ", from, head);
          if (tail !== undefined) hidden.fill(" ", tail, to);
          if (cut) expect(rowsIn(text).some((row) => row.attribute && row.from >= cut[0] && row.to <= cut[1])).toBe(true);
        }
        expect(hidden.join("").replace(/[\s,]/g, ""), text).toBe("");
      }
    }
  }
});

it("tells a tree from what is only broken", () => {
  const fits = (text: string) => readable(rowsIn(text), text.length);
  for (const text of ["", "{}", '{"a": tru}', '{"a": 1', "<a><b></a>"]) expect(fits(text), text).toBe(true);
  for (const text of ["hello world", "tru", "a = 1, b = 2\nc = 3"]) expect(fits(text), text).toBe(false);
  expect(fits(`[${"0,".repeat(200_000)}0]`)).toBe(false); // too many rows
  expect(fits("[".repeat(3000) + "]".repeat(3000))).toBe(true); // shown whole from some depth on
});

it("finds the row of a place in the text", () => {
  const text = '{"a": [1, 2], "b": 3}';
  const rows = rowsIn(text);
  expect(["{", '"a"', "1", "2", "]", '"b"', "3", "}"].map((part) => own(text, rows[rowAt(rows, text.indexOf(part))]))).toEqual([
    "{", '"a": [', "1", "2", "2", '"b": 3', '"b": 3', '"b": 3',
  ]);
});

it("adds a value to JSON with its comma, like its neighbours", () => {
  const pretty = '{\n  "a": 1,\n  "b": 2\n}\n';
  expect(add(pretty, "{", '"x": 0')).toBe('{\n  "x": 0,\n  "a": 1,\n  "b": 2\n}\n');
  expect(add(pretty, '"a"', '"x": 0')).toBe('{\n  "a": 1,\n  "x": 0,\n  "b": 2\n}\n');
  expect(add(pretty, '"b"', '"x": 0')).toBe('{\n  "a": 1,\n  "b": 2,\n  "x": 0\n}\n');
  expect(["[", "1", "2"].map((below) => add("[1, 2]", below, "x"))).toEqual(["[x, 1, 2]", "[1, x, 2]", "[1, 2, x]"]);
  expect(["[", "1", "2"].map((below) => add("[1,2]", below, "x"))).toEqual(["[x,1,2]", "[1,x,2]", "[1,2,x]"]);
  expect(add("[1]", "1", "2")).toBe("[1,2]");
  expect(add("{}", "{", '"a": 1')).toBe('{\n  "a": 1\n}');
  expect(add('{\n\t"a": []\n}', '"a"', "1")).toBe('{\n\t"a": [\n\t\t1\n\t]\n}');
  expect(add('{"a": []}', '"a"', "1")).toBe('{"a": [1]}');
  // Below a folded branch is after it; a file has only one value.
  expect(add('{"a": [1], "b": 2}', '"a"', '"x": 0', false)).toBe('{"a": [1], "x": 0, "b": 2}');
  expect([add("{}", "{", "1", false), add("1", "1", "2")]).toEqual([undefined, undefined]);
});

it("deletes a value from JSON with its comma", () => {
  const pretty = "[\n  1,\n  2,\n  3\n]\n";
  expect(["1", "2", "3"].map((row) => remove(pretty, row))).toEqual(["[\n  2,\n  3\n]\n", "[\n  1,\n  3\n]\n", "[\n  1,\n  2\n]\n"]);
  expect(["1", "2", "3"].map((row) => remove("[1, 2, 3]", row))).toEqual(["[2, 3]", "[1, 3]", "[1, 2]"]);
  expect(remove('{\n  "a": {\n    "b": 1\n  }\n}', '"a"')).toBe("{}");
  expect([remove("[1,,2]", ","), remove("[1,]", ","), remove("[1 2]", "2")]).toEqual(["[1,2]", "[1]", "[1]"]);
  expect(remove("[1]\n", "[")).toBe("\n");
});

it("adds a row to XML, like its neighbours", () => {
  const pretty = "<a>\n  <b/>\n  <c/>\n</a>\n";
  expect(add(pretty, "<a", "<x/>")).toBe("<a>\n  <x/>\n  <b/>\n  <c/>\n</a>\n");
  expect(add(pretty, "<b", "<x/>")).toBe("<a>\n  <b/>\n  <x/>\n  <c/>\n</a>\n");
  expect(add(pretty, "<c", "<x/>")).toBe("<a>\n  <b/>\n  <c/>\n  <x/>\n</a>\n");
  expect(["<a", "<b", "<c"].map((below) => add("<a><b/><c/></a>", below, "<x/>"))).toEqual([
    "<a><x/><b/><c/></a>", "<a><b/><x/><c/></a>", "<a><b/><c/><x/></a>",
  ]);
  expect(add("<a>\n  <b></b>\n</a>", "<b", "<x/>")).toBe("<a>\n  <b>\n    <x/>\n  </b>\n</a>");
  expect(add("<a></a>", "<a", "text")).toBe("<a>text</a>");
  expect(add('<?xml version="1.0"?>\n<a/>', "<?", "<!-- x -->")).toBe('<?xml version="1.0"?>\n<!-- x -->\n<a/>');
});

it("adds an attribute below an attribute, or an element when one is typed", () => {
  const text = '<a>\n  <b x="1" y="2">\n    <c/>\n  </b>\n  <d z="3">text</d>\n</a>';
  expect(add(text, "<b", 'n="0"')).toBe(text.replace("<b ", '<b n="0" '));
  expect(add(text, "x", 'n="0"')).toBe(text.replace(" y=", ' n="0" y='));
  expect(add(text, "y", 'n="0"')).toBe(text.replace('"2"', '"2" n="0"'));
  expect(add(text, "y", "<n/>")).toBe(text.replace("<c/>", "<n/>\n    <c/>"));
  expect(add(text, "z", "<n/>")).toBe(text.replace("</d>", "</d>\n  <n/>"));
});

it("deletes a row from XML", () => {
  const pretty = "<a>\n  <b/>\n  <c>\n    <d/>\n  </c>\n  <e/>\n</a>\n";
  expect(remove(pretty, "<b")).toBe(pretty.replace("  <b/>\n", ""));
  expect(remove(pretty, "<c")).toBe("<a>\n  <b/>\n  <e/>\n</a>\n");
  expect(remove(pretty, "<e")).toBe(pretty.replace("  <e/>\n", ""));
  expect(remove(pretty, "<d")).toBe(pretty.replace("\n    <d/>\n  ", ""));
  expect(["<b", "<c"].map((row) => remove("<a><b/><c/></a>", row))).toEqual(["<a><c/></a>", "<a><b/></a>"]);
  expect(["x", "y"].map((row) => remove('<a x="1" y="2"/>', row))).toEqual(['<a y="2"/>', '<a x="1"/>']);
  expect(remove('<?xml version="1.0"?>\n<a/>\n', "<?")).toBe("<a/>\n");
  expect(remove("<a>one <b/> two</a>", "<b")).toBe("<a>one two</a>");
});
