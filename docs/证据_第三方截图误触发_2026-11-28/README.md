# 证据：第三方截图误触发 + OCR 面板无法关闭（D-021）

> 日期：2026-11-28（Asia/Shanghai）
> 影响版本：`0.3.1-beta`（已发布基线）
> 当前源码状态：修复已落地并通过隔离 CDP 回归；`0.3.2-beta` 代码已就绪，打包与发布以实际 Release 为准。
> 下一版：`0.3.2-beta`，与更新日志弹窗一起发布。

---

## 1. 用户反馈

内测玩家在 `0.3.1-beta` 中反馈：

> 在第三方任意截图的情况下，灵宠都会识别到它的截图，并且关不掉对话框。

用户附件显示：速记窗 OCR 面板把无关聊天/文档截图识别进输入区域，面板底部只有“重拍”等操作，缺少明确的“关闭识别结果”入口。

原始附件已复制/引用为本次问题现场，证据截图目录：

- `01-ocr-panel-close-button.png`：修复后 OCR 结果面板，右上角有常驻 `×`，底部有“关闭结果”。
- `02-manual-paste-panel.png`：显式粘贴图片后进入 OCR 面板的回归截图。

---

## 2. 修复前日志证据

本机运行日志：

`C:\Users\GIGABYTE\AppData\Roaming\yunyi-pet\logs\yunyi-pet-2026-11-28.log`

关键时间线（UTC，北京时间 +8）：

```text
2026-11-28T14:05:17.190Z [clipboard-ocr] monitor on interval=700ms
2026-11-28T14:05:55.371Z [clipboard-ocr] trigger 534x424 → 来源面板
2026-11-28T14:05:55.517Z [quick] staged image clipboard 534x424 → quick source panel
```

随后只有 OCR resize 和桌宠动画日志，没有对应的：

```text
[quick] hide begin/end
```

这与“窗口卡在 OCR 结果态、用户无法关闭”的反馈一致。

---

## 3. 根因

1. **后台剪贴板监听器过度主动**：旧实现每 700ms 轮询系统剪贴板，任意第三方截图（微信、Snipaste、聊天窗口、文档截图等）都会自动唤起速记窗，无法区分游戏截图与无关截图。
2. **OCR 面板缺少显式鼠标关闭入口**：扫描态/结果态没有完整的“取消识别/关闭结果”按钮；速记窗本身也缺少常驻鼠标 `×`，ESC 只在速记窗渲染进程获得焦点时稳定生效。
3. **异步 OCR 结果缺少代际失效**：关闭面板或取消识别时，如果旧 OCR 任务仍在执行，迟到结果可能继续更新 React 状态，使面板重新出现或无法干净退出。

---

## 4. 站长决策与修复边界

站长已明确选择：**彻底关闭后台剪贴板自动唤起**。

修复后的行为合同：

- 后台不再定时监听剪贴板；第三方截图不会自动弹出速记窗。
- 保留显式手动入口：
  - 速记框“截图”按钮；
  - 图片拖拽到速记窗/灵宠；
  - 速记输入框内显式 `Ctrl+V` 粘贴图片。
- 普通文本粘贴保持浏览器/Electron 默认行为，不被图片拦截逻辑影响。
- OCR 扫描态显示“取消识别”；结果态和多候选态显示“关闭结果”。
- 输入栏和确认/批量紧凑栏均提供鼠标 `×`。
- ESC 分层：
  1. OCR 面板打开时，第一次 ESC 只关闭 OCR 面板；
  2. OCR 面板关闭后，第二次 ESC 才关闭速记窗；
  3. 确认/批量态仍按既有设计软收起并保留待确认卡片。
- 关闭/取消 OCR 面板时递增 `ocrRunId`，旧任务的迟到结果不得重新打开面板或覆盖新状态。
- 战报导出图片仍保留应用自身图片指纹标记，避免手动剪贴板兜底路径把战报图误当外部截图。

---

## 5. 主要代码变更

| 文件 | 变更 |
|---|---|
| `src/main/clipboardOcr.ts` | 删除后台定时器、`initClipboardOcrMonitor`、`shutdownClipboardOcrMonitor`、`setClipboardOcrEnabled`、`suppressClipboardOcr`、`resetClipboardOcrFingerprint`；保留显式手动剪贴板图片读取与战报自身图片指纹去重。 |
| `src/main/index.ts` | 移除剪贴板监听初始化和退出清理。 |
| `src/main/ocr.ts` | 移除监听静默调用；手动截图兜底继续使用 `readClipboardOcrImage()` 返回的 buffer。 |
| `src/main/ipc.ts` | 移除 `ocr_clipboard_enabled` 设置的常驻副作用、`setClipboardOcrEnabled` 和 `suppressClipboardOcr` 引用；保留战报导出图片指纹标记。 |
| `src/renderer/src/SettingsView.tsx` | 删除“自动识别剪贴板中的截图”开关，改为说明“后台不再自动监听；需要识别时点击截图、拖入或粘贴”。 |
| `src/renderer/src/quick-entry/QuickEntryView.tsx` | 增加 OCR 面板关闭/取消、ESC 分层、输入栏/紧凑栏 `×`、图片粘贴处理、`ocrRunId` 失效和焦点恢复。 |
| `src/renderer/src/quick-entry/imageDrop.ts` | `stageDroppedImage` 增加 `origin: 'drag' | 'clipboard'`，拖拽与显式粘贴共用暂存 IPC。 |
| `src/renderer/src/style.css` | 新增 `.qe-close`、`.ocrPanelActions`，调整紧凑栏布局，保证 `×` 位于右侧且可点击。 |

---

## 6. 自动化与运行时验证

### 6.1 静态验收

已执行：

```powershell
npm run test:unit
npm run typecheck
npm run build
```

结果：均退出码 `0`。单测覆盖解析器、库存守门员、item_key、OCR 草稿、Web 映射、Outbox、发送开关、OCR 播报、时间归一化、角色分组、账号映射和双服库存端到端。

### 6.2 隔离 userData CDP 回归

脚本：

```text
docs/证据_第三方截图误触发_2026-11-28/cdp-clipboard-close-regression.cjs
```

执行命令：

```powershell
node "G:\梦幻商人计算器\梦幻云驿阁桌宠\docs\证据_第三方截图误触发_2026-11-28\cdp-clipboard-close-regression.cjs"
```

脚本使用独立 `YUNYI_USER_DATA` 与 CDP 端口 `9232`，不写正式 `%APPDATA%\yunyi-pet` 库；结束后自动 taskkill 子进程。

实际通过断言：

```text
PASS: 后台剪贴板监听器不再启动
PASS: 显式剪贴板图片可打开 OCR 面板
PASS: OCR 面板有显式关闭/取消按钮
PASS: 点击关闭结果后 OCR 面板消失
PASS: 关闭 OCR 面板后速记输入窗仍保留
PASS: OCR 面板打开时第一次 ESC 只关闭面板
PASS: OCR 面板关闭后第二次 ESC 关闭速记窗
PASS: 输入栏 × 按钮可关闭速记窗
PASS: 显式粘贴图片可打开 OCR 面板
PASS: 主进程记录输入态硬关闭
CLIPBOARD_CLOSE_REGRESSION_PASSED
```

完整 Electron stdout/stderr 已保存：

```text
electron-stdout.log
```

### 6.3 截图证据

- `01-ocr-panel-close-button.png`：OCR 结果面板可见“关闭结果”和右上角 `×`。
- `02-manual-paste-panel.png`：显式粘贴图片后 OCR 面板正常打开。

---

## 7. 仍需人工/真机补验

CDP 已覆盖代码路径和窗口状态，但以下事项不能仅凭自动化替代：

1. 真实 Windows 剪贴板中复制微信/Snipaste/聊天截图后，确认**不再自动弹窗**。
2. 速记框内真实 `Ctrl+V` 粘贴游戏截图，确认 OCR 与物品识别流程正常。
3. 从资源管理器/微信拖拽图片到速记窗或灵宠本体，确认拖拽入口不回归。
4. OCR 扫描进行中点击“取消识别”，确认面板立即关闭且迟到结果不会复活面板。
5. 确认/批量卡片状态下按 ESC 仍为软收起并保留待确认卡片。
6. 下一版打包后，从 `0.3.1-beta` 执行真实自动更新到 `0.3.2-beta`，验证下载、进度、完成对话框和 `quitAndInstall()`。
7. 干净机器覆盖安装/卸载残留检查仍按 R-003 执行。

---

## 8. 发布边界

- 当前 `package.json` 仍为 `0.3.1-beta`，**未擅自升版本、未打包、未 Commit/Push**。
- 站长确认进入下一版后，再按 `docs/12_下次发版SOP_傻瓜式_2026-11-28.md` 升 `0.3.2-beta`、执行 `npm run pack:win`、上传 exe/blockmap/latest.yml 到新的 GitHub Pre-release。
- `0.3.1-beta` 已安装用户不会因本地源码修改自动获得修复；必须发布 `0.3.2-beta` 并完成一次真实增量更新，或由用户手动安装新包。
