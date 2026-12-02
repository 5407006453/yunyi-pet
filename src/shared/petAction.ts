/**
 * 灵宠自主动作的口径（小驿设置 → 动作）
 *
 * 只有两个旋钮，都落 app_settings，主进程不动手，渲染层自己按它决定要不要动：
 * - pet_actions：'fixed' 原地不动（只留呼吸眨眼）/ 'auto' 按时间自己切换动作
 * - pet_sit：    会不会坐下（'on' 会坐 / 'off' 一直站着）。贴边落座在全身档 + 有坐姿素材时
 *                两种模式都认；自主坐站循环只在 'auto' 下跑
 *
 * 放在 shared 里是因为设置页与桌宠窗口两处都要读同一份 id 与默认值，
 * 免得一边写 'fixed' 另一边认 'still' 这种对不上的低级错。
 */

export const SETTING_PET_ACTIONS = 'pet_actions'
export const SETTING_PET_SIT = 'pet_sit'

export type PetActionMode = 'fixed' | 'auto'
export type PetSitMode = 'on' | 'off'

export const DEFAULT_PET_ACTION_MODE: PetActionMode = 'auto'
export const DEFAULT_PET_SIT: PetSitMode = 'on'

export const PET_ACTION_MODES = [
  {
    id: 'fixed' as PetActionMode,
    name: '固定',
    hint: '原地不动，只留呼吸眨眼；贴边缩进时坐着'
  },
  {
    id: 'auto' as PetActionMode,
    name: '按时间切换',
    hint: '隔一阵自己动一下（晃动、缩放回弹，会坐下时还会坐一会儿）'
  }
] as const

export function normalizeActionMode(raw: unknown): PetActionMode {
  return raw === 'fixed' ? 'fixed' : 'auto'
}

export function normalizePetSit(raw: unknown): PetSitMode {
  return raw === 'off' ? 'off' : 'on'
}
