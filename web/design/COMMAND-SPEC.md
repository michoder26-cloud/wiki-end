# Tauri command spec for the web build

Source: upstream llm_wiki v0.6.13. Rust paths are relative to `src-tauri/src/`, and handlers are registered at `lib.rs:624-703`.

This is the contract the wiki-end Worker must reproduce. Every rule below is backed by a test in `web/worker/test/`.

## 0. Conventions
- Tauri v2 converts snake_case Rust parameter names into camelCase JS keys. A key whose value is `undefined` is dropped.
- Errors: each `Result<T,String>` rejects with a **bare string**. TS only ever calls `String(err)` on it.
- `()` becomes `null`. Struct fields stay snake_case unless the struct uses `rename_all="camelCase"`. `Option` fields come back as `null`.
- `assertAbsoluteFsPath` (fs.ts:226) checks only `writeFile`, `writeFileBase64`, `writeFileAtomic` and `createDirectory`.

## 1. fs commands
- **read_file** `{path, extractImages?}` → string.
  - A cache at `<dir>/.cache/<name>.txt` is used when its mtime ≥ the source's.
  - Extension branches: pdf, org, office and epub/mobi are extracted. Images give `"[Image: name (X.X KB)]"`, media gives `"[Media: name (X.X MB)]"`, and pages/numbers/key give `"[Document: name — text extraction not supported for .ext format]"`. Anything else is read as UTF-8.
  - Missing file → `"File does not exist: '<path>'"`. Non-UTF-8 → `"Failed to read file '<p>' as text: ... (likely binary, locked, or non-UTF-8)"`.
- **write_file** `{path, contents}` → null. The path must be absolute (`"write_file requires an absolute path; got relative path '<p>'"`). Runs mkdir -p and overwrites. History: `baseline/before.ui.write_file`, then `human/ui.write_file`.
- **write_file_base64** `{path, base64}` → null. Absolute path; STANDARD base64 with padding (`"Invalid base64 for '<p>': <e>"`); mkdir -p; no history.
- **write_file_atomic** `{path, contents}` → null. Same as write_file, with history tools `before.ui.write_file_atomic` and `ui.write_file_atomic`.
- **list_directory** `{path, includeHidden: bool, maxDepth?}` → `FileNode[]`.
  - Shape: `{name, path, is_dir, children?}`. `children` is omitted when empty or at the depth limit.
  - maxDepth defaults to 30 and is clamped to 1..30. Depth 1 gives directories without children.
  - Returns the entries *of* path. Dot names are skipped unless includeHidden.
  - Sort: directories first, then raw byte order of the name.
  - Errors: `"Path does not exist: '<p>'"`, `"Path is not a directory: '<p>'"`.
- **copy_file** `{source, destination}` → null. mkdir -p, overwrite. Error: `"Failed to copy '<s>' to '<d>': <e>"`.
- **copy_directory** `{source, destination}` → string[] of copied destination files. Recursive, skips dot entries, creates empty directories. `"'<s>' is not a directory"`.
- **preprocess_file** `{path}` → string. Writes the `.cache/<name>.txt` text for extractable types, else returns `"no preprocessing needed"`.
- **delete_file** `{path}` → null. Recursive for directories. A missing path → `"Failed to delete file '<p>': ..."`.
- **find_related_wiki_pages** `{projectPath, sourceName}` → absolute paths under `projectPath/wiki/`.
  - Returns `[]` if there is no wiki. Considers `.md` only and skips index, log and overview.
  - With name = the lowercased basename, a page matches if:
    - its content contains `"name"` or `'name'`, or
    - a path component is `sources` and the filename starts with the stem, or
    - its frontmatter `sources:` (or continuation lines) contains the name.
- **create_directory** `{path}` → null. Absolute path, mkdir -p, idempotent.
- **file_exists** `{path}` → bool (files and directories).
- **get_file_modified_time** `{path}` → ms. A missing file is an error: `"Failed to get metadata for '<p>': ..."`.
- **get_file_size** `{path}` → bytes. Errors if missing.
- **get_file_md5** `{path}` → lowercase hex. Error: `"Failed to open file ..."`.
- **read_file_as_base64** `{path}` → `{base64, mimeType}`. Mime by extension: png, jpg/jpeg, gif, webp, bmp, tiff/tif, svg (`image/svg+xml`), pdf; anything else is `application/octet-stream`.
- **apply_text_selection_edit** `{projectPath, filePath, prefix, selectedText, suffix, replacement}` → new content.
  - The file must exist inside the project, and its content must equal `prefix+selectedText+suffix`. Otherwise the error is: `"The file changed after the selection was captured. Re-select the text before applying the Agent suggestion."`
  - History: `baseline/before.agent.selection_edit`, then `agent/agent.selection_edit`.
- **get_page_links** `{projectPath, filePath}` → `{outgoing, backlinks, missing}` of `{title, path|null, snippet|null}`. Rules: search.rs:168-292 and 707-780.
- **create_missing_wiki_page** `{projectPath, title, content?}` → `wiki/concepts/<stem>.md`.
  - Title is 1..200 characters; content is at most 2 MB. Stem rules are in fs.rs:1496-1535.
  - Collisions get `-2`…`-9999`. A default concept body is used when content is blank.

## 2. Project commands
- **create_project** `{name, path}` → `{name, path}`. Root = `path/name`; if it exists → `"Directory already exists: '<root>'"`. Creates the template layout (project.rs:42-194).
- **open_project** `{path}` → `{name, path}`. The folder needs `schema.md` and `wiki/`. Errors:
  - `"Path does not exist: ..."`
  - `"Path is not a directory"`
  - `"Not a valid wiki project (missing schema.md): '<p>'"`
  - `"Not a valid wiki project (missing wiki/ directory): '<p>'"`
- **open_project_folder** / **open_path_in_project**: OS actions. The web build makes them a no-op or opens a tab.
- **rebuild_wiki_index** `{projectPath}` → `{pages, groups}`. Groups by frontmatter `type`; writes `wiki/index.md` atomically (project_maintenance.rs:287-355).
- **search_project** `{projectPath, query, topK, includeContent, queryEmbedding, embeddingConfig}` → `{mode, results, tokenHits, vectorHits, graphHits}`. The algorithm is in search.rs:327-693, 928-1174 and 1718-1747. The web build has no vectors.

## 3. File history
- Stored in `<root>/.llm-wiki/history-settings.json` and `<root>/.llm-wiki/history/<fnv1a64(rel) hex16>.json`.
- Entries: `{id, path, timestamp, author: baseline|human|agent, tool, content}`. Settings: `{enabled:false, maxVersionsPerFile:10}`, max 30. Content ≤512 KB.
- Commands, all keyed by `{projectPath}`, plus `filePath` and `entryId` where needed:
  - `get_file_history_settings`, `set_file_history_settings`, `get_file_history_stats`, `clear_file_history`
  - `list_file_history` (newest first)
  - `restore_file_history`

## 4. File sync
In the web build the only writers are the app itself and MCP, so:
- `start_project_file_watcher` and `rescan_project_files` return `{queue:{version:1,tasks:[]}, changedTasks:[]}`.
- `get_file_change_queue` returns `{version:1,tasks:[]}`.
- The other file-sync commands are no-ops.
- wiki-end only: `get_external_changes {projectPath, since}` returns `{seq, gap, changes:[{path, kind, at}]}`, the MCP writes to that project after cursor `since` (paths relative to the project, kinds `created` / `modified`). `since: null` returns only the current cursor. `since` must be a whole number (a JSON number, 0 or more) or null. `gap` is true when entries after `since` were already trimmed. `web/shim/remote-changes.ts` uses it to refresh the open tab.

## 5. Other @tauri-apps imports (browser shims)
- **api/core:**
  - `invoke` goes through HTTP.
  - `convertFileSrc(absPath)` → `/api/file?path=<encoded>`.
- **api/event:** `listen` → a local event bus. There are no server events in phase 1.
- **api/window:** `getCurrentWindow` → a stub (guarded by `__TAURI_INTERNALS__`).
- **plugin-dialog:**
  - `open` (directory) → a prompt for a virtual path.
  - `open` (files) → upload, then return the virtual paths.
  - `save` → download.
  - `message` → an in-app alert.
- **plugin-opener:**
  - `openUrl` → `window.open`.
  - `openPath` → open `/api/file`.
- **plugin-autostart:** no-op.
- **plugin-http** `fetch` → `window.fetch`.
- **plugin-store** `load("app-state.json")` → `localStorage`. It holds LLM keys, so it stays in the browser.

## 6. Minimal boot path
`create_project("wiki","/projects")`, then set `lastProject = {path:"/projects/wiki"}`. After that, `open_project`, the `.llm-wiki/project.json` read/write, and `list_directory`.
