// wiki-end (web build only): replaces the desktop "API + MCP" section. The
// desktop runs a local HTTP API and a local MCP program; the web build serves
// MCP itself at <site>/mcp, behind the owner's sign-in (OAuth).
import { useCallback, useState } from "react"
import { Copy } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { remoteMcpInfo } from "@/lib/wiki-end-web"

function CopyRow({ label, value, copyLabel, copiedLabel }: { label: string; value: string; copyLabel: string; copiedLabel: string }) {
  const [copied, setCopied] = useState(false)
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch (err) {
      console.error("[web-mcp] copy failed:", err)
    }
  }, [value])
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="flex items-center gap-2">
        <code className="flex-1 overflow-x-auto whitespace-nowrap rounded-md border bg-muted/40 px-3 py-2 text-xs">{value}</code>
        <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
          <Copy className="mr-1 h-3.5 w-3.5" />
          {copied ? copiedLabel : copyLabel}
        </Button>
      </div>
    </div>
  )
}

export function WebMcpSection() {
  const { t } = useTranslation()
  const info = remoteMcpInfo(globalThis.location?.origin ?? "")
  const copyLabel = t("settings.sections.webMcp.copy", { defaultValue: "Copy" })
  const copiedLabel = t("settings.sections.webMcp.copied", { defaultValue: "Copied" })
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold">{t("settings.sections.webMcp.title", { defaultValue: "MCP" })}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("settings.sections.webMcp.description", {
            defaultValue:
              "Let Claude and other AI apps read and edit this wiki. This web version has no local API server; it serves MCP itself at the address below.",
          })}
        </p>
      </div>
      <CopyRow
        label={t("settings.sections.webMcp.address", { defaultValue: "MCP address" })}
        value={info.url}
        copyLabel={copyLabel}
        copiedLabel={copiedLabel}
      />
      <div className="space-y-1.5 text-sm">
        <Label>{t("settings.sections.webMcp.claudeAll", { defaultValue: "Claude (claude.ai, desktop app, phone app)" })}</Label>
        <p className="text-muted-foreground">
          {t("settings.sections.webMcp.claudeAllSteps", {
            defaultValue:
              "Settings → Connectors → Add custom connector, then paste the MCP address. Add it once: every Claude app on every device uses the same list.",
          })}
        </p>
      </div>
      <CopyRow
        label={t("settings.sections.webMcp.claudeCode", { defaultValue: "Claude Code" })}
        value={info.claudeCodeCommand}
        copyLabel={copyLabel}
        copiedLabel={copiedLabel}
      />
      <CopyRow
        label={t("settings.sections.webMcp.codex", { defaultValue: "Codex" })}
        value={info.codexCommand}
        copyLabel={copyLabel}
        copiedLabel={copiedLabel}
      />
      <CopyRow
        label={t("settings.sections.webMcp.codexLogin", { defaultValue: "Codex: then sign in" })}
        value={info.codexLoginCommand}
        copyLabel={copyLabel}
        copiedLabel={copiedLabel}
      />
      <CopyRow
        label={t("settings.sections.webMcp.gemini", { defaultValue: "Gemini CLI" })}
        value={info.geminiCommand}
        copyLabel={copyLabel}
        copiedLabel={copiedLabel}
      />
      <div className="space-y-1.5 text-sm">
        <Label>{t("settings.sections.webMcp.chatgpt", { defaultValue: "ChatGPT" })}</Label>
        <p className="text-muted-foreground">
          {t("settings.sections.webMcp.chatgptSteps", {
            defaultValue:
              "Plugins → + → Add custom MCP server, paste the MCP address and choose OAuth. OpenAI offers this on Business, Enterprise and Edu plans.",
          })}
        </p>
      </div>
      <div className="space-y-1.5 text-sm">
        <Label>{t("settings.sections.webMcp.vscode", { defaultValue: "VS Code (GitHub Copilot)" })}</Label>
        <p className="text-muted-foreground">
          {t("settings.sections.webMcp.vscodeSteps", {
            defaultValue:
              "Command Palette → MCP: Add Server → HTTP, paste the MCP address, name it wiki-end and choose Global.",
          })}
        </p>
      </div>
      <CopyRow
        label={t("settings.sections.webMcp.other", { defaultValue: "Cursor and other AI apps" })}
        value={info.genericConfig}
        copyLabel={copyLabel}
        copiedLabel={copiedLabel}
      />
      <div className="space-y-1.5 text-sm">
        <p className="text-muted-foreground">
          {t("settings.sections.webMcp.otherSteps", {
            defaultValue:
              "Most other AI apps that support MCP either take the MCP address in their settings or read this entry from their mcp.json file (for Cursor: the global file in your user folder).",
          })}
        </p>
      </div>
      <p className="text-sm text-muted-foreground">
        {t("settings.sections.webMcp.everyFolder", {
          defaultValue:
            "The commands add the wiki for the whole computer, so every folder and every session shares it. On a new computer, run them once and sign in; your wiki stays the same.",
        })}
      </p>
      <p className="text-sm text-muted-foreground">
        {t("settings.sections.webMcp.signIn", {
          defaultValue:
            "The AI app opens this wiki's sign-in page. Enter your password, choose read-only or read and write, and allow access.",
        })}
      </p>
    </div>
  )
}
