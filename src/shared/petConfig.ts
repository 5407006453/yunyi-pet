/**
 * 灵宠形象配置（多形象架构预留）
 *
 * 未来要内置多套灵宠（猫娘 / 水獭娘 / 龙娘…）时，只需在渲染层 pet-config.ts
 * 里新增一项形象配置，组件与主进程都按 pet_id 查表取资源，不改业务逻辑。
 *
 * 这里只放跨进程共用的类型与常量，不直接 import 图片（图片是渲染层静态资源，
 * 主进程打包用不到，避免把 webp 拽进主进程产物）。
 */

export type PetSide = 'left' | 'right'

export type PetMoodKey = 'cold' | 'thinking' | 'ok' | 'warn'

/** 合法停靠侧取值，设置项落库存这个字符串 */
export const SIDES: readonly PetSide[] = ['left', 'right'] as const

export function normalizeSide(value: unknown, fallback: PetSide = 'right'): PetSide {
  return value === 'left' || value === 'right' ? value : fallback
}

/** 设置项键：悬浮窗停靠位置 */
export const SETTING_PET_SIDE = 'pet_side'

/** 设置项键：当前形象（多套皮肤的落地验证） */
export const SETTING_PET_SKIN = 'pet_skin'

/** 内置形象 id（渲染层按这个 id 查 pet-config 取素材） */
export const PET_SKINS = ['xiaoyi', 'otter', 'heisi'] as const
export type PetSkinId = (typeof PET_SKINS)[number]

export const DEFAULT_PET_SKIN: PetSkinId = 'xiaoyi'

export function normalizeSkin(value: unknown, fallback: PetSkinId = DEFAULT_PET_SKIN): PetSkinId {
  return value === 'xiaoyi' || value === 'otter' || value === 'heisi' ? value : fallback
}

/** 设置项键：当前站姿（同一皮肤下的不同动作变体，default 为原配站姿） */
export const SETTING_PET_STAND = 'pet_stand'

/** 站姿变体 id：default 原配；stand1..stand4 为复刻动作站姿 */
export const PET_STANDS = ['default', 'stand1', 'stand2', 'stand3', 'stand4'] as const
export type PetStandId = (typeof PET_STANDS)[number]

export const DEFAULT_PET_STAND: PetStandId = 'default'

export function normalizeStand(value: unknown, fallback: PetStandId = DEFAULT_PET_STAND): PetStandId {
  return (PET_STANDS as readonly string[]).includes(String(value)) ? (value as PetStandId) : fallback
}
