/**
 * 封妖地点表：时间服 / 畅玩服分开维护。
 *
 * 这张表只描述「标准地点」与「可用服」，不参与库存、交易或云端同步；
 * OCR 设置页和语音查表都只从这里取，避免两套地点名慢慢漂移。
 */

import type { ServerType } from './parse/serverType'

export type OcrFengyaoLocation = {
  /** 播报用的完整地点名 */
  name: string
  /** 聊天里可能出现的简称 / 全名 */
  aliases: string[]
  /** 该地点在哪些服可用 */
  servers: ServerType[]
  /** 封妖等级门槛，仅用于展示 */
  level: number
  /** 开服天数门槛，仅用于展示；桌宠不猜服务器开服天数 */
  openDays?: number
  /** 文件名即契约，与 voice.ts 的 LOCATION_VOICES 对齐 */
  voice: string
}

/**
 * 官方 13 个时间服封妖场景 + 畅玩服新增的波月洞。
 * 盘丝洞、女儿国是门派，不进入封妖地点表。
 */
export const OCR_FENGYAO_LOCATIONS: OcrFengyaoLocation[] = [
  {
    name: '建邺城',
    aliases: ['建邺', '建邺城'],
    servers: ['time', 'free'],
    level: 20,
    voice: 'alert_jianye'
  },
  {
    name: '江南野外',
    aliases: ['江南', '江南野外'],
    servers: ['time', 'free'],
    level: 30,
    voice: 'alert_jiangnan'
  },
  {
    name: '大唐国境',
    aliases: ['国境', '大唐国境'],
    servers: ['time', 'free'],
    level: 40,
    voice: 'alert_datangguojing'
  },
  {
    name: '大唐境外',
    aliases: ['境外', '大唐境外'],
    servers: ['time', 'free'],
    level: 50,
    voice: 'alert_datangjingwai'
  },
  {
    name: '傲来国',
    aliases: ['傲来', '傲来国'],
    servers: ['time', 'free'],
    level: 60,
    voice: 'alert_aolai'
  },
  {
    name: '长寿郊外',
    aliases: ['郊外', '长寿', '长寿郊外'],
    servers: ['time', 'free'],
    level: 60,
    voice: 'alert_changshou'
  },
  {
    name: '朱紫国',
    aliases: ['朱紫', '朱紫国'],
    servers: ['time', 'free'],
    level: 80,
    voice: 'alert_zhuziguo'
  },
  {
    name: '北俱芦洲',
    aliases: ['北俱', '北俱芦洲'],
    servers: ['time', 'free'],
    level: 80,
    voice: 'alert_beiju'
  },
  {
    name: '麒麟山',
    aliases: ['麒麟', '麒麟山'],
    servers: ['time', 'free'],
    level: 100,
    voice: 'alert_qilin'
  },
  {
    name: '蓬莱仙岛',
    aliases: ['蓬莱', '仙岛', '蓬莱仙岛'],
    servers: ['time', 'free'],
    level: 120,
    openDays: 180,
    voice: 'alert_penglai'
  },
  {
    name: '碗子山',
    aliases: ['碗子', '碗子山'],
    servers: ['time', 'free'],
    level: 130,
    openDays: 180,
    voice: 'alert_wanzi'
  },
  {
    name: '柳林坡',
    aliases: ['柳林', '柳林坡'],
    servers: ['time'],
    level: 160,
    openDays: 360,
    voice: 'alert_liulin'
  },
  {
    name: '比丘国',
    aliases: ['比丘', '比丘国'],
    servers: ['time'],
    level: 160,
    openDays: 360,
    voice: 'alert_biqiu'
  },
  {
    name: '波月洞',
    aliases: ['波月', '波月洞'],
    servers: ['free'],
    level: 150,
    openDays: 130,
    voice: 'alert_boyue'
  }
]

/** 旧默认组：只预置蓬莱，老设置里命中这一条时升级为当前服完整地点表。 */
export const LEGACY_DEFAULT_OCR_GROUPS = '蓬莱仙岛=蓬莱,仙岛'

/** 门派名，历史地点表里曾误收；地点补全时顺手清掉。 */
export const NON_FENGYAO_LOCATION_NAMES = ['盘丝洞', '女儿国']

function normalizeKey(input: string): string {
  return String(input ?? '')
    .trim()
    .replace(/^封妖-/, '')
    .replace(/\s+/g, '')
}

export function fengyaoLocationsForServer(server: ServerType): OcrFengyaoLocation[] {
  return OCR_FENGYAO_LOCATIONS.filter((location) => location.servers.includes(server))
}

/** 按完整名或简称找标准地点；只接受精确匹配，避免“南”误命中“江南”。 */
export function findFengyaoLocation(value: string): OcrFengyaoLocation | null {
  const key = normalizeKey(value)
  if (!key) return null
  return (
    OCR_FENGYAO_LOCATIONS.find(
      (location) => location.name === key || location.aliases.includes(key)
    ) ?? null
  )
}

export function canonicalFengyaoName(value: string): string | null {
  return findFengyaoLocation(value)?.name ?? null
}

/** 生成当前服的完整关键词组，用于首次默认或“补全当前服地点”。 */
export function defaultFengyaoGroups(server: ServerType): string {
  return fengyaoLocationsForServer(server)
    .map((location) => `${location.name}=${location.aliases.join(',')}`)
    .join('\n')
}

/**
 * 把现有自定义组保留下来，替换/补齐当前服标准地点。
 * 门派名（盘丝洞/女儿国）不参与补全，避免又被写回地点表。
 */
export function mergeFengyaoGroups(existing: string, server: ServerType): string {
  const kept = String(existing ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => {
      const name = (line.includes('=') ? line.slice(0, line.indexOf('=')) : line).trim()
      const nameKey = normalizeKey(name)
      if (NON_FENGYAO_LOCATION_NAMES.includes(nameKey)) return false
      if (findFengyaoLocation(nameKey)) return false
      // 旧版本可能只有组合组名（如“郊外北俱”，没有 = 别名），也清掉，避免和标准地点重复。
      if (
        OCR_FENGYAO_LOCATIONS.some((location) =>
          location.aliases.some((alias) => nameKey.includes(normalizeKey(alias)))
        )
      ) {
        return false
      }
      // 组合别名（如“郊外北俱=郊外,北俱”）也会和标准地点重复；任一别名是地点就整行移除。
      const aliases = line.includes('=')
        ? line
            .slice(line.indexOf('=') + 1)
            .split(/[,，、\s]+/)
            .map((item) => item.trim())
            .filter(Boolean)
        : []
      return !aliases.some((alias) => findFengyaoLocation(alias))
    })

  return [...kept, ...defaultFengyaoGroups(server).split('\n')].join('\n')
}
