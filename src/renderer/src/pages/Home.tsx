import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { Video } from '../types'
import VideoCard, { VideoCardSkeleton } from '../components/VideoCard'
import HeroCarousel from '../components/HeroCarousel'
import HorizontalScrollRow, { type HorizontalScrollRowHandle } from '../components/HorizontalScrollRow'
import { groupSeriesCards } from '../utils/seriesCards'
import { groupMovieCards } from '../utils/mediaVersions'
import { streamRowToVideo, resumeOnlineStream, isOnlineProgressEnabled, isNewEpisodeNotifyEnabled, groupOnlineStreamRows, resolveOnlineNextEpisode, buildOnlineSeriesCard, formatSeasonEpisode, getOnlineResumeKey, safeGetStreamHistory, safeGetFollowedSeries, safeMarkFollowedSeen, safeCheckFollowedUpdates, shouldRunFollowCheck, stampFollowCheck, safeGetFollowedMovies, safeUnfollowMovie, safeMarkFollowedMovieSeen, safeCheckFollowedMovieUpdates, FOLLOW_TOAST_EVENT } from '../utils/streamResume'
import { Search as SearchIcon, Bookmark, ChevronLeft, ChevronRight, Play, X, Loader2, Star, Film, Tv, HardDrive, Cloud, CheckCircle2, Bell, BellRing, Sparkles, RefreshCw, AlertCircle } from 'lucide-react'

interface HomeProps {
  onPlay: (video: Video) => void
  onShowDetail: (video: Video) => void
  onNavigate: (tab: 'movies' | 'series' | 'settings') => void
  refreshKey: number
  isActive?: boolean
}

const TRENDING_RAIL_LIMIT = 10
const HERO_CAROUSEL_LIMIT = 10
const POSTER_RAIL_CARD_CLASS = 'basis-[calc((100%_-_1.25rem)/2)] flex-shrink-0 md:basis-[calc((100%_-_3.75rem)/4)] lg:basis-[calc((100%_-_6.25rem)/6)]'
const HOME_SNAPSHOT_STORAGE_KEY = 'mycinema_home_snapshot_v5'

type HomeSnapshot = {
  continueWatching: Video[]
  recentMovies: Video[]
  recentSeries: Video[]
  trendingMovies: Video[]
  trendingSeries: Video[]
  recentlyReleasedMovies?: Video[]
  recentlyReleasedSeries?: Video[]
  upcomingMovies?: Video[]
  upcomingSeries?: Video[]
  trendingIndiaMovies: Video[]
  trendingIndiaSeries: Video[]
  trendingKdrama: Video[]
  trendingAnime: Video[]
  trendingNetflixMovies: Video[]
  trendingNetflixSeries: Video[]
  trendingJioHotstarMovies: Video[]
  trendingJioHotstarSeries: Video[]
  trendingAppleMovies: Video[]
  trendingAppleSeries: Video[]
  trendingPrimeMovies: Video[]
  trendingPrimeSeries: Video[]
  trendingIndia?: Video[]
  timestamp: number
}

type DiscoveryRailKey =
  | 'trendingMovies'
  | 'trendingSeries'
  | 'recentlyReleasedMovies'
  | 'recentlyReleasedSeries'
  | 'upcomingMovies'
  | 'upcomingSeries'
  | 'trendingIndiaMovies'
  | 'trendingIndiaSeries'
  | 'trendingKdrama'
  | 'trendingAnime'
  | 'trendingNetflixMovies'
  | 'trendingNetflixSeries'
  | 'trendingJioHotstarMovies'
  | 'trendingJioHotstarSeries'
  | 'trendingAppleMovies'
  | 'trendingAppleSeries'
  | 'trendingPrimeMovies'
  | 'trendingPrimeSeries'

type RailStatus = 'loading' | 'ready' | 'empty' | 'error'

const DISCOVERY_RAIL_KEYS: DiscoveryRailKey[] = [
  'trendingMovies',
  'trendingSeries',
  'recentlyReleasedMovies',
  'recentlyReleasedSeries',
  'upcomingMovies',
  'upcomingSeries',
  'trendingIndiaMovies',
  'trendingIndiaSeries',
  'trendingKdrama',
  'trendingAnime',
  'trendingNetflixMovies',
  'trendingNetflixSeries',
  'trendingJioHotstarMovies',
  'trendingJioHotstarSeries',
  'trendingAppleMovies',
  'trendingAppleSeries',
  'trendingPrimeMovies',
  'trendingPrimeSeries'
]

const getLocalDateString = (offsetDays = 0): string => {
  const date = new Date()
  if (offsetDays !== 0) {
    date.setDate(date.getDate() + offsetDays)
  }
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const createInitialRailStatus = (snapshot: HomeSnapshot | null): Record<DiscoveryRailKey, RailStatus> => {
  const status = {} as Record<DiscoveryRailKey, RailStatus>
  for (const key of DISCOVERY_RAIL_KEYS) {
    const items = snapshot?.[key]
    status[key] = Array.isArray(items) && items.length > 0 ? 'ready' : 'loading'
  }
  return status
}

type SearchAvailability = 'local' | 'watchlist' | 'online'

type SearchResultVideo = Video & {
  searchAvailability?: SearchAvailability
  searchLabel?: string
}

const readHomeSnapshot = (): HomeSnapshot | null => {
  try {
    const raw = localStorage.getItem(HOME_SNAPSHOT_STORAGE_KEY)
    if (!raw) return null

    const parsed = JSON.parse(raw) as Partial<HomeSnapshot>
    if (!parsed || typeof parsed !== 'object') return null

    const legacyTrendingIndia = Array.isArray(parsed.trendingIndia) ? parsed.trendingIndia : []

    return {
      continueWatching: Array.isArray(parsed.continueWatching) ? parsed.continueWatching : [],
      recentMovies: Array.isArray(parsed.recentMovies) ? parsed.recentMovies : [],
      recentSeries: Array.isArray(parsed.recentSeries) ? parsed.recentSeries : [],
      trendingMovies: Array.isArray(parsed.trendingMovies) ? parsed.trendingMovies : [],
      trendingSeries: Array.isArray(parsed.trendingSeries) ? parsed.trendingSeries : [],
      recentlyReleasedMovies: Array.isArray(parsed.recentlyReleasedMovies) ? parsed.recentlyReleasedMovies : [],
      recentlyReleasedSeries: Array.isArray(parsed.recentlyReleasedSeries) ? parsed.recentlyReleasedSeries : [],
      upcomingMovies: Array.isArray(parsed.upcomingMovies) ? parsed.upcomingMovies : [],
      upcomingSeries: Array.isArray(parsed.upcomingSeries) ? parsed.upcomingSeries : [],
      trendingIndiaMovies: Array.isArray(parsed.trendingIndiaMovies)
        ? parsed.trendingIndiaMovies
        : legacyTrendingIndia.filter(video => video.type !== 'series'),
      trendingIndiaSeries: Array.isArray(parsed.trendingIndiaSeries)
        ? parsed.trendingIndiaSeries
        : legacyTrendingIndia.filter(video => video.type === 'series'),
      trendingKdrama: Array.isArray(parsed.trendingKdrama) ? parsed.trendingKdrama : [],
      trendingAnime: Array.isArray(parsed.trendingAnime) ? parsed.trendingAnime : [],
      trendingNetflixMovies: Array.isArray(parsed.trendingNetflixMovies) ? parsed.trendingNetflixMovies : [],
      trendingNetflixSeries: Array.isArray(parsed.trendingNetflixSeries) ? parsed.trendingNetflixSeries : [],
      trendingJioHotstarMovies: Array.isArray(parsed.trendingJioHotstarMovies) ? parsed.trendingJioHotstarMovies : [],
      trendingJioHotstarSeries: Array.isArray(parsed.trendingJioHotstarSeries) ? parsed.trendingJioHotstarSeries : [],
      trendingAppleMovies: Array.isArray(parsed.trendingAppleMovies) ? parsed.trendingAppleMovies : [],
      trendingAppleSeries: Array.isArray(parsed.trendingAppleSeries) ? parsed.trendingAppleSeries : [],
      trendingPrimeMovies: Array.isArray(parsed.trendingPrimeMovies) ? parsed.trendingPrimeMovies : [],
      trendingPrimeSeries: Array.isArray(parsed.trendingPrimeSeries) ? parsed.trendingPrimeSeries : [],
      timestamp: typeof parsed.timestamp === 'number' ? parsed.timestamp : 0
    }
  } catch {
    return null
  }
}

const writeHomeSnapshot = (snapshot: Omit<HomeSnapshot, 'timestamp'>) => {
  const hasAnyContent = [
    snapshot.continueWatching,
    snapshot.recentMovies,
    snapshot.recentSeries,
    snapshot.trendingMovies,
    snapshot.trendingSeries,
    snapshot.recentlyReleasedMovies || [],
    snapshot.recentlyReleasedSeries || [],
    snapshot.upcomingMovies || [],
    snapshot.upcomingSeries || [],
    snapshot.trendingIndiaMovies,
    snapshot.trendingIndiaSeries,
    snapshot.trendingKdrama,
    snapshot.trendingAnime,
    snapshot.trendingNetflixMovies,
    snapshot.trendingNetflixSeries,
    snapshot.trendingJioHotstarMovies,
    snapshot.trendingJioHotstarSeries,
    snapshot.trendingAppleMovies,
    snapshot.trendingAppleSeries,
    snapshot.trendingPrimeMovies,
    snapshot.trendingPrimeSeries
  ].some(items => items.length > 0)

  if (!hasAnyContent) return

  try {
    localStorage.setItem(HOME_SNAPSHOT_STORAGE_KEY, JSON.stringify({
      ...snapshot,
      timestamp: Date.now()
    }))
  } catch (err) {
    console.warn('[Home] Failed to persist startup snapshot:', err)
  }
}

const getImageUrl = (path?: string | null) => {
  if (!path) return null
  return path.startsWith('http') ? path : `media://file/${encodeURIComponent(path)}`
}

const getTmdbImageUrl = (path?: string | null, size: 'w342' | 'w500' | 'w780' | 'w1280' = 'w500') => {
  if (!path) return null
  return path.startsWith('http') ? path : `https://image.tmdb.org/t/p/${size}${path}`
}

const mapTmdbSearchResult = (item: any): Video => {
  const isSeries = item.media_type === 'tv'
  const title = isSeries ? item.name : item.title
  const releaseDate = isSeries ? item.first_air_date : item.release_date
  const releaseYear = releaseDate ? Number(String(releaseDate).slice(0, 4)) : undefined

  return {
    id: -Number(item.id || Date.now()),
    title: title || 'Untitled',
    file_path: '',
    type: isSeries ? 'series' : 'movie',
    series_name: isSeries ? title : undefined,
    poster_path: getTmdbImageUrl(item.poster_path, 'w780') || undefined,
    backdrop_path: getTmdbImageUrl(item.backdrop_path, 'w1280') || undefined,
    overview: item.overview || undefined,
    vote_average: typeof item.vote_average === 'number' ? item.vote_average : undefined,
    release_year: releaseYear,
    release_date: releaseDate || undefined,
    tmdb_id: item.id,
    isExternal: true
  }
}

const normalizeSearchText = (value?: string | null) => (
  (value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
)

const getSearchTitle = (video: Video) => (
  video.type === 'series' && video.series_name ? video.series_name : video.title
)

const videoMatchesQuery = (video: Video, query: string) => {
  const normalizedQuery = normalizeSearchText(query)
  if (!normalizedQuery) return false
  const searchable = normalizeSearchText([
    video.title,
    video.series_name,
    video.release_year?.toString()
  ].filter(Boolean).join(' '))
  return searchable.includes(normalizedQuery)
}

const getSearchResultKey = (video: Video) => {
  if (video.tmdb_id) return `${video.type}:${video.tmdb_id}`
  return `local:${video.id}`
}

const sameTmdbTitle = (a: Video, b: Video) => (
  Boolean(a.tmdb_id && b.tmdb_id && a.tmdb_id === b.tmdb_id && a.type === b.type)
)

const formatDuration = (seconds?: number) => {
  if (!seconds) return null
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

const getProgressPercent = (video: Video) => {
  if (!video.last_watched_time || !video.duration) return 0
  return Math.min(100, Math.max(0, (video.last_watched_time / video.duration) * 100))
}

const getRemainingTime = (video: Video) => {
  if (!video.last_watched_time || !video.duration) return null
  const remaining = Math.max(0, video.duration - video.last_watched_time)
  const formatted = formatDuration(remaining)
  return formatted ? `${formatted} left` : null
}

const isContinueWatchingTitle = (video: Video) => {
  if (video.type === 'series') return true
  return video.type === 'movie'
}

const parseTimestamp = (val?: string | number | null): number => {
  if (!val) return 0
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0
  let str = String(val).trim()
  if (!str) return 0
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(str)) {
    str = str.replace(' ', 'T') + 'Z'
  }
  const t = new Date(str).getTime()
  return Number.isFinite(t) ? t : 0
}

const getEpisodeLabel = (video: Video) => {
  if (video.type !== 'series') return null
  if (video.season && video.episode) return `S${video.season} E${video.episode}`
  if (video.episode) return `Episode ${video.episode}`
  return video.title && video.series_name && video.title !== video.series_name ? video.title : null
}

const groupContinueWatching = (videos: Video[]) => {
  const grouped: Video[] = []
  const seenSeries = new Set<string>()

  for (const video of videos.filter(isContinueWatchingTitle)) {
    if (video.type !== 'series' || !video.series_name) {
      grouped.push(video)
      continue
    }

    const key = video.tmdb_id ? `tmdb:${video.tmdb_id}` : video.series_name.trim().toLowerCase()
    if (seenSeries.has(key)) continue

    const isNext = (Number(video.last_watched_time) || 0) === 0
    grouped.push({
      ...video,
      isNextEpisode: isNext,
      tagline: isNext && !video.tagline
        ? (video.title && video.title !== video.series_name ? `Up next · ${video.title}` : (getEpisodeLabel(video) ? `Up next · ${getEpisodeLabel(video)}` : video.tagline))
        : video.tagline
    })
    seenSeries.add(key)
  }

  return grouped
}

const ContinueWatchingCard: React.FC<{
  video: Video
  onPlay: (video: Video) => void
  onShowDetail: (video: Video) => void
  resuming?: boolean
}> = ({ video, onPlay, onShowDetail, resuming }) => {
  const imageUrl = getImageUrl(video.backdrop_path) || getImageUrl(video.poster_path)
  const progressPercent = getProgressPercent(video)
  const remainingTime = getRemainingTime(video)
  const title = video.type === 'series' && video.series_name ? video.series_name : video.title
  const tagline = video.tagline || video.overview
  const episodeLabel = getEpisodeLabel(video)

  return (
    <div
      className="group relative aspect-video overflow-hidden rounded-2xl bg-[#0a0f18] ring-1 ring-white/5 cursor-pointer isolate transform-gpu transition-[transform,box-shadow] duration-300 will-change-transform [backface-visibility:hidden] [clip-path:inset(0_round_1rem)] hover:-translate-y-1 hover:scale-[1.02] hover:ring-red-600/55"
      onClick={() => onShowDetail(video)}
    >
      {imageUrl ? (
        <img src={imageUrl} alt={title} className="block h-full w-full object-cover transform-gpu transition-transform duration-500 [backface-visibility:hidden] group-hover:scale-105" />
      ) : (
        <div className="h-full w-full bg-white/5" />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/35 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 h-1.5 bg-white/20">
        <div className="h-full bg-red-600" style={{ width: `${progressPercent}%` }} />
      </div>
      {remainingTime && (
        <span className="absolute right-5 top-5 rounded-md bg-black/55 px-2 py-1 text-[10px] font-black uppercase tracking-wider text-white shadow-lg shadow-black/30 backdrop-blur-md">
          {remainingTime}
        </span>
      )}
      <div className="absolute inset-0 flex flex-col justify-end p-5">
        <div className="mb-auto flex items-start justify-between gap-3">
          {episodeLabel && (
            <div className="inline-flex items-center rounded-md bg-black/55 px-2 py-1 text-[9px] font-black uppercase tracking-widest text-white shadow-lg shadow-black/30 backdrop-blur-md">
              {episodeLabel}
            </div>
          )}
          {video.onlineNewEpisode ? (
            <div className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-[9px] font-black uppercase tracking-widest text-white shadow-lg shadow-red-950/40 backdrop-blur-md animate-pulse">
              <Sparkles size={10} />
              New Episode
            </div>
          ) : video.isOnlineResume ? (
            <div className="inline-flex items-center gap-1 rounded-md bg-sky-500/80 px-2 py-1 text-[9px] font-black uppercase tracking-widest text-white shadow-lg shadow-black/30 backdrop-blur-md">
              <Cloud size={10} />
              {(video.onlineNextEpisode || video.isNextEpisode) ? 'Up Next · Online' : 'Online'}
            </div>
          ) : video.isNextEpisode ? (
            <div className="inline-flex items-center gap-1 rounded-md bg-indigo-600/85 px-2 py-1 text-[9px] font-black uppercase tracking-widest text-white shadow-lg shadow-black/30 backdrop-blur-md">
              Next Episode
            </div>
          ) : null}
        </div>

        <div className="space-y-2">
          <h4 className="line-clamp-1 text-lg font-black italic tracking-tight text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.9)]">
            {title}
          </h4>
          {tagline && (
            <p className="line-clamp-1 text-xs font-medium leading-snug text-white/65 transition-all duration-300 group-hover:line-clamp-2 group-hover:text-white/75">
              {tagline}
            </p>
          )}
          <button
            disabled={resuming}
            className="inline-flex w-fit items-center justify-center gap-2 rounded-full bg-red-600 px-4 py-2 text-[10px] font-black uppercase tracking-widest text-white opacity-0 shadow-lg shadow-red-950/40 transition-all duration-300 hover:bg-red-500 group-hover:opacity-100 disabled:cursor-wait disabled:opacity-100"
            onClick={(event) => {
              event.stopPropagation()
              onPlay(video)
            }}
          >
            {resuming ? (
              <>
                <Loader2 size={15} className="animate-spin" />
                Loading…
              </>
            ) : (
              <>
                <Play fill="white" size={15} />
                {(video.last_watched_time || 0) > 0 ? 'Resume' : (video.onlineNextEpisode || video.isNextEpisode) ? `Play ${formatSeasonEpisode(video.season, video.episode)}` : 'Play Now'}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}

const SearchResultCard: React.FC<{
  video: SearchResultVideo
  onSelect: (video: SearchResultVideo) => void
  onWarm: (video: SearchResultVideo) => void
  onAddToWatchlist: (video: SearchResultVideo) => void
}> = ({ video, onSelect, onWarm, onAddToWatchlist }) => {
  const poster = getImageUrl(video.poster_path)
  const title = getSearchTitle(video)
  const availability = video.searchAvailability || (video.isExternal ? 'online' : 'local')
  const availabilityClasses = {
    local: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    watchlist: 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300',
    online: 'border-cyan-500/25 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
  }[availability]
  const AvailabilityIcon = availability === 'local' ? HardDrive : availability === 'watchlist' ? CheckCircle2 : Cloud
  const canAddToWatchlist = availability !== 'local' && !video.is_watchlist

  return (
    <div
      className="group/result flex w-full items-center gap-3 rounded-2xl border border-slate-100 bg-slate-50/70 p-2.5 text-left transition-all duration-200 hover:border-red-500/35 hover:bg-white hover:shadow-md dark:border-white/5 dark:bg-white/[0.035] dark:hover:bg-white/[0.07] active:scale-[0.99]"
      onClick={() => onSelect(video)}
      onMouseEnter={() => onWarm(video)}
      onFocus={() => onWarm(video)}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect(video)
        }
      }}
    >
      <div className="h-[92px] w-[62px] shrink-0 overflow-hidden rounded-xl bg-slate-100 ring-1 ring-black/5 dark:bg-white/5 dark:ring-white/8">
        {poster ? (
          <img src={poster} alt="" className="h-full w-full object-cover transition-transform duration-300 group-hover/result:scale-105" />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-slate-400 dark:text-white/20">
            {video.type === 'series' ? <Tv size={20} /> : <Film size={20} />}
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="mb-1 flex flex-wrap items-center gap-2">
          <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[8px] font-black uppercase tracking-widest ${availabilityClasses}`}>
            <AvailabilityIcon size={10} />
            {video.searchLabel || (availability === 'local' ? 'In Library' : availability === 'watchlist' ? 'Watchlist' : 'Online')}
          </span>
          <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-[8px] font-black uppercase tracking-widest text-slate-600 dark:border-white/10 dark:bg-black/25 dark:text-white/45">
            {video.type === 'series' ? 'Series' : 'Movie'}
          </span>
          {video.release_year && (
            <span className="text-[10px] font-black text-slate-400 dark:text-white/30">{video.release_year}</span>
          )}
          {video.vote_average ? (
            <span className="ml-auto inline-flex items-center gap-1 text-[10px] font-black text-amber-500 dark:text-yellow-400">
              <Star size={10} fill="currentColor" />
              {video.vote_average.toFixed(1)}
            </span>
          ) : null}
        </div>
        <h4 className="truncate text-sm font-black text-slate-900 dark:text-white transition-colors group-hover/result:text-primary">{title}</h4>
        <p className="mt-1 line-clamp-2 text-[11px] font-medium leading-5 text-slate-500 dark:text-white/45">
          {video.overview || 'Open details to explore this title.'}
        </p>
      </div>
      {canAddToWatchlist ? (
        <button
          onClick={(event) => {
            event.stopPropagation()
            onAddToWatchlist(video)
          }}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-500 transition-all hover:bg-amber-500/15 hover:text-amber-600 dark:bg-white/5 dark:text-white/45 dark:hover:text-amber-400"
          title="Add to Watchlist"
        >
          <Bookmark size={16} />
        </button>
      ) : (
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-400 dark:bg-white/5 dark:text-white/35">
          {availability === 'local' ? <Play size={16} fill="currentColor" /> : <Bookmark size={16} fill="currentColor" />}
        </div>
      )}
    </div>
  )
}

const SectionHeader: React.FC<{
  title: string
  action?: React.ReactNode
}> = ({ title, action }) => {
  return (
    <div className="relative z-10 mb-3.5 flex flex-wrap items-center justify-between gap-4">
      <h3 className="truncate text-[22px] font-bold leading-tight tracking-tight text-text">
        {title}
      </h3>
      {action}
    </div>
  )
}

type RegionFilter = 'all' | 'indian' | 'international'
type MediaType = 'movie' | 'series'

const MediaTypeToggle: React.FC<{
  value: MediaType
  onChange: (next: MediaType) => void
}> = ({ value, onChange }) => (
  <div
    role="group"
    aria-label="Media type"
    className="flex items-center gap-1 rounded-xl border border-line/10 bg-surface/80 p-1 text-[11px] font-bold backdrop-blur-md"
  >
    <button
      type="button"
      aria-pressed={value === 'movie'}
      onClick={() => onChange('movie')}
      className={`rounded-lg px-2.5 py-1 transition-all ${
        value === 'movie'
          ? 'bg-primary text-white shadow-sm'
          : 'text-text/65 hover:bg-line/5 hover:text-text'
      }`}
    >
      Movies
    </button>
    <button
      type="button"
      aria-pressed={value === 'series'}
      onClick={() => onChange('series')}
      className={`rounded-lg px-2.5 py-1 transition-all ${
        value === 'series'
          ? 'bg-primary text-white shadow-sm'
          : 'text-text/65 hover:bg-line/5 hover:text-text'
      }`}
    >
      Series
    </button>
  </div>
)

const RegionFilterTabs: React.FC<{
  value: RegionFilter
  onChange: (next: RegionFilter) => void
  allLabel: string
  indianLabel: string
}> = ({ value, onChange, allLabel, indianLabel }) => (
  <div className="flex items-center gap-1 rounded-xl border border-line/10 bg-surface/80 p-1 text-[11px] font-bold backdrop-blur-md">
    {([
      { id: 'all', label: allLabel },
      { id: 'indian', label: indianLabel },
      { id: 'international', label: 'International' }
    ] as const).map(opt => (
      <button
        key={opt.id}
        type="button"
        onClick={() => onChange(opt.id)}
        className={`rounded-lg px-2.5 py-1 transition-all ${
          value === opt.id
            ? 'bg-primary text-white shadow-sm'
            : 'text-text/65 hover:bg-line/5 hover:text-text'
        }`}
      >
        {opt.label}
      </button>
    ))}
  </div>
)

type StreamingPlatformKey = 'netflix' | 'jiohotstar' | 'appletv' | 'prime'

const STREAMING_PLATFORMS: Array<{
  id: StreamingPlatformKey
  label: string
}> = [
  { id: 'netflix', label: 'Netflix' },
  { id: 'jiohotstar', label: 'JioHotstar' },
  { id: 'appletv', label: 'Apple TV+' },
  { id: 'prime', label: 'Prime Video' }
]

const isIndianContent = (video: Video): boolean => {
  if (!video) return false
  if (video.is_indian) return true
  const originCountries = video.origin_country
  if (Array.isArray(originCountries) && originCountries.includes('IN')) return true
  if (typeof originCountries === 'string' && (originCountries as string).toUpperCase() === 'IN') return true
  const lang = (video.original_language || '').toLowerCase().trim()
  return ['hi', 'te', 'ta', 'ml', 'kn', 'pa', 'bn', 'mr', 'gu', 'or', 'as', 'ur'].includes(lang)
}

const parseDateMs = (dateStr?: string | null): number => {
  if (!dateStr) return 0
  const match = String(dateStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (match) {
    const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    return isNaN(d.getTime()) ? 0 : d.getTime()
  }
  const t = new Date(dateStr).getTime()
  return isNaN(t) ? 0 : t
}

const sortRecentAntichronological = (a: Video, b: Video) => {
  const timeA = parseDateMs(a.release_date) || -Infinity
  const timeB = parseDateMs(b.release_date) || -Infinity
  if (timeB !== timeA) return timeB - timeA
  return (b.vote_average || 0) - (a.vote_average || 0)
}

const sortUpcomingChronological = (a: Video, b: Video) => {
  const timeA = parseDateMs(a.release_date) || Infinity
  const timeB = parseDateMs(b.release_date) || Infinity
  if (timeA !== timeB) return timeA - timeB
  const popDiff = (b.popularity || 0) - (a.popularity || 0)
  if (popDiff !== 0) return popDiff
  const voteDiff = (b.vote_average || 0) - (a.vote_average || 0)
  if (voteDiff !== 0) return voteDiff
  return Number(a.id || a.tmdb_id || 0) - Number(b.id || b.tmdb_id || 0)
}


const Home: React.FC<HomeProps> = ({ onPlay, onShowDetail, onNavigate, refreshKey, isActive = true }) => {
  const initialSnapshotRef = useRef<HomeSnapshot | null>(readHomeSnapshot())
  const [continueWatching, setContinueWatching] = useState<Video[]>(() => initialSnapshotRef.current?.continueWatching || [])
  const [recentMovies, setRecentMovies] = useState<Video[]>(() => initialSnapshotRef.current?.recentMovies || [])
  const [recentSeries, setRecentSeries] = useState<Video[]>(() => initialSnapshotRef.current?.recentSeries || [])
  const [trendingMovies, setTrendingMovies] = useState<Video[]>(() => initialSnapshotRef.current?.trendingMovies || [])
  const [trendingSeries, setTrendingSeries] = useState<Video[]>(() => initialSnapshotRef.current?.trendingSeries || [])
  const [trendingIndiaMovies, setTrendingIndiaMovies] = useState<Video[]>(() => initialSnapshotRef.current?.trendingIndiaMovies || [])
  const [trendingIndiaSeries, setTrendingIndiaSeries] = useState<Video[]>(() => initialSnapshotRef.current?.trendingIndiaSeries || [])
  const [trendingKdrama, setTrendingKdrama] = useState<Video[]>(() => initialSnapshotRef.current?.trendingKdrama || [])
  const [trendingAnime, setTrendingAnime] = useState<Video[]>(() => initialSnapshotRef.current?.trendingAnime || [])
  const [trendingNetflixMovies, setTrendingNetflixMovies] = useState<Video[]>(() => initialSnapshotRef.current?.trendingNetflixMovies || [])
  const [trendingNetflixSeries, setTrendingNetflixSeries] = useState<Video[]>(() => initialSnapshotRef.current?.trendingNetflixSeries || [])
  const [trendingJioHotstarMovies, setTrendingJioHotstarMovies] = useState<Video[]>(() => initialSnapshotRef.current?.trendingJioHotstarMovies || [])
  const [trendingJioHotstarSeries, setTrendingJioHotstarSeries] = useState<Video[]>(() => initialSnapshotRef.current?.trendingJioHotstarSeries || [])
  const [trendingAppleMovies, setTrendingAppleMovies] = useState<Video[]>(() => initialSnapshotRef.current?.trendingAppleMovies || [])
  const [trendingAppleSeries, setTrendingAppleSeries] = useState<Video[]>(() => initialSnapshotRef.current?.trendingAppleSeries || [])
  const [trendingPrimeMovies, setTrendingPrimeMovies] = useState<Video[]>(() => initialSnapshotRef.current?.trendingPrimeMovies || [])
  const [trendingPrimeSeries, setTrendingPrimeSeries] = useState<Video[]>(() => initialSnapshotRef.current?.trendingPrimeSeries || [])
  const [recentlyReleasedMovies, setRecentlyReleasedMovies] = useState<Video[]>(() => initialSnapshotRef.current?.recentlyReleasedMovies || [])
  const [recentlyReleasedSeries, setRecentlyReleasedSeries] = useState<Video[]>(() => initialSnapshotRef.current?.recentlyReleasedSeries || [])
  const [libraryType, setLibraryType] = useState<MediaType>('movie')
  const [globalTrendingType, setGlobalTrendingType] = useState<MediaType>('movie')
  const [recentType, setRecentType] = useState<MediaType>('movie')
  const [recentFilter, setRecentFilter] = useState<RegionFilter>('all')
  const [upcomingMovies, setUpcomingMovies] = useState<Video[]>(() => initialSnapshotRef.current?.upcomingMovies || [])
  const [upcomingSeries, setUpcomingSeries] = useState<Video[]>(() => initialSnapshotRef.current?.upcomingSeries || [])
  const [upcomingType, setUpcomingType] = useState<MediaType>('movie')
  const [upcomingFilter, setUpcomingFilter] = useState<RegionFilter>('all')
  const [indiaTrendingType, setIndiaTrendingType] = useState<MediaType>('movie')
  const [activePlatform, setActivePlatform] = useState<StreamingPlatformKey>('netflix')
  const [activePlatformType, setActivePlatformType] = useState<MediaType>('movie')
  const [railStatus, setRailStatus] = useState<Record<DiscoveryRailKey, RailStatus>>(() => createInitialRailStatus(initialSnapshotRef.current))
  const [isRefreshingDiscovery, setIsRefreshingDiscovery] = useState(false)
  const [refreshSuccess, setRefreshSuccess] = useState(false)

  const discoveryCountsRef = useRef<Record<DiscoveryRailKey, number>>({
    trendingMovies: initialSnapshotRef.current?.trendingMovies?.length || 0,
    trendingSeries: initialSnapshotRef.current?.trendingSeries?.length || 0,
    recentlyReleasedMovies: initialSnapshotRef.current?.recentlyReleasedMovies?.length || 0,
    recentlyReleasedSeries: initialSnapshotRef.current?.recentlyReleasedSeries?.length || 0,
    upcomingMovies: initialSnapshotRef.current?.upcomingMovies?.length || 0,
    upcomingSeries: initialSnapshotRef.current?.upcomingSeries?.length || 0,
    trendingIndiaMovies: initialSnapshotRef.current?.trendingIndiaMovies?.length || 0,
    trendingIndiaSeries: initialSnapshotRef.current?.trendingIndiaSeries?.length || 0,
    trendingKdrama: initialSnapshotRef.current?.trendingKdrama?.length || 0,
    trendingAnime: initialSnapshotRef.current?.trendingAnime?.length || 0,
    trendingNetflixMovies: initialSnapshotRef.current?.trendingNetflixMovies?.length || 0,
    trendingNetflixSeries: initialSnapshotRef.current?.trendingNetflixSeries?.length || 0,
    trendingJioHotstarMovies: initialSnapshotRef.current?.trendingJioHotstarMovies?.length || 0,
    trendingJioHotstarSeries: initialSnapshotRef.current?.trendingJioHotstarSeries?.length || 0,
    trendingAppleMovies: initialSnapshotRef.current?.trendingAppleMovies?.length || 0,
    trendingAppleSeries: initialSnapshotRef.current?.trendingAppleSeries?.length || 0,
    trendingPrimeMovies: initialSnapshotRef.current?.trendingPrimeMovies?.length || 0,
    trendingPrimeSeries: initialSnapshotRef.current?.trendingPrimeSeries?.length || 0
  })

  discoveryCountsRef.current = {
    trendingMovies: trendingMovies.length,
    trendingSeries: trendingSeries.length,
    recentlyReleasedMovies: recentlyReleasedMovies.length,
    recentlyReleasedSeries: recentlyReleasedSeries.length,
    upcomingMovies: upcomingMovies.length,
    upcomingSeries: upcomingSeries.length,
    trendingIndiaMovies: trendingIndiaMovies.length,
    trendingIndiaSeries: trendingIndiaSeries.length,
    trendingKdrama: trendingKdrama.length,
    trendingAnime: trendingAnime.length,
    trendingNetflixMovies: trendingNetflixMovies.length,
    trendingNetflixSeries: trendingNetflixSeries.length,
    trendingJioHotstarMovies: trendingJioHotstarMovies.length,
    trendingJioHotstarSeries: trendingJioHotstarSeries.length,
    trendingAppleMovies: trendingAppleMovies.length,
    trendingAppleSeries: trendingAppleSeries.length,
    trendingPrimeMovies: trendingPrimeMovies.length,
    trendingPrimeSeries: trendingPrimeSeries.length
  }

  const displayedTrendingMovies = useMemo(() => {
    const todayStr = getLocalDateString()
    return trendingMovies.filter(v => {
      const releaseDate = v.release_date ? String(v.release_date).trim().substring(0, 10) : ''
      return Boolean(releaseDate && releaseDate <= todayStr)
    })
  }, [trendingMovies])

  const displayedTrendingSeries = useMemo(() => {
    const todayStr = getLocalDateString()
    return trendingSeries.filter(v => {
      const releaseDate = v.release_date ? String(v.release_date).trim().substring(0, 10) : ''
      return Boolean(releaseDate && releaseDate <= todayStr)
    })
  }, [trendingSeries])

  const displayedRecentMovies = useMemo(() => {
    const todayStr = getLocalDateString()
    let list = recentlyReleasedMovies.filter(v => {
      const releaseDate = v.release_date ? String(v.release_date).trim().substring(0, 10) : ''
      return Boolean(releaseDate && releaseDate <= todayStr)
    })
    if (recentFilter === 'indian') {
      list = list.filter(isIndianContent)
    } else if (recentFilter === 'international') {
      list = list.filter(v => !isIndianContent(v))
    }
    return [...list].sort(sortRecentAntichronological)
  }, [recentlyReleasedMovies, recentFilter])

  const displayedRecentSeries = useMemo(() => {
    const todayStr = getLocalDateString()
    let list = recentlyReleasedSeries.filter(v => {
      const releaseDate = v.release_date ? String(v.release_date).trim().substring(0, 10) : ''
      return Boolean(releaseDate && releaseDate <= todayStr)
    })
    if (recentFilter === 'indian') {
      list = list.filter(isIndianContent)
    } else if (recentFilter === 'international') {
      list = list.filter(v => !isIndianContent(v))
    }
    return [...list].sort(sortRecentAntichronological)
  }, [recentlyReleasedSeries, recentFilter])

  const displayedUpcomingMovies = useMemo(() => {
    const tomorrowStr = getLocalDateString(1)

    let list = upcomingMovies.filter(v => {
      const releaseDate = v.release_date ? String(v.release_date).trim().substring(0, 10) : ''
      return Boolean(releaseDate && releaseDate >= tomorrowStr)
    })
    if (upcomingFilter === 'indian') {
      list = list.filter(isIndianContent)
    } else if (upcomingFilter === 'international') {
      list = list.filter(v => !isIndianContent(v))
    }
    return [...list].sort(sortUpcomingChronological)
  }, [upcomingMovies, upcomingFilter])

  const displayedUpcomingSeries = useMemo(() => {
    const tomorrowStr = getLocalDateString(1)

    let list = upcomingSeries.filter(v => {
      const releaseDate = v.release_date ? String(v.release_date).trim().substring(0, 10) : ''
      return Boolean(releaseDate && releaseDate >= tomorrowStr)
    })

    // Strictly filter out any non-Hindi Indian regional series from upcoming series
    list = list.filter(v => {
      if (isIndianContent(v)) {
        const lang = (v.original_language || '').toLowerCase().trim()
        return lang === 'hi' || (Boolean(v.is_indian) && (lang === 'hi' || !lang))
      }
      return true
    })

    if (upcomingFilter === 'indian') {
      list = list.filter(v => {
        const lang = (v.original_language || '').toLowerCase().trim()
        return isIndianContent(v) && (lang === 'hi' || (Boolean(v.is_indian) && (lang === 'hi' || !lang)))
      })
    } else if (upcomingFilter === 'international') {
      list = list.filter(v => !isIndianContent(v))
    }
    return [...list].sort(sortUpcomingChronological)
  }, [upcomingSeries, upcomingFilter])
  const [allLibraryVideos, setAllLibraryVideos] = useState<Video[]>([])
  const [localDataLoaded, setLocalDataLoaded] = useState(() => Boolean(initialSnapshotRef.current))
  const [homeFolderScanPath, setHomeFolderScanPath] = useState<string | null>(null)
  const [userName, setUserName] = useState(() => localStorage.getItem('mycinema_user_name') || 'User')
  const continueWatchingRef = useRef<HTMLDivElement>(null)
  const libraryRailRef = useRef<HorizontalScrollRowHandle>(null)
  const globalTrendingRef = useRef<HorizontalScrollRowHandle>(null)
  const recentlyReleasedRef = useRef<HorizontalScrollRowHandle>(null)
  const upcomingRef = useRef<HorizontalScrollRowHandle>(null)
  const indiaTrendingRef = useRef<HorizontalScrollRowHandle>(null)
  const kdramaRef = useRef<HorizontalScrollRowHandle>(null)
  const animeRef = useRef<HorizontalScrollRowHandle>(null)
  const platformRailRef = useRef<HorizontalScrollRowHandle>(null)
  const [showContinueLeft, setShowContinueLeft] = useState(false)
  const [showContinueRight, setShowContinueRight] = useState(false)
  const [isContinueHovered, setIsContinueHovered] = useState(false)
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [suppressNextContentClick, setSuppressNextContentClick] = useState(false)
  const [searchResults, setSearchResults] = useState<SearchResultVideo[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [watchlistItems, setWatchlistItems] = useState<Video[]>([])
  const [savingWatchlist, setSavingWatchlist] = useState(false)
  const [followedSeries, setFollowedSeries] = useState<any[]>([])
  const [followToast, setFollowToast] = useState<string | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchBoxRef = useRef<HTMLDivElement>(null)
  const searchCacheRef = useRef<Map<string, SearchResultVideo[]>>(new Map())
  const snapshotTimerRef = useRef<number | null>(null)
  const isSearchOpenRef = useRef(false)
  const suppressContentClickUntilRef = useRef(0)
  const didRunInitialRefreshRef = useRef(false)
  const discoveryTimersRef = useRef<number[]>([])
  const lastDiscoveryFetchTimeRef = useRef<number>(initialSnapshotRef.current?.timestamp || 0)


  const refreshLocalHomeData = useCallback(async () => {
    try {
      const [allVideos, cw, streamHistory, followed, followedMovies] = await Promise.all([
        window.api.getVideos(),
        window.api.getContinueWatching(),
        (async () => {
          if (!isOnlineProgressEnabled()) return []
          return await safeGetStreamHistory(100)
        })(),
        (async () => {
          if (!isOnlineProgressEnabled() || !isNewEpisodeNotifyEnabled()) return []
          return await safeGetFollowedSeries()
        })(),
        (async () => {
          return await safeGetFollowedMovies()
        })()
      ])
      setFollowedSeries(followed as any[])

      setAllLibraryVideos(allVideos)
      // Merge local progress with online stream resumes (offline-first: when the
      // same TMDB title exists locally, the local row wins and online hides).
      const TEN_DAYS_MS = 10 * 24 * 3600 * 1000
      const isFresh = (ts?: string | null) => (
        Date.now() - parseTimestamp(ts) < TEN_DAYS_MS
      )
      const localKeys = new Set(
        (cw as Video[]).filter(v => v.tmdb_id).map(v => (
          `${v.type}:${v.tmdb_id}:${v.type === 'series' ? `${v.season ?? 0}:${v.episode ?? 0}` : ''}`
        ))
      )
      const localSeriesIds = new Set(
        (cw as Video[]).filter(v => v.tmdb_id && v.type === 'series').map(v => Number(v.tmdb_id))
      )
      const { movieRows, seriesGroups } = groupOnlineStreamRows(streamHistory as any[])
      const onlineMovies = movieRows
        .filter(r => !r.completed && (Number(r.position) || 0) >= 10 && isFresh(r.updated_at))
        .map(streamRowToVideo)
        .filter(v => !v.tmdb_id || !localKeys.has(`${v.type}:${v.tmdb_id}:`))
      // One card per online series: resume in-progress ep, else jump to next
      // released episode (catalog is memory-cached 6h in main, resolved in parallel).
      const newDropIds = new Set(
        (followed as any[]).filter(f => f?.has_unseen_new).map(f => Number(f.tmdb_id))
      )
      const stampNewDrop = (card: Video | null): Video | null => {
        if (!card || !card.tmdb_id || !newDropIds.has(Number(card.tmdb_id))) return card
        return {
          ...card,
          onlineNewEpisode: true,
          tagline: card.onlineNextEpisode
            ? `${formatSeasonEpisode(card.season, card.episode)} just dropped`
            : card.tagline
        }
      }
      const onlineSeriesCards = (await Promise.all(
        seriesGroups
          .filter(g => isFresh(g.latestUpdate) && !localSeriesIds.has(g.tmdb_id))
          .map(async g => {
            const next = await resolveOnlineNextEpisode(g.tmdb_id, g.maxSeason, g.maxEpisode)
            return stampNewDrop(buildOnlineSeriesCard(g, next))
          })
      )).filter((v): v is Video => Boolean(v))
      // #3: resurface stale groups hidden by the 10-day rule when a new
      // episode dropped since the user last caught up.
      const cardTmdbIds = new Set(
        onlineSeriesCards.filter(c => c.tmdb_id).map(c => Number(c.tmdb_id))
      )
      const resurfacedCards = (await Promise.all(
        seriesGroups
          .filter(g => !isFresh(g.latestUpdate) && !localSeriesIds.has(g.tmdb_id) && !cardTmdbIds.has(g.tmdb_id) && newDropIds.has(g.tmdb_id))
          .map(async g => {
            const next = await resolveOnlineNextEpisode(g.tmdb_id, g.maxSeason, g.maxEpisode)
            return stampNewDrop(buildOnlineSeriesCard(g, next))
          })
      )).filter((v): v is Video => Boolean(v))
      // New drops outrank plain recency (the Netflix model: the hero answers
      // "what needs you now"). Among drops, most-recently-detected wins; the
      // boost expires the moment the card is opened (flag cleared).
      const dropDetectedAt = new Map([
        ...(followed as any[])
          .filter(f => f?.has_unseen_new)
          .map(f => [Number(f.tmdb_id), new Date(f.last_checked || 0).getTime()] as [number, number]),
        ...(followedMovies as any[])
          .filter(m => m?.has_unseen_drop)
          .map(m => [Number(m.tmdb_id), new Date(m.last_checked || 0).getTime()] as [number, number])
      ])
      // Stamp new episode drops onto local continue-watching rows
      const localCw = groupContinueWatching(cw).map(card => {
        if (card.tmdb_id && newDropIds.has(Number(card.tmdb_id))) {
          const f = (followed as any[]).find(item => Number(item.tmdb_id) === Number(card.tmdb_id))
          return {
            ...card,
            onlineNewEpisode: true,
            tagline: f && f.last_known_season && f.last_known_episode
              ? `New Episode: S${f.last_known_season} E${f.last_known_episode} just dropped`
              : card.tagline || 'New episode just dropped'
          }
        }
        return card
      })

      // Collect all TMDB IDs covered so far in localCw, onlineSeriesCards, and resurfacedCards
      const handledTmdbIds = new Set<number>()
      localCw.forEach(c => { if (c.tmdb_id) handledTmdbIds.add(Number(c.tmdb_id)) })
      onlineSeriesCards.forEach(c => { if (c.tmdb_id) handledTmdbIds.add(Number(c.tmdb_id)) })
      resurfacedCards.forEach(c => { if (c.tmdb_id) handledTmdbIds.add(Number(c.tmdb_id)) })

      // Generate standalone cards for followed series that have drops but no watch progress yet
      const freshFollowedDropCards: Video[] = (followed as any[])
        .filter(f => f?.has_unseen_new && !handledTmdbIds.has(Number(f.tmdb_id)))
        .map(f => ({
          id: Number(f.tmdb_id),
          tmdb_id: Number(f.tmdb_id),
          type: 'series' as const,
          title: f.title,
          series_name: f.title,
          poster_path: f.poster_path,
          backdrop_path: f.backdrop_path,
          overview: f.overview,
          season: f.last_known_season ?? 1,
          episode: f.last_known_episode ?? 1,
          onlineNewEpisode: true,
          onlineNextEpisode: true,
          isOnlineResume: true,
          tagline: f.last_known_season && f.last_known_episode
            ? `New Episode: S${f.last_known_season} E${f.last_known_episode} just dropped`
            : 'New episode just dropped',
          file_path: '',
          updated_at: f.last_checked || new Date().toISOString()
        }))

      // Generate standalone cards for followed movies that have an unseen OTT drop
      const freshFollowedMovieCards: Video[] = (followedMovies as any[])
        .filter(m => m?.has_unseen_drop && !handledTmdbIds.has(Number(m.tmdb_id)))
        .map(m => ({
          id: Number(m.tmdb_id),
          tmdb_id: Number(m.tmdb_id),
          type: 'movie' as const,
          title: m.title,
          poster_path: m.poster_path,
          backdrop_path: m.backdrop_path,
          overview: m.overview,
          release_date: m.theatrical_date || undefined,
          onlineOttRelease: true,
          ottPlatform: m.ott_platform || 'OTT',
          tagline: m.ott_platform ? `Now streaming on ${m.ott_platform}` : 'Now available on OTT',
          file_path: '',
          updated_at: m.last_checked || new Date().toISOString()
        }))

      const mergedRaw = [...freshFollowedMovieCards, ...localCw, ...onlineMovies, ...onlineSeriesCards, ...resurfacedCards, ...freshFollowedDropCards]
      const seenHeroIds = new Set<string>()
      const deduplicatedMerged: Video[] = []
      for (const item of mergedRaw) {
        const key = item.tmdb_id ? `tmdb:${item.type}:${item.tmdb_id}` : `id:${item.id}`
        if (!seenHeroIds.has(key)) {
          seenHeroIds.add(key)
          deduplicatedMerged.push(item)
        }
      }

      const merged = deduplicatedMerged
        .sort((a, b) => {
          // Priority 1: Brand new episode drops & fresh OTT movie drops (unseen releases)
          const aDrop = (a.onlineNewEpisode || a.onlineOttRelease) ? 1 : 0
          const bDrop = (b.onlineNewEpisode || b.onlineOttRelease) ? 1 : 0
          if (aDrop !== bDrop) return bDrop - aDrop
          if (aDrop && bDrop) {
            const aAt = (a.tmdb_id && dropDetectedAt.get(Number(a.tmdb_id))) || 0
            const bAt = (b.tmdb_id && dropDetectedAt.get(Number(b.tmdb_id))) || 0
            if (aAt !== bAt) return bAt - aAt
          }

          // Priority 2: Recency of user interaction (most recently watched, resumed, or queued next episode)
          const aTime = parseTimestamp(a.updated_at)
          const bTime = parseTimestamp(b.updated_at)
          if (aTime !== bTime) return bTime - aTime

          return (b.id || 0) - (a.id || 0)
        })
        .slice(0, HERO_CAROUSEL_LIMIT)
      setContinueWatching(merged)

      const moviesOnly = allVideos.filter(v => v.type === 'movie')
      setRecentMovies(groupMovieCards(moviesOnly).slice(0, 10))

      setRecentSeries(groupSeriesCards(allVideos).slice(0, 10))
      window.api.getWatchlist().then(setWatchlistItems).catch(() => {})
    } catch (err) {
      console.error('Home local refresh error:', err)
    } finally {
      setLocalDataLoaded(true)
    }
  }, [])

  const fetchDiscoveryData = useCallback(async (force = false) => {
    const DISCOVERY_CACHE_TTL_MS = 12 * 60 * 60 * 1000 // 12 hours (optimal 12-24h refresh window)
    const isCacheFresh = (Date.now() - lastDiscoveryFetchTimeRef.current) < DISCOVERY_CACHE_TTL_MS
    const hasFullDiscoveryData = DISCOVERY_RAIL_KEYS.every((key) => discoveryCountsRef.current[key] > 0)
    if (!force && isCacheFresh && hasFullDiscoveryData) {
      return
    }

    discoveryTimersRef.current.forEach(clearTimeout)
    discoveryTimersRef.current = []

    const loadRail = async (
      key: DiscoveryRailKey,
      fetcher: () => Promise<Video[]>,
      setter: React.Dispatch<React.SetStateAction<Video[]>>
    ): Promise<boolean> => {
      if (force || discoveryCountsRef.current[key] === 0) {
        setRailStatus(prev => (prev[key] === 'loading' ? prev : { ...prev, [key]: 'loading' }))
      }
      try {
        const items = await fetcher()
        if (Array.isArray(items) && items.length > 0) {
          setter(items)
          setRailStatus(prev => ({ ...prev, [key]: 'ready' }))
          return true
        }
        setRailStatus(prev => ({
          ...prev,
          [key]: discoveryCountsRef.current[key] > 0 ? 'ready' : 'empty'
        }))
        return false
      } catch (err) {
        console.warn(`[Home] Discovery rail "${key}" failed:`, err)
        setRailStatus(prev => ({
          ...prev,
          [key]: discoveryCountsRef.current[key] > 0 ? 'ready' : 'error'
        }))
        return false
      }
    }

    const markFreshIfLoaded = (results: boolean[]) => {
      if (results.some(Boolean)) {
        lastDiscoveryFetchTimeRef.current = Date.now()
      }
    }

    if (force) {
      // When explicitly forced by user refresh button / shortcut, execute and await all discovery rails
      try {
        const batchResults = await Promise.all([
          loadRail('trendingMovies', () => window.api.fetchTrending('movie', true), setTrendingMovies),
          loadRail('trendingSeries', () => window.api.fetchTrending('series', true), setTrendingSeries),
          loadRail('recentlyReleasedMovies', () => window.api.fetchRecentlyReleased('movie', true), setRecentlyReleasedMovies),
          loadRail('recentlyReleasedSeries', () => window.api.fetchRecentlyReleased('series', true), setRecentlyReleasedSeries),
          loadRail('upcomingMovies', () => window.api.fetchUpcoming('movie', true), setUpcomingMovies),
          loadRail('upcomingSeries', () => window.api.fetchUpcoming('series', true), setUpcomingSeries),
          loadRail('trendingIndiaMovies', () => window.api.fetchTrendingIndia('movie', true), setTrendingIndiaMovies),
          loadRail('trendingIndiaSeries', () => window.api.fetchTrendingIndia('series', true), setTrendingIndiaSeries),
          loadRail('trendingKdrama', () => window.api.fetchTrendingKdrama(true), setTrendingKdrama),
          loadRail('trendingAnime', () => window.api.fetchTrendingAnime(true), setTrendingAnime),
          loadRail('trendingNetflixMovies', () => window.api.fetchTrendingNetflix('movie', true), setTrendingNetflixMovies),
          loadRail('trendingNetflixSeries', () => window.api.fetchTrendingNetflix('series', true), setTrendingNetflixSeries),
          loadRail('trendingJioHotstarMovies', () => window.api.fetchTrendingJioHotstar('movie', true), setTrendingJioHotstarMovies),
          loadRail('trendingJioHotstarSeries', () => window.api.fetchTrendingJioHotstar('series', true), setTrendingJioHotstarSeries),
          loadRail('trendingAppleMovies', () => window.api.fetchTrendingAppleTv('movie', true), setTrendingAppleMovies),
          loadRail('trendingAppleSeries', () => window.api.fetchTrendingAppleTv('series', true), setTrendingAppleSeries),
          loadRail('trendingPrimeMovies', () => window.api.fetchTrendingPrimeVideo('movie', true), setTrendingPrimeMovies),
          loadRail('trendingPrimeSeries', () => window.api.fetchTrendingPrimeVideo('series', true), setTrendingPrimeSeries)
        ])
        markFreshIfLoaded(batchResults)
      } catch (err) {
        console.error('Error during forced discovery refresh:', err)
      }
      return
    }

    // If cold start / not forced, stagger gently so initial window mount is completely fluid
    const delayTrending = 800
    const delayRecentAndUpcoming = 2000
    const delayRegional = 3400
    const delayOtt = 4800

    const tTrending = window.setTimeout(async () => {
      const results = await Promise.all([
        loadRail('trendingMovies', () => window.api.fetchTrending('movie', false), setTrendingMovies),
        loadRail('trendingSeries', () => window.api.fetchTrending('series', false), setTrendingSeries)
      ])
      markFreshIfLoaded(results)
    }, delayTrending)
    discoveryTimersRef.current.push(tTrending)

    const t0 = window.setTimeout(async () => {
      const results = await Promise.all([
        loadRail('recentlyReleasedMovies', () => window.api.fetchRecentlyReleased('movie', false), setRecentlyReleasedMovies),
        loadRail('recentlyReleasedSeries', () => window.api.fetchRecentlyReleased('series', false), setRecentlyReleasedSeries),
        loadRail('upcomingMovies', () => window.api.fetchUpcoming('movie', false), setUpcomingMovies),
        loadRail('upcomingSeries', () => window.api.fetchUpcoming('series', false), setUpcomingSeries)
      ])
      markFreshIfLoaded(results)
    }, delayRecentAndUpcoming)
    discoveryTimersRef.current.push(t0)

    const t1 = window.setTimeout(async () => {
      const results = await Promise.all([
        loadRail('trendingIndiaMovies', () => window.api.fetchTrendingIndia('movie', false), setTrendingIndiaMovies),
        loadRail('trendingIndiaSeries', () => window.api.fetchTrendingIndia('series', false), setTrendingIndiaSeries),
        loadRail('trendingKdrama', () => window.api.fetchTrendingKdrama(false), setTrendingKdrama),
        loadRail('trendingAnime', () => window.api.fetchTrendingAnime(false), setTrendingAnime)
      ])
      markFreshIfLoaded(results)
    }, delayRegional)
    discoveryTimersRef.current.push(t1)

    const t2 = window.setTimeout(async () => {
      const results = await Promise.all([
        loadRail('trendingNetflixMovies', () => window.api.fetchTrendingNetflix('movie', false), setTrendingNetflixMovies),
        loadRail('trendingNetflixSeries', () => window.api.fetchTrendingNetflix('series', false), setTrendingNetflixSeries),
        loadRail('trendingJioHotstarMovies', () => window.api.fetchTrendingJioHotstar('movie', false), setTrendingJioHotstarMovies),
        loadRail('trendingJioHotstarSeries', () => window.api.fetchTrendingJioHotstar('series', false), setTrendingJioHotstarSeries),
        loadRail('trendingAppleMovies', () => window.api.fetchTrendingAppleTv('movie', false), setTrendingAppleMovies),
        loadRail('trendingAppleSeries', () => window.api.fetchTrendingAppleTv('series', false), setTrendingAppleSeries),
        loadRail('trendingPrimeMovies', () => window.api.fetchTrendingPrimeVideo('movie', false), setTrendingPrimeMovies),
        loadRail('trendingPrimeSeries', () => window.api.fetchTrendingPrimeVideo('series', false), setTrendingPrimeSeries)
      ])
      markFreshIfLoaded(results)
    }, delayOtt)
    discoveryTimersRef.current.push(t2)
  }, [])

  const handleRefreshDiscovery = useCallback(async () => {
    if (isRefreshingDiscovery) return
    setIsRefreshingDiscovery(true)
    setRefreshSuccess(false)
    try {
      await Promise.all([
        fetchDiscoveryData(true),
        refreshLocalHomeData()
      ])
      setRefreshSuccess(true)
    } catch (err) {
      console.error('Home refresh error:', err)
    } finally {
      setIsRefreshingDiscovery(false)
      setTimeout(() => {
        setRefreshSuccess(false)
      }, 2200)
    }
  }, [isRefreshingDiscovery, fetchDiscoveryData, refreshLocalHomeData])

  useEffect(() => {
    if (!isActive) return
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea') return

      if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r')) {
        e.preventDefault()
        handleRefreshDiscovery()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isActive, handleRefreshDiscovery])

  // #3: throttled new-episode check (max ~1/day). Runs before the home
  // refresh so fresh drop flags are visible immediately.
  const runFollowCheck = useCallback(async () => {
    try {
      if (!isOnlineProgressEnabled() || !isNewEpisodeNotifyEnabled() || !shouldRunFollowCheck()) return
      stampFollowCheck()
      const [updatedSeries, updatedMovies] = await Promise.all([
        safeCheckFollowedUpdates(),
        safeCheckFollowedMovieUpdates()
      ])
      if (updatedSeries) {
        setFollowedSeries(updatedSeries)
      }
      if (updatedSeries?.some(f => f?.has_unseen_new) || updatedMovies?.some(m => m?.has_unseen_drop)) {
        void refreshLocalHomeData()
      }
    } catch { /* best-effort */ }
  }, [refreshLocalHomeData])

  const fetchData = useCallback(async () => {
    try {
      // 1. Immediately load local SQLite data & watchlist (instant 10ms read)
      await Promise.all([
        refreshLocalHomeData(),
        window.api.getWatchlist().then(setWatchlistItems).catch(console.error)
      ])

      // 2. Trigger discovery fetch (skipped if cached snapshot is fresh)
      void fetchDiscoveryData()

      // 3. Defer followed series episode check so it never blocks app opening
      window.setTimeout(() => {
        void runFollowCheck()
      }, 3500)
    } catch (err) {
      console.error('Home fetchData error:', err)
    }
  }, [fetchDiscoveryData, refreshLocalHomeData, runFollowCheck])

  useEffect(() => {
    fetchData()
    const cleanupLibraryUpdates = window.api.onLibraryUpdated(refreshLocalHomeData)

    const handleNameUpdate = () => {
      setUserName(localStorage.getItem('mycinema_user_name') || 'User')
    }
    window.addEventListener('mycinema_name_updated', handleNameUpdate)

    const handleFollowToast = (event: Event) => {
      const detail = (event as CustomEvent).detail
      if (detail && typeof detail === 'object') {
        const drop = detail.dropSeason != null && detail.dropEpisode != null
          ? ` — ${formatSeasonEpisode(detail.dropSeason, detail.dropEpisode)} just dropped`
          : ' — new episodes will be flagged here'
        setFollowToast(`Following ${detail.title || 'series'}${drop}`)
        return
      }
      setFollowToast(detail ? `Following ${detail} — new episodes will be flagged here` : 'Following series — new episodes will be flagged here')
    }
    window.addEventListener(FOLLOW_TOAST_EVENT, handleFollowToast)

    return () => {
      discoveryTimersRef.current.forEach(clearTimeout)
      discoveryTimersRef.current = []
      cleanupLibraryUpdates()
      window.removeEventListener('mycinema_name_updated', handleNameUpdate)
      window.removeEventListener(FOLLOW_TOAST_EVENT, handleFollowToast)
    }
  }, [fetchData, refreshLocalHomeData])

  useEffect(() => {
    if (!followToast) return
    const timer = window.setTimeout(() => setFollowToast(null), 5000)
    return () => window.clearTimeout(timer)
  }, [followToast])

  useEffect(() => {
    if (!didRunInitialRefreshRef.current) {
      didRunInitialRefreshRef.current = true
      return
    }

    refreshLocalHomeData()
  }, [refreshKey, refreshLocalHomeData])

  useEffect(() => {
    isSearchOpenRef.current = isSearchOpen
  }, [isSearchOpen])

  useEffect(() => {
    searchCacheRef.current.clear()
  }, [allLibraryVideos, watchlistItems])

  useEffect(() => {
    if (snapshotTimerRef.current) {
      window.clearTimeout(snapshotTimerRef.current)
    }

    snapshotTimerRef.current = window.setTimeout(() => {
      writeHomeSnapshot({
        continueWatching,
        recentMovies,
        recentSeries,
        trendingMovies,
        trendingSeries,
        recentlyReleasedMovies,
        recentlyReleasedSeries,
        upcomingMovies,
        upcomingSeries,
        trendingIndiaMovies,
        trendingIndiaSeries,
        trendingKdrama,
        trendingAnime,
        trendingNetflixMovies,
        trendingNetflixSeries,
        trendingJioHotstarMovies,
        trendingJioHotstarSeries,
        trendingAppleMovies,
        trendingAppleSeries,
        trendingPrimeMovies,
        trendingPrimeSeries
      })
      snapshotTimerRef.current = null
    }, 600)

    return () => {
      if (snapshotTimerRef.current) {
        window.clearTimeout(snapshotTimerRef.current)
        snapshotTimerRef.current = null
      }
    }
  }, [continueWatching, recentMovies, recentSeries, trendingMovies, trendingSeries, recentlyReleasedMovies, recentlyReleasedSeries, upcomingMovies, upcomingSeries, trendingIndiaMovies, trendingIndiaSeries, trendingKdrama, trendingAnime, trendingNetflixMovies, trendingNetflixSeries, trendingJioHotstarMovies, trendingJioHotstarSeries, trendingAppleMovies, trendingAppleSeries, trendingPrimeMovies, trendingPrimeSeries])

  const suppressNextHomeClick = () => {
    suppressContentClickUntilRef.current = Date.now() + 350
    setSuppressNextContentClick(true)
  }

  const shouldSuppressHomeClick = useCallback(() => {
    return Date.now() < suppressContentClickUntilRef.current
  }, [])

  const closeSearchFromOutside = () => {
    suppressNextHomeClick()
    searchInputRef.current?.blur()
    setIsSearchOpen(false)
  }

  useEffect(() => {
    if (!isSearchOpen) return
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 80)
    return () => window.clearTimeout(timer)
  }, [isSearchOpen, searchQuery])

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (!isSearchOpenRef.current) return
      if (searchBoxRef.current?.contains(event.target as Node)) return
      closeSearchFromOutside()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        searchInputRef.current?.blur()
        setIsSearchOpen(false)
      }
    }

    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [])

  useEffect(() => {
    if (!suppressNextContentClick) return
    const timer = window.setTimeout(() => setSuppressNextContentClick(false), 350)
    return () => window.clearTimeout(timer)
  }, [suppressNextContentClick])

  const handleHomeClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    const clickedInsideSearch = searchBoxRef.current?.contains(event.target as Node)

    if (isSearchOpenRef.current && !clickedInsideSearch) {
      event.preventDefault()
      event.stopPropagation()
      closeSearchFromOutside()
      return
    }

    if (Date.now() < suppressContentClickUntilRef.current && !clickedInsideSearch) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const [resumingOnlineKey, setResumingOnlineKey] = useState<string | null>(null)

  const clearNewDropFlag = useCallback((tmdbId?: number | null) => {
    if (!tmdbId) return
    void safeMarkFollowedSeen(tmdbId)
    setFollowedSeries(prev => prev.map(f => (
      Number(f.tmdb_id) === Number(tmdbId) ? { ...f, has_unseen_new: 0 } : f
    )))
    setContinueWatching(prev => prev.map(v => (
      v.tmdb_id && Number(v.tmdb_id) === Number(tmdbId) && v.isOnlineResume
        ? { ...v, onlineNewEpisode: false }
        : v
    )))
  }, [])

  const handleOnlineResume = useCallback(async (video: Video) => {
    if (!video.tmdb_id) {
      onShowDetail(video)
      return
    }
    if (video.onlineNewEpisode) clearNewDropFlag(video.tmdb_id)
    const key = getOnlineResumeKey(video)
    if (resumingOnlineKey) return
    setResumingOnlineKey(key)
    try {
      const played = await resumeOnlineStream({
        tmdb_id: video.tmdb_id,
        media_type: video.type as 'movie' | 'series',
        season: video.season ?? null,
        episode: video.episode ?? null,
        title: video.type === 'series' && video.series_name ? video.series_name : video.title,
        release_year: video.release_year ?? null,
        position: video.last_watched_time || 0,
        poster_path: video.poster_path ?? null,
        backdrop_path: video.backdrop_path ?? null,
        overview: video.overview ?? null,
        source_magnet: video.sourceMagnet ?? null,
        file_index: video.fileIndex ?? null
      })
      onPlay(played)
    } catch (err) {
      console.warn('[StreamResume] one-click resume failed, opening detail:', err)
      onShowDetail(video)
    } finally {
      setResumingOnlineKey(null)
    }
  }, [clearNewDropFlag, onPlay, onShowDetail, resumingOnlineKey])

  const handlePlayFromHome = useCallback((video: Video) => {
    if (shouldSuppressHomeClick()) return
    if (video.onlineOttRelease && video.tmdb_id) {
      void safeUnfollowMovie(video.tmdb_id)
      void safeMarkFollowedMovieSeen(video.tmdb_id)
      setContinueWatching(prev => prev.filter(c => Number(c.tmdb_id) !== Number(video.tmdb_id)))
      onShowDetail(video)
      return
    }
    if (video.isOnlineResume) {
      void handleOnlineResume(video)
      return
    }
    if (!video.file_path && !video.streamSourceId && !video.streamUrl) {
      onShowDetail(video)
      return
    }
    onPlay(video)
  }, [handleOnlineResume, onPlay, onShowDetail, shouldSuppressHomeClick])

  const handleShowDetailFromHome = useCallback((video: Video) => {
    if (shouldSuppressHomeClick()) return
    if (video.onlineNewEpisode) clearNewDropFlag(video.tmdb_id)
    if (video.onlineOttRelease && video.tmdb_id) {
      void safeUnfollowMovie(video.tmdb_id)
      void safeMarkFollowedMovieSeen(video.tmdb_id)
      setContinueWatching(prev => prev.filter(c => Number(c.tmdb_id) !== Number(video.tmdb_id)))
    }
    onShowDetail(video)
  }, [clearNewDropFlag, onShowDetail, shouldSuppressHomeClick])

  useEffect(() => {
    const query = searchQuery.trim()

    if (!isSearchOpen || query.length < 2) {
      setSearchResults([])
      setIsSearching(false)
      setSearchError(null)
      return
    }

    const normalizedQuery = query.toLowerCase()
    const cached = searchCacheRef.current.get(normalizedQuery)
    if (cached) {
      setSearchResults(cached)
      setIsSearching(false)
      setSearchError(null)
      return
    }

    // 1. Immediately compute instant local & watchlist matches (0ms response time)
    const groupedSeries = groupSeriesCards(allLibraryVideos)
    const groupedMovies = groupMovieCards(allLibraryVideos)
    const localSearchInventory = [
      ...groupedMovies,
      ...groupedSeries,
      ...allLibraryVideos.filter(video => video.type === 'video')
    ]
    const localMatches: SearchResultVideo[] = localSearchInventory
      .filter(video => videoMatchesQuery(video, query))
      .slice(0, 5)
      .map(video => ({
        ...video,
        searchAvailability: 'local',
        searchLabel: video.type === 'series'
          ? `${video.episode_count || 1} ${(video.episode_count || 1) === 1 ? 'episode' : 'episodes'} in library`
          : (video.version_count || 1) > 1
            ? `${video.version_count} versions in library`
            : video.is_watchlist ? 'Library + Watchlist' : 'In Library'
      }))

    const watchlistMatches: SearchResultVideo[] = watchlistItems
      .filter(video => videoMatchesQuery(video, query))
      .slice(0, 5)
      .map(video => ({
        ...video,
        searchAvailability: video.isExternal ? 'watchlist' : 'local',
        searchLabel: video.isExternal ? 'In Watchlist' : 'Library + Watchlist',
        is_watchlist: true
      }))

    const instantSeen = new Set<string>()
    const instantMatches = [...localMatches, ...watchlistMatches].filter(video => {
      const key = getSearchResultKey(video)
      if (instantSeen.has(key)) return false
      instantSeen.add(key)
      return true
    })
    if (instantMatches.length > 0) {
      setSearchResults(instantMatches)
    }

    let cancelled = false
    setIsSearching(true)
    setSearchError(null)

    const timer = window.setTimeout(async () => {
      try {
        const rawResults = await window.api.searchTMDB(query)
        if (cancelled) return

        const onlineMatches: SearchResultVideo[] = (rawResults || [])
          .filter((item: any) => item.media_type === 'movie' || item.media_type === 'tv')
          .map(mapTmdbSearchResult)
          .filter((video: Video) => Boolean(video.title && video.tmdb_id))
          .map((video: Video) => {
            const localMatch = localSearchInventory.find(candidate => sameTmdbTitle(candidate, video))
            if (localMatch) {
              return {
                ...localMatch,
                searchAvailability: 'local',
                searchLabel: localMatch.type === 'series'
                  ? `${localMatch.episode_count || 1} ${(localMatch.episode_count || 1) === 1 ? 'episode' : 'episodes'} in library`
                  : (localMatch.version_count || 1) > 1
                    ? `${localMatch.version_count} versions in library`
                    : localMatch.is_watchlist ? 'Library + Watchlist' : 'In Library'
              } as SearchResultVideo
            }

            const watchlistMatch = watchlistItems.find(candidate => sameTmdbTitle(candidate, video))
            if (watchlistMatch) {
              return {
                ...video,
                ...watchlistMatch,
                searchAvailability: 'watchlist',
                searchLabel: 'In Watchlist',
                is_watchlist: true
              } as SearchResultVideo
            }

            return {
              ...video,
              searchAvailability: 'online',
              searchLabel: 'Online'
            } as SearchResultVideo
          })

        const seen = new Set<string>()
        const mapped = [...localMatches, ...watchlistMatches, ...onlineMatches]
          .filter(video => {
            const key = getSearchResultKey(video)
            if (seen.has(key)) return false
            seen.add(key)
            return true
          })
          .slice(0, 10)

        searchCacheRef.current.set(normalizedQuery, mapped)
        setSearchResults(mapped)
      } catch (err) {
        console.error('Home search error:', err)
        if (!cancelled && instantMatches.length === 0) {
          setSearchError('Search is unavailable right now.')
          setSearchResults([])
        }
      } finally {
        if (!cancelled) setIsSearching(false)
      }
    }, 150)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [searchQuery, isSearchOpen, allLibraryVideos, watchlistItems])

  const warmSearchResult = (video: SearchResultVideo) => {
    const poster = getImageUrl(video.poster_path)
    const backdrop = getImageUrl(video.backdrop_path)
    for (const src of [poster, backdrop]) {
      if (!src) continue
      const image = new Image()
      image.src = src
    }
  }

  const openSearchResult = (video: SearchResultVideo) => {
    warmSearchResult(video)
    setIsSearchOpen(false)
    // Reset search so returning from the detail screen starts fresh
    // instead of showing the previous query's results.
    setSearchQuery('')
    setSearchResults([])
    setIsSearching(false)
    setSearchError(null)
    onShowDetail(video)
  }

  const saveToWatchlist = async (video: SearchResultVideo) => {
    if (savingWatchlist) return
    setSavingWatchlist(true)
    try {
      if (video.isExternal || video.id < 0) {
        await window.api.addToWatchlistExternal({ ...video, category: 'Watchlist' })
      } else {
        await window.api.addLocalToWatchlist(video.id, 'Watchlist')
      }

      const updated = await window.api.getWatchlist()
      setWatchlistItems(updated)
      setIsSearchOpen(false)
      setSearchQuery('')
      setSearchResults([])
    } catch (err) {
      console.error('[Home] Watchlist save failed:', err)
    } finally {
      setSavingWatchlist(false)
    }
  }

  const checkContinueScroll = useCallback(() => {
    const rail = continueWatchingRef.current
    if (!rail) return
    const { scrollLeft, scrollWidth, clientWidth } = rail
    setShowContinueLeft(scrollLeft > 2)
    setShowContinueRight(scrollLeft < scrollWidth - clientWidth - 2)
  }, [])

  useEffect(() => {
    checkContinueScroll()
    const rail = continueWatchingRef.current
    if (rail) rail.addEventListener('scroll', checkContinueScroll, { passive: true })
    window.addEventListener('resize', checkContinueScroll)
    return () => {
      if (rail) rail.removeEventListener('scroll', checkContinueScroll)
      window.removeEventListener('resize', checkContinueScroll)
    }
  }, [continueWatching.length, checkContinueScroll])

  const getTimeGreeting = () => {
    const hour = new Date().getHours()
    if (hour < 12) return 'Good morning'
    if (hour < 18) return 'Good afternoon'
    return 'Good evening'
  }

  const handleAddMediaFolderFromHome = async () => {
    if (homeFolderScanPath) return

    const folderPath = await window.api.selectFolder()
    if (!folderPath) return

    setHomeFolderScanPath(folderPath)
    try {
      await window.api.scanFolder(folderPath)
      await refreshLocalHomeData()
    } catch (err) {
      console.error('[Home] Add media folder failed:', err)
    } finally {
      setHomeFolderScanPath(null)
    }
  }

  const scrollContinueWatching = (direction: 'left' | 'right') => {
    const rail = continueWatchingRef.current
    if (!rail) return
    rail.scrollBy({
      left: direction === 'left' ? -rail.clientWidth * 0.85 : rail.clientWidth * 0.85,
      behavior: 'smooth'
    })
    setTimeout(checkContinueScroll, 350)
  }

  const scrollContinueWatchingToStart = () => {
    const rail = continueWatchingRef.current
    if (!rail) return
    rail.scrollTo({
      left: 0,
      behavior: 'smooth'
    })
    setTimeout(checkContinueScroll, 350)
  }

  const hasContinueWatching = continueWatching.length > 0
  const hasRecentMovies = recentMovies.length > 0
  const hasRecentSeries = recentSeries.length > 0
  const hasAnyLocalContent = hasContinueWatching || hasRecentMovies || hasRecentSeries
  const showLocalEmptyState = localDataLoaded && !hasAnyLocalContent
  const showRecentPlaceholders = !localDataLoaded
  const fallbackHeroItems = [...recentMovies, ...recentSeries].slice(0, TRENDING_RAIL_LIMIT)
  const heroItems = hasContinueWatching ? continueWatching : fallbackHeroItems
  const showHero = heroItems.length > 0
  const heroTitle = hasContinueWatching ? 'Continue Watching' : 'Your Library'

  const activePlatformRail = useMemo(() => {
    const map: Record<StreamingPlatformKey, { movie: { key: DiscoveryRailKey; items: Video[] }; series: { key: DiscoveryRailKey; items: Video[] } }> = {
      netflix: {
        movie: { key: 'trendingNetflixMovies', items: trendingNetflixMovies },
        series: { key: 'trendingNetflixSeries', items: trendingNetflixSeries }
      },
      jiohotstar: {
        movie: { key: 'trendingJioHotstarMovies', items: trendingJioHotstarMovies },
        series: { key: 'trendingJioHotstarSeries', items: trendingJioHotstarSeries }
      },
      appletv: {
        movie: { key: 'trendingAppleMovies', items: trendingAppleMovies },
        series: { key: 'trendingAppleSeries', items: trendingAppleSeries }
      },
      prime: {
        movie: { key: 'trendingPrimeMovies', items: trendingPrimeMovies },
        series: { key: 'trendingPrimeSeries', items: trendingPrimeSeries }
      }
    }
    return map[activePlatform][activePlatformType]
  }, [
    activePlatform,
    activePlatformType,
    trendingNetflixMovies,
    trendingNetflixSeries,
    trendingJioHotstarMovies,
    trendingJioHotstarSeries,
    trendingAppleMovies,
    trendingAppleSeries,
    trendingPrimeMovies,
    trendingPrimeSeries
  ])

  const failedDiscoveryCount = DISCOVERY_RAIL_KEYS.filter(key => railStatus[key] === 'error').length

  const renderDiscoveryFallback = (key: DiscoveryRailKey, rawLength: number) => {
    if (rawLength > 0) return null
    const status = railStatus[key]
    if (status === 'loading') {
      return Array.from({ length: TRENDING_RAIL_LIMIT }, (_, i) => i + 1).map(i => (
        <div key={i} className={POSTER_RAIL_CARD_CLASS}>
          <VideoCardSkeleton />
        </div>
      ))
    }
    return (
      <div className="flex min-h-[170px] w-full items-center justify-between gap-4 rounded-2xl border border-line/10 bg-surface/60 px-6 py-5 backdrop-blur-md">
        <div className="flex items-center gap-3 min-w-0">
          <AlertCircle size={18} className={status === 'error' ? 'shrink-0 text-amber-500 dark:text-amber-400' : 'shrink-0 text-muted'} />
          <div className="min-w-0">
            <p className="text-xs font-black uppercase tracking-wider text-text/85">
              {status === 'error' ? 'Could not load this feed' : 'No titles available right now'}
            </p>
            <p className="text-[11px] font-medium text-muted truncate">
              {status === 'error' ? 'Check your internet connection or TMDB availability and retry.' : 'Try refreshing discovery feeds.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleRefreshDiscovery}
          disabled={isRefreshingDiscovery}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-primary/35 bg-primary/15 px-3.5 py-2 text-[11px] font-black uppercase tracking-wider text-primary transition-colors hover:bg-primary/25 disabled:opacity-50"
        >
          <RefreshCw size={13} className={isRefreshingDiscovery ? 'animate-spin' : ''} />
          Retry
        </button>
      </div>
    )
  }

  return (
    <div onClickCapture={handleHomeClickCapture}>
      {(showHero || showLocalEmptyState || !localDataLoaded) && (
        <section className="-mt-2 mb-5">
          {/* Desktop App Header Above Floating Cinema Card */}
          <div className="relative z-40 mx-auto mb-4 flex max-w-[1600px] items-center justify-between px-6 md:px-10 lg:px-14">
            <div className="flex flex-col gap-1">
              <p className="hero-greeting-eyebrow text-xs sm:text-[13px] font-semibold tracking-wide text-primary leading-tight">
                {getTimeGreeting()}, {userName}
              </p>
              <h2 className="hero-greeting-title text-2xl font-bold leading-tight tracking-tight text-white">
                {showHero ? heroTitle : 'Ready to Watch'}
              </h2>
            </div>

            <div className="relative z-40 flex items-center gap-4">
              {/* Search Box */}
              <div
                className="relative flex items-center"
                ref={searchBoxRef}
              >
                <div
                  className={`relative transition-all duration-300 ease-out ${
                    isSearchOpen ? 'w-[min(420px,calc(100vw-8rem))]' : 'w-12'
                  }`}
                >
                <div
                  className={`hero-search-pill flex h-12 w-full items-center overflow-hidden rounded-2xl border backdrop-blur-xl transition-all duration-300 ${
                    isSearchOpen
                      ? 'border-white/20 bg-black/60 shadow-[0_18px_55px_rgba(0,0,0,0.6)]'
                      : 'border-white/10 bg-black/35 hover:bg-black/50'
                  }`}
                >
                  <button
                    aria-label="Search movies and series"
                    className={`hero-search-btn flex h-12 w-12 shrink-0 items-center justify-center text-white transition-all hover:text-primary active:scale-95 ${
                      isSearchOpen ? 'scale-95' : 'hover:scale-110'
                    }`}
                    onClick={() => setIsSearchOpen(true)}
                  >
                    <SearchIcon size={22} strokeWidth={2.4} />
                  </button>

                  <input
                    ref={searchInputRef}
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="Search movies or series"
                    className={`hero-search-input min-w-0 flex-1 bg-transparent text-sm font-bold text-white outline-none placeholder:text-white/35 ${
                      isSearchOpen ? 'opacity-100 pr-2' : 'pointer-events-none opacity-0 w-0 p-0'
                    }`}
                  />

                  {isSearchOpen && searchQuery && (
                    <button
                      aria-label="Clear search"
                      className="hero-search-clear mr-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-white/50 transition-all hover:bg-white/15 hover:text-white"
                      onClick={() => {
                        setSearchQuery('')
                        setSearchResults([])
                        searchInputRef.current?.focus()
                      }}
                    >
                      <X size={16} />
                    </button>
                  )}
                </div>

                {isSearchOpen && searchQuery.trim().length > 0 && (
                  <div className="hero-search-dropdown absolute right-0 top-14 z-50 flex max-h-[min(540px,calc(100vh-110px))] w-[min(420px,calc(100vw-4rem))] flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#070a0f]/95 shadow-[0_28px_90px_rgba(0,0,0,0.75)] backdrop-blur-2xl animate-in fade-in slide-in-from-top-2 duration-200">
                    <div className="shrink-0 border-b border-white/10 px-4 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-[10px] font-black uppercase tracking-[0.22em] text-white/40">Search</p>
                        {isSearching && <Loader2 size={15} className="animate-spin text-red-500" />}
                      </div>
                    </div>

                    <div className="flex-1 min-h-0 overflow-y-auto p-2.5 pb-8 scrollbar-thin overscroll-contain">
                      {searchQuery.trim().length < 2 ? (
                        <div className="flex min-h-[150px] items-center justify-center px-6 text-center">
                          <p className="text-xs font-black uppercase tracking-[0.18em] text-white/30">
                            Start typing to find a movie or series
                          </p>
                        </div>
                      ) : searchResults.length > 0 ? (
                        <div className="space-y-2 pb-2">
                          {searchResults.map(result => (
                            <SearchResultCard
                              key={getSearchResultKey(result)}
                              video={result}
                              onSelect={openSearchResult}
                              onWarm={warmSearchResult}
                              onAddToWatchlist={saveToWatchlist}
                            />
                          ))}
                        </div>
                      ) : isSearching ? (
                        <div className="space-y-2 pb-2">
                          {[1, 2, 3].map(item => (
                            <div key={item} className="flex items-center gap-3 rounded-2xl border border-white/5 bg-white/[0.03] p-2.5">
                              <div className="h-[92px] w-[62px] rounded-xl skeleton" />
                              <div className="flex-1 space-y-3">
                                <div className="h-3 w-24 rounded-full skeleton" />
                                <div className="h-4 w-44 rounded-full skeleton" />
                                <div className="h-3 w-full rounded-full skeleton" />
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="flex min-h-[150px] items-center justify-center px-6 text-center">
                          <p className="text-xs font-black uppercase tracking-[0.18em] text-white/30">
                            {searchError || 'No matching titles found'}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                )}
                </div>
              </div>
          </div>
        </div>

          {/* Apple TV+ Floating Cinema Card */}
          <div className="mx-auto max-w-[1600px] px-4 sm:px-6 md:px-10 lg:px-14">
            <div className="hero-cinema-card relative overflow-hidden rounded-3xl">
              {showHero ? (
                <HeroCarousel
                  items={heroItems}
                  onPlay={handlePlayFromHome}
                  onShowDetail={handleShowDetailFromHome}
                  resumingKey={resumingOnlineKey}
                  isActive={isActive}
                />
              ) : showLocalEmptyState ? (
                <div className="hero-carousel-canvas keep-dark dark relative flex min-h-[500px] h-[70vh] max-h-[720px] flex-col items-start justify-end overflow-hidden px-8 pb-14 pt-20 md:px-14">
                  <div className="absolute inset-0 bg-[linear-gradient(120deg,rgba(220,38,38,0.16),transparent_38%),linear-gradient(180deg,rgba(255,255,255,0.06),transparent_32%)]" />
                  <div className="hero-overlay-left absolute inset-0" />
                  <div className="relative max-w-xl space-y-4">
                    <div className="inline-flex rounded-md border border-white/10 bg-black/35 px-3 py-1.5 text-[9px] font-black uppercase tracking-[0.18em] text-white/70 backdrop-blur-md">
                      Library setup
                    </div>
                    <h2 className="hero-title-text text-4xl font-black uppercase italic leading-[0.92] tracking-tighter text-white md:text-5xl">
                      Add your movie folder
                    </h2>
                    <p className="hero-overview-text max-w-lg text-sm font-semibold leading-7 text-white/50">
                      Point MyCinema to the folder where your downloaded movies and shows live. Recently added titles will appear here automatically.
                    </p>
                    <button
                      onClick={handleAddMediaFolderFromHome}
                      disabled={Boolean(homeFolderScanPath)}
                      className="rounded-2xl bg-red-600 px-7 py-3.5 text-xs font-black uppercase italic tracking-widest text-white shadow-lg shadow-red-950/35 transition-all hover:scale-105 hover:bg-red-500 active:scale-95 disabled:cursor-wait disabled:opacity-65 disabled:hover:scale-100"
                    >
                      {homeFolderScanPath ? 'Scanning Folder...' : 'Add Media Folder'}
                    </button>
                    {homeFolderScanPath && (
                      <p className="max-w-lg truncate text-[11px] font-semibold text-white/35">
                        {homeFolderScanPath}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex min-h-[500px] h-[70vh] max-h-[720px] items-center justify-center bg-black/40">
                  <div className="text-3xl font-black uppercase italic text-white/10">Loading Library...</div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* 2. Unified Your Library Section — hidden when user has no local movies or series */}
      {(showRecentPlaceholders || hasRecentMovies || hasRecentSeries) && (
      <section className="mx-auto mt-3 max-w-[1600px] px-8">
        <SectionHeader
          title="Your Library"
          action={(
            <div className="flex items-center gap-3">
              <MediaTypeToggle value={libraryType} onChange={setLibraryType} />
              <button
                className="text-[10px] font-black uppercase tracking-widest text-primary flex items-center gap-1 hover:gap-2 transition-all"
                onClick={() => onNavigate(libraryType === 'series' ? 'series' : 'movies')}
              >
                View all <ChevronRight size={14} />
              </button>
            </div>
          )}
        />
        {(libraryType === 'movie' ? hasRecentMovies : hasRecentSeries) ? (
          <HorizontalScrollRow
            key={`library-${libraryType}`}
            ref={libraryRailRef}
            contentClassName="gap-5"
          >
            {(libraryType === 'movie' ? recentMovies : recentSeries).map(video => (
              <div key={video.id} className={POSTER_RAIL_CARD_CLASS}>
                <VideoCard video={video} onPlay={handlePlayFromHome} onShowDetail={handleShowDetailFromHome} />
              </div>
            ))}
          </HorizontalScrollRow>
        ) : showRecentPlaceholders ? (
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-5 pb-5">
            {[1,2,3,4,5,6].map(i => (
              <VideoCardSkeleton key={i} />
            ))}
          </div>
        ) : (
          <div className="mb-5 flex min-h-[150px] items-center justify-center rounded-2xl border border-line/10 bg-surface/50 text-center">
            <p className="text-xs font-black uppercase tracking-[0.18em] text-muted/70">
              {libraryType === 'movie' ? 'No movies added yet' : 'No series added yet'}
            </p>
          </div>
        )}
      </section>
      )}

      {failedDiscoveryCount >= 3 && (
        <div className="mx-auto mt-3 max-w-[1600px] px-8">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-5 py-3.5">
            <div className="flex items-center gap-3">
              <AlertCircle size={18} className="shrink-0 text-amber-600 dark:text-amber-300" />
              <p className="text-xs font-bold text-amber-900 dark:text-amber-100">
                Some online discovery feeds failed to load. Check your internet connection or TMDB API key.
              </p>
            </div>
            <button
              type="button"
              onClick={handleRefreshDiscovery}
              disabled={isRefreshingDiscovery}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/15 px-3.5 py-1.5 text-[11px] font-black uppercase tracking-wider text-amber-900 dark:text-amber-200 transition-colors hover:bg-amber-500/25 disabled:opacity-50"
            >
              <RefreshCw size={13} className={isRefreshingDiscovery ? 'animate-spin' : ''} />
              Retry All
            </button>
          </div>
        </div>
      )}

      {/* 3. Recently Released Section */}
      <section className="mx-auto mt-3 max-w-[1600px] px-8">
        <SectionHeader
          title="Recently Released"
          action={
            <div className="flex flex-wrap items-center gap-2.5">
              <RegionFilterTabs
                value={recentFilter}
                onChange={setRecentFilter}
                allLabel="All Recent"
                indianLabel={recentType === 'movie' ? 'Indian Cinema' : 'Indian Series'}
              />
              <MediaTypeToggle value={recentType} onChange={setRecentType} />
            </div>
          }
        />
        <HorizontalScrollRow
          key={`recent-${recentType}`}
          ref={recentlyReleasedRef}
          contentClassName="gap-5"
        >
          {(recentType === 'movie' ? displayedRecentMovies : displayedRecentSeries).map(video => (
            <div
              key={video.tmdb_id || video.id}
              className={POSTER_RAIL_CARD_CLASS}
            >
              <VideoCard video={video} onPlay={handlePlayFromHome} onShowDetail={handleShowDetailFromHome} />
            </div>
          ))}
          {recentType === 'movie' ? (
            <>
              {displayedRecentMovies.length === 0 && renderDiscoveryFallback('recentlyReleasedMovies', recentlyReleasedMovies.length)}
              {displayedRecentMovies.length === 0 && recentlyReleasedMovies.length > 0 && (
                <div className="py-8 text-xs font-semibold text-muted">
                  No recent movies found for this filter.
                </div>
              )}
            </>
          ) : (
            <>
              {displayedRecentSeries.length === 0 && renderDiscoveryFallback('recentlyReleasedSeries', recentlyReleasedSeries.length)}
              {displayedRecentSeries.length === 0 && recentlyReleasedSeries.length > 0 && (
                <div className="py-8 text-xs font-semibold text-muted">
                  No recent series found for this filter.
                </div>
              )}
            </>
          )}
        </HorizontalScrollRow>
      </section>

      {/* 4. Global Trending Section */}
      <section className="mx-auto mt-3 max-w-[1600px] px-8">
        <SectionHeader
          title="Global Trending"
          action={<MediaTypeToggle value={globalTrendingType} onChange={setGlobalTrendingType} />}
        />
        <HorizontalScrollRow
          key={`global-${globalTrendingType}`}
          ref={globalTrendingRef}
          contentClassName="gap-5"
        >
          {(globalTrendingType === 'movie' ? displayedTrendingMovies : displayedTrendingSeries).map(video => (
            <div
              key={video.tmdb_id || video.id}
              className={POSTER_RAIL_CARD_CLASS}
            >
              <VideoCard video={video} onPlay={handlePlayFromHome} onShowDetail={handleShowDetailFromHome} />
            </div>
          ))}
          {globalTrendingType === 'movie'
            ? displayedTrendingMovies.length === 0 && renderDiscoveryFallback('trendingMovies', trendingMovies.length)
            : displayedTrendingSeries.length === 0 && renderDiscoveryFallback('trendingSeries', trendingSeries.length)}
        </HorizontalScrollRow>
      </section>

      {/* 5. Indian Trending Section */}
      <section className="mx-auto mt-3 max-w-[1600px] px-8">
        <SectionHeader
          title="Indian Trending"
          action={<MediaTypeToggle value={indiaTrendingType} onChange={setIndiaTrendingType} />}
        />
        <HorizontalScrollRow
          key={`india-${indiaTrendingType}`}
          ref={indiaTrendingRef}
          contentClassName="gap-5"
        >
          {(indiaTrendingType === 'movie' ? trendingIndiaMovies : trendingIndiaSeries).map(video => (
            <div
              key={video.tmdb_id || video.id}
              className={POSTER_RAIL_CARD_CLASS}
            >
              <VideoCard video={video} onPlay={handlePlayFromHome} onShowDetail={handleShowDetailFromHome} />
            </div>
          ))}
          {indiaTrendingType === 'movie'
            ? renderDiscoveryFallback('trendingIndiaMovies', trendingIndiaMovies.length)
            : renderDiscoveryFallback('trendingIndiaSeries', trendingIndiaSeries.length)}
        </HorizontalScrollRow>
      </section>

      {/* 6. Unified Streaming Platforms Section */}
      <section className="mx-auto mt-3 max-w-[1600px] px-8">
        <SectionHeader
          title="Streaming Platforms"
          action={
            <div className="flex flex-wrap items-center gap-2.5">
              {/* Platform Selector */}
              <div
                role="tablist"
                aria-label="Streaming platform"
                className="flex flex-wrap items-center gap-1 rounded-xl border border-line/10 bg-surface/80 p-1 text-[11px] font-bold backdrop-blur-md"
              >
                {STREAMING_PLATFORMS.map(platform => {
                  const isActive = activePlatform === platform.id
                  return (
                    <button
                      key={platform.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setActivePlatform(platform.id)}
                      className={`rounded-lg px-2.5 py-1 transition-all ${
                        isActive
                          ? 'bg-primary text-white shadow-sm'
                          : 'text-text/65 hover:bg-line/5 hover:text-text'
                      }`}
                    >
                      {platform.label}
                    </button>
                  )
                })}
              </div>

              {/* Movies / Series Toggle */}
              <MediaTypeToggle value={activePlatformType} onChange={setActivePlatformType} />
            </div>
          }
        />
        <HorizontalScrollRow
          key={`${activePlatform}-${activePlatformType}`}
          ref={platformRailRef}
          contentClassName="gap-5"
        >
          {activePlatformRail.items.map(video => (
            <div key={video.tmdb_id || video.id} className={POSTER_RAIL_CARD_CLASS}>
              <VideoCard video={video} onPlay={handlePlayFromHome} onShowDetail={handleShowDetailFromHome} />
            </div>
          ))}
          {renderDiscoveryFallback(activePlatformRail.key, activePlatformRail.items.length)}
        </HorizontalScrollRow>
      </section>

      {/* 7. Trending Kdramas Section */}
      <section className="mx-auto mt-3 max-w-[1600px] px-8">
        <SectionHeader title="Trending Kdramas" />
        <HorizontalScrollRow ref={kdramaRef} contentClassName="gap-5">
          {trendingKdrama.map(video => (
            <div
              key={video.tmdb_id || video.id}
              className={POSTER_RAIL_CARD_CLASS}
            >
              <VideoCard video={video} onPlay={handlePlayFromHome} onShowDetail={handleShowDetailFromHome} />
            </div>
          ))}
          {renderDiscoveryFallback('trendingKdrama', trendingKdrama.length)}
        </HorizontalScrollRow>
      </section>

      {/* 8. Trending Animes Section */}
      <section className="mx-auto mt-3 max-w-[1600px] px-8">
        <SectionHeader title="Trending Animes" />
        <HorizontalScrollRow ref={animeRef} contentClassName="gap-5">
          {trendingAnime.map(video => (
            <div
              key={video.tmdb_id || video.id}
              className={POSTER_RAIL_CARD_CLASS}
            >
              <VideoCard video={video} onPlay={handlePlayFromHome} onShowDetail={handleShowDetailFromHome} />
            </div>
          ))}
          {renderDiscoveryFallback('trendingAnime', trendingAnime.length)}
        </HorizontalScrollRow>
      </section>

      {/* 9. Upcoming Section */}
      <section className="mx-auto mt-3 max-w-[1600px] px-8">
        <SectionHeader
          title="Upcoming"
          action={
            <div className="flex flex-wrap items-center gap-2.5">
              <RegionFilterTabs
                value={upcomingFilter}
                onChange={setUpcomingFilter}
                allLabel="All Upcoming"
                indianLabel={upcomingType === 'movie' ? 'Indian Cinema' : 'Indian Series'}
              />
              <MediaTypeToggle value={upcomingType} onChange={setUpcomingType} />
            </div>
          }
        />
        <HorizontalScrollRow
          key={`upcoming-${upcomingType}`}
          ref={upcomingRef}
          contentClassName="gap-5"
        >
          {(upcomingType === 'movie' ? displayedUpcomingMovies : displayedUpcomingSeries).map(video => (
            <div
              key={video.tmdb_id || video.id}
              className={POSTER_RAIL_CARD_CLASS}
            >
              <VideoCard video={video} onPlay={handlePlayFromHome} onShowDetail={handleShowDetailFromHome} />
            </div>
          ))}
          {upcomingType === 'movie' ? (
            <>
              {displayedUpcomingMovies.length === 0 && renderDiscoveryFallback('upcomingMovies', upcomingMovies.length)}
              {displayedUpcomingMovies.length === 0 && upcomingMovies.length > 0 && (
                <div className="py-8 text-xs font-semibold text-muted">
                  No upcoming movies found for this filter.
                </div>
              )}
            </>
          ) : (
            <>
              {displayedUpcomingSeries.length === 0 && renderDiscoveryFallback('upcomingSeries', upcomingSeries.length)}
              {displayedUpcomingSeries.length === 0 && upcomingSeries.length > 0 && (
                <div className="py-8 text-xs font-semibold text-muted">
                  No upcoming series found for this filter.
                </div>
              )}
            </>
          )}
        </HorizontalScrollRow>
      </section>

      {/* Follow confirmation toast */}
      {followToast && (
        <div className="pointer-events-none fixed bottom-8 left-1/2 z-[90] -translate-x-1/2">
          <div className="pointer-events-auto flex items-center gap-2.5 rounded-2xl border border-slate-200 bg-white/95 px-5 py-3.5 text-slate-900 shadow-[0_24px_70px_rgba(0,0,0,0.22)] backdrop-blur-xl animate-in fade-in slide-in-from-bottom-4 duration-300 dark:border-white/10 dark:bg-[#0b111c]/95 dark:text-white dark:shadow-[0_24px_70px_rgba(0,0,0,0.6)]">
            <Bell size={16} className="shrink-0 text-sky-600 dark:text-sky-300" />
            <p className="whitespace-nowrap text-[12px] font-bold text-slate-800 dark:text-white/85">{followToast}</p>
            <button
              aria-label="Dismiss"
              onClick={() => setFollowToast(null)}
              className="ml-1 rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-white/40 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

    </div>
  )
}

export default React.memo(Home)
