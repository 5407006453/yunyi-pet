/**
 * 本地口语解析器（P0-D3）
 *
 * 只做解析：不发任何网络请求、不写数据库、不碰 outbox。
 *
 * 三条硬闸（缺了就不许确认，绝不默认猜）：
 *  1. 数量：没明说就是空，绝不默认 1
 *  2. 价格口径：没明说单价还是整单，就停在"待选"，必须站长自己点
 *  3. 卖出：成本、费率没明说就是空，绝不用 0 / 均价 / 1% 兜底
 */

import { findMoneyTokens, formatMoney, parseMoney, toHalfWidth, type MoneyToken } from './money'
import { matchItem } from './itemDictionary'
import {
  profileItem,
  requiredAttrKeys,
  type AttrKey,
  type ItemAttrs,
  type ItemCategory
} from './itemAttributes'
import type { OcrEvidence } from './ocrItem'

export type TradeSide = 'buy' | 'sell' | 'produce'
/** unknown = 站长没说"单价"还是"整单"，必须由他二选一 */
export type PriceBasis = 'unit' | 'package' | 'unknown'

export type MissingField =
  | 'side'
  | 'name'
  | 'quantity'
  | 'amount'
  | 'priceBasis'
  | 'cost'
  | 'feeRate'
  | 'itemAttrs'

export type HighlightKind = 'unknown-name' | 'unrecognized'

export type Highlight = {
  kind: HighlightKind
  text: string
  start: number
  end: number
}

export type ParsedTrade = {
  raw: string
  side: TradeSide | null
  /** 识别出来的品名（未知时保留原文；特殊物品会带完整属性展示名） */
  itemName: string
  /** 去掉属性后的规范名，如 红玛瑙 / 制造指南书 */
  itemBaseName: string
  /** 物品类别：simple=自含信息；其余必须补子属性 */
  itemCategory: ItemCategory
  /** 子属性（等级/部位/品质/层数/内丹类型） */
  itemAttrs: ItemAttrs
  /** 统计聚合主键：同 key 才是同一件东西 */
  itemKey: string
  /** 还缺哪些子属性（空数组 = 齐全） */
  itemMissing: AttrKey[]
  /** 属性是否由结构化点选/OCR 明确传入，而不是从自由文本里猜出来的 */
  itemAttrsConfirmed: boolean
  /** 是否在本地词典里精确命中（含别名/特殊类别/环装模式） */
  nameKnown: boolean
  /** 模糊候选：只展示，不自动替换 */
  nameCandidates: string[]
  quantity: number | null
  /** 站长口述的那笔钱（口径未定时先不动它） */
  amount: number | null
  priceBasis: PriceBasis
  unitPrice: number | null
  totalPrice: number | null
  /** 卖出必填：成本总额（元） */
  cost: number | null
  /** 0.05 = 5% */
  feeRate: number | null
  channel: string | null
  /** 产出渠道：抓鬼/封妖等；买/卖为 null */
  source: string | null
  role: string | null
  missing: MissingField[]
  warnings: string[]
  highlights: Highlight[]
  /** 给界面直接用的展示串，换算过程全部可见 */
  amountText: string
  costText: string
  feeText: string
  unitText: string
  totalText: string
  /** 截图 OCR 草稿证据：确认卡展示原文并允许修正；文本解析时为空 */
  ocr?: OcrEvidence
}

const UNIT_CHARS = ['个', '本', '块', '张', '套', '组', '件', '颗', '枚', '把', '瓶', '份', '条', '根', '只', '柄', '锭', '株', '袋', '包', '盒', '枚']

const SELL_WORDS = ['出售', '卖出', '卖掉', '售出', '出手', '卖', '甩']
const BUY_WORDS = ['收购', '收进', '买入', '收', '买']
const PRODUCE_WORDS = ['产出', '出了']
const PRODUCE_SOURCE_WORDS = ['抓鬼', '封妖', '副本', '活动', '打图', '挖宝', '师门', '剧情', '炼妖', '任务']

const UNIT_BASIS = ['单价', '每一个', '每个', '单颗', '单个', '每本', '每块', '每颗', '一条', '一个', '一颗', '每个的']
const PACKAGE_BASIS = ['整单', '整包', '整笔', '打包', '总价', '一共', '总共', '合计']

const COST_WORDS = ['成本价', '成本', '进价', '收价', '本钱']
const FEE_WORDS = ['手续费', '费率', '税点', '税', '抽成', '抽点']

const NOISE_WORDS = ['大概', '左右', '差不多', '好像', '不确定', '忘了', '？', '?', '备注', '注：']

/**
 * 装饰性符号：OCR／手打经常带 【】＊（）｜ 这类壳子。
 * 逐个换成空格（长度不变），后面所有下标照旧能用来做高亮。
 */
const DECOR_RE = /[【】］「」『』（）()\[\]{}<>《》*×·•～~｜|。]/g

/** 数字里混字母：1OO、l2、I00 这类，人眼极易看成 100 */
const CONFUSE_RE = /\d[\d.]*[OoIl]+/

type Span = { start: number; end: number }

type KeywordHit = { index: number; word: string }

/** 关键词必须出现在"词边界"上，否则"收价"会被当成类型"收" */
function boundaryOk(text: string, index: number): boolean {
  if (index <= 0) return true
  const prev = text[index - 1]
  return prev === ' ' || prev === '\t' || ' \t,，、;；:：'.includes(prev)
}

type KeywordOpts = {
  /** 是否要求前面是空格/标点：类型词必须要，语气词不用 */
  boundary?: boolean
  /** 后面紧跟这些字就不算（"收价""收到"不是"收"这个动作） */
  notFollowedBy?: string
}

function findKeyword(
  text: string,
  words: string[],
  opts: KeywordOpts = {}
): KeywordHit | null {
  const requireBoundary = opts.boundary === true
  const blocked = opts.notFollowedBy ?? ''
  let best: KeywordHit | null = null
  for (const word of words) {
    let from = 0
    while (from <= text.length) {
      const i = text.indexOf(word, from)
      if (i < 0) break
      const next = text[i + word.length] ?? ''
      const okBoundary = !requireBoundary || boundaryOk(text, i)
      const okNext = !blocked || !blocked.includes(next)
      if (okBoundary && okNext) {
        if (!best || i < best.index || (i === best.index && word.length > best.word.length)) {
          best = { index: i, word }
        }
        break
      }
      from = i + 1
    }
  }
  return best
}

function overlaps(span: Span, spans: Span[]): boolean {
  return spans.some((s) => span.start < s.end && span.end > s.start)
}

/** 把已识别片段挖空（保留长度，保证下标不乱），剩下的就是品名 */
function cutSpans(text: string, spans: Span[]): { text: string; start: number; end: number } {
  const chars = [...text]
  for (const s of spans) {
    for (let i = Math.max(0, s.start); i < Math.min(chars.length, s.end); i++) chars[i] = ' '
  }
  const joined = chars.join('')
  const lead = joined.length - joined.trimStart().length
  const trimmed = joined.trim()
  return {
    text: trimmed.replace(/[\s　]+/g, ' ').replace(/^[，,、:：\-]+|[，,、:：\-]+$/g, ''),
    start: lead,
    end: lead + trimmed.length
  }
}

/**
 * 游戏里复制出来的喊话常带频道前缀和发言人：`【世界】老王：收 130珍珠 20个 28万`
 * 这里把这两段"打成空格"（等长替换），既能按干净文本解析，又不会让原文/高亮位置错位。
 */
function maskChatPrefix(text: string): string {
  // 只认"确定是频道名"的方括号前缀，避免把「【收】」这种类型词打掉
  const TAG =
    /^\s*[【\[［](?:世界|门派|队伍|帮派|当前|附近|私聊|系统|公告|好友|团队|战队|跨服|同城|地区|交易|摆摊|频道)[】\]］]\s*/
  // 发言人只认"开头 3~10 个字 + 冒号"，且不能是"角色：/数量："这类字段名
  const SPEAKER = /^\s*(?!(?:角色|人物|渠道|价格|数量|成本|费率|单价|总价|品名|时间)[：:])([\u4e00-\u9fa5A-Za-z0-9_-]{2,10})[：:]\s*/
  let s = text
  for (let i = 0; i < 3; i++) {
    const m = s.match(TAG) ?? s.match(SPEAKER)
    if (!m) break
    s = ' '.repeat(m[0].length) + s.slice(m[0].length)
  }
  return s
}

export function parseTrade(rawInput: string, attrsOverride: Partial<ItemAttrs> = {}): ParsedTrade {
  const raw = (rawInput ?? '').replace(/[\u3000]/g, ' ').trim()
  const norm = toHalfWidth(maskChatPrefix(raw)).replace(DECOR_RE, ' ')
  const consumed: Span[] = []
  const highlights: Highlight[] = []
  /** 数字里混了 O/l/1 这类字母，金额/数量一律要人工核对 */
  let digitLetterConfusion = false

  /* ---------- 1. 类型：收 / 卖 / 产出 ---------- */
  const sell = findKeyword(norm, SELL_WORDS, { boundary: true })
  const buy = findKeyword(norm, BUY_WORDS, { boundary: true, notFollowedBy: '价进到' })
  const produce = findKeyword(norm, PRODUCE_WORDS, { boundary: true })
  // "收价/收进" 之类会误撞"收"：只要出现明确的"卖/出售/甩"，就按卖处理
  const sideHit = sell ?? produce ?? buy
  const side: TradeSide | null = sell ? 'sell' : produce ? 'produce' : buy ? 'buy' : null
  if (sideHit) consumed.push({ start: sideHit.index, end: sideHit.index + sideHit.word.length })

  /* ---------- 2. 数量：必须带单位，绝不默认 1 ---------- */
  const qtyRe = new RegExp(String.raw`(\d+(?:\.\d+)?)\s*([${UNIT_CHARS.join('')}])`, 'g')
  let quantity: number | null = null
  let qtySpan: Span | null = null
  let m: RegExpExecArray | null
  while ((m = qtyRe.exec(norm))) {
    const span = { start: m.index, end: m.index + m[0].length }
    if (overlaps(span, consumed)) continue
    const value = Number(m[1])
    if (!Number.isFinite(value) || value <= 0) continue
    quantity = value
    qtySpan = span
    consumed.push(span)
    break
  }

  /* ---------- 3. 成本（卖出必填，缺失不兜底） ---------- */
  const costRe = new RegExp(
    String.raw`(${COST_WORDS.join('|')})\s*[:：=]?\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*(万|萬|[wW]|亿|億)?\s*(元)?`,
    'g'
  )
  let cost: number | null = null
  const cm = costRe.exec(norm)
  if (cm) {
    const value = parseMoney(cm[2] + (cm[3] ?? ''))
    if (value !== null) {
      cost = value
      consumed.push({ start: cm.index, end: cm.index + cm[0].length })
    }
  }

  /* ---------- 4. 费率：只有明确说了才填，绝不默认 1% ---------- */
  const feeRe = new RegExp(
    String.raw`(${FEE_WORDS.join('|')})\s*[:：=]?\s*(\d+(?:\.\d+)?)\s*(%|％|个点)`,
    'g'
  )
  let feeRate: number | null = null
  const fm = feeRe.exec(norm)
  if (fm) {
    const pct = Number(fm[2])
    if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
      feeRate = pct / 100
      consumed.push({ start: fm.index, end: fm.index + fm[0].length })
    }
  }

  /* ---------- 5. 渠道 / 角色（只有明确出现才填） ---------- */
  let channel: string | null = null
  let role: string | null = null
  let source: string | null = null
  if (side === 'produce') {
    const src = findKeyword(norm, PRODUCE_SOURCE_WORDS)
    if (src) {
      source = src.word
      consumed.push({ start: src.index, end: src.index + src.word.length })
    }
  }
  const chRe = /(渠道|平台)\s*[:：=]?\s*([^\s,，、;；:：]{1,10})/g
  const chm = chRe.exec(norm)
  if (chm) {
    channel = chm[2]
    consumed.push({ start: chm.index, end: chm.index + chm[0].length })
  }
  const roleRe = /(角色|人物)\s*[:：=]?\s*([^\s,，、;；:：]{1,10})/g
  const rm = roleRe.exec(norm)
  if (rm) {
    role = rm[2]
    consumed.push({ start: rm.index, end: rm.index + rm[0].length })
  }

  /* ---------- 6. 价格口径：单价 / 整单；都没说就是 unknown ---------- */
  const unitBasis = findKeyword(norm, UNIT_BASIS)
  const packageBasis = findKeyword(norm, PACKAGE_BASIS)
  let priceBasis: PriceBasis = 'unknown'
  let basisSpan: KeywordHit | null = null
  if (packageBasis && unitBasis) {
    // 两个都说了，以先出现的为准（后出现的钱按前一个口径算不合理）
    priceBasis = packageBasis.index <= unitBasis.index ? 'package' : 'unit'
    basisSpan = packageBasis.index <= unitBasis.index ? packageBasis : unitBasis
  } else if (packageBasis) {
    priceBasis = 'package'
    basisSpan = packageBasis
  } else if (unitBasis) {
    priceBasis = 'unit'
    basisSpan = unitBasis
  }
  if (basisSpan) {
    consumed.push({ start: basisSpan.index, end: basisSpan.index + basisSpan.word.length })
  }

  /* ---------- 7. 金额：排除数量/成本/费率后，取最大的那笔 ---------- */
  const moneyTokens = findMoneyTokens(norm)
    .filter((t) => !overlaps(t, consumed))
    // “3级红玛瑙 / 120品金香玉 / 5层内丹”里的数字是物品属性，不是金额。
    // 必须在金额阶段先保护，否则品名会被挖成“出 级红玛瑙”这种残缺串。
    .filter((t) => !/^\s*(?:级|品|层)/.test(norm.slice(t.end)))
  let amountToken: MoneyToken | null = null
  if (moneyTokens.length > 0) {
    // 有"万/亿"的优先（游戏里价格基本都带单位），同级别取大的
    const withUnit = moneyTokens.filter((t) => t.multiplier > 1)
    const pool = withUnit.length > 0 ? withUnit : moneyTokens
    amountToken = pool.reduce((a, b) => (b.value > a.value ? b : a), pool[0])
    consumed.push({ start: amountToken.start, end: amountToken.end })
  }
  const amount = amountToken ? amountToken.value : null

  /* ---------- 7.5 口头噪音词：挖掉，并在原文上标一下 ---------- */
  for (const noise of NOISE_WORDS) {
    const at = norm.indexOf(noise)
    if (at < 0) continue
    consumed.push({ start: at, end: at + noise.length })
    highlights.push({ kind: 'unrecognized', text: noise, start: at, end: at + noise.length })
  }

  /* ---------- 8. 品名：挖掉所有已识别片段后剩下的 ---------- */
  const nameSpan = cutSpans(norm, consumed)
  let itemName = nameSpan.text
  // 品名里夹着孤零零的纯数字（没带单位）→ 高亮，不猜它是数量
  const strayNum = /(?<=\s)(\d+(?:\.\d+)?)(?=\s|$)/.exec(itemName)
  if (strayNum) {
    const at = nameSpan.start + itemName.indexOf(strayNum[1])
    if (at >= 0) {
      highlights.push({
        kind: 'unrecognized',
        text: strayNum[1],
        start: at,
        end: at + strayNum[1].length
      })
    }
    itemName = itemName.replace(strayNum[1], ' ').replace(/\s+/g, ' ').trim()
  }

  const profile = profileItem(itemName, attrsOverride)
  const nameKnown = profile.known
  itemName = profile.displayName
  const itemBaseName = profile.baseName
  const itemCategory = profile.category
  const itemAttrs = profile.attrs
  const itemKey = profile.itemKey
  const itemMissing = profile.missing
  const required = requiredAttrKeys(profile.category, profile.baseName)
  const itemAttrsConfirmed =
    required.length === 0 ||
    required.every((k) => attrsOverride[k] !== undefined && attrsOverride[k] !== null)
  const candidates = matchItem(itemBaseName).candidates

  if (itemName && !nameKnown) {
    const at = Math.max(0, norm.indexOf(nameSpan.text))
    highlights.push({
      kind: 'unknown-name',
      text: nameSpan.text,
      start: at,
      end: at + nameSpan.text.length
    })
  }

  for (const noise of NOISE_WORDS) {
    const at = norm.indexOf(noise)
    if (at < 0) continue
    if (highlights.some((h) => h.kind === 'unrecognized' && h.start === at)) continue
    highlights.push({
      kind: 'unrecognized',
      text: noise,
      start: at,
      end: at + noise.length
    })
  }

  /* ---------- 7.6 数字里混字母：只提示、不猜 ---------- */
  const confuse = CONFUSE_RE.exec(norm)
  if (confuse) {
    highlights.push({
      kind: 'unrecognized',
      text: confuse[0],
      start: confuse.index,
      end: confuse.index + confuse[0].length
    })
    digitLetterConfusion = true
  }

  /* ---------- 9. 换算：口径定了才算总价/单价 ---------- */
  let unitPrice: number | null = null
  let totalPrice: number | null = null
  if (amount !== null && priceBasis === 'unit') {
    unitPrice = amount
    totalPrice = quantity !== null ? amount * quantity : null
  } else if (amount !== null && priceBasis === 'package') {
    totalPrice = amount
    unitPrice = quantity !== null && quantity !== 0 ? amount / quantity : null
  }

  /* ---------- 10. 缺什么 + 人话提示 ---------- */
  const missing: MissingField[] = []
  const warnings: string[] = []
  if (!side) {
    missing.push('side')
    warnings.push('没说这是"收"还是"卖"')
  }
  if (!itemName) {
    missing.push('name')
    warnings.push('没听出品名')
  }
  if (quantity === null) {
    missing.push('quantity')
    warnings.push('没听到数量（不会默认按 1 个算）')
  }
  if (side !== 'produce' && amount === null) {
    missing.push('amount')
    warnings.push('没听到金额')
  }
  if (digitLetterConfusion) {
    warnings.push('数字里混了字母（O / l / I 容易看成 0 / 1），这一笔的数一律人工核对')
  }
  if (side !== 'produce' && priceBasis === 'unknown') {
    missing.push('priceBasis')
    warnings.push('没说明这个数是单价还是整笔？（必须你二选一）')
  }
  if (side === 'sell') {
    if (cost === null) {
      missing.push('cost')
      warnings.push('卖出必须填成本总额（不填 0，也不拿均价猜）')
    }
    if (feeRate === null) {
      missing.push('feeRate')
      warnings.push('卖出必须填费率（不会默认 1%）')
    }
  }
  if (itemCategory !== 'simple' && itemMissing.length > 0) {
    missing.push('itemAttrs')
    warnings.push(...profile.warnings)
  } else if (itemCategory !== 'simple' && !itemAttrsConfirmed) {
    warnings.push('特殊物品必须用属性面板点选确认，不能只靠自由文本')
  }
  if (itemName && !nameKnown) {
    warnings.push('品名不在本地词典，要用原文入账得先勾"使用原文"')
  }

  const isProduce = side === 'produce'
  return {
    raw,
    side,
    itemName,
    itemBaseName,
    itemCategory,
    itemAttrs,
    itemKey,
    itemMissing,
    itemAttrsConfirmed,
    nameKnown,
    nameCandidates: candidates,
    quantity,
    amount: isProduce ? null : amount,
    priceBasis: isProduce ? 'package' : priceBasis,
    unitPrice: isProduce ? null : unitPrice,
    totalPrice: isProduce ? null : totalPrice,
    cost: side === 'sell' || side === 'produce' ? cost : null,
    feeRate: side === 'sell' ? feeRate : null,
    channel,
    source,
    role,
    missing,
    warnings,
    highlights,
    amountText: isProduce || amount === null ? '' : formatMoney(amount),
    costText: (side === 'sell' || side === 'produce') && cost !== null ? formatMoney(cost) : '',
    feeText: side === 'sell' && feeRate !== null ? `${(feeRate * 100).toFixed(2).replace(/\.00$/, '')}%` : '',
    unitText: isProduce || unitPrice === null ? '' : formatMoney(Math.round(unitPrice * 100) / 100),
    totalText: isProduce || totalPrice === null ? '' : formatMoney(totalPrice)
  }
}

/** 确认卡要用的"还能不能点确认"判断，UI 与测试共用同一套规则 */
export function canConfirm(
  p: ParsedTrade,
  extra: { useRawName?: boolean } = {}
): { ok: boolean; blockers: string[] } {
  const blockers: string[] = []
  if (!p.side) blockers.push('类型')
  if (!p.itemName) blockers.push('品名')
  if (p.itemName && !p.nameKnown && !extra.useRawName) blockers.push('品名待确认（需勾选使用原文）')
  if (p.quantity === null) blockers.push('数量')
  if (p.itemCategory !== 'simple' && p.itemMissing.length > 0) blockers.push('物品属性（等级/部位/品质/层数）')
  else if (p.itemCategory !== 'simple' && !p.itemAttrsConfirmed) blockers.push('物品属性（需点选确认）')
  if (p.side !== 'produce') {
    if (p.amount === null) blockers.push('金额')
    if (p.priceBasis === 'unknown') blockers.push('金额口径（按单价 / 按整笔）')
  }
  if (p.side === 'sell') {
    if (p.cost === null) blockers.push('成本总额')
    if (p.feeRate === null) blockers.push('费率')
  }
  return { ok: blockers.length === 0, blockers }
}
