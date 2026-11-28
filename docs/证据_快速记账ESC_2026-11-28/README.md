# 证据：快速记账 ESC 无反应修复

- 日期：2026-11-28
- 端：Windows 桌宠「云驿灵宠」
- 源码版本：`0.3.0-beta` 源码线
- 安装包状态：**源码已修复并验证；尚未重建 NSIS 安装包**。当前 `dist/YunyiPet-Setup-0.3.0-beta.exe` 的 SHA256 仍为 `C1529B7EA2F51E0AC6BDBC0E9170589876C3AF2462E04582630508E9447AE5FF`，不包含本次 ESC 修复。

## 1. 根因

1. ESC 原先只绑定在速记输入框的 `onKeyDown` 上。
2. 焦点位于确认卡、取消按钮、OCR 面板或其他非输入区域时，不会触发关闭逻辑。
3. 确认/批量阶段界面提示“Esc 收起（卡片留着）”，但渲染层没有调用已有的 `window.petApi.quickHideSoft()`，软收起链路未接通。

## 2. 修复内容

- `src/renderer/src/quick-entry/QuickEntryView.tsx`
  - 新增全局 `window.addEventListener('keydown', ...)`。
  - 输入态/完成态：ESC 执行硬关闭并清理草稿。
  - 确认态/批量态：ESC 调用 `quickHideSoft()`，隐藏窗口但保留待确认卡。
  - 忽略 `event.isComposing` 的输入法组合事件，避免中文输入过程中误关闭。
- `src/renderer/src/quick-entry/ConfirmCard.tsx`
  - 新增角色输入框内 ESC 时 `preventDefault()` + `stopPropagation()`，只关闭角色输入态，不连带关闭整个速记窗。
- `DateField.tsx` 原有 ESC 冒泡隔离保持不变：日期弹层优先消费 ESC。

## 3. 验证命令与结果

在 `G:\梦幻商人计算器\梦幻云驿阁桌宠` 下执行：

```powershell
npm run typecheck
npm run build
npm run test:unit
node .\tmp\cdp-quick-esc-regression.cjs
```

结果：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm run test:unit`：全部通过。
- 隔离 userData + 独立 CDP 端口真实 Electron 回归通过：
  - 输入态 ESC：窗口隐藏，确认卡不保留。
  - 确认卡按钮焦点 ESC：窗口隐藏，确认卡保留。
  - 软收起后通过待确认气泡重新打开：窗口可见且确认卡仍在。
  - 新增角色输入框 ESC：只关闭角色输入态，不隐藏速记窗。
  - 主进程日志分别记录 `soft=false` 与 `soft=true`。

## 4. 截图与脚本

- `00-input-before-esc.png`：输入态回归前。
- `01-confirm-focus-cancel-before-esc.png`：确认卡焦点位于“取消”按钮、按 ESC 前。
- `02-soft-card-reopened.png`：软收起后通过待确认气泡重新打开。
- `cdp-quick-esc-regression.cjs`：隔离实例 CDP 回归脚本。

## 5. 后续出包注意

重建安装包后必须：

1. 重新计算 `YunyiPet-Setup-0.3.0-beta.exe` 的 SHA256。
2. 在干净机器或独立 userData 中复验 ESC 四种路径。
3. 更新 `docs/10_更新日志_0.3.0-beta_首启引导_诊断容错_五开压测_2026-11-28.md`、根 `CHANGELOG.md`、项目总览更新日志和本证据 README。
4. 代码与文档未由助手 Commit/Push。
