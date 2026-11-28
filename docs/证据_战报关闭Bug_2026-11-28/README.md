# 战报分享后无法关闭 · 内测热修证据（2026-11-28）

> 版本：`0.3.0-beta`
> 本证据对应战报关闭热修包：`dist/YunyiPet-Setup-0.3.0-beta.exe`
> 大小：182,267,864 bytes（173.82 MiB）
> SHA256：`6D23DDF61B5CFAD5ABF0D57A66E69EE90B8626A2387305005520E872ED66819E`
> 状态：本地修复、构建与 CDP/Win32 回归通过；未 Commit / Push；安装包未签名。
> 后续：该战报热修包已被 2026-11-28 02:36 的首启引导点击死路热修包替代；最新包 SHA256 为 `C1529B7EA2F51E0AC6BDBC0E9170589876C3AF2462E04582630508E9447AE5FF`，见 `docs/证据_引导点击死路_2026-11-28/README.md`。

## 1. 内测现场

- `01-内测现场-战报被速记窗遮挡.png`：用户提供的内测截图。战报窗口显示“今日战报”，速记窗位于前方并显示“没有认出物品”，OCR 内容来自战报画面。

## 2. 根因复现

使用正式库副本复制到隔离 userData（`tmp/bug-report-repro-formal-20261128`），不直接写正式 `%APPDATA%\yunyi-pet` 库；正式库中 `ocr_clipboard_enabled=1`。

修复前在 01:07 域名热修包上执行：

1. CDP 打开 `#/report` 战报窗。
2. 调用 `window.petApi.exportReport()`，战报 PNG 写入 `图片\云驿灵宠\` 并写入系统剪贴板。
3. 等待剪贴板 OCR 轮询。
4. 速记窗自动变为可见，Win32 矩形为 `小驿速记 1668,583 560×414`。
5. 速记窗文本包含“没有认出物品”“剪贴板图片”和战报 OCR 原文。
6. 战报底部按钮坐标 `(1416,917)` 的 `WindowFromPoint` 命中速记窗句柄，证明底部操作区被遮挡。

根因：战报导出是应用主动写剪贴板，但没有标记为“应用自身图片”；剪贴板 OCR 把战报 PNG 当成玩家手动复制的游戏截图，自动唤起速记窗并抢占前台。

## 3. 修复点

- `src/main/clipboardOcr.ts`：新增 `selfClipboardFingerprints` 与 `markClipboardImageAsSelf(buffer)`；轮询命中自身指纹时跳过唤起和 OCR。
- `src/main/ipc.ts`：`report:export` 在 `clipboard.write()` 前标记战报 PNG。
- `src/renderer/src/ReportView.tsx`：战报窗支持 `Esc` 关闭。
- `src/main/reportWindow.ts`：战报窗复用/显示时置顶聚焦；关闭时按窗口代际清理引用，避免异步 `closed` 事件误清新窗口。

修复只屏蔽应用自己导出的战报图；玩家手动复制的外部游戏截图仍触发剪贴板 OCR。

## 4. 修复后回归

- `02-修复后导出战报无速记窗.png`：修复后导出战报，速记窗不再弹出，战报保持可操作。
- 导出 IPC 仍返回 `ok:true`，文件与剪贴板分享能力不变。
- 战报关闭路径：
  - 右上角 `×`：`reportExistsAfterClose=false`。
  - `Esc`：`reportExistsAfterClose=false`。
  - 底部“收工，明天见”：`reportExistsAfterClose=false`。
- 非回归：手动写入外部测试 PNG 后，速记窗仍正常弹出，外部剪贴板 OCR 通道可用。
- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm run test:unit`：全量通过（解析器 36/36、剪贴板带入 6/6、库存 14/14、itemKey 8/8、OCR 物品 16/16、Web mapper 27/27、outbox 12/12、发送开关 6/6、OCR 广播 5/5、日期 20/20、角色 36/36、账号 33/33、双服 E2E 7/7）。
- `npx electron-builder --win nsis`：退出码 0。
- 解包 `app.asar` 断言：主进程包含自身图片指纹标记与集合，渲染层包含 `Escape` 关闭处理。

## 5. 边界

- 本次验证使用隔离 userData 与 CDP/Win32 自动化，不替代干净 Windows 机器安装验收。
- 未执行 Git Commit/Push。
- 代码签名、自动更新、真实五开玩家反馈仍待后续。
