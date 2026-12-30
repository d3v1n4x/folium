# folium: requirements

Personal-use Windows desktop reader for PDF and EPUB. Runs fully locally: no sync, no cloud, no export.
Priorities: optimized as far as practical (not at any cost), very smooth, lightweight, extremely minimal GUI,
hacker / classy / dark style. Build exactly what is listed here, nothing more.

## Open files and session
- Ctrl+O opens files; several can be picked at once, each gets a tab and the first picked becomes active.
- Several files can be open at once ("tabs", but there is **no tab bar**).
- Opening a file that is already open asks **Use open tab** (selected first) or **New tab**; Esc opens nothing. This also
  holds for files given by Windows. With several files each open one is asked about on its own; with several tabs on
  the file, the most recently used one is taken. Restoring the session and Ctrl+Shift+T never ask.
- Tabs that have the same file name (including the same file opened twice) are told apart by a number: `(1)`, `(2)`,
  shown in the tab switcher and the window title.
- **Ctrl+Tab** shows a menu of the open tabs, most recently used first, like the tab switcher of common apps. The
  selection starts on the previously used tab. While Ctrl is held, each further Tab (or Up/Down) moves the selection;
  releasing Ctrl switches to it; Esc cancels.
- Ctrl+W closes the current tab. **Ctrl+Shift+W** closes all tabs.
- **Ctrl+Shift+T** reopens the last closed tab; pressing it again and again reopens earlier ones (only tabs closed
  since the app started). Tabs closed all at once come back the same way, and it works with no file open.
- **Ctrl+Q** exits the app.
- Switching tabs never flashes: the old tab stays on screen until the new one is drawn, then gives way at once.
- A tab not used for 5 minutes goes to sleep: its file and memory are released. Coming back to it restores the place,
  zoom, rotation and jump history. The tab on screen never sleeps; tabs restored at startup sleep until first used.
- A tab with unsaved changes is saved to its file before it sleeps. If that is not possible (locked, read-only, or
  changed by another program) a message says so once, the tab stays awake and keeps its changes. Nothing is ever
  overwritten or lost this way.
- Files given to the app by Windows (folium set as the default app, "Open with", or paths on the command line) open in
  tabs, like Ctrl+O, whether or not the app is already running. At startup they open after the restored session, and
  the first of them becomes active.
- Single window: launching the app again focuses the existing window.
- Restarting the app restores open tabs, their order, the active tab, positions (vertical and horizontal), zoom and
  rotation.
  Reopening a file returns to its last position.
- The window comes back as it was closed: size, position and maximized state. If that position is no longer on any
  screen, the window opens on a visible one.
- A file that was deleted or moved is dropped from the restored session with a one-line message that names each such
  file once.
- The Windows title bar shows the file name, with `*` when it has unsaved changes.

## Keys and help
- Every command has a key. **Bare keys act on reading and content, Ctrl keys on files, tabs and panels.** **D** always
  deletes, **E** always edits. No function keys (F1 to F12).

| Key | Command |
|---|---|
| H / N | highlight / highlight with note |
| E | edit the note of the selected highlight; rename in the bookmark panel |
| D | delete the selected highlight, or the selected row of the highlight list or bookmark panel |
| B | add bookmark |
| I / T | invert / theme |
| R | rotate right (PDF) |
| Left / Right / Home / End | previous / next / first / last page |
| Alt+Left / Alt+Right | back / forward |
| Ctrl+B / Ctrl+L / Ctrl+F | bookmarks / highlight list / search |
| Ctrl+O / Ctrl+S / Ctrl+Q | open / save / quit |
| Ctrl+W / Ctrl+Shift+W / Ctrl+Shift+T | close tab / close all / reopen closed tab |
| Ctrl+Tab | switch tab |
| Ctrl+/ | help |

- **Help** is reference only, in plain text: all commands with their keys, and the mouse actions (zoom, grab the page,
  Ctrl+click). Typing filters it. Nothing in it can be selected, clicked or run. Esc or Ctrl+/ closes it.
- There is no command palette.

## Reading and navigation
- PDF: continuous vertical scroll.
- EPUB: **always two pages** side by side, turned left/right, never scrolled. The book's CSS must render correctly.
- Left/Right: previous/next page. Home/End: first/last page.
- Alt+Left/Right: back/forward through the jump history.
- Internal links inside a book are clickable.
- External links open in the default browser on **Ctrl+click** only (`http` and `https` only;
  other kinds are never opened).
- Hovering an external link shows its full address, so it can be checked before clicking.
- PDF: clicking the current number of the page counter (X in `X / Y`) lets it be typed over; Y cannot be edited. Enter
  jumps, Esc or a click outside cancels. Digits only; a number above Y goes to the last page. The jump enters the jump
  history.
- Zoom: **Ctrl+mouse wheel only** (in EPUB it changes text size). No keyboard zoom, no reset shortcut.
- PDF: the page can be grabbed with the left mouse button and dragged in any direction. Pressing on text selects it
  instead; with **Ctrl** held, the drag grabs the page there too. The cursor shows which of the two a press does. A press
  without movement is still a click.
- PDF: **R** rotates all pages of the current tab by 90° clockwise. This only changes the view, never the file.
- Ctrl+C copies the selected text.

## Search
- Ctrl+F searches the current file. Enter / Shift+Enter: next / previous match, with "current / total" shown.
  Matches are highlighted until the box is closed (Esc or a click outside). Jumps to a match enter the jump history.
- Case-insensitive; diacritics must match exactly.

## Saving
- Bookmark and highlight/note changes, for PDF and EPUB, are written **only on Ctrl+S**, for the current file, or
  when its tab goes to sleep.
- Unsaved files are marked with `*`. Closing a tab of such a file, or the app, asks **Save** / **Discard**; Esc
  cancels (there is no Cancel option). PDF and EPUB alike, wherever the change is stored. A crash loses unsaved
  changes.
- The same file open in two tabs shares its changes: closing one of them asks too, and **Discard** drops the changes
  for both.
- Writes are safe (temporary file, then replace).
- Locked or read-only file: show an error and keep the changes in memory. A later save succeeds once the cause is
  gone.
- File changed by another program while open: ask before overwriting.

## Table of contents / bookmarks (Ctrl+B)
- The file's table of contents and the user's bookmarks are **one list**. Every entry can be edited or deleted,
  and changes are written into the file, for PDF and for EPUB (standard EPUB navigation).
- Drag and drop reorders entries and changes parent/child hierarchy.
- **B** adds a bookmark at the current page, also while the panel is open. **E** renames. **D** removes the entry and its
  children.
- Up/Down and Enter, or a click, jumps to an entry and closes the panel.
- A new bookmark goes right after the section being read, at the same level. It is named `Page N` in a PDF and by
  the first words on the page in an EPUB.

## Highlights and notes
- Select text, press **H**: highlight. Press **N**: highlight with a note.
- One colour, **green**. No underline. It stays green with colour inversion (**I**) on or off; inverted (dark) content
  shows it terminal-style green.
- Note editor: Enter inserts a new line, **Ctrl+Enter** confirms the note, Esc cancels.
  (Writing to disk still needs Ctrl+S.)
- Selected text stays readable in notes, the note editor and every input.
- Click a highlight to select it. **E** edits its note (adds one if it has none).
  **D** deletes the highlight together with its note.
- Hover shows part of the note (about 3 lines). **Ctrl+click** shows the whole note; Esc or a click outside closes it.
- **Ctrl+L**: list of all highlights of the current file, with or without notes.
  - Five rows high, starting on the first highlight of the file; the rest is loaded while scrolling.
  - A row shows only the highlighted text and the note, no page or chapter.
  - Up/Down moves; **Enter** or a click jumps and the panel closes. **D** deletes the selected highlight and the panel
    stays open.
- PDF: standard annotations stored in the file, visible to other apps. Highlights made by other apps can be
  edited and deleted too.
- EPUB: stored in a local database; the book file is not touched by highlights or notes.
  Notes are still found after the file is renamed or moved.

## Appearance
- With no file open: completely empty, **only Matrix digital rain**. No text, no hints.
  It stops running while the window is hidden or minimized.
- No toolbar, menu, tab bar or status line: only the content, plus, for a PDF, a small **current / total** page number
  at the bottom right (the page at the top of the view, see "Reading and navigation"). Errors appear as a short toast. UI text in English.
- Terminal-style monospace font (JetBrains Mono).
- Theme: **auto** (follows Windows, the default), **dark** or **light**, picked from a list with **T**; the choice
  is remembered. Dark: black background, green/white text. Light: white background, black text.
- Book content keeps its own colours and fonts. **I** toggles colour inversion of content, for all tabs, remembered.

## Out of scope
OCR (scanned PDFs cannot be highlighted or searched), DRM-protected EPUB, password-protected PDF (only a
"not supported" message), drag-and-drop to open files, the app registering itself as the default for .pdf/.epub, export, sync,
printing.
