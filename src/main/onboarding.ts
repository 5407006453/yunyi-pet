import { getSetting, isAvailable, setSetting } from './store/wasmSqlite'
import {
  BETA_TESTER_SETTING_KEY,
  ONBOARDING_SETTING_KEY,
  ONBOARDING_VERSION,
  createInitialOnboardingState,
  type OnboardingCompleteInput,
  type OnboardingCompleteResult,
  type OnboardingState
} from '../shared/onboarding'

/** 读取首启引导状态；数据库不可用时返回未完成，由渲染层 localStorage 兜底。 */
export function readOnboardingState(): OnboardingState {
  const dbAvailable = isAvailable()
  const fallback = createInitialOnboardingState(dbAvailable)
  const raw = getSetting(ONBOARDING_SETTING_KEY)
  if (!raw) return fallback

  try {
    const parsed = JSON.parse(raw) as Partial<OnboardingState>
    if (parsed.version !== ONBOARDING_VERSION || !parsed.completedAt) return fallback
    return {
      ...fallback,
      ...parsed,
      completed: true,
      version: ONBOARDING_VERSION,
      dbAvailable,
      isBetaTester: parsed.isBetaTester ?? true
    }
  } catch {
    return fallback
  }
}

/**
 * 保存引导完成状态。
 * SQLite 写入失败不抛到启动链路：返回 persisted=false，渲染层仍可本地兜底，
 * 任务 B 的统一数据库错误弹窗会负责显式提示用户导出日志。
 */
export function saveOnboardingState(input: OnboardingCompleteInput): OnboardingCompleteResult {
  const current = readOnboardingState()
  const state: OnboardingState = {
    ...current,
    completed: true,
    version: ONBOARDING_VERSION,
    dbAvailable: isAvailable(),
    isBetaTester: true,
    privacyAcceptedAt: input.privacyAcceptedAt,
    loginSkipped: Boolean(input.loginSkipped),
    hotkey: {
      accelerator: input.hotkey.accelerator.slice(0, 40),
      testedAt: input.hotkey.testedAt,
      registered: Boolean(input.hotkey.registered),
      skipped: Boolean(input.hotkey.skipped)
    },
    completedAt: new Date().toISOString()
  }

  try {
    setSetting(ONBOARDING_SETTING_KEY, JSON.stringify(state))
    // 仅预留 Beta 标记字段；当前版本不读取它做任何功能拦截。
    setSetting(BETA_TESTER_SETTING_KEY, 'true')
    return { ok: true, persisted: isAvailable(), state }
  } catch (err) {
    return {
      ok: false,
      persisted: false,
      state: { ...state, completed: false },
      reason: (err as Error)?.message ?? String(err)
    }
  }
}

/** 启动时是否需要弹引导。 */
export function shouldShowOnboarding(): boolean {
  return !readOnboardingState().completed
}
