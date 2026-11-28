import { randomUUID } from 'node:crypto'
import { getSetting, setSetting } from '../store/wasmSqlite'
import { getWebAccessToken } from '../auth'
import { resolveSyncConfig, assertNetworkTargetAllowed } from './api'
import {
  EMPTY_SNAPSHOT,
  appendRole,
  hasRoleName,
  isEmptySnapshot,
  newRole,
  normalizeRoleList,
  roleGroups,
  rolesFor,
  snapshotFromCloud,
  type RoleDef,
  type RoleOption,
  type RoleOptionGroup,
  type RolesSnapshot
} from '../../shared/parse/roles'
import type { ServerType } from '../../shared/parse/serverType'

/**
 * 角色档案同步（2026-11-27 站长拍板）。
 *
 * 口径（站长原话）：网页端已经有数据 → 同步到桌面端；网页端没有 → 把本地推上去。
 * 桌面端只做「读 + 追加」，删除/改名/门派/等级/绿通/点卡一律只在网页版改。
 *
 * 为什么不能各写一份：网页版 `saveRoles()` 是**整列覆盖** `roles_json`。
 * 桌面端如果也整列覆盖，两边各改一次就是后写者把对方新增的角色抹掉
 * ——和 2026-11-26 那次「云端空 roles 覆盖本机、化生丢了」是同一类事故。
 * 所以桌面端写入前必须先读云端最新再合并（read-modify-write）。
 */

const CACHE_KEY = 'roles_cache'

/** 本地缓存快照；读不到或格式坏了都当没缓存，不抛错（离线时桌面端还要能记账） */
export function readLocalRoles(): RolesSnapshot | null {
  try {
    const raw = getSetting(CACHE_KEY)
    if (!raw) return null
    return snapshotFromCloud(JSON.parse(raw))
  } catch {
    return null
  }
}

function writeLocalRoles(snap: RolesSnapshot): void {
  try {
    setSetting(CACHE_KEY, JSON.stringify(snap))
  } catch {
    // 缓存写失败不影响主流程：下次还能从云端重新拉
  }
}

/** 给渲染层用：只留下拉需要的字段，不把绿通/点卡这些计费字段送进 UI */
export function toOptions(roles: RoleDef[]): RoleOption[] {
  return roles.map((r) => ({ id: r.id, name: r.name, faction: r.faction, level: r.level }))
}

type CloudResult = { ok: true; snapshot: RolesSnapshot | null } | { ok: false; reason: string }

/** 读云端 roles_json。未登录 / 未配置都算「读不到」，不是错误，交给本地兜底 */
async function fetchCloudRoles(token: string, userId: string): Promise<CloudResult> {
  const config = resolveSyncConfig()
  if (!config.configured) return { ok: false, reason: config.error || '同步未配置' }
  const url =
    `${config.supabaseUrl}/rest/v1/user_settings` +
    `?select=roles_json&user_id=eq.${encodeURIComponent(userId)}&limit=1`
  try {
    assertNetworkTargetAllowed(config.supabaseUrl)
    const res = await fetch(url, {
      headers: {
        apikey: config.anonKey,
        Authorization: `Bearer ${token.trim()}`,
        Accept: 'application/json'
      }
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      return { ok: false, reason: `读取角色失败 HTTP ${res.status} ${text.slice(0, 120)}` }
    }
    const rows = (await res.json()) as Array<{ roles_json?: unknown }>
    const raw = Array.isArray(rows) && rows.length > 0 ? rows[0].roles_json : null
    return { ok: true, snapshot: snapshotFromCloud(raw) }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

/** 整列写回 roles_json（与网页版 `saveRoles` 同一个 upsert 语义） */
async function pushCloudRoles(
  token: string,
  userId: string,
  snap: RolesSnapshot
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const config = resolveSyncConfig()
  if (!config.configured) return { ok: false, reason: config.error || '同步未配置' }
  const url = `${config.supabaseUrl}/rest/v1/user_settings?on_conflict=user_id`
  try {
    assertNetworkTargetAllowed(config.supabaseUrl)
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        apikey: config.anonKey,
        Authorization: `Bearer ${token.trim()}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal'
      },
      body: JSON.stringify([{ user_id: userId, roles_json: snap }])
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      return { ok: false, reason: `写入角色失败 HTTP ${res.status} ${text.slice(0, 120)}` }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

export interface RolesLoadResult {
  roles: RoleOption[]
  /** 下拉分组（当前服在前，另一个服在后），任何一项都没角色时为空数组 */
  groups: RoleOptionGroup[]
  /** cloud=云端为准并已写回本地缓存；local=离线/未登录用本地缓存；pushed=云端为空，本地已推上去 */
  source: 'cloud' | 'local' | 'pushed'
  message?: string
}

/**
 * 当前这个服没有角色、但另一个服有的时候，必须说清楚。
 *
 * 否则站长看到空下拉只会以为「同步坏了」，其实是网页端那 5 个号都建在畅玩服、
 * 桌面端停在时间服。两个服的角色不能混成一份账（会串账），但选择要能选到，
 * 所以下拉里分组给出，提示里说明来源。
 */
function emptyBucketHint(snap: RolesSnapshot | null, server: ServerType): string {
  const current = rolesFor(snap, server).length
  const other: ServerType = server === 'time' ? 'free' : 'time'
  const otherCount = rolesFor(snap, other).length
  const otherName = other === 'free' ? '畅玩服' : '时间服'
  const selfName = server === 'free' ? '畅玩服' : '时间服'
  if (current > 0) return ''
  if (otherCount > 0) {
    return `${selfName}还没有建档，下面这些是${otherName}的 ${otherCount} 个号`
  }
  return `${selfName}还没有角色，点「＋ 新增」加一个`
}

function result(
  snap: RolesSnapshot | null,
  server: ServerType,
  source: RolesLoadResult['source'],
  message?: string
): RolesLoadResult {
  const groups = roleGroups(snap, server)
  return {
    roles: groups.flatMap((g) => g.roles),
    groups,
    source,
    message
  }
}

/**
 * 取某个服的角色列表。
 * 顺序：读云端 -> 有数据就以云端为准并刷新缓存 -> 云端为空且本地有就推上去 -> 都拿不到用本地缓存。
 */
export async function loadRoles(server: ServerType): Promise<RolesLoadResult> {
  const local = readLocalRoles()
  const auth = await getWebAccessToken()

  if (!auth.ok) {
    return result(local, server, 'local', '未登录，用的是本地缓存的角色')
  }

  const cloud = await fetchCloudRoles(auth.token, auth.userId)
  if (!cloud.ok) {
    return result(local, server, 'local', `云端读不到：${cloud.reason}`)
  }

  if (!isEmptySnapshot(cloud.snapshot)) {
    // 规则 1：网页端有数据，以它为准
    const snap = cloud.snapshot as RolesSnapshot
    writeLocalRoles(snap)
    return result(snap, server, 'cloud', emptyBucketHint(snap, server) || undefined)
  }

  // 规则 2：云端为空，本地有就推上去
  if (!isEmptySnapshot(local)) {
    const snap = local as RolesSnapshot
    const hint = emptyBucketHint(snap, server) || undefined
    const pushed = await pushCloudRoles(auth.token, auth.userId, snap)
    if (pushed.ok) {
      return result(snap, server, 'pushed', hint)
    }
    return result(snap, server, 'local', `角色只在本地：${pushed.reason}`)
  }

  return result(local, server, 'cloud', emptyBucketHint(local, server) || '还没有角色，点「＋ 新增」')
}

export interface RolesAddResult {
  ok: boolean
  roles: RoleOption[]
  groups: RoleOptionGroup[]
  message?: string
}

/**
 * 新增一个角色。
 * 先读云端最新（避免覆盖网页端刚加的行），追加后整列写回，同时更新本地缓存。
 * 新行的字段默认值与网页版 `normalizeRoleList()` 的兜底完全一致，
 * 否则网页版读到之后会把它「归一化」成另一个样子（绿通档位被悄悄冲掉）。
 */
export async function addRole(server: ServerType, nameRaw: unknown): Promise<RolesAddResult> {
  const name = typeof nameRaw === 'string' ? nameRaw.trim().slice(0, 20) : ''
  if (!name) return { ok: false, roles: [], groups: [], message: '角色名不能为空' }

  const auth = await getWebAccessToken()
  let snap: RolesSnapshot = readLocalRoles() ?? EMPTY_SNAPSHOT

  if (auth.ok) {
    const cloud = await fetchCloudRoles(auth.token, auth.userId)
    if (cloud.ok && !isEmptySnapshot(cloud.snapshot)) snap = cloud.snapshot as RolesSnapshot
  }

  if (hasRoleName(snap, server, name)) {
    return {
      ok: true,
      roles: toOptions(rolesFor(snap, server)),
      groups: roleGroups(snap, server),
      message: `「${name}」已经在列表里了`
    }
  }

  const role = newRole(name, randomUUID())
  const next: RolesSnapshot = appendRole(snap, server, role)

  writeLocalRoles(next)

  if (!auth.ok) {
    return {
      ok: true,
      roles: toOptions(rolesFor(next, server)),
      groups: roleGroups(next, server),
      message: '已加到本机；当前未登录，登录后会同步到网页端'
    }
  }

  const pushed = await pushCloudRoles(auth.token, auth.userId, next)
  if (!pushed.ok) {
    return {
      ok: true,
      roles: toOptions(rolesFor(next, server)),
      groups: roleGroups(next, server),
      message: `已加到本机，但没同步到云端：${pushed.reason}`
    }
  }
  return {
    ok: true,
    roles: toOptions(rolesFor(next, server)),
    groups: roleGroups(next, server)
  }
}

/** 供设置页显示同步状态（不联网） */
export function getRolesCacheSummary(): { hasCache: boolean; free: number; time: number } {
  const snap = readLocalRoles()
  return {
    hasCache: !!snap,
    free: snap?.byMode.free.length ?? 0,
    time: snap?.byMode.time.length ?? 0
  }
}

export { normalizeRoleList }
