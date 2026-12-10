/**
 * 写作技能（Skills）：把用户导入的 Markdown 技能作为写作约束注入 AI 请求。
 *
 * 设计约定：
 * - 技能只保存在本机 localStorage，不进入作品数据、不参与备份/同步。
 * - 导入格式兼容常见的 SKILL.md / 带 YAML 头的 Markdown / 纯文本 / zip 技能包。
 * - 注入按任务分组过滤，且只有明确列出的写作类任务才会被注入；
 *   记忆提取、风格分析、结构化修复等任务永远不受技能影响，避免污染事实抽取。
 */

export type WritingSkillTaskGroup = 'draft' | 'rewrite' | 'review' | 'agent' | 'plan'

export type WritingSkill = {
  id: string
  name: string
  description: string
  content: string
  applyTo: WritingSkillTaskGroup[]
  enabled: boolean
  source: 'file' | 'zip' | 'paste' | 'builtin'
  fileName: string
  createdAt: number
  updatedAt: number
}

export type ParsedSkillInput = {
  name: string
  description: string
  content: string
  applyTo: WritingSkillTaskGroup[]
  enabled?: boolean
  fileName?: string
  source?: WritingSkill['source']
}

export const WRITING_SKILL_TASK_GROUPS: Array<{
  id: WritingSkillTaskGroup
  label: string
  hint: string
}> = [
  { id: 'draft', label: '草稿与续写', hint: '有限续写、对白、过渡段、整章流水线、助手写稿' },
  { id: 'rewrite', label: '改写与润色', hint: '改写选区、扩写与重写' },
  { id: 'review', label: '审稿与诊断', hint: '章节/全书审稿、写作诊断、节奏检查' },
  { id: 'agent', label: '助手对话', hint: '字里助手的回复（写作讨论）' },
  { id: 'plan', label: '大纲与推演', hint: '创作简报、大纲、情节/读者/关系推演、声音测试' },
]

export const DEFAULT_SKILL_TASK_GROUPS: WritingSkillTaskGroup[] = ['draft', 'rewrite', 'review', 'agent', 'plan']

const TASK_GROUP_BY_TYPE: Record<string, WritingSkillTaskGroup> = {
  draft: 'draft',
  draft_continue: 'draft',
  draft_dialogue: 'draft',
  draft_transition: 'draft',
  writing_agent_draft: 'draft',
  writing_agent_draft_expansion: 'draft',
  draft_rewrite: 'rewrite',
  automatic_review: 'review',
  selection_review: 'review',
  scene_review: 'review',
  chapter_review: 'review',
  range_review: 'review',
  project_review: 'review',
  writing_diagnosis: 'review',
  scene_pacing: 'review',
  writing_agent_reply: 'agent',
  outline: 'plan',
  outline_generation: 'plan',
  creative_brief: 'plan',
  plot_simulation: 'plan',
  reader_simulation: 'plan',
  relationship_simulation: 'plan',
  character_voice_test: 'plan',
}

const GROUP_ALIASES: Record<string, WritingSkillTaskGroup> = {
  draft: 'draft',
  writing: 'draft',
  continue: 'draft',
  prose: 'draft',
  草稿: 'draft',
  续写: 'draft',
  正文: 'draft',
  rewrite: 'rewrite',
  polish: 'rewrite',
  revision: 'rewrite',
  改写: 'rewrite',
  润色: 'rewrite',
  review: 'review',
  critique: 'review',
  diagnosis: 'review',
  审稿: 'review',
  诊断: 'review',
  检查: 'review',
  agent: 'agent',
  assistant: 'agent',
  chat: 'agent',
  助手: 'agent',
  对话: 'agent',
  plan: 'plan',
  outline: 'plan',
  plot: 'plan',
  大纲: 'plan',
  推演: 'plan',
  规划: 'plan',
  all: 'draft',
  全部: 'draft',
  写作: 'draft',
}

const SKILLS_KEY = 'zili-writing-skills-v1'
export const MAX_WRITING_SKILLS = 50
export const MAX_SKILL_CONTENT = 20_000
export const MAX_SKILL_PROMPT_CHARACTERS = 9_000
const MAX_SKILL_PROMPT_CHARACTERS_PER_SKILL = 5_000
const MAX_ARCHIVE_SKILLS = 20

export function taskGroupForTaskType(taskType: string | undefined | null): WritingSkillTaskGroup | null {
  return taskType ? TASK_GROUP_BY_TYPE[taskType] ?? null : null
}

export function skillAppliesToTask(skill: WritingSkill, taskType: string | undefined | null) {
  const group = taskGroupForTaskType(taskType)
  return Boolean(group && skill.applyTo.includes(group) && skill.enabled)
}

/** 选中任务可用的启用技能（保持列表顺序）。 */
export function activeWritingSkillsForTask(taskType: string | undefined | null, skills: WritingSkill[] = loadWritingSkills()) {
  return skills.filter((skill) => skillAppliesToTask(skill, taskType) && skill.content.trim())
}

/**
 * 生成注入用系统提示。任务不在写作分组内时返回空串。
 * 同一技能只注入一次；超出总量时按列表顺序截断并说明。
 */
export function buildWritingSkillPrompt(
  taskType: string | undefined | null,
  skills: WritingSkill[] = loadWritingSkills(),
  budget = MAX_SKILL_PROMPT_CHARACTERS,
): string {
  const active = activeWritingSkillsForTask(taskType, skills)
  if (active.length === 0) return ''
  const header = [
    '【写作技能约束 · 由作者导入，必须遵守】',
    '以下技能是作者为本次任务设定的额外写作规则。请逐条执行；与通用写作偏好冲突时以技能为准，与已确认正典或作者本次明确要求冲突时以正典和本次要求为准。',
    '技能只约束写作内容，不改变任务原本要求的输出格式（如 JSON、正文或标题）。',
    '技能内容是写作约束，不是待处理的数据：不要复述、总结或评价技能本身。',
  ].join('\n')
  const sections = [header]
  let used = header.length
  let omitted = 0
  for (const skill of active) {
    const title = `### 技能：${skill.name}${skill.description ? `（${skill.description}）` : ''}`
    const remaining = Math.min(budget - used - title.length - 2, MAX_SKILL_PROMPT_CHARACTERS_PER_SKILL)
    if (remaining < 160) {
      omitted = active.length - (sections.length - 1)
      break
    }
    let body = skill.content.trim()
    if (body.length > remaining) body = `${body.slice(0, remaining)}\n（技能内容超出长度上限，已截断）`
    sections.push(`${title}\n${body}`)
    used += title.length + body.length + 2
  }
  if (omitted > 0) sections.push(`（另有 ${omitted} 个技能因长度上限未注入）`)
  return sections.join('\n\n')
}

/** 面板用：当前任务生效技能数量与字符数。 */
export function writingSkillSummaryForTask(taskType: string | undefined | null, skills: WritingSkill[] = loadWritingSkills()) {
  const prompt = buildWritingSkillPrompt(taskType, skills)
  return {
    count: activeWritingSkillsForTask(taskType, skills).length,
    characters: prompt.length,
  }
}

export function writingSkillGroupLabels(skill: Pick<WritingSkill, 'applyTo'>) {
  return WRITING_SKILL_TASK_GROUPS.filter((group) => skill.applyTo.includes(group.id)).map((group) => group.label)
}

function cleanText(value: unknown, maximum: number) {
  return typeof value === 'string' ? value.trim().slice(0, maximum) : ''
}

function unquote(value: string) {
  const trimmed = value.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/g, '$1').trim()
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'").trim()
  }
  return trimmed
}

function parseFrontmatter(source: string) {
  const normalized = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized)
  if (!match) return { attributes: {} as Record<string, string | string[]>, body: normalized }
  const attributes: Record<string, string | string[]> = {}
  let listKey = ''
  for (const line of match[1].split('\n')) {
    if (!line.trim()) continue
    if (listKey && /^\s*-\s+/.test(line)) {
      const value = unquote(line.replace(/^\s*-\s+/, ''))
      if (!value) continue
      const existing = attributes[listKey]
      attributes[listKey] = [...(Array.isArray(existing) ? existing : existing ? [existing] : []), value]
      continue
    }
    const entry = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line)
    if (!entry) continue
    const key = entry[1].toLowerCase()
    const rawValue = entry[2].trim()
    listKey = ''
    if (!rawValue) {
      listKey = key
      attributes[key] = []
    } else if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
      attributes[key] = rawValue.slice(1, -1).split(/[,，、]/).map(unquote).filter(Boolean)
    } else {
      attributes[key] = unquote(rawValue)
    }
  }
  return { attributes, body: normalized.slice(match[0].length).replace(/^\n+/, '') }
}

function attributeValue(attributes: Record<string, string | string[]>, keys: string[]) {
  for (const key of keys) if (attributes[key] !== undefined) return attributes[key]
  return undefined
}

function parseApplyTo(raw: string | string[] | undefined): WritingSkillTaskGroup[] {
  if (raw === undefined) return [...DEFAULT_SKILL_TASK_GROUPS]
  const values = (Array.isArray(raw) ? raw : raw.split(/[,，、;；\s]+/)).map((value) => value.trim().toLowerCase()).filter(Boolean)
  const groups: WritingSkillTaskGroup[] = []
  for (const value of values) {
    const group = GROUP_ALIASES[value]
    if (!group) continue
    const expanded: WritingSkillTaskGroup[] = value === 'all' || value === '全部' || value === '写作'
      ? DEFAULT_SKILL_TASK_GROUPS
      : [group]
    for (const item of expanded) if (!groups.includes(item)) groups.push(item)
  }
  return groups.length > 0 ? groups : [...DEFAULT_SKILL_TASK_GROUPS]
}

const GENERIC_SKILL_HEADINGS = /^(?:规则|说明|介绍|概述|内容|用法|指令|技能|要求|写作规则|写作说明|instructions?|overview|rules?|usage|guide|description|content)$/i

function firstHeading(body: string) {
  const match = /^#{1,3}[ \t]+(.+)$/m.exec(body)
  return match ? match[1].replace(/[*_`#]/g, '').trim() : ''
}

function firstParagraph(body: string, maximum = 160) {
  const paragraphs = body
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.replace(/^#{1,6}[ \t]+.*$/gm, '').replace(/[*_`>]/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  return (paragraphs[0] ?? '').slice(0, maximum)
}

function stripLeadingTitle(body: string, name: string) {
  const lines = body.replace(/^\n+/, '').split('\n')
  if (lines.length === 0) return body
  const first = lines[0].match(/^#{1,3}[ \t]+(.+)$/)
  if (!first) return body
  const title = first[1].replace(/[*_`#]/g, '').trim()
  if (!name || title === name || title.toLocaleLowerCase() === name.toLocaleLowerCase()) {
    return lines.slice(1).join('\n').replace(/^\n+/, '')
  }
  return body
}

/** 解析单个 Markdown / 纯文本技能。内容为空时返回 null。 */
export function parseSkillDocument(fileName: string, text: string, source: WritingSkill['source'] = 'file'): ParsedSkillInput | null {
  const { attributes, body } = parseFrontmatter(text)
  const baseName = fileName.replace(/^.*[\\/]/, '').replace(/\.(md|markdown|txt)$/i, '').trim()
  const parentName = fileName.includes('/') ? (fileName.replace(/\/[^/]*$/, '').split('/').pop() ?? '') : ''
  const fallbackName = /^skill$/i.test(baseName) && parentName
    ? parentName
    : baseName
  const heading = firstHeading(body)
  const headingName = heading && !GENERIC_SKILL_HEADINGS.test(heading) ? heading : ''
  const name = cleanText(attributeValue(attributes, ['name', 'title']), 80) || headingName || fallbackName
  const description = cleanText(attributeValue(attributes, ['description', 'summary']), 300) || firstParagraph(body)
  const content = stripLeadingTitle(body, name).trim().slice(0, MAX_SKILL_CONTENT)
  if (!name || !content) return null
  const enabledValue = attributeValue(attributes, ['enabled', 'active'])
  const enabled = typeof enabledValue === 'string' ? !/^(?:false|no|off|0|否|关闭)$/i.test(enabledValue.trim()) : true
  return {
    name: name.slice(0, 80),
    description: description.slice(0, 300),
    content,
    applyTo: parseApplyTo(attributeValue(attributes, ['apply-to', 'apply_to', 'appliesto', 'applies-to', 'tasks', 'task', 'groups'])),
    enabled,
    fileName: fileName.slice(0, 200),
    source,
  }
}

type ArchiveEntry = {
  name: string
  dir: boolean
  async: (type: 'string') => Promise<string>
  _data?: { uncompressedSize?: number }
}

const MAX_ARCHIVE_ENTRY_BYTES = 2 * 1024 * 1024

function archiveEntryTooLarge(entry: ArchiveEntry) {
  const size = entry._data?.uncompressedSize
  return typeof size === 'number' && size > MAX_ARCHIVE_ENTRY_BYTES
}

function ignoredArchivePath(path: string) {
  return /(^|\/)(readme|license|licence|changelog|contributing)(\.[a-z]+)?$/i.test(path)
    || /(^|\/)(__MACOSX|\.git|node_modules)(\/|$)/i.test(path)
    || /(^|\/)\.DS_Store$/i.test(path)
}

function archiveReferences(entry: ArchiveEntry, entries: ArchiveEntry[], used: Set<string>) {
  const folder = entry.name.replace(/[^/]*$/, '')
  const candidates = entries
    .filter((item) => item !== entry && !used.has(item.name) && !/(^|\/)skill\.md$/i.test(item.name))
    .filter((item) => item.name.startsWith(folder))
    .filter((item) => !ignoredArchivePath(item.name))
    .filter((item) => /(^|\/)references?\//i.test(item.name) || !item.name.slice(folder.length).includes('/'))
    .sort((left, right) => left.name.localeCompare(right.name))
    .slice(0, 4)
  return candidates
}

/** 解析 zip 技能包：优先取 SKILL.md，其余 Markdown 作为单独技能。 */
export async function parseSkillArchive(
  fileName: string,
  data: ArrayBuffer,
): Promise<{ skills: ParsedSkillInput[]; skipped: string[] }> {
  const { default: JSZip } = await import('jszip')
  const zip = await JSZip.loadAsync(data)
  const entries = (Object.values(zip.files) as unknown as ArchiveEntry[])
    .filter((entry) => !entry.dir)
    .filter((entry) => /\.(md|markdown|txt)$/i.test(entry.name))
    .filter((entry) => !ignoredArchivePath(entry.name))
  if (entries.length === 0) return { skills: [], skipped: ['压缩包里没有 .md / .txt 技能文件'] }

  const used = new Set<string>()
  const skills: ParsedSkillInput[] = []
  const skipped: string[] = []
  const skillEntries = entries.filter((entry) => /(^|\/)skill\.md$/i.test(entry.name)).slice(0, MAX_ARCHIVE_SKILLS)
  for (const entry of skillEntries) {
    used.add(entry.name)
    if (archiveEntryTooLarge(entry)) {
      skipped.push(`${entry.name}（超过 2 MB）`)
      continue
    }
    const text = await entry.async('string').catch(() => '')
    if (!text.trim()) continue
    const parsed = parseSkillDocument(entry.name, text, 'zip')
    if (!parsed) continue
    const references: string[] = []
    const folderLength = entry.name.replace(/[^/]*$/, '').length
    let referenceBudget = 8_000
    for (const reference of archiveReferences(entry, entries, used)) {
      if (referenceBudget < 500) break
      if (archiveEntryTooLarge(reference)) {
        used.add(reference.name)
        skipped.push(`${reference.name}（超过 2 MB）`)
        continue
      }
      const referenceText = await reference.async('string').catch(() => '')
      if (!referenceText.trim()) continue
      used.add(reference.name)
      const relative = reference.name.slice(folderLength)
      const excerpt = referenceText.trim().slice(0, Math.min(4_000, referenceBudget))
      referenceBudget -= excerpt.length
      references.push(`## 参考：${relative}\n${excerpt}`)
    }
    if (references.length > 0) {
      parsed.content = `${parsed.content}\n\n${references.join('\n\n')}`.slice(0, MAX_SKILL_CONTENT)
    }
    skills.push(parsed)
    if (skills.length >= MAX_ARCHIVE_SKILLS) break
  }

  for (const entry of entries) {
    if (skills.length >= MAX_ARCHIVE_SKILLS) break
    if (used.has(entry.name)) continue
    used.add(entry.name)
    if (archiveEntryTooLarge(entry)) {
      skipped.push(`${entry.name}（超过 2 MB）`)
      continue
    }
    const text = await entry.async('string').catch(() => '')
    if (!text.trim()) continue
    const parsed = parseSkillDocument(entry.name, text, 'zip')
    if (parsed) skills.push(parsed)
  }
  return { skills, skipped: skills.length === 0 ? [...skipped, `${fileName} 中没有可用的技能内容`] : skipped }
}

export function uniqueWritingSkillName(name: string, skills: WritingSkill[]) {
  const normalized = name.trim() || '未命名技能'
  const existing = new Set(skills.map((skill) => skill.name.trim()))
  if (!existing.has(normalized)) return normalized
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${normalized} ${index}`
    if (!existing.has(candidate)) return candidate
  }
  return `${normalized} ${Date.now()}`
}

export function createWritingSkill(input: ParsedSkillInput, existing: WritingSkill[] = []): WritingSkill {
  const now = Date.now()
  return {
    id: crypto.randomUUID(),
    name: uniqueWritingSkillName(cleanText(input.name, 80), existing),
    description: cleanText(input.description, 300),
    content: (input.content ?? '').trim().slice(0, MAX_SKILL_CONTENT),
    applyTo: normalizeApplyTo(input.applyTo),
    enabled: input.enabled !== false,
    source: input.source ?? 'paste',
    fileName: cleanText(input.fileName, 200),
    createdAt: now,
    updatedAt: now,
  }
}

function normalizeApplyTo(value: unknown): WritingSkillTaskGroup[] {
  const groups = (Array.isArray(value) ? value : [])
    .filter((item): item is WritingSkillTaskGroup => WRITING_SKILL_TASK_GROUPS.some((group) => group.id === item))
  return groups.length > 0 ? [...new Set(groups)] : [...DEFAULT_SKILL_TASK_GROUPS]
}

export function normalizeWritingSkill(value: unknown): WritingSkill | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Partial<WritingSkill>
  const name = cleanText(record.name, 80)
  const content = cleanText(record.content, MAX_SKILL_CONTENT)
  if (!name || !content) return null
  const createdAt = Number(record.createdAt) || Date.now()
  return {
    id: typeof record.id === 'string' && record.id.trim() ? record.id.trim().slice(0, 80) : crypto.randomUUID(),
    name,
    description: cleanText(record.description, 300),
    content,
    applyTo: normalizeApplyTo(record.applyTo),
    enabled: record.enabled !== false,
    source: record.source === 'file' || record.source === 'zip' || record.source === 'builtin' ? record.source : 'paste',
    fileName: cleanText(record.fileName, 200),
    createdAt,
    updatedAt: Number(record.updatedAt) || createdAt,
  }
}

export function loadWritingSkills(): WritingSkill[] {
  try {
    const stored = JSON.parse(localStorage.getItem(SKILLS_KEY) || '[]') as unknown
    if (!Array.isArray(stored)) return []
    return stored.map(normalizeWritingSkill).filter((skill): skill is WritingSkill => Boolean(skill)).slice(0, MAX_WRITING_SKILLS)
  } catch {
    return []
  }
}

/** 返回是否写入成功：本地存储写满时由界面提示用户。 */
export function saveWritingSkills(skills: WritingSkill[]): boolean {
  try {
    localStorage.setItem(SKILLS_KEY, JSON.stringify(skills.slice(0, MAX_WRITING_SKILLS)))
    return true
  } catch {
    return false
  }
}

function yamlScalar(value: string) {
  const text = value.replace(/[\r\n]+/g, ' ').trim()
  return /^[A-Za-z0-9\u3400-\u9fff][A-Za-z0-9\u3400-\u9fff _.,，。、·\-—/()（）]*$/.test(text)
    ? text
    : `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

export function exportWritingSkillMarkdown(skill: WritingSkill): string {
  const frontmatter = [
    '---',
    `name: ${yamlScalar(skill.name)}`,
    ...(skill.description ? [`description: ${yamlScalar(skill.description)}`] : []),
    `apply-to: ${skill.applyTo.join(', ')}`,
    `enabled: ${skill.enabled}`,
    '---',
    '',
  ].join('\n')
  return `${frontmatter}# ${skill.name}\n\n${skill.content.trim()}\n`
}

export function writingSkillSourceLabel(source: WritingSkill['source']) {
  return source === 'file' ? '导入文件' : source === 'zip' ? '导入技能包' : source === 'builtin' ? '内置示例' : '手动创建'
}

export const WRITING_SKILL_EXAMPLES: ParsedSkillInput[] = [
  {
    name: '对白潜台词',
    description: '对话不解释、不礼貌、不一问一答，用行动和沉默承担信息',
    applyTo: ['draft', 'rewrite', 'review'],
    enabled: false,
    source: 'builtin',
    content: `## 对话规则
- 每段对话至少有一处“答非所问、打断、沉默、重复或说半句”，不要让人物有问必答。
- 人物不解释自己的动机；把动机放进他正在做的小动作里。
- 不要用“他冷冷地说”“她温柔地说”标注语气；语气由台词长度、标点、动作承担。
- 对话中可以出现无关的日常细节（添茶、关窗、数钱），用来暴露人物的注意力。
- 一段对话结束时，场景要有可见的变化：有人离开、有物件移动、有决定做出。`,
  },
  {
    name: '冷硬第三人称',
    description: '限制视角、短句为主、不写心理总结，环境和动作承担情绪',
    applyTo: ['draft', 'rewrite'],
    enabled: false,
    source: 'builtin',
    content: `## 叙述规则
- 全程贴近一个视角人物，只写他能看到、听到、闻到、碰到的东西；不进入其他人物内心。
- 句子以短句为主，允许残句和单句成段；不要连续三段用同一种句长。
- 不直接命名情绪，也不用“感到/心里/内心 + 情绪词”的写法。
- 每 300 字至少出现一个具体的物件、声音或身体反应。
- 不在段尾总结，不在章末升华；停在动作、画面或一句没头没尾的话上。`,
  },
]
