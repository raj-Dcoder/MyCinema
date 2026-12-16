import React, { useEffect, useState, useSyncExternalStore } from 'react'
import { AlertCircle, Download as DownloadIcon, Loader2, PauseCircle, X } from 'lucide-react'
import { detectArchiveType, parseTorrentTitle } from '../utils/torrentTitleParser'

export type ActiveDownload = {
  id: string
  title?: string
  name?: string | null
  magnet?: string
  downloadPath?: string
  archiveType?: string | null
  hasPlayableVideo?: boolean
  progress?: number
  status?: 'downloading' | 'done' | 'error' | 'paused' | 'connecting' | 'pending' | string
  downloadSpeed?: string
  timeRemaining?: string
  addedAt?: string
}

const getDownloadTime = (download: ActiveDownload) => {
  const time = download.addedAt ? new Date(download.addedAt).getTime() : 0
  return Number.isFinite(time) ? time : 0
}

const sortDownloadsForTray = (items: ActiveDownload[]) => (
  [...items].sort((a, b) => {
    const statusRank = (status?: string) => {
      if (status === 'downloading' || status === 'connecting') return 0
      if (status === 'paused' || status === 'pending') return 1
      if (status === 'error') return 2
      return 3
    }

    const statusDiff = statusRank(a.status) - statusRank(b.status)
    if (statusDiff !== 0) return statusDiff
    return getDownloadTime(b) - getDownloadTime(a)
  })
)

// Shared singleton store so download progress ticks only re-render the tiny
// download telemetry widgets instead of the entire App shell.
let downloadSnapshot: ActiveDownload[] = []
const downloadListeners = new Set<() => void>()
let teardownIpcListeners: (() => void) | null = null
let ipcSubscriberCount = 0

function emitDownloads(updater: (prev: ActiveDownload[]) => ActiveDownload[]) {
  const next = updater(downloadSnapshot)
  if (next === downloadSnapshot) return
  downloadSnapshot = next
  downloadListeners.forEach((listener) => listener())
}

function startDownloadStoreIpc() {
  if (teardownIpcListeners) return
  let cancelled = false

  const refreshDownloads = () => {
    window.api.getActiveDownloads()
      .then((downloads: ActiveDownload[]) => {
        if (cancelled || !Array.isArray(downloads)) return
        emitDownloads((prev) => {
          const prevMap = new Map(prev.map((p) => [p.id, p]))
          return downloads.map((d) => {
            const existing = prevMap.get(d.id)
            const rawProgress = typeof d.progress === 'number' ? d.progress : Number(d.progress || 0)
            const clamped = Math.max(0, Math.min(d.status === 'done' ? 100 : 99.9, rawProgress))
            const smoothProgress = (d.status === 'downloading' || d.status === 'connecting') && existing
              ? Math.max(existing.progress || 0, clamped)
              : clamped
            return { ...d, progress: smoothProgress }
          })
        })
      })
      .catch((err) => console.error('[DownloadsTray] Failed to load downloads:', err))
  }

  refreshDownloads()

  const cleanupProgress = window.api.onTorrentProgress((data: ActiveDownload) => {
    if (!data?.id) return
    emitDownloads((prev) => {
      const rawProgress = typeof data.progress === 'number' ? data.progress : Number(data.progress || 0)
      const clamped = Math.max(0, Math.min(data.status === 'done' ? 100 : 99.9, rawProgress))
      const index = prev.findIndex((download) => download.id === data.id)
      if (index === -1) return [{ ...data, progress: clamped }, ...prev]
      const current = prev[index]
      const smoothProgress = (data.status === 'downloading' || data.status === 'connecting')
        ? Math.max(current.progress || 0, clamped)
        : clamped

      const currentPct = Math.round(current.progress || 0)
      const nextPct = Math.round(smoothProgress)
      if (
        currentPct === nextPct &&
        current.status === data.status &&
        current.downloadSpeed === data.downloadSpeed &&
        current.timeRemaining === data.timeRemaining &&
        current.title === data.title &&
        current.name === data.name &&
        current.archiveType === data.archiveType &&
        current.hasPlayableVideo === data.hasPlayableVideo
      ) {
        return prev
      }
      const next = [...prev]
      next[index] = { ...next[index], ...data, progress: smoothProgress }
      return next
    })
  })

  const cleanupDownloadsChanged = window.api.onDownloadsChanged(refreshDownloads)

  teardownIpcListeners = () => {
    cancelled = true
    cleanupProgress()
    cleanupDownloadsChanged()
  }
}

function subscribeDownloadStore(listener: () => void) {
  downloadListeners.add(listener)
  ipcSubscriberCount += 1
  if (ipcSubscriberCount === 1) {
    startDownloadStoreIpc()
  }
  return () => {
    downloadListeners.delete(listener)
    ipcSubscriberCount = Math.max(0, ipcSubscriberCount - 1)
    if (ipcSubscriberCount === 0 && teardownIpcListeners) {
      teardownIpcListeners()
      teardownIpcListeners = null
    }
  }
}

function getDownloadStoreSnapshot() {
  return downloadSnapshot
}

export function useActiveDownloads(): ActiveDownload[] {
  return useSyncExternalStore(subscribeDownloadStore, getDownloadStoreSnapshot, getDownloadStoreSnapshot)
}

interface SidebarDownloadNavItemProps {
  isActive: boolean
  isSidebarExpanded: boolean
  onSelect: () => void
}

export const SidebarDownloadNavItem: React.FC<SidebarDownloadNavItemProps> = React.memo(({
  isActive,
  isSidebarExpanded,
  onSelect
}) => {
  const activeDownloads = useActiveDownloads()
  const dlActiveDownloads = activeDownloads.filter(
    (d) => d.status === 'downloading' || d.status === 'connecting' || d.status === 'extracting'
  )
  const dlActiveCount = dlActiveDownloads.length
  const dlQueuedCount = activeDownloads.filter((d) => d.status === 'queued').length
  const dlTotalActive = dlActiveCount + dlQueuedCount
  const dlAvgProgress = dlActiveCount > 0
    ? dlActiveDownloads.reduce((s, d) => s + Math.max(0, Math.min(100, Number(d.progress || 0))), 0) / dlActiveCount
    : 0
  const dlTopDownload = dlActiveDownloads[0] || activeDownloads.find((d) => d.status === 'queued')
  const showDlIndicator = dlTotalActive > 0

  return (
    <button
      onClick={onSelect}
      title={!isSidebarExpanded ? (showDlIndicator ? `Downloads (${Math.round(dlAvgProgress)}% · ${dlTotalActive} active)` : 'Downloads') : undefined}
      className={`relative flex items-center text-left rounded-xl border outline-none focus:outline-none transition-all duration-150 ease-out group w-full h-12 overflow-hidden ${
        isActive
          ? 'nav-item-active font-bold border-transparent'
          : showDlIndicator
            ? 'border-primary/25 bg-primary/[0.04] hover:border-primary/40 hover:bg-primary/[0.08] text-white/80 hover:text-white shadow-[0_0_12px_rgba(var(--c-accent),0.08)]'
            : 'h-12 text-white/45 hover:bg-white/5 hover:text-white border-transparent'
      }`}
    >
      <div className="w-12 h-12 flex items-center justify-center text-current relative z-10 flex-shrink-0">
        {showDlIndicator && (
          <svg
            className={`absolute inset-0 -rotate-90 pointer-events-none transition-opacity duration-200 ${
              !isSidebarExpanded ? 'opacity-100' : 'opacity-0'
            }`}
            width="48"
            height="48"
            viewBox="0 0 48 48"
          >
            <circle
              cx="24"
              cy="24"
              r="17"
              fill="none"
              stroke="rgba(255, 255, 255, 0.08)"
              strokeWidth="2.5"
            />
            <circle
              cx="24"
              cy="24"
              r="17"
              fill="none"
              stroke="rgb(var(--c-accent, 229 9 20))"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray={106.81}
              strokeDashoffset={106.81 * (1 - Math.max(0, Math.min(100, dlAvgProgress)) / 100)}
              className="transition-all duration-300"
              style={{
                filter: 'drop-shadow(0 0 4px rgba(var(--c-accent, 229 9 20), 0.6))'
              }}
            />
          </svg>
        )}

        <span className={`flex items-center justify-center leading-none relative z-10 ${showDlIndicator && !isActive && !isSidebarExpanded ? 'text-primary' : ''}`}>
          <DownloadIcon size={20} />
        </span>

        {showDlIndicator && (
          <span className={`absolute top-1.5 right-1.5 z-20 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[8px] font-black text-white leading-none shadow-[0_0_6px_rgba(var(--c-accent),0.6)] ring-1.5 ring-[#0a0f1d] transition-opacity duration-200 ${
            !isSidebarExpanded ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}>
            {dlTotalActive}
          </span>
        )}
      </div>

      <div className={`w-[176px] flex-shrink-0 pr-3 overflow-hidden whitespace-nowrap transition-opacity duration-200 ${
        isSidebarExpanded ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}>
        {showDlIndicator ? (
          <div className="flex items-center w-full">
            <div className="min-w-0 flex-1 pr-1.5 text-left select-none">
              <span className="text-sm font-bold text-white text-left truncate block leading-tight">
                Downloads
              </span>
              <span className="text-[10px] font-medium text-white/45 text-left truncate block leading-tight mt-0.5 tabular-nums">
                {dlActiveCount} active{dlQueuedCount > 0 ? ` · ${dlQueuedCount} queued` : ''}
              </span>
            </div>

            <div className="w-[62px] shrink-0 flex flex-col items-end text-right leading-tight select-none">
              <span className="text-[10.5px] font-bold text-white/90 tracking-tight truncate block w-full tabular-nums">
                {dlTopDownload?.downloadSpeed && dlTopDownload.downloadSpeed !== '0 B/s'
                  ? dlTopDownload.downloadSpeed
                  : (dlTopDownload?.status === 'connecting' ? 'Starting' : (dlTopDownload?.status === 'queued' ? 'Queued' : '0 B/s'))}
              </span>
              <span className="text-[10.5px] font-extrabold text-primary tracking-tight truncate block w-full tabular-nums mt-0.5 drop-shadow-[0_0_6px_rgba(var(--c-accent),0.5)]">
                {Math.round(dlAvgProgress)}%
              </span>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <span className="text-sm font-bold whitespace-nowrap">Downloads</span>
          </div>
        )}
      </div>

      {showDlIndicator && (
        <div className={`absolute bottom-0 left-0 right-0 h-[2.5px] bg-white/10 overflow-hidden pointer-events-none transition-opacity duration-200 ${
          isSidebarExpanded ? 'opacity-100' : 'opacity-0'
        }`}>
          <div
            className="h-full bg-primary shadow-[0_0_8px_rgba(var(--c-accent),0.7)] transition-all duration-300"
            style={{ width: `${Math.max(2, Math.min(100, dlAvgProgress))}%` }}
          />
        </div>
      )}
    </button>
  )
})

interface DownloadFloatingTrayProps {
  visible: boolean
  onOpenDownloads: () => void
}

export const DownloadFloatingTray: React.FC<DownloadFloatingTrayProps> = React.memo(({
  visible,
  onOpenDownloads
}) => {
  const activeDownloads = useActiveDownloads()
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set())

  if (!visible) return null

  const visibleDownloads = sortDownloadsForTray(activeDownloads.filter((download) => (
    download.status === 'downloading' ||
    download.status === 'connecting' ||
    download.status === 'extracting' ||
    download.status === 'paused' ||
    download.status === 'pending' ||
    download.status === 'error'
  ) && !dismissedIds.has(download.id)))

  const trayDownload = visibleDownloads[0]
  if (!trayDownload) return null

  const trayProgress = Math.max(0, Math.min(100, Math.round(Number(trayDownload.progress || 0))))
  const trayParsed = parseTorrentTitle(trayDownload.name || trayDownload.title || '', trayDownload.title)
  const trayTitle = trayParsed?.cleanTitle || trayDownload.title || trayDownload.name || 'Download'
  const trayArchiveType = trayDownload.archiveType || trayParsed?.archiveType || detectArchiveType(trayDownload.name || trayDownload.downloadPath || trayDownload.magnet)

  return (
    <div className="fixed bottom-5 right-5 z-[45] w-[min(360px,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-white/10 bg-[#0b1018]/95 p-4 pr-11 text-left shadow-[0_18px_70px_rgba(0,0,0,0.55)] backdrop-blur-2xl transition-all hover:-translate-y-1 hover:border-primary/35 hover:bg-[#101722]">
      <button
        type="button"
        aria-label="Close download tray"
        title="Close"
        onClick={() => {
          setDismissedIds((prev) => {
            const next = new Set(prev)
            next.add(trayDownload.id)
            return next
          })
        }}
        className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded-lg text-white/38 transition-all hover:bg-white/10 hover:text-white active:scale-95"
      >
        <X size={15} />
      </button>

      <button
        type="button"
        onClick={onOpenDownloads}
        className="block w-full text-left"
        title="Open downloads"
      >
        <div className="flex items-start gap-3">
          <div className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
            trayDownload.status === 'error'
              ? 'border-red-400/25 bg-red-500/12 text-red-300'
              : trayDownload.status === 'extracting' || trayDownload.status === 'paused'
                ? 'border-amber-400/25 bg-amber-400/12 text-amber-200'
                : 'border-cyan-400/25 bg-cyan-400/12 text-cyan-200'
          }`}>
            {trayDownload.status === 'error' ? (
              <AlertCircle size={19} />
            ) : trayDownload.status === 'paused' ? (
              <PauseCircle size={19} />
            ) : (
              <Loader2 size={19} className="animate-spin" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <p className="truncate text-sm font-black text-white">
                  {trayTitle}
                </p>
                {trayArchiveType && (
                  <span className="shrink-0 rounded border border-amber-500/35 bg-amber-500/15 px-1.5 py-px text-[9px] font-extrabold uppercase tracking-wider text-amber-300">
                    {trayArchiveType}
                  </span>
                )}
              </div>
              <span className="shrink-0 text-xs font-black text-primary">
                {trayProgress}%
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between gap-3 text-[10px] font-bold uppercase tracking-widest text-white/38">
              <span>
                {trayDownload.status === 'extracting'
                  ? 'Extracting archive'
                  : trayDownload.status === 'paused'
                    ? 'Paused'
                    : trayDownload.status === 'error'
                      ? 'Download error'
                      : trayDownload.status === 'connecting'
                        ? 'Connecting'
                        : 'Downloading'}
              </span>
              {visibleDownloads.length > 1 && (
                <span>{visibleDownloads.length - 1} more</span>
              )}
            </div>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  trayDownload.status === 'error'
                    ? 'bg-red-400'
                    : trayDownload.status === 'extracting'
                      ? 'bg-amber-400'
                      : trayDownload.status === 'paused'
                        ? 'bg-amber-300'
                        : 'bg-gradient-to-r from-cyan-300 to-primary'
                }`}
                style={{ width: `${trayProgress}%` }}
              />
            </div>
          </div>
        </div>
      </button>
    </div>
  )
})

export const TaskbarDownloadProgress: React.FC = React.memo(() => {
  const activeDownloads = useActiveDownloads()
  const dlActiveDownloads = activeDownloads.filter(
    (d) => d.status === 'downloading' || d.status === 'connecting' || d.status === 'extracting'
  )
  const dlActiveCount = dlActiveDownloads.length
  const dlQueuedCount = activeDownloads.filter((d) => d.status === 'queued').length
  const dlAvgProgress = dlActiveCount > 0
    ? dlActiveDownloads.reduce((s, d) => s + Math.max(0, Math.min(100, Number(d.progress || 0))), 0) / dlActiveCount
    : 0
  const roundedAvgProgress = Math.round(dlAvgProgress)
  const statusSignature = activeDownloads.map((d) => `${d.id}:${d.status}`).join(',')

  useEffect(() => {
    return () => {
      window.api?.setTaskbarProgress?.(-1).catch(() => {})
    }
  }, [])

  useEffect(() => {
    if (!window.api?.setTaskbarProgress) return

    if (dlActiveCount > 0) {
      const progress = Math.max(0.01, Math.min(1, dlAvgProgress / 100))
      window.api.setTaskbarProgress(progress, 'normal').catch(() => {})
      return
    }

    if (dlQueuedCount > 0) {
      window.api.setTaskbarProgress(2, 'indeterminate').catch(() => {})
      return
    }

    const pausedItems = activeDownloads.filter((d) => d.status === 'paused')
    const errorItems = activeDownloads.filter((d) => d.status === 'error')

    if (pausedItems.length > 0 && errorItems.length === 0) {
      const pausedAvg = pausedItems.reduce((s, d) => s + Math.max(0, Math.min(100, Number(d.progress || 0))), 0) / pausedItems.length
      if (pausedAvg > 0) {
        window.api.setTaskbarProgress(Math.max(0.01, Math.min(1, pausedAvg / 100)), 'paused').catch(() => {})
        return
      }
    } else if (errorItems.length > 0) {
      const errorAvg = errorItems.reduce((s, d) => s + Math.max(0, Math.min(100, Number(d.progress || 0))), 0) / errorItems.length
      window.api.setTaskbarProgress(Math.max(0.01, Math.min(1, errorAvg / 100)), 'error').catch(() => {})
      return
    }

    window.api.setTaskbarProgress(-1).catch(() => {})
  }, [dlActiveCount, dlQueuedCount, roundedAvgProgress, activeDownloads.length, statusSignature])

  return null
})
