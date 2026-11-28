/**
 * 同步服务（P0-D4 重构：2026-11-25）
 *
 * 旧版（已废）：确认入账 → 3 秒后直接 fetch 云端，失败就标 failed 永久死信。
 * 新版：确认入账 → 只写本地 outbox（同事务）→ 调度器按退避节奏自己捞。
 *   - 本文件**不再持有任何 fetch**；唯一的网络出口在 outboxScheduler.sendOne
 *   - `scheduleAutoSync` 保留名字以兼容旧调用方，但已退化为"催一次本地扫描"，不联网
 *   - 手动"立即同步"同样只看本地箱子，受 NETWORK_SEND_ENABLED 约束
 */
import { getOutboxStats, getSyncStats, type OutboxStats } from '../store/wasmSqlite'
import type { SyncRunResult } from '../../shared/sync'
import type { SyncStats } from '../../shared/sync'
import { peekForBubble, sendToPet } from '../window'
import { showPetForSync } from '../settingsWindow'
import { isNetworkSendEnabled, kickOutboxTick, runOutboxOnce } from './outboxScheduler'

type SyncSource = 'manual' | 'auto'

let inFlight: Promise<SyncRunResult> | null = null
let peekTimer: ReturnType<typeof setTimeout> | null = null

function emitPet(phase: 'start' | 'done' | 'auto', text: string, ok: boolean): void {
  if (phase !== 'auto') {
    // 设置页打开时桌宠默认被隐藏；同步反馈需要让她临时露个面，9 秒后再躲回去
    showPetForSync()
    try {
      peekForBubble(true)
      if (peekTimer) clearTimeout(peekTimer)
      peekTimer = setTimeout(() => {
        peekTimer = null
        peekForBubble(false)
      }, 7600)
    } catch {
      // 贴边收起状态下没有窗口时忽略
    }
  }
  sendToPet('pet:event', { kind: 'sync', phase, text, ok, at: Date.now() })
}

/** 产出流水不是失败：Web 契约没有 produce 落点，只提示跳过。 */
function produceSkipText(count: number): string {
  return `已跳过 ${count} 条产出记录（暂不支持云端）`
}

function withProduceSkip(text: string, count: number): string {
  return count > 0 ? `${text}；${produceSkipText(count)}` : text
}

/**
 * 一键同步入口：同一时刻只允许一批在跑。
 * 现在这一批的语义是"扫一遍本地 outbox"，不再直接发网。
 */
export function syncUnsyncedTrades(source: SyncSource = 'manual'): Promise<SyncRunResult> {
  if (inFlight) return inFlight
  inFlight = runSync(source).finally(() => {
    inFlight = null
  })
  return inFlight
}

/**
 * 兼容旧名：入账后"催一次"。
 * @deprecated 不再有 3 秒延时直连；真正的节奏由 outboxScheduler 的 tick 决定。
 */
export function scheduleAutoSync(delayMs = 3000): void {
  void delayMs
  kickOutboxTick()
}

async function runSync(source: SyncSource): Promise<SyncRunResult> {
  const before = getOutboxStats()
  const skippedProduce = getSyncStats().localOnly
  const total = before.pending + before.sending

  if (total === 0) {
    const message = skippedProduce > 0 ? produceSkipText(skippedProduce) : '没有待同步数据'
    if (source === 'manual') emitPet('done', message, true)
    return {
      ok: true,
      code: 'NO_PENDING',
      total: 0,
      synced: 0,
      failed: 0,
      skippedProduce,
      message
    }
  }

  if (source === 'manual') {
    emitPet('start', `正在同步 ${total} 条数据...`, true)
  }

  const run = await runOutboxOnce()
  const after = getOutboxStats()

  const synced = run.sent
  const failed = run.dead + (run.claimed === 0 && !run.ok ? total : 0)
  const ok = run.ok && after.dead === 0 && after.pending + after.sending === 0

  // 本轮开关关闭时，message 会明确说"发送器未启用"，而不是假装成功
  const baseText = isNetworkSendEnabled()
    ? `本轮处理 ${run.claimed} 条：成功 ${synced}，待重试 ${run.retried}，永久失败 ${run.dead}`
    : `本地队列已就绪：${total} 条待发（自动同步已关闭，不会上传云端）`

  const text = withProduceSkip(baseText, skippedProduce)
  if (source === 'manual') {
    emitPet('done', text, ok)
  } else if (run.claimed > 0) {
    emitPet('auto', text, ok)
  }

  return {
    ok,
    code: ok ? undefined : 'NETWORK',
    total,
    synced,
    failed,
    skippedProduce,
    message: run.message ? withProduceSkip(`${baseText}（${run.message}）`, skippedProduce) : text
  }
}

/**
 * 给设置页的统计：**以 outbox 为准**。
 * 映射关系：unsynced←pending+sending，synced←sent，failed←dead，localOnly←只留本地的产出。
 */
export function getLocalSyncStats(): SyncStats {
  const trades = getSyncStats()
  const box = getOutboxStats()
  return {
    unsynced: box.pending + box.sending,
    synced: box.sent,
    localOnly: trades.localOnly,
    failed: box.dead,
    total: box.pending + box.sending + box.sent + box.dead + trades.localOnly
  }
}

/** 明细统计：设置页要单独展示"网络异常告警条数"和 dead 条数 */
export function getLocalOutboxStats(): OutboxStats {
  return getOutboxStats()
}
