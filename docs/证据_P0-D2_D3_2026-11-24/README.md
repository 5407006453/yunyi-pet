# P0-D2 / P0-D3 交付证据（2026-11-24）

范围：全局热键 + 悬浮快捷输入框（P0-D2）／本地口语解析 + 确认卡（P0-D3）。
红线：本阶段**没有**任何网络请求（不碰 Supabase）、**没有**数据库 outbox，只有 UI 与解析。

## 一、怎么验

```powershell
cd 'G:\梦幻商人计算器\梦幻云驿阁桌宠'
npm run test:unit -- parseFixtures     # 解析器单测
npm run typecheck                      # 类型零报错
npm run build                          # 产物
```

热键流程（人工）：任意程序在前台 → 按 `Ctrl+Alt+M` → 打一句话 → `Enter` → 确认卡 → `Esc` 或「取消」收起。

## 二、证据清单（本目录）

| 文件 | 说明 |
| --- | --- |
| `1-parse-tests-24of24.png` | 真终端跑 `npm run test:unit -- parseFixtures`，24/24 全过，含两条抽查回执 |
| `2-hotkey-entry.png` | 别的程序在前台时按热键，输入框从上方弹出（背景程序没有被最小化） |
| `3-confirm-card.png` | 输入「收 130珍珠 20个 28万 单价」→ 确认卡：280000 × 20 = 560万 |
| `4-unrecognized-name.png` | 「卖 不存在物品 3个 45万 单价」→ 未识别红标 + 原文高亮 + 确认置灰（缺成本/费率） |
| `5-closed.png` | 点「取消」后窗口收起，前台回到原来的窗口 |

终端回执（24 条用例里最要紧的两条）：

- `收 130珍珠 20个 28万` → 单价 = **null**（没有瞎乘数量），口径待选
- `卖 3个 高级金柳露 45万` → 可确认 = **false**，缺 价格口径 / 成本总额 / 费率

## 三、实现要点

- 热键：`src/main/hotkey.ts`，默认 `Ctrl+Alt+M`，可在设置里改写（`hotkey:set`）。
  注册失败不只写日志：托盘气泡 + 系统通知 + 日志三处都留痕，不静默失效。
- 悬浮框：`src/main/quickEntryWindow.ts`，520 宽、无边框、透明、`alwaysOnTop('screen-saver')`，
  出现在光标所在屏幕的顶部中间；解析后窗口自动长高，复位后缩回。
  关窗不是直接 `hide()`：先把窗口最小化（Windows 会把激活交回给下面那个窗口），180ms 后再 `hide()`，
  否则前台会停在已经隐藏的窗口上，游戏键盘就断线了。
- Esc 无痕：只隐藏 + 通知渲染层复位，输入和确认卡都不留。
- 解析：`src/shared/parse/tradeParser.ts`（另有 `money.ts`、`itemDictionary.ts`）。
  三条硬闸：数量不默认 1；价格口径必须二选一；卖出必须填成本 + 费率。
- 确认卡：`src/renderer/src/quick-entry/ConfirmCard.tsx`，未识别项红标 + 原文高亮，
  缺必填项时「确认」置灰并把缺什么列出来。确认动作只停在本地表单。

## 四、两个必答问题

1. **有没有新增第三方依赖？** 没有。测试跑的是项目里已有的 `typescript`（tsc 编译到 `.cache/parse-tests`），
   `package.json` 只多了一行脚本 `"test:unit": "node scripts/parse-fixtures.mjs"`。
2. **有没有修改业务边界？** 没有。本阶段没碰 Supabase（没引入 `@supabase/supabase-js` 调用）、
   没写 outbox、没写任何库表；解析与确认都停在渲染层，主进程只多了热键/窗口/两条 IPC。

## 五、收尾三项（2026-11-24 追加）

| 文件 | 说明 |
| --- | --- |
| `6-dirty-30of30.png` | 真终端跑单测：**34/34 全过**，`脏01–脏10` 十条脏数据用例逐条可见 |
| `7-hotkey-conflict.png` | 设置页「速记热键（P0-D2）」：另一个进程先占住 `Ctrl+Alt+K`，在框里按下它 → 输入框 + 下方红条都显示「热键被占用，请换一个」 |
| `8-hotkey-applied.png` | 换成空闲的 `Ctrl+Alt+J` → 当场「已生效，不用重启软件」；主进程日志连着打 `Ctrl+Alt+M registered=true` → `Ctrl+Alt+J registered=true`，证明确实重载了 |
| `9-num-defense.png` | 确认卡四个数字框的实测表：14/14 PASS（负数/字母/符号进不来、小数最多两位、费率封顶 100、`28万`→280000） |
| `10-confirm-card-num.png` | 同一次实测时确认卡本身的截图（`整单 5000万 × 2`、成本 4.5万、费率 3%） |
| `11-git-status.png` | `git status -sb` + 最后一条提交 + 变更条数；最后提交仍是 `238c874 2026-11-23 08:07:31`，累计提交数 51，**本轮一条 commit 都没打** |

### 1. 设置页热键修改 UI
- 输入框 `readOnly`，点进去就进入录制（同时 `hotkey:suspend` 让出旧热键，30 秒兜底自动恢复）；
  按下组合键 → 先 `hotkey:probe` 只试注册（不动正在生效的旧热键）→ 通过才 `hotkey:set` 真正生效。
- 冲突报错不靠系统通知（专注模式会吞）：后端返回 `registered:false` 时，UI 直接把
  「热键被占用，请换一个」写在输入框旁的红条里（`.swHotkeyMsg.err`，红字 + 左红条 + 淡红底）。
- `Esc` 取消录制；只按字母不带修饰键也会明确提示「要带 Ctrl / Alt / Shift」。

### 2. 确认卡数字框底层防御（`src/renderer/src/quick-entry/num.ts`）
`sanitizeNumber(raw, {decimal, maxDecimals, max})`：全角数字转半角、千分位逗号去掉、
`数字+万/亿` 直接换算、只留数字与一个小数点、小数截两位、`.开头`补0、费率 `max:100`。
整数框（数量）遇到小数点直接砍掉小数部分（`3.7`→`3`，绝不让它拼成 `37` 变成十倍账）。

### 3. 脏数据 / OCR 噪声压测（新增 10 条，总 34 条）
`src/shared/parse/parseFixtures.json` 里 `脏01–脏10`：装饰符号（`【收】…*20个*28万`）、
错别字（收→牧，类型缺就报缺，绝不猜）、数字字母混淆（`1OO珍珠`/`2O个`，只高亮提示不猜数）、
全角数字 + 成串空格、全角括号包类型词 + 冒号写成本费率、全连写、数字与单位被空格拆开、
句末中文句号、口语噪音词「大概」、竖线分隔 + 尾部备注。
配套解析器改动：装饰符号一律压成空格（等长替换，高亮下标不乱）、噪音词挖掉并高亮、
`\d[OoIl]+` 命中时给出「数字里混了字母，请人工核对」的 warning。

## 六、P0-D3 美术合流：素材接入 / 表情状态机 / 待确认气泡（2026-11-24 追加）

前面 1–11 号图是解析与热键的证据；这一批 `D3-*` 是"美术物料真正跑进应用里"的实机证据。

| 文件 | 说明 |
| --- | --- |
| `D3-01-mood-cold.png` | 待机·冷酷（`exp_idle`）。热键没按、没卡的时候就是这一态 |
| `D3-02-quick-input.png` | 按 `Ctrl+Alt+M` 唤出的速记框（盒子上写着当前热键），灵宠同时切到"待机·冷酷" |
| `D3-03-mood-thinking.png` | 按 `Enter` 后的"解析中"：立绘轻微前倾 + 明暗摆动，头顶挂「算着呢…」三个跳动的点（这份素材里没有专门的思考帧，用待机帧做动作，不加新图） |
| `D3-04-mood-ok.png` | 解析通过 → `exp_ok`（确认·OK） |
| `D3-05-card-ok.png` | 同一时刻的确认卡：`收 130珍珠 20个 28万 单价` → 280000 × 20 = 560万 |
| `D3-06-pending-bubble.png` | 按 `Esc` 收起（卡留着）→ 头顶气泡「今日入账已核对，1笔待确认」 |
| `D3-07-card-back.png` | **真鼠标**点气泡 → 那张没处理的确认卡原样回到屏幕上（值都还在） |
| `D3-08-closed.png` | 点「取消」→ 卡和气泡一起清掉，灵宠回待机 |
| `D3-09-mood-warn.png` | 「卖 3个 高级金柳露 45万」→ 缺成本/费率被拦 → `exp_warn`（警告·指账本） |
| `D3-10-card-warn.png` | 同一次拦截的卡：口径未选、成本/费率"必填"、净收"待填"、「确认」置灰、三条拦截原因逐条列出 |
| `D3-11-实机闭环10s.gif` | **10.8 秒实机录屏**（60 帧 @180ms，480×448，210KB）：热键 → 输入 → 算着呢 → 确认卡 → Esc → 气泡 → 点气泡唤回卡 → 取消 |
| `D3-12-git-status.png` | `git status -sb` + 最后一条提交 + 变更条数：最后提交仍是 `738c974 2026-11-23 08:07:31`，累计 51，**本轮没有 add / commit / push** |

### 1. 素材正式接入 + 压缩（`scripts/compress-pet-assets.mjs`）
- 源：`G:\梦幻商人计算器\素材\灵宠素材\{pet_main,exp_idle,exp_ok,exp_warn}.png`（各 1536×1536 透明，单张 2.7–3.0MB）。
- 处理：`sharp` `resize(512×512, contain)` → WebP `quality 86 / alphaQuality 100 / effort 6`。
- 产物：`src/renderer/src/assets/pet/*.webp`，**11754.9KB → 368KB（-96.9%）**；
  build 后的实际入包体积：`pet_main 61.31kB / exp_idle 64.26kB / exp_ok 58.37kB / exp_warn 65.08kB`。
- 同一个脚本用新立绘重建了 `resources/pet-mask.png`（264×264）。**这步不能省**：
  旧掩码是蓝发女仆 chibi 的轮廓，换成白发机甲猫娘后不重建，点击/拖动命中的会是空气（"没挡住却点不到"的老毛病）。
- 旧的 `assets/pet.png`、`assets/expr/*.png` 已不被引用（留着不删，便于回退）。

### 2. 解析器 × 表情状态机
- 主进程 `src/main/petLink.ts` 只存本地状态：`mood(cold|thinking|ok|warn)`、`cardMood`、`quickVisible`、`pending`，
  经 `sendToPet('pet:mood' / 'pet:pending')` 推给灵宠窗口；灵宠重载后用 `getPetState()` 拉回当前状态。
- 触发表：

| 时机 | 灵宠 |
| --- | --- |
| 热键唤出速记框 | 待机·冷酷 |
| 按 `Enter`（解析开始） | 解析中（480ms，`thinking`） |
| `canConfirm().ok === true` 出卡 | 确认·OK |
| 解析失败 / 缺成本 / 缺费率 / 未识别 | 警告·指账本 |
| 取消 / 确认（卡处理掉） | 回待机·冷酷 |

- 语音也跟着走：`voice.ts` 里 `cold→focus`、`thinking→curious`、`ok→happy`、`warn→surprised`。

### 3. 待确认气泡
- 口径：**有卡且速记框已收起** 时 `pending=1`（同一时刻只有一张卡，所以现在是"1 笔"；多卡队列等接账本时再说）。
- 气泡是**能点的**：`.bubble` 本身 `pointer-events:none`，只有 `.bubblePending` 打开；
  渲染层用 `reportBubbleRect()` 把气泡在窗口里的矩形报给主进程，主进程 `tickHit()` 里
  宠物命中区 **OR** 气泡命中区，命中才 `setIgnoreMouseEvents(false)` —— 否则透明窗口会把点击漏到桌面/游戏上。
- 点气泡 → `pet:open-pending` → `showQuickEntry(true)`：不复位、不缩高，把原来那张卡连同已填的值一起叫回来。
- `Esc` 语义：没出卡时 = 无痕清空关掉；已出卡时 = 只收起、卡留着（气泡提示），避免误按 Esc 把刚算好的账丢掉。

### 4. 顺手修掉的两个实机坑
- **速记框压住灵宠**：卡长高后按钮正好落在她脚下，鼠标会被灵宠窗口吃掉 → 落点改为"按卡展开高度预留"，
  压住就往灵宠左边让（`dodgePet()`），出卡不再跳位。
- **`minimize → hide` 之后从气泡唤回**：还原出来的坐标会飘到屏幕底部（y 从 90 漂到 642），
  现在 `showQuickEntry(keepCard)` 也会重算一次落点。

## 七、怎么复跑这批 D3 证据

```powershell
cd 'G:\梦幻商人计算器\梦幻云驿阁桌宠'
node scripts\compress-pet-assets.mjs      # 1) 重新压 4 张素材 + 重建 pet-mask.png（可选，会覆盖 assets）
npm run typecheck; npm run build          # 2) 类型 + 产物
.\scripts\evidence-p04.ps1                # 3) 跑一遍四态 + 气泡 + 点气泡唤回卡，落 D3-01..D3-10
.\scripts\record-p04.ps1                  # 4) 录 10 秒闭环，出 D3-11 gif
.\scripts\evidence-term.ps1 -Cmd "& '.\scripts\git-status-report.ps1'" -Out "D3-12-git-status.png"
```

启动调试实例（带 CDP，方便脚本取证）：

```powershell
.\node_modules\electron\dist\electron.exe . --remote-debugging-port=9222 --disable-features=CalculateNativeWinOcclusion
```

`--disable-features=CalculateNativeWinOcclusion` 是必须的：全屏游戏在前台时，Windows 会把 Electron 窗口判成"被遮挡"，
不给它出帧，`Page.captureScreenshot` 会直接超时。

## 八、已知限制

- 悬浮框要接键盘就必须拿焦点，所以它出现时游戏暂时收不到按键是物理必然；
  关闭后已实测把前台还回原窗口（见 `5-closed.png`）。
- 热键冲突判定依赖 `globalShortcut.register` 的返回值，所以「被占用」必须是**另一个进程**先占住；
  同一进程内自己已注册的组合走的是「就是现在这个，能用」分支。
- 数字框允许用户敲 `28万`，但会当场换算成 `280000`（避免 28 被当 28 块记进账），不是丢弃。
- 确认卡目前不落库（本阶段红线要求），下一步接账本时再写 outbox。
- "X 笔待确认"目前最多是 1 笔（单卡），多卡队列需要等账本层。
- 打开设置页时灵宠会暂时隐藏（`settingsWindow.ts` 的既有行为），关掉设置页就回来。
- 解析中的动作是"待机帧 + 摆动"而不是独立素材：这是按"不要发散、暂缓补齐表情"的要求做的，
  真要专门的思考帧，等 P1 再出图。



---

# 九、P0-D4 灵宠视觉清晰度修补（2026-11-24 第 2 批）

用户反馈：发出去的截图里白毛和猫耳"糊成一团"，桌宠是高频盯着的界面，糊 = 廉价。
这一批只做**清晰度**，不碰业务逻辑、不碰网络、不碰数据库。

## 9.1 先定位"为什么糊"（不是素材不够大）

CDP 实测灵宠窗口：

| 观测项 | 实测值 | 含义 |
| --- | --- | --- |
| `devicePixelRatio` | **1** | 不是高分屏，1 个 CSS px = 1 个物理 px |
| `.pet` CSS 尺寸 | **264 × 264** | 显示盒就是 264，和 `PET_BOX.size` 一致 |
| 旧素材尺寸 | 512 × 512 WebP | 1.94× 过采样，Chromium 再下采样到 264 |

结论：**不是分辨率不够，是被重采样糊了两遍 + 原画本身偏软**。三个致糊因素：

1. `1536 → 512 → 264`：两次重采样，第一次的锐化被第二次平均掉；
2. `@keyframes float` 早期带 `rotate(-0.6deg/0.6deg)`：整张图每帧都要重新采样一次；
3. `.pet` 上的 `drop-shadow(0 6px 12px)`：在白毛后面垫一层灰影，视觉上就是"雾"。

## 9.2 改了什么

### 素材侧：`scripts/harden-pet-assets.mjs`（v2，每个尺寸各自重采样 + 各自锐化）

```
1536 →(lanczos3 一次重采样)→ 264 / 528
     → sharpen(sigma 1.0 / 1.1, m1 1.1, m2 3.0, x1 2.2, y2 9, y3 18)
     → 极淡外描边（#C4DEF0，只在 alpha 轮廓外侧，alpha ≤ 0.18，gain 1.8）
     → WebP quality 96 / alphaQuality 100 / effort 6 / smartSubsample false
```

- **1×（264）**：和显示尺寸 1:1，DPR=1 时浏览器零重采样，最锐；
- **2×（528）**：给高分屏，避免硬拉伸；
- `pet-mask.png` 用**锐化后**的 264 主立绘重建，命中掩码跟着走（不会"看着在这、点着在那"）。

### 代码侧

| 文件 | 改动 |
| --- | --- |
| `src/renderer/src/pet-config.ts` | 8 个 import；`PetExpression.src2x?`、`PetConfig.main2x?`；四个 mood 全部填 `src2x` |
| `src/renderer/src/PetView.tsx` | `<img srcSet="…1x, …@2x 2x" decoding="sync">`；`MOODS` 带上 `src2x` |
| `src/renderer/src/style.css` | `.pet` 加 `image-rendering: -webkit-optimize-contrast / high-quality / auto`；`@keyframes float` 去掉 rotate，只留 `translateY(0 / -7px)` |

`image-rendering` 在本机（Windows + Chromium）实测 `getComputedStyle` 最终生效值是 `auto`——
因为素材已经是 1:1，`auto` 就是"原样直出"，比任何插值算法都锐；`-webkit-optimize-contrast` 与
`crisp-edges` 在这里不产生额外差别，但保留声明是为了高分屏/缩放场景下的兜底。

### 关于"设置页的灵宠 img"

这份代码里**设置页没有灵宠 img**（`settingsWindow` 只有 OCR 预览/裁切用的 `<img>`），
而且打开设置页时灵宠本身是隐藏的（既有行为）。所以 `image-rendering` 只加在 `.pet` 上。

## 9.3 实机取证（同一冻结帧，前后对比）

取证方法：CDP 把 `.pet` 的 `animation` 与 `.petWrap` 的贴边 `rotate` 都停掉（**不解除贴边就截图，画面是斜的，没法比**），
再用 `RAW=1 node scripts\compose-shot.mjs "!hash" <out>` 抓 320×380 透明原始帧。

| 证据 | 内容 |
| --- | --- |
| `D4-before.png` | 旧 build（512 单套）冻结帧，竖直 |
| `D4-after-v2.png` | v2（264 1:1 + 锐化 + 淡描边）冻结帧，竖直 |
| `D4-compare-200.png` | 头/耳一带 200% 并排：左"优化前"、右"优化后" |
| `D4-detail-400.png` | 猫耳内构、白毛发丝 400% 细节对比（`nearest` 放大，不做二次插值） |
| `D4-onscreen-after.png` | 上屏实机图（垫深色底，就是玩家看到的样子） |
| `D4-git-status.png` | `git status`：未 add / 未 commit / 未 push |

### 客观指标（`scripts/edge-metric.mjs`，对头/耳裁切区算平均梯度幅值）

| | mean\|grad\| | p95 | p99 |
| --- | --- | --- | --- |
| 优化前 | 24.19 | 105.3 | 177.3 |
| 优化后 | **31.71** | **136.9** | **214.0** |

平均梯度能量 **+31%**，p99 边缘强度 **+21%** —— 这就是"发丝从雾里出来"的量化版本。

## 9.4 体积与依赖

| | 旧（512 单套） | 新（264 1× + 528 2×） |
| --- | --- | --- |
| pet_main | 114.5 KB | 39.8 KB / 116.2 KB |
| exp_idle | 117.8 KB | 41.2 KB / 118.8 KB |
| exp_ok | 107.7 KB | 37.0 KB / 110.5 KB |
| exp_warn | 122.6 KB | 42.0 KB / 123.5 KB |
| **DPR=1 实际加载** | 462.6 KB | **160.0 KB**（只吃 1×） |
| 高分屏实际加载 | 462.6 KB | 469.0 KB（只吃 2×） |

- **新增第三方依赖：无。** `sharp@0.35.5` 是既有 devDependency（之前的压缩脚本就在用），本轮只加脚本。
- **业务边界：未改。** 解析器、确认卡、热键、outbox 一行没动；不联网、不写库、不 commit。

## 9.5 复跑

```powershell
cd 'G:\梦幻商人计算器\梦幻云驿阁桌宠'
node scripts\harden-pet-assets.mjs     # 出 8 个 webp + 重建 pet-mask.png
npm run typecheck; npm run build
# 起 CDP 实例后，先停动画/停贴边旋转，再抓帧：
node scripts\cdp-eval-url.mjs "!hash" "(() => { const s=document.createElement('style'); s.textContent='.petWrap{transform:none!important}.pet{animation:none!important}'; document.head.appendChild(s); return 'ok'; })()"
$env:RAW=1; node scripts\compose-shot.mjs "!hash" ".\docs\证据_P0-D2_D3_2026-11-24\D4-after-v2.png"
node scripts\edge-metric.mjs           # 客观指标
node scripts\compare-d4.mjs            # 200% 并排
node scripts\compare-detail.mjs        # 400% 细节
```

## 9.6 已知限制（本批）

- `requestRestore()` 在贴边状态下不会立刻把 `data-snap` 清成 `none`（实测仍是 `right`、
  `matrix(0.913545,-0.406737,…)`），所以取证是用**临时注入的 `<style>`** 关掉旋转，只影响截图，不改产品代码。
  实机上贴边探头依然是歪的——这是设计，不是 bug。
- `image-rendering` 在 1:1 场景下不产生可观测差异（`auto` 即最优）；它的价值在 DPR 非整数/系统缩放 125% 时兜底。
- 极淡描边（`HALO_MAX=0.18`）是按"能看见轮廓但不糊成灰雾"调的第一次也是当前唯一一次参数，
  如果玩家在**浅色桌面壁纸**上觉得白毛边缘发灰，就把 `HALO_MAX` 降到 `0.12` 重跑。


---

# 十、P2：极速交互 + 商业化底座（2026-11-24）

目标：从"能记账"到"高频五开也能盲操"，同时把多形象与收工仪式提前打通。

## 10.1 横向避让反转（原"同侧贴边"改成"往屏幕里弹"）

- **旧行为**：速记框按"灵宠停靠侧"落位，贴左就落在左边，520 宽的框有 375px 在屏幕外。
- **新行为**（`src/main/quickEntryWindow.ts`）：
  - 新增 `PET_GAP=12`、`clampX()`、`inwardX()`。
  - 有灵宠窗口时按"灵宠中心 vs 工作区中心"判断：在左半屏 → 落在她**右侧** `pb.x + pb.width + 12`；在右半屏 → 落在她**左侧** `pb.x - width - 12`。
  - 优先侧塞不下就翻面；两侧都塞不下才 clamp 回工作区。
  - 灵宠窗口没起来时按"停靠侧取反"兜底（贴左 → 屏幕右侧）。
  - `dodgePet()` 保留为安全网，方向改成"往外侧让"。
  - 日志新增 `[quick] anchor pet={…} → x=… y=…`，落点可复盘。
- **实测**（2560×1400 工作区）：
  | 停靠 | 灵宠窗口 x | 速记框 x | 结论 |
  | --- | --- | --- | --- |
  | 左 | -175（露 145px） | **157**（= -175 + 320 + 12） | 往右弹，整框在屏内 |
  | 右 | 2415 | **1883**（= 2415 - 520 - 12） | 往左弹，整框在屏内 |

## 10.2 气泡不飞出屏幕（说话时整只滑回屏内）

贴边时窗口只露 145px，而待确认气泡最长 264px，硬画会被窗口裁掉。

- `window.ts` 新增 `bubblePeek` 与 `peekForBubble(on)`：有贴边状态时把整只滑到 `wa.x`（左）/`wa.x + wa.width - b.width`（右），并给渲染层发 `pet:peek`。
- `petLink.syncPending()` 在 `pet:pending` 之后调用 `peekForBubble(pending > 0)`——有卡就滑进来，没卡就退回贴边位。
- `restoreFromSnap()` 增加 `bubblePeek` 守卫，防止"鼠标碰一下就滑回去"把气泡抢走。
- 渲染层 `PetView` 订阅 `onPetPeek`，peek 时 `petWrap[data-snap]='none'`（不歪头），`.stage[data-peek='true'] .bubble` 放宽到 300px 允许换行。
- 实测：Esc 收起后灵宠 x 从 **-175 → 0**，气泡"今日入账已核对，1笔待确认"完整可见（P2-03）。

## 10.3 剪贴板 / 划词带入（五开神技）

- `src/shared/parse/clipboardHint.ts`：`normalizeClipboardText()`（去零宽字符、全角空格压半角、换行压空格、截 400 字）+ `checkClipboardText()`。
- 判定规则（**宁可漏带，绝不乱带**）：长度 5–160；像 URL / 邮箱 / base64 / 三行以上段落一律不带；必须有 收|出|卖|购|买|出售|收购|牧；必须出现 `28万 / 0.5亿 / 300w` 或 4 位以上数字。
- `quickEntryWindow.ts` 在热键唤出（非"点气泡回卡"）分支里读剪贴板，命中就 `quick:prefill` 直接填 + 自动解析，省一次粘贴 + 一次回车。
- **踩到的坑**：`electron@45.4.1` 的 `clipboard.readText()` 已经变成**异步**（返回 Promise），按旧版同步写法会永远读到空串。已改成 `await Promise.resolve(clipboard.readText())`，同步/异步两种实现都能跑。
- 渲染层加 `已从剪贴板带入` 徽标；同一次唤出只认一次带入（`prefilledRef` 去重），防止主进程重复发 prefill 叠成两份。

## 10.4 游戏喊话前缀会让品名变脏：解析器加"打码"

剪贴板里是 `【世界】老王：收 130珍珠 20个 28万`，原解析器会把"世界 老王：130珍珠"当品名。

- `tradeParser` 新增 `maskChatPrefix()`：只认**确定的频道名**（世界/门派/队伍/帮派/当前/附近/私聊/系统/公告/好友/团队/战队/跨服/同城/地区/交易/摆摊/频道）的方括号前缀 + 开头 `名字：`，命中后**等长打成空格**，既不破坏原文/高亮偏移，也不会把 `【收】` 这种类型词打掉（脏数据用例 25 会守住这条）。
- 新增 2 条单测：`【世界】老王：收 130珍珠 20个 28万`、`【门派】小号：收130珍珠20个28万` → 都解析成 `buy / 130珍珠 / ×20 / 28万`。
- 单测总数：**36/36 解析 + 6/6 剪贴板**。

## 10.5 多形象架构落地（水獭娘）

- `scripts/make-otter-skin.mjs`：AI 四格原图（`.cache/otter/sheet.png`，1536×1536 透明底）→ 切格（先 extract 到 buffer 再 trim，规避 sharp 的 trim 抢先生效）→ 裁紧 → 94% contain 到 264/528 → 与 P0-D4 同款 sharpen + 极淡描边 → WebP q96。产物 `otter_idle/think/ok/warn` 各 1×/2×（23.1/66.5、23.7/69.1、23.9/69.1、25.8/74.4 KB）+ `pet-mask-otter.png`（75,488 B）。
- `shared/petConfig.ts`：`SETTING_PET_SKIN='pet_skin'`、`PET_SKINS=['xiaoyi','otter']`、`normalizeSkin()`。
- `renderer/pet-config.ts`：两套形象共 16 张图 + 2 张缩略图，`PET_CONFIGS`、`petSkinList()`；`PetView` 的 PET/MOODS 改成 `useMemo` 动态取，遮罩 effect 依赖 `skinId`。
- `main/window.ts`：`getSkinId() / setPetSkin() / listSkins()`，`ready-to-show` 从设置恢复皮肤，`buildMask()` 按皮肤选 `pet-mask.png` / `pet-mask-otter.png`。
- 设置页新增"灵宠形象"两卡选择（`data-testid="skin-xiaoyi" / "skin-otter"`），切换即时生效、不用重启；`pet:skin` 事件让灵宠窗口不重载就换图。

## 10.6 今日战报（下线仪式）

- `store/wasmSqlite.ts` 新增 `DayReport` + `dayReport(day?)`：`buyTotal`（买入合计）、`sellTotal`（卖出合计）、`sellProfit`（卖出净利合计）、`net = sellProfit - buyTotal`、`margin = buyTotal > 0 ? net / buyTotal : null`（**买入为 0 返回 null，显示"未投入"，不瞎算**）、Top3 按 amount。
- `reportWindow.ts`：420×508 无边框透明窗、置顶 `screen-saver`、不占任务栏、居中于光标所在显示器、`#/report`。
- 触发方式三条：托盘菜单"今日战报"、右键灵宠"今日战报"、**游戏下线自动弹**（`startOnlineTracker` 的 `wasOnline: true → false` 边沿，延迟 800ms 开窗）。
- 口径写死在卡片上（`rpFootNote`）：卖出净利已扣成本与手续费；买入支出按今日实际付出计，未售库存算"占用"不算亏损；利润率 = 现金净流 / 买入支出。
- 台词按三种情况分支：净流 ≥ 0 → "今天搬砖辛苦了，净赚 X！"；净流 < 0 但卖出净利 > 0 → "卖出净赚 X，囤货压了 Y，账我都记好了。"（**不把囤货说成亏钱**）；完全没数据 → "今天还没开张…"。

## 10.7 本轮证据（docs\证据_P0-D2_D3_2026-11-24）

| 文件 | 说明 |
| --- | --- |
| P2-01-clipboard-prefill.png | 热键唤出后自动带入 + 自动解析出的确认卡（带"已从剪贴板带入"徽标，品名已剥掉频道前缀） |
| P2-02-left-snap-right.png | 灵宠贴左（x=-175）+ 速记框落在右侧 x=157 的实机同屏 |
| P2-03-bubble-peek.png | Esc 收起后灵宠滑回屏内（x=0）+ "1 笔待确认"气泡完整可见 |
| P2-04-right-snap-left.png | 灵宠贴右（x=2415）+ 速记框落在左侧 x=1883；剪贴板放 URL 时**不带入** |
| P2-05-day-report.png | 今日战报（总买入 / 总卖出 / 净流 / 利润率 / Top3 / 小驿台词） |
| P2-06-skin-picker.png | 设置页"灵宠形象"两卡（小驿 / 水獭娘），含停靠位置=左侧 |
| P2-07-otter-skin.png | 换装后灵宠窗口直接变水獭娘（未重启） |
| P2-08-git-status.png | 仓库状态：最后一次提交仍是 738c974，未 add / 未 commit / 未 push |

复跑：`pwsh -NoProfile -File .\scripts\evidence-p2.ps1`（需要先起带 `--remote-debugging-port=9222` 的调试实例；脚本会自己切停靠侧、写剪贴板、按热键、截图、最后切回小驿）。

## 10.8 已知限制（P2）

- 战报是**现金口径**（含今日买入支出），不是权责发生制的利润；未售库存按成本算"占用"。玩家若觉得"今天明明赚了却显示负"，看"总卖出 · 净利"那一格即可。
- 剪贴板判定只认"一句话短喊话"；聊天记录粘一大段、带附件说明的长文本会被挡掉（宁可漏带）。
- 换皮肤会重建命中掩码（`pet-mask-otter.png`），换装后点击/拖拽的命中区**未单独压测**，只验证了渲染与四态素材就位。
- 贴边时"整只滑回屏内说话"是本轮方案；如果玩家更想要"气泡贴着屏边窄窄地显示"，需要另做独立小气泡窗口（未实现）。
