/**
 * 更新说明共享契约：主进程缓存、启动判定、渲染层纯文本展示共用。
 * 不引入 Markdown 渲染库；Release Notes 始终按不可信文本处理。
 */

export const RELEASE_NOTES_LAST_RUN_KEY = 'last_run_version'
export const RELEASE_NOTES_PENDING_KEY = 'pending_release_notes'
export const UPDATE_NOTES_FILE_NAME = 'update-notes.json'

export const DEFAULT_RELEASE_NOTES = '本次更新优化了系统稳定性，修复了若干已知问题。'

export type ReleaseNotesSource = 'cloud' | 'github' | 'fallback'

export type ReleaseNotesPayload = {
  version: string
  notes: string
  source: ReleaseNotesSource
}

export type PendingReleaseNotes = {
  version: string
  notes: string | null
  source: ReleaseNotesSource
  cachedAt: string
}

/**
 * 阿里云 OSS 发版附带的 update-notes.json。
 * 推荐结构：
 * {
 *   "latest": "0.3.5-beta",
 *   "notes": {
 *     "0.3.5-beta": "更新说明纯文本或字符串数组"
 *   }
 * }
 * 也兼容单版本结构：{ "version": "0.3.5-beta", "notes": "..." }。
 */
export type CloudUpdateNotesFile = {
  latest?: unknown
  version?: unknown
  notes?: unknown
}

function normalizeVersionKey(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/^v/i, '') : ''
}

function notesToText(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || null
  }

  if (Array.isArray(value)) {
    const parts = value
      .map((item) => {
        if (typeof item === 'string') return item.trim()
        if (item && typeof item === 'object' && 'note' in item) {
          const note = (item as { note?: unknown }).note
          return typeof note === 'string' ? note.trim() : ''
        }
        return ''
      })
      .filter(Boolean)
    return parts.length > 0 ? parts.join('\n') : null
  }

  return null
}

export function parseCloudUpdateNotes(raw: unknown, version: string): string | null {
  if (!raw || typeof raw !== 'object') return null

  const root = raw as Record<string, unknown>
  const wanted = normalizeVersionKey(version)
  if (!wanted) return null

  if (root.notes && typeof root.notes === 'object' && !Array.isArray(root.notes)) {
    const notesMap = root.notes as Record<string, unknown>
    const normalizedNotesMap = new Map(
      Object.entries(notesMap).map(([key, value]) => [normalizeVersionKey(key), value])
    )
    const candidate = normalizedNotesMap.get(wanted)
    const notes = notesToText(candidate)
    if (notes) return notes
  }

  if (normalizeVersionKey(root.version) === wanted) {
    return notesToText(root.notes)
  }

  return null
}

/** electron-updater 的 releaseNotes 可能是字符串，也可能是 { note } 数组。 */
export function normalizeReleaseNotes(notes: unknown): string | null {
  if (!notes) return null

  if (typeof notes === 'string') {
    const trimmed = notes.trim()
    return trimmed || null
  }

  if (Array.isArray(notes)) {
    const parts = notes
      .map((item) => {
        if (typeof item === 'string') return item.trim()
        if (item && typeof item === 'object' && 'note' in item) {
          const note = (item as { note?: unknown }).note
          return typeof note === 'string' ? note.trim() : ''
        }
        return ''
      })
      .filter(Boolean)

    return parts.length > 0 ? parts.join('\n') : null
  }

  return null
}

type ParsedVersion = {
  core: number[]
  prerelease: string[] | null
}

function parseVersion(input: string): ParsedVersion | null {
  const cleaned = input.trim().replace(/^v/i, '').split('+')[0]
  if (!cleaned) return null

  const [coreRaw, prereleaseRaw] = cleaned.split('-', 2)
  const core = coreRaw.split('.').map((part) => {
    const match = /^\d+/.exec(part)
    return match ? Number(match[0]) : 0
  })

  if (core.length === 0 || core.some((value) => !Number.isFinite(value))) return null

  const prerelease = prereleaseRaw
    ? prereleaseRaw.split('.').map((part) => part.trim()).filter(Boolean)
    : null

  return { core, prerelease }
}

function comparePrerelease(a: string[] | null, b: string[] | null): number {
  if (a === null && b === null) return 0
  // SemVer：正式版高于预发布版。
  if (a === null) return 1
  if (b === null) return -1

  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i += 1) {
    const left = a[i]
    const right = b[i]

    if (left === undefined) return -1
    if (right === undefined) return 1

    const leftNumeric = /^\d+$/.test(left)
    const rightNumeric = /^\d+$/.test(right)

    if (leftNumeric && rightNumeric) {
      const diff = Number(left) - Number(right)
      if (diff !== 0) return Math.sign(diff)
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1
    } else {
      const diff = left.localeCompare(right)
      if (diff !== 0) return diff
    }
  }

  return 0
}

/** 比较 `0.3.2-beta`、`0.3.10-beta` 这类版本；返回 -1/0/1。 */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a)
  const right = parseVersion(b)

  if (!left || !right) {
    return a.localeCompare(b, undefined, { numeric: true })
  }

  const length = Math.max(left.core.length, right.core.length)
  for (let i = 0; i < length; i += 1) {
    const leftCore = left.core[i] ?? 0
    const rightCore = right.core[i] ?? 0
    if (leftCore !== rightCore) return leftCore < rightCore ? -1 : 1
  }

  return comparePrerelease(left.prerelease, right.prerelease)
}

/**
 * 把 GitHub Markdown 转成安全纯文本。
 * 不输出 HTML，不执行链接，只保留可读换行和基础列表符号。
 */
export function formatReleaseNotesForDisplay(markdown: string): string {
  const text = markdown
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')

  const lines = text.split('\n').map((rawLine) => {
    let line = rawLine.trim()
    if (!line) return ''

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) return ''

    line = line.replace(/^#{1,6}\s+/, '')
    line = line.replace(/^>\s?/, '')
    line = line.replace(/^[-*+]\s+/, '• ')
    line = line.replace(/!\[([^\]]*)\]\([^)]*\)/g, '[图片]')
    line = line.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    line = line.replace(/`([^`]+)`/g, '$1')
    line = line.replace(/\*\*([^*]+)\*\*/g, '$1')
    line = line.replace(/__([^_]+)__/g, '$1')
    line = line.replace(/~~([^~]+)~~/g, '$1')
    line = line.replace(/\*([^*]+)\*/g, '$1')
    line = line.replace(/_([^_]+)_/g, '$1')
    line = line.replace(/[ \t]+/g, ' ').trim()

    return line
  })

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
