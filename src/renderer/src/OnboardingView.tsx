import { useEffect, useRef, useState } from 'react'
import type { WebAuthStatus } from '../../shared/webAuth'
import {
  ONBOARDING_LOCAL_STORAGE_KEY,
  type OnboardingHotkeyStatus
} from '../../shared/onboarding'
import './onboarding.css'

type StepIndex = 0 | 1 | 2

const DEFAULT_HOTKEY = 'Ctrl+Alt+M'

function comboFromKey(event: React.KeyboardEvent<HTMLInputElement>): string | null {
  const mods: string[] = []
  if (event.ctrlKey) mods.push('Ctrl')
  if (event.altKey) mods.push('Alt')
  if (event.shiftKey) mods.push('Shift')
  if (event.metaKey) mods.push('Meta')

  const key = event.key
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return null
  if (!/^[A-Za-z0-9]$|^F([1-9]|1[0-2])$/.test(key)) return null
  if (mods.length === 0) return null
  return [...mods, key.toUpperCase()].join('+')
}

export default function OnboardingView() {
  const [step, setStep] = useState<StepIndex>(0)
  const [auth, setAuth] = useState<WebAuthStatus | null>(null)
  const [hotkey, setHotkey] = useState<OnboardingHotkeyStatus>({
    accelerator: DEFAULT_HOTKEY,
    registered: false,
    reason: '尚未开始'
  })
  const [customHotkey, setCustomHotkey] = useState(DEFAULT_HOTKEY)
  const [testing, setTesting] = useState(false)
  const [recording, setRecording] = useState(false)
  const [hotkeyMsg, setHotkeyMsg] = useState('')
  const [hotkeyOk, setHotkeyOk] = useState(true)
  const [hotkeyPassed, setHotkeyPassed] = useState(false)
  const [showSuccess, setShowSuccess] = useState(false)
  const [loginSkipped, setLoginSkipped] = useState(false)
  const [openingWeb, setOpeningWeb] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [bootError, setBootError] = useState('')
  const unsubscribeHotkey = useRef<(() => void) | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [state, authStatus, hotkeyStatus] = await Promise.all([
          window.petApi.getOnboardingState(),
          window.petApi.getWebAuthStatus(),
          window.petApi.getHotkeyStatus()
        ])
        if (cancelled) return
        setAuth(authStatus)
        setHotkey(hotkeyStatus)
        setCustomHotkey(hotkeyStatus.accelerator || DEFAULT_HOTKEY)
        if (state.completed) {
          // 正常启动时主进程不会打开引导窗；这里只覆盖直接访问 #/onboarding 的开发场景。
          setHotkeyMsg('本机已完成首启引导，可关闭此窗口。')
        }
      } catch (err) {
        if (!cancelled) setBootError((err as Error)?.message ?? String(err))
      }
    })()

    unsubscribeHotkey.current = window.petApi.onOnboardingHotkeyResult((status) => {
      setTesting(false)
      setHotkey(status)
      if (status.pressed && status.registered) {
        setHotkeyOk(true)
        setHotkeyPassed(true)
        setHotkeyMsg('测试成功：热键已生效')
        setShowSuccess(true)
      } else {
        setHotkeyOk(false)
        setHotkeyPassed(false)
        setHotkeyMsg(status.reason || '热键注册失败，请更换组合键')
      }
    })

    return () => {
      cancelled = true
      unsubscribeHotkey.current?.()
      void window.petApi.cancelOnboardingHotkey().catch(() => undefined)
    }
  }, [])

  const startHotkeyTest = async (): Promise<void> => {
    setSaveError('')
    setShowSuccess(false)
    setHotkeyPassed(false)
    setHotkeyOk(true)
    setHotkeyMsg('正在注册临时热键…')
    setTesting(true)
    try {
      const result = await window.petApi.startOnboardingHotkey(customHotkey)
      setHotkey(result)
      if (!result.registered) {
        setTesting(false)
        setHotkeyOk(false)
        setHotkeyMsg(result.reason || '热键被占用，请更换组合键')
      } else {
        setHotkeyMsg(`请按下 ${customHotkey}`)
      }
    } catch (err) {
      setTesting(false)
      setHotkeyOk(false)
      setHotkeyMsg((err as Error)?.message ?? '热键测试启动失败')
    }
  }

  const cancelHotkeyTest = async (): Promise<void> => {
    setTesting(false)
    setRecording(false)
    setHotkeyOk(true)
    try {
      const status = await window.petApi.cancelOnboardingHotkey()
      setHotkey(status)
      setHotkeyMsg('已取消本次测试；可重新录制，或跳过热键测试。')
    } catch {
      setHotkeyMsg('取消测试失败，可直接重新开始或跳过热键测试')
    }
  }

  const onHotkeyFocus = async (): Promise<void> => {
    if (testing) await cancelHotkeyTest()
    setRecording(true)
    setHotkeyOk(true)
    setHotkeyMsg('按下你想用的组合键，例如 Ctrl+Alt+M')
  }

  const onHotkeyBlur = (): void => {
    // 失焦只退出“输入框录制态”；全局测试进行中不能误取消。
    if (recording && !testing) {
      setRecording(false)
      setHotkeyOk(true)
      setHotkeyMsg('已退出录制；可点击“开始测试”，或跳过热键测试。')
    }
  }

  const onHotkeyKeyDown = async (event: React.KeyboardEvent<HTMLInputElement>): Promise<void> => {
    if (!recording) return
    event.preventDefault()
    event.stopPropagation()

    if (event.key === 'Escape') {
      setRecording(false)
      setHotkeyMsg('已取消录制')
      return
    }

    const combo = comboFromKey(event)
    if (!combo) {
      setHotkeyOk(false)
      setHotkeyMsg('需要至少一个修饰键：Ctrl / Alt / Shift，再加一个字母或数字')
      return
    }

    setCustomHotkey(combo)
    const probe = await window.petApi.probeHotkey(combo)
    if (!probe.registered) {
      setHotkeyOk(false)
      setHotkeyMsg(probe.reason || '这个组合当前不可用')
      return
    }

    const applied = await window.petApi.setHotkey(combo)
    setHotkey(applied)
    setCustomHotkey(applied.accelerator)
    setHotkeyOk(applied.registered)
    setHotkeyMsg(applied.registered ? '已保存并立即生效，可点击“开始测试”' : applied.reason)
    setRecording(false)
  }

  const openWebLogin = async (): Promise<void> => {
    setOpeningWeb(true)
    setSaveError('')
    try {
      const result = await window.petApi.openOnboardingWeb()
      if (!result.ok) setSaveError(result.reason || '无法打开网页，请手动访问 myzxqy.net')
    } finally {
      setOpeningWeb(false)
    }
  }

  const completeOnboarding = async (skipHotkey = false): Promise<void> => {
    if (saving) return
    if (!skipHotkey && (!hotkey.registered || !hotkeyPassed)) return

    setSaving(true)
    setSaveError('')
    try {
      if (skipHotkey) {
        setHotkeyPassed(false)
        await window.petApi.cancelOnboardingHotkey().catch(() => undefined)
      }

      const result = await window.petApi.completeOnboarding({
        privacyAcceptedAt: new Date().toISOString(),
        loginSkipped,
        hotkey: skipHotkey
          ? {
              accelerator: customHotkey || DEFAULT_HOTKEY,
              testedAt: new Date().toISOString(),
              registered: false,
              skipped: true
            }
          : {
              accelerator: customHotkey,
              testedAt: new Date().toISOString(),
              registered: true,
              skipped: false
            }
      })
      localStorage.setItem(ONBOARDING_LOCAL_STORAGE_KEY, '1')
      if (!result.persisted) {
        // 主进程 SQLite 暂不可用时，渲染层兜底标记；任务 B 会统一弹库错误。
        setSaveError('本地数据库暂不可写，已使用本机临时标记；如反复出现请导出诊断日志。')
      }
      // 主进程收到 IPC 后会关闭引导窗；这里仅作为异常情况下的状态兜底。
      setSaving(false)
    } catch (err) {
      setSaving(false)
      setSaveError((err as Error)?.message ?? '引导保存失败，请重试')
    }
  }

  const steps = ['隐私与边界', '账号登录', '快捷键测试']

  return (
    <div className="ob-shell">
      <header className="ob-header">
        <div className="ob-brand">
          <span className="ob-logo">驿</span>
          <div>
            <h1>欢迎使用梦幻云驿阁</h1>
            <p>内测版 Beta · 3 步完成首次设置</p>
          </div>
        </div>
        <div className="ob-beta">Beta</div>
      </header>

      <nav className="ob-steps" aria-label="首启引导进度">
        {steps.map((label, index) => {
          const active = step === index
          const done = step > index
          return (
            <div key={label} className={`ob-step ${active ? 'active' : ''} ${done ? 'done' : ''}`}>
              <span className="ob-step-dot">{done ? '✓' : index + 1}</span>
              <span className="ob-step-label">{label}</span>
            </div>
          )
        })}
      </nav>

      <main className="ob-card">
        {bootError && <div className="ob-alert error">初始化失败：{bootError}</div>}

        {step === 0 && (
          <section className="ob-panel" data-step="privacy">
            <h2>隐私与边界</h2>
            <p className="ob-lead">开始前，请确认云驿灵宠的运行方式：</p>
            <ul className="ob-list">
              <li>
                <strong>只读游戏画面：</strong>
                仅在本机进行截图与 OCR 识别，截图本身不上传。
              </li>
              <li>
                <strong>不读游戏内存：</strong>
                不注入游戏进程、不修改游戏文件，也不提供封号风险操作。
              </li>
              <li>
                <strong>数据边界：</strong>
                云端只同步你主动确认的记账、库存和角色数据，不同步聊天原文。
              </li>
              <li>
                <strong>当前内测免费：</strong>
                不做收费到期拦截，所有已开放功能均可使用。
              </li>
            </ul>
            <div className="ob-actions">
              <button type="button" className="ob-btn primary" onClick={() => setStep(1)}>
                我已了解
              </button>
            </div>
          </section>
        )}

        {step === 1 && (
          <section className="ob-panel" data-step="login">
            <h2>账号登录（可选）</h2>
            <p className="ob-lead">
              注册或登录网页账号后可使用云同步；跳过也能正常使用本地记账、OCR 和热键。
            </p>

            <div className={`ob-auth ${auth?.loggedIn ? 'ok' : ''}`}>
              <div>
                <strong>{auth?.loggedIn ? '已检测到桌面登录态' : '当前未检测到桌面登录态'}</strong>
                <span>
                  {auth?.loggedIn
                    ? auth.username || auth.email || '已登录'
                    : '未登录时数据仅保存在本机 SQLite 中'}
                </span>
              </div>
              <span className="ob-badge">{auth?.loggedIn ? '已登录' : '本地模式'}</span>
            </div>

            <div className="ob-actions wrap">
              <button
                type="button"
                className="ob-btn primary"
                disabled={openingWeb}
                onClick={() => void openWebLogin()}
              >
                {openingWeb ? '正在打开网页…' : '打开网页注册 / 登录'}
              </button>
              {auth?.loggedIn ? (
                <button type="button" className="ob-btn" onClick={() => { setLoginSkipped(false); setStep(2) }}>
                  我已登录，下一步
                </button>
              ) : (
                <button type="button" className="ob-btn" onClick={() => { setLoginSkipped(true); setStep(2) }}>
                  跳过，仅本地记账
                </button>
              )}
              {!auth?.loggedIn && (
                <button
                  type="button"
                  className="ob-btn ghost"
                  onClick={() => { setLoginSkipped(false); setStep(2) }}
                >
                  我已在网页登录，继续
                </button>
              )}
            </div>
            <p className="ob-note">
              跳过登录不会影响本地功能；后续可在“设置 → 账号同步”中登录。
            </p>
          </section>
        )}

        {step === 2 && (
          <section className="ob-panel" data-step="hotkey">
            <h2>快捷键测试</h2>
            <p className="ob-lead">
              默认热键为 <code>Ctrl+Alt+M</code>。点击开始后按下组合键，看到“测试成功”即可完成引导。
            </p>

            <div className="ob-hotkey-row">
              <label htmlFor="ob-hotkey-input">热键</label>
              <input
                id="ob-hotkey-input"
                className={`ob-input ${recording ? 'recording' : ''} ${!hotkeyOk ? 'invalid' : ''}`}
                value={recording ? hotkeyMsg : customHotkey}
                readOnly
                onFocus={() => void onHotkeyFocus()}
                onBlur={onHotkeyBlur}
                onKeyDown={(event) => void onHotkeyKeyDown(event)}
              />
              <button type="button" className="ob-btn" onClick={() => void startHotkeyTest()} disabled={testing}>
                {testing ? '等待按键…' : '开始测试'}
              </button>
              <button
                type="button"
                className="ob-btn ghost"
                onClick={() => void cancelHotkeyTest()}
                disabled={!testing && !recording}
              >
                {testing ? '取消测试' : recording ? '取消录制' : '取消'}
              </button>
            </div>

            <div className={`ob-hotkey-msg ${hotkeyOk ? 'ok' : 'error'}`} role="status">
              {hotkeyMsg || '点击“开始测试”后按下组合键。'}
            </div>
            <p className="ob-note">
              如果提示被占用，请点击输入框直接录制新组合；新热键会立即保存并生效。暂时不想测试可点击“跳过热键测试”，之后仍可在设置中修改。
            </p>

            {saveError && <div className="ob-alert error">{saveError}</div>}

            <div className="ob-actions between hotkey-actions">
              <button type="button" className="ob-btn ghost" onClick={() => setStep(1)}>
                上一步
              </button>
              <div className="ob-actions wrap hotkey-action-group">
                <button
                  type="button"
                  className="ob-btn ghost"
                  disabled={saving}
                  onClick={() => void completeOnboarding(true)}
                >
                  跳过热键测试，先进入本地记账
                </button>
                <button
                  type="button"
                  className="ob-btn primary"
                  disabled={!hotkey.registered || !hotkeyPassed || saving}
                  onClick={() => void completeOnboarding(false)}
                >
                  {saving ? '正在完成…' : '完成引导'}
                </button>
              </div>
            </div>
          </section>
        )}
      </main>

      <footer className="ob-footer">
        云驿灵宠 Beta · 截图仅在本机 OCR 处理 · 不读内存、不注入游戏进程
      </footer>

      {showSuccess && (
        <div className="ob-modal-mask" role="presentation">
          <div className="ob-modal" role="dialog" aria-modal="true" aria-labelledby="ob-success-title">
            <div className="ob-modal-icon">✓</div>
            <h3 id="ob-success-title">测试成功</h3>
            <p>
              已检测到你按下 <strong>{customHotkey}</strong>，热键可以正常唤起速记框。
            </p>
            <button type="button" className="ob-btn primary" onClick={() => setShowSuccess(false)}>
              继续完成引导
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
