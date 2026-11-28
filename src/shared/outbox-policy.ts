/**
 * Outbox 策略（纯函数，不依赖 electron / 不碰数据库）
 *
 * 为什么单独一个文件：主进程调度器要用它，离线单测也要用它。
 * 只要它保持"纯函数 + 无 IO"，就能被 tsc 单独编译成 .mjs 直接跑断言，
 * 不用为了测一个退避算法去启动 Electron。
 *
 * 产品裁决（2026-11-25）：
 * - attempts 不设硬上限：账本不能因为网络差就放弃发送
 * - attempts ≥ 10 时 UI 必须给"网络异常"告警，不能让用户蒙在鼓里
 * - 只有语义性错误（payload 不合法 / 服值不匹配）才进 dead，其余一律留在箱子里等重试
 */

/** outbox 幂等盐：必须永远不变。见 R3（防止未来改动让幂等静默失效） */
export const OUTBOX_SALT = 'yunyi-outbox-v1'

/** 调度器节拍（毫秒）。2 秒扫一次，够快又不打扰 */
export const OUTBOX_TICK_MS = 2000
/** 单轮最多取多少条，避免一次事务过大 */
export const OUTBOX_BATCH_LIMIT = 10
/** 连续失败多少次后 UI 亮"网络异常"告警 */
export const OUTBOX_ALERT_ATTEMPTS = 10
/** 退避封顶 10 分钟 */
export const OUTBOX_MAX_BACKOFF_MS = 10 * 60 * 1000
/** 退避基数 1 秒 */
export const OUTBOX_BACKOFF_BASE_MS = 1000

export type OutboxStatus = 'pending' | 'sending' | 'sent' | 'dead'

/** 失败分类：retry（留在箱子）/ permanent（进 dead）/ auth（等修登录，仍可重试） */
export type OutboxFailureKind = 'retry' | 'permanent' | 'auth'

/**
 * 判定失败属于哪一类。
 * 白名单式：只有明确的"数据本身错了"才判 permanent，其余一律可重试——
 * 宁可多试几次，也不要把一笔真账判死。
 */
export function classifyFailure(code?: string): OutboxFailureKind {
  const c = String(code ?? '').toUpperCase()
  if (c === 'INVALID_PAYLOAD' || c === 'SERVER_TYPE_MISMATCH') return 'permanent'
  if (c === 'AUTH_EXPIRED' || c === 'FORBIDDEN' || c === 'CONFIG_MISSING') return 'auth'
  return 'retry'
}

/**
 * 指数退避：1s → 3s → 9s → 27s → 81s → … → 封顶 10min。
 * attempts 从 1 开始（第 1 次失败后等 1s）。
 */
export function backoffMs(attempts: number): number {
  const n = Math.max(1, Math.floor(Number(attempts) || 1))
  // 3^(n-1) 用循环算，避免大数溢出
  let raw = OUTBOX_BACKOFF_BASE_MS
  for (let i = 1; i < n; i += 1) {
    raw *= 3
    if (raw >= OUTBOX_MAX_BACKOFF_MS) return OUTBOX_MAX_BACKOFF_MS
  }
  return Math.min(raw, OUTBOX_MAX_BACKOFF_MS)
}

/** 下次可发时间（ISO，UTC）；与库里存的格式一致，便于字符串比较 */
export function nextRetryAtIso(attempts: number, nowMs: number = Date.now()): string {
  return new Date(nowMs + backoffMs(attempts)).toISOString()
}

/** 这条该不该这一轮发：必须是 pending，且 next_retry_at 已到期 */
export function isDue(
  status: string | null | undefined,
  nextRetryAt: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (status !== 'pending') return false
  if (!nextRetryAt) return true
  return String(nextRetryAt) <= new Date(nowMs).toISOString()
}

/** 是否需要亮"网络异常"告警 */
export function needsAlert(attempts: number): boolean {
  return Math.floor(Number(attempts) || 0) >= OUTBOX_ALERT_ATTEMPTS
}

/** 失败后应落到哪个状态 */
export function statusAfterFailure(kind: OutboxFailureKind): OutboxStatus {
  return kind === 'permanent' ? 'dead' : 'pending'
}

/**
 * 渠道拒绝值累计：旧值非数字/负数一律归 0，再加本次新增。
 * 纯函数，保证「outbox 侧 → null 且计数 +1」这条契约可离线断言。
 */
export function nextChannelRejectedTotal(prev: unknown, delta: number): number {
  const current = Number(prev)
  const base = Number.isFinite(current) && current > 0 ? current : 0
  const add = Number(delta)
  if (!Number.isFinite(add) || add <= 0) return base
  return base + add
}
