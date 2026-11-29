import { useEffect, useRef, useState } from 'react'
import { shouldShowUpdateCard, type UpdateStatus } from '../../shared/updates'
import {
  hasClip,
  playUpdateVoice,
  UPDATE_VOICE_CLIPS
} from './voice'

const MB = 1024 * 1024
const IS_SETTINGS_WINDOW = window.location.hash.includes('settings')

function formatMB(value?: number): string {
  if (!value || value <= 0) return ''
  return `${(value / MB).toFixed(1)} MB`
}

export default function UpdateNotifier() {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [installError, setInstallError] = useState<string | null>(null)

  const [voiceEnabled, setVoiceEnabled] = useState(true)
  const [voiceVolume, setVoiceVolume] = useState(0.9)
  const [voiceSettingsReady, setVoiceSettingsReady] = useState(false)

  const installRequestedRef = useRef(false)
  const installWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const spokenKeyRef = useRef<string | null>(null)
  const liveStatusReceivedRef = useRef(false)

  const clearInstallWatchdog = (): void => {
    if (installWatchdogRef.current) {
      clearTimeout(installWatchdogRef.current)
      installWatchdogRef.current = null
    }
  }

  useEffect(() => {
    return clearInstallWatchdog
  }, [])

  // 语音设置只在挂载时读取一次，并跟随设置窗变更；更新播报不重复触发。
  useEffect(() => {
    let active = true

    void (async () => {
      try {
        const [enabledValue, volumeValue] = await Promise.all([
          window.petApi.getSetting('voice_enabled'),
          window.petApi.getSetting('voice_volume')
        ])
        if (!active) return

        setVoiceEnabled(enabledValue === null ? true : enabledValue === '1')
        const volume = Number(volumeValue)
        if (volumeValue !== null && Number.isFinite(volume) && volume > 0) {
          setVoiceVolume(Math.min(1, volume))
        }
      } finally {
        if (active) setVoiceSettingsReady(true)
      }
    })()

    window.petApi.onSettingsChanged?.(() => {
      void (async () => {
        const [enabledValue, volumeValue] = await Promise.all([
          window.petApi.getSetting('voice_enabled'),
          window.petApi.getSetting('voice_volume')
        ])
        setVoiceEnabled(enabledValue === null ? true : enabledValue === '1')
        const volume = Number(volumeValue)
        if (volumeValue !== null && Number.isFinite(volume) && volume > 0) {
          setVoiceVolume(Math.min(1, volume))
        }
      })()
    })

    return () => {
      active = false
    }
  }, [])

  // 渲染层晚于主进程事件挂载时，先回填最近状态，避免更新卡片丢失。
  useEffect(() => {
    let active = true
    void window.petApi
      .getUpdateStatus()
      .then((cached) => {
        if (!active || !cached || liveStatusReceivedRef.current) return
        setStatus(cached)
        if (cached.phase === 'available' || cached.phase === 'downloaded') {
          // 回填的是挂载前已经播报过的状态，不允许在设置窗/主窗重新挂载时重复播音。
          spokenKeyRef.current = `${cached.phase}:${cached.version}`
        }
      })
      .catch(() => {
        // 旧 preload 或 IPC 异常时仍可依赖实时事件。
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    return window.petApi.onUpdateStatus((next) => {
      liveStatusReceivedRef.current = true
      setStatus(next)
      if (
        next.phase === 'available' ||
        next.phase === 'downloading' ||
        next.phase === 'downloaded'
      ) {
        setDismissed(false)
      }

      if (next.phase === 'downloaded') {
        installRequestedRef.current = false
        clearInstallWatchdog()
        setInstalling(false)
        setInstallError(null)
      }

      if (next.phase === 'error' && installRequestedRef.current) {
        installRequestedRef.current = false
        clearInstallWatchdog()
        setInstalling(false)
        setInstallError(next.message)
      }
    })
  }, [])

  // 只在「发现新版本」和「下载完成等待升级」两个时机播报；同一版本/阶段只播一次。
  useEffect(() => {
    if (!status || !voiceSettingsReady || IS_SETTINGS_WINDOW) return
    if (status.phase !== 'available' && status.phase !== 'downloaded') return

    const spokenKey = `${status.phase}:${status.version}`
    if (spokenKeyRef.current === spokenKey) return
    spokenKeyRef.current = spokenKey

    const kind = status.phase === 'available' ? 'available' : 'ready'
    playUpdateVoice(kind, voiceEnabled, voiceVolume)
  }, [status, voiceSettingsReady, voiceEnabled, voiceVolume])

  // 设置窗里浮动卡片会占用右下角；只有卡片真实挂载时才给页脚预留空间，避免空状态留下底部空白。
  useEffect(() => {
    if (!IS_SETTINGS_WINDOW) return
    const hasCard = shouldShowUpdateCard(status, dismissed)
    document.body.classList.toggle('has-update-notifier', hasCard)
    return () => document.body.classList.remove('has-update-notifier')
  }, [status, dismissed])

  const handleInstall = async () => {
    if (installRequestedRef.current) return

    installRequestedRef.current = true
    setInstallError(null)
    setInstalling(true)
    clearInstallWatchdog()

    // quitAndInstall 不会返回“是否成功”，若安装器没有接管，界面会一直停在遮罩上。
    // 正常安装会在几秒内退出进程；15 秒仍未退出就恢复按钮并给出可操作的错误。
    installWatchdogRef.current = setTimeout(() => {
      installWatchdogRef.current = null
      if (!installRequestedRef.current) return
      installRequestedRef.current = false
      setInstalling(false)
      setInstallError('安装器没有在 15 秒内接管，请重新点击升级；若仍无反应，请关闭程序后手动运行安装包。')
    }, 15_000)

    try {
      const result = await window.petApi.installUpdate()
      if (!result.ok) {
        installRequestedRef.current = false
        clearInstallWatchdog()
        setInstalling(false)
        setInstallError(result.reason ?? '安装启动失败，请稍后重试')
      }
    } catch (error) {
      installRequestedRef.current = false
      clearInstallWatchdog()
      setInstalling(false)
      setInstallError(error instanceof Error ? error.message : String(error))
    }
  }

  const showCard = shouldShowUpdateCard(status, dismissed)
  const availableVoiceReady = hasClip(UPDATE_VOICE_CLIPS.available)
  const readyVoiceReady = hasClip(UPDATE_VOICE_CLIPS.ready)

  return (
    <>
      {showCard && status && (
        <div
          className={`updateNotifier${IS_SETTINGS_WINDOW ? ' updateNotifierSettings' : ''}`}
          role="status"
          aria-live="polite"
        >
          {status.phase === 'available' && (
            <>
              <div className="updateNotifierTitle">发现新版本 v{status.version}</div>
              <div className="updateNotifierDesc">
                小驿正在后台努力下载，完成后会在这里提醒你。
              </div>
              {!availableVoiceReady && (
                <div className="updateNotifierVoice">
                  🔊 小驿：发现新版本啦，我正在努力下载哦~（语音文件待配置）
                </div>
              )}
              <div className="updateNotifierActions">
                <button
                  type="button"
                  className="updateNotifierBtn updateNotifierBtnGhost"
                  onClick={() => setDismissed(true)}
                >
                  稍后提醒
                </button>
              </div>
            </>
          )}

          {status.phase === 'downloading' && (
            <>
              <div className="updateNotifierTitle">
                正在下载更新 {status.percent.toFixed(0)}%
              </div>
              <div
                className="updateNotifierTrack"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(status.percent)}
              >
                <div
                  className="updateNotifierFill"
                  style={{ width: `${Math.min(100, Math.max(0, status.percent))}%` }}
                />
              </div>
              <div className="updateNotifierMeta">
                {formatMB(status.transferred)}
                {status.total ? ` / ${formatMB(status.total)}` : ''}
              </div>
              {!availableVoiceReady && (
                <div className="updateNotifierVoice">
                  🔊 小驿：发现新版本啦，我正在努力下载哦~（语音文件待配置）
                </div>
              )}
            </>
          )}

          {status.phase === 'downloaded' && (
            <>
              <div className="updateNotifierTitle">新版本 v{status.version} 下载完成</div>
              <div className="updateNotifierDesc">
                新版本下载完成，点击立刻升级；小驿会静默安装并自动重启。
              </div>
              {!readyVoiceReady && (
                <div className="updateNotifierVoice">
                  🔊 小驿：新版本准备好啦！快去更新吧，让我们一起成长吧！（语音文件待配置）
                </div>
              )}
              {installError && (
                <div className="updateNotifierError" role="alert">
                  {installError}
                </div>
              )}
              <div className="updateNotifierActions">
                <button
                  type="button"
                  className="updateNotifierBtn updateNotifierBtnGhost"
                  disabled={installing}
                  onClick={() => setDismissed(true)}
                >
                  稍后
                </button>
                <button
                  type="button"
                  className="updateNotifierBtn updateNotifierBtnPrimary"
                  disabled={installing}
                  onClick={() => void handleInstall()}
                >
                  {installing ? '正在重启...' : '立即重启升级'}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {installError && (!status || status.phase !== 'downloaded') && (
        <div
          className={`updateNotifier${IS_SETTINGS_WINDOW ? ' updateNotifierSettings' : ''}`}
          role="alert"
        >
          <div className="updateNotifierTitle">升级启动失败</div>
          <div className="updateNotifierDesc">{installError}</div>
          <div className="updateNotifierActions">
            <button
              type="button"
              className="updateNotifierBtn updateNotifierBtnGhost"
              onClick={() => setInstallError(null)}
            >
              知道了
            </button>
          </div>
        </div>
      )}

      {installing && (
        <div
          className="updateInstallOverlay"
          role="dialog"
          aria-modal="true"
          aria-busy="true"
          aria-label="正在重启升级，请稍候"
        >
          <div className="updateInstallPanel">
            <div className="updateInstallSpinner" aria-hidden="true" />
            <div className="updateInstallTitle">正在重启升级，请稍候...</div>
            <div className="updateInstallDesc">
              正在静默安装新版本，完成后会自动启动，请勿关闭程序。
            </div>
          </div>
        </div>
      )}
    </>
  )
}
