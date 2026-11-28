# scripts/diag —— 诊断 / 取证脚本

本目录只放**诊断、验收、取证**类脚本：CDP 探针、窗口/像素级录屏、闪烁分析、命中区压测、掩码精度校验、GIF/对比图合成等。
它们不参与产品运行，也不会被打进安装包（`package.json > build.files` 显式排除了 `scripts/**`）。

素材处理与测试数据脚本仍留在 `scripts/` 根目录：

| 文件 | 用途 |
| --- | --- |
| `parse-fixtures.mjs` | `npm run test:unit`，36 条解析 fixture |
| `append-dirty-fixtures.mjs` | 追加脏数据 fixture |
| `check-num-defense.mjs` / `num-defense-table.mjs` | 数字防御用例与表格生成 |
| `harden-pet-assets.mjs` / `make-otter-skin.mjs` / `compress-pet-assets.mjs` | 立绘/皮肤素材生成与压缩 |
| `bg-cut.mjs` / `make-bg.mjs` / `preview-sheet.mjs` / `preview-narrow.mjs` | 背景与预览图生成 |

## 前置条件

1. Node 20+（仓库已装依赖，直接 `node` 跑）。
2. 需要 CDP 的脚本：先起一个带调试端口的开发实例（仓库根目录）：

```powershell
npm run build
npx electron . --remote-debugging-port=9222 --disable-features=CalculateNativeWinOcclusion
```

3. CDP 端口默认 `9222`，可用环境变量覆盖：`$env:CDP_PORT = '9333'`。
4. PowerShell 脚本默认 `Set-Location` 到仓库根目录；**所有命令都在仓库根目录执行**（脚本内部引用已统一为 `scripts\diag\...`）。
5. 截图/录屏会写 `docs\证据_*` 或 `.cache\`，这些都是本地产物，不入包。

## 常用命令（仓库根目录）

```powershell
# 掩码精度：立绘 alpha 与 pet-mask*.png 逐像素一致率
node scripts\diag\mask-precision.mjs

# 命中区几何报告：贴边收起态的 alpha 包围盒、逐行宽度、气泡间隙
node scripts\diag\hit-region-report.mjs --win-y 678

# 左侧贴边闪烁取证（GDI 逐帧 + 5 次唤醒/关闭 GIF + 报告）
pwsh -NoProfile -File .\scripts\diag\edge-flash-proof.ps1

# 换肤命中区行为压测（点身上滑出 / 点空气不弹）
pwsh -NoProfile -File .\scripts\diag\hit-skin-test.ps1
pwsh -NoProfile -File .\scripts\diag\hit-air-test.ps1

# 整屏录屏（GDI，60fps）→ 帧序列
pwsh -NoProfile -File .\scripts\diag\rec-desktop.ps1 -OutDir .cache\rec -X 0 -Y 520 -W 900 -H 580 -Seconds 14 -Fps 60

# 闪烁分析：对录屏帧目录做逐帧亮度/白帧统计
node scripts\diag\flicker-check.mjs ".cache\rec" --report .cache\flicker.json

# 帧序列合成 GIF
node scripts\diag\make-gif.mjs ".cache\rec" ".cache\out.gif" 640 50 2

# 界面截图（CDP）
node scripts\diag\cdp-shot.mjs "#/settings" ".cache\settings.png"
node scripts\diag\compose-shot.mjs "!hash" ".cache\pet.png"
```

## 目录内脚本分类

| 类别 | 脚本 |
| --- | --- |
| CDP 执行/截图 | `cdp-eval.mjs`、`cdp-eval-url.mjs`、`cdp-quick.mjs`、`cdp-shot.mjs`、`cdp-burst.mjs`、`compose-shot.mjs` |
| 命中/掩码 | `mask-precision.mjs`、`mask-hitpoint.mjs`、`alpha-projection.mjs`、`hit-skin-test.ps1`、`hit-air-test.ps1`、`hit-region-report.mjs`、`hover-test.mjs` |
| 闪烁/录屏 | `rec-desktop.ps1`、`flicker-check.mjs`、`flash-burst.mjs`、`flash-analyze.mjs`、`flash-recheck.mjs`、`edge-flash-proof.ps1`、`edge-metric.mjs`、`record-p04.ps1` |
| 证据合成 | `evidence-p2.ps1`、`evidence-p04.ps1`、`evidence-flow.ps1`、`evidence-dirty.ps1`、`evidence-term.ps1`、`evidence-test.ps1`、`make-gif.mjs`、`make-gif-frames.mjs`、`compare-d4.mjs`、`compare-detail.mjs`、`sharpness-metric.mjs`、`git-status-report.ps1` |
| 交互探针 | `accept-drag.ps1`、`accept-hover.ps1`、`accept-right.ps1`、`snap-test.mjs`、`click-test.mjs`、`dblclick-test.mjs`、`trigger-dragend.mjs`、`focus-probe.ps1`、`focus-probe2.ps1`、`panel-open.mjs`、`e2e-quick.ps1`、`hotkey-occupier.ps1` |
| 窗口句柄/读取 | `shot-window.ps1`、`shot-hwnd.ps1`、`move-win.ps1`、`read-win.ps1` |
| 其他诊断 | `diag-*.mjs`、`d1-selftest.mjs`、`api-probe.mjs`、`notify-pachat.ps1` |

## 取证脚本的输出位置

- 历史证据：`docs\证据_P0-D2_D3_2026-11-24\`、`docs\证据_P2_贴边UI_2026-11-24\`、`docs\证据_P2b_2026-11-24\`
- 临时帧/中间图：`.cache\`
- 两者都已被打包配置排除，不会进安装包。

## 红线

诊断脚本只读窗口/像素与本地日志，不发网络请求、不写数据库；运行前确认桌宠子工程没有被其他进程/对话并发写入。
