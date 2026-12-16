export const WEB_SKILLS_DIR = ".llm-wiki/skills"
export interface SkillDraft { name: string; description: string; instructions: string }
export interface StarterSkill extends SkillDraft { id: string }
export type SkillFileResult =
  | { ok: true; id: string; path: string; content: string }
  | { ok: false; error: "name" | "description" | "instructions" | "too-large" }
export const STARTER_SKILLS: StarterSkill[] = []
export function skillIdFromName(_name: string, _taken: Set<string>): string { return "" }
export function buildSkillFile(_p: string, _d: SkillDraft, _t: Set<string>, _id?: string): SkillFileResult { return { ok: false, error: "name" } }
export function starterSkillFiles(_p: string, _t: Set<string>): { id: string; path: string; content: string }[] { return [] }
