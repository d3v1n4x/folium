use std::{collections::HashMap, sync::mpsc, thread};

use mupdf::{Colorspace, DestinationKind, Document, Matrix, TextPageFlags};
use serde::Serialize;

/// Upper bound for one rendered page, so a huge page or zoom cannot exhaust memory.
const MAX_PIXELS: f32 = 32_000_000.0;

pub struct Pdf {
    doc: Document,
}

/// One line of text. `quads[i]` belongs to the i-th char of `text`: upper left, upper right and lower left
/// corners as `[ulx, uly, urx, ury, llx, lly]`, in points from the page's top left.
#[derive(Serialize)]
pub struct Line {
    pub text: String,
    pub quads: Vec<[f32; 6]>,
}

/// A clickable area, in points from the page's top left. It leads to `url` when set, otherwise to `top` of `page`
/// in the same document.
#[derive(Serialize)]
pub struct Link {
    pub rect: [f32; 4],
    pub page: u32,
    pub top: f32,
    pub url: Option<String>,
}

/// The only external links that are ever opened.
pub fn openable(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://")) && !url.contains(char::is_control)
}

impl Pdf {
    pub fn open(path: &str) -> Result<Pdf, String> {
        let doc = Document::open(path).map_err(|e| e.to_string())?;
        if doc.needs_password().map_err(|e| e.to_string())? {
            return Err("Password-protected PDF: not supported".into());
        }
        Ok(Pdf { doc })
    }

    /// Width and height of every page, in points.
    pub fn page_sizes(&self) -> Result<Vec<[f32; 2]>, mupdf::Error> {
        (0..self.doc.page_count()?)
            .map(|i| {
                let r = self.doc.load_page(i)?.bounds()?;
                Ok([r.x1 - r.x0, r.y1 - r.y0])
            })
            .collect()
    }

    /// Renders a page to `[width: u32 LE][height: u32 LE][RGBA pixels]`.
    pub fn render(&self, page: i32, scale: f32) -> Result<Vec<u8>, mupdf::Error> {
        let page = self.doc.load_page(page)?;
        let r = page.bounds()?;
        let area = (r.x1 - r.x0) * (r.y1 - r.y0);
        let scale = scale.min((MAX_PIXELS / area).sqrt());
        let pix = page.to_pixmap(&Matrix::new_scale(scale, scale), &Colorspace::device_rgb(), false, true)?;
        let (w, h) = (pix.width() as usize, pix.height() as usize);
        let (stride, n) = (pix.stride() as usize, pix.n() as usize);
        let mut out = vec![255u8; 8 + w * h * 4];
        out[..4].copy_from_slice(&(w as u32).to_le_bytes());
        out[4..8].copy_from_slice(&(h as u32).to_le_bytes());
        for (dst, src) in out[8..].chunks_exact_mut(w * 4).zip(pix.samples().chunks(stride)) {
            for (d, s) in dst.chunks_exact_mut(4).zip(src.chunks_exact(n)) {
                d[..3].copy_from_slice(&s[..3]);
            }
        }
        Ok(out)
    }

    /// Internal links and the external ones that may be opened.
    pub fn links(&self, page: i32) -> Result<Vec<Link>, mupdf::Error> {
        let page = self.doc.load_page(page)?;
        let origin = page.bounds()?;
        let mut links = Vec::new();
        for link in page.links()? {
            let r = link.bounds;
            let rect = [r.x0 - origin.x0, r.y0 - origin.y0, r.x1 - origin.x0, r.y1 - origin.y0];
            let Some(dest) = link.dest else {
                if openable(&link.uri) {
                    links.push(Link { rect, page: 0, top: 0.0, url: Some(link.uri) });
                }
                continue;
            };
            let top = match dest.kind {
                DestinationKind::XYZ { top, .. }
                | DestinationKind::FitH { top }
                | DestinationKind::FitBH { top } => top,
                _ => None,
            };
            let target = self.doc.load_page(dest.loc.page_number as i32)?.bounds()?;
            links.push(Link {
                rect,
                url: None,
                page: dest.loc.page_number,
                top: top.filter(|t| t.is_finite()).map_or(0.0, |t| (t - target.y0).max(0.0)),
            });
        }
        Ok(links)
    }

    pub fn text(&self, page: i32) -> Result<Vec<Line>, mupdf::Error> {
        let page = self.doc.load_page(page)?;
        let origin = page.bounds()?;
        let text = page.to_text_page(TextPageFlags::CLIP)?;
        let mut lines = Vec::new();
        for block in text.blocks() {
            for line in block.lines() {
                let mut out = Line { text: String::new(), quads: Vec::new() };
                for c in line.chars() {
                    let Some(ch) = c.char() else { continue };
                    let q = c.quad();
                    out.text.push(ch);
                    out.quads.push([
                        q.ul.x - origin.x0,
                        q.ul.y - origin.y0,
                        q.ur.x - origin.x0,
                        q.ur.y - origin.y0,
                        q.ll.x - origin.x0,
                        q.ll.y - origin.y0,
                    ]);
                }
                if !out.quads.is_empty() {
                    lines.push(out);
                }
            }
        }
        Ok(lines)
    }
}

pub type Docs = HashMap<u32, Pdf>;
type Job = Box<dyn FnOnce(&mut Docs) + Send>;

/// MuPDF objects stay on one thread; everything else sends it jobs.
#[derive(Clone)]
pub struct PdfThread(mpsc::Sender<Job>);

impl PdfThread {
    pub fn spawn() -> Self {
        let (tx, rx) = mpsc::channel::<Job>();
        thread::spawn(move || {
            let mut docs = Docs::new();
            for job in rx {
                job(&mut docs);
            }
        });
        PdfThread(tx)
    }

    pub fn run(&self, job: impl FnOnce(&mut Docs) + Send + 'static) {
        // The thread only ends when every sender is gone, so this cannot fail while we hold one.
        let _ = self.0.send(Box::new(job));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> String {
        format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))
    }

    #[test]
    fn opens_and_sizes_pages() {
        let sizes = Pdf::open(&fixture("sample-one-page.pdf")).unwrap().page_sizes().unwrap();
        assert_eq!(sizes.len(), 1);
        assert!(sizes.iter().all(|[w, h]| *w > 0.0 && *h > 0.0));
    }

    #[test]
    fn render_size_follows_scale() {
        let pdf = Pdf::open(&fixture("sample-vietnamese.pdf")).unwrap();
        let [w, h] = pdf.page_sizes().unwrap()[0];
        let data = pdf.render(0, 2.0).unwrap();
        let rw = u32::from_le_bytes(data[..4].try_into().unwrap()) as usize;
        let rh = u32::from_le_bytes(data[4..8].try_into().unwrap()) as usize;
        assert!((rw as f32 - w * 2.0).abs() <= 1.0 && (rh as f32 - h * 2.0).abs() <= 1.0);
        assert_eq!(data.len(), 8 + rw * rh * 4);
        assert!(data[8..].chunks(4).any(|p| p[0] < 128), "the text must leave dark pixels");
    }

    #[test]
    fn extracts_vietnamese_text_with_quads() {
        let pdf = Pdf::open(&fixture("sample-vietnamese.pdf")).unwrap();
        let [w, h] = pdf.page_sizes().unwrap()[0];
        let lines = pdf.text(0).unwrap();
        assert!(lines.iter().any(|l| l.text.contains("Tiếng Việt có dấu")));
        for line in &lines {
            assert_eq!(line.text.chars().count(), line.quads.len());
            assert!(line.quads.iter().all(|q| q[0] >= 0.0 && q[2] <= w && q[1] >= 0.0 && q[5] <= h));
        }
    }

    #[test]
    fn finds_internal_and_web_links() {
        let pdf = Pdf::open(&fixture("sample-links.pdf")).unwrap();
        let links = pdf.links(0).unwrap();
        let internal: Vec<_> = links.iter().filter(|l| l.url.is_none()).collect();
        assert_eq!(internal.iter().map(|l| l.page).collect::<Vec<_>>(), [1, 2]);
        assert!(internal[1].top > 100.0, "the second link points into the middle of its page");
        let external: Vec<_> = links.iter().filter_map(|l| l.url.as_deref()).collect();
        assert_eq!(external, ["https://example.com/"]);
    }

    #[test]
    fn only_web_links_are_openable() {
        assert!(openable("http://a.vn/x?y=1&z=2"));
        assert!(openable("HTTPS://a.vn"));
        for url in ["mailto:a@b.vn", "file:///C:/Windows/notepad.exe", "javascript:alert(1)", "C:\\x.exe", "https:x", "https://a\n"] {
            assert!(!openable(url), "{url:?}");
        }
    }

    #[test]
    fn rejects_password_pdf() {
        use mupdf::pdf::{Encryption, PdfDocument, PdfWriteOptions};
        let path = std::env::temp_dir().join("folium-password-test.pdf");
        let path = path.to_str().unwrap();
        let mut options = PdfWriteOptions::default();
        options.set_encryption(Encryption::Aes256).set_user_password("x").set_owner_password("y");
        PdfDocument::open(&fixture("sample-one-page.pdf")).unwrap().save_with_options(path, options).unwrap();
        let err = Pdf::open(path).err().unwrap();
        std::fs::remove_file(path).unwrap();
        assert!(err.contains("not supported"));
    }
}
