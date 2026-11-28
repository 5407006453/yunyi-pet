/**
 * 外部截图（剪贴板 / 拖拽）的内存暂存区。
 *
 * 红线：外部图片只在主进程内存里待一次识别，不落盘、不进缓存目录；
 * OCR 入口取走（take）后立刻置空，窗口关闭 / 换来源时也会 clear。
 * 系统剪贴板由 clipboardOcr 在确认暂存成功后清空；拖拽的源文件属于用户本人，不动。
 */
import sharp from 'sharp'

export type OcrImageOrigin = 'clipboard' | 'drag'

export type StagedOcrImage = {
  buffer: Buffer
  preview: string
  width: number
  height: number
  origin: OcrImageOrigin
  receivedAt: number
}

export type StagedOcrImageMeta = {
  preview: string
  width: number
  height: number
  origin: OcrImageOrigin
}

const DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i
const MAX_IMAGE_BYTES = 12 * 1024 * 1024
const PREVIEW_MAX_W = 900
const PREVIEW_MAX_H = 620
const MIN_EDGE = 24

let staged: StagedOcrImage | null = null

function metaOf(image: StagedOcrImage): StagedOcrImageMeta {
  return {
    preview: image.preview,
    width: image.width,
    height: image.height,
    origin: image.origin
  }
}

async function buildPreview(buffer: Buffer): Promise<Buffer> {
  return sharp(buffer)
    .rotate()
    .resize({ width: PREVIEW_MAX_W, height: PREVIEW_MAX_H, fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer()
}

/**
 * 接收任何来源的图片 Buffer（剪贴板 nativeImage / 渲染层 dataURL 都走这里）。
 * 返回 null 表示不是可用图片或超限，调用方必须给出可见失败原因。
 */
export async function stageImageBuffer(
  buffer: Buffer,
  origin: OcrImageOrigin
): Promise<StagedOcrImageMeta | { error: string }> {
  if (!Buffer.isBuffer(buffer) || buffer.length < 64) return { error: '图片内容为空' }
  if (buffer.length > MAX_IMAGE_BYTES) return { error: '图片超过 12MB，请先裁小再识别' }

  try {
    const meta = await sharp(buffer).metadata()
    const width = Number(meta.width ?? 0)
    const height = Number(meta.height ?? 0)
    if (width < MIN_EDGE || height < MIN_EDGE) return { error: '图片尺寸太小，无法识别' }

    const previewBuf = await buildPreview(buffer)
    clearStagedOcrImage()
    staged = {
      buffer,
      preview: `data:image/png;base64,${previewBuf.toString('base64')}`,
      width,
      height,
      origin,
      receivedAt: Date.now()
    }
    return metaOf(staged)
  } catch (err) {
    return { error: `图片解码失败：${(err as Error)?.message ?? String(err)}` }
  }
}

/** 渲染层 FileReader / 剪贴板 dataURL 的统一入口 */
export async function stageImageDataUrl(
  dataUrl: string,
  origin: OcrImageOrigin
): Promise<StagedOcrImageMeta | { error: string }> {
  if (typeof dataUrl !== 'string' || dataUrl.length > MAX_IMAGE_BYTES * 2) {
    return { error: '图片数据为空或超过 12MB' }
  }
  const match = DATA_URL_RE.exec(dataUrl.trim())
  if (!match) return { error: '只支持 png / jpg / webp 图片' }
  const base64 = match[2].replace(/\s+/g, '')
  if (base64.length === 0) return { error: '图片内容为空' }
  let buffer: Buffer
  try {
    buffer = Buffer.from(base64, 'base64')
  } catch {
    return { error: '图片 base64 解码失败' }
  }
  return stageImageBuffer(buffer, origin)
}

/** OCR 入口一次性取走；取走后立刻从内存释放 */
export function takeStagedOcrImage(): StagedOcrImage | null {
  const current = staged
  staged = null
  return current
}

export function peekStagedOcrImage(): StagedOcrImageMeta | null {
  return staged ? metaOf(staged) : null
}

export function hasStagedOcrImage(): boolean {
  return staged !== null
}

export function clearStagedOcrImage(): void {
  if (!staged) return
  // 明确断开引用，让 GC 尽早回收大图
  staged.buffer = Buffer.alloc(0)
  staged = null
}
