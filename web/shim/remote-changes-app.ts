/**
 * Connects the remote change watcher to the running app: it follows the open
 * project in the app's own store (so it works whether or not Source Watch is
 * on) and refreshes with the app's own functions, the same steps the desktop
 * build takes after a file-watcher event (src/lib/project-file-sync.ts,
 * refreshAfterFileChanges): reload the file tree, then reread the open page if
 * it changed.
 */
import { readFile } from "@/commands/fs"
import { normalizePath } from "@/lib/path-utils"
import { refreshProjectFileTree } from "@/lib/project-file-tree-refresh"
import { useWikiStore } from "@/stores/wiki-store"
import { invoke } from "./core"
import { createRemoteChangeWatcher, type RemoteRefresh } from "./remote-changes"

export async function refreshFromRemote(r: RemoteRefresh): Promise<void> {
  const project = useWikiStore.getState().project
  if (!project || project.id !== r.projectId) return
  const pp = normalizePath(r.projectPath)
  await refreshProjectFileTree(pp, { projectId: r.projectId, bumpDataVersion: true })

  const selected = useWikiStore.getState().selectedFile
  if (!selected) return
  const sel = normalizePath(selected)
  const rel = sel.startsWith(`${pp}/`) ? sel.slice(pp.length + 1) : sel
  if (!r.full && !r.paths.includes(rel)) return
  try {
    const content = await readFile(selected)
    if (useWikiStore.getState().selectedFile === selected) useWikiStore.getState().setFileContent(content)
  } catch (err) {
    console.warn("[wiki-end] could not reload the open page:", err)
  }
}

export function startRemoteChanges(): void {
  const watcher = createRemoteChangeWatcher({ invoke: (cmd, args) => invoke(cmd, args), refresh: refreshFromRemote })
  let watching: string | null = null
  const follow = (project: { id: string; path: string } | null) => {
    const key = project ? `${project.id}\u0000${project.path}` : null
    if (key === watching) return
    watching = key
    if (project) void watcher.start(project.id, normalizePath(project.path))
    else watcher.stop()
  }
  follow(useWikiStore.getState().project)
  useWikiStore.subscribe((state) => follow(state.project))
}
