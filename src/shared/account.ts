/**
 * 「账号」在当前产品里有两个名字：用户在网页版注册时填的是**用户名**（2–20 位字母数字下划线），
 * Supabase 真正存的是 `用户名小写@mhxy.example.com`。
 *
 * 这段规则必须和网页版 `src/context/AuthContext.tsx` 里的 `usernameToEmail()` 逐字一致 ——
 * 两边一旦漂移，用户就会遇到「网页版注册完、桌面端登不上」。
 * 2026-11-27 的事故就是桌面端只认邮箱格式，用户填 `ceshi` 直接被前端挡回去。
 */

export const ACCOUNT_EMAIL_DOMAIN = 'mhxy.example.com'

/** 与网页版注册校验完全一致：2–20 位字母、数字、下划线 */
export const ACCOUNT_USERNAME_RE = /^[A-Za-z0-9_]{2,20}$/

/** 用户名 → 内部邮箱（统一小写） */
export function usernameToEmail(username: string): string {
  return `${username.trim().toLowerCase()}@${ACCOUNT_EMAIL_DOMAIN}`
}

/** 内部邮箱 → 用户名；不是本产品内部域名就返回 null */
export function emailToUsername(email: string): string | null {
  const at = email.indexOf('@')
  if (at <= 0) return null
  const domain = email.slice(at + 1).toLowerCase()
  if (domain !== ACCOUNT_EMAIL_DOMAIN) return null
  return email.slice(0, at).toLowerCase()
}

export type ResolvedIdentifier =
  | { ok: true; email: string; username: string; viaUsername: boolean }
  | { ok: false; reason: string }

/**
 * 把用户输入变成能交给 Supabase 的邮箱。
 * - 带 `@` → 当作完整邮箱（老用户、真实邮箱账号都能继续用）
 * - 不带 `@` → 当作网页版用户名，按同一条规则映射
 *
 * 两条都不合规矩时给出**能照着改**的提示，不返回笼统的「请输入合法的邮箱和密码」。
 */
export function resolveLoginIdentifier(raw: unknown): ResolvedIdentifier {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return { ok: false, reason: '请输入网页版注册的用户名，或完整邮箱' }
  if (text.length > 254) return { ok: false, reason: '输入太长了，用户名最多 20 位' }

  if (text.includes('@')) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
      return { ok: false, reason: '邮箱格式不对：需要形如 name@example.com' }
    }
    const email = text.toLowerCase()
    return {
      ok: true,
      email,
      username: emailToUsername(email) ?? email.slice(0, email.indexOf('@')),
      viaUsername: false
    }
  }

  if (!ACCOUNT_USERNAME_RE.test(text)) {
    return {
      ok: false,
      reason: '用户名需要 2–20 位字母、数字或下划线（和网页版注册规则一致）'
    }
  }
  return {
    ok: true,
    email: usernameToEmail(text),
    username: text.toLowerCase(),
    viaUsername: true
  }
}
