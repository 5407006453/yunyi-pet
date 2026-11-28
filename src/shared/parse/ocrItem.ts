/**
 * 截图 OCR → 物品草稿（纯函数）
 *
 * 两条硬规则（来自 OCR 设计方案）：
 * - 背包：只信物品基础名，截图里所有数字属性一律丢弃；必须点选补全。
 * - 仓库：尝试完整标准名；属性齐全且没有多物品歧义才允许直读，缺一项就降级点选。
 *
 * 这里只解析，不写库、不联网、不碰 UI；最终 item_key 仍由 profileItem 重新计算，
 * 主进程写入前还会再算一遍，库存守门员只认这一份规范键。
 */

import {
  detectItem,
  findSpecialItemBase,
  profileItem,
  type ItemAttrs,
  type ItemProfile
} from './itemAttributes'
import { findDictionaryItemName, normalizeItemName } from './itemDictionary'

export type OcrItemSource = 'bag' | 'warehouse'

/** 确认卡展示/修正用的 OCR 证据；不参与金额与库存计算 */
export type OcrEvidence = {
  source: OcrItemSource
  rawText: string
}

/** UI 状态机；所有分支都由 parseOcrItemText 决定，界面不许自己猜 */
export type OcrItemMode =
  | 'empty' // 没认出任何已知物品
  | 'ambiguous' // 认出多个不同物品，不能自动带入
  | 'bag-force-attrs' // 背包：强制点选补全
  | 'warehouse-direct' // 仓库：属性齐全，可直读
  | 'warehouse-downgrade' // 仓库：缺属性，降级点选

export type OcrItemCandidate = {
  /** OCR 原始行 */
  line: string
  /** 规范化后的完整名，如 3级红玛瑙 */
  displayName: string
  itemKey: string
}

export type OcrItemDraft = {
  source: OcrItemSource
  rawText: string
  /** 去掉空行/纯数字 UI 噪声后的有效行 */
  lines: string[]
  mode: OcrItemMode
  /** 唯一候选；为空表示 empty / ambiguous */
  item: ItemProfile | null
  /** 多物品歧义时列出候选（只展示，不自动选） */
  candidates: OcrItemCandidate[]
  /** 是否需要弹出属性点选面板 */
  needsAttrs: boolean
  /** 是否可直接带入确认卡（仅仓库属性齐全） */
  canDirect: boolean
  /** 给界面看的一句结论 */
  note: string
  warnings: string[]
}

const NOISE_LINE =
  /^(物品|道具|背包|仓库|全部|整理|搜索|数量|等级|品质|层数|类型|合成|分解|使用|丢弃|交易|摆摊|上架|下架|确定|取消|关闭|更多|详情)$/

function cleanLine(line: string): string {
  return (line ?? '')
    .replace(/[\u3000]/g, ' ')
    .replace(/[|｜]/g, ' ')
    .replace(/[【】「」『』《》"'’“”、，,。！!？?：:；;]/g, ' ')
    .replace(/[·•・]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** OCR 常把物品名和数量拆成两行，纯数字/纯符号行直接丢掉 */
function isUsefulLine(line: string): boolean {
  if (!line) return false
  if (NOISE_LINE.test(line)) return false
  if (!/[\u3400-\u9fff]/.test(line)) return false
  if (line.length > 60) return false
  if (/^(数量|等级|品质|层数)/.test(line)) return false
  return true
}

type ParsedLine = {
  line: string
  item: ItemProfile
  /** 背包模式只保留基础名，忽略 OCR 读出的数字属性 */
  bagBase: string
}

function parseLine(line: string, source: OcrItemSource): ParsedLine | null {
  const specialBase = findSpecialItemBase(line)
  if (specialBase) {
    if (source === 'bag') {
      // 关键：即使 OCR 读出「3级红玛瑙」，背包模式也只认基础名。
      // 重新 profile 基础名，属性必然为空，后面只能靠玩家点选补全。
      const item = profileItem(specialBase)
      return { line, item, bagBase: item.baseName }
    }
    // 仓库仍从整行抽属性（等级/部位/品质/层数/类型），但基础名只取确定命中的那个。
    const det = detectItem(line)
    const item = profileItem(specialBase, det.attrs)
    return { line, item, bagBase: item.baseName }
  }

  // 普通物品/环装：只认词典里确定命中的规范名，绝不把整行 OCR 噪声当品名。
  const dictBase = findDictionaryItemName(line)
  if (!dictBase) return null
  const item = profileItem(dictBase)
  if (!item.known) return null
  return { line, item, bagBase: item.baseName }
}

/**
 * 仓库直读的唯一条件：恰好一个物品、必填属性齐全、基础名在词典/特殊类别里命中。
 * 多物品歧义时宁可不带入，绝不替玩家挑一个。
 */
export function parseOcrItemText(rawText: string, source: OcrItemSource): OcrItemDraft {
  const raw = String(rawText ?? '')
  const lines = raw
    .split(/\r?\n/)
    .map(cleanLine)
    .filter(isUsefulLine)

  const parsed: ParsedLine[] = []
  for (const line of lines) {
    const hit = parseLine(line, source)
    if (hit) parsed.push(hit)
  }

  const base = {
    source,
    rawText: raw,
    lines,
    candidates: [] as OcrItemCandidate[],
    warnings: [] as string[]
  }

  if (parsed.length === 0) {
    return {
      ...base,
      mode: 'empty',
      item: null,
      needsAttrs: false,
      canDirect: false,
      note: '没有认出本地词典里的物品名；请直接修正 OCR 原文后重新解析。',
      warnings: ['OCR 原文里没有命中任何已知物品，未生成草稿。']
    }
  }

  if (source === 'bag') {
    // 同一基础名在背包截图中可能重复出现（格子/提示），按基础名去重，不算多物品。
    const byBase = new Map<string, ParsedLine>()
    for (const hit of parsed) {
      const key = normalizeItemName(hit.bagBase)
      if (!byBase.has(key)) byBase.set(key, hit)
    }

    if (byBase.size > 1) {
      const candidates = [...byBase.values()].map((hit) => ({
        line: hit.line,
        displayName: hit.item.displayName,
        itemKey: hit.item.itemKey
      }))
      return {
        ...base,
        mode: 'ambiguous',
        item: null,
        candidates,
        needsAttrs: false,
        canDirect: false,
        note: `背包里认出 ${byBase.size} 个不同物品，不能替玩家选；请把 OCR 原文改成一个物品后再解析。`,
        warnings: ['检测到多个物品，已停止自动带入。']
      }
    }

    const only = [...byBase.values()][0]
    const item = profileItem(only.bagBase)
    return {
      ...base,
      mode: 'bag-force-attrs',
      item,
      needsAttrs: true,
      canDirect: false,
      note: `背包只采信基础名「${item.baseName}」，数字属性已丢弃，必须在确认卡上点选补全。`,
      warnings: item.warnings
    }
  }

  // 仓库：按 item_key 去重；同名同属性重复出现只算一个。
  const byKey = new Map<string, ParsedLine>()
  for (const hit of parsed) {
    if (!byKey.has(hit.item.itemKey)) byKey.set(hit.item.itemKey, hit)
  }

  if (byKey.size > 1) {
    const candidates = [...byKey.values()].map((hit) => ({
      line: hit.line,
      displayName: hit.item.displayName,
      itemKey: hit.item.itemKey
    }))
    return {
      ...base,
      mode: 'ambiguous',
      item: null,
      candidates,
      needsAttrs: false,
      canDirect: false,
      note: `仓库里认出 ${byKey.size} 个不同物品/属性，不能自动带入；请修正 OCR 原文只保留一个。`,
      warnings: ['检测到多个物品或同名不同属性，已停止自动带入。']
    }
  }

  const only = [...byKey.values()][0]
  const complete = only.item.missing.length === 0

  if (complete) {
    return {
      ...base,
      mode: 'warehouse-direct',
      item: only.item,
      needsAttrs: false,
      canDirect: true,
      note: `仓库属性齐全：${only.item.displayName}，可直接带入确认卡。`,
      warnings: []
    }
  }

  return {
    ...base,
    mode: 'warehouse-downgrade',
    item: only.item,
    needsAttrs: true,
    canDirect: false,
    note: `仓库识别到「${only.item.displayName}」；${only.item.missing.join(' / ')} 没读出来，已按正常流程进入补全面板（本地 OCR 仅保证物品名）。`,
    warnings: []
  }
}

/** 玩家在确认卡点选后，用同一套 profileItem 重算 item_key（背包/仓库走同一口径） */
export function ocrItemWithAttrs(
  draft: OcrItemDraft,
  attrs: Partial<ItemAttrs>
): ItemProfile | null {
  if (!draft.item) return null
  return profileItem(draft.item.displayName || draft.item.baseName, attrs)
}
