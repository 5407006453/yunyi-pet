import { app } from 'electron'
import { getSetting, setSetting, hasTradesRows } from './store/wasmSqlite'
import {
  DEFAULT_RELEASE_NOTES,
  RELEASE_NOTES_LAST_RUN_KEY,
  RELEASE_NOTES_PENDING_KEY,
  compareVersions,
  type PendingReleaseNotes,
  type ReleaseNotesPayload,
  type ReleaseNotesSource
} from '../shared/releaseNotes'

/**
 * 0.3.1-beta 及更早版本没有 last_run_version。
 * 当本地缺少该键时，用这些既有痕迹区分“真全新安装”和“老用户升级”。
 */
const PRIOR_RUN_SETTING_KEYS = [
  'onboarding_completed_v1',
  'hotkey_quick_entry',
  'ocr_source_id',
  'ocr_groups',
  'pet_skin'
]

export function hasPriorRunEvidence(): boolean {
  if (hasTradesRows()) return true
  return PRIOR_RUN_SETTING_KEYS.some((key) => Boolean(getSetting(key)?.trim()))
}

export function getLastRunVersion(): string | null {
  return getSetting(RELEASE_NOTES_LAST_RUN_KEY)?.trim() || null
}

export function setLastRunVersion(version: string): void {
  setSetting(RELEASE_NOTES_LAST_RUN_KEY, version)
}

export function readPendingReleaseNotes(): PendingReleaseNotes | null {
  const raw = getSetting(RELEASE_NOTES_PENDING_KEY)
  if (!raw) return null

  try {
    const parsed = JSON.parse(raw) as Partial<PendingReleaseNotes>
    if (typeof parsed.version !== 'string' || !parsed.version.trim()) return null

    return {
      version: parsed.version.trim(),
      notes: typeof parsed.notes === 'string' && parsed.notes.trim() ? parsed.notes : null,
      source:
        parsed.source === 'cloud' || parsed.source === 'github' ? parsed.source : 'fallback',
      cachedAt: typeof parsed.cachedAt === 'string' ? parsed.cachedAt : new Date().toISOString()
    }
  } catch (error) {
    console.error('[release-notes] pending cache parse failed:', error)
    return null
  }
}

export function savePendingReleaseNotes(
  version: string,
  notes: string | null,
  source: ReleaseNotesSource = notes ? 'github' : 'fallback'
): void {
  const payload: PendingReleaseNotes = {
    version,
    notes,
    source,
    cachedAt: new Date().toISOString()
  }
  setSetting(RELEASE_NOTES_PENDING_KEY, JSON.stringify(payload))
}

export function clearPendingReleaseNotes(): void {
  setSetting(RELEASE_NOTES_PENDING_KEY, '')
}

/**
 * 启动时决定是否展示更新说明。
 * 注意：升级场景不会在这里写 last_run_version，必须等用户在弹窗中确认。
 */
export function evaluateStartupReleaseNotes(): ReleaseNotesPayload | null {
  const currentVersion = app.getVersion()
  const lastRunVersion = getLastRunVersion()

  if (!lastRunVersion) {
    if (!hasPriorRunEvidence()) {
      // 真正的全新安装：静默建立基线，不弹更新窗。
      setLastRunVersion(currentVersion)
      clearPendingReleaseNotes()
      console.log(`[release-notes] fresh install initialized: ${currentVersion}`)
      return null
    }

    console.log('[release-notes] prior user without last_run_version; evaluate upgrade notes')
  } else {
    const comparison = compareVersions(currentVersion, lastRunVersion)

    if (comparison < 0) {
      console.log(`[release-notes] downgrade detected: ${lastRunVersion} -> ${currentVersion}`)
      setLastRunVersion(currentVersion)
      clearPendingReleaseNotes()
      return null
    }

    if (comparison === 0) {
      return null
    }
  }

  const pending = readPendingReleaseNotes()

  if (pending && pending.version === currentVersion) {
    if (pending.notes?.trim()) {
      return {
        version: currentVersion,
        notes: pending.notes,
        source: pending.source === 'cloud' ? 'cloud' : 'github'
      }
    }
    return { version: currentVersion, notes: DEFAULT_RELEASE_NOTES, source: 'fallback' }
  }

  // 版本升高但没有匹配缓存：可能是手动覆盖安装、缓存丢失或网络未拿到 Release Notes。
  if (lastRunVersion || hasPriorRunEvidence()) {
    return { version: currentVersion, notes: DEFAULT_RELEASE_NOTES, source: 'fallback' }
  }

  return null
}

export function acknowledgeReleaseNotes(version: string): { ok: boolean; reason?: string } {
  const currentVersion = app.getVersion()

  if (version !== currentVersion) {
    return { ok: false, reason: 'version-mismatch' }
  }

  clearPendingReleaseNotes()
  setLastRunVersion(currentVersion)
  console.log(`[release-notes] acknowledged: ${currentVersion}`)
  return { ok: true }
}
