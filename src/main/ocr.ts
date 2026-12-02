import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { promisify } from 'node:util'
import readline from 'node:readline'
import crypto from 'node:crypto'
import { app, desktopCapturer, screen } from 'electron'
import sharp from 'sharp'
import Tesseract from 'tesseract.js'
import { getSetting, setSetting } from './store/wasmSqlite'
import { getPetWindow } from './window'
import { getSettingsWindow } from './settingsWindow'
import {
  compactText,
  findKeywordMatch,
  findKeywordMatches,
  normalizeOcrFengyaoAlertStyle,
  OCR_FENGYAO_ALERT_STYLE_KEY,
  parseKeywordGroups,
  type OcrItemShotResult,
  type OcrKeywordGroup,
  type OcrMatch,
  type OcrMemory,
  type OcrMonitoredWindow,
  type OcrPreview,
  type OcrRegion,
  type OcrStartInput,
  type OcrStatus,
  type OcrWindowInfo
} from '../shared/ocr'
import { defaultFengyaoGroups } from '../shared/ocrLocations'
import { getQuickEntryWindow } from './quickEntryWindow'
import { takeStagedOcrImage } from './ocrImageStage'
import { readClipboardOcrImage } from './clipboardOcr'
import { captureGameWindow } from './gameWindowCapture'
import { saveNameEvidence } from './nameEvidence'
import {
  broadcastItemForMatch,
  buildMergedPhrase,
  cooldownKeysForItem,
  isInCooldown,
  mergeBroadcastItems,
  sceneForMatch,
  sortBroadcastItems,
  type BroadcastItem
} from './ocrBroadcast'
import type { OcrItemSource } from '../shared/parse/ocrItem'

const KEY_SOURCE = 'ocr_source_id'
const KEY_SOURCE_NAME = 'ocr_source_name'
const KEY_REGION = 'ocr_region'
const KEY_GROUPS = 'ocr_groups'
const KEY_INTERVAL = 'ocr_interval_ms'
const KEY_SCOPE = 'ocr_monitor_scope'
const KEY_BACKGROUND = 'ocr_background_broadcast'
const KEY_NAME_EVIDENCE = 'ocr_name_evidence'
const KEY_SOURCE_TYPE = 'ocr_source_type'
const KEY_MONITORED_WINDOWS = 'ocr_monitored_windows'

/**
 * 从受限启动环境继承来的 PATH 可能没有 System32，直接写 powershell.exe 会 ENOENT。
 * 优先用系统绝对路径，找不到再退回命令名。
 */
function resolvePowerShell(): string {
  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
  const candidates = [
    path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    path.join(root, 'SysWOW64', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  ]
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      // 继续下一个候选
    }
  }
  return 'powershell.exe'
}

const POWERSHELL_EXE = resolvePowerShell()

const DEFAULT_GROUPS = defaultFengyaoGroups('time')
const DEFAULT_INTERVAL = 1500
const MIN_INTERVAL = 500
const MAX_INTERVAL = 10000
const MATCH_COOLDOWN_MS = 5000

/** 每次出队时读一次设置，设置页切换后下一批立即生效；默认地点播报。 */
function currentFengyaoAlertStyle() {
  return normalizeOcrFengyaoAlertStyle(getSetting(OCR_FENGYAO_ALERT_STYLE_KEY))
}

let monitorTimer: ReturnType<typeof setTimeout> | null = null
let monitorTickStartedAt = 0
let workerPromise: Promise<Tesseract.Worker> | null = null
let busy = false
const lastBroadcastAt = new Map<string, number>()
const broadcastQueue = new Map<string, { items: BroadcastItem[]; timer: ReturnType<typeof setTimeout> | null }>()
const BROADCAST_WINDOW_MS = 2_000
let frameLines: string[] = []
let lastFrameHash = ''
let staleFrameCount = 0

function frameLineKey(line: string): string {
  return line
    .replace(/\s+/g, '')
    .replace(/[^\u4e00-\u9fa5\u3400-\u4dbfA-Za-z0-9]/g, '')
}

// 只把“这一帧新出现的行”送去匹配关键词。
// 游戏聊天不滚动时，上一帧的关键词仍停在画面里，若不这样做会每 5 秒重复播报。
function takeFreshFrameText(text: string): string {
  const current = String(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => frameLineKey(line).length >= 2)
  const currentKeys = current.map(frameLineKey)
  const previous = new Set(frameLines)
  const fresh = current.filter((_, index) => !previous.has(currentKeys[index]))
  frameLines = currentKeys
  return fresh.join('\n')
}

let status: OcrStatus = {
  running: false,
  sourceId: null,
  sourceName: '',
  region: null,
  groups: parseKeywordGroups(DEFAULT_GROUPS),
  intervalMs: DEFAULT_INTERVAL,
  scans: 0,
  skipped: 0,
  lastAt: null,
  lastDurationMs: null,
  lastConfidence: null,
  lastText: '',
  lastMatch: null,
  error: null,
  engine: null,
  memory: readMemory(),
  scope: 'single',
  backgroundBroadcast: false,
  nameEvidence: false,
  monitoredWindows: [],
  evidenceMsg: null
}

function readMemory(): OcrMemory {
  const m = process.memoryUsage()
  const total = os.totalmem()
  return {
    rssMB: Math.round((m.rss / 1024 / 1024) * 10) / 10,
    heapMB: Math.round((m.heapUsed / 1024 / 1024) * 10) / 10,
    systemTotalMB: Math.round(total / 1024 / 1024),
    systemPercent: Math.round((m.rss / total) * 1000) / 10
  }
}

function snapshot(): OcrStatus {
  status.memory = readMemory()
  return { ...status, groups: [...status.groups] }
}

function emitStatus(): void {
  const win = getSettingsWindow()
  if (win && !win.isDestroyed()) win.webContents.send('ocr:update', snapshot())
}

function emitError(message: string): void {
  status.error = message
  emitStatus()
}

function clampRegion(region: unknown): OcrRegion | null {
  if (!region || typeof region !== 'object') return null
  const r = region as Partial<OcrRegion>
  const nums = [r.x, r.y, r.w, r.h].map((n) => Number(n))
  if (nums.some((n) => !Number.isFinite(n))) return null
  const [x, y, w, h] = nums
  if (w <= 0.01 || h <= 0.01) return null
  return {
    x: Math.max(0, Math.min(1, x)),
    y: Math.max(0, Math.min(1, y)),
    w: Math.max(0.01, Math.min(1 - Math.max(0, Math.min(1, x)), w)),
    h: Math.max(0.01, Math.min(1 - Math.max(0, Math.min(1, y)), h))
  }
}

function parseInterval(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_INTERVAL
  return Math.max(MIN_INTERVAL, Math.min(MAX_INTERVAL, Math.round(n)))
}

function parseScope(value: unknown): 'single' | 'multi' {
  return value === 'multi' ? 'multi' : 'single'
}

function parseBool(value: unknown): boolean {
  return value === true || value === '1' || value === 'true'
}

function cleanMonitoredWindows(value: unknown): OcrMonitoredWindow[] {
  if (!Array.isArray(value)) return []
  const result: OcrMonitoredWindow[] = []
  for (const item of value) {
    const row = (item ?? {}) as Partial<OcrMonitoredWindow>
    const sourceId = typeof row.sourceId === 'string' ? row.sourceId.slice(0, 200) : ''
    const sourceName = typeof row.sourceName === 'string' ? row.sourceName.slice(0, 200) : ''
    if (!sourceId) continue
    result.push({
      sourceId,
      sourceName,
      kind: row.kind,
      memoryMB: Number.isFinite(Number(row.memoryMB)) ? Number(row.memoryMB) : 0
    })
  }
  return result.slice(0, 8)
}

function loadConfig(): void {
  const sourceId = getSetting(KEY_SOURCE)
  const sourceName = getSetting(KEY_SOURCE_NAME)
  const regionRaw = getSetting(KEY_REGION)
  const groupsRaw = getSetting(KEY_GROUPS)
  const intervalRaw = getSetting(KEY_INTERVAL)

  status.sourceId = sourceId || null
  status.sourceName = sourceName || ''
  if (regionRaw) {
    try {
      status.region = clampRegion(JSON.parse(regionRaw))
    } catch {
      status.region = null
    }
  }
  status.groups = parseKeywordGroups(groupsRaw || DEFAULT_GROUPS)
  status.intervalMs = parseInterval(intervalRaw)
  status.scope = parseScope(getSetting(KEY_SCOPE))
  status.backgroundBroadcast = parseBool(getSetting(KEY_BACKGROUND))
  status.nameEvidence = parseBool(getSetting(KEY_NAME_EVIDENCE))
  const monitoredRaw = getSetting(KEY_MONITORED_WINDOWS)
  try {
    status.monitoredWindows = cleanMonitoredWindows(monitoredRaw ? JSON.parse(monitoredRaw) : [])
  } catch {
    status.monitoredWindows = []
  }
}

function saveConfig(input: OcrStartInput): void {
  setSetting(KEY_SOURCE, input.sourceId.slice(0, 200))
  setSetting(KEY_SOURCE_NAME, input.sourceName.slice(0, 200))
  setSetting(KEY_REGION, JSON.stringify(input.region))
  setSetting(KEY_GROUPS, input.groupsText.slice(0, 4096))
  setSetting(KEY_INTERVAL, String(parseInterval(input.intervalMs)))
  setSetting(KEY_SCOPE, parseScope(input.scope))
  setSetting(KEY_BACKGROUND, parseBool(input.backgroundBroadcast) ? '1' : '0')
  setSetting(KEY_NAME_EVIDENCE, parseBool(input.nameEvidence) ? '1' : '0')
  setSetting(KEY_MONITORED_WINDOWS, JSON.stringify(cleanMonitoredWindows(input.monitoredWindows)))
}

function captureSize(): { width: number; height: number } {
  try {
    const d = screen.getPrimaryDisplay()
    // 所有窗口都会按这个上限生成缩略图。上限越大，内存和拷贝开销越高；
    // 1600×1200 对 1280×960 的聊天字仍然够用，同时明显低于 2560×1440。
    const width = Math.min(1600, Math.round(d.size.width * d.scaleFactor))
    const height = Math.min(1200, Math.round(d.size.height * d.scaleFactor))
    return { width: Math.max(640, width), height: Math.max(480, height) }
  } catch {
    return { width: 1280, height: 960 }
  }
}

/* ------------------------------------------------------------------ *
 * Windows 原生窗口兜底
 *
 * 梦幻西游的聊天窗口是游戏进程单独建的 XYWZ_CHAT 顶层窗口。
 * Electron desktopCapturer 只返回普通窗口，会漏掉这种工具窗口；
 * 这里用系统 EnumWindows 补上，再按窗口矩形从整屏截图里裁出来。
 * ------------------------------------------------------------------ */

type NativeWindowInfo = {
  hwnd: string
  className: string
  title: string
  left: number
  top: number
  width: number
  height: number
}

const execFileAsync = promisify(execFile)
let nativeWindowCache: { at: number; list: NativeWindowInfo[] } | null = null
/** 游戏重启后 hwnd 会变；旧 id 映射到本次会话里找到的聊天窗，避免每轮都重新扫描 3 秒 */
const nativeHwndAlias = new Map<string, string>()
const NATIVE_CACHE_TTL_MS = 30_000

const NATIVE_WINDOW_SCRIPT = `
$ErrorActionPreference = 'Stop'
$code = @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public class NativeWinScan {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumProc cb, IntPtr lp);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

  public struct RECT { public int Left, Top, Right, Bottom; }

  public static string[] List() {
    var result = new List<string>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd) || IsIconic(hWnd)) return true;

      var title = new StringBuilder(512);
      GetWindowText(hWnd, title, title.Capacity);
      var cls = new StringBuilder(256);
      GetClassName(hWnd, cls, cls.Capacity);

      var t = title.ToString();
      var c = cls.ToString();
      if (c != "XYWZ_CHAT" && !t.Contains("聊天窗口")) return true;

      RECT r;
      if (!GetWindowRect(hWnd, out r)) return true;
      var w = r.Right - r.Left;
      var h = r.Bottom - r.Top;
      if (w < 200 || h < 200) return true;

      result.Add(string.Format("{0}|{1}|{2}|{3}|{4}|{5}|{6}", hWnd.ToInt64(), c, t, r.Left, r.Top, w, h));
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }
}
'@
Add-Type -TypeDefinition $code
[NativeWinScan]::List()
`

async function scanNativeWindows(force = false): Promise<NativeWindowInfo[]> {
  if (!force && nativeWindowCache && Date.now() - nativeWindowCache.at < NATIVE_CACHE_TTL_MS) {
    return nativeWindowCache.list
  }
  try {
    const encoded = Buffer.from(NATIVE_WINDOW_SCRIPT, 'utf16le').toString('base64')
    const { stdout } = await execFileAsync(
      POWERSHELL_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 6000, maxBuffer: 2 * 1024 * 1024 }
    )
    const list = String(stdout ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [hwnd, className, title, left, top, width, height] = line.split('|')
        return {
          hwnd,
          className,
          title,
          left: Number(left),
          top: Number(top),
          width: Number(width),
          height: Number(height)
        }
      })
      .filter((w) => w.hwnd && Number.isFinite(w.left) && Number.isFinite(w.top) && w.width > 200 && w.height > 200)

    nativeWindowCache = { at: Date.now(), list }
    console.log('[ocr] native scan:', JSON.stringify(list))
    return list
  } catch (err) {
    console.log('[ocr] native window scan failed:', (err as Error)?.message ?? String(err))
    nativeWindowCache = { at: Date.now(), list: nativeWindowCache?.list ?? [] }
    return nativeWindowCache.list
  }
}

async function getNativeWindow(hwnd: string): Promise<NativeWindowInfo> {
  const target = nativeHwndAlias.get(hwnd) ?? hwnd
  const cached = nativeWindowCache?.list.find((w) => w.hwnd === target)
  if (cached) return cached
  const list = await scanNativeWindows(false)
  const found = list.find((w) => w.hwnd === target)
  if (!found) {
    // 游戏重启/聊天窗重开后 hwnd 会变；保存的 native:<旧hwnd> 不能直接作废。
    // 只要当前还能扫到独立聊天窗，就自动落到最新窗口，避免预览空白、识别不到内容。
    const fallback = list[0]
    if (fallback) {
      console.log('[ocr] native hwnd changed, fallback:', hwnd, '->', fallback.hwnd)
      nativeHwndAlias.set(hwnd, fallback.hwnd)
      try {
        setSetting(KEY_SOURCE, `native:${fallback.hwnd}`)
      } catch {
        // 设置写入失败不影响本次识别
      }
      return fallback
    }
    throw new Error('找不到游戏聊天窗口，可能已经关闭或最小化了')
  }
  return found
}

async function captureScreenDisplay(display: Electron.Display): Promise<Buffer> {
  const width = Math.max(640, Math.round(display.bounds.width * display.scaleFactor))
  const height = Math.max(480, Math.round(display.bounds.height * display.scaleFactor))
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width, height },
    fetchWindowIcons: false
  })
  const source =
    sources.find((s) => String(s.display_id) === String(display.id)) ??
    sources.find((s) => s.name === display.label) ??
    sources[0]
  if (!source) throw new Error('找不到屏幕截图源')
  if (source.thumbnail.isEmpty()) throw new Error('屏幕截图为空')
  return source.thumbnail.toPNG()
}

/** 聊天窗口可能被浏览器/豆包盖住；截图前把它抬到普通窗口最上层，不抢焦点 */
async function raiseNativeWindow(hwnd: string): Promise<void> {
  const script = `
$ErrorActionPreference = 'Stop'
$code = @'
using System;
using System.Runtime.InteropServices;

public class NativeRaise {
  [DllImport("user32.dll")]
  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint flags);

  public static bool Raise(long h) {
    // HWND_TOP=0, SWP_NOSIZE|SWP_NOMOVE|SWP_NOACTIVATE|SWP_SHOWWINDOW
    return SetWindowPos(new IntPtr(h), IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0040);
  }
}
'@
Add-Type -TypeDefinition $code
[NativeRaise]::Raise(${hwnd})
`
  try {
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    await execFileAsync(
      POWERSHELL_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 3000, maxBuffer: 1024 * 1024 }
    )
    // 给 DWM 一点时间把窗口真正画到前台
    await new Promise((resolve) => setTimeout(resolve, 180))
  } catch (err) {
    console.log('[ocr] native raise failed:', (err as Error)?.message ?? String(err))
  }
}

async function captureNativeWindow(hwnd: string): Promise<Buffer> {
  const win = await getNativeWindow(hwnd)
  await raiseNativeWindow(win.hwnd)
  const display = screen.getDisplayMatching({
    x: win.left,
    y: win.top,
    width: win.width,
    height: win.height
  })
  const screenPng = await captureScreenDisplay(display)
  const meta = await sharp(screenPng).metadata()
  const imageW = meta.width ?? 0
  const imageH = meta.height ?? 0
  if (imageW <= 0 || imageH <= 0) throw new Error('屏幕截图尺寸无效')

  const scaleX = imageW / display.bounds.width
  const scaleY = imageH / display.bounds.height
  const left = Math.max(0, Math.round((win.left - display.bounds.x) * scaleX))
  const top = Math.max(0, Math.round((win.top - display.bounds.y) * scaleY))
  const width = Math.min(imageW - left, Math.max(2, Math.round(win.width * scaleX)))
  const height = Math.min(imageH - top, Math.max(2, Math.round(win.height * scaleY)))
  if (width <= 2 || height <= 2) throw new Error('聊天窗口截图尺寸无效')

  return sharp(screenPng)
    .extract({ left, top, width, height })
    .png()
    .toBuffer()
}

async function captureScreenSource(sourceId: string): Promise<Buffer> {
  let width = 1600
  let height = 1200
  try {
    for (const d of screen.getAllDisplays()) {
      width = Math.max(width, Math.round(d.bounds.width * d.scaleFactor))
      height = Math.max(height, Math.round(d.bounds.height * d.scaleFactor))
    }
  } catch {
    // 保留保守尺寸
  }
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width, height },
    fetchWindowIcons: false
  })
  const source = sources.find((s) => s.id === sourceId)
  if (!source) throw new Error('找不到这个屏幕截图源')
  if (source.thumbnail.isEmpty()) throw new Error('屏幕截图为空')
  return source.thumbnail.toPNG()
}

export function initOcr(): void {
  loadConfig()
  // 提前把 Windows OCR 常驻进程拉起来，第一次“识别一次”就不用再等约 3 秒启动。
  void ensureWinOcr().catch((err) => {
    console.log('[ocr] Windows OCR prewarm failed:', (err as Error)?.message ?? String(err))
  })
  // 同时预热一次原生窗口列表；否则第一次点“识别一次”要先花约 3 秒扫描窗口。
  setTimeout(() => {
    void scanNativeWindows(true).catch(() => {
      // 游戏没开时扫描失败属正常
    })
  }, 1500)
}

export async function listOcrWindows(): Promise<OcrWindowInfo[]> {
  const [windowSources, screenSources, nativeWindows] = await Promise.all([
    desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 360, height: 220 },
      fetchWindowIcons: true
    }),
    desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 360, height: 220 },
      fetchWindowIcons: false
    }),
    scanNativeWindows()
  ])

  const screens: OcrWindowInfo[] = screenSources.map((s) => ({
    id: s.id,
    name: `整个屏幕（可框独立聊天窗口/摊位）`,
    thumbnail: s.thumbnail.toDataURL(),
    kind: 'screen'
  }))

  const windows: OcrWindowInfo[] = windowSources
    .filter((s) => {
      const name = s.name || ''
      return (
        name &&
        !name.includes('云驿灵宠') &&
        !name.includes('云驿灵宠 · 设置') &&
        !name.includes('梦幻西游 聊天窗口') &&
        !name.includes('梦幻云驿阁')
      )
    })
    .map((s) => ({
      id: s.id,
      name: s.name.includes('梦幻西游')
        ? '梦幻西游 游戏主窗口（含任务追踪栏）'
        : s.name,
      thumbnail: s.thumbnail.toDataURL(),
      kind: 'window' as const
    }))

  const nativeEntries: OcrWindowInfo[] = []
  for (const win of nativeWindows) {
    try {
      const png = await captureNativeWindow(win.hwnd)
      const thumb = await sharp(png).resize({ width: 180, fit: 'inside' }).png().toBuffer()
      nativeEntries.push({
        id: `native:${win.hwnd}`,
        name: '梦幻西游 聊天窗口（独立窗口）',
        thumbnail: `data:image/png;base64,${thumb.toString('base64')}`,
        kind: 'native'
      })
    } catch (err) {
      console.log('[ocr] native chat thumbnail failed:', (err as Error)?.message ?? String(err))
    }
  }

  return [...nativeEntries, ...screens, ...windows]
}

async function captureWindow(sourceId: string): Promise<Buffer> {
  if (sourceId.startsWith('file:')) {
    // 调试入口（2026-11-26 实测静止帧闸门时引入）：默认关闭。
    // 打包版不应存在「按任意本机路径读图并 OCR」的入口，只在显式设置
    // YUNYI_OCR_FILE_SOURCE=1 的调试环境放行。
    if (String(process.env.YUNYI_OCR_FILE_SOURCE || '').trim() !== '1') {
      throw new Error('file: 截源未开启（需在调试环境设置 YUNYI_OCR_FILE_SOURCE=1）')
    }
    return fs.readFileSync(sourceId.slice('file:'.length))
  }
  if (sourceId.startsWith('native:')) {
    return captureNativeWindow(sourceId.slice('native:'.length))
  }
  if (sourceId.startsWith('screen:')) {
    return captureScreenSource(sourceId)
  }

  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: captureSize(),
    fetchWindowIcons: false
  })
  const source = sources.find((s) => s.id === sourceId)
  if (!source) throw new Error('找不到这个窗口，可能已经关闭或最小化了')
  const image = source.thumbnail
  if (image.isEmpty()) throw new Error('窗口截图为空，可能已经最小化')
  return image.toPNG()
}

export async function previewOcrWindow(sourceId: string): Promise<OcrPreview> {
  const png = await captureWindow(sourceId)
  const meta = await sharp(png).metadata()
  return {
    dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    width: meta.width ?? 0,
    height: meta.height ?? 0
  }
}

/* ------------------------------------------------------------------ *
 * 物品截图识别（只截游戏窗口，不再默认抓整块桌面）
 *
 * 顺序：游戏窗口 → 剪贴板图片 → 带明确提示的全屏兜底。
 * 截图前把速记窗透明化，避免把自己的 UI 拍进去。
 * ------------------------------------------------------------------ */

/** 速记框透明化，给 DWM 一帧时间把窗口真正隐去，再执行 capture */
async function withQuickHidden<T>(fn: () => Promise<T>): Promise<T> {
  const quick = getQuickEntryWindow()
  let faded = false
  try {
    if (quick && !quick.isDestroyed() && quick.isVisible()) {
      quick.setOpacity(0)
      faded = true
      await new Promise((resolve) => setTimeout(resolve, 180))
    }
    return await fn()
  } finally {
    if (faded && quick && !quick.isDestroyed()) {
      try {
        quick.setOpacity(1)
      } catch {
        // 窗口已经销毁就忽略
      }
    }
  }
}

async function captureItemFullScreen(): Promise<Buffer> {
  return withQuickHidden(() => captureScreenDisplay(screen.getPrimaryDisplay()))
}

/** 截图识别取图：明确返回“这次到底截了什么”，界面据此决定是否自动回填 */
async function captureForItemShot(staged: ReturnType<typeof takeStagedOcrImage>): Promise<{
  png: Buffer
  capture: 'game' | 'clipboard' | 'drag' | 'fullscreen'
  targetTitle?: string
  warning?: string
}> {
  if (staged) {
    return {
      png: staged.buffer,
      capture: staged.origin === 'drag' ? 'drag' : 'clipboard',
      targetTitle: staged.origin === 'drag' ? '拖拽图片' : '剪贴板图片'
    }
  }

  const game = await withQuickHidden(() => captureGameWindow())
  if (game) {
    return { png: game.buffer, capture: 'game', targetTitle: game.title }
  }

  // 没有游戏窗口：先试剪贴板里的图片（微信/QQ 截图后按按钮也能接上）
  const fromClipboard = await readClipboardOcrImage()
  if (fromClipboard) {
    return {
      png: fromClipboard.buffer,
      capture: 'clipboard',
      targetTitle: `剪贴板图片 ${fromClipboard.width}×${fromClipboard.height}`
    }
  }

  // 最后才是全屏兜底；结果不会自动填进输入框，界面必须显式提示
  const png = await captureItemFullScreen()
  return {
    png,
    capture: 'fullscreen',
    warning: '没有找到梦幻西游窗口，已退回全屏截图；请核对识别结果后再入账。'
  }
}

async function mockItemPreview(): Promise<OcrPreview> {
  const mockPath = process.env.YUNYI_OCR_ITEM_MOCK_IMAGE
  if (mockPath) {
    try {
      const png = fs.readFileSync(mockPath)
      const meta = await sharp(png).metadata()
      return {
        dataUrl: `data:image/png;base64,${png.toString('base64')}`,
        width: meta.width ?? 0,
        height: meta.height ?? 0
      }
    } catch {
      // 落回空预览
    }
  }
  return { dataUrl: '', width: 0, height: 0 }
}

/** 外部图片（剪贴板/拖拽）的 OCR 预览：保留原图色彩，最大边 1200，避免确认卡塞进大图 */
async function previewForOcr(png: Buffer): Promise<OcrPreview> {
  try {
    const previewBuf = await sharp(png)
      .rotate()
      .resize({ width: 1200, height: 900, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer()
    const meta = await sharp(previewBuf).metadata()
    return {
      dataUrl: `data:image/png;base64,${previewBuf.toString('base64')}`,
      width: meta.width ?? 0,
      height: meta.height ?? 0
    }
  } catch {
    return { dataUrl: '', width: 0, height: 0 }
  }
}

/**
 * 物品截图识别入口：只截游戏窗口，失败才剪贴板 / 全屏兜底。
 * 没有真实游戏截图时，可用 YUNYI_OCR_ITEM_MOCK_TEXT / _IMAGE 做 UI 状态机演示。
 */
export async function ocrItemShot(_source?: OcrItemSource): Promise<OcrItemShotResult> {
  const staged = takeStagedOcrImage()

  const mockText = process.env.YUNYI_OCR_ITEM_MOCK_TEXT
  if (typeof mockText === 'string' && mockText.length > 0) {
    return {
      text: mockText,
      preview: staged ? await previewForOcr(staged.buffer) : await mockItemPreview(),
      engine: 'mock',
      durationMs: 0,
      capture: staged ? (staged.origin === 'drag' ? 'drag' : 'clipboard') : 'game',
      targetTitle: 'mock'
    }
  }

  const t0 = Date.now()
  const source = await captureForItemShot(staged)
  const png = source.png
  const meta = await sharp(png).metadata()
  const width = meta.width ?? 0
  const height = meta.height ?? 0
  if (width <= 0 || height <= 0) throw new Error('截图尺寸无效')

  // 物品图标是彩色的，但 OCR 只认字；灰度 + 归一化能压掉背包底纹和图标边缘。
  const crop = await sharp(png).grayscale().normalize().sharpen().png().toBuffer()
  const preview: OcrPreview = staged
    ? await previewForOcr(staged.buffer)
    : {
        dataUrl: `data:image/png;base64,${crop.toString('base64')}`,
        width,
        height
      }

  const base = {
    preview,
    capture: source.capture,
    targetTitle: source.targetTitle,
    warning: source.warning
  }

  try {
    const fast = await recognizeWithWinOcr(crop)
    return {
      ...base,
      text: normalizeWinOcrText(fast.text),
      engine: 'windows',
      durationMs: Date.now() - t0
    }
  } catch (err) {
    console.log('[ocr] item Windows OCR fallback:', (err as Error)?.message ?? String(err))
  }

  const worker = await getWorker()
  try {
    const result = await worker.recognize(crop)
    return {
      ...base,
      text: String(result.data.text ?? ''),
      engine: 'tesseract',
      durationMs: Date.now() - t0
    }
  } finally {
    await releaseWorker()
  }
}

function resolveTessdataPath(): string {
  const candidates = [
    path.join(app.getAppPath(), 'node_modules', '@tesseract.js-data', 'chi_sim', '4.0.0'),
    path.join(process.resourcesPath ?? '', 'tessdata'),
    path.join(app.getAppPath(), 'resources', 'tessdata'),
    path.join(__dirname, '..', '..', 'node_modules', '@tesseract.js-data', 'chi_sim', '4.0.0')
  ]
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(path.join(p, 'chi_sim.traineddata.gz'))) return p
    } catch {
      // 继续找
    }
  }
  throw new Error('找不到本地中文 OCR 训练数据 chi_sim.traineddata.gz')
}

function resolveWorkerPath(): string {
  const candidates = [
    path.join(app.getAppPath(), 'node_modules', 'tesseract.js', 'src', 'worker-script', 'node', 'index.js'),
    path.join(__dirname, '..', '..', 'node_modules', 'tesseract.js', 'src', 'worker-script', 'node', 'index.js')
  ]
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) return p
    } catch {
      // 继续找
    }
  }
  return ''
}

async function getWorker(): Promise<Tesseract.Worker> {
  if (!workerPromise) {
    const cachePath = path.join(app.getPath('userData'), 'ocr-cache')
    try {
      fs.mkdirSync(cachePath, { recursive: true })
    } catch {
      // 缓存目录建不了不阻断 OCR，只是每次会重新解压语言包
    }
    workerPromise = Tesseract.createWorker('chi_sim', Tesseract.OEM.LSTM_ONLY, {
      langPath: resolveTessdataPath(),
      gzip: true,
      cachePath,
      workerPath: resolveWorkerPath() || undefined,
      logger: (m) => {
        if (m.status && (m.progress === 0 || m.progress === 1)) {
          console.log(`[ocr] ${m.status} ${Math.round(m.progress * 100)}%`)
        }
      }
    }).then(async (worker) => {
      await worker.setParameters({
        tessedit_pageseg_mode: Tesseract.PSM.SINGLE_BLOCK,
        preserve_interword_spaces: '1',
        user_defined_dpi: '96'
      })
      return worker
    })
  }
  return workerPromise
}

async function releaseWorker(): Promise<void> {
  const current = workerPromise
  workerPromise = null
  if (!current) return
  try {
    const worker = await current
    await worker.terminate()
  } catch {
    // 结束失败不抛，交给下一次重建
  }
}

/* ------------------------------------------------------------------ *
 * Windows 原生 OCR（WinRT Windows.Media.Ocr）
 *
 * Tesseract 在 CPU 上识一屏聊天要 4–13 秒，做不到 500ms 级监控。
 * 这里常驻一个 PowerShell 5.1 进程加载系统中文 OCR；实测热态每次
 * 170–250ms，保留 Tesseract 作为失败兜底。
 * ------------------------------------------------------------------ */

const WIN_OCR_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing

[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.FileAccessMode, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null

$code = @'
using System;
using System.Runtime.InteropServices;
public class YunyiScreen {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public static bool Raise(long h) {
    return SetWindowPos(new IntPtr(h), IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0040);
  }
  public static int[] Rect(long h) {
    RECT r;
    if (!GetWindowRect(new IntPtr(h), out r)) return new int[0];
    return new int[] { r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top };
  }
}
'@
Add-Type -TypeDefinition $code

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
})[0]

function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}

$lang = New-Object Windows.Globalization.Language 'zh-Hans-CN'
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
if ($null -eq $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if ($null -eq $engine) { throw 'Windows OCR engine unavailable' }

[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line -or $line -eq '') { break }
  $t0 = Get-Date
  try {
    if ($line.StartsWith('SHOT|')) {
      $parts = $line.Split('|')
      $path = $parts[1]
      $hwnd = [long]$parts[2]
      $px = [double]$parts[3]
      $py = [double]$parts[4]
      $pw = [double]$parts[5]
      $ph = [double]$parts[6]
      $rect = [YunyiScreen]::Rect($hwnd)
      if ($rect.Length -eq 0) { throw 'GetWindowRect failed' }
      [YunyiScreen]::Raise($hwnd) | Out-Null
      Start-Sleep -Milliseconds 120
      $left = $rect[0] + [int]($px * $rect[2])
      $top = $rect[1] + [int]($py * $rect[3])
      $cw = [int]($pw * $rect[2])
      $ch = [int]($ph * $rect[3])
      if ($cw -lt 2) { $cw = 2 }
      if ($ch -lt 2) { $ch = 2 }
      $bmp = New-Object System.Drawing.Bitmap $cw, $ch
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen($left, $top, 0, 0, $bmp.Size)
      $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
      $g.Dispose()
      $bmp.Dispose()
      $ms = [int]((Get-Date) - $t0).TotalMilliseconds
      [Console]::Out.WriteLine("SHOT|$ms|$left|$top|$cw|$ch")
    }
    elseif ($line.StartsWith('OCR|')) {
      $path = $line.Substring(4)
      $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
      $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
      $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
      $lines = @()
      foreach ($ocrLine in $result.Lines) { $lines += [string]$ocrLine.Text }
      $text = [string]::Join([Environment]::NewLine, $lines)
      $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text))
      $ms = [int]((Get-Date) - $t0).TotalMilliseconds
      [Console]::Out.WriteLine("OK|$b64|$ms")
    }
    else {
      throw "unknown command"
    }
  }
  catch {
    $msg = [string]$_.Exception.Message
    $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($msg))
    [Console]::Out.WriteLine("ERR|$b64")
  }
  [Console]::Out.Flush()
}
`

let winOcrProc: ChildProcessWithoutNullStreams | null = null
let winOcrReady: Promise<void> | null = null
let winOcrPending: {
  resolve: (value: { text: string; ms: number }) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
} | null = null
let winShotPending: {
  resolve: (value: { ms: number; left: number; top: number; width: number; height: number }) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
} | null = null
let winOcrStderr = ''

function settleWinOcrPending(error: Error): void {
  if (!winOcrPending) return
  const pending = winOcrPending
  winOcrPending = null
  clearTimeout(pending.timer)
  pending.reject(error)
}

function settleWinShotPending(error: Error): void {
  if (!winShotPending) return
  const pending = winShotPending
  winShotPending = null
  clearTimeout(pending.timer)
  pending.reject(error)
}

function ensureWinOcr(): Promise<void> {
  if (winOcrReady) return winOcrReady

  winOcrReady = new Promise<void>((resolve, reject) => {
    const scriptPath = path.join(app.getPath('userData'), 'win-ocr-helper.ps1')
    fs.writeFileSync(scriptPath, WIN_OCR_SCRIPT, 'utf8')
    winOcrStderr = ''

    const proc = spawn(
      POWERSHELL_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
    )
    winOcrProc = proc
    let ready = false
    const startupTimer = setTimeout(() => {
      if (ready) return
      proc.kill()
      winOcrReady = null
      reject(new Error('Windows OCR 启动超时'))
    }, 8000)

    proc.stderr.on('data', (chunk) => {
      winOcrStderr = (winOcrStderr + String(chunk)).slice(-2000)
    })

    const rl = readline.createInterface({ input: proc.stdout })
    rl.on('line', (line) => {
      if (line === 'READY') {
        ready = true
        clearTimeout(startupTimer)
        resolve()
        return
      }
      if (line.startsWith('SHOT|')) {
        const [, rawMs, rawLeft, rawTop, rawWidth, rawHeight] = line.split('|')
        if (winShotPending) {
          const pending = winShotPending
          winShotPending = null
          clearTimeout(pending.timer)
          pending.resolve({
            ms: Number(rawMs) || 0,
            left: Number(rawLeft) || 0,
            top: Number(rawTop) || 0,
            width: Number(rawWidth) || 0,
            height: Number(rawHeight) || 0
          })
        }
        return
      }
      if (line.startsWith('OK|')) {
        const [, b64, rawMs] = line.split('|')
        const text = Buffer.from(b64, 'base64').toString('utf8')
        if (winOcrPending) {
          const pending = winOcrPending
          winOcrPending = null
          clearTimeout(pending.timer)
          pending.resolve({ text, ms: Number(rawMs) || 0 })
        }
        return
      }
      if (line.startsWith('ERR|')) {
        const [, b64] = line.split('|')
        const message = Buffer.from(b64, 'base64').toString('utf8')
        settleWinOcrPending(new Error(`Windows OCR 失败：${message}`))
      }
    })

    const onGone = (error: Error) => {
      if (!ready) {
        clearTimeout(startupTimer)
        reject(error)
      }
      winOcrProc = null
      winOcrReady = null
      settleWinOcrPending(error)
      settleWinShotPending(error)
    }

    proc.on('error', (err) => onGone(new Error(`Windows OCR 进程错误：${err.message}`)))
    proc.on('exit', (code) => {
      const detail = winOcrStderr.trim()
      onGone(new Error(`Windows OCR 进程退出（${code ?? 'unknown'}）${detail ? `：${detail}` : ''}`))
    })
  })

  return winOcrReady
}

function normalizeWinOcrText(text: string): string {
  let out = text.replace(/\r/g, '').replace(/\u00a0/g, ' ')
  // WinRT 中文结果常在汉字间插空格；连续合并，保留换行。
  for (let i = 0; i < 4; i++) {
    out = out.replace(/([\u3400-\u9fff])\s+([\u3400-\u9fff])/g, '$1$2')
  }
  return out
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}

async function recognizeWinOcrFile(file: string): Promise<{ text: string; ms: number }> {
  await ensureWinOcr()
  const proc = winOcrProc
  if (!proc) throw new Error('Windows OCR 进程不可用')

  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      settleWinOcrPending(new Error('Windows OCR 单次识别超时'))
    }, 5000)
    winOcrPending = { resolve, reject, timer }
    proc.stdin.write(`OCR|${file}\n`)
  })
}

async function recognizeWithWinOcr(png: Buffer): Promise<{ text: string; ms: number }> {
  const file = path.join(app.getPath('temp'), `yunyi-ocr-${process.pid}-${Date.now()}.png`)
  fs.writeFileSync(file, png)
  try {
    return await recognizeWinOcrFile(file)
  } finally {
    try {
      fs.unlinkSync(file)
    } catch {
      // 临时文件清理失败不阻断识别
    }
  }
}

/** 取证模块专用：对裁剪出的标签小图做一次 OCR；失败返回空串，不阻断样本落盘。 */
export async function recognizePngBufferForEvidence(png: Buffer): Promise<string> {
  try {
    const result = await recognizeWithWinOcr(png)
    return normalizeWinOcrText(result.text)
  } catch {
    return ''
  }
}

/**
 * 原生聊天窗口的快速路径：抬窗 + 截取区域 + OCR 全部在常驻 PowerShell 里完成，
 * 不再启动新进程、不再抓整屏，热态一次约 150–250ms。
 */
async function captureNativeShot(
  sourceId: string,
  region: OcrRegion
): Promise<{ file: string; png: Buffer; width: number; height: number }> {
  const rawHwnd = sourceId.startsWith('native:') ? sourceId.slice('native:'.length) : sourceId
  const tLookup = Date.now()
  const win = await getNativeWindow(rawHwnd)
  console.log('[ocr] native lookup ms', Date.now() - tLookup, win.hwnd)
  await ensureWinOcr()
  const proc = winOcrProc
  if (!proc) throw new Error('Windows OCR 进程不可用')

  const file = path.join(app.getPath('temp'), `yunyi-shot-${process.pid}-${Date.now()}.png`)
  try {
    const tShot = Date.now()
    const shot = await new Promise<{ ms: number; width: number; height: number }>((resolve, reject) => {
      const timer = setTimeout(() => {
        settleWinShotPending(new Error('聊天窗口截图超时'))
      }, 5000)
      winShotPending = {
        resolve: (value) => {
          console.log('[ocr] shot round ms', Date.now() - tShot, value.width, value.height)
          resolve(value)
        },
        reject,
        timer
      }
      proc.stdin.write(
        `SHOT|${file}|${win.hwnd}|${region.x}|${region.y}|${region.w}|${region.h}\n`
      )
    })
    if (shot.width <= 0 || shot.height <= 0) throw new Error('聊天窗口裁剪尺寸无效')
    const png = fs.readFileSync(file)
    return { file, png, width: shot.width, height: shot.height }
  } catch (err) {
    try {
      fs.unlinkSync(file)
    } catch {
      // 忽略
    }
    throw err
  }
}

async function recognizeWindow(
  sourceId: string,
  region: OcrRegion,
  position?: 'upper-half'
): Promise<{
  text: string
  confidence: number
  durationMs: number
  preview: OcrPreview
  engine: 'windows' | 'tesseract'
  sourcePng?: Buffer
}> {
  const t0 = Date.now()

  if (sourceId.startsWith('native:')) {
    let shotFile: string | null = null
    try {
      const shot = await captureNativeShot(sourceId, region)
      shotFile = shot.file
      const tOcr = Date.now()
      const fast = await recognizeWinOcrFile(shot.file)
      console.log('[ocr] native ocr round ms', Date.now() - tOcr)
      return {
        text: normalizeWinOcrText(fast.text),
        confidence: 90,
        durationMs: Date.now() - t0,
        preview: {
          dataUrl: `data:image/png;base64,${shot.png.toString('base64')}`,
          width: shot.width,
          height: shot.height
        },
        engine: 'windows',
        sourcePng: shot.png
      }
    } catch (err) {
      console.log('[ocr] native fast path fallback:', (err as Error)?.message ?? String(err))
    } finally {
      if (shotFile) {
        try {
          fs.unlinkSync(shotFile)
        } catch {
          // 忽略
        }
      }
    }
  }

  const png = await captureWindow(sourceId)
  const meta = await sharp(png).metadata()
  const width = meta.width ?? 0
  const height = meta.height ?? 0
  if (width <= 0 || height <= 0) throw new Error('窗口截图尺寸无效')

  const left = Math.max(0, Math.min(width - 2, Math.round(region.x * width)))
  const top = Math.max(0, Math.min(height - 2, Math.round(region.y * height)))
  const cropW = Math.max(2, Math.min(width - left, Math.round(region.w * width)))
  const upperHalfLimit = position === 'upper-half' ? Math.max(2, Math.round(height * 0.55)) : height
  const cropH = Math.max(2, Math.min(height - top, upperHalfLimit - top, Math.round(region.h * height)))

  // 聊天字是彩色的，先灰度 + 归一化 + 轻锐化；实测比直接彩色识别更稳。
  const crop = await sharp(png)
    .extract({ left, top, width: cropW, height: cropH })
    .grayscale()
    .normalize()
    .sharpen()
    .png()
    .toBuffer()

  const preview: OcrPreview = {
    dataUrl: `data:image/png;base64,${crop.toString('base64')}`,
    width: cropW,
    height: cropH
  }

  try {
    const fast = await recognizeWithWinOcr(crop)
    return {
      text: normalizeWinOcrText(fast.text),
      confidence: 90,
      durationMs: Date.now() - t0,
      preview,
      engine: 'windows',
      sourcePng: png
    }
  } catch (err) {
    console.log('[ocr] Windows OCR fallback:', (err as Error)?.message ?? String(err))
  }

  const worker = await getWorker()
  const result = await worker.recognize(crop)
  return {
    text: String(result.data.text ?? ''),
    confidence: Number(result.data.confidence ?? 0),
    durationMs: Date.now() - t0,
    preview,
    engine: 'tesseract',
    sourcePng: png
  }
}

function notifyPetBatch(items: BroadcastItem[], phrase: string): void {
  const win = getPetWindow()
  if (!win || win.isDestroyed()) return
  // 封妖合并多个地点时，语音只能选一条预录音；优先第一条地点的地点音，
  // 气泡仍显示合并后的完整地名。voice 显式传给 renderer，避免 scenes[0] 抢走地点。
  const first = items[0]
  win.webContents.send('pet:event', {
    kind: 'ocr-match',
    group: first?.match.group ?? '',
    voice: first?.voice ?? '',
    locations: first?.locations ?? [],
    phrase,
    line: first?.match.line ?? '',
    at: Date.now(),
    scenes: items.map((item) => item.sceneId)
  })
}

function flushBroadcastQueue(sourceId: string): void {
  const queue = broadcastQueue.get(sourceId)
  if (!queue) return
  if (queue.timer) {
    clearTimeout(queue.timer)
    queue.timer = null
  }
  if (queue.items.length > 0) {
    const items = sortBroadcastItems(queue.items)
    const phrase = buildMergedPhrase(items)
    const now = Date.now()
    for (const item of items) {
      for (const key of cooldownKeysForItem(item)) lastBroadcastAt.set(key, now)
    }
    notifyPetBatch(items, phrase)
  }
  broadcastQueue.delete(sourceId)
}

function queueBroadcast(sourceId: string, item: BroadcastItem): void {
  let queue = broadcastQueue.get(sourceId)
  if (!queue) {
    queue = { items: [], timer: null }
    broadcastQueue.set(sourceId, queue)
  }
  const existing = queue.items.find((entry) => entry.sceneId === item.sceneId)
  if (existing) {
    if (item.sceneId === 'fengyao') {
      const merged = mergeBroadcastItems(existing, item, currentFengyaoAlertStyle())
      existing.locations = merged.locations
      existing.phrase = merged.phrase
    }
  } else {
    queue.items.push(item)
  }
  // 固定窗口：只在队列首次建立时起一次 2s 定时器，后续命中只入批、不重置计时。
  // 若写成 debounce（每来一条就 clearTimeout 再 setTimeout），合并句会被无限往后顶，
  // 与 ocrBroadcast.groupBroadcasts 的「首个事件后 2000ms」口径不一致。
  if (!queue.timer) {
    queue.timer = setTimeout(() => flushBroadcastQueue(sourceId), BROADCAST_WINDOW_MS)
  }
}

function clearBroadcastQueue(): void {
  for (const queue of broadcastQueue.values()) {
    if (queue.timer) clearTimeout(queue.timer)
  }
  broadcastQueue.clear()
  lastBroadcastAt.clear()
}

/** 任务追踪栏的固定字样；如果识别到这些，说明框错了，不要把固定任务当封妖 */
function looksLikeTaskTracker(text: string): boolean {
  return /任务追踪|助战召唤|历战之境|轮回洞天|奇缘剧本/.test(text)
}

function frameContentHash(text: string): string {
  return crypto.createHash('sha1').update(compactText(text)).digest('hex')
}

let activeWindowCache: { at: number; title: string } = { at: 0, title: '' }

async function getActiveWindowTitle(): Promise<string> {
  const now = Date.now()
  if (now - activeWindowCache.at < 1000) return activeWindowCache.title
  const script = `
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class ActiveWindow {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
}
"@
$h = [ActiveWindow]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 512
[ActiveWindow]::GetWindowText($h, $sb, 512) | Out-Null
$sb.ToString()
`
  try {
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const { stdout } = await execFileAsync(
      POWERSHELL_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 3000, maxBuffer: 64 * 1024 }
    )
    activeWindowCache = { at: now, title: String(stdout ?? '').trim() }
  } catch {
    activeWindowCache = { at: now, title: '' }
  }
  return activeWindowCache.title
}

async function shouldBroadcastMatch(sourceName: string): Promise<boolean> {
  if (status.scope === 'single') return true
  if (parseBool(status.backgroundBroadcast)) return true
  const active = await getActiveWindowTitle()
  if (!active) return true
  return sourceName.includes(active) || active.includes(sourceName)
}

async function maybeSaveEvidence(text: string, sourcePng?: Buffer): Promise<void> {
  if (!parseBool(status.nameEvidence) || !sourcePng) return
  try {
    const result = await saveNameEvidence({
      png: sourcePng,
      text,
      sourceName: status.sourceName,
      recognizePng: recognizePngBufferForEvidence
    })
    status.evidenceMsg = result.skipped
      ? result.reason ?? '未新增名字标签样本'
      : `名字标签样本已存 ${result.saved} 个`
  } catch (err) {
    status.evidenceMsg = `名字标签取证失败：${(err as Error)?.message ?? String(err)}`
  }
}

function scheduleNextTick(): void {
  if (!status.running) return
  const period = Math.max(500, status.intervalMs)
  const elapsed = Date.now() - monitorTickStartedAt
  // 让“开始→开始”的周期贴近设定值，而不是“做完再等一整段”。
  monitorTimer = setTimeout(() => void tick(), Math.max(0, period - elapsed))
}

async function tick(): Promise<void> {
  monitorTickStartedAt = Date.now()
  if (!status.running || busy) {
    if (busy) status.skipped++
    return
  }
  if (!status.sourceId || !status.region) {
    emitError('还没有选择游戏窗口或框选聊天窗口区域')
    return
  }

  busy = true
  try {
    const babyActive = status.groups.some((group) => group.aliases.includes('宝宝'))
    const position = babyActive ? 'upper-half' : undefined
    const result = await recognizeWindow(status.sourceId, status.region, position)
    status.scans++
    status.lastAt = Date.now()
    status.lastDurationMs = result.durationMs
    status.lastConfidence = Math.round(result.confidence)
    status.lastText = result.text
    status.engine = result.engine
    status.error = null

    if (looksLikeTaskTracker(result.text)) {
      status.lastMatch = null
      status.error = '识别区域像任务追踪栏，不是聊天窗口；请清空框选后只框聊天消息区。'
      status.memory = readMemory()
      emitStatus()
      return
    }

    const hash = frameContentHash(result.text)
    if (hash === lastFrameHash) {
      staleFrameCount += 1
    } else {
      lastFrameHash = hash
      staleFrameCount = 0
    }
    status.staleFrames = staleFrameCount
    status.lastStale = staleFrameCount >= 3

    if (staleFrameCount >= 3) {
      console.log('[ocr-stale]', JSON.stringify({ frames: staleFrameCount, hash }))
      status.lastMatch = null
      status.memory = readMemory()
      emitStatus()
      return
    }

    const freshText = takeFreshFrameText(result.text)
    const matches = freshText ? findKeywordMatches(freshText, status.groups) : []
    status.lastMatch = matches[0] ?? null
    await maybeSaveEvidence(result.text, result.sourcePng)
    if (matches.length > 0) {
      const activeTitle = await getActiveWindowTitle()
      const shouldBroadcast = await shouldBroadcastMatch(status.sourceName)
      const style = currentFengyaoAlertStyle()
      console.log(
        '[ocr-broadcast]',
        JSON.stringify({
          scope: status.scope,
          backgroundBroadcast: parseBool(status.backgroundBroadcast),
          sourceName: status.sourceName,
          activeTitle,
          shouldBroadcast,
          groups: matches.map((item) => `${item.group}/${item.alias}`),
          alertStyle: style
        })
      )
      if (shouldBroadcast) {
        for (const match of matches) {
          const item = broadcastItemForMatch(match, Date.now(), style)
          const cooldownMs = sceneForMatch(match)?.cooldownMs ?? MATCH_COOLDOWN_MS
          const now = Date.now()
          // 封妖按地点独立冷却：同一地点 30s 防重，不同地点可连播。
          const keys = cooldownKeysForItem(item)
          if (!keys.every((key) => isInCooldown(lastBroadcastAt.get(key), cooldownMs, now))) {
            queueBroadcast(status.sourceId, item)
          }
        }
      }
    }

    status.memory = readMemory()
    emitStatus()
  } catch (err) {
    emitError((err as Error)?.message ?? String(err))
  } finally {
    busy = false
    scheduleNextTick()
  }
}

export async function startOcrMonitor(input: OcrStartInput): Promise<OcrStatus> {
  await stopOcrMonitor(false)

  const region = clampRegion(input.region)
  if (!region) throw new Error('请先在预览上框选聊天窗口的最新消息区')
  if (!input.sourceId) throw new Error('请先选择一个游戏窗口')

  const groups = parseKeywordGroups(input.groupsText)
  if (groups.length === 0) throw new Error('关键词组不能为空')

  status.sourceId = input.sourceId
  status.sourceName = input.sourceName
  status.region = region
  status.groups = groups
  status.intervalMs = parseInterval(input.intervalMs)
  status.scope = parseScope(input.scope)
  status.backgroundBroadcast = parseBool(input.backgroundBroadcast)
  status.nameEvidence = parseBool(input.nameEvidence)
  status.monitoredWindows = cleanMonitoredWindows(input.monitoredWindows)
  status.running = true
  status.error = null
  status.scans = 0
  status.skipped = 0
  status.lastMatch = null
  status.staleFrames = 0
  status.lastStale = false
  clearBroadcastQueue()
  frameLines = []
  lastFrameHash = ''
  staleFrameCount = 0

  saveConfig({
    ...input,
    region,
    groupsText: input.groupsText,
    intervalMs: status.intervalMs
  })

  emitStatus()
  monitorTickStartedAt = Date.now()
  void tick()
  return snapshot()
}

export async function stopOcrMonitor(emit = true): Promise<OcrStatus> {
  if (monitorTimer) {
    clearTimeout(monitorTimer)
    monitorTimer = null
  }
  status.running = false
  status.staleFrames = 0
  status.lastStale = false
  clearBroadcastQueue()
  lastFrameHash = ''
  staleFrameCount = 0
  await releaseWorker()
  if (emit) {
    // worker.terminate 之后 RSS 不会立刻回落，稍等一下再推状态，避免面板一直显示峰值。
    await new Promise((resolve) => setTimeout(resolve, 250))
    emitStatus()
  }
  return snapshot()
}

/**
 * 清除当前截图源：先停止监控，再把主进程内存和持久化配置一起归零。
 * 只清“当前截图源/框选”，不删除关键词组和高级多窗口名单。
 */
export async function clearOcrSource(): Promise<OcrStatus> {
  await stopOcrMonitor(false)
  status.sourceId = null
  status.sourceName = ''
  status.region = null
  status.scans = 0
  status.skipped = 0
  status.lastAt = null
  status.lastDurationMs = null
  status.lastConfidence = null
  status.lastText = ''
  status.lastMatch = null
  status.error = null
  setSetting(KEY_SOURCE, '')
  setSetting(KEY_SOURCE_NAME, '')
  setSetting(KEY_REGION, '')
  setSetting(KEY_SOURCE_TYPE, '')
  emitStatus()
  return snapshot()
}

export async function ocrOnce(input: OcrStartInput): Promise<{
  status: OcrStatus
  preview: OcrPreview
  match: OcrMatch | null
}> {
  if (status.running) throw new Error('监控运行中，请先停止监控再试识别')

  const region = clampRegion(input.region)
  if (!region) throw new Error('请先在预览上框选聊天窗口的最新消息区')
  if (!input.sourceId) throw new Error('请先选择一个游戏窗口')

  status.sourceId = input.sourceId
  status.sourceName = input.sourceName
  status.region = region
  status.groups = parseKeywordGroups(input.groupsText)
  status.intervalMs = parseInterval(input.intervalMs)
  status.scope = parseScope(input.scope)
  status.backgroundBroadcast = parseBool(input.backgroundBroadcast)
  status.nameEvidence = parseBool(input.nameEvidence)
  status.monitoredWindows = cleanMonitoredWindows(input.monitoredWindows)
  saveConfig({ ...input, region, intervalMs: status.intervalMs })

  const babyActive = status.groups.some((group) => group.aliases.includes('宝宝'))
  const t0 = Date.now()
  const result = await recognizeWindow(input.sourceId, region, babyActive ? 'upper-half' : undefined)
  status.lastAt = Date.now()
  status.lastDurationMs = Date.now() - t0
  status.lastConfidence = Math.round(result.confidence)
  status.lastText = result.text
  status.engine = result.engine
  if (looksLikeTaskTracker(result.text)) {
    status.lastMatch = null
    status.error = '识别区域像任务追踪栏，不是聊天窗口；请清空框选后只框聊天消息区。'
  } else {
    status.lastMatch = findKeywordMatch(result.text, status.groups)
    status.error = null
  }
  await maybeSaveEvidence(result.text, result.sourcePng)
  status.scans++

  // “识别一次”是测试/查看原文，不需要常驻 worker；结束就释放，避免空闲也占 200MB。
  await releaseWorker()
  status.memory = readMemory()
  emitStatus()

  return { status: snapshot(), preview: result.preview, match: status.lastMatch }
}

export function getOcrStatus(): OcrStatus {
  return snapshot()
}

export async function shutdownOcr(): Promise<void> {
  await stopOcrMonitor(false)
  const proc = winOcrProc
  winOcrProc = null
  winOcrReady = null
  if (proc) {
    try {
      proc.stdin.end()
      proc.kill()
    } catch {
      // 退出阶段忽略
    }
  }
}
