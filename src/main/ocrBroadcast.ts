/**
 * OCR 播报合并 / 去重纯逻辑（卡十五·2）。
 *
 * 这里只做同一窗口 2000ms 内的场景攒批、合并句排序、sceneId 冷却判断；
 * 不直接碰 Electron 窗口，方便离线单测。
 */

import type { OcrMatch } from '../shared/ocr'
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
}

/**
 * 按时间顺序攒批：同一批首个事件后 2000ms 内命中的场景合并播报。
 * 冷却按 sceneId 判断；批内同 sceneId 只保留第一条。
 */
export function groupBroadcasts(events: BroadcastEvent[], options: GroupOptions = {}): BroadcastBatch[] {
  const windowMs = options.windowMs ?? 2_000
  const lastSent = options.lastSent ?? new Map<string, number>()
  const now = options.now ?? Date.now()

  const eligible: BroadcastItem[] = []
  for (const event of [...events].sort((a, b) => a.at - b.at)) {
    const scene = sceneForMatch(event.match)
    const sceneId = scene?.id ?? event.match.group
    const cooldownMs = scene?.cooldownMs ?? 5_000
    if (isInCooldown(lastSent.get(sceneId), cooldownMs, now)) continue
    if (eligible.some((item) => item.sceneId === sceneId)) continue
    eligible.push({
      sceneId,
      name: scene?.name ?? event.match.group,
      phrase: scene?.broadcast ?? `${event.match.group}有妖怪啦`,
      match: event.match,
      at: event.at
    })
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
