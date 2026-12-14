/**
 * String helpers with Rust semantics. Rust's `chars()` counts Unicode code
 * points, JavaScript's `length` counts UTF-16 units, so every character
 * budget in the agent goes through these.
 */

/** Number of Unicode code points (Rust `str::chars().count()`). */
export function charCount(value: string): number {
  let count = 0
  for (const _ of value) count++
  return count
}

/** Byte length in UTF-8 (Rust `str::len()`). */
export function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length
}

/** First `max` code points. */
export function takeChars(value: string, max: number): string {
  if (max <= 0) return ""
  let out = ""
  let n = 0
  for (const ch of value) {
    if (n >= max) break
    out += ch
    n++
  }
  return out
}

/** context.rs `trim_chars`: keep `max` chars, else `max - 3` chars plus "...". */
export function trimChars(value: string, max: number): string {
  // Fast path: a string with at most `max` UTF-16 units has at most `max` code points.
  if (value.length <= max) return value
  if (charCount(value) <= max) return value
  return takeChars(value, Math.max(0, max - 3)) + "..."
}

/** context.rs `collapse_whitespace`: words joined by one space. */
export function collapseWhitespace(value: string): string {
  return value.split(/\s+/).filter((part) => part.length > 0).join(" ")
}

/** context.rs `escape_xml`. */
export function escapeXml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

/**
 * Compact JSON with object keys sorted, which is what `serde_json` prints
 * for a `Value` (its map is a BTreeMap; the desktop build does not enable
 * `preserve_order`).
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key]
      if (v !== undefined) out[key] = sortKeys(v)
    }
    return out
  }
  return value
}

/** Rust `eq_ignore_ascii_case`. */
export function eqIgnoreAsciiCase(a: string, b: string): boolean {
  const lower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase())
  return lower(a) === lower(b)
}

/** An error thrown by the agent or a command, as the bare string Tauri gives. */
export function errorText(err: unknown): string {
  if (typeof err === "string") return err
  if (err instanceof Error) return err.message
  try {
    return String(err)
  } catch {
    return "Unknown error"
  }
}
