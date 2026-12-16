import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import { Video } from '../types'
import VideoCard, { VideoCardSkeleton } from '../components/VideoCard'
import PageHeader from '../components/PageHeader'
import { groupSeriesCards } from '../utils/seriesCards'
import { ArrowUpDown, Check, Search, Tv, X, BellRing, AlertCircle, RefreshCw } from 'lucide-react'
import FollowedSeriesModal from '../components/FollowedSeriesModal'
import { safeGetFollowedSeries } from '../utils/streamResume'

interface SeriesProps {
  onPlay: (video: Video) => void
  onShowDetail: (video: Video) => void
}

const Series: React.FC<SeriesProps> = ({ onPlay, onShowDetail }) => {
  const [series, setSeries] = useState<Video[]>([])
  const [episodes, setEpisodes] = useState<Video[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeFilter, setActiveFilter] = useState('All')
  const [sortBy, setSortBy] = useState('newest')
  const [showSortMenu, setShowSortMenu] = useState(false)
  const isInitialLoad = useRef(true)
  const [showFollowedModal, setShowFollowedModal] = useState(false)
  const [followedSeries, setFollowedSeries] = useState<any[]>([])

  const loadFollowed = useCallback(async () => {
    try {
      const list = await safeGetFollowedSeries()
      setFollowedSeries(Array.isArray(list) ? list : [])
    } catch {
      setFollowedSeries([])
    }
  }, [])

  const fetchSeries = useCallback(async () => {
    // Only show skeletons on the absolute first load to prevent "flickering"
    if (isInitialLoad.current) {
      setLoading(true)
    }

    try {
      setLoadError(null)
      const allVideos: Video[] = await window.api.getVideos()
      setEpisodes(allVideos.filter(video => video.type === 'series' && video.series_name))
      setSeries(groupSeriesCards(allVideos))
    } catch (err) {
      console.error('[Series] Failed to fetch series:', err)
      setLoadError('Could not load your web series library.')
    } finally {
      setLoading(false)
      isInitialLoad.current = false
    }
  }, [])

  useEffect(() => {
    void fetchSeries()
    void loadFollowed()
    const unsub = window.api.onLibraryUpdated(() => {
      void fetchSeries()
      void loadFollowed()
    })
    return unsub
  }, [fetchSeries, loadFollowed])

  const seriesStats = useMemo(() => {
    const stats = new Map<string, {
      total: number
      completed: number
      inProgress: number
      progressUnits: number
      addedTime: number
      maxId: number
      latestTime: number
    }>()

    for (const episode of episodes) {
      const key = episode.series_name?.trim().toLowerCase()
      if (!key) continue
      const existing = stats.get(key) || {
        total: 0,
        completed: 0,
        inProgress: 0,
        progressUnits: 0,
        addedTime: 0,
        maxId: 0,
        latestTime: 0
      }
      const progress = episode.last_watched_time || 0
      const duration = episode.duration || 0
      const watched = Boolean(episode.completed) || (duration > 0 && progress >= duration * 0.9)
      const updatedTime = episode.updated_at ? new Date(episode.updated_at).getTime() : 0
      const addedTime = episode.added_at ? new Date(episode.added_at).getTime() : 0

      existing.total += 1
      if (watched) {
        existing.completed += 1
        existing.progressUnits += 1
      } else if (progress > 0) {
        existing.inProgress += 1
        existing.progressUnits += duration > 0 ? Math.min(0.99, progress / duration) : 0.25
      }
      if (Number.isFinite(addedTime)) existing.addedTime = Math.max(existing.addedTime, addedTime)
      existing.maxId = Math.max(existing.maxId, episode.id || 0)
      if (Number.isFinite(updatedTime)) existing.latestTime = Math.max(existing.latestTime, updatedTime)
      stats.set(key, existing)
    }

    return stats
  }, [episodes])

  const getSeriesStats = useCallback((video: Video) => (
    seriesStats.get(video.series_name?.trim().toLowerCase() || '') || {
      total: video.episode_count || 1,
      completed: 0,
      inProgress: 0,
      progressUnits: 0,
      addedTime: 0,
      maxId: video.id || 0,
      latestTime: 0
    }
  ), [seriesStats])

  const filteredSeries = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    let result = series.filter(show => {
      if (!query) return true
      return [
        show.series_name,
        show.title,
        show.release_year?.toString(),
        show.genres
      ].filter(Boolean).join(' ').toLowerCase().includes(query)
    })

    result = result.filter(show => {
      const stats = getSeriesStats(show)
      const isCompleted = stats.total > 0 && stats.completed >= stats.total
      const isUnwatched = stats.completed === 0 && stats.inProgress === 0
      if (activeFilter === 'Unwatched') return isUnwatched
      if (activeFilter === 'In Progress') return !isCompleted && (stats.inProgress > 0 || stats.completed > 0)
      if (activeFilter === 'Completed') return isCompleted
      if (activeFilter === 'Watchlist') return Boolean(show.is_watchlist)
      return true
    })

    const statsByKey = new Map(result.map(show => [show, getSeriesStats(show)]))

    return [...result].sort((a, b) => {
      const aStats = statsByKey.get(a)!
      const bStats = statsByKey.get(b)!
      if (sortBy === 'name') {
        const aTitle = a.series_name || a.title || ''
        const bTitle = b.series_name || b.title || ''
        return aTitle.localeCompare(bTitle, undefined, { numeric: true, sensitivity: 'base' })
      }
      if (sortBy === 'episodes') return bStats.total - aStats.total
      if (sortBy === 'year') return (b.release_year || 0) - (a.release_year || 0)
      if (sortBy === 'progress') {
        const aRatio = aStats.progressUnits / Math.max(1, aStats.total)
        const bRatio = bStats.progressUnits / Math.max(1, bStats.total)
        if (Math.abs(bRatio - aRatio) > 0.0001) return bRatio - aRatio
        const countDiff = (bStats.completed + bStats.inProgress) - (aStats.completed + aStats.inProgress)
        if (countDiff !== 0) return countDiff
        return bStats.latestTime - aStats.latestTime
      }
      const addedDiff = bStats.addedTime - aStats.addedTime
      if (addedDiff !== 0) return addedDiff
      return (bStats.maxId || b.id || 0) - (aStats.maxId || a.id || 0)
    })
  }, [activeFilter, getSeriesStats, searchQuery, series, sortBy])

  const resetFilters = () => {
    setSearchQuery('')
    setActiveFilter('All')
    setSortBy('newest')
  }

  const sortLabel = sortBy === 'newest'
    ? 'Recently Added'
    : sortBy === 'name'
      ? 'A-Z'
      : sortBy === 'episodes'
        ? 'Episodes'
        : sortBy === 'year'
          ? 'Year'
          : 'Progress'

  return (
    <div className="space-y-6">
      <PageHeader
        icon={<Tv size={22} />}
        title="Web Series"
        subtitle="Binge-worthy shows from your library"
        actions={
          <div className="flex flex-wrap items-center justify-end gap-3">
            <div className="cinema-search-box group relative w-full sm:w-[280px]">
              <Search className="cinema-search-icon absolute left-3 top-1/2 -translate-y-1/2 text-white/35 transition-colors group-focus-within:text-primary" size={17} />
              <input
                type="text"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search series"
                className="cinema-search-input h-11 w-full rounded-xl border border-white/20 bg-black/40 py-2 pl-10 pr-10 text-sm font-bold text-white outline-none backdrop-blur-xl transition-all placeholder:text-white/40 focus:border-primary focus:bg-black/60 focus:ring-2 focus:ring-primary/25"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="cinema-search-clear absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-white/40 transition-colors hover:bg-white/10 hover:text-white"
                  aria-label="Clear series search"
                >
                  <X size={16} />
                </button>
              )}
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => setShowSortMenu(value => !value)}
                className="flex h-11 items-center gap-2 rounded-xl border border-line/10 bg-surface/80 px-4 text-[10px] font-black uppercase tracking-widest text-text/75 transition-all hover:bg-surface hover:text-text"
              >
                <ArrowUpDown size={14} className="text-primary" />
                {sortLabel}
              </button>

              {showSortMenu && (
                <>
                  <div className="fixed inset-0 z-[60]" onClick={() => setShowSortMenu(false)} />
                  <div className="absolute right-0 z-[70] mt-2 w-52 overflow-hidden rounded-xl border border-line/10 bg-surface/95 p-1 shadow-2xl backdrop-blur-xl">
                    {[
                      { id: 'newest', label: 'Recently Added' },
                      { id: 'name', label: 'Name (A-Z)' },
                      { id: 'episodes', label: 'Episode Count' },
                      { id: 'year', label: 'Release Year' },
                      { id: 'progress', label: 'Watch Progress' }
                    ].map(option => (
                      <button
                        key={option.id}
                        onClick={() => {
                          setSortBy(option.id)
                          setShowSortMenu(false)
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[10px] font-black uppercase tracking-widest text-text/70 transition-colors hover:bg-line/5 hover:text-text"
                      >
                        {option.label}
                        {sortBy === option.id && <Check size={14} className="text-primary" />}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowFollowedModal(true)}
              className={`flex h-11 items-center gap-2 rounded-xl border px-3.5 text-[10px] font-black uppercase tracking-widest transition-all active:scale-95 group ${
                followedSeries.some(f => f?.has_unseen_new)
                  ? 'border-primary/40 bg-primary/15 text-primary shadow-[0_4px_20px_rgba(229,9,20,0.25)]'
                  : 'border-white/10 bg-white/[0.035] text-white/70 hover:bg-white/5 hover:text-white'
              }`}
              title="Followed Series & Episode Alerts"
              aria-label="View Followed Series"
            >
              <BellRing size={15} className={followedSeries.some(f => f?.has_unseen_new) ? 'text-primary animate-pulse' : 'text-sky-400 group-hover:text-sky-300 transition-colors'} />
              <span>Following</span>
              {followedSeries.length > 0 && (
                <span className={`px-1.5 py-0.5 rounded-md text-[9px] font-black ${
                  followedSeries.some(f => f?.has_unseen_new) ? 'bg-primary text-white' : 'bg-white/10 text-white/80'
                }`}>
                  {followedSeries.length}
                </span>
              )}
            </button>
          </div>
        }
      />

      <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-line/10 bg-surface/80 p-1 w-fit">
        {['All', 'Unwatched', 'In Progress', 'Completed', 'Watchlist'].map(filter => (
          <button
            key={filter}
            onClick={() => setActiveFilter(filter)}
            className={`shrink-0 rounded-lg px-3 py-1.5 text-[10px] font-black uppercase tracking-widest transition-all ${
              activeFilter === filter
                ? 'bg-primary text-white shadow-lg shadow-primary/20'
                : 'text-text/55 hover:bg-line/5 hover:text-text'
            }`}
          >
            {filter}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-6">
          {[1,2,3,4,5,6].map(i => (
            <VideoCardSkeleton key={i} />
          ))}
        </div>
      ) : loadError && series.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-32 text-center space-y-4">
          <AlertCircle size={56} className="text-amber-400/70" />
          <div className="space-y-1">
            <h3 className="text-xl font-black uppercase italic text-white/80">Failed to Load Series</h3>
            <p className="text-xs font-bold text-white/45">{loadError}</p>
          </div>
          <button
            type="button"
            onClick={() => { void fetchSeries() }}
            className="inline-flex items-center gap-2 rounded-xl border border-primary/35 bg-primary/15 px-4 py-2 text-xs font-black uppercase tracking-widest text-primary hover:bg-primary/25 transition-colors"
          >
            <RefreshCw size={14} />
            Retry
          </button>
        </div>
      ) : series.length > 0 ? (
        filteredSeries.length > 0 ? (
          <section>
            <div className="mb-5 flex items-center justify-between gap-3">
              <h3 className="text-xl font-black tracking-tight text-white">
                {searchQuery || activeFilter !== 'All' ? 'Filtered Series' : 'All Series'}
              </h3>
              <span className="text-[10px] font-black uppercase tracking-widest text-white/35">
                Showing {filteredSeries.length} of {series.length}
              </span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-6">
              {filteredSeries.map(video => (
                <VideoCard key={video.id} video={video} onPlay={onPlay} onShowDetail={onShowDetail} />
              ))}
            </div>
          </section>
        ) : (
          <div className="flex flex-col items-center justify-center py-32 text-center">
            <Tv size={70} strokeWidth={1} className="text-white/15" />
            <h3 className="mt-5 text-xl font-black uppercase italic text-white/70">No matching series</h3>
            <button
              type="button"
              onClick={resetFilters}
              className="mt-6 text-xs font-black uppercase tracking-widest text-primary transition-colors hover:text-primary/75"
            >
              Reset filters
            </button>
          </div>
        )
      ) : (
        <div className="flex flex-col items-center justify-center py-40 text-center space-y-6 opacity-20">
          <Tv size={80} strokeWidth={1} />
          <div className="space-y-2">
            <h3 className="text-2xl font-black uppercase italic">No Series Found</h3>
            <p className="text-sm font-bold uppercase tracking-widest">Add a folder containing web series to start</p>
          </div>
        </div>
      )}
      <FollowedSeriesModal
        isOpen={showFollowedModal}
        onClose={() => setShowFollowedModal(false)}
        onShowDetail={onShowDetail}
        onFollowedChange={() => {
          void loadFollowed()
          void fetchSeries()
        }}
      />
    </div>
  )
}

export default React.memo(Series)
