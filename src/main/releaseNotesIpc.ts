import { ipcMain } from 'electron'
import { acknowledgeReleaseNotes, evaluateStartupReleaseNotes } from './releaseNotesStore'
import { closeReleaseNotesWindow } from './releaseNotesWindow'

export function registerReleaseNotesIpc(): void {
  ipcMain.handle('update:get-release-notes', () => evaluateStartupReleaseNotes())

  ipcMain.handle('update:ack-release-notes', (_event, version: unknown) => {
    if (typeof version !== 'string' || !version.trim()) {
      return { ok: false, reason: 'invalid-version' }
    }
    return acknowledgeReleaseNotes(version.trim())
  })

  ipcMain.on('release-notes:close', () => {
    closeReleaseNotesWindow()
  })
}
