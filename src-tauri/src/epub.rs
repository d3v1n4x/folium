//! Writes changed entries into an EPUB; every other entry is copied as it is.

use std::{
    collections::BTreeMap,
    fs,
    io::{Cursor, Read, Write},
};

use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

use crate::{db::content_hash, files};

fn rewrite(original: &[u8], mut changed: BTreeMap<String, String>, to: &str) -> zip::result::ZipResult<()> {
    let mut zip = ZipArchive::new(Cursor::new(original))?;
    let mut out = ZipWriter::new(fs::File::create(to)?);
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    // The format wants `mimetype` first and uncompressed.
    let mut mimetype = Vec::new();
    if let Ok(mut entry) = zip.by_name("mimetype") {
        entry.read_to_end(&mut mimetype)?;
        out.start_file("mimetype", stored)?;
        out.write_all(&mimetype)?;
    }
    for i in 0..zip.len() {
        let entry = zip.by_index_raw(i)?;
        let name = entry.name()?.into_owned();
        if name == "mimetype" {
            continue;
        }
        match changed.remove(&name) {
            Some(content) => {
                out.start_file(name, deflated)?;
                out.write_all(content.as_bytes())?;
            }
            None => out.raw_copy_file(entry)?,
        }
    }
    for (name, content) in changed {
        out.start_file(name, deflated)?;
        out.write_all(content.as_bytes())?;
    }
    out.finish()?;
    Ok(())
}

/// Replaces the named entries of the book whose content hash was `hash`, and returns the new hash.
pub fn save(path: &str, hash: &str, force: bool, changed: BTreeMap<String, String>) -> Result<String, String> {
    let checked = files::check_writable(path, force, |current| content_hash(current) == hash)?;
    let original = fs::read(path).map_err(|_| files::REFUSED)?;
    let (tmp, bytes) = files::write_beside(path, |tmp| rewrite(&original, changed, tmp).map_err(|e| e.to_string()))?;
    files::replace(&tmp, path, checked)?;
    Ok(content_hash(&bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entries(path: &str) -> Vec<(String, CompressionMethod, Vec<u8>)> {
        let mut zip = ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
        (0..zip.len())
            .map(|i| {
                let mut entry = zip.by_index(i).unwrap();
                let mut data = Vec::new();
                entry.read_to_end(&mut data).unwrap();
                (entry.name().unwrap().into_owned(), entry.compression(), data)
            })
            .collect()
    }

    #[test]
    fn rewrites_only_the_named_entries() {
        let path = std::env::temp_dir().join("folium-rewrite.epub");
        let path = path.to_str().unwrap();
        let original = fs::read(format!("{}/../fixtures/sample.epub", env!("CARGO_MANIFEST_DIR"))).unwrap();
        fs::write(path, &original).unwrap();
        let before = entries(path);
        let name = before[1].0.clone();
        let changed = BTreeMap::from([(name.clone(), "Mới".to_string()), ("new.txt".into(), "x".into())]);

        assert_eq!(save(path, "0", false, changed.clone()).unwrap_err(), files::CHANGED);
        assert_eq!(fs::read(path).unwrap(), original);

        let hash = save(path, &content_hash(&original), false, changed).unwrap();
        assert_eq!(hash, content_hash(&fs::read(path).unwrap()));
        let after = entries(path);
        assert_eq!((after[0].0.as_str(), after[0].1), ("mimetype", CompressionMethod::Stored));
        assert_eq!(after.len(), before.len() + 1);
        for (entry, old) in after.iter().zip(&before) {
            assert_eq!(entry.0, old.0);
            assert_eq!(entry.2, if entry.0 == name { "Mới".as_bytes().to_vec() } else { old.2.clone() });
        }
        fs::remove_file(path).unwrap();
    }
}
