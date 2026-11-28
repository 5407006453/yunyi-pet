# P2b 验收：左侧贴边闪烁根治 + 换肤命中区压测（2026-11-24）

## 一、闪烁根因（已定位到具体代码，不是猜）

旧实现是「窄窗口方案 A」：

- 贴边收起时，窗口宽度真的从 `320` 缩到 `120`；
- 气泡说话 / 光标探出时，`animateTo()` 用 `setInterval` **每 14~26ms** 对**可见的透明分层窗口**调用一次 `setBounds`，同时改 x、width；
- Windows DWM 逐像素合成透明窗时，尺寸变化的那一帧会漏出底下的白/黑 —— 这就是“左边一闪白/一闪黑”。
- CDP 实测：贴左时窗口 `screenX=0`，负坐标不是问题，**问题就是“可见状态下逐帧改窗口尺寸”**。

## 二、修复方案：窗口恒定 320×380，位移全部交给 CSS

| 项 | 旧 | 新 |
| --- | --- | --- |
| 窗口宽度 | 收起 120 / 展开 320 来回改 | **永远 320** |
| 收起动效 | `setBounds` 逐帧缩窗 | `.petWrap { left: -119px; rotate(24deg) }`（纯 CSS 0.32s） |
| 气泡说话 | 先扩窗到 320、说完缩回 | 只发 `pet:peek`，`.stage[data-peek]` 把位移归零，**窗口一动不动** |
| 命中坐标 | 只减基准 left | 掩码 + ±147 平移补偿 + ±24° 反旋转（绕 50%/97% 原点） |

代码落点：`src/main/window.ts`（`COLLAPSED_LEFT/COLLAPSED_SHIFT/COLLAPSED_ROT`、`snapTo/restoreFromSnap/expandWindow/collapsedCollapse/peekForBubble` 全部去掉 `setBounds`；`hitPetLocal(x,y,shiftX,rotateDeg)`）、`src/renderer/src/style.css`（收起/展开只改 `left`+`transform`）、`src/renderer/src/PetView.tsx`（按下判定同样补偿平移+歪头）。

## 三、外部录屏取证（不是 CDP 抓窗口，是系统整屏抓帧）

- 采集方式：GDI `CopyFromScreen` 抓**真实桌面合成后的整屏**，60fps，840 帧（14s），区域 `0,520 900×580`（覆盖灵宠 + 速记框）；
- 期间用真实键盘注入连按 **5 次 `Ctrl+Alt+M`**（日志可查 5 组 `[quick] show/hide`）；
- 帧级扫描（`scripts/flicker-check.mjs`）：

```
帧数 840｜亮度中位 45.16｜白像素中位 0.16%｜黑像素中位 10.32%｜帧差中位 0.10
白像素峰值 0.19%（仅速记框出现那几帧）
可疑闪烁帧 0 个（没有白闪/黑闪）
```

- 动态图：`P2b-03-left-5toggles.gif`（20fps 抽帧，640×412，可看到 5 次速记框开/关 + 灵宠纯 CSS 滑出/收回，期间窗口 bounds 不变）。
- 说明：本机无 ffmpeg（`where ffmpeg` 为空、项目无 ffmpeg-static），因此没有 OBS 那种 mp4，只有「真实整屏逐帧 JPEG → GIF」；源帧 `.cache/recFinal2/f0000..f0839.jpg` 全部保留，可用任意播放器逐帧复核。

## 四、换肤命中区（Hit-test）压测

### 4.1 掩码精度（像素级）

```
xiaoyi: 立绘实体 43550px｜掩码实体 43550px｜重合 43550｜多出 0(0.00%)｜漏掉 0(0.00%)｜precision 100.0%｜recall 100.0%
otter : 立绘实体 39041px｜掩码实体 39041px｜重合 39041｜多出 0(0.00%)｜漏掉 0(0.00%)｜precision 100.0%｜recall 100.0%
```

结论：`pet-mask.png` / `pet-mask-otter.png` 与立绘 alpha 完全重合，掩码本身没有问题。

### 4.2 行为级压测（真实移动光标）

判定口径：`BODY` 点光标压上去后 `data-expanded` 必须变 `true`（她滑出 = 命中成立）；`AIR` 点必须保持不滑出且 `[hit] ignore=true`（整窗穿透 = 不会弹窗）。

```
有效 16 点，误判 0
xiaoyi：6 个 BODY 全部触发滑出；2 个 AIR 全部穿透
otter ：4 个 BODY 全部触发滑出；4 个 AIR 全部穿透（含点耳朵空隙、脚下空隙）
```

原始数据：`hit-air-test.json`、`hit-test.json`、`P2b-05-mask-precision.txt`。

## 五、证据文件

| 文件 | 内容 |
| --- | --- |
| `P2b-01-left-collapsed.png` | 贴左收起态：窗口 320 在 x=0，立绘 CSS 平移 -119，露出约 145px |
| `P2b-02-hover-slide-out.png` | 光标压到身上：立绘纯 CSS 滑出，完整可见（无窗口重排） |
| `P2b-03-left-5toggles.gif` | 外部整屏 60fps 录屏转码：连按 5 次热键 |
| `P2b-04-flicker-report.txt` | 840 帧逐帧检测：可疑帧 0 |
| `P2b-05-mask-precision.txt` | 两套皮肤掩码 precision/recall 100% |
| `hit-air-test.json` / `hit-test.json` | 16 点行为压测明细 |
| `P2b-06-git-status.png` | 工作树状态：最后一次提交仍为 `738c974`，无新提交 |

## 六、红线

- 未 commit、未 push；最后一次提交仍是 `738c974 fix(p0-4)…`；
- 未触碰 Supabase / 云端数据库 / outbox / 网络请求；
- 只改本地 Electron 代码与本地素材/取证脚本。
