export type UpdateStatus =
  | { phase: 'checking' }
  | {
      phase: 'available'
      version: string
      releaseDate?: string
      releaseNotes?: string | null
    }
  | {
      phase: 'downloading'
      percent: number
      transferred?: number
      total?: number
      bytesPerSecond?: number
    }
  | { phase: 'downloaded'; version: string }
  | { phase: 'not-available'; version?: string }
  | { phase: 'error'; message: string }

export type UpdateCheckResult = {
  ok: boolean
  available?: boolean
  version?: string
  reason?: string
}

/**
 * 周期复查只在空闲状态发起；发现更新、下载中、已下载或安装中都不重复检查，
 * 避免和 electron-updater 自身的下载/安装流程竞争。
 */
export function shouldSkipPeriodicUpdateCheck(
  status: UpdateStatus | null,
  installRequested: boolean
): boolean {
  return (
    installRequested ||
    status?.phase === 'available' ||
    status?.phase === 'downloading' ||
    status?.phase === 'downloaded'
  )
}

/**
 * 渲染层只在存在可展示内容和操作按钮的阶段挂载更新卡片。
 * checking / not-available / error 不渲染空容器，避免桌面残留绿色边框横条。
 * 用户手动关闭卡片后，设置页底部预留空间也必须同步撤销。
 */
export function shouldShowUpdateCard(status: UpdateStatus | null, dismissed = false): boolean {
  if (dismissed) return false
  return (
    status?.phase === 'available' ||
    status?.phase === 'downloading' ||
    status?.phase === 'downloaded'
  )
}

/**
 * electron-updater 在“已是最新”时也可能返回带 updateInfo 的结果对象，
 * 但 isUpdateAvailable 为 false；手动检查结果必须以该字段为准，不能只判断 updateInfo 真值。
 */
export function resolveManualUpdateCheckResult(
  result: { isUpdateAvailable?: boolean; updateInfo?: { version?: string } | null } | null | undefined
): UpdateCheckResult {
  const available = result?.isUpdateAvailable === true
  return {
    ok: true,
    available,
    version: result?.updateInfo?.version
  }
}
