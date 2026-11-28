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
