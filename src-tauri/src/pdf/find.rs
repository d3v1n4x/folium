//! Text search on one page: ignoring case, not diacritics, whatever Unicode form the file uses.

use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use super::{Line, Pdf};

/// NFC lower case with runs of spaces as one; `from[i]` is the source char that `out[i]` came from.
fn fold(chars: impl Iterator<Item = char>) -> (Vec<char>, Vec<usize>) {
    let (mut out, mut from) = (Vec::new(), Vec::new());
    // A letter and the marks typed after it compose together.
    let mut cluster = (String::new(), 0);
    let mut flush = |(text, at): &mut (String, usize)| {
        for c in text.nfc().flat_map(char::to_lowercase) {
            let c = if c.is_whitespace() { ' ' } else { c };
            if c != ' ' || out.last() != Some(&' ') {
                out.push(c);
                from.push(*at);
            }
        }
        text.clear();
    };
    for (i, c) in chars.enumerate() {
        if !is_combining_mark(c) {
            flush(&mut cluster);
            cluster.1 = i;
        }
        cluster.0.push(c);
    }
    flush(&mut cluster);
    (out, from)
}

/// The quads of every match on a page, one quad per line the match runs over.
fn matches(lines: &[Line], query: &str) -> Vec<Vec<[f32; 6]>> {
    let needle = fold(query.trim().chars()).0;
    if needle.is_empty() {
        return Vec::new();
    }
    // Lines are joined by a space, which belongs to no quad.
    let mut chars = Vec::new();
    let mut at: Vec<Option<(usize, usize)>> = Vec::new();
    for (l, line) in lines.iter().enumerate() {
        for (c, ch) in line.text.chars().enumerate() {
            chars.push(ch);
            at.push(Some((l, c)));
        }
        chars.push(' ');
        at.push(None);
    }
    let (hay, from) = fold(chars.iter().copied());
    let mut found = Vec::new();
    let mut i = 0;
    while i + needle.len() <= hay.len() {
        if hay[i..i + needle.len()] != needle[..] {
            i += 1;
            continue;
        }
        let end = from.get(i + needle.len()).copied().unwrap_or(chars.len());
        let mut quads: Vec<(usize, [f32; 6])> = Vec::new();
        for &(l, c) in at[from[i]..end.max(from[i] + 1)].iter().flatten() {
            if chars_is_space(lines, l, c) {
                continue;
            }
            let q = lines[l].quads[c];
            match quads.last_mut() {
                Some((line, quad)) if *line == l => (quad[2], quad[3]) = (q[2], q[3]),
                _ => quads.push((l, q)),
            }
        }
        found.push(quads.into_iter().map(|(_, q)| q).collect());
        i += needle.len();
    }
    found
}

fn chars_is_space(lines: &[Line], l: usize, c: usize) -> bool {
    lines[l].text.chars().nth(c).is_some_and(char::is_whitespace)
}

impl Pdf {
    pub fn find(&self, page: i32, query: &str) -> Result<Vec<Vec<[f32; 6]>>, mupdf::Error> {
        Ok(matches(&self.text(page)?, query))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A line whose i-th char covers x from i to i + 1.
    fn line(text: &str, y: f32) -> Line {
        let quads = (0..text.chars().count()).map(|i| {
            let x = i as f32;
            [x, y, x + 1.0, y, x, y + 1.0]
        });
        Line { text: text.into(), quads: quads.collect() }
    }

    fn spans(lines: &[Line], query: &str) -> Vec<Vec<(f32, f32, f32)>> {
        matches(lines, query).iter().map(|m| m.iter().map(|q| (q[0], q[2], q[1])).collect()).collect()
    }

    #[test]
    fn ignores_case_but_not_diacritics() {
        let lines = [line("Đường đến ĐƯỜNG duong", 0.0)];
        assert_eq!(spans(&lines, "đường"), [[(0.0, 5.0, 0.0)], [(10.0, 15.0, 0.0)]]);
        assert_eq!(spans(&lines, "DUONG"), [[(16.0, 21.0, 0.0)]]);
        assert!(spans(&lines, "đuong").is_empty());
        assert!(spans(&lines, "  ").is_empty());
    }

    #[test]
    fn matches_decomposed_text_and_over_lines() {
        let decomposed: String = "Tiếng".nfd().collect();
        let lines = [line(&format!("a {decomposed}"), 0.0), line("Việt b", 2.0)];
        let found = spans(&lines, "tiếng  việt");
        assert_eq!(found, [vec![(2.0, 2.0 + decomposed.chars().count() as f32, 0.0), (0.0, 4.0, 2.0)]]);
    }

    #[test]
    fn finds_text_of_a_real_page() {
        let pdf = Pdf::open(&format!("{}/../fixtures/sample-vietnamese.pdf", env!("CARGO_MANIFEST_DIR"))).unwrap();
        assert!(!pdf.find(0, "TIẾNG VIỆT CÓ DẤU").unwrap().is_empty());
        assert!(pdf.find(0, "tieng viet").unwrap().is_empty());
    }
}
