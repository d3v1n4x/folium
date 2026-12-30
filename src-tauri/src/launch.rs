//! Files handed over by Windows: "Open with", a double click on an associated file, or paths on a command line.

use std::{ffi::OsString, path::Path, sync::Mutex};

/// What folium opens.
const TYPES: [&str; 6] = ["pdf", "epub", "txt", "md", "json", "xml"];

/// The files to open among the arguments of a launch, the program's own name first, as absolute paths. Relative ones start
/// from `cwd`, the launch's working directory; what is not an existing file of one of the `TYPES` is left out.
pub fn files(args: impl IntoIterator<Item = OsString>, cwd: &Path) -> Vec<String> {
    let known = |path: &Path| path.extension().is_some_and(|e| TYPES.iter().any(|known| e.eq_ignore_ascii_case(known)));
    args.into_iter()
        .skip(1)
        .filter_map(|arg| std::path::absolute(cwd.join(arg)).ok())
        .filter(|path| known(path) && path.is_file())
        .filter_map(|path| path.into_os_string().into_string().ok())
        .collect()
}

/// Files waiting for the frontend, which takes them once it has restored the session.
#[derive(Default)]
pub struct Pending(Mutex<Vec<String>>);

impl Pending {
    pub fn add(&self, files: Vec<String>) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).extend(files);
    }

    pub fn take(&self) -> Vec<String> {
        std::mem::take(&mut self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A folder with spaces and Vietnamese letters in its name, holding a few files.
    fn folder(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("folium launch {name} {}", std::process::id()));
        fs::create_dir_all(dir.join("Sách của tôi")).unwrap();
        fs::create_dir_all(dir.join("folder.pdf")).unwrap();
        for file in ["a.pdf", "B.EPUB", "notes.txt", "đọc.MD", "a.json", "b.xml", "picture.png", "Sách của tôi/Truyện Kiều.pdf"] {
            fs::write(dir.join(file), b"x").unwrap();
        }
        dir
    }

    fn pick(args: &[&str], cwd: &Path) -> Vec<String> {
        files(["folium.exe"].iter().chain(args).map(OsString::from), cwd)
    }

    #[test]
    fn keeps_only_existing_files_it_can_open_in_order() {
        let dir = folder("pick");
        let found = pick(&["B.EPUB", "--flag", "notes.txt", "gone.pdf", "picture.png", "đọc.MD", "folder.pdf", "", "b.xml", "a.json", "a.pdf"], &dir);
        let expected: Vec<String> = ["B.EPUB", "notes.txt", "đọc.MD", "b.xml", "a.json", "a.pdf"].map(|f| dir.join(f).to_str().unwrap().into()).into();
        assert_eq!(found, expected);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn resolves_relative_paths_against_the_launch_folder() {
        let dir = folder("resolve");
        let inner = dir.join("Sách của tôi");
        let book = inner.join("Truyện Kiều.pdf").to_str().unwrap().to_string();
        assert_eq!(pick(&["Truyện Kiều.pdf"], &inner), [book.clone()]);
        assert_eq!(pick(&["./Sách của tôi/Truyện Kiều.pdf"], &dir), [book.clone()]);
        assert_eq!(pick(&["../Sách của tôi/Truyện Kiều.pdf"], &inner), [book.clone()]);
        // An absolute path does not depend on the folder.
        assert_eq!(pick(&[&book], Path::new("C:\\")), [book]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_program_itself_is_not_a_file() {
        let dir = folder("program");
        assert!(files([OsString::from("a.pdf")], &dir).is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn pending_files_are_taken_once_in_the_order_they_came() {
        let pending = Pending::default();
        pending.add(vec!["a".into()]);
        pending.add(vec!["b".into(), "c".into()]);
        assert_eq!(pending.take(), ["a", "b", "c"]);
        assert!(pending.take().is_empty());
    }
}
