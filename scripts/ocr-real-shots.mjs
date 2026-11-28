#!/usr/bin/env node
/**
 * 用应用同款 Windows OCR helper 跑真实截图。
 *
 * 用法：
 *   node scripts/ocr-real-shots.mjs <img1> <img2> ...
 *
 * 输出两路：
 * - raw：原图直接 OCR
 * - prep：应用 OCR 前的灰度 + normalize + sharpen（不放大小图，避免夸大准确率）
 *
 * 临时预处理图只放 .cache/real-ocr，跑完即删；不修改用户原图。
 */

import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'

const helper =
  process.env.YUNYI_OCR_HELPER ||
  path.join(process.env.APPDATA || '', 'yunyi-pet', 'win-ocr-helper.ps1')
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
// 关键：WinRT StorageFile 对项目根下 .cache 这种点目录会拒绝访问；
// 应用真实 OCR 用的就是 app.getPath('temp')，这里保持一致。
const tempDir = path.join(os.tmpdir(), `yunyi-real-ocr-${process.pid}-${Date.now()}`)

const inputs = process.argv.slice(2).filter(Boolean)
if (inputs.length === 0) {
  console.error('用法: node scripts/ocr-real-shots.mjs <img1> <img2> ...')
  process.exit(2)
}
if (!fs.existsSync(helper)) {
  console.error(`找不到 Windows OCR helper: ${helper}`)
  process.exit(2)
}

fs.rmSync(tempDir, { recursive: true, force: true })
fs.mkdirSync(tempDir, { recursive: true })

class OcrClient {
  constructor() {
    this.proc = spawn(
      powershell,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
    )
    this.pending = []
    this.stderr = ''
    createInterface({ input: this.proc.stdout }).on('line', (line) => {
      if (!line || line === 'READY') return
      const [tag, b64, ms] = line.split('|')
      const waiter = this.pending.shift()
      if (!waiter) return
      if (tag === 'OK') {
        waiter.resolve({
          text: Buffer.from(b64, 'base64').toString('utf8'),
          ms: Number(ms ?? 0)
        })
      } else {
        waiter.reject(new Error(Buffer.from(b64 || '', 'base64').toString('utf8') || tag))
      }
    })
    this.proc.stderr.on('data', (d) => {
      this.stderr += String(d)
    })
    this.proc.on('exit', (code) => {
      for (const w of this.pending.splice(0)) w.reject(new Error(`helper exited ${code}: ${this.stderr}`))
    })
  }

  ocr(file) {
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject })
      this.proc.stdin.write(`OCR|${file}\n`)
    })
  }

  close() {
    try {
      this.proc.stdin.end()
    } catch {
      /* noop */
    }
    this.proc.kill()
  }
}

const client = new OcrClient()
await new Promise((r) => setTimeout(r, 700))

const results = []
try {
  for (let i = 0; i < inputs.length; i++) {
    const file = path.resolve(inputs[i])
    const item = { file, name: path.basename(file), raw: null, prep: null, prep2x: null, width: 0, height: 0 }
    if (!fs.existsSync(file)) {
      item.error = '文件不存在'
      results.push(item)
      continue
    }
    const meta = await sharp(file).metadata()
    item.width = meta.width ?? 0
    item.height = meta.height ?? 0
    try {
      item.raw = await client.ocr(file)
    } catch (err) {
      item.raw = { text: `ERR: ${err.message}`, ms: 0 }
    }
    try {
      const prepPath = path.join(tempDir, `${String(i + 1).padStart(2, '0')}-prep.png`)
      await sharp(file).grayscale().normalize().sharpen().png().toFile(prepPath)
      item.prep = await client.ocr(prepPath)
    } catch (err) {
      item.prep = { text: `ERR: ${err.message}`, ms: 0 }
    }
    try {
      const prepPath = path.join(tempDir, `${String(i + 1).padStart(2, '0')}-prep2x.png`)
      await sharp(file)
        .resize({ width: item.width * 2, height: item.height * 2, kernel: 'lanczos3' })
        .grayscale()
        .normalize()
        .sharpen()
        .png()
        .toFile(prepPath)
      item.prep2x = await client.ocr(prepPath)
    } catch (err) {
      item.prep2x = { text: `ERR: ${err.message}`, ms: 0 }
    }
    results.push(item)
  }
} finally {
  client.close()
  fs.rmSync(tempDir, { recursive: true, force: true })
}

console.log(JSON.stringify({ helper, results, finishedAt: new Date().toISOString() }, null, 2))
