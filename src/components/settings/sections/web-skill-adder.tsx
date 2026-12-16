// wiki-end (web build) only: add skills to .llm-wiki/skills from the Skills page.
// The desktop app has the owner's skill folders on disk; the web version has none
// of those, so without this the Skills page could never list anything.
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Plus, Sparkles } from "lucide-react"
import { Button } from "@/components/ui/button"
import { createDirectory, fileExists, writeFile } from "@/commands/fs"
import { buildSkillFile, STARTER_SKILLS, starterSkillFiles, type SkillDraft } from "@/lib/wiki-end-skills"

interface Props {
  projectPath: string
  existingIds: string[]
  onAdded: () => Promise<void> | void
}

const EMPTY: SkillDraft = { name: "", description: "", instructions: "" }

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

  const taken = new Set(existingIds)
  const missingStarters = starterSkillFiles(projectPath, taken)

  const addStarters = async () => {
    setBusy(true)
    setMessage(null)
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

  const save = async () => {
    setBusy(true)
    setMessage(null)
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
      </div>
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

      {message && <p className="text-xs text-muted-foreground">{message}</p>}
    </div>
  )
}
