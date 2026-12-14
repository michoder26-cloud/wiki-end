// Command table: Tauri command name → handler. Names and argument keys are
// exactly what the upstream frontend sends (see web/design/COMMAND-SPEC.md).
import * as agent from "../agent"
import * as history from "../history"
import type { ChangeLog } from "../changes"
import type { Fetcher } from "../embedding"
import { normalizeVirtualPath } from "../paths"
import type { VectorStore } from "../vectors"
import type { Vfs } from "../vfs"
import { str, type Args } from "./args"
import * as fs from "./fs"
import * as project from "./project"
import * as vector from "./vector"
import { orgToMarkdown } from "../wiki"
import { parseWebSearchArgs, webSearch } from "../websearch"
import * as wiki from "./wiki"

export interface CommandContext {
  vfs: Vfs
  now: () => number
  changes: ChangeLog
  vectors: VectorStore
  /** Outbound HTTP for embedding requests (replaced by a stub in tests). */
  fetch: Fetcher
}

export type Handler = (ctx: CommandContext, args: Args) => unknown | Promise<unknown>

const fsCtx = (c: CommandContext): fs.FsContext => ({ ...c, orgToMarkdown })
const wrap =
  (f: (c: fs.FsContext, a: Args) => unknown): Handler =>
  (c, a) =>
    f(fsCtx(c), a)

const projectPathOf = (args: Args, op: string) => fs.vpath(str(args, "projectPath", op), op)

const EMPTY_QUEUE = () => ({ version: 1, tasks: [] as unknown[] })
const EMPTY_RESCAN = () => ({ queue: EMPTY_QUEUE(), changedTasks: [] as unknown[] })

export const COMMANDS: Record<string, Handler> = {
  // fs.rs
  read_file: wrap(fs.readFile),
  preprocess_file: wrap(fs.preprocessFile),
  write_file: wrap(fs.writeFile),
  write_file_atomic: wrap(fs.writeFileAtomic),
  write_file_base64: wrap(fs.writeFileBase64),
  list_directory: wrap(fs.listDirectory),
  copy_file: wrap(fs.copyFile),
  copy_directory: wrap(fs.copyDirectory),
  delete_file: (c, a) => {
    const result = fs.deleteFile(fsCtx(c), a)
    // A project's vectors lived inside its folder on the desktop.
    c.vectors.dropUnder(normalizeVirtualPath(a.path, "delete_file"))
    return result
  },
  create_directory: wrap(fs.createDirectory),
  file_exists: wrap(fs.fileExists),
  get_file_modified_time: wrap(fs.getFileModifiedTime),
  get_file_size: wrap(fs.getFileSize),
  get_file_md5: wrap(fs.getFileMd5),
  read_file_as_base64: wrap(fs.readFileAsBase64),
  apply_text_selection_edit: wrap(fs.applyTextSelectionEdit),

  // project.rs
  create_project: (c, a) => project.createProject(c, a),
  open_project: (c, a) => project.openProject(c, a),
  open_project_folder: (c, a) => project.openProjectFolder(c, a),
  open_path_in_project: (c, a) => project.openPathInProject(c, a),

  // search.rs, fs.rs (links), project_maintenance.rs
  search_project: (c, a) => wiki.searchProject(c, a),
  get_page_links: (c, a) => wiki.getPageLinks(c, a),
  find_related_wiki_pages: (c, a) => wiki.findRelatedWikiPages(c, a),
  create_missing_wiki_page: (c, a) => wiki.createMissingWikiPage(c, a),
  rebuild_wiki_index: (c, a) => wiki.rebuildIndex(c, a),

  // agent/tools.rs, agent/skills.rs: the server half of the chat agent (web/design/AGENT-CONTRACT.md)
  agent_list_skills: (c, a) => agent.agentListSkills(c, a),
  agent_load_skills: (c, a) => agent.agentLoadSkills(c, a),
  agent_tool: (c, a) => agent.agentTool(c, a),

  // vectorstore.rs (v2 chunk table) and the embedding HTTP client in search.rs.
  // vector_optimize_chunks, vector_drop_legacy and vector_legacy_row_count are
  // answered in the browser (web/shim/core.ts).
  vector_upsert_chunks: (c, a) => vector.upsertChunks(c, a),
  vector_search_chunks: (c, a) => vector.searchChunks(c, a),
  vector_delete_page: (c, a) => vector.deletePage(c, a),
  vector_count_chunks: (c, a) => vector.countChunks(c, a),
  vector_clear_chunks: (c, a) => vector.clearChunks(c, a),
  embedding_fetch: (c, a) => vector.embeddingFetch(c, a),
  embedding_fetch_batch: (c, a) => vector.embeddingFetchBatch(c, a),

  // file_history.rs
  get_file_history_settings: (c, a) => history.getSettings(c.vfs, projectPathOf(a, "get_file_history_settings")),
  set_file_history_settings: (c, a) =>
    history.setSettings(c.vfs, projectPathOf(a, "set_file_history_settings"), a.settings),
  get_file_history_stats: (c, a) => history.getStats(c.vfs, projectPathOf(a, "get_file_history_stats")),
  clear_file_history: (c, a) => history.clearHistory(c.vfs, projectPathOf(a, "clear_file_history")),
  list_file_history: (c, a) =>
    history.listHistory(c.vfs, projectPathOf(a, "list_file_history"), fs.vpath(str(a, "filePath", "list_file_history"), "list_file_history")),
  restore_file_history: (c, a) =>
    history.restoreHistory(
      c.vfs,
      projectPathOf(a, "restore_file_history"),
      fs.vpath(str(a, "filePath", "restore_file_history"), "restore_file_history"),
      str(a, "entryId", "restore_file_history"),
      c.now(),
    ),

  // file_sync.rs: in the web build only the app writes files, so there is
  // nothing to watch (COMMAND-SPEC.md §4).
  start_project_file_watcher: () => EMPTY_RESCAN(),
  stop_project_file_watcher: () => null,
  rescan_project_files: () => EMPTY_RESCAN(),
  invalidate_project_file_snapshot_paths: () => null,
  get_file_change_queue: () => EMPTY_QUEUE(),
  retry_file_change_task: () => EMPTY_QUEUE(),
  ignore_file_change_task: () => EMPTY_QUEUE(),

  // wiki-end only: changes made over MCP since a cursor (web/shim/remote-changes.ts).
  get_external_changes: (c, a) => {
    const raw = a.since
    if (raw !== null && raw !== undefined && !(typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0)) {
      throw "since must be a whole number or null"
    }
    const since = raw === null || raw === undefined ? null : raw
    return c.changes.since(projectPathOf(a, "get_external_changes"), since)
  },

  // external_search.rs: the Durable Object makes the request the browser cannot (CORS).
  web_search: (_c, a) => {
    const { query, config, maxResults } = parseWebSearchArgs(a)
    return webSearch(query, config, maxResults, (url, init) => fetch(url, init))
  },

  // Desktop-only status commands that never reject in Tauri (lib.rs:39-62).
  clip_server_status: () => "disabled",
  api_server_status: () => "disabled",
  api_server_reload_config: () => "ok",
}
