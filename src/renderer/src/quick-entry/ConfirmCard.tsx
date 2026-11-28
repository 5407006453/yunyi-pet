/**
 * 确认卡（P0-D3）
 *
 * 规矩：
 * - 未识别项一律高亮，不替站长猜
 * - 金额口径（按单价 / 按整笔）必须二选一，不选就不给确认
 *   注意：这个词 2026-11-27 从「价格口径」改过来 —— 玩家看「价格口径」以为是
 *   「摊位价还是玩家价」，而代码问的是「这个数是单价还是整笔」，两件事被同一个
 *   标签抢了位置。「来源」（摊位/玩家/摆摊/藏宝阁）另起一行，各归各位。
 * - 数量空着就是空着，绝不补 1
 * - 卖出没填成本 / 费率，"确认"永远是灰的
 * - 本阶段只到这张卡：不发网络、不写库、不落 outbox
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { canConfirm, type ParsedTrade, type TradeSide } from '../../../shared/parse/tradeParser'
import {
  detectItem,
  parseItemKey,
  profileItem,
  type ItemAttrs
} from '../../../shared/parse/itemAttributes'
import { formatFeeRate, formatMoney, parseMoney } from '../../../shared/parse/money'
import { sanitizeNumber } from './num'
import UnrecognizedBadge from './UnrecognizedBadge'
import ItemAttrPanel from './ItemAttrPanel'
import InventoryPicker from './InventoryPicker'
import DateField from './DateField'
import { beginWindowDrag } from './windowDrag'
import type { InventoryRow } from '../env'
import type { StockCheck } from '../../../shared/parse/inventoryGuard'
import type { ServerType } from '../../../shared/parse/serverType'
import type { RoleOption, RoleOptionGroup } from '../../../shared/parse/roles'
import { serverLabel } from '../../../shared/parse/serverType'

/** 产出渠道的固定下拉项；空值等于「请选择」，不偷偷记一个默认渠道 */
const PRODUCE_SOURCE_OPTIONS = ['副本', '封妖', '抓鬼', '场景', '周末活动', '其他'] as const

/**
 * 来源（= 渠道）的快捷 chip。
 * 只做「点一下把词填进 channel 输入框」，不引入新的存储字段：
 * channel 本来就是自由文本，契约 v1 的 6 条用例不受影响。
 * 摆摊 / 摊位 / 玩家 可以再补摊位名或玩家昵称（分号/空格都行），所以 chip 只是起点。
 */
const CHANNEL_CHIPS: Record<'buy' | 'sell', readonly string[]> = {
  buy: ['摊位', '玩家'],
  sell: ['摆摊', '玩家', '藏宝阁']
}

/** 卡片里的统一字段壳：标签 + 右上角自动标记 + 控件 */
function XField({
  label,
  badge,
  children,
  className = ''
}: {
  label: string
  badge?: string
  children: ReactNode
  className?: string
}) {
  return (
    <div className={`field ${className}`}>
      <div className="labelRow">
        <label>{label}</label>
        {badge ? <span className="autoTag">{badge}</span> : null}
      </div>
      {children}
    </div>
  )
}

/** 万位压缩：53.63万 / 1.4万 / 450；0 保留为 0，负数照常带符号 */
function formatWan(value: number | null, fallback = '—'): string {
  if (value === null || !Number.isFinite(value)) return fallback
  const abs = Math.abs(value)
  if (abs >= 10000) {
    const text = (value / 10000)
      .toFixed(2)
      .replace(/\.00$/, '')
      .replace(/(\.\d)0$/, '$1')
    return `${text}万`
  }
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}

/** 输入框回显：不要给用户看 300000.00000001 这种尾巴 */
function inputNum(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return ''
  return String(Math.round(value * 100) / 100)
}

/**
 * 来源字段：Tag 只做「点一下选中」，输入框只显示补充描述。
 * 比如 channel = 摊位：长安，选中的 Tag 是摊位，输入框里只显示 长安。
 */
function SourceField({
  side,
  value,
  onChange,
  placeholder
}: {
  side: 'buy' | 'sell'
  value: string
  onChange: (value: string) => void
  placeholder: string
}) {
  const tags = CHANNEL_CHIPS[side]
  const selectedTag = tags.find(
    (tag) =>
      value === tag ||
      value.startsWith(`${tag}：`) ||
      value.startsWith(`${tag}:`) ||
      value.startsWith(`${tag} `)
  )
  const detail = selectedTag ? value.slice(selectedTag.length).replace(/^[：:\s]+/, '') : value
  const detailPlaceholder = selectedTag
    ? selectedTag === '玩家'
      ? '可补玩家昵称'
      : selectedTag === '藏宝阁'
        ? '可补订单号'
        : '可补摊位名'
    : placeholder

  return (
    <XField label="来源">
      <div className="tagField">
        {tags.map((tag) => {
          const on = selectedTag === tag
          return (
            <button
              type="button"
              key={tag}
              className={on ? 'tag on' : 'tag'}
              onClick={() => {
                if (on) {
                  onChange('')
                  return
                }
                onChange(detail.trim() ? `${tag}：${detail}` : tag)
              }}
              title={on ? `再点一次取消「${tag}」` : `选中「${tag}」，后面可以补摊位名或玩家昵称`}
            >
              {tag}
            </button>
          )
        })}
        <input
          className="tagInput"
          value={detail}
          placeholder={detailPlaceholder}
          aria-label="来源补充"
          onChange={(e) => {
            const next = e.target.value
            onChange(selectedTag ? (next.trim() ? `${selectedTag}：${next}` : selectedTag) : next)
          }}
        />
      </div>
    </XField>
  )
}

/** 本地日期键 YYYY-MM-DD；offsetDays=-1 就是昨天 */
function localDayKey(offsetDays = 0): string {
  const d = new Date()
  d.setDate(d.getDate() + offsetDays)
  return d.toLocaleDateString('sv-SE')
}

/**
 * 补录时间：选的不是今天，就用「这一天 + 现在几点」，
 * 这样账记在昨天，但同一天的先后顺序看着还自然。
 */
function occurredAtFor(day: string): string | null {
  if (!day || day === localDayKey(0)) return null
  const now = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${day}T${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`
}

type Props = {
  parsed: ParsedTrade
  /** 当前服锁定：查库存/入账都只能落这个服 */
  serverType: ServerType
  saving?: boolean
  saveError?: string
  onCancel: () => void
  /** token = 这一张卡的"一次性提交凭证"，同一张卡连点只会有一笔入账；occurredAt 非空表示补录到那一天 */
  onConfirm: (
    finalTrade: ParsedTrade,
    draftToken: string,
    occurredAt: string | null
  ) => void | Promise<void>
}

type Form = {
  side: TradeSide | null
  itemName: string
  useRawName: boolean
  quantity: string
  amount: string
  basis: 'unit' | 'package' | 'unknown'
  cost: string
  feeRate: string
  channel: string
  source: string
  role: string
}

function toNum(text: string): number | null {
  if (!text.trim()) return null
  const v = parseMoney(text)
  return v !== null && Number.isFinite(v) ? v : null
}

function moneyText(v: number | null): string {
  return v === null ? '' : formatMoney(v)
}

/** 一次性提交凭证：优先用系统 UUID，退化到时间戳+随机串（不引第三方库） */
function genDraftToken(): string {
  const maybe = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (maybe && typeof maybe.randomUUID === 'function') return maybe.randomUUID()
  return `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export default function ConfirmCard({
  parsed,
  serverType,
  saving = false,
  saveError = '',
  onCancel,
  onConfirm
}: Props) {
  const [form, setForm] = useState<Form>({
    side: parsed.side ?? 'produce',
    itemName: parsed.itemName,
    useRawName: false,
    quantity: parsed.quantity === null ? '' : String(parsed.quantity),
    amount: parsed.amount === null ? '' : String(parsed.amount),
    basis: parsed.priceBasis,
    cost: parsed.cost === null ? '' : String(parsed.cost),
    feeRate: parsed.feeRate === null ? '' : String(parsed.feeRate * 100),
    channel: parsed.channel ?? '',
    source: parsed.source ?? '',
    role: parsed.role ?? ''
  })
  const [attrs, setAttrs] = useState<ItemAttrs>({ ...parsed.itemAttrs })  /** 结构化点选确认；只靠文本自带的属性不算，必须玩家点一下 */
  const [attrsConfirmed, setAttrsConfirmed] = useState(parsed.itemAttrsConfirmed)
  /** 补录：这笔账记在哪一天。默认今天 = 记在现在，不动 created_at */
  const [day, setDay] = useState(localDayKey(0))
  /**
   * 角色下拉（2026-11-27）：真源是云端 `user_settings.roles_json`（网页版维护），
   * 桌面端只读 + 追加。以前这里是个纯文本框，打错一个字就变成两个角色，
   * 网页端按角色统计时对不上。
   */
  const [roleOptions, setRoleOptions] = useState<RoleOption[]>([])
  const [roleGroupsAll, setRoleGroupsAll] = useState<RoleOptionGroup[]>([])
  /** 当前服那组是不是空的：空的时候下拉第一项写成「（这个服还没有角色）」，别写「不指定」让人以为能选 */
  const currentGroupEmpty =
    (roleGroupsAll.find((g) => g.server === serverType)?.roles.length ?? 0) === 0
  const [roleNote, setRoleNote] = useState('')
  const [addingRole, setAddingRole] = useState(false)
  const [newRoleName, setNewRoleName] = useState('')
  const [roleBusy, setRoleBusy] = useState(false)
  const [stockAlert, setStockAlert] = useState<StockCheck | null>(null)
  const [stockChecking, setStockChecking] = useState(false)
  /** 自动带出成本失败时的人在环提示：成本格只读，不能让用户面对「还差成本」却无处可改 */
  const [costNote, setCostNote] = useState('')
  /**
   * 卖出品名走库存选择（2026-11-27）：默认从当前服库存里点，
   * 这个开关是「库存里没有」的逃生口——不保留它，卖外部收来/历史上没入库的东西会被卡死。
   */
  const [manualName, setManualName] = useState(false)
  /** 选中的库存行 item_key，用于回显「已选哪个」以及校验键是否还一致 */
  const [pickedKey, setPickedKey] = useState('')
  /**
   * 「重新按库存带出成本」的计数器（2026-11-27 实测缺陷修复）：
   * 从库存选中的货**可能和原文解析出的是同一件**（原文已是「金刚石」，库存里也点金刚石），
   * 此时 itemKey / itemName / quantity 三个依赖全都没变，自动带出的 useEffect 不会重跑，
   * 而被清空的成本就再也填不回来 —— 确认按钮永久置灰（实测「还差：成本总额」）。
   * 所以每次点选库存都把这个计数 +1，强制重算一次。
   */
  const [costNonce, setCostNonce] = useState(0)
  /**
   * 三层防双击 · 第 1 层（渲染层同步锁）
   * `saving` 是 React 状态，setState 到重渲染之间仍有窄窗；useRef 是同步的，
   * 同一帧内第二次点击立刻被它挡住，不会发出第二次 IPC。
   */
  const submittedRef = useRef(false)
  /** 第 2 层的载体：这张卡打开时生成一次，两次点击共用同一个 token，主进程据此去重 */
  const draftTokenRef = useRef('')
  const nameSyncRef = useRef('')
  const firstSyncRef = useRef(true)
  const skipNameSyncRef = useRef(false)

  useEffect(() => {
    // 换了一张卡 = 一次新的提交机会：解除同步锁，并换发新的提交凭证
    submittedRef.current = false
    draftTokenRef.current = genDraftToken()
    setForm({
      side: parsed.side ?? 'produce',
      itemName: parsed.itemName,
      useRawName: false,
      quantity: parsed.quantity === null ? '' : String(parsed.quantity),
      amount: parsed.amount === null ? '' : String(parsed.amount),
      basis: parsed.priceBasis,
      cost: parsed.cost === null ? '' : String(parsed.cost),
      feeRate: parsed.feeRate === null ? '' : String(parsed.feeRate * 100),
      channel: parsed.channel ?? '',
      source: parsed.source ?? '',
      role: parsed.role ?? ''
    })
    setAttrs({ ...parsed.itemAttrs })
    setAttrsConfirmed(parsed.itemAttrsConfirmed)
    setStockAlert(null)
    setStockChecking(false)
    setCostNote('')
    setManualName(false)
    setPickedKey('')
    setDay(localDayKey(0))
    firstSyncRef.current = true
    nameSyncRef.current = ''
    skipNameSyncRef.current = false
  }, [parsed])

  const patch = (p: Partial<Form>): void => setForm((f) => ({ ...f, ...p }))

  // 角色列表随当前服变化重拉；接口不存在（老 preload）时不报错，退回纯文本输入
  useEffect(() => {
    let alive = true
    const api = window.petApi as unknown as
      | {
          listRoles?: (
            s: ServerType
          ) => Promise<{ roles: RoleOption[]; groups?: RoleOptionGroup[]; message?: string }>
        }
      | undefined
    if (!api?.listRoles) return
    api
      .listRoles(serverType)
      .then((r) => {
        if (!alive) return
        const list = Array.isArray(r?.roles) ? r.roles : []
        const groups = Array.isArray(r?.groups) && r.groups.length > 0 ? r.groups : []
        setRoleOptions(list)
        setRoleGroupsAll(groups)
        // 当前服一个角色都没有（网页端把号建在另一个服）时，必须说清楚是哪个服的，
        // 否则玩家会以为「同步坏了」，然后退回手打——手打就是当初打出两个角色的根源
        setRoleNote(r?.message || (list.length === 0 ? '还没有角色，点「＋ 新增」' : ''))
      })
      .catch(() => {
        if (alive) {
          setRoleOptions([])
          setRoleGroupsAll([])
        }
      })
    return () => {
      alive = false
    }
  }, [serverType])

  /** 新增角色：只写名字，其余字段留空等网页版补（桌面端是记账时顺手加号，不是建档） */
  const submitNewRole = async (): Promise<void> => {
    const name = newRoleName.trim()
    if (!name || roleBusy) return
    const api = window.petApi as unknown as
      | {
          addRole?: (
            s: ServerType,
            n: string
          ) => Promise<{
            ok: boolean
            roles: RoleOption[]
            groups?: RoleOptionGroup[]
            message?: string
          }>
        }
      | undefined
    if (!api?.addRole) return
    setRoleBusy(true)
    try {
      const r = await api.addRole(serverType, name)
      setRoleOptions(Array.isArray(r?.roles) ? r.roles : [])
      if (Array.isArray(r?.groups) && r.groups.length > 0) setRoleGroupsAll(r.groups)
      if (r?.message) setRoleNote(r.message)
      else setRoleNote('')
      patch({ role: name })
      setNewRoleName('')
      setAddingRole(false)
    } catch {
      setRoleNote('新增角色失败')
    } finally {
      setRoleBusy(false)
    }
  }

  /**
   * 从库存里选了一件货：把品名 + 属性按它的 item_key 带回来。
   *
   * 主进程写库时一律用 profileItem(itemName, attrs) 重算 item_key（不信任客户端传值），
   * 所以这里必须保证「重算出来跟库存行逐字节一致」，否则卖出会被库存校验按
   * 「这个键没库存」拦下来——那正是这次改造要消灭的坑。
   */
  const pickInventoryRow = (row: InventoryRow): void => {
    const parsedKey = parseItemKey(row.itemKey)
    const rebuilt = parsedKey ? profileItem(parsedKey.baseName, parsedKey.attrs) : null
    const exact = rebuilt !== null && rebuilt.itemKey === row.itemKey
    if (rebuilt && !exact) {
      console.warn('[confirm] 库存键不能原样还原，退回手填品名', {
        inventoryKey: row.itemKey,
        rebuiltKey: rebuilt.itemKey
      })
    }
    const name = exact ? rebuilt.displayName : row.displayName
    skipNameSyncRef.current = true
    patch({
      itemName: name,
      // 原文里已经说了数量就别覆盖（卖 2 个不是卖光）
      quantity: form.quantity.trim() ? form.quantity : String(row.quantity),
      // 成本清空，让「按库存自动带出」按新键重算，避免带着上一件货的成本
      cost: '',
      useRawName: false
    })
    setAttrs(exact ? { ...rebuilt.attrs } : { ...parsedKey?.attrs ?? { level: null, part: null, quality: null, layer: null, neidanType: null } })
    setAttrsConfirmed(exact)
    setPickedKey(exact ? row.itemKey : '')
    setStockAlert(null)
    setCostNote('')
    setManualName(false)
    // 键没变时也要触发一次成本重算，见 costNonce 的注释
    setCostNonce((n) => n + 1)
  }

  /** 改品名时同步文本里自带的属性；任何手改品名都撤销“已点选”状态 */
  useEffect(() => {
    if (skipNameSyncRef.current) {
      skipNameSyncRef.current = false
      const det = detectItem(form.itemName)
      nameSyncRef.current = [det.category, det.baseName].join('|')
      return
    }
    if (firstSyncRef.current) {
      firstSyncRef.current = false
      nameSyncRef.current = form.itemName
      return
    }
    const det = detectItem(form.itemName)
    const syncKey = [det.category, det.baseName].join('|')
    nameSyncRef.current = syncKey
    setAttrs({ ...det.attrs })
    setAttrsConfirmed(false)
    setStockAlert(null)
    setCostNote('')
    // 手改品名 = 新货，旧成本不能留着占位；等库存校验重新带出
    if (form.side === 'sell') {
      setForm((f) => (f.cost ? { ...f, cost: '' } : f))
    }
  }, [form.itemName])

  /** 把表单回填成 ParsedTrade，让 canConfirm 用同一套规则判 */
  const trade: ParsedTrade = useMemo(() => {
    const isProduce = form.side === 'produce'
    const quantity = toNum(form.quantity)
    const amount = isProduce ? null : toNum(form.amount)
    const cost =
      form.side === 'sell'
        ? toNum(form.cost)
        : form.side === 'produce'
          ? (toNum(form.cost) ?? 0)
          : null
    const feePct = form.side === 'sell' ? toNum(form.feeRate) : null
    const feeRate = feePct === null ? null : feePct / 100
    const basis = isProduce ? 'package' : form.basis

    let unitPrice: number | null = null
    let totalPrice: number | null = isProduce ? 0 : null
    if (amount !== null && basis === 'unit') {
      unitPrice = amount
      totalPrice = quantity !== null ? amount * quantity : null
    } else if (amount !== null && basis === 'package') {
      totalPrice = amount
      // 整单口径：单价是反算值，数量缺失时不硬除出 0，留空更稳妥
      unitPrice = quantity !== null && quantity !== 0 ? amount / quantity : null
    }

    const nameTrimmed = form.itemName.trim()
    const profile = profileItem(nameTrimmed, attrs)

    return {
      ...parsed,
      side: form.side,
      itemName: profile.displayName || nameTrimmed,
      itemBaseName: profile.baseName,
      itemCategory: profile.category,
      itemAttrs: profile.attrs,
      itemKey: profile.itemKey,
      itemMissing: profile.missing,
      itemAttrsConfirmed: attrsConfirmed,
      nameKnown: profile.known && Boolean(nameTrimmed),
      quantity,
      amount,
      priceBasis: basis,
      unitPrice,
      totalPrice,
      cost,
      feeRate,
      channel: isProduce ? null : form.channel.trim() || null,
      source: isProduce ? form.source.trim() || null : null,
      role: form.role.trim() || null,
      unitText: unitPrice === null ? '' : formatMoney(unitPrice),
      totalText: totalPrice === null ? '' : formatMoney(totalPrice),
      costText: cost === null ? '' : formatMoney(cost),
      feeText: formatFeeRate(feeRate),
      amountText: amount === null ? '' : formatMoney(amount)
    }
  }, [form, parsed, attrs, attrsConfirmed])

  const gate = canConfirm(trade, { useRawName: form.useRawName })
  /**
   * 补录日期的闸门：只能今天或过去，不能记到未来（未来的账在「近 7 天」里会算错）。
   * 日期框允许清空，清空 = 现在。
   */
  const todayKey = localDayKey(0)
  const dayIssue = !day
    ? ''
    : day > todayKey
      ? '不能记到以后'
      : ''
  /**
   * 卖出品名必须来自库存（或明确走手打逃生口）。
   * 这条是渲染层闸门：库存选中后若又切 Tab，pickedKey 会被清掉，
   * 回来必须重新选，不能拿上一件的成本/品名偷跑。
   */
  const sellPickMissing = form.side === 'sell' && !manualName && !pickedKey
  const blockers = [
    ...(dayIssue ? [dayIssue] : []),
    ...(sellPickMissing ? ['品名（从库存选）'] : []),
    ...gate.blockers
  ]
  const ready = gate.ok && !dayIssue && !sellPickMissing

  /**
   * Tab 切换 = 一笔新账。不同 Tab 的品名、数量、金额、成本、来源不能互相串。
   * 尤其是「卖」选中库存后切走：必须把 pickedKey / cost 清掉，回来才是干净的搜索框。
   */
  const switchSide = (next: TradeSide): void => {
    if (next === form.side) return
    setStockAlert(null)
    setStockChecking(false)
    setCostNote('')
    setManualName(false)
    setPickedKey('')
    setCostNonce((n) => n + 1)
    setAttrs({} as ItemAttrs)
    setAttrsConfirmed(false)
    skipNameSyncRef.current = true
    patch({
      side: next,
      itemName: '',
      quantity: '',
      amount: '',
      // 卖出的主输入是单价；买/产出的主输入是总金额
      basis: next === 'sell' ? 'unit' : 'package',
      cost: '',
      feeRate: '',
      channel: '',
      source: '',
      useRawName: false
    })
  }
  /** 解析出来但不在新下拉里的旧来源（如“挖宝”），显示成「其他」；用户不点就不改原始值 */
  const sourceValue = !form.source
    ? ''
    : PRODUCE_SOURCE_OPTIONS.some((v) => v === form.source)
      ? form.source
      : '其他'

  /**
   * 卖出成本按当前服库存自动带出（买入池 + 产出池），玩家不用手算。
   *
   * 2026-11-27 定稿：成本总额在界面里是只读的，必须由库存结转层带出。
   * 所以这里不再「只填空着的成本」：只要库存校验通过，就用 check.autoCost 覆盖。
   * 用户没有任何入口手填成本，主进程 addTrade 最终还会再按库存重算一次。
   */
  useEffect(() => {
    if (form.side !== 'sell') return
    // 还没从库存选中、也没走手打逃生口：品名还没定，成本保持空
    if (!pickedKey && !manualName) {
      setCostNote('')
      setForm((f) => (f.side === 'sell' && f.cost ? { ...f, cost: '' } : f))
      return
    }
    if (!trade.itemKey || trade.quantity === null || trade.quantity <= 0) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void window.petApi
        .checkSellStock({
          serverType,
          itemKey: trade.itemKey,
          itemName: trade.itemName,
          itemAttrs: trade.itemAttrs,
          quantity: trade.quantity
        })
        .then((check) => {
          if (cancelled) return
          if (!check.ok || check.autoCost === null) {
            setForm((f) => (f.side === 'sell' && f.cost ? { ...f, cost: '' } : f))
            setCostNote(check.message || '库存没有带出可结转的成本')
            return
          }
          setCostNote('')
          setForm((f) =>
            f.side === 'sell' ? { ...f, cost: String(check.autoCost) } : f
          )
        })
        .catch((err: unknown) => {
          if (cancelled) return
          setCostNote(`自动带出成本失败：${(err as Error)?.message || '未知错误'}`)
        })
    }, 180)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [
    form.side,
    trade.itemKey,
    trade.itemName,
    trade.quantity,
    serverType,
    costNonce,
    pickedKey,
    manualName
  ])

  const highlightRaw = useMemo(() => {
    if (!parsed.highlights.length) return [{ text: parsed.raw, kind: 'plain' as const }]
    const parts: Array<{ text: string; kind: 'plain' | 'unknown-name' | 'unrecognized' }> = []
    let at = 0
    for (const h of [...parsed.highlights].sort((a, b) => a.start - b.start)) {
      if (h.start > at) parts.push({ text: parsed.raw.slice(at, h.start), kind: 'plain' })
      parts.push({ text: parsed.raw.slice(h.start, h.end), kind: h.kind })
      at = h.end
    }
    if (at < parsed.raw.length) parts.push({ text: parsed.raw.slice(at), kind: 'plain' })
    return parts
  }, [parsed])

  /** 卖出前先查本地库存；不足就弹窗，不进入写库 */
  const handleConfirm = async (): Promise<void> => {
    if (!ready || saving || stockChecking || submittedRef.current) return
    // 渲染层双重保险：卖出的品名必须来自库存，或明确走手打逃生口
    if (trade.side === 'sell' && !manualName && !pickedKey) return
    if (trade.side === 'sell') {
      setStockChecking(true)
      setStockAlert(null)
      try {
        const check = await window.petApi.checkSellStock({
          serverType,
          itemKey: trade.itemKey,
          itemName: trade.itemName,
          itemAttrs: trade.itemAttrs,
          quantity: trade.quantity
        })
        if (!check.ok) {
          setStockAlert(check)
          window.petApi.setPetMood('warn')
          return
        }
      } catch (err) {
        setStockAlert({
          ok: false,
          serverType,
          itemKey: trade.itemKey,
          itemName: trade.itemName,
          required: trade.quantity ?? 0,
          available: 0,
          autoCost: null,
          message: `库存校验失败：${(err as Error).message}`
        })
        window.petApi.setPetMood('warn')
        return
      } finally {
        setStockChecking(false)
      }
    }
    // 走到这里才真正提交：先上同步锁，同一帧内的第二次点击立刻被挡
    if (submittedRef.current) return
    submittedRef.current = true
    try {
      await onConfirm(trade, draftTokenRef.current, occurredAtFor(day))
    } catch (err) {
      // 入账失败要允许重试：解锁后用户可再点（主进程按 token 去重，不会重复入账）
      submittedRef.current = false
      throw err
    }
  }

  const roleField = addingRole ? (
    <div className="roleAddRow">
      <input
        className="textInput roleAddInput"
        value={newRoleName}
        autoFocus
        maxLength={20}
        placeholder="新角色名，如 化生"
        aria-label="新角色名"
        onChange={(e) => setNewRoleName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void submitNewRole()
          }
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            setAddingRole(false)
            setNewRoleName('')
          }
        }}
      />
      <button type="button" className="tag on roleAddBtn" disabled={roleBusy} onClick={() => void submitNewRole()}>
        {roleBusy ? '加中…' : '确定'}
      </button>
      <button
        type="button"
        className="tag roleAddBtn"
        onClick={() => {
          setAddingRole(false)
          setNewRoleName('')
        }}
      >
        取消
      </button>
    </div>
  ) : (
    <div className="rolePickRow">
      <select
        className="selectInput"
        value={form.role}
        aria-label="角色"
        disabled={roleGroupsAll.every((g) => g.roles.length === 0)}
        onChange={(e) => patch({ role: e.target.value })}
      >
        <option value="">{currentGroupEmpty ? '（这个服还没有角色）' : '不指定'}</option>
        {form.role && !roleGroupsAll.some((g) => g.roles.some((r) => r.name === form.role)) ? (
          <option value={form.role}>{form.role}（不在角色列表）</option>
        ) : null}
        {roleGroupsAll.map((g) =>
          g.server === serverType ? (
            <optgroup key={g.server} label={`${g.label}（当前）`}>
              {g.roles.map((r) => (
                <option key={r.id} value={r.name}>
                  {r.name}
                </option>
              ))}
            </optgroup>
          ) : g.roles.length > 0 ? (
            <optgroup key={g.server} label={`${g.label} · 切到该服才能选`}>
              {g.roles.map((r) => (
                <option key={r.id} value={`__other__${g.server}__${r.name}`} disabled>
                  {r.name}
                </option>
              ))}
            </optgroup>
          ) : null
        )}
      </select>
      <button type="button" className="chip roleAddBtn" onClick={() => setAddingRole(true)} title="新增一个角色">
        ＋
      </button>
    </div>
  )

  /** 卖出单价输入：整笔口径时显示反算单价，改一下就切到按单价 */
  const sellUnitValue =
    form.basis === 'unit'
      ? form.amount
      : form.basis === 'package'
        ? inputNum(trade.unitPrice)
        : ''
  const sellBasisPrompt = form.side === 'sell' && form.basis === 'unknown'
  const feeAmount =
    trade.totalPrice !== null && trade.feeRate !== null ? trade.totalPrice * trade.feeRate : null
  const netProfit =
    trade.totalPrice !== null && trade.cost !== null && trade.feeRate !== null
      ? trade.totalPrice * (1 - trade.feeRate) - trade.cost
      : null
  const profitReady = netProfit !== null
  const amountLabel =
    form.basis === 'package' ? '总金额' : form.basis === 'unit' ? '单价' : '金额（先选口径）'

  /**
   * 买/卖的金额口径切换：能换算就换算，不把 28 万整笔突然当成 28 万单价。
   * 原来口径 unknown 时不做换算（用户还没选，不能替他猜）。
   */
  const changeAmountBasis = (next: 'unit' | 'package'): void => {
    if (form.basis === next) return
    const qty = toNum(form.quantity)
    const amount = toNum(form.amount)
    let nextAmount = form.amount
    if (amount !== null && qty !== null && qty !== 0 && form.basis !== 'unknown') {
      const unit = form.basis === 'unit' ? amount : amount / qty
      const total = form.basis === 'package' ? amount : amount * qty
      nextAmount = inputNum(next === 'unit' ? unit : total)
    }
    patch({ basis: next, amount: nextAmount })
  }

  return (
    <div className="card qeCard">
      <div className="card-top" onMouseDown={beginWindowDrag}>
        <div className="seg" role="tablist" aria-label="记账类型">
          {(['produce', 'buy', 'sell'] as const).map((side) => (
            <button
              type="button"
              key={side}
              role="tab"
              aria-selected={form.side === side}
              className={form.side === side ? `seg-btn on ${side}` : 'seg-btn'}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => switchSide(side)}
            >
              {side === 'produce' ? '产出' : side === 'buy' ? '收' : '卖'}
            </button>
          ))}
        </div>
        <span className="serverTag" title="切换服务器请在设置页顶部操作">
          {serverLabel(serverType)}
        </span>
      </div>

      {parsed.ocr ? (
        <div className="ocrEvidence">
          <div className="ocrEvidenceHead">
            <span className="ocrEvidenceTitle">OCR 草稿 · 已回填</span>
            <span className="ocrEvidenceHint">
              只核对品名/属性/数量/成本；OCR 原文不再作为主编辑区，最后仍由你确认入账。
            </span>
          </div>
          <div className="ocrEvidenceFoot">
            <span className="ocrEvidenceNote">识别自游戏窗口 / 外部截图；没有自动提交。</span>
          </div>
        </div>
      ) : null}

      <div className="panelBody">
        {form.side === 'sell' && !manualName ? (
          <XField label="品名">
            <InventoryPicker
              serverType={serverType}
              selectedKey={pickedKey}
              onPick={pickInventoryRow}
              onManual={() => {
                setManualName(true)
                setPickedKey('')
                setCostNote('')
                setCostNonce((n) => n + 1)
              }}
              disabled={saving}
            />
          </XField>
        ) : (
          <XField label="品名">
            {manualName ? (
              <div className="manualPick">
                <input
                  className="textInput"
                  value={form.itemName}
                  autoFocus={form.itemName.trim() === ''}
                  onChange={(e) => patch({ itemName: e.target.value })}
                  placeholder="手打品名（库存里没有时）"
                  aria-label="手打品名"
                />
                <button
                  type="button"
                  className="linkBtn"
                  onClick={() => {
                    setManualName(false)
                    setPickedKey('')
                  }}
                >
                  返回库存
                </button>
              </div>
            ) : (
              <div className="nameField">
                <input
                  className="textInput"
                  value={form.itemName}
                  autoFocus={form.itemName.trim() === ''}
                  onChange={(e) => patch({ itemName: e.target.value })}
                  placeholder="例如 金刚石 / 130珍珠"
                  aria-label="品名"
                />
                {form.itemName && !trade.nameKnown ? (
                  <UnrecognizedBadge candidates={parsed.nameCandidates} />
                ) : null}
              </div>
            )}
          </XField>
        )}

        {form.itemName && !trade.nameKnown ? (
          <div className="inlineCheck">
            <label className="chk">
              <input
                type="checkbox"
                checked={form.useRawName}
                onChange={(e) => patch({ useRawName: e.target.checked })}
              />
              就按原文「{form.itemName}」入账
            </label>
            {parsed.nameCandidates.length > 0 ? (
              <span className="chips">
                {parsed.nameCandidates.slice(0, 3).map((c) => (
                  <button
                    type="button"
                    key={c}
                    className="chip"
                    onClick={() => patch({ itemName: c, useRawName: false })}
                  >
                    {c}
                  </button>
                ))}
              </span>
            ) : null}
          </div>
        ) : null}

        {form.itemName && trade.itemCategory !== 'simple' ? (
          <div className="attrBlock">
            <ItemAttrPanel
              variant="card"
              category={trade.itemCategory}
              baseName={trade.itemBaseName}
              attrs={attrs}
              onChange={(p) => {
                setAttrs((a) => ({ ...a, ...p }))
                setAttrsConfirmed(true)
              }}
            />
            <div className={trade.itemMissing.length > 0 ? 'attrPreview miss' : 'attrPreview'}>
              入账品名：{trade.itemName || '待补全'}
              {trade.itemMissing.length > 0 ? '（属性没补全，不能确认）' : ' · 统计按这个变体单独聚合'}
            </div>
          </div>
        ) : null}

        {form.side === 'produce' ? (
          <>
            <div className="grid2">
              <XField label="数量">
                <input
                  className={form.quantity.trim() === '' ? 'textInput miss' : 'textInput'}
                  value={form.quantity}
                  onChange={(e) => patch({ quantity: sanitizeNumber(e.target.value, { decimal: false }) })}
                  placeholder="几个"
                  aria-label="数量"
                />
              </XField>
              <XField label="成本">
                <input
                  className="textInput"
                  value={form.cost}
                  onChange={(e) => patch({ cost: sanitizeNumber(e.target.value) })}
                  placeholder="0（零成本入库）"
                  aria-label="成本"
                  title="不填按 0 入库；产出成本单独进产出池，不拉低买入均价"
                />
              </XField>
            </div>

            <div className="grid2">
              <XField label="产出渠道">
                <select
                  className="selectInput"
                  aria-label="产出渠道"
                  value={sourceValue}
                  onChange={(e) => patch({ source: e.target.value })}
                >
                  <option value="">请选择</option>
                  {PRODUCE_SOURCE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </XField>
              <XField label="角色">{roleField}</XField>
            </div>

            <XField label="日期">
              <DateField value={day} today={todayKey} onChange={setDay} issue={dayIssue} disabled={saving} />
            </XField>
          </>
        ) : form.side === 'buy' ? (
          <>
            <div className="amountBlock">
              <div className="labelRow">
                <label>{amountLabel}</label>
              </div>
              <div className="amountInput">
                <input
                  className={form.amount.trim() === '' ? 'textInput miss' : 'textInput'}
                  value={form.amount}
                  onChange={(e) => patch({ amount: sanitizeNumber(e.target.value) })}
                  placeholder="只收数字，如 280000"
                  aria-label="金额"
                />
                <div className="basisToggle">
                  <button
                    type="button"
                    className={form.basis === 'unit' ? 'basisBtn on' : 'basisBtn'}
                    onClick={() => changeAmountBasis('unit')}
                    title="前面那个数是「一个」的价，整笔 = 单价 × 数量"
                  >
                    按单价
                  </button>
                  <button
                    type="button"
                    className={form.basis === 'package' ? 'basisBtn on' : 'basisBtn'}
                    onClick={() => changeAmountBasis('package')}
                    title="前面那个数就是这一整笔的价，不再乘数量"
                  >
                    按整笔
                  </button>
                </div>
              </div>
            </div>

            <div className="grid2">
              <XField label="数量">
                <input
                  className={form.quantity.trim() === '' ? 'textInput miss' : 'textInput'}
                  value={form.quantity}
                  onChange={(e) => patch({ quantity: sanitizeNumber(e.target.value, { decimal: false }) })}
                  placeholder="几个"
                  aria-label="数量"
                />
              </XField>
              <XField label={form.basis === 'package' ? '折合单价' : '折合总金额'}>
                <div className="readout">
                  {form.basis === 'package'
                    ? trade.unitPrice === null
                      ? '待填'
                      : `${formatWan(trade.unitPrice)} / 个`
                    : trade.totalPrice === null
                      ? '待填'
                      : formatWan(trade.totalPrice)}
                </div>
              </XField>
            </div>

            <SourceField
              side="buy"
              value={form.channel}
              onChange={(v) => patch({ channel: v })}
              placeholder="可补摊位名 / 玩家昵称"
            />

            <div className="grid2">
              <XField label="角色">{roleField}</XField>
              <XField label="日期">
                <DateField value={day} today={todayKey} onChange={setDay} issue={dayIssue} disabled={saving} />
              </XField>
            </div>
          </>
        ) : (
          <>
            <div className="grid2">
              <XField label="数量">
                <input
                  className={form.quantity.trim() === '' ? 'textInput miss' : 'textInput'}
                  value={form.quantity}
                  onChange={(e) =>
                    patch({
                      quantity: sanitizeNumber(e.target.value, { decimal: false }),
                      cost: ''
                    })
                  }
                  placeholder="几个"
                  aria-label="数量"
                />
              </XField>
              <XField label="单价">
                <input
                  className={(sellUnitValue.trim() === '' ? 'textInput miss' : 'textInput')}
                  value={sellUnitValue}
                  onChange={(e) => patch({ basis: 'unit', amount: sanitizeNumber(e.target.value) })}
                  placeholder={sellBasisPrompt ? '先选口径' : '如 300000'}
                  aria-label="单价"
                  disabled={sellBasisPrompt}
                  title={form.basis === 'package' ? '直接改这里会切到「按单价」' : undefined}
                />
              </XField>
            </div>

            {sellBasisPrompt ? (
              <div className="basisPrompt">
                <span>金额口径</span>
                <button type="button" className="chip" onClick={() => patch({ basis: 'unit' })}>
                  按单价
                </button>
                <button type="button" className="chip" onClick={() => patch({ basis: 'package' })}>
                  按整笔
                </button>
              </div>
            ) : null}

            <div className="grid3">
              <XField label="总金额">
                <div className={trade.totalPrice === null ? 'readout miss' : 'readout'}>
                  {trade.totalPrice === null ? '待填' : formatWan(trade.totalPrice)}
                </div>
              </XField>
              <XField label="成本总额" badge="自动">
                <div className={trade.cost === null ? 'readout cost pending' : 'readout cost'}>
                  {trade.cost === null ? '待带出' : formatWan(trade.cost)}
                </div>
              </XField>
              <XField label="费率">
                <div className="suffixInput">
                  <input
                    className={form.feeRate.trim() === '' ? 'textInput miss' : 'textInput'}
                    value={form.feeRate}
                    onChange={(e) => patch({ feeRate: sanitizeNumber(e.target.value, { max: 100 }) })}
                    placeholder="必填"
                    aria-label="费率"
                  />
                  <span>%</span>
                </div>
              </XField>
            </div>

            {costNote ? <div className="inlineNote">{costNote}</div> : null}

            <div className="profitCard">
              <div className="profitMain">
                <span className="profitLabel">预计净利</span>
                <strong className={profitReady && netProfit !== null && netProfit < 0 ? 'negative' : ''}>
                  {profitReady ? formatWan(netProfit) : '待算'}
                </strong>
              </div>
              <span className="profitFormula">
                {profitReady
                  ? `${formatWan(trade.totalPrice)} − ${formatWan(trade.cost)} − ${formatWan(feeAmount)}`
                  : '填齐总金额 / 成本 / 费率后实时计算'}
              </span>
            </div>

            <SourceField
              side="sell"
              value={form.channel}
              onChange={(v) => patch({ channel: v })}
              placeholder="可补摊位名 / 玩家昵称"
            />

            <div className="grid2">
              <XField label="角色">{roleField}</XField>
              <XField label="日期">
                <DateField value={day} today={todayKey} onChange={setDay} issue={dayIssue} disabled={saving} />
              </XField>
            </div>
          </>
        )}
      </div>

      <footer className="foot">
        <div className={ready ? 'gate ok' : 'gate'}>
          <span className="dot" />
          {ready ? (
            '可以确认'
          ) : (
            <span className="blockers">还差：{blockers.join('、') || '完整信息'}</span>
          )}
        </div>
        <button className="btn ghost" type="button" onClick={onCancel}>
          取消
        </button>
        <button
          className={ready ? 'btn primary' : 'btn primary off'}
          type="button"
          disabled={!ready || saving || stockChecking}
          onClick={() => void handleConfirm()}
        >
          {stockChecking ? '查库存…' : saving ? '入账中…' : '确认入账'}
        </button>
      </footer>

      {saveError ? <div className="save-err">{saveError}</div> : null}

      {parsed.raw && form.itemName.trim() ? (
        <details className="parseDetails">
          <summary>
            原话 / 解析提示
            {parsed.warnings.length > 0 ? ` · ${parsed.warnings.length} 条` : ''}
          </summary>
          <div className="raw-text">
            {highlightRaw.map((p, i) =>
              p.kind === 'plain' ? (
                <span key={i}>{p.text}</span>
              ) : (
                <span key={i} className={p.kind === 'unknown-name' ? 'hl-name' : 'hl-unknown'}>
                  {p.text}
                </span>
              )
            )}
          </div>
          {parsed.warnings.length > 0 ? (
            <ul className="warns">
              {parsed.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}
        </details>
      ) : null}

      {stockAlert ? (
        <div className="stock-mask" role="dialog" aria-modal="true" aria-label="库存校验拦截">
          <div className="stock-modal">
            <div className="stock-modal-title">库存校验拦截</div>
            <div className="stock-modal-msg">{stockAlert.message}</div>
            {stockAlert.required > 0 ? (
              <div className="stock-modal-nums">
                现有 {stockAlert.available} · 需要 {stockAlert.required}
              </div>
            ) : null}
            <div className="stock-modal-foot">
              <span>未写入任何流水</span>
              <button className="btn primary" onClick={() => setStockAlert(null)}>
                知道了
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
