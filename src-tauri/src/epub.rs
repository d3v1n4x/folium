//! Reads the entries of an EPUB, and writes changed ones into it; every other entry is copied as it is.

use std::{
    collections::BTreeMap,
    fs,
    io::{Cursor, Read, Write},
    sync::Arc,
};

use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

use crate::{db::content_hash, files};

#[derive(Clone)]
struct Bytes(Arc<Vec<u8>>);

impl AsRef<[u8]> for Bytes {
    fn as_ref(&self) -> &[u8] {
        &self.0
    }
}

/// A book held in memory as it was when opened. Its copies share the bytes.
#[derive(Clone)]
pub struct Book {
    bytes: Bytes,
    zip: ZipArchive<Cursor<Bytes>>,
}

impl Book {
    pub fn open(path: &str) -> Result<Book, String> {
        let bytes = Bytes(Arc::new(fs::read(path).map_err(|e| e.to_string())?));
        let zip = ZipArchive::new(Cursor::new(bytes.clone())).map_err(|e| e.to_string())?;
        Ok(Book { bytes, zip })
    }

    pub fn bytes(&self) -> &[u8] {
        self.bytes.as_ref()
    }

    /// Name and unpacked size of every entry.
    pub fn entries(&mut self) -> Result<Vec<(String, u64)>, String> {
        (0..self.zip.len())
            .map(|i| {
                let entry = self.zip.by_index_raw(i).map_err(|e| e.to_string())?;
                Ok((entry.name().map(|name| name.into_owned()).unwrap_or_default(), entry.size()))
            })
            .collect()
    }

    pub fn read(&mut self, index: usize) -> Result<Vec<u8>, String> {
        let mut data = Vec::new();
        let mut entry = self.zip.by_index(index).map_err(|e| e.to_string())?;
        entry.read_to_end(&mut data).map_err(|e| e.to_string())?;
        Ok(data)
    }
}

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

/// Writes a copy of an open book, with these entries replaced, also over an existing file. Returns its hash.
pub fn copy(book: &Book, path: &str, changed: BTreeMap<String, String>) -> Result<String, String> {
    let checked = files::check_writable(path, true, |_| true)?;
    let (tmp, bytes) = files::write_beside(path, |tmp| {
        if changed.is_empty() {
            return fs::write(tmp, book.bytes()).map_err(|e| e.to_string());
        }
        rewrite(book.bytes(), changed, tmp).map_err(|e| e.to_string())
    })?;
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
    fn an_open_book_stays_as_it_was() {
        let path = std::env::temp_dir().join("folium-open-book.epub");
        let path = path.to_str().unwrap();
        fs::write(path, fs::read(format!("{}/../fixtures/sample.epub", env!("CARGO_MANIFEST_DIR"))).unwrap()).unwrap();
        let expected = entries(path);
        let mut book = Book::open(path).unwrap();
        save(path, &content_hash(book.bytes()), false, BTreeMap::from([(expected[1].0.clone(), "x".into())])).unwrap();
        let names = book.entries().unwrap();
        assert_eq!(names.len(), expected.len());
        for (i, (name, _, data)) in expected.iter().enumerate() {
            assert_eq!(names[i], (name.clone(), data.len() as u64));
            assert_eq!(&book.read(i).unwrap(), data);
        }
        assert!(book.read(names.len()).is_err());
        fs::write(path, "not a book").unwrap();
        assert!(Book::open(path).is_err());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_copy_leaves_the_book_as_it_was() {
        let at = |name: &str| std::env::temp_dir().join(name).to_str().unwrap().to_string();
        let (path, to) = (at("folium-copy-from.epub"), at("folium-copy-to.epub"));
        let original = fs::read(format!("{}/../fixtures/sample.epub", env!("CARGO_MANIFEST_DIR"))).unwrap();
        fs::write(&path, &original).unwrap();
        fs::write(&to, "another book").unwrap();
        let book = Book::open(&path).unwrap();

        let hash = copy(&book, &to, BTreeMap::new()).unwrap();
        assert_eq!((hash, fs::read(&to).unwrap()), (content_hash(&original), original.clone()));

        let name = entries(&path)[1].0.clone();
        let changed = BTreeMap::from([(name.clone(), "Mới".to_string())]);
        let mut permissions = fs::metadata(&to).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&to, permissions.clone()).unwrap();
        assert_eq!(copy(&book, &to, changed.clone()).unwrap_err(), files::REFUSED);
        assert_eq!(fs::read(&to).unwrap(), original);
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(false);
        fs::set_permissions(&to, permissions).unwrap();

        // The file it was read from may be gone or another one by now.
        fs::write(&path, "written by another program").unwrap();
        let hash = copy(&book, &to, changed).unwrap();
        assert_eq!(hash, content_hash(&fs::read(&to).unwrap()));
        assert_eq!(entries(&to)[1].2, "Mới".as_bytes());
        assert_eq!(fs::read(&path).unwrap(), b"written by another program");
        for file in [path, to] {
            fs::remove_file(file).unwrap();
        }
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
