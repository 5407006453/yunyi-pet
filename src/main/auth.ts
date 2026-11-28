import fs from 'node:fs'
import path from 'node:path'
import { app, safeStorage } from 'electron'
import { createClient, type SupabaseClient, type Session } from '@supabase/supabase-js'
import { resolveSyncConfig, PRODUCTION_PROJECT_REF } from './sync/api'
import { resolveLoginIdentifier, emailToUsername } from '../shared/account'
import type {
  AuthFailure,
  AuthSuccess,
  WebAuthConfig,
  WebAuthStatus
} from '../shared/webAuth'

/**
 * Web 账号登录 / Token 安全存储。
 *
 * 安全红线：
 * - 密码只在本次 IPC 调用内存在，不落盘、不写日志
 * - access_token / refresh_token 只以 safeStorage 加密后的二进制落盘
 * - safeStorage 不可用时拒绝登录，绝不退回明文
 * - 渲染进程拿不到 token，只能拿到登录状态（邮箱 / 过期时间）
 */

const AUTH_FILE = 'web-auth.bin'
const TOKEN_FILE_VERSION = 1
const EXPIRY_GUARD_MS = 60_000
/**
 * 密文外层信封：magic + 长度 + safeStorage 密文。
 * 为什么需要：safeStorage 密文本身无法区分"密钥不可用"和"文件被写了一半"，
 * 两者都会在 decryptString 抛同一个错，让人误判成加密 bug。有了长度字段，
 * 半截写入能被立刻认出来（声明 N 字节、实际 M 字节），并回退到 .bak。
 */
const AUTH_MAGIC = 'YUNYIAUTH1'

export type StoredAuth = {
  version: 1
  projectRef: string
  accessToken: string
  refreshToken: string
  expiresAt: number
  email: string
  /** 网页版用户名；老凭证没有这个字段时由 email 反推 */
  username?: string
  userId: string
}

let current: StoredAuth | null = null

function authPath(): string {
  return path.join(app.getPath('userData'), AUTH_FILE)
}

function encryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

function wrapEncrypted(encrypted: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32LE(encrypted.length, 0)
  return Buffer.concat([Buffer.from(AUTH_MAGIC, 'latin1'), len, encrypted])
}

/** 剥信封；旧版本没有 magic，按裸密文兼容处理 */
function unwrapEncrypted(
  raw: Buffer
): { ok: true; payload: Buffer; legacy: boolean } | { ok: false; reason: string } {
  if (raw.length < AUTH_MAGIC.length + 4) {
    return { ok: false, reason: `文件过短（${raw.length} 字节），不是完整密文` }
  }
  if (raw.subarray(0, AUTH_MAGIC.length).toString('latin1') !== AUTH_MAGIC) {
    return { ok: true, payload: raw, legacy: true }
  }
  const declared = raw.readUInt32LE(AUTH_MAGIC.length)
  const payload = raw.subarray(AUTH_MAGIC.length + 4)
  if (payload.length !== declared) {
    return {
      ok: false,
      reason: `长度不符（声明 ${declared} 字节，实际 ${payload.length} 字节）—— 典型的半截写入`
    }
  }
  return { ok: true, payload, legacy: false }
}

/**
 * 原子落盘：
 * - tmp 文件名唯一（pid + 时间 + 随机）→ 并发登录/刷新不会两条流写同一个 .tmp 互相截断
 * - 先 write+fsync 再 rename → 杀进程/掉电只会丢 tmp，绝不会留下半截主文件
 * - 覆盖前把旧文件留成 .bak → 主文件万一读不出来还能回退，不用重新登录
 */
function atomicWrite(file: string, data: Buffer): void {
  const dir = path.dirname(file)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`
  const fd = fs.openSync(tmp, 'w', 0o600)
  try {
    fs.writeSync(fd, data)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  if (fs.existsSync(file)) {
    try {
      fs.copyFileSync(file, `${file}.bak`)
    } catch {
      // 备份失败不阻断；主文件仍是原子替换
    }
  }
  try {
    fs.renameSync(tmp, file)
  } catch (err) {
    // rename 失败（Windows 上被索引/杀毒短暂占用时会发生）：清掉 tmp，报错让调用方重试
    try {
      fs.unlinkSync(tmp)
    } catch {
      // 忽略
    }
    throw err
  }
  // 目录项落盘；Windows 上对目录 fsync 会失败，失败就忽略（内容已 fsync）
  try {
    const dirFd = fs.openSync(dir, 'r')
    try {
      fs.fsyncSync(dirFd)
    } finally {
      fs.closeSync(dirFd)
    }
  } catch {
    // 忽略
  }
}

/** 清理历史遗留的 tmp（进程被杀留下的），避免 userData 里堆垃圾 */
export function cleanupAuthTmp(): void {
  try {
    const dir = path.dirname(authPath())
    const base = path.basename(authPath())
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(`${base}.`) && name.endsWith('.tmp')) {
        try {
          fs.unlinkSync(path.join(dir, name))
        } catch {
          // 忽略
        }
      }
    }
  } catch {
    // 忽略
  }
}

function quarantineCorrupt(reason: string): void {
  const file = authPath()
  try {
    if (fs.existsSync(file)) fs.renameSync(file, `${file}.corrupt-${Date.now()}`)
  } catch {
    // 忽略
  }
  console.warn(`[auth] 本地登录态不可读，已隔离：${reason}`)
}

function saveEncrypted(stored: StoredAuth): { ok: true } | AuthFailure {
  if (!encryptionAvailable()) {
    return {
      ok: false,
      code: 'ENCRYPTION_UNAVAILABLE',
      message: '系统加密不可用，已拒绝保存 Token；请检查系统凭据服务后重试'
    }
  }
  try {
    const encrypted = wrapEncrypted(safeStorage.encryptString(JSON.stringify(stored)))
    atomicWrite(authPath(), encrypted)
    return { ok: true }
  } catch (err) {
    return {
      ok: false,
      code: 'STORAGE_FAILED',
      message: `Token 加密落盘失败：${(err as Error).message}`
    }
  }
}

/** 读一个文件并解出可用登录态；任何一步失败都把原因带出来，便于区分"密钥问题"与"半截写入" */
function tryReadAuthFile(
  file: string,
  expectedRef: string
): { ok: true; stored: StoredAuth } | { ok: false; reason: string } {
  if (!fs.existsSync(file)) return { ok: false, reason: '文件不存在' }
  let raw: Buffer
  try {
    raw = fs.readFileSync(file)
  } catch (err) {
    return { ok: false, reason: `读取失败：${(err as Error).message}` }
  }
  const un = unwrapEncrypted(raw)
  if (!un.ok) return { ok: false, reason: un.reason }

  let plain: string
  try {
    plain = safeStorage.decryptString(un.payload)
  } catch (err) {
    return {
      ok: false,
      reason: `解密失败（系统密钥不匹配或密文损坏）：${(err as Error).message}`
    }
  }

  let parsed: Partial<StoredAuth>
  try {
    parsed = JSON.parse(plain) as Partial<StoredAuth>
  } catch (err) {
    return { ok: false, reason: `明文不是合法 JSON：${(err as Error).message}` }
  }
  if (parsed.version !== TOKEN_FILE_VERSION) {
    return { ok: false, reason: `凭证版本不符（${String(parsed.version)}）` }
  }
  if (parsed.projectRef !== expectedRef) {
    return {
      ok: false,
      reason: `凭证属于别的项目（文件 ${String(parsed.projectRef)}，当前 ${expectedRef}），需要重新登录`
    }
  }
  if (
    typeof parsed.accessToken !== 'string' ||
    typeof parsed.refreshToken !== 'string' ||
    typeof parsed.expiresAt !== 'number' ||
    typeof parsed.userId !== 'string'
  ) {
    return { ok: false, reason: '字段不完整' }
  }
  return {
    ok: true,
    stored: {
      version: 1,
      projectRef: expectedRef,
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      expiresAt: parsed.expiresAt,
      email: typeof parsed.email === 'string' ? parsed.email : '',
      username:
        typeof parsed.username === 'string'
          ? parsed.username
          : (typeof parsed.email === 'string' ? emailToUsername(parsed.email) ?? undefined : undefined),
      userId: parsed.userId
    }
  }
}

function readStored(): StoredAuth | null {
  const file = authPath()
  // 系统加密"暂时"不可用 ≠ 凭证坏了：这时隔离文件等于把好凭证删掉，
  // 用户重启就得反复登录——这正是要修的病根之一。
  if (!encryptionAvailable()) {
    console.warn('[auth] 系统加密暂不可用：保留本地凭证，不做隔离')
    return null
  }
  const expectedRef = resolveSyncConfig().projectRef

  const main = tryReadAuthFile(file, expectedRef)
  if (main.ok) return main.stored

  const bak = tryReadAuthFile(`${file}.bak`, expectedRef)
  if (bak.ok) {
    console.warn(`[auth] 主文件不可用（${main.reason}），已从 .bak 恢复登录态`)
    try {
      saveEncrypted(bak.stored)
    } catch {
      // 恢复落盘失败不影响本次使用
    }
    return bak.stored
  }

  if (fs.existsSync(file)) quarantineCorrupt(`${main.reason}；备份亦不可用（${bak.reason}）`)
  return null
}

function clearStored(): void {
  current = null
  const file = authPath()
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file)
  } catch {
    // 忽略
  }
}

function clientFor(config: ReturnType<typeof resolveSyncConfig>): SupabaseClient {
  return createClient(config.supabaseUrl, config.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false
    }
  })
}

function sessionToStored(
  session: Session,
  email: string,
  projectRef: string,
  username?: string
): StoredAuth {
  const expiresAt =
    typeof session.expires_at === 'number'
      ? session.expires_at * 1000
      : Date.now() + Number(session.expires_in ?? 3600) * 1000
  return {
    version: 1,
    projectRef,
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    expiresAt,
    email,
    username: username ?? emailToUsername(email) ?? undefined,
    userId: session.user.id
  }
}

function baseStatus(): WebAuthStatus {
  const config = resolveSyncConfig()
  return {
    loggedIn: false,
    email: null,
    username: null,
    userId: null,
    expiresAt: null,
    reauthRequired: false,
    message: config.configured ? '未登录 Web 账号' : '账号服务暂不可用',
    configured: config.configured
  }
}

function storedStatus(stored: StoredAuth): WebAuthStatus {
  return {
    loggedIn: true,
    email: stored.email || null,
    username: stored.username ?? emailToUsername(stored.email) ?? null,
    userId: stored.userId,
    expiresAt: stored.expiresAt,
    reauthRequired: false,
    message: '已登录 Web 账号',
    configured: true
  }
}

function fail(code: AuthFailure['code'], message: string): AuthFailure {
  return { ok: false, code, message }
}

function authErrorMessage(err: unknown): string {
  const e = err as { message?: string; status?: number }
  if (e?.status === 429) return '登录请求过于频繁，请稍后再试'
  const text = String(e?.message || '')
  if (/invalid login credentials/i.test(text)) return '账号或密码不正确'
  if (/email not confirmed/i.test(text)) return '邮箱未验证，请先在网页版完成验证'
  if (/fetch|network|ECONN|ENOTFOUND/i.test(text)) return '网络连接失败，请稍后重试'
  return text || '登录失败'
}

/**
 * 登录 Web 账号；成功后只返回状态，token 留在主进程并加密落盘。
 *
 * 账号字段接受两种写法（2026-11-27 修）：
 * - `ceshi` 这类网页版用户名 → 按 `ceshi@mhxy.example.com` 映射，规则与网页版一致
 * - 完整邮箱 → 原样使用（老用户、真实邮箱账号不受影响）
 */
export async function loginWebAccount(
  identifierRaw: unknown,
  passwordRaw: unknown
): Promise<AuthSuccess | AuthFailure> {
  const id = resolveLoginIdentifier(identifierRaw)
  if (!id.ok) return fail('INVALID_INPUT', id.reason)

  const password = typeof passwordRaw === 'string' ? passwordRaw.slice(0, 512) : ''
  if (password.length < 1) return fail('INVALID_INPUT', '请填写密码')

  const config = resolveSyncConfig()
  if (!config.configured) {
    const code =
      config.projectRef === PRODUCTION_PROJECT_REF && /YUNYI_ALLOW_PRODUCTION/.test(config.error || '')
        ? 'PRODUCTION_BLOCKED'
        : 'CONFIG_MISSING'
    return fail(code, '账号服务暂不可用，请稍后重试')
  }
  if (!encryptionAvailable()) {
    return fail('ENCRYPTION_UNAVAILABLE', '系统加密不可用，已拒绝登录与保存 Token')
  }

  const client = clientFor(config)
  try {
    const { data, error } = await client.auth.signInWithPassword({ email: id.email, password })
    if (error) {
      const hint = id.viaUsername
        ? `（按用户名登录，对应账号 ${id.email}；若确定密码没错，这个用户名可能没在网页版注册过）`
        : ''
      return fail('AUTH_FAILED', `${authErrorMessage(error)}${hint}`)
    }
    if (!data.session) return fail('AUTH_FAILED', '登录成功但没有返回 session')
    const stored = sessionToStored(data.session, id.email, config.projectRef, id.username)
    const saved = saveEncrypted(stored)
    if (!saved.ok) {
      try {
        await client.auth.signOut({ scope: 'local' })
      } catch {
        // 忽略
      }
      return saved
    }
    current = stored
    return { ok: true, status: storedStatus(stored) }
  } catch (err) {
    return fail('NETWORK', authErrorMessage(err))
  }
}

/**
 * 读取登录状态；若 token 已过期，刷新一次。
 * 没有本地文件时不会发任何网络请求。
 */
export async function getWebAuthStatus(): Promise<WebAuthStatus> {
  const stored = current ?? readStored()
  if (!stored) {
    const base = baseStatus()
    return base
  }

  if (stored.expiresAt > Date.now() + EXPIRY_GUARD_MS) {
    current = stored
    return storedStatus(stored)
  }

  const config = resolveSyncConfig()
  if (!config.configured || !encryptionAvailable()) {
    return {
      ...baseStatus(),
      reauthRequired: true,
      message: '登录已过期，请重新登录 Web 账号'
    }
  }

  try {
    const client = clientFor(config)
    const { data: sessionData, error: sessionError } = await client.auth.setSession({
      access_token: stored.accessToken,
      refresh_token: stored.refreshToken
    })
    if (sessionError) throw sessionError
    const refreshed = sessionData.session ?? (await client.auth.refreshSession()).data.session
    if (!refreshed) throw new Error('refresh_session_empty')
    const next = sessionToStored(refreshed, stored.email, config.projectRef, stored.username)
    const saved = saveEncrypted(next)
    if (!saved.ok) {
      return {
        ...baseStatus(),
        reauthRequired: true,
        message: '登录态刷新后无法安全落盘，请重新登录'
      }
    }
    current = next
    return storedStatus(next)
  } catch (err) {
    const status = (err as { status?: number }).status
    if (status === 400 || status === 401) {
      clearStored()
      return {
        ...baseStatus(),
        reauthRequired: true,
        message: '登录已过期，请重新登录 Web 账号'
      }
    }
    return {
      ...baseStatus(),
      reauthRequired: true,
      message: `登录态校验失败：${authErrorMessage(err)}`
    }
  }
}

/** 给同步调用方取 token；渲染进程永远拿不到它。 */
export async function getWebAccessToken(): Promise<
  { ok: true; token: string; userId: string } | AuthFailure
> {
  const status = await getWebAuthStatus()
  if (!status.loggedIn) return fail('AUTH_FAILED', status.message)
  const stored = current ?? readStored()
  if (!stored) return fail('AUTH_FAILED', '登录态已失效，请重新登录')
  return { ok: true, token: stored.accessToken, userId: stored.userId }
}

/** 退出只清本地密文，不再向 Supabase 发网络请求。 */
export function logoutWebAccount(): WebAuthStatus {
  clearStored()
  return baseStatus()
}

/** 设置页展示用：只返回账号服务是否可用，不向渲染层返回环境、endpoint、项目 ref 或配置细节。 */
export function getWebAuthConfig(): WebAuthConfig {
  const config = resolveSyncConfig()
  return {
    configured: config.configured
  }
}
