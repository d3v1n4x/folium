//! Safe writing of a document: never over another program's changes unasked, never a half written file.

use std::{fs, path::Path};

/// The error of a save that would overwrite what another program wrote.
pub const CHANGED: &str = "changed";
pub const REFUSED: &str = "Cannot save: the file is locked or read-only";

/// Fails when `path` cannot be written, or (without `force`) is no longer what `unchanged` accepts.
pub fn check_writable(path: &str, force: bool, unchanged: impl FnOnce(&[u8]) -> bool) -> Result<(), String> {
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
    Ok(())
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

/// Puts the temporary file in place of the document.
pub fn replace(tmp: &str, path: &str) -> Result<(), String> {
    if fs::rename(tmp, path).is_err() {
        let _ = fs::remove_file(tmp);
        return Err(REFUSED.into());
    }
    Ok(())
}
