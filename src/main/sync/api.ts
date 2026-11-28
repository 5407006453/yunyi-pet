import type { WebInventoryItem, WebTradeRecord } from '../../shared/parse/web-mapper'

/**
 * Web 同步网络适配层（纯函数，不依赖 Electron）。
 *
 * 安全策略（P0-D5 起为硬红线，无开关可放行）：
 * - 只允许 MHak-tools-staging（ref vjrzmbqyeiywttelurtj）
 * - 指向生产 ref 时一律 PRODUCTION_BLOCKED，不发起 fetch；`YUNYI_ALLOW_PRODUCTION` 已废弃
 * - 出口再设一道独立闸门 assertNetworkTargetAllowed()：非预发 host 直接抛 ProductionTargetError
 * - 不读取、不写入业务库的 service_role key；只接受 publishable / anon key + 用户 JWT
 * - 401 一律返回 AUTH_EXPIRED，由调用方提示重新登录
 *
 * Supabase 项目 ref：
 * - staging:    vjrzmbqyeiywttelurtj
 * - production: izizhydnnitvxcpnkhue
 */

export const STAGING_PROJECT_REF = 'vjrzmbqyeiywttelurtj'
export const PRODUCTION_PROJECT_REF = 'izizhydnnitvxcpnkhue'
export const STAGING_SUPABASE_URL = `https://${STAGING_PROJECT_REF}.supabase.co`

export type ServerType = 'free' | 'time'

export type SyncErrorCode =
  | 'CONFIG_MISSING'
  | 'PRODUCTION_BLOCKED'
  | 'NOT_STAGING'
  | 'AUTH_EXPIRED'
  | 'FORBIDDEN'
  | 'SERVER_TYPE_MISMATCH'
  | 'INVALID_PAYLOAD'
  | 'NETWORK'
  | 'HTTP_ERROR'

export type SyncFailure = {
  ok: false
  code: SyncErrorCode
  message: string
  status?: number
  details?: unknown
}

export type SyncSuccess<T> = {
  ok: true
  rows: T[]
  status: number
}

export type SyncResult<T> = SyncSuccess<T> | SyncFailure

export type SyncRuntimeConfig = {
  supabaseUrl: string
  anonKey: string
  projectRef: string
  staging: boolean
  configured: boolean
  error: string | null
}

export type SyncRequestOptions = {
  /** 不传时从环境变量 / staging 默认值解析 */
  supabaseUrl?: string
  anonKey?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

const TRADE_SELECT =
  'id,type,item_name,quantity,buy_price,sell_price,fee_rate,buy_channel,sell_channel,role,trade_at,cost_basis,server_type,user_id'
// 迁移未执行的项目（生产库 P0-D7 之前）没有 cost_basis 列：降级口径保留一份，命中 42703 时自动重试
const TRADE_SELECT_LEGACY =
  'id,type,item_name,quantity,buy_price,sell_price,fee_rate,buy_channel,sell_channel,role,trade_at,server_type,user_id'
const INVENTORY_SELECT = 'id,name,category,source,stock,mhb_price,server_type,user_id'
const TRADE_ALLOWED_KEYS = new Set(TRADE_SELECT.split(','))
const TRADE_ALLOWED_KEYS_LEGACY = new Set(TRADE_SELECT_LEGACY.split(','))
const INVENTORY_ALLOWED_KEYS = new Set(INVENTORY_SELECT.split(','))

const GENERATED_OR_LOCAL_COLUMNS = [
  'fee',
  'gross_profit',
  'net_profit',
  'created_at',
  'updated_at',
  'deleted_at',
  'itemKey',
  'serverType',
  'itemCategory',
  'itemAttrs'
]

/** 是否显式放行生产库（staging.env 里的 YUNYI_ALLOW_PRODUCTION=1） */
function productionAllowed(): boolean {
  return String(process.env.YUNYI_ALLOW_PRODUCTION || '').trim() === '1'
}

/**
 * 从环境变量解析配置。
 * 默认 URL 固定 staging；只有显式 `YUNYI_ALLOW_PRODUCTION=1` 才允许生产库。
 * key 必须由本地环境配置，代码里不硬编码任何密钥。
 */
export function resolveSyncConfig(env: NodeJS.ProcessEnv = process.env): SyncRuntimeConfig {
  const rawUrl = String(env.YUNYI_WEB_SUPABASE_URL || STAGING_SUPABASE_URL).trim()
  const anonKey = String(env.YUNYI_WEB_SUPABASE_ANON_KEY || '').trim()
  const allowProduction = String(env.YUNYI_ALLOW_PRODUCTION || '').trim() === '1'
  const checked = assertStagingEndpoint(rawUrl, allowProduction)

  if (!checked.ok) {
    return {
      supabaseUrl: rawUrl,
      anonKey,
      projectRef: checked.projectRef,
      staging: false,
      configured: false,
      error: checked.message
    }
  }

  const keyError = anonKey ? validatePublicKey(anonKey) : '未配置 YUNYI_WEB_SUPABASE_ANON_KEY'
  return {
    supabaseUrl: checked.url,
    anonKey,
    projectRef: checked.projectRef,
    staging: checked.projectRef === STAGING_PROJECT_REF,
    configured: Boolean(anonKey) && !keyError,
    error: keyError
  }
}

/**
 * 只允许 https + 白名单内的 ref（预发 / 生产）。
 *
 * 2026-11-25 产品红线：生产 ref 默认一律拒绝。
 * 2026-11-26 站长拍板「桌宠与网页版统一生产库」后改为**显式开关放行**：
 * 只有 `YUNYI_ALLOW_PRODUCTION=1`（与 URL/key 同一份 staging.env）才允许生产 ref；
 * 开关缺失或取其他值仍然硬拦，防呆属性保留。
 * `allowProduction` 参数优先于环境变量，便于调用方与测试显式指定。
 */
export function assertStagingEndpoint(
  rawUrl: string,
  allowProduction: boolean = String(process.env.YUNYI_ALLOW_PRODUCTION || '').trim() === '1'
):
  | { ok: true; url: string; projectRef: string }
  | { ok: false; message: string; projectRef: string } {
  let url: URL
  try {
    url = new URL(String(rawUrl).trim())
  } catch {
    return { ok: false, message: 'Supabase URL 不是合法 URL', projectRef: '' }
  }

  if (url.protocol !== 'https:') {
    return { ok: false, message: 'Supabase URL 必须是 https', projectRef: '' }
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    return { ok: false, message: 'Supabase URL 只允许 https://<project-ref>.supabase.co 根地址', projectRef: '' }
  }

  const projectRef = url.hostname.split('.')[0]
  const stagingHost = `${STAGING_PROJECT_REF}.supabase.co`
  const productionHost = `${PRODUCTION_PROJECT_REF}.supabase.co`
  // 生产库：默认硬拦截；只有显式开关（YUNYI_ALLOW_PRODUCTION=1）才放行
  if (url.hostname === productionHost) {
    if (!allowProduction) {
      return {
        ok: false,
        message: `禁止连接生产库（ref ${PRODUCTION_PROJECT_REF}）：需要在 staging.env 显式设置 YUNYI_ALLOW_PRODUCTION=1`,
        projectRef
      }
    }
    return { ok: true, url: url.origin, projectRef }
  }
  if (url.hostname !== stagingHost) {
    return {
      ok: false,
      message: `只允许连接 MHak-tools / MHak-tools-staging，收到 host ${url.hostname || '(空)'}`,
      projectRef
    }
  }
  return { ok: true, url: url.origin, projectRef }
}

/** 打到生产 ref 时抛这个：网络出口的最后一道闸，比配置层更靠近 fetch */
export class ProductionTargetError extends Error {
  readonly code = 'PRODUCTION_BLOCKED'
  constructor(message: string) {
    super(message)
    this.name = 'ProductionTargetError'
  }
}

/**
 * 出口守卫（防呆设计）：任何真实网络请求前都过一遍。
 * 配置层（resolveSyncConfig）已经会拦截生产 ref，但配置可能被改错、被绕过、
 * 或某个调用方直接传了 options.supabaseUrl —— 所以这一层必须是独立的、抛异常的硬闸。
 * 生产 ref 只有在 `YUNYI_ALLOW_PRODUCTION=1` 时才放行（2026-11-26 站长拍板）。
 */
export function assertNetworkTargetAllowed(
  targetUrl: string,
  allowProduction: boolean = String(process.env.YUNYI_ALLOW_PRODUCTION || '').trim() === '1'
): void {
  const host = (() => {
    try {
      return new URL(String(targetUrl)).hostname
    } catch {
      return ''
    }
  })()
  if (!host) throw new ProductionTargetError(`Supabase 目标地址非法：${String(targetUrl)}`)
  if (host === `${PRODUCTION_PROJECT_REF}.supabase.co` || host.startsWith(`${PRODUCTION_PROJECT_REF}.`)) {
    if (allowProduction) return
    throw new ProductionTargetError(
      `已拦截：目标指向生产库 ${host}（ref ${PRODUCTION_PROJECT_REF}）。需要在 staging.env 显式设置 YUNYI_ALLOW_PRODUCTION=1`
    )
  }
  if (host !== `${STAGING_PROJECT_REF}.supabase.co`) {
    throw new ProductionTargetError(`已拦截：目标不在白名单内，收到 ${host}`)
  }
}

function validatePublicKey(key: string): string | null {
  if (key.startsWith('sb_secret_') || key.includes('service_role')) {
    return '禁止在客户端使用 service_role / secret key，只允许 publishable / anon key'
  }
  if (key.length < 20) return 'Supabase anon/publishable key 长度异常'
  return null
}

function configFromOptions(options: SyncRequestOptions): SyncRuntimeConfig {
  if (options.supabaseUrl || options.anonKey) {
    const url = String(options.supabaseUrl || '').trim()
    const anonKey = String(options.anonKey || '').trim()
    const allowProduction = String(process.env.YUNYI_ALLOW_PRODUCTION || '').trim() === '1'
    const checked = assertStagingEndpoint(url, allowProduction)
    if (!checked.ok) {
      return {
        supabaseUrl: url,
        anonKey,
        projectRef: checked.projectRef,
        staging: false,
        configured: false,
        error: checked.message
      }
    }
    const keyError = anonKey ? validatePublicKey(anonKey) : '未配置 Web publishable key'
    return {
      supabaseUrl: checked.url,
      anonKey,
      projectRef: checked.projectRef,
      staging: checked.projectRef === STAGING_PROJECT_REF,
      configured: Boolean(anonKey) && !keyError,
      error: keyError
    }
  }
  return resolveSyncConfig()
}

function isServerType(value: unknown): value is ServerType {
  return value === 'free' || value === 'time'
}

function unauthorized(message = '登录已过期，请重新登录 Web 账号'): SyncFailure {
  return { ok: false, code: 'AUTH_EXPIRED', status: 401, message }
}

function invalid(message: string, details?: unknown): SyncFailure {
  return { ok: false, code: 'INVALID_PAYLOAD', message, details }
}

function checkRows(rows: unknown, serverType: ServerType, allowedKeys: Set<string>): string | null {
  if (!Array.isArray(rows) || rows.length === 0) return '没有可同步的数据'
  for (const [index, row] of rows.entries()) {
    if (!row || typeof row !== 'object') return `第 ${index + 1} 行不是对象`
    const r = row as Record<string, unknown>
    if (!isServerType(r.server_type)) return `第 ${index + 1} 行缺少合法 server_type`
    if (r.server_type !== serverType) {
      return `第 ${index + 1} 行 server_type=${String(r.server_type)}，与本次批次 ${serverType} 不一致`
    }
    for (const key of Object.keys(r)) {
      if (!allowedKeys.has(key)) return `第 ${index + 1} 行包含契约外字段 ${key}`
    }
    for (const key of GENERATED_OR_LOCAL_COLUMNS) {
      if (key in r) return `第 ${index + 1} 行包含禁止字段 ${key}`
    }
  }
  return null
}

async function requestRows<T>(
  table: 'trade_records' | 'inventory_items',
  rows: unknown[],
  token: string,
  serverType: ServerType,
  select: string,
  allowedKeys: Set<string>,
  options: SyncRequestOptions
): Promise<SyncResult<T>> {
  if (!token || !token.trim()) {
    return unauthorized('没有登录 Token，请先登录 Web 账号')
  }
  if (!isServerType(serverType)) return invalid('serverType 只能是 free / time')

  const rowError = checkRows(rows, serverType, allowedKeys)
  if (rowError) return invalid(rowError)

  const config = configFromOptions(options)
  if (!config.configured) {
    // 生产 ref 未放行（缺 YUNYI_ALLOW_PRODUCTION=1）才叫 PRODUCTION_BLOCKED；
    // 已放行但 key 缺失属于配置不完整，不能报成「被拦截」。
    const code =
      config.projectRef === PRODUCTION_PROJECT_REF && !productionAllowed()
        ? 'PRODUCTION_BLOCKED'
        : 'CONFIG_MISSING'
    return {
      ok: false,
      code,
      message: config.error || '同步配置不完整',
      details: { projectRef: config.projectRef }
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = Number(options.timeoutMs ?? 30_000)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1_000, timeoutMs))

  const url = `${config.supabaseUrl}/rest/v1/${table}?on_conflict=id&select=${encodeURIComponent(select)}`
  let response: Response
  try {
    // 最后一道闸：目标不是预发就直接抛错，一个字节都不发出去
    assertNetworkTargetAllowed(config.supabaseUrl)
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        apikey: config.anonKey,
        Authorization: `Bearer ${token.trim()}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Prefer: 'resolution=merge-duplicates,return=representation'
      },
      body: JSON.stringify(rows),
      signal: controller.signal
    })
  } catch (err) {
    if (err instanceof ProductionTargetError) {
      return {
        ok: false,
        code: 'PRODUCTION_BLOCKED',
        message: err.message,
        details: { table, blockedBy: 'assertNetworkTargetAllowed' }
      }
    }
    return {
      ok: false,
      code: 'NETWORK',
      message: `连不上 ${config.projectRef || 'Web 服务'}：${(err as Error).message}`,
      details: { table }
    }
  } finally {
    clearTimeout(timer)
  }

  let body: unknown = null
  const text = await response.text()
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = text.slice(0, 240)
    }
  }

  if (response.status === 401) return unauthorized()
  if (response.status === 403) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      status: 403,
      message: 'Web 端拒绝了写入（RLS / 权限不足）；请确认已登录且 user_id 与 JWT 一致',
      details: body
    }
  }
  if (!response.ok) {
    const detail =
      body && typeof body === 'object'
        ? (body as { message?: string; details?: string; hint?: string; code?: string })
        : null
    return {
      ok: false,
      code: 'HTTP_ERROR',
      status: response.status,
      message: detail?.message || `Web 端返回 HTTP ${response.status}`,
      details: body
    }
  }

  if (Array.isArray(body)) return { ok: true, rows: body as T[], status: response.status }
  return { ok: true, rows: [], status: response.status }
}

/**
 * 写 trade_records。
 * serverType 是本次批次的服；行内 server_type 必须与它一致，防止把时间服数据写进 free。
 */
export async function postTradeRecords(
  records: WebTradeRecord[],
  token: string,
  serverType: ServerType,
  options: SyncRequestOptions = {}
): Promise<SyncResult<WebTradeRecord>> {
  const res = await requestRows<WebTradeRecord>(
    'trade_records',
    records,
    token,
    serverType,
    TRADE_SELECT,
    TRADE_ALLOWED_KEYS,
    options
  )
  // 云端还缺 cost_basis 列（迁移未执行）：把该字段剥掉重发，绝不因少一列丢掉整批账。
  // 注意只在「列不存在」这一种错误下重试，其他 HTTP 错误原样回给调用方。
  if (!res.ok && res.code === 'HTTP_ERROR' && /cost_basis/i.test(String(res.message ?? ''))) {
    const stripped = records.map((r) => {
      const clone = { ...r } as WebTradeRecord & { cost_basis?: unknown }
      delete (clone as { cost_basis?: unknown }).cost_basis
      return clone as WebTradeRecord
    })
    return requestRows<WebTradeRecord>(
      'trade_records',
      stripped,
      token,
      serverType,
      TRADE_SELECT_LEGACY,
      TRADE_ALLOWED_KEYS_LEGACY,
      options
    )
  }
  return res
}

/** 写 inventory_items；同样要求行内 server_type 与批次服一致。 */
export async function postInventoryItems(
  items: WebInventoryItem[],
  token: string,
  serverType: ServerType,
  options: SyncRequestOptions = {}
): Promise<SyncResult<WebInventoryItem>> {
  return requestRows<WebInventoryItem>(
    'inventory_items',
    items,
    token,
    serverType,
    INVENTORY_SELECT,
    INVENTORY_ALLOWED_KEYS,
    options
  )
}

/** 给设置页 / 测试脚本看的只读配置摘要，不含 key。 */
export function getSyncConfigSummary(): {
  endpoint: string
  projectRef: string
  staging: boolean
  configured: boolean
  error: string | null
} {
  const config = resolveSyncConfig()
  return {
    endpoint: config.supabaseUrl,
    projectRef: config.projectRef,
    staging: config.staging,
    configured: config.configured,
    error: config.error
  }
}
