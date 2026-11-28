import { clipboard, nativeImage } from 'electron'
import { createHash } from 'node:crypto'

/**
 * 0.3.1-beta 内测反馈后关闭后台剪贴板自动唤起。
 * 本模块只保留用户显式触发的剪贴板图片读取（速记框「截图」兜底），
 * 以及战报导出图片的自身指纹去重，避免手动兜底再次识别灵宠自己生成的战报。
 */
const selfImageFingerprints = new Set<string>()

function fingerprintImage(image: Electron.NativeImage): string {
  return createHash('sha256').update(image.toPNG()).digest('hex')
}

export async function readClipboardOcrImage(): Promise<{
  dataUrl: string
  buffer: Buffer
  width: number
  height: number
} | null> {
  try {
    const items = await clipboard.read()
    const imageItem = items.find((item) => item.types.some((type) => type.startsWith('image/')))
    if (!imageItem) return null

    const mimeType = imageItem.types.find((type) => type.startsWith('image/')) ?? 'image/png'
    const blob = await imageItem.getType(mimeType)
    if (!(blob instanceof Blob)) return null
    const arrayBuffer = await blob.arrayBuffer()
    const image = nativeImage.createFromBuffer(Buffer.from(arrayBuffer))
    if (image.isEmpty()) return null

    const size = image.getSize()
    if (size.width < 16 || size.height < 16) return null

    const fingerprint = fingerprintImage(image)
    if (selfImageFingerprints.has(fingerprint)) return null

    return {
      dataUrl: image.toDataURL(),
      buffer: image.toPNG(),
      width: size.width,
      height: size.height
    }
  } catch (error) {
    console.warn('[clipboard-ocr] read failed', error)
    return null
  }
}

export function markClipboardImageAsSelf(imageInput: string | Buffer): void {
  try {
    const image =
      typeof imageInput === 'string'
        ? nativeImage.createFromDataURL(imageInput)
        : nativeImage.createFromBuffer(imageInput)
    if (image.isEmpty()) return
    selfImageFingerprints.add(fingerprintImage(image))
  } catch {
    // 指纹仅用于避免识别自身导出图；失败时不影响导出主流程。
  }
}
