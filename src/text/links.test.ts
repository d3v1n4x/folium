import { expect, it } from "vitest";
import { linkAt } from "./links";

const at = (line: string, word: string) => linkAt(line, line.indexOf(word));

it("finds the web address under the pointer", () => {
  const line = "Xem https://a.vn/đọc?x=1#y, rồi http://b.vn.";
  expect(at(line, "https")).toBe("https://a.vn/đọc?x=1#y");
  expect(at(line, "#y")).toBe("https://a.vn/đọc?x=1#y");
  expect(at(line, "b.vn")).toBe("http://b.vn");
  expect(at(line, "Xem")).toBeUndefined();
  expect(linkAt(line, line.length - 1)).toBeUndefined();
  expect(linkAt(line, line.length)).toBeUndefined();
});

it("leaves out what is around the address", () => {
  expect(at("[a](https://a.vn/b_(c)) x", "a.vn")).toBe("https://a.vn/b_(c)");
  expect(at('{"u":"https://a.vn"}', "a.vn")).toBe("https://a.vn");
  expect(at("<a>https://a.vn</a>", "a.vn")).toBe("https://a.vn");
  expect(at("**https://a.vn**", "a.vn")).toBe("https://a.vn");
});

it("takes http and https only", () => {
  for (const line of ["file:///c:/a", "ftp://a.vn", "mailto:a@b.vn", "javascript:alert(1)"]) expect(linkAt(line, 1)).toBeUndefined();
});
