// wiki-end (web build) only: skills the owner adds from the Skills page.
//
// The desktop app also reads ~/.claude/skills and other folders on the computer.
// A web page cannot reach those, so the web version reads skills only from this
// folder inside the wiki (web/worker/src/agent/skills.ts). These helpers build
// files that that reader accepts: <id>/SKILL.md with a name and a description.

export const WEB_SKILLS_DIR = ".llm-wiki/skills"

/** The server skips skill files bigger than this (MAX_SKILL_FILE_BYTES). */
const MAX_SKILL_FILE_BYTES = 64_000
const MAX_ID_LENGTH = 48

export interface SkillDraft {
  name: string
  description: string
  instructions: string
}

export interface StarterSkill extends SkillDraft {
  id: string
}

export type SkillFileResult =
  | { ok: true; id: string; path: string; content: string }
  | { ok: false; error: "name" | "description" | "instructions" | "too-large" }

function oneLine(value: string): string {
  return value.replace(/\s*[\r\n]+\s*/g, " ").trim()
}

/** A folder name made of a-z, 0-9 and dashes, not already in `taken` (any case). */
export function skillIdFromName(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, MAX_ID_LENGTH)
      .replace(/-+$/g, "") || "skill"
  const used = new Set(Array.from(taken, (id) => id.toLowerCase()))
  if (!used.has(base)) return base
  for (let n = 2; ; n++) {
    const suffix = `-${n}`
    const candidate = `${base.slice(0, MAX_ID_LENGTH - suffix.length)}${suffix}`
    if (!used.has(candidate)) return candidate
  }
}

export function buildSkillFile(projectPath: string, draft: SkillDraft, taken: Set<string>, id?: string): SkillFileResult {
  const name = oneLine(draft.name)
  const description = oneLine(draft.description)
  const instructions = draft.instructions.replace(/\r\n?/g, "\n").trim()
  if (!name) return { ok: false, error: "name" }
  if (!description) return { ok: false, error: "description" }
  if (!instructions) return { ok: false, error: "instructions" }
  const content = `---\nname: ${name}\ndescription: ${description}\n---\n\n${instructions}\n`
  if (new TextEncoder().encode(content).length > MAX_SKILL_FILE_BYTES) return { ok: false, error: "too-large" }
  const folder = id ?? skillIdFromName(name, taken)
  return { ok: true, id: folder, path: `${projectPath}/${WEB_SKILLS_DIR}/${folder}/SKILL.md`, content }
}

/** The example skills, one file each, leaving out any whose folder is already there. */
export function starterSkillFiles(projectPath: string, taken: Set<string>): { id: string; path: string; content: string }[] {
  const used = new Set(Array.from(taken, (id) => id.toLowerCase()))
  const files: { id: string; path: string; content: string }[] = []
  for (const skill of STARTER_SKILLS) {
    if (used.has(skill.id)) continue
    const out = buildSkillFile(projectPath, skill, taken, skill.id)
    if (out.ok) files.push({ id: out.id, path: out.path, content: out.content })
  }
  return files
}

export const STARTER_SKILLS: StarterSkill[] = [
  {
    id: "answer-in-simple-thai",
    name: "ตอบภาษาไทยแบบง่าย",
    description: "ใช้เมื่อผู้ใช้ถามเป็นภาษาไทย หรืออยากได้คำตอบสั้น เข้าใจง่าย ไม่ใช้ศัพท์เทคนิค",
    instructions: `# ตอบภาษาไทยแบบง่าย

ตอบจากความรู้ใน wiki นี้ ด้วยภาษาไทยที่คนทั่วไปอ่านแล้วเข้าใจทันที

- ประโยคแรกตอบคำถามเลย ไม่ต้องเกริ่น
- ใช้ประโยคสั้น ถ้ามีหลายขั้นตอน เขียนเป็นข้อ 1, 2, 3 ทีละขั้น
- เลี่ยงศัพท์เทคนิค ถ้าจำเป็นต้องใช้ ให้อธิบายสั้นๆ ในวงเล็บ
- บอกทุกครั้งว่าข้อมูลมาจากหน้าไหน โดยใส่ลิงก์แบบ [[ชื่อหน้า]]
- ถ้า wiki ไม่มีคำตอบ ให้บอกตรงๆ ว่า "ใน wiki ยังไม่มีเรื่องนี้" ห้ามเดา และบอกว่าควรเพิ่มข้อมูลอะไร
- ถ้าข้อมูลในหน้าต่างๆ ขัดกัน ให้บอกว่าขัดกันตรงไหน อย่าเลือกเองเงียบๆ`,
  },
  {
    id: "wiki-health-check",
    name: "ตรวจสุขภาพ wiki",
    description: "ใช้เมื่อผู้ใช้อยากให้ตรวจ wiki ว่ามีข้อมูลขัดกัน เก่า ลิงก์เสีย หรือหน้าที่ไม่มีใครลิงก์ถึง",
    instructions: `# ตรวจสุขภาพ wiki

อ่านหน้าใน wiki แล้วรายงานปัญหา โดยยังไม่แก้อะไร จนกว่าผู้ใช้จะบอกให้แก้

ให้หา 5 อย่างนี้:
1. **ข้อมูลขัดกัน**: สองหน้าบอกตัวเลข วันที่ หรือข้อเท็จจริงเรื่องเดียวกันไม่ตรงกัน
2. **ข้อมูลที่อาจเก่า**: หน้าที่ \`updated\` นานแล้ว หรือเขียนว่า "ตอนนี้", "ล่าสุด" ทั้งที่มีหน้าใหม่กว่าบอกเรื่องเดียวกัน
3. **ลิงก์เสีย**: [[ลิงก์]] ที่ชี้ไปหน้าที่ไม่มีอยู่
4. **หน้าโดดเดี่ยว**: หน้าที่ไม่มีหน้าอื่นลิงก์ถึงเลย
5. **เรื่องที่ควรมีหน้าของตัวเอง**: ชื่อคน สิ่งของ หรือแนวคิดที่ถูกพูดถึงในหลายหน้า แต่ยังไม่มีหน้า

รายงานเป็นรายการสั้น แต่ละข้อบอกชื่อหน้า [[...]] ปัญหาคืออะไร และวิธีแก้ที่แนะนำหนึ่งประโยค
เรียงจากเรื่องที่สำคัญที่สุดก่อน ถ้าไม่เจอปัญหาในหัวข้อไหน ให้บอกว่าตรวจแล้วไม่เจอ`,
  },
  {
    id: "page-from-notes",
    name: "เขียนหน้าใหม่จากโน้ต",
    description: "ใช้เมื่อผู้ใช้วางโน้ต ข้อความ หรือเล่าเรื่อง แล้วอยากเก็บเป็นหน้าใน wiki",
    instructions: `# เขียนหน้าใหม่จากโน้ต

เปลี่ยนสิ่งที่ผู้ใช้ให้มาเป็นหน้า wiki หนึ่งหน้า แล้วให้ผู้ใช้ดูร่างก่อนบันทึกทุกครั้ง

1. ค้นใน wiki ก่อนว่ามีหน้าเรื่องนี้อยู่แล้วไหม ถ้ามี ให้เสนอเพิ่มเข้าหน้าเดิมแทนการสร้างหน้าใหม่
2. เลือกโฟลเดอร์ให้ตรงประเภท: entities (คน สิ่งของ บริษัท), concepts (แนวคิด วิธีทำ), sources (สรุปเอกสาร), queries (คำถามที่ยังเปิด), synthesis (ภาพรวมจากหลายหน้า)
3. ใส่หัวไฟล์แบบนี้:

\`\`\`
---
type: concept
title: ชื่อสั้น
tags: [คำ, สำคัญ]
related: [หน้าที่เกี่ยวข้อง]
created: YYYY-MM-DD
updated: YYYY-MM-DD
---
\`\`\`

4. \`title\` ต้องสั้น 1–4 คำ เช่น "หน้า Try" ไม่ใส่คำอธิบายยาว ชื่อเต็มให้ใส่เป็นหัวเรื่อง # ในเนื้อหาแทน
5. เขียนเฉพาะสิ่งที่ผู้ใช้ให้มา ห้ามเติมข้อเท็จจริงเอง ถ้าข้อมูลไม่พอ ให้ถามหรือใส่ไว้ในหัวข้อ "ยังไม่รู้"
6. ลิงก์ไปหน้าที่มีอยู่แล้วด้วย [[ชื่อไฟล์]] เมื่อพูดถึงเรื่องนั้น
7. ห้ามใส่รหัสผ่าน คีย์ อีเมล หรือที่อยู่บ้านลงในหน้า`,
  },
]
