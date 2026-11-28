# 证据：首启引导点击热键输入框后无法跳过/无法删除（2026-11-28）

## 1. 内测现象

用户在 `0.3.0-beta` 首启引导第 3 步“快捷键测试”中，用鼠标单击热键输入框后，输入框进入录制提示态：

- 输入框为 `readOnly`，显示“按下你想用的组合键，例如 Ctrl+Alt+M”，用户无法直接删除或编辑文本。
- “取消”按钮在未开始全局测试时为禁用态，无法退出录制。
- “完成引导”要求热键真实测试通过，未测试时保持禁用。
- 第 3 步没有“跳过热键测试”入口。
- 引导窗未完成前主进程禁止关闭，因此用户感知为“无法跳过安装引导，且无法再删除”。

原始现场：`00-内测现场-点击输入框后无法跳过.png`。

## 2. 修复前 CDP 基线

使用隔离 userData 启动修复前构建，CDP 走到第 3 步后执行真实焦点/点击复现，结果保存在 `baseline-state.json`：

| 状态 | 输入框值 | 录制样式 | 取消按钮 | 完成按钮 | 跳过入口 |
|---|---|---|---|---|---|
| 点击前 | `Ctrl+Alt+M` | 无 | 禁用 | 禁用 | 不存在 |
| 点击输入框后 | `按下你想用的组合键，例如 Ctrl+Alt+M` | `recording` | 禁用 | 禁用 | 不存在 |
| 输入框失焦后 | 仍为录制提示文案 | `recording` | 禁用 | 禁用 | 不存在 |
| 点击禁用的“取消” | 无变化 | `recording` | 禁用 | 禁用 | 不存在 |
| 点击禁用的“完成引导” | 未接受点击 | — | — | 禁用 | 不存在 |

修复前截图：`01-点击热键输入框后卡死.png`。

## 3. 根因

`OnboardingView.tsx` 中热键输入框同时承担“展示当前热键”和“录制新组合”两个职责：

1. `onFocus` 无条件进入 `recording=true`，并把输入框值切换为提示文案。
2. 输入框是 `readOnly`，录制态下不能用键盘删除提示文案。
3. 原实现没有 `onBlur` 退出录制态；鼠标点到其他位置后，`recording` 仍保持 `true`。
4. “取消”按钮只在全局测试 `testing=true` 时可用，普通输入框录制态无法取消。
5. 完成按钮同时要求 `hotkey.registered` 与 `hotkeyPassed`，但第 3 步没有显式跳过路径；引导窗关闭又被主进程拦截，形成死路。

这不是 SQLite、安装包或窗口关闭 IPC 故障，而是引导第 3 步的状态机缺少“退出录制”和“显式跳过”恢复路径。

## 4. 修复内容

### 4.1 渲染层

`src/renderer/src/OnboardingView.tsx`：

- 新增 `onHotkeyBlur()`：输入框失焦且当前不是全局热键测试时，退出输入框录制态并恢复当前热键显示。
- “取消”按钮在 `testing` 或 `recording` 任一状态下均可点击；录制态显示“取消录制”，全局测试态显示“取消测试”。
- `cancelHotkeyTest()` 同时清理录制态、调用主进程取消 IPC，并同步主进程返回的热键状态。
- 第 3 步新增“跳过热键测试，先进入本地记账”按钮。
- `completeOnboarding(skipHotkey = false)`：
  - 正常完成仍要求 `hotkey.registered && hotkeyPassed`，原真实按键成功路径不变。
  - 跳过路径先取消可能残留的一次性全局测试，再提交 `registered:false, skipped:true`。
  - 跳过不删除热键能力；引导完成后仍走既有主进程热键注册流程，默认或已保存组合被占用时可在设置页修改。

### 4.2 共享契约与主进程

- `src/shared/onboarding.ts`：`OnboardingHotkeyRecord` 新增可选 `skipped?: boolean`，用于区分“用户显式跳过”和“测试失败/未注册”。
- `src/main/ipc.ts`：`onboarding:complete` 解析并持久化 `skipped`；完成引导前调用 `cancelHotkeyTest()`，避免渲染层异常时遗留一次性全局热键测试。
- `src/main/onboarding.ts`：保存引导状态时写入 `hotkey.skipped`。

### 4.3 样式

`src/renderer/src/onboarding.css`：

- 第 3 步底部操作区支持换行，跳过按钮与主完成按钮在窄宽度下纵向铺满，避免按钮拥挤或不可达。

## 5. 修复后实机回归

测试均使用隔离 userData，不写正式 `%APPDATA%\yunyi-pet` 数据库；测试期间未关闭用户正在运行的桌宠实例。

### 5.1 录制态恢复与跳过

隔离实例 CDP 回归结果：

- 鼠标点击输入框后进入 `recording`，按钮显示“取消录制”且可点击。
- 点击“取消录制”后退出录制态，输入框恢复 `Ctrl+Alt+M`，取消按钮恢复禁用。
- 输入框失焦后同样退出录制态并恢复热键显示。
- 第 3 步存在“跳过热键测试，先进入本地记账”入口，且未实测通过时主“完成引导”按钮仍保持禁用。
- 点击跳过後引导窗关闭。

截图：

- `02-修复后可取消录制.png`
- `03-跳过热键测试入口.png`
- `skip-regression-state.json`

隔离数据库 `pet-db.sqlite` 中落盘值：

```json
{
  "completed": true,
  "version": 1,
  "isBetaTester": true,
  "loginSkipped": true,
  "hotkey": {
    "accelerator": "Ctrl+Alt+M",
    "registered": false,
    "skipped": true
  }
}
```

### 5.2 全局测试取消分支

在系统全局热键 `Ctrl+Alt+M` 被其他运行实例占用时，回归脚本自动选择空闲组合 `Ctrl+Alt+T`：

- 录制并保存 `Ctrl+Alt+T` 成功。
- 点击“开始测试”后按钮变为“取消测试”，取消按钮可点击。
- 点击“取消测试”后全局测试注销，输入框恢复已保存组合，取消按钮恢复禁用。

### 5.3 正常真实热键成功路径

另起隔离实例，使用空闲组合 `Ctrl+Alt+T` 完成原成功路径：

1. 录制组合键。
2. 点击“开始测试”。
3. 通过 `WScript.Shell.SendKeys('^%t')` 发送真实系统组合键。
4. 出现“测试成功”弹窗。
5. 点击“继续完成引导”。
6. “完成引导”按钮变为可用。
7. 点击完成后引导窗关闭。

截图：`04-热键成功路径回归.png`；状态：`success-regression-state.json`。

隔离数据库落盘值：

```json
{
  "completed": true,
  "version": 1,
  "isBetaTester": true,
  "loginSkipped": true,
  "hotkey": {
    "accelerator": "Ctrl+Alt+T",
    "registered": true,
    "skipped": false
  }
}
```

## 6. 构建与自动化验证

- `npm run typecheck`：通过，0 报错。
- `npm run build`：通过。
- `npm run test:unit`：全量通过；解析器 36/36、剪贴板带入 6/6、库存守门员 14/14、itemKey 8/8、OCR 物品 16/16、Web mapper 27/27、outbox 12/12、发送开关 6/6、OCR 广播 5/5、日期 20/20、角色 36/36、账号 33/33、双服 E2E 7/7。
- `npx electron-builder --win nsis`：退出码 0。
- 解包 `dist/win-unpacked/resources/app.asar` 断言通过：渲染层包含跳过入口、`onBlur` 与“取消录制”文案；主进程包含 `onboarding:complete`、`skipped` 与热键测试清理逻辑。

当前安装包：

```text
文件：dist/YunyiPet-Setup-0.3.0-beta.exe
大小：182,268,620 bytes（173.82 MiB）
SHA256：C1529B7EA2F51E0AC6BDBC0E9170589876C3AF2462E04582630508E9447AE5FF
```

## 7. 边界

- 本次未执行 Git Commit/Push。
- 安装包未代码签名，干净机器首次安装仍可能出现 SmartScreen“未知发布者”提示。
- 已用隔离 userData 和 CDP/真实按键完成回归，但尚未在干净 Windows 机器执行 NSIS 覆盖安装、首启、跳过、热键测试和卸载全流程。
- 跳过热键测试只表示引导中不强制实测；若默认热键被其他程序占用，用户仍可在设置页重新录制，主进程启动时的热键注册失败可见提示逻辑未改变。
