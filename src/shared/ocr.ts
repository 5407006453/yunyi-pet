/** 听市 OCR 的共享类型与纯函数：主进程、渲染层都从这里取，避免两套规则。 */

import { findFengyaoLocation } from './ocrLocations'

/** 多件 OCR 的默认处理方案：A 逐件确认 / B 批量确认；设置页统一读写。 */
export type OcrMultiMode = 'A' | 'B'
export const DEFAULT_OCR_MULTI_MODE: OcrMultiMode = 'A'
export const OCR_MULTI_SETTING_KEY = 'ocr_multi_mode'
export function normalizeOcrMultiMode(raw: string | null | undefined): OcrMultiMode {
  return raw === 'B' ? 'B' : 'A'
}

/** 封妖提醒方式：地点播报 / 简洁提醒；二选一，避免同一命中播两遍。 */
export type OcrFengyaoAlertStyle = 'location' | 'generic'
export const DEFAULT_OCR_FENGYAO_ALERT_STYLE: OcrFengyaoAlertStyle = 'location'
export const OCR_FENGYAO_ALERT_STYLE_KEY = 'ocr_fengyao_alert_style'
export function normalizeOcrFengyaoAlertStyle(
  raw: string | null | undefined
): OcrFengyaoAlertStyle {
  return raw === 'generic' ? 'generic' : 'location'
}

/** 桌宠气泡字号：设置页可选，20px 是当前峰值上限。 */
export const OCR_BUBBLE_FONT_SETTING_KEY = 'ocr_bubble_font_size'
export const DEFAULT_OCR_BUBBLE_FONT_SIZE = 16
export const OCR_BUBBLE_FONT_MIN = 12
export const OCR_BUBBLE_FONT_MAX = 20
export const OCR_BUBBLE_FONT_OPTIONS = [12, 14, 16, 18, 20] as const
export function normalizeOcrBubbleFont(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw.trim() === '') return DEFAULT_OCR_BUBBLE_FONT_SIZE
  const value = Number(raw)
  if (!Number.isFinite(value)) return DEFAULT_OCR_BUBBLE_FONT_SIZE
  return Math.min(OCR_BUBBLE_FONT_MAX, Math.max(OCR_BUBBLE_FONT_MIN, Math.round(value)))
}

/** 封妖地点播报句：地点模式优先完整地名，简洁模式只说“有妖怪了”。 */
export function buildFengyaoPhrase(
  locations: string[],
  style: OcrFengyaoAlertStyle = DEFAULT_OCR_FENGYAO_ALERT_STYLE
): string {
  if (style === 'generic') return '有妖怪了'
  const names = [...new Set(locations.map((name) => name.trim()).filter(Boolean))]
  if (names.length === 0) return '有妖怪了'
  return `${names.join('、')}有妖怪了`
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
 * 同一段 OCR 文本可能同时出现“蓬莱”“北俱”“郊外”；
 * 这里按组去重，地点组优先于“封妖/妖怪出现”这类场景词。
 * 返回结果按分数降序，第一条可继续喂给 status.lastMatch。
 */
export function findKeywordMatches(text: string, groups: OcrKeywordGroup[]): OcrMatch[] {
  if (!text || groups.length === 0) return []
  const compact = compactText(text)
  if (!compact) return []

  const sourceLines = String(text)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)

  const found = new Map<
    string,
    { group: OcrKeywordGroup; alias: string; score: number; line: string; location: string | null }
  >()

  for (const group of groups) {
    for (const alias of group.aliases) {
      if (!includesAlias(compact, alias)) continue

      const location = findFengyaoLocation(group.name) ?? findFengyaoLocation(alias)
      const canonicalName = location?.name ?? group.name
      // 地点名加 100 分：即使“妖怪出现”更长，也不能把地点抢成场景词。
      const score = compactText(alias).length + (location ? 100 : 0)
      const line =
        sourceLines.find((l) => includesAlias(compactText(l), alias)) ??
        sourceLines.find((l) => includesAlias(compact, canonicalName)) ??
        canonicalName

      const existing = found.get(canonicalName)
      if (!existing || score > existing.score) {
        found.set(canonicalName, {
          group: { ...group, name: canonicalName },
          alias,
          score,
          line: line.slice(0, 220),
          location: location?.name ?? null
        })
      }
    }
  }

  return [...found.values()]
    .sort((a, b) => b.score - a.score || a.group.name.localeCompare(b.group.name, 'zh-CN'))
    .map((entry) => ({
      group: entry.group.name,
      alias: entry.alias,
      line: entry.line,
      at: Date.now()
    }))
}

/**
 * 兼容旧调用：只取最优先的一条。
 */
export function findKeywordMatch(text: string, groups: OcrKeywordGroup[]): OcrMatch | null {
  return findKeywordMatches(text, groups)[0] ?? null
}

/**
 * 设置页“最近命中原文”：只保留含当前关键词/别名的行，最多 12 行。
 * 原始 OCR 文本仍在 status.lastText 中，筛选只影响右侧展示。
 */
export function filterMatchedLines(
  text: string,
  groups: OcrKeywordGroup[],
  maxLines = 12
): string[] {
  const aliases = groups.flatMap((group) => [group.name, ...group.aliases])
  const compactAliases = aliases.map(compactText).filter(Boolean)
  if (compactAliases.length === 0) return []
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => {
      const compact = compactText(line)
      return compactAliases.some((alias) => alias.length > 0 && compact.includes(alias))
    })
    .slice(0, maxLines)
    .map((line) => line.slice(0, 220))
}