# folium

Personal Windows PDF/EPUB reader and text editor (txt, md, json, xml). Local only. Stack: Tauri 2 (Rust + WebView2),
native MuPDF, vendored foliate-js, vanilla TypeScript + Vite, SQLite.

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
- Ctrl+S rewrites the open file (an EPUB only after a bookmark change); until slice 27 is done, so does a tab with unsaved
  changes when it goes to sleep. Test saving on copies.
- Rust tests read files in `fixtures/` by name; put them back if a manual test moved or renamed them.
- Changes to the contents of files in `fixtures/` do not matter: commit them along with the rest, without asking or
  mentioning them.
- To drive the real app (dev builds only): start `npm run tauri dev` with `FOLIUM_DATA_DIR` set and
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`, connect over CDP
  (`http://127.0.0.1:9222/json`) and open files with `window.openPath(path)` / `window.openPaths(paths)`.
  - The app is single instance by its identifier, so a folium the user has open would take over the launch. Give agent
    builds another one and leave the user's alone: add `-- --config <file>` to `tauri dev` (`--config <file>` to
    `tauri build`), a JSON file outside the repo with `{"identifier":"com.folium.agent"}`.
  - CDP input takes CSS pixels; a screenshot is larger by `devicePixelRatio`.
  - A book page is an iframe inside a closed shadow root: evaluate in its frame's execution context.
  - Stopping the `tauri dev` task can leave `folium.exe` running: stop it by the process id of your own build.
- Agent builds (`cargo test`, `tauri dev`, `tauri build`) set `CARGO_TARGET_DIR` to a stable folder outside
  `src-tauri/target`, so the user's MuPDF build is not recompiled.
- To test a save refused by a lock, hold the file from another PowerShell (full path), then release it:
  `$f = [IO.File]::Open("C:\path\to\file.pdf", 'Open', 'Read', 'Read')`, later `$f.Close()`.
- MuPDF is AGPL-3.0: fine for personal use; distributing the app would require releasing the source.
