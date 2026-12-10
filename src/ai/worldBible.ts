import type { MemoryCandidate } from '../data/storyMemoryStorage'

export type WorldCategory = 'world' | 'location' | 'organization' | 'item'

export type WorldEntry = {
  key: string
  category: WorldCategory
  title: string
  detail: string
  chapterId: string
  updatedAt: number
  candidate: MemoryCandidate
  history: MemoryCandidate[]
  stale: boolean
}

export const WORLD_CATEGORY_LABELS: Record<WorldCategory, string> = {
  world: '世界规则',
  location: '地点',
  organization: '组织',
  item: '物品',
}

export const WORLD_CATEGORY_ORDER: WorldCategory[] = ['world', 'location', 'organization', 'item']

const WORLD_KINDS = new Set<string>(WORLD_CATEGORY_ORDER)

function normalizedTitle(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

export function isWorldKind(kind: string): kind is WorldCategory {
  return WORLD_KINDS.has(kind)
}

/**
 * 把故事记忆里世界/地点/组织/物品类资料聚合成设定库条目。
 * 同名条目跨章合并，保留最新一条作为正文，其余作为来源历史。
 */
export function buildWorldBible(
  candidates: MemoryCandidate[],
  chapterOrder: Map<string, number>,
): WorldEntry[] {
  const entries = new Map<string, WorldEntry>()
  for (const candidate of candidates) {
    if (!isWorldKind(candidate.kind)) continue
    if (candidate.status !== 'confirmed' && candidate.status !== 'stale' && candidate.status !== 'archived') continue
    const titleKey = normalizedTitle(candidate.title)
    if (!titleKey) continue
    const key = `${candidate.kind}:${titleKey}`
    const entry = entries.get(key)
    if (!entry) {
      entries.set(key, {
        key,
        category: candidate.kind,
        title: candidate.title,
        detail: candidate.detail,
        chapterId: candidate.chapterId,
        updatedAt: candidate.updatedAt,
        candidate,
        history: [candidate],
        stale: candidate.status !== 'confirmed',
      })
      continue
    }
    entry.history.push(candidate)
    if (candidate.updatedAt >= entry.updatedAt) {
      entry.title = candidate.title
      entry.detail = candidate.detail
      entry.chapterId = candidate.chapterId
      entry.updatedAt = candidate.updatedAt
      entry.candidate = candidate
      entry.stale = candidate.status !== 'confirmed'
    }
  }
  const categoryRank = new Map(WORLD_CATEGORY_ORDER.map((category, index) => [category, index]))
  return [...entries.values()]
    .map((entry) => ({ ...entry, history: [...entry.history].sort((left, right) => right.updatedAt - left.updatedAt) }))
    .sort((left, right) => (
      (categoryRank.get(left.category) ?? 99) - (categoryRank.get(right.category) ?? 99)
      || (chapterOrder.get(left.chapterId) ?? 0) - (chapterOrder.get(right.chapterId) ?? 0)
      || left.title.localeCompare(right.title, 'zh-Hans-CN')
    ))
}
