/**
 * 渲染层灵宠形象注册表（多形象架构 · P2 首次落地两套）
 *
 * 新增皮肤（龙娘 …）：把素材放进 assets/pet/，在下面加一项 + 在 shared/petConfig.ts
 * 的 PET_SKINS 里登记 id，设置页的换装卡片和表情状态机都不用改。
 *
 * 素材按 1×/2× 两套出（见 scripts/harden-pet-assets.mjs / scripts/make-otter-skin.mjs）：
 * - src    264×264，和显示尺寸 1:1，DPR=1 时浏览器零重采样，最锐
 * - src2x  528×528，高分屏由 <img srcSet> 自动挑，避免硬拉伸
 */

import petMain from './assets/pet/pet_main.webp'
import petMain2x from './assets/pet/pet_main@2x.webp'
import expCold from './assets/pet/exp_cold.webp'
import expCold2x from './assets/pet/exp_cold@2x.webp'
import expThink from './assets/pet/exp_think.webp'
import expThink2x from './assets/pet/exp_think@2x.webp'
import expOk from './assets/pet/exp_ok.webp'
import expOk2x from './assets/pet/exp_ok@2x.webp'
import expWarn from './assets/pet/exp_warn.webp'
import expWarn2x from './assets/pet/exp_warn@2x.webp'

import otterIdle from './assets/pet/otter_idle.webp'
import otterIdle2x from './assets/pet/otter_idle@2x.webp'
import otterThink from './assets/pet/otter_think.webp'
import otterThink2x from './assets/pet/otter_think@2x.webp'
import otterOk from './assets/pet/otter_ok.webp'
import otterOk2x from './assets/pet/otter_ok@2x.webp'
import otterWarn from './assets/pet/otter_warn.webp'
import otterWarn2x from './assets/pet/otter_warn@2x.webp'

import xiaoyiThumb from './assets/pet/xiaoyi_thumb.webp'
import otterThumb from './assets/pet/otter_thumb.webp'
import type { PetMoodKey } from '../../shared/petConfig'

export interface PetExpression {
  mood: PetMoodKey
  label: string
  /** 1×：264 显示尺寸的 1:1 素材 */
  src: string
  /** 2×：高分屏用 */
  src2x?: string
}

export interface PetConfig {
  petId: string
  name: string
  /** 换装卡片上的定位描述 */
  tag: string
  /** 设置页换装缩略图（96px） */
  thumb: string
  main: string
  main2x?: string
  expressions: Record<PetMoodKey, PetExpression>
}

/** 内置形象 1：白毛机能风猫娘「小驿」 */
export const PET_XIAOYI: PetConfig = {
  petId: 'xiaoyi',
  name: '小驿',
  tag: '白发机能猫娘 · 原画 1330',
  thumb: xiaoyiThumb,
  main: petMain,
  main2x: petMain2x,
  expressions: {
    cold: { mood: 'cold', label: '待机·冷酷', src: expCold, src2x: expCold2x },
    thinking: { mood: 'thinking', label: '解析中', src: expThink, src2x: expThink2x },
    ok: { mood: 'ok', label: '确认·OK', src: expOk, src2x: expOk2x },
    warn: { mood: 'warn', label: '警告·指账本', src: expWarn, src2x: expWarn2x }
  }
}

/** 内置形象 2：Q 版水獭娘（P2 多形象落地验证，四态各有独立立绘） */
export const PET_OTTER: PetConfig = {
  petId: 'otter',
  name: '水獭娘',
  tag: 'Q 版四头身 · 青绿机外套',
  thumb: otterThumb,
  main: otterIdle,
  main2x: otterIdle2x,
  expressions: {
    cold: { mood: 'cold', label: '待机·冷酷', src: otterIdle, src2x: otterIdle2x },
    thinking: { mood: 'thinking', label: '解析中', src: otterThink, src2x: otterThink2x },
    ok: { mood: 'ok', label: '确认·OK', src: otterOk, src2x: otterOk2x },
    warn: { mood: 'warn', label: '警告·指账本', src: otterWarn, src2x: otterWarn2x }
  }
}

export const PET_CONFIGS: Record<string, PetConfig> = {
  [PET_XIAOYI.petId]: PET_XIAOYI,
  [PET_OTTER.petId]: PET_OTTER
}

export const DEFAULT_PET_ID = PET_XIAOYI.petId

export function getPetConfig(petId: string | null | undefined): PetConfig {
  return (petId && PET_CONFIGS[petId]) || PET_XIAOYI
}

/** 设置页换装列表（只暴露展示需要的字段，不把整张图传过去） */
export function petSkinList(): { id: string; name: string; tag: string; thumb: string }[] {
  return Object.values(PET_CONFIGS).map((c) => ({
    id: c.petId,
    name: c.name,
    tag: c.tag,
    thumb: c.thumb
  }))
}
