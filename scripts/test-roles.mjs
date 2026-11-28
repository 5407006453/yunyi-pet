/**
 * 角色档案同步的纯函数单测。
 *
 * 钉住两件事：
 * 1. 生产库真实 roles_json 能解析成 5 个畅玩服角色（桌面端下拉要显示这 5 个）。
 * 2. 往某个服加角色**不会碰另一个服**——这是最容易写错、也最致命的一步：
 *    网页版 saveRoles() 是整列覆盖，桌面端若只写自己那一服，另一服角色全没了
 *    （2026-11-26 已经吃过一次「云端空 roles 覆盖本机、化生丢了」）。
 *
 * 跑法：node scripts/test-roles.mjs
 */
import {
  EMPTY_SNAPSHOT,
  appendRole,
  hasRoleName,
  isEmptySnapshot,
  newRole,
  roleGroups,
  rolesFor,
  snapshotFromCloud
} from '../src/shared/parse/roles.ts'

/** 生产库 2026-11-27 实测原样（laoban01@mhxy.example.com 的 user_settings.roles_json） */
const PROD_ROLES_JSON = {
  byMode: {
    free: [
      { id: 'cg39pe09', name: '化生', note: '', level: 129, faction: '化生', billingPlan: 'standard', balancePoints: null, greenPassDays: '无', greenPassTier: 'none', growthPackDays: '无', growthPackTier: 'none', greenPassEndsOn: null, growthPackEndsOn: null },
      { id: '6rj9bu0y', name: '狮驼1', note: '', level: 129, faction: '狮驼岭', billingPlan: 'standard', balancePoints: null, greenPassDays: '无', greenPassTier: 'none', growthPackDays: '无', growthPackTier: 'none', greenPassEndsOn: null, growthPackEndsOn: null },
      { id: 'pbk8xn2v', name: '狮驼2', note: '', level: 129, faction: '狮驼岭', billingPlan: 'standard', balancePoints: null, greenPassDays: '无', greenPassTier: 'none', growthPackDays: '无', growthPackTier: 'none', greenPassEndsOn: null, growthPackEndsOn: null },
      { id: 'efixa98d', name: '狮驼3', note: '', level: 129, faction: '狮驼岭', billingPlan: 'standard', balancePoints: null, greenPassDays: '无', greenPassTier: 'none', growthPackDays: '无', growthPackTier: 'none', greenPassEndsOn: null, growthPackEndsOn: null },
      { id: 'sbpebtq0', name: '狮驼4', note: '', level: 129, faction: '狮驼岭', billingPlan: 'standard', balancePoints: null, greenPassDays: '无', greenPassTier: 'none', growthPackDays: '无', growthPackTier: 'none', greenPassEndsOn: null, growthPackEndsOn: null }
    ],
    time: []
  },
  version: 2
}

let passed = 0
let failed = 0
function check(name, cond, detail) {
  if (cond) {
    passed += 1
    console.log(`  PASS  ${name}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`)
  }
}

console.log('[roles] 解析生产库真实 roles_json')
const snap = snapshotFromCloud(PROD_ROLES_JSON)
check('能解析出快照', !!snap)
check('畅玩服 5 个角色', rolesFor(snap, 'free').length === 5, `实际 ${rolesFor(snap, 'free').length}`)
check('时间服 0 个角色', rolesFor(snap, 'time').length === 0, `实际 ${rolesFor(snap, 'time').length}`)
check('第一个是化生 129', rolesFor(snap, 'free')[0].name === '化生' && rolesFor(snap, 'free')[0].level === 129)
check('狮驼1 存在', hasRoleName(snap, 'free', '狮驼1'))
check('时间服没有化生', !hasRoleName(snap, 'time', '化生'))
check('不是空快照', !isEmptySnapshot(snap))

console.log('[roles] 往时间服加角色，不许碰畅玩服')
const added = appendRole(snap, 'time', newRole('夜叉号', 'test-id-1'))
check('时间服变成 1 个', rolesFor(added, 'time').length === 1)
check('畅玩服仍是 5 个', rolesFor(added, 'free').length === 5, `实际 ${rolesFor(added, 'free').length}`)
check('畅玩服第 1 个还是化生', rolesFor(added, 'free')[0].name === '化生')
check('新角色在时间服', hasRoleName(added, 'time', '夜叉号'))
check('version 仍是 2', added.version === 2)
check('原快照没被改动（纯函数）', rolesFor(snap, 'time').length === 0)

console.log('[roles] 往畅玩服加角色，不许碰时间服')
const added2 = appendRole(added, 'free', newRole('狮驼5', 'test-id-2'))
check('畅玩服 6 个', rolesFor(added2, 'free').length === 6)
check('时间服仍是 1 个', rolesFor(added2, 'time').length === 1)
check('重名判定：畅玩服已有狮驼5', hasRoleName(added2, 'free', '狮驼5'))
check('重名判定：时间服没有狮驼5', !hasRoleName(added2, 'time', '狮驼5'))

console.log('[roles] 新角色默认值与网页版 normalizeRoleList 兜底一致')
const r = newRole('测试', 'id-x')
check('level 默认 175', r.level === 175, `实际 ${r.level}`)
check('greenPassTier=none', r.greenPassTier === 'none')
check('growthPackTier=none', r.growthPackTier === 'none')
check('billingPlan=standard', r.billingPlan === 'standard')
check('balancePoints=null', r.balancePoints === null)
check('greenPassDays=无', r.greenPassDays === '无')

console.log('[roles] 边界：空 / 坏数据')
check('null → null', snapshotFromCloud(null) === null)
check('空对象 → 空快照', isEmptySnapshot(snapshotFromCloud({})))
check('v1 老格式（直接数组）归到畅玩服', rolesFor(snapshotFromCloud([{ id: 'a', name: '旧角色' }]), 'free').length === 1)
check('坏行（缺 name）被丢掉', rolesFor(snapshotFromCloud({ byMode: { free: [{ id: 'a' }], time: [] } }), 'free').length === 0)
check('EMPTY_SNAPSHOT 两个服都空', isEmptySnapshot(EMPTY_SNAPSHOT))

console.log('[roles] 下拉分组：当前服在前、另一服在后并去重')
const gTime = roleGroups(snap, 'time')
check('时间服看：有两组（另一服那组只是提示，界面上是灰项）', gTime.length === 2, `实际 ${gTime.length}`)
check('第一组是时间服（当前服）', gTime[0].server === 'time')
check('第一组是空的（时间服没建档）', gTime[0].roles.length === 0)
check('第二组是畅玩服 5 个', gTime[1].server === 'free' && gTime[1].roles.length === 5)
const gFree = roleGroups(snap, 'free')
check('畅玩服看：第一组是当前服 5 个', gFree[0].server === 'free' && gFree[0].roles.length === 5)
check('畅玩服看：第二组是时间服且为空', gFree[1].server === 'time' && gFree[1].roles.length === 0)
const both = appendRole(snap, 'time', newRole('化生', 'dup-id'))
const dupGroups = roleGroups(both, 'time')
check('两服都有「化生」时，当前服保留它', dupGroups[0].roles.some((r) => r.name === '化生'))
check('另一服那组里同名角色被剔掉（4 个）', dupGroups[1].roles.length === 4, `实际 ${dupGroups[1].roles.length}`)

console.log(`\nROLES_TEST_PASSED=${passed}  FAILED=${failed}`)
if (failed > 0) process.exit(1)
