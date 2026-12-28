pub mod pdf;

use std::sync::atomic::{AtomicU32, Ordering};

use pdf::{Docs, Line, Pdf, PdfThread};
use serde::Serialize;
use tauri::{State, WebviewWindowBuilder, http};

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
        let pdf = Pdf::open(&path)?;
        let pages = pdf.page_sizes().map_err(|e| e.to_string())?;
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        docs.insert(id, pdf);
        Ok(Opened { id, pages })
    })
    .await
}

#[tauri::command]
async fn page_text(pdfs: State<'_, PdfThread>, id: u32, page: i32) -> Result<Vec<Line>, String> {
    on_pdf_thread(&pdfs, move |docs| {
        docs.get(&id).ok_or("closed")?.text(page).map_err(|e| e.to_string())
    })
    .await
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

pub fn run() {
    let pdfs = PdfThread::spawn();
    let renderer = pdfs.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(pdfs)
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
        .invoke_handler(tauri::generate_handler![open_pdf, page_text, close_pdf])
        .setup(|app| {
            // The window is created here because only the builder can turn the browser shortcuts off.
            let config = app.config().app.windows[0].clone();
            WebviewWindowBuilder::from_config(app.handle(), &config)?
                .browser_accelerator_keys(false)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
