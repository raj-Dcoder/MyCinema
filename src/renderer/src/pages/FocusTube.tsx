import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Calendar,
  CalendarDays,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  EyeOff,
  Flame,
  Layers,
  LayoutGrid,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Users,
  X,
  Zap,
  ZapOff,
} from 'lucide-react'
import type { FtCategory, FtChannel, FtVideo } from '../types'
import QuickSubscribeModal from '../components/focus/QuickSubscribeModal'
import FocusTubeCard from '../components/focus/FocusTubeCard'
import FocusTubePlayer from '../components/focus/FocusTubePlayer'
import ChannelManager from '../components/focus/ChannelManager'
import FocusTubeSettingsModal from '../components/focus/FocusTubeSettingsModal'
import FocusTubeIcon from '../components/focus/FocusTubeIcon'
import PageHeader from '../components/PageHeader'
import { categoryDot, formatAgo, formatPublishedExact } from '../utils/focusTube'
import { useTheme } from '../theme/ThemeContext'

const HIDE_SHORTS_KEY = 'mycinema_ft_hide_shorts'
const AUTOPLAY_NEXT_KEY = 'mycinema_ft_autoplay_next'
const SORT_ORDER_KEY = 'mycinema_ft_sort_order'
const DATE_FILTER_KEY = 'mycinema_ft_date_filter'
const SEARCH_SUFFIX_KEY = 'mycinema_ft_search_suffix'

export type FtDateFilter = 'all' | 'today' | 'week'

interface FocusTubeProps {
  activeTab?: string
}

const FocusTube: React.FC<FocusTubeProps> = ({ activeTab = 'focustube' }) => {
  const [categories, setCategories] = useState<FtCategory[]>([])
  const [activeCategoryId, setActiveCategoryId] = useState<number | null>(null)
  const [videos, setVideos] = useState<FtVideo[]>([])
  const [latestPublished, setLatestPublished] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [feedRefreshError, setFeedRefreshError] = useState<string | null>(null)

  const [dateFilter, setDateFilter] = useState<FtDateFilter>(() => {
    try {
      const saved = localStorage.getItem(DATE_FILTER_KEY)
      if (saved === 'today' || saved === 'week') return saved
      return 'all'
    } catch {
      return 'all'
    }
  })

  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>(() => {
    try {
      return localStorage.getItem(SORT_ORDER_KEY) === 'oldest' ? 'oldest' : 'newest'
    } catch {
      return 'newest'
    }
  })

  const [hideShorts, setHideShorts] = useState(() => {
    try {
      return localStorage.getItem(HIDE_SHORTS_KEY) === '1'
    } catch {
      return false
    }
  })
  const [includeSeen, setIncludeSeen] = useState(false)
  const [search, setSearch] = useState('')
  // Player-only autoplay: when ON, finishing a video auto-plays the next
  // unseen video in the current stack instead of closing. Toggled only from
  // inside FocusTubePlayer; persisted here so the queue can advance.
  const [autoplayNext, setAutoplayNext] = useState(() => {
    try {
      return localStorage.getItem(AUTOPLAY_NEXT_KEY) === '1'
    } catch {
      return false
    }
  })

  const [newCategoryName, setNewCategoryName] = useState<string | null>(null)
  // Which pill is awaiting delete confirmation (first click arms, second confirms).
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null)
  // Which pill is being renamed via double-click.
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')
  const [categoryMenu, setCategoryMenu] = useState<{
    category: FtCategory
    x: number
    y: number
  } | null>(null)
  const categoryMenuRef = useRef<HTMLDivElement>(null)
  const [managing, setManaging] = useState(false)
  const [totalChannels, setTotalChannels] = useState(0)
  const [channels, setChannels] = useState<FtChannel[]>([])
  const [youtubeSearchQuery, setYoutubeSearchQuery] = useState<string | null>(null)
  const [youtubeSearchResults, setYoutubeSearchResults] = useState<FtVideo[]>([])
  const [isSearchingYouTube, setIsSearchingYouTube] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [searchDropdownOpen, setSearchDropdownOpen] = useState(false)
  const [searchSuffix, setSearchSuffix] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(SEARCH_SUFFIX_KEY)
      return saved !== null ? saved : 'latest'
    } catch {
      return 'latest'
    }
  })
  const [searchBaseTopic, setSearchBaseTopic] = useState<string | null>(null)
  const [activeSearchFilter, setActiveSearchFilter] = useState<'this_week' | 'today' | 'this_month' | 'relevance'>('this_week')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [playingFromSearch, setPlayingFromSearch] = useState(false)
  const [confirmMarkAll, setConfirmMarkAll] = useState(false)
  const confirmMarkAllTimerRef = useRef<number | null>(null)
  const lastMarkAllClickRef = useRef<number>(0)
  const [subscribeModalChannel, setSubscribeModalChannel] = useState<{
    channelId: string
    title: string
    handle?: string | null
    avatarUrl?: string | null
    videoId?: string
  } | null>(null)

  const subscribedChannelIds = useMemo(() => new Set(channels.map((c) => c.channelId)), [channels])

  const loadChannels = useCallback(async () => {
    try {
      const list = await window.api.ftListChannels()
      setChannels(list || [])
    } catch {
      // Ignore
    }
  }, [])

  useEffect(() => {
    void loadChannels()
  }, [loadChannels])

  const [playing, setPlaying] = useState<{ video: FtVideo; startSeconds: number } | null>(null)

  // ── Carousel scroll controls for categories ──────────────────────────────
  const carouselRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [canScrollLeft, setCanScrollLeft] = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)
  const [sortMenuOpen, setSortMenuOpen] = useState(false)
  const sortDropdownRef = useRef<HTMLDivElement>(null)
  const [dateFilterMenuOpen, setDateFilterMenuOpen] = useState(false)
  const dateFilterDropdownRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!sortMenuOpen && !dateFilterMenuOpen) return
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (sortMenuOpen && sortDropdownRef.current && !sortDropdownRef.current.contains(target)) {
        setSortMenuOpen(false)
      }
      if (dateFilterMenuOpen && dateFilterDropdownRef.current && !dateFilterDropdownRef.current.contains(target)) {
        setDateFilterMenuOpen(false)
      }
    }
    window.addEventListener('pointerdown', handlePointerDown)
    return () => window.removeEventListener('pointerdown', handlePointerDown)
  }, [sortMenuOpen, dateFilterMenuOpen])

  const carouselMaskStyle = useMemo(() => {
    if (canScrollLeft && canScrollRight) {
      return {
        maskImage: 'linear-gradient(to right, transparent 0px, black 36px, black calc(100% - 36px), transparent 100%)',
        WebkitMaskImage: 'linear-gradient(to right, transparent 0px, black 36px, black calc(100% - 36px), transparent 100%)',
      }
    }
    if (canScrollLeft) {
      return {
        maskImage: 'linear-gradient(to right, transparent 0px, black 36px, black 100%)',
        WebkitMaskImage: 'linear-gradient(to right, transparent 0px, black 36px, black 100%)',
      }
    }
    if (canScrollRight) {
      return {
        maskImage: 'linear-gradient(to right, black 0px, black calc(100% - 36px), transparent 100%)',
        WebkitMaskImage: 'linear-gradient(to right, black 0px, black calc(100% - 36px), transparent 100%)',
      }
    }
    return {}
  }, [canScrollLeft, canScrollRight])

  const checkCarouselScroll = useCallback(() => {
    const el = carouselRef.current
    if (!el) return
    setCanScrollLeft(el.scrollLeft > 2)
    setCanScrollRight(el.scrollLeft < el.scrollWidth - el.clientWidth - 2)
  }, [])

  const scrollCarousel = useCallback((direction: 'left' | 'right') => {
    const el = carouselRef.current
    if (!el) return
    const offset = direction === 'left' ? -260 : 260
    el.scrollBy({ left: offset, behavior: 'smooth' })
    window.setTimeout(checkCarouselScroll, 300)
  }, [checkCarouselScroll])

  const handleCarouselWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const el = carouselRef.current
    if (!el) return
    // Allow native horizontal scrolling or Shift+wheel without intervention
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      checkCarouselScroll()
      return
    }
    // Only convert vertical wheel to horizontal if the carousel actually has room to scroll in that direction
    const maxScroll = el.scrollWidth - el.clientWidth
    if (maxScroll <= 0) return
    const canScrollFurther = (e.deltaY > 0 && el.scrollLeft < maxScroll - 1) || (e.deltaY < 0 && el.scrollLeft > 1)
    if (canScrollFurther) {
      el.scrollLeft += e.deltaY
      checkCarouselScroll()
    }
  }, [checkCarouselScroll])

  useEffect(() => {
    const el = carouselRef.current
    checkCarouselScroll()
    const raf = window.requestAnimationFrame(checkCarouselScroll)
    const onResize = () => checkCarouselScroll()
    window.addEventListener('resize', onResize)

    let ro: ResizeObserver | null = null
    if (el && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => checkCarouselScroll())
      ro.observe(el)
      Array.from(el.children).forEach(child => ro?.observe(child))
    }

    return () => {
      window.cancelAnimationFrame(raf)
      window.removeEventListener('resize', onResize)
      ro?.disconnect()
    }
  }, [checkCarouselScroll, categories, youtubeSearchQuery, activeTab, newCategoryName, editingId])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchInputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  // Close category options menu on outside click, scroll, resize, or Escape
  useEffect(() => {
    if (!categoryMenu) return
    const handlePointerDown = (e: MouseEvent) => {
      if (categoryMenuRef.current && !categoryMenuRef.current.contains(e.target as Node)) {
        setCategoryMenu(null)
      }
    }
    const handleClose = () => setCategoryMenu(null)
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCategoryMenu(null)
    }

    window.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('resize', handleClose)
    window.addEventListener('wheel', handleClose, { passive: true })
    window.addEventListener('keydown', handleKey)
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('resize', handleClose)
      window.removeEventListener('wheel', handleClose)
      window.removeEventListener('keydown', handleKey)
    }
  }, [categoryMenu])

  // Progress is read on play rather than fetched for the whole feed.
  const progressCacheRef = useRef(new Map<string, number>())
  // Mirror of the current stack for queue lookups that must not go stale
  // inside async advance handlers.
  const videosRef = useRef<FtVideo[]>([])
  useEffect(() => { videosRef.current = videos }, [videos])
  const searchRef = useRef(search)
  searchRef.current = search
  const feedLoadSeqRef = useRef(0)

  const loadFeed = useCallback(async (categoryId: number | null, opts?: { hideShorts?: boolean; includeSeen?: boolean; search?: string; sortOrder?: 'newest' | 'oldest'; dateFilter?: FtDateFilter }) => {
    const reqId = ++feedLoadSeqRef.current
    const resolvedSearch = opts?.search !== undefined
      ? (opts.search.trim() || null)
      : (searchRef.current.trim() || null)
    const next = await window.api.ftGetFeed({
      categoryId,
      includeSeen: opts?.includeSeen ?? includeSeen,
      hideShorts: opts?.hideShorts ?? hideShorts,
      search: resolvedSearch,
      sortOrder: opts?.sortOrder ?? sortOrder,
      dateFilter: opts?.dateFilter ?? dateFilter,
      limit: 60,
    })
    if (reqId !== feedLoadSeqRef.current) return
    setVideos(next || [])

    const summary = await window.api.ftGetCategorySummary(categoryId)
    if (reqId !== feedLoadSeqRef.current) return
    setLatestPublished(summary?.latestPublished ?? null)
  }, [hideShorts, includeSeen, sortOrder, dateFilter])

  const handleSortChange = useCallback((next: 'newest' | 'oldest') => {
    if (next === sortOrder) return
    setSortOrder(next)
    try {
      localStorage.setItem(SORT_ORDER_KEY, next)
    } catch {}
    void loadFeed(activeCategoryId, { sortOrder: next })
  }, [sortOrder, activeCategoryId, loadFeed])

  const handleDateFilterChange = useCallback((next: FtDateFilter) => {
    if (next === dateFilter) return
    setDateFilter(next)
    try {
      localStorage.setItem(DATE_FILTER_KEY, next)
    } catch {}
    void loadFeed(activeCategoryId, { dateFilter: next })
  }, [dateFilter, activeCategoryId, loadFeed])

  const dateFilterLabel = useMemo(() => {
    switch (dateFilter) {
      case 'today':
        return 'Today'
      case 'week':
        return 'This Week'
      default:
        return 'All'
    }
  }, [dateFilter])

  const isVideoInDateRange = useCallback((video: FtVideo, filter: FtDateFilter): boolean => {
    if (filter === 'all') return true
    if (!video.publishedAt) return false
    const pubTime = new Date(video.publishedAt).getTime()
    if (isNaN(pubTime)) return false
    const now = Date.now()
    const diffMs = now - pubTime

    if (filter === 'today') {
      const pubDate = new Date(pubTime)
      const nowDate = new Date(now)
      const isSameCalendarDay =
        pubDate.getFullYear() === nowDate.getFullYear() &&
        pubDate.getMonth() === nowDate.getMonth() &&
        pubDate.getDate() === nowDate.getDate()

      // Allow same calendar day OR within 24 hours (with 1 hour buffer for future timezone publishing)
      return isSameCalendarDay || (diffMs <= 24 * 60 * 60 * 1000 && diffMs >= -3600000)
    }

    if (filter === 'week') {
      // Within past 7 days (7 * 24h)
      return diffMs <= 7 * 24 * 60 * 60 * 1000 && diffMs >= -3600000
    }

    return true
  }, [])

  const activeCategoryIdRef = useRef<number | null>(activeCategoryId)
  activeCategoryIdRef.current = activeCategoryId
  const avatarRefreshAttemptedRef = useRef(false)

  const loadCategories = useCallback(async () => {
    const list = (await window.api.ftListCategories()) || []
    setCategories(list)
    try {
      const allChannels = await window.api.ftListChannels(null)
      setTotalChannels((allChannels || []).length)
      if (
        !avatarRefreshAttemptedRef.current &&
        allChannels?.some((c) => !c.avatarUrl) &&
        typeof (window.api as any).ftRefreshChannelAvatars === 'function'
      ) {
        avatarRefreshAttemptedRef.current = true
        void (window.api as any).ftRefreshChannelAvatars().then((done: any) => {
          if (done?.updated > 0) {
            void loadFeed(activeCategoryIdRef.current)
          }
        }).catch(() => {})
      }
    } catch {
      // Total is a nicety for badges; per-category counts already came with list.
    }
    return list
  }, [loadFeed])

  // Initial load: default to the first category so the tab never opens empty
  // when the user already has rooms set up.
  useEffect(() => {
    let cancelled = false
    const boot = async () => {
      setLoading(true)
      try {
        const list = await loadCategories()
        if (cancelled) return
        const initialId = list.length ? list[0].id : null
        activeCategoryIdRef.current = initialId
        setActiveCategoryId(initialId)
        if (!cancelled) await loadFeed(initialId)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void boot()
    return () => { cancelled = true }
  }, [])

  useEffect(() => window.api.onFeedUpdated((payload) => {
    const hasNewEntries = (payload?.added ?? 0) > 0 || (payload?.channelIds?.length ?? 0) > 0
    if (hasNewEntries) {
      void loadCategories()
    }
    void loadFeed(activeCategoryId)
  }), [activeCategoryId, loadCategories, loadFeed])

  const selectCategory = useCallback(async (categoryId: number | null) => {
    // Any pill interaction disarms a pending delete confirmation elsewhere.
    setConfirmDeleteId(null)
    setCategoryMenu(null)
    // Re-clicking the active pill (including the two clicks that precede a
    // double-click to rename) must not reload and flash the skeleton.
    if (categoryId === activeCategoryId) return
    setActiveCategoryId(categoryId)
    setVideos([])
    setLoading(true)
    try {
      await loadFeed(categoryId)
    } finally {
      setLoading(false)
    }
  }, [activeCategoryId, loadFeed])

  const toggleShorts = useCallback(() => {
    const next = !hideShorts
    setHideShorts(next)
    try {
      localStorage.setItem(HIDE_SHORTS_KEY, next ? '1' : '0')
    } catch {
      // Persistence is a nicety; the toggle itself must never fail.
    }
    void loadFeed(activeCategoryId, { hideShorts: next })
  }, [hideShorts, activeCategoryId, loadFeed])

  const refresh = useCallback(async () => {
    setRefreshing(true)
    setFeedRefreshError(null)
    try {
      const result = await window.api.ftRefreshFeeds({ force: true })
      const failedCount = Array.isArray(result?.failed) ? result.failed.length : 0
      if (failedCount > 0) {
        setFeedRefreshError(`Could not refresh ${failedCount} channel${failedCount === 1 ? '' : 's'} — check your connection or channel status.`)
      }
      await loadCategories()
      await loadFeed(activeCategoryId)
    } catch (err: any) {
      console.error('[FocusTube] Refresh failed:', err)
      setFeedRefreshError(err?.message || 'Feed refresh failed. Check your connection and try again.')
    } finally {
      setRefreshing(false)
    }
  }, [activeCategoryId, loadCategories, loadFeed])

  const activeCategory = useMemo(
    () => categories.find((category) => category.id === activeCategoryId) || null,
    [categories, activeCategoryId],
  )

  const unseenTotal = useMemo(
    () => categories.reduce((sum, category) => sum + (category.unseenCount || 0), 0),
    [categories],
  )

  // Filter out shorts when hideShorts is enabled and apply active dateFilter.
  const eligibleVideos = useMemo(() => {
    return videos.filter((video) => (!hideShorts || !video.isShort) && isVideoInDateRange(video, dateFilter))
  }, [videos, hideShorts, dateFilter, isVideoInDateRange])

  // Split out so a live stream is never buried in the middle of the stack.
  const liveVideos = useMemo(() => eligibleVideos.filter((video) => video.isLive), [eligibleVideos])
  const restVideos = useMemo(() => {
    const list = eligibleVideos.filter((video) => !video.isLive)
    return [...list].sort((a, b) => {
      const diff = new Date(a.publishedAt).getTime() - new Date(b.publishedAt).getTime()
      return sortOrder === 'oldest' ? diff : -diff
    })
  }, [eligibleVideos, sortOrder])
  // Playback queue = display order (live first, then sorted rest).
  const playQueue = useMemo(() => [...liveVideos, ...restVideos], [liveVideos, restVideos])

  const toggleAutoplayNext = useCallback(() => {
    setAutoplayNext((was) => {
      const next = !was
      try {
        localStorage.setItem(AUTOPLAY_NEXT_KEY, next ? '1' : '0')
      } catch {
        // Persistence is a nicety; the toggle itself must never fail.
      }
      return next
    })
  }, [])

  const getNextInQueue = useCallback((currentVideoId: string): FtVideo | null => {
    if (playingFromSearch) {
      const list = youtubeSearchResults.filter((v) => (!hideShorts || !v.isShort))
      const currentIndex = list.findIndex((video) => video.videoId === currentVideoId)
      if (currentIndex !== -1 && currentIndex + 1 < list.length) {
        return list[currentIndex + 1]
      }
      return null
    }
    const queue = playQueue
    const currentIndex = queue.findIndex((video) => video.videoId === currentVideoId)
    if (currentIndex !== -1) {
      for (let i = currentIndex + 1; i < queue.length; i++) {
        const candidate = queue[i]
        if (candidate && (!candidate.seen || includeSeen)) {
          return candidate
        }
      }
      return null
    }
    return queue.find((v) => (!v.seen || includeSeen) && v.videoId !== currentVideoId) ?? queue[0] ?? null
  }, [playingFromSearch, youtubeSearchResults, hideShorts, playQueue, includeSeen])

  const resolveStartSeconds = useCallback(async (video: FtVideo): Promise<number> => {
    const cached = progressCacheRef.current.get(video.videoId)
    if (cached !== undefined) return cached
    try {
      const progress = await window.api.ftGetProgress(video.videoId)
      const startSeconds = Number(progress?.position || 0)
      progressCacheRef.current.set(video.videoId, startSeconds)
      return startSeconds
    } catch {
      return 0
    }
  }, [])

  const handleCreateCategory = useCallback(async () => {
    const name = (newCategoryName || '').trim()
    if (!name) return
    setNewCategoryName(null)
    const created = await window.api.ftCreateCategory(name)
    await loadCategories()
    if (created?.id) await selectCategory(created.id)
  }, [newCategoryName, loadCategories, selectCategory])

  const handleDeleteCategory = useCallback(async (category: FtCategory) => {
    await window.api.ftDeleteCategory(category.id)
    setConfirmDeleteId(null)
    setEditingId(null)
    setCategoryMenu(null)
    const list = await loadCategories()
    const nextId = list.length ? list[0].id : null
    setActiveCategoryId(nextId)
    await loadFeed(nextId)
  }, [loadCategories, loadFeed])

  const handleRenameCategory = useCallback(async (id: number, name: string) => {
    setEditingId(null)
    const trimmed = name.trim()
    const current = categories.find((category) => category.id === id)
    // Empty or unchanged: just close the editor, no IPC needed.
    if (!trimmed || !current || trimmed === current.name) return
    await window.api.ftUpdateCategory(id, trimmed)
    await loadCategories()
  }, [categories, loadCategories])

  // Reset mark-all confirmation if user switches category
  useEffect(() => {
    setConfirmMarkAll(false)
    lastMarkAllClickRef.current = 0
    if (confirmMarkAllTimerRef.current) window.clearTimeout(confirmMarkAllTimerRef.current)
  }, [activeCategoryId])

  // Clear pending confirmation timer on unmount
  useEffect(() => {
    return () => {
      if (confirmMarkAllTimerRef.current) window.clearTimeout(confirmMarkAllTimerRef.current)
    }
  }, [])

  const handleMarkAllSeen = useCallback(async () => {
    if (confirmMarkAllTimerRef.current) window.clearTimeout(confirmMarkAllTimerRef.current)
    setConfirmMarkAll(false)
    lastMarkAllClickRef.current = 0
    await window.api.ftMarkAllSeen(activeCategoryId)
    await loadCategories()
    await loadFeed(activeCategoryId)
  }, [activeCategoryId, loadCategories, loadFeed])

  const handleMarkAllSeenClick = useCallback(() => {
    const now = Date.now()
    // Second click (within 3 seconds) or double click -> confirm and mark all as seen
    if (confirmMarkAll || (lastMarkAllClickRef.current > 0 && now - lastMarkAllClickRef.current < 3000)) {
      void handleMarkAllSeen()
      return
    }

    // First click: arm confirmation
    lastMarkAllClickRef.current = now
    setConfirmMarkAll(true)
    if (confirmMarkAllTimerRef.current) window.clearTimeout(confirmMarkAllTimerRef.current)
    confirmMarkAllTimerRef.current = window.setTimeout(() => {
      setConfirmMarkAll(false)
      lastMarkAllClickRef.current = 0
    }, 3000)
  }, [confirmMarkAll, handleMarkAllSeen])

  const getCategoryCustomSuffix = useCallback((categoryId?: number | null): string | null => {
    if (!categoryId) return null
    try {
      return localStorage.getItem(`mycinema_ft_cat_suffix_${categoryId}`)
    } catch {
      return null
    }
  }, [])

  const getEffectiveCategorySuffix = useCallback((categoryId?: number | null): string => {
    const custom = getCategoryCustomSuffix(categoryId)
    return custom !== null ? custom : searchSuffix
  }, [getCategoryCustomSuffix, searchSuffix])

  const handleUpdateSearchSuffix = useCallback((newSuffix: string) => {
    setSearchSuffix(newSuffix)
    try {
      localStorage.setItem(SEARCH_SUFFIX_KEY, newSuffix)
    } catch {}
  }, [])

  const handleExecuteYouTubeSearch = useCallback(async (
    query: string,
    baseTopic?: string,
    filterOption?: 'this_week' | 'today' | 'this_month' | 'relevance'
  ) => {
    const trimmed = query.trim()
    if (!trimmed) return
    const filter = filterOption ?? 'this_week'
    setActiveSearchFilter(filter)
    setSearch(trimmed)
    setCategoryMenu(null)
    setSearchDropdownOpen(false)
    setYoutubeSearchQuery(trimmed)
    const topic = baseTopic?.trim() || trimmed.replace(/\s+(latest|news\s+this\s+week|news|today|\d{4})$/i, '').trim() || trimmed
    setSearchBaseTopic(topic)
    setIsSearchingYouTube(true)
    setSearchError(null)
    try {
      const results = await window.api.ftSearchVideos({
        query: trimmed,
        limit: 30,
        uploadDate: filter,
      })
      setYoutubeSearchResults(results || [])
      if (!results || results.length === 0) {
        setSearchError(`No YouTube videos found matching "${trimmed}"`)
      }
    } catch (err: any) {
      setSearchError(err?.message || 'Failed to search YouTube')
      setYoutubeSearchResults([])
    } finally {
      setIsSearchingYouTube(false)
    }
  }, [])

  const handleOpenSubscribeModal = useCallback(async (video: FtVideo) => {
    let target = {
      channelId: video.channelId || '',
      title: video.channelTitle,
      handle: video.channelHandle,
      avatarUrl: video.channelAvatarUrl,
      videoId: video.videoId,
    }
    if (!target.channelId) {
      try {
        const details = await window.api?.ftGetVideoDetails?.(video.videoId)
        if (details?.channelId) {
          target = {
            channelId: details.channelId,
            title: details.channelTitle || target.title,
            handle: details.channelHandle ?? target.handle,
            avatarUrl: details.channelAvatarUrl ?? target.avatarUrl,
            videoId: video.videoId,
          }
        }
      } catch { /* fallback to backend resolution on subscribe */ }
    }
    setSubscribeModalChannel(target)
  }, [])

  const handleClearYouTubeSearch = useCallback(() => {
    setYoutubeSearchQuery(null)
    setYoutubeSearchResults([])
    setSearchBaseTopic(null)
    setActiveSearchFilter('this_week')
    setSearchError(null)
    setSearch('')
    void loadFeed(activeCategoryId, { search: '' })
  }, [activeCategoryId, loadFeed])

  const handlePlayFromSearch = useCallback(async (video: FtVideo) => {
    setPlayingFromSearch(true)
    window.dispatchEvent(new CustomEvent('focustube-tab-changed', { detail: { activeTab: 'focustube' } }))
    let startSeconds = progressCacheRef.current.get(video.videoId) ?? 0
    if (startSeconds === 0) {
      try {
        const progress = await window.api.ftGetProgress(video.videoId)
        startSeconds = Number(progress?.position || 0)
        progressCacheRef.current.set(video.videoId, startSeconds)
      } catch {
        // Ignore
      }
    }
    setPlaying((prev) => (prev?.video.videoId === video.videoId ? prev : { video, startSeconds }))
  }, [])

  const handlePlay = useCallback(async (video: FtVideo) => {
    if (hideShorts && video.isShort) return
    setPlayingFromSearch(false)
    window.dispatchEvent(new CustomEvent('focustube-tab-changed', { detail: { activeTab: 'focustube' } }))
    let startSeconds = progressCacheRef.current.get(video.videoId) ?? 0
    if (startSeconds === 0) {
      try {
        const progress = await window.api.ftGetProgress(video.videoId)
        startSeconds = Number(progress?.position || 0)
        progressCacheRef.current.set(video.videoId, startSeconds)
      } catch {
        // Ignore
      }
    }
    setPlaying((prev) => (prev?.video.videoId === video.videoId ? prev : { video, startSeconds }))
  }, [hideShorts])

  const handleMarkSeen = useCallback(async (videoId: string) => {
    progressCacheRef.current.delete(videoId)
    await window.api.ftSetVideoSeen(videoId, true)
    setPlaying((prev) => (prev && prev.video.videoId === videoId ? { ...prev, video: { ...prev.video, seen: true } } : prev))
    await loadCategories()
    await loadFeed(activeCategoryId)
  }, [activeCategoryId, loadCategories, loadFeed])

  // Autoplay path: the finished video counts as watched, then playback
  // continues with the next unseen video in the same stack. The switch
  // happens first (snappy), the seen-mark + feed refresh follow in the
  // background so the finished card disappears underneath.
  const handleAutoAdvance = useCallback(async (finishedVideoId: string) => {
    const next = getNextInQueue(finishedVideoId)
    progressCacheRef.current.delete(finishedVideoId)

    // Switch video immediately (snappy UX)
    if (next && (!hideShorts || !next.isShort)) {
      const startSeconds = await resolveStartSeconds(next)
      setPlaying({ video: next, startSeconds })
    } else {
      setPlaying((prev) => (prev && prev.video.videoId === finishedVideoId ? { ...prev, video: { ...prev.video, seen: true } } : prev))
    }

    // Persist seen status and refresh categories/feed in the background
    try {
      await window.api.ftSetVideoSeen(finishedVideoId, true)
      if (!playingFromSearch) {
        await loadCategories()
        await loadFeed(activeCategoryId)
      }
    } catch (err) {
      console.error('[FocusTube] Auto-advance refresh failed:', err)
    }
  }, [activeCategoryId, getNextInQueue, hideShorts, loadCategories, loadFeed, playingFromSearch, resolveStartSeconds])

  // Manual "Next" path: skip without marking the current video seen.
  // The player saves the current position before calling this.
  const handleManualNext = useCallback(async (currentVideoId: string) => {
    const next = getNextInQueue(currentVideoId)
    if (!next || (hideShorts && next.isShort)) return
    const startSeconds = await resolveStartSeconds(next)
    setPlaying({ video: next, startSeconds })
  }, [getNextInQueue, hideShorts, resolveStartSeconds])

  const nextUpVideo = useMemo(
    () => (playing ? getNextInQueue(playing.video.videoId) : null),
    // getNextInQueue already reads the live ref; depend on queue + playing
    // so the label refreshes when the feed reloads underneath.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [playing, playQueue],
  )

  const handleSaveProgress = useCallback((videoId: string, position: number) => {
    progressCacheRef.current.set(videoId, position)
    void window.api.ftUpdateProgress(videoId, position)
  }, [])

  const handleToggleSeen = useCallback(async (video: FtVideo) => {
    progressCacheRef.current.delete(video.videoId)
    const nextSeen = !video.seen
    await window.api.ftSetVideoSeen(video.videoId, nextSeen)
    setPlaying((prev) => (prev && prev.video.videoId === video.videoId ? { ...prev, video: { ...prev.video, seen: nextSeen } } : prev))
    await loadCategories()
    await loadFeed(activeCategoryId)
  }, [activeCategoryId, loadCategories, loadFeed])

  const handleObserved = useCallback((videoId: string, observation: { duration?: number | null; ended?: boolean }) => {
    void window.api.ftRecordPlayback(videoId, observation).catch(() => {})
  }, [])

  const handleNotEmbeddable = useCallback((videoId: string) => {
    void window.api.ftMarkNotEmbeddable(videoId)
      .then(() => loadFeed(activeCategoryId))
      .catch(() => {})
  }, [activeCategoryId, loadFeed])

  const runSearch = useCallback(async () => {
    setLoading(true)
    try {
      await loadFeed(activeCategoryId, { search: search.trim() })
    } finally {
      setLoading(false)
    }
  }, [activeCategoryId, loadFeed, search])

  const { theme, ftBrandLock, atmosphericStudioEnabled, currentAccent } = useTheme()
  const isLight = theme === 'light'
  // Keep the signature YouTube red in classic mode or when FocusTube's brand
  // lock is enabled. When ambient colors are active and unlocked, follow the
  // selected ambient palette instead of the independent button accent.
  const focusTubeBrandColor = atmosphericStudioEnabled && !ftBrandLock
    ? currentAccent.hex
    : '#e50914'

  return (
    <div className={`space-y-6 focustube-container ${ftBrandLock ? 'ft-brand-locked' : ''}`}>
      {/* ── TOP HEADER (Consistent PageHeader across all tabs — no banner plate) ── */}
      <PageHeader
        icon={<FocusTubeIcon size={22} variant="wireframe" />}
        title={
          <span>
            <span>Focus</span>
            <span style={{ color: focusTubeBrandColor }}>Tube</span>
          </span>
        }
        subtitle="Distraction-free YouTube feed from your subscribed channels"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* Search bar with ⌘K / Ctrl+K and Hybrid Suggestions */}
            <div className="cinema-search-box relative w-full sm:w-72 md:w-80">
              <Search size={14} className="cinema-search-icon pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-white/35" />
              <input
                ref={searchInputRef}
                value={search}
                onFocus={() => { if (search.trim()) setSearchDropdownOpen(true) }}
                onChange={(event) => {
                  const val = event.target.value
                  setSearch(val)
                  setSearchDropdownOpen(Boolean(val.trim()))
                  if (!val.trim() && youtubeSearchQuery) {
                    handleClearYouTubeSearch()
                  } else if (!youtubeSearchQuery) {
                    void loadFeed(activeCategoryId, { search: val.trim() || undefined })
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    if (search.trim()) {
                      void handleExecuteYouTubeSearch(search.trim())
                    }
                  } else if (event.key === 'Escape') {
                    setSearchDropdownOpen(false)
                    if (youtubeSearchQuery) {
                      handleClearYouTubeSearch()
                    }
                  }
                }}
                placeholder="Search subscriptions or YouTube..."
                aria-label="Search subscriptions or YouTube"
                className="cinema-search-input h-9 w-full rounded-xl border border-white/20 bg-black/40 pl-9 pr-14 text-xs font-medium text-white placeholder:text-white/40 backdrop-blur-xl transition-all focus:border-primary focus:bg-black/60 focus:outline-none focus:ring-2 focus:ring-primary/25"
              />
              {search ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('')
                    setSearchDropdownOpen(false)
                    if (youtubeSearchQuery) {
                      handleClearYouTubeSearch()
                    } else {
                      void runSearch()
                    }
                  }}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-white/30 hover:text-white"
                >
                  <X size={12} />
                </button>
              ) : (
                <kbd className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] font-semibold text-white/30">
                  ⌘K
                </kbd>
              )}

              {/* Hybrid Suggestions Dropdown */}
              {searchDropdownOpen && search.trim() && (
                <div
                  className={`absolute left-0 right-0 top-full mt-1.5 z-50 overflow-hidden rounded-2xl p-1.5 backdrop-blur-xl animate-in fade-in zoom-in-95 duration-150 ${
                    isLight
                      ? 'border border-slate-200/90 bg-white/95 shadow-xl ring-1 ring-slate-900/5'
                      : 'border border-white/10 bg-[#0d0f17]/95 shadow-2xl'
                  }`}
                >
                  {/* Option 1: YouTube Live Search */}
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault()
                      void handleExecuteYouTubeSearch(search.trim())
                    }}
                    className={`w-full flex items-center justify-between rounded-xl p-2.5 text-left transition-colors group ${
                      isLight
                        ? 'bg-red-50 hover:bg-red-100/70 border border-red-200/70 text-slate-800'
                        : 'bg-primary/15 hover:bg-primary/25 border border-primary/30 text-white'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-white shadow-sm">
                        <Search size={13} strokeWidth={2.5} />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold truncate">
                          Search YouTube for <span className="text-primary font-black">&ldquo;{search.trim()}&rdquo;</span>
                        </p>
                        <p className={`text-[10px] ${isLight ? 'text-slate-500' : 'text-white/40'}`}>
                          Watch with side-panel queue & playlist
                        </p>
                      </div>
                    </div>
                    <span
                      className={`hidden sm:inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        isLight
                          ? 'border border-slate-200 bg-white text-slate-600 group-hover:text-slate-900'
                          : 'border border-white/10 bg-white/5 text-white/50 group-hover:text-white'
                      }`}
                    >
                      ↵ Enter
                    </span>
                  </button>

                  {/* Option 2: Subscription Results count indicator */}
                  <div
                    className={`mt-1 flex items-center justify-between px-3 py-1.5 text-[11px] font-medium ${
                      isLight ? 'text-slate-500' : 'text-white/40'
                    }`}
                  >
                    <span>In your subscriptions</span>
                    <span>{videos.length} matching</span>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => void refresh()}
              disabled={refreshing}
              aria-label="Sync latest videos"
              title="Sync latest uploads from YouTube"
              className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-bold transition-colors disabled:opacity-40 ${
                isLight
                  ? 'border border-slate-200/90 bg-white text-slate-700 shadow-sm hover:border-slate-300 hover:bg-slate-50'
                  : 'border border-white/10 bg-white/5 text-white/70 hover:border-white/20 hover:bg-white/10 hover:text-white'
              }`}
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin text-primary' : undefined} />
              <span className="hidden sm:inline">{refreshing ? 'Syncing…' : 'Sync'}</span>
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="FocusTube Settings"
              aria-label="FocusTube Settings"
              className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-bold transition-colors ${
                isLight
                  ? 'border border-slate-200/90 bg-white text-slate-700 shadow-sm hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900'
                  : 'border border-white/10 bg-white/5 text-white/70 hover:border-white/20 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Settings size={13} className={isLight ? 'text-slate-500' : 'text-white/60'} />
              <span className="hidden sm:inline">Settings</span>
            </button>
          </div>
        }
      />

      {/* ── YOUTUBE SEARCH ACTIVE BAR OR CATEGORY CAROUSEL ── */}
      {youtubeSearchQuery ? (
        <div
          className={`flex flex-col gap-3 rounded-2xl p-4 transition-all ${
            isLight
              ? 'border border-slate-200 bg-white shadow-sm'
              : 'border border-white/10 bg-[#0d121b] shadow-lg'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-white shadow-sm">
                <Search size={16} strokeWidth={2.5} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className={`text-sm font-black truncate ${isLight ? 'text-slate-900' : 'text-white'}`}>
                    YouTube Results for &ldquo;{youtubeSearchQuery}&rdquo;
                  </h2>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      isLight
                        ? 'border border-slate-200 bg-slate-100 text-slate-700'
                        : 'border border-white/10 bg-white/10 text-white/80'
                    }`}
                  >
                    {isSearchingYouTube ? 'Searching…' : `${youtubeSearchResults.length} videos`}
                  </span>
                </div>
                <p className={`text-[11px] truncate ${isLight ? 'text-slate-500 font-medium' : 'text-white/40'}`}>
                  Click any video to play; the remaining videos will load in the player side panel playlist
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleClearYouTubeSearch}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition-all ${
                  isLight
                    ? 'border border-slate-200/90 bg-white text-slate-700 shadow-sm hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900'
                    : 'border border-white/10 bg-white/5 text-white/80 hover:bg-white/10 hover:text-white'
                }`}
              >
                <X size={13} />
                <span>Back to Subscriptions</span>
              </button>
            </div>
          </div>

          {/* Quick Filter Chips */}
          {searchBaseTopic && (
            <div className={`flex flex-wrap items-center gap-2 pt-2 border-t ${isLight ? 'border-slate-200/80' : 'border-white/[0.08]'}`}>
              <span className={`text-[11px] font-semibold mr-1 ${isLight ? 'text-slate-500 font-bold' : 'text-white/40'}`}>
                Date Filter:
              </span>

              {/* This Week (Latest) Chip */}
              <button
                type="button"
                onClick={() => void handleExecuteYouTubeSearch(youtubeSearchQuery || searchBaseTopic, searchBaseTopic, 'this_week')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold transition-all ${
                  activeSearchFilter === 'this_week'
                    ? 'bg-primary text-white shadow-md'
                    : isLight
                    ? 'bg-white border border-slate-200/90 text-slate-700 shadow-sm hover:bg-slate-50 hover:text-slate-900'
                    : 'bg-white/5 border border-white/10 text-white/70 hover:border-white/20 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Clock size={12} />
                <span>This Week (Latest)</span>
              </button>

              {/* Today Chip */}
              <button
                type="button"
                onClick={() => void handleExecuteYouTubeSearch(youtubeSearchQuery || searchBaseTopic, searchBaseTopic, 'today')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold transition-all ${
                  activeSearchFilter === 'today'
                    ? 'bg-primary text-white shadow-md'
                    : isLight
                    ? 'bg-white border border-slate-200/90 text-slate-700 shadow-sm hover:bg-slate-50 hover:text-slate-900'
                    : 'bg-white/5 border border-white/10 text-white/70 hover:border-white/20 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Sparkles size={12} />
                <span>Today</span>
              </button>

              {/* This Month Chip */}
              <button
                type="button"
                onClick={() => void handleExecuteYouTubeSearch(youtubeSearchQuery || searchBaseTopic, searchBaseTopic, 'this_month')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold transition-all ${
                  activeSearchFilter === 'this_month'
                    ? 'bg-primary text-white shadow-md'
                    : isLight
                    ? 'bg-white border border-slate-200/90 text-slate-700 shadow-sm hover:bg-slate-50 hover:text-slate-900'
                    : 'bg-white/5 border border-white/10 text-white/70 hover:border-white/20 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Calendar size={12} />
                <span>This Month</span>
              </button>

              {/* Top Relevant Chip */}
              <button
                type="button"
                onClick={() => void handleExecuteYouTubeSearch(youtubeSearchQuery || searchBaseTopic, searchBaseTopic, 'relevance')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold transition-all ${
                  activeSearchFilter === 'relevance'
                    ? 'bg-primary text-white shadow-md'
                    : isLight
                    ? 'bg-white border border-slate-200/90 text-slate-700 shadow-sm hover:bg-slate-50 hover:text-slate-900'
                    : 'bg-white/5 border border-white/10 text-white/70 hover:border-white/20 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Flame size={12} />
                <span>Top Relevant</span>
              </button>
            </div>
          )}
        </div>
      ) : (
      <div className="flex items-center justify-between gap-4 py-1">
        {/* Left: Channels Manager button + Category Carousel */}
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <button
            type="button"
            data-tour="focustube-channels"
            onClick={() => setManaging(true)}
            title="Manage Subscribed Channels"
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl px-3 text-xs font-bold transition-colors ${
              isLight
                ? 'border border-slate-200/90 bg-white text-slate-700 shadow-sm hover:border-slate-300 hover:bg-slate-50'
                : 'border border-white/10 bg-white/5 text-white/75 hover:border-white/20 hover:bg-white/10 hover:text-white'
            }`}
          >
            <SlidersHorizontal size={13} />
            <span>Channels</span>
          </button>

          <div className={`h-5 w-px shrink-0 ${isLight ? 'bg-slate-200' : 'bg-white/10'}`} />

          <div data-tour="focustube-categories" className="relative flex min-w-0 flex-1 items-center">
          {/* Scroll Left Button */}
          {canScrollLeft && (
            <button
              type="button"
              onClick={() => scrollCarousel('left')}
              aria-label="Scroll categories left"
              className="ft-carousel-btn left-0"
            >
              <ChevronLeft size={15} />
            </button>
          )}

          {/* Carousel Scroll Container */}
          <div
            ref={carouselRef}
            onScroll={checkCarouselScroll}
            onWheel={handleCarouselWheel}
            className={`flex items-center gap-2 overflow-x-auto no-scrollbar scroll-smooth py-1.5 ${
              canScrollLeft ? 'pl-8' : ''
            } ${canScrollRight ? 'pr-8' : ''}`}
            style={{
              ...carouselMaskStyle,
              scrollbarWidth: 'none',
              msOverflowStyle: 'none',
            }}
          >
            {/* "All" category pill with icon */}
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => void selectCategory(null)}
                className={`ft-category-pill inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-all ${
                  activeCategoryId === null
                    ? 'bg-primary text-white shadow-[0_0_15px_rgba(var(--c-accent),0.45)]'
                    : 'border border-white/10 bg-white/5 text-white/70 hover:border-white/20 hover:bg-white/10 hover:text-white'
                }`}
              >
                <LayoutGrid size={13} className={activeCategoryId === null ? 'text-white' : 'text-white/60'} />
                <span>All</span>
              </button>
            </div>

            {/* Category pills */}
            {categories.map((category) => {
              const isActive = activeCategoryId === category.id

              if (editingId === category.id) {
                return (
                  <div
                    key={category.id}
                    className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-primary/60 bg-primary/20 py-1 pl-3 pr-1.5"
                  >
                    <input
                      autoFocus
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleRenameCategory(category.id, editName)
                        if (e.key === 'Escape') setEditingId(null)
                      }}
                      onBlur={() => {
                        if (editingId === category.id) void handleRenameCategory(category.id, editName)
                      }}
                      className="w-28 bg-transparent text-xs font-bold text-white focus:outline-none"
                    />
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void handleRenameCategory(category.id, editName)}
                      className="rounded p-1 text-white hover:bg-white/20"
                    >
                      <Check size={12} />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setEditingId(null)}
                      className="rounded p-1 text-white/40 hover:text-white"
                    >
                      <X size={12} />
                    </button>
                  </div>
                )
              }

              if (confirmDeleteId === category.id) {
                return (
                  <div
                    key={category.id}
                    className="inline-flex shrink-0 items-center gap-2 rounded-xl border border-red-500/50 bg-red-500/20 px-3 py-1.5 text-xs font-bold text-red-200"
                  >
                    <span>Delete {category.name}?</span>
                    <button
                      type="button"
                      onClick={() => void handleDeleteCategory(category)}
                      className="rounded-full bg-red-500 p-1 text-white hover:bg-red-600"
                    >
                      <Check size={12} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded-full p-1 text-white/50 hover:text-white"
                    >
                      <X size={12} />
                    </button>
                  </div>
                )
              }

              const hasUnseen = Boolean(category.unseenCount && category.unseenCount > 0)

              return (
                <div key={category.id} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => void selectCategory(category.id)}
                    onDoubleClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      setConfirmDeleteId(null)
                      const rect = e.currentTarget.getBoundingClientRect()
                      setCategoryMenu({
                        category,
                        x: Math.max(10, Math.min(rect.left, window.innerWidth - 170)),
                        y: rect.bottom + 6,
                      })
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      setCategoryMenu(null)
                      setConfirmDeleteId(null)
                      const suffix = getEffectiveCategorySuffix(category.id).trim()
                      const finalQuery = suffix ? `${category.name} ${suffix}` : category.name
                      void handleExecuteYouTubeSearch(finalQuery, category.name, 'this_week')
                    }}
                    title={`${category.name}${hasUnseen ? ` (${category.unseenCount} new)` : ''} · Right-click to search YouTube (${getEffectiveCategorySuffix(category.id) ? `+${getEffectiveCategorySuffix(category.id)}` : 'exact'}) · Double-click for options`}
                    className={`ft-category-pill inline-flex items-center rounded-xl px-4 py-1.5 text-xs font-bold transition-all ${
                      isActive
                        ? 'bg-primary text-white shadow-[0_0_15px_rgba(var(--c-accent),0.45)]'
                        : 'border border-white/10 bg-white/5 text-white/70 hover:border-white/20 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <span className="truncate">{category.name}</span>
                  </button>


                </div>
              )
            })}

            {/* + Add Category Pill */}
            {newCategoryName === null ? (
              <button
                type="button"
                onClick={() => setNewCategoryName('')}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-dashed border-white/20 px-3 py-1.5 text-xs font-bold text-white/40 transition-colors hover:border-primary/60 hover:bg-primary/10 hover:text-white"
              >
                <Plus size={13} />
                <span>Add</span>
              </button>
            ) : (
              <div className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-primary/50 bg-primary/10 py-1 pl-2.5 pr-1">
                <input
                  autoFocus
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreateCategory()
                    if (e.key === 'Escape') setNewCategoryName(null)
                  }}
                  placeholder="Category name"
                  aria-label="New category name"
                  className="w-28 bg-transparent text-xs font-bold text-white placeholder:text-white/30 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleCreateCategory()}
                  className="rounded p-1 text-white hover:bg-white/20"
                  aria-label="Create category"
                >
                  <Check size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => setNewCategoryName(null)}
                  className="rounded p-1 text-white/40 hover:text-white"
                  aria-label="Cancel"
                >
                  <X size={12} />
                </button>
              </div>
            )}
          </div>

          {/* Scroll Right Button */}
          {canScrollRight && (
            <button
              type="button"
              onClick={() => scrollCarousel('right')}
              aria-label="Scroll categories right"
              className="ft-carousel-btn right-0"
            >
              <ChevronRight size={15} />
            </button>
          )}
          </div>
        </div>

        {/* Visual separator + Right side: Modern Unified Compact Toolbar Controls */}
        <div className={`h-5 w-px shrink-0 ${isLight ? 'bg-slate-200' : 'bg-white/10'}`} />

        <div data-tour="focustube-feed" className="flex shrink-0 items-center gap-2">
          {/* 0. Date Filter Chip with Popover Dropdown */}
          <div className="relative" ref={dateFilterDropdownRef}>
            <button
              type="button"
              onClick={() => setDateFilterMenuOpen((prev) => !prev)}
              title={`Filtered by upload date: ${dateFilterLabel} (click to change)`}
              className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition-all ${
                dateFilter !== 'all'
                  ? 'border border-primary/60 bg-primary/20 text-white shadow-[0_0_12px_rgba(var(--c-accent),0.35)]'
                  : 'border border-white/10 bg-white/5 text-white/80 hover:border-white/20 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Calendar size={13} className={dateFilter !== 'all' ? 'text-primary' : 'text-white/70'} />
              <span>{dateFilterLabel}</span>
              <ChevronDown size={11} className={`text-white/50 transition-transform ${dateFilterMenuOpen ? 'rotate-180' : ''}`} />
            </button>

            {dateFilterMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 z-40 w-36 overflow-hidden rounded-xl border border-white/10 bg-[#0d0f17]/95 p-1 shadow-2xl backdrop-blur-xl animate-in fade-in zoom-in-95 duration-100">
                {(['all', 'today', 'week'] as const).map((filterOpt) => (
                  <button
                    key={filterOpt}
                    type="button"
                    onClick={() => {
                      handleDateFilterChange(filterOpt)
                      setDateFilterMenuOpen(false)
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold transition-colors ${
                      dateFilter === filterOpt
                        ? 'bg-primary/20 text-white font-bold'
                        : 'text-white/70 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      {filterOpt === 'all' && <Clock size={12} />}
                      {filterOpt === 'today' && <Calendar size={12} />}
                      {filterOpt === 'week' && <CalendarDays size={12} />}
                      <span>{filterOpt === 'all' ? 'All' : filterOpt === 'today' ? 'Today' : 'This Week'}</span>
                    </div>
                    {dateFilter === filterOpt && <Check size={12} className="text-primary" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 1. Sort Order Chip with Popover Dropdown */}
          <div className="relative" ref={sortDropdownRef}>
            <button
              type="button"
              onClick={() => setSortMenuOpen((prev) => !prev)}
              title={`Sorted by ${sortOrder === 'newest' ? 'Newest' : 'Oldest'} uploads (click to change)`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs font-semibold text-white/80 transition-all hover:border-white/20 hover:bg-white/10 hover:text-white"
            >
              {sortOrder === 'newest' ? (
                <ArrowDownWideNarrow size={13} className="text-white/70" />
              ) : (
                <ArrowUpNarrowWide size={13} className="text-white/70" />
              )}
              <span>{sortOrder === 'newest' ? 'Newest' : 'Oldest'}</span>
              <ChevronDown size={11} className={`text-white/50 transition-transform ${sortMenuOpen ? 'rotate-180' : ''}`} />
            </button>

            {sortMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 z-40 w-36 overflow-hidden rounded-xl border border-white/10 bg-[#0d0f17]/95 p-1 shadow-2xl backdrop-blur-xl animate-in fade-in zoom-in-95 duration-100">
                <button
                  type="button"
                  onClick={() => {
                    handleSortChange('newest')
                    setSortMenuOpen(false)
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold transition-colors ${
                    sortOrder === 'newest'
                      ? 'bg-primary/20 text-white font-bold'
                      : 'text-white/70 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <ArrowDownWideNarrow size={12} />
                  <span>Newest First</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleSortChange('oldest')
                    setSortMenuOpen(false)
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold transition-colors ${
                    sortOrder === 'oldest'
                      ? 'bg-primary/20 text-white font-bold'
                      : 'text-white/70 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <ArrowUpNarrowWide size={12} />
                  <span>Oldest First</span>
                </button>
              </div>
            )}
          </div>

          {/* 2. Hide Shorts Compact Chip */}
          <button
            type="button"
            role="switch"
            aria-checked={hideShorts}
            onClick={toggleShorts}
            title={hideShorts ? 'Shorts are hidden (click to show)' : 'Shorts are visible (click to hide)'}
            className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition-all ${
              hideShorts
                ? 'border border-primary/60 bg-primary/20 text-white shadow-[0_0_12px_rgba(var(--c-accent),0.35)]'
                : 'border border-white/10 bg-white/5 text-white/60 hover:border-white/20 hover:bg-white/10 hover:text-white'
            }`}
          >
            {hideShorts ? (
              <ZapOff size={13} className="text-primary" />
            ) : (
              <Zap size={13} className="text-white/60" />
            )}
            <span>Shorts</span>
          </button>

          {/* 3. Hide Watched Compact Chip */}
          <button
            type="button"
            role="switch"
            aria-checked={!includeSeen}
            onClick={() => {
              const next = !includeSeen
              setIncludeSeen(next)
              void loadFeed(activeCategoryId, { includeSeen: next })
            }}
            title={!includeSeen ? 'Watched videos are hidden (click to show)' : 'Watched videos are included (click to hide)'}
            className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition-all ${
              !includeSeen
                ? 'border border-primary/60 bg-primary/20 text-white shadow-[0_0_12px_rgba(var(--c-accent),0.35)]'
                : 'border border-white/10 bg-white/5 text-white/60 hover:border-white/20 hover:bg-white/10 hover:text-white'
            }`}
          >
            {!includeSeen ? (
              <EyeOff size={13} className="text-primary" />
            ) : (
              <Eye size={13} className="text-white/60" />
            )}
            <span>Watched</span>
          </button>

          {/* 4. Mark All Seen Button (Double-click / 2-step confirmation to prevent accidental clicks) */}
          <button
            type="button"
            onClick={handleMarkAllSeenClick}
            onDoubleClick={(e) => {
              e.preventDefault()
              void handleMarkAllSeen()
            }}
            title={confirmMarkAll ? 'Click again to confirm mark all as seen' : 'Mark all videos in this category as seen (Double click)'}
            className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-xl border transition-all ${
              confirmMarkAll
                ? 'border-amber-400/60 bg-amber-400/20 px-2.5 text-amber-300 shadow-[0_0_12px_rgba(251,191,36,0.3)] animate-pulse'
                : 'w-8 border-white/10 bg-white/5 text-white/70 hover:border-white/20 hover:bg-white/10 hover:text-white'
            }`}
            aria-label="Mark all as seen"
          >
            <CheckCheck size={14} className={confirmMarkAll ? 'text-amber-300' : ''} />
            {confirmMarkAll && (
              <span className="text-[11px] font-bold tracking-tight">Confirm?</span>
            )}
          </button>
        </div>
      </div>
      )}

      {feedRefreshError && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-2xl border border-amber-400/20 bg-amber-400/[0.06] px-4 py-2.5 text-xs font-semibold text-amber-200/90">
          <span>{feedRefreshError}</span>
          <button
            type="button"
            onClick={() => setFeedRefreshError(null)}
            aria-label="Dismiss refresh notice"
            className="rounded-lg p-1 text-amber-200/60 hover:bg-amber-400/15 hover:text-amber-100"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {youtubeSearchQuery ? (
        isSearchingYouTube ? (
          <div className="flex flex-col items-center justify-center gap-4 py-28 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-red-600/10 text-red-500 shadow-xl border border-red-500/20">
              <RefreshCw size={28} className="animate-spin" />
            </div>
            <div className="space-y-1">
              <h3 className="text-lg font-bold text-white">Searching YouTube…</h3>
              <p className="text-xs text-white/40">
                Finding videos for &ldquo;{youtubeSearchQuery}&rdquo;
              </p>
            </div>
          </div>
        ) : searchError && youtubeSearchResults.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-4 rounded-3xl border border-dashed border-white/10 py-24 text-center">
            <Search size={52} strokeWidth={1} className="text-white/20" />
            <h3 className="text-xl font-black text-white">
              {searchError.startsWith('No YouTube videos') ? 'No videos found' : 'Search failed'}
            </h3>
            <p className="max-w-md text-xs font-medium text-white/40">
              {searchError}
            </p>
            <button
              type="button"
              onClick={handleClearYouTubeSearch}
              className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-bold text-white/60 hover:bg-white/10 hover:text-white"
            >
              <X size={13} /> Back to Subscriptions
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-x-5 gap-y-8 md:grid-cols-3 lg:grid-cols-4">
              {youtubeSearchResults.map((video) => (
                <FocusTubeCard
                  key={video.videoId}
                  video={video}
                  onPlay={(item) => void handlePlayFromSearch(item)}
                  onToggleSeen={(item) => void handleToggleSeen(item)}
                  onOpenSubscribeModal={(ch) => setSubscribeModalChannel(ch)}
                />
              ))}
            </div>
          </div>
        )
      ) : loading ? (
        <div className="grid grid-cols-2 gap-x-5 gap-y-8 md:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 8 }, (_, index) => (
            <div key={index}>
              <div className="skeleton aspect-video w-full rounded-xl" />
              <div className="skeleton mt-3 h-3.5 w-4/5 rounded" />
              <div className="skeleton mt-2 h-3 w-1/3 rounded" />
            </div>
          ))}
        </div>
      ) : playQueue.length > 0 ? (
        <div className="space-y-10">
          {liveVideos.length > 0 && (
            <section className="space-y-5">
              <div className="flex items-center gap-2.5">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-red-500" />
                </span>
                <h3 className="text-sm font-black uppercase italic tracking-wider text-white">Live now</h3>
                <span className="rounded-md bg-red-500/15 px-2 py-0.5 text-[10px] font-black tabular-nums tracking-widest text-red-300">
                  {liveVideos.length}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-x-5 gap-y-8 md:grid-cols-3 lg:grid-cols-4">
                {liveVideos.map((video) => (
                  <FocusTubeCard
                    key={video.videoId}
                    video={video}
                    onPlay={(item) => void handlePlay(item)}
                    onToggleSeen={(item) => void handleToggleSeen(item)}
                    onOpenSubscribeModal={(ch) => setSubscribeModalChannel(ch)}
                  />
                ))}
              </div>
            </section>
          )}

          <div className="grid grid-cols-2 gap-x-5 gap-y-8 md:grid-cols-3 lg:grid-cols-4">
            {restVideos.map((video) => (
              <FocusTubeCard
                key={video.videoId}
                video={video}
                onPlay={(item) => void handlePlay(item)}
                onToggleSeen={(item) => void handleToggleSeen(item)}
                onOpenSubscribeModal={(ch) => setSubscribeModalChannel(ch)}
              />
            ))}
          </div>
        </div>
      ) : !search.trim() && dateFilter !== 'all' && !(activeCategory && (activeCategory.channelCount ?? 0) === 0 && (activeCategory.playlistCount ?? 0) === 0) ? (
        <div className="flex flex-col items-center justify-center gap-4 rounded-3xl border border-dashed border-white/10 py-24 text-center">
          <Calendar size={52} strokeWidth={1} className="text-white/20" />
          <h3 className="text-xl font-black uppercase italic text-white">
            No videos uploaded {dateFilter === 'today' ? 'today' : 'this week'}
          </h3>
          <p className="max-w-md text-xs font-bold uppercase tracking-widest text-white/35">
            None of the videos in this category match the &ldquo;{dateFilterLabel}&rdquo; date filter
          </p>
          <button
            type="button"
            onClick={() => handleDateFilterChange('all')}
            className="mt-2 inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-bold text-white hover:bg-white/10 transition-colors"
          >
            Show All Videos
          </button>
        </div>
      ) : search.trim() ? (
        <div className="flex flex-col items-center justify-center gap-4 rounded-3xl border border-dashed border-white/10 py-24 text-center">
          <Search size={52} strokeWidth={1} className="text-white/20" />
          <h3 className="text-xl font-black uppercase italic text-white">No matches</h3>
          <p className="max-w-md text-xs font-bold uppercase tracking-widest text-white/35">
            Nothing in your subscriptions matches “{search}”
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 mt-2">
            <button
              type="button"
              onClick={() => void handleExecuteYouTubeSearch(search.trim())}
              className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white shadow-lg hover:bg-red-500 transition-colors"
            >
              <Search size={13} strokeWidth={2.5} /> Search YouTube for &ldquo;{search.trim()}&rdquo;
            </button>
            <button
              type="button"
              onClick={() => { setSearch(''); void runSearch() }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-bold text-white/60 hover:bg-white/10 hover:text-white"
            >
              <X size={13} /> Clear search
            </button>
          </div>
        </div>
      ) : activeCategory && (activeCategory.channelCount ?? 0) === 0 && (activeCategory.playlistCount ?? 0) === 0 ? (
        <div className="flex flex-col items-center justify-center gap-5 rounded-3xl border border-dashed border-white/10 py-24 text-center">
          <div className="flex h-20 w-20 items-center justify-center rounded-2xl border border-white/[0.07] bg-white/[0.03] text-white/25">
            <Users size={34} strokeWidth={1.5} />
          </div>
          <div className="space-y-2">
            <h3 className="text-2xl font-black uppercase italic tracking-tight text-white">
              No channels or playlists in {activeCategory.name} yet
            </h3>
            <p className="mx-auto max-w-md text-xs font-bold uppercase tracking-widest text-white/40">
              Subscribe to channels or playlists to fill this category
            </p>
            <button
              type="button"
              onClick={() => setManaging(true)}
              className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-primary px-5 py-2.5 text-xs font-black uppercase tracking-widest text-white shadow-[0_10px_30px_-12px_rgba(var(--c-accent),0.9)] transition-colors hover:bg-primary/85"
            >
              <Plus size={14} /> Add to {activeCategory.name}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center gap-5 rounded-3xl border border-dashed border-white/10 py-24 text-center">
          <div className="flex h-20 w-20 items-center justify-center rounded-2xl border border-emerald-400/15 bg-emerald-400/[0.06] text-emerald-400/70">
            <CheckCheck size={34} strokeWidth={1.5} />
          </div>
          <div className="space-y-2">
            <h3 className="text-2xl font-black uppercase italic tracking-tight text-white">
              {activeCategory ? `${activeCategory.name} is clear` : 'Nothing new'}
            </h3>
            <p className="mx-auto max-w-md text-xs font-bold uppercase tracking-widest text-white/35">
              You have watched everything from your channels here
              {latestPublished ? `. Last upload ${formatAgo(latestPublished)} ago, on ${formatPublishedExact(latestPublished)}` : ''}
            </p>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={refreshing}
              className="mt-2 inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-xs font-black uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40"
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : undefined} />
              {refreshing ? 'Checking' : 'Check for new'}
            </button>
          </div>
        </div>
      )}

      {managing && (
        <ChannelManager
          categories={categories}
          initialCategoryId={activeCategoryId}
          onClose={() => setManaging(false)}
          onChanged={() => { void loadCategories(); void loadFeed(activeCategoryId) }}
        />
      )}

      {subscribeModalChannel && (
        <QuickSubscribeModal
          channel={subscribeModalChannel}
          categories={categories}
          onClose={() => setSubscribeModalChannel(null)}
          onSubscribed={(channelId) => {
            setChannels((prev) => [...prev, {
              channelId,
              title: subscribeModalChannel?.title || '',
              handle: subscribeModalChannel?.handle || null,
              avatarUrl: subscribeModalChannel?.avatarUrl || null,
              position: 0
            } as any])
            void loadChannels()
            void loadCategories()
            void loadFeed(activeCategoryId)
          }}
          onCreateCategory={async (name) => {
            const cat = await window.api.ftCreateCategory(name)
            await loadCategories()
            return cat
          }}
        />
      )}

      {playing && (
        <FocusTubePlayer
          activeTab={activeTab}
          // No key on videoId on purpose: the player shell (the element we
          // put into fullscreen) must stay the SAME DOM node across Next /
          // auto-advance. Keying by videoId unmounted the shell, which makes
          // the browser exit fullscreen and the next video starts windowed.
          // The player already resets all per-video state on video.videoId.
          key="focustube-player"
          video={playing.video}
          startSeconds={playing.startSeconds}
          categoryName={playingFromSearch ? 'YouTube Search' : (activeCategory ? activeCategory.name : 'All')}
          categories={categories}
          onSelectCategory={(id) => {
            setPlayingFromSearch(false)
            void selectCategory(id)
          }}
          queue={playingFromSearch ? youtubeSearchResults : playQueue}
          isSearchQueue={playingFromSearch}
          isChannelSubscribed={subscribedChannelIds.has(playing.video.channelId)}
          subscribedChannelIds={subscribedChannelIds}
          subscribedChannels={channels}
          onSubscribeChannel={async (ch, categoryId) => {
            if (typeof categoryId === 'number') {
              const res = await window.api.ftSubscribeChannel(
                {
                  channelId: ch.channelId,
                  title: ch.title,
                  handle: ch.handle ?? null,
                  avatarUrl: ch.avatarUrl ?? null,
                  videoId: ch.videoId,
                },
                [categoryId],
              )
              if (res && 'error' in res && res.error) {
                throw new Error(res.error)
              }
              const resolvedId = (res && 'channelId' in res && res.channelId) ? res.channelId : ch.channelId
              if (resolvedId) {
                const nextCategoryIds = (res && 'categoryIds' in res && Array.isArray(res.categoryIds))
                  ? res.categoryIds
                  : [categoryId]
                setChannels((prev) => {
                  const exists = prev.some((c) => c.channelId === resolvedId)
                  if (exists) {
                    return prev.map((c) => (c.channelId === resolvedId ? { ...c, categoryIds: nextCategoryIds } : c))
                  }
                  return [...prev, {
                    channelId: resolvedId,
                    title: (res && 'title' in res && res.title) || ch.title,
                    handle: (res && 'handle' in res ? res.handle : ch.handle) ?? null,
                    avatarUrl: (res && 'avatarUrl' in res ? res.avatarUrl : ch.avatarUrl) ?? null,
                    categoryIds: nextCategoryIds,
                    position: 0,
                  } as any]
                })
              }
              void loadChannels()
              void loadCategories()
              void loadFeed(activeCategoryId)
            } else {
              setSubscribeModalChannel(ch)
            }
          }}
          onUpdateChannelCategories={async (channelId, categoryIds) => {
            const ok = await window.api.ftSetChannelCategories(channelId, categoryIds)
            if (!ok) {
              throw new Error('Could not update channel categories')
            }
            setChannels((prev) =>
              prev.map((c) => (c.channelId === channelId ? { ...c, categoryIds } : c)),
            )
            void loadChannels()
            void loadCategories()
            void loadFeed(activeCategoryId)
          }}
          onUnsubscribeChannel={async (channelId) => {
            const ok = await window.api.ftDeleteChannel(channelId)
            if (!ok) {
              throw new Error('Could not unsubscribe from this channel')
            }
            setChannels((prev) => prev.filter((c) => c.channelId !== channelId))
            void loadChannels()
            void loadCategories()
            void loadFeed(activeCategoryId)
          }}
          onSelectVideo={(item) => {
            if (playingFromSearch) {
              void handlePlayFromSearch(item)
            } else {
              void handlePlay(item)
            }
          }}
          onToggleSeen={(item) => void handleToggleSeen(item)}
          onClose={() => setPlaying(null)}
          onMarkSeen={(videoId) => void handleMarkSeen(videoId)}
          onSaveProgress={handleSaveProgress}
          onObserved={handleObserved}
          onNotEmbeddable={handleNotEmbeddable}
          autoplayNext={autoplayNext}
          onToggleAutoplayNext={toggleAutoplayNext}
          hasNext={!!nextUpVideo}
          nextTitle={nextUpVideo?.title ?? null}
          onAutoAdvance={(videoId) => void handleAutoAdvance(videoId)}
          onManualNext={(videoId) => void handleManualNext(videoId)}
          onSyncVideoFromPip={(videoId, restoreTime) => {
            const list = playingFromSearch ? youtubeSearchResults : playQueue
            const matched = list.find((v) => v.videoId === videoId) || videosRef.current.find((v) => v.videoId === videoId)
            if (!matched) return
            if (restoreTime > 3) progressCacheRef.current.set(videoId, restoreTime)
            setPlaying({ video: matched, startSeconds: restoreTime })
          }}
          hideShorts={hideShorts}
          sortOrder={sortOrder}
          onToggleSortOrder={handleSortChange}
        />
      )}

      {/* Category options context menu (opened via double-click on category pill) */}
      {categoryMenu && (
        <div
          ref={categoryMenuRef}
          style={{
            position: 'fixed',
            left: `${categoryMenu.x}px`,
            top: `${categoryMenu.y}px`,
          }}
          className={`z-50 min-w-[155px] overflow-hidden rounded-xl p-1.5 shadow-2xl backdrop-blur-2xl animate-in fade-in zoom-in-95 duration-100 ${
            isLight
              ? 'border border-slate-200/90 bg-white/95 text-slate-800 shadow-xl ring-1 ring-slate-900/5'
              : 'border border-white/15 bg-[#14161f]/95 text-white/80 ring-1 ring-black/50'
          }`}
        >
          <div className={`px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider truncate max-w-[180px] ${
            isLight ? 'text-slate-400' : 'text-white/40'
          }`}>
            {categoryMenu.category.name}
          </div>
          <button
            type="button"
            onClick={() => {
              const cat = categoryMenu.category
              setCategoryMenu(null)
              setEditingId(cat.id)
              setEditName(cat.name)
              setConfirmDeleteId(null)
            }}
            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold transition-colors ${
              isLight ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-900' : 'text-white/80 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Pencil size={13} className={isLight ? 'text-slate-400' : 'text-white/60'} />
            <span>Rename</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const cat = categoryMenu.category
              setCategoryMenu(null)
              const suffix = getEffectiveCategorySuffix(cat.id).trim()
              const finalQuery = suffix ? `${cat.name} ${suffix}` : cat.name
              void handleExecuteYouTubeSearch(finalQuery, cat.name, 'this_week')
            }}
            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold transition-colors ${
              isLight ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-900' : 'text-white/80 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Search size={13} className="text-primary" />
            <span>Search YouTube</span>
          </button>
          <div className={`my-1 border-t ${isLight ? 'border-slate-200' : 'border-white/10'}`} />
          <button
            type="button"
            onClick={() => {
              const cat = categoryMenu.category
              setCategoryMenu(null)
              setConfirmDeleteId(cat.id)
            }}
            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold transition-colors ${
              isLight ? 'text-red-600 hover:bg-red-50 hover:text-red-700' : 'text-red-400 hover:bg-red-500/15 hover:text-red-300'
            }`}
          >
            <Trash2 size={13} className={isLight ? 'text-red-500' : 'text-red-400/80'} />
            <span>Delete</span>
          </button>
        </div>
      )}

      {/* FocusTube Dedicated Settings Modal */}
      <FocusTubeSettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        searchSuffix={searchSuffix}
        onUpdateSearchSuffix={handleUpdateSearchSuffix}
        hideShorts={hideShorts}
        onToggleHideShorts={toggleShorts}
        autoplayNext={autoplayNext}
        onToggleAutoplayNext={toggleAutoplayNext}
        sortOrder={sortOrder}
        onToggleSortOrder={handleSortChange}
      />
    </div>
  )
}

export default React.memo(FocusTube)
