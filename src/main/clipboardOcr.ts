/**
 * 剪贴板截图监听（第三方截图工具通道）。
 *
 * 默认关闭；设置页打开 ocr_clipboard_enabled=1 后开始轮询。
 * 规则：
 * - 500ms 内只触发一次（截图工具写入剪贴板可能有多次格式变更）
 * - 只认尺寸>=80x50 的图片；拿 64x64 缩略图算指纹，避免每轮哈希 4K 原图
 * - 速记框已经弹着时不抢焦点，只更新指纹，等下一次复制再触发
 * - 应用自己截图 / 暂存图片期间 suppress，杜绝自截图死循环
 * - 暂存成功后才清空剪贴板里的图片；若剪贴板同时有文本则不 clear，避免误删用户内容
 * - 不落盘、不发网络请求
 */
import { clipboard, nativeImage } from 'electron'
import { createHash } from 'node:crypto'
import { getSetting } from './store/wasmSqlite'
import { isQuickEntryVisible, showQuickEntryWithStagedImage } from './quickEntryWindow'
import { stageImageBuffer } from './ocrImageStage'

const KEY_CLIPBOARD_OCR = 'ocr_clipboard_enabled'
const POLL_MS = 700
const TRIGGER_DEBOUNCE_MS = 500
const MIN_WIDTH = 80
const MIN_HEIGHT = 50

let enabled = false
let timer: NodeJS.Timeout | null = null
let lastFingerprint = ''
let lastTriggeredAt = 0
let suppressUntil = 0
let initializing = false
/** 应用自己写入剪贴板的图片指纹（如战报分享图），不能被剪贴板 OCR 当成外部截图。 */
const selfClipboardFingerprints = new Set<string>()
const SELF_FINGERPRINT_LIMIT = 64

function readSetting(): boolean {
  return getSetting(KEY_CLIPBOARD_OCR) === '1'
}

function fingerprint(image: Electron.NativeImage): string {
  // 64×64 足够判断「换了另一张截图」，又把每轮开销压到 16KB 级
  const tiny = image.resize({ width: 64, height: 64, quality: 'good' }).toBitmap()
  return createHash('sha1').update(tiny).digest('hex')
}

type ClipboardImage = {
  buffer: Buffer
  image: Electron.NativeImage
  width: number
  height: number
}

/**
 * Electron 45 的 clipboard 已切到 W3C 风格异步 API：
 * 没有 readImage()，改用 clipboard.read() → ClipboardItem.getType() 拿 Blob。
 */
async function getClipboardImage(): Promise<ClipboardImage | null> {
  try {
    const items = await clipboard.read()
    for (const item of items) {
      const mime = ['image/png', 'image/jpeg', 'image/webp'].find((m) => item.types.includes(m))
      if (!mime) continue
      const blob = await item.getType(mime)
      const asBlob = blob as unknown as Blob
      if (!asBlob || typeof asBlob.arrayBuffer !== 'function') continue
      const buffer = Buffer.from(await asBlob.arrayBuffer())
      if (buffer.length < 64) continue
      const image = nativeImage.createFromBuffer(buffer)
      if (!image || image.isEmpty()) continue
      const size = image.getSize()
      if (size.width < MIN_WIDTH || size.height < MIN_HEIGHT) continue
      return { buffer, image, width: size.width, height: size.height }
    }
    return null
  } catch (err) {
    console.log(`[clipboard-ocr] 读取剪贴板失败: ${String(err)}`)
    return null
  }
}

/** 截图识别在找不到游戏窗口时，读一次剪贴板图片做兜底（只返回 Buffer，不清空剪贴板） */
export async function readClipboardOcrImage(): Promise<{
  buffer: Buffer
  width: number
  height: number
} | null> {
  const found = await getClipboardImage()
  return found ? { buffer: found.buffer, width: found.width, height: found.height } : null
}

async function readClipboardText(): Promise<string> {
  try {
    const raw = await Promise.resolve(clipboard.readText() as unknown as string | Promise<string>)
    return String(raw ?? '').trim()
  } catch {
    return ''
  }
}

/** 应用自己截图 / 暂存期间调用；避免监听器把同一张图再处理一遍 */
export function suppressClipboardOcr(ms = 2500): void {
  suppressUntil = Math.max(suppressUntil, Date.now() + Math.max(0, ms))
}

/**
 * 标记应用主动写入剪贴板的图片（例如战报分享图）。
 * 时间抑制只覆盖写入瞬间；指纹集合保证图片仍留在剪贴板时，轮询也不会把它误判成游戏截图。
 */
export function markClipboardImageAsSelf(buffer: Buffer): void {
  try {
    const image = nativeImage.createFromBuffer(buffer)
    if (image.isEmpty()) return
    const fp = fingerprint(image)
    selfClipboardFingerprints.add(fp)
    while (selfClipboardFingerprints.size > SELF_FINGERPRINT_LIMIT) {
      const oldest = selfClipboardFingerprints.keys().next().value
      if (oldest === undefined) break
      selfClipboardFingerprints.delete(oldest)
    }
    suppressClipboardOcr(3000)
  } catch (err) {
    console.log(`[clipboard-ocr] 标记应用自身图片失败: ${String(err)}`)
  }
}

/** 暂存成功并清空剪贴板后，把指纹归零，下一次复制能正常触发 */
export function resetClipboardOcrFingerprint(): void {
  lastFingerprint = ''
}

async function tick(): Promise<void> {
  if (!enabled || initializing) return
  if (Date.now() < suppressUntil) return

  const found = await getClipboardImage()
  if (!found) {
    lastFingerprint = ''
    return
  }

  const fp = fingerprint(found.image)
  if (selfClipboardFingerprints.has(fp)) {
    lastFingerprint = fp
    return
  }
  if (fp === lastFingerprint) return
  lastFingerprint = fp

  // 速记框已经开着：不抢用户当前流程；指纹已记住，不会再重复触发同一张图
  if (isQuickEntryVisible()) return

  if (Date.now() - lastTriggeredAt < TRIGGER_DEBOUNCE_MS) return
  lastTriggeredAt = Date.now()
  suppressClipboardOcr(1500)

  try {
    const meta = await stageImageBuffer(found.buffer, 'clipboard')
    if ('error' in meta) {
      console.log(`[clipboard-ocr] 暂存失败: ${meta.error}`)
      return
    }

    // 暂存成功后再清剪贴板：如果同时有文本（例如微信复制图文），保留文本不误删
    const text = await readClipboardText()
    if (!text) {
      clipboard.clear()
      lastFingerprint = ''
    }

    console.log(`[clipboard-ocr] trigger ${meta.width}x${meta.height} → 来源面板`)
    showQuickEntryWithStagedImage(meta)
  } catch (err) {
    console.log(`[clipboard-ocr] 处理失败: ${(err as Error)?.message ?? String(err)}`)
  }
}

function startTimer(): void {
  if (timer) return
  // 开启时先记住当前剪贴板，避免把「开启前就复制好的旧图」误当成新截图
  initializing = true
  void getClipboardImage()
    .then((current) => {
      if (current && enabled && !lastFingerprint) lastFingerprint = fingerprint(current.image)
    })
    .finally(() => {
      initializing = false
    })
  timer = setInterval(() => void tick(), POLL_MS)
  console.log(`[clipboard-ocr] monitor on interval=${POLL_MS}ms`)
}

function stopTimer(): void {
  if (!timer) return
  clearInterval(timer)
  timer = null
  initializing = false
  lastFingerprint = ''
  console.log('[clipboard-ocr] monitor off')
}

export function setClipboardOcrEnabled(on: boolean): void {
  enabled = Boolean(on)
  if (enabled) startTimer()
  else stopTimer()
}

export function isClipboardOcrEnabled(): boolean {
  return enabled
}

/** 应用启动时读取持久化开关；默认关闭 */
export function initClipboardOcrMonitor(): void {
  enabled = readSetting()
  if (enabled) startTimer()
  else console.log('[clipboard-ocr] monitor off (default)')
}

export function shutdownClipboardOcrMonitor(): void {
  stopTimer()
  enabled = false
}
