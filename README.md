# folium

A minimal, keyboard-driven PDF/EPUB reader for Windows. Runs fully locally: no sync, no cloud.

**Status:** early development. Only the project skeleton is in place; the features below are planned.

## Planned features
- PDF with continuous scroll, EPUB always as two pages
- No toolbar, menu or tab bar: Shift Shift command palette, keyboard navigation
- Green highlights and notes (standard annotations in PDF, stored locally for EPUB)
- Editable table of contents and bookmarks, written into the file
- Search, dark/light theme following Windows, Matrix rain and snow effects

See [SPEC.md](SPEC.md) for the requirements and [PLAN.md](PLAN.md) for progress.

## Stack
Tauri 2 (Rust + WebView2), MuPDF, foliate-js, vanilla TypeScript + Vite, SQLite.

## Development
Requires Node.js, Rust (MSVC), Visual Studio Build Tools (C++) and LLVM.

```
npm install
npm run tauri dev
```

Tests: `npm test` and `cargo test --manifest-path src-tauri/Cargo.toml`.

## Third-party
MuPDF is licensed under AGPL-3.0, so distributing builds of folium requires releasing the source under compatible terms.
foliate-js (MIT) is vendored in `vendor/foliate-js`.
