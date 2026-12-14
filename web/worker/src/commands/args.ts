// Argument checks for invoke payloads. Tauri rejects a wrong type during
// deserialisation with "invalid args `<key>` for command `<cmd>`"; we mirror that.
export type Args = Record<string, unknown>

function bad(op: string, key: string, want: string): never {
  throw `invalid args \`${key}\` for command \`${op}\`: expected ${want}`
}

export function str(args: Args, key: string, op: string): string {
  const v = args[key]
  if (typeof v !== "string") bad(op, key, "a string")
  return v
}

export function optStr(args: Args, key: string): string | undefined {
  const v = args[key]
  return typeof v === "string" ? v : undefined
}

export function optBool(args: Args, key: string): boolean | undefined {
  const v = args[key]
  return typeof v === "boolean" ? v : undefined
}

export function optInt(args: Args, key: string): number | undefined {
  const v = args[key]
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : undefined
}

export function strArray(args: Args, key: string, op: string): string[] {
  const v = args[key]
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) bad(op, key, "a list of strings")
  return v as string[]
}
