/** 听市 OCR 的共享类型与纯函数：主进程、渲染层都从这里取，避免两套规则。 */

/** 多件 OCR 的默认处理方案：A 逐件确认 / B 批量确认；设置页统一读写。 */
export type OcrMultiMode = 'A' | 'B'
export const DEFAULT_OCR_MULTI_MODE: OcrMultiMode = 'A'
export const OCR_MULTI_SETTING_KEY = 'ocr_multi_mode'
export function normalizeOcrMultiMode(raw: string | null | undefined): OcrMultiMode {
  return raw === 'B' ? 'B' : 'A'
}

export type OcrRegion = {
  /** 相对窗口截图的归一化坐标，0–1 */
  x: number
  y: number
  w: number
  h: number
}

export type OcrKeywordGroup = {
  /** 播报用的完整地点名，例如“蓬莱仙岛” */
  name: string
  /** 实际在聊天里匹配的词，例如“蓬莱”“仙岛” */
  aliases: string[]
}

export type OcrMatch = {
  group: string
  alias: string
  line: string
  at: number
}

export type OcrMemory = {
  rssMB: number
  heapMB: number
  systemTotalMB: number
  systemPercent: number
}

export type OcrStatus = {
  running: boolean
  sourceId: string | null
  sourceName: string
  region: OcrRegion | null
  groups: OcrKeywordGroup[]
  intervalMs: number
  scans: number
  skipped: number
  lastAt: number | null
  lastDurationMs: number | null
  lastConfidence: number | null
  lastText: string
  lastMatch: OcrMatch | null
  error: string | null
  memory: OcrMemory
  /** 本轮实际使用的 OCR 引擎 */
  engine?: 'windows' | 'tesseract' | null
  scope?: OcrMonitorScope
  backgroundBroadcast?: boolean
  nameEvidence?: boolean
  monitoredWindows?: OcrMonitoredWindow[]
  evidenceMsg?: string | null
  staleFrames?: number
  lastStale?: boolean
}

export type OcrWindowInfo = {
  id: string
  name: string
  thumbnail: string
  /** window=普通顶层窗口；native=游戏自带的独立聊天窗口；screen=整屏区域 */
  kind?: 'window' | 'native' | 'screen'
}

export type OcrPreview = {
  dataUrl: string
  width: number
  height: number
}

export type OcrItemCapture = 'game' | 'clipboard' | 'drag' | 'fullscreen'

/** 物品截图识别：只做一次 OCR；capture 说明这次实际截到了什么 */
export type OcrItemShotResult = {
  text: string
  preview: OcrPreview
  engine: 'windows' | 'tesseract' | 'mock'
  durationMs: number
  /** game=游戏窗口；clipboard/drag=外部图片；fullscreen=无游戏窗口时的兜底 */
  capture: OcrItemCapture
  /** 抓到的窗口标题，便于排查“到底截了谁” */
  targetTitle?: string
  /** 兜底时给界面的显式提示，不能悄悄当正常结果 */
  warning?: string
}

export type OcrMonitorScope = 'single' | 'multi'

export type OcrMonitoredWindow = {
  sourceId: string
  sourceName: string
  kind?: 'window' | 'native' | 'screen'
  memoryMB: number
}

export type OcrStartInput = {
  sourceId: string
  sourceName: string
  region: OcrRegion
  groupsText: string
  intervalMs: number
  /** 单窗口 / 多窗口监测范围；第一批先落配置与播报规则 */
  scope?: OcrMonitorScope
  monitoredWindows?: OcrMonitoredWindow[]
  /** 多窗口下是否播报后台窗口命中，默认 false */
  backgroundBroadcast?: boolean
  /** 名字标签取证临时开关，默认 false；只收集样本，不做判定 */
  nameEvidence?: boolean
}

const MAX_GROUPS = 32
const MAX_ALIASES = 16
const MAX_WORD = 24

/** 去掉 OCR 常插进来的空格；保留中文和标点，只做匹配用 */
export function compactText(input: string): string {
  return String(input ?? '').replace(/\s+/g, '')
}

/**
 * 关键词组格式：
 *   蓬莱仙岛=蓬莱,仙岛
 *   北俱芦洲=北俱,北俱芦洲
 * 如果一行没有等号，就把这一行本身当成播报名和唯一匹配词。
 */
export function parseKeywordGroups(input: string): OcrKeywordGroup[] {
  const lines = String(input ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)

  const groups: OcrKeywordGroup[] = []
  for (const line of lines.slice(0, MAX_GROUPS)) {
    const eq = line.indexOf('=')
    const rawName = (eq >= 0 ? line.slice(0, eq) : line).trim()
    const rawAliases = eq >= 0 ? line.slice(eq + 1) : line
    const name = rawName.slice(0, MAX_WORD)
    if (!name) continue

    const aliases = rawAliases
      .split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => s.slice(0, MAX_WORD))
      .filter((s) => compactText(s).length > 0)
      .slice(0, MAX_ALIASES)

    groups.push({
      name,
      aliases: aliases.length > 0 ? [...new Set(aliases)] : [name]
    })
  }
  return groups
}

/** 文本里有没有这个词；用压缩后的文本，避免 OCR 空格把词拆开 */
function includesAlias(compact: string, alias: string): boolean {
  const a = compactText(alias)
  return a.length > 0 && compact.includes(a)
}

/**
 * 同一行可能同时出现“蓬莱”和“仙岛”。
 * 这里按“最长匹配优先”只返回一个组，避免同一行播两遍。
 */
export function findKeywordMatch(text: string, groups: OcrKeywordGroup[]): OcrMatch | null {
  if (!text || groups.length === 0) return null
  const compact = compactText(text)
  if (!compact) return null

  const sourceLines = String(text)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)

  let best: { group: OcrKeywordGroup; alias: string; score: number; line: string } | null = null

  for (const group of groups) {
    for (const alias of group.aliases) {
      if (!includesAlias(compact, alias)) continue
      const score = compactText(alias).length
      if (best && score <= best.score) continue

      const line =
        sourceLines.find((l) => includesAlias(compactText(l), alias)) ??
        sourceLines.find((l) => includesAlias(compact, group.name)) ??
        group.name

      best = { group, alias, score, line: line.slice(0, 220) }
    }
  }

  if (!best) return null
  return {
    group: best.group.name,
    alias: best.alias,
    line: best.line,
    at: Date.now()
  }
}
