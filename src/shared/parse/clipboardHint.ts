/**
 * 剪贴板 → 交易喊话 的识别规则（P2）
 *
 * 原则：宁可漏带，绝不乱带。
 * 玩家剪贴板里可能是网址、QQ 号、长段落、聊天记录摘要；
 * 只有"像一句交易话"的短文本才允许自动填进速记框，否则会把她当成剪贴板历史。
 */

/** 收 / 卖 的动作词（含常见错别字与繁体，喊话里很常见） */
const SIDE_WORDS = /(收|出|卖|购|买|出售|收购|牧)/

/** 价格量词：万 / 亿 / W / w 必须挨着数字，避免"万"单独出现在别处 */
const PRICE_WORD = /\d+(?:\.\d+)?\s*(?:万|亿|w|W)|\d{4,}/

/** 一眼就知道不是交易文本的东西 */
const NOISE = [
  /^(https?:\/\/|www\.)/i,
  /@[\w.-]+\.(com|cn|net|org)/i,
  /^[A-Za-z0-9+/=]{40,}$/, // base64 / 一段哈希
  /[\r\n].*[\r\n].*[\r\n]/ // 三行以上，基本是段落
]

export interface ClipboardHint {
  ok: boolean
  reason: string
}

/**
 * 把剪贴板原文压成"一句话"：
 * - 全角空格 / 制表 / 连续空格 → 单空格
 * - 换行压成空格（游戏聊天复制常带硬换行）
 * - 去掉首尾空白与不可见字符
 */
export function normalizeClipboardText(raw: string): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\u3000/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[\t ]+/g, ' ')
    .replace(/\n+/g, ' ')
    .trim()
    .slice(0, 400)
}

/** 这条剪贴板内容值不值得自动带入 + 解析 */
export function checkClipboardText(raw: string): ClipboardHint {
  const text = normalizeClipboardText(raw)
  if (!text) return { ok: false, reason: '剪贴板是空的' }
  if (text.length < 5) return { ok: false, reason: '太短，不像交易喊话' }
  if (text.length > 160) return { ok: false, reason: '太长了，不像一句话' }
  for (const rule of NOISE) {
    if (rule.test(text)) return { ok: false, reason: '像链接/邮箱/长文本，不带入' }
  }
  if (!SIDE_WORDS.test(text)) return { ok: false, reason: '没有收/卖动作词' }
  if (!PRICE_WORD.test(text)) return { ok: false, reason: '没有价格数字' }
  return { ok: true, reason: '看起来是一句交易喊话' }
}

export function looksLikeTrade(raw: string): boolean {
  return checkClipboardText(raw).ok
}
