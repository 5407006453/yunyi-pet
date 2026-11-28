import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatReleaseNotesForDisplay, type ReleaseNotesPayload } from '../../shared/releaseNotes'

type LoadState = 'loading' | 'ready' | 'error'

export default function ReleaseNotesView() {
  const [payload, setPayload] = useState<ReleaseNotesPayload | null>(null)
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [ackError, setAckError] = useState('')
  const [closing, setClosing] = useState(false)
  const primaryRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    let cancelled = false

    void window.petApi
      .getReleaseNotes()
      .then((data) => {
        if (cancelled) return
        if (data) {
          setPayload(data)
          setLoadState('ready')
        } else {
          setLoadState('error')
        }
      })
      .catch(() => {
        if (!cancelled) setLoadState('error')
      })

    return () => {
      cancelled = true
    }
  }, [])

  const notes = useMemo(() => (payload ? formatReleaseNotesForDisplay(payload.notes) : ''), [payload])

  const acknowledge = useCallback(async () => {
    if (!payload || closing) return

    setClosing(true)
    setAckError('')

    try {
      const result = await window.petApi.ackReleaseNotes(payload.version)
      if (!result.ok) {
        setAckError(
          result.reason === 'version-mismatch'
            ? '版本信息不一致，请重新打开应用。'
            : '确认失败，请稍后重试。'
        )
        setClosing(false)
        return
      }

      window.petApi.closeReleaseNotes()
    } catch (error) {
      console.error('[release-notes] acknowledge failed:', error)
      setAckError('确认失败，请稍后重试。')
      setClosing(false)
    }
  }, [payload, closing])

  useEffect(() => {
    if (loadState === 'ready') primaryRef.current?.focus()
  }, [loadState])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (payload) {
        void acknowledge()
      } else {
        window.petApi.closeReleaseNotes()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [acknowledge, payload])

  if (loadState === 'loading') {
    return (
      <main className="rnWindow">
        <section className="rnCard rnStateCard" role="dialog" aria-modal="true" aria-busy="true">
          正在读取更新说明…
        </section>
      </main>
    )
  }

  if (loadState === 'error' || !payload) {
    return (
      <main className="rnWindow">
        <section className="rnCard rnStateCard" role="dialog" aria-modal="true">
          <h1 className="rnTitle">暂时无法读取更新说明</h1>
          <p className="rnSub">你可以稍后在设置页查看版本信息。</p>
          <footer className="rnFoot">
            <button type="button" className="rnPrimary" onClick={() => window.petApi.closeReleaseNotes()}>
              关闭
            </button>
          </footer>
        </section>
      </main>
    )
  }

  return (
    <main className="rnWindow">
      <section className="rnCard" role="dialog" aria-modal="true" aria-labelledby="rnTitle">
        <header className="rnHead">
          <div className="rnHeadText">
            <h1 id="rnTitle" className="rnTitle">
              🎉 已成功更新至 v{payload.version}
            </h1>
            <p className="rnSub">本次更新内容与修复</p>
          </div>
          <button
            type="button"
            className="rnClose"
            aria-label="关闭更新说明"
            disabled={closing}
            onClick={() => void acknowledge()}
          >
            ×
          </button>
        </header>

        <div className="rnBody" tabIndex={0}>
          {notes}
        </div>

        {ackError ? <div className="rnError" role="alert">{ackError}</div> : null}

        <footer className="rnFoot">
          <span className="rnSource">
            {payload.source === 'cloud'
              ? '来自阿里云 OSS 更新日志'
              : payload.source === 'github'
                ? '来自 GitHub Release Notes'
                : '通用更新说明'}
          </span>
          <button
            ref={primaryRef}
            type="button"
            className="rnPrimary"
            disabled={closing}
            onClick={() => void acknowledge()}
          >
            {closing ? '正在关闭…' : '我知道了'}
          </button>
        </footer>
      </section>
    </main>
  )
}
