import type { CharacterMemoryProfile } from './memoryWorkspace'

export type ChapterCastMember = {
  id: string
  name: string
  isFirstAppearance: boolean
  factCount: number
  stateCount: number
  relationshipCount: number
  evidenceCount: number
}

export type CharacterAppearance = {
  chapterId: string
  chapterTitle: string
  chapterIndex: number
  count: number
  isFirstAppearance: boolean
}

/**
 * 某一章里有已确认资料的人物。首次出场也算出场，即使这一章还没有额外状态/关系资料。
 */
export function buildChapterCast(profiles: CharacterMemoryProfile[], chapterId: string): ChapterCastMember[] {
  const members: ChapterCastMember[] = []
  for (const profile of profiles) {
    const factCount = profile.facts.filter((fact) => fact.chapterId === chapterId).length
    const stateCount = profile.states.filter((state) => state.chapterId === chapterId).length
    const relationshipCount = profile.relationships.filter((relationship) => relationship.chapterId === chapterId).length
    const evidenceCount = factCount + stateCount + relationshipCount
    const isFirstAppearance = profile.firstSeenChapterId === chapterId
    if (evidenceCount === 0 && !isFirstAppearance) continue
    members.push({ id: profile.id, name: profile.name, isFirstAppearance, factCount, stateCount, relationshipCount, evidenceCount })
  }
  return members.sort((left, right) => (
    Number(right.isFirstAppearance) - Number(left.isFirstAppearance)
    || right.evidenceCount - left.evidenceCount
    || left.name.localeCompare(right.name, 'zh-Hans-CN')
  ))
}

/**
 * 一个人物在哪些章出现过，按章序排列，用于人物档案里的反查。
 */
export function buildCharacterAppearances(
  profile: CharacterMemoryProfile,
  chapters: Array<{ id: string; title: string }>,
): CharacterAppearance[] {
  const chapterOrder = new Map(chapters.map((chapter, index) => [chapter.id, index]))
  const counts = new Map<string, number>()
  const bump = (chapterId: string) => {
    if (!chapterId || !chapterOrder.has(chapterId)) return
    counts.set(chapterId, (counts.get(chapterId) ?? 0) + 1)
  }
  profile.facts.forEach((fact) => bump(fact.chapterId))
  profile.states.forEach((state) => bump(state.chapterId))
  profile.relationships.forEach((relationship) => bump(relationship.chapterId))
  bump(profile.firstSeenChapterId)
  return [...counts.entries()]
    .map(([chapterId, count]) => ({
      chapterId,
      chapterTitle: chapters[chapterOrder.get(chapterId) ?? 0]?.title ?? '未知章节',
      chapterIndex: chapterOrder.get(chapterId) ?? 0,
      count,
      isFirstAppearance: chapterId === profile.firstSeenChapterId,
    }))
    .sort((left, right) => left.chapterIndex - right.chapterIndex)
}
