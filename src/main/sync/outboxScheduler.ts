/**
 * P0-D4 Outbox 调度器（骨架）
 *
 * 卡十六起：发送开关搬到设置页（`sync_send_enabled`，默认开），环境变量 `YUNYI_OUTBOX_SEND=0`
 * 只作为急停；启动时把最终生效值与来源写进 scheduler_start 日志。
 *
 * 职责边界：
 * - 只读 outbox，不读 trades（账本与发件箱彻底分离）
 * - 认领（pending→sending）是原子的，两条 tick 抢同一条时只有一条能拿到
 * - 失败一律按 outbox-policy 分类：retry/auth 留箱子等重试，permanent 才进 dead
 * - 每次 tick 往 userData/outbox-scheduler.log 追加一行 JSON，便于事后取证
 */
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { getWebAuthStatus, getWebAccessToken } from '../auth'
import {
  backfillOutbox,
  claimOutbox,
  getOutboxRow,
  getSetting,
  listOutboxDue,
  markOutboxFailure,
  markOutboxSent,
  setSetting,
  type OutboxRow
} from '../store/wasmSqlite'
import {
  OUTBOX_BATCH_LIMIT,
  OUTBOX_TICK_MS,
  classifyFailure,
  nextChannelRejectedTotal,
  nextRetryAtIso,
  statusAfterFailure
} from '../../shared/outbox-policy'
import { postTradeRecords } from './api'
import { SEND_SWITCH_KEY, resolveSendSwitch } from './sendSwitch'
import {
  channelRejectionDiagnostics,
  toWebTradeRecord,
  type OutboxPayload
} from '../../shared/parse/web-mapper'

/** 发送开关：设置页 sync_send_enabled 为主，YUNYI_OUTBOX_SEND=0 为急停 */
export function getSendSwitch() {
  return resolveSendSwitch(process.env.YUNYI_OUTBOX_SEND, getSetting(SEND_SWITCH_KEY))
}

/** 每次真发之前实时解析，改了设置立刻生效，不需要重启 */
export function isNetworkSendEnabled(): boolean {
  return getSendSwitch().sendEnabled
}

const BACKFILL_FLAG = 'outbox_backfill_v1'
/** 渠道拒绝值累计数：设置页展示；每条记录只计一次，重试不重复加 */
const CHANNEL_REJECTED_TOTAL = 'outbox_channel_rejected_total'
const CHANNEL_REJECTED_SEEN_PREFIX = 'outbox_channel_rejected_seen_'

let timer: ReturnType<typeof setInterval> | null = null
let running = false
let onChange: (() => void) | null = null

/** 追加 JSONL 日志：同步写，崩溃也不丢最后一行 */
function logEvent(entry: Record<string, unknown>): void {
  try {
    const file = path.join(app.getPath('userData'), 'outbox-scheduler.log')
    fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, 'utf8')
  } catch {
    // 日志失败不能影响主流程
  }
}

/**
 * 渠道拒绝值留痕：mapper 已按契约把值降级 null，这里只负责「计数 + 诊断日志」。
 * 用 recordId 的 seen 标记保证同一条 outbox 在重试/重启后只 +1。
 */
function noteChannelRejection(row: OutboxRow, raw: unknown): number {
  const diag = channelRejectionDiagnostics(raw)
  if (diag.count <= 0) return 0
  const seenKey = `${CHANNEL_REJECTED_SEEN_PREFIX}${row.recordId}`
  if (getSetting(seenKey) === '1') return 0
  const total = Number(getSetting(CHANNEL_REJECTED_TOTAL) ?? '0')
  const next = nextChannelRejectedTotal(total, diag.count)
  setSetting(CHANNEL_REJECTED_TOTAL, String(next))
  setSetting(seenKey, '1')
  logEvent({
    event: 'channel_rejected',
    recordId: row.recordId,
    tradeId: row.tradeId,
    values: diag.values,
    count: diag.count,
    total: next,
    action: 'normalized_to_null'
  })
  return diag.count
}

export type OutboxRunResult = {
  ok: boolean
  /** 本轮认领条数 */
  claimed: number
  sent: number
  /** 失败但仍留在箱子里等重试 */
  retried: number
  /** 判定为永久失败、进 dead */
  dead: number
  message: string
}

function emptyResult(message: string): OutboxRunResult {
  return { ok: true, claimed: 0, sent: 0, retried: 0, dead: 0, message }
}

/** 登录后、发送前的一次性回填：把历史 unsynced 搬进箱子（幂等，只跑一次） */
async function maybeBackfill(): Promise<void> {
  if (getSetting(BACKFILL_FLAG) === 'done') return
  // 回填存的是账本快照，不依赖登录；未登录也照搬，避免历史账被"等登录"卡在 trades 里
  const status = await getWebAuthStatus()
  const result = backfillOutbox(status.userId ?? null)
  if (!result.ok) {
    logEvent({ event: 'backfill_failed', message: result.message })
    return
  }
  setSetting(BACKFILL_FLAG, 'done')
  logEvent({ event: 'backfill_done', ...result })
}

/** 发一条；本轮开关关闭时走"模拟失败"，用来验证退避、计数、重启恢复 */
async function sendOne(
  row: OutboxRow
): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  if (!isNetworkSendEnabled()) {
    return {
      ok: false,
      code: 'NETWORK',
      message: '自动同步已关闭（设置页 sync_send_enabled=0，或 YUNYI_OUTBOX_SEND=0 急停中）'
    }
  }
  let draft: OutboxPayload
  try {
    draft = JSON.parse(row.payloadJson) as OutboxPayload
  } catch (err) {
    return { ok: false, code: 'INVALID_PAYLOAD', message: `入库时 payload 已损坏：${(err as Error).message}` }
  }
  if (!draft || !draft.trade) {
    return { ok: false, code: 'INVALID_PAYLOAD', message: '箱子里没有账本快照，无法映射' }
  }
  const auth = await getWebAccessToken()
  if (!auth.ok) return { ok: false, code: 'AUTH_EXPIRED', message: auth.message }
  // user_id 取"发送这一刻"的身份：优先当前登录，其次入箱时记下的
  const uid = String(auth.userId ?? '').trim() || String(draft.userId ?? '').trim()
  if (!uid) {
    return { ok: false, code: 'CONFIG_MISSING', message: '箱子里缺登录 user_id，先登录再发' }
  }
  const mapped = toWebTradeRecord(draft.trade, { userId: uid })
  if ('error' in mapped) {
    return { ok: false, code: 'INVALID_PAYLOAD', message: `这笔不满足 Web 契约：${mapped.error}` }
  }
  // 渠道契约：拒绝值已降级 null；计数 + 诊断日志必须在真正发网前落地，重试不重复计
  noteChannelRejection(row, draft.trade.channel)
  const result = await postTradeRecords([mapped], auth.token, mapped.server_type)
  if (result.ok) return { ok: true }
  return { ok: false, code: result.code, message: result.message }
}

async function tick(trigger: string): Promise<OutboxRunResult> {
  if (running) return emptyResult('上一轮还没跑完，跳过')
  running = true
  try {
    await maybeBackfill()

    const due = listOutboxDue(undefined, OUTBOX_BATCH_LIMIT)
    if (due.length === 0) {
      onChange?.()
      return emptyResult('没有到期的待发记录')
    }

    const claim = claimOutbox(due.map((r) => r.recordId))
    if (!claim.ok) {
      logEvent({ event: 'claim_failed', message: claim.message })
      return { ...emptyResult(claim.message), ok: false }
    }
    if (claim.claimed.length === 0) {
      onChange?.()
      return emptyResult('到期的记录已被其它轮认领')
    }

    let sent = 0
    let retried = 0
    let dead = 0
    for (const id of claim.claimed) {
      const row = getOutboxRow(id)
      if (!row) continue
      const result = await sendOne(row)
      if (result.ok) {
        markOutboxSent(row.recordId, row.tradeId)
        sent += 1
        logEvent({
          event: 'sent',
          recordId: row.recordId,
          tradeId: row.tradeId,
          attempts: row.attempts + 1,
          idempotencyKey: row.idempotencyKey
        })
        continue
      }
      const kind = classifyFailure(result.code)
      const attempts = row.attempts + 1
      const nextStatus = statusAfterFailure(kind)
      markOutboxFailure(row.recordId, {
        nextStatus,
        nextRetryAt: nextRetryAtIso(attempts),
        lastError: `${result.code}: ${result.message}`,
        // 只有永久失败才动账本状态；断网不再把账标成 failed（那正是旧版的致命缺陷）
        markTradeFailed: kind === 'permanent',
        tradeId: row.tradeId
      })
      if (nextStatus === 'dead') dead += 1
      else retried += 1
      logEvent({
        event: nextStatus === 'dead' ? 'dead' : 'retry',
        recordId: row.recordId,
        tradeId: row.tradeId,
        attempts,
        kind,
        code: result.code,
        message: result.message,
        nextRetryAt: nextRetryAtIso(attempts)
      })
    }

    onChange?.()
    const summary = `本轮认领 ${claim.claimed.length} 条：成功 ${sent}，待重试 ${retried}，永久失败 ${dead}`
    logEvent({ event: 'tick', trigger, claimed: claim.claimed.length, sent, retried, dead })
    return { ok: true, claimed: claim.claimed.length, sent, retried, dead, message: summary }
  } catch (err) {
    logEvent({ event: 'tick_error', trigger, message: (err as Error).message })
    return { ...emptyResult(`调度器异常：${(err as Error).message}`), ok: false }
  } finally {
    running = false
  }
}

export function startOutboxScheduler(cb?: () => void): void {
  onChange = cb ?? null
  if (timer) return
  timer = setInterval(() => {
    void tick('timer')
  }, OUTBOX_TICK_MS)
  // 不要让一个 2 秒定时器拖住 Electron 退出
  const t = timer as ReturnType<typeof setInterval> & { unref?: () => void }
  t.unref?.()
  const sw = getSendSwitch()
  logEvent({
    event: 'scheduler_start',
    sendEnabled: sw.sendEnabled,
    source: sw.source,
    tickMs: OUTBOX_TICK_MS
  })
}

export function stopOutboxScheduler(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  logEvent({ event: 'scheduler_stop' })
}

/** 入账后立刻催一次（只跑本地扫描，不联网） */
export function kickOutboxTick(): void {
  void tick('kick')
}

/** 设置页"立即同步"按钮：同样受发送开关约束 */
export async function runOutboxOnce(): Promise<OutboxRunResult> {
  return tick('manual')
}
