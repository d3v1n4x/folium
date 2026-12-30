//! The table of contents, read and written object by object: an entry that stays keeps its own destination,
//! action and style, and only its place in the tree and, when renamed, its title change.

use std::collections::{HashMap, HashSet};

use mupdf::{Point, pdf::PdfObject};
use serde::{Deserialize, Serialize};

use super::Pdf;

/// One entry. `id` is its object number, none for a new one; `page` is none when it leads nowhere in this file.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Item {
    pub id: Option<i32>,
    pub title: String,
    pub page: Option<i32>,
    /// Points from the page's top.
    pub top: f32,
    pub open: bool,
    pub children: Vec<Item>,
}

type Objects = HashMap<i32, PdfObject>;
type Res<T> = Result<T, mupdf::Error>;

/// A PDF text string as UTF-16 hex, which every reader decodes the same way.
fn text_string(text: &str) -> String {
    let hex: String = text.encode_utf16().map(|unit| format!("{unit:04X}")).collect();
    format!("<FEFF{hex}>")
}

impl Pdf {
    pub fn outline(&self) -> Result<Vec<Item>, String> {
        self.walk(&mut Objects::new()).map_err(|e| e.to_string())
    }

    /// Every entry, and in `objects` the reference to each.
    fn walk(&self, objects: &mut Objects) -> Res<Vec<Item>> {
        let Some(root) = self.doc.catalog()?.get_dict("Outlines")? else { return Ok(Vec::new()) };
        self.level(root.get_dict("First")?, objects, &mut HashSet::new())
    }

    fn level(&self, mut next: Option<PdfObject>, objects: &mut Objects, seen: &mut HashSet<i32>) -> Res<Vec<Item>> {
        let mut items = Vec::new();
        while let Some(object) = next {
            let id = object.as_indirect()?;
            // A broken file can chain entries in a circle.
            if id == 0 || !seen.insert(id) {
                break;
            }
            let title = match object.get_dict("Title")? {
                Some(t) => t.as_string_lossy()?,
                None => String::new(),
            };
            let (page, top) = self.destination(&object).unwrap_or(None).map_or((None, 0.0), |(p, t)| (Some(p), t));
            let count = match object.get_dict("Count")? {
                Some(c) => c.as_int()?,
                None => 0,
            };
            next = object.get_dict("Next")?;
            let first = object.get_dict("First")?;
            objects.insert(id, object);
            let children = self.level(first, objects, seen)?;
            items.push(Item { id: Some(id), title, page, top, open: count >= 0, children });
        }
        Ok(items)
    }

    /// Page and height an entry leads to.
    fn destination(&self, entry: &PdfObject) -> Res<Option<(i32, f32)>> {
        let mut dest = entry.get_dict("Dest")?;
        if dest.is_none() {
            if let Some(action) = entry.get_dict("A")? {
                if action.get_dict("S")?.and_then(|s| s.as_name().ok()).as_deref() == Some(b"GoTo") {
                    dest = action.get_dict("D")?;
                }
            }
        }
        let Some(mut dest) = dest else { return Ok(None) };
        let catalog = self.doc.catalog()?;
        if dest.is_name()? {
            let name = String::from_utf8_lossy(&dest.as_name()?).into_owned();
            let Some(found) = catalog.get_dict("Dests")?.and_then(|d| d.get_dict(name.as_str()).ok().flatten()) else {
                return Ok(None);
            };
            dest = found;
        } else if dest.is_string()? {
            let name = dest.as_string_lossy()?;
            let Some(tree) = catalog.get_dict("Names")?.and_then(|n| n.get_dict("Dests").ok().flatten()) else {
                return Ok(None);
            };
            let Some(found) = self.doc.load_name_tree(tree)?.get_dict(name.as_str())? else { return Ok(None) };
            dest = found;
        }
        if dest.is_dict()? {
            let Some(d) = dest.get_dict("D")? else { return Ok(None) };
            dest = d;
        }
        if !dest.is_array()? {
            return Ok(None);
        }
        let Some(page) = dest.get_array(0)? else { return Ok(None) };
        let page = self.doc.lookup_page_number(&page)?;
        if page < 0 {
            return Ok(None);
        }
        let at = match dest.get_array(1)?.and_then(|k| k.as_name().ok()).as_deref() {
            Some(b"XYZ") => dest.get_array(3)?,
            Some(b"FitH" | b"FitBH") => dest.get_array(2)?,
            _ => None,
        };
        let top = match at {
            Some(y) if y.is_number()? => {
                let ctm = self.doc.find_page(page)?.page_ctm()?;
                Point { x: 0.0, y: y.as_float()? }.transform(&ctm).y.max(0.0)
            }
            _ => 0.0,
        };
        Ok(Some((page, top)))
    }

    /// An entry that another tab took out of the table of contents: its object is still in the file.
    fn unlinked(&self, item: &Item) -> Option<PdfObject> {
        let entry = self.doc.new_indirect(item.id?, 0).ok()?;
        entry.is_dict().ok()?.then_some(())?;
        entry.get_dict("Title").ok()??;
        entry.get_dict("Parent").ok()??;
        (self.destination(&entry).ok()?.map(|(page, _)| page) == item.page).then_some(entry)
    }

    /// The height of a destination, `top` points below the top of its page; null when it cannot be told.
    fn height(&self, page: &PdfObject, top: f32) -> Res<PdfObject> {
        let ctm = page.page_ctm()?;
        if top > 0.0 && ctm.d != 0.0 { self.doc.new_real((top - ctm.f) / ctm.d) } else { Ok(self.doc.new_null()) }
    }

    /// Makes the table of contents what `items` describes.
    pub fn set_outline(&mut self, items: &[Item]) -> Result<(), String> {
        let mut objects = Objects::new();
        let before = self.walk(&mut objects).map_err(|e| e.to_string())?;
        let mut titles = HashMap::new();
        let mut stack: Vec<&Item> = before.iter().collect();
        while let Some(item) = stack.pop() {
            titles.insert(item.id, item.title.clone());
            stack.extend(&item.children);
        }
        self.write_outline(items, &mut objects, &titles).map_err(|e| e.to_string())?;
        self.dirty = true;
        Ok(())
    }

    fn write_outline(&mut self, items: &[Item], objects: &mut Objects, titles: &HashMap<Option<i32>, String>) -> Res<()> {
        let mut catalog = self.doc.catalog()?;
        if items.is_empty() {
            return catalog.dict_delete("Outlines");
        }
        let mut root = match catalog.get_dict("Outlines")? {
            Some(root) if root.as_indirect()? != 0 => root,
            _ => {
                let mut dict = self.doc.new_dict()?;
                dict.dict_put("Type", self.doc.new_name("Outlines")?)?;
                let root = self.doc.add_object(&dict)?;
                catalog.dict_put("Outlines", root.clone())?;
                root
            }
        };
        let visible = self.write_level(&mut root, items, objects, titles)?;
        root.dict_put("Count", self.doc.new_int(visible)?)
    }

    /// Links `items` under `parent` and returns how many entries show when it is open.
    fn write_level(
        &mut self,
        parent: &mut PdfObject,
        items: &[Item],
        objects: &mut Objects,
        titles: &HashMap<Option<i32>, String>,
    ) -> Res<i32> {
        let mut refs = Vec::with_capacity(items.len());
        for item in items {
            let known = item.id.and_then(|id| objects.remove(&id));
            let mut entry = match known.or_else(|| if titles.contains_key(&item.id) { None } else { self.unlinked(item) }) {
                Some(entry) => entry,
                None => {
                    let mut dict = self.doc.new_dict()?;
                    if let Some(page) = item.page {
                        let mut dest = self.doc.new_array()?;
                        let page = self.doc.find_page(page)?;
                        let height = self.height(&page, item.top)?;
                        dest.array_push(page)?;
                        dest.array_push(self.doc.new_name("XYZ")?)?;
                        for value in [self.doc.new_null(), height, self.doc.new_null()] {
                            dest.array_push(value)?;
                        }
                        dict.dict_put("Dest", dest)?;
                    }
                    self.doc.add_object(&dict)?
                }
            };
            if titles.get(&item.id) != Some(&item.title) {
                entry.dict_put("Title", self.doc.new_object_from_str(&text_string(&item.title))?)?;
            }
            refs.push(entry);
        }
        let mut visible = 0;
        for (i, item) in items.iter().enumerate() {
            let mut entry = refs[i].clone();
            entry.dict_put("Parent", parent.clone())?;
            match i.checked_sub(1) {
                Some(before) => entry.dict_put("Prev", refs[before].clone())?,
                None => entry.dict_delete("Prev")?,
            }
            match refs.get(i + 1) {
                Some(after) => entry.dict_put("Next", after.clone())?,
                None => entry.dict_delete("Next")?,
            }
            visible += 1;
            if item.children.is_empty() {
                for key in ["First", "Last", "Count"] {
                    entry.dict_delete(key)?;
                }
            } else {
                let below = self.write_level(&mut entry, &item.children, objects, titles)?;
                entry.dict_put("Count", self.doc.new_int(if item.open { below } else { -below })?)?;
                if item.open {
                    visible += below;
                }
            }
        }
        if let (Some(first), Some(last)) = (refs.first(), refs.last()) {
            parent.dict_put("First", first.clone())?;
            parent.dict_put("Last", last.clone())?;
        }
        Ok(visible)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    fn new(title: &str, page: i32) -> Item {
        Item { title: title.into(), page: Some(page), open: true, ..Item::default() }
    }

    fn shape(items: &[Item]) -> Vec<(String, Option<i32>, usize)> {
        fn walk(items: &[Item], depth: usize, out: &mut Vec<(String, Option<i32>, usize)>) {
            for item in items {
                out.push((item.title.clone(), item.page, depth));
                walk(&item.children, depth + 1, out);
            }
        }
        let mut out = Vec::new();
        walk(items, 0, &mut out);
        out
    }

    #[test]
    fn entries_are_added_renamed_moved_and_deleted() {
        let path = std::env::temp_dir().join("folium-outline.pdf");
        let path = path.to_str().unwrap();
        let original = fs::read(format!("{}/../fixtures/sample-links.pdf", env!("CARGO_MANIFEST_DIR"))).unwrap();
        fs::write(path, &original).unwrap();
        let reopen = || Pdf::open(path).unwrap();
        let mut pdf = reopen();
        pdf.set_outline(&[]).unwrap();
        let mut one = new("Chương một", 0);
        one.children.push(new("Mục 1.1", 1));
        pdf.set_outline(&[one, new("Chương hai (2)", 2)]).unwrap();
        assert!(pdf.dirty);
        pdf.save(false).unwrap();

        let mut pdf = reopen();
        let mut items = pdf.outline().unwrap();
        assert_eq!(
            shape(&items),
            [("Chương một".into(), Some(0), 0), ("Mục 1.1".into(), Some(1), 1), ("Chương hai (2)".into(), Some(2), 0)]
        );

        // A destination with a height, as other programs write them, survives moving and renaming.
        let second = items[1].id.unwrap();
        let mut objects = Objects::new();
        pdf.walk(&mut objects).unwrap();
        let mut dest = pdf.doc.new_array().unwrap();
        dest.array_push(pdf.doc.find_page(2).unwrap()).unwrap();
        for value in ["/XYZ", "null", "500", "null"] {
            dest.array_push(pdf.doc.new_object_from_str(value).unwrap()).unwrap();
        }
        objects.get_mut(&second).unwrap().dict_put("Dest", dest).unwrap();
        let top = pdf.outline().unwrap()[1].top;
        assert!(top > 0.0);

        let mut moved = items.pop().unwrap();
        let mut first = items.pop().unwrap();
        moved.title = "Đổi tên".into();
        first.children.clear();
        moved.children.push(first);
        moved.children.push(new("Mới", 1));
        pdf.set_outline(&[moved]).unwrap();
        pdf.save(false).unwrap();
        let mut pdf = reopen();
        let items = pdf.outline().unwrap();
        assert_eq!(
            shape(&items),
            [("Đổi tên".into(), Some(2), 0), ("Chương một".into(), Some(0), 1), ("Mới".into(), Some(1), 1)]
        );
        assert_eq!(items[0].top, top);
        // Another reader of the outline agrees.
        let other = pdf.doc.outlines().unwrap();
        assert_eq!((other[0].title.as_str(), other[0].down.len()), ("Đổi tên", 2));

        pdf.set_outline(&[]).unwrap();
        pdf.save(false).unwrap();
        assert!(reopen().outline().unwrap().is_empty());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn an_entry_deleted_by_another_tab_can_be_kept() {
        let path = std::env::temp_dir().join("folium-outline-kept.pdf");
        let path = path.to_str().unwrap();
        fs::write(path, fs::read(format!("{}/../fixtures/sample-links.pdf", env!("CARGO_MANIFEST_DIR"))).unwrap()).unwrap();
        let mut pdf = Pdf::open(path).unwrap();
        let web = Item { title: "Trang web".into(), ..Item::default() };
        pdf.set_outline(&[web, Item { top: 120.0, ..new("Giữa trang", 2) }]).unwrap();
        let mut objects = Objects::new();
        let items = pdf.walk(&mut objects).unwrap();
        assert!((items[1].top - 120.0).abs() < 0.1, "a new entry leads to its height");
        let action = pdf.doc.new_object_from_str("<</S/URI/URI(https://example.com)>>").unwrap();
        objects.get_mut(&items[0].id.unwrap()).unwrap().dict_put("A", action).unwrap();
        pdf.save(false).unwrap();

        let mut pdf = Pdf::open(path).unwrap();
        pdf.set_outline(&items[1..]).unwrap();
        pdf.save(false).unwrap();
        let mut pdf = Pdf::open(path).unwrap();
        let mut kept = items.clone();
        kept[0].title = "Đổi tên".into();
        pdf.set_outline(&kept).unwrap();
        pdf.save(false).unwrap();
        let pdf = Pdf::open(path).unwrap();
        let mut objects = Objects::new();
        assert_eq!(pdf.walk(&mut objects).unwrap(), kept);
        assert!(objects[&items[0].id.unwrap()].get_dict("A").unwrap().is_some(), "it still opens the page");

        // Its number is another object now: made again from its page.
        let mut pdf = Pdf::open(path).unwrap();
        let stranger = Item { id: Some(1), ..items[1].clone() };
        pdf.set_outline(&[stranger]).unwrap();
        let made = pdf.outline().unwrap();
        assert_ne!(made[0].id, Some(1));
        assert_eq!((made[0].title.as_str(), made[0].page), ("Giữa trang", Some(2)));
        assert!((made[0].top - 120.0).abs() < 0.1);
        fs::remove_file(path).unwrap();
    }
}
