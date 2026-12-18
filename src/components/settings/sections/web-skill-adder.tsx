// wiki-end (web build) only: add skills to .llm-wiki/skills from the Skills page.
// The desktop app has the owner's skill folders on disk; the web version has none
// of those, so without this the Skills page could never list anything.
import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { FolderUp, Plus, Sparkles } from "lucide-react"
import { Button } from "@/components/ui/button"
import { createDirectory, fileExists, writeFile, writeFileBase64 } from "@/commands/fs"
import { buildSkillFile, STARTER_SKILLS, starterSkillFiles, type SkillDraft } from "@/lib/wiki-end-skills"
import { bytesToBase64, planSkillFolderUpload, runWithLimit } from "@/lib/wiki-end-skill-upload"

interface Props {
  projectPath: string
  existingIds: string[]
  onAdded: () => Promise<void> | void
}

const EMPTY: SkillDraft = { name: "", description: "", instructions: "" }

/** Files sent to the server at the same time. */
const UPLOAD_LANES = 6
/** How many failed files to name under the result. */
const SHOWN_ERRORS = 3

async function saveFile(path: string, content: string) {
  await createDirectory(path.slice(0, path.lastIndexOf("/")))
  await writeFile(path, content)
}

export function WebSkillAdder({ projectPath, existingIds, onAdded }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<SkillDraft>(EMPTY)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const folderInput = useRef<HTMLInputElement | null>(null)

  const taken = new Set(existingIds)
  const missingStarters = starterSkillFiles(projectPath, taken)

  const addStarters = async () => {
    setBusy(true)
    setMessage(null)
    setErrors([])
    try {
      let added = 0
      for (const file of missingStarters) {
        // A folder of that name may hold a file the scan skipped; never write over it.
        if (await fileExists(file.path)) continue
        await saveFile(file.path, file.content)
        added++
      }
      setMessage(t("settings.sections.skills.web.startersAdded", { defaultValue: "Added {{count}} example skills.", count: added }))
      await onAdded()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const uploadFolder = async (picked: File[]) => {
    const plan = planSkillFolderUpload(
      projectPath,
      picked.map((file) => ({ relativePath: file.webkitRelativePath || file.name, size: file.size })),
    )
    setErrors([])
    if (plan.items.length === 0) {
      setMessage(t("settings.sections.skills.web.uploadNothing", { defaultValue: "Nothing to copy in that folder (skipped {{skipped}} files).", skipped: plan.skipped }))
      return
    }
    setBusy(true)
    const total = plan.items.length
    const progress = (done: number) =>
      setMessage(t("settings.sections.skills.web.uploading", { defaultValue: "Uploading {{done}} / {{total}}…", done, total }))
    progress(0)
    // One create_directory per folder, shared by the files in it.
    const folders = new Map<string, Promise<void>>()
    const folderFor = (dir: string) => {
      let made = folders.get(dir)
      if (!made) {
        made = createDirectory(dir)
        made.catch(() => folders.delete(dir))
        folders.set(dir, made)
      }
      return made
    }
    try {
      const result = await runWithLimit(
        plan.items,
        UPLOAD_LANES,
        async (item) => {
          await folderFor(item.path.slice(0, item.path.lastIndexOf("/")))
          // Sent as bytes, so images and scripts arrive unchanged; same path = updated.
          const bytes = new Uint8Array(await picked[item.index].arrayBuffer())
          await writeFileBase64(item.path, bytesToBase64(bytes))
        },
        progress,
      )
      setMessage(
        t("settings.sections.skills.web.uploadDone", {
          defaultValue: "Copied {{copied}} files from {{skills}} skills, skipped {{skipped}}.",
          copied: result.ok,
          skills: plan.skills,
          skipped: plan.skipped,
        }),
      )
      if (result.errors.length > 0) {
        const skillsRoot = `${projectPath}/`
        setErrors([
          t("settings.sections.skills.web.uploadFailed", { defaultValue: "{{count}} files could not be copied:", count: result.errors.length }),
          ...result.errors.slice(0, SHOWN_ERRORS).map(({ item, error }) => `${item.path.replace(skillsRoot, "")}: ${error}`),
        ])
      }
      await onAdded()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    setBusy(true)
    setMessage(null)
    setErrors([])
    try {
      const used = new Set(taken)
      let out = buildSkillFile(projectPath, draft, used)
      while (out.ok && (await fileExists(out.path))) {
        used.add(out.id)
        out = buildSkillFile(projectPath, draft, used)
      }
      if (!out.ok) {
        const reasons = {
          name: t("settings.sections.skills.web.needName", { defaultValue: "Give the skill a name." }),
          description: t("settings.sections.skills.web.needDescription", { defaultValue: "Say when the AI should use it." }),
          instructions: t("settings.sections.skills.web.needInstructions", { defaultValue: "Write what the AI should do." }),
          "too-large": t("settings.sections.skills.web.tooLarge", { defaultValue: "The instructions are too long (at most about 64 KB)." }),
        }
        setMessage(reasons[out.error])
        return
      }
      await saveFile(out.path, out.content)
      setDraft(EMPTY)
      setOpen(false)
      setMessage(t("settings.sections.skills.web.saved", { defaultValue: "Saved \"{{name}}\".", name: draft.name.trim() }))
      await onAdded()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const field = "w-full rounded-md border bg-background px-3 py-2 text-sm outline-none transition-colors placeholder:text-muted-foreground focus:border-primary"

  return (
    <div className="space-y-3 rounded-md border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => void addStarters()} disabled={busy || missingStarters.length === 0}>
          <Sparkles className="mr-1.5 h-3.5 w-3.5" />
          {missingStarters.length === 0
            ? t("settings.sections.skills.web.startersPresent", { defaultValue: "Example skills added" })
            : t("settings.sections.skills.web.addStarters", { defaultValue: "Add {{count}} example skills", count: missingStarters.length })}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen((v) => !v)} disabled={busy}>
          <Plus className="mr-1.5 h-3.5 w-3.5" />
          {t("settings.sections.skills.web.newSkill", { defaultValue: "New skill" })}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => folderInput.current?.click()} disabled={busy}>
          <FolderUp className="mr-1.5 h-3.5 w-3.5" />
          {t("settings.sections.skills.web.uploadFolder", { defaultValue: "Upload skill folder" })}
        </Button>
        <input
          ref={(el) => {
            folderInput.current = el
            // Not in React's input types; lets the person pick a whole folder.
            el?.setAttribute("webkitdirectory", "")
          }}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? [])
            e.target.value = "" // picking the same folder again uploads again
            if (picked.length > 0) void uploadFolder(picked)
          }}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {t("settings.sections.skills.web.uploadFolderHint", {
          defaultValue: "Upload skill folder: pick a folder of skills, e.g. .claude/skills on your computer. Files with the same name are updated; nothing is deleted.",
        })}
      </p>
      {missingStarters.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("settings.sections.skills.web.startersHint", {
            defaultValue: "Examples: {{names}}.",
            names: STARTER_SKILLS.map((s) => s.name).join(", "),
          })}
        </p>
      )}

      {open && (
        <div className="space-y-2">
          <input
            className={field}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder={t("settings.sections.skills.web.namePlaceholder", { defaultValue: "Name, e.g. Write product reviews" })}
          />
          <input
            className={field}
            value={draft.description}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            placeholder={t("settings.sections.skills.web.descriptionPlaceholder", { defaultValue: "When should the AI use it? e.g. When I ask for a review of a product" })}
          />
          <textarea
            className={`${field} min-h-40 font-mono`}
            value={draft.instructions}
            onChange={(e) => setDraft({ ...draft, instructions: e.target.value })}
            placeholder={t("settings.sections.skills.web.instructionsPlaceholder", { defaultValue: "What should the AI do, step by step?" })}
          />
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={() => void save()} disabled={busy}>
              {t("settings.sections.skills.web.save", { defaultValue: "Save skill" })}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)} disabled={busy}>
              {t("settings.sections.skills.web.cancel", { defaultValue: "Cancel" })}
            </Button>
          </div>
        </div>
      )}

      {message && <p className="text-xs text-muted-foreground" aria-live="polite">{message}</p>}
      {errors.length > 0 && (
        <ul className="space-y-0.5 text-xs text-destructive">
          {errors.map((line, i) => (
            <li key={i} className={i === 0 ? "" : "break-all font-mono"}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  )
}
