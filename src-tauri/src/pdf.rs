mod find;
mod outline;

use std::{
    collections::HashMap,
    fs,
    io::Write,
    ops::{Deref, DerefMut},
    sync::{Arc, mpsc},
    thread,
    time::SystemTime,
};

pub use outline::Item;

use crate::{db::content_hash, files};

use mupdf::{
    Colorspace, DestinationKind, Document, Matrix, Point, Quad, TextPageFlags,
    color::AnnotationColor,
    pdf::{Encryption, PdfAnnotation, PdfAnnotationType, PdfDocument, PdfPage, PdfWriteOptions},
};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

/// The error of opening a file whose password is not known, or not the one given.
pub const LOCKED: &str = "password";

/// Bytes of the longest password MuPDF can write.
const MAX_PASSWORD: usize = 127;

/// Upper bound for one rendered page, so a huge page or zoom cannot exhaust memory.
const MAX_PIXELS: f32 = 32_000_000.0;

/// A password. The frontend only gets the number: the password itself stays out of drafts, the database and messages.
#[derive(Clone)]
pub struct Password {
    pub number: usize,
    pub text: String,
}

/// What a file holds and the password it needs, if it has one.
pub struct Content {
    pub bytes: Vec<u8>,
    pub password: Option<Password>,
}

/// The document of one tab, held in memory, so no file handle keeps the file from being replaced.
pub struct Pdf {
    // Dropped before `data`, which it reads from.
    doc: PdfDocument,
    data: Arc<Content>,
    path: String,
    /// What the file held when last read or written, shared by the tabs on it. `data` is ahead of it after a save that
    /// could not replace the file.
    file: Arc<Content>,
    /// The password the next save gives the file.
    protection: Option<Password>,
    /// Width and height of every page, in points.
    pub pages: Vec<[f32; 2]>,
    pub dirty: bool,
    /// A tab has it; one loaded ahead still waits for its tab.
    pub taken: bool,
    /// What another tab saved, until `rebase` goes on from it.
    next: Option<Box<Pdf>>,
}

/// A change of a tab to one highlight. `object` is its number in the file, none for a new one; without `note` it is
/// deleted.
#[derive(Deserialize)]
pub struct Edit {
    pub object: Option<i32>,
    pub page: i32,
    pub quads: Vec<[f32; 6]>,
    pub note: Option<String>,
}

/// Tells later whether a file still starts with what it held before.
#[derive(Serialize, Deserialize, Debug)]
pub struct Stamp {
    pub size: usize,
    pub hash: String,
}

impl Stamp {
    pub fn of(bytes: &[u8]) -> Stamp {
        Stamp { size: bytes.len(), hash: content_hash(bytes) }
    }
}

/// What the file holds, for a tab to merge its changes with.
#[derive(Serialize)]
pub struct Incoming {
    pub pages: Vec<[f32; 2]>,
    /// Those on the pages asked for.
    pub marks: Vec<PageMark>,
    pub outline: Vec<Item>,
    /// What the tab started from was only appended to, so every object kept its number.
    #[serde(rename = "sameObjects")]
    pub same_objects: bool,
    /// The number of its password.
    pub password: Option<usize>,
}

#[derive(Serialize)]
pub struct PageMark {
    pub page: i32,
    #[serde(flatten)]
    pub mark: Mark,
}

/// A highlight; `quads` as in `Line`.
#[derive(Serialize)]
pub struct Mark {
    pub id: i32,
    pub quads: Vec<[f32; 6]>,
    pub note: String,
}

/// A row of the highlight list; `rect` is its bounding box `[left, top, right, bottom]` in points from the page's
/// top left.
#[derive(Serialize)]
pub struct Listed {
    pub page: i32,
    pub id: i32,
    pub rect: [f32; 4],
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

fn bounds(quads: &[[f32; 6]]) -> [f32; 4] {
    quads.iter().fold([f32::MAX, f32::MAX, f32::MIN, f32::MIN], |r, &[ulx, uly, urx, ury, llx, lly]| {
        let xs = [ulx, urx, llx, urx + llx - ulx];
        let ys = [uly, ury, lly, ury + lly - uly];
        [
            xs.into_iter().fold(r[0], f32::min),
            ys.into_iter().fold(r[1], f32::min),
            xs.into_iter().fold(r[2], f32::max),
            ys.into_iter().fold(r[3], f32::max),
        ]
    })
}

/// Opens a document with the first of these passwords that fits, and returns that one if it needs any.
fn load(bytes: &[u8], passwords: &[&str]) -> Result<(PdfDocument, Option<String>), String> {
    // SAFETY: `Pdf` keeps the bytes, unchanged, for as long as the document.
    let doc = unsafe { Document::from_shared_bytes(bytes, "pdf") }.map_err(|e| e.to_string())?;
    let mut doc = PdfDocument::try_from(doc).map_err(|e| e.to_string())?;
    // Never asked again once the document is open: it tries an empty password, which locks it.
    if !doc.needs_password().map_err(|e| e.to_string())? {
        return Ok((doc, None));
    }
    for password in passwords {
        // Apps differ in whether they normalize what is typed.
        for text in [password.to_string(), password.nfkc().collect()] {
            if doc.authenticate(&text).unwrap_or(false) {
                return Ok((doc, Some(text)));
            }
        }
    }
    Err(LOCKED.into())
}

/// Opens a document that must have exactly this password, or none.
fn load_with(bytes: &[u8], password: Option<&Password>) -> Result<PdfDocument, String> {
    let (doc, needed) = load(bytes, password.map(|p| p.text.as_str()).as_slice())?;
    if needed.is_some() == password.is_some() { Ok(doc) } else { Err(LOCKED.into()) }
}

fn page_sizes(doc: &PdfDocument) -> Result<Vec<[f32; 2]>, mupdf::Error> {
    (0..doc.page_count()?)
        .map(|i| {
            let r = doc.load_page(i)?.bounds()?;
            Ok([r.x1 - r.x0, r.y1 - r.y0])
        })
        .collect()
}

fn quad6(q: Quad, x: f32, y: f32) -> [f32; 6] {
    [q.ul.x - x, q.ul.y - y, q.ur.x - x, q.ur.y - y, q.ll.x - x, q.ll.y - y]
}

fn find(page: &PdfPage, id: i32) -> Result<PdfAnnotation, String> {
    page.annotations().find(|a| a.xref().ok() == Some(id)).ok_or_else(|| "Highlight not found".into())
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
        Pdf::open_beside(path, &mut Docs::default(), None)
    }

    /// Opens a file for a tab, sharing its bytes with the tabs on it. A password it needs is the one `typed` or one that
    /// it had before; when neither fits this fails with `LOCKED`.
    pub fn open_beside(path: &str, docs: &mut Docs, typed: Option<&str>) -> Result<Pdf, String> {
        let bytes = fs::read(path).map_err(|e| e.to_string())?;
        if let Some(twin) = docs.tabs.values().find(|pdf| pdf.is_at(path) && pdf.file.bytes == bytes) {
            return Pdf::load(path, twin.file.clone());
        }
        let known = docs.passwords.iter().rev().filter(|(of, _)| is_same(of, path)).map(|(_, p)| p.text.as_str());
        let (doc, needed) = load(&bytes, &typed.into_iter().chain(known).collect::<Vec<_>>())?;
        let password = needed.map(|text| docs.remember(path, text));
        Pdf::with(doc, path, Arc::new(Content { bytes, password }))
    }

    fn load(path: &str, file: Arc<Content>) -> Result<Pdf, String> {
        Pdf::with(load_with(&file.bytes, file.password.as_ref())?, path, file)
    }

    /// The document must have been opened from the bytes of `file`.
    fn with(doc: PdfDocument, path: &str, file: Arc<Content>) -> Result<Pdf, String> {
        let pages = page_sizes(&doc).map_err(|e| e.to_string())?;
        let protection = file.password.clone();
        let data = file.clone();
        Ok(Pdf { doc, data, path: path.into(), file, protection, pages, dirty: false, taken: false, next: None })
    }

    pub fn file(&self) -> Arc<Content> {
        self.file.clone()
    }

    /// The number of the password the file has.
    pub fn password(&self) -> Option<usize> {
        self.file.password.as_ref().map(|p| p.number)
    }

    /// Gives the file this password at the next save, or none.
    pub fn protect(&mut self, password: Option<Password>) {
        self.dirty |= password.as_ref().map(|p| p.number) != self.password();
        self.protection = password;
    }

    /// Loads what the file holds after a save by another tab, for `rebase`. None when this tab has it already.
    pub fn follow(&mut self, file: Arc<Content>, pages: &[i32], outline: bool) -> Result<Option<Incoming>, String> {
        if Arc::ptr_eq(&self.file, &file) || self.file.bytes == file.bytes {
            return Ok(None);
        }
        let next = Pdf::load(&self.path, file)?;
        let incoming = next.incoming(pages, outline, next.file.bytes.starts_with(&self.file.bytes))?;
        self.next = Some(Box::new(next));
        Ok(Some(incoming))
    }

    /// What the file holds, for a tab that wakes up with changes made when it was as `since` says.
    pub fn wake(&self, since: &Stamp, pages: &[i32], outline: bool) -> Result<Incoming, String> {
        let before = self.file.bytes.get(..since.size);
        self.incoming(pages, outline, before.is_some_and(|before| content_hash(before) == since.hash))
    }

    fn incoming(&self, pages: &[i32], outline: bool, same_objects: bool) -> Result<Incoming, String> {
        let mut marks = Vec::new();
        for &page in pages.iter().filter(|&&page| (page as usize) < self.pages.len()) {
            let found = self.marks(page).map_err(|e| e.to_string())?;
            marks.extend(found.into_iter().map(|mark| PageMark { page, mark }));
        }
        let outline = if outline { self.outline()? } else { Vec::new() };
        Ok(Incoming { pages: self.pages.clone(), marks, outline, same_objects, password: self.password() })
    }

    /// Starts again from what the file holds, after `follow` from what that found, with only these changes on top.
    /// Returns the object each one is now, none for a deleted highlight.
    pub fn rebase(&mut self, edits: &[Edit]) -> Result<Vec<Option<i32>>, String> {
        let mut next = match self.next.take() {
            Some(next) => *next,
            None => Pdf::load(&self.path, self.file.clone())?,
        };
        let mut objects = Vec::with_capacity(edits.len());
        for Edit { object, page, quads, note } in edits {
            objects.push(match (object, note) {
                (Some(id), Some(note)) => next.set_note(*page, *id, note).map(|_| Some(*id))?,
                (Some(id), None) => next.delete(*page, *id).map(|_| None)?,
                (None, Some(note)) => Some(next.highlight(*page, quads, note).map_err(|e| e.to_string())?),
                (None, None) => None,
            });
        }
        next.taken = self.taken;
        *self = next;
        Ok(objects)
    }

    /// Whether it is the document of this file.
    pub fn is_at(&self, path: &str) -> bool {
        is_same(&self.path, path)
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
            let from = list.len();
            list.extend(self.marks(page)?.into_iter().map(|m| Listed {
                page,
                id: m.id,
                rect: bounds(&m.quads),
                note: m.note,
            }));
            list[from..].sort_by(|a, b| a.rect[1].total_cmp(&b.rect[1]).then(a.rect[0].total_cmp(&b.rect[0])));
        }
        Ok(list)
    }

    /// The highlighted text of each highlight of a page, by its id.
    pub fn highlight_texts(&self, page: i32) -> Result<HashMap<i32, String>, mupdf::Error> {
        let lines = self.text(page)?;
        Ok(self.marks(page)?.into_iter().map(|m| (m.id, covered(&lines, &m.quads))).collect())
    }

    /// The words under these quads.
    pub fn passage(&self, page: i32, quads: &[[f32; 6]]) -> Result<String, mupdf::Error> {
        Ok(covered(&self.text(page)?, quads))
    }

    /// Returns the object number of the new highlight.
    pub fn highlight(&mut self, page: i32, quads: &[[f32; 6]], note: &str) -> Result<i32, mupdf::Error> {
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
        annot.xref()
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
        let checked = files::check_writable(&self.path, force, |current| *current == *self.file.bytes)?;
        self.write(&self.path.clone(), checked)
    }

    /// Writes the document with its changes to another file, also over an existing one, which is its file from then on.
    /// When that fails it stays with its old file.
    pub fn save_as(&mut self, path: &str) -> Result<(), String> {
        let checked = files::check_writable(path, true, |_| true)?;
        self.write(path, checked)?;
        self.path = path.into();
        Ok(())
    }

    /// `checked` as `files::replace` takes it.
    fn write(&mut self, path: &str, checked: Option<SystemTime>) -> Result<(), String> {
        let number = |password: &Option<Password>| password.as_ref().map(|p| p.number);
        let keep = number(&self.protection) == number(&self.data.password);
        let mut options = PdfWriteOptions::default();
        match &self.protection {
            _ if keep => options.set_encryption(Encryption::Keep),
            Some(Password { text, .. }) => {
                options.set_encryption(Encryption::Aes256).set_user_password(text).set_owner_password(text)
            }
            None => options.set_encryption(Encryption::None),
        };
        if !keep {
            self.drop_protection().map_err(|e| e.to_string())?;
        }
        let (tmp, bytes) = files::write_beside(path, |tmp| {
            if keep && (!self.dirty || self.doc.can_be_saved_incrementally()) {
                // An incremental save appends to what is already there.
                fs::File::create(tmp).and_then(|mut f| f.write_all(&self.data.bytes)).map_err(|e| e.to_string())?;
                if !self.dirty {
                    return Ok(());
                }
                options.set_incremental(true);
            }
            self.doc.save_with_options(tmp, options).map_err(|e| e.to_string())
        })?;
        // Saving changes the document's internal state, so continue from what was written. This also proves, before the
        // file is replaced, that it opens with the password it should have.
        let written = load_with(&bytes, self.protection.as_ref()).ok();
        let whole = |doc: &PdfDocument| doc.page_count().is_ok_and(|count| count as usize == self.pages.len());
        self.doc = written.filter(whole).ok_or_else(|| {
            let _ = fs::remove_file(&tmp);
            "Cannot save: what was written does not open again"
        })?;
        self.data = Arc::new(Content { bytes, password: self.protection.clone() });
        files::replace(&tmp, path, checked)?;
        self.file = self.data.clone();
        self.dirty = false;
        Ok(())
    }

    /// Takes out what the file says of the password it had, when that is an object: a full save would write it too.
    fn drop_protection(&mut self) -> Result<(), mupdf::Error> {
        match self.doc.trailer()?.get_dict("Encrypt")?.map(|encrypt| encrypt.as_indirect()).transpose()? {
            Some(object) if object != 0 => self.doc.delete_object(object),
            _ => Ok(()),
        }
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

/// Whether both paths name the same file; Windows file names ignore case.
fn is_same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// The open documents, and until the app quits the passwords of each file.
#[derive(Default)]
pub struct Docs {
    tabs: HashMap<u32, Pdf>,
    /// By path, the last one of a file being its newest. The same password always has the same number.
    passwords: Vec<(String, Password)>,
}

impl Deref for Docs {
    type Target = HashMap<u32, Pdf>;

    fn deref(&self) -> &Self::Target {
        &self.tabs
    }
}

impl DerefMut for Docs {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.tabs
    }
}

impl Docs {
    fn remember(&mut self, path: &str, text: String) -> Password {
        let known = self.passwords.iter().find(|(_, p)| p.text == text).map(|(_, p)| p.number);
        let password = Password { number: known.unwrap_or(self.passwords.len()), text };
        self.passwords.retain(|(of, p)| !(is_same(of, path) && p.number == password.number));
        self.passwords.push((path.into(), password.clone()));
        password
    }

    /// Takes a new password for the file of a tab, which gets it when the tab saves. Returns its number.
    pub fn new_password(&mut self, id: u32, typed: &str) -> Result<usize, String> {
        // As the PDF standard wants it, so that it is the same however its accents were typed.
        let text: String = typed.nfkc().collect();
        if text.len() > MAX_PASSWORD {
            return Err(format!("Too long: at most {MAX_PASSWORD} characters, fewer with accents"));
        }
        if text.contains(char::is_control) {
            return Err("Not possible: it has a character that cannot be typed".into());
        }
        let path = self.get(&id).ok_or("closed")?.path.clone();
        Ok(self.remember(&path, text).number)
    }

    /// Saves the document of a tab as another file, whose password is then known too.
    pub fn save_as(&mut self, id: u32, path: &str) -> Result<(), String> {
        let pdf = self.get_mut(&id).ok_or("closed")?;
        pdf.save_as(path)?;
        if let Some(password) = pdf.file.password.clone() {
            self.remember(path, password.text);
        }
        Ok(())
    }

    pub fn password(&self, number: usize) -> Result<&Password, String> {
        self.passwords.iter().find(|(_, p)| p.number == number).map(|(_, p)| p).ok_or("Password not known".into())
    }
}

type Job = Box<dyn FnOnce(&mut Docs) + Send>;

/// MuPDF objects stay on one thread; everything else sends it jobs.
#[derive(Clone)]
pub struct PdfThread(mpsc::Sender<Job>);

impl PdfThread {
    pub fn spawn() -> Self {
        let (tx, rx) = mpsc::channel::<Job>();
        thread::spawn(move || {
            let mut docs = Docs::default();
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
    use std::path::Path;

    use super::*;
    use crate::files::CHANGED;

    fn fixture(name: &str) -> String {
        format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))
    }

    #[test]
    fn opens_and_sizes_pages() {
        let sizes = Pdf::open(&fixture("sample-one-page.pdf")).unwrap().pages;
        assert_eq!(sizes.len(), 1);
        assert!(sizes.iter().all(|[w, h]| *w > 0.0 && *h > 0.0));
    }

    #[test]
    fn render_size_follows_scale() {
        let pdf = Pdf::open(&fixture("sample-vietnamese.pdf")).unwrap();
        let [w, h] = pdf.pages[0];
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
        let [w, h] = pdf.pages[0];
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
    fn lists_highlights_in_reading_order_and_deletes_one() {
        let path = copy("list");
        let mut pdf = Pdf::open(&path).unwrap();
        let lines = pdf.text(0).unwrap();
        let whole = |l: &Line| {
            let (a, b) = (l.quads[0], l.quads[l.quads.len() - 1]);
            [a[0], a[1], b[2], b[3], a[4], a[5]]
        };
        pdf.highlight(0, &[whole(&lines[1])], "hai").unwrap();
        // On one line, the right one made first.
        pdf.highlight(0, &[lines[0].quads[3]], "").unwrap();
        pdf.highlight(0, &[lines[0].quads[0]], "").unwrap();
        let words = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
        let letter = |i: usize| words(&lines[0].text.chars().nth(i).unwrap().to_string());
        let texts = |pdf: &Pdf| {
            let texts = pdf.highlight_texts(0).unwrap();
            pdf.list().unwrap().iter().map(|m| texts[&m.id].clone()).collect::<Vec<_>>()
        };
        assert_eq!(texts(&pdf), [letter(0), letter(3), words(&lines[1].text)]);
        let list = pdf.list().unwrap();
        assert_eq!((list[2].page, list[2].note.as_str()), (0, "hai"));

        pdf.delete(0, list[1].id).unwrap();
        pdf.save(false).unwrap();
        assert_eq!(texts(&Pdf::open(&path).unwrap()), [letter(0), words(&lines[1].text)]);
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

        // What is in memory now was never written: the file must still be told apart from a changed one.
        let original = fs::read(&path).unwrap();
        fs::write(&path, [&original[..], b"\n% changed elsewhere\n"].concat()).unwrap();
        assert_eq!(pdf.save(false).unwrap_err(), CHANGED);
        fs::write(&path, original).unwrap();

        pdf.highlight(0, &[first_word(&pdf)], "").unwrap();
        pdf.save(false).unwrap();
        assert_eq!(Pdf::open(&path).unwrap().marks(0).unwrap().len(), 2);
        fs::remove_file(path).unwrap();
    }

    fn edit(object: Option<i32>, quads: &[[f32; 6]], note: Option<&str>) -> Edit {
        Edit { object, page: 0, quads: quads.into(), note: note.map(Into::into) }
    }

    /// The highlights of the first page as `number:note`.
    fn notes(pdf: &Pdf) -> Vec<String> {
        pdf.marks(0).unwrap().iter().map(|m| format!("{}:{}", m.id, m.note)).collect()
    }

    #[test]
    fn a_tab_goes_on_from_what_another_one_saved() {
        let path = copy("two-tabs");
        let mut docs = Docs::default();
        let word = |pdf: &Pdf, i: usize| pdf.text(0).unwrap()[0].quads[i];
        for id in 0..2 {
            let pdf = Pdf::open_beside(&path, &mut docs, None).unwrap();
            docs.insert(id, pdf);
        }
        let (mut one, mut two) = (docs.remove(&0).unwrap(), docs.remove(&1).unwrap());
        assert!(Arc::ptr_eq(&one.file, &two.file), "one copy of the bytes");
        let quads = [word(&one, 0), word(&one, 3)];
        let first = one.highlight(0, &quads[..1], "one").unwrap();
        assert_eq!(two.highlight(0, &quads[1..], "two").unwrap(), first, "both use the next free number");
        assert_eq!(two.marks(0).unwrap().len(), 1, "nothing is seen before a save");
        one.save(false).unwrap();

        let incoming = two.follow(one.file(), &[0], false).unwrap().unwrap();
        assert!(incoming.same_objects);
        assert_eq!((incoming.marks.len(), incoming.marks[0].mark.id), (1, first));
        assert_eq!(notes(&two), [format!("{first}:two")], "until it goes on from there");
        let ids = two.rebase(&[edit(None, &quads[1..], Some("two")), edit(Some(first), &[], Some("changed"))]).unwrap();
        assert_ne!(ids[0], Some(first));
        assert_eq!(notes(&two), [format!("{first}:changed"), format!("{}:two", ids[0].unwrap())]);
        assert!(two.dirty && Arc::ptr_eq(&one.file, &two.file));
        assert!(two.follow(one.file(), &[0], false).unwrap().is_none(), "nothing new");
        two.save(false).unwrap();
        assert_eq!(notes(&Pdf::open(&path).unwrap()), notes(&two));

        // The first one has no changes left and takes over a deletion.
        two.delete(0, first).unwrap();
        two.save(false).unwrap();
        one.follow(two.file(), &[], true).unwrap().unwrap();
        assert_eq!(one.rebase(&[]).unwrap(), []);
        assert_eq!(notes(&one), notes(&two));
        assert!(!one.dirty);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn saving_keeps_the_object_numbers() {
        for full in [false, true] {
            let path = copy(if full { "numbers-full" } else { "numbers" });
            if full {
                // A file without a usable cross-reference table is repaired and cannot be appended to.
                let text = fs::read(&path).unwrap();
                let at = text.windows(9).rposition(|w| w == b"startxref").unwrap();
                fs::write(&path, &text[..at]).unwrap();
            }
            let mut pdf = Pdf::open(&path).unwrap();
            assert_eq!(pdf.doc.can_be_saved_incrementally(), !full);
            let quad = first_word(&pdf);
            let ids = ["a", "b", "c"].map(|note| pdf.highlight(0, &[quad], note).unwrap());
            pdf.set_outline(&[Item { title: "x".into(), page: Some(0), ..Item::default() }]).unwrap();
            let entry = pdf.outline().unwrap()[0].id;
            pdf.delete(0, ids[1]).unwrap();
            pdf.save(false).unwrap();
            let mut pdf = Pdf::open(&path).unwrap();
            assert_eq!(notes(&pdf), [format!("{}:a", ids[0]), format!("{}:c", ids[2])]);
            assert_eq!(pdf.outline().unwrap()[0].id, entry);
            pdf.set_note(0, ids[2], "d").unwrap();
            pdf.save(false).unwrap();
            assert_eq!(notes(&Pdf::open(&path).unwrap()), [format!("{}:a", ids[0]), format!("{}:d", ids[2])]);
            fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn a_waking_tab_knows_whether_the_file_was_only_appended_to() {
        let path = copy("stamp");
        let mut pdf = Pdf::open(&path).unwrap();
        let stamp = Stamp::of(&pdf.file().bytes);
        assert!(pdf.wake(&stamp, &[0], true).unwrap().same_objects);
        pdf.highlight(0, &[first_word(&pdf)], "new").unwrap();
        pdf.save(false).unwrap();
        let incoming = Pdf::open(&path).unwrap().wake(&stamp, &[0, 99], true).unwrap();
        assert!(incoming.same_objects);
        assert_eq!(incoming.marks.len(), 1, "a page that is gone has none");
        let other = Pdf::open(&fixture("sample-one-page.pdf")).unwrap();
        assert!(!other.wake(&stamp, &[0], true).unwrap().same_objects);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_refused_save_can_be_undone_by_rebasing() {
        let path = copy("refused-rebase");
        let mut pdf = Pdf::open(&path).unwrap();
        let quad = first_word(&pdf);
        pdf.highlight(0, &[quad], "").unwrap();
        let original = fs::read(&path).unwrap();
        fs::write(&path, [&original[..], b"\n% changed elsewhere\n"].concat()).unwrap();
        assert_eq!(pdf.save(false).unwrap_err(), CHANGED);
        pdf.rebase(&[edit(None, &[quad], Some("kept"))]).unwrap();
        assert!(pdf.dirty);
        fs::write(&path, &original).unwrap();
        pdf.save(false).unwrap();
        assert!(fs::read(&path).unwrap().starts_with(&original));
        assert_eq!(Pdf::open(&path).unwrap().marks(0).unwrap()[0].note, "kept");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_change_that_cannot_be_made_leaves_the_tab_as_it_was() {
        let path = copy("failed-rebase");
        let mut pdf = Pdf::open(&path).unwrap();
        pdf.highlight(0, &[first_word(&pdf)], "mine").unwrap();
        let before = notes(&pdf);
        assert!(pdf.rebase(&[edit(Some(1), &[], Some("no highlight"))]).is_err());
        assert!(pdf.rebase(&[Edit { page: 99, ..edit(None, &[], Some("no page")) }]).is_err());
        assert_eq!(notes(&pdf), before);
        assert!(pdf.dirty);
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

    /// A copy of a fixture that this password protects.
    fn protected(name: &str, password: &str) -> String {
        let path = copy(name);
        let (mut docs, id) = opened(&path, None);
        protect(&mut docs, id, Some(password));
        path
    }

    fn opened(path: &str, password: Option<&str>) -> (Docs, u32) {
        let mut docs = Docs::default();
        let pdf = Pdf::open_beside(path, &mut docs, password).unwrap();
        docs.insert(1, pdf);
        (docs, 1)
    }

    /// Sets or removes the password of a document and saves it.
    fn protect(docs: &mut Docs, id: u32, password: Option<&str>) {
        let password = password.map(|text| {
            let number = docs.new_password(id, text).unwrap();
            docs.password(number).unwrap().clone()
        });
        let pdf = docs.get_mut(&id).unwrap();
        pdf.protect(password);
        assert!(pdf.dirty);
        pdf.save(false).unwrap();
        assert!(!pdf.dirty);
    }

    fn text_of(pdf: &Pdf) -> String {
        pdf.text(0).unwrap().iter().map(|line| line.text.as_str()).collect()
    }

    fn refusal(path: &str, password: Option<&str>) -> String {
        Pdf::open_beside(path, &mut Docs::default(), password).err().unwrap()
    }

    fn contains(bytes: &[u8], part: &str) -> bool {
        bytes.windows(part.len()).any(|w| w == part.as_bytes())
    }

    #[test]
    fn a_protected_file_opens_only_with_its_password() {
        let path = protected("lock-open", "x1");
        assert_eq!(refusal(&path, None), LOCKED);
        for wrong in ["", "X1", "x1 ", "nul\0"] {
            assert_eq!(refusal(&path, Some(wrong)), LOCKED);
        }
        let (mut docs, id) = opened(&path, Some("x1"));
        assert_eq!(text_of(&docs[&id]), text_of(&Pdf::open(&fixture("sample-vietnamese.pdf")).unwrap()));
        assert_eq!(docs[&id].password(), Some(0));

        // Until the app quits it is not asked for again, for this file only.
        docs.remove(&id);
        assert_eq!(Pdf::open_beside(&path.to_uppercase(), &mut docs, None).unwrap().password(), Some(0));
        let other = protected("lock-open-other", "x1");
        assert_eq!(Pdf::open_beside(&other, &mut docs, None).err().unwrap(), LOCKED);
        assert_eq!(Pdf::open_beside(&other, &mut docs, Some("x1")).unwrap().password(), Some(0), "the same one");
        for path in [path, other] {
            fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn saving_keeps_the_password() {
        for full in [false, true] {
            let path = protected(if full { "lock-keep-full" } else { "lock-keep" }, "mật khẩu");
            if full {
                let bytes = fs::read(&path).unwrap();
                // A wrong place for the cross-reference table: the file is repaired and cannot be appended to.
                let at = bytes.windows(9).rposition(|w| w == b"startxref").unwrap();
                fs::write(&path, [&bytes[..at], b"startxref\n1\n%%EOF\n"].concat()).unwrap();
            }
            for round in 1..=3 {
                let before = fs::read(&path).unwrap();
                let (mut docs, id) = opened(&path, Some("mật khẩu"));
                let pdf = docs.get_mut(&id).unwrap();
                assert_eq!(pdf.doc.can_be_saved_incrementally(), !full || round > 1);
                pdf.highlight(0, &[first_word(pdf)], "a secret note").unwrap();
                pdf.set_outline(&[Item { title: "a secret title".into(), page: Some(0), ..Item::default() }]).unwrap();
                assert_eq!(fs::read(&path).unwrap(), before, "nothing is written before a save");
                pdf.save(false).unwrap();
                pdf.set_note(0, pdf.marks(0).unwrap()[0].id, "a secret note again").unwrap();
                pdf.save(false).unwrap();

                assert_eq!(refusal(&path, None), LOCKED);
                assert_eq!(refusal(&path, Some("mat khau")), LOCKED);
                let bytes = fs::read(&path).unwrap();
                assert!(!contains(&bytes, "a secret"));
                let (docs, id) = opened(&path, Some("mật khẩu"));
                assert_eq!(docs[&id].marks(0).unwrap().len(), round);
                assert_eq!(docs[&id].marks(0).unwrap()[0].note, "a secret note again");
                assert_eq!(docs[&id].outline().unwrap()[0].title, "a secret title");
                assert!(text_of(&docs[&id]).contains("Tiếng Việt có dấu"));
            }
            fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn a_password_is_set_changed_and_removed_on_save() {
        let path = copy("lock-set");
        let original = fs::read(&path).unwrap();
        let (mut docs, id) = opened(&path, None);
        let number = docs.new_password(id, "Đường ướt").unwrap();
        let password = docs.password(number).unwrap().clone();
        let pdf = docs.get_mut(&id).unwrap();
        let mark = pdf.highlight(0, &[first_word(pdf)], "kept").unwrap();
        pdf.protect(Some(password));
        assert_eq!(fs::read(&path).unwrap(), original, "nothing is written before a save");
        pdf.save(false).unwrap();
        assert_eq!(pdf.password(), Some(number));
        assert_eq!(refusal(&path, None), LOCKED);
        let bytes = fs::read(&path).unwrap();
        assert!(!bytes.starts_with(&original) && !contains(&bytes, "kept") && !contains(&bytes, "Đường ướt"));

        // However the accents are typed.
        let apart: String = "Đường ướt".nfd().collect();
        for typed in ["Đường ướt", &apart] {
            let (docs, id) = opened(&path, Some(typed));
            assert_eq!(notes(&docs[&id]), [format!("{mark}:kept")]);
        }
        protect(&mut docs, id, Some("other"));
        assert_eq!(refusal(&path, Some("Đường ướt")), LOCKED);
        assert_eq!(notes(&opened(&path, Some("other")).0[&id]), [format!("{mark}:kept")]);

        docs.get_mut(&id).unwrap().set_note(0, mark, "changed too").unwrap();
        protect(&mut docs, id, None);
        assert_eq!(docs[&id].password(), None);
        assert_eq!(notes(&Pdf::open(&path).unwrap()), [format!("{mark}:changed too")]);
        assert!(!contains(&fs::read(&path).unwrap(), "/Encrypt"));
        docs.get_mut(&id).unwrap().set_note(0, mark, "last").unwrap();
        docs.get_mut(&id).unwrap().save(false).unwrap();
        assert_eq!(notes(&Pdf::open(&path).unwrap()), [format!("{mark}:last")]);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn saved_as_another_file_the_old_one_stays_as_it_was() {
        let (path, to) = (copy("as-from"), copy("as-to").to_uppercase());
        let original = fs::read(&path).unwrap();
        fs::write(&to, "another file").unwrap();
        let (mut docs, id) = opened(&path, None);
        docs.save_as(id, &to).unwrap();
        assert_eq!(fs::read(&to).unwrap(), original, "without changes it is a copy");

        let pdf = docs.get_mut(&id).unwrap();
        pdf.highlight(0, &[first_word(pdf)], "one").unwrap();
        pdf.set_outline(&[Item { title: "Mục".into(), page: Some(0), ..Item::default() }]).unwrap();
        docs.save_as(id, &path.replace("as-from", "as-third")).unwrap();
        assert_eq!(fs::read(&to).unwrap(), original);
        let third = path.replace("as-from", "as-third");
        let read = Pdf::open(&third).unwrap();
        assert_eq!((read.marks(0).unwrap()[0].note.as_str(), read.outline().unwrap()[0].title.as_str()), ("one", "Mục"));

        // From then on it is the file of the tab.
        let pdf = docs.get_mut(&id).unwrap();
        assert!(!pdf.dirty && pdf.is_at(&third));
        pdf.highlight(0, &[pdf.text(0).unwrap()[0].quads[3]], "two").unwrap();
        pdf.save(false).unwrap();
        assert_eq!(Pdf::open(&third).unwrap().marks(0).unwrap().len(), 2);
        assert_eq!((fs::read(&path).unwrap(), fs::read(&to).unwrap()), (original.clone(), original));
        for path in [path, to, third] {
            fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn saved_as_another_file_it_keeps_its_password() {
        let path = protected("as-lock", "mật khẩu");
        let original = fs::read(&path).unwrap();
        let to = path.replace("as-lock", "as-lock-to");
        for changed in [false, true] {
            let (mut docs, id) = opened(&path, Some("mật khẩu"));
            let pdf = docs.get_mut(&id).unwrap();
            if changed {
                pdf.highlight(0, &[first_word(pdf)], "a secret note").unwrap();
            }
            docs.save_as(id, &to).unwrap();
            assert_eq!(refusal(&to, None), LOCKED);
            assert!(!contains(&fs::read(&to).unwrap(), "a secret"));
            assert_eq!(opened(&to, Some("mật khẩu")).0[&1].marks(0).unwrap().len(), usize::from(changed));
            docs.remove(&id);
            assert_eq!(Pdf::open_beside(&to, &mut docs, None).unwrap().password(), Some(0), "not asked for again");
            assert_eq!(fs::read(&path).unwrap(), original);
        }

        // An unsaved new password, or none, goes to the new file only.
        for wanted in [Some("new"), None] {
            let (mut docs, id) = opened(&path, Some("mật khẩu"));
            let number = wanted.map(|text| docs.new_password(id, text).unwrap());
            let password = number.map(|number| docs.password(number).unwrap().clone());
            docs.get_mut(&id).unwrap().protect(password);
            docs.save_as(id, &to).unwrap();
            assert_eq!(docs[&id].password(), number);
            assert!(text_of(&opened(&to, wanted).0[&1]).contains("Tiếng Việt"));
            assert_eq!(Pdf::open(&to).err(), wanted.map(|_| LOCKED.to_string()));
            assert_eq!(fs::read(&path).unwrap(), original);
        }
        for path in [path, to] {
            fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn a_refused_save_as_changes_nothing() {
        use std::os::windows::fs::OpenOptionsExt;
        let path = protected("as-refused", "old");
        let to = copy("as-refused-to");
        let (original, target) = (fs::read(&path).unwrap(), fs::read(&to).unwrap());
        let (mut docs, id) = opened(&path, Some("old"));
        let quad = first_word(&docs[&id]);
        docs.get_mut(&id).unwrap().highlight(0, &[quad], "kept").unwrap();
        let held = fs::OpenOptions::new().read(true).share_mode(1).open(&to).unwrap();
        assert_eq!(docs.save_as(id, &to).unwrap_err(), files::REFUSED);
        assert!(docs.save_as(id, "C:\\no such folder\\a.pdf").is_err());
        drop(held);
        assert_eq!((fs::read(&path).unwrap(), fs::read(&to).unwrap()), (original.clone(), target));
        assert!(!Path::new(&format!("{to}.folium-tmp")).exists());

        // The app starts again from the file with the changes, which can then be saved to the old one.
        let pdf = docs.get_mut(&id).unwrap();
        assert!(pdf.is_at(&path) && pdf.dirty);
        pdf.rebase(&[edit(None, &[quad], Some("kept"))]).unwrap();
        assert_eq!(pdf.password(), Some(0));
        pdf.save(false).unwrap();
        assert_eq!(refusal(&path, None), LOCKED);
        assert_eq!(opened(&path, Some("old")).0[&1].marks(0).unwrap()[0].note, "kept");
        for path in [path, to] {
            fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn a_new_password_is_never_cut() {
        let path = copy("lock-long");
        let (mut docs, id) = opened(&path, None);
        for refused in ["a".repeat(128), "ề".repeat(43), "a\0b".into()] {
            let error = docs.new_password(id, &refused).unwrap_err();
            assert!(!error.contains(&refused));
        }
        let longest = "ề".repeat(42) + "a"; // 127 bytes
        protect(&mut docs, id, Some(&longest));
        assert_eq!(refusal(&path, Some(&longest[..126])), LOCKED);
        opened(&path, Some(&longest));
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_refused_save_leaves_file_and_password_as_they_were() {
        use std::os::windows::fs::OpenOptionsExt;
        // Read by another app: the new file is written, but cannot take the place of this one.
        let hold = |path: &str| fs::OpenOptions::new().read(true).share_mode(1).open(path).unwrap();
        let path = protected("lock-refused", "old");
        let original = fs::read(&path).unwrap();
        let (mut docs, id) = opened(&path, Some("old"));
        let new = docs.new_password(id, "new").unwrap();
        for wanted in [Some(docs.password(new).unwrap().clone()), None] {
            let mut permissions = fs::metadata(&path).unwrap().permissions();
            fs::write(&path, [&original[..], b"\n% changed elsewhere\n"].concat()).unwrap();
            let pdf = docs.get_mut(&id).unwrap();
            pdf.protect(wanted.clone());
            assert_eq!(pdf.save(false).unwrap_err(), CHANGED);
            fs::write(&path, &original).unwrap();
            permissions.set_readonly(true);
            fs::set_permissions(&path, permissions.clone()).unwrap();
            assert!(pdf.save(false).unwrap_err().contains("read-only"));
            permissions.set_readonly(false);
            fs::set_permissions(&path, permissions).unwrap();
            let held = hold(&path);
            assert!(pdf.save(false).unwrap_err().contains("locked"));
            drop(held);
            assert_eq!(fs::read(&path).unwrap(), original);
            assert!(!Path::new(&format!("{path}.folium-tmp")).exists());
            assert_eq!(pdf.password(), Some(0));

            // Started again from the file, as the app does, or saved again as it is.
            pdf.rebase(&[]).unwrap();
            assert!(!pdf.dirty);
            pdf.protect(wanted.clone());
            let held = hold(&path);
            assert!(pdf.save(false).unwrap_err().contains("locked"));
            drop(held);
            pdf.save(false).unwrap();
            let password = wanted.as_ref().map(|p| p.text.as_str());
            assert_eq!(pdf.password(), wanted.as_ref().map(|p| p.number));
            assert!(text_of(&opened(&path, password).0[&id]).contains("Tiếng Việt"));
            assert_eq!(Pdf::open(&path).err(), password.map(|_| LOCKED.to_string()));

            fs::write(&path, &original).unwrap();
            docs = opened(&path, Some("old")).0;
            docs.new_password(id, "new").unwrap();
        }
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_tab_follows_the_password_another_one_saved() {
        let path = copy("lock-tabs");
        let (mut docs, id) = opened(&path, None);
        let two = Pdf::open_beside(&path, &mut docs, None).unwrap();
        docs.insert(2, two);
        let quad = first_word(&docs[&2]);
        docs.get_mut(&2).unwrap().highlight(0, &[quad], "two").unwrap();
        for password in [Some("first"), Some("second"), None] {
            protect(&mut docs, id, password);
            let file = docs[&id].file();
            let two = docs.get_mut(&2).unwrap();
            let before = two.password();
            two.rebase(&[edit(None, &[quad], Some("two"))]).unwrap();
            assert_eq!(two.password(), before, "until it follows, it goes on from the file it knows");
            let incoming = two.follow(file, &[0], false).unwrap().unwrap();
            assert_eq!(incoming.password, docs[&id].password());
            docs.get_mut(&2).unwrap().rebase(&[edit(None, &[quad], Some("two"))]).unwrap();
            assert_eq!(docs[&2].password(), docs[&id].password());
            assert_eq!(docs[&2].marks(0).unwrap().len(), 1);
        }
        protect(&mut docs, id, Some("third"));
        let file = docs[&id].file();
        let two = docs.get_mut(&2).unwrap();
        two.follow(file, &[], false).unwrap();
        two.rebase(&[edit(None, &[quad], Some("two"))]).unwrap();
        two.save(false).unwrap();
        assert_eq!(refusal(&path, None), LOCKED, "a save of the other tab keeps it");
        assert_eq!(opened(&path, Some("third")).0[&id].marks(0).unwrap()[0].note, "two");
        fs::remove_file(path).unwrap();
    }
}
