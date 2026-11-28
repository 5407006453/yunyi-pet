import type { ServerType } from './serverType'

/**
 * 角色档案（与网页版 `src/context/RolesContext.tsx` 的 `RoleDef` 同形）。
 *
 * 为什么要在这里重复定义一遍而不是跨仓 import：
 * 两仓是独立 git 仓库，跨仓共用代码对单人是纯负担（这是 2026-11-26 卡七
 * 那次已经定过的口径——跨仓不共用代码，共用契约）。所以这里的字段名、
 * 默认值、归一化行为都必须和网页版保持一致，改一边就要改另一边。
 *
 * 关键约束（2026-11-27 新增角色同步）：
 * - 云端 `user_settings.roles_json` 是唯一真源；桌面端只做本地缓存。
 * - 桌面端只负责「读 + 追加」，删除/改名/门派/等级/绿通/点卡一律只在网页版改。
 * - 写入必须是完整 RoleDef（带全部字段的默认值），否则网页版的
 *   `normalizeRoleList()` 会把缺字段的行补成默认值，看起来能用，实际把
 *   用户已经设过的绿通档位悄悄冲掉。
 */
export type GreenPassTier = 'none' | 'p90' | 'p540'
export type GrowthPackTier = 'none' | 'p60'
export type RoleBillingPlan = 'standard' | 'monthly' | 'yearly'

export interface RoleDef {
  id: string
  name: string
  /** 门派，如 化生寺、狮驼岭 */
  faction: string
  /** 等级，网页版默认 175 */
  level: number
  note: string
  /** @deprecated 旧版绿通剩余天数，仅为迁移兼容保留 */
  greenPassDays: string
  /** @deprecated 旧版礼包剩余天数，同上 */
  growthPackDays: string
  greenPassTier: GreenPassTier
  growthPackTier: GrowthPackTier
  greenPassEndsOn: string | null
  growthPackEndsOn: string | null
  billingPlan: RoleBillingPlan
  /** 普通点卡余额（点）；null = 未录入，不封顶 */
  balancePoints: number | null
}

export interface RolesByMode {
  free: RoleDef[]
  time: RoleDef[]
}

/** 渲染层只关心「下拉里有什么」，不需要绿通/点卡这些计费字段 */
export interface RoleOption {
  id: string
  name: string
  faction: string
  level: number
}

/**
 * 下拉分组：当前服在前，另一个服在后。
 *
 * 为什么要给两个服都送进下拉：站长的号在网页端全建在畅玩服，
 * 桌面端停在时间服时下拉就是空的 —— 空下拉会逼玩家退回手打，
 * 手打就会把「化生」打出「化生1」变成两个角色，网页端按角色统计又对不上。
 * 分组显示既能选到，又能一眼看出哪些号是哪个服的。
 */
export interface RoleOptionGroup {
  server: ServerType
  label: string
  roles: RoleOption[]
}

/** 两个服合并成下拉分组，当前服排第一；同名角色只保留当前服那条，避免下拉里出现两个「化生」分不清 */
export function roleGroups(snap: RolesSnapshot | null, current: ServerType): RoleOptionGroup[] {
  const other: ServerType = current === 'time' ? 'free' : 'time'
  const label = (s: ServerType): string => (s === 'free' ? '畅玩服' : '时间服')
  const currentRoles = rolesFor(snap, current)
  const taken = new Set(currentRoles.map((r) => r.name))
  const otherRoles = rolesFor(snap, other).filter((r) => !taken.has(r.name))
  // 两组都返回、不过滤空组：另一服那组在界面上渲染成「切过去才能选」的灰项，
  // 既让玩家看见号在哪，又不会把畅玩服的号记到时间服的账上。
  return [
    { server: current, label: label(current), roles: currentRoles.map(toOption) },
    { server: other, label: label(other), roles: otherRoles.map(toOption) }
  ]
}

function toOption(r: RoleDef): RoleOption {
  return { id: r.id, name: r.name, faction: r.faction, level: r.level }
}

/** 与网页版 `RolesSnapshot` 同版本号：v2 起角色按服务器模式隔离 */
export interface RolesSnapshot {
  version: 2
  byMode: RolesByMode
}

export const EMPTY_SNAPSHOT: RolesSnapshot = {
  version: 2,
  byMode: { free: [], time: [] }
}

/** 网页版 `inferFaction` 的简化版：只认得名字里带门派的常见写法，认不出就留空 */
export function inferFaction(name: string): string {
  const known = [
    '化生寺',
    '狮驼岭',
    '大唐官府',
    '方寸山',
    '女儿村',
    '天宫',
    '龙宫',
    '普陀山',
    '五庄观',
    '阴曹地府',
    '魔王寨',
    '盘丝洞',
    '神木林',
    '凌波城',
    '无底洞',
    '花果山',
    '女魃墓',
    '天机城'
  ]
  for (const f of known) {
    if (name.includes(f)) return f
  }
  return ''
}

/**
 * 新建一个角色。默认值与网页版 `normalizeRoleList()` 的兜底一致，
 * 保证桌面端建的角色被网页版读到之后不会被「归一化」成另一个样子。
 */
export function newRole(name: string, id: string): RoleDef {
  const trimmed = name.trim().slice(0, 20)
  return {
    id,
    name: trimmed,
    faction: inferFaction(trimmed),
    level: 175,
    note: '',
    greenPassDays: '无',
    growthPackDays: '无',
    greenPassTier: 'none',
    growthPackTier: 'none',
    greenPassEndsOn: null,
    growthPackEndsOn: null,
    billingPlan: 'standard',
    balancePoints: null
  }
}

/** 只保留 id + name 都合法的行；脏行丢弃，不因为一行脏数据丢整份列表（与网页版同策略） */
export function normalizeRoleList(input: unknown): RoleDef[] | null {
  if (!Array.isArray(input)) return null
  const valid = input.filter(
    (r): r is Record<string, unknown> =>
      !!r && typeof r === 'object' && typeof (r as Record<string, unknown>).id === 'string' && typeof (r as Record<string, unknown>).name === 'string'
  )
  if (valid.length === 0) return null
  return valid.map((r) => {
    const d = newRole(String(r.name), String(r.id))
    return {
      ...d,
      faction: typeof r.faction === 'string' && r.faction ? r.faction : d.faction,
      level: typeof r.level === 'number' && Number.isFinite(r.level) ? r.level : d.level,
      note: typeof r.note === 'string' ? r.note : '',
      greenPassDays: typeof r.greenPassDays === 'string' && r.greenPassDays ? r.greenPassDays : '无',
      growthPackDays: typeof r.growthPackDays === 'string' && r.growthPackDays ? r.growthPackDays : '无',
      greenPassTier:
        r.greenPassTier === 'p90' || r.greenPassTier === 'p540' ? r.greenPassTier : 'none',
      growthPackTier: r.growthPackTier === 'p60' ? 'p60' : 'none',
      greenPassEndsOn: typeof r.greenPassEndsOn === 'string' ? r.greenPassEndsOn : null,
      growthPackEndsOn: typeof r.growthPackEndsOn === 'string' ? r.growthPackEndsOn : null,
      billingPlan:
        r.billingPlan === 'monthly' || r.billingPlan === 'yearly' ? r.billingPlan : 'standard',
      balancePoints:
        typeof r.balancePoints === 'number' && Number.isFinite(r.balancePoints)
          ? Math.max(0, r.balancePoints)
          : null
    }
  })
}

/** 云端 roles_json → 快照。兼容老格式（直接是数组 = 还没分服） */
export function snapshotFromCloud(raw: unknown): RolesSnapshot | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const byModeRaw = obj.byMode && typeof obj.byMode === 'object' ? (obj.byMode as Record<string, unknown>) : null
  if (!byModeRaw) {
    // v1 老格式：roles_json 直接是 RoleDef[]，全部归畅玩服
    const legacy = normalizeRoleList(raw)
    if (!legacy) return null
    return { version: 2, byMode: { free: legacy, time: [] } }
  }
  const free = normalizeRoleList(byModeRaw.free) ?? []
  const time = normalizeRoleList(byModeRaw.time) ?? []
  if (free.length === 0 && time.length === 0) return null
  return { version: 2, byMode: { free, time } }
}

export function isEmptySnapshot(snap: RolesSnapshot | null): boolean {
  if (!snap) return true
  return snap.byMode.free.length === 0 && snap.byMode.time.length === 0
}

export function rolesFor(snap: RolesSnapshot | null, server: ServerType): RoleDef[] {
  if (!snap) return []
  return server === 'time' ? snap.byMode.time : snap.byMode.free
}

/**
 * 往某个服追加一个角色，**另一个服原样保留**。
 *
 * 这是最容易写错的一步：网页版 `saveRoles()` 是整列覆盖 roles_json，
 * 桌面端如果只写自己那一服，另一服的角色就全没了。所以合并必须在纯函数里做，
 * 并且要有单测钉住「加时间服角色不会碰畅玩服列表」。
 */
export function appendRole(snap: RolesSnapshot, server: ServerType, role: RoleDef): RolesSnapshot {
  return {
    version: 2,
    byMode: {
      free: server === 'free' ? [...snap.byMode.free, role] : snap.byMode.free,
      time: server === 'time' ? [...snap.byMode.time, role] : snap.byMode.time
    }
  }
}

/** 某个服里是否已有同名角色（同名就算重复，不区分大小写之外的差异） */
export function hasRoleName(snap: RolesSnapshot, server: ServerType, name: string): boolean {
  return rolesFor(snap, server).some((r) => r.name === name)
}
