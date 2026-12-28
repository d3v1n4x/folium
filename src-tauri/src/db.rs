use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Result, Row, params};
use serde::{Deserialize, Serialize};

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

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Tab {
    pub path: String,
    pub place: Place,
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
    /// Removes the tabs whose file is gone and returns their paths; the active tab stays active.
    pub fn drop_missing(&mut self, exists: impl Fn(&str) -> bool) -> Vec<String> {
        let mut missing: Vec<String> = Vec::new();
        let (mut i, mut before_active) = (0, 0);
        self.tabs.retain(|tab| {
            let keep = exists(&tab.path);
            if !keep {
                if !missing.contains(&tab.path) {
                    missing.push(tab.path.clone());
                }
                before_active += usize::from(i < self.active);
            }
            i += 1;
            keep
        });
        self.active = (self.active - before_active).min(self.tabs.len().saturating_sub(1));
        missing
    }
}

pub struct Db(Connection);

impl Db {
    pub fn open(path: &Path) -> Result<Db> {
        let mut db = Connection::open(path)?;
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
        Ok(Db(db))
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
        for (ord, Tab { path, place }) in session.tabs.iter().enumerate() {
            tx.execute(
                "INSERT INTO session (ord, path, page, part, x, zoom, rotation, cfi) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![ord as i64, path, place.page, place.part, place.x, place.zoom, place.rotation, place.cfi],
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

    pub fn load(&self) -> Result<Session> {
        let tabs = self
            .0
            .prepare("SELECT path, page, part, x, zoom, rotation, cfi FROM session ORDER BY ord")?
            .query_map([], |r| Ok(Tab { path: r.get(0)?, place: place_at(r, 1)? }))?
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
        Tab { path: path.into(), place: Place { page, part: 0.25, x: 0.4, zoom: 1.5, rotation: 3, cfi } }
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
                 INSERT INTO settings VALUES ('invert', 1);",
            )
            .unwrap();
        let old = Place { page: 4, part: 0.5, x: 0.0, zoom: 2.0, rotation: 0, cfi: None };
        for _ in 0..2 {
            let db = Db::open(&file).unwrap();
            let session = db.load().unwrap();
            assert_eq!(session.tabs, [Tab { path: "a".into(), place: old.clone() }]);
            assert!(session.invert);
            assert_eq!(db.place("a").unwrap(), Some(old.clone()));
        }
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn missing_files_are_dropped_and_the_active_tab_follows() {
        let tabs = vec![tab("gone", 0), tab("a", 1), tab("gone", 3), tab("b", 2)];
        let mut session = Session { tabs, active: 3, ..Session::default() };
        assert_eq!(session.drop_missing(|p| p != "gone"), ["gone"]);
        assert_eq!(session.tabs[session.active].path, "b");
        session.drop_missing(|_| false);
        assert_eq!((session.tabs.len(), session.active), (0, 0));
    }
}
