// The vendored library has no types; only what folium uses is declared.
declare module "*foliate-js/epub.js" {
  export interface Anchor { index: number; anchor?: ((doc: Document) => unknown) | number }
  export interface Section {
    linear?: string;
    cfi: string;
    resolveHref(href: string): string;
  }
  export class EPUB {
    constructor(loader: object);
    init(): Promise<EPUB>;
    sections: Section[];
    dir?: string;
    transformTarget: EventTarget;
    resolveCFI(cfi: string): Anchor;
    resolveHref(href: string): Anchor | null;
    isExternal(href: string): boolean;
    destroy(): void;
  }
}
declare module "*foliate-js/epubcfi.js" {
  export function fromRange(range: Range): string;
  export function joinIndir(...parts: string[]): string;
}
declare module "*foliate-js/vendor/zip.js" {
  interface Entry {
    filename: string;
    uncompressedSize: number;
    getData<T>(writer: object): Promise<T>;
  }
  export function configure(options: object): void;
  export class ZipReader {
    constructor(reader: object);
    getEntries(): Promise<Entry[]>;
  }
  export class BlobReader { constructor(blob: Blob) }
  export class TextWriter {}
  export class BlobWriter { constructor(type?: string) }
}
