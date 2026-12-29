pub mod db;
pub mod epub;
pub mod files;
pub mod launch;
pub mod pdf;
pub mod window;

use std::{
    collections::BTreeMap,
    path::Path,
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
};

use db::{Db, Highlight, Place, Session};
use pdf::{Docs, Item, Line, Link, Listed, Mark, Pdf, PdfThread};
use serde::Serialize;
use tauri::{Emitter, Manager, RunEvent, State, WebviewWindowBuilder, WindowEvent, http};

#[derive(Serialize)]
struct Opened {
    id: u32,
    pages: Vec<[f32; 2]>,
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

#[tauri::command]
async fn open_pdf(pdfs: State<'_, PdfThread>, path: String) -> Result<Opened, String> {
    static NEXT_ID: AtomicU32 = AtomicU32::new(1);
    on_pdf_thread(&pdfs, move |docs| {
        // Tabs on the same file share one document, and with it the unsaved changes.
        if let Some((&id, pdf)) = docs.iter_mut().find(|(_, pdf)| pdf.is_at(&path)) {
            let pages = pdf.page_sizes().map_err(|e| e.to_string())?;
            pdf.refs += 1;
            return Ok(Opened { id, pages });
        }
        let pdf = Pdf::open(&path)?;
        let pages = pdf.page_sizes().map_err(|e| e.to_string())?;
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        docs.insert(id, pdf);
        Ok(Opened { id, pages })
    })
    .await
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
async fn pdf_outline(pdfs: State<'_, PdfThread>, id: u32) -> Result<Vec<Item>, String> {
    on_pdf_thread(&pdfs, move |docs| docs.get(&id).ok_or("closed")?.outline()).await
}

#[tauri::command]
async fn set_outline(pdfs: State<'_, PdfThread>, id: u32, items: Vec<Item>) -> Result<(), String> {
    on_pdf_thread(&pdfs, move |docs| docs.get_mut(&id).ok_or("closed")?.set_outline(&items)).await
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

#[derive(Serialize)]
struct Book {
    hash: String,
    highlights: Vec<Highlight>,
}

#[tauri::command]
async fn book_highlights(db: State<'_, Mutex<Db>>, path: String) -> Result<Book, String> {
    let file = path.clone();
    let hash = tauri::async_runtime::spawn_blocking(move || std::fs::read(file).map(|b| db::content_hash(&b)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let highlights = with_db(&db, |db| db.highlights(&hash, &path))?;
    Ok(Book { hash, highlights })
}

#[tauri::command]
fn save_highlights(db: State<Mutex<Db>>, hash: String, path: String, highlights: Vec<Highlight>) -> Result<(), String> {
    with_db(&db, |db| db.save_highlights(&hash, &path, &highlights))
}

#[tauri::command]
async fn add_highlight(
    pdfs: State<'_, PdfThread>,
    id: u32,
    page: i32,
    quads: Vec<[f32; 6]>,
    note: String,
) -> Result<(), String> {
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
async fn save_pdf(pdfs: State<'_, PdfThread>, id: u32, force: bool) -> Result<(), String> {
    on_pdf_thread(&pdfs, move |docs| docs.get_mut(&id).ok_or("closed")?.save(force)).await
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
}

fn with_db<T>(db: &Mutex<Db>, job: impl FnOnce(&mut Db) -> rusqlite::Result<T>) -> Result<T, String> {
    let mut db = db.lock().map_err(|e| e.to_string())?;
    job(&mut db).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_session(db: State<Mutex<Db>>) -> Result<Restored, String> {
    let mut session = with_db(&db, |db| db.load())?;
    let missing = session.drop_missing(|path| Path::new(path).exists());
    Ok(Restored { session, missing })
}

#[tauri::command]
fn save_session(db: State<Mutex<Db>>, session: Session) -> Result<(), String> {
    with_db(&db, |db| db.save(&session))
}

#[tauri::command]
fn file_place(db: State<Mutex<Db>>, path: String) -> Result<Option<Place>, String> {
    with_db(&db, |db| db.place(&path))
}

#[tauri::command]
fn remember_place(db: State<Mutex<Db>>, path: String, place: Place) -> Result<(), String> {
    with_db(&db, |db| db.remember(&path, &place))
}

/// The bytes of a book the frontend reads itself (EPUB).
#[tauri::command]
async fn read_file(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || std::fs::read(path))
        .await
        .map_err(|e| e.to_string())?
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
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

/// Whether the app starts again once it has exited.
#[derive(Default)]
struct Relaunch(AtomicBool);

/// Asked for just before the window closes for good, when nothing can cancel it any more.
#[tauri::command]
fn relaunch(wanted: State<Relaunch>) {
    wanted.0.store(true, Ordering::Relaxed);
}

#[tauri::command]
fn close_pdf(pdfs: State<'_, PdfThread>, id: u32) {
    pdfs.run(move |docs| {
        if let Some(pdf) = docs.get_mut(&id) {
            pdf.refs -= 1;
            if pdf.refs == 0 {
                docs.remove(&id);
            }
        }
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
        .manage(Relaunch::default())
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
            launched_files,
            relaunch,
            page_text,
            page_links,
            page_marks,
            add_highlight,
            set_note,
            delete_highlight,
            save_pdf,
            close_pdf,
            load_session,
            save_session,
            file_place,
            remember_place,
            open_link,
            read_file,
            highlight_list,
            pdf_outline,
            set_outline,
            page_find,
            save_epub,
            book_highlights,
            save_highlights
        ])
        .setup(|app| {
            let dir = data_dir(app)?;
            std::fs::create_dir_all(&dir)?;
            let db = Db::open(&dir.join("folium.db"))?;
            let saved = db.frame().unwrap_or_default();
            app.manage(Mutex::new(db));
            // The window is created here because only the builder can turn the browser shortcuts off.
            let config = app.config().app.windows[0].clone();
            // Hidden until it is where it was closed, so it does not jump there.
            let main = WebviewWindowBuilder::from_config(app.handle(), &config)?
                .browser_accelerator_keys(false)
                .visible(false)
                .build()?;
            window::show(&main, saved)?;
            let closed = main.clone();
            // Every way of closing asks first, so this comes before the window is gone.
            main.on_window_event(move |event| {
                if matches!(event, WindowEvent::CloseRequested { .. })
                    && let Some(frame) = window::frame(&closed)
                    && let Err(e) = with_db(&closed.state::<Mutex<Db>>(), |db| db.save_frame(&frame))
                {
                    eprintln!("window not saved: {e}");
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit) && app.state::<Relaunch>().0.load(Ordering::Relaxed) {
                // Otherwise the new process would take this one for a running folium and give way to it.
                tauri_plugin_single_instance::destroy(app);
                // Not `app.restart()`: it repeats the arguments, which would open their files again.
                let started = std::env::current_exe().and_then(|exe| std::process::Command::new(exe).spawn());
                if let Err(e) = started {
                    eprintln!("not restarted: {e}");
                }
            }
        });
}
