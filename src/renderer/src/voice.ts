/**
 * 小驿的语音包（2026-11-26 重构为「文件名即契约」的注册表）
 *
 * 以前每条语音都写一行 `import xxx from './assets/voice/xxx.wav'`，缺文件直接编译不过，
 * 加一句话就得改代码。现在改成：
 *   - 用 `import.meta.glob` 把 `assets/voice/` 下所有音频一次性登记成 name → url；
 *   - 代码里只按「名字」取，取不到就沿兜底链退到通用音，**永不抛错、永不缺声**；
 *   - 新增语音 = 往目录里放一个命名正确的文件（wav/mp3/ogg 都行），无需改代码。
 *
 * 命名规则（与 docs/语音台词清单_2026-11-26.md 一一对应）：
 *   click_<情绪>     点小驿时的应答，情绪见 VoiceKey
 *   remind_<类别>    提醒到点，见 REMINDER_VOICES（帮战/飞贼/帮派资材/每日日常/通用…）
 *   alert_<场景>     OCR 命中，见 SCENE_VOICES（宝宝/抓鬼/夜叉/天罡地煞/答题）
 *   alert_<地点>     封妖按地点播报：完整地点名或简称都从地点表归一
 *   alert_generic    以上都匹配不到时的兜底「有妖怪了」
 *   title_<称呼>     预置称呼短音：少侠/主人，命中提醒前先播
 */

import { findFengyaoLocation } from '../../shared/ocrLocations'
import { normalizeUserTitle } from './userTitle'

const CLIP_MODULES = import.meta.glob('./assets/voice/**/*.{wav,mp3,ogg}', {
  eager: true,
  query: '?url',
  import: 'default'
}) as Record<string, string>

/** 文件名（不含扩展名）→ 打包后的 url；同名多格式时优先 mp3（体积小），其次 ogg、wav */
const CLIP_URLS: Record<string, string> = (() => {
  const picked: Record<string, { url: string; rank: number }> = {}
  for (const [path, url] of Object.entries(CLIP_MODULES)) {
    const file = path.split('/').pop() ?? ''
    const match = /^(.*)\.(mp3|ogg|wav)$/i.exec(file)
    if (!match) continue
    const name = match[1]
    const rank = /^mp3$/i.test(match[2]) ? 3 : /^ogg$/i.test(match[2]) ? 2 : 1
    if (!picked[name] || rank > picked[name].rank) picked[name] = { url, rank }
  }
  const out: Record<string, string> = {}
  for (const [name, entry] of Object.entries(picked)) out[name] = entry.url
  return out
})()

export type VoiceKey =
  // 点小驿的八种应答
  | 'happy'
  | 'curious'
  | 'focus'
  | 'surprised'
  | 'sleepy'
  | 'proud'
  | 'wait'
  | 'sorry'
  // 提醒
  | 'remind'
  | 'war'
  | 'hourly'
  | 'feizei'
  | 'zicai'
  | 'daily'

/** VoiceKey → 文件名（voice 目录里没有 `click_` 前缀的按原样找） */
const KEY_TO_CLIP: Record<VoiceKey, string> = {
  happy: 'click_happy',
  curious: 'click_curious',
  focus: 'click_focus',
  surprised: 'click_surprised',
  sleepy: 'click_sleepy',
  proud: 'click_proud',
  wait: 'click_wait',
  sorry: 'click_sorry',
  remind: 'remind_generic',
  war: 'remind_war',
  hourly: 'remind_hourly',
  feizei: 'remind_feizei',
  zicai: 'remind_zicai',
  daily: 'remind_daily'
}

/** 兜底链：文件缺失时依次退，最后退 remind_generic（它一定存在） */
const KEY_FALLBACK: Record<VoiceKey, VoiceKey[]> = {
  happy: ['curious'],
  curious: [],
  focus: [],
  surprised: [],
  sleepy: [],
  proud: [],
  wait: [],
  sorry: [],
  remind: [],
  war: ['remind', 'hourly'],
  hourly: ['remind'],
  feizei: ['remind'],
  zicai: ['remind'],
  daily: ['remind']
}

/** OCR 场景 id（与 src/config/ocrScenes.ts 的 id 一致）→ 语音名 */
const SCENE_VOICES: Record<string, string> = {
  baby: 'alert_baby',
  ghost: 'alert_ghost',
  yacha: 'alert_yacha',
  xingxiu: 'alert_xingxiu',
  dati: 'alert_dati'
}

/** 封妖地点 → 语音名（地点由关键词组名带出；支持完整名与简称） */
const LOCATION_VOICES: Record<string, string> = {
  建邺城: 'alert_jianye',
  江南野外: 'alert_jiangnan',
  大唐国境: 'alert_datangguojing',
  大唐境外: 'alert_datangjingwai',
  傲来国: 'alert_aolai',
  长寿郊外: 'alert_changshou',
  朱紫国: 'alert_zhuziguo',
  北俱芦洲: 'alert_beiju',
  麒麟山: 'alert_qilin',
  蓬莱仙岛: 'alert_penglai',
  碗子山: 'alert_wanzi',
  柳林坡: 'alert_liulin',
  比丘国: 'alert_biqiu',
  波月洞: 'alert_boyue'
}

/** 设置页里给用户看的语音包名字 */
export const AI_ALERT_VOICE_NAME = '小驿 AI · 少女音'
export const AI_ALERT_SAMPLE_GROUP = '蓬莱仙岛'
export const AI_ALERT_GENERIC_LABEL = '通用提醒'

/**
 * 已配好语音的称呼。只支持预录音频，用户自定义称呼默认只进文字；
 * 没有素材时不要用另一套 TTS 硬读，避免和少女音割裂。
 */
export const TITLE_VOICE_CLIPS: Record<string, string> = {
  少侠: 'title_shaoxia',
  主人: 'title_zhuren'
}

/** 提醒可选的语音（设置页「提醒」每条一个下拉） */
export const REMINDER_VOICE_OPTIONS: { key: VoiceKey; label: string }[] = [
  { key: 'war', label: '帮战开始啦' },
  { key: 'feizei', label: '飞贼来啦' },
  { key: 'zicai', label: '帮派资材刷新' },
  { key: 'daily', label: '每日日常到点' },
  { key: 'hourly', label: '整点喝水' },
  { key: 'remind', label: '通用提醒' }
]

/** 设置页「小驿与语音」试听用的固定几条 */
export const VOICE_PREVIEWS: { key: VoiceKey; label: string }[] = [
  { key: 'happy', label: '开心' },
  { key: 'war', label: '帮战' },
  { key: 'feizei', label: '飞贼' },
  { key: 'zicai', label: '资材' },
  { key: 'proud', label: '骄傲' }
]

/** 某个名字是否有真实音频（设置页可以据此显示「待生成」而不是点了没声） */
export function hasClip(name: string): boolean {
  return Boolean(CLIP_URLS[name])
}

/** 所有已装上的语音名，用于自检与台词清单核对 */
export function listInstalledClips(): string[] {
  return Object.keys(CLIP_URLS).sort()
}

function resolveKeyUrl(key: VoiceKey): string | undefined {
  const chain: VoiceKey[] = [key, ...KEY_FALLBACK[key], 'remind']
  for (const candidate of chain) {
    const name = KEY_TO_CLIP[candidate]
    const url = CLIP_URLS[name]
    if (url) return url
  }
  return undefined
}

let current: HTMLAudioElement | null = null

function normalizeGroup(group: string): string {
  let key = group.trim().replace(/\s+/g, '')
  if (key.startsWith('封妖-')) key = key.slice(3)
  return key
}

/** 顺序播放多条音频；称呼短音结束后再播提醒音，不重叠。 */
function playUrls(urls: (string | undefined)[], volume: number): boolean {
  const list = urls.filter((url): url is string => Boolean(url))
  if (!list.length) return false

  if (current) {
    current.pause()
    current = null
  }

  let index = 0
  const playNext = (): void => {
    if (index >= list.length) {
      current = null
      return
    }
    const audio = new Audio(list[index])
    audio.volume = Math.min(1, Math.max(0, volume))
    current = audio
    let finished = false
    const finish = (): void => {
      if (finished) return
      finished = true
      if (current !== audio) return
      index += 1
      playNext()
    }
    audio.addEventListener('ended', finish, { once: true })
    audio.addEventListener('error', finish, { once: true })
    void audio.play().catch(() => finish())
  }

  playNext()
  return true
}

function playUrl(url: string | undefined, volume: number): boolean {
  return playUrls([url], volume)
}

function resolveAlertUrl(hint: string): string | undefined {
  const key = normalizeGroup(hint)

  // 主进程已明确给出通用音/地点音文件名时，直接按文件名播放，避免被 scenes[0] 抢走。
  if (key.startsWith('alert_') && CLIP_URLS[key]) return CLIP_URLS[key]

  const sceneName = SCENE_VOICES[key]
  if (sceneName && CLIP_URLS[sceneName]) return CLIP_URLS[sceneName]

  const locationName = LOCATION_VOICES[key] ?? LOCATION_VOICES[findFengyaoLocation(key)?.name ?? '']
  if (locationName && CLIP_URLS[locationName]) return CLIP_URLS[locationName]

  return CLIP_URLS.alert_generic
}

/**
 * 播放 OCR 命中的 AI 语音。查找顺序：
 * 显式 alert_* 文件名 → 场景（baby/ghost/yacha/xingxiu/dati）
 * → 封妖地点（完整名/简称都归一） → alert_generic。
 *
 * `title` 只在预置少侠/主人且已装音频时作为前缀短音播放；
 * 任意自定义称呼不硬塞进录音，避免音色割裂。
 * `hint` 可以是 sceneId、关键词组名、地点名，也可以是 alert_generic。
 */
export function playAiAlert(
  hint: string,
  enabled: boolean,
  volume: number,
  title?: string | null
): boolean {
  if (!enabled) return false
  const alertUrl = resolveAlertUrl(hint)
  if (!alertUrl) return false

  const normalizedTitle = normalizeUserTitle(title)
  const titleClip = normalizedTitle ? TITLE_VOICE_CLIPS[normalizedTitle] : undefined
  const titleUrl = titleClip ? CLIP_URLS[titleClip] : undefined
  return playUrls([titleUrl, alertUrl], volume)
}

export function playVoice(key: VoiceKey, enabled: boolean, volume: number): boolean {
  if (!enabled) return false
  return playUrl(resolveKeyUrl(key), volume)
}

/**
 * 更新流程专用语音：只播放精确命名的音频，缺失时返回 false，
 * 不回退到 remind_generic，避免更新节点播错台词。
 *
 * 建议音频：MP3（16–44.1kHz、单/双声道、1–3 秒、≤200KB）；
 * 也支持 OGG/WAV，放入 src/renderer/src/assets/voice/ 后由 import.meta.glob 自动登记。
 */
export const UPDATE_VOICE_CLIPS = {
  available: 'update_available',
  ready: 'update_ready'
} as const

export type UpdateVoiceKind = keyof typeof UPDATE_VOICE_CLIPS

export function playUpdateVoice(
  kind: UpdateVoiceKind,
  enabled: boolean,
  volume: number
): boolean {
  if (!enabled) return false
  const name = UPDATE_VOICE_CLIPS[kind]
  const url = CLIP_URLS[name]
  if (!url) return false
  return playUrl(url, volume)
}

/** 表情／心情 id → 语音 key（新四态：cold/thinking/ok/warn，投到最接近的老台词） */
export function voiceForExpression(id: string): VoiceKey {
  switch (id) {
    case 'happy':
    case 'curious':
    case 'focus':
    case 'surprised':
    case 'sleepy':
    case 'proud':
    case 'wait':
    case 'sorry':
      return id
    case 'cold':
      return 'focus'
    case 'thinking':
      return 'curious'
    case 'ok':
      return 'happy'
    case 'warn':
      return 'surprised'
    default:
      return 'wait'
  }
}

/** 提醒的 name/voice 字段 → VoiceKey（老数据没有 voice 时按名字猜，兼容历史） */
export function voiceKeyForReminder(name: string, voice?: string | null): VoiceKey {
  const trimmed = String(voice ?? '').trim()
  if (trimmed && (REMINDER_VOICE_OPTIONS.some((o) => o.key === trimmed) || trimmed === 'hourly')) {
    return trimmed as VoiceKey
  }
  if (name.includes('帮战')) return 'war'
  if (name.includes('飞贼')) return 'feizei'
  if (name.includes('资材')) return 'zicai'
  if (name.includes('日常')) return 'daily'
  return 'remind'
}
