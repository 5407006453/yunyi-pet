/**
 * 灵宠 × 解析器的桥（P0-D3 联动）
 * 只做本地状态：表情心情 + "有几张确认卡还没处理"，全部靠窗口间消息传递，
 * 不落库、不发网络。
 */

import { sendToPet, peekForBubble } from './window'

export type PetMood = 'cold' | 'thinking' | 'ok' | 'warn'

let mood: PetMood = 'cold'
/** 已经生成、但还没处理的确认卡（没确认也没取消） */
let cardMood: 'ok' | 'warn' | null = null
let quickVisible = false
let pending = 0

export function setMood(next: PetMood): void {
  if (mood !== next) console.log(`[pet] mood=${next}`)
  mood = next
  sendToPet('pet:mood', { mood })
}

export function getMood(): PetMood {
  return mood
}

/** 渲染层报"确认卡出现/消失" */
export function setCard(next: 'ok' | 'warn' | null): void {
  cardMood = next
  syncPending()
}

export function getCardMood(): 'ok' | 'warn' | null {
  return cardMood
}

/** 速记框显隐：框开着的时候气泡不打扰，收起来才提示"X 笔待确认" */
export function setQuickVisible(visible: boolean): void {
  quickVisible = visible
  syncPending()
}

function syncPending(): void {
  const next = cardMood && !quickVisible ? 1 : 0
  if (next === pending) return
  pending = next
  console.log(`[pet] pending=${pending}`)
  sendToPet('pet:pending', { count: pending })
  // 有"待确认"气泡要说话：贴边时先把她整只滑回屏幕内，否则气泡会被窗口裁到屏幕外
  peekForBubble(pending > 0)
}

export function getPendingCount(): number {
  return pending
}

export function getPetState(): { mood: PetMood; pending: number } {
  return { mood, pending }
}
