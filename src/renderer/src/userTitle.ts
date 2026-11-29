/**
 * 用户称呼：只保存一个当前称呼，列表用于快捷切换。
 *
 * 称呼只进入「小驿说的话」的开头，不参与关键词、地点或账本命名，
 * 因此这里只做展示层清洗，不做业务编码。
 */

export const USER_TITLE_PRESETS = ['少侠', '主人'] as const
export const USER_TITLE_MAX_LEN = 8

/** 去掉首尾空白、换行和控制字符；最多 8 个字，避免一条气泡被称呼撑爆。 */
export function normalizeUserTitle(value: unknown): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .slice(0, USER_TITLE_MAX_LEN)
}

/** 解析自定义称呼列表，去重、过滤空值，预设永远排在最前。 */
export function parseUserTitles(raw: unknown): string[] {
  let list: unknown[] = []
  if (Array.isArray(raw)) list = raw
  else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) list = parsed
    } catch {
      // 旧数据/坏数据不阻塞设置页，落后到预设即可
    }
  }

  const result: string[] = [...USER_TITLE_PRESETS]
  for (const item of list) {
    const title = normalizeUserTitle(item)
    if (title && !result.includes(title)) result.push(title)
  }
  return result.slice(0, USER_TITLE_PRESETS.length + 8)
}

/** 给一句小驿台词加称呼；空称呼、已经以称呼开头时不重复加。 */
export function withUserTitle(text: string, title: unknown): string {
  const body = String(text ?? '').trim()
  const prefix = normalizeUserTitle(title)
  if (!body || !prefix) return body
  if (body.startsWith(`${prefix}，`) || body.startsWith(`${prefix}：`)) return body
  return `${prefix}，${body}`
}
