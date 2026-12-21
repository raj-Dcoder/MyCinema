import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowUpNarrowWide,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ExternalLink,
  FileText,
  FolderPlus,
  Gauge,
  ListVideo,
  Loader2,
  Maximize,
  Maximize2,
  MessageSquare,
  Minimize,
  PictureInPicture2,
  Minus,
  MonitorPlay,

  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  SkipForward,
  Subtitles,
  ThumbsUp,
  Trash2,
  Volume2,
  VolumeX,
  X,
  Zap,
  Sparkles,
} from 'lucide-react'
import type { FtCategory, FtChannel, FtComment, FtVideo, FtVideoChannel } from '../../types'
import { useTheme } from '../../theme/ThemeContext'
import { categoryDot, embedUrl, formatAgo, formatDuration, formatPublishedExact, formatViews, thumbnailUrl, watchUrl, PIP_QUALITY_PREF_KEY, DEFAULT_PIP_QUALITY } from '../../utils/focusTube'
import {
  parseChapters,
  buildSeekbarSegments,
  findSeekbarSegmentIndex,
  formatSeekDelta,
  computeSeekFeedbackNext,
  getActiveChapterIndex,
  sponsorLabel,
  splitDescription,
  formatChapterTime,
  type FtSeekFeedback,
  type FtSponsorSegment,
} from '../../utils/focusCinema'

interface FocusTubePlayerProps {
  activeTab?: string
  video: FtVideo
  startSeconds: number
  onClose: () => void
  onMarkSeen: (videoId: string) => void
  onSaveProgress: (videoId: string, position: number) => void
  onObserved: (videoId: string, observation: { duration?: number | null; ended?: boolean }) => void
  onNotEmbeddable: (videoId: string) => void
  autoplayNext: boolean
  onToggleAutoplayNext: () => void
  hasNext: boolean
  nextTitle: string | null
  onAutoAdvance: (finishedVideoId: string) => void
  onManualNext: (currentVideoId: string) => void
  onSyncVideoFromPip?: (videoId: string, restoreTime: number) => void
  categoryName?: string
  categories?: FtCategory[]
  onSelectCategory?: (categoryId: number | null) => void
  queue?: FtVideo[]
  onSelectVideo?: (video: FtVideo) => void
  onToggleSeen?: (video: FtVideo) => void
  hideShorts?: boolean
  sortOrder?: 'newest' | 'oldest'
  onToggleSortOrder?: (order: 'newest' | 'oldest') => void
  isSearchQueue?: boolean
  isChannelSubscribed?: boolean
  subscribedChannelIds?: Set<string>
  subscribedChannels?: FtChannel[]
  onSubscribeChannel?: (
    channel: { channelId: string; title: string; handle?: string | null; avatarUrl?: string | null; videoId?: string },
    categoryId?: number
  ) => Promise<void> | void
  onUpdateChannelCategories?: (channelId: string, categoryIds: number[]) => Promise<void> | void
  onUnsubscribeChannel?: (channelId: string) => Promise<void> | void
}

// YouTube player states (see IFrame Player API reference).
const STATE_ENDED = 0
const STATE_PLAYING = 1
const STATE_PAUSED = 2
const STATE_BUFFERING = 3
const YT_ORIGIN = 'https://www.youtube.com'
const YT_NOCOOKIE_ORIGIN = 'https://www.youtube-nocookie.com'

// Error 101 and 150 are YouTube's "this video cannot be played in an embed".
const EMBED_DISABLED_ERRORS = new Set([101, 150])

// Cross-instance fullscreen intent. When Next / auto-advance swaps the video,
// the newly mounted player must start in the SAME window mode the user was
// in: fullscreen stays fullscreen, windowed stays windowed. The parent keeps
// a stable player instance so the fullscreen element normally never leaves
// the DOM, but this flag is the safety net for any remount (React key change,
// StrictMode, browser quirk that drops fullscreen on iframe swap).
let ftFullscreenIntent = false

const VOLUME_KEY = 'mycinema_ft_volume'
const MUTED_KEY = 'mycinema_ft_muted'
const SKIP_SPONSORS_KEY = 'mycinema_ft_skip_sponsors'
const SPEED_PREF_KEY = 'mycinema_ft_preferred_speed'

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2]

// YouTube's IFrame API only honours roughly 0.25x-2x. Fine steps outside that
// snap back, so clamp everything to the same window.
const SPEED_MIN = 0.25
const SPEED_MAX = 2
const HOLD_2X_RATE = 2
// How long Space (or a press-and-hold on the video) must be held before we
// treat it as "hold for 2x" instead of a tap (play/pause). Matches the 350ms
// VideoPlayer uses for the same gesture.
const SPACE_HOLD_MS = 350
const POINTER_HOLD_MS = 450

function clampSpeed(rate: number): number {
  if (!Number.isFinite(rate)) return 1
  return Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round(rate * 10) / 10))
}

function loadSpeedPref(): number {
  try {
    const v = localStorage.getItem(SPEED_PREF_KEY)
    if (v) {
      const n = parseFloat(v)
      if (Number.isFinite(n) && n >= SPEED_MIN && n <= SPEED_MAX) {
        return clampSpeed(n)
      }
    }
  } catch {}
  return 1
}

// YouTube rendition ids (getPlaybackQuality / onPlaybackQualityChange).
const QUALITY_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'highres', label: 'Original' },
  { id: 'hd2880', label: '5K' },
  { id: 'hd2160', label: '2160p 4K' },
  { id: 'hd1440', label: '1440p' },
  { id: 'hd1080', label: '1080p' },
  { id: 'hd720', label: '720p' },
  { id: 'large', label: '480p' },
  { id: 'medium', label: '360p' },
  { id: 'small', label: '240p' },
  { id: 'tiny', label: '144p' },
]

export const QUALITY_WEIGHTS: Record<string, number> = {
  highres: 4320,
  hd2880: 2880,
  hd2160: 2160,
  hd1440: 1440,
  hd1080: 1080,
  hd720: 720,
  large: 480,
  medium: 360,
  small: 240,
  tiny: 144,
  auto: 0,
}

function qualityLabel(id: string): string {
  return QUALITY_OPTIONS.find((q) => q.id === id)?.label ?? id
}

export const QUALITY_TARGETS: Array<{ id: string; label: string; desc: string; weight: number }> = [
  { id: 'auto', label: 'Auto (Recommended)', desc: 'Adaptive quality managed by YouTube based on bandwidth', weight: 0 },
  { id: 'hd2160', label: '4K Ultra HD', desc: 'Prioritize 2160p resolution', weight: 2160 },
  { id: 'hd1440', label: '1440p Quad HD', desc: 'Crisp 2K resolution', weight: 1440 },
  { id: 'hd1080', label: '1080p Full HD', desc: 'Standard crisp high-definition 1080p', weight: 1080 },
  { id: 'hd720', label: '720p HD', desc: 'Smooth streaming with reduced data usage', weight: 720 },
  { id: 'medium', label: 'Data Saver (360p / 480p)', desc: 'Lowest bandwidth usage for metered connections', weight: 360 },
]

export const QUALITY_PREF_KEY = 'mycinema_ft_preferred_quality'
export const AMBIENT_PREF_KEY = 'mycinema_ft_ambient_mode'
export const SIDEPANEL_EXPANDED_STORAGE_KEY = 'mycinema_ft_sidepanel_expanded'

/**
 * Ambient Mode Visual Configuration
 * Dynamically adjusts between widescreen theater bloom (when sidepanel is collapsed)
 * and focused aura (when sidepanel is expanded).
 */
export const AMBIENT_CONFIG = {
  // Collapsed sidepanel: Full Widescreen Theater Aura that expands across the entire available canvas
  widescreen: {
    insetX: '-inset-x-14 sm:-inset-x-24 md:-inset-x-36 lg:-inset-x-52 xl:-inset-x-64',
    scaleX: 'scale-x-125 sm:scale-x-140 lg:scale-x-155 xl:scale-x-170',
    insetY: '-inset-y-44 sm:-inset-y-56 lg:-inset-y-64',
    scaleY: 'scale-y-112 sm:scale-y-118 lg:scale-y-124',
    blur: 'blur-[65px] sm:blur-[85px] lg:blur-[115px]'
  },
  // Expanded sidepanel: Standard Theater aura calibrated to not bleed under the queue sidepanel
  standard: {
    insetX: '-inset-x-8 sm:-inset-x-16 md:-inset-x-24',
    scaleX: 'scale-x-115 sm:scale-x-125',
    insetY: '-inset-y-36 sm:-inset-y-44',
    scaleY: 'scale-y-105 sm:scale-y-110',
    blur: 'blur-[50px] sm:blur-[70px]'
  },

  // Brightness / Opacity - Calm, non-distracting atmospheric glow
  playingOpacity: 0.58,
  pausedOpacity: 0.38,

  // Soft bottom feathering: allows gentle ambient view below the video without washing out text
  bottomMask: '[mask-image:linear-gradient(to_bottom,black_85%,rgba(0,0,0,0.4)_95%,transparent_100%)]'
}

/** Compact like/comment counts: 1234 -> "1.2K". */
function formatCompactCount(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return ''
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K`
  return `${n}`
}

/** Long comments collapse to 6 lines with a show more/less toggle. */
const LONG_COMMENT_CHARS = 400

/** Deterministic hue from a name so fallback avatars are stable per author. */
function avatarHue(name: string): number {
  let h = 0
  for (let i = 0; i < name.length; i += 1) {
    h = (h * 31 + name.charCodeAt(i)) % 360
  }
  return h
}

/**
 * Commenter avatar with a guaranteed fallback.
 * The Invidious mirrors sometimes return no avatar (or a URL that no longer
 * loads / is blocked) — previously that left a broken <img> icon. Now any
 * missing or failed photo falls back to a colored initial so the row never
 * looks broken.
 */
const CommentAvatar: React.FC<{ comment: FtComment }> = ({ comment }) => {
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const url = comment.avatarUrl
  // Reset the load flags when the comment (avatar URL) changes.
  useEffect(() => {
    setFailed(false)
    setLoaded(false)
  }, [url])
  const author = comment.author || '?'
  const initial = author.trim().charAt(0).toUpperCase() || '?'
  const hue = avatarHue(author)
  const fallback = (
    <span
      aria-hidden
      title={comment.author}
      className="flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-black"
      style={{
        backgroundColor: `hsl(${hue}, 45%, 26%)`,
        color: `hsl(${hue}, 90%, 82%)`,
      }}
    >
      {initial}
    </span>
  )
  if (!url || failed) return <span className="shrink-0">{fallback}</span>
  // Stacked: the initial is always underneath, the photo fades in on top once
  // it actually loads. A blocked / dead URL therefore never flashes a broken
  // <img> icon — worst case the initial stays visible.
  return (
    <span className="relative h-7 w-7 shrink-0 rounded-full">
      {fallback}
      <img
        src={url}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        className="absolute inset-0 h-7 w-7 rounded-full bg-transparent object-cover transition-opacity duration-200"
        style={{ opacity: loaded ? 1 : 0 }}
      />
    </span>
  )
}

function loadVolume(): { volume: number; muted: boolean } {
  try {
    const volume = Math.min(100, Math.max(0, Number(localStorage.getItem(VOLUME_KEY) ?? 100) || 0))
    return { volume, muted: localStorage.getItem(MUTED_KEY) === '1' }
  } catch {
    return { volume: 100, muted: false }
  }
}

function loadSkipSponsors(): boolean {
  try {
    return localStorage.getItem(SKIP_SPONSORS_KEY) !== 'false'
  } catch {
    return true
  }
}

const ChannelAvatar: React.FC<{ title: string; avatarUrl?: string | null; sizeClass?: string }> = ({
  title,
  avatarUrl,
  sizeClass = 'h-10 w-10',
}) => {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [avatarUrl])
  if (avatarUrl && !failed) {
    return (
      <img
        src={avatarUrl}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${sizeClass} shrink-0 rounded-full border border-white/10 bg-white/[0.06] object-cover`}
      />
    )
  }
  return (
    <div
      className={`${sizeClass} flex shrink-0 items-center justify-center rounded-full border border-primary/25 bg-gradient-to-br from-primary/30 to-primary/5 text-xs font-black uppercase text-white shadow-sm`}
    >
      {(title || '?').trim().charAt(0) || '?'}
    </div>
  )
}

const QueueCard: React.FC<{
  video: FtVideo
  isCurrent: boolean
  onSelect: (video: FtVideo) => void
  onToggleSeen: (video: FtVideo) => void
}> = ({ video, isCurrent, onSelect, onToggleSeen }) => {
  const [variant, setVariant] = useState(0)
  const [thumbBroken, setThumbBroken] = useState(false)
  const duration = formatDuration(video.duration)

  return (
    <div
      onClick={() => onSelect(video)}
      className={`group relative flex items-center gap-3 rounded-xl border p-2 transition-all cursor-pointer select-none ${
        isCurrent
          ? 'border-primary/60 bg-primary/10 shadow-[0_4px_20px_-8px_rgba(var(--c-accent),0.5)]'
          : 'border-white/[0.06] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.06]'
      }`}
    >
      <div className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-lg bg-black/60 sm:w-32">
        {!thumbBroken ? (
          <img
            src={thumbnailUrl(video.videoId, variant)}
            alt=""
            loading="lazy"
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
            onError={() => {
              if (variant < 3) setVariant((v) => v + 1)
              else setThumbBroken(true)
            }}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-[9px] font-bold uppercase text-white/30">
            Preview
          </div>
        )}
        {duration && (
          <span className="absolute bottom-1 right-1 rounded bg-black/85 px-1 py-0.5 text-[10px] font-bold tabular-nums text-white backdrop-blur-sm">
            {duration}
          </span>
        )}
        {isCurrent && (
          <span className="absolute top-1 left-1 flex items-center gap-1 rounded bg-primary px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider text-white shadow shadow-primary/40">
            <Play size={8} fill="currentColor" /> Playing
          </span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <h4
          className={`line-clamp-2 text-xs font-bold leading-snug transition-colors ${
            isCurrent ? 'text-white' : 'text-white/85 group-hover:text-white'
          }`}
          title={video.title}
        >
          {video.title}
        </h4>
        <p className="mt-1 truncate text-[11px] font-medium text-white/45">
          {video.channelTitle}
        </p>
      </div>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onToggleSeen(video)
        }}
        title={video.seen ? 'Mark as unwatched' : 'Mark as watched'}
        aria-label={video.seen ? 'Mark as unwatched' : 'Mark as watched'}
        className={`shrink-0 rounded-lg p-1.5 transition-all ${
          video.seen
            ? 'bg-primary/20 text-primary border border-primary/40 shadow-sm shadow-primary/20 hover:bg-primary/30 hover:border-primary/60'
            : 'text-white/30 hover:bg-white/10 hover:text-white'
        }`}
      >
        <Check size={14} strokeWidth={video.seen ? 3 : 2} />
      </button>
    </div>
  )
}

/**
 * MyCinema's isolated cinema shell around the YouTube embed.
 */
const FocusTubePlayer: React.FC<FocusTubePlayerProps> = ({
  activeTab: propsActiveTab,
  video,
  startSeconds,
  onClose,
  onMarkSeen,
  onSaveProgress,
  onObserved,
  onNotEmbeddable,
  autoplayNext,
  onToggleAutoplayNext,
  hasNext,
  nextTitle,
  onAutoAdvance,
  onManualNext,
  onSyncVideoFromPip,
  categoryName,
  categories,
  onSelectCategory,
  queue,
  onSelectVideo,
  onToggleSeen,
  hideShorts,
  sortOrder = 'newest',
  onToggleSortOrder,
  isSearchQueue,
  isChannelSubscribed = true,
  subscribedChannelIds,
  subscribedChannels,
  onSubscribeChannel,
  onUpdateChannelCategories,
  onUnsubscribeChannel,
}) => {
  const { ftBrandLock } = useTheme()
  const iframeRef = useRef<HTMLIFrameElement>(null)
  // Stable per-video channel id. (A previous revision read a mutated counter
  // here and addressed commands to a channel that was never registered.)
  const idRef = useRef(0)

  const [playerState, setPlayerState] = useState<number | null>(null)
  const [duration, setDuration] = useState<number | null>(video.duration)
  const [currentTime, setCurrentTime] = useState(startSeconds)
  const [volume, setVolume] = useState(() => loadVolume().volume)
  const [muted, setMuted] = useState(() => loadVolume().muted)
  const [refused, setRefused] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  // Bottom overlay visibility only. The top bar is permanently visible and the
  // stage/iframe never move, so this boolean cannot cause layout shift.
  const [bottomVisible, setBottomVisible] = useState(true)
  const [iframeKey, setIframeKey] = useState(0)
  const [thumbOk, setThumbOk] = useState(true)
  const [dismissPreStartCover, setDismissPreStartCover] = useState(false)

  // ── Cinema state ─────────────────────────────────────────────────────────
  const [comments, setComments] = useState<FtComment[]>([])
  const [commentsContinuation, setCommentsContinuation] = useState<string | null>(null)
  const [commentsCount, setCommentsCount] = useState<number | null>(null)
  const [commentsLoading, setCommentsLoading] = useState(false)
  const [commentsLoadingMore, setCommentsLoadingMore] = useState(false)
  const [commentsError, setCommentsError] = useState<string | null>(null)
  const [commentsDisabled, setCommentsDisabled] = useState(false)
  const [commentsSort, setCommentsSort] = useState<'top' | 'new'>('top')
  const [commentsOpen, setCommentsOpen] = useState(true)
  const [descriptionOpen, setDescriptionOpen] = useState(true)
  const [segmentsOpen, setSegmentsOpen] = useState(true)
  const [chaptersOpen, setChaptersOpen] = useState(true)
  const [fetchedDetails, setFetchedDetails] = useState<import('../../types').FtVideoDetails | null>(null)
  const [expandedLong, setExpandedLong] = useState<Record<string, boolean>>({})
  const [commentReplies, setCommentReplies] = useState<Record<string, { items: FtComment[]; continuation: string | null; loading: boolean; open: boolean }>>({})
  const [sponsorSegments, setSponsorSegments] = useState<FtSponsorSegment[]>([])
  const [skipSponsors, setSkipSponsors] = useState(() => loadSkipSponsors())
  const [skipToast, setSkipToast] = useState<{ text: string; id: number } | null>(null)
  const [speedToast, setSpeedToast] = useState<{ text: string; id: number } | null>(null)
  const [captionsOn, setCaptionsOn] = useState(false)
  const [speed, setSpeed] = useState<number>(() => loadSpeedPref())
  // Live rendition readout (getPlaybackQuality / onPlaybackQualityChange) + target preference.
  const [actualQuality, setActualQuality] = useState<string | null>(null)
  const [availableQualities, setAvailableQualities] = useState<string[]>([])
  const [qualityPref, setQualityPref] = useState<string>(() => {
    try {
      return localStorage.getItem(QUALITY_PREF_KEY) || 'auto'
    } catch {
      return 'auto'
    }
  })
  const qualityPrefRef = useRef(qualityPref)
  qualityPrefRef.current = qualityPref

  const [ambientMode, setAmbientMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(AMBIENT_PREF_KEY)
      return saved !== null ? saved === 'true' : true
    } catch {
      return true
    }
  })
  const ambientModeRef = useRef(ambientMode)
  ambientModeRef.current = ambientMode
  const ambientCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const lastAmbientUrlRef = useRef<string | null>(null)

  const handleToggleAmbient = useCallback(() => {
    setAmbientMode((prev) => {
      const next = !prev
      try {
        localStorage.setItem(AMBIENT_PREF_KEY, String(next))
      } catch {}
      return next
    })
  }, [])

  const maxDetectedWeight = useMemo(() => {
    let maxW = 0
    if (Array.isArray(availableQualities)) {
      for (const q of availableQualities) {
        const w = QUALITY_WEIGHTS[q] || 0
        if (w > maxW) maxW = w
      }
    }
    if (actualQuality) {
      const w = QUALITY_WEIGHTS[actualQuality] || 0
      if (w > maxW) maxW = w
    }
    return maxW
  }, [availableQualities, actualQuality])

  const maxSupportedLabel = useMemo(() => {
    if (maxDetectedWeight >= 2160) return '4K'
    if (maxDetectedWeight >= 1440) return '1440p'
    if (maxDetectedWeight >= 1080) return '1080p'
    if (maxDetectedWeight >= 720) return '720p'
    if (maxDetectedWeight >= 480) return '480p'
    if (maxDetectedWeight >= 360) return '360p'
    return null
  }, [maxDetectedWeight])

  const displayedQualityTargets = useMemo(() => {
    if (maxDetectedWeight === 0) return QUALITY_TARGETS
    return QUALITY_TARGETS.filter((t) => {
      if (t.id === 'auto') return true
      return t.weight <= maxDetectedWeight
    })
  }, [maxDetectedWeight])
  const [isHolding2x, setIsHolding2x] = useState(false)
  // Two separate menus instead of one generic "settings" gear: speed gets a
  // real panel; quality opens an Auto readout (same tab UI, honest content).
  const [showSettings, setShowSettings] = useState(false)
  const [settingsTab, setSettingsTab] = useState<'speed' | 'quality'>('speed')
  const [isFullscreen, setIsFullscreen] = useState(false)
  const isFullscreenRef = useRef(false)
  isFullscreenRef.current = isFullscreen
  const fsActive = isFullscreen
  const [scrubTime, setScrubTime] = useState<number | null>(null)
  const [scrubOriginTime, setScrubOriginTime] = useState<number | null>(null)
  const [hoverTime, setHoverTime] = useState<number | null>(null)
  const [seekFeedback, setSeekFeedback] = useState<FtSeekFeedback | null>(null)
  // In-app mini player: docks the SAME iframe to the bottom-right corner so
  // playback continues while the user browses MyCinema. Unlike OS PiP this
  // never leaves the app and never remounts the iframe (no restart).
  const [internalTab, setInternalTab] = useState<string>(() => propsActiveTab || (window as any).__mycinemaActiveTab || 'focustube')
  const currentTab = propsActiveTab || internalTab
  const [isPiPActive, setIsPiPActive] = useState(false)
  const isPiPActiveRef = useRef(false)
  isPiPActiveRef.current = isPiPActive
  const pipClosedByUserRef = useRef(false)
  const [isMinimized, setIsMinimized] = useState(false)
  const isMinimizedRef = useRef(false)
  isMinimizedRef.current = isMinimized
  const prevMinimizedRef = useRef(false)
  const prevFullscreenRef = useRef(false)
  const [isTransitioning, setIsTransitioning] = useState(false)
  const isTransitioningRef = useRef(false)
  isTransitioningRef.current = isTransitioning
  const prevRectRef = useRef<DOMRect | null>(null)
  const activeAnimRef = useRef<Animation | null>(null)

  const [queueSearch, setQueueSearch] = useState('')
  const [sidebarTab, setSidebarTab] = useState<'queue' | 'chapters' | 'comments'>('queue')
  const [categoryDropdownOpen, setCategoryDropdownOpen] = useState(false)
  const [subscribePopoverOpen, setSubscribePopoverOpen] = useState(false)
  const [subscribingCatId, setSubscribingCatId] = useState<number | null>(null)
  const [optimisticSubscribedIds, setOptimisticSubscribedIds] = useState<Set<string>>(() => new Set())
  const [optimisticUnsubscribedIds, setOptimisticUnsubscribedIds] = useState<Set<string>>(() => new Set())
  const [optimisticCategoryOverrides, setOptimisticCategoryOverrides] = useState<Record<string, number[]>>({})
  const [selectedSubscribeChannelId, setSelectedSubscribeChannelId] = useState<string>('')
  const [confirmUnsubChannelId, setConfirmUnsubChannelId] = useState<string | null>(null)
  const [unsubscribingChannel, setUnsubscribingChannel] = useState(false)
  const [subscribeError, setSubscribeError] = useState<string | null>(null)
  const [showNewCatInput, setShowNewCatInput] = useState(false)
  const [newCatName, setNewCatName] = useState('')
  const [creatingCat, setCreatingCat] = useState(false)
  const subscribePopoverRef = useRef<HTMLDivElement>(null)
  const subscribeBtnRef = useRef<HTMLButtonElement>(null)
  const [isSidepanelExpanded, setIsSidepanelExpanded] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEPANEL_EXPANDED_STORAGE_KEY) !== 'false'
    } catch {
      return true
    }
  })
  const [isSidepanelTransitioning, setIsSidepanelTransitioning] = useState(false)
  const isSidepanelTransitioningRef = useRef(false)
  isSidepanelTransitioningRef.current = isSidepanelTransitioning

  const handleToggleSidepanel = useCallback((expand?: boolean) => {
    setIsSidepanelTransitioning(true)
    setIsSidepanelExpanded((prev) => (typeof expand === 'boolean' ? expand : !prev))
    window.setTimeout(() => {
      setIsSidepanelTransitioning(false)
    }, 500)
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(SIDEPANEL_EXPANDED_STORAGE_KEY, String(isSidepanelExpanded))
    } catch {}
  }, [isSidepanelExpanded])

  const stateRef = useRef<number | null>(null)
  const timeRef = useRef(startSeconds)
  const durationRef = useRef<number | null>(video.duration)
  const sidebarBodyRef = useRef<HTMLDivElement | null>(null)
  const activeSidebarChapterRef = useRef<HTMLButtonElement | null>(null)
  const detailsChaptersContainerRef = useRef<HTMLDivElement | null>(null)
  const activeDetailsChapterRef = useRef<HTMLButtonElement | null>(null)
  const endedRef = useRef(false)
  const hideTimerRef = useRef<number>(0)
  const bridgeUpRef = useRef(false)
  const lastSkipRef = useRef<string | null>(null)
  const skipToastTimerRef = useRef<number>(0)
  const seekFeedbackRef = useRef<FtSeekFeedback | null>(null)
  const seekFeedbackTimerRef = useRef<number>(0)
  const scrubOriginRef = useRef<number | null>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const scrubbingRef = useRef(false)
  const seekLockRef = useRef<{ target: number; until: number } | null>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  const stageWrapperRef = useRef<HTMLDivElement>(null)
  const fsToggleInFlightRef = useRef(false)
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null)
  const singleTapTimerRef = useRef<number>(0)
  // Tracks whether the current handleSeek call came from the scrub bar (true)
  // vs a keyboard shortcut (false). Scrubbar seeks use loadVideoById for
  // instant stream-fetch (like card click); keyboard seeks use seekTo since
  // ±5-10s is typically already in the buffer.
  const barSeekRef = useRef(false)
  // Hold-for-2x refs. speedRef mirrors the `speed` state so timer callbacks
  // always restore the rate that was active when the hold began.
  const speedRef = useRef<number>(speed)
  speedRef.current = speed
  const volumeRef = useRef<number>(volume)
  volumeRef.current = volume
  const mutedRef = useRef<boolean>(muted)
  mutedRef.current = muted
  const videoIdRef = useRef<string>(video.videoId)
  videoIdRef.current = video.videoId
  const spaceHoldTimerRef = useRef<number>(0)
  const holdActiveRef = useRef(false)
  const holdPrevSpeedRef = useRef<number>(speed)
  const pointerHoldTimerRef = useRef<number>(0)
  const pointerHoldActiveRef = useRef(false)
  const speedToastTimerRef = useRef<number>(0)
  const settingsTabRef = useRef<'speed' | 'quality'>('speed')
  const stallTimestampsRef = useRef<number[]>([])
  const lastBufferWarningTimeRef = useRef<number>(0)
  const lastReportedTimeRef = useRef<number>(Date.now())
  // Mirrors `captionsOn` so the bridge handler (registered once per video)
  // always sees the current toggle without a stale closure.
  // Default is OFF and it resets per video — see the reset effect below.
  const captionsOnRef = useRef(false)
  // Available caption tracks reported by the embed (via getOption
  // captions/tracklist). Used to pick a real languageCode when turning on.
  const captionTracksRef = useRef<Array<{ languageCode: string }>>([])
  // Parent callbacks in refs so the bridge subscription is set up once per
  // video instead of on every parent render.
  const cbRef = useRef({ onClose, onMarkSeen, onSaveProgress, onObserved, onNotEmbeddable, onAutoAdvance, onManualNext })
  cbRef.current = { onClose, onMarkSeen, onSaveProgress, onObserved, onNotEmbeddable, onAutoAdvance, onManualNext }
  // Autoplay choice + queue availability change independently of the bridge
  // subscription — mirror them so the ENDED handler never acts on a stale
  // closure when the user toggles mid-playback.
  const autoplayNextRef = useRef(autoplayNext)
  autoplayNextRef.current = autoplayNext
  const hasNextRef = useRef(hasNext)
  hasNextRef.current = hasNext

  const isPlaying = playerState === STATE_PLAYING
  const buffering = playerState === STATE_BUFFERING
  const started = playerState !== null && playerState !== -1

  // Resuming from a saved position is only meaningful a little way in; near the
  // end we would just land on the credits.
  const [activeResumeAt, setActiveResumeAt] = useState<number>(() => {
    return startSeconds > 10 && (video.duration === null || startSeconds < video.duration - 20)
      ? startSeconds
      : 0
  })

  useEffect(() => {
    const initResume = startSeconds > 10 && (video.duration === null || startSeconds < video.duration - 20)
      ? startSeconds
      : 0
    setActiveResumeAt(initResume)
    pipClosedByUserRef.current = false
    autoPiPByTabRef.current = false
  }, [video.videoId, startSeconds])

  const resumeAt = activeResumeAt

  // Keyed on video/retry/resume.
  // Reads qualityPrefRef.current on initial build so new videos carry &vq=,
  // but qualityPref is deliberately NOT in the dependency array so changing
  // the preferred resolution never interrupts or reloads the active iframe.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const embedSrc = useMemo(
    () => embedUrl(video.videoId, resumeAt, qualityPrefRef.current),
    [video.videoId, iframeKey, resumeAt],
  )

  const currentDescription = fetchedDetails?.description ?? video.description ?? ''

  const chapters = useMemo(() => {
    if (fetchedDetails?.chapters && fetchedDetails.chapters.length > 0) {
      return fetchedDetails.chapters
    }
    return parseChapters(currentDescription, duration ?? video.duration ?? fetchedDetails?.duration ?? null)
  }, [fetchedDetails?.chapters, fetchedDetails?.duration, currentDescription, duration, video.duration])
  const activeChapterIndex = useMemo(
    () => (chapters.length ? getActiveChapterIndex(chapters, currentTime) : 0),
    [chapters, currentTime],
  )
  const seekbarSegments = useMemo(
    () => buildSeekbarSegments(chapters, duration),
    [chapters, duration],
  )
  const activeChapter = chapters.length > 0 ? chapters[activeChapterIndex] ?? null : null

  // ── Auto-scroll Chapters to Active Chapter (Official YouTube Behavior) ────
  useEffect(() => {
    if (sidebarTab !== 'chapters' || !isSidepanelExpanded) return
    if (activeChapterIndex < 0 || !chapters.length) return

    const timer = window.setTimeout(() => {
      const container = sidebarBodyRef.current
      const el = activeSidebarChapterRef.current
      if (!container || !el) return

      const containerRect = container.getBoundingClientRect()
      const elRect = el.getBoundingClientRect()

      // If the active chapter is already comfortably visible, don't interrupt
      const isComfortablyVisible =
        elRect.top >= containerRect.top + 35 &&
        elRect.bottom <= containerRect.bottom - 35

      if (!isComfortablyVisible) {
        const relativeTop = (elRect.top - containerRect.top) + container.scrollTop
        const targetScrollTop = relativeTop - (container.clientHeight / 2) + (elRect.height / 2)

        container.scrollTo({
          top: Math.max(0, targetScrollTop),
          behavior: 'smooth'
        })
      }
    }, 60)

    return () => clearTimeout(timer)
  }, [activeChapterIndex, sidebarTab, isSidepanelExpanded, chapters.length])

  // Also auto-scroll details section chapters if opened
  useEffect(() => {
    if (!chaptersOpen || activeChapterIndex < 0 || !chapters.length) return

    const timer = window.setTimeout(() => {
      const container = detailsChaptersContainerRef.current
      const el = activeDetailsChapterRef.current
      if (!container || !el) return

      const containerRect = container.getBoundingClientRect()
      const elRect = el.getBoundingClientRect()

      const isComfortablyVisible =
        elRect.top >= containerRect.top + 20 &&
        elRect.bottom <= containerRect.bottom - 20

      if (!isComfortablyVisible) {
        const relativeTop = (elRect.top - containerRect.top) + container.scrollTop
        const targetScrollTop = relativeTop - (container.clientHeight / 2) + (elRect.height / 2)

        container.scrollTo({
          top: Math.max(0, targetScrollTop),
          behavior: 'smooth'
        })
      }
    }, 60)

    return () => clearTimeout(timer)
  }, [activeChapterIndex, chaptersOpen, chapters.length])
  const descParts = useMemo(
    () => (currentDescription ? splitDescription(currentDescription) : []),
    [currentDescription],
  )
  const remaining = duration !== null && duration > 0 ? Math.max(0, duration - currentTime) : null
  // Mask YouTube's forced endscreen grid: fade our own cover in the last
  // seconds so the "more videos" wall never gets a clean frame. The player
  // still closes on ENDED — unless autoplay-next is ON, in which case the
  // queue advances instead.
  const showEndCover = remaining !== null && remaining < 3 && remaining > 0 && started
  const endCoverLabel = autoplayNext && hasNext
    ? (nextTitle ? `Up next: ${nextTitle}` : 'Up next…')
    : 'Ending · nothing plays next'

  const displayTime = scrubTime ?? currentTime
  const progressRatio = duration !== null && duration > 0
    ? Math.min(1, Math.max(0, displayTime / duration))
    : 0
  const previewTime = scrubTime ?? hoverTime
  const previewRatio = previewTime !== null && duration !== null && duration > 0
    ? Math.min(1, Math.max(0, previewTime / duration))
    : null
  const hoveredSegmentIndex = useMemo(
    () => (previewTime !== null ? findSeekbarSegmentIndex(seekbarSegments, previewTime) : -1),
    [seekbarSegments, previewTime],
  )
  const activeDeltaSpan = useMemo(() => {
    if (scrubTime !== null && scrubOriginTime !== null) {
      const delta = Math.round(scrubTime - scrubOriginTime)
      if (delta !== 0) {
        return {
          originTime: scrubOriginTime,
          targetTime: scrubTime,
          start: Math.min(scrubOriginTime, scrubTime),
          end: Math.max(scrubOriginTime, scrubTime),
          deltaSeconds: delta,
          direction: (delta >= 0 ? 'forward' : 'backward') as 'forward' | 'backward',
        }
      }
    }
    if (seekFeedback) {
      return {
        originTime: seekFeedback.originTime,
        targetTime: seekFeedback.targetTime,
        start: Math.min(seekFeedback.originTime, seekFeedback.targetTime),
        end: Math.max(seekFeedback.originTime, seekFeedback.targetTime),
        deltaSeconds: seekFeedback.deltaSeconds,
        direction: seekFeedback.direction,
      }
    }
    return null
  }, [scrubTime, scrubOriginTime, seekFeedback])

  const post = useCallback((id: number, func: string, args: unknown[] = []) => {
    const target = iframeRef.current?.contentWindow
    if (!target) return
    try {
      target.postMessage(JSON.stringify({ event: 'command', func, args, id, channel: 'widget' }), YT_ORIGIN)
    } catch {
      /* cross-origin access denied — controls keep working on the next tick */
    }
  }, [])

  /**
   * (Re)registers our channel with the player and subscribes to events.
   * Idempotent: re-sending for an already-registered id is harmless.
   */
  const sendHandshake = useCallback(() => {
    const id = idRef.current
    if (!id) return
    const send = (message: Record<string, unknown>) => {
      try {
        iframeRef.current?.contentWindow?.postMessage(JSON.stringify(message), YT_ORIGIN)
      } catch { /* iframe not ready yet */ }
    }
    send({ event: 'listening', id, channel: 'widget' })
    for (const event of ['onReady', 'onStateChange', 'onPlaybackQualityChange', 'onError']) {
      send({ event: 'command', func: 'addEventListener', args: [event], id, channel: 'widget' })
    }
  }, [])

  /**
   * Runs a command, healing the bridge first if no reply has ever arrived.
   * postMessage delivery is FIFO per sender, so a handshake sent immediately
   * before the command is always processed first — this self-heals the case
   * where every earlier handshake landed before the player had booted.
   */
  const withBridge = useCallback((fn: () => void) => {
    if (!bridgeUpRef.current) sendHandshake()
    fn()
  }, [sendHandshake])

  const cmd = useCallback((func: string, args: unknown[] = []) => {
    post(idRef.current, func, args)
  }, [post])

  const saveProgress = useCallback((position: number) => {
    if (position > 3) cbRef.current.onSaveProgress(video.videoId, position)
  }, [video.videoId])

  const queueItems = useMemo(() => {
    const list = (queue && queue.length > 0 ? queue : []).filter((v) => {
      if (hideShorts && v.isShort) return false
      return true
    })
    if (isSearchQueue) {
      if (!queueSearch.trim()) return list
      const q = queueSearch.trim().toLowerCase()
      return list.filter((v) => v.title.toLowerCase().includes(q) || v.channelTitle.toLowerCase().includes(q))
    }
    const live = list.filter((v) => v.isLive)
    const rest = list.filter((v) => !v.isLive).sort((a, b) => {
      const diff = new Date(a.publishedAt).getTime() - new Date(b.publishedAt).getTime()
      return sortOrder === 'oldest' ? diff : -diff
    })
    const sorted = [...live, ...rest]
    if (!queueSearch.trim()) return sorted
    const q = queueSearch.trim().toLowerCase()
    return sorted.filter((v) => v.title.toLowerCase().includes(q) || v.channelTitle.toLowerCase().includes(q))
  }, [queue, queueSearch, hideShorts, sortOrder, isSearchQueue])

  const remainingCount = useMemo(() => {
    return (queue || []).filter((v) => (!hideShorts || !v.isShort) && !v.seen && v.videoId !== video.videoId).length
  }, [queue, video.videoId, hideShorts])

  const handleToggleQueueSeen = useCallback((v: FtVideo) => {
    if (onToggleSeen) {
      onToggleSeen(v)
    } else {
      cbRef.current.onMarkSeen(v.videoId)
    }
  }, [onToggleSeen])

  const handleSelectQueueVideo = useCallback((v: FtVideo) => {
    if (v.videoId === video.videoId) return
    saveProgress(displayTime)
    if (onSelectVideo) {
      onSelectVideo(v)
    } else {
      cbRef.current.onManualNext(v.videoId)
    }
  }, [video.videoId, displayTime, saveProgress, onSelectVideo])

  const flashSkipToast = useCallback((text: string) => {
    window.clearTimeout(skipToastTimerRef.current)
    setSkipToast({ text, id: Date.now() })
    skipToastTimerRef.current = window.setTimeout(() => setSkipToast(null), 2600)
  }, [])

  useEffect(() => () => window.clearTimeout(skipToastTimerRef.current), [])
  useEffect(() => () => window.clearTimeout(speedToastTimerRef.current), [])
  useEffect(() => () => window.clearTimeout(seekFeedbackTimerRef.current), [])

  const flashSpeedToast = useCallback((text: string) => {
    window.clearTimeout(speedToastTimerRef.current)
    setSpeedToast({ text, id: Date.now() })
    speedToastTimerRef.current = window.setTimeout(() => setSpeedToast(null), 1400)
  }, [])

  const applyQualityToPlayer = useCallback((prefId: string) => {
    withBridge(() => {
      if (prefId === 'auto') {
        cmd('setPlaybackQualityRange', ['auto', 'auto'])
        cmd('setPlaybackQuality', ['auto'])
      } else {
        cmd('setPlaybackQuality', [prefId])
        cmd('setPlaybackQualityRange', ['auto', prefId])
      }
    })
    window.api?.ftSetFrameQuality?.(prefId)
      ?.then(() => {
        window.api?.ftGetFrameQuality?.()?.then((res) => {
          if (res?.quality) setActualQuality(res.quality)
          if (Array.isArray(res?.available) && res.available.length > 0) {
            setAvailableQualities(res.available)
          }
        })
      })
      .catch(() => {})
  }, [cmd, withBridge])

  // Ask the embed for its rate capabilities + current rendition. Getters
  // answer via `infoDelivery`, which the bridge handler below folds into
  // state.
  const requestPlaybackInfo = useCallback(() => {
    withBridge(() => {
      cmd('getPlaybackQuality', [])
      cmd('getAvailableQualityLevels', [])
      cmd('getAvailablePlaybackRates', [])
      cmd('getPlaybackRate', [])
    })
    window.api?.ftGetFrameQuality?.()?.then((res) => {
      if (res?.quality) setActualQuality((prev) => (prev === res.quality ? prev : res.quality))
      if (Array.isArray(res?.available) && res.available.length > 0) {
        const avail = res.available
        setAvailableQualities((prev) => {
          if (JSON.stringify(prev) === JSON.stringify(avail)) return prev
          return avail
        })
      }
    }).catch(() => {})
  }, [cmd, withBridge])

  const handleSelectQualityPref = useCallback((prefId: string) => {
    setQualityPref(prefId)
    qualityPrefRef.current = prefId
    try {
      localStorage.setItem(QUALITY_PREF_KEY, prefId)
    } catch {}
    applyQualityToPlayer(prefId)
    const label = QUALITY_TARGETS.find((q) => q.id === prefId)?.label || prefId
    flashSpeedToast(`Target Quality: ${label}`)
    window.setTimeout(() => {
      requestPlaybackInfo()
    }, 600)
    window.setTimeout(() => {
      requestPlaybackInfo()
    }, 1800)
  }, [applyQualityToPlayer, flashSpeedToast, requestPlaybackInfo])

  // ── SponsorBlock lookup (one fetch per video, cached in main) ─────────────
  useEffect(() => {
    let cancelled = false
    setDismissPreStartCover(false)
    pipCurrentVideoIdRef.current = video.videoId
    setSponsorSegments([])
    lastSkipRef.current = null
    window.api.ftGetSponsorSegments(video.videoId)
      .then((result) => {
        if (cancelled) return
        const list = Array.isArray(result?.segments) ? result.segments : []
        setSponsorSegments(
          list
            .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
            .sort((a, b) => a.start - b.start),
        )
      })
      .catch(() => {
        if (!cancelled) setSponsorSegments([])
      })
    return () => { cancelled = true }
  }, [video.videoId])

  // ── Video details lookup (full description + chapters) ────────────────────
  useEffect(() => {
    let cancelled = false
    setFetchedDetails(null)
    window.api?.ftGetVideoDetails?.(video.videoId)
      ?.then((details) => {
        if (!cancelled && details) {
          setFetchedDetails(details)
        }
      })
      ?.catch(() => {})
    return () => {
      cancelled = true
    }
  }, [video.videoId])

  useEffect(() => {
    try {
      localStorage.setItem(SKIP_SPONSORS_KEY, skipSponsors ? 'true' : 'false')
    } catch { /* ignore */ }
  }, [skipSponsors])

  // ── Ambient Mode: Lightweight Dominant Color / Thumbnail Palette Extraction ──
  // Extracts vibrant atmospheric scene colors directly from the video thumbnail on video load.
  // Completely eliminates GPU compositor capturePage stalls and IPC polling,
  // 100% preventing YouTube buffer underruns during playback while preserving cinematic glow.
  useEffect(() => {
    if (!ambientMode) return
    let cancelled = false
    const thumbUrl = video.thumbnail || thumbnailUrl(video.videoId)
    if (!thumbUrl) return

    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (cancelled) return
      const canvas = ambientCanvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      }
    }
    img.onerror = () => {
      // If CORS or high-res thumbnail fails, try standard fallback thumbnail
      if (!cancelled && thumbUrl !== thumbnailUrl(video.videoId)) {
        const fallback = new Image()
        fallback.onload = () => {
          if (cancelled) return
          const canvas = ambientCanvasRef.current
          if (!canvas) return
          const ctx = canvas.getContext('2d')
          if (ctx) {
            ctx.imageSmoothingEnabled = true
            ctx.imageSmoothingQuality = 'high'
            ctx.clearRect(0, 0, canvas.width, canvas.height)
            ctx.drawImage(fallback, 0, 0, canvas.width, canvas.height)
          }
        }
        fallback.src = thumbnailUrl(video.videoId)
      }
    }
    img.src = thumbUrl

    return () => {
      cancelled = true
    }
  }, [video.videoId, video.thumbnail, ambientMode])

  // ── Comments (keyless via Invidious mirrors, one fetch per video+sort) ────
  useEffect(() => {
    let cancelled = false
    setComments([])
    setCommentsContinuation(null)
    setCommentsCount(null)
    setCommentsError(null)
    setCommentsDisabled(false)
    setExpandedLong({})
    setCommentReplies({})
    setCommentsLoading(true)
    window.api.ftGetComments(video.videoId, { sortBy: commentsSort })
      .then((result) => {
        if (cancelled) return
        if ('error' in result) {
          setCommentsError(result.error || 'Could not load comments')
        } else if (result.disabled) {
          setCommentsDisabled(true)
        } else {
          setComments(result.comments)
          setCommentsContinuation(result.continuation)
          setCommentsCount(result.commentCount)
        }
      })
      .catch((err) => {
        if (!cancelled) setCommentsError(err?.message || 'Could not load comments')
      })
      .finally(() => {
        if (!cancelled) setCommentsLoading(false)
      })
    return () => { cancelled = true }
  }, [video.videoId, commentsSort])

  const loadMoreComments = () => {
    if (!commentsContinuation || commentsLoadingMore) return
    setCommentsLoadingMore(true)
    setCommentsError(null)
    window.api.ftGetComments(video.videoId, { sortBy: commentsSort, continuation: commentsContinuation })
      .then((result) => {
        if ('error' in result) {
          setCommentsError(result.error || 'Could not load more comments')
        } else if (!result.disabled) {
          setComments((prev) => [...prev, ...result.comments])
          setCommentsContinuation(result.continuation)
          if (typeof result.commentCount === 'number') setCommentsCount(result.commentCount)
        }
      })
      .catch((err) => setCommentsError(err?.message || 'Could not load more comments'))
      .finally(() => setCommentsLoadingMore(false))
  }

  const toggleReplies = (key: string, comment: FtComment) => {
    const entry = commentReplies[key]
    if (entry?.open) {
      setCommentReplies((prev) => ({ ...prev, [key]: { ...prev[key], open: false } }))
      return
    }
    if (entry && entry.items.length > 0) {
      setCommentReplies((prev) => ({ ...prev, [key]: { ...prev[key], open: true } }))
      return
    }
    if (!comment.replyContinuation) return
    const continuation = comment.replyContinuation
    setCommentReplies((prev) => ({ ...prev, [key]: { items: [], continuation: null, loading: true, open: true } }))
    window.api.ftGetComments(video.videoId, { sortBy: commentsSort, continuation })
      .then((result) => {
        if ('error' in result) {
          setCommentReplies((prev) => ({ ...prev, [key]: { items: [], continuation, loading: false, open: true } }))
          return
        }
        setCommentReplies((prev) => ({
          ...prev,
          [key]: { items: result.disabled ? [] : result.comments, continuation: result.disabled ? null : result.continuation, loading: false, open: true },
        }))
      })
      .catch(() => {
        setCommentReplies((prev) => ({ ...prev, [key]: { items: [], continuation, loading: false, open: true } }))
      })
  }

  const loadMoreReplies = (key: string) => {
    const entry = commentReplies[key]
    if (!entry?.continuation || entry.loading) return
    const continuation = entry.continuation
    setCommentReplies((prev) => ({ ...prev, [key]: { ...prev[key], loading: true } }))
    window.api.ftGetComments(video.videoId, { sortBy: commentsSort, continuation })
      .then((result) => {
        if ('error' in result || result.disabled) {
          setCommentReplies((prev) => ({ ...prev, [key]: { ...prev[key], loading: false } }))
          return
        }
        setCommentReplies((prev) => ({
          ...prev,
          [key]: { items: [...prev[key].items, ...result.comments], continuation: result.continuation, loading: false, open: true },
        }))
      })
      .catch(() => {
        setCommentReplies((prev) => ({ ...prev, [key]: { ...prev[key], loading: false } }))
      })
  }

  const renderComment = (comment: FtComment, key: string, nested = false) => {
    const long = comment.content.length > LONG_COMMENT_CHARS
    const showFull = !long || expandedLong[key]
    const replyEntry = commentReplies[key]
    const canReply = comment.replyCount > 0 && (comment.replyContinuation || (replyEntry && replyEntry.items.length > 0))
    return (
      <div key={key} className={`flex gap-2.5 ${nested ? '' : 'border-b border-white/5 px-1 py-3'}`}>
        <CommentAvatar comment={comment} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="truncate text-xs font-bold text-white/90">{comment.author}</span>
            {comment.publishedText && (
              <span className="shrink-0 text-[11px] font-medium text-white/35">{comment.publishedText}</span>
            )}
          </p>
          <p className={`mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-white/70 ${showFull ? '' : 'line-clamp-6'}`}>
            {comment.content}
          </p>
          {long && (
            <button
              type="button"
              onClick={() => setExpandedLong((prev) => ({ ...prev, [key]: !prev[key] }))}
              className="mt-1 text-[11px] font-bold text-white/45 hover:text-white"
            >
              {showFull ? 'Show less' : 'Read more'}
            </button>
          )}
          <div className="mt-1.5 flex items-center gap-3">
            {comment.likeCount !== null && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-white/40">
                <ThumbsUp size={11} /> {formatCompactCount(comment.likeCount)}
              </span>
            )}
            {canReply && (
              <button
                type="button"
                onClick={() => toggleReplies(key, comment)}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-300/80 hover:text-sky-200"
              >
                <ChevronDown size={12} className={`transition-transform ${replyEntry?.open ? 'rotate-180' : ''}`} />
                {replyEntry?.open ? 'Hide' : ''} {comment.replyCount > 0 ? `${comment.replyCount} ${comment.replyCount === 1 ? 'reply' : 'replies'}` : 'Replies'}
              </button>
            )}
          </div>
          {replyEntry?.open && (
            <div className="mt-2 space-y-0 border-l-2 border-white/10 pl-3">
              {replyEntry.loading && replyEntry.items.length === 0 ? (
                <span className="flex items-center gap-2 py-2 text-[11px] font-semibold text-white/40">
                  <Loader2 size={12} className="animate-spin" /> Loading replies…
                </span>
              ) : replyEntry.items.length > 0 ? (
                <>
                  {replyEntry.items.map((reply, i) => renderComment(reply, `${key}-r${i}-${reply.commentId ?? ''}`, true))}
                  {replyEntry.continuation && (
                    <button
                      type="button"
                      onClick={() => loadMoreReplies(key)}
                      disabled={replyEntry.loading}
                      className="py-1 text-[11px] font-bold text-sky-300/80 hover:text-sky-200 disabled:opacity-40"
                    >
                      {replyEntry.loading ? 'Loading…' : 'More replies'}
                    </button>
                  )}
                </>
              ) : !replyEntry.loading ? (
                <p className="py-1 text-[11px] text-white/30">Could not load replies.</p>
              ) : null}
            </div>
          )}
        </div>
      </div>
    )
  }

  // Reset per-video overlay prefs that don't persist across videos.
  // (Speed preference is preserved across videos; quality is Auto with live readout.)
  // Captions always default to OFF for every video.
  // NOTE: the parent keeps ONE stable player instance across Next /
  // auto-advance (no videoId key) so fullscreen survives. That means every
  // piece of per-video UI state must reset here — a remount no longer does
  // it for us.
  useEffect(() => {
    // If hideShorts is enabled and the current video is a Short, skip it immediately.
    if (hideShorts && video.isShort) {
      if (hasNextRef.current) {
        cbRef.current.onAutoAdvance(video.videoId)
      } else {
        cbRef.current.onClose()
      }
      return
    }

    setCaptionsOn(false)
    captionsOnRef.current = false
    captionTracksRef.current = []
    const preferredSpeed = loadSpeedPref()
    setSpeed(preferredSpeed)
    speedRef.current = preferredSpeed
    setIsHolding2x(false)
    holdActiveRef.current = false
    pointerHoldActiveRef.current = false
    window.clearTimeout(spaceHoldTimerRef.current)
    window.clearTimeout(pointerHoldTimerRef.current)
    setShowSettings(false)
    setSettingsTab('speed')
    settingsTabRef.current = 'speed'
    setScrubTime(null)
    setScrubOriginTime(null)
    scrubOriginRef.current = null
    setHoverTime(null)
    seekFeedbackRef.current = null
    setSeekFeedback(null)
    window.clearTimeout(seekFeedbackTimerRef.current)
    scrubbingRef.current = false
    setActualQuality(null)
    setAvailableQualities([])
    lastAmbientUrlRef.current = null
    // Fresh video = fresh metadata. Without this a reused instance would show
    // the previous video's duration / thumbnail / error state for a beat.
    setDuration(video.duration)
    durationRef.current = video.duration
    setRefused(false)
    setThumbOk(true)
    setErrorText(null)
    setOptimisticSubscribedIds(new Set())
    setOptimisticUnsubscribedIds(new Set())
    setOptimisticCategoryOverrides({})
    setSelectedSubscribeChannelId('')
    setConfirmUnsubChannelId(null)
    setUnsubscribingChannel(false)
    setSubscribeError(null)
    setSubscribePopoverOpen(false)
    setShowNewCatInput(false)
    setNewCatName('')
    setSubscribingCatId(null)
    // Move focus away from any background FocusTubeCard so Spacebar always controls the player
    if (!isMinimizedRef.current) {
      const active = document.activeElement as HTMLElement | null
      if (active && !shellRef.current?.contains(active) && active.tagName !== 'BODY') {
        active.blur()
      }
      shellRef.current?.focus({ preventScroll: true })
    }
    // If we were fullscreen before the swap and the browser dropped us
    // (remount, iframe quirk), climb straight back in — no flash of windowed.
    // Windowed stays windowed: we only ever re-enter, never exit here.
    if (ftFullscreenIntent && !document.fullscreenElement) {
      const shell = shellRef.current
      if (shell && typeof shell.requestFullscreen === 'function') {
        void shell.requestFullscreen().catch(() => {})
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video.videoId])

  // ── Bridge subscription (one setup per video, re-run on retry) ─────────────
  useEffect(() => {
    const id = idRef.current + 1
    idRef.current = id
    endedRef.current = false
    // A retried iframe starts clean: forget the previous attempt's state.
    stateRef.current = null
    setPlayerState(null)
    timeRef.current = startSeconds
    setCurrentTime(startSeconds)
    bridgeUpRef.current = false
    setErrorText(null)

    const volumePref = loadVolume()

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== YT_ORIGIN && event.origin !== YT_NOCOOKIE_ORIGIN) return
      let data: any
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data
      } catch {
        return
      }
      if (!data || data.id !== id) return
      // Any reply proves the bridge is live from this origin.
      bridgeUpRef.current = true
      const send = (func: string, args: unknown[] = []) => {
        try {
          iframeRef.current?.contentWindow?.postMessage(
            JSON.stringify({ event: 'command', func, args, id, channel: 'widget' }), YT_ORIGIN)
        } catch { /* retry on the next tick */ }
      }

      if (data.event === 'onReady') {
        // Restore the user's volume, learn the runtime, and try to start.
        // The start attempt usually succeeds because opening the player follows
        // the card click (a user gesture); if not, the overlay covers it.
        send('setVolume', [volumePref.volume])
        send(volumePref.muted ? 'mute' : 'unMute', [])
        setVolume(volumePref.volume)
        setMuted(volumePref.muted)
        send('getDuration', [])
        if (!isPiPActiveRef.current && stateRef.current !== STATE_PAUSED) {
          send('playVideo', [])
        }
        // Assert preferred quality if configured
        const targetPref = qualityPrefRef.current
        if (targetPref && targetPref !== 'auto') {
          send('setPlaybackQuality', [targetPref])
          send('setPlaybackQualityRange', ['auto', targetPref])
          window.api?.ftSetFrameQuality?.(targetPref).catch(() => {})
        }
        send('getPlaybackQuality', [])
        send('getAvailableQualityLevels', [])
        send('getAvailablePlaybackRates', [])
        // Assert preferred playback rate if configured
        const currentSpeed = speedRef.current
        if (currentSpeed !== 1) {
          send('setPlaybackRate', [currentSpeed])
        }
        send('getPlaybackRate', [])
        window.api?.ftGetFrameQuality?.()?.then((res) => {
          if (res?.quality) setActualQuality(res.quality)
          if (Array.isArray(res?.available) && res.available.length > 0) {
            setAvailableQualities(res.available)
          }
        }).catch(() => {})
        // Captions OFF by default. cc_load_policy=0 only means "do not force",
        // which is not the same as off — YouTube can still enable them from its
        // own preferences / auto-captions. Unloading the module plus clearing
        // the track is deterministic and independent of URL params or stored
        // cookies. The user can still switch them on with our CC button.
        send('setOption', ['captions', 'track', {}])
        send('unloadModule', ['captions'])
        // Learn which caption tracks exist so turning ON can pick a real one.
        send('getOption', ['captions', 'tracklist'])
        return
      }

      if (data.event === 'onStateChange') {
        const state = Number(data.info)
        stateRef.current = state
        setPlayerState(state)
        if (state === STATE_BUFFERING) {
          const now = Date.now()
          stallTimestampsRef.current = stallTimestampsRef.current.filter((t) => now - t < 20000)
          stallTimestampsRef.current.push(now)

          // If network cannot sustain high-speed playback at forced resolution,
          // suggest Auto Quality without interrupting YouTube's native buffering.
          if (
            speedRef.current > 1 &&
            stallTimestampsRef.current.length >= 4 &&
            qualityPrefRef.current !== 'auto' &&
            now - lastBufferWarningTimeRef.current > 30000
          ) {
            lastBufferWarningTimeRef.current = now
            flashSpeedToast(`Network bandwidth low for ${speedRef.current}x: try Auto Quality`)
          }
        }
        if (state === STATE_PLAYING) {
          seekLockRef.current = null
          endedRef.current = false
          setErrorText(null)
          stallTimestampsRef.current = []
          // Re-assert preferred playback rate on active playback start
          if (speedRef.current !== 1) {
            send('setPlaybackRate', [speedRef.current])
          }
          send('getAvailableQualityLevels', [])
          window.api?.ftGetFrameQuality?.()?.then((res) => {
            if (res?.quality) setActualQuality((prev) => (prev === res.quality ? prev : res.quality))
            if (Array.isArray(res?.available) && res.available.length > 0) {
              setAvailableQualities(res.available)
            }
          }).catch(() => {})
          // YouTube can auto-enable captions once playback actually starts
          // (account prefs / auto-captions), even after the onReady unload.
          // Re-assert OFF here unless the user explicitly turned them on.
          if (!captionsOnRef.current) {
            send('setOption', ['captions', 'track', {}])
            send('unloadModule', ['captions'])
          }
          // Tracklist is usually only available once the video has loaded.
          send('getOption', ['captions', 'tracklist'])
        }
        if (state === STATE_PAUSED) saveProgress(timeRef.current)
        if (state === STATE_ENDED && !endedRef.current) {
          endedRef.current = true
          saveProgress(timeRef.current)
          cbRef.current.onObserved(video.videoId, { ended: true })
          // Autoplay ON + a next unseen video exists: hand off to the queue
          // (the parent marks this video seen and swaps in the next one).
          // Preserve the window mode: remember fullscreen so the next video
          // opens in the same mode (fullscreen stays fullscreen).
          ftFullscreenIntent = !!document.fullscreenElement
          if (autoplayNextRef.current && hasNextRef.current) {
            cbRef.current.onAutoAdvance(video.videoId)
          } else {
            // Explicitly pause/stop the YouTube iframe so YouTube's own internal autoplay does not play a Short
            send('pauseVideo', [])
            cbRef.current.onMarkSeen(video.videoId)
            setBottomVisible(true)
          }
        }
        return
      }

      if (data.event === 'infoDelivery' && data.info && typeof data.info === 'object') {
        if (typeof data.info.currentTime === 'number' && data.info.currentTime >= 0) {
          lastReportedTimeRef.current = Date.now()
          const reported = data.info.currentTime
          // If we recently seeked, ignore stale/intermediate timestamps until YouTube catches up
          if (seekLockRef.current) {
            if (Date.now() < seekLockRef.current.until && Math.abs(reported - seekLockRef.current.target) > 2) {
              return
            }
            seekLockRef.current = null
          }
          // While scrubbing, the bar owns the displayed time; the polled value
          // still lands in the ref so a commit seeks from a fresh position.
          timeRef.current = reported
          if (!scrubbingRef.current) setCurrentTime(reported)
        }
        // The feed cannot provide duration, so the player is where we learn it.
        if (typeof data.info.duration === 'number' && data.info.duration > 0
          && durationRef.current !== data.info.duration) {
          durationRef.current = data.info.duration
          setDuration(data.info.duration)
          cbRef.current.onObserved(video.videoId, { duration: data.info.duration })
        }
        // Playback-rate / quality answers to our getter commands. While a
        // hold-for-2x is active the embed's rate is transiently 2x, so don't
        // let it overwrite the user's real speed.
        if (typeof data.info.playbackRate === 'number' && Number.isFinite(data.info.playbackRate)
          && !holdActiveRef.current && !pointerHoldActiveRef.current) {
          const reported = clampSpeed(data.info.playbackRate)
          if (reported !== speedRef.current) {
            // If YouTube reports 1.0 right after loading but user preferred a different speed,
            // re-assert our preferred speed instead of letting YouTube reset it to 1.0.
            if (reported === 1 && speedRef.current !== 1) {
              send('setPlaybackRate', [speedRef.current])
            } else {
              speedRef.current = reported
              setSpeed(reported)
              try {
                localStorage.setItem(SPEED_PREF_KEY, String(reported))
              } catch {}
            }
          }
        }
        // Extract available quality levels if reported in infoDelivery
        const levels = Array.isArray(data.info.availableQualityLevels)
          ? data.info.availableQualityLevels
          : Array.isArray(data.info.qualityLevels)
            ? data.info.qualityLevels
            : Array.isArray(data.info) && data.info.every((x: any) => typeof x === 'string')
              ? data.info
              : null
        if (levels && levels.length > 0) {
          setAvailableQualities((prev) => (prev.length === levels.length && prev.every((q, i) => q === levels[i]) ? prev : levels))
        }
        // The live rendition YouTube picked (Auto). Read-only — reported here
        // so the UI can show what is actually playing.
        if (typeof data.info.playbackQuality === 'string' && data.info.playbackQuality.length > 0) {
          setActualQuality((prev) => (prev === data.info.playbackQuality ? prev : data.info.playbackQuality))
        }
        // Answer to getOption(captions, tracklist). Shape varies by build:
        // either { tracklist: [...] } or the array itself. Stored so the
        // captions toggle can pick a real languageCode when turning on —
        // loadModule alone shows nothing without a selected track.
        {
          const raw = (data.info as any)?.tracklist ?? (Array.isArray(data.info) ? data.info : null)
          if (Array.isArray(raw)) {
            const cleaned = raw
              .filter((t: any) => t && typeof t.languageCode === 'string' && t.languageCode.length > 0)
              .map((t: any) => ({ languageCode: t.languageCode as string }))
            if (cleaned.length) captionTracksRef.current = cleaned
          }
        }
        return
      }

      if (data.event === 'onPlaybackQualityChange') {
        // Fires when the embed switches renditions (Auto adapting). Shape
        // varies by build: either the quality id string itself or an object
        // carrying it. Feeds the live readout only — never fought.
        const raw = typeof data.info === 'string'
          ? data.info
          : (data.info && typeof data.info.playbackQuality === 'string' ? data.info.playbackQuality : '')
        if (raw) {
          setActualQuality((prev) => (prev === raw ? prev : raw))
        }
        send('getAvailableQualityLevels', [])
        window.api?.ftGetFrameQuality?.()?.then((res) => {
          if (Array.isArray(res?.available) && res.available.length > 0) {
            setAvailableQualities(res.available)
          }
        }).catch(() => {})
        return
      }

      if (data.event === 'onError') {
        const code = Number(data.info)
        if (EMBED_DISABLED_ERRORS.has(code)) {
          setRefused(true)
          cbRef.current.onNotEmbeddable(video.videoId)
        } else {
          setErrorText(`YouTube reported error ${code}`)
        }
      }
    }

    window.addEventListener('message', onMessage)
    // Best-effort early handshake; the authoritative one happens on iframe
    // load (see onLoad below), because a handshake sent before the embed
    // document exists is delivered to the void.
    sendHandshake()

    return () => {
      window.removeEventListener('message', onMessage)
    }
  }, [video.videoId, iframeKey, startSeconds, saveProgress, sendHandshake])

  // ── Time polling while playing + periodic progress saves + sponsor skip ───
  const sponsorSegmentsRef = useRef<FtSponsorSegment[]>([])
  sponsorSegmentsRef.current = sponsorSegments
  const skipSponsorsRef = useRef(skipSponsors)
  skipSponsorsRef.current = skipSponsors

  useEffect(() => {
    let ticks = 0
    const interval = window.setInterval(() => {
      if (isPiPActiveRef.current || stateRef.current !== STATE_PLAYING) return
      const target = iframeRef.current?.contentWindow
      if (target) {
        try {
          target.postMessage(JSON.stringify({
            event: 'command', func: 'getCurrentTime', args: [], id: idRef.current, channel: 'widget',
          }), YT_ORIGIN)
        } catch { /* ignore */ }
      }
      ticks += 1
      if (ticks % 20 === 0) saveProgress(timeRef.current)

      // Fallback: If playing but postMessage has not reported a time update in > 600ms,
      // query the underlying YouTube frame directly and heal the widget handshake.
      if (stateRef.current === STATE_PLAYING && Date.now() - lastReportedTimeRef.current > 600) {
        sendHandshake()
        window.api?.ftGetFrameTime?.().then((res) => {
          if (res && typeof res.currentTime === 'number' && res.currentTime >= 0) {
            lastReportedTimeRef.current = Date.now()
            if (!scrubbingRef.current) {
              timeRef.current = res.currentTime
              setCurrentTime(res.currentTime)
            }
            if (typeof res.duration === 'number' && res.duration > 0 && durationRef.current !== res.duration) {
              durationRef.current = res.duration
              setDuration(res.duration)
            }
            if (typeof res.playerState === 'number' && stateRef.current !== res.playerState && !isPiPActiveRef.current) {
              stateRef.current = res.playerState
              setPlayerState(res.playerState)
            }
          }
        }).catch(() => {})
      }

      // SponsorBlock auto-skip: jump over crowd-flagged in-video segments.
      // Guarded per-segment so a manual seek-back is honoured once (the key
      // clears once the playhead leaves the segment).
      if (skipSponsorsRef.current && !scrubbingRef.current) {
        const now = timeRef.current
        const hit = sponsorSegmentsRef.current.find((s) => now >= s.start && now < s.end - 0.2)
        if (hit) {
          const key = `${hit.start}-${hit.end}`
          if (lastSkipRef.current !== key) {
            lastSkipRef.current = key
            const dest = hit.end + 0.15
            seekLockRef.current = { target: dest, until: Date.now() + 1600 }
            timeRef.current = dest
            setCurrentTime(dest)
            try {
              target?.postMessage(JSON.stringify({
                event: 'command', func: 'seekTo', args: [dest, true], id: idRef.current, channel: 'widget',
              }), YT_ORIGIN)
            } catch { /* next tick retries via bridge */ }
            window.api?.ftSeekFrame?.(dest, true).catch(() => {})
            flashSkipToast(`Skipped ${sponsorLabel(hit.category)} ${formatChapterTime(hit.start)} → ${formatChapterTime(hit.end)}`)
          }
        } else {
          lastSkipRef.current = null
        }
      }
    }, 250)
    return () => window.clearInterval(interval)
  }, [saveProgress, flashSkipToast])

  // ── Chrome auto-hide (overlay only — never touches layout) ────────────────
  // YouTube-style: while playing, the bars hide ~2.5s after the last mouse
  // movement or tap — even with the cursor resting on the video — and the
  // cursor itself disappears too. Any movement/tap brings them back. The tap
  // layer above the iframe guarantees moves are observed (iframe mousemove
  // events never bubble to the parent). The windowed top bar is exempt and
  // stays pinned; in fullscreen it fades with the bottom bar.
  const pokeBottom = useCallback(() => {
    setBottomVisible(true)
    window.clearTimeout(hideTimerRef.current)
    hideTimerRef.current = window.setTimeout(() => {
      if (stateRef.current === STATE_PLAYING) {
        setBottomVisible(false)
      }
    }, 2500)
  }, [])

  const handlePointerEnter = useCallback(() => {
    pokeBottom()
  }, [pokeBottom])

  const handlePointerLeave = useCallback(() => {
    // Leaving the stage (e.g. onto the sidebar): hide promptly if playing.
    window.clearTimeout(hideTimerRef.current)
    if (stateRef.current === STATE_PLAYING) {
      setBottomVisible(false)
    } else {
      pokeBottom()
    }
  }, [pokeBottom])

  useEffect(() => () => window.clearTimeout(hideTimerRef.current), [])

  // Declared before the effects/callbacks that depend on them (TDZ order).
  // VIDEO-ONLY fullscreen: the Electron window fullscreen (app-level, F11-style)
  // is a completely separate layer. This button must never read or write it -
  // the app often launches window-fullscreen, and stacking the video element
  // fullscreen on top is legal. Touching the window mode here is what caused
  // "first click exits the app, second click enters video, exit restores app".
  // Unified FLIP (First, Last, Invert, Play) transition system for Theater, Mini, and Fullscreen modes.
  // Captures instantaneous visual geometry in viewport coordinates and morphs the video shell
  // with GPU-accelerated transforms, providing continuous, fast, and completely symmetrical transitions.
  const transitionToFullscreen = useCallback((targetFullscreen: boolean) => {
    if (isFullscreenRef.current === targetFullscreen) return

    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    }
    setShowSettings(false)

    if (shellRef.current) {
      prevRectRef.current = shellRef.current.getBoundingClientRect()
      prevMinimizedRef.current = isMinimizedRef.current
      prevFullscreenRef.current = isFullscreenRef.current
      if (activeAnimRef.current) {
        try {
          activeAnimRef.current.cancel()
        } catch {}
        activeAnimRef.current = null
      }
      shellRef.current.style.position = ''
      shellRef.current.style.left = ''
      shellRef.current.style.top = ''
      shellRef.current.style.width = ''
      shellRef.current.style.height = ''
      shellRef.current.style.zIndex = ''
    }

    setIsTransitioning(true)
    setIsFullscreen(targetFullscreen)
  }, [])

  const transitionToMinimized = useCallback((targetMinimized: boolean) => {
    if (isMinimizedRef.current === targetMinimized) return

    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    }
    setShowSettings(false)

    if (shellRef.current) {
      prevRectRef.current = shellRef.current.getBoundingClientRect()
      prevMinimizedRef.current = isMinimizedRef.current
      prevFullscreenRef.current = isFullscreenRef.current
      if (activeAnimRef.current) {
        try {
          activeAnimRef.current.cancel()
        } catch {}
        activeAnimRef.current = null
      }
      shellRef.current.style.position = ''
      shellRef.current.style.left = ''
      shellRef.current.style.top = ''
      shellRef.current.style.width = ''
      shellRef.current.style.height = ''
      shellRef.current.style.zIndex = ''
    }

    setIsTransitioning(true)
    setIsMinimized(targetMinimized)
  }, [])

  const toggleFullscreen = useCallback(() => {
    pokeBottom()
    if (isMinimizedRef.current) {
      transitionToMinimized(false)
      return
    }
    transitionToFullscreen(!isFullscreenRef.current)
  }, [pokeBottom, transitionToFullscreen, transitionToMinimized])

  const exitVideoFullscreen = useCallback(() => {
    if (isFullscreenRef.current) {
      transitionToFullscreen(false)
      return true
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
      return true
    }
    return false
  }, [transitionToFullscreen])

  const handleClose = useCallback(() => {
    saveProgress(timeRef.current)
    ftFullscreenIntent = false
    exitVideoFullscreen()
    cbRef.current.onClose()
  }, [saveProgress, exitVideoFullscreen])

  useEffect(() => {
    const onFsChange = () => {
      if (document.fullscreenElement && !isFullscreenRef.current) {
        transitionToFullscreen(true)
      } else if (!document.fullscreenElement && isFullscreenRef.current) {
        transitionToFullscreen(false)
      }
    }
    document.addEventListener('fullscreenchange', onFsChange)
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange)
    }
  }, [transitionToFullscreen])

  useEffect(() => () => {
    window.clearTimeout(singleTapTimerRef.current)
    window.clearTimeout(spaceHoldTimerRef.current)
    window.clearTimeout(pointerHoldTimerRef.current)
  }, [])

  useLayoutEffect(() => {
    const prevRect = prevRectRef.current
    prevRectRef.current = null

    const shell = shellRef.current
    if (!prevRect || !shell) {
      setIsTransitioning(false)
      return
    }

    const stageWrapper = stageWrapperRef.current
    const isReturningToTheater = !isMinimized && !isFullscreen && (prevMinimizedRef.current || prevFullscreenRef.current)

    let currentRect: DOMRect
    if (isReturningToTheater && stageWrapper) {
      currentRect = stageWrapper.getBoundingClientRect()
      shell.style.position = 'fixed'
      shell.style.left = `${currentRect.left}px`
      shell.style.top = `${currentRect.top}px`
      shell.style.width = `${currentRect.width}px`
      shell.style.height = `${currentRect.height}px`
      shell.style.zIndex = '90'
    } else {
      currentRect = shell.getBoundingClientRect()
    }

    const cleanupReturningStyles = () => {
      if (isReturningToTheater && shell) {
        shell.style.position = ''
        shell.style.left = ''
        shell.style.top = ''
        shell.style.width = ''
        shell.style.height = ''
        shell.style.zIndex = ''
      }
    }

    if (prevRect.width === 0 || prevRect.height === 0 || currentRect.width === 0 || currentRect.height === 0) {
      cleanupReturningStyles()
      prevMinimizedRef.current = false
      prevFullscreenRef.current = false
      setIsTransitioning(false)
      return
    }

    const deltaX = prevRect.left - currentRect.left
    const deltaY = prevRect.top - currentRect.top
    const scaleX = prevRect.width / currentRect.width
    const scaleY = prevRect.height / currentRect.height

    if (Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1 && Math.abs(scaleX - 1) < 0.01 && Math.abs(scaleY - 1) < 0.01) {
      cleanupReturningStyles()
      prevMinimizedRef.current = false
      prevFullscreenRef.current = false
      setIsTransitioning(false)
      return
    }

    const duration = 280
    const easing = 'cubic-bezier(0.16, 1, 0.3, 1)'

    const prevRadius = prevFullscreenRef.current ? '0px' : prevMinimizedRef.current ? '12px' : '16px'
    const nextRadius = isFullscreen ? '0px' : isMinimized ? '12px' : '16px'

    try {
      const anim = shell.animate(
        [
          {
            transformOrigin: 'top left',
            transform: `translate3d(${deltaX}px, ${deltaY}px, 0) scale(${scaleX}, ${scaleY})`,
            borderRadius: prevRadius,
          },
          {
            transformOrigin: 'top left',
            transform: 'translate3d(0, 0, 0) scale(1, 1)',
            borderRadius: nextRadius,
          },
        ],
        {
          duration,
          easing,
          fill: 'none',
        },
      )

      activeAnimRef.current = anim

      const finishHandler = () => {
        if (activeAnimRef.current === anim) {
          activeAnimRef.current = null
          cleanupReturningStyles()
          prevMinimizedRef.current = false
          prevFullscreenRef.current = false
          setIsTransitioning(false)
        }
      }

      anim.onfinish = finishHandler
      anim.oncancel = finishHandler
    } catch {
      cleanupReturningStyles()
      prevMinimizedRef.current = false
      prevFullscreenRef.current = false
      setIsTransitioning(false)
    }

    return () => {
      if (activeAnimRef.current) {
        try {
          activeAnimRef.current.cancel()
        } catch {}
        activeAnimRef.current = null
      }
    }
  }, [isMinimized, isFullscreen])

  
  const autoPiPByTabRef = useRef(false)
  const pipCurrentVideoIdRef = useRef(video.videoId)
  const onSyncVideoFromPipRef = useRef(onSyncVideoFromPip)
  onSyncVideoFromPipRef.current = onSyncVideoFromPip

  const handleTogglePiP = useCallback(async () => {
    if (isPiPActiveRef.current) {
      try {
        await window.api?.ftRestorePip?.()
      } catch {}
      return
    }

    try {
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {})
      }
      const currentT = timeRef.current || currentTime || startSeconds
      withBridge(() => {
        // Stop background stream so active DASH chunk downloads and decoding halt completely,
        // leaving 100% of bandwidth and decoder resources for the PiP window.
        cmd('stopVideo', [])
        cmd('mute', [])
        cmd('setVolume', [0])
      })
      setPlayerState(STATE_PAUSED)
      stateRef.current = STATE_PAUSED
      setIsPiPActive(true)
      isPiPActiveRef.current = true
      pipClosedByUserRef.current = false
      let pipQuality = DEFAULT_PIP_QUALITY
      try {
        pipQuality = localStorage.getItem(PIP_QUALITY_PREF_KEY) || DEFAULT_PIP_QUALITY
      } catch {}
      const payload = {
        video,
        currentTime: currentT,
        isPlaying: true,
        playbackRate: speedRef.current,
        volume: volumeRef.current,
        muted: mutedRef.current,
        queue: queueItems,
        hasNext,
        nextTitle,
        pipQuality,
      }

      await window.api?.ftOpenPip?.(payload)
    } catch (err) {
      console.error('[FocusTube] Failed to open PiP:', err)
      setIsPiPActive(false)
      isPiPActiveRef.current = false
    }
  }, [video, startSeconds, queueItems, hasNext, nextTitle, cmd, withBridge])

  const handleRestoreFromPiP = useCallback(() => {
    window.api?.ftRestorePip?.().catch(() => {})
  }, [])

  const handleClosePiPAndPlayer = useCallback(() => {
    pipClosedByUserRef.current = true
    window.api?.ftClosePip?.().catch(() => {})
    setIsPiPActive(false)
    isPiPActiveRef.current = false
    handleClose()
  }, [handleClose])

  useEffect(() => {
    const unsubSync = window.api?.onFtPipSync?.((state: { videoId?: string; currentTime?: number; isPlaying?: boolean }) => {
      if (state?.videoId) {
        pipCurrentVideoIdRef.current = state.videoId
      }
      if (state && state.videoId === video.videoId) {
        if (typeof state.currentTime === 'number') {
          setCurrentTime(state.currentTime)
          timeRef.current = state.currentTime
        }
        // Do NOT set stateRef.current = STATE_PLAYING here; main player stays paused and silent while PiP plays.
      }
    })

    const unsubClosed = window.api?.onFtPipClosed?.((state: { videoId?: string; currentTime?: number; isPlaying?: boolean; restoreRequested?: boolean }) => {
      setIsPiPActive(false)
      isPiPActiveRef.current = false
      autoPiPByTabRef.current = false

      const restoreTime = (state && typeof state.currentTime === 'number' && state.currentTime > 0)
        ? state.currentTime
        : (timeRef.current || currentTime)
      const restoredVideoId = state?.videoId || pipCurrentVideoIdRef.current

      if (restoreTime > 0) {
        setCurrentTime(restoreTime)
        timeRef.current = restoreTime
      }
      seekLockRef.current = null
      lastReportedTimeRef.current = Date.now()

      if (isMinimizedRef.current) {
        transitionToMinimized(false)
      }

      if (restoredVideoId && restoredVideoId !== video.videoId && onSyncVideoFromPipRef.current) {
        if (!state?.restoreRequested) {
          pipClosedByUserRef.current = true
        } else {
          pipClosedByUserRef.current = false
          setInternalTab('focustube')
          window.dispatchEvent(new CustomEvent('focustube-request-tab', { detail: { tab: 'focustube' } }))
          pokeBottom()
        }
        onSyncVideoFromPipRef.current(restoredVideoId, restoreTime)
        return
      }

      // If user closed the PiP window (without clicking restore):
      // Keep main player paused, do NOT resume playing, and do NOT auto-reopen PiP.
      if (!state?.restoreRequested) {
        pipClosedByUserRef.current = true
        setPlayerState(STATE_PAUSED)
        stateRef.current = STATE_PAUSED
        withBridge(() => {
          cmd('pauseVideo', [])
          if (restoreTime > 0) {
            cmd('cueVideoById', [{
              videoId: video.videoId,
              startSeconds: Math.max(0, Math.floor(restoreTime))
            }])
          }
        })
        return
      }

      // Explicit restore requested by user:
      pipClosedByUserRef.current = false
      setInternalTab('focustube')
      window.dispatchEvent(new CustomEvent('focustube-request-tab', { detail: { tab: 'focustube' } }))

      pokeBottom()

      // Lock seek reports for 2.5s so stale postMessage info doesn't snap the seekbar
      seekLockRef.current = { target: restoreTime, until: Date.now() + 2500 }
      lastReportedTimeRef.current = Date.now()

      // Use loadVideoById to start a clean adaptive DASH stream directly at restoreTime,
      // exactly like clicking the video from the feed!
      withBridge(() => {
        if (state?.isPlaying !== false) {
          cmd('loadVideoById', [{
            videoId: video.videoId,
            startSeconds: Math.max(0, Math.floor(restoreTime))
          }])
          setPlayerState(STATE_PLAYING)
          stateRef.current = STATE_PLAYING
        } else {
          cmd('cueVideoById', [{
            videoId: video.videoId,
            startSeconds: Math.max(0, Math.floor(restoreTime))
          }])
          setPlayerState(STATE_PAUSED)
          stateRef.current = STATE_PAUSED
        }
      })

      // Re-apply audio volume, mute, speed, and preferred resolution once fresh stream initializes
      window.setTimeout(() => {
        withBridge(() => {
          const vol = volumeRef.current
          cmd('setVolume', [vol])
          if (!mutedRef.current && vol > 0) {
            cmd('unMute', [])
          } else if (mutedRef.current) {
            cmd('mute', [])
          }
          if (speedRef.current !== 1) {
            cmd('setPlaybackRate', [speedRef.current])
          }
          const qp = qualityPrefRef.current
          if (qp && qp !== 'auto') {
            cmd('setPlaybackQuality', [qp])
            cmd('setPlaybackQualityRange', ['auto', qp])
          }
        })
        sendHandshake()
      }, 300)
    })

    return () => {
      unsubSync?.()
      unsubClosed?.()
    }
  }, [video.videoId, cmd, sendHandshake, pokeBottom, transitionToMinimized])

  const toggleMinimize = useCallback(() => {
    handleTogglePiP()
    pokeBottom()
  }, [handleTogglePiP, pokeBottom])

  // Auto-switch to floating PiP when navigating away from FocusTube tab, and auto-restore when returning
  useEffect(() => {
    const targetTab = propsActiveTab || internalTab
    if (targetTab && targetTab !== 'focustube') {
      if (
        !isPiPActiveRef.current &&
        !pipClosedByUserRef.current &&
        stateRef.current === STATE_PLAYING &&
        !endedRef.current
      ) {
        autoPiPByTabRef.current = true
        handleTogglePiP()
      }
    } else if (targetTab === 'focustube') {
      pipClosedByUserRef.current = false
      if (autoPiPByTabRef.current && isPiPActiveRef.current) {
        autoPiPByTabRef.current = false
        handleRestoreFromPiP()
      }
    }
  }, [propsActiveTab, internalTab, handleTogglePiP, handleRestoreFromPiP])

  useEffect(() => {
    const handleTabChange = (e: any) => {
      const activeTab = e.detail?.activeTab
      if (activeTab) {
        setInternalTab(activeTab)
      }
    }

    window.addEventListener('focustube-tab-changed', handleTabChange)
    return () => window.removeEventListener('focustube-tab-changed', handleTabChange)
  }, [])

  const handleExpandFromMini = useCallback(() => {
    window.dispatchEvent(new CustomEvent('focustube-request-tab', { detail: { tab: 'focustube' } }))
    autoPiPByTabRef.current = false
    transitionToMinimized(false)
    pokeBottom()
  }, [transitionToMinimized, pokeBottom])

  // Dismiss subtle subscribe popover on outside click or Escape
  useEffect(() => {
    if (!subscribePopoverOpen) return
    const handleClickOutside = (e: MouseEvent) => {
      if (
        subscribePopoverRef.current &&
        !subscribePopoverRef.current.contains(e.target as Node) &&
        subscribeBtnRef.current &&
        !subscribeBtnRef.current.contains(e.target as Node)
      ) {
        setSubscribePopoverOpen(false)
        setShowNewCatInput(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSubscribePopoverOpen(false)
        setShowNewCatInput(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [subscribePopoverOpen])

  const resolvedChannels = useMemo<FtVideoChannel[]>(() => {
    const collab = fetchedDetails?.collaborators
    if (Array.isArray(collab) && collab.length > 0) {
      return collab
    }
    const resolvedId = (video.channelId || fetchedDetails?.channelId || '').trim()
    const resolvedTitle = (fetchedDetails?.channelTitle || video.channelTitle || '').trim() || 'YouTube Creator'
    const resolvedHandle = video.channelHandle ?? fetchedDetails?.channelHandle ?? null
    const resolvedAvatar = video.channelAvatarUrl ?? fetchedDetails?.channelAvatarUrl ?? null
    return [{
      channelId: resolvedId,
      title: resolvedTitle,
      handle: resolvedHandle,
      avatarUrl: resolvedAvatar,
    }]
  }, [fetchedDetails, video.channelId, video.channelTitle, video.channelHandle, video.channelAvatarUrl])

  const isSingleChannelSub = useCallback((channelId?: string | null) => {
    if (!channelId) return false
    if (optimisticUnsubscribedIds.has(channelId)) return false
    if (optimisticSubscribedIds.has(channelId)) return true
    return Boolean(subscribedChannelIds?.has(channelId) || subscribedChannels?.some((c) => c.channelId === channelId))
  }, [subscribedChannelIds, subscribedChannels, optimisticSubscribedIds, optimisticUnsubscribedIds])

  const getChannelCategoryIds = useCallback((channelId?: string | null): number[] => {
    if (!channelId || !isSingleChannelSub(channelId)) return []
    if (channelId in optimisticCategoryOverrides) {
      return optimisticCategoryOverrides[channelId]
    }
    const found = subscribedChannels?.find((c) => c.channelId === channelId)
    return Array.isArray(found?.categoryIds) ? found.categoryIds : []
  }, [isSingleChannelSub, optimisticCategoryOverrides, subscribedChannels])

  const activeSubscribeChannel = useMemo<FtVideoChannel>(() => {
    if (selectedSubscribeChannelId) {
      const picked = resolvedChannels.find((c) => c.channelId === selectedSubscribeChannelId)
      if (picked) return picked
    }
    const firstUnsubscribed = resolvedChannels.find((c) => c.channelId && !isSingleChannelSub(c.channelId))
    return firstUnsubscribed || resolvedChannels[0]
  }, [resolvedChannels, selectedSubscribeChannelId, isSingleChannelSub])

  const resolvedWithId = useMemo(
    () => resolvedChannels.filter((c) => Boolean(c.channelId)),
    [resolvedChannels],
  )

  const subscribedCollabCount = useMemo(
    () => resolvedWithId.filter((c) => isSingleChannelSub(c.channelId)).length,
    [resolvedWithId, isSingleChannelSub],
  )

  const anyResolvedSubscribed = useMemo(() => {
    if (resolvedWithId.length === 0) {
      if (video.channelId && optimisticUnsubscribedIds.has(video.channelId)) return false
      return isChannelSubscribed || optimisticSubscribedIds.size > 0
    }
    return subscribedCollabCount > 0
  }, [resolvedWithId, subscribedCollabCount, isChannelSubscribed, optimisticSubscribedIds, optimisticUnsubscribedIds, video.channelId])

  const primaryChannel = resolvedChannels[0]

  const displayChannelHandle = useMemo(() => {
    const raw = (video.channelHandle || primaryChannel?.handle || fetchedDetails?.channelHandle || '').trim()
    const clean = raw.replace(/^@/, '')
    if (!clean || /^UC[\w-]{21,24}$/i.test(clean)) return null
    return `@${clean}`
  }, [video.channelHandle, primaryChannel?.handle, fetchedDetails?.channelHandle])

  const handleSelectSubscribeCategory = useCallback(async (catId: number) => {
    setSubscribingCatId(catId)
    setSubscribeError(null)
    setConfirmUnsubChannelId(null)
    const target = activeSubscribeChannel
    const targetId = target?.channelId || ''
    const alreadySub = isSingleChannelSub(targetId)

    try {
      if (alreadySub && targetId && onUpdateChannelCategories) {
        const currentIds = getChannelCategoryIds(targetId)
        const nextIds = currentIds.includes(catId)
          ? currentIds.filter((id) => id !== catId)
          : [...currentIds, catId]
        setOptimisticCategoryOverrides((prev) => ({ ...prev, [targetId]: nextIds }))
        await onUpdateChannelCategories(targetId, nextIds)
        return
      }

      if (onSubscribeChannel) {
        await onSubscribeChannel(
          {
            channelId: targetId,
            title: target?.title || video.channelTitle,
            handle: target?.handle ?? null,
            avatarUrl: target?.avatarUrl ?? null,
            videoId: video.videoId,
          },
          catId,
        )
      }
      if (targetId) {
        setOptimisticUnsubscribedIds((prev) => {
          if (!prev.has(targetId)) return prev
          const next = new Set(prev)
          next.delete(targetId)
          return next
        })
        setOptimisticSubscribedIds((prev) => {
          const next = new Set(prev)
          next.add(targetId)
          return next
        })
        setOptimisticCategoryOverrides((prev) => ({ ...prev, [targetId]: [catId] }))
        setSelectedSubscribeChannelId(targetId)
      }
      if (resolvedChannels.length <= 1) {
        setSubscribePopoverOpen(false)
        setShowNewCatInput(false)
      }
    } catch (err: any) {
      if (alreadySub && targetId) {
        setOptimisticCategoryOverrides((prev) => {
          const next = { ...prev }
          delete next[targetId]
          return next
        })
      }
      setSubscribeError(err?.message || 'Could not update subscription')
    } finally {
      setSubscribingCatId(null)
    }
  }, [onSubscribeChannel, onUpdateChannelCategories, activeSubscribeChannel, isSingleChannelSub, getChannelCategoryIds, video.channelTitle, video.videoId, resolvedChannels.length])

  const handleUnsubscribeActiveChannel = useCallback(async () => {
    const targetId = activeSubscribeChannel?.channelId || ''
    if (!targetId || !onUnsubscribeChannel) return
    if (confirmUnsubChannelId !== targetId) {
      setConfirmUnsubChannelId(targetId)
      setSubscribeError(null)
      return
    }
    setUnsubscribingChannel(true)
    setSubscribeError(null)
    try {
      await onUnsubscribeChannel(targetId)
      setOptimisticSubscribedIds((prev) => {
        if (!prev.has(targetId)) return prev
        const next = new Set(prev)
        next.delete(targetId)
        return next
      })
      setOptimisticUnsubscribedIds((prev) => {
        const next = new Set(prev)
        next.add(targetId)
        return next
      })
      setOptimisticCategoryOverrides((prev) => {
        const next = { ...prev }
        delete next[targetId]
        return next
      })
      setConfirmUnsubChannelId(null)
      if (resolvedChannels.length <= 1) {
        setSubscribePopoverOpen(false)
        setShowNewCatInput(false)
      }
    } catch (err: any) {
      setSubscribeError(err?.message || 'Could not unsubscribe from this channel')
    } finally {
      setUnsubscribingChannel(false)
    }
  }, [activeSubscribeChannel, onUnsubscribeChannel, confirmUnsubChannelId, resolvedChannels.length])

  const handleCreateAndSubscribeCategory = useCallback(async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = newCatName.trim()
    if (!trimmed) return
    setCreatingCat(true)
    try {
      const newCat = await window.api.ftCreateCategory(trimmed)
      if (newCat) {
        await handleSelectSubscribeCategory(newCat.id)
      }
    } catch {
      // ignore
    } finally {
      setCreatingCat(false)
      setShowNewCatInput(false)
      setNewCatName('')
    }
  }, [newCatName, handleSelectSubscribeCategory])

  // ── Commands ───────────────────────────────────────────────────────────────
  const handleSeek = useCallback((seconds: number) => {
    pokeBottom()
    const prevTime = timeRef.current
    const maxDur = durationRef.current
    const clamped = maxDur !== null && maxDur > 0
      ? Math.min(maxDur, Math.max(0, seconds))
      : Math.max(0, seconds)
    seekLockRef.current = { target: clamped, until: Date.now() + 2000 }
    timeRef.current = clamped
    setCurrentTime(clamped)
    // If the user explicitly jumped into a sponsor segment, remember its key so
    // the 250ms watcher lets them rewatch it instead of immediately re-skipping.
    const soughtSeg = sponsorSegmentsRef.current.find((s) => clamped >= s.start && clamped < s.end - 0.2)
    lastSkipRef.current = soughtSeg ? `${soughtSeg.start}-${soughtSeg.end}` : null

    // Scrubbar clicks jump to an arbitrary timestamp — the existing MSE buffer
    // is almost certainly not covering that position, so seekTo() has to flush
    // and re-fetch, which is slow.  Instead we use loadVideoById with
    // startSeconds, which is exactly what happens when a card is clicked:
    // YouTube opens a fresh adaptive stream from that position immediately.
    // For small keyboard seeks (J/L ±5-10s) the content is likely already buffered,
    // so seekTo() is fast enough and avoids the brief reload.
    const isBarSeek = barSeekRef.current
    barSeekRef.current = false

    const isLargeSeek = isBarSeek || Math.abs(clamped - prevTime) > 15
    if (isLargeSeek) {
      // loadVideoById mirrors the "card click" path: instant segment fetch
      withBridge(() => {
        cmd('loadVideoById', [{ videoId: videoIdRef.current, startSeconds: Math.floor(clamped) }])
      })
      // Re-assert user prefs after reload (loadVideoById doesn't fire onReady)
      window.setTimeout(() => {
        withBridge(() => {
          cmd('setVolume', [volumeRef.current])
          if (mutedRef.current) { cmd('mute', []) } else { cmd('unMute', []) }
          if (speedRef.current !== 1) cmd('setPlaybackRate', [speedRef.current])
          const qp = qualityPrefRef.current
          if (qp && qp !== 'auto') {
            cmd('setPlaybackQuality', [qp])
            cmd('setPlaybackQualityRange', ['auto', qp])
          }
          if (!captionsOnRef.current) {
            cmd('setOption', ['captions', 'track', {}])
            cmd('unloadModule', ['captions'])
          }
        })
      }, 300)
    } else {
      // Small relative seek — target is likely in buffer, seekTo is fine
      const wasPlaying = stateRef.current === STATE_PLAYING || stateRef.current === STATE_BUFFERING
      withBridge(() => {
        cmd('seekTo', [clamped, true])
        if (wasPlaying) cmd('playVideo', [])
      })
    }
  }, [cmd, withBridge, pokeBottom])

  // Relative keyboard/gesture skip: shows YouTube-style highlighted delta span
  // and signed seconds pill directly on the seekbar, accumulating rapid taps
  // in the same direction.
  const handleRelativeSeek = useCallback((deltaSeconds: number) => {
    const fromTime = timeRef.current
    const maxDur = durationRef.current
    const toTime = maxDur !== null && maxDur > 0
      ? Math.min(maxDur, Math.max(0, fromTime + deltaSeconds))
      : Math.max(0, fromTime + deltaSeconds)
    handleSeek(toTime)
    const nextFeedback = computeSeekFeedbackNext(
      seekFeedbackRef.current,
      fromTime,
      toTime,
      deltaSeconds >= 0 ? 'forward' : 'backward',
      Date.now(),
    )
    seekFeedbackRef.current = nextFeedback
    setSeekFeedback(nextFeedback)
    window.clearTimeout(seekFeedbackTimerRef.current)
    if (nextFeedback) {
      seekFeedbackTimerRef.current = window.setTimeout(() => {
        seekFeedbackRef.current = null
        setSeekFeedback(null)
      }, 1350)
    }
  }, [handleSeek])

  // Convenience: explicit large-seek (chapter/segment sidebar clicks) — always
  // uses the loadVideoById fast-path regardless of position delta.
  const handleBarSeek = useCallback((seconds: number) => {
    window.clearTimeout(seekFeedbackTimerRef.current)
    seekFeedbackRef.current = null
    setSeekFeedback(null)
    barSeekRef.current = true
    handleSeek(seconds)
  }, [handleSeek])

  const togglePlay = useCallback(() => {
    pokeBottom()
    pipClosedByUserRef.current = false
    if (stateRef.current === STATE_ENDED) {
      handleBarSeek(0)
      return
    }
    // YouTube state can briefly be unknown while its iframe bridge is
    // reconnecting. The last observed playback state remains more reliable
    // than treating that gap as paused (which would send playVideo).
    const isPlaying =
      stateRef.current === STATE_PLAYING ||
      (stateRef.current === STATE_BUFFERING && playerState !== STATE_PAUSED) ||
      (stateRef.current === null && playerState === STATE_PLAYING)
    const command = isPlaying ? 'pauseVideo' : 'playVideo'
    withBridge(() => cmd(command, []))
  }, [cmd, withBridge, pokeBottom, handleBarSeek, playerState])

  const handleVolume = useCallback((next: number) => {
    const clamped = Math.min(100, Math.max(0, Math.round(next)))
    setVolume(clamped)
    if (clamped > 0) setMuted(false)
    try { localStorage.setItem(VOLUME_KEY, String(clamped)) } catch { /* ignore */ }
    withBridge(() => {
      cmd('setVolume', [clamped])
      if (clamped > 0) cmd('unMute', [])
    })
  }, [cmd, withBridge])

  const toggleMute = useCallback(() => {
    pokeBottom()
    setMuted((was) => {
      const next = !was
      try { localStorage.setItem(MUTED_KEY, next ? '1' : '0') } catch { /* ignore */ }
      withBridge(() => cmd(next ? 'mute' : 'unMute', []))
      return next
    })
  }, [cmd, withBridge, pokeBottom])

  const toggleCaptions = useCallback(() => {
    pokeBottom()
    // Compute outside the state updater (updaters must stay pure — StrictMode
    // can double-invoke them, which would fire the bridge twice).
    const next = !captionsOnRef.current
    captionsOnRef.current = next
    setCaptionsOn(next)
    withBridge(() => {
      if (next) {
        // Loading the module alone shows nothing — a track must be selected.
        // Prefer English when available, else the video's first track.
        const tracks = captionTracksRef.current
        const pick = tracks.some((t) => t.languageCode.toLowerCase().startsWith('en'))
          ? 'en'
          : (tracks[0]?.languageCode || 'en')
        cmd('loadModule', ['captions'])
        cmd('setOption', ['captions', 'track', { languageCode: pick }])
        // Refresh the list in case it wasn't ready yet.
        cmd('getOption', ['captions', 'tracklist'])
      } else {
        cmd('setOption', ['captions', 'track', {}])
        cmd('unloadModule', ['captions'])
      }
    })
  }, [cmd, withBridge, pokeBottom])

  const handleSpeed = useCallback((rate: number, opts?: { close?: boolean }) => {
    const clamped = clampSpeed(rate)
    speedRef.current = clamped
    // If the user re-picks a speed mid-hold, release should keep the new
    // choice instead of snapping back to the pre-hold rate.
    if (holdActiveRef.current) holdPrevSpeedRef.current = clamped
    setSpeed(clamped)
    try {
      localStorage.setItem(SPEED_PREF_KEY, String(clamped))
    } catch {}
    if (opts?.close !== false) setShowSettings(false)
    pokeBottom()
    withBridge(() => cmd('setPlaybackRate', [clamped]))
  }, [cmd, withBridge, pokeBottom])

  // Fine stepping: + / - buttons (and keyboard) move in 0.10 increments.
  // The panel stays open so the user can tap repeatedly.
  const nudgeSpeed = useCallback((delta: number) => {
    const next = clampSpeed(Math.round((speedRef.current + delta) * 10) / 10)
    handleSpeed(next, { close: false })
    flashSpeedToast(`${next.toFixed(2).replace(/0$/, '')}x`)
  }, [handleSpeed, flashSpeedToast])

  const openSettingsTab = useCallback((tab: 'speed' | 'quality') => {
    pokeBottom()
    if (tab === 'quality') requestPlaybackInfo()
    const prev = settingsTabRef.current
    settingsTabRef.current = tab
    setSettingsTab(tab)
    // Tapping the active tab's button closes the panel (toggle behaviour);
    // tapping the other tab while open switches to it and stays open.
    setShowSettings((was) => (was && prev === tab ? false : true))
  }, [pokeBottom, requestPlaybackInfo])

  // -- Hold for 2x (YouTube-style) -----------------------------------------
  // Tap = play/pause. Holding Space (or pressing-and-holding the video) past
  // the threshold switches to 2x until release, then restores the previous
  // rate. Key repeat events are ignored - the timer decides, not repeats.
  const enterHold2x = useCallback(() => {
    if (holdActiveRef.current || stateRef.current !== STATE_PLAYING) return
    holdActiveRef.current = true
    holdPrevSpeedRef.current = speedRef.current
    setIsHolding2x(true)
    pokeBottom()
    withBridge(() => cmd('setPlaybackRate', [HOLD_2X_RATE]))
  }, [cmd, withBridge, pokeBottom])

  const exitHold2x = useCallback(() => {
    if (!holdActiveRef.current) return
    holdActiveRef.current = false
    window.clearTimeout(spaceHoldTimerRef.current)
    const prev = clampSpeed(holdPrevSpeedRef.current)
    speedRef.current = prev
    setSpeed(prev)
    setIsHolding2x(false)
    withBridge(() => cmd('setPlaybackRate', [prev]))
  }, [cmd, withBridge])

  // ── Scrub bar (click + drag; commit on release) ────────────────────────────
  const timeFromClientX = useCallback((clientX: number): number | null => {
    const el = barRef.current
    if (!el || duration === null || duration <= 0) return null
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return null
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    return ratio * duration
  }, [duration])

  const handleBarPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (duration === null || duration <= 0) return
    event.preventDefault()
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* ignore */ }
    scrubbingRef.current = true
    barSeekRef.current = true
    window.clearTimeout(seekFeedbackTimerRef.current)
    seekFeedbackRef.current = null
    setSeekFeedback(null)
    scrubOriginRef.current = timeRef.current
    setScrubOriginTime(timeRef.current)
    pokeBottom()
    const t = timeFromClientX(event.clientX)
    if (t !== null) {
      setScrubTime(t)
      setHoverTime(t)
    }
  }, [duration, pokeBottom, timeFromClientX])

  const handleBarPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const t = timeFromClientX(event.clientX)
    if (t !== null) setHoverTime(t)
    if (!scrubbingRef.current) return
    if (t !== null) setScrubTime(t)
  }, [timeFromClientX])

  const handleBarPointerLeave = useCallback(() => {
    if (!scrubbingRef.current) setHoverTime(null)
  }, [])

  const handleBarPointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return
    scrubbingRef.current = false
    barSeekRef.current = true
    try { event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* ignore */ }
    const t = timeFromClientX(event.clientX)
    scrubOriginRef.current = null
    setScrubOriginTime(null)
    setScrubTime(null)
    if (t !== null) handleSeek(t)
    else { barSeekRef.current = false; pokeBottom() }
  }, [handleSeek, pokeBottom, timeFromClientX])

  // ── Tap gestures on the video ────────────────────────────────────────────
  // The cross-origin iframe swallows all pointer events, so double-tap /
  // double-click can only be observed on our own transparent layer above it.
  // Single tap = play/pause via the bridge (self-healing on first use);
  // double tap / double click = fullscreen. The 280ms hold-back on single
  // taps is the standard cost of telling single apart from double.
  // Press-and-hold (>450ms while playing) = 2x until release, YouTube-style.
  const handleGesturePointerDown = useCallback(() => {
    window.clearTimeout(pointerHoldTimerRef.current)
    pointerHoldActiveRef.current = false
    pointerHoldTimerRef.current = window.setTimeout(() => {
      if (stateRef.current !== STATE_PLAYING) return
      pointerHoldActiveRef.current = true
      // A hold is neither a single nor a double tap: drop any pending tap.
      lastTapRef.current = null
      window.clearTimeout(singleTapTimerRef.current)
      enterHold2x()
    }, POINTER_HOLD_MS)
  }, [enterHold2x])

  const handleGesturePointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    window.clearTimeout(pointerHoldTimerRef.current)
    if (pointerHoldActiveRef.current) {
      pointerHoldActiveRef.current = false
      exitHold2x()
      pokeBottom()
      return
    }
    pokeBottom()
    const now = Date.now()
    const last = lastTapRef.current
    if (last && now - last.time < 300 && Math.hypot(event.clientX - last.x, event.clientY - last.y) < 32) {
      lastTapRef.current = null
      window.clearTimeout(singleTapTimerRef.current)
      toggleFullscreen()
      return
    }
    lastTapRef.current = { time: now, x: event.clientX, y: event.clientY }
    window.clearTimeout(singleTapTimerRef.current)
    singleTapTimerRef.current = window.setTimeout(() => {
      togglePlay()
    }, 280)
  }, [pokeBottom, toggleFullscreen, togglePlay, exitHold2x])

  const handleGesturePointerCancel = useCallback(() => {
    window.clearTimeout(pointerHoldTimerRef.current)
    if (pointerHoldActiveRef.current) {
      pointerHoldActiveRef.current = false
      exitHold2x()
    }
  }, [exitHold2x])

  const handleMarkWatched = useCallback(() => {
    saveProgress(timeRef.current)
    pokeBottom()
    ftFullscreenIntent = !!document.fullscreenElement

    // If there is a next video in queue, mark current watched & immediately advance
    if (hasNext && cbRef.current.onAutoAdvance) {
      cbRef.current.onAutoAdvance(video.videoId)
    } else {
      if (onToggleSeen) {
        onToggleSeen(video)
      } else {
        cbRef.current.onMarkSeen(video.videoId)
      }
    }
  }, [hasNext, pokeBottom, saveProgress, onToggleSeen, video])

  // Manual skip: keep the current position (NOT marked seen) and hand the
  // queue to the parent. Disabled when this is the last video in the stack.
  // Fullscreen is deliberately left untouched here: the shell element stays
  // mounted (stable parent key), so the browser keeps fullscreen and the
  // next video continues in the same mode. Windowed likewise stays windowed.
  const handleManualNext = useCallback(() => {
    if (!hasNext) return
    pokeBottom()
    saveProgress(timeRef.current)
    ftFullscreenIntent = !!document.fullscreenElement
    cbRef.current.onManualNext(video.videoId)
  }, [hasNext, pokeBottom, saveProgress, video.videoId])

  const handleToggleAutoplay = useCallback(() => {
    pokeBottom()
    onToggleAutoplayNext()
  }, [onToggleAutoplayNext, pokeBottom])

  const openOnYouTube = useCallback(() => {
    // 1. Immediately pause FocusTube player so audio and video stop
    try {
      setPlayerState(STATE_PAUSED)
      stateRef.current = STATE_PAUSED
      withBridge(() => cmd('pauseVideo', []))
      saveProgress(timeRef.current)
      setBottomVisible(true)
    } catch (err) {
      console.warn('[FocusTubePlayer] Failed to pause before opening external YouTube:', err)
    }

    // 2. Compute URL with current timestamp so playback resumes in browser
    const currentSec = Math.floor(timeRef.current || 0)
    const targetUrl = currentSec > 1
      ? `${watchUrl(video.videoId)}&t=${currentSec}s`
      : watchUrl(video.videoId)

    // 3. Open in user's OS default browser (not inside FocusTube / not in internal popup)
    if (window.api?.openExternal) {
      void window.api.openExternal(targetUrl)
    } else if (window.api?.openExternalUrl) {
      void window.api.openExternalUrl(targetUrl)
    } else {
      window.open(targetUrl, '_blank')
    }
  }, [cmd, saveProgress, video.videoId, withBridge])

  // ── Mouse back button closes the player (same as VideoPlayer/DetailScreen) ─
  // Mice with a dedicated "back" side button fire mousedown with button === 3.
  // Without this the press does nothing (or navigates history) while the
  // fullscreen player takeover is open. preventDefault stops any history nav.
  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 3) {
        event.preventDefault()
        handleClose()
      }
    }
    window.addEventListener('mousedown', onMouseDown)
    return () => window.removeEventListener('mousedown', onMouseDown)
  }, [handleClose])

  // ── Keyboard ───────────────────────────────────────────────────────────────
  useEffect(() => {
    const exitFullscreenOnly = () => exitVideoFullscreen()
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
      // `disablekb: '1'` is active in the YouTube embed, so when the iframe holds
      // focus (e.g. after clicking captions/embed UI) we still own player shortcuts.
      if (event.code === 'Space') {
        // Keep Space strictly owned by the active player: blur any focused
        // button/iframe OR background card (<div role="button" tabIndex={0}>) and
        // stop propagation so FocusTubeCard never re-opens the video on Space.
        const active = document.activeElement as HTMLElement | null
        if (active && active !== shellRef.current && active.tagName !== 'BODY') {
          active.blur()
        }
        event.preventDefault()
        if (!isMinimizedRef.current) {
          event.stopPropagation()
        }
        if (event.repeat || spaceHoldTimerRef.current) return
        spaceHoldTimerRef.current = window.setTimeout(() => {
          spaceHoldTimerRef.current = 0
          enterHold2x()
        }, SPACE_HOLD_MS)
        return
      }
      switch (event.key) {
        case 'k':
        case 'K':
          event.preventDefault()
          togglePlay()
          break
        case 'ArrowLeft':
          event.preventDefault()
          if (!isMinimizedRef.current) event.stopPropagation()
          handleRelativeSeek(-5)
          break
        case 'j':
        case 'J':
          event.preventDefault()
          if (!isMinimizedRef.current) event.stopPropagation()
          handleRelativeSeek(-10)
          break
        case 'ArrowRight':
          event.preventDefault()
          if (!isMinimizedRef.current) event.stopPropagation()
          handleRelativeSeek(5)
          break
        case 'l':
        case 'L':
          event.preventDefault()
          if (!isMinimizedRef.current) event.stopPropagation()
          handleRelativeSeek(10)
          break
        case 'ArrowUp':
          event.preventDefault()
          handleVolume(volume + 5)
          break
        case 'ArrowDown':
          event.preventDefault()
          handleVolume(volume - 5)
          break
        case 'm':
        case 'M':
          event.preventDefault()
          toggleMute()
          break
        case 'c':
        case 'C':
          event.preventDefault()
          toggleCaptions()
          break
        case 'f':
        case 'F':
          event.preventDefault()
          toggleFullscreen()
          break
        case 'p':
        case 'P':
        case 'i':
        case 'I':
          event.preventDefault()
          handleTogglePiP()
          break
        case 'n':
        case 'N':
          event.preventDefault()
          handleManualNext()
          break
        case '+':
        case '=':
          event.preventDefault()
          nudgeSpeed(0.1)
          break
        case '-':
        case '_':
          event.preventDefault()
          nudgeSpeed(-0.1)
          break
        case 'Escape':
          if (showSettings) { setShowSettings(false); break }
          if (isMinimized) { transitionToMinimized(false); break }
          if (!exitFullscreenOnly()) handleClose()
          break
        default:
          break
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return
      if (spaceHoldTimerRef.current) {
        // Quick tap: never reached the hold threshold -> play/pause.
        window.clearTimeout(spaceHoldTimerRef.current)
        spaceHoldTimerRef.current = 0
        const target = event.target as HTMLElement | null
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
        event.preventDefault()
        if (!isMinimizedRef.current) {
          event.stopPropagation()
        }
        togglePlay()
        return
      }
      // Held past the threshold -> release 2x, never toggle play.
      if (holdActiveRef.current) {
        event.preventDefault()
        if (!isMinimizedRef.current) {
          event.stopPropagation()
        }
        exitHold2x()
      }
    }
    document.addEventListener('keydown', onKey, { capture: true })
    document.addEventListener('keyup', onKeyUp, { capture: true })
    return () => {
      document.removeEventListener('keydown', onKey, { capture: true })
      document.removeEventListener('keyup', onKeyUp, { capture: true })
    }
  }, [togglePlay, handleRelativeSeek, handleVolume, toggleMute, toggleCaptions, toggleFullscreen, handleTogglePiP, handleClose, handleManualNext, exitVideoFullscreen, volume, showSettings, nudgeSpeed, enterHold2x, exitHold2x, isMinimized, transitionToMinimized])

  // Either the flag already said so, or the embed told us mid-flight.
  if (!video.embeddable || refused) {
    return createPortal(
      <div
        style={{ display: (currentTab === 'focustube' || isMinimized) ? 'flex' : 'none' }}
        className="fixed inset-0 z-[70] flex items-center justify-center bg-black p-8 keep-dark dark"
      >
        <div className="w-full max-w-lg border border-white/10 bg-[#0b0b0b] p-8 text-center space-y-5">
          <h3 className="text-lg font-black uppercase italic text-white">Embedding disabled</h3>
          <p className="text-sm text-white/50 font-semibold">
            The creator of “{video.title}” has blocked playback outside YouTube.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {hasNext && (
              <button
                type="button"
                onClick={handleManualNext}
                className="inline-flex items-center gap-2 bg-white/15 hover:bg-white/25 px-4 py-2 text-xs font-black uppercase tracking-widest text-white transition-colors"
              >
                <SkipForward size={14} /> Next video
              </button>
            )}
            <button
              type="button"
              onClick={openOnYouTube}
              className="inline-flex items-center gap-2 bg-primary px-4 py-2 text-xs font-black uppercase tracking-widest text-white"
            >
              <ExternalLink size={14} /> Open on YouTube
            </button>
            <button
              type="button"
              onClick={handleClose}
              className="bg-white/10 px-4 py-2 text-xs font-black uppercase tracking-widest text-white"
            >
              Close
            </button>
          </div>
        </div>
      </div>,
      document.body,
    )
  }

  const showSpinner = buffering && started
  const publishedAgo = video.publishedAt ? formatAgo(video.publishedAt) : ''
  // Video element fullscreen only - the app window mode must not affect the
  // icon or the auto-hide chrome. Otherwise the button shows "exit" while the
  // video is still windowed just because the app launched fullscreen.
  const isFullscreenLayer = fsActive || (isTransitioning && (isFullscreen || prevFullscreenRef.current))
  const chromeVisible = bottomVisible
  // Theater UI stays mounted during the 300ms transition to fade out smoothly with zero cuts
  const theaterUiVisible = !isMinimized || isTransitioning

  return createPortal(
    <div
      data-fullscreen-gesture-scope="player"
      style={{
        left: (fsActive || isMinimized) ? '0' : 'var(--sidebar-width, 5rem)',
        display: (currentTab === 'focustube' || isMinimized) ? 'flex' : 'none'
      }}
      className={`fixed right-0 top-0 bottom-0 ${
        fsActive ? 'left-0' : ''
      } ${
        isFullscreenLayer ? 'z-[100]' : 'z-[70]'
      } ${
        fsActive || isTransitioning ? '' : 'transition-[left] duration-300 ease-out will-change-[left]'
      } ${ftBrandLock ? 'ft-brand-locked' : ''} m-0 flex flex-col text-white select-none bg-transparent ${
        isMinimized && !isTransitioning
          ? 'pointer-events-none'
          : fsActive
            ? 'bg-black overflow-hidden keep-dark dark'
            : 'overflow-hidden'
      }`}
    >
      {/* Smooth Dark Theater Backdrop that cross-fades during dock / restore / fullscreen */}
      <div
        aria-hidden
        className={`absolute inset-y-0 right-0 -left-[24rem] bg-[#090a0f] pointer-events-none transition-opacity duration-300 ease-out ${
          isMinimized || fsActive ? 'opacity-0' : 'opacity-100'
        }`}
      />

      {/* ── TOP THEATER HEADER (smooth cross-fade during dock/restore/fullscreen) ── */}
      {theaterUiVisible && (
        <header className={`relative z-40 flex h-14 shrink-0 items-center justify-between border-b border-white/[0.08] bg-[#0c0d12]/95 px-4 backdrop-blur-md sm:px-6 transition-opacity duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          isMinimized || fsActive ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleClose}
              className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-bold text-white/80 transition-colors hover:border-white/20 hover:bg-white/10 hover:text-white"
            >
              <ArrowLeft size={14} /> Back to Feed
            </button>
          </div>

          {/* Search Queue */}
          <div className="hidden sm:block relative w-64 md:w-80">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/30" />
            <input
              type="text"
              value={queueSearch}
              onChange={(e) => setQueueSearch(e.target.value)}
              placeholder="Search queue..."
              className="h-8 w-full rounded-xl border border-white/10 bg-white/5 pl-9 pr-8 text-xs font-medium text-white placeholder:text-white/30 transition-colors hover:border-white/20 focus:border-primary/60 focus:bg-white/[0.08] focus:outline-none"
            />
            {queueSearch && (
              <button
                type="button"
                onClick={() => setQueueSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-white/30 hover:text-white"
              >
                <X size={12} />
              </button>
            )}
          </div>

          {/* Right: Playing from (moved here) */}
          <div className="relative z-50">
            <button
              type="button"
              onClick={() => setCategoryDropdownOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-bold text-primary transition-colors hover:bg-primary/20"
            >
              <span className="text-white/50 font-normal">Playing from:</span>
              <span className="font-black text-white">{categoryName || 'All'}</span>
              {categories && categories.length > 0 && (
                <ChevronDown size={13} className={`transition-transform text-white/60 ${categoryDropdownOpen ? 'rotate-180' : ''}`} />
              )}
            </button>

            {categoryDropdownOpen && (
              <>
                <div
                  className="fixed inset-0 z-40 cursor-default"
                  onClick={() => setCategoryDropdownOpen(false)}
                />
                <div className="absolute right-0 top-full z-50 mt-1.5 w-52 max-h-80 overflow-y-auto rounded-xl border border-white/15 bg-[#14161f] p-1.5 shadow-2xl backdrop-blur-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setCategoryDropdownOpen(false)
                      if (onSelectCategory) onSelectCategory(null)
                    }}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-bold transition-colors ${
                      !categoryName || categoryName === 'All'
                        ? 'bg-primary/20 text-white font-black'
                        : 'text-white/80 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    All
                  </button>
                  {categories && categories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        setCategoryDropdownOpen(false)
                        if (onSelectCategory) onSelectCategory(cat.id)
                      }}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-bold transition-colors ${
                        categoryName === cat.name
                          ? 'bg-primary/20 text-white font-black'
                          : 'text-white/80 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <span className={`h-2 w-2 rounded-full ${categoryDot(cat.color)}`} />
                      <span className="truncate">{cat.name}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </header>
      )}

      {/* Floating Expand Tab (docked on right edge when sidepanel is collapsed) */}
      {theaterUiVisible && !isMinimized && !fsActive && !isSidepanelExpanded && (
        <button
          type="button"
          onClick={() => handleToggleSidepanel(true)}
          className="fixed right-0 top-20 z-40 hidden lg:flex h-8 w-6 items-center justify-center rounded-l-full bg-[#121620] border border-r-0 border-white/10 text-white/70 shadow-2xl opacity-75 hover:opacity-100 hover:text-primary hover:border-primary/50 hover:bg-primary/20 hover:w-7 transition-all duration-200"
          title="Expand Sidepanel (Queue, Chapters, Comments)"
        >
          <ChevronLeft size={16} strokeWidth={2.5} />
        </button>
      )}

      {/* Body: stable two columns on desktop, stacked on mobile. */}
      <div className={`relative z-10 flex min-h-0 flex-1 flex-col overflow-x-hidden ${isMinimized || fsActive ? 'overflow-hidden pointer-events-none' : 'overflow-y-auto lg:overflow-hidden'} lg:flex-row`}>

        {/* ── MAIN VIDEO AREA ─────────────────────────────────────────── */}
        <div className={`flex min-h-0 flex-1 flex-col bg-transparent p-4 sm:p-6 lg:p-7 overflow-x-hidden ${isMinimized || fsActive ? 'overflow-y-hidden pointer-events-none' : 'overflow-y-auto [scrollbar-gutter:stable]'}`}>
          <div className={`relative mx-auto w-full transition-[max-width] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] ${isSidepanelExpanded ? 'max-w-5xl' : 'max-w-6xl xl:max-w-7xl 2xl:max-w-[1560px]'} space-y-5`}>
            
            {/* Player Stage Wrapper: Ambient glow with widescreen spread & gentle bottom reach */}
            <div ref={stageWrapperRef} className={`relative w-full aspect-video ${isMinimized || fsActive ? '' : 'z-0'}`}>
              {ambientMode && (() => {
                const cfg = isSidepanelExpanded ? AMBIENT_CONFIG.standard : AMBIENT_CONFIG.widescreen
                return (
                  <div
                    aria-hidden
                    className={`pointer-events-none absolute ${cfg.insetY} ${cfg.insetX} z-0 overflow-visible transition-all duration-700 ease-out ${AMBIENT_CONFIG.bottomMask} ${
                      isMinimized || fsActive ? 'opacity-0' : ''
                    }`}
                    style={{ opacity: (isMinimized || fsActive) ? 0 : (isPlaying ? AMBIENT_CONFIG.playingOpacity : AMBIENT_CONFIG.pausedOpacity) }}
                  >
                    {/* Fallback ambient color layer from thumbnail while live frames load */}
                    <div
                      className={`absolute inset-0 ${cfg.scaleX} ${cfg.scaleY} rounded-3xl bg-cover bg-center filter ${cfg.blur} opacity-40 transform-gpu transition-all duration-700`}
                      style={{ backgroundImage: `url(${video.thumbnail || thumbnailUrl(video.videoId)})` }}
                    />
                    {/* Dynamic dominant color ambient canvas — Calm, steady, smooth compositor fade */}
                    <canvas
                      ref={ambientCanvasRef}
                      width={16}
                      height={9}
                      className={`absolute inset-0 h-full w-full ${cfg.scaleX} ${cfg.scaleY} transform-gpu rounded-3xl filter ${cfg.blur} transition-all duration-700 ease-out`}
                    />
                    {/* Glossy specular reflection sheen layer for premium finish */}
                    <div className={`absolute inset-0 ${cfg.scaleX} ${cfg.scaleY} rounded-3xl bg-gradient-to-b from-white/[0.08] via-transparent to-black/30 filter ${cfg.blur} pointer-events-none transition-all duration-700`} />
                  </div>
                )
              })()}
              {!isMinimized && !fsActive && !ambientMode && (
                <div aria-hidden className="pointer-events-none absolute -inset-3 rounded-3xl bg-primary/10 blur-2xl opacity-60 animate-in fade-in duration-300" />
              )}

            {/* Stage: 16:9 on theater, full in fullscreen, corner dock when minimized */}
            <div
              ref={shellRef}
              tabIndex={-1}
              className={
                isMinimized
                  ? `outline-none pointer-events-auto fixed bottom-4 right-4 z-[80] aspect-video w-[min(330px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-white/15 bg-black shadow-[0_20px_60px_rgba(0,0,0,0.7)] keep-dark dark ${
                      isTransitioning ? 'will-change-transform' : ''
                    }`
                  : fsActive
                    ? `outline-none pointer-events-auto fixed inset-0 z-[100] w-full h-full m-0 overflow-hidden rounded-none border-0 bg-black shadow-none keep-dark dark ${
                        isTransitioning ? 'will-change-transform' : ''
                      } ${isPlaying && !chromeVisible ? 'cursor-none' : ''}`
                    : isTransitioning && (prevMinimizedRef.current || prevFullscreenRef.current)
                      ? `outline-none pointer-events-auto fixed z-[90] overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl will-change-transform keep-dark dark ${
                          isPlaying && !chromeVisible ? 'cursor-none' : ''
                        }`
                      : `outline-none absolute inset-0 h-full w-full overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl keep-dark dark ${
                          isPlaying && !chromeVisible ? 'cursor-none' : ''
                        }`
              }
            onMouseMove={pokeBottom}
            onMouseEnter={handlePointerEnter}
            onMouseLeave={handlePointerLeave}
          >
            <iframe
              ref={iframeRef}
              key={`${video.videoId}:${iframeKey}`}
              src={embedSrc}
              title={video.title}
              className={`absolute inset-0 z-0 h-full w-full border-0 bg-black ${isPiPActive ? 'pointer-events-none opacity-0 invisible' : ''}`}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
              loading="eager"
              referrerPolicy="strict-origin-when-cross-origin"
              onLoad={sendHandshake}
            />

            {/* Tap layer: single tap = play/pause, double tap/click =
                fullscreen, press-and-hold = 2x. Below center + chrome
                overlays so buttons win. */}
            {started && !errorText && (
              <div
                className="absolute inset-0 z-[5] touch-none"
                onPointerDown={handleGesturePointerDown}
                onPointerUp={handleGesturePointerUp}
                onPointerCancel={handleGesturePointerCancel}
                onPointerLeave={handleGesturePointerCancel}
              />
            )}

            {/* ── PiP Active Overlay ── */}
            {isPiPActive && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/90 p-6 text-center backdrop-blur-md">
                <div className="relative mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/20 text-primary shadow-[0_0_30px_rgba(var(--c-accent),0.3)]">
                  <PictureInPicture2 size={28} className="animate-pulse" />
                </div>
                <h3 className="text-base font-bold text-white sm:text-lg">
                  Playing in Picture-in-Picture
                </h3>
                <p className="mt-1 max-w-sm text-xs text-white/60">
                  Video is floating over your other apps so you can multitask freely.
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleRestoreFromPiP}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-bold text-white shadow-md transition-transform hover:scale-105 active:scale-95"
                  >
                    <Maximize2 size={13} />
                    Restore to Player
                  </button>
                  <button
                    type="button"
                    onClick={() => window.api?.minimizeWindow?.().catch(() => {})}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-semibold text-white/80 backdrop-blur-sm transition-colors hover:bg-white/20 hover:text-white"
                  >
                    <Minus size={13} />
                    Minimize MyCinema
                  </button>
                  <button
                    type="button"
                    onClick={handleClosePiPAndPlayer}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs font-semibold text-white/60 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <X size={13} />
                    Close
                  </button>
                </div>
              </div>
            )}

            {/* Hold-for-2x indicator (YouTube-style, top-center). */}
            {isHolding2x && (
              <div className="pointer-events-none absolute inset-x-0 top-16 z-40 flex justify-center px-4">
                <span className="inline-flex items-center gap-2 bg-black/70 px-4 py-1.5 text-xs font-black tracking-widest text-white shadow-2xl backdrop-blur-md">
                  <Play size={12} fill="currentColor" /> 2x
                </span>
              </div>
            )}

            {/* ── FLOATING CORNER CHROME (fullscreen only) ──
                In normal theater mode, the video stage is kept 100% clean
                without floating button clutter because all actions (Back,
                Mark Watched, Next, Open on YouTube) already live in the
                dedicated top header and metadata row below.
                These corner buttons only appear in native fullscreen mode. */}
            {fsActive && !isMinimized && (
              <div
                className={`pointer-events-none absolute inset-x-0 top-0 z-30 flex items-start justify-end p-3 transition-all duration-200 sm:p-4 ${
                  chromeVisible ? 'visible translate-y-0 opacity-100' : 'invisible -translate-y-2 opacity-0'
                }`}
                aria-hidden={!chromeVisible}
              >
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleMarkWatched}
                  title="Mark as watched and close"
                  aria-label="Mark as watched and close"
                  tabIndex={chromeVisible ? 0 : -1}
                  className={`pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white/70 backdrop-blur-md transition-all hover:bg-black/85 hover:text-primary hover:border hover:border-primary/40 active:scale-95 ${
                    chromeVisible ? '' : 'pointer-events-none'
                  }`}
                >
                  <Check size={17} />
                </button>
                {hasNext && (
                  <button
                    type="button"
                    onClick={handleManualNext}
                    title={nextTitle ? `Play next: ${nextTitle} (N)` : 'Play next unseen video (N)'}
                    aria-label={nextTitle ? `Play next: ${nextTitle}` : 'Play next unseen video'}
                    tabIndex={chromeVisible ? 0 : -1}
                    className={`pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white/70 backdrop-blur-md transition-all hover:bg-black/85 hover:text-white active:scale-95 ${
                      chromeVisible ? '' : 'pointer-events-none'
                    }`}
                  >
                    <SkipForward size={17} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={openOnYouTube}
                  title="Open on YouTube"
                  aria-label="Open on YouTube"
                  tabIndex={chromeVisible ? 0 : -1}
                  className={`pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white/70 backdrop-blur-md transition-all hover:bg-black/85 hover:text-white active:scale-95 ${
                    chromeVisible ? '' : 'pointer-events-none'
                  }`}
                >
                  <ExternalLink size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => transitionToFullscreen(false)}
                  title="Exit fullscreen (F or Esc)"
                  aria-label="Exit fullscreen"
                  tabIndex={chromeVisible ? 0 : -1}
                  className={`pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white/70 backdrop-blur-md transition-all hover:bg-black/85 hover:text-white active:scale-95 ${
                    chromeVisible ? '' : 'pointer-events-none'
                  }`}
                >
                  <Minimize size={17} />
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  aria-label="Close player"
                  title="Close (Esc)"
                  tabIndex={chromeVisible ? 0 : -1}
                  className={`pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white/70 backdrop-blur-md transition-all hover:bg-black/85 hover:text-white active:scale-95 ${
                    chromeVisible ? '' : 'pointer-events-none'
                  }`}
                >
                  <X size={18} />
                </button>
              </div>
            </div>
          )}

            {/* ── CENTER STATE OVERLAYS (absolute, never in flow) ── */}
            {!started && !errorText && !dismissPreStartCover && (
              <div
                onClick={togglePlay}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); togglePlay() } }}
                aria-label={`Play ${video.title}`}
                className="group absolute inset-0 z-10 flex cursor-pointer flex-col items-center justify-center gap-4 bg-black"
              >
                {thumbOk && (
                  <img
                    src={thumbnailUrl(video.videoId, 0)}
                    alt=""
                    loading="eager"
                    decoding="async"
                    onError={() => setThumbOk(false)}
                    className="absolute inset-0 h-full w-full object-cover opacity-70 transition-opacity group-hover:opacity-55"
                  />
                )}
                <span className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/40" />
                <span className="relative flex h-20 w-20 items-center justify-center rounded-full bg-primary text-white shadow-[0_12px_48px_rgba(var(--c-accent),0.45)] transition-transform duration-200 group-hover:scale-105">
                  <Play size={34} fill="currentColor" className="ml-1" />
                </span>
                <span className="relative flex items-center gap-2">
                  {duration !== null && duration > 0 && (
                    <span className="bg-black/70 px-2 py-0.5 text-xs font-bold tabular-nums text-white">
                      {formatDuration(duration)}
                    </span>
                  )}
                  {resumeAt > 0 && (
                    <span className="bg-black/70 px-2 py-0.5 text-xs font-bold text-white">
                      Resuming at {formatDuration(resumeAt)}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    setDismissPreStartCover(true)
                  }}
                  className="relative mt-2 rounded-lg border border-white/15 bg-black/70 px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-white/60 transition-colors hover:bg-black/90 hover:text-white"
                >
                  Stuck? View YouTube embed
                </button>
              </div>
            )}

            {started && playerState === STATE_PAUSED && !errorText && (
              <button
                type="button"
                onClick={togglePlay}
                aria-label="Resume"
                className="absolute left-1/2 top-1/2 z-10 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition-transform hover:scale-105"
              >
                <Play size={28} fill="currentColor" className="ml-0.5" />
              </button>
            )}

            {showSpinner && (
              <div className="pointer-events-none absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 text-white/90">
                <Loader2 size={44} className="animate-spin" />
              </div>
            )}

            {showEndCover && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-end justify-center bg-gradient-to-t from-black via-black/60 to-transparent pb-24">
                <span className="max-w-[90%] truncate bg-black/70 px-4 py-1.5 text-[11px] font-bold uppercase tracking-widest text-white/80">
                  {endCoverLabel}
                </span>
              </div>
            )}

            {errorText && (
              <div className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-4 bg-black px-8 text-center">
                <p className="text-sm font-bold text-white">{errorText}</p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setErrorText(null)
                      setIframeKey((key) => key + 1)
                    }}
                    className="bg-primary px-5 py-2 text-xs font-black uppercase tracking-widest text-white"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={handleClose}
                    className="bg-white/10 px-5 py-2 text-xs font-black uppercase tracking-widest text-white"
                  >
                    Close
                  </button>
                </div>
              </div>
            )}

            {/* ── SETTINGS POPOVER (overlay, above bottom bar) ── */}
            {showSettings && (
              <>
                <button
                  type="button"
                  aria-label="Close settings"
                  onClick={() => setShowSettings(false)}
                  className="absolute inset-0 z-30 cursor-default bg-transparent"
                />
                <div className="absolute bottom-24 right-3 z-40 w-64 border border-white/10 bg-[#141414] p-3 shadow-2xl sm:right-4">
                  {/* Tabs: two separate buttons' panels, not one generic gear. */}
                  <div className="mb-2 grid grid-cols-2 gap-1 bg-white/5 p-1">
                    {(['speed', 'quality'] as const).map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => {
                          settingsTabRef.current = tab
                          setSettingsTab(tab)
                          if (tab === 'quality') requestPlaybackInfo()
                          pokeBottom()
                        }}
                        aria-pressed={settingsTab === tab}
                        className={`px-2 py-1.5 text-[10px] font-black uppercase tracking-widest transition-colors ${
                          settingsTab === tab ? 'bg-white text-black' : 'text-white/50 hover:text-white'
                        }`}
                      >
                        {tab === 'speed' ? 'Speed' : 'Quality'}
                      </button>
                    ))}
                  </div>
                  {settingsTab === 'speed' ? (
                    <>
                      <div className="flex items-center justify-between gap-2 px-1 pb-2">
                        <p className="text-[10px] font-black uppercase tracking-widest text-white/40">
                          Playback speed
                        </p>
                        <span className="bg-white/10 px-2 py-0.5 text-xs font-black tabular-nums text-white">
                          {isHolding2x ? '2x' : `${speed}x`}
                        </span>
                      </div>
                      {/* Fine stepping: - / + move in 0.10 increments. */}
                      <div className="mb-2 flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => nudgeSpeed(-0.1)}
                          aria-label="Decrease speed by 0.10"
                          title="Slower (-0.10)"
                          className="flex h-8 flex-1 items-center justify-center bg-white/5 text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                        >
                          <Minus size={15} />
                        </button>
                        <button
                          type="button"
                          onClick={() => nudgeSpeed(0.1)}
                          aria-label="Increase speed by 0.10"
                          title="Faster (+0.10)"
                          className="flex h-8 flex-1 items-center justify-center bg-white/5 text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                        >
                          <Plus size={15} />
                        </button>
                      </div>
                      <div className="grid grid-cols-3 gap-1">
                        {SPEEDS.map((rate) => (
                          <button
                            key={rate}
                            type="button"
                            onClick={() => handleSpeed(rate)}
                            className={`px-2 py-1.5 text-xs font-bold tabular-nums transition-colors ${
                              speed === rate && !isHolding2x ? 'bg-primary text-white' : 'bg-white/5 text-white/60 hover:bg-white/10 hover:text-white'
                            }`}
                          >
                            {rate}x
                          </button>
                        ))}
                      </div>
                      <p className="px-1 pt-2 text-[10px] leading-relaxed text-white/30">
                        Hold Space for 2x - + / - steps of 0.10
                      </p>
                    </>
                  ) : (
                    <>
                      <div className="flex items-center justify-between px-1 pb-2">
                          <div className="flex items-center gap-1.5">
                            <p className="text-[10px] font-black uppercase tracking-widest text-white/40">
                              Quality Preference
                            </p>
                          </div>
                      </div>

                      <div className="space-y-1 max-h-56 overflow-y-auto pr-0.5">
                        {displayedQualityTargets.map((target, idx) => {
                          const isHighestSupported = idx === 1 && displayedQualityTargets.length > 1
                          const isCappedActive =
                            qualityPref !== 'auto' &&
                            !displayedQualityTargets.some((t) => t.id === qualityPref) &&
                            isHighestSupported
                          const isSelected = qualityPref === target.id || isCappedActive
                          return (
                            <button
                              key={target.id}
                              type="button"
                              onClick={() => handleSelectQualityPref(target.id)}
                              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-all ${
                                isSelected
                                  ? 'bg-primary text-white font-bold shadow-sm'
                                  : 'bg-white/[0.04] text-white/70 hover:bg-white/[0.08] hover:text-white'
                              }`}
                            >
                              <div className="min-w-0 pr-2">
                                <div className="flex items-center gap-1.5">
                                  <p className="text-xs font-bold leading-tight">{target.label}</p>
                                  {isCappedActive && (
                                    <span className="rounded bg-white/20 px-1 py-0.2 text-[8px] font-black uppercase tracking-wider text-white">
                                      Active
                                    </span>
                                  )}
                                </div>
                                <p className={`text-[9px] truncate ${isSelected ? 'text-white/80' : 'text-white/40'}`}>
                                  {isCappedActive
                                    ? `Video max: ${target.label} (preferred ${QUALITY_TARGETS.find((q) => q.id === qualityPref)?.label || qualityPref})`
                                    : target.desc}
                                </p>
                              </div>
                              {isSelected && <Check size={12} className="shrink-0 text-white" strokeWidth={3} />}
                            </button>
                          )
                        })}
                      </div>

                      <p className="px-1 pt-2 text-[10px] leading-relaxed text-white/30">
                        Focus Tube requests your target resolution; YouTube dynamically scales if bandwidth fluctuates.
                      </p>
                    </>
                  )}
                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/10 px-1 pt-3">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-white/70">
                      <Zap size={12} className="text-amber-300" /> Auto-skip sponsors
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={skipSponsors}
                      onClick={() => setSkipSponsors((v) => !v)}
                      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${skipSponsors ? 'bg-amber-300' : 'bg-white/15'}`}
                    >
                      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-black transition-all ${skipSponsors ? 'left-[18px]' : 'left-0.5 bg-white/70'}`} />
                    </button>
                  </div>

                </div>
              </>
            )}

            {/* ── BOTTOM OVERLAY (always mounted; fades only; hidden in mini mode) ── */}
            <div
              className={`pointer-events-none absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/90 via-black/50 to-transparent px-3 pb-2 pt-10 transition-all duration-200 sm:px-4 ${
                isMinimized ? 'hidden' : ''
              } ${
                bottomVisible ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
              }`}
              aria-hidden={!bottomVisible}
            >
              {/* Progress */}
              <div
                ref={barRef}
                role="slider"
                aria-label="Seek"
                aria-valuemin={0}
                aria-valuemax={Math.round(duration ?? 0)}
                aria-valuenow={Math.round(displayTime)}
                tabIndex={bottomVisible ? 0 : -1}
                onKeyDown={(e) => {
                  if (e.key === 'Home') { e.preventDefault(); handleBarSeek(0) }
                }}
                onPointerDown={handleBarPointerDown}
                onPointerMove={handleBarPointerMove}
                onPointerLeave={handleBarPointerLeave}
                onPointerUp={handleBarPointerUp}
                onPointerCancel={(e) => {
                  scrubbingRef.current = false
                  scrubOriginRef.current = null
                  setScrubOriginTime(null)
                  try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
                  setScrubTime(null)
                  setHoverTime(null)
                }}
                className={`group relative flex h-6 cursor-pointer items-center touch-none ${bottomVisible ? 'pointer-events-auto' : 'pointer-events-none'}`}
              >
                {/* Hover / Scrub preview tooltip (chapter title + timestamp) */}
                {previewTime !== null && previewRatio !== null && (
                  <div
                    className="pointer-events-none absolute bottom-full mb-2.5 z-20 -translate-x-1/2 flex flex-col items-center"
                    style={{ left: `clamp(48px, ${previewRatio * 100}%, calc(100% - 48px))` }}
                  >
                    <div className="flex flex-col items-center gap-0.5 rounded-lg border border-white/15 bg-black/90 px-2.5 py-1 shadow-2xl backdrop-blur-md">
                      {hoveredSegmentIndex >= 0 && seekbarSegments[hoveredSegmentIndex] && (
                        <span className="max-w-[220px] truncate text-[11px] font-bold text-white">
                          {seekbarSegments[hoveredSegmentIndex].title}
                        </span>
                      )}
                      <span className="text-[11px] font-semibold tabular-nums text-white/90">
                        {formatChapterTime(previewTime)}
                      </span>
                    </div>
                  </div>
                )}

                {/* Track: Fragmented by chapters when available, continuous otherwise */}
                {seekbarSegments.length > 1 && duration !== null && duration > 0 ? (
                  <div className="relative h-6 w-full flex items-center">
                    {seekbarSegments.map((seg, idx) => {
                      const isFirst = idx === 0
                      const isLast = idx === seekbarSegments.length - 1
                      const isSegHovered = hoveredSegmentIndex === seg.index
                      const segDuration = seg.end - seg.start
                      const segPlayedRatio = Math.min(1, Math.max(0, (displayTime - seg.start) / segDuration))
                      const gapPx = isLast ? 0 : seg.widthPct >= 1.2 ? 3 : seg.widthPct >= 0.45 ? 1.5 : 0
                      const deltaOverlapStart = activeDeltaSpan ? Math.max(seg.start, activeDeltaSpan.start) : 0
                      const deltaOverlapEnd = activeDeltaSpan ? Math.min(seg.end, activeDeltaSpan.end) : 0
                      const hasDeltaOverlap = Boolean(activeDeltaSpan && deltaOverlapEnd > deltaOverlapStart)
                      return (
                        <div
                          key={`${seg.start}-${idx}`}
                          className="absolute inset-y-0 flex items-center"
                          style={{
                            left: `${seg.startPct}%`,
                            width: `${seg.widthPct}%`,
                            paddingRight: gapPx > 0 ? `${gapPx}px` : undefined,
                          }}
                        >
                          <div
                            className={`relative w-full overflow-hidden bg-white/25 transition-[height] duration-150 ${
                              isSegHovered
                                ? 'h-2.5'
                                : previewTime !== null || seekFeedback !== null
                                  ? 'h-1.5'
                                  : 'h-1 group-hover:h-1.5'
                            } ${isFirst ? 'rounded-l-full' : 'rounded-l-[2px]'} ${isLast ? 'rounded-r-full' : 'rounded-r-[2px]'}`}
                          >
                            <div
                              className="absolute inset-y-0 left-0 bg-primary"
                              style={{ width: `${segPlayedRatio * 100}%` }}
                            />
                            {hasDeltaOverlap && activeDeltaSpan && (
                              <div
                                className={`absolute inset-y-0 ${
                                  activeDeltaSpan.direction === 'forward'
                                    ? 'bg-white/85 shadow-[0_0_8px_rgba(255,255,255,0.75)]'
                                    : 'bg-white/45 ring-1 ring-inset ring-white/70'
                                }`}
                                style={{
                                  left: `${((deltaOverlapStart - seg.start) / segDuration) * 100}%`,
                                  width: `${((deltaOverlapEnd - deltaOverlapStart) / segDuration) * 100}%`,
                                }}
                              />
                            )}
                            {sponsorSegments.map((sp, spIdx) => {
                              const spStart = Math.max(seg.start, sp.start)
                              const spEnd = Math.min(seg.end, sp.end)
                              if (spEnd <= spStart) return null
                              return (
                                <div
                                  key={`${sp.start}-${sp.end}-${spIdx}`}
                                  className="absolute inset-y-0 bg-amber-300/85"
                                  style={{
                                    left: `${((spStart - seg.start) / segDuration) * 100}%`,
                                    width: `${Math.max(0.4, ((spEnd - spStart) / segDuration) * 100)}%`,
                                  }}
                                />
                              )
                            })}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div
                    className={`relative w-full overflow-visible rounded-full bg-white/20 transition-all ${
                      scrubTime !== null || seekFeedback !== null ? 'h-2' : 'h-1.5 group-hover:h-2'
                    }`}
                  >
                    <div
                      className="absolute inset-y-0 left-0 rounded-full bg-primary"
                      style={{ width: `${progressRatio * 100}%` }}
                    />
                    {duration !== null && duration > 0 && activeDeltaSpan && (
                      <div
                        className={`absolute inset-y-0 rounded-full ${
                          activeDeltaSpan.direction === 'forward'
                            ? 'bg-white/85 shadow-[0_0_8px_rgba(255,255,255,0.75)]'
                            : 'bg-white/45 ring-1 ring-inset ring-white/70'
                        }`}
                        style={{
                          left: `${Math.min(100, Math.max(0, (activeDeltaSpan.start / duration) * 100))}%`,
                          width: `${Math.max(0.4, ((activeDeltaSpan.end - activeDeltaSpan.start) / duration) * 100)}%`,
                        }}
                      />
                    )}
                    {duration !== null && duration > 0 && sponsorSegments.map((seg, i) => (
                      <div
                        key={`${seg.start}-${seg.end}-${i}`}
                        className="absolute inset-y-0 bg-amber-300/80"
                        style={{
                          left: `${(seg.start / duration) * 100}%`,
                          width: `${Math.max(0.4, ((seg.end - seg.start) / duration) * 100)}%`,
                        }}
                      />
                    ))}
                  </div>
                )}

                {/* Origin tick showing where the skip/scrub started from */}
                {duration !== null && duration > 0 && activeDeltaSpan && (
                  <div
                    className="pointer-events-none absolute top-1/2 h-2.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/90 shadow"
                    style={{ left: `${Math.min(100, Math.max(0, (activeDeltaSpan.originTime / duration) * 100))}%` }}
                  />
                )}

                {/* Scrubber pointer: clean dot normally, morphs into "+5s / -5s" pill on the seekbar itself when seeking */}
                <div
                  className={
                    activeDeltaSpan
                      ? `pointer-events-none absolute top-1/2 z-20 inline-flex h-[22px] -translate-x-1/2 -translate-y-1/2 items-center justify-center gap-0.5 rounded-full bg-primary px-2 text-[10px] font-black leading-none tracking-tight tabular-nums text-white shadow-[0_2px_12px_rgba(0,0,0,0.75)] ring-[1.5px] ring-white/95 ${
                          scrubTime !== null ? '' : 'transition-[left] duration-100'
                        }`
                      : `pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary shadow ring-2 ring-white/80 transition-transform ${
                          scrubTime !== null || hoveredSegmentIndex >= 0 ? 'scale-125' : 'scale-95 group-hover:scale-110'
                        }`
                  }
                  style={{
                    left: activeDeltaSpan
                      ? `clamp(22px, ${progressRatio * 100}%, calc(100% - 22px))`
                      : `${progressRatio * 100}%`,
                  }}
                >
                  {activeDeltaSpan && (
                    <>
                      {activeDeltaSpan.direction === 'backward' && (
                        <ChevronsLeft size={11} className="shrink-0 drop-shadow-[0_1px_1px_rgba(0,0,0,0.45)]" />
                      )}
                      <span className="drop-shadow-[0_1px_1px_rgba(0,0,0,0.45)]">
                        {formatSeekDelta(activeDeltaSpan.deltaSeconds)}
                      </span>
                      {activeDeltaSpan.direction === 'forward' && (
                        <ChevronsRight size={11} className="shrink-0 drop-shadow-[0_1px_1px_rgba(0,0,0,0.45)]" />
                      )}
                    </>
                  )}
                </div>
              </div>
              {/* Buttons */}
              <div className={`flex items-center gap-0.5 sm:gap-1 shrink-0 ${bottomVisible ? 'pointer-events-auto' : 'pointer-events-none'}`}>
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={isPlaying ? 'Pause' : playerState === STATE_ENDED ? 'Replay' : 'Play'}
                  title={isPlaying ? 'Pause (Space)' : playerState === STATE_ENDED ? 'Replay (Space)' : 'Play (Space)'}
                  tabIndex={bottomVisible ? 0 : -1}
                  className="shrink-0 p-1.5 text-white transition-colors hover:text-white/70 sm:p-2"
                >
                  {isPlaying ? (
                    <Pause size={20} fill="currentColor" />
                  ) : playerState === STATE_ENDED ? (
                    <RotateCcw size={19} />
                  ) : (
                    <Play size={20} fill="currentColor" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleManualNext}
                  disabled={!hasNext}
                  aria-label={nextTitle ? `Play next: ${nextTitle}` : 'Play next unseen video'}
                  title={nextTitle ? `Next: ${nextTitle} (N)` : hasNext ? 'Play next unseen video (N)' : 'No more unseen videos in this stack'}
                  tabIndex={bottomVisible && hasNext ? 0 : -1}
                  className={`shrink-0 p-1.5 transition-colors sm:p-2 ${hasNext ? 'text-white/80 hover:text-white' : 'cursor-default text-white/25'}`}
                >
                  <SkipForward size={19} />
                </button>
                <span className="shrink-0 whitespace-nowrap px-1 text-[11px] font-semibold tabular-nums text-white/80">
                  {formatChapterTime(displayTime)} <span className="text-white/40">/ {duration !== null && duration > 0 ? formatChapterTime(duration) : '--:--'}</span>
                </span>
                {activeChapter && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!isSidepanelExpanded) handleToggleSidepanel(true)
                      setSidebarTab('chapters')
                    }}
                    title={`Chapter: ${activeChapter.title} (click to open Chapters)`}
                    tabIndex={bottomVisible ? 0 : -1}
                    className="hidden min-w-0 max-w-[200px] items-center gap-1 truncate rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-white/75 transition-colors hover:bg-white/10 hover:text-white md:inline-flex"
                  >
                    <span className="text-white/35">•</span>
                    <span className="truncate">{activeChapter.title}</span>
                    <ChevronRight size={12} className="shrink-0 text-white/40" />
                  </button>
                )}
                <div className="w-1" />
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={muted ? 'Unmute' : 'Mute'}
                  tabIndex={bottomVisible ? 0 : -1}
                  className="shrink-0 p-1.5 text-white/80 transition-colors hover:text-white sm:p-2"
                >
                  {muted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={muted ? 0 : volume}
                  onChange={(e) => handleVolume(Number(e.target.value))}
                  aria-label="Volume"
                  tabIndex={bottomVisible ? 0 : -1}
                  className="hidden h-1 w-14 cursor-pointer accent-white min-[480px]:block sm:w-16 md:w-20"
                />
                <div className="min-w-0 flex-1" />
                {/* Player-only autoplay: when ON, ENDED advances to the next
                    unseen video in the stack instead of closing. */}
                <button
                  type="button"
                  onClick={handleToggleAutoplay}
                  role="switch"
                  aria-checked={autoplayNext}
                  aria-label={autoplayNext ? 'Autoplay next on' : 'Autoplay next off'}
                  title={autoplayNext
                    ? (nextTitle ? `Autoplay ON — next: ${nextTitle}` : 'Autoplay ON — plays the next unseen video automatically')
                    : 'Autoplay OFF — turn on to play the next unseen video automatically'}
                  tabIndex={bottomVisible ? 0 : -1}
                  className={`flex shrink-0 items-center gap-1.5 p-1.5 transition-colors hover:text-white sm:p-2 ${autoplayNext ? 'text-white' : 'text-white/50'}`}
                >
                  <span className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${autoplayNext ? 'bg-primary' : 'bg-white/20'}`}>
                    <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${autoplayNext ? 'left-3.5' : 'left-0.5'}`} />
                  </span>
                  <span className="hidden text-[11px] font-black uppercase tracking-widest min-[540px]:inline">
                    Auto
                  </span>
                </button>
                <button
                  type="button"
                  onClick={toggleCaptions}
                  aria-label="Toggle captions"
                  aria-pressed={captionsOn}
                  title="Captions"
                  tabIndex={bottomVisible ? 0 : -1}
                  className={`shrink-0 p-1.5 transition-colors hover:text-white sm:p-2 ${captionsOn ? 'text-white' : 'text-white/50'}`}
                >
                  <Subtitles size={18} />
                </button>
                <button
                  type="button"
                  onClick={() => openSettingsTab('speed')}
                  aria-label="Playback speed"
                  aria-expanded={showSettings && settingsTab === 'speed'}
                  title="Speed (+ / - steps of 0.10)"
                  tabIndex={bottomVisible ? 0 : -1}
                  className={`flex shrink-0 items-center gap-1 p-1.5 transition-colors hover:text-white sm:p-2 ${showSettings && settingsTab === 'speed' ? 'text-white' : 'text-white/70'}`}
                >
                  <Gauge size={18} />
                  <span className="min-w-6 text-left text-[11px] font-black tabular-nums">
                    {isHolding2x ? '2x' : `${speed}x`}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => openSettingsTab('quality')}
                  aria-label="Video quality settings"
                  aria-expanded={showSettings && settingsTab === 'quality'}
                  title={actualQuality ? `Quality: ${qualityLabel(actualQuality)} · Target: ${qualityLabel(qualityPref)}` : `Target Quality: ${qualityLabel(qualityPref)}`}
                  tabIndex={bottomVisible ? 0 : -1}
                  className={`flex shrink-0 items-center gap-1 p-1.5 transition-colors hover:text-white sm:p-2 ${showSettings && settingsTab === 'quality' ? 'text-white' : 'text-white/70'}`}
                >
                  <MonitorPlay size={18} />
                  <span className="hidden text-[11px] font-black min-[520px]:inline">
                    {actualQuality ? qualityLabel(actualQuality) : (qualityPref !== 'auto' ? qualityLabel(qualityPref) : 'Auto')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleToggleAmbient}
                  aria-label={ambientMode ? 'Turn off ambient glow' : 'Turn on ambient glow'}
                  title={ambientMode ? 'Ambient Mode: ON (Click to turn off)' : 'Ambient Mode: OFF (Click to turn on)'}
                  tabIndex={bottomVisible ? 0 : -1}
                  className={`flex shrink-0 items-center gap-1 p-1.5 transition-all rounded-lg sm:p-2 ${
                    ambientMode
                      ? 'text-sky-400 hover:text-sky-300 drop-shadow-[0_0_6px_rgba(56,189,248,0.5)]'
                      : 'text-white/70 hover:text-white'
                  }`}
                >
                  <Sparkles size={18} className={ambientMode ? 'animate-pulse' : ''} />
                  <span className="hidden text-[11px] font-black min-[640px]:inline">
                    Ambient
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleTogglePiP}
                  aria-label={isPiPActive ? "Exit mini player (i / p)" : "Mini player (i / p) — float over other apps"}
                  title="Mini player (i / p) — float over other apps while you multitask"
                  tabIndex={bottomVisible ? 0 : -1}
                  className={`shrink-0 p-1.5 transition-colors sm:p-2 ${isPiPActive ? 'text-primary' : 'text-white/80 hover:text-white'}`}
                >
                  <PictureInPicture2 size={18} />
                </button>
                <button
                  type="button"
                  onClick={toggleFullscreen}
                  aria-label={fsActive ? 'Exit fullscreen' : 'Fullscreen'}
                  title="Fullscreen (f)"
                  tabIndex={bottomVisible ? 0 : -1}
                  className="shrink-0 p-1.5 text-white/80 transition-colors hover:text-white sm:p-2"
                >
                  {fsActive ? <Minimize size={18} /> : <Maximize size={18} />}
                </button>
              </div>
            </div>

            {/* Sponsor skip toast (overlay, above bottom bar). */}
            {skipToast && (
              <div className="pointer-events-none absolute inset-x-0 bottom-24 z-40 flex justify-center px-4">
                <span className="inline-flex items-center gap-2 border border-amber-300/30 bg-black/85 px-4 py-2 text-[11px] font-bold uppercase tracking-widest text-amber-200 shadow-2xl">
                  <Zap size={12} /> {skipToast.text}
                </span>
              </div>
            )}

            {/* Speed / quality toast (overlay, above bottom bar). */}
            {!skipToast && speedToast && (
              <div className="pointer-events-none absolute inset-x-0 bottom-24 z-40 flex justify-center px-4">
                <span className="inline-flex items-center gap-2 border border-white/15 bg-black/85 px-4 py-2 text-[11px] font-bold uppercase tracking-widest text-white shadow-2xl">
                  <Gauge size={12} /> {speedToast.text}
                </span>
              </div>
            )}
          </div>
            </div>

          {/* Video Meta Info (Title, Channel, Actions, Sections) below the Player */}
          {theaterUiVisible && (
              <div className={`relative ${subscribePopoverOpen ? 'z-50' : 'z-20'} space-y-4 pt-1 transition-opacity duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                isMinimized || fsActive ? 'opacity-0 pointer-events-none' : 'opacity-100'
              }`}>
                <h1 className="text-lg sm:text-xl lg:text-2xl font-bold text-white leading-snug tracking-tight">
                  {video.title}
                </h1>

                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
                  <div className="flex items-center gap-3">
                    <ChannelAvatar title={video.channelTitle} avatarUrl={video.channelAvatarUrl} sizeClass="h-11 w-11" />
                    <div>
                      <p className="text-base font-bold text-white">
                        {video.channelTitle}
                      </p>
                      <div className={`relative inline-flex items-center gap-2 mt-0.5 ${subscribePopoverOpen ? 'z-50' : ''}`}>
                        {displayChannelHandle && (
                          <span className="text-xs font-medium text-white/50">
                            {displayChannelHandle}
                          </span>
                        )}
                        {!onSubscribeChannel ? (
                          anyResolvedSubscribed ? (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400">
                              <Check size={12} strokeWidth={2.5} />
                              <span>Subscribed</span>
                            </span>
                          ) : null
                        ) : (
                          <div className="relative inline-flex items-center">
                            <button
                              ref={subscribeBtnRef}
                              type="button"
                              onClick={() => {
                                setSubscribeError(null)
                                setConfirmUnsubChannelId(null)
                                setSubscribePopoverOpen((prev) => !prev)
                              }}
                              aria-expanded={subscribePopoverOpen}
                              className={anyResolvedSubscribed
                                ? 'inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 hover:bg-emerald-500/25 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300 shadow-sm transition-all hover:scale-105 active:scale-95'
                                : 'inline-flex items-center gap-1 rounded-full bg-red-600 hover:bg-red-500 px-2.5 py-0.5 text-[11px] font-bold text-white shadow-md transition-transform hover:scale-105 active:scale-95'
                              }
                            >
                              {anyResolvedSubscribed ? (
                                <>
                                  <Check size={11} strokeWidth={2.5} />
                                  <span>
                                    {resolvedWithId.length > 1 && subscribedCollabCount < resolvedWithId.length
                                      ? `Subscribed (${subscribedCollabCount}/${resolvedWithId.length})`
                                      : 'Subscribed'}
                                  </span>
                                  <ChevronDown size={11} className={`transition-transform duration-150 ${subscribePopoverOpen ? 'rotate-180' : ''}`} />
                                </>
                              ) : (
                                <>
                                  <Plus size={11} strokeWidth={2.5} /> Subscribe
                                </>
                              )}
                            </button>

                            {subscribePopoverOpen && (
                              <div
                                ref={subscribePopoverRef}
                                onClick={(e) => e.stopPropagation()}
                                className="absolute bottom-full left-0 mb-2 z-[70] w-80 overflow-hidden rounded-2xl border border-white/15 bg-[#161822] p-3 shadow-[0_16px_40px_rgba(0,0,0,0.85)] animate-in fade-in zoom-in-95 duration-150 pointer-events-auto"
                              >
                                {resolvedChannels.length > 1 && (
                                  <div className="mb-2.5 pb-2.5 border-b border-white/[0.08]">
                                    <div className="flex items-center justify-between px-1 pb-1.5">
                                      <span className="text-[10px] font-black uppercase tracking-wider text-white/50">
                                        Collaborating Channels
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => setSubscribePopoverOpen(false)}
                                        aria-label="Close"
                                        className="rounded-full p-1 text-white/40 hover:bg-white/10 hover:text-white transition-colors shrink-0"
                                      >
                                        <X size={12} />
                                      </button>
                                    </div>
                                    <div className="max-h-40 overflow-y-auto space-y-1 scrollbar-hide">
                                      {resolvedChannels.map((ch) => {
                                        const chSubscribed = isSingleChannelSub(ch.channelId)
                                        const isSelected = activeSubscribeChannel?.channelId === ch.channelId
                                        return (
                                          <button
                                            key={ch.channelId}
                                            type="button"
                                            onClick={() => {
                                              setSubscribeError(null)
                                              setConfirmUnsubChannelId(null)
                                              setSelectedSubscribeChannelId(ch.channelId)
                                            }}
                                            className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-xl text-left transition-all ${
                                              isSelected
                                                ? chSubscribed
                                                  ? 'bg-emerald-500/15 text-white ring-1 ring-emerald-400/50'
                                                  : 'bg-white/12 text-white ring-1 ring-white/25'
                                                : chSubscribed
                                                  ? 'bg-emerald-500/[0.06] text-emerald-200 hover:bg-emerald-500/12'
                                                  : 'text-white/75 hover:bg-white/[0.07] hover:text-white'
                                            }`}
                                          >
                                            <ChannelAvatar title={ch.title} avatarUrl={ch.avatarUrl} sizeClass="h-6 w-6" />
                                            <div className="min-w-0 flex-1">
                                              <div className="truncate text-xs font-semibold leading-tight">{ch.title}</div>
                                              {ch.handle && (
                                                <div className="truncate text-[10px] text-white/45">{ch.handle}</div>
                                              )}
                                            </div>
                                            {chSubscribed ? (
                                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300 shrink-0">
                                                <Check size={10} strokeWidth={2.5} /> Subscribed
                                              </span>
                                            ) : isSelected ? (
                                              <span className="h-2 w-2 rounded-full bg-red-500 shrink-0" />
                                            ) : null}
                                          </button>
                                        )
                                      })}
                                    </div>
                                  </div>
                                )}

                                {(() => {
                                  const activeIsSubscribed = isSingleChannelSub(activeSubscribeChannel?.channelId)
                                  const activeCategoryIds = getChannelCategoryIds(activeSubscribeChannel?.channelId)
                                  const confirmingUnsub = Boolean(activeSubscribeChannel?.channelId && confirmUnsubChannelId === activeSubscribeChannel.channelId)
                                  const isCollab = resolvedChannels.length > 1
                                  return (
                                    <>
                                      <div className="flex items-start justify-between px-1 pb-2 border-b border-white/[0.08] mb-1.5 gap-2">
                                        <div className="min-w-0">
                                          <div className="text-xs font-bold text-white truncate">
                                            {activeIsSubscribed
                                              ? (isCollab && activeSubscribeChannel?.title
                                                  ? activeSubscribeChannel.title
                                                  : 'Categories')
                                              : (isCollab && activeSubscribeChannel?.title
                                                  ? `Subscribe to ${activeSubscribeChannel.title}`
                                                  : 'Subscribe')}
                                          </div>
                                          <div className="text-[11px] text-white/50 mt-0.5">
                                            {activeIsSubscribed
                                              ? 'Toggle categories or unsubscribe'
                                              : 'Pick a category'}
                                          </div>
                                        </div>
                                        {!isCollab && (
                                          <button
                                            type="button"
                                            onClick={() => setSubscribePopoverOpen(false)}
                                            aria-label="Close"
                                            className="rounded-full p-1 text-white/40 hover:bg-white/10 hover:text-white transition-colors shrink-0"
                                          >
                                            <X size={12} />
                                          </button>
                                        )}
                                      </div>

                                      {subscribeError && (
                                        <div className="mb-1.5 rounded-lg border border-red-500/30 bg-red-500/15 px-2.5 py-1.5 text-[11px] font-medium text-red-200">
                                          {subscribeError}
                                        </div>
                                      )}

                                      <div className="max-h-52 overflow-y-auto space-y-1 pr-0.5 scrollbar-hide">
                                        {categories && categories.length > 0 ? (
                                          categories.map((cat) => {
                                            const isBusy = subscribingCatId === cat.id
                                            const isInCat = activeIsSubscribed && activeCategoryIds.includes(cat.id)
                                            return (
                                              <button
                                                key={cat.id}
                                                type="button"
                                                disabled={subscribingCatId !== null || creatingCat || unsubscribingChannel}
                                                onClick={() => void handleSelectSubscribeCategory(cat.id)}
                                                className={`w-full flex items-center gap-2.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all text-left group ${
                                                  isBusy
                                                    ? 'bg-red-600/25 text-white'
                                                    : isInCat
                                                      ? 'bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                                                      : 'text-white/85 hover:bg-white/[0.08] hover:text-white'
                                                }`}
                                              >
                                                <span
                                                  className={`h-2.5 w-2.5 rounded-full shrink-0 ${categoryDot(cat.color)}`}
                                                />
                                                <span className="truncate flex-1 font-medium">{cat.name}</span>
                                                {isBusy ? (
                                                  <Loader2 size={12} className="animate-spin text-red-400 shrink-0" />
                                                ) : isInCat ? (
                                                  <Check size={12} className="text-emerald-400 shrink-0" />
                                                ) : (
                                                  <Plus size={12} className="opacity-0 group-hover:opacity-100 text-white/60 shrink-0 transition-opacity" />
                                                )}
                                              </button>
                                            )
                                          })
                                        ) : (
                                          <div className="p-3 text-center text-xs text-white/40">
                                            No categories yet — create one below
                                          </div>
                                        )}
                                      </div>

                                      {showNewCatInput ? (
                                        <form onSubmit={handleCreateAndSubscribeCategory} className="mt-2 pt-2 border-t border-white/[0.08] flex items-center gap-1.5">
                                          <input
                                            type="text"
                                            autoFocus
                                            value={newCatName}
                                            onChange={(e) => setNewCatName(e.target.value)}
                                            placeholder="New category..."
                                            className="min-w-0 flex-1 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-xs text-white placeholder-white/30 focus:border-red-500 focus:outline-none"
                                          />
                                          <button
                                            type="submit"
                                            disabled={!newCatName.trim() || creatingCat}
                                            className="rounded-lg bg-red-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-red-500 disabled:opacity-40"
                                          >
                                            {creatingCat ? <Loader2 size={11} className="animate-spin" /> : 'Add'}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => { setShowNewCatInput(false); setNewCatName('') }}
                                            className="rounded-lg p-1 text-white/40 hover:text-white"
                                          >
                                            <X size={12} />
                                          </button>
                                        </form>
                                      ) : (
                                        <div className="mt-1.5 pt-1.5 border-t border-white/[0.08] space-y-1">
                                          <button
                                            type="button"
                                            onClick={() => setShowNewCatInput(true)}
                                            className="w-full flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-bold text-white/45 hover:text-white/85 hover:bg-white/5 transition-colors"
                                          >
                                            <FolderPlus size={12} />
                                            <span>+ Create category</span>
                                          </button>

                                          {activeIsSubscribed && activeSubscribeChannel?.channelId && onUnsubscribeChannel && (
                                            <button
                                              type="button"
                                              disabled={unsubscribingChannel || subscribingCatId !== null}
                                              onClick={() => void handleUnsubscribeActiveChannel()}
                                              className={`w-full flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-bold transition-colors ${
                                                confirmingUnsub
                                                  ? 'bg-red-600/25 text-red-200 ring-1 ring-red-500/40 hover:bg-red-600/35'
                                                  : 'text-red-400/85 hover:text-red-300 hover:bg-red-500/10'
                                              }`}
                                            >
                                              <span className="inline-flex items-center gap-1.5">
                                                {unsubscribingChannel ? (
                                                  <Loader2 size={12} className="animate-spin" />
                                                ) : (
                                                  <Trash2 size={12} />
                                                )}
                                                <span>
                                                  {confirmingUnsub
                                                    ? `Confirm unsubscribe${resolvedChannels.length > 1 && activeSubscribeChannel?.title ? ` (${activeSubscribeChannel.title})` : ''}?`
                                                    : `Unsubscribe${resolvedChannels.length > 1 && activeSubscribeChannel?.title ? ` ${activeSubscribeChannel.title}` : ''}`}
                                                </span>
                                              </span>
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </>
                                  )
                                })()}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleMarkWatched}
                      title={hasNext ? (nextTitle ? `Mark watched & play next: ${nextTitle}` : 'Mark watched & play next') : (video.seen ? 'Watched' : 'Mark watched')}
                      className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2 text-xs font-bold transition-all ${
                        video.seen
                          ? 'border-primary/40 bg-primary/20 text-primary shadow-sm shadow-primary/20 hover:bg-primary/30 hover:border-primary/60'
                          : 'border-white/10 bg-white/5 text-white hover:border-white/20 hover:bg-white/10'
                      }`}
                    >
                      <Check size={15} strokeWidth={video.seen ? 3 : 2} />
                      {video.seen ? 'Watched' : 'Mark Watched'}
                    </button>
                    {hasNext && (
                      <button
                        type="button"
                        onClick={handleManualNext}
                        title={nextTitle ? `Next: ${nextTitle}` : 'Next video'}
                        className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-bold text-white/80 transition-colors hover:border-white/20 hover:bg-white/10 hover:text-white"
                      >
                        <SkipForward size={14} /> Next
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={openOnYouTube}
                      title="Open on YouTube"
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 p-2 text-white/70 transition-colors hover:border-white/20 hover:bg-white/10 hover:text-white"
                    >
                      <ExternalLink size={15} />
                    </button>
                  </div>
                </div>

                {/* Video Views & Upload Date stats row */}
                <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-white/80">
                  <span className="font-bold text-white">
                    {video.views ? formatViews(video.views) : 'Subscribed upload'}
                  </span>
                  <span className="text-white/30">•</span>
                  <span>{publishedAgo ? `${publishedAgo} ago` : 'Uploaded'} ({formatPublishedExact(video.publishedAt)})</span>
                </div>

                {/* Collapsible Sections (Chapters, Segments, About) */}
                <div className="space-y-3 pt-1">
                  {chapters.length > 0 && (
                    <section aria-label="Chapters" className="rounded-xl border border-white/10 bg-[#12131a]/90 backdrop-blur-md p-3.5 shadow-lg">
                      <div className="flex w-full items-center justify-between">
                        <button
                          type="button"
                          onClick={() => setChaptersOpen((v) => !v)}
                          aria-expanded={chaptersOpen}
                          className="flex items-center gap-2 text-left text-xs font-black uppercase tracking-wider text-white/90 transition-colors hover:text-white"
                        >
                          <ListVideo size={14} /> Chapters ({chapters.length})
                          {activeChapterIndex >= 0 && chapters[activeChapterIndex] && (
                            <span className="text-primary font-bold normal-case text-xs">
                              · {chapters[activeChapterIndex].title}
                            </span>
                          )}
                          <ChevronDown size={14} className={`transition-transform ${chaptersOpen ? '' : '-rotate-90'}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSidebarTab('chapters')
                            handleToggleSidepanel(true)
                          }}
                          className="text-[10px] font-bold text-primary hover:text-primary/80 transition-colors hover:underline"
                        >
                          Sidepanel →
                        </button>
                      </div>
                      {chaptersOpen && (
                        <div ref={detailsChaptersContainerRef} className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-60 overflow-y-auto pr-1">
                          {chapters.map((chapter, index) => (
                            <button
                              key={`${chapter.start}-${index}`}
                              ref={index === activeChapterIndex ? activeDetailsChapterRef : null}
                              type="button"
                              onClick={() => handleBarSeek(chapter.start)}
                              className={`flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                                index === activeChapterIndex
                                  ? 'bg-primary/20 text-white font-bold border border-primary/40'
                                  : 'text-white/70 hover:bg-white/5 hover:text-white'
                              }`}
                            >
                              <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-white/80">
                                {formatChapterTime(chapter.start)}
                              </span>
                              <span className="min-w-0 flex-1 truncate">{chapter.title}</span>
                              {index === activeChapterIndex && <Play size={10} fill="currentColor" className="text-primary shrink-0" />}
                            </button>
                          ))}
                        </div>
                      )}
                    </section>
                  )}

                  {sponsorSegments.length > 0 && (
                    <section aria-label="In-video segments" className="rounded-xl border border-amber-300/30 bg-[#161412]/90 backdrop-blur-md p-3.5 shadow-lg">
                      <div className="flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => setSegmentsOpen((v) => !v)}
                          className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-amber-300"
                        >
                          <Zap size={14} /> SponsorBlock Segments ({sponsorSegments.length})
                          <ChevronDown size={14} className={`transition-transform ${segmentsOpen ? '' : '-rotate-90'}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setSkipSponsors((v) => !v)}
                          className={`rounded-lg px-2.5 py-1 text-[10px] font-black uppercase tracking-widest transition-colors ${
                            skipSponsors ? 'bg-amber-300 text-black' : 'bg-white/10 text-white/70 hover:text-white'
                          }`}
                        >
                          {skipSponsors ? 'Auto-skip on' : 'Auto-skip off'}
                        </button>
                      </div>
                      {segmentsOpen && (
                        <div className="mt-2 space-y-1">
                          {sponsorSegments.map((seg, index) => (
                            <button
                              key={`${seg.start}-${seg.end}-${index}`}
                              type="button"
                              onClick={() => handleBarSeek(seg.start)}
                              className="flex w-full items-center justify-between rounded-lg px-2 py-1 text-left text-xs font-medium text-white/70 hover:bg-white/5 hover:text-white"
                            >
                              <span className="truncate">{sponsorLabel(seg.category)}</span>
                              <span className="shrink-0 tabular-nums text-white/50">
                                {formatChapterTime(seg.start)} → {formatChapterTime(seg.end)}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </section>
                  )}

                  <section aria-label="Description" className="rounded-xl border border-white/10 bg-[#12131a]/90 backdrop-blur-md p-3.5 shadow-lg">
                    <button
                      type="button"
                      onClick={() => setDescriptionOpen((v) => !v)}
                      className="flex w-full items-center justify-between text-left text-xs font-black uppercase tracking-wider text-white/90 hover:text-white"
                    >
                      <span className="flex items-center gap-2">
                        <FileText size={14} /> About / Description
                      </span>
                      <ChevronDown size={14} className={`transition-transform ${descriptionOpen ? '' : '-rotate-90'}`} />
                    </button>
                    {descriptionOpen && (
                      <div className="mt-3 whitespace-pre-wrap break-words text-xs leading-relaxed text-white/85 max-h-72 overflow-y-auto">
                        {currentDescription ? (
                          descParts.map((part, i) => {
                            if (part.kind === 'newline') return <br key={i} />
                            if (part.kind === 'timestamp') {
                              return (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() => handleBarSeek(part.seconds ?? 0)}
                                  className="font-bold text-sky-400 hover:underline"
                                >
                                  {part.text}
                                </button>
                              )
                            }
                            if (part.kind === 'url') {
                              return (
                                <a
                                  key={i}
                                  href={part.text}
                                  onClick={(e) => { e.preventDefault(); window.api.openWebPopup(part.text) }}
                                  className="break-all text-sky-400 hover:underline"
                                >
                                  {part.text}
                                </a>
                              )
                            }
                            return <span key={i}>{part.text}</span>
                          })
                        ) : (
                          <p className="text-white/40">No description available.</p>
                        )}
                      </div>
                    )}
                  </section>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ── SIDEBAR (Up Next in Category Queue & Comments) ── */}
        {theaterUiVisible && (
          <aside
            className={`group/sidepanel relative flex shrink-0 flex-col border-white/[0.08] ${isSidepanelTransitioning ? 'bg-[#0c0d12]' : 'bg-[#0c0d12]/95'} lg:h-full lg:min-h-0 transition-[width,opacity] duration-500 ease-[cubic-bezier(0.4,0,0.2,1)] will-change-[width,opacity] ${
              isSidepanelExpanded
                ? 'w-full border-t lg:w-[380px] lg:border-l lg:border-t-0 xl:w-[420px] opacity-100'
                : 'w-0 lg:w-0 xl:w-0 opacity-0 overflow-hidden pointer-events-none border-l-0 lg:flex'
            } ${isMinimized || fsActive ? 'opacity-0 pointer-events-none' : ''}`}
          >
            {/* Floating Collapse Button on Left Border (Consistent with MyCinema sidebar) */}
            <button
              type="button"
              onClick={() => handleToggleSidepanel(false)}
              className="absolute -left-3.5 top-9 z-50 hidden lg:flex h-7 w-7 items-center justify-center rounded-full bg-[#121620] border border-white/10 text-white/70 shadow-xl opacity-0 translate-x-2 pointer-events-none group-hover/sidepanel:opacity-100 group-hover/sidepanel:translate-x-0 group-hover/sidepanel:pointer-events-auto hover:text-primary hover:border-primary/50 hover:bg-primary/20 hover:scale-110 transition-all duration-300"
              title="Collapse Sidepanel"
            >
              <ChevronRight size={16} strokeWidth={2.5} />
            </button>

            {/* Stable inner container to prevent text reflow during width collapse transition */}
            <div className="w-full lg:w-[380px] xl:w-[420px] h-full flex flex-col min-h-0 shrink-0">
              {/* Sidebar Header */}
              <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] p-3 sm:p-3.5 gap-2">
                <div className="min-w-0 pr-1">
                  <h3 className="truncate text-sm font-black text-white">
                    {sidebarTab === 'queue'
                      ? `Up Next in ${categoryName || 'All'}`
                      : sidebarTab === 'chapters'
                        ? 'Video Chapters'
                        : 'Discussion'}
                  </h3>
                  <p className="text-[11px] font-semibold text-white/40 truncate">
                    {sidebarTab === 'queue'
                      ? `${remainingCount} unseen ${remainingCount === 1 ? 'video' : 'videos'} remaining`
                      : sidebarTab === 'chapters'
                        ? (chapters.length > 0
                            ? (activeChapterIndex >= 0 && chapters[activeChapterIndex]
                                ? `Current: ${chapters[activeChapterIndex].title}`
                                : 'Timestamped sections')
                            : 'No chapters available')
                        : 'Viewer comments'}
                  </p>
                </div>

                {/* Quick Tab Switcher & Collapse Button */}
                <div className="flex shrink-0 items-center gap-1.5">
                  <div className="flex shrink-0 items-center gap-0.5 bg-white/[0.04] p-0.5 rounded-xl border border-white/[0.08]">
                    <button
                      type="button"
                      onClick={() => setSidebarTab('queue')}
                      className={`rounded-lg px-2 py-1 text-[11px] font-bold transition-all ${
                        sidebarTab === 'queue'
                          ? 'bg-primary text-white shadow shadow-primary/40'
                          : 'text-white/50 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      Queue
                    </button>
                    <button
                      type="button"
                      onClick={() => setSidebarTab('chapters')}
                      className={`rounded-lg px-2 py-1 text-[11px] font-bold transition-all ${
                        sidebarTab === 'chapters'
                          ? 'bg-primary text-white shadow shadow-primary/40'
                          : 'text-white/50 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      Chapters
                    </button>
                    <button
                      type="button"
                      onClick={() => setSidebarTab('comments')}
                      className={`rounded-lg px-2 py-1 text-[11px] font-bold transition-all ${
                        sidebarTab === 'comments'
                          ? 'bg-primary text-white shadow shadow-primary/40'
                          : 'text-white/50 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      Comments
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleToggleSidepanel(false)}
                    title="Collapse Sidepanel"
                    className="hidden lg:flex h-7 w-7 items-center justify-center rounded-lg text-white/40 hover:bg-white/10 hover:text-white transition-colors"
                  >
                    <ChevronRight size={14} strokeWidth={2.5} />
                  </button>
                </div>
              </div>

            {/* Sidebar Body */}
            <div ref={sidebarBodyRef} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-3 space-y-2">
              {sidebarTab === 'queue' && (
                <>
                  <div className="flex items-center justify-between pb-2 mb-1 border-b border-white/[0.06]">
                    <span className="text-[11px] font-bold text-white/50">
                      {isSearchQueue ? `Search Queue (${queueItems.length})` : 'Upload Order'}
                    </span>
                    {isSearchQueue ? (
                      <span className="rounded-md bg-white/[0.04] px-2 py-0.5 text-[10px] font-bold text-white/40 border border-white/[0.08]">
                        Relevance
                      </span>
                    ) : (
                      <div className="flex items-center gap-0.5 bg-white/[0.04] p-0.5 rounded-lg border border-white/[0.08]">
                        <button
                          type="button"
                          onClick={() => onToggleSortOrder ? onToggleSortOrder('newest') : null}
                          title="Queue order: Newest uploads first"
                          className={`flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold transition-all ${
                            sortOrder === 'newest'
                              ? 'bg-primary text-white shadow shadow-primary/40'
                              : 'text-white/40 hover:bg-white/5 hover:text-white'
                          }`}
                        >
                          <ArrowDownWideNarrow size={11} />
                          <span>Newest</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleSortOrder ? onToggleSortOrder('oldest') : null}
                          title="Queue order: Oldest uploads first (chronological order)"
                          className={`flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold transition-all ${
                            sortOrder === 'oldest'
                              ? 'bg-primary text-white shadow shadow-primary/40'
                              : 'text-white/40 hover:bg-white/5 hover:text-white'
                          }`}
                        >
                          <ArrowUpNarrowWide size={11} />
                          <span>Oldest</span>
                        </button>
                      </div>
                    )}
                  </div>
                  {queueItems.length > 0 ? (
                    queueItems.map((item) => (
                      <QueueCard
                        key={item.videoId}
                        video={item}
                        isCurrent={item.videoId === video.videoId}
                        onSelect={handleSelectQueueVideo}
                        onToggleSeen={handleToggleQueueSeen}
                      />
                    ))
                  ) : (
                    <div className="flex flex-col items-center justify-center py-16 text-center">
                      <p className="text-xs font-bold text-white/40">
                        {queueSearch ? `No videos matching “${queueSearch}”` : 'No upcoming videos in this queue'}
                      </p>
                    </div>
                  )}
                </>
              )}

              {sidebarTab === 'chapters' && (
                chapters.length > 0 ? (
                  <div className="space-y-1.5">
                    {chapters.map((chapter, index) => {
                      const isActive = index === activeChapterIndex
                      const nextChapter = chapters[index + 1]
                      const chapterDuration = nextChapter
                        ? nextChapter.start - chapter.start
                        : (duration ? duration - chapter.start : null)

                      return (
                        <button
                          key={`${chapter.start}-${index}`}
                          ref={isActive ? activeSidebarChapterRef : null}
                          type="button"
                          onClick={() => handleBarSeek(chapter.start)}
                          className={`group/chap flex w-full items-center gap-3 rounded-xl border p-2.5 text-left transition-all ${
                            isActive
                              ? 'border-primary/50 bg-primary/15 text-white shadow-lg shadow-primary/10'
                              : 'border-white/[0.06] bg-white/[0.02] text-white/70 hover:border-white/20 hover:bg-white/[0.06] hover:text-white'
                          }`}
                        >
                          <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                            isActive ? 'bg-primary text-white' : 'bg-white/10 text-white/60 group-hover/chap:bg-white/20 group-hover/chap:text-white'
                          }`}>
                            {isActive ? (
                              <Play size={12} fill="currentColor" className="animate-pulse" />
                            ) : (
                              <span className="text-[10px] font-bold tabular-nums">#{index + 1}</span>
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <p className={`truncate text-xs ${isActive ? 'font-black text-white' : 'font-bold'}`}>
                              {chapter.title}
                            </p>
                            <div className="mt-0.5 flex items-center gap-2 text-[10px] font-semibold text-white/40">
                              <span className="font-mono text-white/70">{formatChapterTime(chapter.start)}</span>
                              {chapterDuration && chapterDuration > 0 && (
                                <>
                                  <span>•</span>
                                  <span>{formatDuration(chapterDuration)}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center py-16 text-center px-4">
                    <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-white/5 text-white/30 mb-3">
                      <ListVideo size={20} />
                    </div>
                    <p className="text-xs font-bold text-white/60">No chapters found</p>
                    <p className="mt-1 text-[11px] text-white/30 max-w-xs">
                      This video does not have timestamped chapters in its description.
                    </p>
                  </div>
                )
              )}

              {sidebarTab === 'comments' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between pb-2 border-b border-white/[0.06]">
                    <span className="text-xs font-bold text-white/70">
                      Comments
                    </span>
                    <div className="flex items-center gap-1">
                      {(['top', 'new'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setCommentsSort(mode)}
                          className={`rounded px-2 py-0.5 text-[10px] font-black uppercase tracking-wider ${
                            commentsSort === mode ? 'bg-white/15 text-white' : 'text-white/35 hover:text-white'
                          }`}
                        >
                          {mode === 'top' ? 'Top' : 'New'}
                        </button>
                      ))}
                    </div>
                  </div>

                  {commentsLoading ? (
                    <span className="flex items-center gap-2 px-1 py-4 text-xs font-semibold text-white/40">
                      <Loader2 size={14} className="animate-spin" /> Loading comments…
                    </span>
                  ) : commentsDisabled ? (
                    <p className="px-1 py-4 text-xs text-white/30">Comments are turned off for this video.</p>
                  ) : commentsError && comments.length === 0 ? (
                    <div className="px-1 py-4">
                      <p className="text-xs text-white/40">{commentsError}</p>
                      <button
                        type="button"
                        onClick={() => {
                          setCommentsError(null)
                          setCommentsLoading(true)
                          window.api.ftGetComments(video.videoId, { sortBy: commentsSort })
                            .then((result) => {
                              if ('error' in result) setCommentsError(result.error || 'Could not load comments')
                              else if (result.disabled) setCommentsDisabled(true)
                              else {
                                setComments(result.comments)
                                setCommentsContinuation(result.continuation)
                                setCommentsCount(result.commentCount)
                              }
                            })
                            .catch((err) => setCommentsError(err?.message || 'Could not load comments'))
                            .finally(() => setCommentsLoading(false))
                        }}
                        className="mt-2 rounded-lg bg-white/10 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-white/15"
                      >
                        Retry
                      </button>
                    </div>
                  ) : comments.length === 0 ? (
                    <p className="px-1 py-4 text-xs text-white/30">No comments yet.</p>
                  ) : (
                    <>
                      <div className="space-y-3">
                        {comments.map((comment, i) => renderComment(comment, `c${i}-${comment.commentId ?? ''}`))}
                      </div>
                      {commentsContinuation && (
                        <button
                          type="button"
                          onClick={loadMoreComments}
                          disabled={commentsLoadingMore}
                          className="mt-2 w-full rounded-lg bg-white/5 px-3 py-2 text-xs font-bold text-white/60 hover:bg-white/10 hover:text-white disabled:opacity-40"
                        >
                          {commentsLoadingMore ? 'Loading…' : 'Load more comments'}
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
            </div>
          </aside>
        )}
      </div>
    </div>,
    document.body,
  )
}

export default FocusTubePlayer
