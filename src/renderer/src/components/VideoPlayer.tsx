import React, { useCallback, useEffect, useRef, useState, useMemo } from 'react'
import { Play, Pause, Rewind, FastForward, X, Maximize, Minimize, Maximize2, Volume2, VolumeX, Subtitles, Music, SkipForward as SkipNext, ArrowLeft, MessageSquareText, AlertTriangle, Check, Monitor, RectangleHorizontal, Crop, FolderOpen, Info, Film, HardDrive, ChevronDown, ChevronUp, ListVideo, Users, Search, Globe, Loader2, Download, RotateCcw, Zap, Sparkles, Wand2, PictureInPicture2, Mic, MicOff, Magnet, Star } from 'lucide-react'
import { Video } from '../types'
import { getMediaUnitIdentity, groupMediaVersions } from '../utils/mediaVersions'
import { getTorrentSourceHealthScore, getTorrentSourceSpeedLabel, isHevcSource } from '../utils/torrentSources'
import { useWatchTogether } from '../hooks/useWatchTogether'
import { WatchTogetherModal } from './WatchTogetherModal'
import AIEnhancementRenderer from './AIEnhancementRenderer'
import { PlayerControls } from './player/PlayerControls'
import { SubtitleOverlay, SUBTITLE_STYLE_KEY, SUBTITLE_FONT_SIZE_KEY, SUBTITLE_POSITION_KEY, type SubtitleStyle } from './player/SubtitleOverlay'
import { VideoStatsOverlay } from './player/VideoStatsOverlay'
import { SubtitleAppearanceGuide } from './FeatureGuides'
import { useAudioBoost, AudioBoostProfile, AudioBoostIntensity, AUDIO_BOOST_PROFILES, AUDIO_BOOST_INTENSITIES } from '../hooks/useAudioBoost'
import { isOnlineProgressEnabled, formatResumeTime, safeGetStreamProgress, safeUpdateStreamProgress, safeFollowSeries, safePrioritizeTempFiles, FOLLOW_TOAST_EVENT } from '../utils/streamResume'
import { useIntroSkip, IntroDbSegment, getIntroDbSegmentKey, getIntroDbSegmentLabel, getIntroDbSegmentAccentClass, INTRODB_SKIP_END_PADDING_SECONDS, INTRODB_AUTO_SKIP_CONFIRMATION_MS } from '../hooks/useIntroSkip'
import {
  SUBTITLE_SYNC_COARSE_STEP_MS,
  SUBTITLE_SYNC_FINE_STEP_MS,
  SUBTITLE_SYNC_MAX_MS,
  SUBTITLE_SYNC_MIN_MS,
  clampSubtitleOffsetMs,
  createSubtitleSyncStorageKey,
  formatSubtitleOffsetMs,
  parseStoredSubtitleOffsetMs,
  resolveSubtitleCue,
  type SubCue
} from '../utils/subtitleSync'
import { useTheme } from '../theme/ThemeContext'
import { MpvMediaAdapter } from '../utils/mpvMediaAdapter'
import {
  SERIES_SUBTITLE_AUTO_LOAD_VALUE,
  buildSubtitleCandidates,
  findMatchingTrackCandidate,
  formatTrackLabel,
  getAudioPrefStorageKey,
  getPreferenceSeriesKey,
  getSeriesSubtitleAutoLoadStorageKey,
  getSubtitlePrefStorageKey,
  isStoredTrackPreferenceOff,
  resolveRestoredSubtitleId,
  serializeTrackPreference,
} from '../utils/trackPreferences'

const isTorrentStreamPath = (filePath?: string | null) => Boolean(filePath?.startsWith('torrent://'))
const isOnlineStreamPath = (filePath?: string | null) =>
  Boolean(filePath && (filePath.startsWith('torrent://') || /^https?:\/\//i.test(filePath)))
const getVideoSourceUrl = (filePath: string) => (
  isTorrentStreamPath(filePath) ? filePath : `media://file/${encodeURIComponent(filePath)}`
)
const getMagnetInfoHash = (magnet?: string | null) => {
  if (!magnet) return null
  const match = magnet.match(/btih:([a-zA-Z0-9]+)/i)
  return match ? match[1].toLowerCase() : null
}
const hasSourceEpisodeMarker = (source: any) => (
  typeof source.parsedEpisode === 'number' ||
  /\bs\d{1,2}[\s._-]*e(?:p)?[\s._-]*\d{1,3}\b/i.test(source.title || '') ||
  /\b\d{1,2}x\d{1,3}\b/i.test(source.title || '') ||
  /\b(?:episode|ep)[\s._-]*\d{1,3}\b/i.test(source.title || '')
)
const isSourceSeasonPack = (source: any) => Boolean(source.isSeasonPack) && !hasSourceEpisodeMarker(source)
const sortTorrentEpisodes = <T extends { season?: number | null; episode?: number | null; fileName?: string; name?: string; index: number }>(
  a: T,
  b: T
) => {
  const sa = a.season ?? 1
  const sb = b.season ?? 1
  if (sa !== sb) return sa - sb
  if (a.episode != null && b.episode != null && a.episode !== b.episode) {
    return a.episode - b.episode
  }
  if (a.episode != null && b.episode == null) return -1
  if (a.episode == null && b.episode != null) return 1
  const nameA = a.fileName || a.name || ''
  const nameB = b.fileName || b.name || ''
  const comp = nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' })
  if (comp !== 0) return comp
  return a.index - b.index
}
// ── Online stream resume identity (source-agnostic, TMDB-keyed) ─────────────
const getStreamResumeIdentity = (video: Video) => {
  if (!video.tmdb_id || (video.type !== 'movie' && video.type !== 'series')) return null
  return {
    tmdb_id: video.tmdb_id,
    media_type: video.type,
    season: video.type === 'series' ? (video.season ?? null) : null,
    episode: video.type === 'series' ? (video.episode ?? null) : null
  }
}
const buildStreamResumeSnapshot = (video: Video) => {
  const title = video.type === 'series' && (video as any).series_name
    ? (video as any).series_name
    : video.title
  return {
    title,
    poster_path: video.poster_path || null,
    backdrop_path: video.backdrop_path || null,
    overview: video.overview || null,
    release_year: video.release_year ?? null
  }
}
const getArtworkUrl = (artworkPath?: string | null, remoteSize: 'w342' | 'w780' | 'w1280' | 'original' = 'w780') => {
  if (!artworkPath) return null
  if (artworkPath.startsWith('http')) {
    return artworkPath.replace(/\/t\/p\/(w342|w500|w780|w1280|original)\//, `/t/p/${remoteSize}/`)
  }
  return `media://file/${encodeURIComponent(artworkPath)}`
}

interface SeriesSubtitleStatus {
  label: string
  current: number
  total: number
  ready: number
  failed: number
  done: boolean
}

const SUBTITLE_OVERLAY_Z_INDEX = 35
const SEEK_PREVIEW_BUCKET_SECONDS = 5
const SEEK_PREVIEW_DEBOUNCE_MS = 90
const HIGH_SPEED_PERFORMANCE_RATE = 1.5
const HIGH_SPEED_QUALITY_SAMPLE_MS = 1500
const HIGH_SPEED_MIN_FRAME_SAMPLE = 24
const HIGH_SPEED_DROPPED_FRAME_LIMIT = 8
const HIGH_SPEED_DROPPED_FRAME_RATIO = 0.18
const BUFFERING_INDICATOR_DELAY_MS = 450
const DOUBLE_TAP_WINDOW_MS = 300
const ARROW_SEEK_STEP_SECONDS = 10
const SHIFT_ARROW_SEEK_STEP_SECONDS = 3
const SEEK_BAR_WHEEL_STEP_SECONDS = 5
const SEEK_BAR_WHEEL_ACCUM_THRESHOLD = 40
const SEEK_BAR_WHEEL_RESET_MS = 300



// ── VTT Parser (runs once per track selection, no React state) ──────────────
function parseVTTTime(s: string): number {
  const clean = s.split(' ')[0].replace(',', '.')
  const parts = clean.split(':').map(Number)
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return parts[0] * 60 + (parts[1] || 0)
}
function parseVTT(content: string): SubCue[] {
  const cues: SubCue[] = []
  // Normalize Windows CRLF line endings that FFmpeg produces on Windows
  const normalized = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
  const blocks = normalized.split(/\n\s*\n/)
  for (const block of blocks) {
    const lines = block.trim().split('\n')
    if (
      lines.length === 0 ||
      lines[0].startsWith('WEBVTT') ||
      lines[0].startsWith('NOTE') ||
      lines[0].startsWith('STYLE') ||
      lines[0].startsWith('REGION')
    ) continue

    const arrowLine = lines.find(l => l.includes('-->'))
    if (!arrowLine) continue
    const [startStr, endStr] = arrowLine.split('-->').map(s => s.trim().split(/\s+/)[0])
    const start = parseVTTTime(startStr)
    const end = parseVTTTime(endStr)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue

    const textLines = lines.slice(lines.indexOf(arrowLine) + 1).filter(l => l.trim() !== '' && !l.trim().match(/^\d+$/))
    if (textLines.length === 0) continue
    // Strip VTT tags like <c>, <i>, position cues etc.
    const text = textLines
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .trim()
    if (text) cues.push({ start, end, text })
  }
  cues.sort((a, b) => a.start - b.start)
  return cues
}

interface VideoPlayerProps {
  video: Video
  onClose: () => void
  onControlsVisibilityChange?: (visible: boolean) => void
  onStreamChange?: (streamId: string | null) => void
  engine?: 'chromium' | 'mpv'
}

const VideoPlayer: React.FC<VideoPlayerProps> = ({ video, onClose, onControlsVisibilityChange, onStreamChange, engine = 'chromium' }) => {
  const isMpvMode = engine === 'mpv'
  const videoRef = useRef<HTMLVideoElement>(null)
  const mpvAdapterRef = useRef<MpvMediaAdapter | null>(null)
  if (isMpvMode && !mpvAdapterRef.current) {
    mpvAdapterRef.current = new MpvMediaAdapter()
  }
  if (isMpvMode && mpvAdapterRef.current) {
    ;(videoRef as React.MutableRefObject<any>).current = mpvAdapterRef.current
  }
  const { currentAccent, haloDiffusion, haloBreathing, playerAmbilightMode, setPlayerAmbilightMode } = useTheme()
  
  const [isPlaying, setIsPlaying] = useState(false)
  const [mpvSurfaceReady, setMpvSurfaceReady] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [showControls, setShowControls] = useState(true)
  // Playback-finished state: when a standalone video (local file, movie,
  // external file opened from the OS) reaches the end we stay in the player
  // and show a Replay / Close end screen instead of dumping to Home.
  // Series / binge flows auto-advance and never set this.
  const [hasEnded, setHasEnded] = useState(false)

  const [sleepTimerEnd, setSleepTimerEnd] = useState<number | null>(null)
  const [showStats, setShowStats] = useState(false)

  useEffect(() => {
    if (sleepTimerEnd === null) return
    const interval = setInterval(() => {
      if (Date.now() >= sleepTimerEnd) {
        if (videoRef.current && !videoRef.current.paused) {
          videoRef.current.pause()
        }
        if (audioRef.current && !audioRef.current.paused) {
          audioRef.current.pause()
        }
        setIsPlaying(false)
        setSleepTimerEnd(null)
      }
    }, 5000)
    return () => clearInterval(interval)
  }, [sleepTimerEnd])

  const { isHost, roomId, participants, localPeerId, isConnecting, error, voiceError, voiceEnabled, isMicActive, remoteAudioStreams, startHosting, joinRoom, leaveRoom, broadcastState, startVoiceSession, setPushToTalkActive, onReceiveSyncObj, debugLogs, notifications } = useWatchTogether()
  const [showWatchTogetherState, setShowWatchTogetherState] = useState(false)
  const [activeSpeakerId, setActiveSpeakerId] = useState<string | null>(null)
  const [talkResumeCountdown, setTalkResumeCountdown] = useState<number | null>(null)
  const shouldShowTalkControl = roomId !== null && (showControls || isMicActive || activeSpeakerId !== null || talkResumeCountdown !== null || voiceError !== null)
  const talkResumeTimerRef = useRef<NodeJS.Timeout | null>(null)
  const talkResumeIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const conversationWasPlayingRef = useRef(false)
  const isPushToTalkActiveRef = useRef(false)
  const activeSpeakerIdRef = useRef<string | null>(null)
  const allowGuestPlaybackEventRef = useRef(false)

  const clearTalkResumeTimers = (updateState = true) => {
    if (talkResumeTimerRef.current) {
      clearTimeout(talkResumeTimerRef.current)
      talkResumeTimerRef.current = null
    }
    if (talkResumeIntervalRef.current) {
      clearInterval(talkResumeIntervalRef.current)
      talkResumeIntervalRef.current = null
    }
    if (updateState) setTalkResumeCountdown(null)
  }

  const pauseForConversation = (speakerId: string | null) => {
    clearTalkResumeTimers()
    setActiveSpeakerId(speakerId)
    activeSpeakerIdRef.current = speakerId
    if (videoRef.current) {
      conversationWasPlayingRef.current = !videoRef.current.paused
      allowGuestPlaybackEventRef.current = true
      videoRef.current.pause()
      setIsPlaying(false)
      if (audioRef.current && audioRef.current.src) audioRef.current.pause()
    }
  }

  const scheduleConversationResume = (shouldBroadcast: boolean) => {
    setActiveSpeakerId(null)
    activeSpeakerIdRef.current = null
    if (!conversationWasPlayingRef.current) return

    setTalkResumeCountdown(2)
    talkResumeIntervalRef.current = setInterval(() => {
      setTalkResumeCountdown(prev => {
        if (prev === null || prev <= 1) return null
        return prev - 1
      })
    }, 1000)

    talkResumeTimerRef.current = setTimeout(() => {
      clearTalkResumeTimers()
      if (activeSpeakerIdRef.current || !videoRef.current) return
      allowGuestPlaybackEventRef.current = true
      videoRef.current.play().catch(e => console.log(e))
      setIsPlaying(true)
      if (shouldBroadcast) {
        broadcastState({ type: 'PLAY', time: videoRef.current.currentTime })
      }
    }, 1800)
  }

  useEffect(() => {
    onReceiveSyncObj.current = (msg) => {
      switch (msg.type) {
        case 'PLAY':
          if (videoRef.current) {
            allowGuestPlaybackEventRef.current = true;
            videoRef.current.currentTime = msg.time;
            videoRef.current.play().catch(e => console.log(e));
            setIsPlaying(true);
          }
          break;
        case 'PAUSE':
          if (videoRef.current) {
            allowGuestPlaybackEventRef.current = true;
            videoRef.current.pause();
            setIsPlaying(false);
            videoRef.current.currentTime = msg.time;
          }
          break;
        case 'SEEK':
          if (videoRef.current) {
            videoRef.current.currentTime = msg.time;
            setCurrentTime(msg.time);
          }
          break;
        case 'SYNC':
          if (videoRef.current && Math.abs(videoRef.current.currentTime - msg.time) > 1.0) {
            videoRef.current.currentTime = msg.time;
          }
          break;
        case 'SPEED':
          if (msg.rate !== undefined) {
            setPlaybackRate(msg.rate);
            if (videoRef.current) videoRef.current.playbackRate = msg.rate;
            if (audioRef.current) audioRef.current.playbackRate = msg.rate;
          }
          break;
        case 'TALK_START': {
          const speaker = msg.speakerId || 'friend';
          pauseForConversation(speaker);
          if (isHost) {
            broadcastState({ type: 'PAUSE', time: videoRef.current?.currentTime || msg.time });
          }
          break;
        }
        case 'TALK_END':
          scheduleConversationResume(isHost);
          break;
      }
    };
  }, [broadcastState, isHost, onReceiveSyncObj]);

  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (isHost && isPlaying) {
      interval = setInterval(() => {
        if (videoRef.current) broadcastState({ type: 'SYNC', time: videoRef.current.currentTime });
      }, 3000);
    }
    return () => clearInterval(interval);
  }, [isHost, isPlaying, broadcastState]);
  const [forceRestart, setForceRestart] = useState(false)
  const [resumeNotice, setResumeNotice] = useState<string | null>(
    video.resumeFrom && video.resumeFrom > 0
      ? `Resuming from ${formatResumeTime(video.resumeFrom)}${video.sourceRefreshed ? ' · Source refreshed' : ''}`
      : null
  )
  useEffect(() => {
    if (!resumeNotice) return
    const t = setTimeout(() => setResumeNotice(null), 3000)
    return () => clearTimeout(t)
  }, [resumeNotice])
  const [subtitlePath, setSubtitlePath] = useState<string | null>(null)
  const [volume, setVolume] = useState(1)
  const [currentVideo, setCurrentVideo] = useState<Video>(video)

  // Tell the parent which watch-and-forget temp stream this player is currently
  // using. The parent owns stopping it when the player closes (it does so via a
  // regular close handler, NOT an unmount effect — see `onClose` — an unmount
  // effect would stop the stream during React StrictMode's fake dev unmount).
  // `streamSourceId` is only ever set for temp streams (never persistent downloads),
  // so nothing saved locally can be deleted through this path.
  const onStreamChangeRef = useRef(onStreamChange)
  onStreamChangeRef.current = onStreamChange
  const lastReportedStreamIdRef = useRef<string | null>(null)
  useEffect(() => {
    const id = currentVideo.streamSourceId || null
    if (id !== lastReportedStreamIdRef.current) {
      lastReportedStreamIdRef.current = id
      onStreamChangeRef.current?.(id)
    }
  }, [currentVideo.streamSourceId])
  const currentVideoRef = useRef<Video>(video)
  currentVideoRef.current = currentVideo
  const isTorrentStream = isTorrentStreamPath(currentVideo.file_path)
  const isOnlineStream = isOnlineStreamPath(currentVideo.file_path)
  const [isSeeking, setIsSeeking] = useState(false)
  const isSeekingRef = useRef(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [isWindowFullscreen, setIsWindowFullscreen] = useState(false)
  const [isPiPActive, setIsPiPActive] = useState(false)
  const [isPiPSupported, setIsPiPSupported] = useState(false)
  // In-app mini player: shrinks the SAME video element into a bottom-right
  // corner dock so playback continues while the user browses MyCinema.
  // Unlike OS PiP (a separate window + app minimize), this never leaves the
  // app and never remounts the video element.
  const [isMinimized, setIsMinimized] = useState(false)
  const isCompactOverlay = isMinimized || (isMpvMode && isPiPActive)
  const isAmbientEnabled = playerAmbilightMode !== 'blackout'
  const isAmbilightActive = useMemo(() => {
    if (isCompactOverlay || !isAmbientEnabled) {
      return false
    }
    return true
  }, [isCompactOverlay, isAmbientEnabled])
  // Tracks the "PiP + minimized app" flow: set when we minimize the app for
  // PiP, cleared when PiP closes (back-to-tab / close / toggle-off) so the
  // app is restored exactly once per PiP session.
  const pipMinimizedRef = useRef(false)
  // Watchdog: if the overlay PiP window dies without firing
  // leavepictureinpicture (e.g. its close button), this still brings the
  // app back instead of stranding it minimized.
  const pipWatchdogRef = useRef<number | null>(null)
  // Cached taskbar-button icons (canvas-drawn dataURLs) for PiP mode.
  const pipThumbarIconsRef = useRef<{ play: string; pause: string; back: string; fwd: string } | null>(null)

  const stopPipWatchdog = () => {
    if (pipWatchdogRef.current !== null) {
      window.clearInterval(pipWatchdogRef.current)
      pipWatchdogRef.current = null
    }
  }

  // Restores the app after PiP ends — always back to fullscreen.
  // Runs at most once per PiP session: safe to call from the leave-event,
  // the watchdog, and effect cleanup.
  const restoreFromPip = (reason: string) => {
    if (!pipMinimizedRef.current) return
    pipMinimizedRef.current = false
    stopPipWatchdog()
    console.log(`[PiP] PiP ended (${reason}) — restoring app`)
    if (!isMpvMode) {
      window.api.restoreWindow({ enterFullscreen: true }).catch(() => {})
    }
    window.api.clearPipThumbar().catch(() => {})
  }

  const startPipWatchdog = () => {
    if (isMpvMode) return
    stopPipWatchdog()
    // Safety net: if the overlay window is dismissed without firing
    // leavepictureinpicture, this still brings the app back promptly.
    pipWatchdogRef.current = window.setInterval(() => {
      const doc = document as Document & { pictureInPictureElement?: Element | null }
      if (pipMinimizedRef.current && doc.pictureInPictureElement !== videoRef.current) {
        restoreFromPip('watchdog')
      }
    }, 500)
  }

  const getPipThumbarIcons = () => {
    if (pipThumbarIconsRef.current) return pipThumbarIconsRef.current
    const draw = (glyph: string, fontPx: number) => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 32
        canvas.height = 32
        const ctx = canvas.getContext('2d')
        if (!ctx) return ''
        ctx.clearRect(0, 0, 32, 32)
        ctx.fillStyle = '#ffffff'
        ctx.font = `700 ${fontPx}px system-ui, sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(glyph, 16, 17)
        return canvas.toDataURL('image/png')
      } catch (err) {
        return ''
      }
    }
    const icons = { play: draw('▶', 14), pause: draw('❚❚', 13), back: draw('-10s', 10), fwd: draw('+10s', 10) }
    pipThumbarIconsRef.current = icons
    return icons
  }

  const pushPipThumbar = (playing: boolean) => {
    try {
      window.api.setPipThumbar({ isPlaying: playing, icons: getPipThumbarIcons() }).catch(() => {})
    } catch (err) { /* ignore */ }
  }
  const [isBuffering, setIsBuffering] = useState(false)
  const [playbackError, setPlaybackError] = useState<string | null>(null)
  const [isTorrentLoading, setIsTorrentLoading] = useState(isOnlineStream)
  const [torrentBuffering, setTorrentBuffering] = useState(false)
  const [torrentLoadProgress, setTorrentLoadProgress] = useState(0)
  const [torrentLoadingFading, setTorrentLoadingFading] = useState(false)
  const [torrentProgressCycle, setTorrentProgressCycle] = useState(0)
  const [logoLoadFailed, setLogoLoadFailed] = useState(false)
  const [backdropLoadFailed, setBackdropLoadFailed] = useState(false)
  const torrentOverlayTimersRef = useRef<{ fade?: number; hide?: number }>({})
  const showTorrentOverlay = isTorrentLoading || torrentBuffering

  const clearTorrentOverlayTimers = () => {
    if (torrentOverlayTimersRef.current.fade !== undefined) {
      window.clearTimeout(torrentOverlayTimersRef.current.fade)
      torrentOverlayTimersRef.current.fade = undefined
    }
    if (torrentOverlayTimersRef.current.hide !== undefined) {
      window.clearTimeout(torrentOverlayTimersRef.current.hide)
      torrentOverlayTimersRef.current.hide = undefined
    }
  }

  useEffect(() => {
    if (showTorrentOverlay && isOnlineStream) {
      setTorrentLoadProgress(0)
      // Double rAF / small delay ensures the DOM paints 0% (with transition: none)
      // before we apply the 95% target and the long CSS transition.
      const timer = window.setTimeout(() => {
        setTorrentLoadProgress(95)
      }, 50)
      return () => clearTimeout(timer)
    }
    return undefined
  }, [showTorrentOverlay, isOnlineStream, torrentProgressCycle])

  const [audioTracks, setAudioTracks] = useState<any[]>([])
  const [selectedAudioId, setSelectedAudioId] = useState<string>('')
  const [hasVideoMetadata, setHasVideoMetadata] = useState(false)
  const [audioProbeReady, setAudioProbeReady] = useState(false)
  const [startupProgressReady, setStartupProgressReady] = useState(false)
  const [showMediaMenu, setShowMediaMenu] = useState(false)
  const [showAdvancedMenu, setShowAdvancedMenu] = useState(false)
  const [playbackRate, setPlaybackRate] = useState<number>(1)
  const [showSpeedMenu, setShowSpeedMenu] = useState(false)
  const [showSleepMenu, setShowSleepMenu] = useState(false)
  const [seekPopup, setSeekPopup] = useState<{ show: boolean, text: string, id: number }>({ show: false, text: '', id: 0 })
  const [volumePopup, setVolumePopup] = useState<{ show: boolean, volume: number, isMuted: boolean, id: number }>({ show: false, volume: 1, isMuted: false, id: 0 })
  const [speedPopup, setSpeedPopup] = useState<{ show: boolean, rate: number, id: number }>({ show: false, rate: 1, id: 0 })
  const [fullscreenPopup, setFullscreenPopup] = useState<{ show: boolean, isFullscreen: boolean, id: number }>({ show: false, isFullscreen: false, id: 0 })
  const [performanceNotice, setPerformanceNotice] = useState<{ show: boolean, text: string, id: number }>({ show: false, text: '', id: 0 })
  const [highSpeedPerformanceMode, setHighSpeedPerformanceMode] = useState(false)
  // Audio-strain mode: transcoded audio is falling behind (drift <= -1s across
  // consecutive rebuilds). Eases the heaviest WebGL work (FPS Boost frame
  // blending) until audio locks back in. Same pattern as the high-speed ease.
  const [audioStrainMode, setAudioStrainMode] = useState(false)
  const ASPECT_MODES: ('contain' | 'cover' | 'fill')[] = ['contain', 'cover', 'fill'];
  const [aspectMode, setAspectMode] = useState<('contain' | 'cover' | 'fill')>('contain');
  const [trackPopup, setTrackPopup] = useState<{ show: boolean, type: 'audio' | 'subtitle' | 'subtitleSync' | 'aspect' | 'skip', text: string, id: number }>({ show: false, type: 'subtitle', text: '', id: 0 })
  const [seekPreview, setSeekPreview] = useState<number | null>(null)
  const seekPreviewRef = useRef<number>(0)
  const [embeddedSubs, setEmbeddedSubs] = useState<any[]>([])
  const [embeddedAudio, setEmbeddedAudio] = useState<any[]>([])
  const [audioTrackSwitching, setAudioTrackSwitching] = useState(false)
  const audioTrackSwitchRetryRef = useRef<{ token: string; cleanup: () => void } | null>(null)
  const audioTrackRetryTimerRef = useRef<number | null>(null)
  const [convertedSubPaths, setConvertedSubPaths] = useState<Map<string, string>>(new Map())
  const [lastSeekTime, setLastSeekTime] = useState(0)
  const audioRef = useRef<HTMLAudioElement>(null)
  const lastSeekTimeRef = useRef(0)
  const [hasNextEpisode, setHasNextEpisode] = useState(false)
  const [crossFade, setCrossFade] = useState(false)
  const crossFadeRef = useRef(false)
  const episodeTransitionGuardRef = useRef(false)
  const episodeStillMapRef = useRef<Record<string, string>>({})
  const episodeNameMapRef = useRef<Record<string, string>>({})
  const cardRef = useRef<HTMLDivElement>(null)
  const [cardRect, setCardRect] = useState({ w: 220, h: 140 })

  const clickTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const fullscreenToggleInFlightRef = useRef(false)
  const timeRef = useRef(0)
  const durationRef = useRef(1)
  const holdTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const wasHoldingRef = useRef(false)
  const [isHolding2x, setIsHolding2x] = useState(false)
  const isHolding2xRef = useRef(false)
  const [isHoldingRev2x, setIsHoldingRev2x] = useState(false)
  const reverseRafRef = useRef<number | null>(null)
  const forwardIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const arrowHoldTimerRef = useRef<NodeJS.Timeout | null>(null)
  const seekPreviewIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const wasPlayingBeforeRevRef = useRef<boolean>(false)
  const lastReverseStepRef = useRef<number>(0)
  const spaceHoldTimerRef = useRef<NodeJS.Timeout | null>(null)
  const speedToastRef = useRef<HTMLDivElement | null>(null)
  const highSpeedNoticeLockRef = useRef(false)
  const highSpeedQualityRef = useRef<{ dropped: number; total: number } | null>(null)
  const bufferingIndicatorTimerRef = useRef<NodeJS.Timeout | null>(null)
  const lastTimeUpdateRef = useRef(0)
  const subtitleContainerRef = useRef<HTMLDivElement | null>(null)

  const subtitleCuesRef = useRef<SubCue[]>([])
  const activeSubKeyRef = useRef<string | null>(null)
  const subtitleOffsetStorageKeyRef = useRef<string | null>(null)
  const subtitleOffsetRef = useRef(0)
  const getSpeakerLabel = (speakerId: string | null) => {
    if (!speakerId) return 'Someone'
    if (speakerId === localPeerId) return 'You'
    const participant = participants.find(p => p.peerId === speakerId)
    return participant ? participant.name : 'Friend'
  }

  const beginPushToTalk = async () => {
    if (!roomId || isPushToTalkActiveRef.current) return
    const voiceReady = voiceEnabled || await startVoiceSession()
    if (!voiceReady) return

    isPushToTalkActiveRef.current = true
    setPushToTalkActive(true)
    const speakerId = localPeerId || (isHost && roomId ? `mycinema-wt-${roomId}` : 'you')
    pauseForConversation(speakerId)
    broadcastState({ type: 'TALK_START', time: videoRef.current?.currentTime || 0, speakerId })
    if (isHost) {
      broadcastState({ type: 'PAUSE', time: videoRef.current?.currentTime || 0 })
    }
  }

  const endPushToTalk = () => {
    if (!isPushToTalkActiveRef.current) return
    isPushToTalkActiveRef.current = false
    setPushToTalkActive(false)
    broadcastState({ type: 'TALK_END', time: videoRef.current?.currentTime || 0, speakerId: localPeerId || undefined })
    scheduleConversationResume(isHost)
  }

  useEffect(() => {
    return () => {
      clearTalkResumeTimers()
    }
  }, [])
  const [activeSubKey, setActiveSubKey] = useState<string | null>(null)
  const [subtitleOffsetMs, setSubtitleOffsetMs] = useState(0)
  const [subtitleLoading, setSubtitleLoading] = useState(false)
  const [fpsBoostEnabled, setFpsBoostEnabled] = useState(() => {
    return localStorage.getItem('mycinema_fps_boost') === 'true'
  })
  const [qualitySharpnessEnabled, setQualitySharpnessEnabled] = useState(() => {
    const storedSharpness = localStorage.getItem('mycinema_ai_sharpness')
    return storedSharpness === 'true'
  })
  const [qualityVibranceEnabled, setQualityVibranceEnabled] = useState(() => {
    const storedVibrance = localStorage.getItem('mycinema_ai_vibrance')
    return storedVibrance === 'true'
  })
  const {
    audioBoostEnabled,
    setAudioBoostEnabled,
    audioBoostProfile,
    setAudioBoostProfile,
    audioBoostIntensity,
    setAudioBoostIntensity,
    audioCtxRef
  } = useAudioBoost({
    videoRef,
    audioRef,
    isPlaying,
    selectedAudioId,
    embeddedAudio,
    disabled: isMpvMode
  })
  const canControlPlayback = isHost || roomId === null
  const performIntroDbSkipRef = useRef<(segment: IntroDbSegment) => void>(() => {})
  const playNextEpisodeRef = useRef<() => void>(() => {})
  const prefetchNextEpisodeRef = useRef<() => void>(() => {})
  const nextEpisodePrefetchRef = useRef<{ targetKey: string; video: Video } | null>(null)
  const prefetchInFlightRef = useRef(false)
  const episodeSwitchOccurredRef = useRef(false)
  const seekToTimeRef = useRef<(t: number) => void>(() => {})

  const {
    introDbSegments,
    autoSkipIntroOutroEnabled,
    setAutoSkipIntroOutroEnabled,
    autoSkipTransition,
    activeIntroDbSegment,
    activeIntroDbSegmentCanAutoSkip,
    activeIntroDbAutoSkipCountdown,
    activeIntroDbWatchLabel,
    activeIntroDbActionLabel,
    activeIntroDbAutoSkipProgress,
    dismissIntroDbSegment,
    skipIntroDbSegment,
    clearIntroDbRuntimeWork
  } = useIntroSkip({
    currentVideo,
    duration,
    currentTime,
    canControlPlayback,
    hasNextEpisode,
    onSkipSegment: (segment: IntroDbSegment) => performIntroDbSkipRef.current(segment),
    isPlaying,
    isSeeking
  })

  useEffect(() => {
    const el = cardRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setCardRect({ w: rect.width, h: rect.height })
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [activeIntroDbSegment, hasNextEpisode])

  const [showInfoPanel, setShowInfoPanel] = useState(false)
  const [showEpisodesPanel, setShowEpisodesPanel] = useState(false)
  const [seriesEpisodes, setSeriesEpisodes] = useState<Video[]>([])
  const [mediaInfo, setMediaInfo] = useState<any>(null)
  const [tmdbInfo, setTmdbInfo] = useState<any>(null)
  const [infoLoading, setInfoLoading] = useState(false)
  const [tmdbInfoLoading, setTmdbInfoLoading] = useState(false)
  const [showAllAudioInfo, setShowAllAudioInfo] = useState(false)
  const [showFullOverview, setShowFullOverview] = useState(false)
  const [showSubtitleSyncPanel, setShowSubtitleSyncPanel] = useState(false)
  const [subtitleSyncInput, setSubtitleSyncInput] = useState('')
  const [showSubtitleAppearancePanel, setShowSubtitleAppearancePanel] = useState(false)
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyle>(() => {
    return (localStorage.getItem(SUBTITLE_STYLE_KEY) as SubtitleStyle) || 'default'
  })
  const [subtitleFontSize, setSubtitleFontSize] = useState(() => {
    return parseInt(localStorage.getItem(SUBTITLE_FONT_SIZE_KEY) || '24', 10)
  })
  const [subtitlePositionOffset, setSubtitlePositionOffset] = useState(() => {
    return parseInt(localStorage.getItem(SUBTITLE_POSITION_KEY) || '0', 10)
  })

  const updateSubtitleStyle = (style: SubtitleStyle) => {
    setSubtitleStyle(style)
    localStorage.setItem(SUBTITLE_STYLE_KEY, style)
  }
  const updateSubtitleFontSize = (size: number) => {
    const clamped = Math.max(14, Math.min(48, size))
    setSubtitleFontSize(clamped)
    localStorage.setItem(SUBTITLE_FONT_SIZE_KEY, clamped.toString())
  }
  const updateSubtitlePositionOffset = (offset: number) => {
    const clamped = Math.max(-40, Math.min(40, offset))
    setSubtitlePositionOffset(clamped)
    localStorage.setItem(SUBTITLE_POSITION_KEY, clamped.toString())
  }
  
  // Online subtitle search state
  const [onlineSubResults, setOnlineSubResults] = useState<any[]>([])
  const [onlineSubLoading, setOnlineSubLoading] = useState(false)
  const [onlineSubError, setOnlineSubError] = useState<string | null>(null)
  const [showOnlineSearch, setShowOnlineSearch] = useState(false)
  const [downloadingSubId, setDownloadingSubId] = useState<number | null>(null)
  const [seriesSubtitleStatus, setSeriesSubtitleStatus] = useState<SeriesSubtitleStatus | null>(null)
  const [seriesSubtitleRefreshToken, setSeriesSubtitleRefreshToken] = useState(0)

  // Torrent stream episode switching
  const [torrentEpisodes, setTorrentEpisodes] = useState<{ index: number; fileName: string; size: number; season: number | null; episode: number | null; isSeasonPack: boolean }[] | null>(null)
  // ── Pack binge mode: a season-pack torrent plays as ONE virtual video ─────
  // (combined duration, cross-file seek). Files stay separate on disk; only the
  // timeline is virtual. Movies never binge.
  interface PackBingeFile { index: number; season: number | null; episode: number | null; title: string; url: string }
  interface PackBingeState { sid: string; base: string; files: PackBingeFile[]; index: number; durations: (number | null | undefined)[]; total: number | null }
  const [packBinge, setPackBinge] = useState<PackBingeState | null>(null)
  const packBingeRef = useRef<PackBingeState | null>(null)
  packBingeRef.current = packBinge
  const packPendingSeekRef = useRef<number | null>(null)
  // File whose end-of-episode position was already flushed by a pack switch —
  // the save effect's cleanup must not overwrite it with a zeroed clock.
  const skipStreamSaveForRef = useRef<string | null>(null)
  const packTimingRef = useRef<{ offsets: number[]; total: number } | null>(null)
  const parsePackFileIndex = (filePath?: string | null) => {
    const m = (filePath || '').match(/[?&]file=(\d+)/)
    return m ? Number(m[1]) : null
  }
  // Keep the current + next pack files selected so the upcoming episode
  // buffers while the current one plays (stream setup deselects the rest).
  const prioritizePackWindow = (sid: string, files: PackBingeFile[], idx: number) => {
    const wanted = [files[idx]?.index, files[idx + 1]?.index]
      .filter((i): i is number => typeof i === 'number')
    if (wanted.length > 0) safePrioritizeTempFiles(sid, wanted)
  }
  const [seriesCatalog, setSeriesCatalog] = useState<{ seasonNumber: number; episodeNumber: number; name?: string }[]>([])
  const [resolvedLogoPath, setResolvedLogoPath] = useState<string | null>(null)
  const [showEndScreenFacts, setShowEndScreenFacts] = useState(false)
  const [endScreenFacts, setEndScreenFacts] = useState<string[]>([])
  const [endScreenFactSource, setEndScreenFactSource] = useState<string>('')
  const [endScreenFactIdx, setEndScreenFactIdx] = useState(0)
  const [endScreenFactsStatus, setEndScreenFactsStatus] = useState<'idle' | 'loading' | 'ready' | 'empty'>('idle')
  const [episodeSwitchState, setEpisodeSwitchState] = useState<{ status: 'searching' | 'error'; label?: string } | null>(null)

  // In-player magnet sources panel
  const initialSources = currentVideo.fetchedSources || video.fetchedSources || []
  const [showMagnetsPanel, setShowMagnetsPanel] = useState(false)
  const [magnetsSources, setMagnetsSources] = useState<any[]>(initialSources)
  const [magnetsSearching, setMagnetsSearching] = useState(false)
  const [magnetsStatus, setMagnetsStatus] = useState<{ found: number; completed: number; total: number; done: boolean; cached?: boolean }>({
    found: initialSources.length,
    completed: 0,
    total: 0,
    done: initialSources.length > 0
  })

  useEffect(() => {
    const sourcesToUse = currentVideo.fetchedSources || video.fetchedSources
    if (Array.isArray(sourcesToUse) && sourcesToUse.length > 0) {
      setMagnetsSources(sourcesToUse)
      setMagnetsStatus(prev => ({ ...prev, found: sourcesToUse.length, done: true }))
    }
  }, [currentVideo.fetchedSources, video.fetchedSources])
  const [magnetsSeasonFilter, setMagnetsSeasonFilter] = useState('all')
  const [magnetsPackSeasonFilter, setMagnetsPackSeasonFilter] = useState('all')
  const [magnetsEpisodeFilter, setMagnetsEpisodeFilter] = useState('all')
  const [switchingMagnet, setSwitchingMagnet] = useState<string | null>(null)
  const [magnetsError, setMagnetsError] = useState<string | null>(null)
  const magnetsRequestIdRef = useRef<string | null>(null)
  
  const playerShellRef = useRef<HTMLDivElement>(null)
  const [hoverTime, setHoverTime] = useState<number | null>(null)
  const [hoverPosition, setHoverPosition] = useState<number>(0)
  const [seekPreviewImageSrc, setSeekPreviewImageSrc] = useState<string | null>(null)
  const [seekPreviewLoading, setSeekPreviewLoading] = useState(false)
  const seekPreviewThumbTimerRef = useRef<NodeJS.Timeout | null>(null)
  const seekPreviewThumbRequestRef = useRef(0)
  const lastSeekPreviewBucketRef = useRef<number | null>(null)
  // Wheel-to-seek accumulation over the seek bar. Trackpad gestures emit many
  // tiny deltas; we accumulate them until a full step threshold is reached so
  // one notch ≈ one SEEK_BAR_WHEEL_STEP_SECONDS jump without hypersensitivity.
  const seekBarWheelAccumRef = useRef(0)
  const seekBarWheelResetTimerRef = useRef<NodeJS.Timeout | null>(null)
  const [videoAspectRatio, setVideoAspectRatio] = useState(16 / 9)
  // Tracks whether either the video element or the native window is currently fullscreen
  const isAnyFullscreen = isFullscreen || isWindowFullscreen
  const forceRestartRef = useRef(false)
  const startupPlaybackTokenRef = useRef(0)
  const startupPlaybackPendingRef = useRef(true)
  const startupPlaybackLaunchingRef = useRef(false)
  const startupResumeTimeRef = useRef(0)
  const startupExternalAudioBarrierRef = useRef(false)
  const startupDriftCorrectionUntilRef = useRef(0)
  // Throttle for drift-correction rebuilds. A ref (not an effect-local) so it
  // survives the effect re-subscribing on every seek — otherwise each rebuild
  // resets the throttle and the corrector fires in a tight loop.
  const driftReloadThrottleRef = useRef(0)
  // Consecutive rebuilds triggered while audio starves (drift <= -1s).
  const starvingReloadStreakRef = useRef(0)
  const strainHealthyChecksRef = useRef(0)
  const audioStrainNoticeShownRef = useRef(false)
  // Timestamp of when the video first looked stalled; audio rides through
  // sub-second stalls instead of pausing instantly (see pause helper).
  const videoNotReadySinceRef = useRef(0)
  const audioStallPauseTimerRef = useRef<NodeJS.Timeout | null>(null)
  const lastRelaxedAudioSyncCheckRef = useRef(0)
  const externalAudioSeekBarrierRef = useRef(false)
  const externalAudioSeekTokenRef = useRef(0)
  const audioFailureCountRef = useRef(0)
  const suppressNextSeekSyncRef = useRef(false)
  const seekWasPlayingRef = useRef(false)
  const pendingControlledSeekTimeRef = useRef<number | null>(null)
  const pendingControlledSeekSetAtRef = useRef(0)
  const pendingControlledSeekResumeRef = useRef(false)
  const playerSessionTokenRef = useRef(0)
  const subtitleLoadTokenRef = useRef(0)
  const isPlayerClosingRef = useRef(false)
  const seriesSubtitleStatusTimerRef = useRef<NodeJS.Timeout | null>(null)
  const highSpeedPlaybackActive = playbackRate >= HIGH_SPEED_PERFORMANCE_RATE || isHolding2x
  const highSpeedDisplayRate = isHolding2x ? 2 : playbackRate
  const highSpeedMotionPaused = fpsBoostEnabled && highSpeedPlaybackActive && highSpeedPerformanceMode
  const effectiveFpsBoostEnabled = fpsBoostEnabled && !highSpeedMotionPaused && !audioStrainMode
  const effectiveSharpnessEnabled = qualitySharpnessEnabled
  const effectiveVibranceEnabled = qualityVibranceEnabled

  const activateHighSpeedPerformanceMode = useCallback((message?: string) => {
    if (!fpsBoostEnabled) return

    setHighSpeedPerformanceMode(true)
    if (highSpeedNoticeLockRef.current) return

    highSpeedNoticeLockRef.current = true
    setPerformanceNotice({
      show: true,
      text: message || `FPS Boost eased for smoother ${highSpeedDisplayRate}x playback`,
      id: Date.now()
    })
  }, [fpsBoostEnabled, highSpeedDisplayRate])

  const showBufferingIndicatorSoon = useCallback(() => {
    if (bufferingIndicatorTimerRef.current || isBuffering) return

    bufferingIndicatorTimerRef.current = setTimeout(() => {
      bufferingIndicatorTimerRef.current = null
      setIsBuffering(true)
    }, BUFFERING_INDICATOR_DELAY_MS)
  }, [isBuffering])

  const hideBufferingIndicator = useCallback(() => {
    if (bufferingIndicatorTimerRef.current) {
      clearTimeout(bufferingIndicatorTimerRef.current)
      bufferingIndicatorTimerRef.current = null
    }
    setIsBuffering(false)
  }, [])

  const cancelDelayedAudioPause = () => {
    if (audioStallPauseTimerRef.current) {
      clearTimeout(audioStallPauseTimerRef.current)
      audioStallPauseTimerRef.current = null
    }
  }

  // Transient video stalls (<1s — constant micro-buffering on torrents) are
  // better ridden through than reacted to: pausing audio on every blip and
  // then racing play() against the next stall leaves play() rejected
  // (AbortError, the "Audio onPlaying failed" spam) and audio losing ground
  // until a full rebuild. Only pause when the stall persists; the drift
  // nudge absorbs the sub-second gap.
  const pauseAudioOnStallGracefully = () => {
    const audioEl = audioRef.current
    if (!audioEl || !audioEl.src || audioEl.paused || audioStallPauseTimerRef.current) return
    audioStallPauseTimerRef.current = setTimeout(() => {
      audioStallPauseTimerRef.current = null
      const v = videoRef.current
      const a = audioRef.current
      if (v && a && a.src && !v.paused && !a.paused && v.readyState < 3) {
        a.pause()
      }
    }, 800)
  }

  const releaseMediaElement = (mediaEl: HTMLMediaElement | null) => {
    if (!mediaEl) return
    try {
      mediaEl.pause()
      mediaEl.removeAttribute('src')
      mediaEl.load()
    } catch (error) {
      console.warn('[VideoPlayer] Media release failed:', error)
    }
  }

  const clearPlayerRuntimeWork = (releaseMedia = false) => {
    playerSessionTokenRef.current += 1
    subtitleLoadTokenRef.current += 1
    seekPreviewThumbRequestRef.current += 1
    externalAudioSeekTokenRef.current += 1
    startupPlaybackTokenRef.current += 1
    startupPlaybackPendingRef.current = false
    startupPlaybackLaunchingRef.current = false
    startupExternalAudioBarrierRef.current = false
    externalAudioSeekBarrierRef.current = false
    suppressNextSeekSyncRef.current = false
    pendingControlledSeekTimeRef.current = null
    pendingControlledSeekResumeRef.current = false

    clearTalkResumeTimers(false)

    if (clickTimeoutRef.current) {
      clearTimeout(clickTimeoutRef.current)
      clickTimeoutRef.current = null
    }
    if (holdTimeoutRef.current) {
      clearTimeout(holdTimeoutRef.current)
      holdTimeoutRef.current = null
    }
    if (arrowHoldTimerRef.current) {
      clearTimeout(arrowHoldTimerRef.current)
      arrowHoldTimerRef.current = null
    }
    if (spaceHoldTimerRef.current) {
      clearTimeout(spaceHoldTimerRef.current)
      spaceHoldTimerRef.current = null
    }
    if (seekPreviewIntervalRef.current) {
      clearInterval(seekPreviewIntervalRef.current)
      seekPreviewIntervalRef.current = null
    }
    if (forwardIntervalRef.current) {
      clearInterval(forwardIntervalRef.current)
      forwardIntervalRef.current = null
    }
    if (seekPreviewThumbTimerRef.current) {
      clearTimeout(seekPreviewThumbTimerRef.current)
      seekPreviewThumbTimerRef.current = null
    }
    if (seekBarWheelResetTimerRef.current) {
      clearTimeout(seekBarWheelResetTimerRef.current)
      seekBarWheelResetTimerRef.current = null
    }
    seekBarWheelAccumRef.current = 0
    cancelDelayedAudioPause()
    clearIntroDbRuntimeWork()
    if (seriesSubtitleStatusTimerRef.current) {
      clearTimeout(seriesSubtitleStatusTimerRef.current)
      seriesSubtitleStatusTimerRef.current = null
    }
    if (window.controlsTimeout) {
      clearTimeout(window.controlsTimeout)
    }
    if (reverseRafRef.current !== null) {
      cancelAnimationFrame(reverseRafRef.current)
      reverseRafRef.current = null
    }
    if (speedToastRef.current) {
      speedToastRef.current.remove()
      speedToastRef.current = null
    }
    if (audioTrackRetryTimerRef.current !== null) {
      window.clearTimeout(audioTrackRetryTimerRef.current)
      audioTrackRetryTimerRef.current = null
    }
    audioTrackSwitchRetryRef.current?.cleanup()
    audioTrackSwitchRetryRef.current = null
    isHolding2xRef.current = false
    setIsHolding2x(false)
    if (subtitleContainerRef.current) {
      subtitleContainerRef.current.remove()
      subtitleContainerRef.current = null
    }
    hideBufferingIndicator()

    subtitleCuesRef.current = []
    activeSubKeyRef.current = null

    isPushToTalkActiveRef.current = false
    activeSpeakerIdRef.current = null
    setSeriesSubtitleStatus(null)

    if (releaseMedia) {
      const doc = document as Document & {
        pictureInPictureElement?: Element | null
        exitPictureInPicture?: () => Promise<void>
      }
      if (doc.pictureInPictureElement === videoRef.current && doc.exitPictureInPicture) {
        doc.exitPictureInPicture().catch(() => {})
      }
      if (document.fullscreenElement === playerShellRef.current) {
        document.exitFullscreen().catch(() => {})
      }
      releaseMediaElement(audioRef.current)
      releaseMediaElement(videoRef.current)
    }
  }

  useEffect(() => {
    isPlayerClosingRef.current = false

    return () => {
      isPlayerClosingRef.current = true
      clearPlayerRuntimeWork(true)
      leaveRoom()
    }
  }, [])

  useEffect(() => {
    localStorage.setItem('mycinema_fps_boost', fpsBoostEnabled.toString())
  }, [fpsBoostEnabled])

  useEffect(() => {
    setSeekPreviewImageSrc(null)
    setSeekPreviewLoading(false)
    lastSeekPreviewBucketRef.current = null
    seekPreviewThumbRequestRef.current += 1

    return () => {
      if (seekPreviewThumbTimerRef.current) {
        clearTimeout(seekPreviewThumbTimerRef.current)
        seekPreviewThumbTimerRef.current = null
      }
    }
  }, [currentVideo.file_path])



  useEffect(() => {
    localStorage.setItem('mycinema_ai_sharpness', qualitySharpnessEnabled.toString())
  }, [qualitySharpnessEnabled])

  useEffect(() => {
    localStorage.setItem('mycinema_ai_vibrance', qualityVibranceEnabled.toString())
  }, [qualityVibranceEnabled])





  useEffect(() => {
    if (!performanceNotice.show) return

    const timer = setTimeout(() => {
      setPerformanceNotice(prev => ({ ...prev, show: false }))
    }, 2600)

    return () => clearTimeout(timer)
  }, [performanceNotice.id, performanceNotice.show])

  useEffect(() => {
    if (!highSpeedPlaybackActive || !fpsBoostEnabled) {
      setHighSpeedPerformanceMode(false)
      highSpeedNoticeLockRef.current = false
      highSpeedQualityRef.current = null
      return
    }
  }, [fpsBoostEnabled, highSpeedPlaybackActive])

  useEffect(() => {
    if (!isPlaying || !highSpeedPlaybackActive || !fpsBoostEnabled || highSpeedMotionPaused) {
      highSpeedQualityRef.current = null
      return
    }

    const timer = setInterval(() => {
      const videoEl = videoRef.current as (HTMLVideoElement & {
        getVideoPlaybackQuality?: () => { droppedVideoFrames?: number; totalVideoFrames?: number }
      }) | null
      if (!videoEl || typeof videoEl.getVideoPlaybackQuality !== 'function') return

      const quality = videoEl.getVideoPlaybackQuality()
      const dropped = quality.droppedVideoFrames ?? 0
      const total = quality.totalVideoFrames ?? 0
      const previous = highSpeedQualityRef.current
      highSpeedQualityRef.current = { dropped, total }
      if (!previous) return

      const droppedDelta = dropped - previous.dropped
      const totalDelta = total - previous.total
      if (
        totalDelta >= HIGH_SPEED_MIN_FRAME_SAMPLE &&
        droppedDelta >= HIGH_SPEED_DROPPED_FRAME_LIMIT &&
        droppedDelta / totalDelta >= HIGH_SPEED_DROPPED_FRAME_RATIO
      ) {
        activateHighSpeedPerformanceMode('Dropped frames detected; FPS Boost eased while sharpness stays on')
      }
    }, HIGH_SPEED_QUALITY_SAMPLE_MS)

    return () => clearInterval(timer)
  }, [
    activateHighSpeedPerformanceMode,
    fpsBoostEnabled,
    highSpeedMotionPaused,
    highSpeedPlaybackActive,
    isPlaying
  ])

  // ─── Audio Boost Logic (Web Audio API) ──────────────────────────────────────

  const forceTorrentNativeAudio = () => {
    if (!isTorrentStreamPath(currentVideoRef.current.file_path)) return

    setAudioTrackSwitching(false)
    audioTrackSwitchRetryRef.current?.cleanup()
    audioTrackSwitchRetryRef.current = null

    const videoEl = videoRef.current
    const audioEl = audioRef.current

    if (audioEl) {
      audioEl.pause()
      audioEl.removeAttribute('src')
      audioEl.load()
    }

    if (videoEl) {
      videoEl.volume = volume
      videoEl.muted = volume === 0

      const tracks = (videoEl as any).audioTracks
      if (tracks && tracks.length > 0) {
        for (let i = 0; i < tracks.length; i++) {
          tracks[i].enabled = i === 0
        }
      }
    }

    if (audioCtxRef.current?.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {})
    }
  }

  // Sync internal state when the video prop changes (e.g. user opens a new file while player is already open)
  // This ensures that switching from one external file to another (both with ID -1) triggers a re-load.
  useEffect(() => {
    setCurrentVideo(video)
    setHasEnded(false)
  }, [video])

  // A new file inside the player (episode switch, magnet switch, pack hop)
  // is a fresh watch — clear any finished state from the previous file.
  useEffect(() => {
    setHasEnded(false)
  }, [currentVideo.file_path])

  // Keep controls visible while the end screen is up so Replay / Close are reachable.
  useEffect(() => {
    if (hasEnded) {
      setShowControls(true)
      clearTimeout(window.controlsTimeout)
    }
  }, [hasEnded])

  // Enter replays from the end screen (fresh closure per hasEnded change,
  // so it never goes stale like the global shortcut effect).
  useEffect(() => {
    if (!hasEnded) return
    const onKey = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)) return
      if (!isHost && roomId !== null) return
      if (e.code === 'Enter' || e.code === 'NumpadEnter') {
        e.preventDefault()
        const el = videoRef.current
        setHasEnded(false)
        setEpisodeSwitchState(null)
        try {
          if (el) {
            el.currentTime = 0
            el.play().catch(() => {})
            setIsPlaying(true)
          }
          if (isHost) {
            broadcastState({ type: 'SEEK', time: 0 })
            broadcastState({ type: 'PLAY', time: 0 })
          }
        } catch { /* ignore */ }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [hasEnded, isHost, roomId])

  const handleOpenFolder = () => {
    if (isTorrentStream) return
    window.api.openFolder(currentVideo.file_path)
  }

  const handleToggleInfoPanel = async () => {
    setShowEpisodesPanel(false)
    setShowMagnetsPanel(false)
    const nextOpen = !showInfoPanel
    setShowInfoPanel(nextOpen)
    if (!nextOpen) return

    const fileSnapshot = currentVideo.file_path
    const tasks: Promise<void>[] = []

    if (!isTorrentStream && !mediaInfo) {
      setInfoLoading(true)
      tasks.push(
        window.api.getMediaInfo(fileSnapshot)
          .then((info) => {
            if (currentVideoRef.current.file_path === fileSnapshot) {
              setMediaInfo(info)
            }
          })
          .catch(() => {})
          .finally(() => setInfoLoading(false))
      )
    }

    const canHaveTmdb = currentVideo.type === 'movie' || currentVideo.type === 'series' || Boolean(currentVideo.tmdb_id)
    const missingTmdbFields = !currentVideo.overview || !currentVideo.genres || !currentVideo.vote_average || !currentVideo.release_year || !currentVideo.poster_path
    if (canHaveTmdb && missingTmdbFields && !tmdbInfo) {
      const lookupTitle = (currentVideo.type === 'series' && currentVideo.series_name) ? currentVideo.series_name : currentVideo.title
      const lookupType: 'movie' | 'series' = currentVideo.type === 'series' ? 'series' : 'movie'
      setTmdbInfoLoading(true)
      tasks.push(
        window.api.getTmdbMetadata({
          videoId: currentVideo.id > 0 ? currentVideo.id : 0,
          title: lookupTitle,
          type: lookupType,
          year: currentVideo.release_year ?? null,
          tmdbId: currentVideo.tmdb_id ?? null
        })
          .then((res) => {
            if (currentVideoRef.current.file_path === fileSnapshot && res) {
              setTmdbInfo(res)
            }
          })
          .catch(() => {})
          .finally(() => setTmdbInfoLoading(false))
      )
    }

    if (tasks.length > 0) {
      await Promise.all(tasks)
    }
  }

  const checkNextEpisode = async (video: Video) => {
    if (video.type === 'series' && video.series_name) {
      const episodeVersions: Video[] = await window.api.getSeriesInfo(video.series_name)
      const episodes = groupMediaVersions(episodeVersions).map(group => group.representative)
      setSeriesEpisodes(episodes)
      const currentIdentity = getMediaUnitIdentity(video)
      const currentIndex = episodes.findIndex(episode => getMediaUnitIdentity(episode) === currentIdentity)
      setHasNextEpisode(currentIndex !== -1 && currentIndex < episodes.length - 1)
    } else {
      setSeriesEpisodes([])
      setHasNextEpisode(false)
    }
  }

  // Keep ref in sync for safe access in callbacks
  useEffect(() => {
    crossFadeRef.current = crossFade
  }, [crossFade])

  // Clear guard ref when transition ends
  useEffect(() => {
    if (!crossFade) {
      episodeTransitionGuardRef.current = false
    }
  }, [crossFade])

  // Fetch TMDB episode catalog for the next-episode card
  useEffect(() => {
    if (currentVideo.type !== 'series' || !currentVideo.tmdb_id) return
    let cancelled = false
    window.api.getTmdbSeriesCatalog(currentVideo.tmdb_id).then(catalog => {
      if (cancelled) return
      setSeriesCatalog(catalog || [])
      const stills: Record<string, string> = {}
      const names: Record<string, string> = {}
      for (const ep of catalog) {
        if (ep.stillPath) {
          stills[`${ep.seasonNumber}-${ep.episodeNumber}`] = ep.stillPath
        }
        names[`${ep.seasonNumber}-${ep.episodeNumber}`] = ep.name
      }
      episodeStillMapRef.current = stills
      episodeNameMapRef.current = names
    }).catch(() => {})
    return () => { cancelled = true }
  }, [currentVideo.tmdb_id, currentVideo.type])

  // Fetch TMDB title logo on demand when not stored on the local video entry
  useEffect(() => {
    setResolvedLogoPath(null)
    if (currentVideo.logo_path || !currentVideo.tmdb_id) return
    if (currentVideo.type !== 'series' && currentVideo.type !== 'movie') return
    let cancelled = false
    window.api.getTmdbTitleLogo(currentVideo.type === 'series' ? 'series' : 'movie', currentVideo.tmdb_id)
      .then((logoPath) => {
        if (!cancelled) setResolvedLogoPath(logoPath || null)
      })
      .catch(() => {
        if (!cancelled) setResolvedLogoPath(null)
      })
    return () => { cancelled = true }
  }, [currentVideo.tmdb_id, currentVideo.type, currentVideo.logo_path])

  // Pre-fetch short Wikipedia trivia/facts as soon as the End Screen opens
  // so clicking "Fun Facts" reveals them instantly (never stuck loading).
  useEffect(() => {
    setShowEndScreenFacts(false)
    setEndScreenFacts([])
    setEndScreenFactSource('')
    setEndScreenFactIdx(0)
    if (!hasEnded) {
      setEndScreenFactsStatus('idle')
      return
    }
    if (currentVideo.type !== 'movie' && currentVideo.type !== 'series') {
      setEndScreenFactsStatus('empty')
      return
    }
    const factTitle = currentVideo.type === 'series' && currentVideo.series_name
      ? currentVideo.series_name
      : currentVideo.title
    if ((!factTitle && !currentVideo.tmdb_id) || !window.api.getEndScreenFacts) {
      setEndScreenFactsStatus('empty')
      return
    }
    let cancelled = false
    setEndScreenFactsStatus('loading')
    window.api.getEndScreenFacts({
      title: factTitle || '',
      type: currentVideo.type,
      year: currentVideo.release_year ?? null,
      tmdbId: currentVideo.tmdb_id ?? null,
    })
      .then((res) => {
        if (cancelled) return
        if (res?.facts?.length) {
          setEndScreenFacts(res.facts)
          setEndScreenFactSource(res.sourceTitle || '')
          setEndScreenFactIdx(0)
          setEndScreenFactsStatus('ready')
        } else {
          setEndScreenFactsStatus('empty')
        }
      })
      .catch(() => {
        if (!cancelled) setEndScreenFactsStatus('empty')
      })
    return () => { cancelled = true }
  }, [hasEnded, currentVideo.title, currentVideo.series_name, currentVideo.type, currentVideo.release_year, currentVideo.tmdb_id])

  // Measure card dimensions for the border progress SVG
  useEffect(() => {
    const el = cardRef.current
    if (!el) return
    setCardRect({ w: el.offsetWidth, h: el.offsetHeight })
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect
        setCardRect({ w: width, h: height })
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const availableSubtitles = useMemo(
    () => buildSubtitleCandidates(subtitlePath, embeddedSubs).map(c => ({ ...c, idx: c.index })),
    [subtitlePath, embeddedSubs]
  )

  const isChromiumNativeAudioCodec = (codec?: string): boolean => {
    if (!codec) return false
    const c = codec.toLowerCase().trim()
    return (
      c.includes('aac') ||
      c.includes('mp3') ||
      c.includes('opus') ||
      c.includes('vorbis') ||
      c.includes('flac')
    )
  }

  const availableAudio = React.useMemo(() => {
    if (!hasVideoMetadata) return []

    const arr: any[] = []
    if (isTorrentStreamPath(currentVideo.file_path)) {
      if (embeddedAudio.length > 0) {
        embeddedAudio.forEach((t, i) => {
          if (t.embedded) {
            // Only treat track 0 as native if Chromium natively decodes its codec (e.g. AAC/MP3).
            // In mpv mode, mpv natively decodes all embedded codecs (AAC, AC3, EAC3, DTS, TrueHD) and switches aid directly.
            const isNative = isMpvMode || (i === 0 && isChromiumNativeAudioCodec(t.codec))
            arr.push({
              id: isNative ? `nat-${t.index}` : `ext-emb-${t.index}`,
              index: i,
              mpvAid: i + 1,
              native: isNative,
              embedded: true,
              isExternal: false,
              language: t.language,
              title: t.title,
              label: formatTrackLabel(t, i + 1)
            })
          } else {
            arr.push({
              id: `ext-${t.index}`,
              index: t.index,
              native: false,
              embedded: false,
              isExternal: true,
              language: t.language,
              title: t.title,
              label: formatTrackLabel(t, i + 1)
            })
          }
        })
        return arr
      }
      if (audioTracks.length > 0) {
        audioTracks.forEach((t, i) => {
          const isNative = isMpvMode || (i === 0 && isChromiumNativeAudioCodec(t.codec || t.label))
          arr.push({
            id: isNative ? `nat-${i}` : `ext-emb-${i}`,
            index: i,
            mpvAid: i + 1,
            native: isNative,
            embedded: true,
            isExternal: false,
            language: t.language,
            title: t.title || t.label,
            label: formatTrackLabel(t, i + 1)
          })
        })
      }
      return arr
    }

    if (audioTracks.length > 0 && audioTracks.length === embeddedAudio.length) {
      audioTracks.forEach((t, i) => {
        const meta = embeddedAudio[i] || t
        const isNative = isMpvMode || (i === 0 && isChromiumNativeAudioCodec(embeddedAudio[i]?.codec || t.codec))
        arr.push({
          id: isNative ? `nat-${i}` : `ext-emb-${embeddedAudio[i]?.index ?? i}`,
          index: i,
          mpvAid: i + 1,
          native: isNative,
          embedded: true,
          isExternal: false,
          language: meta?.language,
          title: meta?.title,
          label: formatTrackLabel(meta, i + 1)
        })
      })
    } else if (embeddedAudio.length > 0) {
      embeddedAudio.forEach((t, i) => {
        const isNative = isMpvMode || (i === 0 && isChromiumNativeAudioCodec(t.codec))
        // Same audio-relative index convention as above (see torrent branch).
        arr.push({
          id: isNative ? `nat-${t.index}` : `ext-emb-${t.index}`,
          index: i,
          mpvAid: i + 1,
          native: isNative,
          embedded: true,
          isExternal: false,
          language: t.language,
          title: t.title,
          label: formatTrackLabel(t, i + 1)
        })
      })
    } else if (audioTracks.length > 0) {
      audioTracks.forEach((t, i) => {
        const isNative = isMpvMode || (i === 0 && isChromiumNativeAudioCodec(t.codec || t.label))
        arr.push({
          id: isNative ? `nat-${i}` : `ext-emb-${i}`,
          index: i,
          mpvAid: i + 1,
          native: isNative,
          embedded: true,
          isExternal: false,
          language: t.language,
          title: t.title || t.label,
          label: formatTrackLabel(t, i + 1)
        })
      })
    }
    return arr
  }, [embeddedAudio, audioTracks, hasVideoMetadata, currentVideo.file_path, isMpvMode])

  const primeNativeAudioTrack = () => {
    const videoEl = videoRef.current
    if (!videoEl || videoEl.readyState < 1) return

    try {
      const targetTime = Math.min(
        Math.max(videoEl.currentTime + 0.001, 0),
        Number.isFinite(videoEl.duration) ? Math.max(videoEl.duration - 0.001, 0) : videoEl.currentTime + 0.001
      )
      videoEl.currentTime = targetTime
    } catch (error) {
      console.warn('Native audio prime failed:', error)
    }
  }

  const applyStartupResumeTime = () => {
    const videoEl = videoRef.current
    if (!videoEl) return

    const rawTargetTime = Math.max(0, startupResumeTimeRef.current || 0)
    if (rawTargetTime <= 0) return

    const boundedTargetTime = Number.isFinite(videoEl.duration) && videoEl.duration > 0
      ? Math.min(rawTargetTime, Math.max(videoEl.duration - 0.001, 0))
      : rawTargetTime

    if (Math.abs((videoEl.currentTime || 0) - boundedTargetTime) > 1.2) {
      videoEl.currentTime = boundedTargetTime
    }
    setCurrentTime(boundedTargetTime)
    timeRef.current = boundedTargetTime
  }

  const releaseStartupVideoPlayback = async (token: number) => {
    const videoEl = videoRef.current
    if (!videoEl || token !== startupPlaybackTokenRef.current || !startupPlaybackPendingRef.current) return

    startupPlaybackPendingRef.current = false
    startupPlaybackLaunchingRef.current = false
    applyStartupResumeTime()

    try {
      await videoEl.play()
      if (!videoEl.paused) {
        setIsPlaying(true)
      }
      if (audioCtxRef.current?.state === 'suspended') {
        await audioCtxRef.current.resume()
      }
    } catch (error) {
      console.error('Startup video play failed:', error)
    }
  }

  const buildAudioSourceUrl = (trackIndex: number, safeTime: number, embedded?: boolean) => {
    const encoded = encodeURIComponent(currentVideo.file_path)
    if (embedded) {
      return `audio://file/${encoded}?stream=${trackIndex}&time=${safeTime}`
    }
    return `audio://file/${encoded}?track=${trackIndex}&time=${safeTime}`
  }

  const prepareExternalAudioTrack = (
    trackIndex: number,
    time: number,
    isCurrentRequest: () => boolean,
    embedded?: boolean
  ): Promise<boolean> => {
    const audioEl = audioRef.current
    if (!audioEl || !isCurrentRequest()) return Promise.resolve(false)

    const safeTime = Math.max(0, time || 0)
    lastSeekTimeRef.current = safeTime
    setLastSeekTime(safeTime)

    // The torrent audio file may still be downloading its first bytes when we
    // switch — the audio:// handler now waits for real data, but transient
    // failures are possible, so retry a few times before giving up.
    const attemptLoad = (attempt: number): Promise<boolean> => {
      if (attempt >= 4 || !isCurrentRequest()) return Promise.resolve(false)
      audioEl.pause()
      audioEl.volume = volume
      audioEl.defaultPlaybackRate = playbackRate
      audioEl.playbackRate = playbackRate
      audioEl.src = buildAudioSourceUrl(trackIndex, safeTime, embedded)

      return new Promise((resolve) => {
        let settled = false
        const finish = (ready: boolean) => {
          if (settled) return
          settled = true
          clearTimeout(loadTimeout)
          audioEl.removeEventListener('canplay', handleReady)
          audioEl.removeEventListener('loadeddata', handleReady)
          audioEl.removeEventListener('error', handleError)
          audioEl.defaultPlaybackRate = playbackRate
          audioEl.playbackRate = playbackRate
          if (ready) {
            resolve(isCurrentRequest())
          } else if (!isCurrentRequest()) {
            resolve(false)
          } else {
            setTimeout(() => { resolve(attemptLoad(attempt + 1)) }, 1500)
          }
        }
        const handleReady = () => finish(true)
        const handleError = () => finish(false)
        const loadTimeout = setTimeout(() => finish(false), 10000)

        audioEl.addEventListener('canplay', handleReady, { once: true })
        audioEl.addEventListener('loadeddata', handleReady, { once: true })
        audioEl.addEventListener('error', handleError, { once: true })
        audioEl.load()
      })
    }

    return attemptLoad(0)
  }

  const startStartupExternalAudioPlayback = async (trackIndex: number, token: number, embedded?: boolean) => {
    const videoEl = videoRef.current
    const audioEl = audioRef.current
    if (!videoEl || !audioEl || token !== startupPlaybackTokenRef.current || !startupPlaybackPendingRef.current) return

    startupExternalAudioBarrierRef.current = true
    videoEl.pause()
    applyStartupResumeTime()

    const ready = await prepareExternalAudioTrack(
      trackIndex,
      startupResumeTimeRef.current,
      () => token === startupPlaybackTokenRef.current,
      embedded
    )
    if (!ready || token !== startupPlaybackTokenRef.current) {
      startupExternalAudioBarrierRef.current = false
      await releaseStartupVideoPlayback(token)
      return
    }

    startupPlaybackPendingRef.current = false
    startupPlaybackLaunchingRef.current = false
    startupDriftCorrectionUntilRef.current = Date.now() + 5000
    applyStartupResumeTime()

    try {
      // Video first, then audio (see syncSelectedExternalAudio): starting
      // the instantly-ready MP3 before the buffering torrent video banks an
      // "audio early" lead.
      await videoEl.play().catch((error) => console.error('Startup video play failed:', error))
      await audioEl.play().catch((error) => console.error('Startup external audio play failed:', error))
      audioEl.playbackRate = playbackRate
      if (audioCtxRef.current?.state === 'suspended') {
        await audioCtxRef.current.resume()
      }
    } catch (error) {
      console.error('Startup external audio sync play failed:', error)
    } finally {
      startupExternalAudioBarrierRef.current = false
    }
  }

  const startExternalAudioTrack = (trackIndex: number, time: number, shouldPlay: boolean, onReady?: () => void, embedded?: boolean) => {
    const audioEl = audioRef.current
    if (!audioEl) return
    audioFailureCountRef.current = 0

    const attemptLoad = (attempt: number) => {
      if (attempt >= 4) {
        onReady?.()
        return
      }
      if (audioTrackRetryTimerRef.current !== null) {
        window.clearTimeout(audioTrackRetryTimerRef.current)
        audioTrackRetryTimerRef.current = null
      }
      audioTrackSwitchRetryRef.current?.cleanup()
      const reqToken = `at-${Date.now()}-${Math.random().toString(36).slice(2)}`
      const handleErr = () => {
        if (audioTrackSwitchRetryRef.current?.token !== reqToken) return
        audioTrackSwitchRetryRef.current = null
        audioTrackRetryTimerRef.current = window.setTimeout(() => {
          audioTrackRetryTimerRef.current = null
          if (!isPlayerClosingRef.current) attemptLoad(attempt + 1)
        }, 2500)
      }
      audioTrackSwitchRetryRef.current = {
        token: reqToken,
        cleanup: () => audioEl.removeEventListener('error', handleErr)
      }
      audioEl.addEventListener('error', handleErr, { once: true })

      const safeTime = Math.max(0, time || 0)
      lastSeekTimeRef.current = safeTime
      setLastSeekTime(safeTime)
      audioEl.pause()
      audioEl.volume = volume
      audioEl.defaultPlaybackRate = playbackRate
      audioEl.playbackRate = playbackRate
      audioEl.src = buildAudioSourceUrl(trackIndex, safeTime, embedded)
      audioEl.load()

      if (shouldPlay) {
        audioEl.play()
          .then(() => {
            audioEl.playbackRate = playbackRate
            audioTrackSwitchRetryRef.current?.cleanup()
            audioTrackSwitchRetryRef.current = null
            onReady?.()
          })
          .catch((e) => {
            // Autoplay rejection / broken stream: nothing is pending, so release
            // the retry lock — otherwise onPlay/onPlaying and the watchdog are
            // blocked forever and the audio stays silent until the user manually
            // re-selects the track.
            console.log('[Audio] play() rejected in startExternalAudioTrack:', e)
            audioTrackSwitchRetryRef.current?.cleanup()
            audioTrackSwitchRetryRef.current = null
            onReady?.()
          })
      } else {
        // Deliberately not playing yet (video still paused) — the load is done,
        // so release the retry lock. onPlay/onPlaying will start the audio once
        // the video actually begins playing.
        audioTrackSwitchRetryRef.current?.cleanup()
        audioTrackSwitchRetryRef.current = null
        onReady?.()
      }
    }
    attemptLoad(0)
  }

  const syncSelectedExternalAudio = async (
    time: number,
    shouldPlay: boolean,
    isDriftCorrection = false
  ) => {
    const trackObj = availableAudio.find(a => a.id === selectedAudioId)
    const videoEl = videoRef.current
    const audioEl = audioRef.current

    if (!trackObj || trackObj.native || !videoEl || !audioEl) return

    const syncToken = ++externalAudioSeekTokenRef.current
    externalAudioSeekBarrierRef.current = true
    cancelDelayedAudioPause()
    hideBufferingIndicator()
    audioEl.pause()
    // Always pause video while preparing external audio stream to guarantee 0ms desync
    videoEl.pause()

    const safeTime = Math.max(0, time || 0)
    const ready = await prepareExternalAudioTrack(
      trackObj.index,
      safeTime,
      () => syncToken === externalAudioSeekTokenRef.current,
      trackObj.embedded
    )

    if (syncToken !== externalAudioSeekTokenRef.current) {
      return
    }

    externalAudioSeekBarrierRef.current = false

    if (!ready) {
      if (shouldPlay) {
        videoEl.play().catch(e => console.log('Video resume after audio seek failed:', e))
      }
      return
    }

    lastSeekTimeRef.current = safeTime
    setLastSeekTime(safeTime)
    // Only re-seek the video when it actually moved: re-assigning the same
    // time forces a torrent re-buffer (waiting → audio paused → watchdog and
    // drift corrector pile on with more rebuilds — the stutter loop).
    // The assignment below fires a 'seeked' event. Without this flag the
    // onSeeked handler would call syncSelectedExternalAudio again, which
    // re-pauses the video, rebuilds the ffmpeg audio stream and re-seeks —
    // the 1s play / 1s buffer loop seen on track switches and slow swarms.
    if (Math.abs(videoEl.currentTime - safeTime) > 0.25) {
      suppressNextSeekSyncRef.current = true
      videoEl.currentTime = safeTime
      // If Chromium coalesces this seek (same-time assignment) no 'seeked'
      // fires — clear the stale flag so the next genuine seek still syncs.
      setTimeout(() => {
        if (suppressNextSeekSyncRef.current) suppressNextSeekSyncRef.current = false
      }, 1500)
    }

    if (!shouldPlay) {
      return
    }

    try {
      // Start video first, then audio: the MP3 stream is ready instantly
      // while torrent video still buffers, so starting audio first (or both
      // at once) banks a permanent "audio early" lead.
      await videoEl.play().catch((e) => console.log('Video resume after audio seek failed:', e))
      await audioEl.play().catch((e) => console.log('Audio resume after seek failed:', e))
      audioEl.playbackRate = playbackRate
      // Aggressive correction window is for user-initiated (re)starts only.
      // Re-arming it on drift-correction rebuilds makes every rebuild schedule
      // the next one — a self-sustaining reload storm.
      if (!isDriftCorrection) {
        startupDriftCorrectionUntilRef.current = Date.now() + 3000
      }
    } catch (e) {
      console.error('[Audio] Error resuming audio/video after seek:', e)
    }
  }

  const getSelectedExternalAudioTrack = () => {
    const trackObj = availableAudio.find(a => a.id === selectedAudioId)
    return trackObj && !trackObj.native ? trackObj : null
  }

  const resumeNativeVideoAfterSeek = (shouldResume: boolean) => {
    const videoEl = videoRef.current
    if (!shouldResume || !videoEl || getSelectedExternalAudioTrack()) return

    videoEl.play().catch(e => console.log('Video resume after seek failed:', e))
    setIsPlaying(true)
  }

  const resolveTargetAudioTrack = () => {
    if (availableAudio.length === 0) return null
    const seriesKey = getPreferenceSeriesKey(currentVideo)
    const savedPref = localStorage.getItem(getAudioPrefStorageKey(seriesKey))
    const match = findMatchingTrackCandidate(availableAudio, savedPref)
    return (match ? availableAudio.find(a => a.id === match.id) : null) || availableAudio[0]
  }

  useEffect(() => {
    if (!audioProbeReady || availableAudio.length === 0) return
    if (startupPlaybackPendingRef.current) return
    if (!availableAudio.find(a => a.id === selectedAudioId)) {
      const target = resolveTargetAudioTrack()
      if (!target) return

      setSelectedAudioId(target.id)

      if (isMpvMode) {
        if (target.native) {
          void window.api.mpvCommand('setAid', target.mpvAid ?? (target.index + 1))
          if (videoRef.current) videoRef.current.muted = volume === 0
        } else {
          void window.api.mpvCommand('addExternalTorrentAudio', currentVideo.file_path, target.index)
        }
      } else if (!target.native) {
        if (videoRef.current) videoRef.current.muted = true
        if (audioRef.current && videoRef.current) {
          const time = videoRef.current.currentTime
          startExternalAudioTrack(target.index, time, !videoRef.current.paused, undefined, target.embedded)
        }
      } else {
        if (videoRef.current && (videoRef.current as any).audioTracks) {
          const tracks = (videoRef.current as any).audioTracks
          for (let i = 0; i < tracks.length; i++) {
            tracks[i].enabled = i === target.index
          }
        }
        if (videoRef.current) {
          videoRef.current.muted = volume === 0
          setTimeout(primeNativeAudioTrack, 60)
        }
      }
    }
  }, [availableAudio, audioProbeReady, selectedAudioId, currentVideo.id, currentVideo.file_path, currentVideo.series_name, currentVideo.type, currentVideo.tmdb_id, currentVideo.title, currentVideo.folder_name, volume, playbackRate, isMpvMode])

  useEffect(() => {
    if (!hasVideoMetadata || !audioProbeReady || !startupProgressReady || !startupPlaybackPendingRef.current || startupPlaybackLaunchingRef.current) return

    const token = startupPlaybackTokenRef.current
    const target = resolveTargetAudioTrack()

    if (!target) {
      startupPlaybackLaunchingRef.current = true
      void releaseStartupVideoPlayback(token)
      return
    }

    startupPlaybackLaunchingRef.current = true
    if (selectedAudioId !== target.id) {
      setSelectedAudioId(target.id)
    }

    if (isMpvMode) {
      if (target.native) {
        void window.api.mpvCommand('setAid', target.mpvAid ?? (target.index + 1))
        if (videoRef.current) videoRef.current.muted = volume === 0
      } else {
        void window.api.mpvCommand('addExternalTorrentAudio', currentVideo.file_path, target.index)
      }
      void releaseStartupVideoPlayback(token)
      return
    }

    if (target.native) {
      if (videoRef.current && (videoRef.current as any).audioTracks) {
        const tracks = (videoRef.current as any).audioTracks
        for (let i = 0; i < tracks.length; i++) {
          tracks[i].enabled = i === target.index
        }
      }
      if (videoRef.current) {
        videoRef.current.muted = volume === 0
        setTimeout(primeNativeAudioTrack, 60)
      }
      void releaseStartupVideoPlayback(token)
      return
    }

    if (videoRef.current) {
      videoRef.current.muted = true
    }
    void startStartupExternalAudioPlayback(target.index, token, target.embedded)
  }, [availableAudio, audioProbeReady, currentVideo.id, currentVideo.series_name, currentVideo.type, currentVideo.tmdb_id, currentVideo.title, currentVideo.folder_name, hasVideoMetadata, isMpvMode, selectedAudioId, startupProgressReady, volume])

  useEffect(() => {
    if (seekPopup.show) {
      const timer = setTimeout(() => {
        setSeekPopup(prev => ({ ...prev, show: false }))
      }, 1300)
      return () => clearTimeout(timer)
    }
  }, [seekPopup.id, seekPopup.show])

  useEffect(() => {
    if (!fullscreenPopup.show) return
    const timer = setTimeout(() => {
      setFullscreenPopup(previous => ({ ...previous, show: false }))
    }, 1100)
    return () => clearTimeout(timer)
  }, [fullscreenPopup.id, fullscreenPopup.show])

  useEffect(() => {
    let isCancelled = false
    let metadataTrackLoader: (() => void) | null = null
    const startupVideoEl = videoRef.current
    clearPlayerRuntimeWork(false)
    const sessionToken = playerSessionTokenRef.current

    const fetchProgress = async () => {
      // Explicit one-click resume target (Detail/Home pass resumeFrom) always wins.
      const explicitResume = Math.max(0, Number((currentVideo as any).resumeFrom) || 0)
      if (explicitResume > 0 && !(forceRestart || forceRestartRef.current)) {
        startupResumeTimeRef.current = explicitResume
        if (videoRef.current && videoRef.current.readyState >= 1) {
          applyStartupResumeTime()
        }
        if (!isCancelled) setStartupProgressReady(true)
        return
      }
      const isOnlineTorrentStream = isTorrentStreamPath(currentVideo.file_path) || (currentVideo.id < 0 && !currentVideo.file_path?.includes(':') && !currentVideo.file_path?.startsWith('/'))
      if (isOnlineTorrentStream) {
        // Online stream: restore source-agnostic position by TMDB identity.
        const streamIdent = getStreamResumeIdentity(currentVideo)
        if (!streamIdent || !isOnlineProgressEnabled()) {
          startupResumeTimeRef.current = explicitResume
          if (!isCancelled) setStartupProgressReady(true)
          return
        }
        try {
          const row = await safeGetStreamProgress(
            streamIdent.tmdb_id, streamIdent.media_type, streamIdent.season, streamIdent.episode
          )
          if (isCancelled || isPlayerClosingRef.current || sessionToken !== playerSessionTokenRef.current) return
          let targetTime = row?.position || explicitResume
          if (row?.completed) targetTime = 0
          if (forceRestart || forceRestartRef.current) {
            targetTime = 0
            forceRestartRef.current = false
            setForceRestart(false)
          }
          startupResumeTimeRef.current = Math.max(0, targetTime)
          if (videoRef.current && targetTime > 0 && videoRef.current.readyState >= 1) {
            applyStartupResumeTime()
          }
        } catch (err) {
          console.warn('[StreamResume] progress lookup failed:', err)
          startupResumeTimeRef.current = explicitResume
        }
        if (!isCancelled) setStartupProgressReady(true)
        return
      }
      const progress = await window.api.getVideoProgress(currentVideo.id)
      if (isCancelled || isPlayerClosingRef.current || sessionToken !== playerSessionTokenRef.current) return
      let targetTime = progress?.last_watched_time || 0
      
      if (progress?.completed) {
        targetTime = 0
      }
      
      if (forceRestart || forceRestartRef.current) {
        targetTime = 0
        forceRestartRef.current = false
        setForceRestart(false)
      }

      startupResumeTimeRef.current = Math.max(0, targetTime)

      if (videoRef.current && targetTime > 0 && videoRef.current.readyState >= 1) {
        applyStartupResumeTime()
      }

      if (!isCancelled) setStartupProgressReady(true)
    }

    const restorePreferredSubtitle = async (srtPath: string | null, embeddedS: any[]) => {
      const seriesKey = getPreferenceSeriesKey(currentVideo)
      const savedSubPref = localStorage.getItem(getSubtitlePrefStorageKey(seriesKey))
      const seriesSubtitleAutoLoad = localStorage.getItem(getSeriesSubtitleAutoLoadStorageKey(seriesKey))
      const candidates = buildSubtitleCandidates(srtPath, embeddedS)
      const restoredId = resolveRestoredSubtitleId(candidates, {
        savedSubPref,
        seriesSubtitleAutoLoad,
        isSeries: currentVideo.type === 'series',
        hasExternalSrt: Boolean(srtPath),
      })

      if (restoredId) {
        await selectSubtitleTrack(restoredId, {
          closeMenu: false,
          persistPreference: false,
          externalSubtitlePath: srtPath
        })
      } else {
        clearActiveSubtitleSelection(false)
      }
    }

    const fetchMediaTracks = async () => {
      try {
        if (isTorrentStreamPath(currentVideo.file_path)) {
          setSubtitlePath(null)
          setEmbeddedSubs([])
          setAudioProbeReady(false)
          let torrentAudio: any[] = []
          try {
            const embeddedA = await window.api.getEmbeddedAudio(currentVideo.file_path)
            if (isCancelled || isPlayerClosingRef.current || sessionToken !== playerSessionTokenRef.current) return
            torrentAudio = embeddedA || []
          } catch (err) {
            console.error('Torrent audio probe failed:', err)
          }
          setEmbeddedAudio(torrentAudio)
          setAudioProbeReady(true)
          console.log('[Audio] Torrent probe result for', currentVideo.file_path, JSON.stringify(torrentAudio))
          if (torrentAudio.length === 0) {
            forceTorrentNativeAudio()
          }
          try {
            const embeddedS = await window.api.getEmbeddedSubtitles(currentVideo.file_path)
            if (!isCancelled && !isPlayerClosingRef.current && sessionToken === playerSessionTokenRef.current) {
              setEmbeddedSubs(embeddedS || [])
              await restorePreferredSubtitle(null, embeddedS || [])
            }
          } catch (err) {
            console.error('Torrent subtitle probe failed:', err)
            if (!isCancelled && !isPlayerClosingRef.current && sessionToken === playerSessionTokenRef.current) {
              clearActiveSubtitleSelection(false)
            }
          }
          return
        }
        setSelectedAudioId('')
        const srt = await window.api.getSubtitlePath(currentVideo.file_path)
        if (isCancelled || isPlayerClosingRef.current || sessionToken !== playerSessionTokenRef.current) return
        if (srt) setSubtitlePath(srt)
        else setSubtitlePath(null)

        const [embeddedS, embeddedA] = await Promise.all([
          window.api.getEmbeddedSubtitles(currentVideo.file_path),
          window.api.getEmbeddedAudio(currentVideo.file_path)
        ])
        if (isCancelled || isPlayerClosingRef.current || sessionToken !== playerSessionTokenRef.current) return
        setEmbeddedSubs(embeddedS || [])
        setEmbeddedAudio(embeddedA || [])
        setAudioProbeReady(true)

        await restorePreferredSubtitle(srt, embeddedS || [])
      } catch (err) {
        console.error('Failed to get embedded tracks:', err)
      } finally {
        if (!isCancelled && !isPlayerClosingRef.current && sessionToken === playerSessionTokenRef.current) {
          setAudioProbeReady(true)
        }
      }
    }

    // ── Reset external audio to prevent stale audio bleed on episode switch ──
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.removeAttribute('src')
      audioRef.current.load()
    }
    lastSeekTimeRef.current = 0
    setLastSeekTime(0)
    startupPlaybackTokenRef.current += 1
    startupPlaybackPendingRef.current = true
    startupPlaybackLaunchingRef.current = false
    startupResumeTimeRef.current = 0
    startupExternalAudioBarrierRef.current = false
    startupDriftCorrectionUntilRef.current = 0
    driftReloadThrottleRef.current = 0
    starvingReloadStreakRef.current = 0
    strainHealthyChecksRef.current = 0
    audioStrainNoticeShownRef.current = false
    videoNotReadySinceRef.current = 0
    cancelDelayedAudioPause()
    setAudioStrainMode(false)
    lastRelaxedAudioSyncCheckRef.current = 0
    externalAudioSeekBarrierRef.current = false
    externalAudioSeekTokenRef.current = 0
    suppressNextSeekSyncRef.current = false
    // Reset audio track state so the availableAudio effect re-selects properly
    setSelectedAudioId('')
    setAudioTracks([])
    setHasVideoMetadata(false)
    setAudioProbeReady(false)
    setStartupProgressReady(false)
    setEmbeddedAudio([])
    setEmbeddedSubs([])
    setAudioTrackSwitching(false)
    if (audioTrackRetryTimerRef.current !== null) {
      window.clearTimeout(audioTrackRetryTimerRef.current)
      audioTrackRetryTimerRef.current = null
    }
    audioTrackSwitchRetryRef.current?.cleanup()
    audioTrackSwitchRetryRef.current = null
    setPlaybackError(null)
    clearActiveSubtitleSelection(false)
    setConvertedSubPaths(new Map())
    setMediaInfo(null)
    setTmdbInfo(null)
    setShowFullOverview(false)
    setShowAllAudioInfo(false)

    clearTorrentOverlayTimers()
    setIsTorrentLoading(isOnlineStreamPath(currentVideo.file_path))
    setTorrentBuffering(false)
    setTorrentLoadingFading(false)
    setTorrentLoadProgress(0)
    setTorrentProgressCycle(c => c + 1)
    setLogoLoadFailed(false)
    setBackdropLoadFailed(false)

    fetchProgress()
    checkNextEpisode(currentVideo)
    setIsPlaying(false)
    if (isMpvMode) {
      setMpvSurfaceReady(false)
      const adapter = mpvAdapterRef.current
      adapter?.resetForNewFile(currentVideo.file_path)
      if (videoRef.current) {
        videoRef.current.volume = volume
        videoRef.current.muted = volume === 0
      }
      metadataTrackLoader = () => {
        setHasVideoMetadata(true)
        setStartupProgressReady(true)
        applyStartupResumeTime()
        void fetchMediaTracks()
      }

      if (adapter && (adapter.readyState >= 1 || adapter.duration > 0 || adapter.videoWidth > 0)) {
        setHasVideoMetadata(true)
        metadataTrackLoader()
      } else {
        adapter?.addEventListener('loadedmetadata', metadataTrackLoader, { once: true })
      }

      void window.api.mpvLoadFile(currentVideo.file_path, { paused: false }).then((res) => {
        if (!res?.ok && !isCancelled) {
          console.error('[MPV] Failed to load file:', res?.error)
          setIsTorrentLoading(false)
          setTorrentBuffering(false)
          setIsBuffering(false)
          setPlaybackError(res?.error || 'Failed to load media in MPV player.')
        }
      })
    } else if (startupVideoEl) {
      startupVideoEl.volume = volume
      startupVideoEl.muted = false
      startupVideoEl.load()

      metadataTrackLoader = () => {
        applyStartupResumeTime()
        void fetchMediaTracks()
      }

      if (startupVideoEl.readyState >= 1) {
        setHasVideoMetadata(true)
        metadataTrackLoader()
      } else {
        startupVideoEl.addEventListener('loadedmetadata', metadataTrackLoader, { once: true })
      }
    }

    // Auto-enter fullscreen on first mount — only when the open came from a
    // user gesture. Programmatic opens (autoplay, prefetches) have no
    // transient activation and the request just throws a console error.
    if (!isMpvMode && !document.fullscreenElement && playerShellRef.current) {
      const nav = navigator as Navigator & { userActivation?: { isActive?: boolean } }
      if (!('userActivation' in navigator) || nav.userActivation?.isActive) {
        playerShellRef.current.requestFullscreen().catch(() => {})
      }
    }

    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement)
    }
    document.addEventListener('fullscreenchange', handleFullscreenChange)

    return () => {
      isCancelled = true
      clearTorrentOverlayTimers()
      if (startupVideoEl && metadataTrackLoader) {
        startupVideoEl.removeEventListener('loadedmetadata', metadataTrackLoader)
      }
      document.removeEventListener('fullscreenchange', handleFullscreenChange)
    }
  }, [currentVideo.id, currentVideo.file_path])

  // Safety watchdog for MPV playback: ensure MPV playback is never left stuck at 0:00
  useEffect(() => {
    if (!isMpvMode) return
    const timer = setTimeout(() => {
      if (startupPlaybackPendingRef.current) {
        startupPlaybackPendingRef.current = false
        startupPlaybackLaunchingRef.current = false
        setHasVideoMetadata(true)
        setStartupProgressReady(true)
        if (videoRef.current) {
          void videoRef.current.play()
          setIsPlaying(true)
        }
      }
    }, 450)
    return () => clearTimeout(timer)
  }, [isMpvMode, currentVideo.id, currentVideo.file_path])

  useEffect(() => {
    let isMounted = true

    window.api.isFullscreen()
      .then((windowFullscreen) => {
        if (isMounted) setIsWindowFullscreen(windowFullscreen)
      })
      .catch(() => {})

    const unsubscribe = window.api.onFullscreenChanged(setIsWindowFullscreen)
    return () => {
      isMounted = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (isMpvMode) {
      setIsPiPSupported(true)
      const adapter = mpvAdapterRef.current
      if (!adapter) return

      const onMpvPipChange = (e: Event) => {
        const detail = (e as CustomEvent<{ active?: boolean; bounds?: { x: number; y: number; width: number; height: number } | null; roundedCorners?: boolean }>).detail
        const active = Boolean(detail?.active)
        if (active && detail?.bounds) {
          pipBoundsRef.current = detail.bounds
        } else if (!active) {
          pipBoundsRef.current = null
        }
        setIsPiPActive(active)
        if (!active) {
          restoreFromPip('mpv-pip-exit')
        }
      }
      adapter.addEventListener('mpvpipchange', onMpvPipChange)

      return () => {
        adapter.removeEventListener('mpvpipchange', onMpvPipChange)
        restoreFromPip('cleanup')
        void window.api.mpvSetPipMode?.(false)
      }
    }

    const videoEl = videoRef.current
    const doc = document as Document & {
      pictureInPictureEnabled?: boolean
      pictureInPictureElement?: Element | null
      exitPictureInPicture?: () => Promise<void>
    }
    const canUsePiP = !!(
      videoEl &&
      doc.pictureInPictureEnabled &&
      typeof (videoEl as HTMLVideoElement & { requestPictureInPicture?: () => Promise<PictureInPictureWindow> }).requestPictureInPicture === 'function'
    )

    setIsPiPSupported(canUsePiP)
    setIsPiPActive(doc.pictureInPictureElement === videoEl)
    if (!videoEl || !canUsePiP) return

    const handleEnterPiP = () => setIsPiPActive(true)
    const handleLeavePiP = () => {
      setIsPiPActive(false)
      // PiP window gone (back-to-tab button, PiP close, or toggle-off):
      // bring the app back. The same video element never stopped playing,
      // so it simply resumes visibly in the original player.
      restoreFromPip('leave-event')
    }

    videoEl.addEventListener('enterpictureinpicture', handleEnterPiP)
    videoEl.addEventListener('leavepictureinpicture', handleLeavePiP)

    return () => {
      videoEl.removeEventListener('enterpictureinpicture', handleEnterPiP)
      videoEl.removeEventListener('leavepictureinpicture', handleLeavePiP)
      // Listeners above are already detached, so the leave-handler can't
      // fire from the exit below — restore explicitly so the app is never
      // left stranded minimized with no PiP window.
      restoreFromPip('cleanup')
      if (doc.pictureInPictureElement === videoEl && doc.exitPictureInPicture) {
        doc.exitPictureInPicture().catch(() => {})
      }
    }
  }, [currentVideo.id, currentVideo.file_path, isMpvMode])




  // ─────────────────────────────────────────────────────────────────────────────
  // ── Subtitle track state ──
  // ─────────────────────────────────────────────────────────────────────────────


  const showVolumeToast = (vol: number, muted: boolean) => {
    setVolumePopup({ show: true, volume: vol, isMuted: muted, id: Date.now() })
    setTimeout(() => {
      setVolumePopup(prev => prev.id === Date.now() ? { ...prev, show: false } : prev)
    }, 1000)
  }

  const applyVolume = (v: number) => {
    const clamped = Math.max(0, Math.min(1, v))
    setVolume(clamped)
    const trackObj = availableAudio.find(a => a.id === selectedAudioId)
    const isExternalAudio = Boolean(trackObj && !trackObj.native)
    if (videoRef.current) {
      videoRef.current.volume = clamped
      if (isExternalAudio) {
        videoRef.current.muted = true
      } else {
        videoRef.current.muted = clamped === 0
      }
    }
    if (audioRef.current) {
      audioRef.current.volume = clamped
      audioRef.current.muted = clamped === 0
    }
    return clamped
  }

  const showSpeedToast = (rate: number) => {
    const id = Date.now()
    setSpeedPopup({ show: true, rate, id })
    setTimeout(() => {
      setSpeedPopup(prev => prev.id === id ? { ...prev, show: false } : prev)
    }, 1000)
  }

  const showTrackToast = (type: 'audio' | 'subtitle' | 'subtitleSync' | 'aspect' | 'skip', text: string) => {
    const id = Date.now()
    setTrackPopup({ show: true, type, text, id })
    setTimeout(() => {
      setTrackPopup(prev => prev.id === id ? { ...prev, show: false } : prev)
    }, 1500)
  }

  const updateSeriesSubtitleStatus = (status: SeriesSubtitleStatus, autoClear = false) => {
    if (seriesSubtitleStatusTimerRef.current) {
      clearTimeout(seriesSubtitleStatusTimerRef.current)
      seriesSubtitleStatusTimerRef.current = null
    }

    setSeriesSubtitleStatus(status)

    if (autoClear) {
      seriesSubtitleStatusTimerRef.current = setTimeout(() => {
        setSeriesSubtitleStatus(null)
        seriesSubtitleStatusTimerRef.current = null
      }, 6500)
    }
  }

  const clearRenderedSubtitle = () => {

  }

  const getSubtitleSourceId = (key: string | null, externalPathOverride?: string | null) => {
    if (key === null) return null
    if (key === 'external-0') {
      const resolvedPath = externalPathOverride ?? subtitlePath ?? currentVideo.file_path
      return `external:${resolvedPath}`
    }

    if (key.startsWith('embedded-')) {
      return `embedded:${key.replace('embedded-', '')}`
    }

    return key
  }

  const applySubtitleOffset = (
    nextOffsetMs: number,
    options: { persist?: boolean; showToast?: boolean } = {}
  ) => {
    const clamped = clampSubtitleOffsetMs(nextOffsetMs)
    subtitleOffsetRef.current = clamped
    setSubtitleOffsetMs(clamped)


    if (options.persist !== false && subtitleOffsetStorageKeyRef.current) {
      localStorage.setItem(subtitleOffsetStorageKeyRef.current, String(clamped))
    }

    if (options.showToast) {
      showTrackToast('subtitleSync', formatSubtitleOffsetMs(clamped))
    }
  }

  const loadSubtitleOffsetForTrack = (key: string | null, externalPathOverride?: string | null) => {
    const sourceId = getSubtitleSourceId(key, externalPathOverride)
    subtitleOffsetStorageKeyRef.current = sourceId
      ? createSubtitleSyncStorageKey(currentVideo.file_path, sourceId)
      : null

    const storedOffset = subtitleOffsetStorageKeyRef.current
      ? parseStoredSubtitleOffsetMs(localStorage.getItem(subtitleOffsetStorageKeyRef.current))
      : 0

    applySubtitleOffset(storedOffset, { persist: false })
  }

  const getSubtitleConversionCacheKey = (key: string, sourceFile: string) => {
    return key === 'external-0'
      ? `external:${sourceFile}`
      : `embedded:${currentVideo.file_path}:${key}`
  }

  const clearActiveSubtitleSelection = (closeMenu = true) => {
    activeSubKeyRef.current = null
    setActiveSubKey(null)
    setSubtitleLoading(false)
    setShowSubtitleSyncPanel(false)
    subtitleCuesRef.current = []
    loadSubtitleOffsetForTrack(null)
    clearRenderedSubtitle()
    if (closeMenu) setShowMediaMenu(false)
  }

  const nudgeSubtitleOffset = (deltaMs: number) => {
    if (activeSubKeyRef.current === null) return
    const nextOffset = subtitleOffsetRef.current + deltaMs
    applySubtitleOffset(nextOffset, { showToast: true })
  }

  const resetSubtitleOffset = () => {
    if (activeSubKeyRef.current === null && subtitleOffsetRef.current === 0) return
    applySubtitleOffset(0, { showToast: true })
  }



  const cycleAspectRatio = () => {
    setAspectMode(prev => {
      const nextIdx = (ASPECT_MODES.indexOf(prev) + 1) % ASPECT_MODES.length;
      const mode = ASPECT_MODES[nextIdx];
      
      let label = 'Fit'
      if (mode === 'cover') label = 'Zoom'
      if (mode === 'fill') label = 'Stretch'
      
      showTrackToast('aspect', label)
      return mode;
    });
  }

  // Initial controls fade out
  useEffect(() => {
    setShowControls(true)
    clearTimeout(window.controlsTimeout)
    window.controlsTimeout = setTimeout(() => setShowControls(false), 4000)
    
    return () => clearTimeout(window.controlsTimeout)
  }, [currentVideo.id])

  useEffect(() => {
    if (onControlsVisibilityChange) {
      onControlsVisibilityChange(showControls)
    }
  }, [showControls, onControlsVisibilityChange])

  // Dedicated Keyboard Shortcuts Effect
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // Only block shortcuts for text inputs / editable fields / selects (not range sliders)
      const active = document.activeElement as HTMLElement | null
      if (active) {
        const tag = active.tagName
        if ((tag === 'INPUT' && (active as HTMLInputElement).type !== 'range') || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) {
          return
        }
      }

      if (!isHost && roomId !== null && ['Space', 'ArrowLeft', 'ArrowRight', 'Equal', 'NumpadAdd', 'Minus', 'NumpadSubtract', 'KeyN'].includes(e.code)) {
        e.preventDefault()
        return
      }

      if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code) || (roomId && e.code === 'KeyV')) e.preventDefault()

      if (roomId && e.code === 'KeyV' && !e.repeat) {
        beginPushToTalk()
        return
      }

      // Space hold = 2x speed
      if (e.code === 'Space' && !e.repeat) {
        spaceHoldTimerRef.current = setTimeout(() => {
          if (videoRef.current && !videoRef.current.paused) {
            isHolding2xRef.current = true
            setIsHolding2x(true)
            videoRef.current.playbackRate = 2
            if (audioRef.current) audioRef.current.playbackRate = 2
            if (isHost) broadcastState({ type: 'SPEED', time: videoRef.current?.currentTime || 0, rate: 2 });
            spaceHoldTimerRef.current = null
            // Imperatively inject toast into the fullscreen container so it is
            // always visible regardless of React stacking context or showControls.
            if (!speedToastRef.current) {
              // Inject keyframe animation once
              const styleId = '__speed_toast_style__'
              if (!document.getElementById(styleId)) {
                const s = document.createElement('style')
                s.id = styleId
                s.textContent = `
                  @keyframes _speedToastIn {
                    from { opacity:0; transform:translateY(-6px); }
                    to   { opacity:1; transform:translateY(0); }
                  }
                  .__speed_toast {
                    animation: _speedToastIn 0.18s ease-out forwards;
                  }
                `
                document.head.appendChild(s)
              }

              // Outer wrapper: full-width row, flex-centered — guarantees pixel-perfect centering
              const wrapper = document.createElement('div')
              wrapper.style.cssText = [
                'position:fixed',
                'top:40px',
                'left:0',
                'right:0',
                'display:flex',
                'justify-content:center',
                'z-index:2147483647',
                'pointer-events:none',
              ].join(';')

              const toast = document.createElement('div')
              toast.className = '__speed_toast'
              toast.style.cssText = [
                'background:rgba(0,0,0,0.5)',
                'backdrop-filter:blur(16px)',
                '-webkit-backdrop-filter:blur(16px)',
                'border:1px solid rgba(255,255,255,0.08)',
                'color:rgba(255,255,255,0.95)',
                'font-size:13px',
                "font-family:'Poppins','Segoe UI Variable','Segoe UI',system-ui,sans-serif",
                'font-weight:700',
                'letter-spacing:0.04em',
                'padding:7px 16px',
                'border-radius:8px',
                'display:flex',
                'align-items:center',
                'gap:8px',
                'pointer-events:none',
                'box-shadow:0 8px 32px rgba(0,0,0,0.45)',
                'white-space:nowrap',
              ].join(';')
              toast.innerHTML = `
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.85">
                  <polygon points="13 19 22 12 13 5 13 19"></polygon>
                  <polygon points="2 19 11 12 2 5 2 19"></polygon>
                </svg>
                <span>2× Speed</span>
              `
              wrapper.appendChild(toast)
              ;(videoRef.current.parentElement || document.body).appendChild(wrapper)
              speedToastRef.current = wrapper
            }
          }
        }, 350)
      }

      switch(e.code) {
        case 'ArrowRight':
          if (!e.repeat) {
            e.preventDefault()
            // Shift + Right = fine seek (3s), plain Right = coarse seek (10s).
            const stepRight = e.shiftKey ? SHIFT_ARROW_SEEK_STEP_SECONDS : ARROW_SEEK_STEP_SECONDS
            // Binge: arrows ride the virtual timeline (can cross episodes).
            if (packTimingRef.current) {
              seekRef.current(stepRight)
              break
            }
            const currentT = videoRef.current?.currentTime ?? 0
            const rawDur = videoRef.current?.duration
            const knownDur = (typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur > 0)
              ? rawDur
              : (Number.isFinite(durationRef.current) && durationRef.current > 1 ? durationRef.current : 0)
            const nextT = knownDur > 0 ? Math.min(knownDur, currentT + stepRight) : currentT + stepRight
            if (videoRef.current) {
              seekWasPlayingRef.current = !videoRef.current.paused
              pendingControlledSeekTimeRef.current = nextT
              pendingControlledSeekSetAtRef.current = Date.now()
              pendingControlledSeekResumeRef.current = seekWasPlayingRef.current
              videoRef.current.currentTime = nextT
              timeRef.current = nextT
              lastTimeUpdateRef.current = Date.now()
              setCurrentTime(nextT)
            }
            if (isHost) broadcastState({ type: 'SEEK', time: nextT });
            setSeekPopup({ show: true, text: `+${stepRight}s`, id: Date.now() })

            arrowHoldTimerRef.current = setTimeout(() => {
              seekPreviewRef.current = videoRef.current?.currentTime ?? 0
              setSeekPreview(seekPreviewRef.current)
              setShowControls(true)
              clearTimeout(window.controlsTimeout)
              if (seekPreviewIntervalRef.current) clearInterval(seekPreviewIntervalRef.current)
              seekPreviewIntervalRef.current = setInterval(() => {
                const dur = videoRef.current?.duration || 1
                // Hold-scrub speed follows the initial step: 3s/100ms for Shift, 10s/100ms otherwise.
                seekPreviewRef.current = Math.min(dur, seekPreviewRef.current + stepRight)
                setSeekPreview(seekPreviewRef.current)
                // Drive the existing thumbnail preview to show frame at this timestamp
                const pct = (seekPreviewRef.current / dur) * 100
                setHoverTime(seekPreviewRef.current)
                setHoverPosition(pct)
              }, 100)
            }, 400)
          }
          break
        case 'ArrowLeft':
          if (!e.repeat) {
            e.preventDefault()
            // Shift + Left = fine seek (-3s), plain Left = coarse seek (-10s).
            const stepLeft = e.shiftKey ? SHIFT_ARROW_SEEK_STEP_SECONDS : ARROW_SEEK_STEP_SECONDS
            if (packTimingRef.current) {
              seekRef.current(-stepLeft)
              break
            }
            const currentT = videoRef.current?.currentTime ?? 0
            const nextT = Math.max(0, currentT - stepLeft)
            if (videoRef.current) {
              seekWasPlayingRef.current = !videoRef.current.paused
              pendingControlledSeekTimeRef.current = nextT
              pendingControlledSeekSetAtRef.current = Date.now()
              pendingControlledSeekResumeRef.current = seekWasPlayingRef.current
              videoRef.current.currentTime = nextT
              timeRef.current = nextT
              lastTimeUpdateRef.current = Date.now()
              setCurrentTime(nextT)
            }
            if (isHost) broadcastState({ type: 'SEEK', time: nextT });
            setSeekPopup({ show: true, text: `-${stepLeft}s`, id: Date.now() })

            arrowHoldTimerRef.current = setTimeout(() => {
              seekPreviewRef.current = videoRef.current?.currentTime ?? 0
              setSeekPreview(seekPreviewRef.current)
              setShowControls(true)
              clearTimeout(window.controlsTimeout)
              if (seekPreviewIntervalRef.current) clearInterval(seekPreviewIntervalRef.current)
              seekPreviewIntervalRef.current = setInterval(() => {
                const dur = videoRef.current?.duration || 1
                // Hold-scrub speed follows the initial step: 3s/100ms for Shift, 10s/100ms otherwise.
                seekPreviewRef.current = Math.max(0, seekPreviewRef.current - stepLeft)
                setSeekPreview(seekPreviewRef.current)
                const pct = (seekPreviewRef.current / dur) * 100
                setHoverTime(seekPreviewRef.current)
                setHoverPosition(pct)
              }, 100)
            }, 400)
          }
          break
        case 'ArrowUp': {
          const nextUp = applyVolume(volume + 0.05)
          showVolumeToast(nextUp, nextUp === 0)
          break
        }
        case 'ArrowDown': {
          const nextDown = applyVolume(volume - 0.05)
          showVolumeToast(nextDown, nextDown === 0)
          break
        }
        case 'KeyM': {
          const nextM = applyVolume(volume === 0 ? 1 : 0)
          showVolumeToast(nextM, nextM === 0)
          break
        }
        case 'KeyF': toggleFullscreen(); break
        case 'KeyP': togglePictureInPicture(); break
        case 'KeyR': cycleAspectRatio(); break
        case 'KeyN': if (currentVideo.type === 'series' && hasNextEpisode && (isHost || roomId === null)) playNextEpisode(); break
        case 'KeyS':
          if (availableSubtitles.length > 0) {
            const subOptions = [
              { id: null, label: 'Off' },
              ...availableSubtitles.map(s => ({ id: s.id, label: s.label }))
            ]
            const currentIndex = subOptions.findIndex(o => o.id === activeSubKey)
            const next = subOptions[(currentIndex + 1) % subOptions.length]
            selectSubtitleTrack(next.id)
            showTrackToast('subtitle', next.label)
          } else {
            showTrackToast('subtitle', 'None Available')
          }
          break
        case 'KeyL':
          if (availableAudio.length > 1) {
            const currentIndex = availableAudio.findIndex(a => a.id === selectedAudioId)
            const nextIdx = (currentIndex + 1) % availableAudio.length
            const nextTrack = availableAudio[nextIdx]
            selectAudioTrack(nextTrack.id)
            showTrackToast('audio', nextTrack.label)
          } else if (availableAudio.length === 1) {
            showTrackToast('audio', availableAudio[0].label)
          } else {
            showTrackToast('audio', 'None Available')
          }
          break
        case 'BracketLeft':
          if (activeSubKeyRef.current !== null) {
            nudgeSubtitleOffset(-SUBTITLE_SYNC_FINE_STEP_MS)
          }
          break
        case 'BracketRight':
          if (activeSubKeyRef.current !== null) {
            nudgeSubtitleOffset(SUBTITLE_SYNC_FINE_STEP_MS)
          }
          break
        case 'Backslash':
          if (activeSubKeyRef.current !== null && subtitleOffsetRef.current !== 0) {
            resetSubtitleOffset()
          }
          break
        case 'Escape':
          if (isMinimized) {
            setIsMinimized(false)
            setShowControls(true)
            break
          }
          if (
            showOnlineSearch ||
            showSubtitleSyncPanel ||
            showSubtitleAppearancePanel ||
            showWatchTogetherState ||
            showEpisodesPanel ||
            showMagnetsPanel ||
            showInfoPanel ||
            showMediaMenu ||
            showAdvancedMenu ||
            showSpeedMenu ||
            showSleepMenu
          ) {
            setShowOnlineSearch(false)
            setShowSubtitleSyncPanel(false)
            setShowSubtitleAppearancePanel(false)
            setShowWatchTogetherState(false)
            setShowEpisodesPanel(false)
            setShowMagnetsPanel(false)
            setShowInfoPanel(false)
            setShowMediaMenu(false)
            setShowAdvancedMenu(false)
            setShowSpeedMenu(false)
            setShowSleepMenu(false)
            break
          }
          onClose()
          break
        case 'KeyI': handleToggleInfoPanel(); break
        case 'Equal':
        case 'NumpadAdd': {
          const nextRate = Math.min(5, Math.round((playbackRate + 0.1) * 10) / 10)
          changeSpeed(nextRate)
          showSpeedToast(nextRate)
          break
        }
        case 'Minus':
        case 'NumpadSubtract': {
          const nextRate = Math.max(0.1, Math.round((playbackRate - 0.1) * 10) / 10)
          changeSpeed(nextRate)
          showSpeedToast(nextRate)
          break
        }
      }
    }

    const handleGlobalKeyUp = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null
      if (active) {
        const tag = active.tagName
        if ((tag === 'INPUT' && (active as HTMLInputElement).type !== 'range') || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) {
          return
        }
      }

      if (!isHost && roomId !== null && ['Space', 'ArrowLeft', 'ArrowRight', 'Equal', 'NumpadAdd', 'Minus', 'NumpadSubtract', 'KeyN'].includes(e.code)) {
        e.preventDefault()
        return
      }

      // Space hold/tap logic on keyup
      if (e.code === 'Space') {
        if (spaceHoldTimerRef.current) { 
          clearTimeout(spaceHoldTimerRef.current); 
          spaceHoldTimerRef.current = null;
          togglePlay();
        } else if (isHolding2x || isHolding2xRef.current) {
          isHolding2xRef.current = false
          setIsHolding2x(false)
          if (videoRef.current) videoRef.current.playbackRate = playbackRate
          if (audioRef.current) audioRef.current.playbackRate = playbackRate
          if (isHost) broadcastState({ type: 'SPEED', time: videoRef.current?.currentTime || 0, rate: playbackRate });
        }
        // Always remove the imperative toast on space release
        if (speedToastRef.current) {
          speedToastRef.current.remove()
          speedToastRef.current = null
        }
      }

      if (roomId && e.code === 'KeyV') {
        e.preventDefault()
        endPushToTalk()
      }

      // Cancel any pending arrow hold timer
      if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
        if (arrowHoldTimerRef.current) { clearTimeout(arrowHoldTimerRef.current); arrowHoldTimerRef.current = null; }
      }

      if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
        if (seekPreviewIntervalRef.current) { clearInterval(seekPreviewIntervalRef.current); seekPreviewIntervalRef.current = null; }
        if (seekPreview !== null) {
          const finalT = seekPreviewRef.current
          if (videoRef.current) {
            pendingControlledSeekTimeRef.current = finalT
            pendingControlledSeekSetAtRef.current = Date.now()
            pendingControlledSeekResumeRef.current = seekWasPlayingRef.current
            videoRef.current.currentTime = finalT
            timeRef.current = finalT
            lastTimeUpdateRef.current = Date.now()
            setCurrentTime(finalT)
            resumeNativeVideoAfterSeek(seekWasPlayingRef.current)
          }
          if (isHost) broadcastState({ type: 'SEEK', time: finalT })
          setSeekPreview(null)
          // Dismiss thumbnail preview
          setHoverTime(null)
          window.controlsTimeout = setTimeout(() => setShowControls(false), 3000)
        }
        isHolding2xRef.current = false
        setIsHolding2x(false)
        setIsHoldingRev2x(false)
      }
    }

    const handleWindowBlur = () => {
      if (spaceHoldTimerRef.current) {
        clearTimeout(spaceHoldTimerRef.current)
        spaceHoldTimerRef.current = null
      }
      if (arrowHoldTimerRef.current) {
        clearTimeout(arrowHoldTimerRef.current)
        arrowHoldTimerRef.current = null
      }
      if (seekPreviewIntervalRef.current) {
        clearInterval(seekPreviewIntervalRef.current)
        seekPreviewIntervalRef.current = null
      }
      if (isHolding2xRef.current) {
        isHolding2xRef.current = false
        setIsHolding2x(false)
        if (videoRef.current) videoRef.current.playbackRate = playbackRate
        if (audioRef.current) audioRef.current.playbackRate = playbackRate
        if (isHost) broadcastState({ type: 'SPEED', time: videoRef.current?.currentTime || 0, rate: playbackRate })
      }
      if (speedToastRef.current) {
        speedToastRef.current.remove()
        speedToastRef.current = null
      }
      setIsHoldingRev2x(false)
      setSeekPreview(null)
    }

    const handleGlobalMouseDown = (e: MouseEvent) => {
      // Mouse button 3 is the standard "Back" button on most mice
      if (e.button === 3) {
        onClose()
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown)
    window.addEventListener('keyup', handleGlobalKeyUp)
    window.addEventListener('blur', handleWindowBlur)
    window.addEventListener('mousedown', handleGlobalMouseDown)
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown)
      window.removeEventListener('keyup', handleGlobalKeyUp)
      window.removeEventListener('blur', handleWindowBlur)
      window.removeEventListener('mousedown', handleGlobalMouseDown)
    }
  }, [currentVideo, hasNextEpisode, availableSubtitles, playbackRate, isHolding2x, isHoldingRev2x, volume, seekPreview, roomId, voiceEnabled, localPeerId, isHost, isWindowFullscreen, isMinimized, showOnlineSearch, showSubtitleSyncPanel, showSubtitleAppearancePanel, showWatchTogetherState, showEpisodesPanel, showMagnetsPanel, showInfoPanel, showMediaMenu, showAdvancedMenu, showSpeedMenu, showSleepMenu])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    const canControl = isHost || roomId === null
    // Shared ±10s step used by the PiP window buttons (binge-aware via seekRef).
    const seekBy = (seconds: number) => {
      if (!canControl || !videoRef.current) return
      seekRef.current(seconds)
    }
    try {
      ms.setActionHandler('play', () => {
        if (!canControl) return
        if (videoRef.current && videoRef.current.paused) {
          videoRef.current.play()
          setIsPlaying(true)
        }
      })
      ms.setActionHandler('pause', () => {
        if (!canControl) return
        if (videoRef.current && !videoRef.current.paused) {
          videoRef.current.pause()
          setIsPlaying(false)
        }
      })
      // PiP window −10s / +10s buttons.
      ms.setActionHandler('seekbackward', () => seekBy(-10))
      ms.setActionHandler('seekforward', () => seekBy(10))
      // PiP scrub bar (only appears when this handler is set).
      ms.setActionHandler('seekto', (details) => {
        if (!canControl || !videoRef.current) return
        const seekTime = (details as MediaSessionActionDetails)?.seekTime
        if (typeof seekTime === 'number' && Number.isFinite(seekTime)) {
          seekToTimeRef.current(seekTime)
        }
      })
      // PiP "next" button — series with a following episode only.
      if (currentVideo.type === 'series' && hasNextEpisode) {
        ms.setActionHandler('nexttrack', () => {
          if (canControl) playNextEpisodeRef.current()
        })
      } else {
        ms.setActionHandler('nexttrack', null)
      }
    } catch (e) {
      // Unsupported action on this platform — ignore.
    }
    return () => {
      try {
        ms.setActionHandler('play', null)
        ms.setActionHandler('pause', null)
        ms.setActionHandler('seekbackward', null)
        ms.setActionHandler('seekforward', null)
        ms.setActionHandler('seekto', null)
        ms.setActionHandler('nexttrack', null)
      } catch (e) {
        // ignore
      }
    }
  }, [isHost, roomId, currentVideo, hasNextEpisode])

  // PiP window title / thumbnail.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    try {
      const isSeries = currentVideo.type === 'series'
      const title = isSeries && currentVideo.series_name ? currentVideo.series_name : currentVideo.title
      const episodeLabel = isSeries && currentVideo.season != null && currentVideo.episode != null
        ? `S${currentVideo.season} E${currentVideo.episode}`
        : currentVideo.release_year ? String(currentVideo.release_year) : 'MyCinema'
      const artworkUrl = getArtworkUrl(currentVideo.poster_path, 'w342')
      navigator.mediaSession.metadata = new MediaMetadata({
        title,
        artist: episodeLabel,
        album: 'MyCinema',
        artwork: artworkUrl && artworkUrl.startsWith('http')
          ? [{ src: artworkUrl, sizes: '342x513', type: 'image/jpeg' }]
          : []
      })
    } catch (e) {
      // ignore
    }
  }, [currentVideo])

  // PiP play/pause icon state.
  useEffect(() => {
    try {
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused'
      }
    } catch (e) {
      // ignore
    }
  }, [isPlaying])

  // PiP scrub-bar position (Chromium extrapolates between updates).
  useEffect(() => {
    if (!isPiPActive || !('mediaSession' in navigator)) return
    const updatePosition = () => {
      try {
        const el = videoRef.current
        if (el && Number.isFinite(el.duration) && el.duration > 0) {
          navigator.mediaSession.setPositionState({
            duration: el.duration,
            playbackRate: el.playbackRate || 1,
            position: Math.max(0, Math.min(el.currentTime, el.duration))
          })
        }
      } catch (e) {
        // ignore
      }
    }
    updatePosition()
    const timer = window.setInterval(updatePosition, 2000)
    return () => window.clearInterval(timer)
  }, [isPiPActive])

  // Taskbar thumbnail buttons (-10s / play-pause / +10s) while PiP floats.
  useEffect(() => {
    const cleanup = window.api.onThumbarCommand((command: string) => {
      const videoEl = videoRef.current
      if (!videoEl) return
      if (isHost || roomId !== null) return
      if (command === 'seek-back') {
        seekToTimeRef.current(Math.max(0, videoEl.currentTime - 10))
      } else if (command === 'seek-forward') {
        const dur = Number.isFinite(videoEl.duration) ? videoEl.duration : Infinity
        seekToTimeRef.current(Math.min(dur, videoEl.currentTime + 10))
      } else if (command === 'toggle-play') {
        if (videoEl.paused) {
          videoEl.play().catch(() => {})
          setIsPlaying(true)
        } else {
          videoEl.pause()
          setIsPlaying(false)
        }
      }
    })
    return cleanup
  }, [isHost, roomId])

  // Keep the taskbar play/pause glyph in sync while PiP is active.
  useEffect(() => {
    if (isPiPActive) pushPipThumbar(isPlaying)
  }, [isPiPActive, isPlaying])

  useEffect(() => {
    const isOnlineTorrentStream = isTorrentStreamPath(currentVideo.file_path) || (currentVideo.id < 0 && !currentVideo.file_path?.includes(':') && !currentVideo.file_path?.startsWith('/'))
    if (isOnlineTorrentStream || currentVideo.id <= 0) return

    const interval = setInterval(() => {
      if (videoRef.current && !videoRef.current.paused) {
        const time = videoRef.current.currentTime
        const total = videoRef.current.duration || 1
        const completed = time / total > 0.95
        
        timeRef.current = time
        durationRef.current = total
        
        window.api.updateVideoProgress(currentVideo.id, time, completed, false)
      }
    }, 60000)

    return () => {
      clearInterval(interval)
      const time = timeRef.current
      const total = durationRef.current || 1
      const completed = time / total > 0.95
      window.api.updateVideoProgress(currentVideo.id, time, completed, true)
    }
  }, [currentVideo.id])

  // Online streams: persist position by TMDB identity (source-agnostic resume).
  useEffect(() => {
    if (!isTorrentStreamPath(currentVideo.file_path)) return
    const streamIdent = getStreamResumeIdentity(currentVideo)
    if (!streamIdent) return
    if (!isOnlineProgressEnabled()) return

    const snapshot = buildStreamResumeSnapshot(currentVideo)
    // #3: auto-follow series for new-episode alerts once the watch is
    // meaningful (>2 min, >10%, or completed). Fired once per stream identity.
    let followSent = false
    const maybeAutoFollowSeries = (time: number, total: number, completed: boolean) => {
      if (followSent || currentVideo.type !== 'series' || !streamIdent.tmdb_id) return
      const meaningful = completed || time >= 120 || (total > 0 && time / total >= 0.1)
      if (!meaningful) return
      followSent = true
      void safeFollowSeries({
        tmdb_id: streamIdent.tmdb_id,
        title: snapshot.title,
        poster_path: snapshot.poster_path,
        backdrop_path: snapshot.backdrop_path,
        overview: snapshot.overview,
        season: streamIdent.season,
        episode: streamIdent.episode
      }).then(res => {
        if (res?.isNew) {
          window.dispatchEvent(new CustomEvent(FOLLOW_TOAST_EVENT, {
            detail: {
              title: snapshot.title,
              dropSeason: res?.hasNewDrop ? res?.dropSeason : undefined,
              dropEpisode: res?.hasNewDrop ? res?.dropEpisode : undefined
            }
          }))
        }
      })
    }
    const saveStreamPosition = (isClosing: boolean) => {
      if (!isOnlineProgressEnabled()) return
      const time = Number(timeRef.current) || 0
      const total = Number(durationRef.current) || Number(videoRef.current?.duration) || 0
      if (!isClosing && time < 10) return
      const completed = total > 0 && time / total > 0.95
      safeUpdateStreamProgress({
        ...streamIdent,
        ...snapshot,
        position: time,
        duration: total,
        completed,
        source_magnet: (currentVideo as any).sourceMagnet || null,
        file_index: parsePackFileIndex(currentVideo.file_path),
        isClosing
      })
    }

    const interval = setInterval(() => {
      if (videoRef.current && !videoRef.current.paused) {
        timeRef.current = videoRef.current.currentTime
        const total = Number(videoRef.current.duration)
        if (Number.isFinite(total) && total > 0) durationRef.current = total
        saveStreamPosition(false)
        const done = (Number(durationRef.current) || 0) > 0 &&
          timeRef.current / (Number(durationRef.current) || 1) > 0.95
        maybeAutoFollowSeries(timeRef.current, Number(durationRef.current) || 0, done)
      }
    }, 20000)

    return () => {
      clearInterval(interval)
      // A pack switch already flushed this file's real end position — don't
      // let the zeroed clock overwrite it.
      if (skipStreamSaveForRef.current != null && skipStreamSaveForRef.current === currentVideo.file_path) {
        skipStreamSaveForRef.current = null
      } else {
        saveStreamPosition(true)
      }
      const total = Number(durationRef.current) || 0
      const done = total > 0 && (Number(timeRef.current) || 0) / total > 0.95
      maybeAutoFollowSeries(Number(timeRef.current) || 0, total, done)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentVideo.file_path, (currentVideo as any).tmdb_id, (currentVideo as any).season, (currentVideo as any).episode])

  useEffect(() => {
    const driftInterval = setInterval(() => {
      const videoEl = videoRef.current
      const audioEl = audioRef.current
      if (!isPlaying || !videoEl || !audioEl || !audioEl.src || isSeeking) return
      // Never touch the audio element while a track switch or seek sync is in
      // flight — the reload logic owns it during those windows.
      if (externalAudioSeekBarrierRef.current || startupExternalAudioBarrierRef.current || audioTrackSwitchRetryRef.current || audioTrackSwitching) return

      const trackObj = availableAudio.find(a => a.id === selectedAudioId)
      if (!trackObj || trackObj.native) return

      // CRITICAL: If the video is buffering or paused, audio MUST be paused and never drifting.
      // Sub-second stalls ride through (unified with the waiting-event grace)
      // so micro-buffering doesn't pause/resume audio 5x a second.
      if (videoEl.paused || videoEl.readyState < 3 || isBuffering || torrentBuffering || isTorrentLoading) {
        if (!audioEl.paused) {
          const stallNow = Date.now()
          if (!videoNotReadySinceRef.current) videoNotReadySinceRef.current = stallNow
          if (stallNow - videoNotReadySinceRef.current > 800) {
            audioEl.pause()
          }
        }
        return
      }
      videoNotReadySinceRef.current = 0

      if (audioEl.paused || audioEl.readyState < 2) {
        if (!audioEl.error && audioEl.paused && !videoEl.paused) {
          audioEl.play().catch(() => {})
        }
        return
      }

      const expectedTime = videoEl.currentTime - lastSeekTimeRef.current
      if (expectedTime < 0) return
      const drift = audioEl.currentTime - expectedTime
      const driftAbs = Math.abs(drift)
      // Video hasn't rendered frame 1 yet (cold torrent, first bytes still
      // arriving): the audio stream is fine, there's just nothing to sync to.
      // Park audio and wait — rebuilding here loops forever against a frozen
      // video (audio 1.3s → 2.0s → 2.3s while video sits at 0.00). The
      // onPlaying handler resumes audio the moment video starts.
      if (expectedTime < 0.5 && drift > 0.05) {
        if (!audioEl.paused) audioEl.pause()
        return
      }
      // Recovery: audio locked back in for ~15s straight → restore full
      // enhancement and re-arm the strain notice.
      if (audioStrainMode) {
        if (driftAbs < 0.15) {
          strainHealthyChecksRef.current += 1
          if (strainHealthyChecksRef.current >= 75) {
            strainHealthyChecksRef.current = 0
            starvingReloadStreakRef.current = 0
            audioStrainNoticeShownRef.current = false
            setAudioStrainMode(false)
          }
        } else {
          strainHealthyChecksRef.current = 0
        }
      }
      // First seconds after (re)starting external audio: the MP3 stream is
      // ready instantly while torrent video still buffers, so audio banks a
      // permanent lead unless corrected aggressively here.
      const inStartupWindow = Date.now() < startupDriftCorrectionUntilRef.current

      // Medium/large drift: rebuild the audio stream at the current video
      // time. (The stream is progressive with `Accept-Ranges: none`, so the
      // audio element itself can't seek — a fresh ffmpeg stream is the only
      // exact correction.) This also closes the old 0.5s–1.2s dead band where
      // NOTHING was corrected, which is why a startup/buffering lead survived
      // forever as "audio a bit early".
      if (driftAbs > 0.5 || (inStartupWindow && driftAbs > 0.25)) {
        // Chronic starvation (audio keeps falling behind rebuild after
        // rebuild, e.g. EAC3 transcode under load): rebuilding every few
        // seconds only adds stutter — back off, ease the heaviest renderer,
        // and tell the user once.
        const starving = drift < -1.0
        const chronic = starving && starvingReloadStreakRef.current >= 1
        const cooldownMs = chronic ? 20000 : 6000
        if (Date.now() - driftReloadThrottleRef.current > cooldownMs) {
          driftReloadThrottleRef.current = Date.now()
          starvingReloadStreakRef.current = starving ? starvingReloadStreakRef.current + 1 : 0
          console.log('[Audio] Drift correction reload: video=', videoEl.currentTime.toFixed(2), 'audio=', audioEl.currentTime.toFixed(2), 'expected=', expectedTime.toFixed(2), 'drift=', drift.toFixed(2))
          if (chronic) {
            if (fpsBoostEnabled && !audioStrainMode) {
              setAudioStrainMode(true)
            }
            if (!audioStrainNoticeShownRef.current) {
              audioStrainNoticeShownRef.current = true
              setPerformanceNotice({
                show: true,
                text: 'Audio is falling behind — FPS Boost eased to let it catch up',
                id: Date.now()
              })
            }
          }
          void syncSelectedExternalAudio(videoEl.currentTime, true, true)
        }
      } else if (driftAbs >= 0.04) {
        // Continuous micro-drift correction: smoothly adjust playbackRate
        // If drift > 0, audio is ahead of video -> slow down audio slightly
        // If drift < 0, audio is behind video -> speed up audio slightly
        const targetRate = isHolding2xRef.current ? 2 : playbackRate
        const nudgeFactor = drift > 0 ? 0.95 : 1.05
        audioEl.playbackRate = targetRate * nudgeFactor
      } else if (driftAbs < 0.03) {
        const targetRate = isHolding2xRef.current ? 2 : playbackRate
        if (Math.abs(audioEl.playbackRate - targetRate) > 0.001) {
          // Back in sync -> restore target playback rate
          audioEl.playbackRate = targetRate
        }
      }
    }, 200)
    return () => clearInterval(driftInterval)
  }, [isPlaying, lastSeekTime, isSeeking, selectedAudioId, availableAudio, isBuffering, torrentBuffering, isTorrentLoading, playbackRate, isHolding2x, audioTrackSwitching, fpsBoostEnabled, audioStrainMode])

  // Audio watchdog: if the external audio element dies (404 from a destroyed
  // torrent, a failed drift reload, a stalled ffmpeg stream, an autoplay
  // rejection, ...) the video keeps playing silently because the app mutes the
  // video while an external track is selected. Detect the dead state and
  // reload; after repeated failures fall back to the native embedded track so
  // the user is never left with permanent silence.
  useEffect(() => {
    let lastAudioTime = -1
    let lastAudioWallTime = 0
    const watchdogInterval = setInterval(() => {
      const videoEl = videoRef.current
      const audioEl = audioRef.current
      const trackObj = availableAudio.find(a => a.id === selectedAudioId)
      if (!isPlaying || !trackObj || trackObj.native || !videoEl || !audioEl || !audioEl.src || isSeeking) return
      if (externalAudioSeekBarrierRef.current || startupExternalAudioBarrierRef.current || audioTrackSwitchRetryRef.current) return

      // Do NOT evaluate watchdog or mark audio as dead if video is buffering, paused, or loading
      if (videoEl.paused || videoEl.readyState < 3 || isBuffering || torrentBuffering || isTorrentLoading) return

      const now = Date.now()
      // Merely paused with data available is NOT dead — it just needs play()
      // (e.g. after a video-buffering pause or a rejected play()). Rebuilding
      // the ffmpeg stream here fights the drift corrector and causes the
      // reload storm that freezes audio near 0s and stutters video.
      if (audioEl.paused && !audioEl.error && !audioEl.ended) {
        if (!videoEl.paused) {
          audioEl.play().catch(() => {})
        }
        lastAudioTime = audioEl.currentTime
        lastAudioWallTime = now
        return
      }
      let dead = false
      let reason = ''
      if (audioEl.error) {
        dead = true
        reason = `error=${audioEl.error.code}`
      } else if (audioEl.ended) {
        dead = true
        reason = 'ended'
      } else if (
        !audioEl.paused &&
        audioEl.readyState >= 2 &&
        lastAudioWallTime > 0 &&
        now - lastAudioWallTime > 3500 &&
        Math.abs(audioEl.currentTime - lastAudioTime) < 0.05
      ) {
        dead = true
        reason = `frozen at currentTime=${audioEl.currentTime.toFixed(2)}`
      }

      if (!dead) {
        lastAudioTime = audioEl.currentTime
        lastAudioWallTime = now
        audioFailureCountRef.current = 0
        return
      }

      audioFailureCountRef.current += 1
      if (audioFailureCountRef.current <= 3) {
        console.log(`[Audio] Dead audio detected (${reason}); reload attempt ${audioFailureCountRef.current}/3`)
        lastAudioTime = -1
        lastAudioWallTime = 0
        startExternalAudioTrack(trackObj.index, videoEl.currentTime, true, undefined, trackObj.embedded)
        return
      }

      console.log('[Audio] External audio failed too many times; falling back to native audio')
      audioFailureCountRef.current = 0
      const nativeTrack = availableAudio.find(a => a.native)
      setSelectedAudioId(nativeTrack ? nativeTrack.id : '')
      if (videoEl) {
        videoEl.volume = volume
        videoEl.muted = volume === 0
        const tracks = (videoEl as any).audioTracks
        if (tracks) {
          for (let i = 0; i < tracks.length; i++) {
            tracks[i].enabled = i === (nativeTrack ? nativeTrack.index : 0)
          }
        }
        setTimeout(primeNativeAudioTrack, 60)
      }
      if (audioEl) {
        audioEl.pause()
        audioEl.removeAttribute('src')
        audioEl.load()
      }
      setAudioTrackSwitching(false)
    }, 1000)
    return () => clearInterval(watchdogInterval)
  }, [isPlaying, isSeeking, selectedAudioId, availableAudio, volume])

  const showPlaybackFinished = () => {
    setIsPlaying(false)
    setShowControls(true)
    clearTimeout(window.controlsTimeout)
    // Persist completed state for both local library items and online streams.
    try {
      const cur = currentVideoRef.current
      const total = Number(durationRef.current) || Number(videoRef.current?.duration) || 0
      const at = total > 0 ? total : Number(timeRef.current) || 0
      if (isTorrentStreamPath(cur.file_path)) {
        if (isOnlineProgressEnabled()) {
          const ident = getStreamResumeIdentity(cur)
          if (ident && at > 0) {
            safeUpdateStreamProgress({
              ...ident,
              ...buildStreamResumeSnapshot(cur),
              position: at,
              duration: total,
              completed: true,
              source_magnet: (cur as any).sourceMagnet || null,
              file_index: parsePackFileIndex(cur.file_path),
              isClosing: true,
            })
            skipStreamSaveForRef.current = cur.file_path
          }
        }
      } else if (cur.id >= 0 && at > 0) {
        timeRef.current = at
        setCurrentTime(videoRef.current?.currentTime ?? at)
        window.api.updateVideoProgress(cur.id, at, true, true)
      }
    } catch { /* ignore */ }
    setHasEnded(true)
  }

  const handleEnded = async () => {
    console.log('[VideoPlayer] handleEnded fired. type=', currentVideo.type, 'series_name=', currentVideo.series_name, 'season=', currentVideo.season, 'episode=', currentVideo.episode, 'streamId=', currentVideo.streamSourceId)
    if (packBingeRef.current) {
      const pb = packBingeRef.current
      if (pb.index < pb.files.length - 1) {
        advancePack()
        return
      }
      // Last file of the pack — stay and show the finished screen.
      showPlaybackFinished()
      return
    }
    playNextEpisode()
  }

  const handleReplay = () => {
    const el = videoRef.current
    setHasEnded(false)
    setEpisodeSwitchState(null)
    try {
      if (el) {
        el.currentTime = 0
        timeRef.current = 0
        setCurrentTime(0)
        el.play().then(() => setIsPlaying(true)).catch(() => {})
      }
    } catch { /* ignore */ }
    setShowControls(true)
    clearTimeout(window.controlsTimeout)
    window.controlsTimeout = setTimeout(() => setShowControls(false), 3000)
  }

  // Load the video files inside the current temp stream (season packs expose
  // every episode as a switchable file on the same torrent).
  useEffect(() => {
    setTorrentEpisodes(null)
    const streamId = currentVideo.streamSourceId
    if (!streamId || !isTorrentStreamPath(currentVideo.file_path)) return
    let cancelled = false
    window.api.getTempStreamEpisodes(streamId).then(res => {
      if (cancelled || !res || res.error) return
      setTorrentEpisodes(res.episodes || [])
    }).catch(() => {})
    return () => { cancelled = true }
  }, [currentVideo.file_path, currentVideo.streamSourceId])

  // Enter pack binge mode: same-torrent series pack with 2+ video files plays
  // as one virtual timeline. Built once per stream id; the current ?file=
  // position decides the starting episode.
  useEffect(() => {
    const sid = currentVideo.streamSourceId
    if (!sid || !isTorrentStreamPath(currentVideo.file_path)) {
      setPackBinge(null)
      return
    }
    // A stale binge must never leak into a different stream (e.g. a movie
    // started after a pack) — it would warp the timeline.
    if (packBingeRef.current && packBingeRef.current.sid !== sid) {
      setPackBinge(null)
    }
    if (currentVideo.type !== 'series' || !torrentEpisodes || torrentEpisodes.length < 2) {
      return
    }
    if (packBingeRef.current?.sid === sid) return
    const base = currentVideo.file_path.split('?')[0]
    const files: PackBingeFile[] = [...torrentEpisodes]
      .sort(sortTorrentEpisodes)
      .map(te => {
        const s = te.season ?? null
        const e = te.episode ?? null
        return {
          index: te.index,
          season: s,
          episode: e,
          title: (s != null && e != null && episodeNameMapRef.current[`${s}-${e}`]) || te.fileName.replace(/\.[^/.]+$/, ''),
          url: `${base}?file=${te.index}`
        }
      })
    const at = parsePackFileIndex(currentVideo.file_path)
    const found = at != null ? files.findIndex(f => f.index === at) : -1
    const startIdx = found >= 0 ? found : 0
    setPackBinge({ sid, base, files, index: startIdx, durations: files.map(() => undefined), total: null })
    prioritizePackWindow(sid, files, startIdx)
    setResumeNotice(`Playing all ${files.length} episodes as one video`)
  }, [torrentEpisodes, currentVideo.streamSourceId, currentVideo.file_path, currentVideo.type])

  // Probe per-file durations to build the combined timeline. Strictly
  // SEQUENTIAL (one metadata load at a time) and deferred a few seconds so
  // the playing file's buffering always wins the torrent connection. Priority
  // order: current file, next files, then the rest. The total finalizes as
  // soon as one duration is known (average-filled), refining as probes land.
  const packProbeRef = useRef<{ sid: string; startedAt: number; cancelled: boolean } | null>(null)
  useEffect(() => {
    const pb = packBinge
    if (!pb || pb.total != null) return
    const sid = pb.sid
    if (packProbeRef.current?.sid === sid) return
    const probe = { sid, startedAt: Date.now(), cancelled: false }
    packProbeRef.current = probe
    let settled = false

    const readDurations = () => packBingeRef.current && packBingeRef.current.sid === sid
      ? packBingeRef.current.durations
      : null

    const maybeFinalize = () => {
      if (settled || probe.cancelled) return
      const durations = readDurations()
      if (!durations) return
      const known = durations.filter((d): d is number => typeof d === 'number' && d > 0)
      if (known.length === 0) return
      const allDone = durations.every(d => d !== undefined)
      if (!allDone && Date.now() - probe.startedAt < 8000) return
      const avg = known.reduce((a, b) => a + b, 0) / known.length
      const total = durations.reduce<number>((acc, d) => acc + (typeof d === 'number' && d > 0 ? d : avg), 0)
      if (total <= 0) return
      settled = true
      setPackBinge(prev => (prev && prev.sid === sid && prev.total == null ? { ...prev, total } : prev))
    }

    const probeOne = (i: number): Promise<void> => new Promise(resolve => {
      const current = packBingeRef.current
      const url = current && current.sid === sid ? current.files[i]?.url : undefined
      if (!url) { resolve(); return }
      const el = document.createElement('video') as HTMLVideoElement
      let done = false
      const finish = (d: number | null) => {
        if (done) return
        done = true
        clearTimeout(timer)
        try { el.removeAttribute('src'); el.load() } catch {}
        if (!probe.cancelled) {
          setPackBinge(prev => {
            if (!prev || prev.sid !== sid || prev.durations[i] !== undefined) return prev
            const durations = [...prev.durations]
            durations[i] = d
            return { ...prev, durations }
          })
          // Let state land before reading for finalize.
          setTimeout(() => maybeFinalize(), 0)
        }
        resolve()
      }
      const timer = setTimeout(() => finish(null), 8000)
      el.preload = 'metadata'
      try { (el as any).crossOrigin = 'anonymous' } catch {}
      el.onloadedmetadata = () => {
        const d = Number(el.duration)
        finish(Number.isFinite(d) && d > 0 ? d : null)
      }
      el.onerror = () => finish(null)
      try { el.src = url } catch { finish(null) }
    })

    let startTimer: ReturnType<typeof setTimeout> | null = null
    const run = async () => {
      // Let the playing file buffer first — probing is background work.
      await new Promise(r => { startTimer = setTimeout(r, 4000) })
      if (probe.cancelled) return
      const startIdx = packBingeRef.current && packBingeRef.current.sid === sid
        ? packBingeRef.current.index
        : 0
      const count = packBingeRef.current && packBingeRef.current.sid === sid
        ? packBingeRef.current.files.length
        : 0
      const order: number[] = []
      for (let k = 0; k < count; k++) order.push((startIdx + k) % count)
      for (const i of order) {
        if (probe.cancelled) return
        const durations = readDurations()
        if (!durations) return
        if (durations[i] !== undefined) continue
        await probeOne(i)
      }
      maybeFinalize()
    }
    void run()
    return () => {
      probe.cancelled = true
      packProbeRef.current = null
      if (startTimer) clearTimeout(startTimer)
    }
  }, [packBinge?.sid, packBinge?.total])

  // Apply a cross-file seek once the target file's metadata is ready.
  useEffect(() => {
    if (packPendingSeekRef.current == null) return
    const el = videoRef.current
    if (!el || el.readyState < 1) return
    const want = packPendingSeekRef.current
    const cap = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : want
    packPendingSeekRef.current = null
    try {
      el.currentTime = Math.max(0, Math.min(want, cap))
      timeRef.current = el.currentTime
      setCurrentTime(el.currentTime)
    } catch {}
  }, [currentVideo.file_path, duration])

  // Virtual binge timeline: offsets map each pack file onto one combined
  // duration. Everything below (bar, labels, seeks) uses the display values;
  // the element, subtitles, audio and intro engine stay file-relative.
  const packTiming = React.useMemo(() => {
    if (!packBinge || packBinge.total == null) return null
    const known = packBinge.durations.filter((d): d is number => typeof d === 'number' && d > 0)
    const avg = known.length > 0 ? known.reduce((a, b) => a + b, 0) / known.length : 0
    const durs = packBinge.durations.map(d => (typeof d === 'number' && d > 0 ? d : avg))
    const offsets: number[] = []
    let acc = 0
    for (const d of durs) { offsets.push(acc); acc += d }
    return { offsets, total: acc }
  }, [packBinge])
  packTimingRef.current = packTiming
  const packFileOffset = packTiming
    ? packTiming.offsets[Math.min(Math.max(packBinge?.index ?? 0, 0), packTiming.offsets.length - 1)] ?? 0
    : 0
  const displayDuration = packTiming && packTiming.total > 0 ? packTiming.total : duration
  const displayCurrentTime = packTiming ? Math.min(packFileOffset + currentTime, packTiming.total) : currentTime
  const displayIntroSegments = packTiming
    ? introDbSegments.map(s => ({ ...s, startSec: s.startSec + packFileOffset, endSec: s.endSec + packFileOffset }))
    : introDbSegments

  // Keep the OS/PiP scrub bar on the virtual timeline while binging.
  useEffect(() => {
    if (!('mediaSession' in navigator) || !packTiming) return
    try {
      navigator.mediaSession.setPositionState({
        duration: packTiming.total,
        playbackRate: Number.isFinite(playbackRate) ? playbackRate : 1,
        position: Math.max(0, Math.min(displayCurrentTime, packTiming.total))
      })
    } catch {}
  }, [packTiming, displayCurrentTime, playbackRate])

  // Live progress for the in-player magnets panel
  useEffect(() => {
    const cleanup = window.api.onTorrentSourcesProgress((data: any) => {
      if (!data || data.requestId !== magnetsRequestIdRef.current) return
      if (Array.isArray(data.sources)) {
        setMagnetsSources(data.sources)
      }
      setMagnetsStatus({
        found: Array.isArray(data.sources) ? data.sources.length : 0,
        completed: data.completedProviders || 0,
        total: data.totalProviders || 0,
        cached: Boolean(data.cached),
        done: Boolean(data.done)
      })
      if (data.done || data.error) {
        setMagnetsSearching(false)
        if (data.error && data.error !== 'Source search canceled') setMagnetsError(data.error)
        magnetsRequestIdRef.current = null
      }
    })
    return cleanup
  }, [])

  // Reset the magnets panel when the played file changes
  useEffect(() => {
    setShowMagnetsPanel(false)
    magnetsRequestIdRef.current = null
    setMagnetsSearching(false)
  }, [currentVideo.file_path])

  // Near the end of an episode, silently search and start the next episode's
  // stream so playback continues the moment the current episode ends.
  useEffect(() => {
    if (!isPlaying) return
    let cancelled = false
    let timer: ReturnType<typeof setInterval> | null = null
    const check = () => {
      if (cancelled) return
      // Binge packs switch files instantly on the same torrent — no prefetch.
      if (packBingeRef.current) {
        if (timer) clearInterval(timer)
        timer = null
        return
      }
      const el = videoRef.current
      if (!el || !isFinite(el.duration) || el.duration <= 0 || el.currentTime < 5) return
      const remaining = el.duration - el.currentTime
      if (remaining <= Math.min(120, el.duration * 0.15)) {
        prefetchNextEpisodeRef.current()
        if (timer) clearInterval(timer)
        timer = null
      }
    }
    timer = setInterval(check, 5000)
    check()
    return () => {
      cancelled = true
      if (timer) clearInterval(timer)
    }
  }, [isPlaying, currentVideo.file_path])

  // Abandoned pre-fetched streams must not leak — stop them when the player
  // unmounts or when playback moves to a different file. Never stop the stream
  // that's currently playing: startTempStream reuses an existing torrent by
  // infohash, so the prefetch may reference the SAME stream id we're playing.
  useEffect(() => {
    if (nextEpisodePrefetchRef.current) {
      const stale = nextEpisodePrefetchRef.current
      nextEpisodePrefetchRef.current = null
      if (stale.video.streamSourceId) {
        if (stale.video.streamSourceId !== currentVideo.streamSourceId) {
          console.log('[VideoPlayer] Stopping stale prefetch stream', stale.video.streamSourceId, '| current:', currentVideo.streamSourceId)
          window.api.stopTempStream(stale.video.streamSourceId)
        } else {
          console.log('[VideoPlayer] SKIP stopping prefetch stream', stale.video.streamSourceId, '— it is the current stream')
        }
      }
    }
  }, [currentVideo.file_path])

  useEffect(() => {
    return () => {
      if (nextEpisodePrefetchRef.current) {
        if (nextEpisodePrefetchRef.current.video.streamSourceId) {
          window.api.stopTempStream(nextEpisodePrefetchRef.current.video.streamSourceId)
        }
        nextEpisodePrefetchRef.current = null
      }
    }
  }, [])

  // Roster of switchable episodes: same-torrent files, downloaded episodes,
  // and TMDB catalog entries (streamed via source search on click).
  const mergedEpisodeList = React.useMemo(() => {
    const isStreamingContext = Boolean(currentVideo.streamSourceId) || isTorrentStreamPath(currentVideo.file_path)
    const items: { season: number; episode: number; title: string; source: 'torrent' | 'local' | 'catalog'; video?: Video }[] = []
    const seen = new Set<string>()
    const push = (season: number, episode: number, title: string, source: 'torrent' | 'local' | 'catalog', video?: Video) => {
      const key = `s${season}:e${episode}`
      if (seen.has(key)) return
      seen.add(key)
      items.push({ season, episode, title, source, video })
    }
    if (isStreamingContext) {
      for (const te of torrentEpisodes || []) {
        if (te.episode == null) continue
        const season = te.season ?? 1
        const catalogName = episodeNameMapRef.current[`${season}-${te.episode}`]
        push(season, te.episode, catalogName || te.fileName.replace(/\.[^/.]+$/, ''), 'torrent')
      }
    }
    for (const ep of seriesEpisodes) {
      if (ep.episode == null) continue
      const season = Number(ep.season || 1)
      const title = episodeNameMapRef.current[`${season}-${ep.episode}`] || ep.title || `Episode ${ep.episode}`
      push(season, Number(ep.episode), title, 'local', ep)
    }
    if (isStreamingContext) {
      for (const ce of seriesCatalog) {
        const season = Number(ce.seasonNumber || 1)
        const episode = Number(ce.episodeNumber || 0)
        if (episode <= 0) continue
        push(season, episode, ce.name || `Episode ${episode}`, 'catalog')
      }
    }
    return items.sort((a, b) => a.season - b.season || a.episode - b.episode)
  }, [torrentEpisodes, seriesEpisodes, seriesCatalog, currentVideo.streamSourceId, currentVideo.file_path])

  useEffect(() => {
    if (currentVideo.type !== 'series') return
    const curSeason = Number(currentVideo.season || 1)
    const curEpisode = Number(currentVideo.episode || 0)
    const idx = mergedEpisodeList.findIndex(e => e.season === curSeason && e.episode === curEpisode)
    if (idx !== -1) {
      setHasNextEpisode(idx < mergedEpisodeList.length - 1)
    }
  }, [currentVideo.type, currentVideo.season, currentVideo.episode, mergedEpisodeList])

  // ─── Magnets panel: filter options + filtered list ────────────────────
  const magnetsSeasons = React.useMemo(() => {
    const values = new Set<number>()
    magnetsSources.forEach(source => {
      if (!isSourceSeasonPack(source) && typeof source.parsedSeason === 'number') values.add(source.parsedSeason)
    })
    return Array.from(values).sort((a, b) => a - b)
  }, [magnetsSources])

  const magnetsPackSeasons = React.useMemo(() => {
    const values = new Set<number>()
    magnetsSources.forEach(source => {
      if (isSourceSeasonPack(source) && typeof source.parsedSeason === 'number') values.add(source.parsedSeason)
    })
    return Array.from(values).sort((a, b) => a - b)
  }, [magnetsSources])

  const magnetsEpisodes = React.useMemo(() => {
    if (magnetsSeasonFilter === 'all' || magnetsSeasonFilter === 'packs') return []
    const values = new Set<number>()
    magnetsSources.forEach(source => {
      if (source.parsedSeason === Number(magnetsSeasonFilter) && !isSourceSeasonPack(source) && typeof source.parsedEpisode === 'number') {
        values.add(source.parsedEpisode)
      }
    })
    return Array.from(values).sort((a, b) => a - b)
  }, [magnetsSources, magnetsSeasonFilter])

  const filteredMagnets = React.useMemo(() => {
    return magnetsSources
      .filter(source => {
        if (currentVideo.type === 'series') {
          if (magnetsSeasonFilter === 'packs') {
            if (!isSourceSeasonPack(source)) return false
            if (magnetsPackSeasonFilter !== 'all') return source.parsedSeason === Number(magnetsPackSeasonFilter)
            return true
          }
          if (magnetsSeasonFilter !== 'all') {
            if (source.parsedSeason !== Number(magnetsSeasonFilter) || isSourceSeasonPack(source)) return false
            if (magnetsEpisodeFilter !== 'all') return source.parsedEpisode === Number(magnetsEpisodeFilter)
          }
        }
        return true
      })
      .sort((a, b) => getTorrentSourceHealthScore(b) - getTorrentSourceHealthScore(a))
  }, [magnetsSources, magnetsSeasonFilter, magnetsPackSeasonFilter, magnetsEpisodeFilter, currentVideo.type])

  const currentMagnetHash = getMagnetInfoHash(currentVideo.sourceMagnet)

  const searchAndStreamEpisode = async (targetSeason: number, targetEpisode: number): Promise<Video | null> => {
    const seriesName = currentVideo.series_name || currentVideo.title
    if (!seriesName) return null
    setEpisodeSwitchState({ status: 'searching', label: `Finding sources for S${targetSeason}E${targetEpisode}…` })
    try {
      const requestId = `next-ep-${Date.now()}-${Math.random().toString(36).slice(2)}`
      const sources = await window.api.searchTorrentSources(
        seriesName,
        String(currentVideo.release_year || ''),
        'tv',
        currentVideo.tmdb_id || 0,
        requestId
      )
      const candidates = (sources || []).filter(s =>
        s.parsedEpisode === targetEpisode && (s.parsedSeason ?? 1) === targetSeason
      )
      const best = candidates.sort((a: any, b: any) => (b.seeds || 0) - (a.seeds || 0))[0]
      if (!best?.magnet) {
        setEpisodeSwitchState({ status: 'error', label: `No sources found for S${targetSeason}E${targetEpisode}` })
        return null
      }
      const result = await window.api.startTempStream(best.magnet, `${seriesName} S${targetSeason} E${targetEpisode}`, { season: targetSeason, episode: targetEpisode })
      if (!result?.url) {
        setEpisodeSwitchState({ status: 'error', label: result?.error || 'Failed to start stream' })
        return null
      }
      const previousStreamId = currentVideo.streamSourceId
      if (previousStreamId && previousStreamId !== result.streamId) {
        window.api.stopTempStream(previousStreamId)
      }
      setEpisodeSwitchState(null)
      return {
        ...currentVideo,
        id: -Math.abs(Date.now()),
        title: `${seriesName} S${targetSeason} E${targetEpisode}`,
        season: result.parsedSeason ?? targetSeason,
        episode: result.parsedEpisode ?? targetEpisode,
        file_path: result.url,
        duration: 0,
        isExternal: false,
        streamSourceId: result.streamId,
        sourceMagnet: best.magnet
      }
    } catch (err: any) {
      setEpisodeSwitchState({ status: 'error', label: err?.message || 'Episode stream failed' })
      return null
    }
  }

  const loadTorrentEpisodes = async (): Promise<{ index: number; fileName: string; size: number; season: number | null; episode: number | null; isSeasonPack: boolean }[] | null> => {
    if (torrentEpisodes) return torrentEpisodes
    const streamId = currentVideo.streamSourceId
    if (!streamId) return null
    try {
      const res = await window.api.getTempStreamEpisodes(streamId)
      if (res && !res.error) {
        const eps = res.episodes || []
        setTorrentEpisodes(eps)
        return eps
      }
    } catch {}
    return null
  }

  const resolveEpisodeForPlay = async (targetSeason: number, targetEpisode: number): Promise<Video | null> => {
    // 1. Same torrent (season pack) — instant switch, keep the stream alive
    const currentStreamId = currentVideo.streamSourceId
    const tEpisodes = await loadTorrentEpisodes()
    if (currentStreamId && tEpisodes) {
      const tEp = tEpisodes.find(te => (te.season ?? 1) === targetSeason && te.episode === targetEpisode)
      if (tEp) {
        const base = currentVideo.file_path.split('?')[0]
        return {
          ...currentVideo,
          id: -Math.abs(targetSeason * 1000 + targetEpisode),
          season: targetSeason,
          episode: targetEpisode,
          title: episodeNameMapRef.current[`${targetSeason}-${targetEpisode}`] || tEp.fileName.replace(/\.[^/.]+$/, ''),
          file_path: `${base}?file=${tEp.index}`,
          duration: 0,
          streamSourceId: currentVideo.streamSourceId,
          resumeFrom: 0,
          sourceRefreshed: false
        }
      }
    }
    // 2. Downloaded locally
    const local = seriesEpisodes.find(ep =>
      Number(ep.season || 1) === targetSeason && Number(ep.episode) === targetEpisode
    )
    if (local) return local
    // 3. Source search + new temp stream (only when already in a streaming context)
    const isStreamingContext = Boolean(currentVideo.streamSourceId) || isTorrentStreamPath(currentVideo.file_path)
    if (!isStreamingContext) return null
    return searchAndStreamEpisode(targetSeason, targetEpisode)
  }

  const playEpisode = async (targetSeason: number, targetEpisode: number) => {
    if (Number(currentVideo.season || 1) === targetSeason && Number(currentVideo.episode || 0) === targetEpisode) return
    // Offline-first: a downloaded copy always wins over the stream, even
    // inside a binge (leaving binge mode for the local file).
    const localMatch = seriesEpisodes.find(ep =>
      Number(ep.season || 1) === targetSeason && Number(ep.episode) === targetEpisode
    )
    if (localMatch) {
      setPackBinge(null)
      episodeSwitchOccurredRef.current = true
      setEpisodeSwitchState({ status: 'searching', label: `Preparing S${targetSeason}E${targetEpisode}…` })
      setEpisodeSwitchState(null)
      setCrossFade(true)
      setTimeout(() => {
        forceRestartRef.current = false
        setForceRestart(false)
        setCurrentVideo(localMatch)
      }, 200)
      return
    }
    // Inside a binge, hop within the virtual timeline (no re-search).
    const pb = packBingeRef.current
    if (pb && currentVideo.type === 'series') {
      const k = pb.files.findIndex(f => (f.season ?? 1) === targetSeason && (f.episode ?? -1) === targetEpisode)
      if (k >= 0) {
        if (k === pb.index) return
        episodeSwitchOccurredRef.current = true
        setEpisodeSwitchState({ status: 'searching', label: `Preparing S${targetSeason}E${targetEpisode}…` })
        switchPackFile(k, { fresh: false })
        setEpisodeSwitchState(null)
        return
      }
    }
    episodeSwitchOccurredRef.current = true
    setEpisodeSwitchState({ status: 'searching', label: `Preparing S${targetSeason}E${targetEpisode}…` })
    const resolved = await resolveEpisodeForPlay(targetSeason, targetEpisode)
    if (!resolved) return
    setEpisodeSwitchState(null)
    setCrossFade(true)
    setTimeout(() => {
      // Manual jump: let any saved position resume instead of restarting.
      forceRestartRef.current = false
      setForceRestart(false)
      setCurrentVideo(resolved)
    }, 200)
  }

  // Binge: swap to another pack file on the SAME torrent (instant, no
  // re-search). Per-file progress keeps saving via the normal stream effect
  // because season/episode/file_path all update through setCurrentVideo.
  // fresh=false (manual jumps: panel, Next, scrub) lets a saved position
  // resume; fresh=true (auto-advance at end of file) starts at zero.
  const switchPackFile = (targetIndex: number, opts?: { seekLocal?: number; fresh?: boolean }) => {
    const pb = packBingeRef.current
    if (!pb || targetIndex < 0 || targetIndex >= pb.files.length || targetIndex === pb.index) return
    const f = pb.files[targetIndex]
    if (opts?.seekLocal != null && Number.isFinite(opts.seekLocal)) {
      packPendingSeekRef.current = Math.max(0, opts.seekLocal)
    }
    episodeSwitchOccurredRef.current = true
    const cur = currentVideoRef.current
    const season = f.season ?? Number(cur.season ?? 1)
    const prevEp = Number(cur.episode ?? 0)
    const episode = f.episode ?? (prevEp > 0 ? prevEp + 1 : undefined)
    // Flush the outgoing file's real end position first: the clock is zeroed
    // below, and the save effect's cleanup would otherwise wipe the row.
    if (isOnlineProgressEnabled()) {
      const flushIdent = getStreamResumeIdentity(cur)
      const flushTime = Number(timeRef.current) || 0
      const flushTotal = Number(durationRef.current) || 0
      if (flushIdent && flushTime > 0) {
        safeUpdateStreamProgress({
          ...flushIdent,
          ...buildStreamResumeSnapshot(cur),
          position: flushTime,
          duration: flushTotal,
          completed: flushTotal > 0 && flushTime / flushTotal > 0.95,
          source_magnet: (cur as any).sourceMagnet || null,
          file_index: parsePackFileIndex(cur.file_path),
          isClosing: true
        })
        skipStreamSaveForRef.current = cur.file_path
      }
    }
    setPackBinge({ ...pb, index: targetIndex })
    // Pre-buffer the new current + upcoming file immediately.
    prioritizePackWindow(pb.sid, pb.files, targetIndex)
    // Reset the clock immediately so the bar doesn't spike during crossfade.
    // Stale resume targets must not leak into the new file either.
    timeRef.current = 0
    setCurrentTime(0)
    setCrossFade(true)
    const fresh = opts?.fresh !== false
    setTimeout(() => {
      forceRestartRef.current = fresh
      setForceRestart(fresh)
      setCurrentVideo({
        ...cur,
        id: -Math.abs(Date.now()),
        title: f.title,
        season,
        episode,
        file_path: f.url,
        duration: 0,
        streamSourceId: pb.sid,
        resumeFrom: 0,
        sourceRefreshed: false
      })
    }, 200)
    setResumeNotice(episode != null
      ? `S${season} E${episode} · ${targetIndex + 1}/${pb.files.length}`
      : `Part ${targetIndex + 1}/${pb.files.length}`)
  }

  const advancePack = (opts?: { fresh?: boolean }) => {
    const pb = packBingeRef.current
    if (!pb) return
    if (pb.index >= pb.files.length - 1) {
      setEpisodeSwitchState({ status: 'error', label: 'That was the last episode in this pack' })
      return
    }
    // Auto-advance (ended/outro) starts fresh; manual hops resume.
    switchPackFile(pb.index + 1, { fresh: opts?.fresh !== false })
  }

  // Binge-aware absolute seek: a global timestamp maps onto whichever pack
  // file contains it (switching files first when needed).
  const seekToGlobalTime = (globalTime: number) => {
    const pb = packBingeRef.current
    const timing = packTimingRef.current
    if (!pb || !timing || timing.total <= 0) {
      seekToTime(globalTime)
      return
    }
    const g = Math.max(0, Math.min(globalTime, timing.total))
    let k = 0
    timing.offsets.forEach((off, i) => { if (off <= g + 0.001) k = i })
    const local = Math.max(0, g - timing.offsets[k])
    if (k !== pb.index) switchPackFile(k, { seekLocal: local })
    else seekToTime(local)
  }

  const playNextEpisode = async () => {
    // Binge packs advance inside the virtual timeline, never via re-search.
    // (No timing needed — file order alone advances.)
    if (packBingeRef.current) {
      advancePack()
      return
    }
    if (currentVideo.type === 'series' && currentVideo.series_name) {
      if (episodeTransitionGuardRef.current) return
      episodeTransitionGuardRef.current = true

      const isStreamingContext = Boolean(currentVideo.streamSourceId) || isTorrentStreamPath(currentVideo.file_path)
      const currentSeason = Number(currentVideo.season || 1)
      const currentEpisode = Number(currentVideo.episode || 0)
      let target: { season: number; episode: number } | null = null

      // Check mergedEpisodeList first so season boundaries (e.g. S1E10 -> S2E01) transition correctly
      // and the true last episode of a local series or TMDB-synced catalog never invents a non-existent episode.
      const rosterIndex = mergedEpisodeList.findIndex(entry =>
        entry.season === currentSeason && entry.episode === currentEpisode
      )
      if (rosterIndex !== -1) {
        if (rosterIndex < mergedEpisodeList.length - 1) {
          const next = mergedEpisodeList[rosterIndex + 1]
          target = { season: next.season, episode: next.episode }
        }
      } else if (isStreamingContext && seriesCatalog.length === 0 && currentEpisode > 0) {
        target = { season: currentSeason, episode: currentEpisode + 1 }
      }

      if (target && target.episode > 0) {
        // Fast path: the next episode's stream was pre-fetched while the
        // current episode was nearing its end — switch instantly.
        const key = `s${target.season}:e${target.episode}`
        const prefetched = nextEpisodePrefetchRef.current
        if (prefetched && prefetched.targetKey === key) {
          nextEpisodePrefetchRef.current = null
          episodeSwitchOccurredRef.current = true
          const previousStreamId = currentVideo.streamSourceId
          if (previousStreamId && previousStreamId !== prefetched.video.streamSourceId) {
            window.api.stopTempStream(previousStreamId)
          }
          setCrossFade(true)
          setTimeout(() => {
            forceRestartRef.current = true
            setForceRestart(true)
            setCurrentVideo(prefetched.video)
          }, 200)
          return
        }
        // A prefetch may still be in flight — make it abort itself when it lands.
        episodeSwitchOccurredRef.current = true
        const resolved = await resolveEpisodeForPlay(target.season, target.episode)
        if (resolved) {
          setCrossFade(true)
          setTimeout(() => {
            forceRestartRef.current = true
            setForceRestart(true)
            setCurrentVideo(resolved)
          }, 200)
          return
        }
        // Resolution failed (no sources found) — stay open with the error
        // overlay so the user can retry or pick another episode manually.
        setEpisodeSwitchState({ status: 'error', label: `No sources found for S${target.season}E${target.episode}` })
        episodeTransitionGuardRef.current = false
        return
      }

      // Last resort: advance by torrent file order. Needs zero parsing — even
      // when filenames carry no S/E tags, the next video file in the pack
      // almost always is the next episode.
      const fileIdx = parsePackFileIndex(currentVideo.file_path)
      if (fileIdx != null && torrentEpisodes && torrentEpisodes.length > 1) {
        const ordered = [...torrentEpisodes].sort(sortTorrentEpisodes)
        const pos = ordered.findIndex(e => e.index === fileIdx)
        const nxt = pos >= 0 ? ordered[pos + 1] : undefined
        if (nxt) {
          const base = currentVideo.file_path.split('?')[0]
          const season = nxt.season ?? currentSeason
          const ep = nxt.episode ?? (currentEpisode > 0 ? currentEpisode + 1 : undefined)
          if (ep && ep > 0) {
            episodeSwitchOccurredRef.current = true
            const resolved = {
              ...currentVideo,
              id: -Math.abs(Date.now()),
              title: (nxt.season != null && nxt.episode != null && episodeNameMapRef.current[`${nxt.season}-${nxt.episode}`]) || nxt.fileName.replace(/\.[^/.]+$/, ''),
              season,
              episode: ep,
              file_path: `${base}?file=${nxt.index}`,
              duration: 0,
              streamSourceId: currentVideo.streamSourceId,
              resumeFrom: 0,
              sourceRefreshed: false
            }
            setCrossFade(true)
            setTimeout(() => {
              forceRestartRef.current = true
              setForceRestart(true)
              setCurrentVideo(resolved)
            }, 200)
            return
          }
        }
      }

      // No next-episode candidate (last episode of the season/series) — show the finished end screen cleanly.
      episodeTransitionGuardRef.current = false
      showPlaybackFinished()
    } else {
      const isStream = Boolean(currentVideo.streamSourceId) || isTorrentStreamPath(currentVideo.file_path)
      if (isStream) {
        // Streamed media that lost its series identity must never close the
        // player silently — surface the problem instead.
        console.warn('[VideoPlayer] playNextEpisode: streamed video lacks series info. type=', currentVideo.type, 'series_name=', currentVideo.series_name)
        setEpisodeSwitchState({ status: 'error', label: 'Could not determine the next episode' })
        episodeTransitionGuardRef.current = false
        return
      }

      // Check if continuous local queue / playlist is active
      if (currentVideo.playlist && currentVideo.playlist.length > 0) {
        const curIdx = currentVideo.playlistIndex ?? currentVideo.playlist.findIndex(p => p.id === currentVideo.id)
        if (curIdx >= 0 && curIdx < currentVideo.playlist.length - 1) {
          const nextIdx = curIdx + 1
          const nextVideo = currentVideo.playlist[nextIdx]
          const resolvedNext: Video = {
            ...nextVideo,
            playlist: currentVideo.playlist,
            playlistIndex: nextIdx
          }
          setCrossFade(true)
          setTimeout(() => {
            forceRestartRef.current = true
            setForceRestart(true)
            setCurrentVideo(resolvedNext)
          }, 200)
          episodeTransitionGuardRef.current = false
          return
        }
      }

      episodeTransitionGuardRef.current = false
      // Standalone video finished — stay in the player on an end screen
      // (Replay / Close) instead of dropping to Home. This is the path hit
      // by local files opened from the OS file explorer.
      showPlaybackFinished()
    }
  }

  const prefetchNextEpisode = async () => {
    if (prefetchInFlightRef.current) return
    if (currentVideo.type !== 'series' || !currentVideo.series_name || !currentVideo.streamSourceId) return

    const currentSeason = Number(currentVideo.season || 1)
    const currentEpisode = Number(currentVideo.episode || 0)
    let target: { season: number; episode: number } | null = null

    const rosterIndex = mergedEpisodeList.findIndex(entry =>
      entry.season === currentSeason && entry.episode === currentEpisode
    )
    if (rosterIndex !== -1) {
      if (rosterIndex < mergedEpisodeList.length - 1) {
        const next = mergedEpisodeList[rosterIndex + 1]
        target = { season: next.season, episode: next.episode }
      }
    } else if (seriesCatalog.length === 0 && currentEpisode > 0) {
      target = { season: currentSeason, episode: currentEpisode + 1 }
    }
    if (!target || target.episode <= 0) return

    const key = `s${target.season}:e${target.episode}`
    if (nextEpisodePrefetchRef.current?.targetKey === key) return

    // Same torrent (season pack): switching is instant — nothing to pre-fetch.
    const tEpisodes = await loadTorrentEpisodes()
    if (tEpisodes && tEpisodes.some(te => (te.season ?? 1) === target!.season && te.episode === target!.episode)) return

    prefetchInFlightRef.current = true
    episodeSwitchOccurredRef.current = false
    try {
      const seriesName = currentVideo.series_name || currentVideo.title
      const requestId = `prefetch-${Date.now()}-${Math.random().toString(36).slice(2)}`
      const sources = await window.api.searchTorrentSources(
        seriesName,
        String(currentVideo.release_year || ''),
        'tv',
        currentVideo.tmdb_id || 0,
        requestId
      )
      const candidates = (sources || []).filter(s =>
        s.parsedEpisode === target!.episode && (s.parsedSeason ?? 1) === target!.season
      )
      const best = candidates.sort((a: any, b: any) => (b.seeds || 0) - (a.seeds || 0))[0]
      if (!best?.magnet) return
      // If the only candidate is the torrent we're already streaming, prefetching
      // it would just re-store the current stream id — and a later cleanup could
      // then stop the live stream. The same-torrent switch is instant anyway.
      const bestHash = getMagnetInfoHash(best.magnet)
      const currentHash = getMagnetInfoHash(currentVideo.sourceMagnet)
      if (bestHash && currentHash && bestHash === currentHash) return
      const result = await window.api.startTempStream(
        best.magnet,
        `${seriesName} S${target!.season} E${target!.episode}`,
        { season: target!.season, episode: target!.episode }
      )
      if (!result?.url) return
      if (episodeSwitchOccurredRef.current) {
        // The episode ended (or the user switched) while we were fetching —
        // this stream is no longer needed. But never stop the stream we are
        // currently playing (startTempStream reuses torrents by infohash).
        if (result.streamId && result.streamId !== currentVideo.streamSourceId) {
          window.api.stopTempStream(result.streamId)
        }
        return
      }
      nextEpisodePrefetchRef.current = {
        targetKey: key,
        video: {
          ...currentVideo,
          id: -Math.abs(Date.now()),
          title: `${seriesName} S${target!.season} E${target!.episode}`,
          season: result.parsedSeason ?? target!.season,
          episode: result.parsedEpisode ?? target!.episode,
          file_path: result.url,
          duration: 0,
          isExternal: false,
          streamSourceId: result.streamId,
          sourceMagnet: best.magnet
        }
      }
    } catch {
      // Silent — the ended handler falls back to on-demand resolution.
    } finally {
      prefetchInFlightRef.current = false
    }
  }

  const searchMagnets = async () => {
    const seriesName = currentVideo.series_name || currentVideo.title
    if (!seriesName) return
    setMagnetsSearching(true)
    setMagnetsError(null)
    setMagnetsStatus(prev => ({ ...prev, completed: 0, total: 0, done: false }))
    const requestId = `player-magnets-${Date.now()}-${Math.random().toString(36).slice(2)}`
    magnetsRequestIdRef.current = requestId
    try {
      const results = await window.api.searchTorrentSources(
        seriesName,
        String(currentVideo.release_year || ''),
        currentVideo.type === 'series' ? 'tv' : 'movie',
        currentVideo.tmdb_id || 0,
        requestId
      )
      if (magnetsRequestIdRef.current === requestId) {
        if (Array.isArray(results) && results.length > 0) setMagnetsSources(results)
        setMagnetsSearching(false)
      }
    } catch (err: any) {
      if (magnetsRequestIdRef.current === requestId) {
        setMagnetsSearching(false)
        setMagnetsError(err?.message || 'Search failed')
      }
    }
  }

  const switchMagnet = async (source: any) => {
    const sourceHash = getMagnetInfoHash(source.magnet)
    const currentHash = getMagnetInfoHash(currentVideo.sourceMagnet)
    if (sourceHash && currentHash && sourceHash === currentHash) {
      setShowMagnetsPanel(false)
      return
    }
    if (switchingMagnet === source.magnet) return
    setSwitchingMagnet(source.magnet)
    setMagnetsError(null)
    try {
      const seriesName = currentVideo.series_name || currentVideo.title || 'Stream'
      const episodeHint = (isSourceSeasonPack(source) || !source.parsedEpisode)
        ? { season: source.parsedSeason ?? Number(currentVideo.season || 1), episode: source.parsedEpisode ?? Number(currentVideo.episode || 0) }
        : undefined
      const result = await window.api.startTempStream(source.magnet, seriesName, episodeHint)
      if (!result?.url) {
        setMagnetsError(result?.error || 'Failed to start stream')
        return
      }
      const streamUrl = result.url
      const previousStreamId = currentVideo.streamSourceId
      if (previousStreamId && previousStreamId !== result.streamId) {
        window.api.stopTempStream(previousStreamId)
      }
      setShowMagnetsPanel(false)
      setCrossFade(true)
      setTimeout(() => {
        forceRestartRef.current = true
        setForceRestart(true)
        setCurrentVideo({
          ...currentVideo,
          id: -Math.abs(Date.now()),
          title: seriesName,
          season: result.parsedSeason ?? Number(currentVideo.season || 1),
          episode: result.parsedEpisode ?? Number(currentVideo.episode || 0),
          file_path: streamUrl,
          duration: 0,
          isExternal: false,
          streamSourceId: result.streamId,
          sourceMagnet: source.magnet
        })
      }, 200)
    } catch (err: any) {
      setMagnetsError(err?.message || 'Failed to start stream')
    } finally {
      setSwitchingMagnet(null)
    }
  }

  const handleToggleEpisodesPanel = () => {
    setShowMagnetsPanel(false)
    setShowInfoPanel(false)
    setShowEpisodesPanel(s => !s)
  }

  const handleToggleMagnetsPanel = () => {
    setShowEpisodesPanel(false)
    setShowInfoPanel(false)
    setShowMagnetsPanel(s => {
      const next = !s
      if (next && magnetsSources.length === 0 && !magnetsSearching) {
        setTimeout(() => void searchMagnets(), 50)
      }
      return next
    })
  }

  const togglePlay = (e?: React.MouseEvent | React.KeyboardEvent) => {
    if (e) e.stopPropagation()
    if (!isHost && roomId !== null) return;
    // Pressing play on the finished screen restarts from the beginning
    // (VLC-style) instead of sitting on the last frame.
    if (hasEnded) {
      handleReplay()
      return
    }
    if (videoRef.current) {
      if (videoRef.current.paused) {
        videoRef.current.play()
        setIsPlaying(true)
        if (isHost) broadcastState({ type: 'PLAY', time: videoRef.current.currentTime });
      } else {
        videoRef.current.pause()
        setIsPlaying(false)
        if (isHost) broadcastState({ type: 'PAUSE', time: videoRef.current.currentTime });
      }
    }
  }

  const handleContainerClick = (e: React.MouseEvent) => {
    if (wasHoldingRef.current) return
    if (pipDragSuppressClickRef.current) {
      pipDragSuppressClickRef.current = false
      return
    }

    // Safely enforce visibility extension when a user actively clicks any UI control buttons
    if ((e.target as HTMLElement).closest('.video-controls')) {
      if (clickTimeoutRef.current) {
        clearTimeout(clickTimeoutRef.current)
        clickTimeoutRef.current = null
      }
      setShowControls(true)
      clearTimeout(window.controlsTimeout)
      window.controlsTimeout = setTimeout(() => setShowControls(false), 4000)
      return
    }

    const hadOpenPopup =
      showMediaMenu ||
      showOnlineSearch ||
      showSubtitleSyncPanel ||
      showSpeedMenu ||
      showSleepMenu ||
      showAdvancedMenu ||
      showEpisodesPanel ||
      showMagnetsPanel ||
      showInfoPanel ||
      showWatchTogetherState

    if (hadOpenPopup) {
      if (clickTimeoutRef.current) {
        clearTimeout(clickTimeoutRef.current)
        clickTimeoutRef.current = null
      }
      setShowMediaMenu(false)
      setShowOnlineSearch(false)
      setShowSubtitleSyncPanel(false)
      setShowSpeedMenu(false)
      setShowSleepMenu(false)
      setShowAdvancedMenu(false)
      setShowEpisodesPanel(false)
      setShowInfoPanel(false)
      setShowWatchTogetherState(false)
      return
    }

    if (clickTimeoutRef.current) {
      // A double click/tap on the viewing surface toggles fullscreen (or exits PiP/mini mode).
      clearTimeout(clickTimeoutRef.current)
      clickTimeoutRef.current = null
      if (isMpvMode && isPiPActive) {
        void togglePictureInPicture()
      } else if (isMinimized) {
        void toggleMinimize()
      } else {
        void toggleFullscreen()
      }
    } else {
      // Wait briefly so a potential second tap can take precedence over play/pause.
      clickTimeoutRef.current = setTimeout(() => {
        togglePlay()
        clickTimeoutRef.current = null
      }, DOUBLE_TAP_WINDOW_MS)
    }
  }

  const handlePointerDown = (e: React.PointerEvent | React.TouchEvent | React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('.video-controls')) return
    
    if (holdTimeoutRef.current) clearTimeout(holdTimeoutRef.current)
    wasHoldingRef.current = false
    
    holdTimeoutRef.current = setTimeout(() => {
      if (videoRef.current?.paused) return
      
      wasHoldingRef.current = true
      setIsHolding2x(true)
      
      if (videoRef.current) videoRef.current.playbackRate = 2
      if (audioRef.current) audioRef.current.playbackRate = 2
      if (isHost) broadcastState({ type: 'SPEED', time: videoRef.current?.currentTime || 0, rate: 2 });
    }, 450)
  }

  const handlePointerUpOrLeave = () => {
    if (holdTimeoutRef.current) {
      clearTimeout(holdTimeoutRef.current)
      holdTimeoutRef.current = null
    }

    if (wasHoldingRef.current) {
      setIsHolding2x(false)
      if (videoRef.current) videoRef.current.playbackRate = playbackRate
      if (audioRef.current) audioRef.current.playbackRate = playbackRate
      if (isHost) broadcastState({ type: 'SPEED', time: videoRef.current?.currentTime || 0, rate: playbackRate });
      
      setTimeout(() => {
        wasHoldingRef.current = false
      }, 50)
    }
  }

  const selectAudioTrack = async (trackId: string) => {
    const trackObj = availableAudio.find(a => a.id === trackId)
    if (!trackObj) return
    console.log('[Audio] selectAudioTrack ->', trackId, JSON.stringify({ native: trackObj.native, embedded: trackObj.embedded, index: trackObj.index }))

    const seriesKey = getPreferenceSeriesKey(currentVideo)
    localStorage.setItem(getAudioPrefStorageKey(seriesKey), serializeTrackPreference(availableAudio, trackId))
    setSelectedAudioId(trackId)
    setShowMediaMenu(false)

    if (isMpvMode) {
      setAudioTrackSwitching(false)
      if (trackObj.native) {
        void window.api.mpvCommand('setAid', trackObj.mpvAid ?? (trackObj.index + 1))
        if (videoRef.current) videoRef.current.muted = volume === 0
      } else {
        void window.api.mpvCommand('addExternalTorrentAudio', currentVideo.file_path, trackObj.index)
      }
      return
    }

    if (trackObj.native) {
      setAudioTrackSwitching(false)
      audioTrackSwitchRetryRef.current?.cleanup()
      audioTrackSwitchRetryRef.current = null
      if (audioRef.current) {
        audioRef.current.pause()
        audioRef.current.removeAttribute('src')
        audioRef.current.load()
      }
      if (videoRef.current) {
        // @ts-ignore
        const tracks = videoRef.current.audioTracks
        if (tracks) {
          for (let i = 0; i < tracks.length; i++) {
            tracks[i].enabled = i === trackObj.index
          }
        }
        videoRef.current.muted = volume === 0
        setTimeout(primeNativeAudioTrack, 60)
      }
    } else {
      if (!videoRef.current || !audioRef.current) return
      const videoEl = videoRef.current
      const audioEl = audioRef.current
      const wasPlaying = !videoEl.paused
      const safeTime = Math.max(0, videoEl.currentTime || 0)

      setAudioTrackSwitching(true)
      videoEl.muted = true
      // Pause video temporarily while audio is preparing so video doesn't drift ahead
      videoEl.pause()
      audioEl.pause()

      const switchToken = ++externalAudioSeekTokenRef.current
      externalAudioSeekBarrierRef.current = true
      cancelDelayedAudioPause()

      const ready = await prepareExternalAudioTrack(
        trackObj.index,
        safeTime,
        () => switchToken === externalAudioSeekTokenRef.current,
        trackObj.embedded
      )

      if (switchToken !== externalAudioSeekTokenRef.current) {
        return
      }

      setAudioTrackSwitching(false)
      externalAudioSeekBarrierRef.current = false

      if (!ready) {
        console.warn('[Audio] Failed to prepare external audio track')
        if (wasPlaying) {
          videoEl.play().catch(() => {})
        }
        return
      }

      lastSeekTimeRef.current = safeTime
      setLastSeekTime(safeTime)
      // Same seek-echo guard as syncSelectedExternalAudio: this programmatic
      // seek must not re-enter the external-audio sync (see onSeeked).
      // Skip it when the video is already there — a pointless re-seek forces
      // a torrent re-buffer and feeds the reload stutter loop.
      if (Math.abs(videoEl.currentTime - safeTime) > 0.25) {
        suppressNextSeekSyncRef.current = true
        videoEl.currentTime = safeTime
        // Same staleness guard as above — a coalesced same-time seek fires no
        // 'seeked', so don't let the flag swallow the next genuine user seek.
        setTimeout(() => {
          if (suppressNextSeekSyncRef.current) suppressNextSeekSyncRef.current = false
        }, 1500)
      }

      if (wasPlaying) {
        try {
          // Video first, then audio — the MP3 is ready instantly while the
          // video re-buffers, so audio-first banks an "audio early" lead.
          await videoEl.play().catch(() => {})
          await audioEl.play().catch(() => {})
          audioEl.playbackRate = playbackRate
          startupDriftCorrectionUntilRef.current = Date.now() + 3000
        } catch (e) {
          console.error('[Audio] Playback resume failed after track switch:', e)
        }
      }
    }
  }

  const changeSpeed = (rate: number) => {
    setPlaybackRate(rate)
    if (videoRef.current) videoRef.current.playbackRate = rate
    if (audioRef.current) audioRef.current.playbackRate = rate
    setShowSpeedMenu(false)
    if (isHost) {
      broadcastState({ type: 'SPEED', time: videoRef.current?.currentTime || 0, rate });
    }
  }

  const selectSubtitleTrack = async (
    key: string | null,
    options: {
      closeMenu?: boolean
      persistPreference?: boolean
      presetVttPath?: string | null
      externalSubtitlePath?: string | null
    } = {}
  ) => {
    const seriesKey = getPreferenceSeriesKey(currentVideo)
    const { closeMenu = true, persistPreference = true, presetVttPath = null, externalSubtitlePath } = options
    const loadToken = ++subtitleLoadTokenRef.current
    const sessionToken = playerSessionTokenRef.current

    if (key === null) {
      subtitleLoadTokenRef.current += 1
      if (persistPreference) {
        localStorage.setItem(getSubtitlePrefStorageKey(seriesKey), 'Off')
        localStorage.removeItem(getSeriesSubtitleAutoLoadStorageKey(seriesKey))
      }
      clearActiveSubtitleSelection(closeMenu)
      return
    }

    if (persistPreference) {
      localStorage.setItem(
        getSubtitlePrefStorageKey(seriesKey),
        serializeTrackPreference(availableSubtitles, key)
      )
      if (key === 'external-0' && currentVideo.type === 'series') {
        localStorage.setItem(getSeriesSubtitleAutoLoadStorageKey(seriesKey), SERIES_SUBTITLE_AUTO_LOAD_VALUE)
      } else {
        localStorage.removeItem(getSeriesSubtitleAutoLoadStorageKey(seriesKey))
      }
    }

    setActiveSubKey(key)
    setSubtitleLoading(true)
    if (closeMenu) setShowMediaMenu(false)
    activeSubKeyRef.current = key
    subtitleCuesRef.current = []
    loadSubtitleOffsetForTrack(key, externalSubtitlePath)
    clearRenderedSubtitle()

    try {
      const isExternal = key === 'external-0'
      const trackIndex = isExternal ? 0 : parseInt(key.replace('embedded-', ''), 10)
      const sourceFile = isExternal ? (externalSubtitlePath ?? subtitlePath ?? currentVideo.file_path) : currentVideo.file_path
      const conversionCacheKey = getSubtitleConversionCacheKey(key, sourceFile)
      let vttPath = presetVttPath || convertedSubPaths.get(conversionCacheKey) || null
      if (presetVttPath) {
        setConvertedSubPaths(prev => new Map(prev).set(conversionCacheKey, presetVttPath))
      }

      if (!vttPath) {
        vttPath = await window.api.preConvertSubtitle(sourceFile, trackIndex, isExternal)
        if (
          isPlayerClosingRef.current ||
          loadToken !== subtitleLoadTokenRef.current ||
          sessionToken !== playerSessionTokenRef.current ||
          activeSubKeyRef.current !== key
        ) return
        if (vttPath) setConvertedSubPaths(prev => new Map(prev).set(conversionCacheKey, vttPath!))
      }

      if (!vttPath) {
        if (
          isPlayerClosingRef.current ||
          loadToken !== subtitleLoadTokenRef.current ||
          sessionToken !== playerSessionTokenRef.current ||
          activeSubKeyRef.current !== key
        ) return
        clearRenderedSubtitle()
        setSubtitleLoading(false)
        return
      }

      // Fetch and parse VTT into memory once for high-speed DOM rendering
      const res = await fetch(`media://file/${encodeURIComponent(vttPath)}`)
      const text = await res.text()
      
      // Guard: ignore stale response if user switched tracks during conversion
      if (
        isPlayerClosingRef.current ||
        loadToken !== subtitleLoadTokenRef.current ||
        sessionToken !== playerSessionTokenRef.current ||
        activeSubKeyRef.current !== key
      ) return
      
      const parsedCues = parseVTT(text)
      if (parsedCues.length === 0) {
        console.warn('[Subtitle] Converted track has no readable cues:', key, vttPath)
        activeSubKeyRef.current = null
        setActiveSubKey(null)
        subtitleCuesRef.current = []
        clearRenderedSubtitle()
        showTrackToast('subtitle', 'Not Readable')
        return
      }

      subtitleCuesRef.current = parsedCues
  
      console.log('[Subtitle] Loaded', subtitleCuesRef.current.length, 'cues for', key)
    } catch (err) {
      console.error('[Subtitle] Failed to load cues:', err)
      clearRenderedSubtitle()
    } finally {
      if (
        !isPlayerClosingRef.current &&
        loadToken === subtitleLoadTokenRef.current &&
        sessionToken === playerSessionTokenRef.current &&
        activeSubKeyRef.current === key
      ) setSubtitleLoading(false)
    }
  }

  useEffect(() => {
    if (seriesSubtitleRefreshToken === 0) return

    let isCancelled = false
    const videoToRefresh = currentVideo

    const refreshExternalSubtitle = async () => {
      const seriesKey = getPreferenceSeriesKey(videoToRefresh)
      const savedSubPref = localStorage.getItem(getSubtitlePrefStorageKey(seriesKey))
      if (
        videoToRefresh.type !== 'series' ||
        localStorage.getItem(getSeriesSubtitleAutoLoadStorageKey(seriesKey)) !== SERIES_SUBTITLE_AUTO_LOAD_VALUE ||
        isStoredTrackPreferenceOff(savedSubPref)
      ) {
        return
      }

      const srt = await window.api.getSubtitlePath(videoToRefresh.file_path)
      if (
        isCancelled ||
        isPlayerClosingRef.current ||
        currentVideoRef.current.id !== videoToRefresh.id ||
        !srt
      ) {
        return
      }

      setSubtitlePath(srt)
      await selectSubtitleTrack('external-0', {
        closeMenu: false,
        persistPreference: false,
        externalSubtitlePath: srt,
      })
    }

    void refreshExternalSubtitle()

    return () => {
      isCancelled = true
    }
  }, [seriesSubtitleRefreshToken, currentVideo.id, currentVideo.file_path, currentVideo.series_name])

  // ─── Online Subtitle Search (OpenSubtitles) ──────────────────────────────────
  const getSubtitleSearchLanguage = (sub?: any) => {
    const language = typeof sub?.language === 'string' ? sub.language.trim().toLowerCase() : ''
    return language && language !== 'unknown' ? language : 'en,hi'
  }

  const buildOnlineSubtitleSearchParams = (targetVideo: Video, languages = 'en,hi') => {
    const params: any = {
      languages,
      videoFilePath: targetVideo.file_path,
    }

    const videoAny = targetVideo as any
    if (videoAny.tmdb_id) {
      params.tmdbId = videoAny.tmdb_id
      params.mediaType = targetVideo.type === 'series' ? 'tv' : 'movie'
    } else {
      params.query = targetVideo.type === 'series' && targetVideo.series_name
        ? targetVideo.series_name
        : targetVideo.title
    }

    if (targetVideo.type === 'series') {
      if (targetVideo.season) params.season = targetVideo.season
      if (targetVideo.episode) params.episode = targetVideo.episode
    }

    return params
  }

  const pickBestSubtitleForLanguage = (results: any[], languages: string) => {
    const preferredLanguages = languages
      .split(',')
      .map(language => language.trim().toLowerCase())
      .filter(Boolean)

    if (preferredLanguages.length === 0) return results[0]

    return results.find(result =>
      preferredLanguages.includes(String(result.language || '').toLowerCase())
    ) || results[0]
  }

  const downloadSeriesSubtitles = async (selectedSub: any, sourceVideo: Video) => {
    if (sourceVideo.type !== 'series' || !sourceVideo.series_name) return

    let episodes: Video[] = []
    try {
      episodes = await window.api.getSeriesInfo(sourceVideo.series_name)
    } catch (error) {
      console.error('[OpenSubtitles] Failed to load series episodes:', error)
      return
    }

    const seenPaths = new Set<string>([sourceVideo.file_path])
    const targets = episodes.filter(episode => {
      if (!episode.file_path || seenPaths.has(episode.file_path)) return false
      seenPaths.add(episode.file_path)
      return episode.type === 'series' && Boolean(episode.season) && Boolean(episode.episode)
    })

    if (targets.length === 0) return

    const languages = getSubtitleSearchLanguage(selectedSub)
    const total = targets.length + 1
    let downloaded = 0
    let skipped = 0
    let failed = 0

    if (!isPlayerClosingRef.current) {
      showTrackToast('subtitle', 'Downloading series subtitles')
      updateSeriesSubtitleStatus({
        label: 'Starting series subtitle downloads',
        current: 1,
        total,
        ready: 1,
        failed: 0,
        done: false,
      })
    }

    for (const [index, episode] of targets.entries()) {
      const current = index + 2
      const episodeLabel = `S${String(episode.season).padStart(2, '0')} E${String(episode.episode).padStart(2, '0')}`

      if (!isPlayerClosingRef.current) {
        updateSeriesSubtitleStatus({
          label: `Checking ${episodeLabel}`,
          current,
          total,
          ready: downloaded + skipped + 1,
          failed,
          done: false,
        })
      }

      try {
        const existingSubtitle = await window.api.getSubtitlePath(episode.file_path)
        if (existingSubtitle) {
          skipped += 1
          if (currentVideoRef.current.id === episode.id) {
            setSeriesSubtitleRefreshToken(token => token + 1)
          }
          if (!isPlayerClosingRef.current) {
            updateSeriesSubtitleStatus({
              label: `${episodeLabel} already ready`,
              current,
              total,
              ready: downloaded + skipped + 1,
              failed,
              done: false,
            })
          }
          continue
        }

        const response = await window.api.searchOnlineSubtitles(
          buildOnlineSubtitleSearchParams(episode, languages)
        )

        if (response?.error) {
          failed += 1
          if (!isPlayerClosingRef.current) {
            updateSeriesSubtitleStatus({
              label: `${episodeLabel} missing`,
              current,
              total,
              ready: downloaded + skipped + 1,
              failed,
              done: false,
            })
          }
          continue
        }

        const match = pickBestSubtitleForLanguage(response?.results || [], languages)
        if (!match?.fileId) {
          failed += 1
          if (!isPlayerClosingRef.current) {
            updateSeriesSubtitleStatus({
              label: `${episodeLabel} missing`,
              current,
              total,
              ready: downloaded + skipped + 1,
              failed,
              done: false,
            })
          }
          continue
        }

        const result = await window.api.downloadOnlineSubtitle({
          fileId: match.fileId,
          videoFilePath: episode.file_path,
          fileName: match.fileName,
        })

        if (result?.error) {
          failed += 1
        } else {
          downloaded += 1
          if (currentVideoRef.current.id === episode.id) {
            setSeriesSubtitleRefreshToken(token => token + 1)
          }
        }

        if (!isPlayerClosingRef.current) {
          updateSeriesSubtitleStatus({
            label: result?.error ? `${episodeLabel} missing` : `${episodeLabel} downloaded`,
            current,
            total,
            ready: downloaded + skipped + 1,
            failed,
            done: false,
          })
        }
      } catch (error) {
        console.error('[OpenSubtitles] Series subtitle download failed:', error)
        failed += 1
        if (!isPlayerClosingRef.current) {
          updateSeriesSubtitleStatus({
            label: `${episodeLabel} missing`,
            current,
            total,
            ready: downloaded + skipped + 1,
            failed,
            done: false,
          })
        }
      }
    }

    if (isPlayerClosingRef.current) return

    const ready = downloaded + skipped + 1
    const finalLabel = failed > 0
      ? `${ready}/${total} ready, ${failed} missing`
      : `${ready}/${total} ready`

    updateSeriesSubtitleStatus({
      label: finalLabel,
      current: total,
      total,
      ready,
      failed,
      done: true,
    }, true)

    if (failed > 0) {
      showTrackToast('subtitle', `Series subtitles ${ready}/${total}`)
    } else {
      showTrackToast('subtitle', `Series subtitles ${ready}/${total}`)
    }
  }

  const searchOnlineSubs = async () => {
    setOnlineSubLoading(true)
    setOnlineSubError(null)
    setOnlineSubResults([])
    setShowOnlineSearch(true)

    try {
      const params = buildOnlineSubtitleSearchParams(currentVideo)
      const response = await window.api.searchOnlineSubtitles(params)

      if (response.error) {
        setOnlineSubError(response.error)
      } else {
        setOnlineSubResults(response.results || [])
        if ((response.results || []).length === 0) {
          setOnlineSubError('No subtitles found for this title')
        }
      }
    } catch (err: any) {
      setOnlineSubError(err.message || 'Search failed')
    } finally {
      setOnlineSubLoading(false)
    }
  }

  const downloadOnlineSub = async (sub: any) => {
    setDownloadingSubId(sub.fileId)
    try {
      const result = await window.api.downloadOnlineSubtitle({
        fileId: sub.fileId,
        videoFilePath: currentVideo.file_path,
        fileName: sub.fileName,
      })

      if (result.error) {
        setOnlineSubError(result.error)
        setDownloadingSubId(null)
        return
      }

      // Subtitle downloaded and converted — update the player state
      setSubtitlePath(result.srtPath)
      setShowOnlineSearch(false)

      await selectSubtitleTrack('external-0', {
        closeMenu: false,
        presetVttPath: result.vttPath || null,
        externalSubtitlePath: result.srtPath
      })
      if (currentVideo.type === 'series') {
        void downloadSeriesSubtitles(sub, currentVideo)
      }
      setShowMediaMenu(false)
      showTrackToast('subtitle', `Downloaded (${sub.language.toUpperCase()})`)
    } catch (err: any) {
      setOnlineSubError(err.message || 'Download failed')
    } finally {
      setDownloadingSubId(null)
    }
  }


  const handleCustomAudioSeekSync = (time: number) => {
    const trackObj = availableAudio.find(a => a.id === selectedAudioId)
    if (trackObj && !trackObj.native && audioRef.current) {
      void syncSelectedExternalAudio(time, !!videoRef.current && !videoRef.current.paused)
    }
  }

  const seekToTime = (time: number) => {
    if (!isHost && roomId !== null) return;
    if (videoRef.current) {
      if (hasEnded) setHasEnded(false)
      const durationLimit = Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : durationRef.current
      const boundedTime = durationLimit > 0
        ? Math.max(0, Math.min(time, durationLimit))
        : Math.max(0, time)
      seekWasPlayingRef.current = !videoRef.current.paused
      pendingControlledSeekTimeRef.current = boundedTime
      pendingControlledSeekSetAtRef.current = Date.now()
      pendingControlledSeekResumeRef.current = seekWasPlayingRef.current
      videoRef.current.currentTime = boundedTime
      timeRef.current = boundedTime
      lastTimeUpdateRef.current = Date.now()
      setCurrentTime(boundedTime)
      if (isHost) broadcastState({ type: 'SEEK', time: boundedTime });
    }
  }

  const seek = (seconds: number) => {
    if (!isHost && roomId !== null) return;
    if (videoRef.current) {
      // Binge: relative jumps ride the virtual timeline (can cross episodes).
      const base = packTimingRef.current
        ? (packFileOffset + videoRef.current.currentTime)
        : videoRef.current.currentTime
      if (packTimingRef.current) {
        seekToGlobalTime(base + seconds)
      } else {
        seekToTime(base + seconds)
      }
      setSeekPopup(prev => ({ show: true, text: seconds > 0 ? `+${seconds}s` : `${seconds}s`, id: prev.id + 1 }))
    }
  }
  const seekRef = useRef(seek)
  seekRef.current = seek

  const performIntroDbSkip = (segment: IntroDbSegment) => {
    const targetTime = segment.endSec + INTRODB_SKIP_END_PADDING_SECONDS
    const isOutroAdvance = segment.type === 'outro' && hasNextEpisode
    if (isOutroAdvance) {
      if (isTorrentStream || (currentVideo.id < 0 && !currentVideo.file_path?.includes(':') && !currentVideo.file_path?.startsWith('/'))) {
        if (isOnlineProgressEnabled()) {
          const ident = getStreamResumeIdentity(currentVideo)
          const completedAt = Number(durationRef.current) || Number(duration) || segment.endSec
          if (ident && completedAt > 0) {
            safeUpdateStreamProgress({
              ...ident,
              ...buildStreamResumeSnapshot(currentVideo),
              position: completedAt,
              duration: completedAt,
              completed: true,
              source_magnet: (currentVideo as any).sourceMagnet || null,
              file_index: parsePackFileIndex(currentVideo.file_path),
              isClosing: true,
            })
            skipStreamSaveForRef.current = currentVideo.file_path
          }
        }
        playNextEpisode()
        return
      }
      const completedAt = durationRef.current || duration || segment.endSec
      timeRef.current = completedAt
      window.api.updateVideoProgress(currentVideo.id, completedAt, true, true)
      playNextEpisode()
      return
    }

    seekToTime(targetTime)
  }
  performIntroDbSkipRef.current = performIntroDbSkip

  const toggleAutoSkipIntroOutro = (e?: React.MouseEvent) => {
    e?.stopPropagation()
    const next = !autoSkipIntroOutroEnabled
    setAutoSkipIntroOutroEnabled(next)
    showTrackToast('skip', next ? 'Auto Skip On' : 'Auto Skip Off')
  }

  const handleSeekChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value)
    // Binge: the slider runs on the virtual timeline — convert back to
    // file-relative for element state so the bar doesn't double-count.
    const timing = packTimingRef.current
    const pb = packBingeRef.current
    const off = timing && pb
      ? timing.offsets[Math.min(Math.max(pb.index, 0), timing.offsets.length - 1)] ?? 0
      : 0
    const local = time - off
    setCurrentTime(local)
    timeRef.current = local
    lastTimeUpdateRef.current = Date.now()
    if (videoRef.current && !isSeekingRef.current) {
      pendingControlledSeekTimeRef.current = local
      pendingControlledSeekSetAtRef.current = Date.now()
      videoRef.current.currentTime = local
    }
  }

  const handleSeekMouseUp = (e: React.MouseEvent<HTMLInputElement> | React.TouchEvent<HTMLInputElement>) => {
    if (!isHost && roomId !== null) return;
    const time = parseFloat((e.target as HTMLInputElement).value)
    isSeekingRef.current = false
    // Binge: the slider runs on the virtual timeline — map back onto files.
    if (packTimingRef.current) {
      setIsSeeking(false)
      seekToGlobalTime(time)
      if (isHost) broadcastState({ type: 'SEEK', time });
      return
    }
    if (videoRef.current) {
      setIsSeeking(false)
      setCurrentTime(time)
      timeRef.current = time
      lastTimeUpdateRef.current = Date.now()
      pendingControlledSeekTimeRef.current = time
      pendingControlledSeekSetAtRef.current = Date.now()
      pendingControlledSeekResumeRef.current = seekWasPlayingRef.current
      videoRef.current.currentTime = time
      if (isHost) broadcastState({ type: 'SEEK', time });
    }
  }

  const handleSeekMouseDown = () => {
    if (videoRef.current) {
      seekWasPlayingRef.current = !videoRef.current.paused
    }
    isSeekingRef.current = true
    setIsSeeking(true)
  }

  useEffect(() => {
    if (!isSeeking) return
    const handleGlobalPointerUp = () => {
      isSeekingRef.current = false
      setIsSeeking(false)
    }
    window.addEventListener('pointerup', handleGlobalPointerUp)
    window.addEventListener('mouseup', handleGlobalPointerUp)
    window.addEventListener('touchend', handleGlobalPointerUp)
    return () => {
      window.removeEventListener('pointerup', handleGlobalPointerUp)
      window.removeEventListener('mouseup', handleGlobalPointerUp)
      window.removeEventListener('touchend', handleGlobalPointerUp)
    }
  }, [isSeeking])

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    applyVolume(parseFloat(e.target.value))
  }

  const requestSeekPreviewThumbnail = (time: number) => {
    if (isTorrentStream) return
    if (!Number.isFinite(time)) return

    const bucketTime = Math.max(0, Math.floor(time / SEEK_PREVIEW_BUCKET_SECONDS) * SEEK_PREVIEW_BUCKET_SECONDS)
    if (lastSeekPreviewBucketRef.current === bucketTime) return
    lastSeekPreviewBucketRef.current = bucketTime

    if (seekPreviewThumbTimerRef.current) {
      clearTimeout(seekPreviewThumbTimerRef.current)
    }

    seekPreviewThumbTimerRef.current = setTimeout(async () => {
      const requestId = ++seekPreviewThumbRequestRef.current
      setSeekPreviewLoading(true)

      try {
        const thumbPath = await window.api.getSeekPreviewThumbnail(currentVideo.file_path, bucketTime)
        if (requestId !== seekPreviewThumbRequestRef.current) return

        setSeekPreviewImageSrc(thumbPath ? `media://file/${encodeURIComponent(thumbPath)}` : null)
      } catch (err) {
        if (requestId === seekPreviewThumbRequestRef.current) {
          setSeekPreviewImageSrc(null)
        }
      } finally {
        if (requestId === seekPreviewThumbRequestRef.current) {
          setSeekPreviewLoading(false)
        }
      }
    }, SEEK_PREVIEW_DEBOUNCE_MS)
  }

  const handleProgressMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    // The tooltip width is w-48 (192px). Half is 96px.
    const padding = 96
    
    let x = e.clientX - rect.left
    const percentage = Math.max(0, Math.min(1, x / rect.width))
    const time = percentage * (packTimingRef.current ? packTimingRef.current.total : duration)
    
    setHoverTime(time)

    // Center tooltip unless at margins
    let popupLeft = x
    if (popupLeft < padding) popupLeft = padding
    if (popupLeft > rect.width - padding) popupLeft = rect.width - padding

    setHoverPosition((popupLeft / rect.width) * 100)

    requestSeekPreviewThumbnail(time)
  }

  const handleProgressMouseLeave = () => {
    setHoverTime(null)
    if (seekPreviewThumbTimerRef.current) {
      clearTimeout(seekPreviewThumbTimerRef.current)
      seekPreviewThumbTimerRef.current = null
    }
    seekPreviewThumbRequestRef.current += 1
    lastSeekPreviewBucketRef.current = null
    setSeekPreviewLoading(false)
  }

  // Scroll / trackpad swipe over the seek bar scrubs the timestamp.
  // Vertical scroll up (or horizontal swipe right) = forward, the opposite = backward.
  // Deltas are accumulated so precise trackpads need a full notch worth of
  // movement for one SEEK_BAR_WHEEL_STEP_SECONDS jump — no per-pixel thrashing.
  const handleProgressWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!isHost && roomId !== null) return
    if (isSeeking) return
    const dx = e.deltaX || 0
    const dy = e.deltaY || 0
    if (dx === 0 && dy === 0) return
    e.preventDefault()
    e.stopPropagation()

    const unitScale = e.deltaMode === 1 ? 16 : 1
    const horizontalDominant = Math.abs(dx) > Math.abs(dy)
    // Positive forwardDelta = move forward in time.
    const forwardDelta = (horizontalDominant ? dx : -dy) * unitScale
    if (forwardDelta === 0) return

    seekBarWheelAccumRef.current += forwardDelta
    if (seekBarWheelResetTimerRef.current) {
      clearTimeout(seekBarWheelResetTimerRef.current)
    }
    seekBarWheelResetTimerRef.current = setTimeout(() => {
      seekBarWheelAccumRef.current = 0
      seekBarWheelResetTimerRef.current = null
    }, SEEK_BAR_WHEEL_RESET_MS)

    let steps = 0
    while (seekBarWheelAccumRef.current >= SEEK_BAR_WHEEL_ACCUM_THRESHOLD) {
      seekBarWheelAccumRef.current -= SEEK_BAR_WHEEL_ACCUM_THRESHOLD
      steps += 1
    }
    while (seekBarWheelAccumRef.current <= -SEEK_BAR_WHEEL_ACCUM_THRESHOLD) {
      seekBarWheelAccumRef.current += SEEK_BAR_WHEEL_ACCUM_THRESHOLD
      steps -= 1
    }
    if (steps === 0) return

    // Keep controls visible while scrubbing with the wheel.
    setShowControls(true)
    clearTimeout(window.controlsTimeout)
    window.controlsTimeout = setTimeout(() => setShowControls(false), 3000)

    seek(steps * SEEK_BAR_WHEEL_STEP_SECONDS)
  }

  const toggleFullscreen = async () => {
    if (fullscreenToggleInFlightRef.current) return
    fullscreenToggleInFlightRef.current = true

    try {
      if (isMpvMode) {
        const nextState = await window.api.toggleFullscreen()
        setIsWindowFullscreen(nextState)
        if (!nextState) {
          setShowControls(true)
          clearTimeout(window.controlsTimeout)
          window.controlsTimeout = setTimeout(() => setShowControls(false), 3000)
        }
        setFullscreenPopup(previous => ({ show: true, isFullscreen: nextState, id: previous.id + 1 }))
        return
      }

      const activeWindowFs = isWindowFullscreen || (await window.api.isFullscreen().catch(() => false))
      const activeElementFs = !!document.fullscreenElement
      const currentlyFullscreen = activeElementFs || activeWindowFs

      if (currentlyFullscreen) {
        if (activeElementFs) {
          try { await document.exitFullscreen() } catch { /* ignore */ }
        }
        if (activeWindowFs) {
          try {
            const nextState = await window.api.toggleFullscreen()
            setIsWindowFullscreen(nextState)
          } catch { /* ignore */ }
        }
        setShowControls(true)
        clearTimeout(window.controlsTimeout)
        window.controlsTimeout = setTimeout(() => setShowControls(false), 3000)
        setFullscreenPopup(previous => ({ show: true, isFullscreen: false, id: previous.id + 1 }))
      } else {
        try {
          const nextState = await window.api.toggleFullscreen()
          setIsWindowFullscreen(nextState)
        } catch {
          try {
            await playerShellRef.current?.requestFullscreen()
          } catch { /* ignore */ }
        }
        setFullscreenPopup(previous => ({ show: true, isFullscreen: true, id: previous.id + 1 }))
      }
    } catch (err) {
      console.error('Fullscreen toggle failed:', err)
    } finally {
      fullscreenToggleInFlightRef.current = false
    }
  }

  const togglePictureInPicture = async () => {
    console.log('[PiP] Toggle clicked')
    if (isMpvMode) {
      const nextPip = !isPiPActive
      if (nextPip) {
        setIsMinimized(false)
        setShowWatchTogetherState(false)
        setShowEpisodesPanel(false)
        setShowMagnetsPanel(false)
        setShowInfoPanel(false)
        setShowAdvancedMenu(false)
        setShowSpeedMenu(false)
        setShowSleepMenu(false)
        setShowMediaMenu(false)
        const ok = await window.api.mpvSetPipMode?.(true)
        if (ok) {
          setIsPiPActive(true)
          pipMinimizedRef.current = true
          pushPipThumbar(!videoRef.current?.paused)
          pokeMini()
        }
      } else {
        await window.api.mpvSetPipMode?.(false)
        setIsPiPActive(false)
        restoreFromPip('toggle-off')
      }
      return
    }

    const videoEl = videoRef.current as (HTMLVideoElement & { requestPictureInPicture?: () => Promise<PictureInPictureWindow> }) | null
    const doc = document as Document & {
      pictureInPictureEnabled?: boolean
      pictureInPictureElement?: Element | null
      exitPictureInPicture?: () => Promise<void>
    }

    if (!videoEl || !doc.pictureInPictureEnabled || !videoEl.requestPictureInPicture) {
      setIsPiPSupported(false)
      return
    }

    try {
      // Toggle off: exit the overlay (leave-handler + watchdog restore the app).
      if (doc.pictureInPictureElement === videoEl) {
        await doc.exitPictureInPicture?.()
        return
      }

      if (doc.pictureInPictureElement && doc.exitPictureInPicture) {
        await doc.exitPictureInPicture()
      }

      if (document.fullscreenElement) {
        await document.exitFullscreen()
      }

      await videoEl.requestPictureInPicture()
      // PiP is live in its own OS window — get the app out of the way.
      // Playback continues on the same video element underneath.
      console.log('[PiP] Overlay PiP open, minimizing app')
      pipMinimizedRef.current = true
      pushPipThumbar(!videoEl.paused)
      startPipWatchdog()
      window.api.minimizeWindow().catch(() => {})
      setShowControls(true)
      clearTimeout(window.controlsTimeout)
      window.controlsTimeout = setTimeout(() => setShowControls(false), 3000)
    } catch (err) {
      console.error('[PiP] Picture-in-Picture failed:', (err as any)?.message || err)
      setIsPiPActive(false)
      stopPipWatchdog()
      pipMinimizedRef.current = false
      window.api.clearPipThumbar().catch(() => {})
    }
  }

  // Mini-player chrome auto-fade (YouTube-style): while minimized and playing,
  // the dock controls fade after ~2.5s idle and return on hover/tap. A slim
  // seek strip stays visible at all times so progress is glanceable and the
  // position stays adjustable even when faded.
  const [miniControlsVisible, setMiniControlsVisible] = useState(true)
  const [miniSeekHoverFraction, setMiniSeekHoverFraction] = useState<number | null>(null)
  const [miniSeeking, setMiniSeeking] = useState(false)
  const [miniDragging, setMiniDragging] = useState(false)
  const [miniResizing, setMiniResizing] = useState(false)
  const miniSeekTrackRef = useRef<HTMLDivElement>(null)
  const miniHideTimerRef = useRef<number>(0)
  const pipDragSuppressClickRef = useRef(false)
  const pipBoundsRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null)
  const beginPipWindowAction = useCallback((
    e: React.PointerEvent,
    mode: 'move' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'
  ) => {
    if (e.button !== 0 || !isMpvMode || !isPiPActive) return
    if (mode === 'move' && (e.target as HTMLElement).closest('button, [role="slider"]')) return
    e.stopPropagation()

    const startX = e.screenX
    const startY = e.screenY
    const pointerId = e.pointerId
    const captureEl = e.currentTarget as HTMLElement | null
    try { captureEl?.setPointerCapture?.(pointerId) } catch {}
    let moved = false
    let rafId = 0
    let latestBounds: { x: number; y: number; width: number; height: number } | null = null

    let sb: { x: number; y: number; width: number; height: number } = pipBoundsRef.current
      ? { ...pipBoundsRef.current }
      : {
          x: Math.round(window.screenX),
          y: Math.round(window.screenY),
          width: Math.max(260, Math.round(window.innerWidth)),
          height: Math.max(146, Math.round(window.innerHeight))
        }
    void window.api?.mpvGetPipBounds?.().then((b) => {
      if (b) {
        pipBoundsRef.current = b
        if (!moved) sb = b
      }
    }).catch(() => {})

    const maxPipWidth = Math.min(640, Math.max(320, Math.round((window.screen?.availWidth || 1280) * 0.42)))
    const clampWidth = (w: number) => Math.max(260, Math.min(maxPipWidth, Math.round(w)))

    const flushBounds = (immediate = false) => {
      rafId = 0
      if (latestBounds) {
        pipBoundsRef.current = latestBounds
        window.api?.mpvSetPipBounds?.(latestBounds, immediate)
      }
    }

    const onMove = (ev: PointerEvent) => {
      const dx = ev.screenX - startX
      const dy = ev.screenY - startY
      if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return
      if (!moved) {
        moved = true
        pipDragSuppressClickRef.current = true
        if (mode === 'move') setMiniDragging(true)
        else setMiniResizing(true)
      }

      let width = sb.width
      let height = sb.height
      let x = sb.x
      let y = sb.y

      if (mode === 'move') {
        x = Math.round(sb.x + dx)
        y = Math.round(sb.y + dy)
      } else {
        const dominantW = Math.abs(dx) * 9 >= Math.abs(dy) * 16
        if (mode === 'e') {
          width = clampWidth(sb.width + dx)
        } else if (mode === 'w') {
          width = clampWidth(sb.width - dx)
          x = sb.x + (sb.width - width)
        } else if (mode === 's') {
          width = clampWidth(((sb.height + dy) * 16) / 9)
        } else if (mode === 'n') {
          width = clampWidth(((sb.height - dy) * 16) / 9)
          y = sb.y + (sb.height - Math.round((width * 9) / 16))
        } else if (mode === 'se') {
          width = clampWidth(dominantW ? sb.width + dx : ((sb.height + dy) * 16) / 9)
        } else if (mode === 'ne') {
          width = clampWidth(dominantW ? sb.width + dx : ((sb.height - dy) * 16) / 9)
          y = sb.y + (sb.height - Math.round((width * 9) / 16))
        } else if (mode === 'sw') {
          width = clampWidth(dominantW ? sb.width - dx : ((sb.height + dy) * 16) / 9)
          x = sb.x + (sb.width - width)
        } else if (mode === 'nw') {
          width = clampWidth(dominantW ? sb.width - dx : ((sb.height - dy) * 16) / 9)
          x = sb.x + (sb.width - width)
          y = sb.y + (sb.height - Math.round((width * 9) / 16))
        }
        height = Math.round((width * 9) / 16)
      }

      latestBounds = { x, y, width, height }
      if (!rafId) {
        rafId = window.requestAnimationFrame(() => flushBounds(false))
      }
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      try {
        if (captureEl?.hasPointerCapture?.(pointerId)) {
          captureEl.releasePointerCapture(pointerId)
        }
      } catch {}
      if (rafId) {
        window.cancelAnimationFrame(rafId)
        rafId = 0
      }
      setMiniDragging(false)
      setMiniResizing(false)
      if (moved) {
        flushBounds(true)
        pokeMini()
        setTimeout(() => { pipDragSuppressClickRef.current = false }, 50)
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }, [isMpvMode, isPiPActive])
  const pokeMini = useCallback(() => {
    setMiniControlsVisible(true)
    window.clearTimeout(miniHideTimerRef.current)
    miniHideTimerRef.current = window.setTimeout(() => {
      const el = videoRef.current
      if (el && !el.paused && !el.ended) setMiniControlsVisible(false)
    }, 2500)
  }, [])
  useEffect(() => () => window.clearTimeout(miniHideTimerRef.current), [])
  useEffect(() => {
    if (isCompactOverlay) {
      clearTimeout(window.controlsTimeout)
      setShowControls(true)
      pokeMini()
    } else {
      window.clearTimeout(miniHideTimerRef.current)
    }
  }, [isCompactOverlay, pokeMini])
  useEffect(() => {
    if (isCompactOverlay && !isPlaying) {
      window.clearTimeout(miniHideTimerRef.current)
      setMiniControlsVisible(true)
    }
  }, [isCompactOverlay, isPlaying])

  // In-app minimize: dock the same video element to the bottom-right corner.
  // Exits element fullscreen first (a fullscreen element cannot be corner
  // docked), keeps playback running, and makes the rest of the app clickable
  // by switching the shell to pointer-events-none (only the dock captures).
  const toggleMinimize = async () => {
    if (document.fullscreenElement) {
      try { await document.exitFullscreen() } catch { /* ignore */ }
    }
    setShowEpisodesPanel(false)
    setShowMagnetsPanel(false)
    setShowInfoPanel(false)
    setShowAdvancedMenu(false)
    setShowSpeedMenu(false)
    setShowSleepMenu(false)
    setShowMediaMenu(false)
    setIsMinimized((v) => !v)
    setShowControls(true)
    clearTimeout(window.controlsTimeout)
  }

  const formatTime = (seconds: number) => {
    const hrs = Math.floor(seconds / 3600)
    const mins = Math.floor((seconds % 3600) / 60)
    const secs = Math.floor(seconds % 60)
    return `${hrs > 0 ? hrs + ':' : ''}${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`
  }

  const subtitleSyncDisabled = activeSubKey === null
  const subtitleSyncValue = formatSubtitleOffsetMs(subtitleOffsetMs)
  const subtitleOffsetIsZero = subtitleOffsetMs === 0

  const updateVideoAspectRatio = () => {
    const videoEl = videoRef.current
    if (videoEl?.videoWidth && videoEl.videoHeight) {
      setVideoAspectRatio(videoEl.videoWidth / videoEl.videoHeight)
    }
  }

  const videoSurfaceStyle: React.CSSProperties = aspectMode === 'contain'
    ? {
        width: `min(100vw, calc(100vh * ${videoAspectRatio}))`,
        height: `min(100vh, calc(100vw / ${videoAspectRatio}))`
      }
    : {
        width: '100vw',
        height: '100vh'
      }

  const videoObjectFit: React.CSSProperties['objectFit'] = aspectMode === 'cover' ? 'cover' : 'fill'

  playNextEpisodeRef.current = playNextEpisode
  prefetchNextEpisodeRef.current = prefetchNextEpisode
  seekToTimeRef.current = seekToTime

  const nextEpisodeStillUrl = useMemo(() => {
    if (currentVideo.type !== 'series' || !hasNextEpisode) return null
    if (seriesEpisodes.length > 0) {
      const episodes = groupMediaVersions(seriesEpisodes).map(g => g.representative)
      const idx = episodes.findIndex(e => getMediaUnitIdentity(e) === getMediaUnitIdentity(currentVideo))
      if (idx !== -1 && idx < episodes.length - 1) {
        const cardEp = episodes[idx + 1]
        return episodeStillMapRef.current[`${cardEp.season}-${cardEp.episode}`] || getArtworkUrl(cardEp.backdrop_path, 'w342')
      }
    }
    const curSeason = Number(currentVideo.season || 1)
    const curEpisode = Number(currentVideo.episode || 0)
    const idx = mergedEpisodeList.findIndex(e => e.season === curSeason && e.episode === curEpisode)
    if (idx !== -1 && idx < mergedEpisodeList.length - 1) {
      const next = mergedEpisodeList[idx + 1]
      return episodeStillMapRef.current[`${next.season}-${next.episode}`] || null
    }
    return null
  }, [currentVideo, hasNextEpisode, seriesEpisodes, mergedEpisodeList])

  const miniTitle = currentVideo.type === 'series' && (currentVideo as any).series_name
    ? `${(currentVideo as any).series_name} · S${currentVideo.season} E${currentVideo.episode}`
    : currentVideo.title

  const handleVideoTimeUpdate = () => {
    const el = videoRef.current
    if (!isSeekingRef.current && !isSeeking && el) {
      const seekInFlight =
        Boolean((el as any).seeking) ||
        (pendingControlledSeekTimeRef.current !== null && Date.now() - pendingControlledSeekSetAtRef.current < 4000)
      if (seekInFlight) return
      // Throttle React state to 4×/sec to reduce GC pressure on Chromium GPU pipeline
      const now = Date.now()
      if (now - lastTimeUpdateRef.current >= 250) {
        setCurrentTime(el.currentTime)
        lastTimeUpdateRef.current = now
      }
      timeRef.current = el.currentTime
      if (
        isOnlineStream &&
        (isTorrentLoading || torrentBuffering) &&
        !torrentOverlayTimersRef.current.fade &&
        el.currentTime > 0 &&
        !el.paused &&
        el.readyState >= 3 &&
        !startupPlaybackPendingRef.current
      ) {
        tryDismissTorrentOverlay()
      }
    }
  }

  const handleVideoSeeked = () => {
    if (!videoRef.current) return
    const time = videoRef.current.currentTime
    setCurrentTime(time)
    timeRef.current = time
    // Scrubbing away from the end dismisses the finished screen.
    setHasEnded(false)
    if (pendingControlledSeekTimeRef.current !== null) {
      const shouldResume = pendingControlledSeekResumeRef.current
      pendingControlledSeekTimeRef.current = null
      pendingControlledSeekResumeRef.current = false
      resumeNativeVideoAfterSeek(shouldResume)
      if (!isMpvMode) void syncSelectedExternalAudio(time, shouldResume)
    } else if (suppressNextSeekSyncRef.current) {
      suppressNextSeekSyncRef.current = false
    } else if (externalAudioSeekBarrierRef.current || startupExternalAudioBarrierRef.current || audioTrackSwitchRetryRef.current || audioTrackSwitching) {
      return
    } else if (!isMpvMode) {
      void syncSelectedExternalAudio(time, !videoRef.current.paused)
    }
  }

  const handleVideoDurationChange = () => {
    if (videoRef.current) {
      const nextDuration = Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : 0
      setDuration(nextDuration)
      durationRef.current = nextDuration || 1
    }
  }

  const handleVideoPlay = () => {
    if (!isMpvMode && isTorrentStreamPath(currentVideo.file_path) && !getSelectedExternalAudioTrack()) {
      forceTorrentNativeAudio()
    }
    if (!isHost && roomId !== null && !allowGuestPlaybackEventRef.current) {
      videoRef.current?.pause()
      return
    }
    allowGuestPlaybackEventRef.current = false
    setHasEnded(false)
    setIsPlaying(true)
    if (!isMpvMode) {
      const trackObj = availableAudio.find(a => a.id === selectedAudioId)
      if (trackObj && !trackObj.native && audioRef.current && !startupExternalAudioBarrierRef.current && !externalAudioSeekBarrierRef.current && !audioTrackSwitchRetryRef.current && !audioTrackSwitching) {
        if (!audioRef.current.src || audioRef.current.error) {
          void syncSelectedExternalAudio(videoRef.current?.currentTime || 0, true)
        } else if (audioRef.current.paused) {
          audioRef.current.play().catch(e => console.log('Audio onPlay failed:', e))
        }
      }
    }
  }

  const handleVideoPause = () => {
    if (!isHost && roomId !== null && !allowGuestPlaybackEventRef.current) {
      videoRef.current?.play().catch(e => console.log('Guest local pause blocked:', e))
      return
    }
    allowGuestPlaybackEventRef.current = false
    setIsPlaying(false)
    cancelDelayedAudioPause()
    if (audioRef.current && audioRef.current.src) audioRef.current.pause()
  }

  const enterTorrentBufferingOverlay = () => {
    clearTorrentOverlayTimers()
    setTorrentLoadingFading(false)
    if (!isTorrentLoading) {
      setTorrentBuffering(true)
    }
    setTorrentLoadProgress(0)
    setTorrentProgressCycle(c => c + 1)
  }

  const tryDismissTorrentOverlay = () => {
    if (!isOnlineStream || (!isTorrentLoading && !torrentBuffering)) return
    if (torrentOverlayTimersRef.current.fade !== undefined) return
    const activeEl = videoRef.current
    const streamStillLoading = isMpvMode
      ? (!mpvAdapterRef.current || mpvAdapterRef.current.paused || mpvAdapterRef.current.isPausedForCache)
      : (startupPlaybackPendingRef.current || !activeEl || activeEl.paused || activeEl.readyState < 3)
    if (!streamStillLoading) {
      clearTorrentOverlayTimers()
      setTorrentLoadingFading(false)
      setTorrentLoadProgress(100)
      torrentOverlayTimersRef.current.fade = window.setTimeout(() => {
        setTorrentLoadingFading(true)
      }, 400)
      torrentOverlayTimersRef.current.hide = window.setTimeout(() => {
        setIsTorrentLoading(false)
        setTorrentBuffering(false)
        setTorrentLoadingFading(false)
        setTorrentLoadProgress(0)
        torrentOverlayTimersRef.current = {}
      }, 1100)
    }
  }

  const handleVideoStalled = () => {
    if (startupExternalAudioBarrierRef.current || externalAudioSeekBarrierRef.current) return
    if (isOnlineStream) {
      enterTorrentBufferingOverlay()
    } else {
      showBufferingIndicatorSoon()
    }
    if (!isMpvMode) pauseAudioOnStallGracefully()
  }

  const handleVideoWaiting = () => {
    if (startupExternalAudioBarrierRef.current || externalAudioSeekBarrierRef.current) return
    if (isOnlineStream) {
      enterTorrentBufferingOverlay()
    } else {
      showBufferingIndicatorSoon()
    }
    if (highSpeedPlaybackActive && fpsBoostEnabled) {
      activateHighSpeedPerformanceMode('Buffering at high speed; FPS Boost eased to help playback catch up')
    }
    if (!isMpvMode) pauseAudioOnStallGracefully()
  }

  const handleVideoPlaying = () => {
    const activeEl = videoRef.current
    if (activeEl && !activeEl.paused) {
      setIsPlaying(true)
    }
    tryDismissTorrentOverlay()
    hideBufferingIndicator()
    cancelDelayedAudioPause()
    if (!isMpvMode) {
      if (isTorrentStreamPath(currentVideo.file_path) && !getSelectedExternalAudioTrack()) {
        forceTorrentNativeAudio()
      }
      const trackObj = availableAudio.find(a => a.id === selectedAudioId)
      if (trackObj && !trackObj.native && audioRef.current && !startupExternalAudioBarrierRef.current && !externalAudioSeekBarrierRef.current && !audioTrackSwitchRetryRef.current && !audioTrackSwitching) {
        if (videoRef.current && !videoRef.current.paused) {
          if (!audioRef.current.src || audioRef.current.error) {
            void syncSelectedExternalAudio(videoRef.current.currentTime || 0, true)
          } else if (audioRef.current.paused) {
            audioRef.current.play().catch(e => console.log('Audio onPlaying failed:', e))
          }
        }
      }
    }
  }

  const handleVideoCanPlay = () => {
    hideBufferingIndicator()
    cancelDelayedAudioPause()
    tryDismissTorrentOverlay()
    if (crossFadeRef.current) {
      setCrossFade(false)
    }
  }

  const handleVideoLoadedMetadata = () => {
    if (videoRef.current) {
      setHasVideoMetadata(true)
      updateVideoAspectRatio()
      videoRef.current.playbackRate = playbackRate
      const nextDuration = Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : 0
      setDuration(nextDuration)
      durationRef.current = nextDuration || 1
      videoRef.current.volume = volume
      if (!isMpvMode && isTorrentStreamPath(currentVideo.file_path)) {
        if (!getSelectedExternalAudioTrack() && !availableAudio.some(a => !a.native)) {
          setSelectedAudioId('')
          setEmbeddedAudio([])
          setTimeout(forceTorrentNativeAudio, 0)
        }
      } else {
        const activeAudio = availableAudio.find(a => a.id === selectedAudioId)
        videoRef.current.muted = activeAudio && !activeAudio.native ? true : volume === 0
      }
    }
    if (!isMpvMode) {
      // @ts-ignore
      if (videoRef.current?.audioTracks) {
        // @ts-ignore
        const tracks = videoRef.current.audioTracks
        const tracksArray = []
        for (let i = 0; i < tracks.length; i++) {
          tracksArray.push(tracks[i])
        }
        setAudioTracks(tracksArray)
      }
      if (videoRef.current?.textTracks) {
        const textTracks = videoRef.current.textTracks
        for (let i = 0; i < textTracks.length; i++) {
          if (textTracks[i].mode !== 'disabled') {
            textTracks[i].mode = 'disabled'
          }
        }
      }
    }
  }

  const mpvHandlerRefs = useRef({
    onTimeUpdate: handleVideoTimeUpdate,
    onSeeked: handleVideoSeeked,
    onDurationChange: handleVideoDurationChange,
    onPlay: handleVideoPlay,
    onPause: handleVideoPause,
    onEnded: handleEnded,
    onWaiting: handleVideoWaiting,
    onPlaying: handleVideoPlaying,
    onCanPlay: handleVideoCanPlay,
    onLoadedMetadata: handleVideoLoadedMetadata,
    onResize: updateVideoAspectRatio
  })
  mpvHandlerRefs.current = {
    onTimeUpdate: handleVideoTimeUpdate,
    onSeeked: handleVideoSeeked,
    onDurationChange: handleVideoDurationChange,
    onPlay: handleVideoPlay,
    onPause: handleVideoPause,
    onEnded: handleEnded,
    onWaiting: handleVideoWaiting,
    onPlaying: handleVideoPlaying,
    onCanPlay: handleVideoCanPlay,
    onLoadedMetadata: handleVideoLoadedMetadata,
    onResize: updateVideoAspectRatio
  }

  useEffect(() => {
    if (!isMpvMode) return
    const adapter = mpvAdapterRef.current
    if (!adapter) return

    const unsubMpv = window.api.onMpvEvent?.((evt) => {
      adapter.handleMpvEvent(evt)
    })

    const onTimeUpdate = () => mpvHandlerRefs.current.onTimeUpdate()
    const onSeeked = () => mpvHandlerRefs.current.onSeeked()
    const onDurationChange = () => mpvHandlerRefs.current.onDurationChange()
    const onPlay = () => mpvHandlerRefs.current.onPlay()
    const onPause = () => mpvHandlerRefs.current.onPause()
    const onEnded = () => { void mpvHandlerRefs.current.onEnded() }
    const onWaiting = () => mpvHandlerRefs.current.onWaiting()
    const checkMpvSurface = () => {
      if (adapter.isVoConfigured || adapter.readyState >= 2 || adapter.currentTime > 0 || adapter.isWin32ChainBound) {
        setMpvSurfaceReady(true)
      }
    }
    const onPlaying = () => {
      mpvHandlerRefs.current.onPlaying()
      checkMpvSurface()
    }
    const onCanPlay = () => {
      mpvHandlerRefs.current.onCanPlay()
      checkMpvSurface()
    }
    const onLoadedMetadata = () => {
      mpvHandlerRefs.current.onLoadedMetadata()
      checkMpvSurface()
    }
    const onResize = () => mpvHandlerRefs.current.onResize()
    const onMpvSurfaceReady = () => {
      checkMpvSurface()
    }
    const onError = () => {
      const msg = adapter.error?.message || 'MPV playback encountered an error.'
      console.error('[MPV] Video Error:', adapter.error)
      setIsTorrentLoading(false)
      setTorrentBuffering(false)
      setIsBuffering(false)
      setPlaybackError(msg)
    }

    adapter.addEventListener('timeupdate', onTimeUpdate)
    adapter.addEventListener('seeked', onSeeked)
    adapter.addEventListener('durationchange', onDurationChange)
    adapter.addEventListener('play', onPlay)
    adapter.addEventListener('pause', onPause)
    adapter.addEventListener('ended', onEnded)
    adapter.addEventListener('waiting', onWaiting)
    adapter.addEventListener('playing', onPlaying)
    adapter.addEventListener('canplay', onCanPlay)
    adapter.addEventListener('loadedmetadata', onLoadedMetadata)
    adapter.addEventListener('loadeddata', onResize)
    adapter.addEventListener('resize', onResize)
    adapter.addEventListener('mpvsurfaceready', onMpvSurfaceReady)
    adapter.addEventListener('error', onError)

    if (adapter.readyState >= 1 || adapter.duration > 0 || adapter.videoWidth > 0) {
      onLoadedMetadata()
      onResize()
    }
    checkMpvSurface()

    return () => {
      unsubMpv?.()
      adapter.removeEventListener('timeupdate', onTimeUpdate)
      adapter.removeEventListener('seeked', onSeeked)
      adapter.removeEventListener('durationchange', onDurationChange)
      adapter.removeEventListener('play', onPlay)
      adapter.removeEventListener('pause', onPause)
      adapter.removeEventListener('ended', onEnded)
      adapter.removeEventListener('waiting', onWaiting)
      adapter.removeEventListener('playing', onPlaying)
      adapter.removeEventListener('canplay', onCanPlay)
      adapter.removeEventListener('loadedmetadata', onLoadedMetadata)
      adapter.removeEventListener('loadeddata', onResize)
      adapter.removeEventListener('resize', onResize)
      adapter.removeEventListener('mpvsurfaceready', onMpvSurfaceReady)
      adapter.removeEventListener('error', onError)
    }
  }, [isMpvMode])

  useEffect(() => {
    if (!isMpvMode) return
    const adapter = mpvAdapterRef.current
    if (!adapter) return
    if (adapter.isVoConfigured || adapter.readyState >= 2 || adapter.currentTime > 0 || adapter.isWin32ChainBound) {
      setMpvSurfaceReady(true)
      return
    }
    const timer = window.setInterval(() => {
      if (adapter.isVoConfigured || adapter.readyState >= 2 || adapter.currentTime > 0 || adapter.isWin32ChainBound) {
        setMpvSurfaceReady(true)
        window.clearInterval(timer)
      }
    }, 50)
    const failsafe = window.setTimeout(() => {
      setMpvSurfaceReady(true)
      window.clearInterval(timer)
    }, 450)
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(failsafe)
    }
  }, [isMpvMode, currentVideo.id, currentVideo.file_path])

  useEffect(() => {
    if (!isMpvMode) return
    void window.api.mpvSetMinimizedDock?.(isMinimized)
  }, [isMpvMode, isMinimized])

  useEffect(() => {
    if (!isMpvMode) return
    void window.api.mpvCommand?.('setAspectMode', aspectMode)
  }, [isMpvMode, aspectMode])

  useEffect(() => {
    if (!isMpvMode) return
    void window.api.mpvCommand?.('setEnhancements', {
      sharpness: qualitySharpnessEnabled,
      vibrance: qualityVibranceEnabled,
      audioBoost: audioBoostEnabled,
      audioBoostProfile,
      audioBoostIntensity
    })
  }, [isMpvMode, qualitySharpnessEnabled, qualityVibranceEnabled, audioBoostEnabled, audioBoostProfile, audioBoostIntensity])

  const miniChromeActive = miniControlsVisible || miniSeeking || miniDragging || miniResizing
  const subtitleOverlayNode = (
    <SubtitleOverlay
      videoRef={videoRef}
      activeSubKey={activeSubKey}
      subtitleCuesRef={subtitleCuesRef}
      subtitleOffsetMs={subtitleOffsetMs}
      subtitleBottom={isCompactOverlay ? (miniChromeActive ? '68px' : '12px') : (showControls ? '136px' : '48px')}
      subtitleLoading={subtitleLoading}
      subtitleStyle={subtitleStyle}
      subtitleFontSize={subtitleFontSize}
      subtitlePositionOffset={subtitlePositionOffset}
      compact={isCompactOverlay}
    />
  )
  const streamOverlayTitle =
    currentVideo.title ||
    (currentVideo as any).series_name ||
    (currentVideo as any).name ||
    'Loading Stream'
  const useLogoArtwork = Boolean(currentVideo.logo_path && !logoLoadFailed)
  const torrentLoadingOverlayNode = (isTorrentLoading || torrentBuffering) ? (
    <div
      className={`absolute inset-0 z-30 overflow-hidden flex flex-col items-center justify-center transition-opacity duration-700 ease-out ${torrentLoadingFading ? 'opacity-0 pointer-events-none' : 'opacity-100'} ${isTorrentLoading ? 'bg-[#080d16]' : 'bg-black/80 backdrop-blur-md'}`}
    >
      {/* Backdrop */}
      {isTorrentLoading && currentVideo.backdrop_path && !backdropLoadFailed && (
        <img
          src={getArtworkUrl(currentVideo.backdrop_path, 'w1280') || ''}
          alt=""
          onError={() => setBackdropLoadFailed(true)}
          className="absolute inset-0 w-full h-full object-cover opacity-[0.25] blur-[8px] scale-[1.05]"
        />
      )}

      {/* Logo or Title */}
      <div
        className={`relative z-10 w-full flex flex-col items-center justify-center gap-5 drop-shadow-2xl ${isCompactOverlay ? 'max-w-[78%] px-4' : 'max-w-xl px-12'}`}
        style={{ animation: 'torrent-logo-breathe 3s ease-in-out infinite' }}
      >
        {useLogoArtwork ? (
          <div className="relative w-full flex items-center justify-center">
            {/* Base Logo (Grayscale, Faded) */}
            <img
              src={getArtworkUrl(currentVideo.logo_path, 'original') || ''}
              alt=""
              onError={() => setLogoLoadFailed(true)}
              className={`w-full object-contain opacity-25 grayscale ${isCompactOverlay ? 'max-h-[84px]' : 'max-h-[160px]'}`}
            />
            {/* Reveal Logo (Full Color) */}
            <img
              src={getArtworkUrl(currentVideo.logo_path, 'original') || ''}
              alt=""
              onError={() => setLogoLoadFailed(true)}
              className={`absolute inset-0 w-full object-contain ${isCompactOverlay ? 'max-h-[84px]' : 'max-h-[160px]'}`}
              style={{
                clipPath: `polygon(0% 0%, ${torrentLoadProgress}% 0%, ${torrentLoadProgress}% 100%, 0% 100%)`,
                transition: torrentLoadProgress === 0
                  ? 'none'
                  : (torrentLoadProgress === 100 ? 'clip-path 0.4s ease-out' : 'clip-path 30s cubic-bezier(0.1, 0.8, 0.2, 1)')
              }}
            />
          </div>
        ) : (
          <div className={`relative text-center w-full flex items-center justify-center ${isCompactOverlay ? 'px-2' : 'max-w-2xl px-8'}`}>
            <h1 className={`font-black text-white/25 tracking-wider uppercase drop-shadow-xl m-0 ${isCompactOverlay ? 'text-xl leading-tight line-clamp-2' : 'text-4xl md:text-5xl'}`}>{streamOverlayTitle}</h1>
            <h1
              className={`absolute inset-0 flex items-center justify-center font-black text-white tracking-wider uppercase drop-shadow-xl m-0 ${isCompactOverlay ? 'text-xl leading-tight line-clamp-2 px-2' : 'text-4xl md:text-5xl px-8'}`}
              style={{
                clipPath: `polygon(0% 0%, ${torrentLoadProgress}% 0%, ${torrentLoadProgress}% 100%, 0% 100%)`,
                transition: torrentLoadProgress === 0
                  ? 'none'
                  : (torrentLoadProgress === 100 ? 'clip-path 0.4s ease-out' : 'clip-path 30s cubic-bezier(0.1, 0.8, 0.2, 1)')
              }}
            >
              {streamOverlayTitle}
            </h1>
          </div>
        )}
        {!isCompactOverlay && (
          <p className="text-[11px] font-medium tracking-[0.2em] uppercase text-white/45">
            {isTorrentLoading ? 'Connecting to stream...' : 'Buffering...'}
          </p>
        )}
      </div>
    </div>
  ) : null
  const bufferingOverlayNode = (isBuffering && !isOnlineStream) ? (
    <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/20 pointer-events-none">
      <div className={`${isCompactOverlay ? 'w-8 h-8 border-2' : 'w-16 h-16 border-4'} border-primary border-t-transparent rounded-full animate-spin`} />
    </div>
  ) : null

  return (
    <div
      ref={playerShellRef}
      data-fullscreen-gesture-scope="player"
      className={isCompactOverlay
        ? 'pointer-events-none fixed inset-0 z-[80] bg-transparent group overflow-visible keep-dark dark'
        : `fixed inset-0 z-[90] ${isMpvMode ? 'bg-transparent' : 'bg-black'} flex flex-col items-center justify-center group overflow-hidden keep-dark dark ${!showControls ? 'cursor-none' : ''}`}
      onMouseMove={(e) => {
        if (isCompactOverlay) return
        setShowControls(true)
        clearTimeout(window.controlsTimeout)
        
        // Prevent jarring auto-hide if mouse is directly actively resting on buttons
        if (!(e.target as HTMLElement).closest('.video-controls')) {
          window.controlsTimeout = setTimeout(() => setShowControls(false), 3000)
        } else {
          window.controlsTimeout = setTimeout(() => setShowControls(false), 6000)
        }
      }}
      onClick={handleContainerClick}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUpOrLeave}
      onPointerLeave={handlePointerUpOrLeave}
      onPointerCancel={handlePointerUpOrLeave}
    >
      {nextEpisodeStillUrl && <img src={nextEpisodeStillUrl} style={{ display: 'none' }} alt="" />}

      {/* In-Player Theater Ambilight Halo (center-focused outward glow) */}
      {isAmbilightActive && !isCompactOverlay && !(isMpvMode && aspectMode !== 'contain') && (() => {
        const safeAspect = Number.isFinite(videoAspectRatio) && videoAspectRatio > 0 ? videoAspectRatio : 16 / 9
        const halfW = `min(50vw, calc(50vh * ${safeAspect}))`
        const halfH = `min(50vh, calc(50vw / ${safeAspect}))`
        const x1 = `calc(50vw - ${halfW})`
        const x2 = `calc(50vw + ${halfW})`
        const y1 = `calc(50vh - ${halfH})`
        const y2 = `calc(50vh + ${halfH})`
        const mpvClipPath = isMpvMode
          ? `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x1} ${y1}, ${x1} ${y2}, ${x2} ${y2}, ${x2} ${y1}, ${x1} ${y1})`
          : undefined

        return (
          <div
            className={`pointer-events-none absolute inset-0 ${isMpvMode ? 'z-20' : 'z-0'} overflow-hidden select-none transition-opacity duration-700 ease-out ${haloBreathing ? 'animate-halo-breath' : ''}`}
            style={{
              opacity: isPlaying ? 0.58 : 0.72,
              ...(mpvClipPath ? { clipPath: mpvClipPath, WebkitClipPath: mpvClipPath } : {})
            }}
            aria-hidden="true"
          >
            <div
              className="absolute inset-0 transition-all duration-700 ease-out"
              style={{
                background: `radial-gradient(ellipse 95% 85% at 50% 50%, rgb(${currentAccent.rgb} / 0.5) 0%, rgb(${currentAccent.rgb} / 0.22) 42%, rgb(${currentAccent.secondaryRgb} / 0.08) 68%, transparent 88%)`,
                filter: `blur(${Math.round(45 + (haloDiffusion / 100) * 35)}px)`,
                transform: `scale(${1.08 + (haloDiffusion / 100) * 0.15})`,
              }}
            />
          </div>
        )
      })()}

      <div
        className={isCompactOverlay
          ? isMpvMode
            ? isPiPActive
              ? 'pointer-events-auto fixed inset-0 z-10 overflow-hidden rounded-[8px] cursor-default'
              : 'pointer-events-auto fixed inset-0 z-10 overflow-hidden rounded-xl border border-white/15 bg-transparent shadow-[inset_0_0_0_2px_rgba(0,0,0,0.92)] cursor-default'
            : 'pointer-events-auto fixed bottom-4 right-4 z-10 overflow-hidden rounded-xl border border-white/15 bg-black shadow-[0_20px_60px_rgba(0,0,0,0.7)] cursor-default'
          : `relative z-10 overflow-hidden ${isMpvMode ? 'bg-transparent' : 'bg-black'}`}
        style={isCompactOverlay
          ? isMpvMode
            ? {
                width: '100vw',
                height: '100vh',
                ...(isPiPActive ? { backgroundColor: 'rgba(0, 0, 0, 0.006)' } : {}),
                transition: `opacity ${crossFade ? '200ms' : '300ms'} ease-in-out`,
                opacity: crossFade ? 0 : 1
              }
            : { width: 'min(380px, calc(100vw - 2rem))', aspectRatio: '16 / 9', transform: 'translateZ(0)', transition: `opacity ${crossFade ? '200ms' : '300ms'} ease-in-out`, opacity: crossFade ? 0 : 1 }
          : {
            ...(isMpvMode ? { width: '100vw', height: '100vh' } : videoSurfaceStyle),
            transition: `opacity ${crossFade ? '200ms' : '300ms'} ease-in-out`,
            opacity: crossFade ? 0 : 1
          }}
      >
        {!isMpvMode && (
        <video
          ref={videoRef}
          crossOrigin="anonymous"
          src={getVideoSourceUrl(currentVideo.file_path)}
          className={`h-full w-full outline-none ${isCompactOverlay ? 'rounded-[inherit]' : ''} ${showControls ? 'subs-up' : 'subs-down'} opacity-100`}
          style={{ 
            objectFit: videoObjectFit,
            clipPath: 'inset(0px)'
          }}
          onTimeUpdate={handleVideoTimeUpdate}
          onSeeked={handleVideoSeeked}
          onDurationChange={handleVideoDurationChange}
          onPlay={handleVideoPlay}
          onPause={handleVideoPause}
          onEnded={handleEnded}
          onStalled={handleVideoStalled}
          onWaiting={handleVideoWaiting}
          onPlaying={handleVideoPlaying}
          onCanPlay={handleVideoCanPlay}
          onLoadedMetadata={handleVideoLoadedMetadata}
          onProgress={() => {}}
          onLoadedData={updateVideoAspectRatio}
          onResize={updateVideoAspectRatio}
          onError={(e) => {
            console.error('Video Error:', e)
            const error = (e.target as HTMLVideoElement).error
            console.error('Video Error Details:', error?.message, error?.code)
            setIsTorrentLoading(false)
            setTorrentBuffering(false)
            setIsBuffering(false)
            const codeMessage = error?.code === 1
              ? 'Playback aborted.'
              : error?.code === 2
              ? 'Network or stream connection error.'
              : error?.code === 3
              ? 'Media decoding failed (try switching to MPV player).'
              : error?.code === 4
              ? 'Media format or source could not be loaded.'
              : 'Video playback failed.'
            setPlaybackError(error?.message ? `${codeMessage} (${error.message})` : codeMessage)
          }}
        >
        </video>
        )}

        {isCompactOverlay && (
          <div className={`pointer-events-none absolute ${isMpvMode && isPiPActive ? 'inset-[1px] rounded-[7px] overflow-hidden' : 'inset-0'} z-30`} style={{ containerType: 'inline-size' }}>
            {subtitleOverlayNode}
            {torrentLoadingOverlayNode}
            {bufferingOverlayNode}
          </div>
        )}

        {/* ── In-app mini-player dock controls (only when minimized) ──
            Lives INSIDE the corner dock container so it moves with the video.
            The video element above is never remounted, so playback continues.
            Full chrome fades after ~2.5s idle while playing (hover/tap brings
            it back); the slim seek strip at the very bottom stays visible so
            progress is glanceable and seeking works even when faded. */}
        {isCompactOverlay && (
          <div
            className={`absolute inset-0 z-40 select-none ${miniDragging ? 'cursor-grabbing' : 'cursor-default'}`}
            onMouseEnter={pokeMini}
            onMouseMove={pokeMini}
            onMouseLeave={() => {
              if (isPlaying && !miniSeeking && !miniDragging && !miniResizing) {
                window.clearTimeout(miniHideTimerRef.current)
                miniHideTimerRef.current = window.setTimeout(() => {
                  const el = videoRef.current
                  if (el && !el.paused && !el.ended) setMiniControlsVisible(false)
                }, 400)
              }
            }}
            onPointerDown={(e) => {
              pokeMini()
              if (isMpvMode && isPiPActive) {
                beginPipWindowAction(e, 'move')
              }
            }}
          >
            {isMpvMode && isPiPActive && (
              <>
                <div className="absolute inset-x-4 top-0 z-50 h-2 cursor-ns-resize" onPointerDown={(e) => beginPipWindowAction(e, 'n')} />
                <div className="absolute inset-x-4 bottom-0 z-50 h-2 cursor-ns-resize" onPointerDown={(e) => beginPipWindowAction(e, 's')} />
                <div className="absolute inset-y-4 left-0 z-50 w-2 cursor-ew-resize" onPointerDown={(e) => beginPipWindowAction(e, 'w')} />
                <div className="absolute inset-y-4 right-0 z-50 w-2 cursor-ew-resize" onPointerDown={(e) => beginPipWindowAction(e, 'e')} />
                <div className="absolute top-0 left-0 z-50 h-4 w-4 cursor-nwse-resize" onPointerDown={(e) => beginPipWindowAction(e, 'nw')} />
                <div className="absolute top-0 right-0 z-50 h-4 w-4 cursor-nesw-resize" onPointerDown={(e) => beginPipWindowAction(e, 'ne')} />
                <div className="absolute bottom-0 left-0 z-50 h-4 w-4 cursor-nesw-resize" onPointerDown={(e) => beginPipWindowAction(e, 'sw')} />
                <div
                  className="group/grip absolute right-0 bottom-0 z-50 flex h-4 w-4 cursor-nwse-resize items-end justify-end p-2"
                  onPointerDown={(e) => beginPipWindowAction(e, 'se')}
                  title="Drag corner to resize"
                >
                  <span className={`block h-1.5 w-1.5 rounded-br-[3px] border-r-[1.5px] border-b-[1.5px] border-white/55 transition-opacity duration-150 ${miniControlsVisible || miniResizing ? 'opacity-100' : 'opacity-0'}`} />
                </div>
              </>
            )}
            <div className={`pointer-events-none absolute ${isMpvMode && isPiPActive ? 'inset-[1px] rounded-[7px]' : 'inset-0'} flex flex-col justify-between overflow-hidden`}>
            {/* Top gradient header (auto-fades during playback) */}
            <div className={`flex items-center gap-2 bg-gradient-to-b from-black/75 via-black/35 to-transparent px-3 pt-2.5 pb-5 transition-all duration-200 ${miniChromeActive ? 'pointer-events-auto translate-y-0 opacity-100' : 'pointer-events-none -translate-y-1 opacity-0'}`}>
              <p className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-white/95 drop-shadow" title={miniTitle}>
                {miniTitle}
              </p>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  if (isMpvMode && isPiPActive) {
                    void togglePictureInPicture()
                  } else {
                    void toggleMinimize()
                  }
                }}
                title={isMpvMode && isPiPActive ? 'Back to app' : 'Expand player'}
                className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-black/45 text-white/85 backdrop-blur-md transition-all hover:scale-105 hover:bg-white/20 hover:text-white"
              >
                <Maximize2 size={11} />
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onClose() }}
                title="Close player"
                className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-black/45 text-white/85 backdrop-blur-md transition-all hover:scale-105 hover:bg-primary hover:text-white"
              >
                <X size={11} />
              </button>
            </div>

            {/* Bottom transport + unified pill progress bar (auto-fades with controls) */}
            <div className={`bg-gradient-to-t from-black/85 via-black/40 to-transparent pt-6 pb-2.5 transition-all duration-200 ${miniChromeActive ? 'pointer-events-auto translate-y-0 opacity-100' : 'pointer-events-none translate-y-1 opacity-0'}`}>
              <div className="mb-2 flex items-center justify-between px-3">
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); togglePlay() }}
                    title={isPlaying ? 'Pause' : 'Play'}
                    className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-black shadow-md transition-transform hover:scale-105 active:scale-95"
                  >
                    {isPlaying ? <Pause size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" className="ml-0.5" />}
                  </button>
                  <div className="flex items-center gap-1 rounded-full bg-black/45 px-2.5 py-0.5 text-[10px] font-semibold tabular-nums text-white/90 backdrop-blur-md border border-white/10">
                    <span>{formatTime(currentTime)}</span>
                    <span className="text-white/40">/</span>
                    <span className="text-white/65">{formatTime(duration)}</span>
                  </div>
                </div>
              </div>

              {/* Single unified pill seek bar (always subtle & curved, expands smoothly on hover/drag) */}
              {(() => {
                const progressPct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0
                const hoverPct = miniSeekHoverFraction != null ? Math.min(100, Math.max(0, miniSeekHoverFraction * 100)) : null
                const active = miniControlsVisible || miniSeeking || hoverPct !== null
                const computeFraction = (clientX: number) => {
                  const rect = miniSeekTrackRef.current?.getBoundingClientRect()
                  if (!rect || rect.width <= 0) return 0
                  return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
                }
                return (
                  <div
                    ref={miniSeekTrackRef}
                    role="slider"
                    aria-label="Seek video"
                    aria-valuemin={0}
                    aria-valuemax={Math.round(duration || 0)}
                    aria-valuenow={Math.round(currentTime || 0)}
                    tabIndex={0}
                    className="relative mx-3 flex cursor-pointer items-center py-1.5 select-none touch-none"
                    onClick={(e) => e.stopPropagation()}
                    onPointerEnter={(e) => {
                      pokeMini()
                      setMiniSeekHoverFraction(computeFraction(e.clientX))
                    }}
                    onPointerMove={(e) => {
                      const f = computeFraction(e.clientX)
                      setMiniSeekHoverFraction(f)
                      if (miniSeeking && duration > 0) {
                        seekToTime(f * duration)
                      }
                    }}
                    onPointerLeave={() => {
                      if (!miniSeeking) setMiniSeekHoverFraction(null)
                    }}
                    onPointerDown={(e) => {
                      e.stopPropagation()
                      pokeMini()
                      e.currentTarget.setPointerCapture(e.pointerId)
                      setMiniSeeking(true)
                      const f = computeFraction(e.clientX)
                      setMiniSeekHoverFraction(f)
                      if (duration > 0) seekToTime(f * duration)
                    }}
                    onPointerUp={(e) => {
                      e.stopPropagation()
                      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                        e.currentTarget.releasePointerCapture(e.pointerId)
                      }
                      setMiniSeeking(false)
                      pokeMini()
                    }}
                    onPointerCancel={() => {
                      setMiniSeeking(false)
                      setMiniSeekHoverFraction(null)
                    }}
                  >
                    {hoverPct !== null && duration > 0 && (
                      <div
                        className="pointer-events-none absolute -top-5 -translate-x-1/2 rounded-full border border-white/15 bg-black/85 px-1.5 py-0.5 text-[9px] font-semibold tabular-nums text-white shadow-md backdrop-blur-md"
                        style={{ left: `${Math.min(94, Math.max(6, hoverPct))}%` }}
                      >
                        {formatTime((hoverPct / 100) * duration)}
                      </div>
                    )}
                    <div className={`relative w-full overflow-hidden rounded-full bg-white/25 transition-[height] duration-150 ease-out ${active ? 'h-[5px]' : 'h-[3px]'}`}>
                      {hoverPct !== null && (
                        <div
                          className="absolute inset-y-0 left-0 rounded-full bg-white/25"
                          style={{ width: `${hoverPct}%` }}
                        />
                      )}
                      <div
                        className="relative h-full rounded-full bg-primary transition-[width] duration-75"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                    <div
                      className={`pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_8px_rgba(0,0,0,0.6)] transition-transform duration-150 ${hoverPct !== null || miniSeeking ? 'scale-100' : 'scale-0'}`}
                      style={{ left: `${progressPct}%` }}
                    />
                  </div>
                )
              })()}
            </div>
            </div>
          </div>
        )}

        {!isMpvMode && (effectiveFpsBoostEnabled || effectiveSharpnessEnabled || effectiveVibranceEnabled) && (
          <AIEnhancementRenderer
            videoRef={videoRef}
            fpsBoostEnabled={effectiveFpsBoostEnabled}
            sharpnessEnabled={effectiveSharpnessEnabled}
            vibranceEnabled={effectiveVibranceEnabled}
            aspectMode={aspectMode}
          />
        )}
      </div>

      <style>{`
        @keyframes seekAnim {
          0% { opacity: 0; transform: scale(0.8); }
          30% { opacity: 1; transform: scale(1.05); }
          70% { opacity: 1; transform: scale(1.1); }
          100% { opacity: 0; transform: scale(1.15); }
        }
        .animate-seek { animation: seekAnim 1.2s ease-in-out forwards; }
        @keyframes autoSkipReceipt {
          0% { opacity: 0; transform: translateY(6px) scale(0.98); }
          16% { opacity: 1; transform: translateY(0) scale(1); }
          72% { opacity: 1; transform: translateY(0) scale(1); }
          100% { opacity: 0; transform: translateY(-4px) scale(0.99); }
        }
        .auto-skip-receipt {
          animation: autoSkipReceipt ${INTRODB_AUTO_SKIP_CONFIRMATION_MS}ms ease forwards;
        }
      `}</style>

      {/* Subtitle overlay is now injected imperatively via useEffect below — not rendered as JSX */}

      {/* Seek Popup Overlay */}
      {seekPopup.show && (
        <div 
          key={seekPopup.id}
          className={`absolute inset-0 flex items-center pointer-events-none z-50 ${seekPopup.text.includes('+') ? 'justify-end pr-32' : 'justify-start pl-32'}`}
        >
          <div className="bg-black/60 text-white font-bold w-24 h-24 rounded-full backdrop-blur-md flex flex-col justify-center items-center animate-seek shadow-2xl border border-white/10 space-y-1">
            {seekPopup.text.includes('+') ? <FastForward size={32} fill="currentColor" /> : <Rewind size={32} fill="currentColor" />}
            <span className="text-lg tracking-wider">{seekPopup.text}</span>
          </div>
        </div>
      )}

      {/* Volume Popup Overlay */}
      {volumePopup.show && (
        <div 
          key={`vol-${volumePopup.id}`}
          className="absolute inset-0 flex items-center justify-center pointer-events-none z-50"
        >
          <div className="bg-black/60 text-white font-bold w-24 h-24 rounded-full backdrop-blur-md flex flex-col justify-center items-center animate-seek shadow-2xl border border-white/10 space-y-1">
            {volumePopup.isMuted ? <VolumeX size={32} /> : <Volume2 size={32} />}
            <span className="text-lg tracking-wider">{volumePopup.isMuted ? 'Muted' : `${Math.round(volumePopup.volume * 100)}%`}</span>
          </div>
        </div>
      )}

      {/* Speed Popup Overlay */}
      {speedPopup.show && (
        <div 
          key={`speed-${speedPopup.id}`}
          className="absolute inset-0 flex items-center justify-center pointer-events-none z-50"
        >
          <div className="bg-black/60 text-white font-bold w-24 h-24 rounded-full backdrop-blur-md flex flex-col justify-center items-center animate-seek shadow-2xl border border-white/10 space-y-1">
            <FastForward size={32} />
            <span className="text-lg tracking-wider">{speedPopup.rate}x</span>
          </div>
        </div>
      )}

      {/* Gives the double-tap gesture an immediate, unambiguous confirmation. */}
      {fullscreenPopup.show && (
        <div
          key={`fullscreen-${fullscreenPopup.id}`}
          className="absolute inset-0 z-[60] flex items-center justify-center pointer-events-none"
          role="status"
          aria-live="polite"
        >
          <div className="flex h-24 w-24 flex-col items-center justify-center space-y-1 rounded-full border border-white/10 bg-black/60 font-bold text-white shadow-2xl backdrop-blur-md animate-seek">
            {fullscreenPopup.isFullscreen ? <Maximize size={30} /> : <Minimize size={30} />}
            <span className="text-xs tracking-wide">{fullscreenPopup.isFullscreen ? 'Fullscreen' : 'Windowed'}</span>
          </div>
        </div>
      )}

      {performanceNotice.show && (
        <div
          key={`performance-${performanceNotice.id}`}
          className="absolute top-20 left-1/2 z-[60] -translate-x-1/2 animate-in fade-in zoom-in duration-200 pointer-events-none"
        >
          <div className="flex items-center space-x-2 rounded-xl border border-emerald-400/20 bg-black/70 px-4 py-2.5 text-white shadow-2xl backdrop-blur-xl">
            <Zap size={18} className="text-emerald-300" />
            <span className="max-w-[320px] text-center text-xs font-bold tracking-wide">{performanceNotice.text}</span>
          </div>
        </div>
      )}

      {seriesSubtitleStatus && (
        <div className="pointer-events-none absolute top-20 left-1/2 z-[60] -translate-x-1/2 animate-in fade-in zoom-in duration-200">
          <div className="flex max-w-[min(92vw,440px)] items-center gap-3 rounded-xl border border-white/10 bg-black/70 px-4 py-3 text-white shadow-2xl backdrop-blur-xl">
            <Subtitles size={18} className={seriesSubtitleStatus.done && seriesSubtitleStatus.failed === 0 ? 'text-emerald-300' : 'text-primary'} />
            <div className="min-w-0">
              <p className="text-[9px] font-black uppercase tracking-[0.2em] text-white/35">
                Series subtitles
              </p>
              <p className="mt-0.5 truncate text-xs font-bold tracking-wide text-white/85">
                {seriesSubtitleStatus.label}
              </p>
            </div>
            <span className={`ml-auto shrink-0 rounded-full px-2.5 py-1 text-[11px] font-black tabular-nums ${
              seriesSubtitleStatus.done
                ? seriesSubtitleStatus.failed > 0
                  ? 'bg-amber-400/15 text-amber-200'
                  : 'bg-emerald-400/15 text-emerald-200'
                : 'bg-primary/15 text-primary'
            }`}>
              {seriesSubtitleStatus.ready}/{seriesSubtitleStatus.total}
            </span>
          </div>
        </div>
      )}

      {/* Track Popup Overlay */}
      {trackPopup.show && (
        <div 
          key={`track-${trackPopup.id}`}
          className="absolute pointer-events-none z-50 bottom-32 left-1/2 -translate-x-1/2"
        >
          <div className="bg-black/60 text-white font-bold backdrop-blur-md items-center animate-seek shadow-2xl border border-white/10 flex flex-row space-x-2 px-5 py-2.5 rounded-full">
            {trackPopup.type === 'skip' ? <SkipNext size={20} className="text-primary" />
             : trackPopup.type === 'audio' ? <Music size={20} className="text-primary" />
             : trackPopup.type === 'subtitle' || trackPopup.type === 'subtitleSync' ? <Subtitles size={20} className="text-primary" />
             : trackPopup.type === 'aspect' && aspectMode === 'cover' ? <Crop size={20} className="text-primary" />
             : trackPopup.type === 'aspect' && aspectMode === 'fill' ? <RectangleHorizontal size={20} className="text-primary" />
             : <Monitor size={20} className="text-primary" />}
            <span className="text-sm font-bold tracking-wide text-center" style={{ maxWidth: '280px' }}>
              {trackPopup.type === 'skip' ? 'Auto Skip' : trackPopup.type === 'audio' ? 'Audio' : trackPopup.type === 'aspect' ? 'Aspect' : trackPopup.type === 'subtitleSync' ? 'Subtitle Sync' : 'Subtitle'}: {trackPopup.text}
            </span>
          </div>
        </div>
      )}

      {/* Episode switch status overlay */}
      {episodeSwitchState && (
        <div className={`absolute inset-x-0 top-1/3 z-40 flex justify-center ${episodeSwitchState.status === 'searching' ? 'pointer-events-none' : ''}`}>
          <div className="flex items-center gap-3 px-5 py-3 rounded-xl bg-black/85 backdrop-blur-md border border-white/10">
            {episodeSwitchState.status === 'searching' ? (
              <Loader2 size={18} className="animate-spin text-primary" />
            ) : (
              <AlertTriangle size={18} className="text-amber-400" />
            )}
            <span className="text-sm font-semibold text-white">
              {episodeSwitchState.label || (episodeSwitchState.status === 'searching' ? 'Working…' : 'Something went wrong')}
            </span>
            {episodeSwitchState.status === 'error' && (
              <button
                onClick={(e) => { e.stopPropagation(); setEpisodeSwitchState(null) }}
                className="ml-2 text-[11px] uppercase tracking-wider font-bold px-3 py-1.5 rounded-lg bg-white/10 text-white hover:bg-white/20 transition-colors"
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      {/* Audio track switching overlay */}
      {audioTrackSwitching && (
        <div className="absolute inset-x-0 top-1/3 z-40 flex justify-center pointer-events-none">
          <div className="flex items-center gap-3 px-5 py-3 rounded-xl bg-black/85 backdrop-blur-md border border-white/10">
            <Loader2 size={18} className="animate-spin text-primary" />
            <span className="text-sm font-semibold text-white">Switching audio…</span>
          </div>
        </div>
      )}

      {/* 2x / Rev2x indicators are now injected imperatively via speedToastRef — no JSX needed here */}

      {/* Torrent Loading Overlay (rendered inside video container when in compact/PiP mode) */}
      {!isCompactOverlay && torrentLoadingOverlayNode}

      {/* Playback Error Overlay */}
      {playbackError && !hasEnded && (
        <div className="absolute inset-0 z-[65] flex items-center justify-center bg-black/75 backdrop-blur-md p-6">
          <div className="max-w-md w-full rounded-2xl border border-red-500/30 bg-zinc-950/95 p-6 text-center shadow-2xl space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-500/15 text-red-400">
              <AlertTriangle size={24} />
            </div>
            <div className="space-y-1.5">
              <h3 className="text-base font-bold text-white">Playback Error</h3>
              <p className="text-xs leading-relaxed text-white/65 break-words">{playbackError}</p>
            </div>
            <div className="flex items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setPlaybackError(null)
                  if (isMpvMode) {
                    void window.api.mpvLoadFile(currentVideo.file_path, { paused: false }).then((res) => {
                      if (!res?.ok) {
                        setPlaybackError(res?.error || 'Failed to load media in MPV player.')
                      }
                    })
                  } else if (videoRef.current) {
                    videoRef.current.load()
                    videoRef.current.play().catch(() => {})
                  }
                }}
                className="rounded-xl bg-white px-4 py-2 text-xs font-bold text-black transition hover:bg-white/90 active:scale-95"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onClose()
                }}
                className="rounded-xl border border-white/15 bg-white/10 px-4 py-2 text-xs font-bold text-white transition hover:bg-white/20 active:scale-95"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Online resume receipt */}
      {resumeNotice && (
        <div className="pointer-events-none absolute left-1/2 top-20 z-[65] -translate-x-1/2">
          <div className="flex items-center gap-2 rounded-full border border-white/10 bg-black/70 px-4 py-2 text-[12px] font-bold text-white/85 shadow-2xl backdrop-blur-xl">
            <Check size={14} strokeWidth={3} className="text-emerald-400" />
            <span className="whitespace-nowrap">{resumeNotice}</span>
          </div>
        </div>
      )}

      {/* Buffering Indicator (rendered inside video container when in compact/PiP mode) */}
      {!isCompactOverlay && bufferingOverlayNode}

      {/* Playback-finished end screen — Cinematic Glass Card (Option A).
          Seek bar + controls stay interactive underneath (z-38 < controls z-40);
          the card is the only pointer-capturing element so seeking dismisses it. */}
      {hasEnded && (() => {
        const isSeries = currentVideo.type === 'series'
        const curSeason = Number(currentVideo.season || 1)
        const curEpisode = Number(currentVideo.episode || 0)
        const backdropSource =
          currentVideo.backdrop_path ||
          seriesEpisodes.find((ep) => ep.backdrop_path)?.backdrop_path ||
          currentVideo.poster_path
        const backdropUrl = getArtworkUrl(backdropSource, 'w1280')

        const logoSource =
          currentVideo.logo_path ||
          seriesEpisodes.find((ep) => ep.logo_path)?.logo_path ||
          resolvedLogoPath ||
          null
        const logoUrl = getArtworkUrl(logoSource, 'original')

        const hasLaterSeasonInCatalog = isSeries && seriesCatalog.some(ep => Number(ep.seasonNumber || 1) > curSeason)
        const seasonEpCount = isSeries
          ? (seriesCatalog.filter(ep => Number(ep.seasonNumber || 1) === curSeason).length ||
             mergedEpisodeList.filter(ep => ep.season === curSeason).length)
          : 0

        const badgeLabel = isSeries
          ? (seriesCatalog.length > 0 && !hasLaterSeasonInCatalog
              ? "Series Complete · That's a Wrap"
              : `Season ${curSeason} · That's a Wrap`)
          : "That's a Wrap"

        const primaryTitle = isSeries && currentVideo.series_name
          ? currentVideo.series_name
          : currentVideo.title

        const episodeCode = isSeries && curEpisode > 0
          ? `S${String(curSeason).padStart(2, '0')} · E${String(curEpisode).padStart(2, '0')}`
          : null
        const catalogEpName = isSeries && curEpisode > 0
          ? episodeNameMapRef.current[`${curSeason}-${curEpisode}`]
          : null
        const epTitle = catalogEpName || (isSeries && currentVideo.title !== primaryTitle ? currentVideo.title : null)

        return (
          <div className="player-end-screen absolute inset-0 z-[38] flex items-center justify-center bg-black pointer-events-none overflow-hidden">
            {/* TMDB backdrop over pure black base with dark cinematic vignette */}
            {backdropUrl && (
              <img
                src={backdropUrl}
                alt=""
                aria-hidden="true"
                className="absolute inset-0 h-full w-full object-cover opacity-40 blur-[2px] scale-[1.02] pointer-events-none select-none"
              />
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-black via-black/70 to-black/55 pointer-events-none" />

            <div
              role="dialog"
              aria-label={badgeLabel}
              style={{
                backgroundColor: 'rgba(10, 14, 22, 0.88)',
                borderColor: 'rgba(255, 255, 255, 0.14)',
                color: '#ffffff',
              }}
              className="pointer-events-auto relative mx-4 w-[min(450px,92vw)] rounded-3xl border p-7 text-center shadow-[0_28px_90px_rgba(0,0,0,0.75)] backdrop-blur-xl"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Status pill */}
              <div
                style={{
                  backgroundColor: 'rgba(16, 185, 129, 0.14)',
                  borderColor: 'rgba(52, 211, 153, 0.28)',
                  color: '#6ee7b7',
                }}
                className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em]"
              >
                <Check size={12} strokeWidth={3} />
                <span>{badgeLabel}</span>
              </div>

              {/* Title Logo (TMDB) with clean text fallback */}
              {logoUrl ? (
                <div className="mt-4 flex items-center justify-center bg-transparent">
                  <img
                    src={logoUrl}
                    alt={primaryTitle}
                    title={primaryTitle}
                    style={{ backgroundColor: 'transparent' }}
                    className="max-h-[72px] max-w-[300px] w-auto object-contain mx-auto drop-shadow-[0_4px_20px_rgba(0,0,0,0.65)] select-none"
                  />
                </div>
              ) : (
                <h2
                  style={{ color: '#ffffff' }}
                  className="mt-4 text-xl font-black tracking-tight line-clamp-2"
                  title={primaryTitle}
                >
                  {primaryTitle}
                </h2>
              )}

              {/* Contextual subtitle */}
              {isSeries ? (
                <p
                  style={{ color: 'rgba(255, 255, 255, 0.65)' }}
                  className="mt-2 text-sm font-medium truncate"
                >
                  {[episodeCode, epTitle].filter(Boolean).join(' — ') || 'All episodes finished'}
                  {seasonEpCount > 0 ? ` · ${seasonEpCount} ep${seasonEpCount === 1 ? '' : 's'}` : ''}
                </p>
              ) : (
                (currentVideo.release_year || duration > 0) && (
                  <p
                    style={{ color: 'rgba(255, 255, 255, 0.6)' }}
                    className="mt-2 text-sm font-medium"
                  >
                    {[
                      currentVideo.release_year ? String(currentVideo.release_year) : null,
                      duration > 0 ? `${Math.round(duration / 60)} min` : null
                    ].filter(Boolean).join(' · ')}
                  </p>
                )
              )}

              {currentVideo.id === -1 && (
                <p
                  style={{ color: 'rgba(255, 255, 255, 0.4)' }}
                  className="mt-2 text-[11px] font-medium"
                >
                  Opened from your files — stays here so you can replay anytime.
                </p>
              )}

              {/* Opt-in Fun Facts Toggle & Expandable Box */}
              {(currentVideo.type === 'movie' || currentVideo.type === 'series') && (
                <div className="mt-4 flex flex-col items-center bg-transparent">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setShowEndScreenFacts((prev) => !prev)
                    }}
                    style={{
                      backgroundColor: showEndScreenFacts
                        ? 'rgba(255, 255, 255, 0.12)'
                        : 'rgba(255, 255, 255, 0.05)',
                      borderColor: showEndScreenFacts
                        ? 'rgba(255, 255, 255, 0.22)'
                        : 'rgba(255, 255, 255, 0.12)',
                      color: 'rgba(255, 255, 255, 0.85)',
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1 text-[11px] font-semibold transition-all hover:brightness-125 active:scale-95"
                  >
                    <Sparkles size={12} className="text-primary" />
                    <span>{showEndScreenFacts ? 'Hide Fun Facts' : 'Fun Facts'}</span>
                  </button>

                  {showEndScreenFacts && (
                    <div
                      style={{
                        backgroundColor: 'rgba(255, 255, 255, 0.04)',
                        borderColor: 'rgba(255, 255, 255, 0.1)',
                      }}
                      className="mt-3 w-full rounded-2xl border px-4 py-3 text-left"
                    >
                      {endScreenFactsStatus === 'loading' ? (
                        <div
                          style={{ color: 'rgba(255, 255, 255, 0.55)' }}
                          className="flex items-center justify-center gap-2 py-1 text-xs font-medium"
                        >
                          <Loader2 size={13} className="animate-spin" />
                          <span>Finding interesting facts…</span>
                        </div>
                      ) : endScreenFactsStatus === 'ready' && endScreenFacts.length > 0 ? (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <span
                              style={{ color: 'rgba(255, 255, 255, 0.5)' }}
                              className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em]"
                            >
                              <Sparkles size={11} className="text-primary" />
                              Did you know?
                            </span>
                            {endScreenFacts.length > 1 && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setEndScreenFactIdx((prev) => (prev + 1) % endScreenFacts.length)
                                }}
                                style={{
                                  backgroundColor: 'rgba(255, 255, 255, 0.06)',
                                  color: 'rgba(255, 255, 255, 0.7)',
                                }}
                                className="rounded-full px-2 py-0.5 text-[10px] font-semibold transition-all hover:brightness-125"
                                title="Next fact"
                              >
                                {endScreenFactIdx + 1}/{endScreenFacts.length} · Next
                              </button>
                            )}
                          </div>
                          <p
                            style={{ color: 'rgba(255, 255, 255, 0.84)' }}
                            className="mt-1.5 text-xs leading-relaxed"
                          >
                            {endScreenFacts[endScreenFactIdx] || endScreenFacts[0]}
                          </p>
                          {endScreenFactSource && (
                            <p
                              style={{ color: 'rgba(255, 255, 255, 0.35)' }}
                              className="mt-2 truncate text-[10px] font-medium"
                            >
                              Verified · {endScreenFactSource}
                            </p>
                          )}
                        </>
                      ) : (
                        <p
                          style={{ color: 'rgba(255, 255, 255, 0.5)' }}
                          className="py-1 text-center text-xs font-medium"
                        >
                          No trivia found for this title.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Actions */}
              <div className="mt-6 flex items-center justify-center gap-2.5 bg-transparent">
                <button
                  type="button"
                  autoFocus
                  onClick={(e) => { e.stopPropagation(); handleReplay() }}
                  style={{ color: '#ffffff' }}
                  className="flex h-10 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-bold shadow-lg shadow-primary/20 transition-all hover:brightness-110 active:scale-95"
                >
                  <RotateCcw size={15} strokeWidth={2.5} />
                  Replay
                </button>
                {!isTorrentStream && (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); handleOpenFolder() }}
                    title="Show in folder"
                    style={{
                      backgroundColor: 'rgba(255, 255, 255, 0.08)',
                      borderColor: 'rgba(255, 255, 255, 0.14)',
                      color: 'rgba(255, 255, 255, 0.85)',
                    }}
                    className="flex h-10 items-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-all hover:brightness-125 active:scale-95"
                  >
                    <FolderOpen size={15} />
                    Folder
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onClose() }}
                  style={{
                    backgroundColor: 'rgba(255, 255, 255, 0.08)',
                    borderColor: 'rgba(255, 255, 255, 0.14)',
                    color: 'rgba(255, 255, 255, 0.85)',
                  }}
                  className="flex h-10 items-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-all hover:brightness-125 active:scale-95"
                >
                  <X size={15} />
                  Close
                </button>
              </div>

              <p
                style={{ color: 'rgba(255, 255, 255, 0.35)' }}
                className="mt-5 text-[10px] font-bold uppercase tracking-[0.18em]"
              >
                Enter to replay · Esc to close
              </p>
            </div>
          </div>
        )
      })()}

      {autoSkipTransition?.show && (
        <div
          key={`auto-skip-${autoSkipTransition.id}`}
          className={`pointer-events-none absolute ${shouldShowTalkControl ? 'bottom-52' : 'bottom-32'} right-10 z-[70] flex max-w-[calc(100%-5rem)] justify-end`}
        >
          <div className="auto-skip-receipt flex h-9 items-center gap-2 rounded-full border border-white/10 bg-black/60 px-3.5 text-[12px] font-bold text-white/75 shadow-2xl backdrop-blur-xl">
            <Check size={14} strokeWidth={3} className="text-primary" />
            <span className="whitespace-nowrap">{autoSkipTransition.label}</span>
          </div>
        </div>
      )}

      {activeIntroDbSegment && (
        <div className={`absolute ${shouldShowTalkControl ? 'bottom-52' : 'bottom-32'} right-10 z-[60] flex items-end justify-end video-controls animate-in fade-in slide-in-from-bottom-2 duration-200`}>
          {activeIntroDbSegment.type === 'outro' && hasNextEpisode ? (
            <div className="relative">
              <div ref={cardRef} className="relative flex flex-col rounded-xl overflow-hidden bg-white/90 shadow-2xl w-[220px]">
                <button
                  onClick={(e) => { e.stopPropagation(); dismissIntroDbSegment(activeIntroDbSegment) }}
                  className="absolute top-2 right-2 z-10 flex h-6 w-6 items-center justify-center rounded-full bg-black/30 text-white/80 hover:bg-black/50 hover:text-white transition-colors"
                >
                  <X size={14} strokeWidth={3} />
                </button>
                {(() => {
                  const episodes = seriesEpisodes.length > 0 ? groupMediaVersions(seriesEpisodes).map(g => g.representative) : []
                  const idx = episodes.findIndex(e => getMediaUnitIdentity(e) === getMediaUnitIdentity(currentVideo))
                  const cardEp = idx !== -1 && idx < episodes.length - 1 ? episodes[idx + 1] : null
                  return cardEp ? (
                    <button
                      onClick={(e) => { e.stopPropagation(); skipIntroDbSegment(activeIntroDbSegment) }}
                      className="relative flex flex-col text-left"
                    >
                      {(() => {
                        const stillUrl = episodeStillMapRef.current[`${cardEp.season}-${cardEp.episode}`] || getArtworkUrl(cardEp.backdrop_path, 'w342')
                        return stillUrl ? (
                          <div className="relative w-full aspect-video overflow-hidden">
                            <img src={stillUrl} alt="" className="absolute inset-0 w-full h-full object-cover" />
                            <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/10 to-transparent" />
                          </div>
                        ) : null
                      })()}
                      <div className="relative px-4 pt-2.5 pb-3">
                        <p className="text-[13px] font-extrabold text-black leading-tight truncate">{episodeNameMapRef.current[`${cardEp.season}-${cardEp.episode}`] || `Episode ${cardEp.episode}` || currentVideo.series_name}</p>
                        {cardEp.season != null && cardEp.episode != null && (
                          <p className="text-[11px] font-semibold text-black/50 mt-0.5">S{cardEp.season} · E{cardEp.episode}</p>
                        )}
                      </div>
                    </button>
                  ) : (
                    <button
                      onClick={(e) => { e.stopPropagation(); skipIntroDbSegment(activeIntroDbSegment) }}
                      className="relative flex items-center justify-center gap-2 px-6 py-4"
                    >
                      <Play size={18} fill="currentColor" />
                      <span className="text-[15px] font-extrabold text-black truncate">Next Episode</span>
                    </button>
                  )
                })()}
              </div>
              {autoSkipIntroOutroEnabled && (() => {
                const { w, h } = cardRect
                if (w <= 0 || h <= 0) return null
                
                const distance = 8
                const strokePadding = 2
                const g = distance + strokePadding
                const r_card = 12
                const rawR = r_card + distance
                
                const minX = strokePadding
                const minY = strokePadding
                const maxX = w + 2 * g - strokePadding
                const maxY = h + 2 * g - strokePadding
                const W = maxX - minX
                const H = maxY - minY
                const R = Math.min(rawR, W / 2, H / 2)
                
                const cx = w / 2 + g
                const perimeter = 2 * (W + H) - 8 * R + 2 * Math.PI * R
                
                const path = [
                  `M ${cx} ${maxY}`,
                  `L ${minX + R} ${maxY}`,
                  `A ${R} ${R} 0 0 1 ${minX} ${maxY - R}`,
                  `L ${minX} ${minY + R}`,
                  `A ${R} ${R} 0 0 1 ${minX + R} ${minY}`,
                  `L ${maxX - R} ${minY}`,
                  `A ${R} ${R} 0 0 1 ${maxX} ${minY + R}`,
                  `L ${maxX} ${maxY - R}`,
                  `A ${R} ${R} 0 0 1 ${maxX - R} ${maxY}`,
                  `L ${cx} ${maxY}`
                ].join(' ')

                return (
                  <svg className="absolute pointer-events-none z-10" style={{ top: -g, left: -g, width: `calc(100% + ${2 * g}px)`, height: `calc(100% + ${2 * g}px)` }} viewBox={`0 0 ${w + 2 * g} ${h + 2 * g}`}>
                    <path d={path} fill="none" stroke="white" strokeWidth={2} strokeOpacity={0.12} strokeLinecap="round" strokeLinejoin="round" />
                    <path d={path} fill="none" stroke="white" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={perimeter} strokeDashoffset={perimeter * (1 - activeIntroDbAutoSkipProgress)} style={{ transition: 'stroke-dashoffset 0.25s linear' }} />
                  </svg>
                )
              })()}
            </div>
          ) : (
            <button
              onClick={(e) => { e.stopPropagation(); skipIntroDbSegment(activeIntroDbSegment) }}
              className="relative h-14 min-w-[148px] overflow-hidden rounded-lg bg-white/90 px-6 text-[15px] font-extrabold text-black shadow-2xl transition-all hover:bg-white active:scale-95"
              title={`${activeIntroDbActionLabel}${autoSkipIntroOutroEnabled && activeIntroDbSegmentCanAutoSkip && activeIntroDbAutoSkipCountdown > 0 ? ` automatically in ${activeIntroDbAutoSkipCountdown}s` : ''}`}
            >
              {autoSkipIntroOutroEnabled && activeIntroDbSegmentCanAutoSkip && (
                <span
                  className="absolute inset-y-0 left-0 bg-black/10"
                  style={{ width: `${activeIntroDbAutoSkipProgress * 100}%` }}
                />
              )}
              <span className="relative flex items-center justify-center gap-2 whitespace-nowrap">
                <Play size={18} fill="currentColor" />
                <span className="truncate">{activeIntroDbActionLabel}</span>
              </span>
            </button>
          )}
        </div>
      )}

      {notifications.length > 0 && (
        <div className="absolute top-20 left-1/2 -translate-x-1/2 z-50 flex flex-col items-center gap-2 pointer-events-none">
          {notifications.map((n) => (
            <div key={n.id} className="rounded-full border border-white/10 bg-black/75 px-5 py-2 text-sm text-white shadow-2xl backdrop-blur-xl">
              {n.text}
            </div>
          ))}
        </div>
      )}

      {shouldShowTalkControl && (
        <div className="absolute bottom-32 right-10 z-50 video-controls">
          <div className="flex flex-col items-end gap-2">
            {(activeSpeakerId || talkResumeCountdown !== null || voiceError) && (
              <div className={`rounded-full border px-4 py-2 text-sm font-bold shadow-2xl backdrop-blur-xl ${
                voiceError
                  ? 'border-red-400/30 bg-red-950/70 text-red-200'
                  : activeSpeakerId
                    ? 'border-indigo-300/25 bg-black/65 text-white'
                    : 'border-white/10 bg-black/55 text-white/80'
              }`}>
                {voiceError
                  ? voiceError
                  : activeSpeakerId
                    ? `${getSpeakerLabel(activeSpeakerId)} paused to speak`
                    : `Resuming in ${talkResumeCountdown}...`}
              </div>
            )}
            <button
              onPointerDown={(e) => {
                e.stopPropagation()
                beginPushToTalk()
              }}
              onPointerUp={(e) => {
                e.stopPropagation()
                endPushToTalk()
              }}
              onPointerLeave={(e) => {
                e.stopPropagation()
                endPushToTalk()
              }}
              onPointerCancel={(e) => {
                e.stopPropagation()
                endPushToTalk()
              }}
              className={`h-12 rounded-full border shadow-2xl backdrop-blur-xl transition-all active:scale-95 ${
                isMicActive
                  ? 'min-w-[150px] border-indigo-300/40 bg-indigo-500 px-5 text-white shadow-indigo-500/30'
                  : voiceEnabled || voiceError || activeSpeakerId || talkResumeCountdown !== null
                    ? 'min-w-[150px] border-white/10 bg-black/55 px-5 text-white hover:bg-black/75'
                    : 'w-12 border-white/10 bg-black/45 text-white/80 hover:bg-black/70 hover:text-white'
              }`}
              title="Hold V to pause and talk"
            >
              <span className="flex items-center justify-center gap-3">
                {isMicActive ? <Mic size={20} /> : <MicOff size={20} />}
                {(isMicActive || voiceEnabled || voiceError || activeSpeakerId || talkResumeCountdown !== null) && (
                  <span className="text-sm font-black uppercase tracking-wide">
                    {isMicActive ? 'Speaking' : voiceEnabled ? 'Hold V' : 'Enable Mic'}
                  </span>
                )}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Unified Top Info Bar (hidden in mini-player mode — the dock has its own bar) */}
      <div className={`absolute top-0 left-0 right-0 px-10 pt-10 pb-6 flex items-start justify-between transition-opacity duration-300 video-controls z-40 bg-gradient-to-b from-black/80 to-transparent ${isCompactOverlay ? 'hidden' : ''} ${showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}>
        <div className="flex items-center space-x-4">
          <button 
            onClick={onClose}
            className="p-2.5 -ml-2 rounded-xl text-white hover:text-white hover:bg-white/10 active:scale-95 transition-all"
            title="Close Player"
          >
            <ArrowLeft size={28} className="text-white drop-shadow-md" />
          </button>
          <div>
            <h2 className="text-xl font-bold text-white drop-shadow-md">
              {currentVideo.type === 'series' && currentVideo.series_name ? currentVideo.series_name : currentVideo.title}
            </h2>
            <p className="text-sm font-medium text-gray-300 drop-shadow-sm mt-0.5">
              {currentVideo.type === 'series' 
                ? `S${currentVideo.season} E${currentVideo.episode} ${currentVideo.series_name ? currentVideo.title : ''}` 
                : (currentVideo.duration && currentVideo.duration < 3600 ? 'Video' : 'Movie')
              }
            </p>
          </div>
        </div>

        {/* Top Right Actions */}
        <div className="flex items-center gap-8">
          <div className="relative">
              <button 
                onClick={(e) => { 
                  e.stopPropagation()
                  setShowSpeedMenu(false)
                  setShowAdvancedMenu(false)
                  setShowMediaMenu(!showMediaMenu)
                }}
                className={`text-sm font-bold tracking-wide transition-all drop-shadow-md py-1.5 px-2 active:scale-95 ${showMediaMenu ? 'text-primary' : 'text-white/80 hover:text-white'}`}
              >
                Audio & Subtitles
              </button>
              <SubtitleAppearanceGuide />
              
              {/* The Unified Popup Menu */}
              {showMediaMenu && (
                <div 
                  className="absolute top-full right-0 mt-3 bg-[#111111]/90 backdrop-blur-2xl rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.6)] border border-white/10 player-menu-popup overflow-hidden z-50 animate-in fade-in slide-in-from-top-2 duration-300"
                  style={{ width: '400px' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex p-2">
                    {/* Audio Column */}
                    {availableAudio.length > 0 && (
                      <div className="flex-1 min-w-0">
                        <div className="px-4 py-3 border-b border-white/5 mb-1">
                          <h3 className="text-[10px] font-black text-white/40 tracking-[0.15em] uppercase">Audio Tracks</h3>
                        </div>
                        <div className="px-1.5 pb-2 max-h-[320px] overflow-y-auto custom-scrollbar">
                          {availableAudio.map((track) => (
                            <button
                              key={track.id}
                              onClick={(e) => { e.stopPropagation(); selectAudioTrack(track.id); }}
                              className={`w-full flex items-center space-x-3 px-3 py-2.5 rounded-xl text-left transition-all duration-200 group ${selectedAudioId === track.id ? 'bg-primary/15 text-primary' : 'text-white/60 hover:bg-white/5 hover:text-white'}`}
                            >
                              <div className={`flex-shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors ${selectedAudioId === track.id ? 'border-primary bg-primary' : 'border-white/20 group-hover:border-white/40'}`}>
                                {selectedAudioId === track.id && <Check size={12} strokeWidth={4} className="text-white" />}
                              </div>
                              <span className="text-[14px] font-semibold truncate tracking-tight">
                                {track.label}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    
                    {/* Subtitles Column */}
                    <div className={`flex-1 min-w-0 ${availableAudio.length > 0 ? 'border-l border-white/5' : ''}`}>
                      <div className="px-4 py-3 border-b border-white/5 mb-1 flex items-center justify-between gap-3">
                        <h3 className="text-[10px] font-black text-white/40 tracking-[0.15em] uppercase">Subtitles</h3>
                        {!showOnlineSearch && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              if (subtitleSyncDisabled) return
                              setShowSubtitleSyncPanel(prev => !prev)
                            }}
                            disabled={subtitleSyncDisabled}
                            className={`h-6 shrink-0 rounded-full border px-2.5 flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-wider transition-all ${
                              subtitleSyncDisabled
                                ? 'border-white/5 bg-white/[0.02] text-white/20 cursor-not-allowed'
                                : showSubtitleSyncPanel
                                  ? 'border-primary/40 bg-primary/15 text-primary'
                                  : 'border-white/10 bg-white/[0.03] text-white/50 hover:border-white/20 hover:text-white/80'
                            }`}
                            title={subtitleSyncDisabled ? 'Select a subtitle track first' : showSubtitleSyncPanel ? 'Hide subtitle sync controls' : 'Show subtitle sync controls'}
                          >
                            <span>Sync</span>
                            {showSubtitleSyncPanel ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                          </button>
                        )}
                      </div>

                      {/* Online Search Results View */}
                      {showOnlineSearch ? (
                        <div className="px-1.5 pb-2">
                          <button
                            onClick={(e) => { e.stopPropagation(); setShowOnlineSearch(false); setOnlineSubError(null); }}
                            className="w-full flex items-center space-x-2 px-3 py-2 rounded-xl text-white/50 hover:text-white hover:bg-white/5 transition-all text-left mb-1"
                          >
                            <ArrowLeft size={14} />
                            <span className="text-[12px] font-bold">Back to tracks</span>
                          </button>

                          {onlineSubLoading && (
                            <div className="flex items-center justify-center py-8">
                              <Loader2 size={20} className="text-primary animate-spin" />
                              <span className="ml-2 text-[13px] text-white/40 font-medium">Searching…</span>
                            </div>
                          )}

                          {onlineSubError && !onlineSubLoading && (
                            <div className="px-3 py-4 text-center">
                              <p className="text-[12px] text-white/40 font-medium">{onlineSubError}</p>
                            </div>
                          )}

                          <div className="max-h-[280px] overflow-y-auto custom-scrollbar space-y-0.5">
                            {onlineSubResults.map((sub) => (
                              <button
                                key={sub.fileId}
                                onClick={(e) => { e.stopPropagation(); if (downloadingSubId !== sub.fileId) downloadOnlineSub(sub); }}
                                disabled={downloadingSubId === sub.fileId}
                                className="w-full flex items-start space-x-3 px-3 py-2.5 rounded-xl text-left transition-all duration-200 group text-white/60 hover:bg-white/5 hover:text-white disabled:opacity-50"
                              >
                                <div className="flex-shrink-0 mt-0.5">
                                  {downloadingSubId === sub.fileId ? (
                                    <Loader2 size={16} className="text-primary animate-spin" />
                                  ) : (
                                    <Download size={16} className="text-white/30 group-hover:text-primary transition-colors" />
                                  )}
                                </div>
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center space-x-2">
                                    <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-white/10 uppercase tracking-wider">
                                      {sub.language}
                                    </span>
                                    {sub.hearingImpaired && (
                                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-yellow-500/20 text-yellow-300">CC</span>
                                    )}
                                  </div>
                                  <p className="text-[12px] font-medium mt-1 truncate leading-tight">
                                    {sub.releaseName}
                                  </p>
                                  <p className="text-[10px] text-white/30 mt-0.5">
                                    {sub.downloadCount.toLocaleString()} downloads
                                  </p>
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : (
                        /* Local Tracks View */
                        <div className="px-1.5 pb-2 space-y-2">
                          {showSubtitleSyncPanel && (
                            <div className={`mx-1.5 mb-2 overflow-hidden rounded-xl border transition-all ${
                              subtitleSyncDisabled
                                ? 'border-white/5 bg-white/[0.01] opacity-40 grayscale pointer-events-none'
                                : 'border-white/5 bg-white/[0.02]'
                            }`}>
                              <div className="px-3 py-2.5 flex flex-col gap-2.5">
                                <div className="flex items-center justify-between">
                                  <span className="text-[10px] font-bold uppercase tracking-wider text-white/40">Offset</span>
                                  <div className="flex items-center gap-2">
                                    <span className={`text-[12px] font-bold tabular-nums min-w-[3.5rem] text-center ${
                                      subtitleOffsetIsZero ? 'text-white/30' : 'text-white/80'
                                    }`}>{subtitleSyncValue}</span>
                                    {!subtitleOffsetIsZero && (
                                      <button
                                        onClick={(e) => { e.stopPropagation(); resetSubtitleOffset(); }}
                                        className="w-6 h-6 rounded-full bg-white/[0.06] text-white/60 hover:bg-white/[0.12] hover:text-white transition-all active:scale-90 flex items-center justify-center"
                                        title="Reset offset"
                                      ><RotateCcw size={10} /></button>
                                    )}
                                  </div>
                                </div>
                                <div className="flex rounded-full border border-white/5 bg-black/30 p-1 gap-1">
                                  <button
                                    onClick={(e) => { e.stopPropagation(); nudgeSubtitleOffset(-250); }}
                                    className="flex-1 rounded-full py-1.5 text-[10px] font-black uppercase tracking-wider text-white/40 hover:text-white/80 transition-all active:scale-95"
                                  >−0.25s</button>
                                  <button
                                    onClick={(e) => { e.stopPropagation(); nudgeSubtitleOffset(250); }}
                                    className="flex-1 rounded-full py-1.5 text-[10px] font-black uppercase tracking-wider text-white/40 hover:text-white/80 transition-all active:scale-95"
                                  >+0.25s</button>
                                </div>
                                <input
                                  value={subtitleSyncInput}
                                  onChange={(e) => setSubtitleSyncInput(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.stopPropagation()
                                      const val = parseInt(subtitleSyncInput, 10)
                                      if (!isNaN(val) && val >= -300000 && val <= 300000) {
                                        applySubtitleOffset(val, { showToast: true })
                                        setSubtitleSyncInput('')
                                      }
                                    }
                                  }}
                                  placeholder="Custom ms — e.g. 1500, Enter to apply"
                                  className="h-8 rounded-full border border-white/5 bg-black/30 px-3.5 text-[11px] font-mono text-white/70 placeholder:text-white/20 outline-none transition-all focus:border-white/20"
                                />
                              </div>
                            </div>
                          )}

                          <div className="max-h-[232px] overflow-y-auto custom-scrollbar">
                            <button
                              onClick={(e) => { e.stopPropagation(); selectSubtitleTrack(null); }}
                              className={`w-full flex items-center space-x-3 px-3 py-2.5 rounded-xl text-left transition-all duration-200 group ${activeSubKey === null ? 'bg-primary/15 text-primary' : 'text-white/60 hover:bg-white/5 hover:text-white'}`}
                            >
                              <div className={`flex-shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors ${activeSubKey === null ? 'border-primary bg-primary' : 'border-white/20 group-hover:border-white/40'}`}>
                                {activeSubKey === null && <Check size={12} strokeWidth={4} className="text-white" />}
                              </div>
                              <span className="text-[14px] font-semibold truncate tracking-tight">
                                Off
                              </span>
                            </button>
                            {availableSubtitles.map((track) => {
                                const isActive = activeSubKey !== null && activeSubKey === track.id
                                return (
                                <button
                                  key={track.idx}
                                  onClick={(e) => { e.stopPropagation(); selectSubtitleTrack(track.id); }}
                                  className={`w-full flex items-center space-x-3 px-3 py-2.5 rounded-xl text-left transition-all duration-200 group ${isActive ? 'bg-primary/15 text-primary' : 'text-white/60 hover:bg-white/5 hover:text-white'}`}
                                >
                                  <div className={`flex-shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors ${isActive ? 'border-primary bg-primary' : 'border-white/20 group-hover:border-white/40'}`}>
                                    {isActive && <Check size={12} strokeWidth={4} className="text-white" />}
                                  </div>
                                  <span className="text-[14px] font-semibold truncate tracking-tight flex-1">
                                    {track.label}
                                  </span>
                                  {isActive && !subtitleOffsetIsZero && (
                                    <span className="flex-shrink-0 text-[10px] font-black tabular-nums px-1.5 py-0.5 rounded-md bg-primary/20 text-primary border border-primary/30">
                                      {subtitleSyncValue}
                                    </span>
                                  )}
                                </button>
                                )
                              })}
                          </div>
                        </div>
                      )}

                      {/* Subtitle Appearance — live style/size/position without leaving the player */}
                      <div className="mx-1.5 mt-2 overflow-hidden rounded-xl border border-white/5 bg-white/[0.02]">
                        <button
                          onClick={(e) => { e.stopPropagation(); setShowSubtitleAppearancePanel(prev => !prev); }}
                          className="w-full flex items-center justify-between px-3 py-2 text-left"
                          title={showSubtitleAppearancePanel ? 'Hide subtitle appearance controls' : 'Show subtitle appearance controls'}
                        >
                          <span className="text-[10px] font-black uppercase tracking-[0.15em] text-white/40">Appearance</span>
                          <span className="flex items-center gap-1 text-white/35">
                            <span className="text-[9px] font-bold uppercase tracking-wider">
                              {subtitleStyle === 'default' ? 'Default' : subtitleStyle === 'clean' ? 'Clean' : 'OTT'}
                            </span>
                            {showSubtitleAppearancePanel ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                          </span>
                        </button>
                        {showSubtitleAppearancePanel && (
                          <div
                            className="border-t border-white/5 px-3 py-2.5 flex flex-col gap-2.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="flex rounded-full border border-white/5 bg-black/30 p-1 gap-1">
                              {([
                                { id: 'default' as SubtitleStyle, label: 'Default' },
                                { id: 'clean' as SubtitleStyle, label: 'Clean' },
                                { id: 'ott' as SubtitleStyle, label: 'OTT' }
                              ]).map((style) => (
                                <button
                                  key={style.id}
                                  onClick={(e) => { e.stopPropagation(); updateSubtitleStyle(style.id); }}
                                  className={`flex-1 rounded-full py-1.5 text-[10px] font-black uppercase tracking-wider transition-all ${
                                    subtitleStyle === style.id
                                      ? 'bg-white/10 text-white shadow-sm'
                                      : 'text-white/40 hover:text-white/80'
                                  }`}
                                >
                                  {style.label}
                                </button>
                              ))}
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-white/40">Size</span>
                              <div className="flex items-center gap-2">
                                <button
                                  onClick={(e) => { e.stopPropagation(); updateSubtitleFontSize(subtitleFontSize - 2); }}
                                  className="w-6 h-6 rounded-full bg-white/[0.06] text-white/60 hover:bg-white/[0.12] hover:text-white transition-all active:scale-90 flex items-center justify-center text-[14px] leading-none"
                                >−</button>
                                <span className="text-[12px] font-bold tabular-nums text-white/80 min-w-[2.75rem] text-center">{subtitleFontSize}px</span>
                                <button
                                  onClick={(e) => { e.stopPropagation(); updateSubtitleFontSize(subtitleFontSize + 2); }}
                                  className="w-6 h-6 rounded-full bg-white/[0.06] text-white/60 hover:bg-white/[0.12] hover:text-white transition-all active:scale-90 flex items-center justify-center text-[14px] leading-none"
                                >+</button>
                              </div>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-white/40">Position</span>
                              <div className="flex items-center gap-2">
                                <button
                                  onClick={(e) => { e.stopPropagation(); updateSubtitlePositionOffset(subtitlePositionOffset - 4); }}
                                  className="w-6 h-6 rounded-full bg-white/[0.06] text-white/60 hover:bg-white/[0.12] hover:text-white transition-all active:scale-90 flex items-center justify-center text-[14px] leading-none"
                                >−</button>
                                <span className="text-[12px] font-bold tabular-nums text-white/80 min-w-[2.75rem] text-center">
                                  {subtitlePositionOffset === 0 ? 'Default' : subtitlePositionOffset > 0 ? `+${subtitlePositionOffset}` : `${subtitlePositionOffset}`}
                                </span>
                                <button
                                  onClick={(e) => { e.stopPropagation(); updateSubtitlePositionOffset(subtitlePositionOffset + 4); }}
                                  className="w-6 h-6 rounded-full bg-white/[0.06] text-white/60 hover:bg-white/[0.12] hover:text-white transition-all active:scale-90 flex items-center justify-center text-[14px] leading-none"
                                >+</button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                  
                  {/* Footer — Search Online button */}
                  <button 
                    onClick={(e) => { e.stopPropagation(); if (!showOnlineSearch) searchOnlineSubs(); }}
                    className="w-full bg-white/[0.03] hover:bg-primary/10 transition-colors p-3 flex justify-center items-center group/footer border-t border-white/5"
                  >
                    <div className="flex items-center space-x-2 text-white/40 group-hover/footer:text-primary transition-colors">
                      <Globe size={13} />
                      <span className="text-[10px] font-bold uppercase tracking-widest">
                        {availableSubtitles.length === 0 ? 'Search Subtitles Online' : 'Find More Subtitles'}
                      </span>
                    </div>
                  </button>
                </div>
              )}
            </div>

          {currentVideo.type === 'series' && (hasNextEpisode || packBinge) && canControlPlayback && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                if (packBingeRef.current) { advancePack({ fresh: false }); return }
                playNextEpisode();
              }}
              className="text-sm font-bold tracking-wide transition-all drop-shadow-md py-1.5 px-2 active:scale-95 text-white/80 hover:text-white"
            >
              Next Episode
            </button>
          )}

        </div>
      </div>

      {!isCompactOverlay && subtitleOverlayNode}

      {showStats && <VideoStatsOverlay videoRef={videoRef} />}

      {!isCompactOverlay && (
      <PlayerControls
        showControls={showControls}
        hoverTime={hoverTime}
        hoverPosition={hoverPosition}
        seekPreviewImageSrc={seekPreviewImageSrc}
        seekPreviewLoading={seekPreviewLoading}
        duration={displayDuration}
        currentTime={displayCurrentTime}
        seekPreview={seekPreview}
        introDbSegments={displayIntroSegments}
        isPlaying={isPlaying}
        isHost={isHost}
        roomId={roomId}
        volume={volume}
        currentVideo={currentVideo}
        canControlPlayback={canControlPlayback}
        showEpisodesPanel={showEpisodesPanel}
        showMagnetsPanel={showMagnetsPanel}
        showInfoPanel={showInfoPanel}
        isTorrentStream={isTorrentStream}
        aspectMode={aspectMode}
        showAdvancedMenu={showAdvancedMenu}
        showSpeedMenu={showSpeedMenu}
        showSleepMenu={showSleepMenu}
        fpsBoostEnabled={fpsBoostEnabled}
        highSpeedMotionPaused={highSpeedMotionPaused}
        audioBoostEnabled={audioBoostEnabled}
        audioBoostProfile={audioBoostProfile}
        audioBoostIntensity={audioBoostIntensity}
        qualitySharpnessEnabled={qualitySharpnessEnabled}
        qualityVibranceEnabled={qualityVibranceEnabled}
        ambientModeEnabled={isAmbientEnabled}
        autoSkipIntroOutroEnabled={autoSkipIntroOutroEnabled}
        playbackRate={playbackRate}
        isPiPActive={isPiPActive}
        isPiPSupported={isPiPSupported}
        isMpvMode={isMpvMode}
        isAnyFullscreen={isAnyFullscreen}
        highSpeedPerformanceRate={HIGH_SPEED_PERFORMANCE_RATE}
        sleepTimerEnd={sleepTimerEnd}
        showStats={showStats}

        handleProgressMouseMove={handleProgressMouseMove}
        handleProgressMouseLeave={handleProgressMouseLeave}
        handleProgressWheel={handleProgressWheel}
        handleSeekChange={handleSeekChange}
        handleSeekMouseDown={handleSeekMouseDown}
        handleSeekMouseUp={handleSeekMouseUp}
        seek={seek}
        seekToTime={seekToGlobalTime}
        togglePlay={togglePlay}
        handleVolumeChange={handleVolumeChange}
        setShowEpisodesPanel={handleToggleEpisodesPanel}
        setShowMagnetsPanel={handleToggleMagnetsPanel}
        handleOpenFolder={handleOpenFolder}
        setShowWatchTogetherState={setShowWatchTogetherState}
        handleToggleInfoPanel={handleToggleInfoPanel}
        cycleAspectRatio={cycleAspectRatio}
        setShowAdvancedMenu={setShowAdvancedMenu}
        setShowSpeedMenu={setShowSpeedMenu}
        setShowSleepMenu={setShowSleepMenu}
        setShowMediaMenu={setShowMediaMenu}
        setFpsBoostEnabled={setFpsBoostEnabled}
        setAudioBoostEnabled={setAudioBoostEnabled}
        setAudioBoostProfile={setAudioBoostProfile}
        setAudioBoostIntensity={setAudioBoostIntensity}
        setQualitySharpnessEnabled={setQualitySharpnessEnabled}
        setQualityVibranceEnabled={setQualityVibranceEnabled}
        setAmbientModeEnabled={(enabled) => setPlayerAmbilightMode(enabled ? 'soft_halo' : 'blackout')}
        toggleAutoSkipIntroOutro={toggleAutoSkipIntroOutro}
        changeSpeed={changeSpeed}
        togglePictureInPicture={togglePictureInPicture}
        toggleFullscreen={toggleFullscreen}
        setSleepTimerEnd={setSleepTimerEnd}
        setShowStats={setShowStats}
      />
      )}
      {/* Hidden Custom Audio Extraction Pipeliner */}
      {!isMpvMode && <audio ref={audioRef} crossOrigin="anonymous" style={{ display: 'none' }} />}
      {remoteAudioStreams.map(({ peerId, stream }) => (
        <audio
          key={peerId}
          ref={(node) => {
            if (node && node.srcObject !== stream) {
              node.srcObject = stream
              node.play().catch(e => console.log('Remote voice play failed:', e))
            }
          }}
          autoPlay
          playsInline
          style={{ display: 'none' }}
        />
      ))}

      {/* ─── Episodes Slide-in Panel ─────────────────────────────────────── */}
      <PlayerSidePanel
        isOpen={showEpisodesPanel}
        onClose={() => setShowEpisodesPanel(false)}
        icon={<ListVideo size={16} className="text-primary" />}
        title={currentVideo.playlist ? `Queue (${(currentVideo.playlistIndex ?? 0) + 1}/${currentVideo.playlist.length})` : 'Episodes'}
        bodyClassName="space-y-2"
      >
            {currentVideo.playlist ? (
              currentVideo.playlist.map((item, idx) => {
                const isActive = (currentVideo.playlistIndex ?? 0) === idx || currentVideo.id === item.id
                const posterUrl = item.poster_path
                  ? (item.poster_path.startsWith('http')
                      ? item.poster_path
                      : `media://file/${encodeURIComponent(item.poster_path)}`)
                  : null
                return (
                  <button
                    key={`${item.id}-${idx}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (isActive) return
                      setShowEpisodesPanel(false)
                      const nextItem: Video = {
                        ...item,
                        playlist: currentVideo.playlist,
                        playlistIndex: idx
                      }
                      setCrossFade(true)
                      setTimeout(() => {
                        forceRestartRef.current = true
                        setForceRestart(true)
                        setCurrentVideo(nextItem)
                      }, 200)
                    }}
                    className={`w-full text-left p-2.5 rounded-xl flex items-center gap-3 transition-all duration-200 ${
                      isActive 
                        ? 'bg-primary/20 border border-primary/30 shadow-sm' 
                        : 'hover:bg-white/5 border border-transparent'
                    }`}
                  >
                    <div className="w-16 aspect-video rounded-lg overflow-hidden bg-white/5 flex-shrink-0 relative">
                      {posterUrl ? (
                        <img src={posterUrl} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-white/30 text-[9px]">Clip</div>
                      )}
                      {(item.duration ?? 0) > 0 && (
                        <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-black/80 text-[8px] font-mono font-bold text-white">
                          {Math.floor(item.duration! / 60)}:{Math.floor(item.duration! % 60).toString().padStart(2, '0')}
                        </span>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className={`text-[13px] font-bold truncate ${isActive ? 'text-primary' : 'text-white'}`}>
                        {item.title}
                      </p>
                      <p className={`text-[10px] mt-0.5 truncate ${isActive ? 'text-primary/70' : 'text-gray-400'}`}>
                        {item.folder_name ? `📁 ${item.folder_name}` : (item.file_size ? `${(item.file_size / (1024 * 1024)).toFixed(0)} MB` : 'Local Video')}
                      </p>
                    </div>
                    {isActive && (
                      <div className="flex-shrink-0 w-6 h-6 rounded-full bg-primary flex items-center justify-center">
                        <Play size={10} className="fill-white text-white ml-0.5" />
                      </div>
                    )}
                  </button>
                )
              })
            ) : (
              mergedEpisodeList.map((episode) => {
              const identity = getMediaUnitIdentity({ ...currentVideo, season: episode.season, episode: episode.episode })
              const isActive = getMediaUnitIdentity(currentVideo) === identity
              const statusLabel = episode.source === 'torrent'
                ? 'Streaming'
                : episode.source === 'local'
                  ? 'Downloaded'
                  : 'Find sources'
              return (
                <button
                  key={`${episode.season}-${episode.episode}-${episode.source}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (isActive) return
                    setShowEpisodesPanel(false)
                    void playEpisode(episode.season, episode.episode)
                  }}
                  className={`w-full text-left p-3 rounded-xl flex items-center gap-4 transition-all duration-200 ${
                    isActive 
                      ? 'bg-primary/20 border border-primary/30 shadow-sm' 
                      : 'hover:bg-white/5 border border-transparent'
                  }`}
                >
                  <div className="flex-1 min-w-0">
                    <p className={`text-[14px] font-bold truncate ${isActive ? 'text-primary' : 'text-white'}`}>
                      S{episode.season} E{episode.episode} - {episode.title}
                    </p>
                    <p className={`text-xs mt-1 truncate ${isActive ? 'text-primary/70' : 'text-gray-400'}`}>
                      {statusLabel}
                    </p>
                  </div>
                  {isActive && (
                    <div className="flex-shrink-0 w-6 h-6 rounded-full bg-primary flex items-center justify-center">
                      <Play size={12} className="fill-black text-black ml-0.5" />
                    </div>
                  )}
                </button>
              )
            })
          )}
      </PlayerSidePanel>

      {/* ─── Magnets Slide-in Panel ─────────────────────────────────────── */}
      <PlayerSidePanel
        isOpen={showMagnetsPanel}
        onClose={() => setShowMagnetsPanel(false)}
        icon={<Magnet size={16} className="text-primary" />}
        title="Magnets"
        titleBadge={magnetsStatus.done && magnetsStatus.found > 0 ? (
          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary">
            {magnetsStatus.found} found
          </span>
        ) : undefined}
        headerActions={(
          <button
            onClick={(e) => { e.stopPropagation(); void searchMagnets() }}
            disabled={magnetsSearching}
            className="w-8 h-8 rounded-md flex items-center justify-center hover:bg-white/10 text-white/40 hover:text-white transition-all disabled:opacity-40"
            title="Refresh sources"
          >
            {magnetsSearching ? <Loader2 size={15} className="animate-spin" /> : <RotateCcw size={15} />}
          </button>
        )}
        subHeader={currentVideo.type === 'series' ? (
          <div className="flex items-center gap-2 px-4 pt-3 flex-shrink-0">
            <select
              value={magnetsSeasonFilter}
              onChange={(e) => { setMagnetsSeasonFilter(e.target.value); setMagnetsEpisodeFilter('all') }}
              className="h-8 rounded-lg border border-white/10 bg-white/[0.055] px-2 text-[10px] font-black uppercase tracking-wider text-white outline-none transition-colors hover:border-white/20 focus:border-red-500"
            >
              <option value="all" className="bg-[#111826]">All seasons</option>
              <option value="packs" className="bg-[#111826]">Season packs</option>
              {magnetsSeasons.map(s => (
                <option key={s} value={s} className="bg-[#111826]">Season {s}</option>
              ))}
            </select>
            {magnetsSeasonFilter === 'packs' && magnetsPackSeasons.length > 0 && (
              <select
                value={magnetsPackSeasonFilter}
                onChange={(e) => setMagnetsPackSeasonFilter(e.target.value)}
                className="h-8 rounded-lg border border-white/10 bg-white/[0.055] px-2 text-[10px] font-black uppercase tracking-wider text-white outline-none transition-colors hover:border-white/20 focus:border-red-500"
              >
                <option value="all" className="bg-[#111826]">Any season</option>
                {magnetsPackSeasons.map(s => (
                  <option key={s} value={s} className="bg-[#111826]">Season {s}</option>
                ))}
              </select>
            )}
            {magnetsSeasonFilter !== 'all' && magnetsSeasonFilter !== 'packs' && magnetsEpisodes.length > 0 && (
              <select
                value={magnetsEpisodeFilter}
                onChange={(e) => setMagnetsEpisodeFilter(e.target.value)}
                className="h-8 rounded-lg border border-white/10 bg-white/[0.055] px-2 text-[10px] font-black uppercase tracking-wider text-white outline-none transition-colors hover:border-white/20 focus:border-red-500"
              >
                <option value="all" className="bg-[#111826]">All episodes</option>
                {magnetsEpisodes.map(ep => (
                  <option key={ep} value={ep} className="bg-[#111826]">Episode {ep}</option>
                ))}
              </select>
            )}
          </div>
        ) : undefined}
        bodyClassName="space-y-2.5"
      >
            {magnetsError && (
              <div className="rounded-xl border border-red-500/25 bg-red-500/10 px-3 py-2.5 text-xs font-semibold text-red-300">
                {magnetsError}
              </div>
            )}

            {magnetsSearching && filteredMagnets.length === 0 ? (
              <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-3 text-center">
                <div className="h-10 w-10 rounded-full border-4 border-primary/20 border-t-primary animate-spin" />
                <p className="text-[11px] font-black uppercase tracking-widest text-gray-400">
                  {magnetsStatus.total > 0
                    ? `Checking ${magnetsStatus.completed}/${magnetsStatus.total} providers...`
                    : 'Scanning sources...'}
                </p>
              </div>
            ) : filteredMagnets.length > 0 ? (
              <>
                <div className="flex items-center gap-2.5 rounded-xl border border-purple-500/25 bg-gradient-to-r from-purple-950/40 via-indigo-950/30 to-purple-900/20 px-3.5 py-2 text-[11px] font-medium leading-relaxed text-purple-200/90 shadow-md">
                  <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-lg bg-purple-500/20 text-purple-300 border border-purple-400/30">
                    <Zap size={12} className="fill-purple-300/40 text-purple-300" />
                  </div>
                  <div>
                    <span className="font-bold text-purple-100">Pro Tip:</span> Pick an <span className="font-bold text-purple-300 bg-purple-500/20 px-1.5 py-0.5 rounded border border-purple-400/30 text-[9px] uppercase">HEVC / x265</span> magnet for fast, high-quality streaming.
                  </div>
                </div>
                {magnetsSearching && (
                  <div className="rounded-lg border border-primary/15 bg-primary/10 px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-primary">
                    {filteredMagnets.length} sources found. Still checking {Math.max(0, magnetsStatus.total - magnetsStatus.completed)} providers...
                  </div>
                )}
                {filteredMagnets.map((src, idx) => {
                  const speedLabel = getTorrentSourceSpeedLabel(src)
                  const isHevc = isHevcSource(src)
                  const isCurrent = Boolean(currentMagnetHash && getMagnetInfoHash(src.magnet) === currentMagnetHash)
                  const isSwitching = switchingMagnet === src.magnet
                  return (
                    <div
                      key={`${src.magnet || src.title}-${idx}`}
                      className={`group rounded-xl border px-3.5 py-3 transition-colors ${
                        isCurrent
                          ? 'border-emerald-400/30 bg-emerald-400/[0.07]'
                          : 'border-white/10 bg-white/[0.035] hover:border-white/15 hover:bg-white/[0.065]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          {isCurrent && (
                            <div className="mb-2 inline-flex items-center gap-1.5 rounded-md border border-emerald-300/25 bg-emerald-300/10 px-2 py-1 text-[9px] font-black uppercase tracking-widest text-emerald-300">
                              <Play size={11} fill="currentColor" />
                              Playing now
                            </div>
                          )}
                          <p className="truncate text-xs font-semibold leading-relaxed text-white" title={src.title}>
                            {src.title}
                          </p>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary">
                              {src.quality || 'HD'}
                            </span>
                            {isHevc && (
                              <span
                                className="inline-flex items-center gap-1 rounded border border-purple-400/40 bg-gradient-to-r from-purple-500/25 to-indigo-500/25 px-1.5 py-0.5 text-[10px] font-black text-purple-200 shadow-sm shadow-purple-900/30"
                                title="HEVC / H.265: Recommended for smooth streaming"
                              >
                                <Zap size={10} className="text-purple-300 fill-purple-300/30" />
                                HEVC
                              </span>
                            )}
                            {src.isHindi && (
                              <span className="rounded border border-[#FF9933]/20 bg-[#FF9933]/10 px-1.5 py-0.5 text-[10px] font-bold text-[#FF9933]">
                                HINDI
                              </span>
                            )}
                            <span className="text-[10px] text-gray-400">{src.size}</span>
                            <span className={`text-[10px] font-bold ${
                              speedLabel === 'FAST' ? 'text-emerald-300' :
                              speedLabel === 'GOOD' ? 'text-green-400' :
                              speedLabel === 'OK' ? 'text-yellow-300' :
                              'text-red-300'
                            }`}>
                              {speedLabel}
                            </span>
                            <span className="flex items-center gap-1 text-[10px] text-green-400/75">
                              <Zap size={10} fill="currentColor" />
                              {src.seeds} seeds
                            </span>
                            <span className="flex items-center gap-1 text-[10px] text-white/35">
                              <Users size={10} />
                              {src.peers} peers
                            </span>
                          </div>
                        </div>

                        <button
                          onClick={(e) => { e.stopPropagation(); void switchMagnet(src) }}
                          disabled={isSwitching || isCurrent}
                          className={`shrink-0 rounded-lg p-2.5 transition-all ${
                            isCurrent
                              ? 'bg-emerald-500/10 text-emerald-300 cursor-default'
                              : isSwitching
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500 hover:text-white'
                          } disabled:opacity-60`}
                          title={isCurrent ? 'Currently streaming' : 'Stream this magnet'}
                        >
                          {isSwitching ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} fill="currentColor" />}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </>
            ) : (
              <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-3 text-center">
                <Magnet size={28} className="text-white/20" />
                <p className="text-[11px] font-black uppercase tracking-widest text-gray-400">
                  No sources yet
                </p>
                <button
                  onClick={(e) => { e.stopPropagation(); void searchMagnets() }}
                  disabled={magnetsSearching}
                  className="rounded-xl bg-primary px-4 py-2 text-[11px] font-black uppercase tracking-widest text-black hover:bg-red-400 transition-colors disabled:opacity-50"
                >
                  {magnetsSearching ? 'Searching…' : 'Search sources'}
                </button>
              </div>
            )}
      </PlayerSidePanel>

      {/* ─── Media Info Slide-in Panel ─────────────────────────────────────── */}
      <PlayerSidePanel
        isOpen={showInfoPanel}
        onClose={() => setShowInfoPanel(false)}
        icon={<Info size={16} className="text-primary" />}
        title="Media Info"
        bodyClassName="space-y-3"
        footer={(
          <div className="px-5 py-3 border-t border-white/5 flex-shrink-0">
            <p className="text-[11px] text-white/25 font-semibold uppercase tracking-widest text-center">Press I to toggle</p>
          </div>
        )}
      >
        {(() => {
          const tmdbId = tmdbInfo?.tmdb_id ?? currentVideo.tmdb_id ?? null
          const posterRaw = currentVideo.poster_path || tmdbInfo?.poster_path || null
          const posterSrc = posterRaw ? getArtworkUrl(posterRaw, 'w342') : null
          const voteAvgRaw = tmdbInfo?.vote_average ?? currentVideo.vote_average ?? null
          const voteAvg = typeof voteAvgRaw === 'number' && voteAvgRaw > 0 ? voteAvgRaw : null
          const releaseYear = tmdbInfo?.release_year ?? currentVideo.release_year ?? (currentVideo.release_date ? parseInt(currentVideo.release_date.slice(0, 4), 10) || null : null)
          const genresRaw = tmdbInfo?.genres ?? currentVideo.genres ?? ''
          const genreList = String(genresRaw)
            .split(',')
            .map((g) => g.trim())
            .filter(Boolean)
            .slice(0, 4)
          const tagline = tmdbInfo?.tagline ?? currentVideo.tagline ?? null
          const overview = tmdbInfo?.overview ?? currentVideo.overview ?? null
          const langCode = currentVideo.original_language ? currentVideo.original_language.toUpperCase() : null
          const runtimeSec = mediaInfo?.container?.duration || currentVideo.duration || (duration > 0 ? duration : null)
          const runtimeMins = runtimeSec && Number.isFinite(runtimeSec) && runtimeSec > 0 ? Math.round(runtimeSec / 60) : 0
          const runtimeLabel = runtimeMins > 0
            ? (runtimeMins >= 60 ? `${Math.floor(runtimeMins / 60)}h ${runtimeMins % 60}m` : `${runtimeMins}m`)
            : null
          const hasTmdbData = Boolean(tmdbId || overview || genreList.length > 0 || voteAvg || tagline || posterSrc)
          const displayTitle = (currentVideo.type === 'series' && currentVideo.series_name) ? currentVideo.series_name : currentVideo.title
          const episodeBadge = currentVideo.type === 'series' && currentVideo.season && currentVideo.episode
            ? `Season ${currentVideo.season} · Episode ${currentVideo.episode}`
            : null

          const mpvStats = isMpvMode ? mpvAdapterRef.current?.mpvStats : null
          const liveWidth = !isMpvMode ? videoRef.current?.videoWidth : mpvAdapterRef.current?.videoWidth
          const liveHeight = !isMpvMode ? videoRef.current?.videoHeight : mpvAdapterRef.current?.videoHeight
          const liveResolution = liveWidth && liveHeight ? `${liveWidth}×${liveHeight}` : null
          const streamFileSize = currentVideo.file_size && currentVideo.file_size > 0
            ? (currentVideo.file_size >= 1e9
                ? `${(currentVideo.file_size / 1e9).toFixed(2)} GB`
                : `${(currentVideo.file_size / 1e6).toFixed(1)} MB`)
            : null

          return (
            <>
              {/* Compact TMDB Metadata Card (no large backdrop) */}
              {tmdbInfoLoading && !hasTmdbData ? (
                <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3.5 flex items-center gap-3">
                  <div className="w-4 h-4 border-2 border-white/20 border-t-white/70 rounded-full animate-spin shrink-0" />
                  <span className="text-[11px] font-medium text-white/45">Loading TMDB details...</span>
                </div>
              ) : hasTmdbData ? (
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-3.5">
                  <div className="flex gap-3">
                    {posterSrc && (
                      <img
                        src={posterSrc}
                        alt=""
                        className="w-14 h-[84px] rounded-lg object-cover border border-white/10 bg-white/5 shrink-0"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <h4 className="text-[13px] font-bold text-white leading-snug line-clamp-2">
                          {displayTitle}
                        </h4>
                        <span className="shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider bg-white/[0.06] text-white/45 border border-white/[0.06]">
                          TMDB
                        </span>
                      </div>
                      {episodeBadge && (
                        <p className="mt-0.5 text-[11px] font-medium text-white/55">
                          {episodeBadge}
                        </p>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-white/55">
                        {voteAvg !== null && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-amber-400/10 border border-amber-400/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                            <Star size={10} fill="currentColor" />
                            {voteAvg.toFixed(1)}
                          </span>
                        )}
                        {releaseYear && <span>{releaseYear}</span>}
                        {runtimeLabel && <span>· {runtimeLabel}</span>}
                        {langCode && <span>· {langCode}</span>}
                      </div>
                    </div>
                  </div>

                  {genreList.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {genreList.map((g) => (
                        <span
                          key={g}
                          className="rounded-md bg-white/[0.05] border border-white/[0.07] px-2 py-0.5 text-[10px] font-medium text-white/70"
                        >
                          {g}
                        </span>
                      ))}
                    </div>
                  )}

                  {tagline && (
                    <p className="mt-2 text-[11px] italic text-white/45 leading-snug">
                      {tagline}
                    </p>
                  )}

                  {overview && (
                    <div className="mt-2">
                      <p className={`text-[12px] leading-relaxed text-white/65 ${showFullOverview ? '' : 'line-clamp-3'}`}>
                        {overview}
                      </p>
                      {overview.length > 140 && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setShowFullOverview((p) => !p) }}
                          className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-white/45 hover:text-white/80 transition-colors"
                        >
                          {showFullOverview ? 'Show less' : 'Read more'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : null}

              {/* File & Technical Specifications */}
              {infoLoading ? (
                <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] flex flex-col items-center justify-center py-10 gap-2.5">
                  <div className="w-6 h-6 border-2 border-white/20 border-t-primary rounded-full animate-spin" />
                  <p className="text-white/40 text-[11px] font-semibold uppercase tracking-widest">Analyzing file...</p>
                </div>
              ) : mediaInfo?.error ? (
                <div className="rounded-xl border border-red-500/20 bg-red-500/10 px-3.5 py-3 text-center">
                  <p className="text-red-300 text-xs font-medium">{mediaInfo.error}</p>
                </div>
              ) : mediaInfo ? (
                <>
                  <PanelSection icon={<HardDrive size={13} className="text-white/50" />} title="File">
                    <PanelRow label="Name" value={mediaInfo.file?.name} wrapAll />
                    <PanelRow label="Size" value={mediaInfo.file?.size} />
                    <PanelRow label="Format" value={mediaInfo.container?.format} />
                    <PanelRow label="Bitrate" value={mediaInfo.container?.bitrate} />
                  </PanelSection>

                  {mediaInfo.video && (
                    <PanelSection icon={<Film size={13} className="text-white/50" />} title="Video">
                      <PanelRow label="Codec" value={mediaInfo.video.codec} />
                      {mediaInfo.video.profile && <PanelRow label="Profile" value={mediaInfo.video.profile} />}
                      <PanelRow label="Resolution" value={mediaInfo.video.resolution} />
                      <PanelRow label="Frame Rate" value={mediaInfo.video.frameRate} />
                      {mediaInfo.video.bitDepth && <PanelRow label="Bit Depth" value={mediaInfo.video.bitDepth} />}
                      {mediaInfo.video.bitrate && <PanelRow label="Bitrate" value={mediaInfo.video.bitrate} />}
                    </PanelSection>
                  )}

                  {mediaInfo.audio?.length > 0 && (
                    <PanelSection icon={<Music size={13} className="text-white/50" />} title={`Audio (${mediaInfo.audio.length})`}>
                      {(showAllAudioInfo ? mediaInfo.audio : mediaInfo.audio.slice(0, 2)).map((track: any, i: number) => (
                        <div key={i} className="py-1.5 first:pt-0 last:pb-0">
                          {mediaInfo.audio.length > 1 && (
                            <p className="text-[10px] font-bold text-white/35 uppercase tracking-wider mb-1">
                              Track {track.index}{track.language ? ` · ${track.language.toUpperCase()}` : ''}
                            </p>
                          )}
                          <div className="divide-y divide-white/[0.04]">
                            <PanelRow label="Codec" value={track.codec} />
                            <PanelRow label="Channels" value={track.channels} />
                            <PanelRow label="Sample Rate" value={track.sampleRate} />
                            {track.bitrate && <PanelRow label="Bitrate" value={track.bitrate} />}
                          </div>
                        </div>
                      ))}
                      {mediaInfo.audio.length > 2 && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setShowAllAudioInfo(p => !p) }}
                          className="pt-2 flex items-center gap-1 text-[10px] text-white/40 hover:text-white/75 font-semibold uppercase tracking-wider transition-colors"
                        >
                          {showAllAudioInfo ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                          {showAllAudioInfo ? 'Less' : `+${mediaInfo.audio.length - 2} more`}
                        </button>
                      )}
                    </PanelSection>
                  )}

                  {mediaInfo.subtitles?.length > 0 && (
                    <PanelSection icon={<Subtitles size={13} className="text-white/50" />} title={`Subtitles (${mediaInfo.subtitles.length})`}>
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {mediaInfo.subtitles.map((s: any, i: number) => (
                          <span key={i} className="px-2 py-0.5 bg-white/[0.05] border border-white/[0.08] rounded-md text-[10px] font-semibold text-white/70 uppercase tracking-wider">
                            {s.language || s.codec || `#${s.index}`}
                          </span>
                        ))}
                      </div>
                    </PanelSection>
                  )}
                </>
              ) : isTorrentStream ? (
                <>
                  <PanelSection icon={<HardDrive size={13} className="text-white/50" />} title="Stream">
                    <PanelRow label="Source" value="Online Torrent Stream" />
                    {streamFileSize && <PanelRow label="Size" value={streamFileSize} />}
                    {runtimeLabel && <PanelRow label="Duration" value={runtimeLabel} />}
                  </PanelSection>
                  {(liveResolution || mpvStats?.videoCodec || mpvStats?.audioCodec) && (
                    <PanelSection icon={<Film size={13} className="text-white/50" />} title="Playback">
                      {liveResolution && <PanelRow label="Resolution" value={liveResolution} />}
                      {mpvStats?.videoCodec && <PanelRow label="Video Codec" value={mpvStats.videoCodec.toUpperCase()} />}
                      {mpvStats?.audioCodec && <PanelRow label="Audio Codec" value={mpvStats.audioCodec.toUpperCase()} />}
                      {mpvStats?.fps && mpvStats.fps > 0 && <PanelRow label="Frame Rate" value={`${mpvStats.fps.toFixed(2).replace(/\.00$/, '')} fps`} />}
                    </PanelSection>
                  )}
                </>
              ) : null}
            </>
          )
        })()}
      </PlayerSidePanel>

      <WatchTogetherModal
        isHost={isHost}
        roomId={roomId}
        participants={participants}
        isConnecting={isConnecting}
        error={error}
        startHosting={startHosting}
        joinRoom={joinRoom}
        leaveRoom={leaveRoom}
        isOpen={showWatchTogetherState}
        onClose={() => setShowWatchTogetherState(false)}
        debugLogs={debugLogs}
      />
    </div>
  )
}

// ─── Side Panel Helper Components ────────────────────────────────────────────
interface PlayerSidePanelProps {
  isOpen: boolean
  onClose: () => void
  icon: React.ReactNode
  title: React.ReactNode
  titleBadge?: React.ReactNode
  headerActions?: React.ReactNode
  subHeader?: React.ReactNode
  footer?: React.ReactNode
  bodyClassName?: string
  children: React.ReactNode
}

/** Shared slide-in drawer ensuring identical size and form factor across player side panels. */
const PlayerSidePanel: React.FC<PlayerSidePanelProps> = ({
  isOpen,
  onClose,
  icon,
  title,
  titleBadge,
  headerActions,
  subHeader,
  footer,
  bodyClassName = '',
  children
}) => (
  <div
    className={`absolute top-0 right-0 h-full w-[400px] max-w-[90vw] z-[52] transition-transform duration-300 ease-out ${
      isOpen ? 'translate-x-0' : 'translate-x-full pointer-events-none'
    }`}
    onClick={(e) => e.stopPropagation()}
  >
    <div className="h-full bg-black/85 backdrop-blur-2xl border-l border-white/10 flex flex-col shadow-[-10px_0_30px_rgba(0,0,0,0.5)]">
      <div className="flex items-center justify-between px-5 py-4 border-b border-white/5 flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {icon}
          <h3 className="text-[14px] font-black text-white uppercase tracking-[0.18em] truncate">
            {title}
          </h3>
          {titleBadge}
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {headerActions}
          <button
            onClick={(e) => { e.stopPropagation(); onClose() }}
            className="w-8 h-8 rounded-md flex items-center justify-center hover:bg-white/10 text-white/40 hover:text-white transition-all"
          >
            <X size={16} />
          </button>
        </div>
      </div>
      {subHeader}
      <div className={`flex-1 overflow-y-auto px-4 py-4 custom-scrollbar ${bodyClassName}`}>
        {children}
      </div>
      {footer}
    </div>
  </div>
)

const PanelSection: React.FC<{ icon: React.ReactNode; title: string; children: React.ReactNode }> = ({ icon, title, children }) => (
  <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3.5 py-3">
    <div className="flex items-center gap-2 mb-2">
      {icon}
      <h4 className="text-[11px] font-bold text-white/45 uppercase tracking-[0.16em]">{title}</h4>
    </div>
    <div className="divide-y divide-white/[0.05]">{children}</div>
  </div>
)

const PanelRow: React.FC<{ label: string; value: string | null | undefined; wrapAll?: boolean }> = ({ label, value, wrapAll = false }) => {
  if (!value) return null
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 first:pt-0 last:pb-0">
      <span className="text-[11px] font-medium text-white/40 shrink-0">{label}</span>
      <span className={`text-[12px] font-medium text-white/85 text-right ${wrapAll ? 'break-all' : 'break-words'}`}>
        {value}
      </span>
    </div>
  )
}
// ─────────────────────────────────────────────────────────────────────────────

export default React.memo(VideoPlayer)
