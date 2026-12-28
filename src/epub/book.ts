/** Font obfuscation is the only kind of encryption that is not DRM. */
const OBFUSCATION = ["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"];

export function hasDrm(encryptionXml: string): boolean {
  return [...encryptionXml.matchAll(/EncryptionMethod[^>]*?Algorithm\s*=\s*["']([^"']*)["']/g)]
    .some(([, algorithm]) => !OBFUSCATION.includes(algorithm));
}

/** Makes absolute text sizes follow the zoom; relative ones already follow the root font size. */
export function scalable(css: string): string {
  return css.replace(
    /(?<![-\w])(font-size|line-height)(\s*:\s*)(\d*\.?\d+(?:px|pt))(?![\w%])/gi,
    "$1$2calc($3 * var(--folium-zoom, 1))",
  );
}

/** The same for the style blocks and attributes of a page, leaving its text alone. */
export function scalableMarkup(html: string): string {
  return html.replace(/<style[\s>][\s\S]*?<\/style>|\sstyle\s*=\s*"[^"]*"|\sstyle\s*=\s*'[^']*'/gi, scalable);
}
