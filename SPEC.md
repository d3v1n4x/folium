# folium: requirements

Personal-use Windows desktop reader for PDF and EPUB, and editor for text files (`txt`, `md`, `json`, `xml`).
Runs fully locally: no sync, no cloud, no export.
Priorities: optimized as far as practical (not at any cost), very smooth, lightweight, extremely minimal GUI,
hacker / classy / dark style. Build exactly what is listed here, nothing more.

## Open files and session
- Ctrl+O opens files (`pdf`, `epub`, `txt`, `md`, `json`, `xml`); several can be picked at once,
  each gets a tab and the first picked becomes active.
- Several files can be open at once ("tabs", but there is **no tab bar**).
- Opening a file that is already open asks **Use open tab** (selected first) or **New tab**; Esc opens nothing. This also
  holds for files given by Windows. With several files each open one is asked about on its own; with several tabs on
  the file, the most recently used one is taken. Restoring the session and Ctrl+Shift+T never ask.
- Tabs that have the same file name (including the same file opened twice) are told apart by a number: `(1)`, `(2)`,
  shown in the tab switcher and the window title.
- **Ctrl+Tab** shows a list of the open tabs, most recently used first, which stays open after Ctrl is released. The
  selection starts on the active tab, the first row. Up/Down moves it, Enter or a click switches, Esc cancels; a click
  outside or Ctrl+Tab again closes the list too.
- Ctrl+W closes the current tab. **Ctrl+Shift+W** closes all tabs.
- **Ctrl+Shift+T** reopens the last closed tab; pressing it again and again reopens earlier ones (only tabs closed
  since the app started). Tabs closed all at once come back the same way, and it works with no file open.
- **Ctrl+Q** exits the app.
- Switching tabs never flashes: the old tab stays on screen until the new one is drawn, then gives way at once.
- A tab not used for 5 minutes goes to sleep: its file and memory are released. Coming back to it restores the place,
  zoom, rotation and jump history. The tab on screen never sleeps; tabs restored at startup sleep until first used.
- Every tab can sleep, also when its file is locked, read-only or has no name yet. Sleeping never writes the file:
  unsaved changes are kept in folium's local database, the tab keeps its `*`, and they are back when it wakes up.
  - The changes of a sleeping tab survive a crash of the app.
  - Those of a password-protected PDF are kept in memory only, never on disk.
  - When the file was changed meanwhile, by another tab or another program, the tab wakes up with what does not
    conflict with its own changes; the rest is a conflict to resolve on save (see "The same file in several tabs").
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
| Ctrl+N / Ctrl+Shift+S | new text file / save as |
| Ctrl+H | find and replace (text) |
| Ctrl+P | set or remove the password (PDF) |
| Ctrl+W / Ctrl+Shift+W / Ctrl+Shift+T | close tab / close all / reopen closed tab |
| Ctrl+Tab | list of open tabs |
| Ctrl+/ | help |

- In a text tab, bare keys work only while not typing (see "Text files").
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
  instead, with or without Ctrl. The cursor shows which of the two a press does. A press without movement is still a
  click.
- PDF: **R** rotates all pages of the current tab by 90° clockwise. This only changes the view, never the file.
- Ctrl+C copies the selected text.

## Search
- Ctrl+F searches the current file. Enter / Shift+Enter: next / previous match, with "current / total" shown.
  Matches are highlighted until the box is closed (Esc or a click outside). Jumps to a match enter the jump history.
- Case-insensitive; diacritics must match exactly.

## Saving
- Changes to any kind of file are written **only on Ctrl+S**, for the current tab.
- **Ctrl+Shift+S** saves as, for any kind of file: the new file gets the unsaved changes too, the tab moves to it and the
  old file stays as it was. A PDF with a password keeps it in the new file; the highlights of an EPUB are kept for both
  files. A file open in another tab cannot be overwritten this way.
- Tabs with unsaved changes are marked with `*`. Closing such a tab, asleep or not, or the app, asks **Save** /
  **Discard**; Esc cancels (there is no Cancel option). All kinds of files alike, wherever the change is
  stored. A crash loses the unsaved changes of tabs that are awake.
- Writes are safe (temporary file, then replace).
- Locked or read-only file: show an error and keep the changes in memory. A later save succeeds once the cause is
  gone.
- File changed by another program while its tab is awake: ask before overwriting.

## The same file in several tabs
For PDF, EPUB and text files alike:
- Each tab has its own unsaved changes, its own `*` and its own Save / Discard. Other tabs see nothing before a save.
- When a tab saves, every other tab on the file takes over at once whatever does not conflict with its own unsaved
  changes. What conflicts stays unknown to that tab until it saves itself; then the conflicts must be resolved first.
- A conflict is:
  - a highlight whose note was changed differently, or that one side deleted and the other changed; or exactly the same
    passage highlighted by both with different notes;
  - a bookmark renamed differently, moved to different places, or deleted by one side and changed by the other (its
    children included);
  - text changed on the same or adjacent lines;
  - a PDF password set or removed differently.
  The same change on both sides is not a conflict.
- The **conflict window** is minimal: three columns, **local | result | incoming**. The result is what will be written; it
  starts as local. Only what differs is shown, never which tab it comes from. A dim line with the highlighted words or
  the bookmark's name is added only when the difference alone does not say what it is about.
  - Up/Down: the other conflicts. Left/Right: puts that side into the result.
  - **E** edits the result freely: Ctrl+Enter confirms, Esc drops what was typed. A bookmark moved to two places can only
    take a side.
  - **Enter** accepts the result and goes to the next conflict. An accepted one is ticked, stays in the list and can
    still be changed.
  - Ctrl+Left / Ctrl+Right accepts one side for all that are left.
  - Ctrl+S saves once all are accepted, otherwise it goes to the first that is not. Esc cancels the save: file and
    changes stay as they were.

## Password-protected PDF
- Opening one asks for the password. A wrong one says so and can be typed again; Esc opens nothing. Reading,
  highlighting and saving work as in any PDF, and the file keeps its password.
- The password is never written to disk. A tab waking up does not ask again; after a restart the app asks when the tab
  is first used.
- A lock icon next to the page number shows that the PDF has a password. Without one nothing is shown.
- **Ctrl+P** switches: with a password it removes it, without one it asks for a new one (Enter sets it, Esc or an
  empty box does nothing). It is a change like any other: `*`, and written on Ctrl+S.
- The password is hidden while opening a file, and readable while setting a new one.
- Other apps open the file with the same password (AES-256).

## Text files
- `txt`, `md`, `json` and `xml` have tabs, session, sleep and safe saving like PDF and EPUB. No highlights, notes or
  bookmarks.
- A file opens **not typing**: bare keys are commands, the arrows and Home/End scroll. **Enter** or a click starts
  typing, **Esc** stops it.
- `txt`: plain text.
- `md`: always formatted; the line being edited shows its markup. Headings, bold, italic, strikethrough, links, lists,
  checkboxes, quotes, code, tables, and pictures stored on this computer; pictures from the web are not loaded.
- `json`, `xml`: one view, a tree that folds. The row being edited shows its own source; editing a folded branch shows the
  source of the whole branch. The tree follows while typing.
  - Up/Down goes from row to row, also while typing. Not typing: Left/Right folds and unfolds, **D** deletes the row.
    Enter while typing adds a row below; a row left empty disappears.
  - Invalid source is shown as it is, in red, with the rest still a tree, and can be saved. A file too broken or too
    large for a tree is shown as coloured source.
- Changing one thing leaves the rest of the file exactly as it was, layout included.
- Ctrl+Z / Ctrl+Y undo and redo, also after the tab has slept. Ctrl+A selects all. Ctrl+mouse wheel changes the text
  size. Long lines wrap; no line numbers.
- **Ctrl+F** searches as in other files. **Ctrl+H** finds and replaces: Enter replaces a match and goes to the next,
  Ctrl+Enter replaces all.
- **Ctrl+N** opens a new empty tab, ready for typing. Its first save asks for name and type.
- Encoding (UTF-8, UTF-16) and line endings stay as they are. Another encoding is refused with a message.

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

## Popups
- Every popup (note, note editor, lists, bookmarks, search, help, questions, conflicts, password) can be dragged by its
  border or an empty spot, so that it does not hide the content. Pressing on text, a row or an input works as before. The
  short note preview shown on hover cannot be dragged.
- Each kind of popup opens where it was last left, also after a restart, and always wholly inside the window.

## Appearance
- With no file open: completely empty, **only Matrix digital rain**. No text, no hints.
  It stops running while the window is hidden or minimized.
- No toolbar, menu, tab bar or status line: only the content, plus, for a PDF, a small **current / total** page number
  at the bottom right (the page at the top of the view, see "Reading and navigation"), with a lock when it has a password.
  Errors appear as a short toast. UI text in English.
- Terminal-style monospace font (JetBrains Mono).
- Theme: **auto** (follows Windows, the default), **dark** or **light**, picked from a list with **T**; the choice
  is remembered. Dark: black background, green/white text. Light: white background, black text.
- Book content keeps its own colours and fonts. **I** toggles colour inversion of content, for all tabs, remembered. Text
  files have the colours of the theme and are not inverted.

## Out of scope
OCR (scanned PDFs cannot be highlighted or searched), DRM-protected EPUB, passwords for anything but PDF,
drag-and-drop to open files, the app registering itself as the default for .pdf/.epub, export, sync,
printing.
