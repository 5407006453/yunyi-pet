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
