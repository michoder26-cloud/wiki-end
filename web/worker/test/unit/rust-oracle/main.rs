// Differential-test oracle for the TS ports in web/worker/src/wiki.
//
// generate.mjs copies the upstream functions VERBATIM out of
// src-tauri/src/commands/{search,fs,project_maintenance}.rs into the
// *_extracted.rs files next to this one, builds this crate offline and runs
// it on the generated cases. The file-walking commands run against real
// temporary directories.
//
// The only changes to the copied items:
// - `pub` is added so this harness can call them;
// - serde derive/attribute lines are replaced by `#[derive(Debug, Clone)]`.
//   Building any library crate fails in this sandbox (rustc cannot remove its
//   temp archive dir), so the oracle has no dependencies: the harness writes
//   the serde wire shape by hand, following the struct attributes in
//   search.rs:28-84 and project_maintenance.rs:269-274, and a std-only shim
//   stands in for the walkdir crate.
//
// Not part of the Worker build. Run: node web/worker/test/unit/rust-oracle/generate.mjs

#![allow(dead_code, unused_imports, unused_variables, unused_mut)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

mod search {
    use std::collections::{BTreeMap, BTreeSet};
    use std::fs;
    use std::path::Path;
    use crate::walkdir::WalkDir;
    include!("search_extracted.rs");

    // Not verbatim: vector search is never reached because the oracle always
    // passes `query_embedding = None`.
    async fn search_by_embedding(
        _project_path: &str,
        _query_embedding: Vec<f32>,
        _top_k: usize,
    ) -> Result<Vec<PageVectorResult>, String> {
        Ok(Vec::new())
    }
}

mod fsx {
    use std::fs;
    use std::path::Path;
    include!("fs_extracted.rs");
}

mod maint {
    use std::collections::BTreeMap;
    use std::fs::{self, File};
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use crate::walkdir::WalkDir;
    include!("maint_extracted.rs");
}

// ------------------------------------------------------- walkdir stand-in
// The walkdir crate cannot be built here (rlib archiving fails in this
// sandbox), so this std-only shim provides the API the copied code uses with
// walkdir's default behaviour: root first, then depth-first pre-order,
// siblings in `fs::read_dir` order, symlinks not followed.
mod walkdir {
    use std::fs;
    use std::path::{Path, PathBuf};

    pub struct WalkDir {
        root: PathBuf,
    }
    pub struct DirEntry {
        path: PathBuf,
        file_type: fs::FileType,
    }
    #[derive(Debug)]
    pub struct Error(String);
    impl std::fmt::Display for Error {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str(&self.0)
        }
    }
    impl DirEntry {
        pub fn path(&self) -> &Path {
            &self.path
        }
        pub fn file_type(&self) -> fs::FileType {
            self.file_type
        }
    }
    impl WalkDir {
        pub fn new<P: AsRef<Path>>(root: P) -> Self {
            WalkDir { root: root.as_ref().to_path_buf() }
        }
        pub fn follow_links(self, _yes: bool) -> Self {
            self
        }
    }
    fn walk(path: &Path, out: &mut Vec<Result<DirEntry, Error>>) {
        let entries = match fs::read_dir(path) {
            Ok(e) => e,
            Err(e) => return out.push(Err(Error(e.to_string()))),
        };
        for entry in entries {
            match entry {
                Ok(entry) => {
                    let file_type = entry.file_type().unwrap();
                    let p = entry.path();
                    out.push(Ok(DirEntry { path: p.clone(), file_type }));
                    if file_type.is_dir() {
                        walk(&p, out);
                    }
                }
                Err(e) => out.push(Err(Error(e.to_string()))),
            }
        }
    }
    impl IntoIterator for WalkDir {
        type Item = Result<DirEntry, Error>;
        type IntoIter = std::vec::IntoIter<Result<DirEntry, Error>>;
        fn into_iter(self) -> Self::IntoIter {
            let mut out = Vec::new();
            match fs::symlink_metadata(&self.root) {
                Ok(meta) => {
                    out.push(Ok(DirEntry { path: self.root.clone(), file_type: meta.file_type() }));
                    if meta.is_dir() {
                        walk(&self.root, &mut out);
                    }
                }
                Err(e) => out.push(Err(Error(e.to_string()))),
            }
            out.into_iter()
        }
    }
}

// ---------------------------------------------------------------- tiny JSON

#[derive(Debug, Clone)]
enum J {
    Null,
    Bool(bool),
    Num(f64),
    Int(u64),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

impl J {
    fn get(&self, key: &str) -> Option<&J> {
        match self {
            J::Obj(items) => items.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    fn str(&self, key: &str) -> &str {
        match self.get(key) {
            Some(J::Str(s)) => s,
            _ => panic!("missing string {key}"),
        }
    }
    fn uint(&self, key: &str) -> Option<u64> {
        match self.get(key) {
            Some(J::Num(n)) => Some(*n as u64),
            Some(J::Int(n)) => Some(*n),
            _ => None,
        }
    }
    fn boolean(&self, key: &str) -> Option<bool> {
        match self.get(key) {
            Some(J::Bool(b)) => Some(*b),
            _ => None,
        }
    }
    fn arr(&self) -> &[J] {
        match self {
            J::Arr(items) => items,
            _ => panic!("not an array"),
        }
    }
}

struct Parser<'a> {
    s: &'a [u8],
    i: usize,
}

impl<'a> Parser<'a> {
    fn ws(&mut self) {
        while self.i < self.s.len() && matches!(self.s[self.i], b' ' | b'\n' | b'\r' | b'\t') {
            self.i += 1;
        }
    }
    fn value(&mut self) -> J {
        self.ws();
        match self.s[self.i] {
            b'{' => {
                self.i += 1;
                let mut items = Vec::new();
                loop {
                    self.ws();
                    if self.s[self.i] == b'}' {
                        self.i += 1;
                        break;
                    }
                    let key = self.string();
                    self.ws();
                    assert_eq!(self.s[self.i], b':');
                    self.i += 1;
                    let value = self.value();
                    items.push((key, value));
                    self.ws();
                    if self.s[self.i] == b',' {
                        self.i += 1;
                    }
                }
                J::Obj(items)
            }
            b'[' => {
                self.i += 1;
                let mut items = Vec::new();
                loop {
                    self.ws();
                    if self.s[self.i] == b']' {
                        self.i += 1;
                        break;
                    }
                    items.push(self.value());
                    self.ws();
                    if self.s[self.i] == b',' {
                        self.i += 1;
                    }
                }
                J::Arr(items)
            }
            b'"' => J::Str(self.string()),
            b't' => {
                self.i += 4;
                J::Bool(true)
            }
            b'f' => {
                self.i += 5;
                J::Bool(false)
            }
            b'n' => {
                self.i += 4;
                J::Null
            }
            _ => {
                let start = self.i;
                while self.i < self.s.len() && matches!(self.s[self.i], b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9') {
                    self.i += 1;
                }
                J::Num(std::str::from_utf8(&self.s[start..self.i]).unwrap().parse().unwrap())
            }
        }
    }
    fn hex4(&mut self) -> u32 {
        let h = std::str::from_utf8(&self.s[self.i..self.i + 4]).unwrap();
        self.i += 4;
        u32::from_str_radix(h, 16).unwrap()
    }
    fn string(&mut self) -> String {
        assert_eq!(self.s[self.i], b'"');
        self.i += 1;
        let mut out: Vec<u8> = Vec::new();
        loop {
            let c = self.s[self.i];
            self.i += 1;
            match c {
                b'"' => break,
                b'\\' => {
                    let e = self.s[self.i];
                    self.i += 1;
                    match e {
                        b'"' => out.push(b'"'),
                        b'\\' => out.push(b'\\'),
                        b'/' => out.push(b'/'),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'u' => {
                            let mut cp = self.hex4();
                            if (0xd800..0xdc00).contains(&cp) {
                                assert_eq!(&self.s[self.i..self.i + 2], b"\\u");
                                self.i += 2;
                                let lo = self.hex4();
                                cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
                            }
                            let ch = char::from_u32(cp).expect("lone surrogate in case data");
                            let mut buf = [0u8; 4];
                            out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
                        }
                        _ => panic!("bad escape"),
                    }
                }
                _ => out.push(c),
            }
        }
        String::from_utf8(out).unwrap()
    }
}

fn write_json(v: &J, out: &mut String) {
    match v {
        J::Null => out.push_str("null"),
        J::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        J::Num(n) => {
            assert!(n.is_finite());
            out.push_str(&format!("{n}"));
        }
        J::Int(n) => out.push_str(&n.to_string()),
        J::Str(s) => {
            out.push('"');
            for ch in s.chars() {
                match ch {
                    '"' => out.push_str("\\\""),
                    '\\' => out.push_str("\\\\"),
                    c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
                    c => out.push(c),
                }
            }
            out.push('"');
        }
        J::Arr(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(item, out);
            }
            out.push(']');
        }
        J::Obj(items) => {
            out.push('{');
            for (i, (k, item)) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(&J::Str(k.clone()), out);
                out.push(':');
                write_json(item, out);
            }
            out.push('}');
        }
    }
}

fn s(v: &str) -> J {
    J::Str(v.to_string())
}
fn strs(v: &[String]) -> J {
    J::Arr(v.iter().map(|x| s(x)).collect())
}
fn obj(items: Vec<(&str, J)>) -> J {
    J::Obj(items.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}
fn opt(v: &Option<String>) -> J {
    v.as_deref().map(s).unwrap_or(J::Null)
}

// serde shapes, from the struct attributes in search.rs:28-84
fn images(v: &[search::SearchImageRef]) -> J {
    J::Arr(v.iter().map(|r| obj(vec![("url", s(&r.url)), ("alt", s(&r.alt))])).collect())
}
fn search_result(r: &search::ProjectSearchResult) -> J {
    let mut items = vec![
        ("path", s(&r.path)),
        ("title", s(&r.title)),
        ("snippet", s(&r.snippet)),
        ("titleMatch", J::Bool(r.title_match)),
        ("score", J::Num(r.score)),
    ];
    if let Some(v) = r.vector_score {
        items.push(("vectorScore", J::Num(v as f64)));
    }
    items.push(("images", images(&r.images)));
    if let Some(c) = &r.content {
        items.push(("content", s(c)));
    }
    if !r.graph_related_to.is_empty() {
        items.push(("graphRelatedTo", strs(&r.graph_related_to)));
    }
    obj(items)
}
fn search_response(r: &search::ProjectSearchResponse) -> J {
    obj(vec![
        ("mode", s(&r.mode)),
        ("results", J::Arr(r.results.iter().map(search_result).collect())),
        ("tokenHits", J::Int(r.token_hits as u64)),
        ("vectorHits", J::Int(r.vector_hits as u64)),
        ("graphHits", J::Int(r.graph_hits as u64)),
    ])
}
fn link_entries(v: &[search::PageLinkEntry]) -> J {
    J::Arr(
        v.iter()
            .map(|e| obj(vec![("title", s(&e.title)), ("path", opt(&e.path)), ("snippet", opt(&e.snippet))]))
            .collect(),
    )
}

fn result(value: Result<J, String>) -> J {
    match value {
        Ok(v) => obj(vec![("ok", v)]),
        Err(e) => obj(vec![("err", s(&e))]),
    }
}

// ---------------------------------------------------------------- harness

/// search_project_inner never awaits anything pending without an embedding.
fn block_on<F: std::future::Future>(future: F) -> F::Output {
    let waker = std::task::Waker::noop();
    let mut cx = std::task::Context::from_waker(waker);
    let mut future = std::pin::pin!(future);
    loop {
        if let std::task::Poll::Ready(value) = future.as_mut().poll(&mut cx) {
            return value;
        }
    }
}

fn temp_project(files: &J) -> PathBuf {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let id = COUNTER.fetch_add(1, Ordering::SeqCst);
    let root = std::env::temp_dir().join(format!("wiki-oracle-{}-{id}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("wiki")).unwrap();
    for file in files.arr() {
        let path = root.join(file.str("rel"));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, file.str("content")).unwrap();
    }
    root
}

fn run(case: &J) -> J {
    match case.str("op") {
        "tokenize" => strs(&search::tokenize_query(case.str("query"))),
        "title" => s(&search::extract_title(case.str("content"), case.str("fileName"))),
        "images" => images(&search::extract_image_refs(case.str("content"))),
        "snippet" => s(&search::build_snippet(case.str("content"), case.str("query"))),
        "links" => strs(&search::extract_graph_links(case.str("content"))),
        "quota" => J::Int(search::graph_result_quota(
            case.uint("limit").unwrap() as usize,
            case.uint("vectorHits").unwrap() as usize,
        ) as u64),
        "stem" => s(&fsx::safe_missing_page_stem(case.str("title"))),
        "org" => s(&fsx::org_to_markdown(case.str("content"))),
        "fm" => opt(&maint::frontmatter_value(case.str("content"), case.str("key"))),
        "search" => {
            let root = temp_project(case.get("files").unwrap());
            let out = block_on(search::search_project_inner(
                root.to_string_lossy().to_string(),
                case.str("query").to_string(),
                case.uint("topK").map(|v| v as usize).unwrap_or(20),
                case.boolean("includeContent").unwrap_or(false),
                None,
            ));
            let _ = std::fs::remove_dir_all(&root);
            result(out.map(|r| search_response(&r)))
        }
        "pageLinks" => {
            let root = temp_project(case.get("files").unwrap());
            let current = root.join(case.str("current"));
            let out = search::get_page_links_inner(root.to_str().unwrap(), current.to_str().unwrap());
            let _ = std::fs::remove_dir_all(&root);
            result(out.map(|r| {
                obj(vec![
                    ("outgoing", link_entries(&r.outgoing)),
                    ("backlinks", link_entries(&r.backlinks)),
                    ("missing", link_entries(&r.missing)),
                ])
            }))
        }
        "related" => {
            let root = temp_project(case.get("files").unwrap());
            let mut out = Vec::new();
            let res = fsx::collect_related_pages(&root.join("wiki"), case.str("source"), &mut out);
            let prefix = format!("{}/", root.to_string_lossy().replace('\\', "/"));
            let rels: Vec<String> = out
                .into_iter()
                .map(|p| {
                    let p = p.replace('\\', "/");
                    p.strip_prefix(&prefix).map(str::to_string).unwrap_or(p)
                })
                .collect();
            let _ = std::fs::remove_dir_all(&root);
            result(res.map(|_| strs(&rels)))
        }
        "rebuild" => {
            let root = temp_project(case.get("files").unwrap());
            let out = maint::rebuild_wiki_index_inner(root.to_string_lossy().into_owned()).map(|r| {
                let content = std::fs::read_to_string(root.join("wiki/index.md")).unwrap();
                obj(vec![
                    ("content", s(&content)),
                    ("pages", J::Int(r.pages as u64)),
                    ("groups", J::Int(r.groups as u64)),
                ])
            });
            let _ = std::fs::remove_dir_all(&root);
            result(out)
        }
        other => panic!("unknown op {other}"),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let input = std::fs::read_to_string(&args[1]).unwrap();
    let cases = Parser { s: input.as_bytes(), i: 0 }.value();
    let outputs = J::Arr(cases.arr().iter().map(run).collect());
    let mut text = String::new();
    write_json(&outputs, &mut text);
    std::fs::write(&args[2], text).unwrap();
}
