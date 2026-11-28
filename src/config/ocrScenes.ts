/**
 * 任务场景配置（卡十四第一批）。
 * 这里只做「识别对象 / 关键词 / 播报文案 / 冷却」的本地配置，不写宝宝判定，不连云端。
 */

export type OcrSceneWindow = 'chat' | 'main'

export type OcrScene = {
  id: string
  name: string
  window: OcrSceneWindow
  /** 设置卡片上的一句「能认什么」 */
  cropHint: string
  keywords: string[]
  /** 命中后的播报文案 */
  broadcast: string
  /** 同场景冷却，避免一帧重复播报 */
  cooldownMs: number
  /** 灰字「不适用」清单 */
  notFor: string[]
  /** false = 待取证，UI 置灰不可点 */
  enabled: boolean
  /** 位置约束：上半屏只识别 y < 0.55 的区域 */
  position?: 'upper-half'
}

export const OCR_SCENES: OcrScene[] = [
  {
    id: 'ghost',
    name: '抓大小鬼',
    window: 'main',
    cropHint: '主画面任务追踪 / 喊话区；不要框摊位商品名',
    keywords: ['鬼', '捉鬼', '鬼王'],
    broadcast: '遇到鬼了',
    cooldownMs: 30_000,
    notFor: ['封妖聊天', '星宿提醒', '答题题目'],
    enabled: true
  },
  {
    id: 'baby',
    name: '抓宝宝',
    window: 'main',
    cropHint: '战斗画面上半屏名字标签；只认“宝宝”关键词，不做变异/资质判断',
    keywords: ['宝宝'],
    broadcast: '出现宝宝了，注意捕捉',
    cooldownMs: 60_000,
    notFor: ['任务追踪', '摊位喊话', '普通怪物标签'],
    enabled: true,
    position: 'upper-half'
  },
  {
    id: 'fengyao',
    name: '封妖',
    window: 'chat',
    cropHint: '聊天窗口最新消息区；不要框右侧任务追踪栏',
    keywords: ['封妖', '妖怪出现', '妖怪来了'],
    broadcast: '刷妖了',
    cooldownMs: 30_000,
    notFor: ['抓鬼任务', '摊位广告'],
    enabled: true
  },
  {
    id: 'yacha',
    name: '夜叉',
    window: 'chat',
    cropHint: '聊天窗口最新消息区；只认夜叉喊话',
    keywords: ['夜叉'],
    broadcast: '夜叉出现',
    cooldownMs: 30_000,
    notFor: ['普通封妖小怪', '抓鬼任务'],
    enabled: true
  },
  {
    id: 'xingxiu',
    name: '天罡地煞',
    window: 'chat',
    cropHint: '聊天窗口最新消息区；只认星宿 / 天罡 / 地煞喊话',
    keywords: ['天罡', '地煞', '星宿'],
    broadcast: '星宿出现',
    cooldownMs: 30_000,
    notFor: ['封妖小怪', '抓鬼任务'],
    enabled: true
  },
  {
    id: 'dati',
    name: '答题',
    window: 'main',
    cropHint: '主画面题目文字 / 答题按钮区；不要框聊天记录',
    keywords: ['答题', '请回答'],
    broadcast: '有答题',
    cooldownMs: 30_000,
    notFor: ['战斗喊话', '摊位广告'],
    enabled: true
  }
]

export function sceneWindowLabel(window: OcrSceneWindow): string {
  return window === 'chat' ? '聊天框' : '主画面'
}
