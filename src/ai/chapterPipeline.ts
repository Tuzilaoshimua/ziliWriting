import { chatCompletion } from './client'
import type { AiSettings } from './settings'
import type { CreativeBrief, OutlineNode } from '../data/creativeStorage'
import type { Chapter, ProjectState } from '../data/projectStorage'

export type ChapterBeat = {
  title: string
  goal: string
  conflict: string
  turn: string
  words: number
}

export type ChapterPipelineInput = {
  project: ProjectState
  chapter: Chapter
  brief: CreativeBrief
  outlineNodes: OutlineNode[]
  memoryLines: string[]
  beatCount: number
  targetWords: number
  styleInstruction: string
  bannedPhrases: string[]
  bannedPatterns: string[]
  signal?: AbortSignal
  onProgress?: (message: string) => void
}

export type ChapterPipelineResult = {
  beats: ChapterBeat[]
  text: string
}

function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const source = (fenced?.[1] ?? text).trim()
  const start = source.indexOf('{')
  const end = source.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(source.slice(start, end + 1))
  } catch {
    return null
  }
}

function textOf(value: unknown, fallback: string, maximum = 300) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, maximum) : fallback
}

function memoryBlock(lines: string[]) {
  const usable = lines.filter(Boolean).slice(0, 40)
  return usable.length ? `已确认的正典资料：\n${usable.map((line) => `- ${line}`).join('\n')}` : ''
}

function outlineBlock(nodes: OutlineNode[]) {
  const usable = nodes.filter((node) => node.title.trim() || node.summary.trim()).slice(0, 24)
  return usable.length
    ? `本章相关大纲：\n${usable.map((node) => `- [${node.level}] ${node.title}${node.summary ? `：${node.summary}` : ''}`).join('\n')}`
    : ''
}

function briefBlock(brief: CreativeBrief) {
  const parts = [
    brief.premise ? `故事前提：${brief.premise}` : '',
    brief.genre ? `类型：${brief.genre}` : '',
    brief.theme ? `主题：${brief.theme}` : '',
    brief.centralConflict ? `核心冲突：${brief.centralConflict}` : '',
    brief.coreExperience ? `读者体验：${brief.coreExperience}` : '',
  ].filter(Boolean)
  return parts.length ? parts.join('\n') : ''
}

function tailOf(chapter: Chapter, limit = 1600) {
  const text = chapter.plainText.trim()
  return text.length <= limit ? text : text.slice(text.length - limit)
}

export async function planChapterBeats(settings: AiSettings, apiKey: string, input: ChapterPipelineInput): Promise<ChapterBeat[]> {
  const beatCount = Math.max(2, Math.min(6, input.beatCount))
  const perBeat = Math.max(150, Math.round(input.targetWords / beatCount))
  const context = [
    `作品：${input.project.title}`,
    `本章：${input.chapter.title}`,
    briefBlock(input.brief),
    outlineBlock(input.outlineNodes),
    memoryBlock(input.memoryLines),
    input.chapter.plainText.trim() ? `本章已有正文结尾（衔接用）：\n${tailOf(input.chapter)}` : '本章还没有正文，从开头写起。',
  ].filter(Boolean).join('\n\n')

  const response = await chatCompletion(settings, apiKey, {
    messages: [
      {
        role: 'system',
        content: '你是长篇小说分场策划。只输出 JSON：{"beats":[{"title":"场次短标题","goal":"这一场要推进什么","conflict":"阻力或代价","turn":"这一场结束时的变化","words":每场目标字数}]}。场次必须因果相连、各有推进，不要空转，不要总结式场景。',
      },
      {
        role: 'user',
        content: `${context}\n\n请规划 ${beatCount} 场，总目标约 ${input.targetWords} 字，每场约 ${perBeat} 字。只输出 JSON。`,
      },
    ],
    temperature: 0.7,
    maxTokens: 900,
    responseFormat: 'json_object',
    repairStructuredOutput: true,
    signal: input.signal,
    metadata: { projectId: input.project.id, taskType: 'outline' },
  })

  const parsed = extractJson(response.content) as { beats?: unknown } | null
  const rawBeats = Array.isArray(parsed?.beats) ? parsed.beats : []
  const beats: ChapterBeat[] = rawBeats.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const record = item as Record<string, unknown>
    const title = textOf(record.title, '')
    if (!title) return []
    return [{
      title,
      goal: textOf(record.goal, '推进本章主线', 200),
      conflict: textOf(record.conflict, '存在阻力', 200),
      turn: textOf(record.turn, '局面发生变化', 200),
      words: Math.max(120, Math.min(3000, Number(record.words) || perBeat)),
    }]
  })

  if (beats.length > 0) return beats.slice(0, beatCount)
  return [{
    title: input.chapter.title || '本章',
    goal: input.outlineNodes[0]?.summary || '推进本章主线',
    conflict: '按已确认设定推进，制造新的阻力',
    turn: '结尾留下推进下一章的变化',
    words: Math.max(400, input.targetWords),
  }]
}

export async function runChapterPipeline(
  settings: AiSettings,
  apiKey: string,
  input: ChapterPipelineInput,
): Promise<ChapterPipelineResult> {
  input.onProgress?.('正在规划场次…')
  const beats = await planChapterBeats(settings, apiKey, input)
  const sections: string[] = []
  const styleAvoid = [...input.bannedPhrases, ...input.bannedPatterns].slice(0, 20)
  const constraints = [
    memoryBlock(input.memoryLines),
    styleAvoid.length ? `避免这些套话或写法：${styleAvoid.join('、')}` : '',
    input.styleInstruction ? `表达要求：${input.styleInstruction}` : '',
    '不要写章节总结，不要解释人物心理，用动作、对话和细节推进。',
  ].filter(Boolean).join('\n')

  for (const [index, beat] of beats.entries()) {
    if (input.signal?.aborted) throw new Error('已取消')
    input.onProgress?.(`正在写第 ${index + 1}/${beats.length} 场：${beat.title}`)
    const previous = sections.length ? sections.join('\n\n').slice(-1800) : ''
    const response = await chatCompletion(settings, apiKey, {
      messages: [
        {
          role: 'system',
          content: `你是小说作者，正在写「${input.chapter.title}」的第 ${index + 1} 场。只输出正文，不要标题、不要解释、不要分点。用中文，第三人称或与原文一致的人称。`,
        },
        {
          role: 'user',
          content: [
            `作品：${input.project.title}`,
            briefBlock(input.brief),
            outlineBlock(input.outlineNodes),
            constraints,
            previous ? `前文结尾：\n${previous}` : '',
            `本场：${beat.title}\n目标：${beat.goal}\n阻力：${beat.conflict}\n结束变化：${beat.turn}\n目标字数：约 ${beat.words} 字。`,
          ].filter(Boolean).join('\n\n'),
        },
      ],
      temperature: 0.85,
      maxTokens: Math.min(4000, Math.max(800, Math.round(beat.words * 2.2))),
      signal: input.signal,
      metadata: { projectId: input.project.id, taskType: 'draft' },
    })
    const prose = response.content.trim()
    if (prose) sections.push(prose)
  }

  if (sections.length === 0) throw new Error('AI 没有返回正文')
  return { beats, text: sections.join('\n\n') }
}
