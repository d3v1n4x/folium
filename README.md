# folium

A minimal, keyboard-driven PDF/EPUB reader and text editor (txt, md, json, xml) for Windows. Runs fully locally: no sync, no cloud.

**Status:** complete. Build the portable exe with `npm run tauri build -- --no-bundle`.

## Features
- PDF with continuous scroll, the page grabbed and dragged with the mouse, the page number typed over to jump; EPUB
  always as two pages
- No toolbar, menu or tab bar: every command has a key, and Ctrl+/ lists them all
- Text files (UTF-8 or UTF-16, whose encoding and line breaks stay as they are): Enter or a click starts typing, Esc stops
  it and the bare keys are commands again; undo also works after the tab has slept. Ctrl+N starts a new one, named when
  it is first saved, and Ctrl+H finds and replaces
- Markdown always formatted, with tables, checkboxes and the pictures stored on this computer (none from the web); only
  the line being edited shows its markup, a code block or a table as a whole
- JSON and XML as a tree that folds, walked and edited row by row: only what is edited changes in the file, and what is
  invalid shows in red. Files above 1.5 million characters, with very many rows or too broken for a tree show as coloured
  source; a value above 5000 characters is cut with `…` until it is edited
- Several files open at once, each loaded when first used; opening one that is already open asks whether to use its tab
- Each tab has its own unsaved changes, also on the same file. When another tab on the file saves, it takes over what
  does not touch them (in a text file: neither the same nor adjacent lines); what both changed is settled in a small
  window when it saves itself: local | result | incoming, walked with the arrows, Enter accepts, Ctrl+S saves, Esc
  cancels (all keys are in Ctrl+/)
- Tabs not used for 5 minutes release their memory; their unsaved changes are kept in folium's database, also after a
  crash (those of a PDF with a password only in memory), and the file is written only on Ctrl+S. Coming back restores the view
- Ctrl+Shift+S saves as: the changes go to the new file, which the tab goes on with, and the old one stays as it was. A
  text file can become any of the four types; a PDF keeps its password, and the highlights of an EPUB stay with both files
- Green highlights and notes (standard annotations in PDF, stored locally for EPUB), with a list to jump from or
  delete in
- Editable table of contents and bookmarks, written into the file
- Popups can be dragged out of the way and open again where they were left
- Password-protected PDF: opened with its password, which is never written to disk (nor are the unsaved changes of such a
  file before Ctrl+S); a lock next to the page number shows it. Ctrl+P sets or removes the password, on Ctrl+S (AES-256)
- Search, dark/light theme following Windows, Matrix rain when nothing is open

See [SPEC.md](SPEC.md) for the requirements and [PLAN.md](PLAN.md) for progress.

## Stack
Tauri 2 (Rust + WebView2), MuPDF, foliate-js, CodeMirror, vanilla TypeScript + Vite, SQLite.

## Development
Requires Node.js, Rust (MSVC), Visual Studio Build Tools (C++) and LLVM.

```
npm install
npm run tauri dev
```

Tests: `npm test` and `cargo test --manifest-path src-tauri/Cargo.toml`.

## Third-party
MuPDF is licensed under AGPL-3.0, so distributing builds of folium requires releasing the source under compatible terms.
foliate-js (MIT) is vendored in `vendor/foliate-js`. CodeMirror is MIT too.
