# folium

Personal Windows PDF/EPUB reader. Local only. Stack: Tauri 2 (Rust + WebView2), native MuPDF, vendored foliate-js,
vanilla TypeScript + Vite, SQLite.

- `SPEC.md`: requirements. Build exactly what it lists.
- `PLAN.md`: architecture, slices, their state, and how to work. Read it before changing anything.

## Commands
Needs Rust (MSVC), VS Build Tools (C++) and LLVM; if bindgen cannot find libclang, set `LIBCLANG_PATH` to LLVM's `bin`.
Run `npm install` first.

| Task | Command |
|---|---|
| Run in dev | `npm run tauri dev` |
| Frontend tests | `npm test` |
| Rust tests | `cargo test --manifest-path src-tauri/Cargo.toml` |
| Release build | `npm run tauri build -- --no-bundle` |

## Notes
- Data lives in `%APPDATA%\folium`. Debug builds use `FOLIUM_DATA_DIR` instead when it is set: use it for automated
  runs so the real session is left alone.
- Rust tests read files in `fixtures/` by name; put them back if a manual test moved or renamed them.
- MuPDF is AGPL-3.0: fine for personal use; distributing the app would require releasing the source.
