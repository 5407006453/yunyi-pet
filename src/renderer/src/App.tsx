import { useEffect } from 'react'
import PetView from './PetView'
import SettingsView from './SettingsView'
import QuickEntryView from './quick-entry/QuickEntryView'
import ReportView from './ReportView'
import OnboardingView from './OnboardingView'
import ReleaseNotesView from './ReleaseNotesView'
import UpdateNotifier from './UpdateNotifier'

/**
 * 同一个渲染包，四种窗口：
 * - 主窗口（无 hash）：只放小驿本体
 * - 设置窗口（#/settings）：正常字号的设置页
 * - 速记窗口（#/quick）：热键唤出的悬浮输入框 + 确认卡
 * - 战报窗口（#/report）：今日战报（P2）
 */
export default function App() {
  const hash = window.location.hash
  const isSettings = hash.includes('settings')
  const isQuick = hash.includes('quick')
  const isReport = hash.includes('report')
  const isOnboarding = hash.includes('onboarding')
  const isReleaseNotes = hash.includes('release-notes')

  useEffect(() => {
    const view = isQuick
      ? 'quick'
      : isReport
        ? 'report'
        : isSettings
          ? 'settings'
          : isOnboarding
            ? 'onboarding'
            : isReleaseNotes
              ? 'release-notes'
              : 'pet'
    document.body.dataset.view = view
    document.documentElement.dataset.view = view
  }, [isQuick, isSettings, isReport, isOnboarding, isReleaseNotes])

  if (isReleaseNotes) return <ReleaseNotesView />
  if (isOnboarding) return <OnboardingView />
  if (isQuick) return <QuickEntryView />
  if (isReport) return <ReportView />
  return (
    <>
      {isSettings ? <SettingsView /> : <PetView />}
      <UpdateNotifier />
    </>
  )
}
