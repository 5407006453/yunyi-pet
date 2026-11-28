/** 提醒时间规则：不依赖 Electron，便于单测和复用 */
export type ReminderRepeat = 'daily' | 'hourly'

export type ReminderTimeRule = {
  hhmm: string
  days: number[]
  enabled: boolean
  repeat: ReminderRepeat
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/**
 * 判断一条提醒在当前时刻是否到期。
 * - daily：小时:分钟完全匹配，且星期匹配（days 为空=每天）
 * - hourly：只匹配分钟，每小时循环，忽略 days
 */
export function isReminderDue(rule: ReminderTimeRule, now: Date): boolean {
  if (!rule.enabled || !HHMM_RE.test(rule.hhmm)) return false
  const minute = Number(rule.hhmm.slice(3, 5))
  if (rule.repeat === 'hourly') return now.getMinutes() === minute
  if (rule.hhmm !== `${pad(now.getHours())}:${pad(now.getMinutes())}`) return false
  if (rule.days.length > 0 && !rule.days.includes(now.getDay())) return false
  return true
}
