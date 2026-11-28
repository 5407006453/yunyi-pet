import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import util from 'node:util'
import { execFile } from 'node:child_process'
import { app, dialog } from 'electron'

/**
 * P0-D7 任务 B：诊断日志。
 * - 只收集运行日志、系统信息和主进程主动传入的非敏感状态；
 * - 不复制 pet-db.sqlite、web-auth.bin、截图或聊天原文；
 * - 所有写入文件的日志先经过 redactSensitive。
 */

const MAX_RING_LINES = 1200
const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024
const MAX_LOG_FILES = 12

let installed = false
let logDir = ''
let currentLogFile = ''
const ring: string[] = []

const originalConsole = {
  log: console.log.bind(console),
  info: console.info.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
  debug: console.debug.bind(console)
}

export function redactSensitive(input: unknown): string {
  let text = typeof input === 'string' ? input : util.inspect(input, { depth: 4, breakLength: 120 })

  // JWT / Supabase token / Bearer Token
  text = text.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED_JWT]')
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED_TOKEN]')
  text = text.replace(/\bsb_[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_SUPABASE_KEY]')

  // 常见键值对中的密钥、密码、Authorization
  text = text.replace(
    /(api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|authorization|password|passwd|secret|token)(\s*[:=]\s*)([^\s,;"']+)/gi,
    '$1$2[REDACTED]'
  )

  // OCR / 聊天原文：只保留字段名，不保留正文
  text = text.replace(
    /("(?:text|content|message|rawText|ocrText|chatText|body)"\s*:\s*")(?:\\.|[^"\\])*(")/gi,
    '$1[REDACTED_TEXT]$2'
  )
  text = text.replace(/(raw\s*=\s*\d+\s*字\s*→\s*「)[^」]*」/g, '$1[REDACTED_TEXT]」')

  return text
}

function appendLine(level: string, line: string): void {
  const stamped = `${new Date().toISOString()} [${level}] ${line}`
  ring.push(stamped)
  if (ring.length > MAX_RING_LINES) ring.splice(0, ring.length - MAX_RING_LINES)

  if (!currentLogFile) return
  fs.promises.appendFile(currentLogFile, `${stamped}\n`).catch(() => {
    // 日志写入失败不能影响主流程；导出时仍可使用内存环形缓冲。
  })
}

function installConsoleHook(): void {
  const wrap = (level: 'log' | 'info' | 'warn' | 'error' | 'debug', original: (...args: unknown[]) => void) => {
    console[level] = (...args: unknown[]) => {
      try {
        appendLine(level.toUpperCase(), redactSensitive(args.map((arg) => util.formatWithOptions({ depth: 4 }, arg)).join(' ')))
      } catch {
        // 脱敏本身失败时也不能阻断控制台输出
      }
      original(...args)
    }
  }

  wrap('log', originalConsole.log)
  wrap('info', originalConsole.info)
  wrap('warn', originalConsole.warn)
  wrap('error', originalConsole.error)
  wrap('debug', originalConsole.debug)
}

export function installDiagnosticLogger(): void {
  if (installed) return
  installed = true
  logDir = path.join(app.getPath('userData'), 'logs')
  fs.mkdirSync(logDir, { recursive: true })
  const day = new Date().toISOString().slice(0, 10)
  currentLogFile = path.join(logDir, `yunyi-pet-${day}.log`)
  installConsoleHook()
  appendLine('INFO', `diagnostic logger installed; logDir=${logDir}`)
}

function safeCopyRedactedFile(source: string, destination: string): void {
  try {
    const stat = fs.statSync(source)
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_LOG_FILE_BYTES) return
    const raw = fs.readFileSync(source, 'utf8')
    fs.writeFileSync(destination, redactSensitive(raw), 'utf8')
  } catch {
    // 单个日志文件不可读时跳过，不影响整包导出。
  }
}

function collectLogFiles(stagingLogsDir: string): void {
  fs.mkdirSync(stagingLogsDir, { recursive: true })

  // 1) 主进程 logs 目录
  try {
    const files = fs
      .readdirSync(logDir)
      .filter((name) => name.endsWith('.log'))
      .map((name) => ({ name, full: path.join(logDir, name), mtime: fs.statSync(path.join(logDir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, MAX_LOG_FILES)
    for (const file of files) safeCopyRedactedFile(file.full, path.join(stagingLogsDir, file.name))
  } catch {
    // logDir 不存在时忽略
  }

  // 2) userData 根目录下历史散落日志（如 OCR / outbox 调试日志），只收 .log
  try {
    const userData = app.getPath('userData')
    const files = fs
      .readdirSync(userData)
      .filter((name) => name.endsWith('.log'))
      .map((name) => ({ name, full: path.join(userData, name), mtime: fs.statSync(path.join(userData, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, MAX_LOG_FILES)
    for (const file of files) {
      safeCopyRedactedFile(file.full, path.join(stagingLogsDir, `userdata-${file.name}`))
    }
  } catch {
    // 忽略目录读取失败
  }

  // 3) 内存环形缓冲，保证当前进程最近日志一定在包里
  fs.writeFileSync(path.join(stagingLogsDir, 'recent-console.log'), ring.join('\n') + '\n', 'utf8')
}

async function zipDirectory(stagingDir: string, zipPath: string): Promise<void> {
  try {
    await execFile('tar.exe', ['-a', '-cf', zipPath, '-C', stagingDir, '.'], { windowsHide: true })
    if (fs.existsSync(zipPath) && fs.statSync(zipPath).size > 0) return
    throw new Error('tar produced empty archive')
  } catch {
    // Windows 10/11 自带 tar 不可用时回退 PowerShell Compress-Archive。
    const command = `Compress-Archive -Path '${path.join(stagingDir, '*')}' -DestinationPath '${zipPath}' -Force`
    await execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {
      windowsHide: true
    })
  }
}

export type DiagnosticExportResult = {
  ok: boolean
  canceled?: boolean
  path?: string
  bytes?: number
  reason?: string
}

export async function exportDiagnosticBundle(extra: Record<string, unknown> = {}): Promise<DiagnosticExportResult> {
  if (!installed) installDiagnosticLogger()

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const defaultPath = path.join(app.getPath('downloads'), `yunyi-pet-diagnostics-${stamp}.zip`)
  const saveResult = await dialog.showSaveDialog({
    title: '导出诊断日志',
    defaultPath,
    filters: [{ name: 'ZIP 诊断包', extensions: ['zip'] }]
  })
  if (saveResult.canceled || !saveResult.filePath) return { ok: false, canceled: true }

  const zipPath = saveResult.filePath.endsWith('.zip') ? saveResult.filePath : `${saveResult.filePath}.zip`
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yunyi-diag-'))

  try {
    const logsDir = path.join(stagingDir, 'logs')
    collectLogFiles(logsDir)

    const summary = {
      exportedAt: new Date().toISOString(),
      appVersion: app.getVersion(),
      electron: process.versions.electron,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      uptimeSeconds: Math.round(process.uptime()),
      memory: process.memoryUsage(),
      ...extra
    }
    fs.writeFileSync(path.join(stagingDir, 'diagnostic-summary.json'), JSON.stringify(summary, null, 2), 'utf8')

    const systemInfo = [
      `appVersion=${app.getVersion()}`,
      `electron=${process.versions.electron}`,
      `node=${process.versions.node}`,
      `platform=${process.platform}`,
      `arch=${process.arch}`,
      `os=${os.type()} ${os.release()}`,
      `cpu=${os.cpus()[0]?.model ?? 'unknown'}`,
      `cpuCount=${os.cpus().length}`,
      `totalMemoryMB=${Math.round(os.totalmem() / 1024 / 1024)}`,
      `freeMemoryMB=${Math.round(os.freemem() / 1024 / 1024)}`,
      `uptimeSeconds=${Math.round(process.uptime())}`
    ].join('\n')
    fs.writeFileSync(path.join(stagingDir, 'system-info.txt'), systemInfo + '\n', 'utf8')

    await zipDirectory(stagingDir, zipPath)
    const bytes = fs.statSync(zipPath).size
    appendLine('INFO', `diagnostic bundle exported: ${zipPath} (${bytes} bytes)`)
    return { ok: true, path: zipPath, bytes }
  } catch (err) {
    appendLine('ERROR', `diagnostic export failed: ${(err as Error)?.message ?? String(err)}`)
    return { ok: false, reason: (err as Error)?.message ?? String(err) }
  } finally {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true })
    } catch {
      // 临时目录清理失败不影响用户拿到 ZIP。
    }
  }
}
