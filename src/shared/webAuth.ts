/** 主进程 / preload / 渲染层共享的 Web 登录类型（只描述状态，不含 token）。 */

export type WebAuthStatus = {
  loggedIn: boolean
  email: string | null
  /** 网页版用户名（内部邮箱会反解成它，设置页展示用） */
  username: string | null
  userId: string | null
  expiresAt: number | null
  reauthRequired: boolean
  message: string
  configured: boolean
}

export type WebAuthConfig = {
  /** 账号服务是否可用；不向渲染层暴露环境、地址或密钥信息 */
  configured: boolean
}

export type AuthFailure = {
  ok: false
  code:
    | 'CONFIG_MISSING'
    | 'PRODUCTION_BLOCKED'
    | 'ENCRYPTION_UNAVAILABLE'
    | 'INVALID_INPUT'
    | 'AUTH_FAILED'
    | 'RATE_LIMITED'
    | 'NETWORK'
    | 'STORAGE_FAILED'
  message: string
}

export type AuthSuccess = {
  ok: true
  status: WebAuthStatus
}

export type LoginResult = AuthSuccess | AuthFailure
