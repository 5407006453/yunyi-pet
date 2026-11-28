/**
 * 拖拽图片 → dataURL（只在渲染层内存里转一次，不读本地路径、不写缓存）。
 * 支持 png / jpg / jpeg / webp，最大 12MB，与主进程暂存上限保持一致。
 */
const IMAGE_MIME = /^image\/(png|jpeg|jpg|webp)$/i
const IMAGE_EXT = /\.(png|jpe?g|webp)$/i
const MAX_BYTES = 12 * 1024 * 1024

export function isImageFile(file: File): boolean {
  return IMAGE_MIME.test(file.type || '') || IMAGE_EXT.test(file.name || '')
}

export function firstImageFromDataTransfer(dt: DataTransfer | null): File | null {
  if (!dt) return null
  const files = Array.from(dt.files ?? [])
  const file = files.find(isImageFile)
  if (file) return file
  // 有些浏览器/剪贴板 UI 在 drag 阶段只给 items，兜底再扫一遍
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind !== 'file') continue
    const f = item.getAsFile()
    if (f && isImageFile(f)) return f
  }
  return null
}

export function readImageFile(file: File): Promise<string> {
  if (!isImageFile(file)) return Promise.reject(new Error('只支持 png / jpg / webp 图片'))
  if (file.size > MAX_BYTES) return Promise.reject(new Error('图片超过 12MB，请先裁小再拖进来'))
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = String(reader.result ?? '')
      if (!dataUrl.startsWith('data:image/')) {
        reject(new Error('图片读取失败'))
        return
      }
      resolve(dataUrl)
    }
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
}

/** 统一入口：校验 + 转 dataURL + 交给主进程暂存；拖拽和显式粘贴共用 */
export async function stageDroppedImage(
  file: File,
  origin: 'drag' | 'clipboard' = 'drag'
): Promise<void> {
  const dataUrl = await readImageFile(file)
  const res = await window.petApi.stageOcrImage(dataUrl, origin)
  if (!res?.ok) throw new Error(res?.reason || '图片暂存失败')
}
