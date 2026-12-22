import React, { useEffect, useState, useMemo, useRef } from 'react'
import {
  Play,
  Pause,
  RotateCcw,
  FolderOpen,
  CheckCircle2,
  AlertCircle,
  Loader2,
  MoreVertical,
  Download as DownloadIcon,
  Check,
  Search,
  X,
  FileArchive,
  ArrowUp,
  ArrowDown,
  ArrowUpToLine,
  Gauge,
  Power,
  SlidersHorizontal
} from 'lucide-react'
import { Video } from '../types'
import { DownloadOptionsGuide, ConcurrentDownloadsGuide } from './FeatureGuides'
import {
  ArchiveFormat,
  detectArchiveType,
  isGenericMediaTitle,
  parseTorrentTitle,
  parseSpeedToBytes,
  formatTransferSpeed
} from '../utils/torrentTitleParser'

export interface ActiveDownload {
  id: string
  title: string
  name?: string | null
  magnet: string
  quality: string
  progress: number
  downloadSpeed: string
  timeRemaining: string
  status: 'downloading' | 'done' | 'error' | 'paused' | 'connecting' | 'pending' | 'queued' | 'extracting'
  size: string
  downloaded: string
  tmdbId?: number
  mediaType?: 'movie' | 'series'
  season?: number
  episode?: number
  downloadPath?: string
  archiveType?: ArchiveFormat | null
  hasPlayableVideo?: boolean
  extractPhase?: 'checking' | 'extracting' | 'verifying'
  extractionState?: 'insufficient_space' | 'failed' | null
  extractionRequiredBytes?: number
  extractionFreeBytes?: number
  extractionShortfallBytes?: number
  errorMessage?: string | null
  addedAt?: string
  queueOrder?: number | null
  fileExists?: boolean
}

export interface DownloadsStorage {
  path: string
  free: number
  total: number
  used: number
  percentUsed: number
  error?: string
}

interface DownloadQueueProps {
  downloads: ActiveDownload[]
  allVideos: Video[]
  maxConcurrent: number
  downloadsStorage: DownloadsStorage | null
  storageUsedPercent: number
  onMaxConcurrentChange: (value: number) => void
  onPauseResume: (id: string) => void
  onRetry: (id: string) => void
  onExtractArchive?: (id: string) => Promise<void> | void
  onPlay?: (video: Video) => void
  onShowDetail?: (video: Video) => void
  onRequestRemove: (id: string, rect?: { top: number; bottom: number; left: number; right: number }) => void
  onOpenFolder: (targetPath?: string) => void
  refreshDownloadsStorage: () => void
  loadingDetailId: string | null
  setLoadingDetailId: (id: string | null) => void
  pauseResumePendingRef: React.MutableRefObject<Map<string, { status: ActiveDownload['status']; expiresAt: number }>>
  setDownloads: React.Dispatch<React.SetStateAction<ActiveDownload[]>>
  removedIdsRef: React.MutableRefObject<Set<string>>
}

const CONCURRENT_OPTIONS = [1, 2, 3, 5, 0]

const SPEED_LIMIT_OPTIONS = [
  { label: '∞', fullLabel: 'Unlimited', value: 0 },
  { label: '1M', fullLabel: '1 MB/s', value: 1 * 1024 * 1024 },
  { label: '2M', fullLabel: '2 MB/s', value: 2 * 1024 * 1024 },
  { label: '5M', fullLabel: '5 MB/s', value: 5 * 1024 * 1024 },
  { label: '10M', fullLabel: '10 MB/s', value: 10 * 1024 * 1024 },
  { label: '20M', fullLabel: '20 MB/s', value: 20 * 1024 * 1024 }
]

const POST_DOWNLOAD_OPTIONS: Array<{ label: string; value: 'none' | 'close-app' | 'sleep' | 'shutdown' }> = [
  { label: 'Off', value: 'none' },
  { label: 'Close App', value: 'close-app' },
  { label: 'Sleep PC', value: 'sleep' },
  { label: 'Shutdown', value: 'shutdown' }
]

const getDownloadStatusRank = (status: ActiveDownload['status'] | 'pending') => {
  if (status === 'downloading' || status === 'connecting' || status === 'extracting') return 0
  if (status === 'queued') return 1
  if (status === 'paused' || status === 'error') return 2
  return 3 // 'done'
}

const getQueueOrder = (download: ActiveDownload) => {
  const order = Number(download.queueOrder)
  return Number.isFinite(order) && order > 0 ? order : Number.MAX_SAFE_INTEGER
}

const getDownloadTime = (download: ActiveDownload) => {
  const time = download.addedAt ? new Date(download.addedAt).getTime() : 0
  return Number.isFinite(time) ? time : 0
}

const compareQueueOrder = (a: ActiveDownload, b: ActiveDownload) => {
  const orderDiff = getQueueOrder(a) - getQueueOrder(b)
  if (orderDiff !== 0) return orderDiff
  return getDownloadTime(a) - getDownloadTime(b)
}

export const DownloadQueue: React.FC<DownloadQueueProps> = ({
  downloads,
  allVideos,
  maxConcurrent,
  onMaxConcurrentChange,
  onPauseResume,
  onRetry,
  onExtractArchive,
  onPlay,
  onShowDetail,
  onRequestRemove,
  onOpenFolder,
  refreshDownloadsStorage,
  pauseResumePendingRef,
  setDownloads,
  removedIdsRef
}) => {
  const [activeTab, setActiveTab] = useState<'all' | 'downloading' | 'queued' | 'completed' | 'paused'>('all')
  const [filterQuery, setFilterQuery] = useState('')
  const [speedLimitBytes, setSpeedLimitBytes] = useState<number>(0)
  const [postDownloadAction, setPostDownloadAction] = useState<'none' | 'close-app' | 'sleep' | 'shutdown'>('none')
  const [reorderingId, setReorderingId] = useState<string | null>(null)
  const [controlsMenuOpen, setControlsMenuOpen] = useState(false)
  const controlsMenuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!controlsMenuOpen) return
    const handlePointerDown = (e: MouseEvent) => {
      if (controlsMenuRef.current && !controlsMenuRef.current.contains(e.target as Node)) {
        setControlsMenuOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setControlsMenuOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [controlsMenuOpen])

  useEffect(() => {
    let mounted = true
    window.api?.getDownloadSpeedLimit?.().then((val) => {
      if (mounted) setSpeedLimitBytes(Number(val) || 0)
    }).catch(() => {})
    window.api?.getPostDownloadAction?.().then((act) => {
      if (mounted && act) setPostDownloadAction(act)
    }).catch(() => {})
    const unsubAction = window.api?.onPostDownloadActionChanged?.((act) => {
      setPostDownloadAction(act || 'none')
    })
    return () => {
      mounted = false
      unsubAction?.()
    }
  }, [])

  const handleSpeedLimitChange = async (bytesPerSec: number) => {
    const prev = speedLimitBytes
    setSpeedLimitBytes(bytesPerSec)
    try {
      const saved = await window.api.setDownloadSpeedLimit(bytesPerSec)
      setSpeedLimitBytes(Number(saved) || 0)
    } catch {
      setSpeedLimitBytes(prev)
    }
  }

  const handlePostDownloadActionChange = async (action: 'none' | 'close-app' | 'sleep' | 'shutdown') => {
    const prev = postDownloadAction
    setPostDownloadAction(action)
    try {
      const saved = await window.api.setPostDownloadAction(action)
      setPostDownloadAction(saved || 'none')
    } catch {
      setPostDownloadAction(prev)
    }
  }

  const handleReorderQueue = async (id: string, direction: 'top' | 'up' | 'down') => {
    if (reorderingId) return
    setReorderingId(id)
    try {
      const ok = await window.api.reorderQueuedDownload(id, direction)
      if (ok) {
        const active = await window.api.getActiveDownloads().catch(() => null)
        if (Array.isArray(active)) {
          setDownloads(prev => {
            const byId = new Map(active.map((a: ActiveDownload) => [a.id, a]))
            return prev.map(d => (byId.has(d.id) ? { ...d, ...byId.get(d.id)! } : d))
          })
        }
      }
    } finally {
      setReorderingId(null)
    }
  }

  // Video map for instant metadata matching
  const videoMap = useMemo(() => {
    const map = new Map<string, Video>()
    for (const v of allVideos) {
      if (v.tmdb_id) map.set(`tmdb-${v.tmdb_id}`, v)
      if (v.title) {
        const cleanTitle = v.title.replace(/\s*\([^)]*\)\s*$/, '').toLowerCase()
        map.set(`title-${cleanTitle}`, v)
      }
      if (v.series_name) {
        const cleanSeries = v.series_name.replace(/\s*\([^)]*\)\s*$/, '').toLowerCase()
        map.set(`series-${cleanSeries}`, v)
      }
    }
    return map
  }, [allVideos])

  // Aggregate transfer speed
  const aggregateSpeed = useMemo(() => {
    const totalBytes = downloads
      .filter(d => d.status === 'downloading')
      .reduce((acc, d) => acc + parseSpeedToBytes(d.downloadSpeed), 0)
    return formatTransferSpeed(totalBytes)
  }, [downloads])

  // Status counts
  const activeCount = useMemo(
    () => downloads.filter(d => d.status === 'downloading' || d.status === 'connecting' || d.status === 'extracting').length,
    [downloads]
  )
  const pausableCount = useMemo(
    () => downloads.filter(d => d.status === 'downloading' || d.status === 'connecting' || d.status === 'queued').length,
    [downloads]
  )
  const completedCount = useMemo(() => downloads.filter(d => d.status === 'done').length, [downloads])
  const pausedCount = useMemo(() => downloads.filter(d => d.status === 'paused').length, [downloads])
  const errorCount = useMemo(() => downloads.filter(d => d.status === 'error').length, [downloads])
  const pausedOrErrorCount = pausedCount + errorCount
  const queuedCount = useMemo(() => downloads.filter(d => d.status === 'queued' || d.status === 'pending').length, [downloads])

  // Queue positions map
  const queuePositions = useMemo(() => {
    const ordered = downloads
      .filter(d => d.status === 'queued')
      .sort(compareQueueOrder)
    const map = new Map<string, number>()
    ordered.forEach((d, i) => map.set(d.id, i + 1))
    return map
  }, [downloads])

  // Filtered & Sorted downloads
  const displayedDownloads = useMemo(() => {
    return [...downloads]
      .filter(dl => {
        // Tab filtering
        if (activeTab === 'downloading') return dl.status === 'downloading' || dl.status === 'connecting' || dl.status === 'extracting'
        if (activeTab === 'queued') return dl.status === 'queued' || dl.status === 'pending'
        if (activeTab === 'completed') return dl.status === 'done'
        if (activeTab === 'paused') return dl.status === 'paused' || dl.status === 'error'
        return true
      })
      .filter(dl => {
        // Search query filtering within queue
        if (!filterQuery.trim()) return true
        const query = filterQuery.toLowerCase()
        const parsedTitle = parseTorrentTitle(dl.name || dl.title || '', dl.title).cleanTitle
        return [dl.title, dl.name, parsedTitle]
          .filter(Boolean)
          .some(val => String(val).toLowerCase().includes(query))
      })
      .sort((a, b) => {
        const statusDiff = getDownloadStatusRank(a.status) - getDownloadStatusRank(b.status)
        if (statusDiff !== 0) return statusDiff
        if (a.status === 'queued' && b.status === 'queued') {
          return compareQueueOrder(a, b)
        }
        return getDownloadTime(b) - getDownloadTime(a)
      })
  }, [downloads, activeTab, filterQuery])

  // Batch actions: dequeue waiting items FIRST so pausing active downloads
  // doesn't pump a queued item back into active mid-loop.
  const handlePauseAll = async () => {
    const queuedItems = downloads.filter(d => d.status === 'queued' || d.status === 'pending')
    const activeItems = downloads.filter(d => d.status === 'downloading' || d.status === 'connecting')
    for (const item of [...queuedItems, ...activeItems]) {
      await window.api.pauseResumeTorrent(item.id).catch(() => {})
    }
  }

  const handleResumeAll = async () => {
    const toResume = downloads.filter(d => d.status === 'paused')
    for (const item of toResume) {
      await window.api.pauseResumeTorrent(item.id).catch(() => {})
    }
  }

  const handleClearCompleted = async () => {
    const doneItems = downloads.filter(d => d.status === 'done')
    if (doneItems.length === 0) return
    const doneIds = new Set(doneItems.map(d => d.id))
    doneIds.forEach(id => removedIdsRef.current.add(id))
    setDownloads(prev => prev.filter(d => !doneIds.has(d.id)))
    for (const item of doneItems) {
      await window.api.removeDownload(item.id, false).catch(() => {})
    }
  }

  // Robust Retry with immediate 0% state sync
  const handleRetryDownload = (id: string) => {
    setDownloads(prev => prev.map(d => d.id === id ? {
      ...d,
      progress: 0,
      downloaded: '0 B',
      downloadSpeed: '0 B/s',
      timeRemaining: '—',
      status: 'queued'
    } : d))
    onRetry(id)
  }

  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null)
  const [playbackNotice, setPlaybackNotice] = useState<{
    downloadId: string
    title: string
    message: string
    downloadPath?: string
  } | null>(null)

  const handleExtractArchive = async (downloadId: string) => {
    setPlaybackNotice(null)
    if (onExtractArchive) {
      await onExtractArchive(downloadId)
    } else {
      await window.api.extractDownloadArchive?.(downloadId)
    }
    refreshDownloadsStorage()
  }

  // Direct video playback: starts movie or series (Episode 1)
  const handleDirectPlay = async (dl: ActiveDownload, matchingVideo?: Video, parsedTitle?: { cleanTitle: string; archiveType?: ArchiveFormat }) => {
    const archiveType = dl.archiveType || parsedTitle?.archiveType || detectArchiveType(dl.downloadPath || dl.name || dl.magnet)
    const displayName = (parsedTitle?.cleanTitle && !isGenericMediaTitle(parsedTitle.cleanTitle) ? parsedTitle.cleanTitle : '') || dl.title || 'This download'

    if (archiveType && dl.hasPlayableVideo === false) {
      await handleExtractArchive(dl.id)
      return
    }

    // 1. Authoritative check via main process first (handles folders, library lookup, disk verification, ffprobe duration)
    try {
      const playable = await window.api.getPlayableVideoForDownload?.(dl.id)
      if (playable && playable.file_path) {
        setPlaybackNotice(null)
        if (playable.type === 'series' || playable.series_name) {
          const seriesEpisodes = allVideos
            .filter(v => (v.tmdb_id && v.tmdb_id === playable.tmdb_id) || (v.series_name && v.series_name.toLowerCase() === playable.series_name?.toLowerCase()))
            .sort((a, b) => {
              const sDiff = (a.season || 1) - (b.season || 1)
              if (sDiff !== 0) return sDiff
              return (a.episode || 1) - (b.episode || 1)
            })
          if (seriesEpisodes.length > 0) {
            onPlay?.(seriesEpisodes[0])
            return
          }
        }
        onPlay?.(playable)
        return
      }
    } catch (err) {
      console.warn('[DownloadQueue] getPlayableVideoForDownload failed, falling back:', err)
    }

    // 2. Fallback to matchingVideo only if this download is not an unextracted archive
    if (matchingVideo && matchingVideo.file_path && !(archiveType && dl.hasPlayableVideo === false)) {
      setPlaybackNotice(null)
      // If this is a TV series, find all episodes and start Episode 1 (or earliest episode)
      if (matchingVideo.type === 'series' || matchingVideo.series_name) {
        const seriesEpisodes = allVideos
          .filter(v => (v.tmdb_id && v.tmdb_id === matchingVideo.tmdb_id) || (v.series_name && v.series_name.toLowerCase() === matchingVideo.series_name?.toLowerCase()))
          .sort((a, b) => {
            const sDiff = (a.season || 1) - (b.season || 1)
            if (sDiff !== 0) return sDiff
            return (a.episode || 1) - (b.episode || 1)
          })
        if (seriesEpisodes.length > 0) {
          onPlay?.(seriesEpisodes[0])
          return
        }
      }
      onPlay?.(matchingVideo)
      return
    }

    // 3. Never fail silently — give clear context when archive needs extraction or file is missing
    setPlaybackNotice({
      downloadId: dl.id,
      title: displayName,
      message: archiveType
        ? `"${displayName}" is a .${archiveType} archive. Extract the video files from its folder before playing.`
        : `No playable video file was found for "${displayName}".`,
      downloadPath: dl.downloadPath
    })
  }

  // Handle clicking download title: ensures rich TMDB metadata is fetched before opening DetailScreen
  const handleTitleClick = async (dl: ActiveDownload, matchingVideo?: Video, parsed?: any) => {
    // 1. If video already exists in library with full metadata, open immediately
    if (matchingVideo && (matchingVideo.overview || matchingVideo.poster_path)) {
      onShowDetail?.(matchingVideo)
      return
    }

    setLoadingDetailId(dl.id)
    try {
      // 2. Fetch enriched media details from TMDB / main process
      const enriched = await window.api.getDetailMediaForDownload?.(dl.id)
      if (enriched) {
        onShowDetail?.(enriched)
        return
      }
    } catch (err) {
      console.warn('[DownloadQueue] Failed to resolve enriched media for download:', err)
    } finally {
      setLoadingDetailId(null)
    }

    // 3. Fallback to basic skeleton Video
    const safeTitle =
      (parsed?.cleanTitle && !isGenericMediaTitle(parsed.cleanTitle) ? parsed.cleanTitle : '') ||
      (!isGenericMediaTitle(dl.title) ? dl.title : '') ||
      parsed?.cleanTitle ||
      dl.title ||
      'Untitled Download'
    const fallbackVideo: Video = matchingVideo || {
      id: dl.tmdbId ? -dl.tmdbId : -Date.now(),
      title: safeTitle,
      file_path: dl.downloadPath || '',
      tmdb_id: dl.tmdbId,
      type: dl.mediaType || (parsed?.season != null ? 'series' : 'movie'),
      category: (dl.mediaType === 'series' || parsed?.season != null) ? 'Series' : 'Movies',
      duration: 0,
      is_favorite: false,
      is_watchlist: false,
      updated_at: new Date().toISOString()
    }
    onShowDetail?.(fallbackVideo)
  }

  const hasActivePowerControl = speedLimitBytes > 0 || postDownloadAction !== 'none'
  const activeSpeedLabel = SPEED_LIMIT_OPTIONS.find(o => o.value === speedLimitBytes)?.fullLabel
  const activePowerLabel = postDownloadAction === 'close-app' ? 'Close' : postDownloadAction === 'sleep' ? 'Sleep' : postDownloadAction === 'shutdown' ? 'Shutdown' : null

  return (
    <div className="download-queue-container relative bg-[#12161F]/90 backdrop-blur-xl border border-white/10 rounded-2xl mb-8 shadow-2xl transition-all duration-300">
      {/* ─── Top Telemetry & Control Bar: Clean Single-Row (No Horizontal Scroll) ───── */}
      <div className="download-queue-header relative z-20 flex flex-wrap items-center justify-between gap-2.5 px-5 py-3 rounded-t-2xl border-b border-white/[0.08] bg-white/[0.015]">
        {/* Left: Queue Title, Sub-Navigation Tabs & Live Speed Telemetry */}
        <div className="flex items-center gap-3 shrink-0">
          <div className="flex items-center gap-2 mr-1 shrink-0">
            <span
              className={`h-2.5 w-2.5 rounded-full transition-all duration-500 ${
                activeCount > 0 ? 'bg-primary ring-4 ring-primary/20 animate-pulse' : 'bg-white/20'
              }`}
            />
            <h3 className="text-sm font-bold text-white tracking-wide">Downloads</h3>
          </div>

          {/* Sub-Navigation Tabs */}
          <div className="download-queue-tabs flex items-center bg-black/40 p-1 rounded-xl border border-white/10 text-xs font-semibold shrink-0">
            <button
              onClick={() => setActiveTab('all')}
              className={`px-3 py-1 rounded-lg transition-all ${
                activeTab === 'all'
                  ? 'active-all bg-white/15 text-white shadow-sm'
                  : 'text-white/50 hover:text-white/80'
              }`}
            >
              All <span className="text-[10px] opacity-60 ml-0.5">{downloads.length}</span>
            </button>
            <button
              onClick={() => setActiveTab('downloading')}
              className={`px-3 py-1 rounded-lg transition-all flex items-center gap-1.5 ${
                activeTab === 'downloading'
                  ? 'active-downloading bg-primary/20 text-primary border border-primary/30 shadow-sm'
                  : 'text-white/50 hover:text-white/80'
              }`}
            >
              Downloading
              {activeCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-primary text-white text-[9px] font-bold">
                  {activeCount}
                </span>
              )}
            </button>
            <button
              onClick={() => setActiveTab('queued')}
              className={`px-3 py-1 rounded-lg transition-all ${
                activeTab === 'queued'
                  ? 'active-queued bg-sky-500/20 text-sky-300 border border-sky-500/30 shadow-sm'
                  : 'text-white/50 hover:text-white/80'
              }`}
            >
              Queued <span className="text-[10px] opacity-60 ml-0.5">{queuedCount}</span>
            </button>
            <button
              onClick={() => setActiveTab('completed')}
              className={`px-3 py-1 rounded-lg transition-all ${
                activeTab === 'completed'
                  ? 'active-completed bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shadow-sm'
                  : 'text-white/50 hover:text-white/80'
              }`}
            >
              Completed <span className="text-[10px] opacity-60 ml-0.5">{completedCount}</span>
            </button>
            {pausedOrErrorCount > 0 && (
              <button
                onClick={() => setActiveTab('paused')}
                className={`px-3 py-1 rounded-lg transition-all ${
                  activeTab === 'paused'
                    ? 'active-paused bg-amber-500/20 text-amber-300 border border-amber-500/30 shadow-sm'
                    : 'text-white/50 hover:text-white/80'
                }`}
              >
                {pausedCount === 0 && errorCount > 0 ? 'Failed' : 'Paused'}{' '}
                <span className="text-[10px] opacity-60 ml-0.5">{pausedOrErrorCount}</span>
              </button>
            )}
          </div>

          {/* Speed Telemetry Tag placed right of the Tabs */}
          {activeCount > 0 && (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-primary/10 border border-primary/25 text-xs font-bold text-primary shadow-sm shrink-0">
              <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
              <span>↓ {aggregateSpeed}</span>
            </div>
          )}
        </div>

        {/* Right: Search Filter, Batch Actions & Concurrency Selector */}
        <div className="flex items-center gap-2 text-xs shrink-0">
          {/* Quick Search within queue (if more than 3 items) */}
          {downloads.length > 3 && (
            <div className="download-queue-search relative flex items-center bg-black/30 border border-white/10 rounded-lg px-2.5 py-1 text-white/70 focus-within:border-white/25 focus-within:text-white shrink-0">
              <Search size={12} className="mr-1.5 opacity-50" />
              <input
                type="text"
                placeholder="Filter items..."
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                className="bg-transparent border-none outline-none text-[11px] text-white placeholder:text-white/30 w-24 focus:w-32 transition-all"
              />
              {filterQuery && (
                <button onClick={() => setFilterQuery('')} className="opacity-50 hover:opacity-100">
                  <X size={11} />
                </button>
              )}
            </div>
          )}

          {/* Smart Batch Actions */}
          {pausableCount > 0 && (
            <button
              onClick={handlePauseAll}
              className="download-queue-btn flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-white/10 bg-white/5 text-white/80 hover:bg-white/10 hover:text-white transition-colors shrink-0"
              title="Pause all active and queued downloads"
            >
              <Pause size={12} />
              <span>Pause All</span>
            </button>
          )}

          {activeCount === 0 && pausedCount > 0 && (
            <button
              onClick={handleResumeAll}
              className="download-queue-btn flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-primary/30 bg-primary/10 text-primary hover:bg-primary/20 transition-colors shrink-0"
              title="Resume all paused downloads"
            >
              <Play size={12} fill="currentColor" />
              <span>Resume All</span>
            </button>
          )}

          {completedCount > 0 && (
            <button
              onClick={handleClearCompleted}
              className="download-queue-btn flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-white/10 bg-white/5 text-white/70 hover:bg-white/10 hover:text-white transition-colors shrink-0"
              title="Remove finished downloads from this list"
            >
              <Check size={12} />
              <span>Clear Done</span>
            </button>
          )}

          {/* Compact Power & Queue Controls Popover Trigger */}
          <div ref={controlsMenuRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setControlsMenuOpen(prev => !prev)}
              aria-expanded={controlsMenuOpen}
              className={`download-queue-btn flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors ${
                hasActivePowerControl
                  ? 'border-primary/40 bg-primary/15 text-primary hover:bg-primary/20'
                  : 'border-white/10 bg-white/5 text-white/80 hover:bg-white/10 hover:text-white'
              }`}
              title="Simultaneous limit, bandwidth cap & after-download action"
            >
              <SlidersHorizontal size={12} />
              <span>
                {hasActivePowerControl
                  ? [speedLimitBytes > 0 ? activeSpeedLabel : null, activePowerLabel].filter(Boolean).join(' · ')
                  : 'Controls'}
              </span>
            </button>

            {controlsMenuOpen && (
              <div
                role="region"
                aria-label="Download power controls"
                className="download-queue-controls-popover absolute right-0 top-full z-50 mt-2 w-[300px] rounded-2xl border border-white/15 bg-[#121826] p-4 shadow-2xl space-y-4"
              >
                <div className="flex items-center justify-between border-b border-white/10 pb-2.5 download-controls-divider">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-white/55">
                    Download Controls
                  </span>
                  <ConcurrentDownloadsGuide />
                </div>

                {/* Simultaneous Downloads */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span>Max Simultaneous</span>
                    <span className="text-[11px] opacity-65">
                      {maxConcurrent === 0 ? 'Unlimited' : `${maxConcurrent} at once`}
                    </span>
                  </div>
                  <div className="download-controls-seg grid grid-cols-5 gap-1 rounded-xl p-1 bg-black/35 border border-white/10">
                    {CONCURRENT_OPTIONS.map(n => {
                      const active = maxConcurrent === n
                      return (
                        <button
                          key={n}
                          type="button"
                          onClick={() => void onMaxConcurrentChange(n)}
                          className={`rounded-lg py-1.5 text-[11px] font-bold transition-all ${
                            active
                              ? 'is-active bg-primary text-white shadow-sm'
                              : 'text-white/65 hover:text-white hover:bg-white/5'
                          }`}
                        >
                          {n === 0 ? '∞' : n}
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Bandwidth Speed Limiter */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span className="flex items-center gap-1.5">
                      <Gauge size={13} className={speedLimitBytes > 0 ? 'text-primary' : 'opacity-65'} />
                      Speed Limit
                    </span>
                    <span className="text-[11px] opacity-65">{activeSpeedLabel || 'Unlimited'}</span>
                  </div>
                  <div className="download-controls-seg grid grid-cols-6 gap-1 rounded-xl p-1 bg-black/35 border border-white/10">
                    {SPEED_LIMIT_OPTIONS.map(opt => {
                      const active = speedLimitBytes === opt.value
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => void handleSpeedLimitChange(opt.value)}
                          title={opt.fullLabel}
                          className={`rounded-lg py-1.5 text-[11px] font-bold transition-all ${
                            active
                              ? 'is-active bg-primary text-white shadow-sm'
                              : 'text-white/65 hover:text-white hover:bg-white/5'
                          }`}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Post-Download Power Action */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span className="flex items-center gap-1.5">
                      <Power size={13} className={postDownloadAction !== 'none' ? 'text-primary' : 'opacity-65'} />
                      After All Finish
                    </span>
                  </div>
                  <div className="download-controls-seg grid grid-cols-2 gap-1 rounded-xl p-1 bg-black/35 border border-white/10">
                    {POST_DOWNLOAD_OPTIONS.map(opt => {
                      const active = postDownloadAction === opt.value
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => void handlePostDownloadActionChange(opt.value)}
                          className={`rounded-lg py-1.5 px-2 text-[11px] font-bold transition-all ${
                            active
                              ? 'is-active bg-primary text-white shadow-sm'
                              : 'text-white/65 hover:text-white hover:bg-white/5'
                          }`}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ─── Archive / Playback Context Banner ─────────────────────────────── */}
      {playbackNotice && (
        <div className="download-queue-archive-notice flex items-center justify-between gap-3 px-5 py-2.5 bg-amber-500/10 border-b border-amber-500/20 text-xs text-amber-200">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileArchive size={15} className="text-amber-400 shrink-0" />
            <span className="truncate font-medium">{playbackNotice.message}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => void handleExtractArchive(playbackNotice.downloadId)}
              className="download-queue-archive-notice-btn inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 text-[11px] font-bold text-amber-100 transition-colors"
            >
              <FileArchive size={12} />
              <span>Extract Archive</span>
            </button>
            <button
              onClick={() => onOpenFolder(playbackNotice.downloadPath)}
              className="download-queue-archive-notice-btn inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 text-[11px] font-bold text-amber-100 transition-colors"
            >
              <FolderOpen size={12} />
              <span>Open Folder</span>
            </button>
            <button
              onClick={() => setPlaybackNotice(null)}
              className="p-1 rounded-md text-amber-200/70 hover:text-white hover:bg-white/10 transition-colors"
              aria-label="Dismiss message"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* ─── Downloads List ──────────────────────────────────────────────────── */}
      {displayedDownloads.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
          <DownloadIcon size={24} className="text-white/20 mb-2" />
          <p className="text-sm font-semibold text-white/60">
            {filterQuery ? `No downloads match "${filterQuery}"` : `No ${activeTab} downloads`}
          </p>
          {activeTab !== 'all' && (
            <button
              onClick={() => { setActiveTab('all'); setFilterQuery('') }}
              className="mt-2 text-xs text-primary hover:underline"
            >
              View all downloads ({downloads.length})
            </button>
          )}
        </div>
      ) : (
        <div className="download-queue-list divide-y divide-white/[0.05]">
          {displayedDownloads.map((dl, idx) => {
            const parsed = parseTorrentTitle(dl.name || dl.title || '', dl.title)
            const archiveType = dl.archiveType || parsed.archiveType || detectArchiveType(dl.name || dl.downloadPath || dl.magnet)
            const displaySeason = dl.season ?? parsed.season
            const displayEpisode = dl.episode ?? parsed.episode

            const matchingVideo = (() => {
              if (dl.tmdbId && videoMap.has(`tmdb-${dl.tmdbId}`)) {
                return videoMap.get(`tmdb-${dl.tmdbId}`)
              }
              const cleanDlTitle = (parsed.cleanTitle || dl.title || '').toLowerCase().trim()
              if (!cleanDlTitle || isGenericMediaTitle(cleanDlTitle)) return undefined

              if (videoMap.has(`title-${cleanDlTitle}`)) return videoMap.get(`title-${cleanDlTitle}`)
              if (videoMap.has(`series-${cleanDlTitle}`)) return videoMap.get(`series-${cleanDlTitle}`)

              // Match by prefix only for meaningful title lengths to avoid generic prefix collisions
              for (const v of allVideos) {
                const vTitle = (v.title || '').toLowerCase().trim()
                if (!vTitle) continue
                if (vTitle === cleanDlTitle) return v
                if (cleanDlTitle.length >= 4 && vTitle.length >= 4 && (cleanDlTitle.startsWith(vTitle) || vTitle.startsWith(cleanDlTitle))) {
                  return v
                }
              }
              return undefined
            })()

            const isDownloading = dl.status === 'downloading'
            const isConnecting = dl.status === 'connecting'
            const isExtracting = dl.status === 'extracting'
            const isQueued = dl.status === 'queued'
            const isDone = dl.status === 'done'
            const isPaused = dl.status === 'paused'
            const isError = dl.status === 'error'
            const isUnextractedArchive = Boolean(isDone && archiveType && dl.hasPlayableVideo === false)
            const hasExtractionIssue = Boolean(isUnextractedArchive && (dl.extractionState === 'insufficient_space' || dl.extractionState === 'failed' || dl.errorMessage))

            return (
              <div
                key={dl.id}
                onContextMenu={(e) => {
                  e.preventDefault()
                  onRequestRemove(dl.id, {
                    top: e.clientY,
                    bottom: e.clientY,
                    left: e.clientX,
                    right: e.clientX
                  })
                }}
                className={`download-queue-row group px-5 py-3.5 transition-colors ${
                  isDownloading
                    ? 'is-downloading bg-primary/[0.015] hover:bg-primary/[0.03]'
                    : isExtracting
                      ? 'bg-amber-500/[0.02] hover:bg-amber-500/[0.035]'
                      : isDone
                        ? 'hover:bg-white/[0.02]'
                        : 'hover:bg-white/[0.015]'
                }`}
              >
                {/* Top line: Status Icon (Clean semantic indicator), Title, Badges, and Stats */}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    {/* Far Left: Status Icon (NO duplicate green play button!) */}
                    {isExtracting ? (
                      <div
                        className="flex-shrink-0 flex items-center justify-center h-8 w-8 rounded-xl bg-amber-500/15 text-amber-400 border border-amber-500/30"
                        title={`Extracting ${archiveType?.toUpperCase() || 'archive'}...`}
                      >
                        <Loader2 size={14} className="animate-spin" />
                      </div>
                    ) : isDone && isUnextractedArchive ? (
                      <div
                        className={`flex-shrink-0 flex items-center justify-center h-8 w-8 rounded-xl border ${
                          hasExtractionIssue
                            ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                            : 'bg-amber-500/10 text-amber-400 border-amber-500/25'
                        }`}
                        title={dl.errorMessage || `${archiveType?.toUpperCase()} archive — click Extract to unpack`}
                      >
                        {dl.extractionState === 'insufficient_space' ? <AlertCircle size={15} /> : <FileArchive size={15} />}
                      </div>
                    ) : isDone ? (
                      <div
                        className="flex-shrink-0 flex items-center justify-center h-8 w-8 rounded-xl bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                        title="Download Complete • Ready to play"
                      >
                        <CheckCircle2 size={15} />
                      </div>
                    ) : isDownloading ? (
                      <div className="flex-shrink-0 flex items-center justify-center h-8 w-8 rounded-xl bg-primary/10 text-primary border border-primary/20">
                        <DownloadIcon size={14} className="animate-bounce" />
                      </div>
                    ) : isConnecting ? (
                      <div className="flex-shrink-0 flex items-center justify-center h-8 w-8 rounded-xl bg-amber-500/10 text-amber-400 border border-amber-500/20">
                        <Loader2 size={14} className="animate-spin" />
                      </div>
                    ) : isQueued ? (
                      <div className="flex-shrink-0 flex items-center justify-center h-8 w-8 rounded-xl bg-sky-500/10 text-sky-300 border border-sky-500/20 text-[11px] font-black">
                        #{queuePositions.get(dl.id) || 'Q'}
                      </div>
                    ) : isPaused ? (
                      <button
                        onClick={() => onPauseResume(dl.id)}
                        disabled={pauseResumePendingRef.current.has(dl.id)}
                        className="download-queue-resume-btn flex-shrink-0 flex items-center justify-center h-8 w-8 rounded-xl bg-white/5 text-amber-400 hover:bg-amber-400/20 transition-all"
                        title="Resume download"
                      >
                        <Play size={13} fill="currentColor" className="ml-0.5" />
                      </button>
                    ) : isError ? (
                      <button
                        onClick={() => handleRetryDownload(dl.id)}
                        className="download-queue-retry-btn flex-shrink-0 flex items-center justify-center h-8 w-8 rounded-xl bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-all"
                        title="Retry download"
                      >
                        <RotateCcw size={13} />
                      </button>
                    ) : (
                      <div className="flex-shrink-0 flex items-center justify-center h-8 w-8 rounded-xl bg-white/5 text-white/40">
                        <DownloadIcon size={14} />
                      </div>
                    )}

                    {/* Title & Metadata Badges */}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="download-queue-title text-sm font-semibold truncate max-w-md transition-colors cursor-pointer hover:text-primary text-white inline-flex items-center gap-1.5"
                          title={dl.name || dl.title}
                          onClick={() => handleTitleClick(dl, matchingVideo, parsed)}
                        >
                          <span>{parsed.cleanTitle}</span>
                          {parsed.year && (
                            <span className="text-white/45 font-medium">({parsed.year})</span>
                          )}
                          {loadingDetailId === dl.id && (
                            <Loader2 size={12} className="animate-spin text-primary shrink-0" />
                          )}
                        </span>

                        {/* Format & Quality Badges */}
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {archiveType && (
                            <span
                              className="download-badge download-badge-archive inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] font-extrabold uppercase tracking-wider text-amber-300"
                              title={`${archiveType.toUpperCase()} archive file`}
                            >
                              <FileArchive size={10} className="shrink-0" />
                              <span>{archiveType.toUpperCase()}</span>
                            </span>
                          )}
                          {displaySeason != null && (
                            <span className="download-badge download-badge-season px-1.5 py-0.2 rounded bg-indigo-500/15 border border-indigo-500/25 text-[10px] font-bold text-indigo-300">
                              {displayEpisode != null
                                ? `S${String(displaySeason).padStart(2, '0')}E${String(displayEpisode).padStart(2, '0')}`
                                : `S${String(displaySeason).padStart(2, '0')}`}
                            </span>
                          )}
                          {parsed.quality && (
                            <span className="download-badge download-badge-quality px-1.5 py-0.2 rounded bg-sky-500/15 border border-sky-500/25 text-[10px] font-bold text-sky-300">
                              {parsed.quality}
                            </span>
                          )}
                          {parsed.source && (
                            <span className="download-badge download-badge-source px-1.5 py-0.2 rounded bg-white/5 border border-white/10 text-[10px] font-medium text-white/70">
                              {parsed.source}
                            </span>
                          )}
                          {parsed.codec && (
                            <span className="download-badge download-badge-codec px-1.5 py-0.2 rounded bg-violet-500/10 border border-violet-500/20 text-[10px] font-medium text-violet-300">
                              {parsed.codec}
                            </span>
                          )}
                          {parsed.audio && parsed.audio.map((aud, i) => (
                            <span key={i} className="download-badge download-badge-audio px-1.5 py-0.2 rounded bg-emerald-500/10 border border-emerald-500/20 text-[10px] font-medium text-emerald-300">
                              {aud}
                            </span>
                          ))}
                        </div>
                      </div>

                      {/* Subtitle details: Status message & Raw release hint */}
                      <div className="flex items-center gap-2 mt-0.5 text-[11px] text-white/40 min-w-0">
                        {isExtracting ? (
                          <span className="download-queue-archive-text text-amber-300/90 font-medium truncate">
                            {dl.extractPhase === 'checking'
                              ? 'Checking disk storage space...'
                              : dl.extractPhase === 'verifying'
                                ? 'Verifying video files & cleaning up archive...'
                                : `Extracting ${archiveType?.toUpperCase() || ''} archive${dl.downloadSpeed && dl.downloadSpeed !== '0 B/s' ? ` • ${dl.downloadSpeed}` : ''}`}
                          </span>
                        ) : isDone ? (
                          isUnextractedArchive ? (
                            <span
                              className={`download-queue-archive-text text-amber-300/85 font-medium ${hasExtractionIssue && dl.errorMessage ? 'whitespace-normal break-words leading-snug' : 'truncate'}`}
                              title={dl.errorMessage || undefined}
                            >
                              {hasExtractionIssue && dl.errorMessage
                                ? dl.errorMessage
                                : `${dl.size || 'Downloaded'} • ${archiveType?.toUpperCase()} archive ready to extract`}
                            </span>
                          ) : (
                            <span className="text-white/50 font-medium">
                              {dl.size || 'Downloaded'} • Ready to watch
                            </span>
                          )
                        ) : isDownloading ? (
                          <span className="text-white/60 font-medium">
                            {dl.downloaded || '0 B'} of {dl.size || '--'}
                          </span>
                        ) : isQueued ? (
                          <span className="text-sky-300/80 font-medium">
                            {dl.size ? `${dl.size} • ` : ''}Waiting for download slot (FIFO)
                          </span>
                        ) : isPaused ? (
                          <span className="text-amber-400/80 font-medium">
                            {dl.downloaded ? `${dl.downloaded} of ${dl.size} • ` : ''}Paused
                          </span>
                        ) : isConnecting ? (
                          <span className="text-amber-400/80 font-medium">
                            Resolving torrent metadata...
                          </span>
                        ) : isError ? (
                          <span className="text-red-400/90 font-medium">
                            {dl.errorMessage || 'Download interrupted'}
                          </span>
                        ) : null}

                        {/* Raw filename tooltip helper */}
                        <span className="hidden sm:inline-block max-w-[200px] truncate opacity-30 text-[10px]" title={dl.name || dl.title}>
                          • {dl.name || dl.title}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Right side: Telemetry stats and Action Buttons */}
                  <div className="flex items-center gap-3 shrink-0">
                    {/* Live Speed / ETA */}
                    {isDownloading && (
                      <div className="flex flex-col items-end text-right">
                        <span className="text-xs font-bold text-primary flex items-center gap-1">
                          ↓ {dl.downloadSpeed}
                        </span>
                        <span className="text-[10px] text-white/40 font-medium">
                          {dl.timeRemaining && dl.timeRemaining !== '-' ? `ETA ${dl.timeRemaining}` : 'calculating...'}
                        </span>
                      </div>
                    )}

                    {isExtracting && (
                      <div className="flex flex-col items-end text-right">
                        <span className="download-queue-archive-text text-xs font-bold text-amber-300 flex items-center gap-1.5">
                          <FileArchive size={13} />
                          <span>{dl.extractPhase === 'checking' ? 'Checking Space...' : dl.extractPhase === 'verifying' ? 'Verifying...' : 'Extracting...'}</span>
                        </span>
                        {dl.timeRemaining && dl.timeRemaining !== '—' && (
                          <span className="text-[10px] text-white/40 font-medium max-w-[160px] truncate">
                            {dl.timeRemaining}
                          </span>
                        )}
                      </div>
                    )}

                    {isConnecting && (
                      <span className="text-xs font-semibold text-amber-400">
                        Connecting...
                      </span>
                    )}

                    {isQueued && (
                      <span className="text-xs font-medium text-sky-300/80">
                        Queued
                      </span>
                    )}

                    {isDone && (
                      isUnextractedArchive ? (
                        <div className="download-queue-archive-text flex items-center gap-1.5 text-xs font-medium text-amber-300">
                          <FileArchive size={14} />
                          <span>{dl.extractionState === 'insufficient_space' ? 'Low Storage' : `${archiveType?.toUpperCase()} File`}</span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-400">
                          <CheckCircle2 size={14} />
                          <span>Complete</span>
                        </div>
                      )
                    )}

                    {/* Quick Inline Actions */}
                    <div className="flex items-center gap-1.5 pl-2">
                      {isDone && (
                        <>
                          {isUnextractedArchive ? (
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                void handleExtractArchive(dl.id)
                              }}
                              className="download-queue-extract-btn flex items-center gap-1.5 px-3 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/35 text-amber-200 text-xs font-bold transition-all hover:scale-[1.02]"
                              title={hasExtractionIssue ? 'Re-check free space and extract archive' : `Extract .${archiveType} archive and clean up automatically`}
                            >
                              {hasExtractionIssue ? <RotateCcw size={11} /> : <FileArchive size={11} />}
                              <span>{hasExtractionIssue ? 'Retry Extract' : 'Extract'}</span>
                            </button>
                          ) : (
                            /* Direct Play button: starts playback instantly! */
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                handleDirectPlay(dl, matchingVideo, parsed)
                              }}
                              className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-primary hover:bg-primary/90 text-white text-xs font-bold transition-all shadow-sm shadow-primary/20 hover:scale-[1.02]"
                              title={matchingVideo?.type === 'series' || matchingVideo?.series_name ? "Play Episode 1" : "Play Movie"}
                            >
                              <Play size={11} fill="currentColor" />
                              <span>Play</span>
                            </button>
                          )}

                          {/* Open Folder shortcut (sole folder button - non-redundant!) */}
                          <button
                            onClick={() => onOpenFolder(dl.downloadPath)}
                            className="download-queue-icon-btn p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-white/60 hover:text-white transition-colors"
                            title="Show file in folder"
                          >
                            <FolderOpen size={14} />
                          </button>
                        </>
                      )}

                      {/* Queue Priority & Reorder buttons */}
                      {isQueued && queuedCount > 1 && (
                        <div className="flex items-center gap-1 mr-0.5">
                          <button
                            type="button"
                            onClick={() => void handleReorderQueue(dl.id, 'top')}
                            disabled={reorderingId === dl.id || queuePositions.get(dl.id) === 1}
                            className="download-queue-icon-btn p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-white/70 hover:text-white transition-colors disabled:opacity-30"
                            title="Move to top of queue"
                          >
                            <ArrowUpToLine size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleReorderQueue(dl.id, 'up')}
                            disabled={reorderingId === dl.id || queuePositions.get(dl.id) === 1}
                            className="download-queue-icon-btn p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-white/70 hover:text-white transition-colors disabled:opacity-30"
                            title="Move up in queue"
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleReorderQueue(dl.id, 'down')}
                            disabled={reorderingId === dl.id || queuePositions.get(dl.id) === queuedCount}
                            className="download-queue-icon-btn p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-white/70 hover:text-white transition-colors disabled:opacity-30"
                            title="Move down in queue"
                          >
                            <ArrowDown size={12} />
                          </button>
                        </div>
                      )}

                      {/* Pause / Resume button */}
                      {(isDownloading || isPaused || isConnecting || isQueued) && (
                        <button
                          onClick={() => onPauseResume(dl.id)}
                          disabled={pauseResumePendingRef.current.has(dl.id)}
                          className="download-queue-icon-btn p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-white/70 hover:text-white transition-colors disabled:opacity-40"
                          title={isPaused ? 'Resume' : isQueued ? 'Remove from queue (pause)' : 'Pause'}
                        >
                          {isPaused ? <Play size={13} fill="currentColor" /> : <Pause size={13} />}
                        </button>
                      )}

                      {/* Retry button for error */}
                      {isError && (
                        <button
                          onClick={() => handleRetryDownload(dl.id)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold text-red-300 bg-red-500/10 hover:bg-red-500/20 transition-colors"
                          title="Retry download"
                        >
                          <RotateCcw size={12} />
                          <span>Retry</span>
                        </button>
                      )}

                      {/* More Options Dropdown Button (Share & Remove) */}
                      <div className="relative flex items-center">
                        <button
                          id={`dl-btn-${dl.id}`}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            const rect = e.currentTarget.getBoundingClientRect()
                            onRequestRemove(dl.id, {
                              top: rect.top,
                              bottom: rect.bottom,
                              left: rect.left,
                              right: rect.right
                            })
                          }}
                          className="download-queue-icon-btn p-1.5 rounded-lg text-white/40 hover:text-white hover:bg-white/10 transition-colors"
                          title="More Options"
                        >
                          <MoreVertical size={14} />
                        </button>
                        {idx === 0 && <DownloadOptionsGuide />}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Bottom line: Progress Bar (Active downloads + Extracting archives) */}
                {(!isDone || isDownloading || isConnecting || isExtracting) && (
                  <div className="mt-2.5 flex items-center gap-3">
                    <div className="download-queue-progress-track flex-1 h-2 bg-white/10 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-[width] duration-300 ease-out ${
                          isDone ? 'bg-emerald-400' :
                          isError ? 'bg-red-400' :
                          isExtracting ? 'bg-amber-400' :
                          isConnecting ? 'bg-amber-400' :
                          isQueued ? 'bg-sky-400/50' :
                          isPaused ? 'bg-amber-400/70' :
                          'bg-primary'
                        }`}
                        style={{ width: `${Math.max(isExtracting && dl.extractPhase === 'checking' ? 8 : 0, Math.min(100, dl.progress || 0))}%` }}
                      />
                    </div>
                    <span className="download-queue-percent text-[11px] font-semibold text-white/50 w-9 text-right tabular-nums">
                      {Math.max(0, Math.min(100, Math.round(dl.progress || 0)))}%
                    </span>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
export default React.memo(DownloadQueue)
