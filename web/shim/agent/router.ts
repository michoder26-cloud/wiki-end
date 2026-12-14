/**
 * Port of src-tauri/src/agent/router.rs: keyword labels only. The label and
 * rationale go into the system prompt as the "Router hint" line.
 */
import { utf8Length } from "./text"
import type { AgentMode, AgentToolOptions } from "./types"

/** Rust's `{:?}` (Debug) spelling of `QueryIntent`, as printed in the prompt. */
export type QueryIntent =
  | "NeedsInternalSearch"
  | "NeedsExternalSearch"
  | "NeedsRawSourceSearch"
  | "NeedsGraph"
  | "NeedsWrite"
  | "SimpleConversational"
  | "Ambiguous"

export interface RouterDecision {
  intent: QueryIntent
  shouldSearchWiki: boolean
  shouldHintWeb: boolean
  shouldHintAnytxt: boolean
  shouldIncludeSources: boolean
  rationale: string
}

const RATIONALE: Record<QueryIntent, string> = {
  NeedsExternalSearch: "User appears to request current/external information.",
  SimpleConversational: "Short conversational turn; avoid unnecessary retrieval.",
  NeedsRawSourceSearch: "User explicitly referenced raw/source material.",
  NeedsGraph: "User asks about graph/relationships.",
  NeedsWrite: "User asks to create or update wiki content.",
  NeedsInternalSearch: "User question likely benefits from project retrieval.",
  Ambiguous: "Ambiguous request; let the tool planner decide whether retrieval is useful.",
}

function containsAny(value: string, needles: string[]): boolean {
  return needles.some((needle) => value.includes(needle))
}

export function routeQuery(message: string, mode: AgentMode, tools: AgentToolOptions): RouterDecision {
  const lower = message.toLowerCase()
  const trimmed = message.trim()
  const explicitWeb = containsAny(lower, [
    "web search", "search the web", "internet", "online", "latest", "today", "新闻", "联网", "网上", "最新",
  ])
  const explicitRaw = containsAny(lower, ["raw source", "source file", "原始资料", "原始文件", "源文件"])
  const explicitGraph = containsAny(lower, ["graph", "relationship", "知识图谱", "关系图"])
  const explicitWrite = containsAny(lower, ["write to wiki", "create page", "写入", "创建页面"])
  // Rust `str::len()` is the UTF-8 byte length.
  const conversational = utf8Length(trimmed) < 32
    && containsAny(lower, ["hi", "hello", "thanks", "谢谢", "你好", "好的", "ok"])

  const intent: QueryIntent = explicitWrite
    ? "NeedsWrite"
    : explicitGraph
      ? "NeedsGraph"
      : explicitRaw
        ? "NeedsRawSourceSearch"
        : explicitWeb
          ? "NeedsExternalSearch"
          : conversational
            ? "SimpleConversational"
            : "Ambiguous"

  return {
    intent,
    shouldSearchWiki: false,
    shouldHintWeb: tools.web,
    shouldHintAnytxt: tools.anytxt,
    shouldIncludeSources: explicitRaw || mode === "deep",
    rationale: RATIONALE[intent],
  }
}
