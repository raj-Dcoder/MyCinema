import React, { useState, useEffect, useRef } from 'react'
import { Play, ChevronLeft, ChevronRight, Info, ExternalLink } from 'lucide-react'
import { Video } from '../types'
import { safeUnfollowMovie, safeMarkFollowedMovieSeen } from '../utils/streamResume'
import { NewEpisodeBadge, OnlineBadge, NextEpisodeBadge, OttReleaseBadge } from './StreamBadges'

interface HeroCarouselProps {
  items: Video[]
  onPlay: (video: Video) => void
  onShowDetail: (video: Video) => void
  isActive?: boolean
}

const getHeroImageUrl = (path?: string | null) => {
  if (!path) return ''
  if (path.startsWith('https://image.tmdb.org/t/p/')) {
    return path.replace(/\/t\/p\/[^/]+\//, '/t/p/w1280/')
  }
  return path.startsWith('http') ? path : `media://file/${encodeURIComponent(path)}`
}

const getHeroLogoUrl = (path?: string | null) => {
  if (!path) return ''
  return path.startsWith('http') ? path : `media://file/${encodeURIComponent(path)}`
}

const HERO_AUTO_ADVANCE_MS = 5000

const getHeroItemKey = (video?: Video | null) => (video ? `${video.type}:${video.tmdb_id || video.id}` : 'unknown:0')
const hasOwnLogoResolution = (logoPaths: Record<string, string | null>, key: string) => (
  Object.prototype.hasOwnProperty.call(logoPaths, key)
)

const HeroCarousel: React.FC<HeroCarouselProps> = ({ items, onPlay, onShowDetail, isActive = true }) => {
  const safeItems = React.useMemo(
    () => (items || []).filter((item): item is Video => Boolean(item && item.type)),
    [items]
  )
  const [currentIndex, setCurrentIndex] = useState(0)
  const activeIndex = safeItems.length > 0 ? Math.min(currentIndex, safeItems.length - 1) : 0
  const [isAutoPlaying, setIsAutoPlaying] = useState(true)
  const [isHovered, setIsHovered] = useState(false)
  const [progressCycle, setProgressCycle] = useState(0)
  const [resolvedLogoPaths, setResolvedLogoPaths] = useState<Record<string, string | null>>({})
  const [failedLogoKeys, setFailedLogoKeys] = useState<Set<string>>(() => new Set())
  const [slowLogoKeys, setSlowLogoKeys] = useState<Set<string>>(() => new Set())
  const remainingMsRef = useRef<number>(HERO_AUTO_ADVANCE_MS)
  const startedAtRef = useRef<number | null>(null)

  useEffect(() => {
    if (safeItems.length === 0 && currentIndex !== 0) {
      setCurrentIndex(0)
    } else if (safeItems.length > 0 && currentIndex >= safeItems.length) {
      setCurrentIndex(0)
    }
  }, [safeItems.length, currentIndex])

  const isAutoPaused = !isAutoPlaying || !isActive || safeItems.length <= 1 || isHovered

  // Reset countdown cleanly when changing slide or leaving the Home view
  useEffect(() => {
    remainingMsRef.current = HERO_AUTO_ADVANCE_MS
    startedAtRef.current = null
    if (!isActive) {
      setProgressCycle((prev) => prev + 1)
    }
  }, [activeIndex, safeItems.length, isActive])

  useEffect(() => {
    if (isAutoPaused) return
    const waitMs = Math.max(50, remainingMsRef.current)
    startedAtRef.current = Date.now()
    const timer = setTimeout(() => {
      remainingMsRef.current = HERO_AUTO_ADVANCE_MS
      startedAtRef.current = null
      setCurrentIndex((prev) => (prev + 1) % safeItems.length)
    }, waitMs)
    return () => {
      clearTimeout(timer)
      if (startedAtRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current
        remainingMsRef.current = Math.max(0, remainingMsRef.current - elapsed)
        startedAtRef.current = null
      }
    }
  }, [isAutoPaused, safeItems.length, activeIndex])

  useEffect(() => {
    const candidateMap = new Map<string, Video>()
    safeItems.forEach(item => {
      const key = getHeroItemKey(item)
      if (
        item.type !== 'video' &&
        Boolean(item.tmdb_id) &&
        !item.logo_path &&
        !hasOwnLogoResolution(resolvedLogoPaths, key)
      ) {
        candidateMap.set(key, item)
      }
    })
    const logoCandidates = Array.from(candidateMap.values())

    if (logoCandidates.length === 0) return
    let cancelled = false

    Promise.all(logoCandidates.map(async item => {
      const key = getHeroItemKey(item)
      const tmdbId = item.tmdb_id
      if (!tmdbId || item.type === 'video') return [key, null] as const

      try {
        const logoPath = await window.api.getTmdbTitleLogo(item.type, tmdbId)
        return [key, logoPath] as const
      } catch (error) {
        console.error(`[HeroCarousel] Failed to fetch title logo for ${key}:`, error)
        return [key, null] as const
      }
    })).then(entries => {
      if (cancelled) return
      setResolvedLogoPaths(previous => {
        const next = { ...previous }
        entries.forEach(([key, logoPath]) => {
          next[key] = logoPath
        })
        return next
      })
    })

    return () => {
      cancelled = true
    }
  }, [safeItems, resolvedLogoPaths])

  const logoWaitItem = safeItems[activeIndex]
  const logoWaitKey = logoWaitItem ? getHeroItemKey(logoWaitItem) : ''
  const shouldWaitForLogo = Boolean(
    logoWaitItem &&
    logoWaitItem.type !== 'video' &&
    logoWaitItem.tmdb_id &&
    !logoWaitItem.logo_path &&
    !failedLogoKeys.has(logoWaitKey) &&
    !hasOwnLogoResolution(resolvedLogoPaths, logoWaitKey)
  )

  useEffect(() => {
    if (!shouldWaitForLogo || !logoWaitKey) return

    const timer = window.setTimeout(() => {
      setSlowLogoKeys(previous => {
        const next = new Set(previous)
        next.add(logoWaitKey)
        return next
      })
    }, 1500)

    return () => window.clearTimeout(timer)
  }, [shouldWaitForLogo, logoWaitKey])

  if (safeItems.length === 0) {
    return (
      <div className="hero-carousel-canvas keep-dark dark relative w-full min-h-[500px] h-[70vh] max-h-[720px] overflow-hidden skeleton">
        <div className="hero-overlay-left absolute inset-0">
          <div className="absolute bottom-0 left-0 right-0 p-8 md:p-14 max-w-4xl space-y-6">
            <div className="h-16 w-3/4 max-w-sm rounded-lg bg-white/10 skeleton" />
            <div className="flex gap-3">
              <div className="h-5 w-20 rounded bg-white/10 skeleton" />
              <div className="h-5 w-16 rounded bg-white/10 skeleton" />
              <div className="h-5 w-24 rounded bg-white/10 skeleton" />
            </div>
            <div className="space-y-3 pt-2">
              <div className="h-4 w-full max-w-2xl rounded bg-white/10 skeleton" />
              <div className="h-4 w-5/6 max-w-2xl rounded bg-white/10 skeleton" />
              <div className="h-4 w-4/6 max-w-2xl rounded bg-white/10 skeleton" />
            </div>
            <div className="flex items-center gap-4 pt-4">
              <div className="h-12 w-32 rounded-xl bg-white/10 skeleton" />
              <div className="h-12 w-32 rounded-xl bg-white/10 skeleton" />
            </div>
          </div>
        </div>
      </div>
    )
  }

  const current = safeItems[activeIndex]
  const currentKey = getHeroItemKey(current)
  const displayTitle = current.type === 'series' && current.series_name ? current.series_name : current.title
  const canResolveTmdbLogo = current.type !== 'video' && Boolean(current.tmdb_id)
  const logoLookupComplete = Boolean(current.logo_path) || !canResolveTmdbLogo || hasOwnLogoResolution(resolvedLogoPaths, currentKey)
  const resolvedLogoPath = current.logo_path || resolvedLogoPaths[currentKey] || null
  const visibleLogoPath = failedLogoKeys.has(currentKey) ? null : resolvedLogoPath
  const shouldShowTextFallback = logoLookupComplete || slowLogoKeys.has(currentKey)
  const progressPercent = current.last_watched_time && current.duration
    ? Math.min(100, Math.max(0, (current.last_watched_time / current.duration) * 100))
    : 0
  const episodeTag = current.season && current.episode
    ? `S${current.season} E${current.episode}`
    : null
  const isNext = Boolean(current.onlineNextEpisode || current.isNextEpisode)
  const isOnlineStream = Boolean(current.isOnlineResume && !current.file_path && !current.streamSourceId && !current.streamUrl)
  const actionLabel = current.onlineOttRelease
    ? (current.ottPlatform ? `Watch on ${current.ottPlatform}` : 'Stream on OTT')
    : current.onlineNewEpisode && episodeTag
      ? `Watch ${episodeTag}`
      : isNext && episodeTag
        ? `Play ${episodeTag}`
        : progressPercent > 0 ? 'Resume' : 'Play Now'
  const mediaLabel = current.type === 'series'
    ? episodeTag || 'Web Series'
    : current.type === 'video'
      ? 'Video'
      : 'Movie'

  const next = () => {
    remainingMsRef.current = HERO_AUTO_ADVANCE_MS
    startedAtRef.current = null
    setProgressCycle((prev) => prev + 1)
    setCurrentIndex((prev) => (prev + 1) % safeItems.length)
  }

  const prev = () => {
    remainingMsRef.current = HERO_AUTO_ADVANCE_MS
    startedAtRef.current = null
    setProgressCycle((prev) => prev + 1)
    setCurrentIndex((prev) => (prev - 1 + safeItems.length) % safeItems.length)
  }

  return (
    <div
      className="hero-carousel-canvas keep-dark dark relative w-full min-h-[500px] h-[70vh] max-h-[720px] overflow-hidden group cursor-pointer"
      onMouseEnter={() => {
        setIsHovered(true)
      }}
      onMouseMove={() => {
        if (!isHovered) setIsHovered(true)
      }}
      onMouseLeave={() => {
        setIsHovered(false)
      }}
      onClick={() => onShowDetail(current)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onShowDetail(current)
        }
      }}
    >
      {/* Background Backdrops */}
      {safeItems.map((item, idx) => {
        const previousIndex = (activeIndex - 1 + safeItems.length) % safeItems.length
        const nextIndex = (activeIndex + 1) % safeItems.length
        const shouldRenderVisuals = idx === activeIndex || idx === previousIndex || idx === nextIndex
        const imageUrl = shouldRenderVisuals ? getHeroImageUrl(item.backdrop_path || item.poster_path) : ''

        return (
          <div
            key={item.tmdb_id || item.id}
            className={`absolute inset-0 transition-all duration-1000 ease-in-out ${
              idx === activeIndex ? 'opacity-100 scale-100' : 'opacity-0 scale-110'
            }`}
          >
            {shouldRenderVisuals && (
              <>
                <img
                  src={imageUrl}
                  className="hero-backdrop-blur absolute inset-0 h-full w-full scale-125 object-cover object-center blur-[80px] saturate-[2] opacity-80"
                  alt=""
                  loading={idx === activeIndex ? 'eager' : 'lazy'}
                  decoding="async"
                  fetchPriority={idx === activeIndex ? 'high' : 'auto'}
                />
                <img
                  src={imageUrl}
                  className="hero-backdrop-img relative z-10 h-full w-full object-cover object-[center_28%]"
                  alt=""
                  loading={idx === activeIndex ? 'eager' : 'lazy'}
                  decoding="async"
                  fetchPriority={idx === activeIndex ? 'high' : 'auto'}
                />
                {/* Focused Content Scrim (No unnecessary top, right, or radial vignettes) */}
                <div className="hero-overlay-left absolute inset-y-0 left-0 w-3/5 z-20 pointer-events-none" />
                <div className="hero-overlay-bottom absolute inset-x-0 bottom-0 h-44 z-20 pointer-events-none" />
              </>
            )}
          </div>
        )
      })}

      {/* Content */}
      <div className="hero-overlay absolute inset-0 flex flex-col justify-end px-8 pb-12 pt-16 md:px-14 md:pb-16 md:pt-16 space-y-3 z-20">
        {visibleLogoPath ? (
          <img
            src={getHeroLogoUrl(visibleLogoPath)}
            alt={displayTitle}
            className="max-h-24 md:max-h-28 w-auto max-w-[min(620px,74vw)] object-contain object-left hero-split-logo animate-in fade-in slide-in-from-left-8 duration-700 delay-100"
            decoding="async"
            onError={() => {
              setFailedLogoKeys(previous => {
                const next = new Set(previous)
                next.add(currentKey)
                return next
              })
            }}
          />
        ) : shouldShowTextFallback ? (
          <h2 className="hero-title-text text-4xl md:text-5xl lg:text-6xl font-black text-white tracking-tighter uppercase italic leading-[0.9] max-w-3xl drop-shadow-[0_4px_16px_rgba(0,0,0,0.9)] animate-in fade-in slide-in-from-left-8 duration-700 delay-100">
            {displayTitle}
          </h2>
        ) : (
          <div className="h-14 md:h-20" aria-hidden="true" />
        )}

        {/* Status badges */}
        {(current.isOnlineResume || current.isNextEpisode || current.onlineNextEpisode || current.onlineNewEpisode || current.onlineOttRelease) && (
          <div className="flex flex-wrap items-center gap-2.5 animate-in fade-in slide-in-from-left-12 duration-700 delay-150">
            {current.onlineOttRelease && <OttReleaseBadge platform={current.ottPlatform} />}
            {current.onlineNewEpisode && <NewEpisodeBadge />}
            {(current.isNextEpisode || current.onlineNextEpisode) && !current.onlineNewEpisode && <NextEpisodeBadge />}
            {current.isOnlineResume && <OnlineBadge />}
          </div>
        )}

        <div className="hero-meta-text flex items-center gap-3 text-white/70 font-bold text-xs animate-in fade-in slide-in-from-left-12 duration-700 delay-200">
          {current.release_year && (
            <>
              <span className="hero-meta-item text-white drop-shadow">{current.release_year}</span>
              <span className="hero-meta-dot w-1 h-1 bg-white/30 rounded-full" />
            </>
          )}
          <span className="hero-meta-badge uppercase tracking-widest text-white/80">{mediaLabel}</span>
          {current.vote_average ? (
            <>
              <span className="hero-meta-dot w-1 h-1 bg-white/30 rounded-full" />
              <span className="hero-meta-rating inline-flex items-center gap-1 text-amber-400 font-black">
                ★ {current.vote_average.toFixed(1)}
              </span>
            </>
          ) : null}
          {progressPercent > 0 && (
            <>
              <span className="hero-meta-dot w-1 h-1 bg-white/30 rounded-full" />
              <span className="hero-meta-progress uppercase tracking-widest text-red-400 font-black">{Math.round(progressPercent)}% watched</span>
            </>
          )}
        </div>

        <p className="hero-overview-text text-white/60 text-xs md:text-sm font-medium max-w-xl line-clamp-3 leading-relaxed drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)] animate-in fade-in slide-in-from-left-16 duration-700 delay-300">
          {current.overview || "Loading description..."}
        </p>

        <div className="flex items-center gap-3 pt-1 animate-in fade-in slide-in-from-left-20 duration-700 delay-500">
          {current.onlineOttRelease ? (
            <>
              {/* Primary: Lands on DetailScreen */}
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  onShowDetail(current)
                }}
                className="flex items-center gap-2.5 bg-red-600 hover:bg-red-700 text-white px-7 py-3.5 rounded-2xl font-black text-xs tracking-widest transition-all shadow-lg shadow-red-950/50 hover:scale-105 active:scale-95 uppercase italic"
              >
                <Info size={17} />
                <span>View Details</span>
              </button>

              {/* Secondary: Safe Direct Launch on Netflix/OTT Platform */}
              {current.ottPlatform && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    const cleanTitle = current.type === 'series' && current.series_name ? current.series_name : current.title
                    const pName = (current.ottPlatform || '').toLowerCase()
                    const url = pName.includes('netflix')
                      ? `https://www.netflix.com/search?q=${encodeURIComponent(cleanTitle)}`
                      : pName.includes('prime')
                        ? `https://www.primevideo.com/search/ref=atv_nb_sr?phrase=${encodeURIComponent(cleanTitle)}`
                        : pName.includes('hotstar')
                          ? `https://www.hotstar.com/in/explore?search_query=${encodeURIComponent(cleanTitle)}`
                          : `https://www.google.com/search?q=${encodeURIComponent(`${cleanTitle} watch on ${current.ottPlatform}`)}`

                    window.api.openExternalUrl?.(url)
                    if (current.tmdb_id) {
                      void safeUnfollowMovie(current.tmdb_id)
                      void safeMarkFollowedMovieSeen(current.tmdb_id)
                    }
                  }}
                  className="flex items-center gap-2 bg-white/10 hover:bg-white/20 text-white px-5 py-3.5 rounded-2xl font-black text-xs tracking-widest transition-all border border-white/15 hover:border-white/30 hover:scale-105 active:scale-95 uppercase"
                  title={`Open ${current.ottPlatform} directly in browser`}
                >
                  <span>Watch on {current.ottPlatform}</span>
                  <ExternalLink size={13} className="opacity-70" />
                </button>
              )}
            </>
          ) : isOnlineStream ? (
            <button
              onClick={(e) => {
                e.stopPropagation()
                onShowDetail(current)
              }}
              className="flex items-center gap-2.5 bg-red-600 hover:bg-red-700 text-white px-7 py-3.5 rounded-2xl font-black text-xs tracking-widest transition-all shadow-lg shadow-red-950/50 hover:scale-105 active:scale-95 uppercase italic"
            >
              <Info size={17} />
              <span>View Details</span>
            </button>
          ) : (
            <button
              onClick={(e) => {
                e.stopPropagation()
                onPlay(current)
              }}
              className="flex items-center gap-2.5 bg-red-600 hover:bg-red-700 text-white px-7 py-3.5 rounded-2xl font-black text-xs tracking-widest transition-all shadow-lg shadow-red-950/50 hover:scale-105 active:scale-95 group/btn uppercase italic"
            >
              <Play fill="white" size={18} className="group-hover/btn:scale-110 transition-transform" />
              {actionLabel}
            </button>
          )}
        </div>
      </div>

      {/* Navigation Controls */}
      <div className="hero-overlay absolute bottom-8 right-8 md:right-14 flex items-center gap-4 z-20">
        <button
          onClick={(e) => {
            e.stopPropagation()
            prev()
          }}
          aria-label="Previous featured title"
          className="hero-nav-btn p-3 rounded-full bg-gradient-to-br from-white/30 via-white/10 to-black/40 hover:from-white/40 hover:via-white/15 hover:to-black/50 text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] transition-all border border-white/40 ring-1 ring-inset ring-white/15 shadow-[inset_0_1px_1px_rgba(255,255,255,0.38),0_8px_24px_rgba(0,0,0,0.4)] backdrop-blur-xl backdrop-saturate-150 hover:scale-110 active:scale-95"
        >
          <ChevronLeft size={24} />
        </button>
        <div className="flex gap-2 items-center">
          {safeItems.map((_, idx) => {
            const isActiveDot = idx === activeIndex
            const hasProgressFill = isActiveDot && safeItems.length > 1
            return (
              <button
                key={idx}
                type="button"
                aria-label={`Go to slide ${idx + 1}`}
                onClick={(e) => {
                  e.stopPropagation()
                  remainingMsRef.current = HERO_AUTO_ADVANCE_MS
                  startedAtRef.current = null
                  setProgressCycle((prev) => prev + 1)
                  setCurrentIndex(idx)
                }}
                className={`relative h-1.5 overflow-hidden rounded-full transition-[width,background-color,transform] duration-300 ease-out cursor-pointer ${
                  isActiveDot
                    ? 'w-8 bg-white/35 ring-1 ring-inset ring-white/30 shadow-[inset_0_1px_1px_rgba(255,255,255,0.3)]'
                    : 'hero-nav-dot w-1.5 bg-white/75 hover:bg-white hover:scale-125 ring-1 ring-inset ring-white/35 shadow-[0_1px_5px_rgba(0,0,0,0.7)]'
                }`}
              >
                {hasProgressFill && (
                  <span
                    key={`hero-progress-${activeIndex}-${progressCycle}`}
                    aria-hidden="true"
                    className="absolute inset-y-0 left-0 w-full origin-left rounded-full bg-red-600 transition-opacity duration-200"
                    style={{
                      animation: `heroDotProgress ${HERO_AUTO_ADVANCE_MS}ms linear forwards`,
                      animationPlayState: isAutoPaused ? 'paused' : 'running',
                      opacity: isAutoPaused ? 0.85 : 1,
                      willChange: 'transform'
                    }}
                  />
                )}
              </button>
            )
          })}
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation()
            next()
          }}
          aria-label="Next featured title"
          className="hero-nav-btn p-3 rounded-full bg-gradient-to-br from-white/30 via-white/10 to-black/40 hover:from-white/40 hover:via-white/15 hover:to-black/50 text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] transition-all border border-white/40 ring-1 ring-inset ring-white/15 shadow-[inset_0_1px_1px_rgba(255,255,255,0.38),0_8px_24px_rgba(0,0,0,0.4)] backdrop-blur-xl backdrop-saturate-150 hover:scale-110 active:scale-95"
        >
          <ChevronRight size={24} />
        </button>
      </div>

      <style>{`
        @keyframes heroDotProgress {
          from { transform: scaleX(0); }
          to { transform: scaleX(1); }
        }
      `}</style>
    </div>
  )
}

export default React.memo(HeroCarousel)
