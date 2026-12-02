/**
 * OCR 播报合并 / 去重纯逻辑（卡十五·2）。
 *
 * 这里只做同一窗口 2000ms 内的场景攒批、合并句排序、sceneId 冷却判断；
 * 不直接碰 Electron 窗口，方便离线单测。
 *
 * 封妖地点是同 sceneId 的“地点维度”：同一批里蓬莱 + 北俱 + 郊外要合并成
 * “蓬莱仙岛、北俱芦洲、长寿郊外有妖怪了”，不能只留第一条。
 */

import type {
  OcrFengyaoAlertStyle,
  OcrMatch
} from '../shared/ocr'
import {
  DEFAULT_OCR_FENGYAO_ALERT_STYLE,
  buildFengyaoPhrase
} from '../shared/ocr'
import { findFengyaoLocation } from '../shared/ocrLocations'
import { OCR_SCENES } from '../config/ocrScenes'

export type BroadcastEvent = {
  match: OcrMatch
  at: number
}

export type BroadcastItem = {
  sceneId: string
  name: string
  phrase: string
  match: OcrMatch
  at: number
  /** 封妖地点模式下合并出的完整地点名；其他场景为空 */
  locations?: string[]
  /** 语音查找提示：地点名 / 场景 id / alert_generic */
  voice?: string
}

export type BroadcastBatch = {
  items: BroadcastItem[]
  phrase: string
  at: number
}

/** 合并句内先后顺序：宝宝 > 封妖/夜叉/星宿 > 抓鬼 > 答题。 */
const PRIORITY: Record<string, number> = {
  baby: 0,
  fengyao: 1,
  yacha: 1,
  xingxiu: 1,
  ghost: 2,
  dati: 3
}

export function sceneForMatch(match: OcrMatch) {
  // 地点名（蓬莱仙岛）本身不是“封妖”场景名；它必须归到封妖 sceneId，
  // 否则同一批多个地点会各自独立冷却、各播一遍，违背“只播一次”。
  if (findFengyaoLocation(match.group) || findFengyaoLocation(match.alias)) {
    return OCR_SCENES.find((scene) => scene.id === 'fengyao')
  }
  return OCR_SCENES.find(
    (scene) =>
      scene.name === match.group ||
      scene.keywords.some((keyword) => keyword === match.alias || keyword === match.group)
  )
}

export function scenePriority(sceneId: string): number {
  return PRIORITY[sceneId] ?? 99
}

export function isInCooldown(lastSentAt: number | undefined, cooldownMs: number, now: number): boolean {
  if (lastSentAt === undefined || lastSentAt === null) return false
  return now - lastSentAt < cooldownMs
}

/**
 * 冷却键：封妖按「场景 + 标准地点名」各自计时。
 *
 * 同一地点 30 秒内不重复播；不同地点（北俱芦洲 / 蓬莱仙岛）互不影响。
 * 没有解析出地点（例如只命中“妖怪出现”）时退回 sceneId，保持整场景防重。
 * 非封妖场景仍沿用 sceneId。
 */
export function cooldownKeysForItem(item: BroadcastItem): string[] {
  if (item.sceneId !== 'fengyao') return [item.sceneId]
  const locations = [...new Set((item.locations ?? []).map((name) => name.trim()).filter(Boolean))]
  if (locations.length === 0) return [item.sceneId]
  return locations.map((name) => `${item.sceneId}_${name}`)
}

/**
 * 把一条 OCR 命中转成播报项。
 * 封妖是唯一会按“地点模式/简洁模式”改写文案的场景；其他场景沿用配置文案。
 */
export function broadcastItemForMatch(
  match: OcrMatch,
  at: number,
  alertStyle: OcrFengyaoAlertStyle = DEFAULT_OCR_FENGYAO_ALERT_STYLE
): BroadcastItem {
  const scene = sceneForMatch(match)
  const sceneId = scene?.id ?? match.group
  const isFengyao = sceneId === 'fengyao'
  const location = isFengyao
    ? findFengyaoLocation(match.group) ?? findFengyaoLocation(match.alias)
    : null
  const locations = location ? [location.name] : []
  const phrase = isFengyao
    ? buildFengyaoPhrase(locations, alertStyle)
    : scene?.broadcast ?? `${match.group}有妖怪啦`
  const voice = isFengyao
    ? alertStyle === 'location' && location
      ? location.name
      : 'alert_generic'
    : sceneId

  return {
    sceneId,
    name: scene?.name ?? match.group,
    phrase,
    match,
    at,
    locations,
    voice
  }
}

/**
 * 同一 sceneId 的封妖项合并地点；非封妖保持原样。
 * 只更新地点/文案，不改第一条的 match 与时间，避免冷却锚点乱跳。
 */
export function mergeBroadcastItems(
  existing: BroadcastItem,
  incoming: BroadcastItem,
  alertStyle: OcrFengyaoAlertStyle = DEFAULT_OCR_FENGYAO_ALERT_STYLE
): BroadcastItem {
  if (existing.sceneId !== 'fengyao') return existing
  const locations = [
    ...new Set([...(existing.locations ?? []), ...(incoming.locations ?? [])].filter(Boolean))
  ]
  return {
    ...existing,
    locations,
    phrase: buildFengyaoPhrase(locations, alertStyle)
  }
}

export function sortBroadcastItems(items: BroadcastItem[]): BroadcastItem[] {
  return [...items].sort((a, b) => {
    const priorityDelta = scenePriority(a.sceneId) - scenePriority(b.sceneId)
    if (priorityDelta !== 0) return priorityDelta
    return a.name.localeCompare(b.name, 'zh-CN')
  })
}

export function buildMergedPhrase(items: BroadcastItem[]): string {
  if (items.length === 0) return ''
  if (items.length === 1) return items[0].phrase
  return `${items.map((item) => item.name).join('、')}同时出现`
}

type GroupOptions = {
  windowMs?: number
  lastSent?: Map<string, number>
  now?: number
  alertStyle?: OcrFengyaoAlertStyle
}

/**
 * 按时间顺序攒批：同一批首个事件后 2000ms 内命中的场景合并播报。
 * 冷却按 sceneId 判断；批内同 sceneId 只保留一条，封妖则合并地点。
 */
export function groupBroadcasts(events: BroadcastEvent[], options: GroupOptions = {}): BroadcastBatch[] {
  const windowMs = options.windowMs ?? 2_000
  const lastSent = options.lastSent ?? new Map<string, number>()
  const now = options.now ?? Date.now()
  const alertStyle = options.alertStyle ?? DEFAULT_OCR_FENGYAO_ALERT_STYLE

  const eligible: BroadcastItem[] = []
  for (const event of [...events].sort((a, b) => a.at - b.at)) {
    const item = broadcastItemForMatch(event.match, event.at, alertStyle)
    const sceneId = item.sceneId
    const scene = sceneForMatch(event.match)
    const cooldownMs = scene?.cooldownMs ?? 5_000
    const cooldownKeys = cooldownKeysForItem(item)
    if (cooldownKeys.every((key) => isInCooldown(lastSent.get(key), cooldownMs, now))) continue

    const existing = eligible.find((entry) => entry.sceneId === sceneId)
    if (existing) {
      if (sceneId === 'fengyao') {
        const merged = mergeBroadcastItems(existing, item, alertStyle)
        existing.locations = merged.locations
        existing.phrase = merged.phrase
      }
      continue
    }
    eligible.push(item)
  }

  const batches: BroadcastBatch[] = []
  let cursor = 0
  while (cursor < eligible.length) {
    const startAt = eligible[cursor].at
    const batchItems = eligible.slice(cursor).filter((item) => item.at - startAt <= windowMs)
    const items = sortBroadcastItems(batchItems)
    batches.push({ items, phrase: buildMergedPhrase(items), at: startAt })
    cursor += batchItems.length
  }

  return batches
}
