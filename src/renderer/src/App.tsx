import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { Home as HomeIcon, Film, Tv, Settings as SettingsIcon, Video as VideoIcon, Download as DownloadIcon, Menu, Bookmark, Settings, Maximize2, Minimize2, X, Minus, ArrowUpRight, Image as ImageIcon, ChevronLeft, ChevronRight, Layers, Compass, Megaphone, Power, Sun, Moon, Sparkles } from 'lucide-react'
import { Video } from './types'
import Home from './pages/Home'
import Videos from './pages/Videos'
import Movies from './pages/Movies'
import Series from './pages/Series'
import Collections from './pages/Collections'
import Watchlist from './pages/Watchlist'


import SettingsPage from './pages/Settings'
import VideoPlayer from './components/VideoPlayer'
import DetailScreen from './components/DetailScreen'
import WhatsNewOnboarding, { LATEST_RELEASE } from './components/WhatsNewOnboarding'
import ProductTour, { TOURS, isTourSeen, markTourSeen } from './components/ProductTour'
import { WindowControlsGuide } from './components/FeatureGuides'
import Download from './pages/Download'
import FocusTube from './pages/FocusTube'
import Browser from './pages/Browser'
import FocusTubeIcon from './components/focus/FocusTubeIcon'
import Updates from './pages/Updates'
import UpdateReadyBanner from './components/UpdateReadyBanner'
import appLogo from './assets/mycinema-logo.png'
import AmbientAtmosphere from './components/AmbientAtmosphere'
import {
  SidebarDownloadNavItem,
  DownloadFloatingTray,
  TaskbarDownloadProgress
} from './components/DownloadStatusWidgets'
import { useTheme, FLUID_AMBIENT_STYLES } from './theme/ThemeContext'
import { normalizeProfileImage, resolveProfileImageUrl } from './utils/profileImage'

const getWhatsNewStorageKey = (version: string) => `mycinema_whats_new_seen_${version}`
const SIDEBAR_EXPANDED_STORAGE_KEY = 'mycinema_sidebar_expanded'
const DOUBLE_TAP_WINDOW_MS = 300
type AppTab = 'home' | 'videos' | 'movies' | 'series' | 'collections' | 'download' | 'settings' | 'watchlist' | 'focustube' | 'browser' | 'updates'

type DetailEntry = {
  video: Video
  sharedSource: any | null
}

const isSameDetailVideo = (a: Video, b: Video) => {
  if (a.type !== b.type) return false
  if (a.tmdb_id && b.tmdb_id) return a.tmdb_id === b.tmdb_id
  if (a.id > 0 && b.id > 0) return a.id === b.id
  if (a.file_path && b.file_path) return a.file_path.toLowerCase() === b.file_path.toLowerCase()
  return false
}

interface WindowControlsProps {
  launchFullscreen: boolean
  isFullscreen: boolean
  controlsVisible: boolean
  isOnVideo: boolean
  onReveal: () => void
  onScheduleReveal: () => void
  onHideSoon: () => void
  onMinimize: () => void
  onToggleFullscreen: () => void
  onClose: () => void
}

const WindowControls: React.FC<WindowControlsProps> = React.memo(({
  launchFullscreen,
  isFullscreen,
  controlsVisible,
  isOnVideo,
  onReveal,
  onScheduleReveal,
  onHideSoon,
  onMinimize,
  onToggleFullscreen,
  onClose
}) => {
  if (!launchFullscreen) return null

  const controlButtonClass = 'window-control-btn flex h-6 w-7 items-center justify-center rounded-full transition-all duration-150 active:scale-90 focus:outline-none'

  if (isFullscreen) {
    const showDots = !controlsVisible && !isOnVideo
    const capsuleVisible = controlsVisible || showDots

    return (
      <div
        className={`fixed right-0 top-0 z-[260] flex items-start justify-end pr-1.5 pt-1.5 ${
          controlsVisible ? 'h-10 w-28' : 'h-8 w-12'
        }`}
        onMouseEnter={onScheduleReveal}
        onMouseMove={onScheduleReveal}
        onMouseLeave={onHideSoon}
        onFocus={onReveal}
        onBlur={onHideSoon}
      >
        <div
          className={`window-controls-capsule ${isOnVideo ? 'on-video' : ''} relative flex origin-top-right items-center justify-center overflow-hidden rounded-full transition-[width,height,opacity,transform,box-shadow] duration-300 ease-[cubic-bezier(0.22,1.28,0.36,1)] ${
            controlsVisible
              ? 'pointer-events-auto h-7 w-[90px] px-0.5 opacity-100 scale-100'
              : capsuleVisible
                ? 'pointer-events-auto h-[18px] w-[34px] px-1.5 opacity-75 scale-100 hover:opacity-100'
                : 'pointer-events-none h-[18px] w-[34px] px-1.5 opacity-0 scale-75'
          }`}
        >
          {/* Compact 3-dot indicator that morphs into the controls on hover */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 flex items-center justify-center gap-1 transition-all duration-200 ease-out ${
              controlsVisible ? 'scale-150 opacity-0' : 'scale-100 opacity-100'
            }`}
          >
            <span className="h-1 w-1 rounded-full bg-text/75" />
            <span className="h-1 w-1 rounded-full bg-text/75" />
            <span className="h-1 w-1 rounded-full bg-text/75" />
          </div>

          {/* Expanded window control buttons */}
          <div
            aria-hidden={!controlsVisible}
            className={`flex items-center gap-px transition-all duration-200 ease-[cubic-bezier(0.22,1.28,0.36,1)] ${
              controlsVisible
                ? 'pointer-events-auto scale-100 opacity-100 delay-75'
                : 'pointer-events-none scale-50 opacity-0'
            }`}
          >
            <button
              type="button"
              title="Minimize"
              aria-label="Minimize"
              tabIndex={controlsVisible ? 0 : -1}
              onClick={onMinimize}
              className={controlButtonClass}
            >
              <Minus size={12} strokeWidth={2.4} />
            </button>
            <button
              type="button"
              title="Exit fullscreen"
              aria-label="Exit fullscreen"
              tabIndex={controlsVisible ? 0 : -1}
              onClick={onToggleFullscreen}
              className={controlButtonClass}
            >
              <Minimize2 size={11} strokeWidth={2.2} />
            </button>
            <button
              type="button"
              title="Close"
              aria-label="Close"
              tabIndex={controlsVisible ? 0 : -1}
              onClick={onClose}
              className={`${controlButtonClass} window-control-close hover:bg-red-500 hover:text-white`}
            >
              <X size={12} strokeWidth={2.4} />
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      className={`fixed right-0 top-0 z-[260] flex items-start justify-end pr-1.5 pt-1.5 ${
        controlsVisible ? 'h-10 w-14' : 'h-7 w-7'
      }`}
      onMouseEnter={onScheduleReveal}
      onMouseMove={onScheduleReveal}
      onMouseLeave={onHideSoon}
      onFocus={onReveal}
      onBlur={onHideSoon}
    >
      <div
        className={`window-controls-capsule ${isOnVideo ? 'on-video' : ''} pointer-events-auto flex origin-top-right items-center gap-px rounded-full py-0.5 px-0.5 transition-all duration-300 ease-[cubic-bezier(0.22,1.28,0.36,1)] ${
          controlsVisible ? 'translate-y-0 scale-100 opacity-100' : 'pointer-events-none -translate-y-1 scale-75 opacity-0'
        }`}
        aria-hidden={!controlsVisible}
      >
        <button
          type="button"
          title="Enter fullscreen"
          aria-label="Enter fullscreen"
          tabIndex={controlsVisible ? 0 : -1}
          onClick={onToggleFullscreen}
          className={controlButtonClass}
        >
          <Maximize2 size={11} strokeWidth={2.2} />
        </button>
      </div>
    </div>
  )
})

const App: React.FC = () => {
  const {
    theme,
    toggleTheme,
    fluidAmbient,
    setFluidAmbient,
    fluidAmbientStyle,
    setFluidAmbientStyle
  } = useTheme()
  const [appearanceToast, setAppearanceToast] = useState<{ id: number; kind: 'dark' | 'light' | 'ambient'; title: string; subtitle?: string } | null>(null)

  const showAppearanceToast = useCallback((toast: { kind: 'dark' | 'light' | 'ambient'; title: string; subtitle?: string }) => {
    setAppearanceToast({ ...toast, id: Date.now() })
  }, [])

  useEffect(() => {
    if (!appearanceToast) return
    const timer = window.setTimeout(() => {
      setAppearanceToast(null)
    }, 2200)
    return () => window.clearTimeout(timer)
  }, [appearanceToast])
  const [activeTab, setActiveTab] = useState<AppTab>('home')
  // Focus Tube is opt-out. While off the tab is not rendered at all, which also
  // means its page never mounts and therefore issues no feed requests. The
  // main process has already stopped the background polling.
  const [focusTubeEnabled, setFocusTubeEnabled] = useState(true)
  const [browserTabEnabled, setBrowserTabEnabled] = useState(true)
  const [browserWebsiteActive, setBrowserWebsiteActive] = useState(false)
  // Once visited, FocusTube stays mounted (hidden) so its mini-player keeps
  // playing across tabs. Gated on first visit so app startup issues no feed
  // requests for users who never open the tab.
  const [focusTubeMounted, setFocusTubeMounted] = useState(false)
  useEffect(() => {
    if (!focusTubeEnabled) {
      setFocusTubeMounted(false)
      return
    }
    if (activeTab === 'focustube') setFocusTubeMounted(true)
  }, [activeTab, focusTubeEnabled])
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(() => {
    return localStorage.getItem(SIDEBAR_EXPANDED_STORAGE_KEY) !== 'false'
  })
  const [showWhatsNew, setShowWhatsNew] = useState(() => {
    return localStorage.getItem(getWhatsNewStorageKey(LATEST_RELEASE.version)) !== 'true'
  })
  const [showUpdatesNewBadge, setShowUpdatesNewBadge] = useState(() => {
    try {
      return localStorage.getItem('mycinema_updates_bug_badge_seen_v1') !== 'true'
    } catch {
      return false
    }
  })
  // Spotlight product tour. Starts chained after What's New closes (when the
  // release defines LATEST_RELEASE.tourId), or via ?tour=<id> preview.
  const [activeTourId, setActiveTourId] = useState<string | null>(null)

  const initialExternalFile = typeof window !== 'undefined' && window.api?.getPendingExternalFileSync
    ? window.api.getPendingExternalFileSync()
    : null
  const [playingVideo, setPlayingVideo] = useState<Video | null>(null)
  const [isMpvPlaying, setIsMpvPlaying] = useState<boolean>(() => Boolean(initialExternalFile))
  const moviePlayerEngineRef = useRef<'mpv' | 'chromium'>('mpv')
  const mpvAvailableRef = useRef(true)
  const [detailStack, setDetailStack] = useState<DetailEntry[]>([])
  const detailStackRef = useRef<DetailEntry[]>([])
  detailStackRef.current = detailStack
  const [browserReturnTarget, setBrowserReturnTarget] = useState<{
    tab: AppTab
    detailStack: DetailEntry[]
    label: string
  } | null>(null)
  const currentDetail = detailStack.length > 0 ? detailStack[detailStack.length - 1] : null
  const [homeRefreshKey, setHomeRefreshKey] = useState(0)
  const [watchlistRefreshKey, setWatchlistRefreshKey] = useState(0)
  const [userName, setUserName] = useState(() => localStorage.getItem('mycinema_user_name') || 'User')
  const [profileImage, setProfileImage] = useState<string | null>(() => localStorage.getItem('mycinema_profile_image'))
  const [profileImageFailed, setProfileImageFailed] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(true)
  const [launchFullscreen, setLaunchFullscreen] = useState(true)
  const [showWindowControls, setShowWindowControls] = useState(false)
  const [persistentWindowControls, setPersistentWindowControls] = useState(() => {
    try {
      return localStorage.getItem('mycinema_persistent_window_controls') === 'true'
    } catch {
      return false
    }
  })
  const [videoControlsVisible, setVideoControlsVisible] = useState(false)
  const [showDownloadTray, setShowDownloadTray] = useState(() => {
    try {
      return localStorage.getItem('mycinema_show_download_tray') !== 'false'
    } catch {
      return true
    }
  })
  const [webPopupOpen, setWebPopupOpen] = useState(false)
  const [pendingPowerAction, setPendingPowerAction] = useState<{
    action: 'close-app' | 'sleep' | 'shutdown'
    secondsLeft: number
    totalSeconds: number
  } | null>(null)

  useEffect(() => {
    const unsubPending = window.api?.onPostDownloadActionPending?.((payload) => {
      const total = Math.max(1, Math.floor(payload.countdownSeconds || 30))
      setPendingPowerAction({
        action: payload.action,
        secondsLeft: total,
        totalSeconds: total
      })
    })
    const unsubChanged = window.api?.onPostDownloadActionChanged?.((action) => {
      if (action === 'none') {
        setPendingPowerAction(null)
      }
    })
    return () => {
      unsubPending?.()
      unsubChanged?.()
    }
  }, [])

  useEffect(() => {
    if (!pendingPowerAction) return
    const timer = window.setInterval(() => {
      setPendingPowerAction(prev => {
        if (!prev) return null
        if (prev.secondsLeft <= 1) return null
        return { ...prev, secondsLeft: prev.secondsLeft - 1 }
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [Boolean(pendingPowerAction)])
  const homeScrollRef = useRef<HTMLDivElement | null>(null)
  const activePageScrollRef = useRef<HTMLDivElement | null>(null)
  const activeTabRef = useRef<AppTab>('home')
  const tabScrollPositionsRef = useRef<Partial<Record<AppTab, number>>>({})
  const windowControlsHideTimerRef = useRef<number | null>(null)
  const windowControlsShowTimerRef = useRef<number | null>(null)
  const appFullscreenTapTimerRef = useRef<number | null>(null)
  const appFullscreenToggleInFlightRef = useRef(false)
  const activeTempStreamRef = useRef<string | null>(null)

  const getScrollElement = (tab: AppTab) => {
    return tab === 'home' ? homeScrollRef.current : activePageScrollRef.current
  }

  const openDetail = useCallback((video: Video, source: any = null) => {
    setDetailStack([{ video, sharedSource: source }])
  }, [])

  const pushDetail = useCallback((video: Video) => {
    setDetailStack((prev) => {
      const top = prev[prev.length - 1]
      if (top && isSameDetailVideo(top.video, video)) {
        return prev
      }
      return [...prev, { video, sharedSource: null }]
    })
  }, [])

  const popDetail = useCallback(() => {
    setDetailStack((prev) => prev.slice(0, -1))
  }, [])

  const clearDetail = useCallback(() => {
    setDetailStack([])
  }, [])

  const navigateToTab = useCallback((tab: AppTab, options?: { preserveDetail?: boolean; saveReturn?: boolean }) => {
    if (tab === 'browser' && options?.saveReturn) {
      const currentTab = activeTabRef.current
      const currentStack = detailStackRef.current
      const topDetail = currentStack.length > 0 ? currentStack[currentStack.length - 1] : null
      if (currentTab !== 'browser' || currentStack.length > 0) {
        const label = topDetail?.video?.series_name || topDetail?.video?.title || (currentTab.charAt(0).toUpperCase() + currentTab.slice(1))
        setBrowserReturnTarget({
          tab: currentTab,
          detailStack: [...currentStack],
          label
        })
      }
    } else if (tab !== 'browser') {
      setBrowserReturnTarget(null)
    }

    if (!options?.preserveDetail) {
      clearDetail()
    }

    if (tab === 'updates') {
      setShowUpdatesNewBadge(false)
      try {
        localStorage.setItem('mycinema_updates_bug_badge_seen_v1', 'true')
      } catch {
        // ignore storage errors
      }
    }

    if (tab === activeTabRef.current) {
      if (tab === 'home') {
        homeScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
      }
      if (tab === 'focustube') {
        window.dispatchEvent(new CustomEvent('focustube-tab-changed', { detail: { activeTab: 'focustube' } }))
      }
      return
    }

    const currentScroller = getScrollElement(activeTabRef.current)
    if (currentScroller) {
      tabScrollPositionsRef.current[activeTabRef.current] = currentScroller.scrollTop
    }

    setActiveTab(tab)
  }, [])

  useLayoutEffect(() => {
    activeTabRef.current = activeTab

    const scrollTop = tabScrollPositionsRef.current[activeTab] ?? 0
    const scroller = getScrollElement(activeTab)
    scroller?.scrollTo({ top: scrollTop, behavior: 'auto' })
    const frame = window.requestAnimationFrame(() => {
      getScrollElement(activeTab)?.scrollTo({ top: scrollTop, behavior: 'auto' })
    })

    return () => window.cancelAnimationFrame(frame)
  }, [activeTab])

  useEffect(() => {
    const handleNameUpdate = () => {
      setUserName(localStorage.getItem('mycinema_user_name') || 'User')
    }
    const handleProfileUpdate = () => {
      setProfileImage(localStorage.getItem('mycinema_profile_image'))
    }
    window.addEventListener('mycinema_name_updated', handleNameUpdate)
    window.addEventListener('mycinema_profile_updated', handleProfileUpdate)
    return () => {
      window.removeEventListener('mycinema_name_updated', handleNameUpdate)
      window.removeEventListener('mycinema_profile_updated', handleProfileUpdate)
    }
  }, [])

  useLayoutEffect(() => {
    localStorage.setItem(SIDEBAR_EXPANDED_STORAGE_KEY, String(isSidebarExpanded))
    document.documentElement.style.setProperty('--sidebar-width', isSidebarExpanded ? '16rem' : '5rem')
  }, [isSidebarExpanded])

  useEffect(() => {
    try { (window as any).__mycinemaActiveTab = activeTab } catch {}
    window.dispatchEvent(new CustomEvent('focustube-tab-changed', { detail: { activeTab } }))
  }, [activeTab])

  useEffect(() => {
    const handleRequestTab = (e: any) => {
      if (e.detail?.tab) {
        navigateToTab(e.detail.tab, {
          preserveDetail: Boolean(e.detail.preserveDetail),
          saveReturn: Boolean(e.detail.saveReturn)
        })
      }
    }
    window.addEventListener('focustube-request-tab', handleRequestTab)
    return () => window.removeEventListener('focustube-request-tab', handleRequestTab)
  }, [navigateToTab])

  const handleReturnFromBrowser = useCallback(() => {
    if (!browserReturnTarget) return
    const target = browserReturnTarget
    setBrowserReturnTarget(null)
    setActiveTab(target.tab)
    if (target.detailStack.length > 0) {
      setDetailStack(target.detailStack)
    }
  }, [browserReturnTarget])

  useEffect(() => {
    return window.api?.onFtPipClosed?.((state) => {
      if (state?.restoreRequested) {
        navigateToTab('focustube')
      }
    })
  }, [navigateToTab])



  useEffect(() => {
    window.api.isFullscreen().then((fs) => {
      setIsFullscreen(fs)
      if (!fs && launchFullscreen) {
        window.api.toggleFullscreen().then(setIsFullscreen).catch(() => {})
      }
    }).catch(() => {})
    return window.api.onFullscreenChanged(setIsFullscreen)
  }, [launchFullscreen])

  useEffect(() => {
    const handlePopupOpened = () => setWebPopupOpen(true)
    const handlePopupClosed = () => setWebPopupOpen(false)
    window.addEventListener('web-popup-opened', handlePopupOpened)
    window.addEventListener('web-popup-closed', handlePopupClosed)
    return () => {
      window.removeEventListener('web-popup-opened', handlePopupOpened)
      window.removeEventListener('web-popup-closed', handlePopupClosed)
    }
  }, [])

  // If Focus Tube is switched off while its tab is open, that tab stops
  // rendering, so move somewhere real rather than leaving a blank pane.
  useEffect(() => {
    if (!focusTubeEnabled && activeTab === 'focustube') {
      setActiveTab('home')
    }
    if (!browserTabEnabled && activeTab === 'browser') {
      setActiveTab('home')
    }
  }, [focusTubeEnabled, browserTabEnabled, activeTab])

  const startTourIfPending = useCallback((tourId?: string | null) => {
    if (!tourId || !TOURS[tourId] || isTourSeen(tourId)) return
    setActiveTourId(tourId)
  }, [])

  const closeWhatsNew = useCallback(
    (startTour: boolean) => {
      localStorage.setItem(getWhatsNewStorageKey(LATEST_RELEASE.version), 'true')
      setShowWhatsNew(false)
      if (startTour) {
        // Breather: let the dialog fade and the home screen settle before
        // the dim + spotlight drops in, so it never feels like an ambush.
        window.setTimeout(() => {
          startTourIfPending(LATEST_RELEASE.tourId)
        }, 900)
      }
    },
    [startTourIfPending],
  )

  // Preview a tour without touching release state: open the app with
  // ?tour=<id> (e.g. ?tour=focus-tube), or run this in the console:
  //   localStorage.setItem('mycinema_preview_tour', 'focus-tube'); location.reload()
  // Clear it with: localStorage.removeItem('mycinema_preview_tour')
  useEffect(() => {
    try {
      const previewId =
        new URLSearchParams(window.location.search).get('tour') ||
        localStorage.getItem('mycinema_preview_tour')
      if (previewId && TOURS[previewId]) {
        setActiveTourId(previewId)
      }
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    const syncStreamingMirrors = (settings: { rememberOnlineProgress?: boolean; notifyNewEpisodes?: boolean }) => {
      try {
        if (typeof settings.rememberOnlineProgress === 'boolean') {
          localStorage.setItem(
            'mycinema_remember_online_progress',
            settings.rememberOnlineProgress ? 'true' : 'false'
          )
        }
        if (typeof settings.notifyNewEpisodes === 'boolean') {
          localStorage.setItem(
            'mycinema_notify_new_episodes',
            settings.notifyNewEpisodes ? 'true' : 'false'
          )
        }
      } catch { /* ignore */ }
    }
    window.api.isMpvAvailable?.().then((avail) => {
      mpvAvailableRef.current = Boolean(avail)
    }).catch(() => {})

    const unsubMpvClosed = window.api.onMpvPlayerClosed?.((payload) => {
      setIsMpvPlaying(false)
      const id = payload?.streamId || activeTempStreamRef.current
      activeTempStreamRef.current = null
      if (id) {
        setTimeout(() => {
          window.api.stopTempStream(id).catch(() => {})
        }, 1200)
      }
      setHomeRefreshKey(k => k + 1)
    })

    const unsubMpvStream = window.api.onMpvStreamChanged?.((streamId) => {
      activeTempStreamRef.current = streamId
    })

    window.api.getAppSettings().then(settings => {
      setLaunchFullscreen(settings.launchFullscreen)
      setFocusTubeEnabled(settings.focusTubeEnabled !== false)
      setBrowserTabEnabled(settings.browserTabEnabled !== false)
      if (settings.moviePlayerEngine === 'chromium' || settings.moviePlayerEngine === 'mpv') {
        moviePlayerEngineRef.current = settings.moviePlayerEngine
      }
      if (typeof settings.showDownloadTray === 'boolean') {
        setShowDownloadTray(settings.showDownloadTray)
        try {
          localStorage.setItem('mycinema_show_download_tray', String(settings.showDownloadTray))
        } catch {}
      }

      // Sync and migrate user profile
      let finalName = settings.userName
      let finalImage = settings.profileImage

      if (!finalName || finalName === 'User') {
        const localName = localStorage.getItem('mycinema_user_name')
        if (localName && localName !== 'User') {
          finalName = localName
        }
      }

      if (!finalImage) {
        const localImage = localStorage.getItem('mycinema_profile_image')
        if (localImage) finalImage = localImage
      }
      finalImage = normalizeProfileImage(finalImage)

      if (finalName && finalName !== 'User' && finalName !== settings.userName) {
        window.api.setUserProfile({ userName: finalName, profileImage: finalImage ?? undefined }).catch(() => {})
      }

      if (finalName) {
        setUserName(finalName)
        localStorage.setItem('mycinema_user_name', finalName)
        window.dispatchEvent(new Event('mycinema_name_updated'))
      }
      if (finalImage !== undefined) {
        setProfileImage(finalImage ?? null)
        if (finalImage) localStorage.setItem('mycinema_profile_image', finalImage)
        else localStorage.removeItem('mycinema_profile_image')
        window.dispatchEvent(new Event('mycinema_profile_updated'))
      }

      // Keep the renderer's sync online-progress gates aligned with main.
      syncStreamingMirrors(settings)
    }).catch(() => {})

    const unsubSettings = window.api.onAppSettingsChanged(settings => {
      setLaunchFullscreen(settings.launchFullscreen)
      setFocusTubeEnabled(settings.focusTubeEnabled !== false)
      setBrowserTabEnabled(settings.browserTabEnabled !== false)
      if (settings.moviePlayerEngine === 'chromium' || settings.moviePlayerEngine === 'mpv') {
        moviePlayerEngineRef.current = settings.moviePlayerEngine
      }
      if (typeof settings.showDownloadTray === 'boolean') {
        setShowDownloadTray(settings.showDownloadTray)
        try {
          localStorage.setItem('mycinema_show_download_tray', String(settings.showDownloadTray))
        } catch {}
      }
      if (typeof settings.userName === 'string') {
        setUserName(settings.userName)
        localStorage.setItem('mycinema_user_name', settings.userName)
        window.dispatchEvent(new Event('mycinema_name_updated'))
      }
      if (settings.profileImage !== undefined) {
        const normalizedImage = normalizeProfileImage(settings.profileImage)
        setProfileImage(normalizedImage ?? null)
        if (normalizedImage) localStorage.setItem('mycinema_profile_image', normalizedImage)
        else localStorage.removeItem('mycinema_profile_image')
        window.dispatchEvent(new Event('mycinema_profile_updated'))
      }
      if (!settings.launchFullscreen) {
        setShowWindowControls(false)
      }
      syncStreamingMirrors(settings)
    })

    return () => {
      unsubMpvClosed?.()
      unsubMpvStream?.()
      unsubSettings?.()
    }
  }, [])

  useEffect(() => {
    setProfileImageFailed(false)
  }, [profileImage])

  useEffect(() => {
    const handleTrayToggle = (e: any) => {
      if (typeof e?.detail?.enabled === 'boolean') {
        setShowDownloadTray(e.detail.enabled)
      } else {
        try {
          setShowDownloadTray(localStorage.getItem('mycinema_show_download_tray') !== 'false')
        } catch {}
      }
    }
    window.addEventListener('mycinema_download_tray_changed', handleTrayToggle)
    const handlePersistentControlsChange = (e: any) => {
      if (typeof e?.detail?.enabled === 'boolean') {
        setPersistentWindowControls(e.detail.enabled)
      } else {
        try {
          setPersistentWindowControls(localStorage.getItem('mycinema_persistent_window_controls') === 'true')
        } catch {}
      }
    }
    window.addEventListener('mycinema_window_controls_changed', handlePersistentControlsChange)
    return () => {
      window.removeEventListener('mycinema_download_tray_changed', handleTrayToggle)
      window.removeEventListener('mycinema_window_controls_changed', handlePersistentControlsChange)
    }
  }, [])

  useEffect(() => {
    return () => {
      clearWindowControlsHideTimer()
      clearWindowControlsShowTimer()
      if (appFullscreenTapTimerRef.current) {
        window.clearTimeout(appFullscreenTapTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    let cancelled = false

    const openSharedMedia = async (target: { type: 'movie' | 'series'; tmdbId: number; source?: any }) => {
      try {
        const video = await window.api.getSharedMediaByTmdbId(target.type, target.tmdbId)
        if (cancelled || !video) return

        setPlayingVideo(null)
        openDetail(video, target.source || null)
        navigateToTab(target.type === 'series' ? 'series' : 'movies', { preserveDetail: true })
      } catch (err) {
        console.error('[DeepLink] Failed to open shared media:', err)
      }
    }

    window.api.getPendingSharedMediaTarget()
      .then(target => {
        if (target) openSharedMedia(target)
      })
      .catch(err => console.error('[DeepLink] Pending shared media lookup failed:', err))

    const cleanup = window.api.onOpenSharedMedia(openSharedMedia)

    return () => {
      cancelled = true
      cleanup()
    }
  }, [navigateToTab, openDetail])

  const [sharedCollectionFocus, setSharedCollectionFocus] = useState<{ id: number; nonce: number } | null>(null)

  useEffect(() => {
    let cancelled = false

    const openSharedCollection = async (payload: any) => {
      try {
        const result = await window.api.importSharedCollection(payload)
        if (cancelled || !result?.imported) return

        setPlayingVideo(null)
        void window.api.closeMpvPlayer?.()
        navigateToTab('collections')
        if (typeof result.id === 'number') {
          setSharedCollectionFocus({ id: result.id, nonce: Date.now() })
        }
      } catch (err) {
        console.error('[DeepLink] Failed to open shared collection:', err)
      }
    }

    window.api.getPendingSharedCollectionTarget()
      .then(target => {
        if (target) openSharedCollection(target)
      })
      .catch(err => console.error('[DeepLink] Pending shared collection lookup failed:', err))

    const cleanup = window.api.onOpenSharedCollection(openSharedCollection)

    return () => {
      cancelled = true
      cleanup()
    }
  }, [navigateToTab])

  const [updateState, setUpdateState] = useState<{
    status: 'idle' | 'available' | 'downloading' | 'ready'
    version?: string
    percent?: number
    releaseSummary?: string
    isRestarting?: boolean
  }>({ status: 'idle' })
  const [dismissedUpdateBannerVersion, setDismissedUpdateBannerVersion] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const applyUpdaterStatus = (status: any) => {
      if (!active || !status) return
      if (status.ready || status.status === 'downloaded') {
        setUpdateState({
          status: 'ready',
          version: status.version,
          percent: 100,
          releaseSummary: status.releaseSummary
        })
      } else if (status.status === 'downloading') {
        setUpdateState(prev => ({
          status: 'downloading',
          version: status.version ?? prev.version,
          percent: typeof status.percent === 'number' ? Math.max(0, Math.min(100, Math.round(status.percent))) : prev.percent ?? 0,
          releaseSummary: status.releaseSummary ?? prev.releaseSummary
        }))
      } else if (status.status === 'available') {
        setUpdateState(prev => ({
          status: 'available',
          version: status.version ?? prev.version,
          percent: 0,
          releaseSummary: status.releaseSummary ?? prev.releaseSummary
        }))
      } else if (status.status === 'not-available' || status.status === 'error') {
        setUpdateState(prev => (prev.status === 'ready' ? prev : { status: 'idle' }))
      }
    }

    window.api.getUpdateStatus?.().then(applyUpdaterStatus).catch(() => {})

    const unsubscribeUpdateStatus = window.api.onUpdateStatusChanged?.(applyUpdaterStatus)
    const unsubscribeUpdateDownloaded = window.api.onUpdateDownloaded((info) => {
      if (!active) return
      setUpdateState(prev => ({
        status: 'ready',
        version: info?.version ?? prev.version,
        percent: 100,
        releaseSummary: info?.releaseSummary ?? prev.releaseSummary
      }))
    })
    const unsubscribeOpenUpdatesTab = window.api.onOpenUpdatesTab?.(() => {
      if (!active) return
      navigateToTab('updates')
    })

    const playExternalFile = async (filePath: string) => {
      const normalizedTarget = filePath.toLowerCase()
      let resolvedVideo: Video | null = null
      try {
        const videos: Video[] = await window.api.getVideos()
        const existing = videos?.find((v) => v.file_path?.toLowerCase() === normalizedTarget)
        if (existing) {
          resolvedVideo = existing
        }
      } catch {
        // Fall back to direct external video playback when catalog lookup fails
      }

      if (!active) return
      handlePlayVideo(resolvedVideo || {
        id: -1,
        title: filePath.split(/[\\/]/).pop() || 'Unknown Video',
        file_path: filePath,
        type: 'movie',
        duration: 0,
        isExternal: true
      })
    }

    if (initialExternalFile) {
      window.api.getPendingExternalFile().catch(() => {})
      void playExternalFile(initialExternalFile)
    } else {
      window.api.getPendingExternalFile().then((filePath) => {
        if (active && filePath) void playExternalFile(filePath)
      }).catch(() => {})
    }

    const cleanupOpenExternal = window.api.onOpenExternalFile((filePath: string) => {
      void playExternalFile(filePath)
    })

    return () => {
      active = false
      unsubscribeUpdateStatus?.()
      unsubscribeUpdateDownloaded()
      unsubscribeOpenUpdatesTab?.()
      cleanupOpenExternal()
    }
  }, [])

  const navItems = [
    { id: 'home' as const,     label: 'Home',         icon: <HomeIcon size={20} /> },
    { id: 'movies' as const,   label: 'Movies',       icon: <Film size={20} /> },
    { id: 'series' as const,   label: 'Web Series',   icon: <Tv size={20} /> },
    { id: 'videos' as const,   label: 'Videos',       icon: <VideoIcon size={20} /> },
    // Hidden entirely while the feature is off in Settings.
    ...(focusTubeEnabled
      ? [{ id: 'focustube' as const, label: 'Focus Tube', icon: <FocusTubeIcon size={22} /> }]
      : []),
    ...(browserTabEnabled
      ? [{ id: 'browser' as const, label: 'Browser', icon: <Compass size={20} /> }]
      : []),
    { id: 'collections' as const, label: 'Collections', icon: <Layers size={20} /> },
    { id: 'watchlist' as const, label: 'Watchlist',    icon: <Bookmark size={20} /> },
    { id: 'download' as const,  label: 'Downloads',    icon: <DownloadIcon size={20} /> },
  ]


  const handlePlayVideo = useCallback(async (video: Video) => {
    if (!video.file_path && !video.streamSourceId && !video.streamUrl) {
      console.warn('[handlePlayVideo] Video has no playable source, showing details:', video)
      openDetail(video)
      return
    }

    if (video.streamSourceId) {
      const previousStreamId = activeTempStreamRef.current
      // Switching to a different temp stream (e.g. next episode's magnet):
      // stop the previous one so torrents don't pile up.
      if (previousStreamId && previousStreamId !== video.streamSourceId) {
        window.api.stopTempStream(previousStreamId).catch(() => {})
      }
      activeTempStreamRef.current = video.streamSourceId
    }

    const isMpvAvail = mpvAvailableRef.current || (await window.api.isMpvAvailable?.().catch(() => false))
    if (isMpvAvail) {
      mpvAvailableRef.current = true
    }

    if (moviePlayerEngineRef.current === 'mpv' && isMpvAvail) {
      setPlayingVideo(null)
      setIsMpvPlaying(true)
      clearDetail()
      try {
        const res = await window.api.openMpvPlayer(video)
        if (!res?.ok) {
          console.warn('[Player] MPV failed to open, falling back to Chromium:', res?.error)
          setIsMpvPlaying(false)
          setPlayingVideo(video)
        }
      } catch (err) {
        console.warn('[Player] openMpvPlayer error:', err)
        setIsMpvPlaying(false)
        setPlayingVideo(video)
      }
      return
    }

    clearDetail()
    setPlayingVideo(video)
  }, [clearDetail, openDetail])

  const handleRestartToUpdate = useCallback(() => {
    if (updateState.status !== 'ready' || updateState.isRestarting) return
    setUpdateState(prev => ({ ...prev, isRestarting: true }))
    window.api.installUpdate()
  }, [updateState.status, updateState.isRestarting])

  const clearWindowControlsHideTimer = useCallback(() => {
    if (windowControlsHideTimerRef.current) {
      window.clearTimeout(windowControlsHideTimerRef.current)
      windowControlsHideTimerRef.current = null
    }
  }, [])

  const clearWindowControlsShowTimer = useCallback(() => {
    if (windowControlsShowTimerRef.current) {
      window.clearTimeout(windowControlsShowTimerRef.current)
      windowControlsShowTimerRef.current = null
    }
  }, [])

  const revealWindowControls = useCallback(() => {
    clearWindowControlsShowTimer()
    clearWindowControlsHideTimer()
    setShowWindowControls(true)
  }, [clearWindowControlsHideTimer, clearWindowControlsShowTimer])

  // Hover-intent reveal: only pop the capsule after the cursor lingers in
  // the corner (~160ms), so brush-by mouse passes never flash it.
  // A deliberate move to the very corner always lands it.
  const scheduleWindowControlsReveal = useCallback(() => {
    clearWindowControlsHideTimer()
    if (windowControlsShowTimerRef.current) return
    windowControlsShowTimerRef.current = window.setTimeout(() => {
      windowControlsShowTimerRef.current = null
      setShowWindowControls(true)
    }, 160)
  }, [clearWindowControlsHideTimer])

  const hideWindowControlsSoon = useCallback(() => {
    clearWindowControlsShowTimer()
    clearWindowControlsHideTimer()
    windowControlsHideTimerRef.current = window.setTimeout(() => {
      setShowWindowControls(false)
      windowControlsHideTimerRef.current = null
    }, 800)
  }, [clearWindowControlsHideTimer, clearWindowControlsShowTimer])

  const handleToggleFullscreen = useCallback(async () => {
    if (appFullscreenToggleInFlightRef.current) return
    appFullscreenToggleInFlightRef.current = true
    try {
      const nextState = await window.api.toggleFullscreen()
      setIsFullscreen(nextState)
      if (!nextState) {
        setShowWindowControls(false)
      }
    } finally {
      appFullscreenToggleInFlightRef.current = false
    }
  }, [])

  const handleMinimizeWindow = useCallback(() => {
    window.api.minimizeWindow()
  }, [])

  const handleCloseWindow = useCallback(() => {
    window.api.closeWindow()
  }, [])

  const handleWatchlistChange = useCallback(() => {
    setWatchlistRefreshKey(k => k + 1)
    setHomeRefreshKey(k => k + 1)
  }, [])

  const handlePlayerClose = useCallback(() => {
    const id = activeTempStreamRef.current
    activeTempStreamRef.current = null
    setPlayingVideo(null)
    if (id) {
      // Give Chromium's media pipeline 3.5 seconds as a head-start to
      // release its read handles on the torrent files. The main process
      // has a robust exponential-backoff retry loop (up to 8 attempts,
      // ~30s total) so deletion succeeds even if handles are held longer.
      setTimeout(() => {
        window.api.stopTempStream(id).catch(() => {})
      }, 3500)
    }
    setHomeRefreshKey(k => k + 1)
  }, [])

  const handleStreamChange = useCallback((streamId: string | null) => {
    // Keep the tracked stream in sync with the one the player is really
    // using (episode / magnet switches happen inside the player, so the
    // value set in handlePlayVideo can go stale).
    activeTempStreamRef.current = streamId
  }, [])

  const handleSelectDownloadsTab = useCallback(() => {
    navigateToTab('download')
  }, [navigateToTab])

  const handleOpenDetailFromPage = useCallback((video: Video) => {
    openDetail(video, null)
  }, [openDetail])

  const handleAppSurfaceClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (playingVideo) return

    const target = event.target as HTMLElement
    // Controls, fields, dialogs, selectable text, and the player retain their own interaction model.
    if (target.closest('button, a, input, textarea, select, option, [contenteditable="true"], [role="button"], [role="dialog"], [aria-modal="true"], .select-all, .select-text, [data-fullscreen-gesture-ignore], [data-fullscreen-gesture-scope]')) {
      return
    }

    const selectedText = window.getSelection()?.toString()?.trim()
    if (selectedText) {
      if (appFullscreenTapTimerRef.current) {
        window.clearTimeout(appFullscreenTapTimerRef.current)
        appFullscreenTapTimerRef.current = null
      }
      return
    }

    if (appFullscreenTapTimerRef.current) {
      window.clearTimeout(appFullscreenTapTimerRef.current)
      appFullscreenTapTimerRef.current = null
      void handleToggleFullscreen()
      return
    }

    appFullscreenTapTimerRef.current = window.setTimeout(() => {
      appFullscreenTapTimerRef.current = null
    }, DOUBLE_TAP_WINDOW_MS)
  }, [playingVideo, handleToggleFullscreen])

  // Global keyboard shortcuts for Theme (Ctrl+Shift+T), Fluid Ambient style cycle (Ctrl+Shift+A), and Ambient toggle (Ctrl+Shift+M)
  useEffect(() => {
    const handleGlobalAppearanceShortcut = (e: KeyboardEvent) => {
      if (e.repeat || playingVideo) return
      const target = e.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return

      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey) return
      const key = e.key.toLowerCase()

      if (key === 't') {
        e.preventDefault()
        const nextTheme = theme === 'dark' ? 'light' : 'dark'
        toggleTheme()
        showAppearanceToast({
          kind: nextTheme,
          title: nextTheme === 'light' ? 'Light Theme' : 'Dark Theme',
          subtitle: 'Ctrl+Shift+T'
        })
      } else if (key === 'a') {
        e.preventDefault()
        if (!fluidAmbient) {
          setFluidAmbient(true)
          const currentIdx = Math.max(0, FLUID_AMBIENT_STYLES.findIndex(s => s.id === fluidAmbientStyle))
          const currentPreset = FLUID_AMBIENT_STYLES[currentIdx]
          showAppearanceToast({
            kind: 'ambient',
            title: `Ambient: ${currentPreset.name}`,
            subtitle: `${currentIdx + 1}/${FLUID_AMBIENT_STYLES.length} · Enabled`
          })
          return
        }
        const currentIdx = FLUID_AMBIENT_STYLES.findIndex(s => s.id === fluidAmbientStyle)
        const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % FLUID_AMBIENT_STYLES.length : 0
        const nextPreset = FLUID_AMBIENT_STYLES[nextIdx]
        setFluidAmbientStyle(nextPreset.id)
        showAppearanceToast({
          kind: 'ambient',
          title: `Ambient: ${nextPreset.name}`,
          subtitle: `${nextIdx + 1}/${FLUID_AMBIENT_STYLES.length} · Ctrl+Shift+A`
        })
      } else if (key === 'm') {
        e.preventDefault()
        const nextEnabled = !fluidAmbient
        setFluidAmbient(nextEnabled)
        showAppearanceToast({
          kind: 'ambient',
          title: nextEnabled ? 'Fluid Ambient On' : 'Fluid Ambient Off',
          subtitle: 'Ctrl+Shift+M'
        })
      }
    }

    window.addEventListener('keydown', handleGlobalAppearanceShortcut)
    return () => {
      window.removeEventListener('keydown', handleGlobalAppearanceShortcut)
    }
  }, [playingVideo, theme, toggleTheme, fluidAmbient, setFluidAmbient, fluidAmbientStyle, setFluidAmbientStyle, showAppearanceToast])

  return (
    <div
      className={`flex h-screen bg-background text-text font-sans overflow-hidden ${theme === 'light' ? 'light' : 'dark'}`}
      onClick={handleAppSurfaceClick}
    >
      <TaskbarDownloadProgress />
      <AmbientAtmosphere isPlaybackActive={Boolean(playingVideo)} />
      <WindowControls
        launchFullscreen={launchFullscreen}
        isFullscreen={isFullscreen}
        controlsVisible={showWindowControls || (isFullscreen && persistentWindowControls && !playingVideo) || (!!playingVideo && videoControlsVisible)}
        isOnVideo={!!playingVideo}
        onReveal={revealWindowControls}
        onScheduleReveal={scheduleWindowControlsReveal}
        onHideSoon={hideWindowControlsSoon}
        onMinimize={handleMinimizeWindow}
        onToggleFullscreen={handleToggleFullscreen}
        onClose={handleCloseWindow}
      />

      {/* Popup backdrop blur overlay — sits between WindowControls and main content */}
      <div
        className={`absolute inset-0 z-[200] transition-all duration-300 ${webPopupOpen ? 'pointer-events-auto' : 'pointer-events-none'}`}
        style={webPopupOpen ? { backdropFilter: 'blur(4px)', background: 'rgba(0,0,0,0.35)' } : { backdropFilter: 'blur(0px)', background: 'transparent' }}
      />

      {/* Sidebar */}
      <div className={`group/sidebar relative flex flex-col border-r border-white/5 transition-[width] duration-300 [transition-timing-function:cubic-bezier(0.25,1,0.5,1)] z-[85] will-change-[width] ${isSidebarExpanded ? 'w-64' : 'w-20'}`}>
        
        {/* Toggle Button */}
        <button
          onClick={() => setIsSidebarExpanded(!isSidebarExpanded)}
          className="absolute -right-3.5 top-9 z-50 flex h-7 w-7 items-center justify-center rounded-full bg-[#1a2230] border border-white/10 text-white/70 shadow-xl opacity-0 -translate-x-2 pointer-events-none group-hover/sidebar:opacity-100 group-hover/sidebar:translate-x-0 group-hover/sidebar:pointer-events-auto hover:text-white hover:bg-[#253040] hover:scale-110 transition-all duration-300"
          title={isSidebarExpanded ? "Collapse Sidebar" : "Expand Sidebar"}
        >
          {isSidebarExpanded ? <ChevronLeft size={16} strokeWidth={2.5} /> : <ChevronRight size={16} strokeWidth={2.5} />}
        </button>

        <div className="flex h-24 items-center px-4 w-full overflow-hidden">
          <div className="w-12 h-full flex items-center justify-center flex-shrink-0">
            <img 
              src={appLogo} 
              alt="MyCinema" 
              className="h-11 w-11 rounded-full object-cover shadow-lg shadow-blue-500/10"
            />
          </div>
          <div className={`w-[176px] flex-shrink-0 pl-3 overflow-hidden whitespace-nowrap transition-opacity duration-200 ${isSidebarExpanded ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}>
            <span className="text-xl font-black tracking-tight text-text">MyCinema</span>
          </div>
        </div>
        
        <div className="flex-1 overflow-y-auto overflow-x-hidden scrollbar-hide px-4 space-y-8">
          {/* Main Nav */}
          <nav className="space-y-1">
            {navItems.map(item => {
              const isCollectionStart = item.id === 'collections'

              if (item.id === 'download') {
                return (
                  <React.Fragment key={item.id}>
                    <SidebarDownloadNavItem
                      isActive={activeTab === 'download'}
                      isSidebarExpanded={isSidebarExpanded}
                      onSelect={handleSelectDownloadsTab}
                    />
                  </React.Fragment>
                )
              }

              return (
                <React.Fragment key={item.id}>
                  {isCollectionStart && <div className="my-2 mx-1.5 sidebar-section-divider" />}
                  <button
                    data-tour={item.id === 'focustube' ? 'sidebar-focustube' : undefined}
                    onClick={() => navigateToTab(item.id)}
                    title={!isSidebarExpanded ? item.label : undefined}
                    className={`relative flex items-center text-left rounded-xl border outline-none focus:outline-none transition-all duration-150 ease-out group w-full h-12 overflow-hidden ${
                      activeTab === item.id
                        ? 'nav-item-active font-bold border-transparent'
                        : 'h-12 text-white/45 hover:bg-white/5 hover:text-white border-transparent'
                    }`}
                  >
                    {/* Left Icon: Fixed 48x48px (w-12 h-12) */}
                    <div className="w-12 h-12 flex items-center justify-center text-current relative z-10 flex-shrink-0">
                      <span className="flex items-center justify-center leading-none relative z-10">
                        {item.icon}
                      </span>

                      {'badge' in item && (item as { badge?: string }).badge && (
                        <span
                          title={`${item.label} is in beta`}
                          className={`absolute bottom-1 left-1/2 -translate-x-1/2 inline-flex items-center justify-center rounded border border-amber-300/25 bg-amber-400/15 px-[3px] py-px text-[6px] font-bold uppercase leading-none tracking-[0.08em] text-amber-200/90 transition-opacity duration-200 ${
                            !isSidebarExpanded ? 'opacity-100' : 'opacity-0 pointer-events-none'
                          }`}
                        >
                          {(item as { badge?: string }).badge}
                        </span>
                      )}
                    </div>

                    {/* Right Expanded Content: Width 176px with smooth fade transition */}
                    <div className={`w-[176px] flex-shrink-0 pr-3 overflow-hidden whitespace-nowrap transition-opacity duration-200 ${
                      isSidebarExpanded ? 'opacity-100' : 'opacity-0 pointer-events-none'
                    }`}>
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-bold whitespace-nowrap">{item.label}</span>
                        {'badge' in item && (item as { badge?: string }).badge && (
                          <span
                            title={`${item.label} is in beta — some things may still change`}
                            className="inline-flex items-center rounded border border-amber-300/20 bg-amber-400/10 px-1 py-[1px] text-[8px] font-bold uppercase leading-none tracking-[0.08em] text-amber-200/90 shrink-0"
                          >
                            {(item as { badge?: string }).badge}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                </React.Fragment>
              )
            })}
          </nav>

        </div>

        {/* Collapsed Sidebar Update Indicator (Downloading / Ready) */}
        <div className={`overflow-hidden px-4 transition-all duration-300 ${!isSidebarExpanded && (updateState.status === 'available' || updateState.status === 'downloading') ? 'max-h-16 pb-3 opacity-100' : 'max-h-0 pb-0 opacity-0'}`}>
          <button
            onClick={() => navigateToTab('updates')}
            className="relative mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-sky-500/30 bg-sky-500/10 text-sky-400 transition-all hover:bg-sky-500/20"
            title={
              updateState.version
                ? `Downloading v${updateState.version} (${updateState.percent ?? 0}%)`
                : `Downloading update (${updateState.percent ?? 0}%)`
            }
          >
            <DownloadIcon size={15} className="shrink-0 animate-pulse" />
            <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-sky-400 animate-ping opacity-75" />
          </button>
        </div>

        <div className={`overflow-hidden px-4 transition-all duration-300 ${!isSidebarExpanded && updateState.status === 'ready' ? 'max-h-16 pb-3 opacity-100' : 'max-h-0 pb-0 opacity-0'}`}>
          <button
            className="relative mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-emerald-500/25 bg-emerald-500/10 text-emerald-400 transition-all hover:bg-emerald-500/20 disabled:opacity-60"
            title={updateState.version ? `Restart to install v${updateState.version}` : 'Restart & install update'}
            disabled={updateState.isRestarting}
            onClick={handleRestartToUpdate}
          >
            <DownloadIcon size={15} className="shrink-0" />
            <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)] ring-2 ring-white dark:ring-black/60" />
          </button>
        </div>

        {/* Expanded Sidebar Downloading Card (live progress feedback, no click needed) */}
        <div className={`overflow-hidden px-4 transition-all duration-300 ${isSidebarExpanded && (updateState.status === 'available' || updateState.status === 'downloading') ? 'max-h-40 pb-3 opacity-100' : 'max-h-0 pb-0 opacity-0'}`}>
          <button
            type="button"
            onClick={() => navigateToTab('updates')}
            className="w-full text-left rounded-xl border border-sky-500/25 bg-sky-500/[0.06] p-3.5 transition-colors hover:bg-sky-500/[0.10]"
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-500/15">
                  <DownloadIcon size={13} className="text-sky-400 animate-pulse" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-xs font-bold text-white">
                    {updateState.version ? `Updating · v${updateState.version}` : 'Updating...'}
                  </p>
                  <p className="text-[10.5px] text-white/50">Downloading in background</p>
                </div>
              </div>
              <span className="text-[11px] font-bold tabular-nums text-sky-400 shrink-0">
                {updateState.percent ?? 0}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-sky-400 transition-all duration-300"
                style={{ width: `${Math.max(4, updateState.percent ?? 0)}%` }}
              />
            </div>
          </button>
        </div>

        {/* Expanded Sidebar Ready Card (persistent with release context + actions) */}
        <div className={`overflow-hidden px-4 transition-all duration-300 ${isSidebarExpanded && updateState.status === 'ready' ? 'max-h-72 pb-3 opacity-100' : 'max-h-0 pb-0 opacity-0'}`}>
          <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3.5">
            <div className="flex items-start gap-2.5 mb-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15">
                <DownloadIcon size={15} className="text-emerald-400" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-white">
                  {updateState.version ? `Update Ready · v${updateState.version}` : 'Update Ready'}
                </p>
                <p className="mt-0.5 line-clamp-2 text-[10.5px] leading-snug text-white/55">
                  {updateState.releaseSummary || 'Ready to install on restart'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleRestartToUpdate}
                disabled={updateState.isRestarting}
                className="flex-1 rounded-lg bg-emerald-500 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-400 transition-colors disabled:opacity-60"
              >
                {updateState.isRestarting ? 'Restarting...' : 'Restart & Install'}
              </button>
              <button
                type="button"
                onClick={() => navigateToTab('updates')}
                title="See what's new in this update"
                className="rounded-lg border border-white/15 bg-white/[0.06] px-2.5 py-1.5 text-[11px] font-semibold text-white/80 hover:bg-white/[0.12] hover:text-white transition-colors"
              >
                Info
              </button>
            </div>
          </div>
        </div>

        {/* User Profile */}
        {/* Updates Tab - Positioned directly above Profile / Settings */}
        <div className="px-4 pb-2 mt-auto">
          <button
            onClick={() => navigateToTab('updates')}
            className={`relative w-full h-12 flex items-center text-left rounded-xl border border-transparent outline-none focus:outline-none focus-visible:outline-none transition-[background-color,border-color,color,box-shadow] duration-150 ease-out group overflow-hidden ${
              activeTab === 'updates'
                ? 'nav-item-active font-bold'
                : 'text-white/45 hover:bg-white/5 hover:text-white'
            }`}
            title={!isSidebarExpanded ? 'Updates & Changelog' : undefined}
          >
            <div className="w-12 h-12 flex items-center justify-center text-current relative z-10 flex-shrink-0">
              <Megaphone size={19} strokeWidth={2.2} />
              {showUpdatesNewBadge && !isSidebarExpanded && (
                <span
                  aria-hidden="true"
                  className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-primary shadow-[0_0_8px_rgba(229,9,20,0.9)]"
                />
              )}
            </div>
            <div className={`w-[176px] flex-shrink-0 flex items-center justify-between whitespace-nowrap overflow-hidden transition-opacity duration-200 ${
              isSidebarExpanded ? 'opacity-100 pr-3' : 'opacity-0 pr-0 pointer-events-none'
            }`}>
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-sm font-bold truncate">Updates</span>
                {showUpdatesNewBadge && (
                  <span className="rounded-full bg-primary px-1.5 py-0.5 text-[8px] font-black uppercase tracking-wider text-white shadow-sm shrink-0">
                    New
                  </span>
                )}
              </div>
              <span className="rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[9px] font-black uppercase text-primary shrink-0 ml-1.5">
                v{LATEST_RELEASE.version}
              </span>
            </div>
          </button>
        </div>

        <div className="p-4 pt-0">
          <button
            onClick={() => navigateToTab('settings')}
            className={`relative w-full h-12 flex items-center text-left rounded-xl border transition-[background-color,border-color,box-shadow,transform] duration-150 ease-out outline-none focus:outline-none focus-visible:outline-none group overflow-hidden ${
              activeTab === 'settings'
                ? 'profile-card-active'
                : 'bg-white/[0.04] border-white/10 hover:bg-white/[0.08] hover:border-white/20'
            }`}
            title={!isSidebarExpanded ? `Settings & Profile (${userName})` : undefined}
          >
            {/* Avatar */}
            <div className="w-12 h-12 flex items-center justify-center relative z-10 flex-shrink-0 pointer-events-none">
              <div 
                className={`relative w-8 h-8 rounded-xl ${profileImage && !profileImageFailed ? 'bg-transparent' : 'bg-red-600'} flex items-center justify-center text-white font-black text-sm shadow-md italic transition-transform overflow-hidden ${
                  activeTab === 'settings' ? 'ring-2 ring-white/30' : ''
                }`}
              >
                {profileImage && !profileImageFailed ? (
                  <img
                    src={resolveProfileImageUrl(profileImage) ?? undefined}
                    alt={userName}
                    className="w-full h-full object-cover"
                    onError={() => setProfileImageFailed(true)}
                  />
                ) : (
                  userName.charAt(0).toUpperCase()
                )}
              </div>
            </div>

            {/* Expanded Content */}
            <div className={`w-[176px] flex-shrink-0 flex items-center justify-between overflow-hidden whitespace-nowrap transition-opacity duration-200 ${
              isSidebarExpanded ? 'opacity-100 pr-2' : 'opacity-0 pr-0 pointer-events-none'
            }`}>
              <div className="flex-1 min-w-0 pr-2 text-left">
                <h4 className="text-sm font-bold text-text truncate italic text-left">{userName}</h4>
              </div>
              <div className={`p-1.5 rounded-lg transition-colors flex-shrink-0 ${
                activeTab === 'settings' ? 'text-white' : 'text-white/40 group-hover:text-white'
              }`}>
                <SettingsIcon size={18} className="settings-gear-icon transition-transform duration-300 group-hover:rotate-45" />
              </div>
            </div>
          </button>
        </div>
      </div>

      {/* Main Content */}
      {/* NOTE: only the active page is mounted. Home used to stay mounted with
          opacity-0 (HeroCarousel timers, decoded images, scroll listeners all
          kept running behind Collections/Movies/etc. and caused scroll jank). */}
      <main className="relative flex-1 overflow-hidden">
        {/* The non-home container stays mounted (hidden) when Home is active.
            Home used to own the other branch of this ternary, so visiting it
            unmounted everything — including FocusTube's keep-alive wrapper —
            and killed a minimized FocusTube dock. Every inner page keeps its
            exact conditional mount, so only visibility changed, not lifecycles. */}
        <div ref={activePageScrollRef} className={`absolute inset-0 overflow-y-auto scrollbar-hide ${activeTab === 'home' || activeTab === 'browser' ? 'hidden' : ''}`}>
            <div className="px-8 pt-6 pb-14 max-w-[1600px] mx-auto">
              {activeTab === 'videos'  && <Videos onPlay={handlePlayVideo} />}
              {/* FocusTube stays mounted (hidden) when you leave its tab so its
                  mini-player dock — portalled to document.body — keeps playing
                  across the whole app. `hidden` (display:none) only hides the
                  feed; portal content is unaffected. State (feed, queue,
                  player) is preserved, so coming back resumes where you left. */}
              {focusTubeEnabled && focusTubeMounted && (
                <div className={activeTab === 'focustube' ? 'contents' : 'hidden'}>
                  <FocusTube activeTab={activeTab} />
                </div>
              )}
              {activeTab === 'movies'  && <Movies onPlay={handlePlayVideo} onShowDetail={handleOpenDetailFromPage} />}
              {activeTab === 'series'  && <Series onPlay={handlePlayVideo} onShowDetail={handleOpenDetailFromPage} />}
              {activeTab === 'collections' && <Collections onPlay={handlePlayVideo} onShowDetail={handleOpenDetailFromPage} focusCollectionId={sharedCollectionFocus?.id ?? null} focusNonce={sharedCollectionFocus?.nonce ?? 0} />}
              {activeTab === 'watchlist' && <Watchlist onPlay={handlePlayVideo} onShowDetail={handleOpenDetailFromPage} refreshKey={watchlistRefreshKey} />}
              {activeTab === 'download' && <Download onPlay={handlePlayVideo} onShowDetail={handleOpenDetailFromPage} />}
              {activeTab === 'updates' && <Updates />}
              {activeTab === 'settings' && <SettingsPage />}
            </div>
        </div>
        <div
          ref={homeScrollRef}
          className={`absolute inset-0 overflow-y-auto scrollbar-hide pt-6 pb-14 ${activeTab === 'home' ? '' : 'hidden'}`}
        >
          <Home
            isActive={activeTab === 'home'}
            onPlay={handlePlayVideo}
            onShowDetail={handleOpenDetailFromPage}
            onNavigate={navigateToTab}
            refreshKey={homeRefreshKey}
          />
        </div>
        {browserTabEnabled && activeTab === 'browser' && (
          <div className="absolute inset-0">
            <Browser
              isActive={activeTab === 'browser'}
              isObscured={Boolean(
                currentDetail ||
                playingVideo ||
                isMpvPlaying ||
                showWhatsNew ||
                activeTourId ||
                pendingPowerAction ||
                webPopupOpen
              )}
              isFullscreen={launchFullscreen && isFullscreen}
              onPlay={handlePlayVideo}
              onShowDetail={handleOpenDetailFromPage}
              onOpenDownloads={handleSelectDownloadsTab}
              onWatchlistChange={handleWatchlistChange}
              onWebsiteActiveChange={setBrowserWebsiteActive}
              canReturnToApp={Boolean(browserReturnTarget)}
              returnToAppLabel={browserReturnTarget?.label}
              onReturnToApp={handleReturnFromBrowser}
            />
          </div>
        )}
      </main>

      <DownloadFloatingTray
        visible={Boolean(showDownloadTray && activeTab !== 'download' && !(activeTab === 'browser' && browserWebsiteActive) && !playingVideo)}
        onOpenDownloads={handleSelectDownloadsTab}
      />

      {/* Blackout curtain while MPV is playing or launching to eliminate any background peek */}
      {isMpvPlaying && (
        <div className="fixed inset-0 z-[100] bg-[#0a0a0c] pointer-events-none" />
      )}

      {/* Detail Screen Overlay */}
      {currentDetail && (
        <DetailScreen
          key={`detail-${detailStack.length}-${currentDetail.video.type}-${currentDetail.video.tmdb_id || currentDetail.video.id || currentDetail.video.title}`}
          video={currentDetail.video}
          initialSharedSource={currentDetail.sharedSource}
          onClose={popDetail}
          onPlay={handlePlayVideo}
          onWatchlistChange={handleWatchlistChange}
          onShowDetail={pushDetail}
        />
      )}

      {/* Video Player Overlay */}
      {playingVideo && (
        <VideoPlayer
          video={playingVideo}
          onClose={handlePlayerClose}
          onControlsVisibilityChange={setVideoControlsVisible}
          onStreamChange={handleStreamChange}
        />
      )}

      {showWhatsNew && (
        <WhatsNewOnboarding
          onClose={() => closeWhatsNew(false)}
          onSkipSession={() => setShowWhatsNew(false)}
          onStartTour={() => closeWhatsNew(true)}
          onViewAllUpdates={() => {
            closeWhatsNew(false)
            navigateToTab('updates')
          }}
        />
      )}

      <UpdateReadyBanner
        visible={Boolean(
          updateState.status === 'ready' &&
          !playingVideo &&
          !isMpvPlaying &&
          !showWhatsNew &&
          activeTab !== 'updates' &&
          !(activeTab === 'browser' && browserWebsiteActive) &&
          dismissedUpdateBannerVersion !== (updateState.version || 'ready')
        )}
        isLight={theme === 'light'}
        version={updateState.version}
        releaseSummary={updateState.releaseSummary}
        isRestarting={updateState.isRestarting}
        onRestart={handleRestartToUpdate}
        onWhatsNew={() => {
          setDismissedUpdateBannerVersion(updateState.version || 'ready')
          navigateToTab('updates')
        }}
        onDismiss={() => setDismissedUpdateBannerVersion(updateState.version || 'ready')}
      />

      {activeTourId && TOURS[activeTourId] && (
        <ProductTour
          tour={TOURS[activeTourId]}
          onNavigate={(tab) => navigateToTab(tab as AppTab)}
          onDone={() => {
            markTourSeen(activeTourId)
            setActiveTourId(null)
          }}
        />
      )}

      <WindowControlsGuide launchFullscreen={launchFullscreen} playingVideo={!!playingVideo || isMpvPlaying} />

      {appearanceToast && (
        <div
          role="status"
          aria-live="polite"
          className={`pointer-events-none fixed bottom-7 left-1/2 z-[1250] flex -translate-x-1/2 items-center gap-2.5 rounded-full border px-4 py-2 backdrop-blur-xl animate-in fade-in slide-in-from-bottom-2 duration-150 ${
            theme === 'light'
              ? 'border-slate-200 bg-white/95 text-slate-900 shadow-[0_12px_32px_rgba(15,23,42,0.14)]'
              : 'border-white/15 bg-[#101622]/95 text-white shadow-[0_12px_32px_rgba(0,0,0,0.65)]'
          }`}
        >
          {appearanceToast.kind === 'light' ? (
            <Sun size={15} className="text-amber-500 shrink-0" />
          ) : appearanceToast.kind === 'dark' ? (
            <Moon size={15} className="text-sky-400 shrink-0" />
          ) : (
            <Sparkles size={15} className="text-primary shrink-0" />
          )}
          <span className="text-xs font-bold tracking-tight whitespace-nowrap">{appearanceToast.title}</span>
          {appearanceToast.subtitle && (
            <span className={`text-[10px] font-semibold uppercase tracking-wider whitespace-nowrap ${
              theme === 'light' ? 'text-slate-400' : 'text-white/45'
            }`}>
              {appearanceToast.subtitle}
            </span>
          )}
        </div>
      )}

      {pendingPowerAction && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label="Scheduled power action"
          className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/65 p-4 backdrop-blur-md"
        >
          <div
            className={`power-action-modal relative w-full max-w-md overflow-hidden rounded-2xl border p-6 text-center shadow-2xl ${
              theme === 'light'
                ? 'border-slate-200 bg-white text-slate-900 shadow-[0_24px_60px_rgba(15,23,42,0.18)]'
                : 'keep-dark border-white/15 bg-[#111722] text-white shadow-[0_24px_60px_rgba(0,0,0,0.75)]'
            }`}
          >
            <div
              className={`mx-auto mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl border ${
                pendingPowerAction.action === 'shutdown'
                  ? theme === 'light'
                    ? 'border-red-200 bg-red-50 text-red-600'
                    : 'border-red-500/35 bg-red-500/15 text-red-400'
                  : theme === 'light'
                    ? 'border-amber-200 bg-amber-50 text-amber-600'
                    : 'border-amber-400/35 bg-amber-500/15 text-amber-400'
              }`}
            >
              <Power size={22} />
            </div>

            <h3 className={`text-base font-bold tracking-tight ${theme === 'light' ? 'text-slate-900' : 'text-white'}`}>
              {pendingPowerAction.action === 'shutdown'
                ? 'Shutting Down PC'
                : pendingPowerAction.action === 'sleep'
                  ? 'Putting PC to Sleep'
                  : 'Closing MyCinema'}
            </h3>

            <p className={`mt-1.5 text-xs font-medium ${theme === 'light' ? 'text-slate-600' : 'text-white/70'}`}>
              All downloads finished. Executing in{' '}
              <span
                className={`font-bold tabular-nums ${
                  pendingPowerAction.action === 'shutdown'
                    ? theme === 'light' ? 'text-red-600' : 'text-red-400'
                    : theme === 'light' ? 'text-amber-600' : 'text-amber-300'
                }`}
              >
                {pendingPowerAction.secondsLeft}s
              </span>
              .
            </p>

            {/* Countdown progress track */}
            <div className={`mt-4 h-1.5 w-full overflow-hidden rounded-full ${theme === 'light' ? 'bg-slate-100' : 'bg-white/10'}`}>
              <div
                className={`h-full rounded-full transition-all duration-1000 ease-linear ${
                  pendingPowerAction.action === 'shutdown' ? 'bg-red-500' : 'bg-amber-500'
                }`}
                style={{ width: `${Math.max(0, Math.min(100, (pendingPowerAction.secondsLeft / pendingPowerAction.totalSeconds) * 100))}%` }}
              />
            </div>

            <div className="mt-5 flex justify-center">
              <button
                type="button"
                onClick={() => {
                  setPendingPowerAction(null)
                  void window.api?.cancelPostDownloadAction?.()
                }}
                className="rounded-xl bg-primary px-5 py-2 text-xs font-bold uppercase tracking-wider text-white shadow-lg transition-transform hover:scale-[1.02] active:scale-95"
              >
                Cancel Action
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}


export default App
