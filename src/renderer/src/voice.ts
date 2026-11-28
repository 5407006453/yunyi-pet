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
 *   alert_<地点>     封妖按地点播报（蓬莱仙岛/北俱芦洲/麒麟山/碗子山/波月洞/盘丝洞/傲来国/女儿国）
 *   alert_generic    以上都匹配不到时的兜底「有妖怪啦」
 */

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

/** 封妖地点 → 语音名（地点由关键词组名带出，例如「蓬莱仙岛」） */
const LOCATION_VOICES: Record<string, string> = {
  蓬莱仙岛: 'alert_penglai',
  北俱芦洲: 'alert_beiju',
  麒麟山: 'alert_qilin',
  碗子山: 'alert_wanzi',
  波月洞: 'alert_boyue',
  盘丝洞: 'alert_pansi',
  傲来国: 'alert_aolai',
  女儿国: 'alert_nver'
}

/** 设置页里给用户看的语音包名字 */
export const AI_ALERT_VOICE_NAME = '小驿 AI · 少女音'
export const AI_ALERT_SAMPLE_GROUP = '蓬莱仙岛'
export const AI_ALERT_GENERIC_LABEL = '通用提醒'

/** 提醒可选的语音（设置页「提醒」每条一个下拉） */
export const REMINDER_VOICE_OPTIONS: { key: VoiceKey; label: string }[] = [
  { key: 'war', label: '帮战开始啦' },
  { key: 'feizei', label: '飞贼来啦' },
  { key: 'zicai', label: '帮派资材刷新' },
  { key: 'daily', label: '每日日常到点' },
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

function playUrl(url: string | undefined, volume: number): boolean {
  if (!url) return false
  try {
    if (current) {
      current.pause()
      current = null
    }
    const audio = new Audio(url)
    audio.volume = Math.min(1, Math.max(0, volume))
    current = audio
    audio.addEventListener(
      'ended',
      () => {
        if (current === audio) current = null
      },
      { once: true }
    )
    void audio.play().catch(() => {
      // 系统禁音 / 设备被占用时静默失败，不弹错
    })
    return true
  } catch {
    return false
  }
}

/**
 * 播放 OCR 命中的 AI 语音。查找顺序：
 * 场景（baby/ghost/yacha/xingxiu/dati） → 封妖地点（蓬莱仙岛…） → alert_generic。
 * `hint` 可以是 sceneId，也可以是关键词组名/地点名，两者都试一遍。
 */
export function playAiAlert(hint: string, enabled: boolean, volume: number): boolean {
  if (!enabled) return false
  const key = normalizeGroup(hint)
  const sceneName = SCENE_VOICES[key]
  if (sceneName && CLIP_URLS[sceneName]) return playUrl(CLIP_URLS[sceneName], volume)

  const locationName = LOCATION_VOICES[key]
  if (locationName && CLIP_URLS[locationName]) return playUrl(CLIP_URLS[locationName], volume)

  return playUrl(CLIP_URLS.alert_generic, volume)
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
