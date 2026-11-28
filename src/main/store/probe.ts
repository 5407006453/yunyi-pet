/**
 * `node:sqlite` 只做探测，不作为依赖。
 *
 * 方案第 63 行：WASM 设为默认，`node:sqlite` 是否可用仅作记录；
 * 实测结论要写进 docs\03_技术基线记录。禁止因探测成功就改默认实现，
 * 也禁止临时改用 better-sqlite3。
 *
 * 用非字面量 import 绕开打包期解析：Electron 内置 Node 版本是否带 node:sqlite
 * 只能在运行时判断。
 */
export async function probeNodeSqlite(): Promise<{ available: boolean; detail: string }> {
  const moduleName = 'node:sqlite'
  try {
    const mod = (await import(/* @vite-ignore */ moduleName)) as { DatabaseSync?: unknown }
    if (mod && typeof mod.DatabaseSync === 'function') {
      return { available: true, detail: 'DatabaseSync present' }
    }
    return { available: false, detail: 'module loaded but DatabaseSync missing' }
  } catch (err) {
    return { available: false, detail: (err as Error).message }
  }
}
