import { useEffect, useState, type CSSProperties } from 'react'
import type { UpdateStatus } from '../../shared/updates'

const MB = 1024 * 1024

function formatMB(value?: number): string {
  if (!value || value <= 0) return ''
  return `${(value / MB).toFixed(1)} MB`
}

const cardStyle: CSSProperties = {
  position: 'fixed',
  right: 18,
  bottom: 18,
  width: 320,
  padding: '14px 16px',
  borderRadius: 14,
  background: 'rgba(15, 27, 32, 0.96)',
  border: '1px solid rgba(126, 211, 190, 0.35)',
  boxShadow: '0 12px 32px rgba(0,0,0,0.35)',
  color: '#e8f4f1',
  fontSize: 13,
  lineHeight: 1.5,
  zIndex: 99999,
  pointerEvents: 'auto'
}

const buttonStyle: CSSProperties = {
  border: 0,
  borderRadius: 8,
  padding: '7px 12px',
  marginRight: 8,
  cursor: 'pointer',
  fontSize: 12,
  fontWeight: 700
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
    <div style={cardStyle}>
      {status.phase === 'available' && (
        <>
          <div style={{ fontWeight: 800, marginBottom: 6 }}>
            发现新版本 v{status.version}
          </div>
          <div style={{ opacity: 0.82, marginBottom: 10 }}>
            正在后台下载，完成后会提示重启。
          </div>
          <button
            type="button"
            style={{ ...buttonStyle, background: 'transparent', color: '#9fb8b2' }}
            onClick={() => setDismissed(true)}
          >
            稍后提醒
          </button>
        </>
      )}

      {status.phase === 'downloading' && (
        <>
          <div style={{ fontWeight: 800, marginBottom: 8 }}>
            正在下载更新 {status.percent.toFixed(0)}%
          </div>
          <div
            style={{
              height: 8,
              borderRadius: 999,
              background: 'rgba(255,255,255,0.12)',
              overflow: 'hidden',
              marginBottom: 8
            }}
          >
            <div
              style={{
                width: `${Math.min(100, Math.max(0, status.percent))}%`,
                height: '100%',
                background: 'linear-gradient(90deg,#5fd0b4,#7cc7ff)'
              }}
            />
          </div>
          <div style={{ opacity: 0.72, fontSize: 12 }}>
            {formatMB(status.transferred)}
            {status.total ? ` / ${formatMB(status.total)}` : ''}
          </div>
        </>
      )}

      {status.phase === 'downloaded' && (
        <>
          <div style={{ fontWeight: 800, marginBottom: 6 }}>
            新版本 v{status.version} 已就绪
          </div>
          <div style={{ opacity: 0.82, marginBottom: 12 }}>
            点击“确定重启”完成安装；也可以稍后在设置页手动安装。
          </div>
          <button
            type="button"
            style={{ ...buttonStyle, background: '#5fd0b4', color: '#08201b' }}
            onClick={() => void window.petApi.installUpdate()}
          >
            确定重启
          </button>
          <button
            type="button"
            style={{ ...buttonStyle, background: 'transparent', color: '#9fb8b2' }}
            onClick={() => setDismissed(true)}
          >
            稍后
          </button>
        </>
      )}
    </div>
  )
}
