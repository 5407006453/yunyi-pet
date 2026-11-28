/**
 * 卡十六 · 同步发送开关的解析规则（纯逻辑，方便离线单测）。
 *
 * 口径（站长 2026-11-26 拍板）：
 * 1. 本地设置 `sync_send_enabled` 是主开关，**默认开**（没有这个键时按 '1' 处理）。
 * 2. 环境变量 `YUNYI_OUTBOX_SEND` 显式设成 '0' 时强制关——留作急停，不需要用户点界面。
 * 3. 其它情况一律以本地设置为准，环境变量写 '1' 不额外加锁。
 */

export const SEND_SWITCH_KEY = 'sync_send_enabled'

export type SendSwitchSource = 'settings' | 'env' | 'default'

export type SendSwitchState = {
  sendEnabled: boolean
  source: SendSwitchSource
}

/** 解析最终生效值；envValue 传 undefined 表示没设该环境变量 */
export function resolveSendSwitch(
  envValue: string | undefined | null,
  settingValue: string | null
): SendSwitchState {
  const env = String(envValue ?? '').trim()
  if (env === '0') return { sendEnabled: false, source: 'env' }

  const setting = settingValue === null ? null : String(settingValue).trim()
  if (setting === null || setting === '') return { sendEnabled: true, source: 'default' }

  return { sendEnabled: setting !== '0', source: 'settings' }
}
