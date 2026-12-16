import React, { useMemo, useState, useEffect, useRef, useCallback } from 'react'
import { Video, WatchlistIntent } from '../types'
import VideoCard, { VideoCardSkeleton } from '../components/VideoCard'
import PageHeader from '../components/PageHeader'
import WatchlistIntentPicker from '../components/WatchlistIntentPicker'
import { compareWatchlistItems, getWatchlistIntent, normalizeWatchlistIntent } from '../utils/watchlistIntent'
import { useTheme } from '../theme/ThemeContext'
import { AlertCircle, Bookmark, BookmarkCheck, CalendarDays, Film, Hourglass, LayoutGrid, Loader2, RefreshCw, Search, Tv, Zap, X } from 'lucide-react'

interface WatchlistProps {
  onPlay: (video: Video) => void
  onShowDetail: (video: Video) => void
  refreshKey?: number
}

interface TMDBResult {
  id: number
  title?: string
  name?: string
  media_type: 'movie' | 'tv'
  poster_path: string | null
  backdrop_path: string | null
  overview: string
  release_date?: string
  first_air_date?: string
  vote_average: number
}

type WatchlistFilter = 'all' | WatchlistIntent

type PickerState =
  | { kind: 'search'; result: TMDBResult; existing: Video | null }
  | { kind: 'manage'; video: Video }
  | null

const TMDB_IMG = 'https://image.tmdb.org/t/p'

const FILTER_TABS: { id: WatchlistFilter; label: string; icon: React.ReactNode; hint: string }[] = [
  { id: 'all', label: 'All', icon: <LayoutGrid size={13} />, hint: 'All saved titles' },
  { id: 'asap', label: 'ASAP', icon: <Zap size={13} fill="currentColor" />, hint: 'Tonight or tomorrow' },
  { id: 'weekend', label: 'Weekend', icon: <CalendarDays size={13} />, hint: 'Friday-night fuel' },
  { id: 'someday', label: 'Someday', icon: <Hourglass size={13} />, hint: 'Rainy-day stash' }
]

const intentOf = (video: Video): WatchlistIntent => getWatchlistIntent(video as any) ?? 'someday'

// The watchlist is one inbox with three lanes: ASAP / Weekend / Someday.
// DetailScreen files every save into a lane; this tab filters and groups by it.
const Watchlist: React.FC<WatchlistProps> = ({ onPlay, onShowDetail, refreshKey = 0 }) => {
  const { theme } = useTheme()
  const isLightTheme = theme === 'light'
  const [items, setItems] = useState<Video[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<TMDBResult[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [activeFilter, setActiveFilter] = useState<WatchlistFilter>('all')
  const [picker, setPicker] = useState<PickerState>(null)
  const [pickerBusy, setPickerBusy] = useState<WatchlistIntent | null>(null)
  const [pickerRemoving, setPickerRemoving] = useState(false)
  const isInitialLoad = useRef(true)
  const searchCacheRef = useRef<Map<string, TMDBResult[]>>(new Map())

  const fetchWatchlist = useCallback(async () => {
    if (isInitialLoad.current) {
      setLoading(true)
    }

    try {
      setLoadError(null)
      const data = await window.api.getWatchlist()
      setItems(Array.isArray(data) ? data : [])
    } catch (err) {
      console.error('[Watchlist] Fetch error:', err)
      setLoadError('Could not load your watchlist.')
    } finally {
      setLoading(false)
      isInitialLoad.current = false
    }
  }, [])

  const findExisting = (tmdbId: number, mediaType?: 'movie' | 'tv' | 'series') => {
    const normalizedType = mediaType === 'tv' || mediaType === 'series' ? 'series' : mediaType === 'movie' ? 'movie' : null
    return items.find(item => item.tmdb_id === tmdbId && (!normalizedType || item.type === normalizedType)) || null
  }

  const toExternalVideo = (item: TMDBResult, priority: WatchlistIntent = 'someday'): Video => {
    const title = item.title || item.name || 'Untitled'
    const type = item.media_type === 'tv' ? 'series' : 'movie'
    const releaseYear = (item.release_date || item.first_air_date || '').slice(0, 4)

    return {
      id: item.id,
      tmdb_id: item.id,
      title,
      file_path: '',
      type,
      poster_path: item.poster_path ? `${TMDB_IMG}/w780${item.poster_path}` : undefined,
      backdrop_path: item.backdrop_path ? `${TMDB_IMG}/w1280${item.backdrop_path}` : undefined,
      overview: item.overview,
      vote_average: item.vote_average,
      release_year: releaseYear ? Number(releaseYear) : undefined,
      isExternal: true,
      is_watchlist: true,
      category: 'Watchlist',
      priority
    }
  }

  const clearSearch = () => {
    setQuery('')
    setResults([])
    setSearchError(null)
  }

  useEffect(() => {
    const trimmed = query.trim()

    if (!trimmed) {
      setResults([])
      setSearching(false)
      setSearchError(null)
      return
    }

    const cacheKey = trimmed.toLowerCase()
    const cached = searchCacheRef.current.get(cacheKey)
    if (cached) {
      setResults(cached)
      setSearching(false)
      setSearchError(null)
      return
    }

    let cancelled = false
    setSearching(true)
    setSearchError(null)

    const timer = window.setTimeout(async () => {
      try {
        const data = await window.api.searchTMDB(trimmed)
        if (cancelled) return

        const filtered = (data || [])
          .filter((item: TMDBResult) => item.media_type === 'movie' || item.media_type === 'tv')
          .slice(0, 12)

        searchCacheRef.current.set(cacheKey, filtered)
        setResults(filtered)
      } catch (err) {
        console.error('[Watchlist] TMDB search error:', err)
        if (!cancelled) {
          setResults([])
          setSearchError('Online search is unavailable right now.')
        }
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 150)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query])

  useEffect(() => {
    void fetchWatchlist()
    return window.api.onLibraryUpdated(() => { void fetchWatchlist() })
  }, [fetchWatchlist])

  useEffect(() => {
    if (isInitialLoad.current) return
    void fetchWatchlist()
  }, [refreshKey, fetchWatchlist])

  const counts = useMemo(() => {
    const next = { all: items.length, asap: 0, weekend: 0, someday: 0 } as Record<WatchlistFilter, number>
    for (const item of items) next[intentOf(item)] += 1
    return next
  }, [items])

  const visibleItems = useMemo(() => {
    const filtered = activeFilter === 'all'
      ? items
      : items.filter(item => intentOf(item) === activeFilter)
    return [...filtered].sort(compareWatchlistItems)
  }, [activeFilter, items])

  const trimmedQuery = query.trim()
  const isSearchActive = trimmedQuery.length > 0

  const matchingSavedItems = useMemo(() => {
    if (!isSearchActive) return [] as Video[]
    const q = trimmedQuery.toLowerCase()
    return items.filter(item =>
      [item.title, item.series_name, item.release_year?.toString(), item.genres]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q)
    )
  }, [items, isSearchActive, trimmedQuery])

  const handlePickerSelect = async (intent: WatchlistIntent) => {
    if (!picker || pickerBusy || pickerRemoving) return
    setPickerBusy(intent)
    setActionError(null)
    try {
      if (picker.kind === 'search') {
        const { result, existing } = picker
        if (existing) {
          if (existing.isExternal && existing.tmdb_id) {
            await window.api.setWatchlistPriority({ tmdbId: existing.tmdb_id, isExternal: true, priority: intent })
          } else if (!existing.isExternal) {
            await window.api.setWatchlistPriority({ videoId: existing.id, isExternal: false, priority: intent })
          }
        } else {
          await window.api.addToWatchlistExternal(toExternalVideo(result, intent))
        }
      } else {
        const video = picker.video
        if (video.isExternal && video.tmdb_id) {
          await window.api.setWatchlistPriority({ tmdbId: video.tmdb_id, isExternal: true, priority: intent })
        } else if (!video.isExternal) {
          await window.api.setWatchlistPriority({ videoId: video.id, isExternal: false, priority: intent })
        }
      }
      await fetchWatchlist()
      setPicker(null)
    } catch (err) {
      console.error('[Watchlist] Save error:', err)
      setActionError('Could not update watchlist lane. Please try again.')
    } finally {
      setPickerBusy(null)
    }
  }

  const handlePickerRemove = async () => {
    if (!picker || pickerBusy || pickerRemoving) return
    setPickerRemoving(true)
    setActionError(null)
    try {
      if (picker.kind === 'search') {
        if (picker.existing?.isExternal && picker.existing.tmdb_id) {
          await window.api.removeFromWatchlistExternal(picker.existing.tmdb_id)
        } else if (picker.existing && !picker.existing.isExternal) {
          await window.api.toggleWatchlist(picker.existing.id)
        }
      } else {
        const video = picker.video
        if (video.isExternal && video.tmdb_id) {
          await window.api.removeFromWatchlistExternal(video.tmdb_id)
        } else if (!video.isExternal) {
          await window.api.toggleWatchlist(video.id)
        }
      }
      await fetchWatchlist()
      setPicker(null)
    } catch (err) {
      console.error('[Watchlist] Remove error:', err)
      setActionError('Could not remove title from watchlist.')
    } finally {
      setPickerRemoving(false)
    }
  }

  const totalTitles = items.length

  const pickerTitle =
    picker?.kind === 'search'
      ? picker.result.title || picker.result.name || 'Untitled'
      : picker?.kind === 'manage'
        ? (picker.video.type === 'series' && picker.video.series_name ? picker.video.series_name : picker.video.title)
        : ''
  const pickerPoster =
    picker?.kind === 'search'
      ? (picker.result.poster_path ? `${TMDB_IMG}/w500${picker.result.poster_path}` : null)
      : picker?.kind === 'manage'
        ? (picker.video.poster_path?.startsWith('http')
            ? picker.video.poster_path
            : picker.video.poster_path
              ? `media://file/${encodeURIComponent(picker.video.poster_path)}`
              : null)
        : null
  const pickerCurrent: WatchlistIntent | null =
    picker?.kind === 'search'
      ? (picker.existing ? intentOf(picker.existing) : null)
      : picker?.kind === 'manage'
        ? intentOf(picker.video)
        : null
  const pickerHasExisting = picker?.kind === 'search' ? Boolean(picker.existing) : true

  const renderCard = (video: Video) => {
    const intent = intentOf(video)
    return (
      <VideoCard
        key={`${video.isExternal ? 'external' : 'local'}-${video.type}-${video.tmdb_id || video.id}`}
        video={video}
        onPlay={onPlay}
        onShowDetail={onShowDetail}
        watchlistIntent={intent}
      />
    )
  }

  return (
    <div className="space-y-5">
      <PageHeader
        icon={<Bookmark size={22} />}
        title="Your Watchlist"
        subtitle={`${totalTitles} saved title${totalTitles === 1 ? '' : 's'} · ${counts.asap} ASAP · ${counts.weekend} Weekend · ${counts.someday} Someday`}
        className="watchlist-header"
        actions={
          <div className="cinema-search-box group relative w-full sm:w-[280px]">
            <Search className="cinema-search-icon absolute left-3 top-1/2 -translate-y-1/2 text-white/35 transition-colors group-focus-within:text-primary" size={17} />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search movies or series to save"
              className="cinema-search-input h-11 w-full rounded-xl border border-white/20 bg-black/40 py-2 pl-10 pr-10 text-sm font-bold text-white outline-none backdrop-blur-xl transition-all placeholder:text-white/40 focus:border-primary focus:bg-black/60 focus:ring-2 focus:ring-primary/25"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="cinema-search-clear absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-white/40 transition-colors hover:bg-white/10 hover:text-white"
                aria-label="Clear watchlist search"
              >
                <X size={16} />
              </button>
            )}
          </div>
        }
      />

      {actionError && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs font-bold text-red-300">
          <div className="flex items-center gap-2">
            <AlertCircle size={14} className="shrink-0" />
            <span>{actionError}</span>
          </div>
          <button type="button" onClick={() => setActionError(null)} className="opacity-70 hover:opacity-100" aria-label="Dismiss error">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Lane filter — premium segmented control with live counts */}
      {totalTitles > 0 && !isSearchActive && (
        <div className="flex flex-wrap items-center gap-2">
          {FILTER_TABS.map(tab => {
            const isActive = activeFilter === tab.id
            const count = counts[tab.id]
            const pillStyle: React.CSSProperties = tab.id === 'asap'
              ? isActive
                ? {
                    background: 'linear-gradient(135deg, #dc2626, #f97316)',
                    borderColor: '#f87171',
                    color: '#ffffff',
                    boxShadow: '0 8px 22px rgba(239, 68, 68, 0.36)'
                  }
                : isLightTheme
                  ? {
                      backgroundColor: '#fee2e2',
                      borderColor: '#fca5a5',
                      color: '#b91c1c'
                    }
                  : {
                      backgroundColor: 'rgba(127, 29, 29, 0.45)',
                      borderColor: 'rgba(248, 113, 113, 0.45)',
                      color: '#fca5a5'
                    }
              : tab.id === 'weekend'
                ? isActive
                  ? {
                      background: 'linear-gradient(135deg, #7c3aed, #4f46e5)',
                      borderColor: '#a78bfa',
                      color: '#ffffff',
                      boxShadow: '0 8px 22px rgba(139, 92, 246, 0.36)'
                    }
                  : isLightTheme
                    ? {
                        backgroundColor: '#ede9fe',
                        borderColor: '#c4b5fd',
                        color: '#6d28d9'
                      }
                    : {
                        backgroundColor: 'rgba(76, 29, 149, 0.45)',
                        borderColor: 'rgba(167, 139, 250, 0.45)',
                        color: '#ddd6fe'
                      }
                : tab.id === 'someday'
                  ? isActive
                    ? {
                        background: 'linear-gradient(135deg, #0d9488, #059669)',
                        borderColor: '#5eead4',
                        color: '#ffffff',
                        boxShadow: '0 8px 22px rgba(20, 184, 166, 0.34)'
                      }
                    : isLightTheme
                      ? {
                          backgroundColor: '#ccfbf1',
                          borderColor: '#5eead4',
                          color: '#0f766e'
                        }
                      : {
                          backgroundColor: 'rgba(17, 94, 89, 0.45)',
                          borderColor: 'rgba(94, 234, 212, 0.45)',
                          color: '#99f6e4'
                        }
                  : isActive
                    ? isLightTheme
                      ? { backgroundColor: '#0f172a', borderColor: '#0f172a', color: '#ffffff', boxShadow: '0 8px 20px rgba(15, 23, 42, 0.18)' }
                      : { backgroundColor: '#ffffff', borderColor: '#ffffff', color: '#0f172a', boxShadow: '0 8px 20px rgba(255, 255, 255, 0.2)' }
                    : isLightTheme
                      ? { backgroundColor: 'rgba(255, 255, 255, 0.92)', borderColor: 'rgba(15, 23, 42, 0.18)', color: '#334155' }
                      : { backgroundColor: 'rgba(15, 23, 42, 0.55)', borderColor: 'rgba(255, 255, 255, 0.14)', color: 'rgba(255, 255, 255, 0.72)' }

            return (
              <button
                key={tab.id}
                data-lane={tab.id}
                onClick={() => setActiveFilter(tab.id)}
                title={tab.hint}
                aria-pressed={isActive}
                style={pillStyle}
                className="watchlist-filter-tab flex h-9 items-center gap-2 rounded-full border px-3.5 text-[11px] font-black uppercase tracking-[0.1em] backdrop-blur-md transition-all hover:brightness-105 active:scale-95"
              >
                {tab.icon}
                {tab.label}
                <span
                  style={{
                    backgroundColor: isActive
                      ? (tab.id === 'all' && !isLightTheme ? 'rgba(15, 23, 42, 0.12)' : 'rgba(0, 0, 0, 0.22)')
                      : (isLightTheme ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.12)'),
                    color: 'inherit'
                  }}
                  className="rounded-full px-1.5 py-px text-[10px] font-black"
                >
                  {count}
                </span>
              </button>
            )
          })}
          <span className="ml-1 hidden text-[10px] font-semibold text-white/25 lg:block">
            Tip — open any title and re-file its lane without removing it.
          </span>
        </div>
      )}

      {searching && (
        <div className="flex items-center gap-2 text-xs font-bold text-white/40">
          <Loader2 size={14} className="animate-spin" /> Searching…
        </div>
      )}

      {isSearchActive && matchingSavedItems.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white/75">
              Saved in your watchlist ({matchingSavedItems.length})
            </h3>
            <button
              onClick={clearSearch}
              className="text-xs font-bold text-muted hover:text-primary transition-colors"
            >
              Back to Watchlist
            </button>
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {matchingSavedItems.map(renderCard)}
          </div>
        </div>
      )}

      {results.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white/60">Online Results — pick a lane to save</h3>
            <button
              onClick={clearSearch}
              className="text-xs font-bold text-muted hover:text-primary transition-colors"
            >
              Back to Watchlist
            </button>
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {results.map(item => {
              const existing = findExisting(item.id, item.media_type)
              const alreadyAdded = Boolean(existing)
              const existingIntent = existing ? intentOf(existing) : null
              return (
                <button
                  key={`${item.media_type}-${item.id}`}
                  onClick={() => setPicker({ kind: 'search', result: item, existing })}
                  className="group text-left"
                  title={alreadyAdded ? `Saved · ${existingIntent?.toUpperCase()} — click to change lane` : 'Pick a lane to save'}
                >
                  <div className="relative aspect-[2/3] w-full rounded-2xl overflow-hidden bg-secondary shadow-lg ring-1 ring-white/5 group-hover:ring-primary/50 transition-all duration-300 group-hover:-translate-y-1">
                    {item.poster_path ? (
                      <img
                        src={`${TMDB_IMG}/w500${item.poster_path}`}
                        alt={item.title || item.name}
                        className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                        loading="lazy"
                      />
                    ) : (
                      <div className="h-full w-full flex items-center justify-center text-muted/40">
                        <Film size={36} />
                      </div>
                    )}

                    <div className="absolute top-3 left-3 z-10 px-2 py-0.5 bg-black/60 backdrop-blur-md rounded-lg border border-white/10 flex items-center gap-1.5">
                      {item.media_type === 'movie' ? <Film size={10} /> : <Tv size={10} />}
                      <span className="text-[8px] font-black text-white uppercase tracking-widest">
                        {item.media_type === 'movie' ? 'Movie' : 'Series'}
                      </span>
                    </div>

                    <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                      <div className={`w-12 h-12 rounded-full flex items-center justify-center shadow-xl transition-transform duration-300 ${
                        alreadyAdded ? 'bg-primary text-white scale-100' : 'bg-red-600 text-white scale-75 group-hover:scale-100'
                      }`}>
                        {alreadyAdded ? (
                          <BookmarkCheck size={22} fill="currentColor" />
                        ) : (
                          <Bookmark size={22} />
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1 px-1 pt-3">
                    <h3 className="text-sm font-bold text-white truncate leading-tight group-hover:text-primary transition-colors">
                      {item.title || item.name}
                    </h3>
                    <p className="text-[10px] font-bold text-muted uppercase tracking-wider">
                      {(item.release_date || item.first_air_date || '----').slice(0, 4)}
                      {alreadyAdded && existingIntent ? ` · Saved · ${existingIntent.toUpperCase()}` : ''}
                    </p>
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {[1,2,3,4,5,6].map(i => (
            <VideoCardSkeleton key={i} />
          ))}
        </div>
      ) : loadError && items.length === 0 ? (
        <div className="cinema-empty-card flex flex-col items-center justify-center min-h-[340px] rounded-3xl border border-white/15 bg-black/40 backdrop-blur-xl p-10 text-center shadow-2xl space-y-4">
          <AlertCircle size={40} className="text-amber-400/80" />
          <div className="space-y-1">
            <h3 className="text-xl font-black text-white">Failed to load watchlist</h3>
            <p className="text-xs font-medium text-white/50">{loadError}</p>
          </div>
          <button
            type="button"
            onClick={() => { void fetchWatchlist() }}
            className="inline-flex items-center gap-2 rounded-xl border border-primary/35 bg-primary/15 px-4 py-2 text-xs font-black uppercase tracking-widest text-primary hover:bg-primary/25 transition-colors"
          >
            <RefreshCw size={14} />
            Retry
          </button>
        </div>
      ) : isSearchActive ? (
        !searching && results.length === 0 && matchingSavedItems.length === 0 ? (
          <div className="cinema-empty-card flex flex-col items-center justify-center min-h-[300px] rounded-3xl border border-white/15 bg-black/40 backdrop-blur-xl p-10 text-center shadow-2xl">
            <div className="cinema-empty-icon mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-white/15 bg-white/5 text-white/50">
              {searchError ? <AlertCircle size={26} className="text-amber-400" /> : <Search size={24} />}
            </div>
            <h3 className="cinema-empty-title text-xl font-black text-white">
              {searchError ? 'Search unavailable' : 'No matching titles found'}
            </h3>
            <p className="cinema-empty-sub mt-1 max-w-sm text-xs font-medium text-white/50">
              {searchError || `No saved or online movies/series matched "${trimmedQuery}".`}
            </p>
            <button
              type="button"
              onClick={clearSearch}
              className="mt-5 rounded-xl border border-white/15 bg-white/[0.06] px-5 py-2.5 text-[11px] font-black uppercase tracking-widest text-white/80 transition-all hover:bg-white/15 hover:text-white active:scale-95"
            >
              Back to Watchlist
            </button>
          </div>
        ) : null
      ) : items.length > 0 ? (
        visibleItems.length > 0 ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {visibleItems.map(renderCard)}
          </div>
        ) : (
          <div className="cinema-empty-card flex flex-col items-center justify-center min-h-[340px] rounded-3xl border border-white/15 bg-black/40 backdrop-blur-xl p-10 text-center shadow-2xl">
            <div className={`cinema-empty-icon mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-white/15 shadow-lg ${
              activeFilter === 'asap' ? 'bg-red-500/10 text-red-400'
              : activeFilter === 'weekend' ? 'bg-violet-500/10 text-violet-300'
              : 'bg-teal-400/10 text-teal-200'
            }`}>
              {activeFilter === 'asap' ? <Zap size={28} fill="currentColor" /> : activeFilter === 'weekend' ? <CalendarDays size={28} /> : <Hourglass size={28} />}
            </div>
            <div className="space-y-1.5">
              <h3 className="cinema-empty-title text-xl font-black text-white">
                No {activeFilter === 'asap' ? 'ASAP' : activeFilter === 'weekend' ? 'Weekend' : 'Someday'} picks yet
              </h3>
              <p className="cinema-empty-sub max-w-sm text-[12px] font-medium text-white/50">
                {activeFilter === 'asap'
                  ? 'File something as ASAP and it jumps to the top of your queue.'
                  : activeFilter === 'weekend'
                    ? 'Save a cozy binge for Friday night — it will wait here.'
                    : 'Your rainy-day stash is empty. Older saves without a lane rest here.'}
              </p>
            </div>
            <button
              onClick={() => setActiveFilter('all')}
              className="mt-6 rounded-xl border border-white/15 bg-white/[0.06] px-5 py-2.5 text-[11px] font-black uppercase tracking-widest text-white/70 transition-all hover:bg-white/15 hover:text-white active:scale-95"
            >
              Show everything
            </button>
          </div>
        )
      ) : (
        <div className="cinema-empty-card flex flex-col items-center justify-center min-h-[380px] rounded-3xl border border-white/15 bg-black/40 backdrop-blur-xl p-10 text-center shadow-2xl transition-all">
          <div className="cinema-empty-icon mb-6 flex h-16 w-16 items-center justify-center rounded-2xl border border-white/15 bg-primary/10 text-primary shadow-lg">
            <Bookmark size={28} />
          </div>
          <div className="space-y-2">
            <h3 className="cinema-empty-title text-2xl font-black italic tracking-tight text-white">Watchlist is empty</h3>
            <p className="cinema-empty-sub text-sm font-medium text-white/50">Search movies or series, then file each one as ASAP, Weekend or Someday.</p>
          </div>
        </div>
      )}

      {/* Shared lane picker — search saves and in-tab moves use the same sheet */}
      <WatchlistIntentPicker
        open={Boolean(picker)}
        currentIntent={pickerCurrent}
        title={pickerTitle}
        subtitle={
          picker?.kind === 'search'
            ? `${picker.result.media_type === 'tv' ? 'Series' : 'Movie'} · pick its lane`
            : 'Change its lane without removing it'
        }
        posterUrl={pickerPoster}
        busyIntent={pickerBusy}
        busy={Boolean(pickerBusy)}
        removing={pickerRemoving}
        onSelect={(intent: WatchlistIntent) => void handlePickerSelect(normalizeWatchlistIntent(intent))}
        onRemove={pickerHasExisting ? () => void handlePickerRemove() : undefined}
        onClose={() => { if (!pickerBusy && !pickerRemoving) setPicker(null) }}
      />
    </div>
  )
}

export default React.memo(Watchlist)
