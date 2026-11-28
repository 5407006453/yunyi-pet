import {
  UPDATE_NOTES_FILE_NAME,
  parseCloudUpdateNotes
} from '../shared/releaseNotes'

const DEFAULT_UPDATE_FEED_URL = 'https://yunyi-pet-update.oss-cn-shenzhen.aliyuncs.com'
const UPDATE_NOTES_TIMEOUT_MS = 8000

const cloudNotesCache = new Map<string, string>()

export function getUpdateNotesUrl(feedUrl?: string): string {
  const base = (
    feedUrl?.trim() ||
    process.env.YUNYI_UPDATE_FEED_URL?.trim() ||
    DEFAULT_UPDATE_FEED_URL
  ).replace(/\/+$/, '')

  return `${base}/${UPDATE_NOTES_FILE_NAME}`
}

/**
 * 从更新源根目录拉取 update-notes.json。
 * 任何网络/解析失败都返回 null，由调用方回退到 electron-updater 自带 notes 或通用文案。
 */
export async function fetchCloudUpdateNotes(
  version: string,
  feedUrl?: string
): Promise<string | null> {
  const wantedVersion = version.trim()
  if (!wantedVersion) return null

  const cached = cloudNotesCache.get(wantedVersion)
  if (cached) return cached

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPDATE_NOTES_TIMEOUT_MS)

  try {
    const response = await fetch(getUpdateNotesUrl(feedUrl), {
      signal: controller.signal,
      headers: {
        Accept: 'application/json'
      }
    })

    if (!response.ok) {
      console.warn(`[update-notes] HTTP ${response.status} for ${wantedVersion}`)
      return null
    }

    const json: unknown = await response.json()
    const notes = parseCloudUpdateNotes(json, wantedVersion)
    if (notes) {
      cloudNotesCache.set(wantedVersion, notes)
    }
    return notes
  } catch (error) {
    console.warn(
      '[update-notes] fetch failed:',
      error instanceof Error ? error.message : String(error)
    )
    return null
  } finally {
    clearTimeout(timer)
  }
}
