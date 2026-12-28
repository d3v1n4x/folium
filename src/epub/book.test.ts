import { describe, expect, it } from "vitest";
import { hasDrm, scalable, scalableMarkup } from "./book";

const encrypted = (algorithm: string) =>
  `<encryption><enc:EncryptedData><enc:EncryptionMethod Algorithm="${algorithm}"/></enc:EncryptedData></encryption>`;

describe("hasDrm", () => {
  it("accepts obfuscated fonts", () => {
    expect(hasDrm(encrypted("http://www.idpf.org/2008/embedding"))).toBe(false);
    expect(hasDrm(encrypted("http://ns.adobe.com/pdf/enc#RC"))).toBe(false);
  });
  it("refuses encrypted content", () => {
    expect(hasDrm(encrypted("http://www.w3.org/2001/04/xmlenc#aes128-cbc"))).toBe(true);
  });
});

describe("scalable", () => {
  const zoomed = (size: string) => `calc(${size} * var(--folium-zoom, 1))`;
  it("scales absolute text sizes only", () => {
    expect(scalable("p{font-size:14px;line-height: 18pt}")).toBe(
      `p{font-size:${zoomed("14px")};line-height: ${zoomed("18pt")}}`,
    );
    const relative = "p{font-size:1.2em;line-height:1.5;width:10px;--font-size:3px}";
    expect(scalable(relative)).toBe(relative);
  });
  it("leaves the text of a page alone", () => {
    expect(scalableMarkup('<p style="font-size:9px">font-size:9px</p>')).toBe(
      `<p style="font-size:${zoomed("9px")}">font-size:9px</p>`,
    );
  });
});
