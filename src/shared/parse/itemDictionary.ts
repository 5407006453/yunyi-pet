/**
 * 品名词典：只做精确匹配与别名，模糊候选只"展示"，绝不静默替换。
 * 词典是本地常量，不联网、不查库。
 */

export type ItemEntry = {
  /** 规范名（确认卡上以它为准） */
  name: string
  /** 站长常用别称 */
  aliases?: string[]
}

export const ITEMS: ItemEntry[] = [
  { name: '金刚石', aliases: ['金刚', '石头'] },
  { name: '130珍珠', aliases: ['130珍珠', '珍珠130'] },
  { name: '珍珠', aliases: [] },
  { name: '高级金柳露', aliases: ['金柳露', '高金柳', '高金柳露'] },
  { name: '魔兽要诀', aliases: ['兽诀', '要诀'] },
  { name: '高级兽诀', aliases: ['高兽诀', '高级要诀'] },
  { name: '强化石', aliases: ['强化石'] },
  { name: '星辉石', aliases: ['星辉'] },
  { name: '原谅石', aliases: ['原谅'] },
  { name: '灵饰', aliases: ['灵饰'] },
  { name: '无级别剑', aliases: ['无级别', '无级别武器'] },
  { name: '神兜兜', aliases: ['神兜' ] },
  { name: '五宝', aliases: ['五宝'] },
  { name: '环装', aliases: ['环装'] },
  { name: '宝石', aliases: ['宝石'] },
  { name: '66级灵石', aliases: ['66灵石', '66级灵力66灵石'] },
  { name: '金刚石碎片', aliases: ['碎片'] },
  { name: '兽皮', aliases: [] },
  { name: '玄铁', aliases: [] }
]

/** 归一：去空格、去全角、去常见标点，小写 */
export function normalizeItemName(input: string): string {
  return input
    .replace(/[\s　]/g, '')
    .replace(/[（）()【】「」《》"'’“”、，,。.！!？?：:；;]/g, '')
    .toLowerCase()
}

/** 环装/普通装备：等级 + 性别 + 部位，名字本身就是完整身份（无需子属性） */
const RING_GEAR_RE =
  /^\d{2,3}级(?:男|女)?(?:头盔|头|衣服|衣|服|鞋子|鞋|靴|腰带|项链|链|武器|剑|刀|枪|斧|锤|鞭|爪|刺|弓|弩|扇|伞|珠|圈|钺|钩|镰|令|印|甲|铠|裤|裙|腕|佩)$/

export function isRingGear(input: string): boolean {
  return RING_GEAR_RE.test(normalizeItemName(input))
}

/**
 * 从一整行 OCR 文本里找本地词典中的规范名（只做包含匹配，不做模糊替换）。
 * 例：`130珍珠 3个` → `130珍珠`；`恭喜你获得金刚石` → `金刚石`。
 * 找不到返回 null，界面必须让玩家自己修正原文，绝不硬猜。
 */
export function findDictionaryItemName(input: string): string | null {
  const tight = normalizeItemName(input)
  if (!tight) return null
  if (isRingGear(input)) return input.trim()

  let best: { name: string; len: number } | null = null
  for (const entry of ITEMS) {
    const names = [entry.name, ...(entry.aliases ?? [])]
    for (const name of names) {
      const n = normalizeItemName(name)
      if (!n || !tight.includes(n)) continue
      if (!best || n.length > best.len) best = { name: entry.name, len: n.length }
    }
  }
  return best?.name ?? null
}

/**
 * 精确匹配（含别名）。返回规范名或 null。
 * 注意：绝不把"最像的那个"当结果。
 */
export function matchItem(input: string): { canonical: string | null; candidates: string[] } {
  const key = normalizeItemName(input)
  if (!key) return { canonical: null, candidates: [] }

  // 环装命名有固定模式，属于"名字自含信息"，直接认，不逼玩家勾使用原文
  if (isRingGear(input)) return { canonical: input.trim(), candidates: [] }

  for (const entry of ITEMS) {
    if (normalizeItemName(entry.name) === key) {
      return { canonical: entry.name, candidates: [] }
    }
    for (const alias of entry.aliases ?? []) {
      if (normalizeItemName(alias) === key) {
        return { canonical: entry.name, candidates: [] }
      }
    }
  }

  // 模糊候选：只展示，不替换
  const candidates = ITEMS.filter((entry) => {
    const n = normalizeItemName(entry.name)
    if (!n || !key) return false
    if (n.includes(key) || key.includes(n)) return true
    const shared = [...key].filter((ch) => n.includes(ch)).length
    return shared >= 2
  })
    .slice(0, 3)
    .map((e) => e.name)

  return { canonical: null, candidates }
}
