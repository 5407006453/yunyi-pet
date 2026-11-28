/**
 * 物品属性模型：把"物品名"升级成"可唯一定位的变体"。
 *
 * 背景（验收方补充的游戏机制）：
 * - 背包截图只显示物品名，仓库截图才带完整属性
 * - 宝石 / 书铁 / 三药 / 内丹 同名不同属性，价格完全不同
 * - 只记"红玛瑙"不记等级，盈亏统计一定失真
 *
 * 因此：
 * - 环装 / 普通装备：名字自含信息，category = simple
 * - 特殊物品：必须有子属性，缺一个就不许入账（canConfirm 拦截）
 * - itemKey = 类别 + 规范名 + 全部属性，统计按变体聚合
 *
 * 纯本地常量与纯函数：不联网、不查库、不碰 UI。
 */

import { matchItem, normalizeItemName } from './itemDictionary'

export type ItemCategory = 'simple' | 'gem' | 'book' | 'medicine' | 'neidan'

/** 子属性统一用同一组键，避免每种物品一套字段 */
export type ItemAttrs = {
  /** 宝石等级 / 书铁等级 */
  level: number | null
  /** 书铁部位（指南书必填；百炼精铁没有部位） */
  part: string | null
  /** 三药品质 */
  quality: number | null
  /** 内丹层数 */
  layer: number | null
  /** 内丹类型：高级 / 低级 */
  neidanType: '高级' | '低级' | null
}

export type AttrKey = keyof ItemAttrs

export type ItemProfile = {
  category: ItemCategory
  /** 去掉等级/部位/品质/层数后的规范名 */
  baseName: string
  attrs: ItemAttrs
  /** 可直接落库/展示的完整名，如 3级红玛瑙 / 60级制造指南书·头盔 */
  displayName: string
  /** 统计聚合主键：同 key 才是同一件东西 */
  itemKey: string
  /** 空数组 = 属性齐全 */
  missing: AttrKey[]
  /** 每条缺失的人话提示 */
  warnings: string[]
  /** 已知品名（词典命中 / 特殊类别 / 环装模式） */
  known: boolean
}

export const EMPTY_ATTRS: ItemAttrs = {
  level: null,
  part: null,
  quality: null,
  layer: null,
  neidanType: null
}

/* ---------------- 类别字典（只收确定属于该类的名字） ---------------- */

const GEM_NAMES = [
  '红玛瑙',
  '太阳石',
  '月亮石',
  '光芒石',
  '黑宝石',
  '翡翠石',
  '舍利子',
  '神秘石',
  '星辉石',
  '红宝石',
  '蓝宝石',
  '黄宝石',
  '绿宝石'
]

const MEDICINE_NAMES = [
  '金香玉',
  '九转金丹',
  '九转还魂丹',
  '五龙丹',
  '定神香',
  '蛇蝎美人',
  '千年保心丹',
  '十香返生丸',
  '佛光舍利子',
  '小还丹',
  '大还丹',
  '风水混元丹',
  '红雪散',
  '十全大补丸'
]

/** 内丹：高级 / 低级，名字本身就是类型，仍需层数 */
const NEIDAN_NAMES = [
  '舍身击',
  '碎甲刃',
  '生死决',
  '催心浪',
  '玄武躯',
  '龙胄铠',
  '玉砥柱',
  '凛冽气',
  '隐匿击',
  '腾挪劲',
  '深思',
  '慧心',
  '无畏',
  '愤恨',
  '擅咒',
  '圣洁',
  '灵光',
  '辩药',
  '金甲',
  '阴阳护',
  '岿然',
  '忘川',
  '后发',
  '浪涌',
  '坚甲',
  '刺甲',
  '嗜血',
  '余力',
  '护盾',
  '破竹',
  '化劲',
  '借力',
  '顺势',
  '反震',
  '追击',
  '迅敏',
  '狂怒',
  '阴伤',
  '撞击',
  '连环',
  '静岳',
  '矫健'
]

const BOOK_MARKERS = ['制造指南书', '百炼精铁', '灵饰指南书']

const PARTS = [
  '头盔',
  '男头',
  '女头',
  '衣服',
  '男衣',
  '女衣',
  '鞋子',
  '腰带',
  '项链',
  '武器',
  '戒指',
  '耳饰',
  '手镯',
  '配饰',
  '佩饰'
]

/* ---------------- 基础清洗 ---------------- */

function clean(input: string): string {
  return (input ?? '')
    .replace(/[\u3000]/g, ' ')
    .replace(/[（）()【】「」『』《》"'’“”、，,。！!？?：:；;]/g, ' ')
    .replace(/[·•・]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function loose(input: string): string {
  return clean(input).replace(/\s+/g, '')
}

function parsePositiveInt(text: string): number | null {
  const n = Number(text)
  return Number.isInteger(n) && n > 0 ? n : null
}

/** 等级/品质/层数允许阿拉伯数字或常见中文数字，如 3级 / 三级 / 一百二十级 */
const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
}
const CN_UNITS: Record<string, number> = { 十: 10, 百: 100 }

function parseAttrNumber(text: string): number | null {
  const s = (text ?? '').trim()
  if (!s) return null
  if (/^\d+$/.test(s)) return parsePositiveInt(s)

  let total = 0
  let current = 0
  for (const ch of s) {
    if (ch in CN_DIGITS) {
      current = CN_DIGITS[ch]
      continue
    }
    const unit = CN_UNITS[ch]
    if (!unit) return null
    total += (current || 1) * unit
    current = 0
  }
  const n = total + current
  return Number.isInteger(n) && n > 0 ? n : null
}

/** 属性数字片段：阿拉伯或中文，统一用同一套正则，避免“三级”被漏掉 */
const ATTR_NUM = '(?:\\d{1,3}|[零〇一二两三四五六七八九十百]+)'

/** 去掉名字里的属性片段，得到"红玛瑙 / 制造指南书 / 金香玉" */
function stripAttributes(input: string, category: ItemCategory): string {
  let s = clean(input)

  if (category === 'gem') {
    // 宝石按“段”叫，但历史文本和 OCR 都可能写成“级”，两种都剥掉
    s = s.replace(new RegExp(`(${ATTR_NUM})\\s*(?:级|段)`, 'g'), ' ')
  }
  if (category === 'book') {
    s = s.replace(new RegExp(`(${ATTR_NUM})\\s*级`, 'g'), ' ')
  }
  if (category === 'medicine') {
    s = s.replace(new RegExp(`(${ATTR_NUM})\\s*品`, 'g'), ' ')
  }
  if (category === 'neidan') {
    s = s
      .replace(new RegExp(`(${ATTR_NUM})\\s*层`, 'g'), ' ')
      .replace(/高级|低级/g, ' ')
  }
  if (category === 'book') {
    for (const part of PARTS) s = s.replace(new RegExp(part, 'g'), ' ')
  }
  return s.replace(/\s+/g, ' ').trim()
}

/* ---------------- 类别识别 ---------------- */

/** 只看名字判类别；不依赖词典（词典里没有的新品名也能归类） */
export function detectItemCategory(input: string): ItemCategory {
  const raw = clean(input)
  const tight = loose(raw)
  if (!tight) return 'simple'

  if (BOOK_MARKERS.some((m) => tight.includes(m))) return 'book'
  if (tight.includes('内丹')) return 'neidan'
  if (GEM_NAMES.some((n) => tight.includes(n))) return 'gem'
  if (MEDICINE_NAMES.some((n) => tight.includes(n))) return 'medicine'
  if (NEIDAN_NAMES.some((n) => tight.includes(n))) return 'neidan'
  return 'simple'
}

/**
 * 从一整行 OCR 文本里找“自带属性类别”的规范基础名。
 * OCR 常把提示语和物品名连在一行，如 `恭喜你获得红玛瑙`；
 * 这里只返回确定命中的基础名，不去猜相似名字。
 */
export function findSpecialItemBase(input: string): string | null {
  const tight = loose(input)
  if (!tight) return null

  for (const marker of BOOK_MARKERS) {
    if (tight.includes(marker)) return marker
  }
  for (const name of GEM_NAMES) {
    if (tight.includes(name)) return name
  }
  for (const name of MEDICINE_NAMES) {
    if (tight.includes(name)) return name
  }
  for (const name of NEIDAN_NAMES) {
    if (tight.includes(name)) return name
  }
  return null
}

/* ---------------- 属性抽取 ---------------- */

type Detection = {
  category: ItemCategory
  baseName: string
  attrs: ItemAttrs
  invalid: string[]
}

export function detectItem(input: string): Detection {
  const category = detectItemCategory(input)
  const raw = clean(input)
  const attrs: ItemAttrs = { ...EMPTY_ATTRS }
  const invalid: string[] = []

  if (category === 'gem' || category === 'book') {
    const m = new RegExp(
      category === 'gem' ? `(${ATTR_NUM})\\s*(?:级|段)` : `(${ATTR_NUM})\\s*级`
    ).exec(raw)
    if (m) {
      const n = parseAttrNumber(m[1])
      const max = category === 'gem' ? 17 : 160
      if (n !== null && n >= 1 && n <= max) attrs.level = n
      else invalid.push(`等级 ${m[1]} 超出范围（${category === 'gem' ? '1-17段' : '10-160级'}）`)
    }
  }

  if (category === 'medicine') {
    const m = new RegExp(`(${ATTR_NUM})\\s*品`).exec(raw)
    if (m) {
      const n = parseAttrNumber(m[1])
      if (n !== null && n >= 1 && n <= 200) attrs.quality = n
      else invalid.push(`品质 ${m[1]} 超出范围（1-200 品）`)
    }
  }

  if (category === 'neidan') {
    const m = new RegExp(`(${ATTR_NUM})\\s*层`).exec(raw)
    if (m) {
      const n = parseAttrNumber(m[1])
      if (n !== null && n >= 1 && n <= 5) attrs.layer = n
      else invalid.push(`层数 ${m[1]} 超出范围（1-5 层）`)
    }
    if (/高级/.test(raw)) attrs.neidanType = '高级'
    else if (/低级/.test(raw)) attrs.neidanType = '低级'
  }

  if (category === 'book') {
    for (const part of PARTS) {
      if (raw.includes(part)) {
        attrs.part = part
        break
      }
    }
  }

  const baseName = stripAttributes(raw, category) || clean(input)
  return { category, baseName, attrs, invalid }
}

/* ---------------- 规则：每种特殊物品缺什么 ---------------- */

function partRequired(category: ItemCategory, baseName: string): boolean {
  // 百炼精铁在游戏里没有"部位"概念，只按等级；指南书才分部位
  return category === 'book' && /指南书/.test(baseName)
}

export function requiredAttrKeys(category: ItemCategory, baseName: string): AttrKey[] {
  if (category === 'gem') return ['level']
  if (category === 'book') return partRequired(category, baseName) ? ['level', 'part'] : ['level']
  if (category === 'medicine') return ['quality']
  if (category === 'neidan') return ['layer', 'neidanType']
  return []
}

function missingWarnings(profile: Pick<ItemProfile, 'category' | 'baseName' | 'missing'>): string[] {
  const out: string[] = []
  const name = profile.baseName || '这件物品'
  const has = (k: AttrKey): boolean => profile.missing.includes(k)
  if (has('level')) {
    out.push(
      profile.category === 'gem'
        ? `识别到${name}，请补充宝石段数（1-17段）`
        : `识别到${name}，请补充等级（如 60级）`
    )
  }
  if (has('part')) out.push(`请补充${name}的部位（头盔/衣服/鞋子/腰带/项链/武器）`)
  if (has('quality')) out.push(`识别到${name}，请补充品质（如 120品）`)
  if (has('layer')) out.push(`识别到${name}，请补充层数（1-5层）`)
  if (has('neidanType')) out.push(`请补充${name}的类型（高级/低级）`)
  return out
}

/* ---------------- 展示名 / 聚合键 ---------------- */

function buildDisplayName(baseName: string, category: ItemCategory, attrs: ItemAttrs): string {
  if (category === 'gem') return attrs.level ? `${attrs.level}级${baseName}` : baseName
  if (category === 'book') {
    const level = attrs.level ? `${attrs.level}级` : ''
    const part = attrs.part ? `·${attrs.part}` : ''
    return `${level}${baseName}${part}`
  }
  if (category === 'medicine') return attrs.quality ? `${attrs.quality}品${baseName}` : baseName
  if (category === 'neidan') {
    const layer = attrs.layer ? `${attrs.layer}层` : ''
    const type = attrs.neidanType ?? ''
    return `${layer}${type}${baseName}`
  }
  return baseName
}

function buildItemKey(baseName: string, category: ItemCategory, attrs: ItemAttrs): string {
  const n = normalizeItemName(baseName)
  if (category === 'simple') return `simple|${n}`
  return [
    category,
    n,
    `L${attrs.level ?? ''}`,
    `P${attrs.part ?? ''}`,
    `Q${attrs.quality ?? ''}`,
    `N${attrs.layer ?? ''}`,
    `T${attrs.neidanType ?? ''}`
  ].join('|')
}

/* ---------------- 对外主入口 ---------------- */

/**
 * 识别 + 合并点选属性 + 重新计算缺项。
 * override 里非空的字段优先（玩家在快捷面板点选的结果覆盖文本识别）。
 */
export function profileItem(input: string, override: Partial<ItemAttrs> = {}): ItemProfile {
  const detected = detectItem(input)
  const attrs: ItemAttrs = { ...detected.attrs }
  for (const key of Object.keys(EMPTY_ATTRS) as AttrKey[]) {
    const v = override[key]
    if (v === undefined || v === null) continue
    if (key === 'neidanType') {
      if (v === '高级' || v === '低级') attrs.neidanType = v
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      if (key === 'level') attrs.level = v
      else if (key === 'quality') attrs.quality = v
      else if (key === 'layer') attrs.layer = v
    } else if (key === 'part' && typeof v === 'string' && v.trim()) {
      attrs.part = v.trim().slice(0, 20)
    }
  }

  const category = detected.category
  const baseName = detected.baseName
  const required = requiredAttrKeys(category, baseName)
  const missing = required.filter((k) => attrs[k] === null || attrs[k] === undefined)

  const canonical = matchItem(baseName).canonical
  const known = Boolean(canonical) || category !== 'simple'
  const displayBase = canonical ?? baseName
  const displayName = buildDisplayName(displayBase, category, attrs)
  const itemKey = buildItemKey(displayBase, category, attrs)

  const warnings = missingWarnings({ category, baseName: displayBase, missing })
  warnings.push(...detected.invalid)

  return {
    category,
    baseName: displayBase,
    attrs,
    displayName,
    itemKey,
    missing,
    warnings,
    known
  }
}

/**
 * buildItemKey 的反向解析：把库存里的 item_key 还原成「类别 + 规范名 + 属性」。
 *
 * 为什么需要它：卖出时品名改成「从库存里选」以后，确认卡拿到的是库存行的
 * item_key，而主进程写库时一律用 profileItem(itemName, attrs) 重算 item_key
 * （ipc.ts 不信任客户端传的键）。所以要让它重算出来跟库存行完全一致，
 * 就必须把键拆回 baseName + attrs 再喂回去，不能直接把 displayName 塞进输入框
 * 让它重新猜——“这是红玛瑙”这种词典没收录的名字，猜一次就变不回原键了。
 *
 * 解析不出来返回 null（调用方退回手填，不硬猜）。
 */
export function parseItemKey(key: string): ItemProfile | null {
  if (typeof key !== 'string') return null
  const parts = key.split('|')
  if (parts.length < 2) return null
  const category = parts[0] as ItemCategory
  if (category !== 'simple' && category !== 'gem' && category !== 'book' && category !== 'medicine' && category !== 'neidan') {
    return null
  }
  const baseName = parts[1]
  if (!baseName) return null
  if (category === 'simple') return profileItem(baseName, {})

  const attrs: ItemAttrs = { ...EMPTY_ATTRS }
  for (const seg of parts.slice(2)) {
    const tag = seg.slice(0, 1)
    const raw = seg.slice(1)
    if (tag === 'L' && raw) {
      const n = Number(raw)
      if (Number.isFinite(n)) attrs.level = n
    } else if (tag === 'Q' && raw) {
      const n = Number(raw)
      if (Number.isFinite(n)) attrs.quality = n
    } else if (tag === 'N' && raw) {
      const n = Number(raw)
      if (Number.isFinite(n)) attrs.layer = n
    } else if (tag === 'P' && raw) {
      attrs.part = raw
    } else if (tag === 'T' && (raw === '高级' || raw === '低级')) {
      attrs.neidanType = raw
    }
  }
  return profileItem(baseName, attrs)
}

/** 拼一个"3级红玛瑙 / 120品金香玉"的短标签，给确认卡/统计用 */
export function describeItem(name: string, attrs: Partial<ItemAttrs> = {}): string {
  return profileItem(name, attrs).displayName
}

/** 只用于测试/脚本：属性对象的稳定序列化 */
export function attrsKey(attrs: ItemAttrs): string {
  return `L${attrs.level ?? ''}|P${attrs.part ?? ''}|Q${attrs.quality ?? ''}|N${attrs.layer ?? ''}|T${attrs.neidanType ?? ''}`
}
