/**
 * P0-D7 首启引导共享契约。
 * 主进程负责持久化与热键注册，渲染层只通过 preload 暴露的类型化 API 操作。
 */

export const ONBOARDING_SETTING_KEY = 'onboarding_completed_v1'
export const ONBOARDING_LOCAL_STORAGE_KEY = 'yunyi.onboarding.completed.v1'
export const ONBOARDING_VERSION = 1
/** Beta 阶段只记录字段位置，不做任何收费/到期拦截。 */
export const BETA_TESTER_SETTING_KEY = 'is_beta_tester'

export type OnboardingHotkeyStatus = {
  accelerator: string
  registered: boolean
  reason: string
  /** 一次性测试回调命中真实按键时为 true */
  pressed?: boolean
}

export type OnboardingHotkeyRecord = {
  accelerator: string
  testedAt: string
  registered: boolean
  /** 用户在引导中显式跳过热键实测；与“测试失败/未注册”区分。 */
  skipped?: boolean
}

export type OnboardingState = {
  completed: boolean
  version: number
  dbAvailable: boolean
  isBetaTester: boolean
  privacyAcceptedAt: string | null
  loginSkipped: boolean
  hotkey: OnboardingHotkeyRecord | null
  completedAt: string | null
}

export type OnboardingCompleteInput = {
  privacyAcceptedAt: string
  loginSkipped: boolean
  hotkey: OnboardingHotkeyRecord
}

export type OnboardingCompleteResult = {
  ok: boolean
  /** 主进程 SQLite 是否真正落盘；false 时渲染层可用 localStorage 兜底 */
  persisted: boolean
  state: OnboardingState
  reason?: string
}

export function createInitialOnboardingState(dbAvailable: boolean): OnboardingState {
  return {
    completed: false,
    version: ONBOARDING_VERSION,
    dbAvailable,
    isBetaTester: true,
    privacyAcceptedAt: null,
    loginSkipped: false,
    hotkey: null,
    completedAt: null
  }
}
