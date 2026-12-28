# Vendored code

- `foliate-js`: https://github.com/johnfactotum/foliate-js at commit `78914aef4466eb960965702401634c2cb348e9b1` (2026-05-01), MIT. Local changes:
  - `paginator.js`: always two columns (portrait windows and narrow containers dropped to one).
  - Removed `pdf.js` and `vendor/pdfjs` (13 MB): MuPDF renders PDFs. `view.js` still imports `./pdf.js`, so folium
    must not import `view.js`; it uses `epub.js`, `epubcfi.js`, `paginator.js` and `vendor/zip.js` directly.
  Record every local patch here.
