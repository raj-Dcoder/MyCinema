import React from 'react'
import { Layers3, Play, Star, X } from 'lucide-react'
import { Video, WatchlistIntent } from '../types'
import { groupSeriesCards } from '../utils/seriesCards'

interface VideoCardProps {
  video: Video
  onPlay: (video: Video) => void
  onShowDetail?: (video: Video) => void
  isContinueWatching?: boolean
  // Compact top bar for collection cards: hides the Trending/Released status
  // badge and left-aligns the rating so a remove (×) button can sit top-right.
  compactTopBar?: boolean
  // When provided (with compactTopBar), renders a remove button in line with
  // the rating — it fades and travels with the card hover as one unit.
  onRemove?: () => void
  watchlistIntent?: WatchlistIntent | null
}

const getHighQualityTmdbImageUrl = (url: string) => {
  return url.startsWith('https://image.tmdb.org/t/p/')
    ? url.replace(/\/t\/p\/(w342|w500|w780|w1280|original)\//, '/t/p/w500/')
    : url
}

const getLocalDateString = () => {
  const d = new Date()
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const VideoCard: React.FC<VideoCardProps> = ({ video, onPlay, onShowDetail, isContinueWatching, compactTopBar, onRemove, watchlistIntent = null }) => {
  const posterUrl = video.poster_path 
    ? (video.poster_path.startsWith('http') 
        ? getHighQualityTmdbImageUrl(video.poster_path)
        : `media://file/${encodeURIComponent(video.poster_path)}`)
    : null

  const backdropUrl = video.backdrop_path 
    ? (video.backdrop_path.startsWith('http') 
        ? getHighQualityTmdbImageUrl(video.backdrop_path)
        : `media://file/${encodeURIComponent(video.backdrop_path)}`)
    : null

  const progressPercent = video.last_watched_time && video.duration 
    ? (video.last_watched_time / video.duration) * 100 
    : 0

  const formatDuration = (seconds?: number) => {
    if (!seconds) return null
    const h = Math.floor(seconds / 3600)
    const m = Math.floor((seconds % 3600) / 60)
    if (h > 0) return `${h}h ${m}m`
    return `${m}m`
  }

  const genres = video.genres 
     ? video.genres.split(',').map(g => g.trim()).filter(g => g.length > 0) 
     : []

  const resolveCardTarget = async () => {
    if (
      video.isExternal ||
      video.type !== 'series' ||
      !video.series_name ||
      (typeof video.episode_count === 'number' && Boolean(video.file_path))
    ) {
      return video
    }

    try {
      const allVideos: Video[] = await window.api.getVideos()
      const seriesCard = groupSeriesCards(allVideos).find(item =>
        item.series_name?.trim().toLowerCase() === video.series_name?.trim().toLowerCase()
      )
      return seriesCard || video
    } catch (error) {
      console.error('Failed to resolve series resume target:', error)
      return video
    }
  }

  const handleClick = async () => {
    const target = await resolveCardTarget()
    if (onShowDetail) {
      onShowDetail(target)
    } else {
      onPlay(target)
    }
  }

  const title = video.type === 'series' && video.series_name ? video.series_name : video.title
  const tagline = video.tagline || video.overview
  const category = genres.length > 0 ? genres[0] : (video.type === 'series' ? 'Web Series' : video.type === 'video' ? 'Video' : 'Movie')
  const handleWatchNow = async () => {
    if (video.isExternal && onShowDetail) {
      onShowDetail(video)
      return
    }

    const target = await resolveCardTarget()
    if (!target.file_path && !target.streamSourceId && !target.streamUrl && onShowDetail) {
      onShowDetail(target)
      return
    }

    onPlay(target)
  }

  // "Continue Watching" style (Side Panel)
  if (isContinueWatching) {
    return (
      <div 
        className="group flex items-center gap-4 p-2 rounded-2xl hover:bg-white/5 transition-all cursor-pointer"
        onClick={() => onPlay(video)}
      >
        <div className="relative w-24 aspect-video rounded-xl overflow-hidden bg-secondary flex-shrink-0 isolate transform-gpu">
          {backdropUrl || posterUrl ? (
            <img
              src={backdropUrl || posterUrl || ''}
              className="w-full h-full object-cover"
              alt=""
              loading="lazy"
              decoding="async"
            />
          ) : (
            <div className="w-full h-full bg-neutral-800" />
          )}
          <div className="absolute inset-0 bg-black/20 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
            <Play fill="white" size={16} className="text-white" />
          </div>
          {progressPercent > 0 && (
            <div className="absolute bottom-0 left-0 right-0 h-1 bg-white/20">
              <div className="h-full bg-red-600" style={{ width: `${progressPercent}%` }} />
            </div>
          )}
        </div>
        <div className="flex-1 min-w-0">
          <h4 className="text-sm font-bold text-white truncate leading-tight mb-1">{video.type === 'series' && video.series_name ? video.series_name : video.title}</h4>
          <div className="flex items-center gap-2 text-[10px] font-bold text-muted uppercase tracking-wider">
            {video.release_year && <span>{video.release_year}</span>}
            {video.duration && <span>• {formatDuration(video.duration)}</span>}
          </div>
        </div>
        <div className="text-[11px] font-black text-white/40">{Math.round(progressPercent)}%</div>
      </div>
    )
  }

  // Standard Poster Style (Home/Grid)
  return (
    <div 
      className="group cursor-pointer"
      onClick={handleClick}
      tabIndex={0}
      role="button"
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          void handleClick()
        }
      }}
    >
      <div
        style={{ clipPath: 'inset(0 round 1rem)' }}
        className="relative aspect-[2/3] w-full overflow-hidden rounded-2xl bg-secondary shadow-lg ring-1 ring-white/5 isolate transform-gpu transition-[transform,box-shadow] duration-300 [backface-visibility:hidden] group-hover:-translate-y-1.5 group-hover:scale-[1.025] group-hover:shadow-2xl group-hover:shadow-red-950/40 group-hover:ring-red-600/70 group-focus-visible:-translate-y-1.5 group-focus-visible:scale-[1.025] group-focus-visible:outline-none group-focus-visible:ring-2 group-focus-visible:ring-red-600/80"
      >
        {posterUrl ? (
          <img
            src={posterUrl}
            alt={title}
            className="block h-full w-full object-cover transform-gpu transition-transform duration-300 [backface-visibility:hidden] group-hover:scale-105"
            loading="lazy"
            decoding="async"
          />
        ) : (
          <div className="h-full w-full flex items-center justify-center p-4 text-center">
            <span className="text-xs text-muted font-bold uppercase tracking-widest opacity-50">{title}</span>
          </div>
        )}

        {/* Option 2: Left Glowing Spine + Side Wash for Watchlist lanes */}
        {watchlistIntent && (
          <>
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-y-0 left-0 z-10 w-1/2 bg-gradient-to-r to-transparent ${
                watchlistIntent === 'asap'
                  ? 'from-red-500/35'
                  : watchlistIntent === 'weekend'
                    ? 'from-violet-500/35'
                    : 'from-teal-500/35'
              }`}
            />
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-y-0 left-0 z-10 w-[3.5px] bg-gradient-to-b ${
                watchlistIntent === 'asap'
                  ? 'from-red-500 to-orange-400 shadow-[0_0_12px_rgba(239,68,68,0.9)]'
                  : watchlistIntent === 'weekend'
                    ? 'from-violet-500 to-indigo-400 shadow-[0_0_12px_rgba(139,92,246,0.9)]'
                    : 'from-teal-400 to-emerald-400 shadow-[0_0_12px_rgba(20,184,166,0.9)]'
              }`}
            />
          </>
        )}

        <div className="poster-overlay absolute inset-0 flex flex-col justify-end bg-gradient-to-t from-black via-black/75 to-black/10 p-3 opacity-0 transition-opacity duration-300 group-hover:opacity-100 group-focus-visible:opacity-100">
          <div className="mb-auto flex items-start justify-between gap-2">
            {compactTopBar ? (
              <>
                {video.vote_average && video.vote_average > 0 ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-black/70 px-2 py-1 text-[10px] font-black text-white">
                    <Star size={11} fill="#facc15" className="text-yellow-400" />
                    {video.vote_average.toFixed(1)}
                  </span>
                ) : <span />}
                {onRemove ? (
                  <button
                    onClick={(event) => {
                      event.stopPropagation()
                      onRemove()
                    }}
                    title="Remove from collection"
                    aria-label="Remove from collection"
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white/60 backdrop-blur transition-colors hover:bg-red-500/80 hover:text-white"
                  >
                    <X size={13} />
                  </button>
                ) : null}
              </>
            ) : (
              <>
            {(() => {
              if (video.onlineNewEpisode) {
                return (
                  <span className="rounded-md border border-red-500/40 bg-red-600 px-2 py-1 text-[8px] font-black uppercase tracking-widest text-white shadow-md shadow-red-950/40 animate-pulse">
                    New Episode
                  </span>
                )
              }
              if ((video.version_count || 1) > 1) {
                return (
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/25 bg-emerald-400/15 px-2 py-1 text-[8px] font-black uppercase tracking-widest text-emerald-200">
                    <Layers3 size={10} />
                    {video.version_count} versions
                  </span>
                )
              }
              return <span />
            })()}
            {!compactTopBar && video.vote_average && video.vote_average > 0 && (
              <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-black/70 px-2 py-1 text-[10px] font-black text-white">
                <Star size={11} fill="#facc15" className="text-yellow-400" />
                {video.vote_average.toFixed(1)}
              </span>
            )}
              </>
            )}
          </div>

          <div className="space-y-2 translate-y-3 opacity-0 transition-all duration-300 ease-out group-hover:translate-y-0 group-hover:opacity-100 group-hover:delay-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100 group-focus-visible:delay-100">
            <div>
              <h3 className="line-clamp-2 text-sm font-black leading-tight text-white">
                {title}
              </h3>
              {(() => {
                const todayStr = getLocalDateString()
                const releaseDateStr = video.release_date ? String(video.release_date).trim().substring(0, 10) : ''
                const isUpcomingCard = Boolean(releaseDateStr && releaseDateStr >= todayStr)
                const formattedUpcoming = (() => {
                  if (!isUpcomingCard || !video.release_date) return null
                  const match = String(video.release_date).trim().match(/^(\d{4})-(\d{2})-(\d{2})/)
                  if (match) {
                    const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
                    if (!isNaN(d.getTime())) {
                      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                    }
                  }
                  return null
                })()
                const displayCardDate = (isUpcomingCard && formattedUpcoming) ? formattedUpcoming : video.release_year

                const langMap: Record<string, string> = {
                  hi: 'Hindi',
                  te: 'Telugu',
                  ta: 'Tamil',
                  ml: 'Malayalam',
                  kn: 'Kannada',
                  bn: 'Bengali',
                  pa: 'Punjabi',
                  mr: 'Marathi'
                }
                const indianLangLabel = video.original_language && langMap[video.original_language] ? langMap[video.original_language] : null

                return (
                  <div className="mt-1 flex items-center gap-2 text-[9px] font-black uppercase tracking-wider text-white/65">
                    {displayCardDate && <span>{displayCardDate}</span>}
                    {displayCardDate && <span className="h-1 w-1 rounded-full bg-white/35" />}
                    {indianLangLabel && (
                      <>
                        <span className="text-amber-300 font-black">{indianLangLabel}</span>
                        <span className="h-1 w-1 rounded-full bg-white/35" />
                      </>
                    )}
                    <span className="truncate">{category}</span>
                  </div>
                )
              })()}
            </div>

            {tagline && (
              <p className="line-clamp-2 text-[11px] font-medium leading-snug text-white/75">
                {tagline}
              </p>
            )}

            {(() => {
              const todayStr = getLocalDateString()
              const releaseDateStr = video.release_date ? String(video.release_date).trim().substring(0, 10) : ''
              const isUpcoming = Boolean(releaseDateStr && releaseDateStr >= todayStr)

              return (
                <button
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-white shadow-lg shadow-red-950/40 transition-colors hover:bg-red-500"
                  onClick={(event) => {
                    event.stopPropagation()
                    void handleWatchNow()
                  }}
                >
                  <Play fill="white" size={14} />
                  {isUpcoming ? 'View Details' : 'Watch Now'}
                </button>
              )
            })()}
          </div>
        </div>
      </div>
    </div>
  )
}

export default React.memo(VideoCard)

export const VideoCardSkeleton: React.FC<{
  isContinueWatching?: boolean
  variant?: 'poster' | 'landscape' | 'continue'
}> = ({ isContinueWatching, variant }) => {
  const mode = variant || (isContinueWatching ? 'continue' : 'poster')

  if (mode === 'continue') {
    return (
      <div className="flex items-center gap-4 p-2 rounded-2xl">
        <div className="relative w-24 aspect-video rounded-xl overflow-hidden skeleton" />
        <div className="flex-1 min-w-0 space-y-2">
          <div className="h-4 rounded w-3/4 skeleton" />
          <div className="h-3 rounded w-1/2 skeleton" />
        </div>
        <div className="w-8 h-4 rounded skeleton" />
      </div>
    )
  }

  if (mode === 'landscape') {
    return (
      <div className="aspect-video w-full rounded-2xl skeleton shadow-lg ring-1 ring-line/5" />
    )
  }

  return (
    <div className="aspect-[2/3] w-full rounded-2xl skeleton shadow-lg ring-1 ring-line/5" />
  )
}
