# PROJECT_CONTEXT · 梦幻云驿阁桌宠全局基线

> 文档地位：本项目后续所有开发的**唯一全局上下文基准**。
> 最后校准：2026-11-29
> 适用范围：`梦幻云驿阁桌宠`（Electron 本地端）+ 未来与 `myzxqy.net` Web 云端账本的数据协同。
> 冲突处理：本文与旧版方案冲突时，以本文为准；本文未覆盖的细节，回到对应专项文档。

---

## 1. 整体架构：本地录入端 + Web 云端账本

```
玩家
  │  口语 / 截图 / 剪贴板
  ▼
本地桌宠（Electron + React + WASM SQLite）
  │  高维结构化存储：物品属性、双服、成本池、产出
  │  本地强校验、库存拦截、OCR 分流
  ▼
降级映射层（未来）
  │  Web 只认 buy/sell 的扁平字段
  ▼
Web 云端账本（myzxqy.net + Supabase）
```

### 1.1 两端职责

| 端 | 职责 | 当前状态 |
|---|---|---|
| 本地桌宠 | 快速录入、属性补全、库存守门、双服隔离、产出成本核算 | 已落地核心数据层与 UI |
| Web 云端账本 | 跨设备账本、长期保存、网页报表 | 现有契约非常扁平，只有 `buy/sell`，无物品属性列 |
| 同步层 | 登录后把本地账本 / 库存推送云端，并按需拉取 | **已实现（0.2.3 源码）**：本地 SQLite + outbox 同事务 → 后台调度器推云端；产出流水仍只本地 |

### 1.2 核心原则

1. **本地负责“高维存储”，云端暂时只能“降级接收”**。
   本地可以保存 Web 当前没有的字段（等级、部位、品质、层数、服务器、产出渠道、成本池），但不能假设 Web 已支持。
2. **任何本地扩展字段都必须能回退到 Web 现有字段**，不能因为本地先写死而导致未来同步大返工。
3. **同步已落地，但仍只能“降级接收”**。当前只同步 Web 已支持的 `buy/sell` 与库存字段；产出流水和本地新增属性字段不推送，避免 Web 契约返工。
4. **本地数据是账本事实源**。UI 只做展示与确认，最终库存、成本、利润由主进程数据层校验和计算。

---

## 2. 本地“高维存储 + 降级映射”模型

### 2.1 为什么必须高维

Web 端当前账本记录是扁平结构：

- 只有 `type: buy / sell`
- 物品只有名称，没有宝石等级、书铁部位、三药品质、内丹层数
- 没有 `server_type`
- 没有 `produce`
- 没有买入/产出成本池

如果本地也按这个扁平结构存，以下问题无法回答：

- “3 级红玛瑙”和“5 级红玛瑙”是两种货，不能混库存、混成本、混利润。
- 时间服和畅玩服物价、库存完全独立，不能串号。
- 抓鬼产出的 0 成本物品，不能拉低 100 万买入的库存均价。
- 只记“红玛瑙”而不记等级，盈亏统计就是错的。

因此本地采用**标准化物品键 + 结构化属性 + 双服 + 成本池**的高维模型；未来同步时再按 Web 契约做降级映射。

### 2.2 标准名与唯一键

特殊物品禁止纯文本自由入账，必须由结构化属性拼装唯一标准名：

| 类别 | 必填属性 | 标准名示例 | item_key 形态 |
|---|---|---|---|
| 宝石 | 等级 1–10 | `3级红玛瑙` | `gem\|红玛瑙\|L3\|...` |
| 制造指南书 | 等级 + 部位 | `60级制造指南书·头盔` | `book\|制造指南书\|L60\|头盔\|...` |
| 百炼精铁 | 等级 | `60级百炼精铁` | `book\|百炼精铁\|L60\|...` |
| 三药 | 品质 | `120品金香玉` | `medicine\|金香玉\|Q120\|...` |
| 内丹 | 层数 + 类型 | `5层高级催心浪` | `neidan\|催心浪\|L5\|高级\|...` |
| 环装 / 普通装备 | 名称自含信息 | `60级男头` | 名称本身即可 |

## 3. 双服隔离（时间服 / 畅玩服）

### 3.1 强制规则

- 所有本地资产数据必须带 `server_type`：`time`（时间服）/ `free`（畅玩服）。
- 涉及表：
  - `trades` 流水
  - `inventory_items` 库存
- 库存主键必须是复合键：`PRIMARY KEY (server_type, item_key)`。
- 同一物品在两个服是两条独立库存，绝不共享数量、成本、均价、利润。
- 卖出校验只读当前服库存；跨服卖出必须报“库存没有/库存不足”，并且不写流水。
- 旧数据默认归入 `time`；非法 `server_type` 回退 `time`，避免旧渲染层读不到数据。

### 3.2 UI 规则

- 设置页顶部固定显示 `[时间服] / [畅玩服]` 切换 Tab。
- 切换后必须立刻刷新：
  - 本地库存列表
  - 今日流水
  - 今日汇总
  - 战报
- 快速录入窗必须读取当前服，并在确认卡上显示服标签。
- 切换服时先写共享的当前服标记，再清空旧服列表并重拉，避免旧服数据闪现。

### 3.3 查询与接口

所有查询必须带服：

- `listTrades(serverType, day?)`
- `todaySummary(serverType, day?)`
- `dayReport(serverType, day?)`
- `listInventory(serverType)`
- `checkSellStock({ serverType, itemKey, itemName, quantity })`
- `addTrade(input)` 的 `input.serverType` 必填

---

## 4. 产出机制（produce）

### 4.1 业务定义

抓鬼、封妖等玩法产出的物品，在本地记为一笔 `produce`：

- `side: 'produce'`
- `source`: 产出渠道，如 `抓鬼`、`封妖`、`副本`、`活动`、`打图`、`挖宝`、`师门`、`剧情`、`炼妖`、`任务`
- 提交后库存自动增加：`stock += quantity`
- 默认入库成本为 **0**，允许玩家手动填估值
- 产出流水**不计入现金流**：不计今日买入支出，也不计卖出收益
- 产出流水**暂不向 Web 端推送**：Web `trade_records.type` 只有 `buy/sell`，强推会触发 CHECK 错误

### 4.2 成本池：产出不得污染买入均价

库存不再只有一个 `quantity`，而是两个独立成本池：

| 字段 | 含义 |
|---|---|
| `purchase_qty` | 买入数量 |
| `purchase_cost_total` | 买入成本总额 |
| `produce_qty` | 产出数量 |
| `produce_cost_total` | 产出估值总额 |
| `quantity` | 可卖总量 = `purchase_qty + produce_qty` |

规则：

- 买入 → 只进买入池
- 产出 → 只进产出池，默认估值 0
- 卖出 → **先结转买入池，再结转产出池**
- `买入均价 = purchase_cost_total / purchase_qty`
- `产出均价 = produce_cost_total / produce_qty`
- 两个池的均价互不平均、互不污染

### 4.3 卖出成本与利润

- 卖出成本由库存批次自动计算，覆盖手填参考成本。
- 流水利润与库存成本池必须一致：

```
卖出成本 = 本次结转的买入池成本 + 本次结转的产出池成本
净利 = 成交额 - 卖出成本 - 手续费
```

验收样例：

```
产出 1 个 3级红玛瑙，成本 0
买入 1 个 3级红玛瑙，成本 100 万
卖出 2 个，单价 150 万，无手续费

卖出成本 = 100 万
净利 = 300 万 - 100 万 = 200 万
```

---

## 5. 强校验守门员

### 5.1 禁止纯文本自由输入

宝石、书铁、三药、内丹必须使用结构化选择：

- 输入“红玛瑙”后，必须点选 1–10 级
- 输入“制造指南书”后，必须点选等级与部位
- 输入“金香玉”后，必须点选品质
- 输入“催心浪”后，必须点选层数与高级/低级

界面只负责收集属性，底层统一拼装标准名与 `item_key`；禁止把“红玛瑙”这种无等级名称直接入账。

### 5.2 卖出库存拦截

卖出提交前必须查当前服库存：

- 无该标准化名称库存 → 前端弹窗拦截
- 库存数量不足 → 前端弹窗拦截
- 不生成卖出记录，不写流水
- 主进程 `addTrade` 必须再校验一次，不能只信渲染层

### 5.3 不盲信 OCR 置信度

OCR 识别结果只作为候选，不作为自动入账依据。属性缺失必须补全，低置信度不得自动确认。

---

## 6. OCR 分流：背包 vs 仓库

梦幻机制：

- 宝石、书铁在**背包**里通常不显示等级/部位
- 在**仓库**里通常显示完整名称

因此 OCR 第一步必须先问截图来源：

```
用户点击截图 / 粘贴 / 拖入图片
  ├─ 选择 [背包]
  │    OCR 识别到“红玛瑙”
  │    → 只取基础名，数字属性一律丢弃
  │    → 弹出等级 / 部位 / 品质点选
  │    → 补全后才可确认入账
  │
  └─ 选择 [仓库]
       先尝试完整标准名“3级红玛瑙”“60级制造指南书·头盔”
       ├─ 属性齐全 → 直接进入“确认入账”界面，仍需用户点确认
       └─ 数字没读出来（只看到“红玛瑙”）
            → 按正常流程进入属性补全面板
            → 不报错、不弹黄色警告、不阻断流程
```

产品边界（2026-11-25 定稿，详见 `docs/OCR_产品边界与降级策略_2026-11-25.md`）：

- **本地 OCR 目前主要为您提取物品名称（如“红玛瑙”），等级/部位等属性仍需您手动点选。**
- 背包截图只能省“打字”的时间，省不掉“选属性”的时间；确认卡强制点选补全。
- 仓库截图先试完整标准名；数字没认出来 = 正常降级到点选，不是错误。
- 性能优先：单次灰度 + 归一化 + 轻锐化，不做 2× 放大、多轮重试或重度增强。
- 本地 OCR 优先（Windows OCR，失败降级 Tesseract），不接云 OCR；截图只落临时文件，不上传、不写业务库。
- 三条入口（截图 / 剪贴板 / 拖拽）共用同一来源面板、同一能力边界文案、同一确认链路。

---

## 7. 当前本地数据结构（实现基线）

### 7.1 `trades` 流水

关键字段：

- `id`
- `side`: `buy / sell / produce`
- `server_type`: `time / free`
- `item_name`
- `item_category`: `simple / gem / book / medicine / neidan`
- `item_level`
- `item_part`
- `item_quality`
- `item_layer`
- `neidan_type`
- `item_key`
- `display_name`
- `price_basis`: `unit / package / unknown`
- `unit_price`
- `total_price`
- `quantity`
- `cost`：卖出成本 / 产出估值 / 买入为 null
- `fee_rate`
- `net_profit`
- `channel`
- `source`：产出渠道，买/卖为 null
- `role`
- `raw`
- `created_at`
- `day_key`

### 7.2 `inventory_items` 库存

```sql
server_type TEXT NOT NULL
item_key TEXT NOT NULL
display_name TEXT NOT NULL
quantity REAL NOT NULL DEFAULT 0
purchase_qty REAL NOT NULL DEFAULT 0
purchase_cost_total REAL NOT NULL DEFAULT 0
produce_qty REAL NOT NULL DEFAULT 0
produce_cost_total REAL NOT NULL DEFAULT 0
updated_at TEXT NOT NULL
PRIMARY KEY (server_type, item_key)
```

### 7.3 迁移策略

旧库存表因 SQLite 不能原地改复合主键，采用：

1. 检测旧表是否缺 `server_type` 或成本池字段；
2. 缺任一 → 删除旧 `inventory_items`；
3. 建新复合主键表；
4. 按历史 `trades` 顺序重放：`buy` 进买入池、`produce` 进产出池、`sell` 结转账；
5. 旧流水 / 旧库存默认归入 `time`。

**风险提示**：若旧库存存在手工调整，重放会丢失这些手工差异。首次启动前必须备份 `pet-db.sqlite`。

---

## 8. 验收与测试基线

截至 2026-11-24，本地实现已通过：

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 0 错误 |
| `npm run test:unit` 解析器 | 36/36 |
| 剪贴板判定 | 6/6 |
| 库存守门员 + 成本池纯逻辑 | 14/14 |
| 双服 / 产出真库端到端（临时库） | 7/7 |
| `npm run build` | exit 0 |

端到端测试覆盖：

1. 畅玩服买入后，时间服卖出同物品 → 库存不足且不写流水。
2. 产出 1@0 + 买入 1@100 万 + 卖出 2@150 万 → 成本 100 万、利润 200 万、库存归零。
3. 畅玩服原库存不被时间服交易污染。
4. 产出流水带 `source=抓鬼`，只留在本地库。
5. 卖出自动带出当前服库存成本。

测试脚本：

- `scripts/parse-fixtures.mjs`
- `scripts/test-inventory-guard.mjs`
- `scripts/test-server-e2e.mjs`

---

## 9. 红线与未完成边界

### 9.1 当前红线

> 2026-11-27 重写：原「不 commit / 不碰生产 / 不发网络」是 11-24 的开发期约束，**已全部失效**，勿再据此判断现状。

- **可以 commit**（只在本地仓库，仍不 push 远端）。git 在 GitHub Desktop 内置：`C:\Users\GIGABYTE\AppData\Local\GitHubDesktop\app-3.6.11\resources\app\git\cmd\git.exe`，且必须先 `Set-Location` 进仓库目录。
- **桌宠已按站长拍板指向生产库** `izizhydnnitvxcpnkhue`，与网页版同库。闸门规则：默认硬拦生产，只有 `.env.staging` 里显式写 `YUNYI_ALLOW_PRODUCTION=1` 才放行（`assertStagingEndpoint` / `assertNetworkTargetAllowed`）。
- **会发网络请求**：发件箱调度器每 2 秒从 `outbox` 捞待发记录推 Supabase；开关在设置页「云端同步」，落 `app_settings.sync_send_enabled`，环境变量 `YUNYI_OUTBOX_SEND=0` 仅作急停。
- 不读取游戏内存、不注入、不模拟按键（**未变**）。
- 真机截图只落本地验收目录（`协作出入库/04_验收截图`、`icons-check`），不上传。


### 9.2 明确未实现

> 2026-11-27 校正：原条目已大部分落地，保留并标注现状。

- **本地登录与 Web 同步：已打通。** 桌面端录入 → 本地 SQLite + outbox 同事务 → 调度器推生产库，已实机验证（11-27 三笔时间服流水一次成功落库）。
- **Web 端 `produce` / 属性字段：产出仍不上云**，桌面端标 `sync_status='local_only'`，`trade_records` 无落点；Web 端已有 `server_type` 与 `cost_basis`。
- **云端降级映射表：已落地并实测**（`src/shared/parse/web-mapper.ts`）。
- **OCR 编码实现：已接入**三条入口（截图 / 剪贴板 / 拖拽），Windows OCR 优先、Tesseract 兜底。
- **OCR 多件方案：已落地（0.2.3 源码）**。单件识别后自动回填；多件新增 A 逐件确认 / B 批量确认，设置项 `app_settings.ocr_multi_mode`，缺省与异常值统一回落 A；设置页与速记框共用该设置，速记框临时切换不改全局默认。
- **识别与监控：已重排并落地**「窗口类型 → 框选区域 / 预览 → 关键词 chip → 监控状态 → 播报音色 → 折叠高级区」；宝宝场景走上半屏 `y<0.55` 裁剪、冷却 60 秒；连续 3 帧内容哈希相同判为静止帧并跳过播报。**但真机游戏窗口识别与播报仍零证据**（现有证据都是静态 PNG 当截源）。
- **封妖提醒双服（0.3.5-beta 源码，2026-11-29）**：新增「③ 封妖提醒」地点播报 / 简洁提醒互斥；气泡字号 12–20px 可选；时间服 13 / 畅玩服 12 地点表与 14 条地点语音；关键词组自动补全并按简称归一；右侧只显示含关键词行。尚未 Commit/Push、未重新打安装包。
- **真实 OCR 准确率**：4 张真实截图实测（见 `docs/OCR_真实截图准确率报告_2026-11-25.md`）；物品名有提取价值，等级数字不可依赖，产品按“名称优先、属性手选”执行。
- **打包：0.2.2 已出包**（`dist/YunyiPet-Setup-0.2.2.exe` 173.8MB，卖出从库存选）。0.2.1 的**干净机器验收已完成（2026-11-27 站长实测）**：全新环境安装 → 网页版用户名 `ceshi` 登录成功 → 同步成功。0.2.0 遗留的「装完云同步静默失效」与「只认邮箱登录」两个阻断项均已消除。代码签名未做（需企业资质，内测走「未知发布者→仍要运行」）。
- **0.2.3 源码状态**：OCR 多件方案与账号页脱敏已写入源码并完成 `typecheck`、全量单测、`build`；该版本随后被 `0.3.0-beta` 封板包覆盖，安装包状态以 2026-11-28 条目为准。
- **账号页脱敏：已落地（0.2.3 源码）**。设置页账号与云同步区不再显示后端地址、库名、环境标记、项目 ref、密钥状态与配置报错原文；同步 / 登录失败改通用提示。渲染层 `WebAuthConfig` 只保留 `configured`，`WebAuthStatus` 删除 `endpoint / projectRef / configError`；主进程内部仍保留真实配置与生产闸门。
- **卖出品名：已改为从库存里点（0.2.2）**。`parseItemKey()` 让 `item_key` 可逆，选中即得到与库存行完全一致的键，`checkSellStock` 必中；「库存里没有」的手打出口保留。**已知边界**：库存来自账本，清零前就存在、但从没记过收购/产出的货不在库存里，只能用「手打品名」走老路径；「首次卖出时补建库存行」尚未做。
- **首启引导与诊断容错：已落地（0.3.0-beta）**：独立 3 步引导、`Ctrl+Alt+M` 真实按键测试、热键录制取消/失焦退出与显式跳过、脱敏诊断 ZIP、SQLite 失败弹窗与一键导出均已实测；本地写 `is_beta_tester=true`，云端迁移仅预留字段且未执行。
- **五开压力测试：已完成 30 分钟（0.3.0-beta）**：180 个采样点、OCR 603 次、0 错误/0 重启；Electron 私有内存 457.8MB → 500.6MB，斜率 0.475MB/min，结论为无持续内存泄漏；未接入游戏 FPS/帧时间遥测。
- **战报分享关闭热修：已落地（0.3.0-beta）**：战报导出写入剪贴板前标记为应用自身图片，避免战报 PNG 被手动剪贴板兜底误判；战报新增 `Esc` 关闭，窗口复用/关闭生命周期同步加固。
- **第三方截图误触发修复：源码已落地，未发布（D-021，2026-11-28）**：按站长决策彻底关闭后台剪贴板轮询自动唤起；仅保留速记框“截图”、拖拽和显式 `Ctrl+V` 粘贴。OCR 面板新增“取消识别/关闭结果”，速记窗新增常驻 `×`，ESC 改为先关 OCR 面板、再关速记窗；关闭时递增 `ocrRunId` 使迟到结果失效。`typecheck`、`build`、隔离 CDP 回归通过；等待 `0.3.2-beta` 出包与真实增量更新验证。
- **首启引导点击死路热修：已落地（0.3.0-beta）**：第 3 步点击只读热键输入框后可通过取消按钮、失焦或“跳过热键测试”恢复；跳过记录为 `hotkey.registered=false、skipped=true`，正常真实按键成功路径仍记录 `registered=true、skipped=false`。
- **自动更新与 GitHub Releases：已集成并发布（0.3.1-beta）**：`electron-updater@6.8.11` 已接入启动静默检查、后台下载、进度提示、下载完成对话框与 `quitAndInstall()`；`v0.3.1-beta` Pre-release 已发布。`0.3.1-beta` 是最后一次手动安装基线，首次真实 `0.3.1 → 0.3.2` 增量更新待下一版验证。
- **更新日志弹窗：0.3.2-beta 源码已落地**：`update-downloaded` 时缓存 `pending_release_notes`，启动时按 `last_run_version` 判定升级；独立 `#/release-notes` 窗口纯文本展示 GitHub Release Notes，`×`、ESC、“我知道了”均确认并清缓存。真新用户静默初始化，`0.3.1-beta` 老用户通过历史设置/流水证据识别；无 Notes 时使用标准兜底文案。新增 `scripts/test-release-notes.mjs` 并接入 `test:unit`，`test:unit`、`typecheck`、`build` 均通过。
- **未做/暂不做**：收费到期拦截（本批明确不做，所有功能保持免费）、区服名 `server_name`、`opening_balances_by_role.server_type`、立绘去特征化定稿、Windows 代码签名、干净机器安装验收、游戏内 FPS 遥测；GitHub 国内下载速度待内测反馈后再决定是否切换国内分发源。

---

## 10. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-24 | 建立全局上下文基准；固化本地/Web 双层架构、双服隔离、产出入库、成本池、强校验、OCR 分流与验收基线 |
| 2026-11-24 | 快记窗：透明无边框窗原生 `-webkit-app-region: drag` 会吞鼠标但不移动，改为主进程坐标拖动；解析器补齐长卖出词、属性数字保护与中文等级识别 |
| 2026-11-25 | OCR 三入口落地：微信/Snipaste 剪贴板监听（默认关闭）、png/jpg 拖拽识别、三路真实截图测速；新增 `web-mapper.ts` 与 13 项映射单测 |
| 2026-11-25 | OCR 产品边界定稿：只保证物品名，等级/部位手动点选；仓库数字缺失按正常流程进入补全面板，不报错、不黄色警告；单次轻量预处理，不放大重试 |
| 2026-11-25 | Web 同步本地 Mock：3 笔 fixture → 2 条 trade_records + 1 条 inventory_items，produce 明确 skipped；Mock 白名单/生成列/枚举自检通过，产物见 `docs/Web同步Mock预演_2026-11-25.md` |
| 2026-11-26 | 桌宠识别与监控布局重排：窗口类型分段按钮、6 个场景 chip、默认折叠高级多窗口区；宝宝场景上半屏裁剪 / 60 秒冷却；静止帧连续 3 帧相同闸门；详见 `docs/卡十五-识别与监控布局重排_2026-11-26.md` |
| 2026-11-26 | 卡十五·2：场景 chip 改为单选替换并保留自定义关键词；播报 2000ms 攒批合并、优先级排序、sceneId 冷却去重；补 5 条 OCR 播报离线单测 |
| 2026-11-27 | 立绘换装：黑丝版全身立绘 + 九宫格四态表情（`EXPRESSION_CELLS={cold:0,ok:1,warn:4,think:7}`），显示框从 264×264 改 **264×300 胸像**（`PET_BOX`、`.petWrap`、`make-pet.mjs` 三处必须同步）；底边 76px 渐隐用 `dest-in` 乘 alpha；新增 `decontaminateWhite()` 去白边；托盘小尺寸（16–48）改矢量猫头、大尺寸用立绘 |
| 2026-11-27 | 录入链路三修：①`cleanTradeInput` 不再要求「原话」必填（空回车手打录入曾一律入账失败），改为字段级报错；②记完一笔立刻回到输入框并聚焦（不再进 `done` 态，加 2.8s 绿字回执）；③「价格口径」改「金额算法」、「渠道」改「来源」+ chip（摊位/玩家/摆摊/藏宝阁） |
| 2026-11-27 | 新增：战报「存成图片」（`report:export`，`capturePage` 前临时插背景 CSS 避免透明黑底，写 `图片/云驿灵宠/战报-*.png` + 剪贴板）；补录日期（`normalizeOccurredAt`，只有日期补 `00:00:00.000`，禁止记到以后）；角色下拉按服分组（`roleGroups`，另一服置灰、同名去重） |
| 2026-11-27 | 打包链路修复：`extraResources` 加 `.env.staging → staging.env`、`loadStagingEnv()` 候选加 `process.resourcesPath`（否则干净机器云同步静默失效）；`asarUnpack` 解出 tesseract（worker_threads 读 asar 内路径不可靠）；`electronDist` 指本地 `node_modules/electron/dist` 绕开证书错误。产出 `dist/YunyiPet-Setup-0.2.0.exe` 173.8MB |
| 2026-11-27 | **账号登录修复（0.2.1）**：网页版用用户名注册（存成 `用户名@mhxy.example.com`），桌面端原先只认完整邮箱 → `ceshi` 被前端正则挡回「请输入合法的邮箱和密码」，一个请求都不发。新增 `src/shared/account.ts`（`ACCOUNT_EMAIL_DOMAIN` / `ACCOUNT_USERNAME_RE` / `usernameToEmail` / `emailToUsername` / `resolveLoginIdentifier`），登录接受「用户名或邮箱」两种写法；设置页「邮箱」→「账号」、`type=email`→`type=text`；已登录显示用户名而非内部邮箱。单测 `scripts/test-account.mjs` 33/33；真实 Electron 端到端（隔离 userData）验证登录成功、`web-auth.bin` 1229B、错密码/不存在用户/非法输入三类提示正确。产出 `dist/YunyiPet-Setup-0.2.1.exe` 173.8MB |
| 2026-11-27 | **干净机器验收通过（站长实测）**：全新环境装 0.2.1 → 用网页版用户名 `ceshi` 登录成功 → 同步成功。至此「装 → 登录 → 记一笔 → 云端可见」闭环成立，0.2.0 遗留的两个阻断项（env 不进包导致云同步静默失效、强制邮箱登录）全部消除 |
| 2026-11-27 | **卖出改为从库存选（0.2.2）**：卖出时不再手打品名，改为点当前服 `quantity>0` 的库存行填充。新增 `parseItemKey()`（`itemAttributes.ts`，把 `simple\|名` 与 `category\|名\|L…P…Q…N…T…` 还原成 profile，保证主进程 `profileItem` 重算后逐字节一致，否则库存校验按「没库存」拦下）、新增 `InventoryPicker.tsx`（搜索 + 列表 + 空库存说明 + 手打逃生口）、`ConfirmCard` 接入 `manualName/pickedKey`。**实测抓到并修掉一个真缺陷**：原文品名与库存货同名时，自动带出成本的 effect 依赖不变、不会重跑，而被清空的成本填不回来 → 确认永久置灰；加 `costNonce` 强制重算。新增 `scripts/test-itemkey.mjs` 8 例往返测试并插入 `test:unit` 链。详见 `docs/08_更新日志_0.2.2_卖出从库存选_2026-11-27.md` |
| 2026-11-27 | **OCR 多件方案（0.2.3 源码）**：新增 `OcrMultiMode='A'\|'B'`、默认 A、`app_settings.ocr_multi_mode` 与 normalize 回落；设置页「截图识别入口」下新增 A/B 分段按钮，速记框读同一设置并高亮默认方案，临时切换不改全局默认。单件仍自动回填；多件按 A 逐件 / B 批量走。旧「必须先选背包/仓库」文案改为三入口共用游戏窗口取图与 OCR。详见 `docs/09_更新日志_0.2.3_OCR多件方案与账号页脱敏_2026-11-27.md` |
| 2026-11-27 | **账号页脱敏（0.2.3 源码）**：设置页账号与云同步区移除后端地址、库名、环境标记、项目 ref、密钥状态与配置报错原文；登录弹窗、同步失败提示同步改为通用文案。`WebAuthConfig` 只保留 `configured`，`WebAuthStatus` 删除 `endpoint / projectRef / configError`，`getWebAuthConfig()` 不再向渲染层返回环境、地址、项目 ref 或配置细节；主进程内部配置与登录 / 同步链路不变。详见 `docs/09_更新日志_0.2.3_OCR多件方案与账号页脱敏_2026-11-27.md` |
| 2026-11-28 | **P0-D7 首启引导（0.3.0-beta）**：新增独立 `#/onboarding` 窗口与三步状态机：隐私边界必须确认、账号登录可跳过、`Ctrl+Alt+M` 真实按键测试；完成后写 `onboarding_completed_v1` 与本地 `is_beta_tester=true`。CDP + 真实 SendKeys 端到端通过，证据见 `docs/证据_P0-D7_首启引导_2026-11-27/01-03` |
| 2026-11-28 | **诊断日志与 SQLite 容错（0.3.0-beta）**：设置页新增“导出诊断日志”，日志落 `%APPDATA%\yunyi-pet\logs\`，ZIP 仅收日志/系统摘要并脱敏 token、密码、密钥与聊天正文；SQLite 启动、IPC、落盘和读写设置失败统一守卫，弹窗“本地库保存失败，请联系客服并导出日志”，不闪退。云端 `public.user_settings.is_beta_tester` 迁移仅写文件未执行 |
| 2026-11-28 | **五开压测与 Beta 包（0.3.0-beta）**：5 个 `mhmain.exe` 叠加 5 个约 400MB 压力进程，OCR 3 秒间隔运行 30 分钟；180 样本、OCR 603 次、0 错误/0 重启，Electron 私有内存斜率 0.475MB/min、首尾 +42.8MB，结论 `PASS_NO_CONTINUOUS_MEMORY_SURGE`。产出 `dist/YunyiPet-Setup-0.3.0-beta.exe`（182,265,614 bytes），SHA256 `7CE98D7383D2C0ACB0D58A7B0671B03735763D13F3FCA1291BFB6D77815F660D`；未签名、未 Commit/Push |
| 2026-11-28 | **官网域名热修（0.3.0-beta 重建）**：内测发现首启引导打开错误域名 `myzsq.net`，已将 `src/main/ipc.ts` 的 `onboarding:open-web` 与 `OnboardingView.tsx` 失败提示统一改为 `myzxqy.net`；`typecheck`/`build` 通过，构建产物断言无旧域名，重建包 SHA256 `7CE98D7383D2C0ACB0D58A7B0671B03735763D13F3FCA1291BFB6D77815F660D`，旧包哈希 `4CB497ACC284BA7C18F18FF40980EB0DBC158C70CA363E7145BCF93487494C37` 作废 |
| 2026-11-28 | **战报关闭热修（0.3.0-beta 重建）**：内测反馈“分享战报后无法关闭”。复现确认根因是战报“存成图片”写入剪贴板后被剪贴板 OCR 当成游戏截图，自动唤起速记窗并遮挡/抢占战报焦点。`clipboardOcr.ts` 新增应用自身图片指纹忽略，`ipc.ts` 在战报写剪贴板前标记；`ReportView.tsx` 增加 Esc 关闭，`reportWindow.ts` 加固置顶与异步关闭生命周期。CDP/Win32 回归：导出后速记窗不再弹出，`×`/Esc/底部按钮均可关闭，外部剪贴板图片仍触发 OCR；`test:unit` 全量通过。战报热修包 SHA256 `6D23DDF61B5CFAD5ABF0D57A66E69EE90B8626A2387305005520E872ED66819E`，随后被引导点击死路热修包替代；证据见 `docs/证据_战报关闭Bug_2026-11-28/` |
| 2026-11-28 | **首启引导点击死路热修（0.3.0-beta 重建）**：内测反馈第 3 步鼠标单击热键输入框后无法跳过引导且无法删除提示文案。根因是只读输入框聚焦即进入录制态、缺少失焦退出和录制态取消，且完成按钮强制热键实测通过。`OnboardingView.tsx` 新增失焦退出、录制态取消和“跳过热键测试”入口；`shared/onboarding.ts` 增加 `skipped`，`ipc.ts` 完成前清理一次性测试热键并持久化跳过状态，`onboarding.ts` 落盘 `hotkey.skipped`。隔离 userData CDP 回归：取消录制/失焦退出/跳过关闭均通过，跳过落盘 `registered=false,skipped=true`；`Ctrl+Alt+T` 真实按键成功路径落盘 `registered=true,skipped=false`。`typecheck`/`build`/`test:unit`/asar 断言通过；当前包 SHA256 `C1529B7EA2F51E0AC6BDBC0E9170589876C3AF2462E04582630508E9447AE5FF`；证据见 `docs/证据_引导点击死路_2026-11-28/` |

| 2026-11-28 | **electron-updater 与 GitHub Releases（0.3.1-beta）**：新增 `src/shared/updates.ts`、`src/main/updater.ts`、`src/renderer/src/UpdateNotifier.tsx`，接入静默检查、自动下载、进度、完成对话框与重启安装；GitHub owner/repo 为 `5407006453/yunyi-pet`，Pre-release 已发布。0.3.1 同时包含快速记账 ESC 修复；详见 `docs/11_更新日志_0.3.1-beta_electron-updater_2026-11-28.md` 与 `docs/12_下次发版SOP_傻瓜式_2026-11-28.md` |
| 2026-11-28 | **D-021 第三方截图误触发与 OCR 关闭链路修复（源码未发布）**：删除后台剪贴板 700ms 轮询和设置开关副作用，改为截图按钮/拖拽/显式粘贴三入口；OCR 面板补取消/关闭按钮，速记窗补鼠标 `×`，ESC 分层并通过 `ocrRunId` 作废迟到结果。隔离 CDP 回归 `CLIPBOARD_CLOSE_REGRESSION_PASSED`；证据见 `docs/证据_第三方截图误触发_2026-11-28/`，等待 `0.3.2-beta` 打包发布 |
| 2026-11-29 | **封妖提醒双服与语音补全（0.3.5-beta 源码，未提交）**：新增 `src/shared/ocrLocations.ts` 双服地点表；`ocr_fengyao_alert_style` 地点/简洁互斥，`ocr_bubble_font_size` 12–20px 默认 16；14 个地点语音资产补齐；`findKeywordMatches` 多地点匹配与简称归一；右侧原文只显示命中行。`typecheck`、`test:unit`、`build` 通过；详见 `docs/14_更新日志_0.3.5-beta_封妖提醒双服_2026-11-29.md` |
| 2026-11-28 | **更新完成后 Release Notes 弹窗（0.3.2-beta 源码）**：新增 `src/shared/releaseNotes.ts`、`src/main/releaseNotesStore.ts`、`src/main/releaseNotesWindow.ts`、`src/main/releaseNotesIpc.ts`、`src/renderer/src/ReleaseNotesView.tsx`；下载完成缓存 Release Notes，启动时比较版本并打开独立窗口，确认后写 `last_run_version` 并清缓存。纯文本渲染避免 XSS，新增 12 项单测；`test:unit`、`typecheck`、`build` 通过，等待打包与真实增量更新验证 |

### 10.1 快记窗拖动实现口径

- 窗口：`src/main/quickEntryWindow.ts`，`beginQuickDrag / moveQuickDrag / endQuickDrag` 按屏幕坐标 `setPosition`。
- 渲染：`src/renderer/src/quick-entry/windowDrag.ts`，标题条 `mousedown` 启动，`mousemove` 移动，`mouseup/blur` 结束；输入框、按钮、下拉、属性点选等交互元素不触发拖动。
- 限制：Windows + Electron 45 的透明无边框窗下，原生 CSS drag 区域实测会吞事件且窗口不移动，因此不要把 `-webkit-app-region: drag` 重新加回标题条。
- 解析：`SELL_WORDS` 必须包含 `卖出 / 卖掉 / 售出 / 出手`；金额 token 必须排除紧跟 `级 / 品 / 层` 的属性数字；`itemAttributes.ts` 同时支持阿拉伯数字与中文等级。
- 本轮实机证据：`.cache/drag-evidence.png`（确认卡拖动前 1926,742 → 后 774,247）；`.cache/parse-ui-check-crop.png`（“卖出三级红玛瑙”入账品名显示 `3级红玛瑙`）。
