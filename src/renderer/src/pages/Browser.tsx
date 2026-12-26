import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Check,
  Clapperboard,
  Compass,
  Copy,
  Download,
  ExternalLink,
  Film,
  Globe,
  History,
  Home,
  Loader2,
  Lock,
  Magnet,
  Moon,
  Pin,
  PinOff,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Tv,
  Video as VideoIcon,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
  PictureInPicture2
} from 'lucide-react'
import type {
  AdblockModuleKey,
  BrowserAdblockConfig,
  BrowserContextMatch,
  BrowserFindResult,
  BrowserWorkspaceState,
  DetectedMediaItem
} from '../../../shared/browserTypes'
import {
  ADBLOCK_MODULES_META,
  DEFAULT_ADBLOCK_CONFIG,
  NEW_TAB_URL
} from '../../../shared/browserTypes'
import type { Video } from '../types'
import { useTheme } from '../theme/ThemeContext'
import { BrowserNewTabViews, DownloadPortalCardInfo } from '../components/browser/BrowserNewTabViews'

const KNOWN_DRM_OTT_HOSTS = [
  'netflix.com',
  'primevideo.com',
  'hotstar.com',
  'jiocinema.com',
  'tv.apple.com',
  'play.max.com',
  'max.com',
  'hulu.com',
  'disneyplus.com',
  'sonyliv.com',
  'zee5.com'
]

function getHostLabel(url?: string | null): string {
  if (!url || url === NEW_TAB_URL) return ''
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

function isDrmHost(url?: string | null): boolean {
  const host = getHostLabel(url).toLowerCase()
  if (!host) return false
  return KNOWN_DRM_OTT_HOSTS.some(d => host === d || host.endsWith(`.${d}`))
}

function isVerificationNoticeUrl(url?: string | null): boolean {
  if (!url || url === NEW_TAB_URL) return false
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase()
    const path = parsed.pathname.toLowerCase()
    const isAuthPath = /^\/(login|signin|sign-in|auth)(\/|$)/.test(path)
    return host === 'moctale.in' && isAuthPath
  } catch {
    return false
  }
}

type DrawerMode = 'media' | 'context' | 'shield' | 'history' | null

const DRAWER_PINNED_STORAGE_KEY = 'mycinema_browser_drawer_pinned'
const LAST_CONTEXT_STORAGE_KEY = 'mycinema_browser_last_context'

function loadDrawerPinnedFlag(): boolean {
  try {
    return localStorage.getItem(DRAWER_PINNED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function loadStoredLastContext(): BrowserContextMatch | null {
  try {
    const raw = localStorage.getItem(LAST_CONTEXT_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.title === 'string' && parsed.title.trim()) {
      return parsed as BrowserContextMatch
    }
  } catch {}
  return null
}

interface BrowserProps {
  isActive: boolean
  isObscured: boolean
  isFullscreen?: boolean
  onPlay: (video: Video) => void
  onShowDetail: (video: Video) => void
  onOpenDownloads: () => void
  onWatchlistChange?: () => void
  onWebsiteActiveChange?: (active: boolean) => void
  canReturnToApp?: boolean
  returnToAppLabel?: string
  onReturnToApp?: () => void
}

const Browser: React.FC<BrowserProps> = ({
  isActive,
  isObscured,
  isFullscreen = false,
  onPlay,
  onShowDetail,
  onOpenDownloads,
  onWatchlistChange,
  onWebsiteActiveChange,
  canReturnToApp = false,
  returnToAppLabel,
  onReturnToApp
}) => {
  const { theme, atmosphericStudioEnabled, haloIntensity } = useTheme()
  const isLight = theme === 'light'
  const ambientActive = Boolean(atmosphericStudioEnabled && haloIntensity !== 'stealth')

  const [workspace, setWorkspace] = useState<BrowserWorkspaceState | null>(null)
  const [omniboxText, setOmniboxText] = useState('')
  const [omniboxFocused, setOmniboxFocused] = useState(false)
  const [newTabQuery, setNewTabQuery] = useState('')
  const [drawerByTab, setDrawerByTab] = useState<Record<string, DrawerMode>>({})
  const [isDrawerPinned, setIsDrawerPinned] = useState<boolean>(() => loadDrawerPinnedFlag())
  const [pinnedDrawer, setPinnedDrawer] = useState<DrawerMode>(null)
  const [lastContextMatch, setLastContextMatch] = useState<BrowserContextMatch | null>(() => loadStoredLastContext())
  const [showContextSearch, setShowContextSearch] = useState(false)
  const [contextSearchQuery, setContextSearchQuery] = useState('')
  const [contextSearchResults, setContextSearchResults] = useState<any[]>([])
  const [contextSearching, setContextSearching] = useState(false)
  const [showFindBar, setShowFindBar] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findResult, setFindResult] = useState<BrowserFindResult | null>(null)
  const [downloadSites, setDownloadSites] = useState<DownloadPortalCardInfo[]>([])
  const [resolvingSiteId, setResolvingSiteId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [watchlistSavedMap, setWatchlistSavedMap] = useState<Record<string, boolean>>({})
  const [trailerBusy, setTrailerBusy] = useState(false)
  const [dismissedDrmHosts, setDismissedDrmHosts] = useState<Record<string, boolean>>({})
  const [dismissedVerifyHosts, setDismissedVerifyHosts] = useState<Record<string, boolean>>({})
  const [historyFilter, setHistoryFilter] = useState('')
  const [activeDownloadsCount, setActiveDownloadsCount] = useState(0)
  const [downloadPulse, setDownloadPulse] = useState<{ key: number; label: string } | null>(null)
  const [toastMsg, setToastMsg] = useState<string | null>(null)

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const omniboxRef = useRef<HTMLInputElement | null>(null)
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const activeSubTabIdRef = useRef<string | null>(null)
  const onReturnToAppRef = useRef<(() => void) | undefined>(onReturnToApp)
  onReturnToAppRef.current = onReturnToApp
  const handleSmartBackRef = useRef<() => void>(() => {})
  const lastSentHostStateRef = useRef<string>('')
  const seenDownloadIdsRef = useRef<Set<string> | null>(null)
  const downloadPulseTimerRef = useRef<number | null>(null)

  const triggerDownloadPulse = useCallback((label?: string) => {
    const cleanLabel = (label || 'Download started').trim()
    const key = Date.now()
    setDownloadPulse({ key, label: cleanLabel })
    if (downloadPulseTimerRef.current) {
      window.clearTimeout(downloadPulseTimerRef.current)
    }
    downloadPulseTimerRef.current = window.setTimeout(() => {
      setDownloadPulse(prev => (prev?.key === key ? null : prev))
    }, 3600)
  }, [])

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg)
    window.setTimeout(() => {
      setToastMsg(prev => (prev === msg ? null : prev))
    }, 2400)
  }, [])

  const activeSubTab = useMemo(() => {
    if (!workspace) return null
    return workspace.tabs.find(t => t.id === workspace.activeTabId) || workspace.tabs[0] || null
  }, [workspace])
  activeSubTabIdRef.current = activeSubTab?.id || null

  const activeDrawer: DrawerMode = isDrawerPinned
    ? pinnedDrawer
    : activeSubTab
      ? (drawerByTab[activeSubTab.id] ?? null)
      : null

  const setActiveDrawer = useCallback(
    (updater: DrawerMode | ((prev: DrawerMode) => DrawerMode)) => {
      if (isDrawerPinned) {
        setPinnedDrawer(prev => (typeof updater === 'function' ? updater(prev) : updater))
        return
      }
      const tabId = activeSubTabIdRef.current
      if (!tabId) return
      setDrawerByTab(prev => {
        const current = prev[tabId] ?? null
        const next = typeof updater === 'function' ? updater(current) : updater
        if (next === current) return prev
        if (next === null) {
          const copy = { ...prev }
          delete copy[tabId]
          return copy
        }
        return { ...prev, [tabId]: next }
      })
    },
    [isDrawerPinned]
  )

  const isNewTab = !activeSubTab || activeSubTab.url === NEW_TAB_URL
  const activeHost = getHostLabel(activeSubTab?.url)
  const showDrmBanner = Boolean(
    activeSubTab &&
    !isNewTab &&
    !activeSubTab.error &&
    isDrmHost(activeSubTab.url) &&
    !dismissedDrmHosts[activeHost]
  )
  const showVerifyBanner = Boolean(
    activeSubTab &&
    !isNewTab &&
    !activeSubTab.error &&
    !showDrmBanner &&
    isVerificationNoticeUrl(activeSubTab.url) &&
    !dismissedVerifyHosts[activeHost]
  )

  // Initial state & live subscriptions
  useEffect(() => {
    let mounted = true
    window.api.browserGetState?.().then(state => {
      if (mounted && state) setWorkspace(state)
    }).catch(() => {})

    window.api.getDownloadSites?.().then(sites => {
      if (mounted && Array.isArray(sites)) setDownloadSites(sites)
    }).catch(() => {})

    const refreshDownloads = () => {
      window.api.getActiveDownloads?.().then(list => {
        if (!mounted || !Array.isArray(list)) return
        const activeItems = list.filter(
          d => d.status === 'downloading' || d.status === 'connecting' || d.status === 'queued'
        )
        setActiveDownloadsCount(activeItems.length)
        const activeIds = new Set(activeItems.map(d => String(d.id)))
        if (seenDownloadIdsRef.current === null) {
          seenDownloadIdsRef.current = activeIds
        } else {
          const newlyAdded = activeItems.find(d => !seenDownloadIdsRef.current!.has(String(d.id)))
          seenDownloadIdsRef.current = activeIds
          if (newlyAdded) {
            triggerDownloadPulse(newlyAdded.title || newlyAdded.name || 'Download started')
          }
        }
      }).catch(() => {})
    }
    refreshDownloads()

    const unsubState = window.api.onBrowserStateUpdated?.(state => {
      if (mounted) setWorkspace(state)
    })
    const unsubFind = window.api.onBrowserFindResult?.(payload => {
      if (mounted) {
        setFindResult({
          activeMatchOrdinal: payload.activeMatchOrdinal,
          matches: payload.matches,
          finalUpdate: payload.finalUpdate
        })
      }
    })
    const unsubShortcut = window.api.onBrowserShortcut?.(({ action }) => {
      if (!mounted) return
      if (action === 'focus-omnibox') {
        omniboxRef.current?.focus()
        omniboxRef.current?.select()
      } else if (action === 'open-media') {
        setActiveDrawer('media')
      } else if (action === 'return-to-app') {
        onReturnToAppRef.current?.()
      } else if (action === 'smart-back') {
        handleSmartBackRef.current?.()
      } else if (action === 'toggle-find') {
        setShowFindBar(prev => {
          const next = !prev
          if (next) {
            window.setTimeout(() => {
              findInputRef.current?.focus()
              findInputRef.current?.select()
            }, 30)
          } else if (activeSubTabIdRef.current) {
            void window.api.browserStopFind?.(activeSubTabIdRef.current)
          }
          return next
        })
      }
    })
    const unsubPlayStream = window.api.onBrowserPlayStreamRequest?.(payload => {
      if (!mounted || !payload?.url) return
      onPlay({
        id: -Date.now(),
        title: payload.title || 'Web Stream',
        file_path: payload.url,
        streamUrl: payload.url,
        streamReferrer: payload.referrer,
        type: 'video',
        isExternal: true
      })
    })
    const unsubDl = window.api.onDownloadsChanged?.(refreshDownloads)
    const unsubBrowserDlStart = window.api.onBrowserDownloadStarted?.(payload => {
      if (!mounted) return
      triggerDownloadPulse(payload?.fileName || 'Download started')
    })

    return () => {
      mounted = false
      unsubState?.()
      unsubFind?.()
      unsubShortcut?.()
      unsubPlayStream?.()
      unsubDl?.()
      unsubBrowserDlStart?.()
      if (downloadPulseTimerRef.current) {
        window.clearTimeout(downloadPulseTimerRef.current)
      }
    }
  }, [onPlay, triggerDownloadPulse])

  // Sync omnibox text when switching tabs or navigating (unless user is typing)
  useEffect(() => {
    if (omniboxFocused) return
    if (!activeSubTab || activeSubTab.url === NEW_TAB_URL) {
      setOmniboxText('')
    } else {
      setOmniboxText(activeSubTab.url)
    }
  }, [activeSubTab?.id, activeSubTab?.url, omniboxFocused])

  // Notify App whether an external BrowserView website is actively visible
  const websiteVisible = Boolean(
    isActive && !isObscured && !isNewTab && !activeSubTab?.error
  )
  useEffect(() => {
    onWebsiteActiveChange?.(websiteVisible)
  }, [websiteVisible, onWebsiteActiveChange])

  // Persist whether user wants drawer pinned across tabs
  useEffect(() => {
    try {
      if (isDrawerPinned) {
        localStorage.setItem(DRAWER_PINNED_STORAGE_KEY, '1')
      } else {
        localStorage.removeItem(DRAWER_PINNED_STORAGE_KEY)
      }
    } catch {}
  }, [isDrawerPinned])

  // Reset inline title search when switching tabs
  useEffect(() => {
    setShowContextSearch(false)
    setContextSearchResults([])
  }, [activeSubTab?.id])

  // Persist last matched title for pinned-drawer fallback
  useEffect(() => {
    const current = activeSubTab?.contextMatch
    if (!current) return
    setLastContextMatch(current)
    try {
      localStorage.setItem(LAST_CONTEXT_STORAGE_KEY, JSON.stringify(current))
    } catch {}
  }, [activeSubTab?.contextMatch])

  // Sync BrowserView bounds & visibility with main process (deduplicated to avoid flicker)
  const syncViewportBounds = useCallback(() => {
    const el = viewportRef.current
    const canShow = Boolean(
      isActive &&
      !isObscured &&
      activeSubTab &&
      activeSubTab.url !== NEW_TAB_URL &&
      !activeSubTab.error &&
      el
    )
    if (!canShow || !el) {
      const sig = `${isActive}|0|0|0|0|0`
      if (lastSentHostStateRef.current !== sig) {
        lastSentHostStateRef.current = sig
        void window.api.browserSetHostState?.({ tabActive: isActive, visible: false })
      }
      return
    }
    const rect = el.getBoundingClientRect()
    const bounds = {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    }
    const visible = bounds.width > 40 && bounds.height > 40
    const sig = `${isActive}|${visible ? 1 : 0}|${bounds.x}|${bounds.y}|${bounds.width}|${bounds.height}`
    if (lastSentHostStateRef.current === sig) return
    lastSentHostStateRef.current = sig
    void window.api.browserSetHostState?.({
      tabActive: isActive,
      visible,
      bounds
    })
  }, [isActive, isObscured, activeSubTab?.id, activeSubTab?.url, activeSubTab?.error])

  useLayoutEffect(() => {
    syncViewportBounds()
  }, [syncViewportBounds, activeDrawer, showFindBar, showDrmBanner, showVerifyBanner, isNewTab])

  useEffect(() => {
    syncViewportBounds()
    const el = viewportRef.current
    if (!el) return
    const observer = new ResizeObserver(() => syncViewportBounds())
    observer.observe(el)
    window.addEventListener('resize', syncViewportBounds)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', syncViewportBounds)
    }
  }, [syncViewportBounds, activeDrawer, showFindBar, showDrmBanner, showVerifyBanner])

  // Always detach BrowserView when leaving Browser page
  useEffect(() => {
    return () => {
      lastSentHostStateRef.current = ''
      void window.api.browserSetHostState?.({ tabActive: false, visible: false })
    }
  }, [])

  // Keyboard shortcuts when focus is in React shell
  useEffect(() => {
    if (!isActive || isObscured) return
    const onKeyDown = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (ctrl && !e.shiftKey && key === 't') {
        e.preventDefault()
        void window.api.browserCreateTab?.({ url: NEW_TAB_URL, activate: true })
      } else if (ctrl && e.shiftKey && key === 't') {
        e.preventDefault()
        void window.api.browserReopenClosedTab?.()
      } else if (ctrl && !e.shiftKey && key === 'w' && activeSubTab) {
        e.preventDefault()
        void window.api.browserCloseTab?.(activeSubTab.id)
      } else if (ctrl && key === 'l') {
        e.preventDefault()
        omniboxRef.current?.focus()
        omniboxRef.current?.select()
      } else if (ctrl && key === 'f') {
        e.preventDefault()
        setShowFindBar(true)
        window.setTimeout(() => {
          findInputRef.current?.focus()
          findInputRef.current?.select()
        }, 30)
      } else if (e.key === 'Escape' && showFindBar && activeSubTab) {
        setShowFindBar(false)
        void window.api.browserStopFind?.(activeSubTab.id)
      }
    }
    let lastMouseNavAt = 0
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return
      e.preventDefault()
      e.stopPropagation()
      const now = Date.now()
      if (now - lastMouseNavAt < 180) return
      lastMouseNavAt = now
      if (e.button === 3) {
        handleSmartBackRef.current()
      } else if (e.button === 4 && activeSubTab) {
        void window.api.browserGoForward?.(activeSubTab.id)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mousedown', onMouseDown, true)
    window.addEventListener('mouseup', onMouseUp, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mousedown', onMouseDown, true)
      window.removeEventListener('mouseup', onMouseUp, true)
    }
  }, [isActive, isObscured, activeSubTab, showFindBar])

  const handleSmartBack = useCallback(() => {
    if (!activeSubTab) return
    if (activeSubTab.canGoBack) {
      void window.api.browserGoBack?.(activeSubTab.id)
    } else if (canReturnToApp && onReturnToApp) {
      onReturnToApp()
    } else if (!isNewTab) {
      void window.api.browserNavigate?.({ tabId: activeSubTab.id, input: NEW_TAB_URL })
    }
  }, [activeSubTab, canReturnToApp, onReturnToApp, isNewTab])
  handleSmartBackRef.current = handleSmartBack

  const handleNavigate = (input: string, opts?: { autoSearch?: string; mediaContext?: any }) => {
    if (!activeSubTab) return
    const trimmed = input.trim()
    if (!trimmed) return
    setOmniboxFocused(false)
    omniboxRef.current?.blur()
    void window.api.browserNavigate?.({
      tabId: activeSubTab.id,
      input: trimmed,
      autoSearch: opts?.autoSearch,
      mediaContext: opts?.mediaContext
    })
  }

  const handleOpenDownloadSite = async (site: DownloadPortalCardInfo, overrideQuery?: string) => {
    if (resolvingSiteId) return
    setResolvingSiteId(site.id)
    const query = (overrideQuery !== undefined ? overrideQuery : newTabQuery).trim()
    let targetUrl = site.domain || site.portalUrl
    try {
      const resolved = await window.api.resolveDownloadSiteUrl(site.id, query || '', null)
      targetUrl = query ? resolved.searchUrl : resolved.domain
      void window.api.getDownloadSites?.().then(sites => {
        if (Array.isArray(sites)) setDownloadSites(sites)
      }).catch(() => {})
    } catch {
      if (!targetUrl) {
        showToast(`Could not resolve ${site.name} mirror right now.`)
        setResolvingSiteId(null)
        return
      }
      showToast(`Using fallback link for ${site.name}`)
    }

    try {
      const mediaContext = query ? { title: query } : undefined
      if (activeSubTab && activeSubTab.url === NEW_TAB_URL) {
        await window.api.browserNavigate?.({
          tabId: activeSubTab.id,
          input: targetUrl,
          autoSearch: query || undefined,
          mediaContext
        })
      } else {
        await window.api.browserCreateTab?.({
          url: targetUrl,
          title: query ? `${query} — ${site.name}` : site.name,
          autoSearch: query || undefined,
          mediaContext,
          activate: true
        })
      }
      if (query) setNewTabQuery('')
    } finally {
      setResolvingSiteId(null)
    }
  }

  const handleRefreshDownloadSite = async (e: React.MouseEvent, siteId: string) => {
    e.stopPropagation()
    if (resolvingSiteId) return
    setResolvingSiteId(siteId)
    try {
      await window.api.refreshDownloadSiteDomain(siteId)
      const updated = await window.api.getDownloadSites()
      if (Array.isArray(updated)) setDownloadSites(updated)
      showToast('Mirror link refreshed')
    } catch {
      showToast('Mirror refresh failed')
    } finally {
      setResolvingSiteId(null)
    }
  }

  const handlePlayDetectedInMpv = (item: DetectedMediaItem) => {
    if (item.kind === 'magnet') {
      onPlay({
        id: -Date.now(),
        title: item.label || activeSubTab?.title || 'Magnet Stream',
        file_path: '',
        sourceMagnet: item.url,
        type: 'movie',
        isExternal: true
      })
      return
    }
    onPlay({
      id: -Date.now(),
      title: activeSubTab?.contextMatch?.title || item.label || activeSubTab?.title || 'Web Stream',
      file_path: item.url,
      streamUrl: item.url,
      streamReferrer: item.referrer || activeSubTab?.url,
      type: 'video',
      isExternal: true
    })
  }

  const handleDownloadDetected = async (item: DetectedMediaItem) => {
    if (!activeSubTab) return
    const ok = await window.api.browserDownloadDetected?.({
      tabId: activeSubTab.id,
      url: item.url,
      label: item.label
    })
    showToast(ok ? 'Added to MyCinema Downloads' : 'Could not start download')
  }

  const handleCopyText = (id: string, text: string) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedId(id)
      window.setTimeout(() => setCopiedId(prev => (prev === id ? null : prev)), 1500)
    }).catch(() => {})
  }

  const handleAddMatchToWatchlist = async (match: BrowserContextMatch, priority: 'asap' | 'weekend' | 'someday') => {
    try {
      if (match.inLibrary && match.localVideo?.id) {
        await window.api.addLocalToWatchlist(match.localVideo.id, match.mediaType || 'movie', priority)
      } else if (match.tmdbId) {
        await window.api.addToWatchlistExternal({
          tmdb_id: match.tmdbId,
          title: match.title,
          type: match.mediaType || 'movie',
          poster_path: match.posterPath,
          backdrop_path: match.backdropPath,
          overview: match.overview,
          vote_average: match.voteAverage,
          release_year: match.year,
          priority
        })
      }
      setWatchlistSavedMap(prev => ({ ...prev, [`${match.tmdbId || match.title}`]: true }))
      onWatchlistChange?.()
      showToast(`Added "${match.title}" to Watchlist (${priority.toUpperCase()})`)
    } catch {
      showToast('Failed to update Watchlist')
    }
  }

  const handleOpenMatchDetail = (match: BrowserContextMatch) => {
    if (match.inLibrary && match.localVideo) {
      onShowDetail(match.localVideo)
      return
    }
    onShowDetail({
      id: -Math.abs(match.tmdbId || Date.now()),
      title: match.title,
      file_path: '',
      type: match.mediaType === 'series' ? 'series' : 'movie',
      tmdb_id: match.tmdbId || undefined,
      imdb_id: match.imdbId || undefined,
      poster_path: match.posterPath || undefined,
      backdrop_path: match.backdropPath || undefined,
      overview: match.overview || undefined,
      vote_average: match.voteAverage || undefined,
      release_year: match.year || undefined,
      isExternal: true
    })
  }

  const openResearchUrlInBrowserTab = async (url: string, title: string, match: BrowserContextMatch) => {
    await window.api.browserCreateTab?.({
      url,
      title,
      mediaContext: {
        title: match.title,
        tmdbId: match.tmdbId || undefined,
        mediaType: match.mediaType,
        year: match.year || undefined
      },
      activate: true
    })
  }

  const handleOpenMatchTrailer = async (match: BrowserContextMatch) => {
    if (trailerBusy) return
    setTrailerBusy(true)
    try {
      const tr = await window.api.getTmdbTrailer?.({
        tmdbId: match.tmdbId || null,
        title: match.title,
        type: match.mediaType === 'series' ? 'series' : 'movie',
        year: match.year || null
      })
      const url = tr?.key
        ? `https://www.youtube.com/watch?v=${encodeURIComponent(tr.key)}`
        : `https://www.youtube.com/results?search_query=${encodeURIComponent(`${match.title} ${match.year || ''} official trailer`.trim())}`
      await openResearchUrlInBrowserTab(url, `${match.title} — Trailer`, match)
    } catch {
      const fallbackUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(`${match.title} ${match.year || ''} official trailer`.trim())}`
      await openResearchUrlInBrowserTab(fallbackUrl, `${match.title} — Trailer`, match)
    } finally {
      setTrailerBusy(false)
    }
  }

  const handleOpenMatchMoctale = (match: BrowserContextMatch) => {
    const slug = match.title
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
    const url = `https://www.moctale.in/content/${slug}${match.year ? `-${match.year}` : ''}`
    void openResearchUrlInBrowserTab(url, `${match.title} — Moctale`, match)
  }

  const handleOpenMatchGoogle = (match: BrowserContextMatch) => {
    const query = encodeURIComponent(`${match.title} ${match.year || ''}`.trim())
    void openResearchUrlInBrowserTab(`https://www.google.com/search?q=${query}`, `${match.title} — Search`, match)
  }

  const handleOpenMatchLetterboxd = (match: BrowserContextMatch) => {
    let url: string
    if (match.mediaType !== 'series' && match.tmdbId) {
      url = `https://letterboxd.com/tmdb/${match.tmdbId}/`
    } else if (match.imdbId) {
      url = `https://letterboxd.com/imdb/${match.imdbId}/`
    } else {
      const query = encodeURIComponent(`${match.title} ${match.year || ''}`.trim())
      url = `https://letterboxd.com/search/films/${query}/`
    }
    void openResearchUrlInBrowserTab(url, `${match.title} — Letterboxd`, match)
  }

  const handleAddShortcut = async (title: string, url: string): Promise<boolean> => {
    const ok = await window.api.browserAddShortcut?.({ title, url })
    if (ok) showToast('Shortcut pinned')
    return Boolean(ok)
  }

  const filteredHistory = useMemo(() => {
    const list = workspace?.history || []
    const q = historyFilter.trim().toLowerCase()
    if (!q) return list
    return list.filter(h => h.title.toLowerCase().includes(q) || h.url.toLowerCase().includes(q))
  }, [workspace?.history, historyFilter])

  const surfaceBg = ambientActive
    ? isLight
      ? 'bg-transparent text-slate-900 border-slate-200/70'
      : 'bg-transparent text-white border-white/10'
    : isLight
      ? 'bg-background/95 text-slate-900 border-slate-200'
      : 'bg-background/85 text-white border-white/10'
  const barBg = ambientActive
    ? isLight
      ? 'bg-white/55 backdrop-blur-xl border-slate-200/70 text-slate-900'
      : 'bg-[#0a0e18]/45 backdrop-blur-xl border-white/10 text-white'
    : isLight
      ? 'bg-white/95 border-slate-200 text-slate-900'
      : 'bg-[#10141f]/95 backdrop-blur-xl border-white/10 text-white'
  const mutedText = isLight ? 'text-slate-500' : 'text-white/50'
  const cardBg = ambientActive
    ? isLight
      ? 'bg-white/65 backdrop-blur-xl border-slate-200/75 hover:bg-white/80 hover:border-slate-300 shadow-sm text-slate-900'
      : 'bg-white/[0.05] backdrop-blur-xl border-white/[0.12] hover:bg-white/[0.09] hover:border-white/25 text-white'
    : isLight
      ? 'bg-white border-slate-200 hover:border-slate-300 shadow-sm text-slate-900'
      : 'bg-white/[0.04] border-white/10 hover:bg-white/[0.07] hover:border-white/20 text-white'

  const contextMatch = activeSubTab?.contextMatch || null
  const displayedContextMatch = contextMatch || (isDrawerPinned ? lastContextMatch : null)
  const detectedMedia = activeSubTab?.detectedMedia || []

  const handleManualContextSearch = async (e: React.FormEvent) => {
    e.preventDefault()
    const q = contextSearchQuery.trim()
    if (!q || contextSearching) return
    setContextSearching(true)
    try {
      const results = await window.api.searchTMDB?.(q)
      setContextSearchResults(Array.isArray(results) ? results.slice(0, 6) : [])
    } catch {
      setContextSearchResults([])
    } finally {
      setContextSearching(false)
    }
  }

  const handleSelectManualTmdbMatch = async (item: any) => {
    if (!activeSubTab) return
    const title = item.title || item.name || ''
    if (!title) return
    const releaseDate = String(item.release_date || item.first_air_date || '')
    const year = /^\d{4}/.test(releaseDate) ? Number(releaseDate.slice(0, 4)) : null
    const mediaType: 'movie' | 'series' =
      item.media_type === 'tv' || item.type === 'series' ? 'series' : 'movie'
    const posterPath = item.poster_path
      ? item.poster_path.startsWith('http')
        ? item.poster_path
        : `https://image.tmdb.org/t/p/w342${item.poster_path}`
      : null
    const backdropPath = item.backdrop_path
      ? item.backdrop_path.startsWith('http')
        ? item.backdrop_path
        : `https://image.tmdb.org/t/p/w780${item.backdrop_path}`
      : null
    const match: BrowserContextMatch = {
      query: title,
      title,
      year,
      mediaType,
      tmdbId: Number(item.id || item.tmdb_id || 0) || null,
      posterPath,
      backdropPath,
      overview: item.overview || null,
      voteAverage: typeof item.vote_average === 'number' ? item.vote_average : null,
      inLibrary: false,
      localVideo: null,
      inWatchlist: false,
      sourceUrl: activeSubTab.url,
      resolvedAt: Date.now()
    }
    await window.api.browserSetContextMatch?.({ tabId: activeSubTab.id, match })
    setShowContextSearch(false)
    setContextSearchResults([])
    setContextSearchQuery('')
  }
  const adblockConfig: BrowserAdblockConfig = workspace?.adblockConfig || DEFAULT_ADBLOCK_CONFIG
  const enabledShieldCount = ADBLOCK_MODULES_META.filter(m => adblockConfig[m.key]).length

  const handleToggleAdblockModule = async (key: AdblockModuleKey) => {
    const nextVal = !adblockConfig[key]
    const meta = ADBLOCK_MODULES_META.find(m => m.key === key)
    await window.api.browserSetAdblockConfig?.({
      config: { [key]: nextVal },
      reloadActive: !isNewTab
    })
    showToast(`${meta?.name || key} ${nextVal ? 'enabled' : 'disabled'}${!isNewTab ? ' · Reloading' : ''}`)
  }

  const handleEnableAllAdblockers = async () => {
    await window.api.browserSetAdblockConfig?.({
      config: { ...DEFAULT_ADBLOCK_CONFIG },
      reloadActive: !isNewTab
    })
    showToast('All 4 AdBlocker shields enabled')
  }

  return (
    <div className={`flex flex-col h-full w-full overflow-hidden select-none ${surfaceBg}`}>
      {/* ─── 1. Chrome-Style Adaptive Sub-Tab Strip ─── */}
      <div className={`flex items-center gap-1.5 px-3 pt-2 pb-1.5 border-b ${barBg} ${isFullscreen ? 'pr-32' : 'pr-14'}`}>
        <div className="flex items-center gap-1 flex-1 min-w-0">
          <div className="flex items-center gap-1 min-w-0 overflow-x-auto scrollbar-hide">
            {(workspace?.tabs || []).map(tab => {
              const isTabActive = tab.id === activeSubTab?.id
              return (
                <div
                  key={tab.id}
                  onClick={() => void window.api.browserSwitchTab?.(tab.id)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    void window.api.browserShowTabContextMenu?.(tab.id)
                  }}
                  onMouseDown={(e) => {
                    if (e.button === 1) {
                      e.preventDefault()
                      void window.api.browserCloseTab?.(tab.id)
                    }
                  }}
                  title={`${tab.title}${tab.isMuted ? ' (Muted)' : ''}${tab.hibernated ? ' (Sleeping to save memory)' : ''} · Right-click for options`}
                  className={`group relative flex items-center h-8 rounded-lg border text-xs cursor-pointer transition-all overflow-hidden ${
                    tab.isPinned
                      ? 'w-9 justify-center px-1.5 shrink-0 gap-1'
                      : 'w-[210px] shrink min-w-[48px] max-w-[210px] px-2.5 gap-1.5'
                  } ${
                    isTabActive
                      ? isLight
                        ? 'bg-slate-100 border-slate-300 text-slate-900 font-semibold shadow-sm'
                        : 'bg-white/10 border-white/20 text-white font-semibold shadow-sm'
                      : isLight
                        ? 'bg-transparent border-transparent text-slate-500 hover:bg-slate-100/70'
                        : 'bg-transparent border-transparent text-white/50 hover:bg-white/[0.05] hover:text-white/85'
                  } ${tab.hibernated ? 'opacity-65' : ''}`}
                >
                  {tab.loading ? (
                    <Loader2 size={13} className="animate-spin text-primary shrink-0" />
                  ) : tab.favicon ? (
                    <img
                      src={tab.favicon}
                      alt=""
                      className={`h-3.5 w-3.5 rounded-sm object-contain shrink-0 ${tab.hibernated ? 'opacity-60' : ''}`}
                    />
                  ) : tab.hibernated ? (
                    <Moon size={12} className="text-sky-400 shrink-0" />
                  ) : (
                    <Compass size={13} className="opacity-65 shrink-0" />
                  )}

                  {!tab.isPinned && (
                    <span className="truncate flex-1 min-w-0 text-[11.5px]">{tab.title || 'New Tab'}</span>
                  )}

                  {tab.isMuted ? (
                    <VolumeX size={11} className="text-amber-400 shrink-0" />
                  ) : tab.isAudioPlaying ? (
                    <Volume2 size={11} className="text-emerald-400 shrink-0 animate-pulse" />
                  ) : null}

                  {tab.isPinned && (
                    <span className="h-1.5 w-1.5 rounded-full bg-primary/80 shrink-0" />
                  )}

                  {!tab.isPinned && (
                    <button
                      type="button"
                      aria-label="Close tab"
                      onClick={(e) => {
                        e.stopPropagation()
                        void window.api.browserCloseTab?.(tab.id)
                      }}
                      className={`${
                        isTabActive ? 'flex' : 'hidden group-hover:flex'
                      } shrink-0 p-0.5 rounded opacity-65 hover:opacity-100 transition-opacity ${
                        isLight ? 'hover:bg-slate-200' : 'hover:bg-white/15'
                      }`}
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>

          <button
            type="button"
            title="New Tab (Ctrl+T)"
            onClick={() => void window.api.browserCreateTab?.({ url: NEW_TAB_URL, activate: true })}
            className={`flex h-7 w-7 items-center justify-center rounded-lg border transition-colors shrink-0 ${
              isLight
                ? 'border-slate-200 text-slate-600 hover:bg-slate-100'
                : 'border-white/10 text-white/60 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Plus size={14} />
          </button>

          {workspace?.canReopenClosed && (
            <button
              type="button"
              title="Reopen Closed Tab (Ctrl+Shift+T)"
              onClick={() => void window.api.browserReopenClosedTab?.()}
              className={`flex h-7 w-7 items-center justify-center rounded-lg border transition-colors shrink-0 ${
                isLight
                  ? 'border-slate-200 text-slate-600 hover:bg-slate-100'
                  : 'border-white/10 text-white/60 hover:bg-white/10 hover:text-white'
              }`}
            >
              <RotateCcw size={12} />
            </button>
          )}
        </div>

        {/* Memory, Cute Download Started Pulse, Toast & Downloads pills */}
        <div className="flex items-center gap-1.5 shrink-0">
          {downloadPulse && (
            <button
              type="button"
              onClick={onOpenDownloads}
              title="Click to open Downloads"
              className={`group relative overflow-hidden flex items-center gap-2 h-7 pl-2 pr-3 rounded-full border text-[11px] font-bold shadow-lg transition-all animate-[pulse_1.4s_ease-in-out_2] ${
                isLight
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800 shadow-emerald-500/10'
                  : 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200 shadow-emerald-500/20'
              }`}
            >
              <span className="relative flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-white shrink-0">
                <span className="absolute inset-0 rounded-full bg-emerald-400 animate-ping opacity-60" />
                <Download size={9} className="relative animate-bounce" />
              </span>
              <span className="uppercase tracking-wider text-[9.5px] font-black opacity-80">Started</span>
              <span className="max-w-[135px] truncate">{downloadPulse.label}</span>
              <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-emerald-400 to-transparent animate-pulse" />
            </button>
          )}
          {toastMsg && !downloadPulse && (
            <span className="px-2.5 py-1 rounded-lg bg-primary/20 border border-primary/40 text-primary text-[11px] font-bold truncate max-w-[200px]">
              {toastMsg}
            </span>
          )}
          {activeDownloadsCount > 0 && (
            <button
              type="button"
              onClick={onOpenDownloads}
              title="View active downloads"
              className={`flex items-center gap-1.5 h-7 px-2.5 rounded-lg border text-[11px] font-bold transition-all duration-300 ${
                downloadPulse
                  ? 'scale-105 ring-2 ring-emerald-400/50 border-emerald-400/60 bg-emerald-500/20 text-emerald-300'
                  : isLight
                    ? 'border-cyan-300 bg-cyan-50 text-cyan-700 hover:bg-cyan-100'
                    : 'border-cyan-500/30 bg-cyan-500/15 text-cyan-400 hover:bg-cyan-500/25'
              }`}
            >
              <Download size={12} className="animate-bounce" />
              <span>{activeDownloadsCount}</span>
            </button>
          )}
          <div
            title={`${workspace?.liveViewCount || 0} active web renderers in memory (auto-sleeps idle tabs)`}
            className={`hidden sm:flex items-center gap-1 h-7 px-2 rounded-lg border text-[10px] font-bold ${
              isLight
                ? 'border-slate-200 bg-slate-100 text-slate-500'
                : 'border-white/10 bg-white/[0.04] text-white/45'
            }`}
          >
            <span>{workspace?.liveViewCount ?? 0}/5 RAM</span>
          </div>
        </div>
      </div>

      {/* ─── 2. Navigation, Omnibox & Cinema Intelligence Bar ─── */}
      <div className={`flex items-center gap-2 px-3 py-2 border-b ${barBg}`}>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={isNewTab && !(canReturnToApp && onReturnToApp)}
            onClick={handleSmartBack}
            title={
              activeSubTab?.canGoBack
                ? 'Back (Alt+Left)'
                : canReturnToApp
                  ? `Back to ${returnToAppLabel || 'previous page'} (Alt+Left)`
                  : !isNewTab
                    ? 'Back to Browser Home (Alt+Left)'
                    : 'Back (Alt+Left)'
            }
            className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-white/10 disabled:opacity-30 transition-colors"
          >
            <ArrowLeft size={15} />
          </button>
          <button
            type="button"
            disabled={!activeSubTab?.canGoForward}
            onClick={() => activeSubTab && void window.api.browserGoForward?.(activeSubTab.id)}
            title="Forward (Alt+Right)"
            className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-white/10 disabled:opacity-30 transition-colors"
          >
            <ArrowRight size={15} />
          </button>
          <button
            type="button"
            disabled={isNewTab}
            onClick={() => {
              if (!activeSubTab) return
              if (activeSubTab.loading) void window.api.browserStop?.(activeSubTab.id)
              else void window.api.browserReload?.(activeSubTab.id)
            }}
            title={activeSubTab?.loading ? 'Stop' : 'Reload (Ctrl+R)'}
            className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-white/10 disabled:opacity-30 transition-colors"
          >
            {activeSubTab?.loading ? <X size={15} /> : <RefreshCw size={14} />}
          </button>
          <button
            type="button"
            disabled={isNewTab}
            onClick={() => activeSubTab && void window.api.browserNavigate?.({ tabId: activeSubTab.id, input: NEW_TAB_URL })}
            title="Cinema New Tab Home"
            className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-white/10 disabled:opacity-35 transition-colors"
          >
            <Home size={14} />
          </button>
        </div>

        {/* Omnibox */}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            handleNavigate(omniboxText)
          }}
          className={`flex-1 flex items-center gap-2 h-8 px-3 rounded-xl border transition-all ${
            omniboxFocused
              ? 'border-primary/60 ring-2 ring-primary/20'
              : isLight
                ? 'border-slate-200 bg-slate-100/80'
                : 'border-white/10 bg-white/[0.05]'
          }`}
        >
          {isNewTab ? (
            <Search size={13} className={`${mutedText} shrink-0`} />
          ) : activeSubTab?.url?.startsWith('https://') ? (
            <Lock size={12} className="text-emerald-400 shrink-0" />
          ) : (
            <Globe size={12} className={`${mutedText} shrink-0`} />
          )}
          <input
            ref={omniboxRef}
            type="text"
            value={omniboxText}
            onFocus={(e) => {
              setOmniboxFocused(true)
              e.currentTarget.select()
            }}
            onBlur={() => setOmniboxFocused(false)}
            onChange={(e) => setOmniboxText(e.target.value)}
            placeholder={
              isNewTab
                ? 'Enter URL or paste a magnet/stream link (Ctrl+L)...'
                : 'Search web, enter URL, or paste a magnet/stream link (Ctrl+L)...'
            }
            className="w-full bg-transparent text-xs font-medium outline-none placeholder:opacity-50"
          />
          {omniboxText && omniboxFocused && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault()
                setOmniboxText('')
              }}
              className="opacity-50 hover:opacity-100"
            >
              <X size={12} />
            </button>
          )}
        </form>

        {/* Cinema Intelligence & Action Pills */}
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Context Match Pill (shows match on this page, or subtle Title Intelligence trigger) */}
          {displayedContextMatch ? (
            <button
              type="button"
              onClick={() => setActiveDrawer(prev => (prev === 'context' ? null : 'context'))}
              title={`Title Intelligence: ${displayedContextMatch.title}`}
              className={`flex items-center gap-1.5 h-8 px-2.5 rounded-xl border text-[11px] font-bold transition-all ${
                activeDrawer === 'context'
                  ? 'border-primary bg-primary text-white shadow-sm'
                  : displayedContextMatch.inLibrary
                    ? isLight
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                      : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25'
                    : isLight
                      ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                      : 'border-amber-500/35 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
              }`}
            >
              <Sparkles size={12} />
              <span className="max-w-[130px] truncate">{displayedContextMatch.title}</span>
              {displayedContextMatch.inLibrary && (
                <span className={`rounded px-1 py-0.5 text-[9px] uppercase ${
                  activeDrawer === 'context'
                    ? 'bg-white/20 text-white'
                    : isLight
                      ? 'bg-emerald-200/70 text-emerald-800'
                      : 'bg-emerald-500/25'
                }`}>
                  In Library
                </span>
              )}
            </button>
          ) : !isNewTab && (
            <button
              type="button"
              onClick={() => setActiveDrawer(prev => (prev === 'context' ? null : 'context'))}
              title="Open Title Intelligence (Search or identify movie/series for this page)"
              className={`flex items-center gap-1.5 h-8 px-2.5 rounded-xl border text-[11px] font-bold transition-all ${
                activeDrawer === 'context'
                  ? 'border-primary bg-primary text-white'
                  : isLight
                    ? 'border-slate-200 text-slate-600 hover:bg-slate-100'
                    : 'border-white/10 text-white/60 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Sparkles size={12} />
              <span className="hidden md:inline">Title Match</span>
            </button>
          )}

          {/* Contextual Stream Pill (only appears quietly when streams/magnets exist on the page) */}
          {(detectedMedia.length > 0 || activeDrawer === 'media') && !isNewTab && (
            <button
              type="button"
              onClick={() => {
                if (activeSubTab) void window.api.browserRescanMedia?.(activeSubTab.id)
                setActiveDrawer(prev => (prev === 'media' ? null : 'media'))
              }}
              title={`${detectedMedia.length} playable stream${detectedMedia.length === 1 ? '' : 's'} detected on this page`}
              className={`flex items-center gap-1 h-8 px-2 rounded-xl border text-[11px] font-bold transition-all ${
                activeDrawer === 'media'
                  ? 'border-cyan-400 bg-cyan-500 text-slate-950 shadow-sm'
                  : isLight
                    ? 'border-cyan-300 bg-cyan-50 text-cyan-800 hover:bg-cyan-100'
                    : 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25'
              }`}
            >
              <VideoIcon size={12} />
              <span className="tabular-nums">{detectedMedia.length}</span>
            </button>
          )}

          {/* Adblock Shield Pill */}
          <button
            type="button"
            onClick={() => setActiveDrawer(prev => (prev === 'shield' ? null : 'shield'))}
            title={`Adblock Shields (${enabledShieldCount}/4 active) · ${activeSubTab?.blockedCount ?? 0} blocked`}
            className={`flex items-center gap-1.5 h-8 px-2.5 rounded-xl border text-[11px] font-bold transition-all ${
              activeDrawer === 'shield'
                ? 'border-primary bg-primary text-white'
                : activeSubTab?.shieldPaused || enabledShieldCount === 0
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-400'
                  : isLight
                    ? 'border-slate-200 text-slate-700 hover:bg-slate-100'
                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
            }`}
          >
            {activeSubTab?.shieldPaused || enabledShieldCount === 0 ? (
              <ShieldAlert size={13} />
            ) : (
              <ShieldCheck size={13} className={activeDrawer === 'shield' ? 'text-white' : 'text-emerald-400'} />
            )}
            <span className="tabular-nums">{activeSubTab?.blockedCount ?? 0}</span>
            <span className={`text-[9px] px-1 py-0.2 rounded font-black ${
              activeDrawer === 'shield' ? 'bg-white/20 text-white' : 'bg-black/20 opacity-80'
            }`}>
              {enabledShieldCount}/4
            </span>
          </button>

          {/* History */}
          <button
            type="button"
            onClick={() => setActiveDrawer(prev => (prev === 'history' ? null : 'history'))}
            title="Browsing History"
            className={`flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
              activeDrawer === 'history'
                ? 'border-primary bg-primary text-white'
                : isLight
                  ? 'border-slate-200 text-slate-600 hover:bg-slate-100'
                  : 'border-white/10 text-white/60 hover:bg-white/10 hover:text-white'
            }`}
          >
            <History size={14} />
          </button>

          {/* Pin Tab */}
          {activeSubTab && (
            <button
              type="button"
              onClick={() => void window.api.browserTogglePin?.(activeSubTab.id)}
              title={activeSubTab.isPinned ? 'Unpin Tab' : 'Pin Tab (keeps tab awake)'}
              className={`flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
                activeSubTab.isPinned
                  ? 'border-primary/40 bg-primary/15 text-primary'
                  : isLight
                    ? 'border-slate-200 text-slate-600 hover:bg-slate-100'
                    : 'border-white/10 text-white/60 hover:bg-white/10 hover:text-white'
              }`}
            >
              {activeSubTab.isPinned ? <PinOff size={13} /> : <Pin size={13} />}
            </button>
          )}

          {/* Find in Page */}
          {!isNewTab && (
            <button
              type="button"
              onClick={() => {
                setShowFindBar(prev => {
                  const next = !prev
                  if (next) {
                    window.setTimeout(() => findInputRef.current?.focus(), 30)
                  } else if (activeSubTab) {
                    void window.api.browserStopFind?.(activeSubTab.id)
                  }
                  return next
                })
              }}
              title="Find in Page (Ctrl+F)"
              className={`flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
                showFindBar
                  ? 'border-primary bg-primary text-white'
                  : isLight
                    ? 'border-slate-200 text-slate-600 hover:bg-slate-100'
                    : 'border-white/10 text-white/60 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Search size={13} />
            </button>
          )}

          {/* Pop Out & Open in Chrome */}
          {!isNewTab && activeSubTab && (
            <>
              <button
                type="button"
                onClick={() => void window.api.browserPopOutTab?.(activeSubTab.id)}
                title="Pop out to standalone MyCinema window"
                className={`flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
                  isLight
                    ? 'border-slate-200 text-slate-600 hover:bg-slate-100'
                    : 'border-white/10 text-white/60 hover:bg-white/10 hover:text-white'
                }`}
              >
                <PictureInPicture2 size={13} />
              </button>
              <button
                type="button"
                onClick={() => void window.api.browserOpenExternalTab?.(activeSubTab.id)}
                title="Open in Default Browser (Chrome/Edge)"
                className={`flex h-8 items-center gap-1 px-2.5 rounded-xl border text-[11px] font-bold transition-colors ${
                  isLight
                    ? 'border-slate-200 text-slate-700 hover:bg-slate-100'
                    : 'border-white/10 text-white/70 hover:bg-white/10 hover:text-white'
                }`}
              >
                <ExternalLink size={12} />
                <span className="hidden lg:inline">Browser</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* ─── Optional Find-in-Page Bar (React chrome, never occluded) ─── */}
      {showFindBar && !isNewTab && activeSubTab && (
        <div className={`flex items-center justify-end gap-2 px-4 py-1.5 border-b text-xs ${barBg}`}>
          <input
            ref={findInputRef}
            type="text"
            value={findQuery}
            onChange={(e) => {
              const val = e.target.value
              setFindQuery(val)
              void window.api.browserFindInPage?.({ tabId: activeSubTab.id, text: val, forward: true, findNext: false })
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void window.api.browserFindInPage?.({
                  tabId: activeSubTab.id,
                  text: findQuery,
                  forward: !e.shiftKey,
                  findNext: true
                })
              }
            }}
            placeholder="Find on page..."
            className={`w-60 h-7 px-2.5 rounded-lg border text-xs outline-none ${
              isLight ? 'border-slate-300 bg-white' : 'border-white/15 bg-white/5'
            }`}
          />
          {findQuery && findResult && (
            <span className={`text-[11px] tabular-nums ${mutedText}`}>
              {findResult.matches > 0 ? `${findResult.activeMatchOrdinal}/${findResult.matches}` : '0/0'}
            </span>
          )}
          <button
            type="button"
            onClick={() => void window.api.browserFindInPage?.({ tabId: activeSubTab.id, text: findQuery, forward: false, findNext: true })}
            className="px-2 py-1 rounded hover:bg-white/10 text-[11px]"
          >
            Prev
          </button>
          <button
            type="button"
            onClick={() => void window.api.browserFindInPage?.({ tabId: activeSubTab.id, text: findQuery, forward: true, findNext: true })}
            className="px-2 py-1 rounded hover:bg-white/10 text-[11px]"
          >
            Next
          </button>
          <button
            type="button"
            onClick={() => {
              setShowFindBar(false)
              setFindResult(null)
              void window.api.browserStopFind?.(activeSubTab.id)
            }}
            className="p-1 rounded hover:bg-white/10"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* ─── Optional DRM OTT Notice Bar ─── */}
      {showDrmBanner && activeSubTab && (
        <div className="flex items-center justify-between gap-3 px-4 py-1.5 bg-amber-500/15 border-b border-amber-500/30 text-amber-300 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldAlert size={14} className="shrink-0" />
            <span className="truncate">
              DRM-protected video playback on <strong>{activeHost}</strong> requires Chrome/Edge. Browse freely here or open externally to play.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void window.api.browserOpenExternalTab?.(activeSubTab.id)}
              className="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold text-[11px] hover:bg-amber-400 transition-colors"
            >
              Open in Chrome/Edge
            </button>
            <button
              type="button"
              onClick={() => setDismissedDrmHosts(prev => ({ ...prev, [activeHost]: true }))}
              className="p-1 rounded hover:bg-amber-500/20"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* ─── Optional Verification Notice Bar (DRM-style safe fallback) ─── */}
      {showVerifyBanner && activeSubTab && (
        <div className="flex items-center justify-between gap-3 px-4 py-1.5 bg-amber-500/15 border-b border-amber-500/30 text-amber-300 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldAlert size={14} className="shrink-0" />
            <span className="truncate">
              Human verification on <strong>{activeHost}</strong> may fail inside the embedded browser. Pause Shield or open Chrome/Edge to log in.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void window.api.browserToggleShield?.(activeSubTab.id)}
              className="px-2.5 py-1 rounded-lg border border-amber-400/40 text-amber-200 font-bold text-[11px] hover:bg-amber-500/20 transition-colors"
            >
              {activeSubTab.shieldPaused ? 'Resume Shield' : 'Pause Shield'}
            </button>
            <button
              type="button"
              onClick={() => void window.api.browserOpenExternalTab?.(activeSubTab.id)}
              className="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold text-[11px] hover:bg-amber-400 transition-colors"
            >
              Open in Chrome/Edge
            </button>
            <button
              type="button"
              onClick={() => setDismissedVerifyHosts(prev => ({ ...prev, [activeHost]: true }))}
              className="p-1 rounded hover:bg-amber-500/20"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* ─── 3. Main Viewport + Side-by-Side Intelligence Drawer ─── */}
      <div className="flex-1 flex min-h-0 relative overflow-hidden">
        <div ref={viewportRef} className={`flex-1 min-w-0 relative ${isNewTab ? 'overflow-y-auto scrollbar-hide' : 'overflow-hidden'}`}>
          {/* A. Cinema New Tab Dashboard (Linear Studio Minimal) */}
          {isNewTab && (
            <BrowserNewTabViews
              isLight={isLight}
              ambientActive={ambientActive}
              query={newTabQuery}
              onQueryChange={setNewTabQuery}
              onNavigate={handleNavigate}
              onOpenUrlInNewTab={(url, title) =>
                void window.api.browserCreateTab?.({ url, title, activate: true })
              }
              downloadSites={downloadSites}
              resolvingSiteId={resolvingSiteId}
              onOpenDownloadSite={(site, overrideQuery) => void handleOpenDownloadSite(site, overrideQuery)}
              onRefreshDownloadSite={(e, siteId) => void handleRefreshDownloadSite(e, siteId)}
              shortcuts={workspace?.shortcuts || []}
              onAddShortcut={handleAddShortcut}
              onRemoveShortcut={(id) => void window.api.browserRemoveShortcut?.(id)}
              history={workspace?.history || []}
              onClearHistory={() => void window.api.browserClearHistory?.()}
              onOpenHistoryDrawer={() => setActiveDrawer('history')}
            />
          )}

          {/* B. Page Load / Crash Recovery Screen */}
          {!isNewTab && activeSubTab?.error && (
            <div className="h-full flex items-center justify-center p-8">
              <div className={`max-w-md w-full p-6 rounded-2xl border text-center space-y-4 ${cardBg}`}>
                <ShieldAlert size={36} className="mx-auto text-amber-400" />
                <div className="space-y-1">
                  <h3 className="text-base font-bold">Could not load this page</h3>
                  <p className={`text-xs break-all ${mutedText}`}>{activeSubTab.error.url}</p>
                  <p className="text-xs text-red-400 font-medium">{activeSubTab.error.description}</p>
                </div>
                <div className="flex items-center justify-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => void window.api.browserReload?.(activeSubTab.id)}
                    className="px-4 py-2 rounded-xl bg-primary text-white text-xs font-bold"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => void window.api.browserOpenExternalTab?.(activeSubTab.id)}
                    className="px-4 py-2 rounded-xl border border-white/15 text-xs font-bold hover:bg-white/10"
                  >
                    Open in Chrome/Edge
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* C. Backdrop while BrowserView loads/wakes */}
          {!isNewTab && !activeSubTab?.error && (
            <div className="h-full flex flex-col items-center justify-center gap-2 opacity-60">
              <Loader2 size={24} className="animate-spin text-primary" />
              <span className="text-xs font-medium">
                {activeSubTab?.hibernated ? 'Waking sleeping tab…' : 'Loading page…'}
              </span>
            </div>
          )}
        </div>

        {/* ─── Right Docked Inspector Panel (flush to right edge, never occluded by BrowserView!) ─── */}
        {activeDrawer && (
          <aside className={`w-80 max-w-[38vw] min-w-[260px] shrink-0 h-full border-l flex flex-col overflow-hidden backdrop-blur-2xl ${barBg} ${isLight ? 'border-slate-200' : 'border-white/10'}`}>
            <div className={`flex items-center justify-between px-3.5 py-2.5 border-b shrink-0 ${isLight ? 'border-slate-200' : 'border-white/10'}`}>
              <div className="flex items-center gap-2 min-w-0">
                <Sparkles size={13} className="text-primary shrink-0" />
                <span className="text-xs font-black uppercase tracking-wider truncate">
                  {activeDrawer === 'media' && 'Detected Streams'}
                  {activeDrawer === 'context' && 'Title Intelligence'}
                  {activeDrawer === 'shield' && 'Shield & Controls'}
                  {activeDrawer === 'history' && 'Browsing History'}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const nextPinned = !isDrawerPinned
                    if (nextPinned) {
                      setPinnedDrawer(activeDrawer)
                    } else if (activeSubTab?.id && activeDrawer) {
                      setDrawerByTab(prev => ({ ...prev, [activeSubTab.id]: activeDrawer }))
                    }
                    setIsDrawerPinned(nextPinned)
                    showToast(nextPinned ? 'Panel pinned across tabs' : 'Panel set to tab-only')
                  }}
                  title={isDrawerPinned ? 'Pinned across all tabs (click for tab-only)' : 'Tab-only panel (click to pin across tabs)'}
                  className={`p-1.5 rounded-lg transition-colors ${
                    isDrawerPinned
                      ? 'bg-primary/15 text-primary'
                      : isLight
                        ? 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
                        : 'text-white/45 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {isDrawerPinned ? <Pin size={12} /> : <PinOff size={12} />}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveDrawer(null)}
                  title="Close panel"
                  className={`p-1.5 rounded-lg transition-colors ${
                    isLight ? 'text-slate-500 hover:bg-slate-100 hover:text-slate-900' : 'text-white/70 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <X size={13} />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3.5 scrollbar-hide">
              {/* Drawer: Media Sniffer (shown on demand or when streams are found) */}
              {activeDrawer === 'media' && (
                <>
                  <div className="flex items-center justify-between">
                    <span className={`text-[11px] ${mutedText}`}>
                      {detectedMedia.length} stream{detectedMedia.length === 1 ? '' : 's'} found
                    </span>
                    {activeSubTab && !isNewTab && (
                      <button
                        type="button"
                        onClick={() => void window.api.browserRescanMedia?.(activeSubTab.id)}
                        className="flex items-center gap-1 text-[11px] font-bold text-primary hover:underline"
                      >
                        <RefreshCw size={11} />
                        <span>Rescan Page</span>
                      </button>
                    )}
                  </div>

                  {detectedMedia.length === 0 ? (
                    <div className={`p-4 rounded-xl border text-center text-xs space-y-2 ${cardBg} ${mutedText}`}>
                      <p>No direct `.m3u8`, `.mp4`, or `magnet:` streams detected on this page yet.</p>
                      <p className="text-[11px] opacity-80">Start playing the video on the site and click Rescan Page.</p>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {detectedMedia.map(item => (
                        <div key={item.id} className={`p-3 rounded-xl border space-y-2.5 ${cardBg}`}>
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                {item.kind === 'magnet' ? (
                                  <Magnet size={13} className="text-amber-400 shrink-0" />
                                ) : (
                                  <Film size={13} className="text-cyan-400 shrink-0" />
                                )}
                                <span className="text-xs font-bold truncate">{item.label}</span>
                              </div>
                              <p className={`text-[10px] truncate mt-0.5 ${mutedText}`}>{item.url}</p>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {item.qualityHint && (
                                <span className={`px-1.5 py-0.5 rounded text-[9px] font-black ${
                                  isLight ? 'bg-cyan-100 text-cyan-800' : 'bg-cyan-500/20 text-cyan-300'
                                }`}>
                                  {item.qualityHint}
                                </span>
                              )}
                              <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                                isLight ? 'bg-slate-100 text-slate-600' : 'bg-white/10 text-white/80'
                              }`}>
                                {item.kind}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handlePlayDetectedInMpv(item)}
                              className="flex-1 flex items-center justify-center gap-1 h-7 rounded-lg bg-primary text-white text-[11px] font-bold hover:brightness-110"
                            >
                              <Play size={11} />
                              <span>Play in MPV</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDownloadDetected(item)}
                              className={`flex items-center justify-center gap-1 h-7 px-2.5 rounded-lg border text-[11px] font-bold transition-colors ${
                                isLight ? 'border-slate-200 text-slate-700 hover:bg-slate-100' : 'border-white/15 hover:bg-white/10'
                              }`}
                            >
                              <Download size={11} />
                              <span>Grab</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyText(item.id, item.url)}
                              title="Copy URL"
                              className={`flex items-center justify-center h-7 w-7 rounded-lg border transition-colors ${
                                isLight ? 'border-slate-200 text-slate-700 hover:bg-slate-100' : 'border-white/15 hover:bg-white/10'
                              }`}
                            >
                              {copiedId === item.id ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* Drawer: Title Context Match (tab-scoped by default, optional Pin + manual Fix/Clear) */}
              {activeDrawer === 'context' && (
                <div className="space-y-4">
                  {/* Inline Manual Search / Wrong-Match Switcher */}
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-[10px] font-bold uppercase tracking-wider ${mutedText}`}>
                      {contextMatch ? 'Page Match' : isDrawerPinned && displayedContextMatch ? 'Pinned from earlier tab' : 'Manual Lookup'}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setShowContextSearch(prev => !prev)
                          if (displayedContextMatch && !contextSearchQuery) {
                            setContextSearchQuery(displayedContextMatch.title)
                          }
                        }}
                        className="text-[10px] font-bold text-primary hover:underline"
                      >
                        {showContextSearch ? 'Cancel' : displayedContextMatch ? 'Wrong title?' : 'Search TMDB'}
                      </button>
                      {contextMatch && activeSubTab && (
                        <button
                          type="button"
                          onClick={() => void window.api.browserSetContextMatch?.({ tabId: activeSubTab.id, match: null })}
                          className={`text-[10px] font-semibold hover:underline ${mutedText}`}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  {(showContextSearch || !displayedContextMatch) && (
                    <div className={`p-2.5 rounded-xl border space-y-2 ${cardBg}`}>
                      <form onSubmit={(e) => void handleManualContextSearch(e)} className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={contextSearchQuery}
                          onChange={(e) => setContextSearchQuery(e.target.value)}
                          placeholder="Search movie or series on TMDB..."
                          className={`flex-1 min-w-0 h-7 px-2.5 rounded-lg border text-[11px] outline-none ${
                            isLight ? 'border-slate-300 bg-slate-50 text-slate-900' : 'border-white/15 bg-black/25 text-white'
                          }`}
                        />
                        <button
                          type="submit"
                          disabled={contextSearching}
                          className="h-7 px-2.5 rounded-lg bg-primary text-white text-[11px] font-bold shrink-0 disabled:opacity-60"
                        >
                          {contextSearching ? <Loader2 size={12} className="animate-spin" /> : 'Find'}
                        </button>
                      </form>
                      {contextSearchResults.length > 0 && (
                        <div className="space-y-1 max-h-44 overflow-y-auto scrollbar-hide">
                          {contextSearchResults.map((r: any) => {
                            const rTitle = r.title || r.name || 'Untitled'
                            const rYear = (r.release_date || r.first_air_date || '').slice(0, 4)
                            return (
                              <button
                                key={`${r.media_type || 'm'}-${r.id}`}
                                type="button"
                                onClick={() => void handleSelectManualTmdbMatch(r)}
                                className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left text-[11px] transition-colors ${
                                  isLight ? 'hover:bg-slate-100' : 'hover:bg-white/10'
                                }`}
                              >
                                <span className="truncate font-semibold">{rTitle}</span>
                                <span className={`text-[10px] shrink-0 ${mutedText}`}>{rYear || 'TMDB'}</span>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}

                {displayedContextMatch ? (
                <div className="space-y-4">
                  {!contextMatch && (
                    <div className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] font-semibold ${
                      isLight
                        ? 'bg-slate-50 border-slate-200 text-slate-600'
                        : 'bg-white/[0.04] border-white/10 text-white/60'
                    }`}>
                      <Pin size={11} className="text-primary shrink-0" />
                      <span className="truncate">Pinned across tabs</span>
                    </div>
                  )}

                  <div className="flex items-start gap-3">
                    {displayedContextMatch.posterPath ? (
                      <img
                        src={displayedContextMatch.posterPath}
                        alt={displayedContextMatch.title}
                        className="w-20 h-28 rounded-xl object-cover shrink-0 shadow"
                      />
                    ) : (
                      <div className={`w-20 h-28 rounded-xl flex items-center justify-center shrink-0 ${
                        isLight ? 'bg-slate-100 border border-slate-200' : 'bg-white/5'
                      }`}>
                        <Film size={20} className={mutedText} />
                      </div>
                    )}
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <h4 className="text-sm font-black leading-tight break-words">{displayedContextMatch.title}</h4>
                      <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] ${mutedText}`}>
                        {displayedContextMatch.year && <span>{displayedContextMatch.year}</span>}
                        {displayedContextMatch.mediaType && (
                          <span className="uppercase font-bold">{displayedContextMatch.mediaType}</span>
                        )}
                        {typeof displayedContextMatch.voteAverage === 'number' && displayedContextMatch.voteAverage > 0 && (
                          <span className={`flex items-center gap-0.5 font-bold ${isLight ? 'text-amber-600' : 'text-amber-400'}`}>
                            <Star size={11} className={isLight ? 'fill-amber-500 text-amber-500' : 'fill-amber-400'} />
                            {displayedContextMatch.voteAverage.toFixed(1)}
                          </span>
                        )}
                      </div>
                      {displayedContextMatch.inLibrary && (
                        <span className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-bold ${
                          isLight ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-emerald-500/20 text-emerald-400'
                        }`}>
                          Already in Library
                        </span>
                      )}
                    </div>
                  </div>

                  {displayedContextMatch.overview && (
                    <p className={`text-xs leading-relaxed line-clamp-4 ${mutedText}`}>
                      {displayedContextMatch.overview}
                    </p>
                  )}

                  <div className="space-y-2">
                    {displayedContextMatch.inLibrary && displayedContextMatch.localVideo && (
                      <button
                        type="button"
                        onClick={() => onPlay(displayedContextMatch.localVideo)}
                        className="w-full flex items-center justify-center gap-2 h-9 rounded-xl bg-emerald-500 text-slate-950 text-xs font-black hover:bg-emerald-400"
                      >
                        <Play size={14} />
                        <span>Play from Library</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleOpenMatchDetail(displayedContextMatch)}
                      className="w-full flex items-center justify-center gap-2 h-9 rounded-xl bg-primary text-white text-xs font-bold hover:brightness-110"
                    >
                      <Tv size={14} />
                      <span>{displayedContextMatch.inLibrary ? 'Open Detail Page' : 'Find Sources & Details'}</span>
                    </button>
                  </div>

                  <div className={`pt-2 border-t space-y-2 ${isLight ? 'border-slate-200' : 'border-white/10'}`}>
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider opacity-60">Add to Watchlist</span>
                      {(displayedContextMatch.inWatchlist || watchlistSavedMap[`${displayedContextMatch.tmdbId || displayedContextMatch.title}`]) && (
                        <span className={`text-[10px] font-bold ${isLight ? 'text-emerald-600' : 'text-emerald-400'}`}>Saved</span>
                      )}
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(['asap', 'weekend', 'someday'] as const).map(p => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => void handleAddMatchToWatchlist(displayedContextMatch, p)}
                          className={`flex items-center justify-center gap-1 min-w-0 h-8 px-1.5 rounded-lg border text-[10.5px] font-bold uppercase ${cardBg}`}
                        >
                          <Bookmark size={11} className="shrink-0" />
                          <span className="truncate">{p}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Research & Reviews (Trailer, Moctale, Google, Letterboxd — opens in new Browser tab) */}
                  <div className={`pt-2 border-t space-y-2 ${isLight ? 'border-slate-200' : 'border-white/10'}`}>
                    <span className="block text-[11px] font-bold uppercase tracking-wider opacity-60">
                      Research & Reviews
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={trailerBusy}
                        onClick={() => void handleOpenMatchTrailer(displayedContextMatch)}
                        title="Watch trailer in new Browser tab"
                        className={`flex items-center justify-center gap-1.5 min-w-0 h-9 px-2.5 rounded-xl border text-[10px] font-black uppercase tracking-wider transition-all hover:-translate-y-0.5 active:scale-95 disabled:opacity-60 ${
                          isLight
                            ? 'bg-white border-slate-200 text-slate-700 hover:border-red-500/40 hover:bg-red-50'
                            : 'bg-white/5 border-white/10 text-white/75 hover:text-white hover:border-red-500/35 hover:bg-red-600/15'
                        }`}
                      >
                        {trailerBusy ? <Loader2 size={14} className="animate-spin shrink-0" /> : <Clapperboard size={14} className="shrink-0" />}
                        <span className="truncate">Trailer</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenMatchMoctale(displayedContextMatch)}
                        title="Open reviews on Moctale in new Browser tab"
                        className={`flex items-center justify-center gap-1.5 min-w-0 h-9 px-2.5 rounded-xl border text-[10px] font-black uppercase tracking-wider transition-all hover:-translate-y-0.5 active:scale-95 ${
                          isLight
                            ? 'bg-white border-slate-200 text-slate-700 hover:border-red-500/40 hover:bg-red-50'
                            : 'bg-white/5 border-white/10 text-white/75 hover:text-white hover:border-red-500/35 hover:bg-red-600/15'
                        }`}
                      >
                        <ExternalLink size={13} className="shrink-0" />
                        <span className="truncate">Moctale</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenMatchGoogle(displayedContextMatch)}
                        title="Search on Google in new Browser tab"
                        className={`flex items-center justify-center gap-1.5 min-w-0 h-9 px-2.5 rounded-xl border text-[10px] font-black uppercase tracking-wider transition-all hover:-translate-y-0.5 active:scale-95 ${
                          isLight
                            ? 'bg-white border-slate-200 text-slate-700 hover:border-blue-500/40 hover:bg-blue-50'
                            : 'bg-white/5 border-white/10 text-white/75 hover:text-white hover:border-blue-500/35 hover:bg-blue-600/15'
                        }`}
                      >
                        <svg viewBox="0 0 24 24" width="14" height="14" className="shrink-0" xmlns="http://www.w3.org/2000/svg">
                          <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
                          <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
                          <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
                          <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
                        </svg>
                        <span className="truncate">Google</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenMatchLetterboxd(displayedContextMatch)}
                        title="Open reviews on Letterboxd in new Browser tab"
                        className={`flex items-center justify-center gap-1.5 min-w-0 h-9 px-2.5 rounded-xl border text-[10px] font-black uppercase tracking-wider transition-all hover:-translate-y-0.5 active:scale-95 ${
                          isLight
                            ? 'bg-white border-slate-200 text-slate-700 hover:border-green-500/40 hover:bg-green-50'
                            : 'bg-white/5 border-white/10 text-white/75 hover:text-white hover:border-green-500/35 hover:bg-green-600/15'
                        }`}
                      >
                        <Star size={13} className="shrink-0" />
                        <span className="truncate">Letterboxd</span>
                      </button>
                    </div>
                  </div>
                </div>
                ) : (
                  <div className={`p-4 rounded-xl border text-center text-xs ${cardBg} ${mutedText}`}>
                    No verified title on this tab yet. Search any movie or series above to inspect details, watchlist actions, and reviews.
                  </div>
                )}
                </div>
              )}

              {/* Drawer: Shield & Tab Controls */}
              {activeDrawer === 'shield' && activeSubTab && (
                <div className="space-y-4">
                  <div className={`p-3.5 rounded-xl border space-y-2.5 ${cardBg}`}>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Shield size={16} className={activeSubTab.shieldPaused || enabledShieldCount === 0 ? 'text-amber-400' : 'text-emerald-400'} />
                        <span className="text-xs font-bold">AdBlocker Shields ({enabledShieldCount}/4)</span>
                      </div>
                      <span className={`text-xs font-black tabular-nums ${isLight ? 'text-emerald-700' : 'text-emerald-400'}`}>
                        {activeSubTab.blockedCount} blocked
                      </span>
                    </div>
                    <p className={`text-[11px] ${mutedText}`}>
                      Toggle individual blockers below like Chrome extensions. Changes apply immediately.
                    </p>
                    {!isNewTab && (
                      <button
                        type="button"
                        onClick={() => void window.api.browserToggleShield?.(activeSubTab.id)}
                        className={`w-full h-8 rounded-lg text-xs font-bold border transition-colors ${
                          activeSubTab.shieldPaused
                            ? isLight
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                              : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                            : isLight
                              ? 'border-amber-300 bg-amber-50 text-amber-800'
                              : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {activeSubTab.shieldPaused
                          ? `Resume Shield on ${activeHost || 'this site'}`
                          : `Pause Shield on ${activeHost || 'this site'}`}
                      </button>
                    )}
                  </div>

                  {/* Chrome-Style Individual AdBlocker Modules */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-black uppercase tracking-[0.16em] opacity-60">
                        Active Blocker Modules
                      </span>
                      {enabledShieldCount < 4 && (
                        <button
                          type="button"
                          onClick={() => void handleEnableAllAdblockers()}
                          className={`text-[11px] font-bold hover:underline ${isLight ? 'text-emerald-700' : 'text-emerald-400'}`}
                        >
                          Enable All
                        </button>
                      )}
                    </div>

                    {ADBLOCK_MODULES_META.map(mod => {
                      const enabled = adblockConfig[mod.key]
                      const modCount = activeSubTab.blockedBreakdown?.[mod.key] || 0
                      return (
                        <div key={mod.key} className={`p-3 rounded-xl border space-y-1.5 ${cardBg}`}>
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs font-bold truncate">{mod.name}</span>
                                <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase shrink-0 ${
                                  isLight ? 'bg-slate-100 text-slate-600' : 'bg-white/10'
                                }`}>
                                  {modCount}
                                </span>
                              </div>
                              <p className={`text-[10px] leading-snug mt-0.5 ${mutedText}`}>
                                {mod.description}
                              </p>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={enabled}
                              aria-label={`Toggle ${mod.name}`}
                              onClick={() => void handleToggleAdblockModule(mod.key)}
                              className={`relative h-5 w-9 shrink-0 rounded-full border transition-all ${
                                enabled
                                  ? 'border-emerald-500/60 bg-emerald-500'
                                  : isLight
                                    ? 'border-slate-300 bg-slate-200'
                                    : 'border-white/15 bg-white/10'
                              }`}
                            >
                              <span
                                className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-all ${
                                  enabled ? 'left-4' : 'left-0.5'
                                }`}
                              />
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  {/* Zoom */}
                  <div className={`p-3.5 rounded-xl border space-y-2 ${cardBg}`}>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold">Page Zoom</span>
                      <span className="text-xs font-bold tabular-nums">{Math.round((activeSubTab.zoomFactor || 1) * 100)}%</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void window.api.browserSetZoom?.({ tabId: activeSubTab.id, zoomFactor: (activeSubTab.zoomFactor || 1) - 0.1 })}
                        className={`flex-1 h-8 flex items-center justify-center rounded-lg border transition-colors ${
                          isLight ? 'border-slate-200 hover:bg-slate-100' : 'border-white/10 hover:bg-white/10'
                        }`}
                      >
                        <ZoomOut size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void window.api.browserSetZoom?.({ tabId: activeSubTab.id, zoomFactor: 1 })}
                        className={`px-3 h-8 rounded-lg border text-xs font-bold transition-colors ${
                          isLight ? 'border-slate-200 hover:bg-slate-100' : 'border-white/10 hover:bg-white/10'
                        }`}
                      >
                        Reset
                      </button>
                      <button
                        type="button"
                        onClick={() => void window.api.browserSetZoom?.({ tabId: activeSubTab.id, zoomFactor: (activeSubTab.zoomFactor || 1) + 0.1 })}
                        className={`flex-1 h-8 flex items-center justify-center rounded-lg border transition-colors ${
                          isLight ? 'border-slate-200 hover:bg-slate-100' : 'border-white/10 hover:bg-white/10'
                        }`}
                      >
                        <ZoomIn size={13} />
                      </button>
                    </div>
                  </div>

                  {/* Memory Saver, On-Demand Stream Scan & Maintenance */}
                  <div className="space-y-2">
                    {!isNewTab && (
                      <button
                        type="button"
                        onClick={() => {
                          void window.api.browserRescanMedia?.(activeSubTab.id)
                          setActiveDrawer('media')
                        }}
                        className={`w-full flex items-center justify-center gap-2 h-9 rounded-xl border text-xs font-bold ${cardBg}`}
                      >
                        <VideoIcon size={13} className="text-cyan-400" />
                        <span>Scan Page for Media Streams</span>
                      </button>
                    )}

                    {!isNewTab && (
                      <button
                        type="button"
                        onClick={() => {
                          void window.api.browserHibernateTab?.(activeSubTab.id)
                          setActiveDrawer(null)
                        }}
                        className={`w-full flex items-center justify-center gap-2 h-9 rounded-xl border text-xs font-bold ${cardBg}`}
                      >
                        <Moon size={13} className="text-sky-400" />
                        <span>Sleep This Tab (Free RAM)</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        void window.api.browserClearData?.().then(ok => {
                          showToast(ok ? 'Browser cookies, cache & history cleared' : 'Failed to clear data')
                        })
                      }}
                      className="w-full flex items-center justify-center gap-2 h-9 rounded-xl border border-red-500/30 bg-red-500/10 text-red-400 text-xs font-bold hover:bg-red-500/20"
                    >
                      <Trash2 size={13} />
                      <span>Clear Cookies, Cache & History</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Drawer: History */}
              {activeDrawer === 'history' && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={historyFilter}
                      onChange={(e) => setHistoryFilter(e.target.value)}
                      placeholder="Filter history..."
                      className={`flex-1 h-8 px-2.5 rounded-lg border text-xs outline-none ${
                        isLight ? 'border-slate-300 bg-white' : 'border-white/15 bg-white/5'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => void window.api.browserClearHistory?.()}
                      className="h-8 px-2.5 rounded-lg border border-red-500/30 text-red-400 text-[11px] font-bold hover:bg-red-500/10"
                    >
                      Clear
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {filteredHistory.length === 0 ? (
                      <p className={`text-xs text-center py-6 ${mutedText}`}>No browsing history yet.</p>
                    ) : (
                      filteredHistory.map(h => (
                        <button
                          key={`${h.url}-${h.visitedAt}`}
                          type="button"
                          onClick={() => {
                            void window.api.browserCreateTab?.({ url: h.url, title: h.title, activate: true })
                            setActiveDrawer(null)
                          }}
                          className={`w-full flex flex-col gap-0.5 p-2.5 rounded-xl border text-left ${cardBg}`}
                        >
                          <span className="text-xs font-semibold truncate w-full">{h.title}</span>
                          <span className={`text-[10px] truncate w-full ${mutedText}`}>{h.url}</span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}

export default Browser
