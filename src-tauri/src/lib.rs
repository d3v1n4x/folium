pub mod db;
pub mod epub;
pub mod files;
pub mod launch;
pub mod pdf;
pub mod text;
pub mod window;

use std::{
    collections::{BTreeMap, HashMap},
    path::Path,
    sync::{
        Mutex,
        atomic::{AtomicU32, Ordering},
    },
};

use db::{Corner, Db, Highlight, Original, Place, Session};
use epub::Book;
use pdf::{Docs, Edit, Incoming, Item, Line, Link, Listed, Mark, Pdf, PdfThread, Stamp};
use serde::Serialize;
use tauri::{Emitter, Manager, State, Theme, WebviewWindow, WebviewWindowBuilder, WindowEvent, http};
use text::{Encoding, TextFile};

#[derive(Serialize)]
struct Opened {
    id: u32,
    pages: Vec<[f32; 2]>,
    /// The number of the password the file has.
    password: Option<usize>,
}

/// Runs `job` on the PDF thread and waits for its result.
async fn on_pdf_thread<T: Send + 'static>(
    pdfs: &PdfThread,
    job: impl FnOnce(&mut Docs) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    pdfs.run(move |docs| {
        let _ = tx.send(job(docs));
    });
    tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?
}

/// Numbers for open documents and books.
fn next_id() -> u32 {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

/// A document of its own for a tab: the one loaded ahead for the file, or a new one. `password` is what was typed.
fn load_pdf<'a>(docs: &'a mut Docs, path: &str, password: Option<&str>) -> Result<(u32, &'a mut Pdf), String> {
    let id = match docs.iter().find(|(_, pdf)| !pdf.taken && pdf.is_at(path)) {
        Some((&id, _)) => id,
        None => {
            let pdf = Pdf::open_beside(path, docs, password)?;
            let id = next_id();
            docs.insert(id, pdf);
            id
        }
    };
    Ok((id, docs.get_mut(&id).ok_or("closed")?))
}

#[tauri::command]
async fn open_pdf(pdfs: State<'_, PdfThread>, path: String, password: Option<String>) -> Result<Opened, String> {
    on_pdf_thread(&pdfs, move |docs| {
        let (id, pdf) = load_pdf(docs, &path, password.as_deref())?;
        pdf.taken = true;
        Ok(Opened { id, pages: pdf.pages.clone(), password: pdf.password() })
    })
    .await
}

/// Takes a new password for the file of a tab and returns its number; the file gets it on save.
#[tauri::command]
async fn new_password(pdfs: State<'_, PdfThread>, id: u32, password: String) -> Result<usize, String> {
    on_pdf_thread(&pdfs, move |docs| docs.new_password(id, &password)).await
}

/// A password itself, to tell apart those that two tabs set.
#[tauri::command]
async fn password_text(pdfs: State<'_, PdfThread>, number: usize) -> Result<String, String> {
    on_pdf_thread(&pdfs, move |docs| docs.password(number).map(|p| p.text.clone())).await
}

/// Loads the PDF the session comes back with while the window is still being made; `open_pdf` then finds it. Not one
/// with a password, which has to be asked for.
fn load_ahead(pdfs: &PdfThread, session: &Session) {
    let Some(tab) = session.tabs.get(session.active).cloned() else { return };
    if tab.path.to_lowercase().ends_with(".pdf") {
        pdfs.run(move |docs| {
            if let Ok((_, pdf)) = load_pdf(docs, &tab.path, None) {
                // Finding the first font that is not in the file takes about half a second.
                let _ = pdf.text(tab.place.page as i32);
            }
        });
    }
}

#[tauri::command]
async fn page_marks(pdfs: State<'_, PdfThread>, id: u32, page: i32) -> Result<Vec<Mark>, String> {
    on_pdf_thread(&pdfs, move |docs| {
        docs.get(&id).ok_or("closed")?.marks(page).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn highlight_list(pdfs: State<'_, PdfThread>, id: u32) -> Result<Vec<Listed>, String> {
    on_pdf_thread(&pdfs, move |docs| docs.get(&id).ok_or("closed")?.list().map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn highlight_texts(pdfs: State<'_, PdfThread>, id: u32, page: i32) -> Result<HashMap<i32, String>, String> {
    on_pdf_thread(&pdfs, move |docs| {
        docs.get(&id).ok_or("closed")?.highlight_texts(page).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn pdf_outline(pdfs: State<'_, PdfThread>, id: u32) -> Result<Vec<Item>, String> {
    on_pdf_thread(&pdfs, move |docs| docs.get(&id).ok_or("closed")?.outline()).await
}

#[tauri::command]
async fn page_find(pdfs: State<'_, PdfThread>, id: u32, page: i32, query: String) -> Result<Vec<Vec<[f32; 6]>>, String> {
    on_pdf_thread(&pdfs, move |docs| {
        docs.get(&id).ok_or("closed")?.find(page, &query).map_err(|e| e.to_string())
    })
    .await
}

/// Writes changed entries into a book and returns its new content hash.
#[tauri::command]
async fn save_epub(path: String, hash: String, force: bool, files: BTreeMap<String, String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || epub::save(&path, &hash, force, files))
        .await
        .map_err(|e| e.to_string())?
}

/// Writes a copy of an open book, with changed entries, and returns the content hash of the copy.
#[tauri::command]
async fn copy_epub(
    books: State<'_, Books>,
    id: u32,
    path: String,
    files: BTreeMap<String, String>,
) -> Result<String, String> {
    on_book(&books, id, move |book| epub::copy(&book, &path, files)).await?
}

type Books = Mutex<HashMap<u32, Book>>;

#[derive(Serialize)]
struct OpenedBook {
    id: u32,
    entries: Vec<(String, u64)>,
}

/// Runs `job` on an open book, off the main thread.
async fn on_book<T: Send + 'static>(
    books: &Books,
    id: u32,
    job: impl FnOnce(Book) -> T + Send + 'static,
) -> Result<T, String> {
    let book = books.lock().map_err(|e| e.to_string())?.get(&id).cloned().ok_or("closed")?;
    tauri::async_runtime::spawn_blocking(move || job(book)).await.map_err(|e| e.to_string())
}

/// Reads a book into memory; the frontend then asks for its entries by their number.
#[tauri::command]
async fn open_book(books: State<'_, Books>, path: String) -> Result<OpenedBook, String> {
    let (book, entries) = tauri::async_runtime::spawn_blocking(move || {
        let mut book = Book::open(&path)?;
        let entries = book.entries()?;
        Ok::<_, String>((book, entries))
    })
    .await
    .map_err(|e| e.to_string())??;
    let id = next_id();
    books.lock().map_err(|e| e.to_string())?.insert(id, book);
    Ok(OpenedBook { id, entries })
}

#[tauri::command]
async fn book_entry(books: State<'_, Books>, id: u32, index: usize) -> Result<tauri::ipc::Response, String> {
    on_book(&books, id, move |mut book| book.read(index)).await?.map(tauri::ipc::Response::new)
}

#[tauri::command]
fn close_book(books: State<Books>, id: u32) -> Result<(), String> {
    books.lock().map_err(|e| e.to_string())?.remove(&id);
    Ok(())
}

#[tauri::command]
async fn open_text(path: String) -> Result<TextFile, String> {
    tauri::async_runtime::spawn_blocking(move || text::open(&path)).await.map_err(|e| e.to_string())?
}

/// A picture that the text file `file` shows.
#[tauri::command]
async fn open_picture(file: String, path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || text::picture(&file, &path))
        .await
        .map_err(|e| e.to_string())?
        .map(tauri::ipc::Response::new)
}

/// Writes a text file and returns its new content hash.
#[tauri::command]
async fn save_text(path: String, hash: String, force: bool, encoding: Encoding, text: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || text::save(&path, &hash, force, encoding, &text))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct Marked {
    hash: String,
    highlights: Vec<Highlight>,
}

#[tauri::command]
async fn book_highlights(
    db: State<'_, Mutex<Db>>,
    books: State<'_, Books>,
    id: u32,
    path: String,
) -> Result<Marked, String> {
    let hash = on_book(&books, id, |book| db::content_hash(book.bytes())).await?;
    let highlights = with_db(&db, |db| db.highlights(&hash, &path))?;
    Ok(Marked { hash, highlights })
}

#[tauri::command]
fn save_highlights(db: State<Mutex<Db>>, hash: String, path: String, highlights: Vec<Highlight>) -> Result<(), String> {
    with_db(&db, |db| db.save_highlights(&hash, &path, &highlights))
}

/// The highlights of a copy just made of the book `from`.
#[tauri::command]
fn copy_highlights(
    db: State<Mutex<Db>>,
    from: Original,
    hash: String,
    path: String,
    highlights: Vec<Highlight>,
) -> Result<(), String> {
    with_db(&db, |db| db.copy_highlights(&from, &hash, &path, &highlights))
}

#[tauri::command]
async fn add_highlight(
    pdfs: State<'_, PdfThread>,
    id: u32,
    page: i32,
    quads: Vec<[f32; 6]>,
    note: String,
) -> Result<i32, String> {
    on_pdf_thread(&pdfs, move |docs| {
        docs.get_mut(&id).ok_or("closed")?.highlight(page, &quads, &note).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn set_note(pdfs: State<'_, PdfThread>, id: u32, page: i32, mark: i32, note: String) -> Result<(), String> {
    on_pdf_thread(&pdfs, move |docs| docs.get_mut(&id).ok_or("closed")?.set_note(page, mark, &note)).await
}

#[tauri::command]
async fn delete_highlight(pdfs: State<'_, PdfThread>, id: u32, page: i32, mark: i32) -> Result<(), String> {
    on_pdf_thread(&pdfs, move |docs| docs.get_mut(&id).ok_or("closed")?.delete(page, mark)).await
}

#[tauri::command]
async fn passage_text(pdfs: State<'_, PdfThread>, id: u32, page: i32, quads: Vec<[f32; 6]>) -> Result<String, String> {
    on_pdf_thread(&pdfs, move |docs| {
        docs.get(&id).ok_or("closed")?.passage(page, &quads).map_err(|e| e.to_string())
    })
    .await
}

/// Writes the changes of a tab, with `outline` as the new table of contents, to its file or to another one, which is its
/// file from then on. The file then has the password with this number, or none.
#[tauri::command]
async fn save_pdf(
    pdfs: State<'_, PdfThread>,
    id: u32,
    force: bool,
    to: Option<String>,
    outline: Option<Vec<Item>>,
    password: Option<usize>,
) -> Result<(), String> {
    on_pdf_thread(&pdfs, move |docs| {
        let password = password.map(|number| docs.password(number).cloned()).transpose()?;
        let pdf = docs.get_mut(&id).ok_or("closed")?;
        if let Some(items) = outline {
            pdf.set_outline(&items)?;
        }
        pdf.protect(password);
        match to {
            Some(path) => docs.save_as(id, &path),
            None => pdf.save(force),
        }
    })
    .await
}

/// What the file holds after a save by the tab `from`; nothing when this tab has it already.
#[tauri::command]
async fn follow_pdf(
    pdfs: State<'_, PdfThread>,
    id: u32,
    from: u32,
    pages: Vec<i32>,
    outline: bool,
) -> Result<Option<Incoming>, String> {
    on_pdf_thread(&pdfs, move |docs| {
        let file = docs.get(&from).ok_or("closed")?.file();
        docs.get_mut(&id).ok_or("closed")?.follow(file, &pages, outline)
    })
    .await
}

/// What the file holds, for a tab whose changes were made when it was as `since` says.
#[tauri::command]
async fn wake_pdf(
    pdfs: State<'_, PdfThread>,
    id: u32,
    since: Stamp,
    pages: Vec<i32>,
    outline: bool,
) -> Result<Incoming, String> {
    on_pdf_thread(&pdfs, move |docs| docs.get(&id).ok_or("closed")?.wake(&since, &pages, outline)).await
}

#[tauri::command]
async fn rebase_pdf(pdfs: State<'_, PdfThread>, id: u32, edits: Vec<Edit>) -> Result<Vec<Option<i32>>, String> {
    on_pdf_thread(&pdfs, move |docs| docs.get_mut(&id).ok_or("closed")?.rebase(&edits)).await
}

#[tauri::command]
async fn pdf_stamp(pdfs: State<'_, PdfThread>, id: u32) -> Result<Stamp, String> {
    let file = on_pdf_thread(&pdfs, move |docs| Ok(docs.get(&id).ok_or("closed")?.file())).await?;
    tauri::async_runtime::spawn_blocking(move || Stamp::of(&file.bytes)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn page_text(pdfs: State<'_, PdfThread>, id: u32, page: i32) -> Result<Vec<Line>, String> {
    on_pdf_thread(&pdfs, move |docs| {
        docs.get(&id).ok_or("closed")?.text(page).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn page_links(pdfs: State<'_, PdfThread>, id: u32, page: i32) -> Result<Vec<Link>, String> {
    on_pdf_thread(&pdfs, move |docs| {
        docs.get(&id).ok_or("closed")?.links(page).map_err(|e| e.to_string())
    })
    .await
}

#[derive(Serialize)]
struct Restored {
    session: Session,
    missing: Vec<String>,
    /// Missing too, but their tabs have unsaved changes.
    kept: Vec<String>,
    popups: HashMap<String, Corner>,
}

fn with_db<T>(db: &Mutex<Db>, job: impl FnOnce(&mut Db) -> rusqlite::Result<T>) -> Result<T, String> {
    let mut db = db.lock().map_err(|e| e.to_string())?;
    job(&mut db).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_session(db: State<Mutex<Db>>) -> Result<Restored, String> {
    let (mut session, popups) = with_db(&db, |db| {
        let session = db.load()?;
        db.clean_drafts()?;
        Ok((session, db.popups()?))
    })?;
    let (missing, kept) = session.drop_missing(|path| Path::new(path).exists());
    Ok(Restored { session, missing, kept, popups })
}

#[tauri::command]
fn save_draft(db: State<Mutex<Db>>, id: Option<i64>, path: String, changes: String) -> Result<i64, String> {
    with_db(&db, |db| db.save_draft(id, &path, &changes))
}

#[tauri::command]
fn load_draft(db: State<Mutex<Db>>, id: i64) -> Result<String, String> {
    with_db(&db, |db| db.draft(id))
}

#[tauri::command]
fn delete_draft(db: State<Mutex<Db>>, id: i64) -> Result<(), String> {
    with_db(&db, |db| db.delete_draft(id))
}

#[tauri::command]
fn save_session(db: State<Mutex<Db>>, session: Session) -> Result<(), String> {
    with_db(&db, |db| db.save(&session))
}

#[tauri::command]
fn save_popup(db: State<Mutex<Db>>, kind: String, corner: Corner) -> Result<(), String> {
    with_db(&db, |db| db.save_popup(&kind, corner))
}

#[tauri::command]
fn file_place(db: State<Mutex<Db>>, path: String) -> Result<Option<Place>, String> {
    with_db(&db, |db| db.place(&path))
}

#[tauri::command]
fn remember_place(db: State<Mutex<Db>>, path: String, place: Place) -> Result<(), String> {
    with_db(&db, |db| db.remember(&path, &place))
}

/// `%APPDATA%\folium`; debug builds can be pointed elsewhere so tests leave the real session alone.
fn data_dir(app: &tauri::App) -> tauri::Result<std::path::PathBuf> {
    if cfg!(debug_assertions)
        && let Some(dir) = std::env::var_os("FOLIUM_DATA_DIR")
    {
        return Ok(dir.into());
    }
    Ok(app.path().data_dir()?.join("folium"))
}

#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    if !pdf::openable(&url) {
        return Err("Link type not supported".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// The files Windows has asked to open since the last call.
#[tauri::command]
fn launched_files(pending: State<launch::Pending>) -> Vec<String> {
    pending.take()
}

#[tauri::command]
fn close_pdf(pdfs: State<'_, PdfThread>, id: u32) {
    pdfs.run(move |docs| {
        docs.remove(&id);
    });
}

/// `d=<doc>&p=<page>&s=<pixels per point>`
fn parse_query(query: &str) -> Option<(u32, i32, f32)> {
    let mut parts = query.split('&').map(|kv| kv.split_once('=').map(|(_, v)| v));
    Some((
        parts.next()??.parse().ok()?,
        parts.next()??.parse().ok()?,
        parts.next()??.parse().ok()?,
    ))
}

fn reply(status: u16, body: Vec<u8>) -> http::Response<Vec<u8>> {
    http::Response::builder()
        .status(status)
        .header("Access-Control-Allow-Origin", "*")
        .header("Content-Type", "application/octet-stream")
        .body(body)
        .expect("static headers are valid")
}

/// What shows until the page has drawn, or while a resize runs ahead of it: `--bg` of the stylesheet.
fn paint_background(window: &WebviewWindow, theme: Theme) {
    let level = if theme == Theme::Dark { 0 } else { 255 };
    let _ = window.set_background_color(Some((level, level, level).into()));
}

pub fn run() {
    let pdfs = PdfThread::spawn();
    let renderer = pdfs.clone();
    let pending = launch::Pending::default();
    pending.add(launch::files(std::env::args_os(), &std::env::current_dir().unwrap_or_default()));
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let files = launch::files(args.into_iter().map(Into::into), Path::new(&cwd));
            if !files.is_empty() {
                app.state::<launch::Pending>().add(files);
                let _ = app.emit("launched", ());
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(pdfs)
        .manage(pending)
        .manage(Books::default())
        .register_asynchronous_uri_scheme_protocol("page", move |_ctx, request, responder| {
            let Some((id, page, scale)) = request.uri().query().and_then(parse_query) else {
                return responder.respond(reply(400, Vec::new()));
            };
            renderer.run(move |docs| {
                responder.respond(match docs.get(&id).map(|pdf| pdf.render(page, scale)) {
                    Some(Ok(data)) => reply(200, data),
                    Some(Err(e)) => reply(500, e.to_string().into_bytes()),
                    None => reply(404, Vec::new()),
                });
            });
        })
        .invoke_handler(tauri::generate_handler![
            open_pdf,
            new_password,
            password_text,
            launched_files,
            page_text,
            page_links,
            page_marks,
            add_highlight,
            set_note,
            delete_highlight,
            passage_text,
            save_pdf,
            follow_pdf,
            wake_pdf,
            rebase_pdf,
            pdf_stamp,
            close_pdf,
            save_draft,
            load_draft,
            delete_draft,
            load_session,
            save_session,
            save_popup,
            file_place,
            remember_place,
            open_link,
            open_book,
            book_entry,
            close_book,
            highlight_list,
            highlight_texts,
            pdf_outline,
            page_find,
            save_epub,
            copy_epub,
            open_text,
            open_picture,
            save_text,
            book_highlights,
            save_highlights,
            copy_highlights
        ])
        .setup(|app| {
            let dir = data_dir(app)?;
            std::fs::create_dir_all(&dir)?;
            let db = Db::open(&dir.join("folium.db"))?;
            let saved = db.frame().unwrap_or_default();
            let session = db.load().unwrap_or_default();
            load_ahead(&app.state::<PdfThread>(), &session);
            app.manage(Mutex::new(db));
            // The window is created here because only the builder can turn the browser shortcuts off.
            let config = app.config().app.windows[0].clone();
            // Hidden until it is where it was closed, so it does not jump there.
            let main = WebviewWindowBuilder::from_config(app.handle(), &config)?
                .browser_accelerator_keys(false)
                // Else WebView2 may store what is typed, such as a password.
                .general_autofill_enabled(false)
                .visible(false)
                .theme(match session.theme {
                    1 => Some(Theme::Dark),
                    2 => Some(Theme::Light),
                    _ => None,
                })
                .build()?;
            paint_background(&main, main.theme()?);
            window::show(&main, saved)?;
            let closed = main.clone();
            // Every way of closing asks first, so this comes before the window is gone.
            main.on_window_event(move |event| {
                if let WindowEvent::ThemeChanged(theme) = event {
                    paint_background(&closed, *theme);
                }
                if matches!(event, WindowEvent::CloseRequested { .. })
                    && let Some(frame) = window::frame(&closed)
                    && let Err(e) = with_db(&closed.state::<Mutex<Db>>(), |db| db.save_frame(&frame))
                {
                    eprintln!("window not saved: {e}");
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_document_loaded_ahead_goes_to_the_first_tab_only() {
        let path = format!("{}/../fixtures/sample-one-page.pdf", env!("CARGO_MANIFEST_DIR"));
        let mut docs = Docs::default();
        let (ahead, _) = load_pdf(&mut docs, &path, None).unwrap();
        let (first, pdf) = load_pdf(&mut docs, &path.to_uppercase(), None).unwrap();
        assert_eq!(first, ahead);
        pdf.taken = true;
        assert_ne!(load_pdf(&mut docs, &path, None).unwrap().0, first);
        assert_eq!(docs.len(), 2);
    }
}
