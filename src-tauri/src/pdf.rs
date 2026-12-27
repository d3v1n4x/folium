use mupdf::{Document, Error};

pub fn page_count(path: &str) -> Result<i32, Error> {
    Document::open(path)?.page_count()
}

#[cfg(test)]
mod tests {
    #[test]
    fn counts_fixture_pages() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/two-pages.pdf");
        assert_eq!(super::page_count(path).unwrap(), 2);
    }
}
