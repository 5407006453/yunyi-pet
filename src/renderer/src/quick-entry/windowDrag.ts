import type { MouseEvent as ReactMouseEvent } from 'react'

const INTERACTIVE = 'input, textarea, select, button, [data-no-window-drag="true"]'

/**
 * 透明无边框窗的拖动兜底。
 * 优先走 CSS `-webkit-app-region: drag`（Electron 原生拖动）；
 * 某些 Windows/Electron 组合下原生区域不生效，这里再用屏幕坐标手动 setPosition。
 */
export function beginWindowDrag(e: ReactMouseEvent<HTMLElement>): void {
  if (e.button !== 0) return
  const target = e.target as HTMLElement | null
  if (target?.closest(INTERACTIVE)) return

  const startX = e.screenX
  const startY = e.screenY
  window.petApi.quickDragStart(startX, startY)

  const onMove = (ev: MouseEvent): void => {
    if (ev.screenX === startX && ev.screenY === startY) return
    window.petApi.quickDragMove(ev.screenX, ev.screenY)
  }
  const onEnd = (): void => {
    window.petApi.quickDragEnd()
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', onEnd)
    window.removeEventListener('blur', onEnd)
  }

  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', onEnd)
  window.addEventListener('blur', onEnd)
}
