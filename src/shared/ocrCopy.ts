/**
 * OCR 产品口径与三入口共用文案。
 * 只放常量，不碰 DOM / IPC；保证截图、剪贴板、拖拽三条入口说的是同一套话。
 */
export const OCR_SCOPE_TITLE = '只截游戏窗口，后台静默识别'

export const OCR_SCOPE_NOTE =
  '默认只抓当前游戏窗口，不再抓整块桌面；没找到游戏窗口才退回剪贴板或全屏，并明确提示。'

export const OCR_DROP_TITLE = '松手识别这张图'

export const OCR_DROP_SUB = '只提取物品名，等级稍后核对'

export const OCR_SOURCE_SHARED_HINT = '截图 / 剪贴板 / 拖拽共用同一套 OCR'
