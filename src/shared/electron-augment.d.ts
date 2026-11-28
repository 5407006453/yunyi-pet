/**
 * Electron 类型增补。
 * `app.isQuitting` 不是官方字段，这里补一个可选标记，
 * 用于区分「关窗只隐藏」与「真退出」。
 */
declare namespace Electron {
  interface App {
    isQuitting?: boolean
  }
}
