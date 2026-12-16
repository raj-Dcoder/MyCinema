import React, { useEffect, useMemo, useState, useRef, useCallback } from 'react'
import { Video } from '../types'
import VideoCard, { VideoCardSkeleton } from '../components/VideoCard'
import PageHeader from '../components/PageHeader'
import { ArrowUpDown, Check, Film, Search, X, BellRing, AlertCircle, RefreshCw } from 'lucide-react'
import { groupMovieCards } from '../utils/mediaVersions'
import { safeGetFollowedMovies } from '../utils/streamResume'
import FollowedMoviesModal from '../components/FollowedMoviesModal'

interface MoviesProps {
  onPlay: (video: Video) => void
  onShowDetail: (video: Video) => void
}

const Movies: React.FC<MoviesProps> = ({ onPlay, onShowDetail }) => {
  const [movies, setMovies] = useState<Video[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeFilter, setActiveFilter] = useState('All')
  const [sortBy, setSortBy] = useState('newest')
  const [showSortMenu, setShowSortMenu] = useState(false)
  const [followedMovies, setFollowedMovies] = useState<any[]>([])
  const [showFollowedModal, setShowFollowedModal] = useState(false)
  const isInitialLoad = useRef(true)

  const loadFollowed = useCallback(async () => {
    try {
      const list = await safeGetFollowedMovies()
      setFollowedMovies(list || [])
    } catch { /* best-effort */ }
  }, [])

  useEffect(() => {
    void loadFollowed()
  }, [loadFollowed])

  const fetchMovies = useCallback(async () => {
    if (isInitialLoad.current) {
      setLoading(true)
    }

    try {
      setLoadError(null)
      const allVideos: Video[] = await window.api.getVideos()
      
      const isMovie = (v: Video) => 
        v.type === 'movie'

      setMovies(groupMovieCards(allVideos.filter(isMovie)))
    } catch (err) {
      console.error('[Movies] Failed to fetch movies:', err)
      setLoadError('Could not load your movie library.')
    } finally {
      setLoading(false)
      isInitialLoad.current = false
    }
  }, [])

  useEffect(() => {
    void fetchMovies()
    return window.api.onLibraryUpdated(() => { void fetchMovies() })
  }, [fetchMovies])

  const filteredMovies = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    let result = movies.filter(movie => {
      if (!query) return true
      return [
        movie.title,
        movie.release_year?.toString(),
        movie.genres
      ].filter(Boolean).join(' ').toLowerCase().includes(query)
    })

    result = result.filter(movie => {
      const progress = movie.last_watched_time || 0
      const duration = movie.duration || 0
      const watched = Boolean(movie.completed) || 
        (duration > 0 && progress >= duration * 0.9) ||
        (Boolean(movie.isExternal) && (movie.progress_percent ?? 0) >= 90)

      if (activeFilter === 'Unwatched') return !watched && progress <= 0
      if (activeFilter === 'In Progress') return !watched && progress > 0
      if (activeFilter === 'Watched') return watched
      if (activeFilter === 'Watchlist') return Boolean(movie.is_watchlist)
      return true
    })

    return [...result].sort((a, b) => {
      if (sortBy === 'name') return (a.title || '').localeCompare(b.title || '', undefined, { numeric: true, sensitivity: 'base' })
      if (sortBy === 'year') return (b.release_year || 0) - (a.release_year || 0)
      if (sortBy === 'rating') return (b.vote_average || 0) - (a.vote_average || 0)
      if (sortBy === 'progress') {
        const ratioOf = (v: Video) => {
          if (v.completed) return 1
          if (v.isExternal && typeof v.progress_percent === 'number') {
            return Math.max(0, Math.min(1, v.progress_percent / 100))
          }
          const duration = v.duration || 0
          const watched = v.last_watched_time || 0
          if (duration > 0) return Math.max(0, Math.min(1, watched / duration))
          return watched > 0 ? 0.01 : 0
        }
        const ratioDiff = ratioOf(b) - ratioOf(a)
        if (Math.abs(ratioDiff) > 0.0001) return ratioDiff
        const timeDiff = (b.last_watched_time || 0) - (a.last_watched_time || 0)
        if (timeDiff !== 0) return timeDiff
        return (b.id || 0) - (a.id || 0)
      }
      return (b.id || 0) - (a.id || 0)
    })
  }, [movies, searchQuery, activeFilter, sortBy])

  const resetFilters = () => {
    setSearchQuery('')
    setActiveFilter('All')
    setSortBy('newest')
  }

  const sortLabel = sortBy === 'newest'
    ? 'Recently Added'
    : sortBy === 'name'
      ? 'A-Z'
      : sortBy === 'year'
        ? 'Year'
        : sortBy === 'rating'
          ? 'Rating'
          : 'Progress'

  return (
    <div className="space-y-6">
      <PageHeader
        icon={<Film size={22} />}
        title="Movies"
        subtitle="Your collection of cinema"
        actions={
          <div className="flex flex-wrap items-center justify-end gap-3">
            <div className="cinema-search-box group relative w-full sm:w-[280px]">
              <Search className="cinema-search-icon absolute left-3 top-1/2 -translate-y-1/2 text-white/35 transition-colors group-focus-within:text-primary" size={17} />
              <input
                type="text"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search movies"
                className="cinema-search-input h-11 w-full rounded-xl border border-white/20 bg-black/40 py-2 pl-10 pr-10 text-sm font-bold text-white outline-none backdrop-blur-xl transition-all placeholder:text-white/40 focus:border-primary focus:bg-black/60 focus:ring-2 focus:ring-primary/25"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="cinema-search-clear absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-white/40 transition-colors hover:bg-white/10 hover:text-white"
                  aria-label="Clear movie search"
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
                      { id: 'year', label: 'Release Year' },
                      { id: 'rating', label: 'Rating' },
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
                followedMovies.some(f => f?.has_unseen_drop || f?.is_released_ott)
                  ? 'border-primary/40 bg-primary/15 text-primary shadow-[0_4px_20px_rgba(229,9,20,0.25)]'
                  : 'border-white/10 bg-white/[0.035] text-white/70 hover:bg-white/5 hover:text-white'
              }`}
              title="Followed Movies & OTT Alerts"
              aria-label="View Followed Movies"
            >
              <BellRing
                size={15}
                className={
                  followedMovies.some(f => f?.has_unseen_drop || f?.is_released_ott)
                    ? 'text-primary animate-pulse'
                    : 'text-sky-400 group-hover:text-sky-300 transition-colors'
                }
              />
              <span>Following</span>
              {followedMovies.length > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[9px] font-black ${
                    followedMovies.some(f => f?.has_unseen_drop || f?.is_released_ott)
                      ? 'bg-primary text-white'
                      : 'bg-white/10 text-white/80'
                  }`}
                >
                  {followedMovies.length}
                </span>
              )}
            </button>
          </div>
        }
      />

      <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-line/10 bg-surface/80 p-1 w-fit">
        {['All', 'Unwatched', 'In Progress', 'Watched', 'Watchlist'].map(filter => (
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
      ) : loadError && movies.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-32 text-center space-y-4">
          <AlertCircle size={56} className="text-amber-400/70" />
          <div className="space-y-1">
            <h3 className="text-xl font-black uppercase italic text-white/80">Failed to Load Movies</h3>
            <p className="text-xs font-bold text-white/45">{loadError}</p>
          </div>
          <button
            type="button"
            onClick={() => { void fetchMovies() }}
            className="inline-flex items-center gap-2 rounded-xl border border-primary/35 bg-primary/15 px-4 py-2 text-xs font-black uppercase tracking-widest text-primary hover:bg-primary/25 transition-colors"
          >
            <RefreshCw size={14} />
            Retry
          </button>
        </div>
      ) : movies.length > 0 ? (
        filteredMovies.length > 0 ? (
          <section>
            <div className="mb-5 flex items-center justify-between gap-3">
              <h3 className="text-xl font-black tracking-tight text-white">
                {searchQuery || activeFilter !== 'All' ? 'Filtered Movies' : 'All Movies'}
              </h3>
              <span className="text-[10px] font-black uppercase tracking-widest text-white/35">
                Showing {filteredMovies.length} of {movies.length}
              </span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-6">
              {filteredMovies.map(video => (
                <VideoCard key={video.id} video={video} onPlay={onPlay} onShowDetail={onShowDetail} />
              ))}
            </div>
          </section>
        ) : (
          <div className="flex flex-col items-center justify-center py-32 text-center">
            <Film size={70} strokeWidth={1} className="text-white/15" />
            <h3 className="mt-5 text-xl font-black uppercase italic text-white/70">No matching movies</h3>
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
          <Film size={80} strokeWidth={1} />
          <div className="space-y-2">
            <h3 className="text-2xl font-black uppercase italic">No Movies Found</h3>
            <p className="text-sm font-bold uppercase tracking-widest">Add a folder containing movies to start</p>
          </div>
        </div>
      )}
      <FollowedMoviesModal
        isOpen={showFollowedModal}
        onClose={() => setShowFollowedModal(false)}
        onShowDetail={onShowDetail}
        onFollowedChange={() => {
          void loadFollowed()
          void fetchMovies()
        }}
      />
    </div>
  )
}

export default React.memo(Movies)
