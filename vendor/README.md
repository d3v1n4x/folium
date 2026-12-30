# Vendored code

- `foliate-js`: https://github.com/johnfactotum/foliate-js at commit `78914aef4466eb960965702401634c2cb348e9b1` (2026-05-01), MIT. Local changes:
  - `paginator.js`: always two columns (portrait windows and narrow containers dropped to one).
  - `paginator.js`: `render()` waits until the page is loaded (`View.loaded`). Laid out before that, the page took about
    100 ms instead of 7 for its first layout.
  - Only the four modules folium uses are kept. MuPDF renders PDFs, Rust reads the zip (`src-tauri/src/epub.rs`).
  Record every local patch here.
