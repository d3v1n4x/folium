//! Safe writing of a document: never over another program's changes unasked, never a half written file.

use std::{fs, path::Path, time::SystemTime};

/// The error of a save that would overwrite what another program wrote.
pub const CHANGED: &str = "changed";
pub const REFUSED: &str = "Cannot save: the file is locked or read-only";

fn modified(path: &str) -> Option<SystemTime> {
    fs::metadata(path).and_then(|meta| meta.modified()).ok()
}

/// Fails when `path` cannot be written, or (without `force`) is no longer what `unchanged` accepts. Returns when the
/// checked file was written, for `replace`; nothing with `force`.
pub fn check_writable(
    path: &str,
    force: bool,
    unchanged: impl FnOnce(&[u8]) -> bool,
) -> Result<Option<SystemTime>, String> {
    let checked = if force { None } else { modified(path) };
    match fs::metadata(path) {
        Ok(meta) if meta.permissions().readonly() => return Err(REFUSED.into()),
        Ok(_) => {
            let current = fs::read(path).map_err(|_| REFUSED)?;
            if !force && !unchanged(&current) {
                return Err(CHANGED.into());
            }
        }
        Err(_) if !force && !Path::new(path).exists() => return Err(CHANGED.into()),
        Err(_) => {}
    }
    Ok(checked)
}

/// Writes through a temporary file next to `path`, returning its name and what was written.
pub fn write_beside(path: &str, fill: impl FnOnce(&str) -> Result<(), String>) -> Result<(String, Vec<u8>), String> {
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

/// Puts the temporary file in place of the document, unless that was written since it was `checked`.
pub fn replace(tmp: &str, path: &str, checked: Option<SystemTime>) -> Result<(), String> {
    if checked.is_some() && modified(path) != checked {
        let _ = fs::remove_file(tmp);
        return Err(CHANGED.into());
    }
    if fs::rename(tmp, path).is_err() {
        let _ = fs::remove_file(tmp);
        return Err(REFUSED.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_written_during_a_save_is_left_alone() {
        let path = std::env::temp_dir().join("folium-during-save.txt");
        let path = path.to_str().unwrap();
        fs::write(path, "old").unwrap();
        let begin = || {
            let checked = check_writable(path, false, |_| true).unwrap();
            let (tmp, _) = write_beside(path, |tmp| fs::write(tmp, "ours").map_err(|e| e.to_string())).unwrap();
            (tmp, checked)
        };

        let (tmp, checked) = begin();
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(path, "theirs").unwrap();
        assert_eq!(replace(&tmp, path, checked).unwrap_err(), CHANGED);
        assert_eq!(fs::read_to_string(path).unwrap(), "theirs");
        assert!(!Path::new(&tmp).exists());

        let (tmp, checked) = begin();
        replace(&tmp, path, checked).unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "ours");
        fs::remove_file(path).unwrap();
    }
}
