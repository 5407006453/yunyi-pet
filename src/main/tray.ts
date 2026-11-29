import fs from 'node:fs'
import path from 'node:path'
import { app, Menu, Tray, nativeImage } from 'electron'

let tray: Tray | null = null

/**
 * 托盘图标来源（2026-11-30 改）：
 * 1. `build/icon.ico` —— 发版唯一图标源，安装包、应用 exe、托盘共用同一个多尺寸 ico。
 * 2. `resources/tray.ico` —— 历史路径，保留兜底；当前文件与 build/icon.ico 内容一致。
 * 3. `resources/icon.png` —— 旧 PNG 兜底。
 * 换图标时替换 `build/icon.ico`，并同步 `resources/tray.ico`，再打包。
 */
function resolveTrayIcon(): Electron.NativeImage {
  const roots = [app.getAppPath(), process.resourcesPath ?? ''].filter(Boolean)
  const candidates: string[] = []
  for (const root of roots) candidates.push(path.join(root, 'build', 'icon.ico'))
  for (const root of roots) candidates.push(path.join(root, 'resources', 'tray.ico'))
  for (const root of roots) candidates.push(path.join(root, 'tray.ico'))
  for (const root of roots) candidates.push(path.join(root, 'resources', 'icon.png'))
  for (const root of roots) candidates.push(path.join(root, 'icon.png'))

  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const img = nativeImage.createFromPath(p)
        if (!img.isEmpty()) return img
      }
    } catch {
      // 继续下一个候选
    }
  }
  // 图标缺失也必须能出托盘，退回一个纯色空图，不抛异常
  return nativeImage.createEmpty()
}

export function createTray(handlers: {
  onShow: () => void
  onOpen: () => void
  onReport: () => void
  onCheckUpdate: () => void
  onQuit: () => void
}): Tray {
  const icon = resolveTrayIcon()
  tray = new Tray(icon)
  tray.setToolTip('云驿灵宠 · 小驿')

  const menu = Menu.buildFromTemplate([
    { label: '显示小驿', click: () => handlers.onShow() },
    { label: '今日战报', click: () => handlers.onReport() },
    { label: '打开设置', click: () => handlers.onOpen() },
    { label: '检查更新', click: () => handlers.onCheckUpdate() },
    { type: 'separator' },
    { label: '退出', click: () => handlers.onQuit() }
  ])
  tray.setContextMenu(menu)

  // 左键点击托盘直接唤回桌宠；设置走右键菜单，避免隐藏后找不到小驿
  tray.on('click', () => handlers.onShow())

  return tray
}

export function destroyTray(): void {
  if (tray) {
    tray.destroy()
    tray = null
  }
}

/** 托盘气泡：热键被占用、提醒到点这类"必须被看见"的消息走这里 */
export function showTrayBalloon(title: string, content: string): void {
  if (!tray || tray.isDestroyed()) return
  try {
    tray.displayBalloon({ title, content, noSound: true, respectQuietTime: false })
  } catch {
    // 某些 Windows 版本禁用了气泡，失败就算了，日志里还有记录
  }
}
