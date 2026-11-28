/**
 * 卡十六 · 静态图识别调试入口（仅开发机可用）。
 *
 * 门控：必须显式设 `YUNYI_OCR_FILE_SOURCE=1` 才注册/返回任何调试信息；
 * 打包版没有这个环境变量时，主进程直接返回 null，渲染层走条件渲染（不是 display:none）。
 *
 * 调试文案全部从这里下发，渲染层只负责渲染拿到的对象，
 * 这样渲染层产物里不会出现调试条文案（打包态可 grep 验证）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { getSetting } from './store/wasmSqlite'
import { ocrOnce } from './ocr'

const FILE_SOURCE_FLAG = '1'

export function isOcrFileDebugEnabled(): boolean {
  return String(process.env.YUNYI_OCR_FILE_SOURCE ?? '').trim() === FILE_SOURCE_FLAG
}

export type OcrFileDebugConfig = {
  title: string
  placeholder: string
  button: string
  hint: string
  ariaLabel: string
}

/** 未设环境变量时返回 null：渲染层据此整块不渲染 */
export function getOcrFileDebugConfig(): OcrFileDebugConfig | null {
  if (!isOcrFileDebugEnabled()) return null
  return {
    title: '调试：从图片文件识别一次',
    placeholder: '例如 G:\\截图\\宝宝.png（本机绝对路径）',
    button: '识别这张图片文件',
    hint: '仅开发调试：走 file: 截源单次识别，结果只回显、不改监控配置、不写入库存。',
    ariaLabel: '图片文件绝对路径（仅调试）'
  }
}

export type OcrFileDebugResult = {
  ok: boolean
  reason?: string
  matched?: boolean
  keyword?: string | null
  group?: string | null
  confidence?: number | null
  textHead?: string
  engine?: string | null
  sourcePath?: string
}

function appendLog(file: string, line: string): void {
  try {
    fs.appendFileSync(file, `${line}\n`, 'utf8')
  } catch {
    // 日志失败不影响识别结果
  }
}

export async function runOcrFileDebug(filePath: unknown): Promise<OcrFileDebugResult> {
  if (!isOcrFileDebugEnabled()) {
    return { ok: false, reason: '调试入口未启用（未设 YUNYI_OCR_FILE_SOURCE=1）' }
  }
  const raw = typeof filePath === 'string' ? filePath.trim() : ''
  if (!raw) return { ok: false, reason: '请先填图片绝对路径' }
  if (raw.length > 500) return { ok: false, reason: '路径过长' }
  const abs = path.resolve(raw)
  if (!fs.existsSync(abs)) return { ok: false, reason: `文件不存在：${abs}` }
  const stat = fs.statSync(abs)
  if (!stat.isFile()) return { ok: false, reason: `不是文件：${abs}` }
  if (!/\.(png|jpg|jpeg|bmp|webp)$/i.test(abs)) {
    return { ok: false, reason: '只支持 png / jpg / jpeg / bmp / webp' }
  }

  const groupsText = getSetting('ocr_groups')?.trim() || '宝宝=宝宝'
  try {
    const result = await ocrOnce({
      sourceId: `file:${abs}`,
      sourceName: '调试图片',
      groupsText,
      region: { x: 0, y: 0, w: 1, h: 1 },
      intervalMs: 1500
    })
    const match = result.match
    const textHead = String(result.status.lastText ?? '').slice(0, 200)
    const payload = {
      at: new Date().toISOString(),
      sourcePath: abs,
      region: '0,0,1,1',
      groups: groupsText.replace(/\r?\n/g, ' / '),
      matched: Boolean(match),
      group: match?.group ?? null,
      keyword: match?.alias ?? null,
      confidence: result.status.lastConfidence ?? null,
      engine: result.status.engine ?? null,
      textHead
    }
    const line = `[ocr-file-debug] ${JSON.stringify(payload)}`
    console.log(line)
    appendLog(path.join(app.getPath('userData'), 'ocr-file-debug.log'), line)
    return {
      ok: true,
      matched: Boolean(match),
      keyword: match?.alias ?? null,
      group: match?.group ?? null,
      confidence: result.status.lastConfidence ?? null,
      textHead,
      engine: result.status.engine ?? null,
      sourcePath: abs
    }
  } catch (err) {
    const reason = (err as Error)?.message ?? String(err)
    const line = `[ocr-file-debug] ${JSON.stringify({ at: new Date().toISOString(), sourcePath: abs, ok: false, reason })}`
    console.log(line)
    appendLog(path.join(app.getPath('userData'), 'ocr-file-debug.log'), line)
    return { ok: false, reason }
  }
}
