import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import sharp from 'sharp'

/**
 * 名字标签取证落盘（卡十四临时开关）。
 * 边界：只裁剪亮色块、记录颜色 / 位置 / OCR 文本；这里不写任何宝宝种类、资质、稀有度判断。
 */

const MAX_LABELS_PER_BATTLE = 12
const MAX_TOTAL_FILES = 200
const SAMPLE_DIR_NAME = 'name-samples'

type Rgba = { r: number; g: number; b: number; a: number }
type LabelCandidate = {
  side: 'left' | 'right'
  x: number
  y: number
  w: number
  h: number
  pixels: number
  colors: Rgba[]
}

export type NameEvidenceResult = {
  dir: string | null
  saved: number
  totalFiles: number
  skipped: boolean
  reason?: string
  evidenceLimit?: boolean
}

function sampleRoot(): string {
  return path.join(app.getPath('userData'), SAMPLE_DIR_NAME)
}

function countFilesRecursive(dir: string): number {
  if (!fs.existsSync(dir)) return 0
  let total = 0
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else total += 1
    }
  }
  walk(dir)
  return total
}

function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b
}

function isBrightTextPixel(r: number, g: number, b: number): boolean {
  const bright = luminance(r, g, b) >= 150
  const colorful = Math.max(r, g, b) - Math.min(r, g, b) >= 18
  return bright && (colorful || Math.min(r, g, b) >= 190)
}

function quantize(v: number): number {
  return Math.round(Math.max(0, Math.min(255, v)) / 16) * 16
}

function clusterColumns(cols: boolean[], start: number, end: number): Array<[number, number]> {
  const clusters: Array<[number, number]> = []
  let left: number | null = null
  let gap = 0
  for (let x = start; x <= end; x += 1) {
    if (cols[x]) {
      if (left === null) left = x
      gap = 0
    } else if (left !== null) {
      gap += 1
      if (gap > 3) {
        clusters.push([left, x - gap])
        left = null
        gap = 0
      }
    }
  }
  if (left !== null) clusters.push([left, end])
  return clusters.filter(([l, r]) => r - l + 1 >= 12)
}

function detectCandidates(
  raw: Buffer,
  width: number,
  height: number,
  channels: number,
  side: 'left' | 'right'
): LabelCandidate[] {
  const half = Math.floor(width / 2)
  const x0 = side === 'left' ? 0 : half
  const x1 = side === 'left' ? half - 1 : width - 1
  const rows = new Array<number>(height).fill(0)
  const cols = new Array<boolean>(width).fill(false)
  const candidates: LabelCandidate[] = []

  const pixelAt = (x: number, y: number): Rgba => {
    const idx = (y * width + x) * channels
    return {
      r: raw[idx] ?? 0,
      g: raw[idx + 1] ?? 0,
      b: raw[idx + 2] ?? 0,
      a: channels >= 4 ? raw[idx + 3] ?? 255 : 255
    }
  }

  for (let y = 0; y < height; y += 1) {
    let rowCount = 0
    for (let x = x0; x <= x1; x += 1) {
      const p = pixelAt(x, y)
      if (p.a < 40) continue
      if (isBrightTextPixel(p.r, p.g, p.b)) {
        rowCount += 1
        cols[x] = true
      }
    }
    rows[y] = rowCount
  }

  let yStart: number | null = null
  let yGap = 0
  for (let y = 0; y <= height; y += 1) {
    const active = y < height && rows[y] >= 2
    if (active) {
      if (yStart === null) yStart = y
      yGap = 0
    } else if (yStart !== null) {
      yGap += 1
      if (yGap > 2 || y === height) {
        const bandTop = yStart
        const bandBottom = y - yGap
        const clusters = clusterColumns(cols, x0, x1)
        for (const [cx0, cx1] of clusters) {
          let pixels = 0
          const colors: Rgba[] = []
          for (let yy = bandTop; yy <= bandBottom; yy += 1) {
            for (let xx = cx0; xx <= cx1; xx += 1) {
              const p = pixelAt(xx, yy)
              if (p.a >= 40 && isBrightTextPixel(p.r, p.g, p.b)) {
                pixels += 1
                colors.push(p)
              }
            }
          }
          const w = cx1 - cx0 + 1
          const h = bandBottom - bandTop + 1
          const aspect = w / Math.max(1, h)
          if (
            pixels >= 12 &&
            w >= 24 &&
            w <= 360 &&
            h >= 8 &&
            h <= 72 &&
            aspect >= 1.4 &&
            aspect <= 24
          ) {
            candidates.push({ side, x: cx0, y: bandTop, w, h, pixels, colors })
          }
        }
        yStart = null
        yGap = 0
      }
    }
  }

  return candidates.sort((a, b) => b.pixels - a.pixels).slice(0, 6)
}

function summarizeColors(colors: Rgba[]): {
  dominantColor: { r: number; g: number; b: number }
  topColors: Array<[number, number, number]>
} {
  if (colors.length === 0) {
    return { dominantColor: { r: 0, g: 0, b: 0 }, topColors: [] }
  }
  const sum = colors.reduce(
    (acc, c) => ({ r: acc.r + c.r, g: acc.g + c.g, b: acc.b + c.b }),
    { r: 0, g: 0, b: 0 }
  )
  const dominantColor = {
    r: Math.round(sum.r / colors.length),
    g: Math.round(sum.g / colors.length),
    b: Math.round(sum.b / colors.length)
  }
  const buckets = new Map<string, { count: number; color: [number, number, number] }>()
  for (const c of colors) {
    const color: [number, number, number] = [quantize(c.r), quantize(c.g), quantize(c.b)]
    const key = color.join(',')
    const bucket = buckets.get(key)
    if (bucket) bucket.count += 1
    else buckets.set(key, { count: 1, color })
  }
  const topColors = [...buckets.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map((b) => b.color)
  return { dominantColor, topColors }
}

export async function saveNameEvidence(input: {
  png: Buffer
  text: string
  sourceName: string
  recognizePng?: (png: Buffer) => Promise<string>
}): Promise<NameEvidenceResult> {
  const root = sampleRoot()
  const existing = countFilesRecursive(root)
  if (existing >= MAX_TOTAL_FILES) {
    return {
      dir: null,
      saved: 0,
      totalFiles: existing,
      skipped: true,
      reason: `名字标签样本目录已达 ${MAX_TOTAL_FILES} 个文件，停止新增`
    }
  }

  const meta = await sharp(input.png).metadata()
  const width = meta.width ?? 0
  const height = meta.height ?? 0
  if (width < 80 || height < 80) {
    return { dir: null, saved: 0, totalFiles: existing, skipped: true, reason: '截图尺寸过小' }
  }

  const raw = await sharp(input.png).raw().toBuffer({ resolveWithObject: true })
  const left = detectCandidates(raw.data, width, height, raw.info.channels, 'left')
  const right = detectCandidates(raw.data, width, height, raw.info.channels, 'right')
  const candidates = [...left, ...right].slice(0, MAX_LABELS_PER_BATTLE)

  if (candidates.length === 0) {
    return { dir: null, saved: 0, totalFiles: existing, skipped: true, reason: '未检测到亮色名字标签块' }
  }

  const stamp = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const dirName = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`
  const dir = path.join(root, dirName)
  fs.mkdirSync(dir, { recursive: true })

  const indexLines: string[] = []
  let saved = 0
  let evidenceLimit = false
  for (const candidate of candidates) {
    if (existing + saved >= MAX_TOTAL_FILES) {
      evidenceLimit = true
      break
    }
    const fileName = `label_${String(saved + 1).padStart(2, '0')}.png`
    const filePath = path.join(dir, fileName)
    await sharp(input.png)
      .extract({ left: candidate.x, top: candidate.y, width: candidate.w, height: candidate.h })
      .png()
      .toFile(filePath)

    const { dominantColor, topColors } = summarizeColors(candidate.colors)
    let ocrText = ''
    if (input.recognizePng) {
      try {
        ocrText = (await input.recognizePng(await sharp(filePath).png().toBuffer())).trim()
      } catch {
        ocrText = ''
      }
    }

    const record = {
      file: fileName,
      side: candidate.side,
      bbox: [candidate.x, candidate.y, candidate.w, candidate.h],
      dominantColor,
      topColors,
      ocrText: ocrText.slice(0, 40)
    }
    indexLines.push(JSON.stringify(record))
    saved += 1
  }

  fs.writeFileSync(path.join(dir, 'index.jsonl'), `${indexLines.join('\n')}\n`, 'utf8')
  return { dir, saved, totalFiles: countFilesRecursive(root), skipped: false, evidenceLimit }
}
