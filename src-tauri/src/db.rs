use std::{collections::HashMap, path::Path};

use rusqlite::{Connection, OptionalExtension, Result, Row, params};
use serde::{Deserialize, Serialize};

use crate::window::Frame;

/// Where a file is being read. `part` is how far into `page` the top of the view is, as a fraction of its height;
/// `x` is the horizontal scroll as a fraction of the content width; `rotation` counts quarter turns clockwise.
/// An EPUB is placed by `cfi` instead of `page` and `part`.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Place {
    pub page: u32,
    pub part: f64,
    pub x: f64,
    pub zoom: f64,
    pub rotation: u8,
    #[serde(default)]
    pub cfi: Option<String>,
}

/// Reads the columns `page, part, x, zoom, rotation, cfi` starting at `from`.
fn place_at(r: &Row, from: usize) -> Result<Place> {
    Ok(Place {
        page: r.get(from)?,
        part: r.get(from + 1)?,
        x: r.get(from + 2)?,
        zoom: r.get(from + 3)?,
        rotation: r.get(from + 4)?,
        cfi: r.get(from + 5)?,
    })
}

/// The path of a tab that has no file yet.
const UNTITLED: &str = "untitled";

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Tab {
    pub path: String,
    pub place: Place,
    /// Its row in `drafts`, when it has unsaved changes kept there.
    #[serde(default)]
    pub draft: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug, Default)]
pub struct Session {
    pub tabs: Vec<Tab>,
    pub active: usize,
    pub invert: bool,
    /// 0 follows Windows, 1 dark, 2 light.
    pub theme: u8,
}

impl Session {
    /// Removes the tabs whose file is gone, unless they have unsaved changes, and returns the paths of those removed and
    /// of those kept; the active tab stays active.
    pub fn drop_missing(&mut self, exists: impl Fn(&str) -> bool) -> (Vec<String>, Vec<String>) {
        let (mut missing, mut kept) = (Vec::new(), Vec::new());
        let (mut i, mut before_active) = (0, 0);
        self.tabs.retain(|tab| {
            let gone = tab.path != UNTITLED && !exists(&tab.path);
            let keep = !gone || tab.draft.is_some();
            if gone {
                let paths = if keep { &mut kept } else { &mut missing };
                if !paths.contains(&tab.path) {
                    paths.push(tab.path.clone());
                }
            }
            before_active += usize::from(!keep && i < self.active);
            i += 1;
            keep
        });
        self.active = (self.active - before_active).min(self.tabs.len().saturating_sub(1));
        (missing, kept)
    }
}

/// A highlight of an EPUB: the range as a CFI, the text it covers and its note.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Highlight {
    pub cfi: String,
    pub text: String,
    pub note: String,
}

/// An EPUB with its highlights as they are stored.
#[derive(Deserialize)]
pub struct Original {
    pub hash: String,
    pub path: String,
    pub highlights: Vec<Highlight>,
}

/// The top left corner of a popup, in CSS pixels of the window.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
pub struct Corner {
    pub x: i32,
    pub y: i32,
}

/// FNV-1a, which unlike the standard hasher stays the same from one build to the next.
pub fn content_hash(bytes: &[u8]) -> String {
    let hash = bytes.iter().fold(0xcbf29ce484222325u64, |h, &b| (h ^ u64::from(b)).wrapping_mul(0x100000001b3));
    format!("{hash:016x}")
}

pub struct Db(Connection);

impl Db {
    pub fn open(path: &Path) -> Result<Db> {
        let mut db = Connection::open(path)?;
        // What is deleted is overwritten: the notes of a PDF that has got a password must not stay in the file.
        db.query_row("PRAGMA secure_delete = ON", [], |_| Ok(()))?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS positions (path TEXT PRIMARY KEY, page INTEGER, part REAL, zoom REAL);
             CREATE TABLE IF NOT EXISTS session (ord INTEGER PRIMARY KEY, path TEXT, page INTEGER, part REAL, zoom REAL);
             CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value INTEGER);",
        )?;
        let version = db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?;
        if version < 1 {
            let tx = db.transaction()?;
            for table in ["positions", "session"] {
                tx.execute_batch(&format!(
                    "ALTER TABLE {table} ADD COLUMN x REAL NOT NULL DEFAULT 0;
                     ALTER TABLE {table} ADD COLUMN rotation INTEGER NOT NULL DEFAULT 0;"
                ))?;
            }
            tx.execute_batch("PRAGMA user_version = 1")?;
            tx.commit()?;
        }
        if version < 2 {
            let tx = db.transaction()?;
            for table in ["positions", "session"] {
                tx.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN cfi TEXT;"))?;
            }
            tx.execute_batch("PRAGMA user_version = 2")?;
            tx.commit()?;
        }
        if version < 3 {
            let tx = db.transaction()?;
            tx.execute_batch(
                "CREATE TABLE books (id INTEGER PRIMARY KEY, hash TEXT, path TEXT);
                 CREATE TABLE highlights (book INTEGER, cfi TEXT, text TEXT, note TEXT);
                 PRAGMA user_version = 3;",
            )?;
            tx.commit()?;
        }
        if version < 4 {
            let tx = db.transaction()?;
            // AUTOINCREMENT: the number of a deleted draft is never given to another one.
            tx.execute_batch(
                "CREATE TABLE drafts (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT, changes TEXT);
                 ALTER TABLE session ADD COLUMN draft INTEGER;
                 PRAGMA user_version = 4;",
            )?;
            tx.commit()?;
        }
        Ok(Db(db))
    }

    /// The stored book of a file: with this content, at this path or gone from where it was; otherwise the one at this
    /// path. Any other with this content is at another path, so this file is a copy of it: only `or_copied` returns that.
    fn book(&self, hash: &str, path: &str, or_copied: bool) -> Result<Option<i64>> {
        let books = self
            .0
            .prepare(
                "SELECT id, path = ?2 COLLATE NOCASE, path FROM books WHERE hash = ?1 OR path = ?2 COLLATE NOCASE
                 ORDER BY hash = ?1 DESC, path = ?2 COLLATE NOCASE DESC, id DESC",
            )?
            .query_map([hash, path], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<Result<Vec<(i64, bool, String)>>>()?;
        let own = books.iter().find(|(_, here, at)| *here || !Path::new(at).exists());
        Ok(own.or(books.first().filter(|_| or_copied)).map(|(id, ..)| *id))
    }

    pub fn highlights(&self, hash: &str, path: &str) -> Result<Vec<Highlight>> {
        let Some(book) = self.book(hash, path, true)? else { return Ok(Vec::new()) };
        self.0
            .prepare("SELECT cfi, text, note FROM highlights WHERE book = ?1 ORDER BY rowid")?
            .query_map([book], |r| Ok(Highlight { cfi: r.get(0)?, text: r.get(1)?, note: r.get(2)? }))?
            .collect()
    }

    /// Replaces the highlights of a book and remembers its current content and path.
    pub fn save_highlights(&mut self, hash: &str, path: &str, highlights: &[Highlight]) -> Result<()> {
        let book = self.book(hash, path, false)?;
        self.write_highlights(book, hash, path, highlights)
    }

    /// Stores the highlights of a copy that was made of the book `from`, which keeps its own.
    pub fn copy_highlights(&mut self, from: &Original, hash: &str, path: &str, highlights: &[Highlight]) -> Result<()> {
        // Even without highlights the original needs an entry of its own, or it would show those of the copy.
        self.save_highlights(&from.hash, &from.path, &from.highlights)?;
        // Another book that was at this path may have been moved: it can still be found by its content.
        self.0.execute("UPDATE books SET path = '' WHERE path = ?2 COLLATE NOCASE AND hash <> ?1", [hash, path])?;
        let book = self
            .0
            .query_row("SELECT id FROM books WHERE hash = ?1 AND path = ?2 COLLATE NOCASE", [hash, path], |r| r.get(0))
            .optional()?;
        self.write_highlights(book, hash, path, highlights)
    }

    fn write_highlights(&mut self, book: Option<i64>, hash: &str, path: &str, highlights: &[Highlight]) -> Result<()> {
        let tx = self.0.transaction()?;
        let book = match book {
            Some(id) => {
                tx.execute("UPDATE books SET hash = ?2, path = ?3 WHERE id = ?1", params![id, hash, path])?;
                id
            }
            None => {
                tx.execute("INSERT INTO books (hash, path) VALUES (?1, ?2)", [hash, path])?;
                tx.last_insert_rowid()
            }
        };
        tx.execute("DELETE FROM highlights WHERE book = ?1", [book])?;
        for Highlight { cfi, text, note } in highlights {
            tx.execute("INSERT INTO highlights VALUES (?1, ?2, ?3, ?4)", params![book, cfi, text, note])?;
        }
        tx.commit()
    }

    /// Keeps the unsaved changes of a tab, in place of those kept as `id`, and returns the id of the row.
    pub fn save_draft(&self, id: Option<i64>, path: &str, changes: &str) -> Result<i64> {
        if let Some(id) = id
            && self.0.execute("UPDATE drafts SET path = ?2, changes = ?3 WHERE id = ?1", params![id, path, changes])? > 0
        {
            return Ok(id);
        }
        self.0.execute("INSERT INTO drafts (path, changes) VALUES (?1, ?2)", [path, changes])?;
        Ok(self.0.last_insert_rowid())
    }

    pub fn draft(&self, id: i64) -> Result<String> {
        self.0.query_row("SELECT changes FROM drafts WHERE id = ?1", [id], |r| r.get(0))
    }

    pub fn delete_draft(&self, id: i64) -> Result<()> {
        self.0.execute("DELETE FROM drafts WHERE id = ?1", [id]).map(|_| ())
    }

    /// Deletes the drafts no tab of the stored session has, left by a crash.
    pub fn clean_drafts(&self) -> Result<()> {
        self.0
            .execute("DELETE FROM drafts WHERE id NOT IN (SELECT draft FROM session WHERE draft IS NOT NULL)", [])
            .map(|_| ())
    }

    pub fn place(&self, path: &str) -> Result<Option<Place>> {
        self.0
            .query_row("SELECT page, part, x, zoom, rotation, cfi FROM positions WHERE path = ?1", [path], |r| place_at(r, 0))
            .optional()
    }

    pub fn remember(&self, path: &str, place: &Place) -> Result<()> {
        self.0.execute(
            "INSERT OR REPLACE INTO positions (path, page, part, x, zoom, rotation, cfi) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![path, place.page, place.part, place.x, place.zoom, place.rotation, place.cfi],
        )?;
        Ok(())
    }

    pub fn save(&mut self, session: &Session) -> Result<()> {
        let tx = self.0.transaction()?;
        tx.execute("DELETE FROM session", [])?;
        for (ord, Tab { path, place, draft }) in session.tabs.iter().enumerate() {
            tx.execute(
                "INSERT INTO session (ord, path, page, part, x, zoom, rotation, cfi, draft)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![ord as i64, path, place.page, place.part, place.x, place.zoom, place.rotation, place.cfi, draft],
            )?;
        }
        tx.execute("INSERT OR REPLACE INTO settings VALUES ('active', ?1)", [session.active as i64])?;
        tx.execute("INSERT OR REPLACE INTO settings VALUES ('invert', ?1)", [session.invert])?;
        tx.execute("INSERT OR REPLACE INTO settings VALUES ('theme', ?1)", [session.theme])?;
        tx.commit()?;
        // The active tab goes last, so it wins when the same file is open twice.
        let active = session.tabs.get(session.active);
        for tab in session.tabs.iter().chain(active) {
            self.remember(&tab.path, &tab.place)?;
        }
        Ok(())
    }

    /// The window as it was last closed.
    pub fn frame(&self) -> Result<Option<Frame>> {
        let setting = |key: &str| -> Result<Option<i32>> {
            self.0.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0)).optional()
        };
        let (Some(x), Some(y), Some(width), Some(height), Some(maximized)) = (
            setting("window_x")?,
            setting("window_y")?,
            setting("window_width")?,
            setting("window_height")?,
            setting("window_maximized")?,
        ) else {
            return Ok(None);
        };
        Ok(Some(Frame { x, y, width, height, maximized: maximized != 0 }))
    }

    pub fn save_frame(&mut self, frame: &Frame) -> Result<()> {
        let tx = self.0.transaction()?;
        for (key, value) in [
            ("window_x", frame.x),
            ("window_y", frame.y),
            ("window_width", frame.width),
            ("window_height", frame.height),
            ("window_maximized", i32::from(frame.maximized)),
        ] {
            tx.execute("INSERT OR REPLACE INTO settings VALUES (?1, ?2)", params![key, value])?;
        }
        tx.commit()
    }

    /// Where each kind of popup was last left.
    pub fn popups(&self) -> Result<HashMap<String, Corner>> {
        self.0
            .prepare(
                "SELECT substr(x.key, 7, length(x.key) - 8), x.value, y.value FROM settings x
                 JOIN settings y ON y.key = substr(x.key, 1, length(x.key) - 1) || 'y' WHERE x.key GLOB 'popup_*_x'",
            )?
            .query_map([], |r| Ok((r.get(0)?, Corner { x: r.get(1)?, y: r.get(2)? })))?
            .collect()
    }

    pub fn save_popup(&mut self, kind: &str, corner: Corner) -> Result<()> {
        let tx = self.0.transaction()?;
        for (side, value) in [("x", corner.x), ("y", corner.y)] {
            tx.execute("INSERT OR REPLACE INTO settings VALUES (?1, ?2)", params![format!("popup_{kind}_{side}"), value])?;
        }
        tx.commit()
    }

    pub fn load(&self) -> Result<Session> {
        let tabs = self
            .0
            .prepare(
                "SELECT path, page, part, x, zoom, rotation, cfi, (SELECT id FROM drafts WHERE id = draft)
                 FROM session ORDER BY ord",
            )?
            .query_map([], |r| Ok(Tab { path: r.get(0)?, place: place_at(r, 1)?, draft: r.get(7)? }))?
            .collect::<Result<Vec<_>>>()?;
        let setting = |key: &str| -> Result<i64> {
            let value = self.0.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0));
            Ok(value.optional()?.unwrap_or(0))
        };
        Ok(Session {
            tabs,
            active: setting("active")? as usize,
            invert: setting("invert")? != 0,
            theme: setting("theme")? as u8,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tab(path: &str, page: u32) -> Tab {
        let cfi = (path == "b").then(|| "epubcfi(/6/4!/4/2/1:0)".to_string());
        Tab { path: path.into(), place: Place { page, part: 0.25, x: 0.4, zoom: 1.5, rotation: 3, cfi }, draft: None }
    }

    #[test]
    fn session_round_trip() {
        let file = std::env::temp_dir().join("folium-session-test.db");
        let _ = std::fs::remove_file(&file);
        let session = Session { tabs: vec![tab("a", 3), tab("b", 0), tab("a", 9)], active: 0, invert: true, theme: 2 };
        Db::open(&file).unwrap().save(&session).unwrap();
        let db = Db::open(&file).unwrap();
        assert_eq!(db.load().unwrap(), session);
        assert_eq!(db.place("a").unwrap(), Some(session.tabs[0].place.clone()));
        assert_eq!(db.place("b").unwrap(), Some(session.tabs[1].place.clone()));
        assert_eq!(db.place("c").unwrap(), None);
        drop(db);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn window_frame_round_trip() {
        let file = std::env::temp_dir().join("folium-frame-test.db");
        let _ = std::fs::remove_file(&file);
        let mut db = Db::open(&file).unwrap();
        assert_eq!(db.frame().unwrap(), None);
        let first = Frame { x: -1200, y: 40, width: 900, height: 700, maximized: false };
        db.save_frame(&first).unwrap();
        let last = Frame { maximized: true, ..first };
        db.save_frame(&last).unwrap();
        db.save(&Session::default()).unwrap();
        drop(db);
        assert_eq!(Db::open(&file).unwrap().frame().unwrap(), Some(last));
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn popup_places_round_trip() {
        let file = std::env::temp_dir().join("folium-popups-test.db");
        let _ = std::fs::remove_file(&file);
        let mut db = Db::open(&file).unwrap();
        assert!(db.popups().unwrap().is_empty());
        let (first, last, note) = (Corner { x: 1, y: 2 }, Corner { x: 30, y: 0 }, Corner { x: 5, y: 600 });
        for (kind, corner) in [("search", first), ("note", note), ("search", last)] {
            db.save_popup(kind, corner).unwrap();
        }
        db.save(&Session::default()).unwrap();
        drop(db);
        let stored = Db::open(&file).unwrap().popups().unwrap();
        assert_eq!(stored, HashMap::from([("search".into(), last), ("note".into(), note)]));
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn upgrades_a_database_without_losing_it() {
        let file = std::env::temp_dir().join("folium-upgrade-test.db");
        let _ = std::fs::remove_file(&file);
        Connection::open(&file)
            .unwrap()
            .execute_batch(
                "CREATE TABLE positions (path TEXT PRIMARY KEY, page INTEGER, part REAL, zoom REAL);
                 CREATE TABLE session (ord INTEGER PRIMARY KEY, path TEXT, page INTEGER, part REAL, zoom REAL);
                 CREATE TABLE settings (key TEXT PRIMARY KEY, value INTEGER);
                 INSERT INTO positions VALUES ('a', 4, 0.5, 2.0);
                 INSERT INTO session VALUES (0, 'a', 4, 0.5, 2.0);
                 INSERT INTO settings VALUES ('invert', 1);
                 INSERT INTO settings VALUES ('snow', 1), ('weather', 1), ('raindrops', 1);",
            )
            .unwrap();
        let old = Place { page: 4, part: 0.5, x: 0.0, zoom: 2.0, rotation: 0, cfi: None };
        for _ in 0..2 {
            let db = Db::open(&file).unwrap();
            let session = db.load().unwrap();
            // The settings of the weather effects, which are gone, are ignored.
            let tabs = vec![Tab { path: "a".into(), place: old.clone(), draft: None }];
            assert_eq!(session, Session { tabs, invert: true, ..Session::default() });
            assert_eq!(db.place("a").unwrap(), Some(old.clone()));
        }
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn highlights_follow_a_renamed_or_changed_book() {
        let file = std::env::temp_dir().join("folium-highlights-test.db");
        let _ = std::fs::remove_file(&file);
        let mark = |note: &str| Highlight { cfi: "epubcfi(/6/4!/4,/1:0,/1:4)".into(), text: "Việt".into(), note: note.into() };
        let (one, two) = (content_hash(b"one"), content_hash(b"two"));
        assert_ne!(one, two);
        let mut db = Db::open(&file).unwrap();
        db.save_highlights(&one, "C:\\a.epub", &[mark("x"), mark("y")]).unwrap();
        drop(db);
        let mut db = Db::open(&file).unwrap();
        assert_eq!(db.highlights(&one, "C:\\a.epub").unwrap(), [mark("x"), mark("y")]);
        assert_eq!(db.highlights(&one, "D:\\moved.epub").unwrap().len(), 2, "renamed: found by content");
        assert_eq!(db.highlights(&two, "c:\\A.epub").unwrap().len(), 2, "changed: found by path");
        assert!(db.highlights(&two, "D:\\b.epub").unwrap().is_empty());
        // A save after a move updates both.
        db.save_highlights(&one, "D:\\moved.epub", &[mark("z")]).unwrap();
        db.save_highlights(&two, "D:\\moved.epub", &[mark("z")]).unwrap();
        assert_eq!(db.highlights(&two, "E:\\c.epub").unwrap(), [mark("z")]);
        assert!(db.highlights(&one, "C:\\a.epub").unwrap().is_empty());
        drop(db);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn a_copy_and_its_original_keep_their_own_highlights() {
        let dir = std::env::temp_dir().join("folium-copy-highlights-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir(&dir).unwrap();
        let at = |name: &str| {
            let path = dir.join(name);
            std::fs::write(&path, "").unwrap(); // only that it is there matters
            path.to_str().unwrap().to_string()
        };
        let marks = |notes: &[&str]| -> Vec<Highlight> {
            notes.iter().map(|n| Highlight { cfi: "c".into(), text: "t".into(), note: n.to_string() }).collect()
        };
        let (a, b, c) = (at("a.epub"), at("b.epub"), at("c.epub"));
        let from = |hash: &str, path: &String, notes: &[&str]| Original {
            hash: hash.into(),
            path: path.clone(),
            highlights: marks(notes),
        };
        let mut db = Db::open(&dir.join("test.db")).unwrap();

        // Without highlights of its own the original does not show those of an equal copy.
        db.copy_highlights(&from("h1", &a, &[]), "h1", &b, &marks(&["b"])).unwrap();
        assert!(db.highlights("h1", &a).unwrap().is_empty());
        assert_eq!(db.highlights("h1", &b).unwrap(), marks(&["b"]));

        // Each goes its own way, also when they get equal again.
        db.save_highlights("h1", &a, &marks(&["a"])).unwrap();
        db.save_highlights("h2", &b, &marks(&["b2"])).unwrap();
        db.save_highlights("h2", &a, &marks(&["a2"])).unwrap();
        assert_eq!(db.highlights("h2", &a).unwrap(), marks(&["a2"]));
        assert_eq!(db.highlights("h2", &b).unwrap(), marks(&["b2"]));

        // Over a book that had highlights, twice, with another content and with the same.
        for (hash, note) in [("h3", "c"), ("h3", "c2")] {
            db.save_highlights("hc", &c, &marks(&["old"])).unwrap();
            db.copy_highlights(&from("h2", &a, &["a2"]), hash, &c, &marks(&[note])).unwrap();
            assert_eq!(db.highlights(hash, &c).unwrap(), marks(&[note]));
        }
        assert_eq!(db.highlights("h2", &a).unwrap(), marks(&["a2"]));
        assert_eq!(db.highlights("hc", "D:\\moved.epub").unwrap(), marks(&["old"]), "the one that was there, moved");

        // The original was renamed, and the copy gets its old name.
        let renamed = at("renamed.epub");
        std::fs::remove_file(&a).unwrap();
        assert_eq!(db.highlights("h2", &renamed).unwrap(), marks(&["a2"]));
        at("a.epub");
        db.copy_highlights(&from("h2", &renamed, &["a2"]), "h2", &a, &marks(&["new"])).unwrap();
        assert_eq!(db.highlights("h2", &renamed).unwrap(), marks(&["a2"]));
        assert_eq!(db.highlights("h2", &a).unwrap(), marks(&["new"]));

        // A copy made by another program shows them, but takes none away.
        let other = at("other.epub");
        db.save_highlights("h9", &b, &marks(&["b9"])).unwrap();
        assert_eq!(db.highlights("h9", &other).unwrap(), marks(&["b9"]));
        db.save_highlights("h9", &other, &marks(&["other"])).unwrap();
        assert_eq!(db.highlights("h9", &b).unwrap(), marks(&["b9"]));
        drop(db);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn missing_files_are_dropped_and_the_active_tab_follows() {
        let tabs = vec![tab("gone", 0), tab("a", 1), tab("gone", 3), tab("b", 2)];
        let mut session = Session { tabs, active: 3, ..Session::default() };
        assert_eq!(session.drop_missing(|p| p != "gone"), (vec!["gone".to_string()], vec![]));
        assert_eq!(session.tabs[session.active].path, "b");
        session.drop_missing(|_| false);
        assert_eq!((session.tabs.len(), session.active), (0, 0));
    }

    #[test]
    fn a_missing_file_with_unsaved_changes_keeps_its_tab() {
        let kept = Tab { draft: Some(7), ..tab("gone", 1) };
        let mut session = Session { tabs: vec![tab("gone", 0), kept.clone(), tab("a", 2)], active: 1, ..Session::default() };
        assert_eq!(session.drop_missing(|p| p != "gone"), (vec!["gone".to_string()], vec!["gone".to_string()]));
        assert_eq!((session.tabs.len(), &session.tabs[session.active]), (2, &kept));
    }

    #[test]
    fn a_tab_without_a_file_is_not_missing() {
        let tabs = vec![tab(UNTITLED, 0), Tab { draft: Some(7), ..tab(UNTITLED, 0) }, tab("gone", 0)];
        let mut session = Session { tabs: tabs.clone(), active: 1, ..Session::default() };
        assert_eq!(session.drop_missing(|_| false), (vec!["gone".to_string()], vec![]));
        assert_eq!((&session.tabs[..], session.active), (&tabs[..2], 1));
    }

    #[test]
    fn drafts_belong_to_the_tabs_of_the_session() {
        let file = std::env::temp_dir().join("folium-drafts-test.db");
        let _ = std::fs::remove_file(&file);
        let mut db = Db::open(&file).unwrap();
        let one = db.save_draft(None, "a", "Ghi chú").unwrap();
        assert_eq!(db.save_draft(Some(one), "a", "Ghi chú 2").unwrap(), one, "a tab has one row");
        let two = db.save_draft(None, "a", "b").unwrap();
        let lost = db.save_draft(None, "a", "lost").unwrap();
        let of = |draft| Tab { draft, ..tab("a", 0) };
        db.save(&Session { tabs: vec![of(Some(one)), of(None), of(Some(two))], ..Session::default() }).unwrap();
        drop(db); // as after a crash

        let db = Db::open(&file).unwrap();
        db.clean_drafts().unwrap();
        let drafts = |db: &Db| db.load().unwrap().tabs.iter().map(|t| t.draft).collect::<Vec<_>>();
        assert_eq!(drafts(&db), [Some(one), None, Some(two)]);
        assert_eq!(db.draft(one).unwrap(), "Ghi chú 2");
        assert!(db.draft(lost).is_err());
        db.delete_draft(two).unwrap();
        assert_eq!(drafts(&db), [Some(one), None, None], "a session stored before the draft went");
        assert!(db.save_draft(None, "b", "c").unwrap() > lost, "a number is not used twice");
        db.delete_draft(one).unwrap();
        drop(db);
        let bytes = std::fs::read(&file).unwrap();
        assert!(!bytes.windows(4).any(|w| w == "chú".as_bytes()), "a deleted draft leaves nothing behind");
        std::fs::remove_file(file).unwrap();
    }
}
