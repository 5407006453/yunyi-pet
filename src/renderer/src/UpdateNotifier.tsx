import { useEffect, useState } from 'react'
import type { UpdateStatus } from '../../shared/updates'

const MB = 1024 * 1024

function formatMB(value?: number): string {
  if (!value || value <= 0) return ''
  return `${(value / MB).toFixed(1)} MB`
}

export default function UpdateNotifier() {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    return window.petApi.onUpdateStatus((next) => {
      setStatus(next)
      if (
        next.phase === 'available' ||
        next.phase === 'downloading' ||
        next.phase === 'downloaded'
      ) {
        setDismissed(false)
      }
    })
  }, [])

  if (!status || dismissed) return null
  if (
    status.phase === 'checking' ||
    status.phase === 'not-available' ||
    status.phase === 'error'
  ) {
    return null
  }

  return (
    <div className="updateNotifier" role="status" aria-live="polite">
      {status.phase === 'available' && (
        <>
          <div className="updateNotifierTitle">发现新版本 v{status.version}</div>
          <div className="updateNotifierDesc">正在后台下载，完成后会提示重启。</div>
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
        </>
      )}

      {status.phase === 'downloaded' && (
        <>
          <div className="updateNotifierTitle">新版本 v{status.version} 已就绪</div>
          <div className="updateNotifierDesc">
            点击“确定重启”完成安装；也可以稍后在设置页手动安装。
          </div>
          <div className="updateNotifierActions">
            <button
              type="button"
              className="updateNotifierBtn updateNotifierBtnGhost"
              onClick={() => setDismissed(true)}
            >
              稍后
            </button>
            <button
              type="button"
              className="updateNotifierBtn updateNotifierBtnPrimary"
              onClick={() => void window.petApi.installUpdate()}
            >
              确定重启
            </button>
          </div>
        </>
      )}
    </div>
  )
}
