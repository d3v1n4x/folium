use std::{
    collections::HashMap,
    fs,
    hash::{DefaultHasher, Hasher},
    io::Write,
    path::Path,
    sync::mpsc,
    thread,
};

use mupdf::{
    Colorspace, DestinationKind, Document, Matrix, Point, Quad, TextPageFlags,
    color::AnnotationColor,
    pdf::{PdfAnnotation, PdfAnnotationType, PdfDocument, PdfPage, PdfWriteOptions},
};
use serde::Serialize;

/// Upper bound for one rendered page, so a huge page or zoom cannot exhaust memory.
const MAX_PIXELS: f32 = 32_000_000.0;

/// The error of a save that would overwrite what another program wrote.
pub const CHANGED: &str = "changed";

/// A document held in memory, so no file handle keeps the file from being replaced.
pub struct Pdf {
    // Dropped before `bytes`, which it reads from.
    doc: PdfDocument,
    bytes: Vec<u8>,
    path: String,
    /// Hash of the file as this document last read or wrote it.
    disk: u64,
    pub dirty: bool,
    /// Tabs that have it open.
    pub refs: u32,
}

/// A highlight; `quads` as in `Line`.
#[derive(Serialize)]
pub struct Mark {
    pub id: i32,
    pub quads: Vec<[f32; 6]>,
    pub note: String,
}

/// A row of the highlight list; `top` is in points from the page's top.
#[derive(Serialize)]
pub struct Listed {
    pub page: i32,
    pub id: i32,
    pub top: f32,
    pub text: String,
    pub note: String,
}

/// The characters whose middle lies inside one of the quads.
fn covered(lines: &[Line], quads: &[[f32; 6]]) -> String {
    let mut out = String::new();
    for &[ulx, uly, urx, ury, llx, lly] in quads {
        let (xs, ys) = ([ulx, urx, llx, urx + llx - ulx], [uly, ury, lly, ury + lly - uly]);
        let inside = |v: f32, all: [f32; 4]| all.iter().any(|&a| a <= v) && all.iter().any(|&a| a >= v);
        for line in lines {
            out.extend(line.text.chars().zip(&line.quads).filter_map(|(c, q)| {
                (inside((q[2] + q[4]) / 2.0, xs) && inside((q[3] + q[5]) / 2.0, ys)).then_some(c)
            }));
            out.push(' ');
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn hash(bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    hasher.write(bytes);
    hasher.finish()
}

fn load(bytes: &[u8]) -> Result<PdfDocument, mupdf::Error> {
    // SAFETY: `Pdf` keeps the bytes, unchanged, for as long as the document.
    let doc = unsafe { Document::from_shared_bytes(bytes, "pdf") }?;
    PdfDocument::try_from(doc)
}

fn quad6(q: Quad, x: f32, y: f32) -> [f32; 6] {
    [q.ul.x - x, q.ul.y - y, q.ur.x - x, q.ur.y - y, q.ll.x - x, q.ll.y - y]
}

fn find(page: &PdfPage, id: i32) -> Result<PdfAnnotation, String> {
    page.annotations().find(|a| a.xref().ok() == Some(id)).ok_or_else(|| "Highlight not found".into())
}

/// Writes through a temporary file next to `path`, returning what was written.
fn write_beside(path: &str, fill: impl FnOnce(&str) -> Result<(), String>) -> Result<(String, Vec<u8>), String> {
    let tmp = format!("{path}.folium-tmp");
    let written = fill(&tmp).and_then(|_| {
        let file = fs::OpenOptions::new().write(true).open(&tmp).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        fs::read(&tmp).map_err(|e| e.to_string())
    });
    match written {
        Ok(bytes) => Ok((tmp, bytes)),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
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
        let bytes = fs::read(path).map_err(|e| e.to_string())?;
        let doc = load(&bytes).map_err(|e| e.to_string())?;
        if doc.needs_password().map_err(|e| e.to_string())? {
            return Err("Password-protected PDF: not supported".into());
        }
        let disk = hash(&bytes);
        Ok(Pdf { doc, bytes, path: path.into(), disk, dirty: false, refs: 1 })
    }

    /// Whether `path` names the same file; Windows file names ignore case.
    pub fn is_at(&self, path: &str) -> bool {
        self.path.to_lowercase() == path.to_lowercase()
    }

    pub fn marks(&self, page: i32) -> Result<Vec<Mark>, mupdf::Error> {
        let page = self.doc.load_pdf_page(page)?;
        let origin = page.bounds()?;
        let mut marks = Vec::new();
        for annot in page.annotations() {
            if annot.r#type()? != PdfAnnotationType::Highlight {
                continue;
            }
            marks.push(Mark {
                id: annot.xref()?,
                quads: annot.quad_points()?.into_iter().map(|q| quad6(q, origin.x0, origin.y0)).collect(),
                note: annot.contents()?.unwrap_or_default().replace("\r\n", "\n").replace('\r', "\n"),
            });
        }
        Ok(marks)
    }

    /// Every highlight in reading order.
    pub fn list(&self) -> Result<Vec<Listed>, mupdf::Error> {
        let mut list = Vec::new();
        for page in 0..self.doc.page_count()? {
            let marks = self.marks(page)?;
            if marks.is_empty() {
                continue;
            }
            let lines = self.text(page)?;
            let from = list.len();
            list.extend(marks.into_iter().map(|m| Listed {
                page,
                id: m.id,
                top: m.quads.iter().map(|q| q[1]).fold(f32::MAX, f32::min),
                text: covered(&lines, &m.quads),
                note: m.note,
            }));
            list[from..].sort_by(|a, b| a.top.total_cmp(&b.top));
        }
        Ok(list)
    }

    pub fn highlight(&mut self, page: i32, quads: &[[f32; 6]], note: &str) -> Result<(), mupdf::Error> {
        let mut page = self.doc.load_pdf_page(page)?;
        let origin = page.bounds()?;
        let quads: Vec<Quad> = quads
            .iter()
            .map(|&[ulx, uly, urx, ury, llx, lly]| {
                let at = |x: f32, y: f32| Point { x: x + origin.x0, y: y + origin.y0 };
                Quad { ul: at(ulx, uly), ur: at(urx, ury), ll: at(llx, lly), lr: at(urx + llx - ulx, ury + lly - uly) }
            })
            .collect();
        let mut annot = page.add_highlight_annotation(mupdf::pdf::AnnotationQuadPoints::new(quads))?;
        annot.set_color(AnnotationColor::Rgb { red: 0.4, green: 0.9, blue: 0.4 })?;
        if !note.is_empty() {
            annot.set_contents(note)?;
        }
        annot.update()?;
        self.dirty = true;
        Ok(())
    }

    pub fn set_note(&mut self, page: i32, id: i32, note: &str) -> Result<(), String> {
        let page = self.doc.load_pdf_page(page).map_err(|e| e.to_string())?;
        let mut annot = find(&page, id)?;
        annot.set_contents(note).and_then(|_| annot.update()).map_err(|e| e.to_string())?;
        self.dirty = true;
        Ok(())
    }

    pub fn delete(&mut self, page: i32, id: i32) -> Result<(), String> {
        let mut page = self.doc.load_pdf_page(page).map_err(|e| e.to_string())?;
        let annot = find(&page, id)?;
        page.delete_annotation(annot).map_err(|e| e.to_string())?;
        self.dirty = true;
        Ok(())
    }

    /// Writes the changes. When the file cannot be replaced they stay in memory. `force` overwrites a file that
    /// another program changed.
    pub fn save(&mut self, force: bool) -> Result<(), String> {
        if !self.dirty {
            return Ok(());
        }
        const REFUSED: &str = "Cannot save: the file is locked or read-only";
        match fs::metadata(&self.path) {
            Ok(meta) if meta.permissions().readonly() => return Err(REFUSED.into()),
            Ok(_) => {
                let current = fs::read(&self.path).map_err(|_| REFUSED)?;
                if !force && hash(&current) != self.disk {
                    return Err(CHANGED.into());
                }
            }
            Err(_) if !force && !Path::new(&self.path).exists() => return Err(CHANGED.into()),
            Err(_) => {}
        }
        let (tmp, bytes) = write_beside(&self.path, |tmp| {
            let mut options = PdfWriteOptions::default();
            if self.doc.can_be_saved_incrementally() {
                // An incremental save appends to what is already there.
                fs::File::create(tmp).and_then(|mut f| f.write_all(&self.bytes)).map_err(|e| e.to_string())?;
                options.set_incremental(true);
            }
            self.doc.save_with_options(tmp, options).map_err(|e| e.to_string())
        })?;
        // Saving changes the document's internal state, so continue from what was written.
        let doc = load(&bytes).map_err(|e| e.to_string())?;
        self.doc = doc;
        self.bytes = bytes;
        if fs::rename(&tmp, &self.path).is_err() {
            let _ = fs::remove_file(&tmp);
            return Err(REFUSED.into());
        }
        self.disk = hash(&self.bytes);
        self.dirty = false;
        Ok(())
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

    /// A private copy of a fixture, so a test may write it.
    fn copy(name: &str) -> String {
        let path = std::env::temp_dir().join(format!("folium-{name}.pdf"));
        let _ = fs::remove_file(&path);
        fs::write(&path, fs::read(fixture("sample-vietnamese.pdf")).unwrap()).unwrap();
        path.to_str().unwrap().into()
    }

    fn first_word(pdf: &Pdf) -> [f32; 6] {
        pdf.text(0).unwrap()[0].quads[0]
    }

    #[test]
    fn highlights_are_written_only_on_save() {
        let path = copy("create");
        let original = fs::read(&path).unwrap();
        let mut pdf = Pdf::open(&path).unwrap();
        let quad = first_word(&pdf);
        pdf.highlight(0, &[quad], "Ghi chú\ndòng hai").unwrap();
        assert!(pdf.dirty);
        assert_eq!(fs::read(&path).unwrap(), original);

        pdf.save(false).unwrap();
        assert!(!pdf.dirty);
        assert!(fs::read(&path).unwrap().starts_with(&original), "saved incrementally");
        let mut pdf = Pdf::open(&path).unwrap();
        let marks = pdf.marks(0).unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!(marks[0].note, "Ghi chú\ndòng hai");
        assert!(marks[0].quads[0].iter().zip(quad).all(|(a, b)| (a - b).abs() < 0.1), "{:?} {quad:?}", marks[0].quads[0]);

        pdf.set_note(0, marks[0].id, "đã sửa").unwrap();
        pdf.save(false).unwrap();
        let mut pdf = Pdf::open(&path).unwrap();
        let marks = pdf.marks(0).unwrap();
        assert_eq!(marks[0].note, "đã sửa");

        pdf.delete(0, marks[0].id).unwrap();
        pdf.save(false).unwrap();
        assert!(Pdf::open(&path).unwrap().marks(0).unwrap().is_empty());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn lists_highlights_in_reading_order_with_their_text() {
        let path = copy("list");
        let mut pdf = Pdf::open(&path).unwrap();
        let lines = pdf.text(0).unwrap();
        let whole = |l: &Line| {
            let (a, b) = (l.quads[0], l.quads[l.quads.len() - 1]);
            [a[0], a[1], b[2], b[3], a[4], a[5]]
        };
        pdf.highlight(0, &[whole(&lines[1])], "hai").unwrap();
        pdf.highlight(0, &[whole(&lines[0])], "").unwrap();
        let list = pdf.list().unwrap();
        let words = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
        assert_eq!(list.iter().map(|m| m.text.clone()).collect::<Vec<_>>(), [words(&lines[0].text), words(&lines[1].text)]);
        assert_eq!((list[1].page, list[1].note.as_str()), (0, "hai"));
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn refused_saves_keep_the_changes() {
        use std::os::windows::fs::OpenOptionsExt;
        let path = copy("locked");
        let mut pdf = Pdf::open(&path).unwrap();
        pdf.highlight(0, &[first_word(&pdf)], "").unwrap();

        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&path, permissions.clone()).unwrap();
        assert!(pdf.save(false).unwrap_err().contains("read-only"));
        permissions.set_readonly(false);
        fs::set_permissions(&path, permissions).unwrap();

        // Shared for reading only, as other readers hold a file.
        let lock = fs::OpenOptions::new().read(true).share_mode(1).open(&path).unwrap();
        assert!(pdf.save(false).unwrap_err().contains("locked"));
        assert!(pdf.dirty);
        assert_eq!(pdf.marks(0).unwrap().len(), 1);
        assert!(!Path::new(&format!("{path}.folium-tmp")).exists());
        drop(lock);

        pdf.highlight(0, &[first_word(&pdf)], "").unwrap();
        pdf.save(false).unwrap();
        assert_eq!(Pdf::open(&path).unwrap().marks(0).unwrap().len(), 2);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn asks_before_overwriting_a_changed_file() {
        let path = copy("changed");
        let mut pdf = Pdf::open(&path).unwrap();
        pdf.highlight(0, &[first_word(&pdf)], "").unwrap();
        let mut other = fs::read(&path).unwrap();
        other.extend_from_slice(b"\n% changed elsewhere\n");
        fs::write(&path, &other).unwrap();
        assert_eq!(pdf.save(false).unwrap_err(), CHANGED);
        assert_eq!(fs::read(&path).unwrap(), other);
        pdf.save(true).unwrap();
        assert_eq!(Pdf::open(&path).unwrap().marks(0).unwrap().len(), 1);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn rejects_password_pdf() {
        use mupdf::pdf::Encryption;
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
