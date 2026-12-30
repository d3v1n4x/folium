//! Reads and writes text files in the encoding they have. Line breaks are left to the frontend.

use std::{fs, path::Path};

use serde::{Deserialize, Serialize};

use crate::{db::content_hash, files};

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Encoding {
    Utf8,
    /// With a byte order mark, as the two others always have.
    Utf8Bom,
    Utf16Le,
    Utf16Be,
}

impl Encoding {
    fn mark(self) -> &'static [u8] {
        match self {
            Encoding::Utf8 => b"",
            Encoding::Utf8Bom => b"\xEF\xBB\xBF",
            Encoding::Utf16Le => b"\xFF\xFE",
            Encoding::Utf16Be => b"\xFE\xFF",
        }
    }

    fn encode(self, text: &str) -> Vec<u8> {
        let mut bytes = self.mark().to_vec();
        match self {
            Encoding::Utf8 | Encoding::Utf8Bom => bytes.extend_from_slice(text.as_bytes()),
            Encoding::Utf16Le => bytes.extend(text.encode_utf16().flat_map(u16::to_le_bytes)),
            Encoding::Utf16Be => bytes.extend(text.encode_utf16().flat_map(u16::to_be_bytes)),
        }
        bytes
    }
}

#[derive(Serialize)]
pub struct TextFile {
    text: String,
    encoding: Encoding,
    hash: String,
}

/// Nothing when the bytes are no UTF-8, nor UTF-16 with its mark. A NUL means another encoding or no text at all.
fn decode(bytes: &[u8]) -> Option<(String, Encoding)> {
    let encoding = [Encoding::Utf8Bom, Encoding::Utf16Le, Encoding::Utf16Be]
        .into_iter()
        .find(|encoding| bytes.starts_with(encoding.mark()))
        .unwrap_or(Encoding::Utf8);
    let rest = &bytes[encoding.mark().len()..];
    let wide = |unit: fn([u8; 2]) -> u16| {
        let (pairs, odd) = rest.as_chunks::<2>();
        if odd.is_empty() { String::from_utf16(&pairs.iter().map(|&pair| unit(pair)).collect::<Vec<_>>()).ok() } else { None }
    };
    let text = match encoding {
        Encoding::Utf8 | Encoding::Utf8Bom => String::from_utf8(rest.to_vec()).ok(),
        Encoding::Utf16Le => wide(u16::from_le_bytes),
        Encoding::Utf16Be => wide(u16::from_be_bytes),
    }?;
    (!text.contains('\0')).then_some((text, encoding))
}

pub fn open(path: &str) -> Result<TextFile, String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let (text, encoding) = decode(&bytes).ok_or_else(|| {
        let name = Path::new(path).file_name().unwrap_or_default().to_string_lossy();
        format!("{name} is not in UTF-8 or UTF-16")
    })?;
    Ok(TextFile { text, encoding, hash: content_hash(&bytes) })
}

/// Writes the file whose content hash was `hash`, and returns the new hash.
pub fn save(path: &str, hash: &str, force: bool, encoding: Encoding, text: &str) -> Result<String, String> {
    let checked = files::check_writable(path, force, |current| content_hash(current) == hash)?;
    let (tmp, bytes) =
        files::write_beside(path, |tmp| fs::write(tmp, encoding.encode(text)).map_err(|e| e.to_string()))?;
    files::replace(&tmp, path, checked)?;
    Ok(content_hash(&bytes))
}

/// The bytes of a picture shown in the text file `file`. Never by a network path: that would reach out to a server that
/// the text names.
pub fn picture(file: &str, path: &str) -> Result<Vec<u8>, String> {
    let slash = |c| c == Some('/') || c == Some('\\');
    let mut start = path.chars();
    if path.contains('?') || (slash(start.next()) && slash(start.next())) {
        return Err("not a path on this computer".into());
    }
    let path = Path::new(file).parent().unwrap_or(Path::new("")).join(path);
    if !path.is_file() {
        return Err("not found".into());
    }
    fs::read(path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(name: &str, bytes: &[u8]) -> String {
        let path = std::env::temp_dir().join(format!("folium-text-{name}-{}.txt", std::process::id()));
        fs::write(&path, bytes).unwrap();
        path.to_str().unwrap().into()
    }

    #[test]
    fn a_file_saved_as_it_was_read_keeps_every_byte() {
        let text = "Tiếng Việt\r\nhai\nba\rbốn 𝄞\u{feff}\r\n\r\n";
        for (name, encoding) in [
            ("utf8", Encoding::Utf8),
            ("bom", Encoding::Utf8Bom),
            ("le", Encoding::Utf16Le),
            ("be", Encoding::Utf16Be),
        ] {
            for text in [text, "", "\n"] {
                let bytes = encoding.encode(text);
                let path = at(name, &bytes);
                let read = open(&path).unwrap();
                assert_eq!((read.text.as_str(), read.encoding), (text, encoding));
                let hash = save(&path, &read.hash, false, read.encoding, &read.text).unwrap();
                assert_eq!(fs::read(&path).unwrap(), bytes);
                assert_eq!(hash, read.hash);
                fs::remove_file(path).unwrap();
            }
        }
        assert_eq!(Encoding::Utf16Le.encode("ế"), b"\xFF\xFE\xBF\x1E");
        assert_eq!(Encoding::Utf16Be.encode("ế"), b"\xFE\xFF\x1E\xBF");
    }

    #[test]
    fn reads_pictures_beside_the_file_and_nothing_from_the_network() {
        let path = at("picture", b"bytes");
        let dir = Path::new(&path).parent().unwrap();
        let name = Path::new(&path).file_name().unwrap().to_str().unwrap();
        let file = dir.join("a.md");
        let file = file.to_str().unwrap();
        let folder = dir.file_name().unwrap().to_str().unwrap();
        for found in [name.to_string(), format!("./{name}"), format!("../{folder}/{name}"), path.clone()] {
            assert_eq!(picture(file, &found).unwrap(), b"bytes", "{found}");
        }
        // The same file by paths that go through a server or a device.
        let shared = path.replacen(':', "$", 1);
        for refused in [
            format!(r"\\localhost\{shared}"),
            format!("//localhost/{shared}"),
            format!(r"\/localhost\{shared}"),
            format!(r"\\?\{path}"),
            format!(r"\??\{path}"),
            format!(r"\\.\{path}"),
            "missing.png".into(),
            ".".into(),
            String::new(),
        ] {
            assert!(picture(file, &refused).is_err(), "{refused}");
        }
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn refuses_other_encodings() {
        let cases: [(&str, &[u8]); 7] = [
            ("windows-1252", b"caf\xE9"),
            ("utf16-without-mark", b"a\0b\0"),
            ("odd", b"\xFF\xFEa"),
            ("half-a-pair", b"\xFF\xFE\x34\xD8"),
            ("utf32", b"\xFF\xFE\0\0a\0\0\0"),
            ("broken-after-mark", b"\xEF\xBB\xBF\xFF"),
            ("binary", b"PK\x03\x04\0\0"),
        ];
        for (name, bytes) in cases {
            let path = at(name, bytes);
            let error = open(&path).err().unwrap();
            assert!(error.contains(name) && error.ends_with("is not in UTF-8 or UTF-16"), "{error}");
            fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn never_overwrites_another_program_unasked() {
        let path = at("changed", b"old");
        let read = open(&path).unwrap();
        fs::write(&path, "theirs").unwrap();
        assert_eq!(save(&path, &read.hash, false, read.encoding, "ours").unwrap_err(), files::CHANGED);
        assert_eq!(fs::read(&path).unwrap(), b"theirs");
        save(&path, &read.hash, true, read.encoding, "ours").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"ours");
        fs::remove_file(path).unwrap();
    }
}
