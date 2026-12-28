use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Result, params};
use serde::{Deserialize, Serialize};

/// Where a file is being read. `part` is how far into `page` the top of the view is, as a fraction of its height.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
pub struct Place {
    pub page: u32,
    pub part: f64,
    pub zoom: f64,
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
}

impl Session {
    /// Removes the tabs whose file is gone and returns their paths; the active tab stays active.
    pub fn drop_missing(&mut self, exists: impl Fn(&str) -> bool) -> Vec<String> {
        let mut missing = Vec::new();
        let (mut i, mut before_active) = (0, 0);
        self.tabs.retain(|tab| {
            let keep = exists(&tab.path);
            if !keep {
                missing.push(tab.path.clone());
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
        let db = Connection::open(path)?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS positions (path TEXT PRIMARY KEY, page INTEGER, part REAL, zoom REAL);
             CREATE TABLE IF NOT EXISTS session (ord INTEGER PRIMARY KEY, path TEXT, page INTEGER, part REAL, zoom REAL);
             CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value INTEGER);",
        )?;
        Ok(Db(db))
    }

    pub fn place(&self, path: &str) -> Result<Option<Place>> {
        self.0
            .query_row("SELECT page, part, zoom FROM positions WHERE path = ?1", [path], |r| {
                Ok(Place { page: r.get(0)?, part: r.get(1)?, zoom: r.get(2)? })
            })
            .optional()
    }

    pub fn remember(&self, path: &str, place: Place) -> Result<()> {
        self.0.execute(
            "INSERT OR REPLACE INTO positions (path, page, part, zoom) VALUES (?1, ?2, ?3, ?4)",
            params![path, place.page, place.part, place.zoom],
        )?;
        Ok(())
    }

    pub fn save(&mut self, session: &Session) -> Result<()> {
        let tx = self.0.transaction()?;
        tx.execute("DELETE FROM session", [])?;
        for (ord, Tab { path, place }) in session.tabs.iter().enumerate() {
            tx.execute(
                "INSERT INTO session (ord, path, page, part, zoom) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![ord as i64, path, place.page, place.part, place.zoom],
            )?;
        }
        tx.execute("INSERT OR REPLACE INTO settings VALUES ('active', ?1)", [session.active as i64])?;
        tx.execute("INSERT OR REPLACE INTO settings VALUES ('invert', ?1)", [session.invert])?;
        tx.commit()?;
        // The active tab goes last, so it wins when the same file is open twice.
        let active = session.tabs.get(session.active);
        for tab in session.tabs.iter().chain(active) {
            self.remember(&tab.path, tab.place)?;
        }
        Ok(())
    }

    pub fn load(&self) -> Result<Session> {
        let tabs = self
            .0
            .prepare("SELECT path, page, part, zoom FROM session ORDER BY ord")?
            .query_map([], |r| {
                Ok(Tab { path: r.get(0)?, place: Place { page: r.get(1)?, part: r.get(2)?, zoom: r.get(3)? } })
            })?
            .collect::<Result<Vec<_>>>()?;
        let setting = |key: &str| -> Result<i64> {
            let value = self.0.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0));
            Ok(value.optional()?.unwrap_or(0))
        };
        Ok(Session { tabs, active: setting("active")? as usize, invert: setting("invert")? != 0 })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tab(path: &str, page: u32) -> Tab {
        Tab { path: path.into(), place: Place { page, part: 0.25, zoom: 1.5 } }
    }

    #[test]
    fn session_round_trip() {
        let file = std::env::temp_dir().join("folium-session-test.db");
        let _ = std::fs::remove_file(&file);
        let session = Session { tabs: vec![tab("a", 3), tab("b", 0), tab("a", 9)], active: 0, invert: true };
        Db::open(&file).unwrap().save(&session).unwrap();
        let db = Db::open(&file).unwrap();
        assert_eq!(db.load().unwrap(), session);
        assert_eq!(db.place("a").unwrap(), Some(session.tabs[0].place));
        assert_eq!(db.place("c").unwrap(), None);
        drop(db);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn missing_files_are_dropped_and_the_active_tab_follows() {
        let mut session = Session { tabs: vec![tab("gone", 0), tab("a", 1), tab("b", 2)], active: 2, invert: false };
        assert_eq!(session.drop_missing(|p| p != "gone"), ["gone"]);
        assert_eq!(session.tabs[session.active].path, "b");
        session.drop_missing(|_| false);
        assert_eq!((session.tabs.len(), session.active), (0, 0));
    }
}
