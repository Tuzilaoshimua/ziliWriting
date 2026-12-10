import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Download, FileUp, PencilLine, Plus, Sparkles, Trash2, X } from 'lucide-react'
import {
  activeWritingSkillsForTask,
  buildWritingSkillPrompt,
  createWritingSkill,
  DEFAULT_SKILL_TASK_GROUPS,
  exportWritingSkillMarkdown,
  loadWritingSkills,
  MAX_SKILL_CONTENT,
  MAX_SKILL_PROMPT_CHARACTERS,
  MAX_WRITING_SKILLS,
  parseSkillArchive,
  parseSkillDocument,
  saveWritingSkills,
  WRITING_SKILL_EXAMPLES,
  WRITING_SKILL_TASK_GROUPS,
  writingSkillGroupLabels,
  writingSkillSourceLabel,
  type ParsedSkillInput,
  type WritingSkill,
  type WritingSkillTaskGroup,
} from '../ai/writingSkills'

const PREVIEW_TASK_TYPES: Record<WritingSkillTaskGroup, string> = {
  draft: 'draft_continue',
  rewrite: 'draft_rewrite',
  review: 'chapter_review',
  agent: 'writing_agent_reply',
  plan: 'outline_generation',
}

type Notice = { tone: 'ok' | 'warn' | 'error'; text: string }

function emptySkillDraft(): WritingSkill {
  const now = Date.now()
  return {
    id: 'new',
    name: '',
    description: '',
    content: '',
    applyTo: [...DEFAULT_SKILL_TASK_GROUPS],
    enabled: true,
    source: 'paste',
    fileName: '',
    createdAt: now,
    updatedAt: now,
  }
}

export function WritingSkillsSettings() {
  const [skills, setSkills] = useState<WritingSkill[]>(() => loadWritingSkills())
  const [editingDraft, setEditingDraft] = useState<WritingSkill | null>(null)
  const [editingIsNew, setEditingIsNew] = useState(false)
  const [editorError, setEditorError] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busy, setBusy] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const [previewGroup, setPreviewGroup] = useState<WritingSkillTaskGroup>('draft')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const enabledCount = useMemo(() => skills.filter((skill) => skill.enabled).length, [skills])
  const previewTaskType = PREVIEW_TASK_TYPES[previewGroup]
  const previewText = useMemo(() => buildWritingSkillPrompt(previewTaskType, skills), [previewTaskType, skills])
  const previewCount = useMemo(() => activeWritingSkillsForTask(previewTaskType, skills).length, [previewTaskType, skills])

  useEffect(() => {
    if (!pendingDelete) return
    const timer = window.setTimeout(() => setPendingDelete(null), 4000)
    return () => window.clearTimeout(timer)
  }, [pendingDelete])

  function commit(next: WritingSkill[]) {
    const saved = saveWritingSkills(next)
    setSkills(next)
    if (!saved) setNotice({ tone: 'error', text: '本地存储写入失败：技能可能过多或超出浏览器配额，请删除部分技能后重试' })
    return saved
  }

  function updateSkill(id: string, patch: Partial<WritingSkill>) {
    commit(skills.map((skill) => (skill.id === id ? { ...skill, ...patch, updatedAt: Date.now() } : skill)))
  }

  function scrollPanelToTop() {
    window.requestAnimationFrame(() => panelRef.current?.scrollIntoView({ block: 'start', behavior: 'auto' }))
  }

  function startCreate() {
    setEditingIsNew(true)
    setEditingDraft(emptySkillDraft())
    setEditorError('')
    setNotice(null)
    scrollPanelToTop()
  }

  function startEdit(skill: WritingSkill) {
    setEditingIsNew(false)
    setEditingDraft({ ...skill, applyTo: [...skill.applyTo] })
    setEditorError('')
    setNotice(null)
    scrollPanelToTop()
  }

  function closeEditor() {
    setEditingDraft(null)
    setEditingIsNew(false)
    setEditorError('')
  }

  function saveEditor() {
    if (!editingDraft) return
    const name = editingDraft.name.trim()
    const content = editingDraft.content.trim()
    if (!name) {
      setEditorError('请填写技能名称')
      return
    }
    if (!content) {
      setEditorError('请填写技能内容，AI 需要具体规则才能执行')
      return
    }
    if (editingDraft.applyTo.length === 0) {
      setEditorError('请至少选择一个适用任务')
      return
    }
    const patch = {
      name: name.slice(0, 80),
      description: editingDraft.description.trim().slice(0, 300),
      content: content.slice(0, MAX_SKILL_CONTENT),
      applyTo: editingDraft.applyTo,
      enabled: editingDraft.enabled,
      updatedAt: Date.now(),
    }
    if (editingIsNew) {
      if (skills.length >= MAX_WRITING_SKILLS) {
        setEditorError(`最多保存 ${MAX_WRITING_SKILLS} 个技能`)
        return
      }
      const created = createWritingSkill({ ...editingDraft, ...patch, source: 'paste' }, skills)
      if (!commit([...skills, created])) return
      setNotice({ tone: 'ok', text: `已保存技能「${created.name}」` })
    } else {
      if (!commit(skills.map((skill) => (skill.id === editingDraft.id ? { ...skill, ...patch } : skill)))) return
      setNotice({ tone: 'ok', text: `已更新技能「${patch.name}」` })
    }
    closeEditor()
  }

  function removeSkill(skill: WritingSkill) {
    if (pendingDelete !== skill.id) {
      setPendingDelete(skill.id)
      return
    }
    setPendingDelete(null)
    if (commit(skills.filter((item) => item.id !== skill.id))) {
      setNotice({ tone: 'ok', text: `已删除技能「${skill.name}」` })
      if (editingDraft?.id === skill.id) closeEditor()
    }
  }

  function moveSkill(index: number, direction: -1 | 1) {
    const target = index + direction
    if (target < 0 || target >= skills.length) return
    const next = [...skills]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    commit(next)
  }

  function addExamples() {
    let next = skills
    let added = 0
    for (const example of WRITING_SKILL_EXAMPLES) {
      if (next.length >= MAX_WRITING_SKILLS) break
      if (next.some((skill) => skill.name === example.name)) continue
      next = [...next, createWritingSkill({ ...example, source: 'builtin' }, next)]
      added += 1
    }
    if (added === 0) {
      setNotice({ tone: 'warn', text: '示例技能已存在，或技能数量已达上限' })
      return
    }
    if (commit(next)) setNotice({ tone: 'ok', text: `已载入 ${added} 个示例技能（默认关闭，确认后再启用）` })
  }

  async function importFiles(files: File[]) {
    if (files.length === 0) return
    setBusy(true)
    setNotice(null)
    const parsed: ParsedSkillInput[] = []
    const skipped: string[] = []
    for (const file of files) {
      if (file.size > 8 * 1024 * 1024) {
        skipped.push(`${file.name}（超过 8 MB）`)
        continue
      }
      const lower = file.name.toLowerCase()
      try {
        if (lower.endsWith('.zip') || lower.endsWith('.skill')) {
          const result = await parseSkillArchive(file.name, await file.arrayBuffer())
          parsed.push(...result.skills)
          skipped.push(...result.skipped)
        } else if (/\.(md|markdown|txt)$/.test(lower)) {
          const skill = parseSkillDocument(file.name, await file.text(), 'file')
          if (skill) parsed.push(skill)
          else skipped.push(`${file.name}（没有可用的技能内容）`)
        } else {
          skipped.push(`${file.name}（不支持的文件格式）`)
        }
      } catch (error) {
        skipped.push(`${file.name}（${error instanceof Error ? error.message : '读取失败'}）`)
      }
    }
    if (parsed.length === 0) {
      setBusy(false)
      setNotice({ tone: skipped.length > 0 ? 'warn' : 'error', text: skipped.length > 0 ? `没有导入技能：${skipped.slice(0, 3).join('；')}` : '没有找到可导入的技能内容' })
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    let next = skills
    let added = 0
    for (const item of parsed) {
      if (next.length >= MAX_WRITING_SKILLS) {
        skipped.push(`技能数量已达上限 ${MAX_WRITING_SKILLS}`)
        break
      }
      next = [...next, createWritingSkill(item, next)]
      added += 1
    }
    const saved = commit(next)
    setBusy(false)
    if (!saved) {
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    const skipNote = skipped.length > 0 ? `，跳过 ${skipped.length} 项：${skipped.slice(0, 2).join('；')}` : ''
    setNotice({ tone: added > 0 ? 'ok' : 'warn', text: `已导入 ${added} 个写作技能${skipNote}` })
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  function exportSkill(skill: WritingSkill) {
    try {
      const blob = new Blob([exportWritingSkillMarkdown(skill)], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${skill.name.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || '技能'}.md`
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
    } catch {
      setNotice({ tone: 'error', text: '导出失败，可先复制技能内容手动保存' })
    }
  }

  return (
    <div className="writing-skill-settings" ref={panelRef}>
      <div className="writing-skill-head">
        <div>
          <strong>写作技能（Skills）</strong>
          <small>把 Markdown 技能作为写作约束注入 AI 请求；只影响 AI 生成，不改动作品内容</small>
        </div>
        <span className="writing-skill-count">启用 {enabledCount} / {skills.length}</span>
      </div>

      {editingDraft ? (
        <section className="writing-skill-editor" aria-label={editingIsNew ? '新建写作技能' : '编辑写作技能'}>
          <header>
            <strong>{editingIsNew ? '新建技能' : `编辑「${editingDraft.name || '未命名技能'}」`}</strong>
            <button className="writing-skill-icon" onClick={closeEditor} title="返回技能列表"><X size={15} /></button>
          </header>
          <label className="writing-skill-field">
            <span>名称</span>
            <input
              value={editingDraft.name}
              maxLength={80}
              placeholder="例如：对白潜台词"
              onChange={(event) => setEditingDraft({ ...editingDraft, name: event.target.value })}
            />
          </label>
          <label className="writing-skill-field">
            <span>说明<small>显示在列表里，也用于作者识别</small></span>
            <input
              value={editingDraft.description}
              maxLength={300}
              placeholder="一句话说明这个技能约束什么"
              onChange={(event) => setEditingDraft({ ...editingDraft, description: event.target.value })}
            />
          </label>
          <div className="writing-skill-field">
            <span>适用任务</span>
            <div className="writing-skill-groups">
              {WRITING_SKILL_TASK_GROUPS.map((group) => (
                <label key={group.id} title={group.hint}>
                  <input
                    type="checkbox"
                    checked={editingDraft.applyTo.includes(group.id)}
                    onChange={(event) => setEditingDraft({
                      ...editingDraft,
                      applyTo: event.target.checked
                        ? [...editingDraft.applyTo, group.id]
                        : editingDraft.applyTo.filter((item) => item !== group.id),
                    })}
                  />
                  <span>{group.label}</span>
                </label>
              ))}
            </div>
          </div>
          <label className="writing-skill-field">
            <span>技能内容<small>Markdown；写清规则、禁止项和对照示例，AI 执行会更稳定</small></span>
            <textarea
              className="writing-skill-content-input"
              value={editingDraft.content}
              maxLength={MAX_SKILL_CONTENT}
              rows={12}
              placeholder={'## 规则\n- 对话不解释动机，用动作和停顿承担信息\n- 禁止段尾总结和升华'}
              onChange={(event) => setEditingDraft({ ...editingDraft, content: event.target.value })}
            />
          </label>
          <div className="writing-skill-editor-foot">
            <span>{editingDraft.content.trim().length.toLocaleString('zh-CN')} 字</span>
            <div>
              {editorError && <em>{editorError}</em>}
              <button onClick={closeEditor}>取消</button>
              <button className="primary" onClick={saveEditor}>保存技能</button>
            </div>
          </div>
        </section>
      ) : (
        <>
          <div className="writing-skill-toolbar">
            <button onClick={() => fileInputRef.current?.click()} disabled={busy} title="支持 .md / .txt / .zip（技能包）">
              <FileUp size={14} />{busy ? '导入中…' : '导入技能'}
            </button>
            <button onClick={startCreate}><Plus size={14} />新建</button>
            <button onClick={addExamples}><Sparkles size={14} />示例</button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".md,.markdown,.txt,.zip,.skill"
              hidden
              onChange={(event) => void importFiles(Array.from(event.target.files ?? []))}
            />
          </div>

          {notice && <p className={`writing-skill-notice is-${notice.tone}`}>{notice.text}</p>}

          {skills.length === 0 ? (
            <div className="writing-skill-empty">
              <strong>还没有写作技能</strong>
              <p>导入 Markdown 技能，AI 在草稿、改写、审稿等任务中会把它当作硬性写作约束。</p>
              <small>支持带 name / description / apply-to 头信息的 SKILL.md，也支持直接粘贴纯文本规则。技能只在本机保存，不改动作品。</small>
            </div>
          ) : (
            <div className="writing-skill-list">
              {skills.map((skill, index) => (
                <article className={`writing-skill-card ${skill.enabled ? '' : 'is-disabled'}`} key={skill.id}>
                  <div className="writing-skill-card-head">
                    <label className="switch-control writing-skill-switch" title={skill.enabled ? '已启用' : '已关闭'}>
                      <input
                        type="checkbox"
                        checked={skill.enabled}
                        onChange={(event) => updateSkill(skill.id, { enabled: event.target.checked })}
                      />
                      <span className="switch-track" aria-hidden="true"><span /></span>
                    </label>
                    <div className="writing-skill-title">
                      <strong>{skill.name}</strong>
                      <small>{skill.description || skill.content.replace(/\s+/g, ' ').slice(0, 72)}</small>
                    </div>
                    <div className="writing-skill-tools">
                      <button className="writing-skill-icon" title="上移（更靠前的技能优先占用长度）" disabled={index === 0} onClick={() => moveSkill(index, -1)}><ArrowUp size={13} /></button>
                      <button className="writing-skill-icon" title="下移" disabled={index === skills.length - 1} onClick={() => moveSkill(index, 1)}><ArrowDown size={13} /></button>
                      <button className="writing-skill-icon" title="编辑" onClick={() => startEdit(skill)}><PencilLine size={13} /></button>
                      <button className="writing-skill-icon" title="导出为 Markdown" onClick={() => exportSkill(skill)}><Download size={13} /></button>
                      <button
                        className={`writing-skill-icon ${pendingDelete === skill.id ? 'is-confirm' : ''}`}
                        title={pendingDelete === skill.id ? '再次点击确认删除' : '删除'}
                        onClick={() => removeSkill(skill)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                  <div className="writing-skill-card-foot">
                    <span className="writing-skill-chip">{writingSkillGroupLabels(skill).join(' / ') || '未选择任务'}</span>
                    <span>{skill.content.length.toLocaleString('zh-CN')} 字 · {writingSkillSourceLabel(skill.source)}</span>
                    {pendingDelete === skill.id && <em>再点一次删除</em>}
                  </div>
                </article>
              ))}
            </div>
          )}

          <details
            className="writing-skill-preview"
            onToggle={(event) => {
              const element = event.currentTarget
              if (element.open) window.requestAnimationFrame(() => element.scrollIntoView({ block: 'nearest', behavior: 'auto' }))
            }}
          >
            <summary>预览注入内容（{previewCount} 个技能 / {previewText.length.toLocaleString('zh-CN')} 字）</summary>
            <div className="writing-skill-preview-tabs">
              {WRITING_SKILL_TASK_GROUPS.map((group) => (
                <button
                  key={group.id}
                  className={previewGroup === group.id ? 'active' : ''}
                  onClick={() => setPreviewGroup(group.id)}
                >
                  {group.label}
                </button>
              ))}
            </div>
            <pre>{previewText || '这个任务没有可注入的启用技能。'}</pre>
            <small>单次注入上限约 {MAX_SKILL_PROMPT_CHARACTERS.toLocaleString('zh-CN')} 字；超出时按列表顺序截断。</small>
          </details>

          <p className="writing-skill-data-note">技能会随对应 AI 请求发送给当前 AI 服务；请只导入你信任的文件。技能保存在本机，不写入作品、不进入备份和跨设备同步。导入格式：.md / .txt / 含 SKILL.md 的 .zip。</p>
        </>
      )}
    </div>
  )
}
