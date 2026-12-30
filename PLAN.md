# folium: implementation plan

Requirements: `SPEC.md`. This file: architecture, slices and their state.

**Testing mode: full run** (slices 0 to 16 are done, 17 to 23 are verified and wait for the user's test).

## How to work
1. Take the first slice that is not `done`. Set it to `in progress`.
2. Implement it. Verify with a successful test run.
3. Set it to `awaiting user test`, tell the user what to try and what they should see. They may ask you to test
   instead. No slice is accepted without this test.
4. Fix from chat feedback until accepted. Record here anything that must persist; changed requirements go to `SPEC.md`.
5. On acceptance: set `done`, commit, end the turn.
6. If the same thing fails twice: record what was tried under the slice, stop and ask.
7. After the last slice: deliver the final build.

In full run: one fresh subagent per slice, verify with a successful test run (earlier tests included), set
`verified`, commit, move on. States: `todo`, `verified`, `done`, `blocked`, `fix in slice N`. A slice that fails the same
way twice is `blocked`: record what was tried, set its unfinished changes aside on a branch, go on with slices that do not
depend on it. The user tests after the last slice. The main session only coordinates: subagents read, code and test, and
report just the status, the test command with its result line, and what later slices need (recorded here under the slice).
`README.md` changes in the same slice as the behaviour. Test saving on copies.

Chat with the user in casual Vietnamese. When revising something they already read, show only the change.

## Architecture
- **Shell:** Tauri 2, portable exe. Plugins: single-instance, dialog, opener.
- **Frontend:** vanilla TypeScript + Vite, no UI framework. Vitest.
- **PDF:** native MuPDF through the `mupdf` crate (checked: 0.8.0).
  - MuPDF types are treated as `!Send`: one dedicated Rust thread owns all PDF documents and takes requests over a
    channel. Parallel rendering only if measurements require it (`init_thread_context` per worker).
  - Page bitmaps go to the WebView through a custom URI scheme. Pick the pixel format from the slice 1 measurement.
  - Continuous scroll is virtualized: render only visible pages and neighbours, at `devicePixelRatio`.
  - Text selection: transparent DOM text layer built from MuPDF character quads; highlight quads come from the
    selected character range (do not rely on `highlight_selection`, unverified).
- **EPUB:** foliate-js (MIT, unstable API) copied into `vendor/foliate-js` at a recorded commit.
  - Patch `paginator.js` to force two columns: it otherwise drops to one in portrait (`@container (orientation: portrait)`)
    and in narrow containers (`divisor` line). Record the patch.
  - CSP must block scripts from books (`script-src 'self'`); its iframe sandbox does not.
- **Storage:** SQLite in `%APPDATA%\folium`: session, per-file last position, settings (invert, theme), EPUB highlights.
  Session and settings save automatically; only document changes wait for Ctrl+S.
- **Matrix rain** (nothing open): canvas + `requestAnimationFrame`, fully stopped when off, hidden or minimized.
- **Keys:** one keymap module; letter shortcuts match `event.code` (Vietnamese IME such as Unikey must not break them).
  Disable WebView2 browser accelerator keys and built-in zoom.
- **Commands:** one command registry (`commands.ts`) used by both the keymap and the help.

Layout: `src/` (frontend: `keymap`, `commands`, `palette`, `pdf`, `epub`, `annotations`, `bookmarks`, `panel`,
`search`, `effects`),
`src-tauri/src/` (`pdf`, `epub`, `db`, `files`, `launch`, `window`), `vendor/`, `fixtures/` (small PDF/EPUB files with Vietnamese text).

## Verification for every slice
`cargo test` + `npm test` on fixtures, including save-then-reopen wherever a file is written; then the user's manual
checklist, including pressing shortcuts with Unikey on.

---

## Slice 0: setup. State: done
`cargo test`, `npm test`, `npm run build` pass; `npm run tauri dev` opens the window.
`mupdf` is pinned to a git commit (0.8.0 fails on MSVC), and `mupdf-sys` is built with `opt-level = 3` in dev.
**Build**
- Give the user these commands to run (admin), then check the versions:
  ```
  winget install Rustlang.Rustup
  winget install Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
  winget install LLVM.LLVM
  ```
  Node is already installed. If bindgen cannot find libclang, set `LIBCLANG_PATH` to LLVM's `bin`.
- `git init` with `.gitignore`; Tauri 2 + Vite + TypeScript skeleton; Vitest; add `mupdf` (check its Cargo features: drop
  Tesseract, keep what PDF rendering and fonts need) and vendor foliate-js. Update `CLAUDE.md` commands.

**Done:** app builds and opens an empty window; a cargo test reads a fixture PDF's page count through MuPDF.
**User test:** run `npm run tauri dev`; an empty window appears.

## Slice 1: read a PDF. State: done
**Build:** Ctrl+O; PDF thread; virtualized continuous scroll; text layer with selection and Ctrl+C; dark/light theme and
font; browser accelerators off; "not supported" message for password PDFs; toast.
**Measure:** page render + transfer time on a large PDF (hundreds of pages, image-heavy) and memory. Record numbers here
and choose the pixel transfer method from them.
**Measured** (release, 300 pages each a full-page 1240x1754 image, 1.2 GB; rendered at 1190x1684):
open 12 ms; render about 85 ms; raw RGBA transfer about 70 ms; canvas upload 1-30 ms; PNG encoding alone about 215 ms,
so pages are sent as raw RGBA. The first page read of a just-written file took 1.6 s (cold file). Private memory in
dev after scrolling that file: about 530 MB across all processes.
The dev profile builds `folium` with `opt-level = 3` (the pixel loop is too slow otherwise).
**Done:** tests for open, page count, render size, character quads.
**User test:** open a big PDF, scroll fast (no visible stutter or long blank pages), select and copy Vietnamese text,
switch the Windows theme.

## Slice 2: tabs, palette, navigation. State: done
**Build:** multiple tabs (same file twice allowed), Ctrl+Tab, Ctrl+W, title bar; Shift Shift palette (two Shift taps with
no other key between them); command registry; single instance; session and last-position restore, missing-file message;
Left/Right, Home/End, Ctrl+G, internal links, jump history with Alt+Left/Right; Ctrl+wheel zoom; I invert; Matrix rain
when no file is open.
**Done:** tests for history, session round-trip, palette filtering, Shift Shift detection.
**Notes:**
- The palette lists only commands that exist; each later slice registers its own in `main.ts` (save, search, bookmarks,
  highlights, snow).
- A minimized WebView2 does not report `document.hidden`, so animations (rain, later snow) must follow
  `isMinimized()` on window resize.
- Debug builds read `FOLIUM_DATA_DIR` instead of `%APPDATA%\folium`, so automated runs leave the real session alone.
- When driving the app from outside, take the window handle before minimizing it (afterwards `MainWindowHandle`
  points at a hidden helper window) and close with WM_CLOSE to that handle, not `taskkill`.
**User test:** open 3 files (one twice), switch via Ctrl+Tab and palette, jump around and go back, restart the app and
check everything returns; close all and see only the rain.

## Slice 2b: feedback on slice 2. State: done
**Build:**
- Ctrl+Tab switcher in most-recently-used order (reuse the palette box; commit on Control keyup); the palette stops
  listing open files.
- Numbered names for tabs with equal file names, in the switcher and the title.
- Ctrl+O with multiple selection. Ctrl+Shift+Tab (stack of closed tabs with their place). Ctrl+Q (close the window, so
  the close handler still saves). New commands in the palette: reopen closed tab, rotate left/right, theme, quit.
- Fix: horizontal position is lost on restart and tab switch (`Place` has no horizontal part).
- Fix: the missing-file message repeats a file that was open in several tabs.
- Shift+Left/Right horizontal scroll.
- Rotation, part of `Place`: page sizes, rendering, text layer and link rectangles must all turn together.
- `Place` gains fields: add the columns to an existing `folium.db` (the user already has one) without losing it.
- External links: Ctrl+click, opened from Rust, scheme allow-list `http`, `https`.
- Theme auto/dark/light, stored in settings, applied to page chrome and the Windows title bar (check that
  `setTheme` also changes `prefers-color-scheme` in WebView2).

**Done:** tests for tab names, recently-used order, closed-tab stack, horizontal and rotated place round-trip, database upgrade, rotated
text quads, link scheme filter, deduplicated missing list.
**Notes:**
- Rotation turns the page element with CSS (upright bitmap, text layer and all); only layout and link hit-testing
  know about it.
- The recently-used order is not saved: after a restart it is the active tab, then tab order.
- Ctrl+Esc belongs to Windows (Start menu), so Esc while Ctrl is held cancels the switcher by taking the focus away.

**User test:** switch with Ctrl+Tab; open several files at once, one twice; close and reopen; zoom, pan, rotate,
restart and check the view returns; Ctrl+click an external link; cycle the theme; Ctrl+Q.

## Slice 2c: feedback on slice 2b. State: done
**Build:**
- Reopen closed tab moves from Ctrl+Shift+Tab to Ctrl+Shift+T (also with no file open).
- Close all: Ctrl+K then W (with or without Ctrl on the W; Ctrl+W right after Ctrl+K must not close just one tab),
  plus a `close all` palette command. Every closed tab goes on the reopen stack with its place.
- Hovering an external link shows its full URL (long ones wrap, never cut off).
- `theme` opens a second list (auto, dark, light; current one selected) instead of cycling.

**Done:** tests for the Ctrl+K chord and for reopening after close all.
**User test:** close all with Ctrl+K W, reopen with Ctrl+Shift+T from the rain; hover an external link; pick each
theme from the list.

## Slice 3: EPUB. State: done
**Build:** load EPUB into foliate-js, forced two pages, book CSS, CSP; reuse navigation, history, zoom (text size), invert,
session (position as CFI), internal links, external links (Ctrl+click, URL on hover), tab switcher, theme, palette; message for DRM
books. Shift+arrows and rotation are PDF only.
**Done:** tests for CFI position round-trip; a fixture with a `<script>` proves it does not run (check in the real app).
**Notes:**
- `view.js` is not used: `src/epub/view.ts` drives `epub.js` and the paginator itself, so `pdfjs` was removed
  (`vendor/README.md`).
- The CSP is a `<meta>` in `index.html` (Tauri adds none to the dev server); book frames inherit it.
- Events inside a book page do not reach the window, so the view repeats them on its own element. Anything that moves
  the keyboard to a box must focus it.
- Zoom scales the root font size; `px`/`pt` text sizes in the book's CSS are rewritten to follow.
- Fixed-layout (pre-paginated) books go through the same paginator and are not handled specially.
- Sample book with a script, links and `px` sizes: `fixtures/sample.epub`.
**User test:** open a styled EPUB, resize narrow and wide (always two pages), turn pages, zoom, restart.

## Slice 4: PDF highlights, notes, saving. State: done
**Build:** A, N, U, D, click select, hover preview, Ctrl+click full note, note editor; Ctrl+S, dirty `*`,
Save/Discard/Cancel on close and exit; safe write; locked / read-only / externally-changed handling.
Highlights and text selection must stay correct on rotated pages. Ctrl+Q asks Save/Discard/Cancel like closing does.
**Notes:** first prove the save path. Load documents so that no file handle blocks replacing the file; use incremental
save when `can_be_saved_incrementally()`, else full save; confirm the incremental flag works with the chosen save call.
Existing annotations from other apps behave like our own.
- A PDF is read into memory and MuPDF opens those bytes (no file handle, so it can be replaced; RAM grows by the
  file size).
- Tabs on one path share one document in Rust (`refs`); unsaved changes live there.
- Save writes `<file>.folium-tmp`, reloads the document from it, then renames it over the file. A refused rename keeps
  the changes in memory.
- A highlight over several pages is one annotation per page; the note goes on the first.

**Done:** save-reopen tests for create, edit, delete; original bytes untouched until Ctrl+S.
**User test:** highlight and annotate, save, open the file in Edge or Acrobat and see them; discard path; save while the
file is locked.

## Slice 4b: feedback on slice 4. State: done
**Build:**
- Highlight shortcut: H instead of A.
- Highlights stay green when content is inverted (today they turn pink); inverted content shows terminal-style green.
- The unsaved-changes box offers only Save and Discard; Esc cancels. The overwrite question for an externally changed
  file is unchanged.
**Notes:**
- Inverted highlights: the `.outline` boxes take a green hue through `mix-blend-mode: color`; the bitmap is unchanged.
**User test:** invert with highlights; close with changes (Save, Discard, Esc).

## Slice 5: EPUB highlights and the Ctrl+L list. State: done
**Build:** same interactions on EPUB with CFI ranges stored in SQLite on Ctrl+S; match a file by content hash first, then
path, and update both after writes. Ctrl+L list for PDF and EPUB (rows: page or chapter, quoted text, note), starting
cursor as in SPEC.
**Done:** tests for DB round-trip, renamed/moved file, starting-cursor rules.
**Notes:**
- Highlights are drawn with foliate's `Overlayer`, from the rectangles of the text nodes only (a whole range also
  reports the boxes of the elements inside it, which would be painted twice).
- The content hash is FNV-1a, stable across builds. Tabs on one path share the highlights in the frontend.
- The list's chapter is looked up in the table of contents each time, so it follows edited entries.

**User test:** annotate an EPUB, save, rename the file, reopen; walk the list with arrows and Enter.

## Slice 5b: feedback on slice 5. State: done
**Build:**
- Ctrl+L list: a click on a row jumps, like Enter.
- Starting cursor, PDF and EPUB: the selected highlight, otherwise the one nearest to what is on screen, before or
  after. Nearness must be a distance in the document, not only a before/on/after side.
- Fix: in EPUB the cursor always started on the first row.
- Fix: in PDF only an earlier highlight was taken as the nearest.

**Done:** tests for the nearest rule (before, after, on screen) for both formats.
**Notes:**
- Distance is content pixels in a PDF, characters of the section texts in an EPUB.
- A highlight clicked earlier stays selected while off screen, and the cursor then starts on it.
**User test:** open the list between two highlights, closer to one then to the other, in a PDF and an EPUB; click a row.

## Slice 6: bookmarks. State: done
**Build:** Ctrl+B panel, Ctrl+D, F2, Delete, jump, drag and drop (reorder and nest). A new entry goes right after the
section being read, at the same level. Written on Ctrl+S.
**PDF:** edit the outline objects directly, so destinations survive a round-trip.
**EPUB:** rewrite `nav.xhtml` and/or `toc.ncx` (create one if the book has none), copy other zip entries unchanged,
keep `mimetype` first and uncompressed. A bookmark in the middle of a chapter needs a target: add an invisible `id`
attribute to the element at the top of the page.
**Done:** save-reopen tests for add, rename, delete, move on both formats.
**Notes:**
- PDF outline objects are edited directly (`pdf/outline.rs`): entries keep their destination and style.
- EPUB: the frontend builds the new navigation files (`epub/toc.ts`), Rust copies the zip around them (`epub.rs`).
  Rewritten entries are kept in memory (`Shared.written`) so other tabs do not save over them with old ones.
- Drag and drop is done with mouse events: the webview's HTML drag and drop is taken by Tauri.
- A new bookmark is named `Page N` (PDF) or by the words of the element (EPUB); Ctrl+D with the panel closed only
  shows a toast. The section being read is the entry that starts nearest before, whatever the order of the tree.
**User test:** reorganize a table of contents, save, check it in another reader.

## Slice 7: search. State: done
**Build:** Ctrl+F for PDF (MuPDF text) and EPUB (own walk over spine sections; foliate's search is very slow), match
highlighting, Enter / Shift+Enter, jumps enter the history. Compare NFC-normalized lowercase text.
**Done:** tests with Vietnamese upper/lower case and diacritics.
**Notes:**
- The PDF is matched in Rust (`pdf/find.rs`), one page per job; the EPUB in `search.ts`. Both fold the same way.
- The search box closes (and the highlighting goes) on Esc or a click outside, like the other boxes.
**User test:** search a long PDF and EPUB; the UI stays responsive.

## Slice 7b: feedback on slices 5b to 7. State: done
**Build:**
- Closing one of two tabs on a file with unsaved changes asks Save/Discard too (it was the only close that did not);
  Discard closes that tab and reloads the others from disk.
- PDF: "current / total" page number at the bottom right.

**Notes:**
- Reported as "closing a changed EPUB does not ask". Ctrl+W, Ctrl+K W, Ctrl+Q and the window's close button did ask
  in the real app; only the two-tab case did not. If it is seen again, ask how the file was closed.

**User test:** open a changed EPUB twice, close one tab (Save, Discard, Esc); scroll a PDF and watch the number.

## Slice 8: snow. State: done
**Build:** everything in SPEC "Snow effect". The canvas lets pointer events through; consume a mouse press only when it
starts on a pile.
**Done:** tests for pile accumulation / removal logic; CPU is idle when off or minimized.
**Notes:**
- `effects/pile.ts` is the tested logic, `effects/snow.ts` the canvas and pointer. Its mouse listeners are registered
  before all others (capture), so a press on a pile and its click reach nothing else.
- Pointer moves and clicks inside an EPUB page are forwarded to the app, in window coordinates.
**User test:** toggle it, let it pile up, blow, sweep, roll and throw; select text while it snows.

## Slice 9: release. State: done
**Build:** release profile tuned for size and speed (LTO, strip), portable exe, app icon. Measure cold start, idle and
loaded memory, exe size; record here and fix obvious outliers.
**Done:** all tests pass; release exe runs from a plain folder.
**Measured** (release build; CPU as % of one core, private memory of all 7 processes; warm disk, not after a reboot):
- Exe 14.2 MiB, no VC++ runtime DLL needed.
- Start to first content: empty 0.86 s first run, 0.41 s after; small PDF 0.41 s; 218 MB PDF 0.6 s; EPUB 0.88 s.
- Memory: empty 173 MB, small PDF 208 MB, EPUB 168 MB, 218 MB PDF 451 MB (the file is held in RAM), 698 MB after
  scrolling all of it (probably MuPDF's cache, default limit 256 MB; not verified).
- Idle CPU: PDF about 1%, EPUB 0.6%, rain (no file open) about 9%.
**Notes:**
- The release profile was already tuned (LTO, one codegen unit, strip, panic abort); nothing changed.
- Icon source: `src-tauri/icons/icon.svg`, regenerate with `npm run tauri icon -- src-tauri/icons/icon.svg` (then delete
  the android, ios and `64x64.png` output).
- The built exe is copied to `release/folium.exe` (not committed).
**User test:** daily-use pass over every SPEC section with the release exe.

## Slice 10: feedback on slice 8, calm snow. State: done
Depends on: 8.
**Build:** SPEC "Weather effects", the Snow, Wind and "arrive gradually" points. Remove piling, sweeping, snowballs and
all mouse press/click interception (delete `effects/pile.ts` and its test, and forwarding that only served them). Keep
the pointer-move forwarding from EPUB pages. Flakes are pre-rendered snowflake sprites, readable on white pages and the
black background. Tested logic (spawn, fall, local gust and its decay) lives apart from the canvas. The flake button
and `snow` command stay until slice 11.
**Done:** tests show a gust changes only particles near the pointer path and decays, and that switching on does not
fill the screen at once; `npm test`, `npm run build`, `cargo test` pass; seen working in the real app.
**User test:** turn snow on, watch it start, sweep the mouse through it, select and click under it.
**Notes:**
- `effects/drift.ts` is the tested motion (arrival, fall, breeze), `effects/snowflake.ts` draws the sprites once per
  screen scale, `effects/snow.ts` is the canvas. Rain can reuse `Drift` with its own speed, breeze and drawing.
- Feel is set by the constants at the top of `drift.ts` (breeze reach and strength, amount of snow) and the fall speed
  in `step`.
- Single instance goes by the app identifier: with the user's folium open, `npm run tauri dev -- --config <json with
  another identifier>` runs a separate instance.

## Slice 11: rain and the effect command. State: done
Depends on: 10.
**Build:** the rest of SPEC "Weather effects": rain (same engine as snow), the `effect` command and its box with the
slide switch, removal of the flake button and `snow` command. Store on/off and the chosen effect in settings (the old
`snow` setting is ignored, so the effect starts off). Name the new code so it is not confused with the Matrix rain in
`effects/rain.ts`. Update `README.md`.
**Done:** session round-trip test with both settings; tests for the box (options only while on, keys, click); all tests
and build pass; seen working in the real app in a PDF and an EPUB, both themes.
**User test:** Shift Shift, `effect`, slide on, switch snow/rain, sweep the mouse, restart the app, slide off.
**Notes:**
- The falling effect is called "weather" in the code (`effects/weather.ts`); `effects/rain.ts` stays the Matrix rain.
  Raindrops are drawn by `effects/raindrop.ts`, their motion is `RAINFALL` in `drift.ts`.
- Session fields and settings: `weather` (on) and `raindrops` (rain rather than snow).
- The box is `openSwitch` in `palette.ts`. The cursor starts on the switch; `effect` is listed with no file open too.

## Slice 12: open files from Windows. State: done
Depends on: 11.
**Build:** SPEC "Open files and session", the files given by Windows. Both paths: the process's own arguments at first
launch (held in Rust until the frontend has restored the session) and the arguments the single-instance plugin passes
from a later launch (with relative paths resolved against that launch's working directory), which also shows,
unminimizes and focuses the window. Only `.pdf` and `.epub` files that exist; paths with spaces and Vietnamese letters
must work. Finish with the release build copied to `release/folium.exe`, and report where Windows' .pdf/.epub
association points.
**Done:** tests for picking and resolving the file arguments; all tests pass; seen working in the real app both ways.
**User test:** with folium closed, double-click a PDF; with it open and minimized, double-click an EPUB; restart and
check both tabs.
**Notes:**
- `launch.rs` picks and resolves the file arguments and queues them; the frontend takes the queue (`launched_files`)
  after restoring the session and on each `launched` event, one batch at a time.
- Files arriving while a question or the note editor is open wait until it closes; other boxes are closed.

## Slice 13: remember the window. State: done
Depends on: 12.
**Build:** SPEC "Open files and session", the window point. Store it with the rest of the data (debug runs must honour
`FOLIUM_DATA_DIR`, so automated runs leave the real one alone). Closing while maximized or minimized must not lose the
normal size; no visible jump from the default size at startup. Finish with the release build copied to
`release/folium.exe`.
**Done:** tests for the stored state and the off-screen case; all tests pass; seen working in the real app (maximize,
close, reopen; restore down gives the earlier size).
**User test:** maximize, close, reopen; restore down; resize and move, close, reopen.
**Notes:**
- `window.rs`: the outer rectangle and the maximized state are kept in `settings` (`window_*`), saved on every close
  request and applied while the window is still hidden. Win32 is read directly: size events also arrive mid-maximize,
  and the window placement alone has a snapped window's size from before snapping.
- Out of reach means no grabbable part of the title bar is on a work area; the window is then centred on the primary
  screen.

## Slice 14: feedback on slices 10 and 11, finer snow and a real shower. State: done
Depends on: 11.
**Build:** SPEC "Weather effects", the Snow and Rain points.
- Snow (`effects/snowflake.ts`): flakes were too big (14 to 32 px) and heavy. Make them about 6 to 14 px, hairline
  strokes, no thick rim, still readable on white and on black; clearer when near, fainter when far. A slow tumble (the
  sprite narrowed and widened along one axis as it turns) makes them look thin. Smaller flakes allow more of them.
- Rain (`effects/raindrop.ts`, `RAINFALL`): long thin streaks (about 20 to 40 px), about 900 to 1400 px/s, a slight
  slant shared by all, roughly 300 to 500 on screen in a normal window. Even: a constant rate (no swell, no random
  gaps, those are for snow) and x spread evenly without a visible pattern (e.g. golden-ratio steps with jitter).
  Several drops arrive per frame: spread their start heights over the distance fallen in a frame, or they form rows.
- The breeze still only bends what is near the pointer. The page under the effect stays readable.

**Done:** tests: rain covers every part of the width within a second and its number on screen stays steady; snow still
arrives gradually; all tests and the build pass; screenshots of both on a white page and on the inverted black one were
looked at, zoomed in, and look right.
**User test:** snow, then rain, on a light and an inverted page.
**Notes:**
- Flakes are no longer pre-rendered sprites: each is a hairline path stroked every frame, which stays sharp while it
  turns and tumbles. Flakes under 9 px are bare six-armed stars, as branches blur them into dots.
- What tells rain from snow in motion is in `Fall` (`drift.ts`): `steady` (constant rate, even spread) and `slant`.
  `widthPerSecond` sets the density.
- All raindrops share one gradient: creating one per drop cost several times the main-thread time.

## Slice 15: command search feedback. State: done
Depends on: 14.
**Build:** SPEC "Command search" and the first point of "Weather effects".
- `openPalette`: no list while the box is empty.
- Every entry of `commands` in `main.ts` gets a title. The Ctrl+Tab switcher needs Ctrl held, so `switch tab` run from the
  palette opens a plain list instead, starting on the previously used tab.
- Taking the focus to the search input drops the selection of the main document: keep its range and put it back when the
  box closes, before the command runs. (A book page of an EPUB keeps its own.)
- `effect` uses the same list as `theme` (`openChoice`); delete `openSwitch`, its CSS and tests. The stored settings
  (`weather`, `raindrops`) stay as they are.
- Left in the `theme`, `effect` and `switch tab` lists reopens the search with the text it had. Questions
  (Save / Discard) do not react to Left.
- `restart`: goes through the normal window close, so saving, the questions and the window frame are shared with quit. Once
  that is settled the frontend tells Rust to relaunch; a cancelled close must forget it. On `RunEvent::Exit` call
  `tauri_plugin_single_instance::destroy`, then start `current_exe` **without arguments**. Not `app.restart()`: it repeats
  the arguments, which would open the files of the first launch again.

**Done:** tests for the empty palette, back with the typed text, and that every command has a title; all tests and the
build pass; seen in the real app: highlight a selection from the palette in a PDF and an EPUB, restart (also started
with a file argument, also cancelled and then quit).
**User test:** Shift Shift, type, theme / effect and Left; restart.
**Notes:**
- `tauri dev` ends with the app, so test restart on `npm run tauri build -- --debug --no-bundle`: it still honours
  `FOLIUM_DATA_DIR`, embeds the frontend and has no `window.openPath` (pass files as arguments).
- `title` is required in `Command`, so the compiler (`npm run build`), not a test, checks that every command has one.
  `pick` is what the search runs when `run` needs its keys held (`switch tab`).
- After a restart the window sometimes opens behind another app (2 of 7 automated runs). Relaunching while the old window
  is still there, also with `AllowSetForegroundWindow`, was no clear improvement.

## Slice 16: grab the page, plain Ctrl+G. State: done
Depends on: 15.
**Build:** SPEC "Reading and navigation", the grab and Ctrl+G points.
- Remove `pan` and the Shift+Left/Right commands.
- Drag in `PdfView`: a press on a text line (between its first and last character, spaces included, on turned pages
  too) selects as before; anywhere else, or with Ctrl, it grabs. Not on the scrollbars. After about 4 px it counts as
  a drag and the click that follows does nothing (no link, no highlight selection, no note). A grab clears the text
  selection and gives the page the focus. Drag from the start point, not step by step, so rounding does not add up;
  end it on mouse up, lost button, lost window focus or the wheel. Releasing outside the window works.
- Cursors: grab, grabbing, text, pointer on links.
- Ctrl+G box: remove "current / total". The counter at the bottom right stays.
- Bring `README.md` in line. Finish with the release build copied to `release/folium.exe`. If the user has that exe
  open, do not stop it: rename it to `folium.old.exe` first (Windows allows that while it runs).

**Done:** test for what counts as text (also between words and on a rotated line); all tests and the build pass; seen
in the real app over CDP: drag in all four directions when zoomed, on a rotated page, Ctrl+drag over text, plain
selection, click on a link and on a highlight.
**Notes:**
- `onText` (`pdf/text.ts`) decides what a press does, from the page model and not the DOM, so margins, the space
  between lines and scanned pages always grab.
- A grab prevents the default of its `mousedown`: `main.ts` relies on that to leave the text layer alone.
- The wheel ending a grab also cancels its click, since the page moved under the pointer.
**User test:** zoom in, drag the page around, select text, Ctrl+drag over text, Ctrl+G.

---

# Feedback round after slice 16
Slices 17 to 23 run in this order, one at a time: nearly all of them change `src/main.ts`. Each is one task for one
subagent. Notes of older slices about the palette, the weather, Ctrl+G and old keys describe history, not the target.

## Slice 17: baseline, remove the weather, readable selection. State: verified
Depends on: nothing. Files: `src/effects/`, `src/main.ts`, `src/styles.css`, `src-tauri/src/db.rs`, `src-tauri/src/lib.rs`.
**Build:**
- First measure the current release-profile build and record it here: time to the first drawn page (app start with a
  restored PDF, opening a large PDF, opening an EPUB), time of a tab switch, and private memory of all processes with
  several tabs. Describe the files and the method so that slices 22 and 23 can repeat it. For a large PDF generate one in a
  temporary folder; do not commit it.
- Delete the weather: `weather`, `drift`, `raindrop`, `snowflake`, their tests, CSS, session fields and the `effect`
  command. Keep `effects/rain.ts` (Matrix). Old settings rows in an existing `folium.db` are ignored.
- Delete `restart` with `Relaunch` and `relaunch` in Rust.
- `::selection { color: transparent }` applies to the whole app and hides selected text in notes and inputs: limit it
  to `.text`.

**Done:** all tests and the build pass; an old database with weather settings still loads (test); seen in the real app:
selected text readable in the note editor, a shown note and the search input, and PDF text selection unchanged.
**Notes:**
- **Baseline** (commit a97f9cd, before any change; i7-1370P, 32 GB, files already in the Windows cache; medians, range in
  brackets):

  | What | Median |
  |---|---|
  | App start to the first page (5 tabs restored, `large.pdf` active on page 251) | 1460 ms (1223-1585, 14 runs) |
  | Open `large.pdf` | 381 ms (365-428, 7 runs) |
  | Open `book.epub` | 606 ms (574-767, 7 runs) |
  | Switch to a loaded PDF, from a PDF | 128 ms to `medium-1`, 141 ms to `large` (112-163, 7 runs each) |
  | Switch to a loaded PDF from the EPUB / to the EPUB | 130 ms (129-131) / 64 ms (52-66), 7 runs each |
  | First switch to a tab not loaded yet (one run only) | `medium-1.pdf` 130 ms, `book.epub` 586 ms |
  | Private memory, only `large.pdf` loaded | 660 MB (655-663, 5 runs) |
  | Private memory, all five tabs loaded | 938 MB (888-1034, 5 runs) |

  Of a 923 MB run: `folium.exe` 609, GPU process 134, WebView2 main 82, renderer 71, the rest 27.
- **Files**, generated with a fixed random seed: `large.pdf` (500 A4 pages, 359 MB) and `medium-1..3.pdf` (100 pages,
  72 MB each), every page 33 lines of text and a 640x400 RGB Flate image with 5 bits of noise; `book.epub` (60 chapters
  of 80 paragraphs of 90 words, one such image as BMP each, 44 MB).
- **Method:** release build with `CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS=true` (it then honours `FOLIUM_DATA_DIR`) and
  its own identifier; a new data folder per launch, copied from one with the session above and a 1400x1000 window. A
  script on CDP (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`: the debugging port and
  `--disable-backgrounding-occluded-windows`) injects a watcher as soon as the page target exists. The end is the first
  paint (a message posted from `requestAnimationFrame`) after: for a PDF, the `.page` at the middle, a third down the
  window, is a new element whose canvas has a size; for an EPUB, the paginator's `relocate` event (captured on the
  window). The start is: the process launch; the answer to Ctrl+O, given by a patched `window.fetch` for
  `plugin:dialog|open` instead of the Windows dialog; the keyup of Ctrl after Ctrl+Tab. The first run of each series is
  dropped, with 1.2 to 1.5 s of rest between actions. Memory is the sum of `PrivatePageCount` (WMI) over the process and
  all its descendants, 10 s after the last action.
- A slice that keeps the old view on screen during a switch must keep the watcher's rule of a *new* page element.
- Selected text outside `.text` now has the browser's own colours. Left in `theme` and `switch tab` still goes back
  to the search, until slice 18.

**User test:** select text while writing a note.

## Slice 18: new keys, plain-text help, no palette. State: verified
Depends on: 17. Files: `src/keymap.ts`, `src/commands.ts`, `src/palette.ts`, `src/panel.ts`, `src/shift.ts`, `src/main.ts`.
**Build:** SPEC "Keys and help".
- Delete Shift Shift (`shift.ts`), `openPalette`, `Chord`, `pick`, `chooseTab`, Left-goes-back in lists, rotate left and
  their tests. `theme` keeps its list, opened with T.
- Panel keys: E, D, B replace F2, Delete, Ctrl+D. The rename input must keep receiving these letters.
- Help: built from the command registry plus a fixed list of mouse actions; filter with `matches`. It lists every
  command, whatever is open. Ctrl+/ also works from inside an EPUB page and toggles.
- Letters match `event.code`, as before, for Unikey.

**Done:** a test that every command has a key, that no two share one, that none is F1 to F12, and that help lists them
all; all tests and the build pass; every key pressed once in the real app in a PDF and an EPUB.
**Notes:**
- A command is an entry in `COMMANDS` (`commands.ts`: title, key, `file`, `pdf`) and a function under the same title in
  `actions` (`main.ts`). The compiler refuses one without the other. `helpLines` builds the help from `COMMANDS`, so
  removing Ctrl+G means removing "go to page" in both places.
- `palette.ts` kept its name; it holds all the boxes. `openChoice` lost its `back` argument.
- E and D also work in the bookmark panel, which handles them itself (`panel.ts`). `openList` still swallows every key
  but the arrows, Enter and Esc: D there is slice 20.
- The help puts a PDF text selection back when it closes, so H still works after looking the key up.
- Checked with key events carrying `đ` as the character, not with Unikey itself.
- To drive the app: mouse input is in CSS pixels, screenshots were 1.25 times larger.

**User test:** Ctrl+/ and type; go through the new keys with Unikey on.

## Slice 19: type the page number. State: verified
Depends on: 18. Files: `src/pdf/view.ts`, `src/palette.ts`, `src/main.ts`, `src/styles.css`.
**Build:** SPEC "Reading and navigation", the counter point. Remove Ctrl+G and `openPageBox`. The counter has
`pointer-events: none` today: only X takes the mouse. Keys typed there must not reach the keymap; scrolling must not
overwrite a number being typed.
**Done:** test for parsing and clamping; all tests and the build pass; seen in the real app: jump, Esc, click outside,
too large, empty, then Alt+Left goes back.
**Notes:**
- The current number is an `<input>` inside `.counter` (`PdfView.number`), so read its `value`: `.counter`'s text is only
  `/ Y`. While `typing`, `showNumber` leaves it alone.
- Losing the focus is what cancels, whatever takes it (Esc, a press elsewhere, a box, another window): a tab switch that
  keeps the old view on screen gets this for free as long as the new view takes the focus.
- Empty or 0 and Enter: closes without a jump. The wheel over the number scrolls the page.
- The help does not mention the click: SPEC lists its mouse actions and this is not one of them.

**User test:** click the number, type, Enter.

## Slice 20: the highlight list. State: verified
Depends on: 18. Files: `src/palette.ts`, `src/annotations.ts`, both `view.ts`, `src-tauri/src/pdf.rs`, `src/styles.css`.
**Build:** SPEC "Highlights and notes", the Ctrl+L points.
- `Pdf::list` extracts the text of every page with highlights at once: list the highlights first and fetch the text only
  for rows about to be seen. Create DOM rows only around the visible ones.
- Delete the nearest-highlight rule (`gap`, `startCursor`, the distances) and the page and chapter labels.
- D removes the row, keeps the cursor in place, and closes the panel after the last one.

**Done:** tests for list order, lazily fetched text and delete then save and reopen; all tests and the build pass; seen in
the real app with several hundred highlights in a PDF, and in an EPUB.
**Notes:**
- `Viewer.highlights()` returns `Row[]` in reading order: `text()` is looked up when the row is drawn, `go()` jumps,
  `remove()` deletes. `openList` draws at most 15 rows of a fixed 46 px (`ROW`), so a row without a note is as high as
  one with; with fewer than five highlights the panel is lower.
- PDF: `highlight_list` gives places and notes, `highlight_texts` the texts of one page, kept while the list is open.
  Highlights on one line are now sorted from left to right too.
- A held D deletes only one row. Up on the first row goes to the last, as in the other lists.
- Measured with 600 highlights on 300 of the 500 pages of `large.pdf`: about 15 ms from the key to the list, with the
  texts of 8 pages fetched.

**User test:** Ctrl+L, walk down past row 5, delete one, save, reopen.

## Slice 21: ask when the file is already open. State: verified
Depends on: 18. Files: `src/main.ts`, `src/tabs.ts`.
**Build:** SPEC "Open files and session", the already-open point. Use `ask` and `Tabs.byRecency`; compare paths without
case (`samePath`). Questions come one after another and files from Windows wait their turn.
**Done:** tests for choosing the tab; all tests and the build pass; seen in the real app through the dialog path and
through a second launch: open tab, new tab, Esc, a mix of open and new files.
**Notes:**
- Ctrl+O and Windows share one queue (`inTurn` in `main.ts`): a batch starts only when the one before is over and no
  question or note editor is up. Inside a batch every file is loaded, or asked about, before the first tab is shown.
- `ask` now waits for the question or note editor on screen instead of replacing it, for every question (also those for
  closing the window). A question takes the focus back when a view gets on screen behind it.
- `openTab` and `samePath` (on two paths) are in `tabs.ts`. A new tab on an open file starts at that tab's place.
- The same file twice in one batch asks at the second one. Esc skips only the file asked about.
**User test:** open the same file twice, also by double-click.

## Slice 22: no flash, sleeping tabs. State: verified
Depends on: 21. Files: `src/main.ts`, `src/tabs.ts`, `src/viewer.ts`, both `view.ts`.
**Build:** SPEC "Open files and session", the switching and sleep points.
- Cause of the flash: `show()` unmounts the old view, which drops its bitmaps, before the new one has drawn. A view
  reports when its first visible page is drawn; only then is the old one removed. The new one lays out at full size while
  hidden. With quick successive switches only the last tab appears; a file that fails to open leaves the old tab there.
- Sleep reuses `discard`; the jump history stays with the tab. A tab waking up goes through the same switch.
- Tabs on one path share a document: save before sleeping only when no other awake tab holds it.
- The automatic save never forces: `changed`, locked and read-only keep the tab awake, with one toast until the next
  successful save. An edit or manual save during it must not be lost.
- Dev builds can shorten the 5 minutes for tests.

**Done:** tests for which tabs sleep and when; all tests and the build pass; frames captured while switching PDF to PDF, PDF
to EPUB and back show no blank one; dirty tab saved then asleep; locked file: awake, changes kept, later saved; memory
before and after sleep recorded here.
**Notes:**
- `shown` (`main.ts`) is the view of the active tab from when it is mounted, `leaving` the one still on screen over it
  until `mount()` resolves: for a PDF when every visible page is drawn (not only the first, the rest would show white),
  for an EPUB when the page is laid out and its fonts are loaded. `leaving` is `inert`, so keys and commands go to the
  active tab, as before. Its place is kept in `leave()`; `placeOf` asks a view only while it is `shown`.
- `Viewer.layer` is what goes on screen (`.view` around `.scroll` and `.counter` for a PDF, `.epub` itself for a book).
- Closing the tab on screen still removes it at once, before its neighbour is drawn: SPEC speaks of switching only.
- `load(tab)` fills `tab.view`; a tab without `view` and `loading` is asleep. `discard` is the only way to free one: it
  also handles a file still being loaded and keeps the jump history on the tab. A tab put in `tabs` without loading it
  (slice 23) starts asleep with nothing else to do.
- `sleepTabs` runs every 10 s, so sleep comes 5:00 to 5:10 after leaving. It waits while a question or the note editor is
  up and while the app or all tabs are being closed. After a refused save it tries again 5 minutes later.
- Highlights alone of an EPUB go to the database, so a locked or changed book does not keep that tab awake.
- A change sets `dirty` before it is sent to Rust, and one made during a save stays unsaved (`edits`). Saves of one book
  run one after the other. In Rust, a file written between the check and the replacement is not overwritten either.
- Dev builds: `window.sleepAfter(ms)`.
- Memory (slice 17 files and method, five tabs loaded, one with a new highlight, the real 5 minutes): 995 MB with all awake,
  394 MB with only `medium-1.pdf` awake (`folium.exe` 604 to 96, renderer 107 to 62, GPU process unchanged at 172).
- Times against slice 21, same machine and hour, 7 runs, median (the watcher also waits for the old view to be gone,
  `[inert]`): medium-1 to large 145 to 164 ms, back 145 to 143; EPUB to PDF 170 to 142, back 69 to 94; opening `large.pdf`
  396 to 398, `book.epub` 583 to 599. The EPUB pays for waiting until the page is complete.
- A flash check that works: compare every CDP screencast frame of a switch with the first and the last one.

**User test:** Ctrl+Tab back and forth; leave a tab with a new highlight for over 5 minutes, return to it.

## Slice 23: faster opening, less memory, final build. State: verified
Depends on: 17 to 22. Files: `src/pdf/view.ts`, `src/epub/view.ts`, `src/main.ts`, `src-tauri/src/pdf.rs`, `src-tauri/src/lib.rs`.
**Build:** each point is measured with the method of slice 17 and dropped if it does not help.
- `add()` queues text, links and marks of up to five pages on the single PDF thread before the first bitmap: render the
  visible page first.
- `open_pdf` loads every page for its size and hashes the whole file before answering.
- An EPUB is read twice from disk (`read_file`, `book_highlights`) and hashed.
- `openPaths` loads every file before showing the first: show the first at once, the others start asleep. A broken file
  still ends in a toast and no tab.
- App start: what runs before the first page, and the window's background colour until then.
- `texts` and `links` keep every page ever seen: drop far ones, except where a selection needs them.
- Remove dead code, unused dependencies and unused CSS. A command found useless is proposed to the user, not removed.
- Check that the docs match the app. Release build copied to `release/folium.exe` (if it is open, rename the old one to
  `folium.old.exe` first).

**Done:** all tests and the build pass; numbers before and after recorded here, none worse; seen in the real app: fast
scrolling, selection across pages, search, saving in both formats.
**Notes:**
- PDF: `mount` renders the visible pages at once; `loadDetails` asks for text, links and marks once they are drawn.
  `texts` and `links` hold only the pages in `views`; pages a selection touches stay in `views`.
- `Pdf` keeps its page sizes (`pages`; 500 pages take 4 ms, so they are still all read) and compares a changed file with
  its bytes instead of hashing it.
- EPUB: read from disk once. Rust holds the book (`open_book`, `book_entry`, `close_book`; `book_highlights` takes its id) and
  unzips an entry when asked. The section on screen stays loaded while its tab is off screen.
- `openPaths` puts tabs in without loading them; a file that fails when its tab is first used gives a toast and the tab goes.
  So a broken file behind the first one keeps a tab until then.
- Start: `load_ahead` loads the session's active PDF while the window is made. Its text is read too, as the first lookup of
  a font not in the file takes 0.5 to 1.5 s once per run. The window is made with the stored theme and painted in its
  background: before, a dark folium started white for about 40 ms on a light Windows.
- Removed: `serde_json` and every foliate-js file but the four in use. No unused CSS or command was found. The paginator patch
  is in `vendor/README.md`.
- Minimized window: frames keep running (62 a second); opening, switching, waking and automatic sleep all work.
- A middle tab of quick switches shows only if it was drawn before the next one was asked for (50 runs, 0 to 180 ms apart).
- Measured with the slice 17 files; the three builds took turns under one rule (the new content is complete and alone on
  screen). Medians:

| | slice 17 baseline | slice 22 | slice 23 |
|---|---|---|---|
| start (14 runs) | 1466 ms | 1413 ms | 1238 ms |
| open `large.pdf` (12) | 336 ms | 355 ms | 234 ms |
| open `book.epub` (12) | 568 ms | 586 ms | 149 ms |
| medium-1 to large (12) | 119 ms | 133 ms | 93 ms |
| large to medium-1 (12) | 112 ms | 122 ms | 91 ms |
| EPUB to medium-1 (12) | 110 ms | 112 ms | 85 ms |
| medium-1 to EPUB (12) | 45 ms | 75 ms | 51 ms |
| memory, `large.pdf` only (5) | 664 MB | 664 MB | 656 MB |
| memory, five tabs loaded (5) | 936 MB | 1024 MB | 922 MB |

  Within noise: medium-1 to EPUB against the baseline (45 and 51 here; 60 and 48 in an earlier 15 runs), memory against the
  baseline, and start, whose runs spread from 0.8 to 2.8 s (an earlier 11 runs: 1403, 1129, 933). Slice 22 was slower than
  the baseline under the same rule too, so not only its measurement was stricter.

**User test:** start the app, open a big PDF and a big EPUB.
