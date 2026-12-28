# folium: requirements

Personal-use Windows desktop reader for PDF and EPUB. Runs fully locally: no sync, no cloud, no export.
Priorities: optimized as far as practical (not at any cost), very smooth, lightweight, extremely minimal GUI,
hacker / classy / dark style. Build exactly what is listed here, nothing more.

## Open files and session
- Ctrl+O opens files; several can be picked at once, each gets a tab and the first picked becomes active.
- Several files can be open at once ("tabs", but there is **no tab bar**).
  Opening an already open file creates another tab on it.
- Tabs that have the same file name (including the same file opened twice) are told apart by a number: `(1)`, `(2)`,
  shown in the tab switcher and the window title.
- **Ctrl+Tab** shows a menu of the open tabs, most recently used first, like the tab switcher of common apps. The
  selection starts on the previously used tab. While Ctrl is held, each further Tab (or Up/Down) moves the selection;
  releasing Ctrl switches to it; Esc cancels.
- Ctrl+W closes the current tab. **Ctrl+K then W** closes all tabs (Ctrl may stay held or be released before W).
- **Ctrl+Shift+T** reopens the last closed tab; pressing it again and again reopens earlier ones (only tabs closed
  since the app started). Tabs closed all at once come back the same way, and it works with no file open.
- **Ctrl+Q** exits the app.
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

## Command search (Shift Shift)
- Pressing Shift twice opens a search box. Typing filters the commands (open files are not listed; use Ctrl+Tab):
  open, close, close all, reopen closed tab, save, go to page, search in file, bookmarks, highlights, rotate left, rotate right,
  invert, theme, effect, quit.
- Up/Down selects, Enter runs, Esc closes.
- `theme` opens a list of **auto**, **dark** and **light** with the current one selected; Up/Down, Enter applies,
  Esc closes.

## Reading and navigation
- PDF: continuous vertical scroll.
- EPUB: **always two pages** side by side, turned left/right, never scrolled. The book's CSS must render correctly.
- Left/Right: previous/next page. Home/End: first/last page.
- Alt+Left/Right: back/forward through the jump history.
- Internal links inside a book are clickable.
- External links open in the default browser on **Ctrl+click** only (`http` and `https` only;
  other kinds are never opened).
- Hovering an external link shows its full address, so it can be checked before clicking.
- Ctrl+G: go to page N (PDF only). The box always shows "current page / total".
- Zoom: **Ctrl+mouse wheel only** (in EPUB it changes text size). No keyboard zoom, no reset shortcut.
- PDF: **Shift+Left/Right** scrolls sideways when the zoomed page is wider than the window.
- PDF: **Ctrl+Shift+Left/Right** rotates all pages of the current tab by 90° counter-clockwise / clockwise. This only
  changes the view, never the file.
- Ctrl+C copies the selected text.

## Search
- Ctrl+F searches the current file. Enter / Shift+Enter: next / previous match, with "current / total" shown.
  Matches are highlighted until the box is closed (Esc or a click outside). Jumps to a match enter the jump history.
- Case-insensitive; diacritics must match exactly.

## Saving
- Bookmark and highlight/note changes, for PDF and EPUB, are written **only on Ctrl+S**, for the current file.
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
- Ctrl+D adds a bookmark at the current page. F2 renames. Delete removes the entry and its children.
- Up/Down and Enter, or a click, jumps to an entry and closes the panel.
- A new bookmark goes right after the section being read, at the same level. It is named `Page N` in a PDF and by
  the first words on the page in an EPUB.

## Highlights and notes
- Select text, press **H**: highlight. Press **N**: highlight with a note.
- One colour, **green**. No underline. It stays green with colour inversion (**I**) on or off; inverted (dark) content
  shows it terminal-style green.
- Note editor: Enter inserts a new line, **Ctrl+Enter** confirms the note, Esc cancels.
  (Writing to disk still needs Ctrl+S.)
- Click a highlight to select it. **U** edits its note (adds one if it has none).
  **D** deletes the highlight together with its note.
- Hover shows part of the note (about 3 lines). **Ctrl+click** shows the whole note; Esc or a click outside closes it.
- **Ctrl+L**: list of all highlights of the current file, with or without notes.
  - Up/Down moves; **Enter** or a click jumps and the panel closes.
  - The cursor starts on the currently selected highlight; otherwise on the highlight nearest to what is on screen,
    whether it comes before or after. PDF and EPUB alike.
- PDF: standard annotations stored in the file, visible to other apps. Highlights made by other apps can be
  edited and deleted too.
- EPUB: stored in a local database; the book file is not touched by highlights or notes.
  Notes are still found after the file is renamed or moved.

## Appearance
- With no file open: completely empty, **only Matrix digital rain**. No text, no hints.
- No toolbar, menu, tab bar or status line: only the content, plus, for a PDF, a small **current / total** page number
  at the bottom right (the page at the top of the view). Errors appear as a short toast. UI text in English.
- Terminal-style monospace font (JetBrains Mono).
- Theme: **auto** (follows Windows, the default), **dark** or **light**, picked through the `theme` command; the choice
  is remembered. Dark: black background, green/white text. Light: white background, black text.
- Book content keeps its own colours and fonts. **I** toggles colour inversion of content, for all tabs, remembered.

## Weather effects
- Off by default. The `effect` command (Shift Shift) opens a small box with an on/off slide switch. While it is on,
  the box also shows the choices **snow** and **rain**, one at a time, the current one marked. Up/Down moves, Enter or a
  click applies, Left/Right slides the switch, Esc or a click outside closes. The box stays open after a change.
- On/off and the chosen effect are remembered; the first time it is switched on, it snows.
- There is no on-screen button. The effect runs only while a file is open.
- **Snow:** real snowflake shapes (six arms, several variants), slowly drifting and turning, calm. Nothing settles:
  flakes leave at the bottom of the window.
- **Rain:** like the snow, but raindrops: thin short streaks, faster than snow yet gentle and sparse. No splashes, no
  puddles.
- Both arrive gradually from above and unevenly, never all at once.
- **Wind:** sweeping the mouse is a light breeze. Only the flakes or drops near the pointer's path are pushed, slightly,
  in the direction of the sweep, then settle back into their natural fall. The rest of the window is unaffected.
- The effect never blocks clicking or selecting the content underneath, and never covers it with anything that stays.
- The effect and Matrix rain stop running while the window is hidden or minimized.

## Out of scope
OCR (scanned PDFs cannot be highlighted or searched), DRM-protected EPUB, password-protected PDF (only a
"not supported" message), drag-and-drop to open files, the app registering itself as the default for .pdf/.epub, export, sync,
printing.
