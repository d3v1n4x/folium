// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { EPUB, type TocItem } from "../../vendor/foliate-js/epub.js";
import { type Entry, flatten, insertAfter, move, remove } from "../bookmarks";
import { anchoredChapters, relative, stepsTo, tocFiles } from "./toc";

const XHTML = "http://www.w3.org/1999/xhtml";
const chapter = `<?xml version="1.0"?><html xmlns="${XHTML}"><head><title>c</title></head><body><h1>Một</h1><p>Đoạn hai</p></body></html>`;

/** A small book with a navigation document, an NCX, both or neither. */
function make(version: "2.0" | "3.0", { nav = false, ncx = false }) {
  const files = new Map([
    ["META-INF/container.xml", `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`],
    ["OPS/book.opf", `<package xmlns="http://www.idpf.org/2007/opf" version="${version}" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">t</dc:identifier><dc:title>t</dc:title></metadata><manifest>
      ${nav ? `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>` : ""}
      ${ncx ? `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>` : ""}
      <item id="c1" href="text/ch 1.xhtml" media-type="application/xhtml+xml"/></manifest>
      <spine${ncx ? ` toc="ncx"` : ""}><itemref idref="c1"/></spine></package>`],
    ["OPS/text/ch 1.xhtml", chapter],
  ]);
  if (nav) files.set("OPS/nav.xhtml", `<html xmlns="${XHTML}" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>n</title></head><body><nav epub:type="toc"><ol><li><a href="text/ch%201.xhtml">Cũ</a></li></ol></nav><nav epub:type="landmarks"><ol><li><a href="nav.xhtml">Giữ</a></li></ol></nav></body></html>`);
  if (ncx) files.set("OPS/toc.ncx", `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head/><docTitle><text>t</text></docTitle><navMap/></ncx>`);
  const read = async (name: string) => files.get(name) ?? null;
  const save = async (tree: Entry[]) => {
    const written = { ...(await anchoredChapters(read, tree)), ...(await tocFiles(read, tree)) };
    for (const [name, content] of Object.entries(written)) files.set(name, content);
  };
  const reopen = async () => {
    const book = await new EPUB({ loadText: read, loadBlob: async () => null, getSize: () => 1 }).init();
    const entries = (items: TocItem[]): Entry[] =>
      items.map(({ label, href, subitems }) => ({ title: label, href, children: entries(subitems ?? []) }));
    return entries(book.toc ?? []);
  };
  return { files, save, reopen };
}

const shape = (tree: Entry[]) => flatten(tree).map(({ entry, depth }) => `${".".repeat(depth)}${entry.title}>${entry.href}`);
const entry = (title: string, href = "OPS/text/ch 1.xhtml"): Entry => ({ title, href, children: [] });

describe.each([
  ["a navigation document", "3.0", { nav: true }],
  ["an NCX", "2.0", { ncx: true }],
  ["both", "3.0", { nav: true, ncx: true }],
  ["no table of contents, EPUB 3", "3.0", {}],
  ["no table of contents, EPUB 2", "2.0", {}],
] as const)("a book with %s", (_, version, has) => {
  it("keeps added, renamed, moved and deleted entries", async () => {
    const book = make(version, has);
    const tree = [entry("Một"), entry("Hai"), entry("Ba")];
    await book.save(tree);
    let read = await book.reopen();
    expect(shape(read)).toEqual(shape(tree));

    const [one, two, three] = read;
    two.title = "Đổi tên <&>";
    move(read, three, one, "into");
    insertAfter(read, two, entry("Mới"));
    remove(read, one.children[0]);
    insertAfter(read, null, entry("Đầu"));
    await book.save(read);
    expect(shape(await book.reopen())).toEqual(shape(read));
  });
});

describe("saving", () => {
  it("keeps the other lists of the navigation document", async () => {
    const book = make("3.0", { nav: true });
    await book.save([entry("x")]);
    expect(book.files.get("OPS/nav.xhtml")).toContain("Giữ");
  });

  it("gives the element of a new bookmark an id", async () => {
    const book = make("3.0", { nav: true });
    const doc = new DOMParser().parseFromString(chapter, "application/xhtml+xml");
    const anchor = { path: "OPS/text/ch 1.xhtml", steps: stepsTo(doc.querySelector("p")!), id: "folium-1" };
    await book.save([{ ...entry("đoạn", `${anchor.path}#folium-1`), anchor }]);
    const saved = new DOMParser().parseFromString(book.files.get(anchor.path)!, "application/xhtml+xml");
    expect(saved.getElementById("folium-1")?.textContent).toBe("Đoạn hai");
    expect((await book.reopen())[0].href).toBe(`${anchor.path}#folium-1`);
  });

  it("points a new bookmark at the id its element got meanwhile, and gives no id twice", async () => {
    const book = make("3.0", { nav: true });
    const path = "OPS/text/ch 1.xhtml";
    book.files.set(path, chapter.replace("<h1>", '<h1 id="own">').replace("<p>", '<p>Mới</p><p id="folium-1-1">'));
    const at = (n: number) => ({ path, steps: [1, n], id: `folium-1-${n}` });
    const tree = [0, 1].map((n) => ({ ...entry("x", `${path}#folium-1-${n}`), anchor: at(n) }));
    const before = book.files.get(path);
    await book.save(tree);
    expect((await book.reopen()).map(({ href }) => href)).toEqual([`${path}#own`, `${path}#folium-1-1`]);
    expect(book.files.get(path)).toBe(before);
  });

  it("writes paths as the file that holds them sees them", () => {
    expect(relative("OPS/nav.xhtml", "OPS/text/ch 1.xhtml#a")).toBe("text/ch%201.xhtml#a");
    expect(relative("OPS/nav/nav.xhtml", "OPS/text/c.xhtml")).toBe("../text/c.xhtml");
    expect(relative("OPS/nav.xhtml", "https://example.com/a")).toBe("https://example.com/a");
  });
});
