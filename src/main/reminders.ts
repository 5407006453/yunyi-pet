import { getSetting, setSetting } from './store/wasmSqlite'
import { isReminderDue, type ReminderRepeat, type ReminderTimeRule } from './reminderSchedule'

export type { ReminderRepeat } from './reminderSchedule'

/** 一条提醒：hhmm 用 24 小时制，days 是星期几（0=周日 … 6=周六），空数组 = 每天 */
export type Reminder = ReminderTimeRule & {
  id: string
  name: string
  /** 触发时用哪段语音，留空就用通用提醒音 */
  voice?: string
}

const KEY = 'reminders'
const FIRED_KEY = 'reminders_fired'
const TAB_KEY = 'reminders_tab'
const HYDRATION_MIGRATION_KEY = 'reminders_hydration_migrated_v1'

/**
 * 原先是主进程每整点硬编码的喝水提醒；现在作为普通“每小时”提醒交给用户。
 * 默认保持开启，老用户升级后行为不变，但可以在提醒页改文案、关掉或删除。
 */
export function defaultHydrationReminder(): Reminder {
  return {
    id: 'builtin-hydrate',
    name: '喝口水歇一下',
    hhmm: '00:00',
    days: [],
    enabled: true,
    repeat: 'hourly',
    voice: 'hourly'
  }
}

/** 内置示例：时间只是占位，让站长在面板里改成自己服里的真实时间 */
export function defaultReminders(): Reminder[] {
  return [
    defaultHydrationReminder(),
    { id: 'builtin-daily', name: '每日日常（示例，可改时间）', hhmm: '09:00', days: [], enabled: true, repeat: 'daily' },
    { id: 'builtin-bang', name: '帮战（示例，可改时间）', hhmm: '20:00', days: [3, 6], enabled: true, repeat: 'daily' },
    { id: 'builtin-feifei', name: '肥肥帮战（示例，可改时间）', hhmm: '21:00', days: [], enabled: false, repeat: 'daily' },
    { id: 'builtin-guild-material', name: '帮派资材（每小时刷新，示例）', hhmm: '00:00', days: [], enabled: false, repeat: 'hourly' }
  ]
}

function normalize(list: unknown): Reminder[] {
  if (!Array.isArray(list)) return defaultReminders()
  const out: Reminder[] = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Partial<Reminder>
    // 注意：名字/时间允许暂时为空。
    // 站长用退格把示例文字删掉时，如果这里直接过滤掉整条，界面上那条提醒就"消失"了，
    // 看起来就像"退格键把表单删了"。所以只做长度截断，合法性留到触发时再判断。
    const name = String(r.name ?? '').slice(0, 24)
    const hhmm = String(r.hhmm ?? '').trim().slice(0, 5)
    const days = Array.isArray(r.days)
      ? r.days.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      : []
    const repeat: ReminderRepeat = r.repeat === 'hourly' ? 'hourly' : 'daily'
    out.push({
      id: String(r.id ?? `r-${Date.now()}-${out.length}`).slice(0, 40),
      name,
      hhmm,
      days: repeat === 'hourly' ? [] : [...new Set(days)],
      enabled: r.enabled !== false,
      repeat,
      voice: r.voice ? String(r.voice).slice(0, 24) : undefined
    })
  }
  return out
}

/**
 * 老库只迁移一次：把以前不可见的整点喝水自动提醒补成一条可编辑的每小时提醒。
 * 用户之后删掉它也不会再被补回来。
 */
function migrateHydration(list: Reminder[]): Reminder[] {
  if (getSetting(HYDRATION_MIGRATION_KEY) === '1') return list
  const next = list.some((item) => item.id === defaultHydrationReminder().id)
    ? list
    : [defaultHydrationReminder(), ...list]
  setSetting(KEY, JSON.stringify(next))
  setSetting(HYDRATION_MIGRATION_KEY, '1')
  return next
}

export function loadReminders(): Reminder[] {
  const raw = getSetting(KEY)
  if (!raw) {
    const seed = defaultReminders()
    setSetting(KEY, JSON.stringify(seed))
    setSetting(HYDRATION_MIGRATION_KEY, '1')
    return seed
  }
  try {
    return migrateHydration(normalize(JSON.parse(raw)))
  } catch {
    const seed = defaultReminders()
    setSetting(KEY, JSON.stringify(seed))
    setSetting(HYDRATION_MIGRATION_KEY, '1')
    return seed
  }
}

export function saveReminders(list: unknown): Reminder[] {
  const clean = normalize(list)
  setSetting(KEY, JSON.stringify(clean))
  return clean
}

export function getTabReminder(): string {
  return getSetting(TAB_KEY) ?? ''
}

export function setTabReminder(name: string): void {
  setSetting(TAB_KEY, name.slice(0, 24))
}

type FiredMap = Record<string, string> // id → 'YYYY-MM-DD HH:MM'

function loadFired(): FiredMap {
  try {
    const raw = getSetting(FIRED_KEY)
    return raw ? (JSON.parse(raw) as FiredMap) : {}
  } catch {
    return {}
  }
}

function saveFired(map: FiredMap): void {
  // 只留当天的记录，别让这张表无限长
  const today = new Date().toLocaleDateString('sv-SE')
  const pruned: FiredMap = {}
  for (const [id, stamp] of Object.entries(map)) {
    if (stamp.startsWith(today)) pruned[id] = stamp
  }
  setSetting(FIRED_KEY, JSON.stringify(pruned))
}

export type FirePayload =
  | {
      kind: 'reminder'
      id: string
      name: string
      voice?: string
      repeat: ReminderRepeat
      hour: number
      at: string
    }
  | { kind: 'tab'; name: string; at: string }

let timer: ReturnType<typeof setInterval> | null = null

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** 每 20 秒对一次表：整点报时 + 到点提醒（含每小时循环提醒） */
export function startReminderScheduler(emit: (payload: FirePayload) => void): void {
  if (timer) clearInterval(timer)

  const tick = (): void => {
    const now = new Date()
    const day = now.toLocaleDateString('sv-SE')
    const hhmm = `${pad(now.getHours())}:${pad(now.getMinutes())}`
    const due = loadReminders().filter((r) => isReminderDue(r, now))

    // 整点喝水已经变成一条普通的“每小时”提醒，不再由主进程硬编码叠加。
    // 用户可以在提醒页把它改名、改分钟、关闭或删除。
    const fired = loadFired()
    let changed = false

    for (const r of due) {
      const stampKey = `${day} ${hhmm}`
      if (fired[r.id] === stampKey) continue
      fired[r.id] = stampKey
      changed = true
      emit({
        kind: 'reminder',
        id: r.id,
        name: r.name || '提醒',
        voice: r.voice,
        repeat: r.repeat,
        hour: now.getHours(),
        at: hhmm
      })
    }

    if (changed) saveFired(fired)
  }

  tick()
  timer = setInterval(tick, 20_000)
}

export function stopReminderScheduler(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}
