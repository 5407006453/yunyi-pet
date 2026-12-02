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

import fullMain from './assets/pet/xiaoyi_full.webp'
import fullMain2x from './assets/pet/xiaoyi_full@2x.webp'
import fullMain3x from './assets/pet/xiaoyi_full@3x.webp'
import fullMain4x from './assets/pet/xiaoyi_full@4x.webp'
import fullMain5x from './assets/pet/xiaoyi_full@5x.webp'
import fullMain5xBlink from './assets/pet/xiaoyi_full@5x_blink.webp'

/* 坐姿（B 方案：搬凳子翘二郎腿）。比例与站姿不同，配一套独立母版尺寸，见 shared/petLayout.ts */
import sitMain from './assets/pet/xiaoyi_sit@1x.webp'
import sitMain2x from './assets/pet/xiaoyi_sit@2x.webp'
import sitMain3x from './assets/pet/xiaoyi_sit@3x.webp'
import sitMain4x from './assets/pet/xiaoyi_sit@4x.webp'
import sitMain5x from './assets/pet/xiaoyi_sit@5x.webp'

import xiaoyiThumb from './assets/pet/xiaoyi_thumb.webp'
import otterThumb from './assets/pet/otter_thumb.webp'

/* 第三套：黑丝ver（同一只小驿的黑丝过膝袜版，规格与白丝对齐：五档全身 + 眨眼层 + 五档坐姿 + 四态表情） */
import heisiMain from './assets/pet/heisi_main.webp'
import heisiMain2x from './assets/pet/heisi_main@2x.webp'
import heisiFull from './assets/pet/heisi_full.webp'
import heisiFull2x from './assets/pet/heisi_full@2x.webp'
import heisiFull3x from './assets/pet/heisi_full@3x.webp'
import heisiFull4x from './assets/pet/heisi_full@4x.webp'
import heisiFull5x from './assets/pet/heisi_full@5x.webp'
import heisiFull5xBlink from './assets/pet/heisi_full@5x_blink.webp'
import heisiSit1x from './assets/pet/heisi_sit@1x.webp'
import heisiSit2x from './assets/pet/heisi_sit@2x.webp'
import heisiSit3x from './assets/pet/heisi_sit@3x.webp'
import heisiSit4x from './assets/pet/heisi_sit@4x.webp'
import heisiSit5x from './assets/pet/heisi_sit@5x.webp'
import heisiExpCold from './assets/pet/heisi_exp_cold.webp'
import heisiExpCold2x from './assets/pet/heisi_exp_cold@2x.webp'
import heisiExpThink from './assets/pet/heisi_exp_thinking.webp'
import heisiExpThink2x from './assets/pet/heisi_exp_thinking@2x.webp'
import heisiExpOk from './assets/pet/heisi_exp_ok.webp'
import heisiExpOk2x from './assets/pet/heisi_exp_ok@2x.webp'
import heisiExpWarn from './assets/pet/heisi_exp_warn.webp'
import heisiExpWarn2x from './assets/pet/heisi_exp_warn@2x.webp'
import heisiThumb from './assets/pet/heisi_thumb.webp'

/* 复刻动作站姿变体（白丝 4 + 黑丝 4，每套五档倍率；原配站姿仍用上方 full* 素材） */
import xyS1 from './assets/pet/xiaoyi_stand1_full.webp'
import xyS1_2 from './assets/pet/xiaoyi_stand1_full@2x.webp'
import xyS1_3 from './assets/pet/xiaoyi_stand1_full@3x.webp'
import xyS1_4 from './assets/pet/xiaoyi_stand1_full@4x.webp'
import xyS1_5 from './assets/pet/xiaoyi_stand1_full@5x.webp'
import xyS2 from './assets/pet/xiaoyi_stand2_full.webp'
import xyS2_2 from './assets/pet/xiaoyi_stand2_full@2x.webp'
import xyS2_3 from './assets/pet/xiaoyi_stand2_full@3x.webp'
import xyS2_4 from './assets/pet/xiaoyi_stand2_full@4x.webp'
import xyS2_5 from './assets/pet/xiaoyi_stand2_full@5x.webp'
import xyS3 from './assets/pet/xiaoyi_stand3_full.webp'
import xyS3_2 from './assets/pet/xiaoyi_stand3_full@2x.webp'
import xyS3_3 from './assets/pet/xiaoyi_stand3_full@3x.webp'
import xyS3_4 from './assets/pet/xiaoyi_stand3_full@4x.webp'
import xyS3_5 from './assets/pet/xiaoyi_stand3_full@5x.webp'
import xyS4 from './assets/pet/xiaoyi_stand4_full.webp'
import xyS4_2 from './assets/pet/xiaoyi_stand4_full@2x.webp'
import xyS4_3 from './assets/pet/xiaoyi_stand4_full@3x.webp'
import xyS4_4 from './assets/pet/xiaoyi_stand4_full@4x.webp'
import xyS4_5 from './assets/pet/xiaoyi_stand4_full@5x.webp'
import hsS1 from './assets/pet/heisi_stand1_full.webp'
import hsS1_2 from './assets/pet/heisi_stand1_full@2x.webp'
import hsS1_3 from './assets/pet/heisi_stand1_full@3x.webp'
import hsS1_4 from './assets/pet/heisi_stand1_full@4x.webp'
import hsS1_5 from './assets/pet/heisi_stand1_full@5x.webp'
import hsS2 from './assets/pet/heisi_stand2_full.webp'
import hsS2_2 from './assets/pet/heisi_stand2_full@2x.webp'
import hsS2_3 from './assets/pet/heisi_stand2_full@3x.webp'
import hsS2_4 from './assets/pet/heisi_stand2_full@4x.webp'
import hsS2_5 from './assets/pet/heisi_stand2_full@5x.webp'
import hsS3 from './assets/pet/heisi_stand3_full.webp'
import hsS3_2 from './assets/pet/heisi_stand3_full@2x.webp'
import hsS3_3 from './assets/pet/heisi_stand3_full@3x.webp'
import hsS3_4 from './assets/pet/heisi_stand3_full@4x.webp'
import hsS3_5 from './assets/pet/heisi_stand3_full@5x.webp'
import hsS4 from './assets/pet/heisi_stand4_full.webp'
import hsS4_2 from './assets/pet/heisi_stand4_full@2x.webp'
import hsS4_3 from './assets/pet/heisi_stand4_full@3x.webp'
import hsS4_4 from './assets/pet/heisi_stand4_full@4x.webp'
import hsS4_5 from './assets/pet/heisi_stand4_full@5x.webp'

import type { PetMoodKey } from '../../shared/petConfig'

export interface PetExpression {
  mood: PetMoodKey
  label: string
  /** 1×：264 显示尺寸的 1:1 素材 */
  src: string
  /** 2×：高分屏用 */
  src2x?: string
}

/**
 * 站姿变体：同一皮肤下的不同全身动作。第 0 套恒为原配站姿（复用 PetConfig.full* 素材），
 * 其后为复刻动作站姿。mask 是主进程命中掩码文件名（resources/ 下），跟随动作轮廓。
 */
export interface PetStand {
  /** 站姿 id：default / stand1..stand4，与 shared PET_STANDS 对应 */
  id: string
  /** 设置页站姿按钮上的文案 */
  label: string
  full: string
  full2x?: string
  full3x?: string
  full4x?: string
  full5x?: string
  /** 主进程命中掩码文件名 */
  mask: string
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
  /**
   * 全身立绘（240×360 = 2:3，与 1254×1881 母版同比例）。
   * 没有这一项的形象只能演半身档，切到全身时自动退回 main。
   */
  full?: string
  full2x?: string
  full3x?: string
  /**
   * 4×（960×1440）。档位最大到 3.0×（显示 720×1080），4× 会变成 1.33 倍拉伸。
   * 渲染层统一取可用的最大一张单图，让浏览器下采样 —— 永远清晰，且不用 srcSet 猜 DPR。
   */
  full4x?: string
  /** 5×（1200×1800）：3.0× 档显示 720×1080，1.67 倍下降采样，是 3.0 档不糊的底线 */
  full5x?: string
  /**
   * 眨眼叠加层（1200×1800，透明底）：只有两个眼部椭圆里有像素，其余全透明。
   * 与原图同尺寸叠放，眨眼时只切 opacity —— 比整张换图稳，不会让脸和头发跟着跳。
   */
  full5xBlink?: string
  /**
   * 坐姿立绘（坐凳子翘二郎腿，比例 1010:1559 ≈ 1:1.54，比站姿胖）。
   * 有它才会进入"偶尔坐下"的自主行为；没有的形象永远站姿。
   */
  sit?: string
  sit2x?: string
  sit3x?: string
  sit4x?: string
  sit5x?: string
  /** 站姿变体列表；第 0 套为原配站姿，无全身素材的形象为空数组 */
  stands: PetStand[]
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
  full: fullMain,
  full2x: fullMain2x,
  full3x: fullMain3x,
  full4x: fullMain4x,
  full5x: fullMain5x,
  full5xBlink: fullMain5xBlink,
  sit: sitMain,
  sit2x: sitMain2x,
  sit3x: sitMain3x,
  sit4x: sitMain4x,
  sit5x: sitMain5x,
  stands: [
    { id: 'default', label: '原配站姿', full: fullMain, full2x: fullMain2x, full3x: fullMain3x, full4x: fullMain4x, full5x: fullMain5x, mask: 'pet-mask-full.png' },
    { id: 'stand1', label: '叉腰后勾腿', full: xyS1, full2x: xyS1_2, full3x: xyS1_3, full4x: xyS1_4, full5x: xyS1_5, mask: 'pet-mask-xiaoyi-stand1.png' },
    { id: 'stand2', label: '托腮抬腿', full: xyS2, full2x: xyS2_2, full3x: xyS2_3, full4x: xyS2_4, full5x: xyS2_5, mask: 'pet-mask-xiaoyi-stand2.png' },
    { id: 'stand3', label: '扶腰高抬腿', full: xyS3, full2x: xyS3_2, full3x: xyS3_3, full4x: xyS3_4, full5x: xyS3_5, mask: 'pet-mask-xiaoyi-stand3.png' },
    { id: 'stand4', label: '抬手交叉腿', full: xyS4, full2x: xyS4_2, full3x: xyS4_3, full4x: xyS4_4, full5x: xyS4_5, mask: 'pet-mask-xiaoyi-stand4.png' }
  ],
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
  stands: [],
  expressions: {
    cold: { mood: 'cold', label: '待机·冷酷', src: otterIdle, src2x: otterIdle2x },
    thinking: { mood: 'thinking', label: '解析中', src: otterThink, src2x: otterThink2x },
    ok: { mood: 'ok', label: '确认·OK', src: otterOk, src2x: otterOk2x },
    warn: { mood: 'warn', label: '警告·指账本', src: otterWarn, src2x: otterWarn2x }
  }
}

/** 内置形象 3：黑丝ver（同一只小驿的黑丝过膝袜版，规格与白丝完全一致） */
export const PET_HEISI: PetConfig = {
  petId: 'heisi',
  name: '黑丝ver',
  tag: '黑丝过膝袜 · 同款机能外套',
  thumb: heisiThumb,
  main: heisiMain,
  main2x: heisiMain2x,
  full: heisiFull,
  full2x: heisiFull2x,
  full3x: heisiFull3x,
  full4x: heisiFull4x,
  full5x: heisiFull5x,
  full5xBlink: heisiFull5xBlink,
  sit: heisiSit1x,
  sit2x: heisiSit2x,
  sit3x: heisiSit3x,
  sit4x: heisiSit4x,
  sit5x: heisiSit5x,
  stands: [
    { id: 'default', label: '原配站姿', full: heisiFull, full2x: heisiFull2x, full3x: heisiFull3x, full4x: heisiFull4x, full5x: heisiFull5x, mask: 'pet-mask-heisi.png' },
    { id: 'stand1', label: '叉腰后勾腿', full: hsS1, full2x: hsS1_2, full3x: hsS1_3, full4x: hsS1_4, full5x: hsS1_5, mask: 'pet-mask-heisi-stand1.png' },
    { id: 'stand2', label: '托腮抬腿', full: hsS2, full2x: hsS2_2, full3x: hsS2_3, full4x: hsS2_4, full5x: hsS2_5, mask: 'pet-mask-heisi-stand2.png' },
    { id: 'stand3', label: '扶腰高抬腿', full: hsS3, full2x: hsS3_2, full3x: hsS3_3, full4x: hsS3_4, full5x: hsS3_5, mask: 'pet-mask-heisi-stand3.png' },
    { id: 'stand4', label: '抬手交叉腿', full: hsS4, full2x: hsS4_2, full3x: hsS4_3, full4x: hsS4_4, full5x: hsS4_5, mask: 'pet-mask-heisi-stand4.png' }
  ],
  expressions: {
    cold: { mood: 'cold', label: '待机·冷酷', src: heisiExpCold, src2x: heisiExpCold2x },
    thinking: { mood: 'thinking', label: '解析中', src: heisiExpThink, src2x: heisiExpThink2x },
    ok: { mood: 'ok', label: '确认·OK', src: heisiExpOk, src2x: heisiExpOk2x },
    warn: { mood: 'warn', label: '警告·指账本', src: heisiExpWarn, src2x: heisiExpWarn2x }
  }
}

export const PET_CONFIGS: Record<string, PetConfig> = {
  [PET_XIAOYI.petId]: PET_XIAOYI,
  [PET_OTTER.petId]: PET_OTTER,
  [PET_HEISI.petId]: PET_HEISI
}

export const DEFAULT_PET_ID = PET_XIAOYI.petId

export function getPetConfig(petId: string | null | undefined): PetConfig {
  return (petId && PET_CONFIGS[petId]) || PET_XIAOYI
}

/** 取当前站姿；id 缺失或新皮肤无该站姿时兜底第 0 套原配；无全身素材的形象返回 null */
export function getStand(config: PetConfig, standId: string | null | undefined): PetStand | null {
  if (!config.stands.length) return null
  return config.stands.find((s) => s.id === standId) ?? config.stands[0]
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
