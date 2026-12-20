import type { PopupMediaContext } from '../main/downloadMetadata'

export const NEW_TAB_URL = 'mycinema://newtab'
export const MAX_BROWSER_TABS = 24
export const MAX_LIVE_BROWSER_VIEWS = 5
export const TAB_HIBERNATE_IDLE_MS = 12 * 60 * 1000 // 12 minutes

export type BrowserHomeLayout = 'linear' | 'editorial' | 'frosted'
export const DEFAULT_BROWSER_HOME_LAYOUT: BrowserHomeLayout = 'linear'

export type DetectedMediaKind = 'hls' | 'dash' | 'video' | 'magnet'

export interface DetectedMediaItem {
  id: string
  url: string
  kind: DetectedMediaKind
  label: string
  qualityHint?: string | null
  mimeType?: string | null
  referrer?: string | null
  source: 'network' | 'dom'
  detectedAt: number
}

export interface BrowserContextMatch {
  query: string
  title: string
  year?: number | null
  mediaType?: 'movie' | 'series'
  tmdbId?: number | null
  imdbId?: string | null
  posterPath?: string | null
  backdropPath?: string | null
  overview?: string | null
  voteAverage?: number | null
  inLibrary: boolean
  localVideo?: any | null
  inWatchlist?: boolean
  watchlistPriority?: string | null
  sourceUrl: string
  resolvedAt: number
}

export type AdblockModuleKey =
  | 'easylistCore'
  | 'youtubeAdblock'
  | 'popupGuard'
  | 'strictCosmetic'

export interface BrowserAdblockConfig {
  easylistCore: boolean
  youtubeAdblock: boolean
  popupGuard: boolean
  strictCosmetic: boolean
}

export type AdblockBlockedBreakdown = Record<AdblockModuleKey, number>

export const DEFAULT_ADBLOCK_CONFIG: BrowserAdblockConfig = {
  easylistCore: true,
  youtubeAdblock: true,
  popupGuard: true,
  strictCosmetic: true
}

export const ADBLOCK_MODULES_META: Array<{
  key: AdblockModuleKey
  name: string
  badge: string
  description: string
}> = [
  {
    key: 'easylistCore',
    name: 'uBlock / EasyList Core',
    badge: 'Trackers & Ads',
    description: 'Ghostery EasyList + EasyPrivacy filter engine for banner ads, trackers & analytics.'
  },
  {
    key: 'youtubeAdblock',
    name: 'YouTube AdBlocker',
    badge: 'Video & Feed',
    description: 'Strips playerAds/mid-rolls, skips video ads, hides feed banners & anti-adblock popups.'
  },
  {
    key: 'popupGuard',
    name: 'Pop-Up & Redirect Guard',
    badge: 'Popunders',
    description: 'Blocks ad popunders, malicious window.open tabs, back-button hijacks & ad redirects.'
  },
  {
    key: 'strictCosmetic',
    name: 'Strict Anti-Malvertising',
    badge: 'Script Firewall',
    description: 'Blocks rotating 3rd-party scripts on download portals & hides leftover ad containers.'
  }
]

export interface BrowserSubTabState {
  id: string
  url: string
  title: string
  favicon: string | null
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  isPinned: boolean
  isMuted?: boolean
  isAudioPlaying: boolean
  hibernated: boolean
  lastActiveAt: number
  blockedCount: number
  blockedBreakdown: AdblockBlockedBreakdown
  shieldPaused: boolean
  zoomFactor: number
  detectedMedia: DetectedMediaItem[]
  contextMatch: BrowserContextMatch | null
  error: { code: number; description: string; url: string } | null
  mediaContext?: PopupMediaContext
}

export interface BrowserHistoryEntry {
  url: string
  title: string
  favicon?: string | null
  visitedAt: number
}

export interface BrowserShortcut {
  id: string
  title: string
  url: string
  favicon?: string | null
  accent?: string
  isBuiltin?: boolean
}

export interface BrowserWorkspaceState {
  tabs: BrowserSubTabState[]
  activeTabId: string
  canReopenClosed: boolean
  history: BrowserHistoryEntry[]
  shortcuts: BrowserShortcut[]
  liveViewCount: number
  totalBlockedCount: number
  adblockConfig: BrowserAdblockConfig
  homeLayout: BrowserHomeLayout
}

export interface BrowserFindResult {
  activeMatchOrdinal: number
  matches: number
  finalUpdate: boolean
}

export type BrowserViewportBounds = {
  x: number
  y: number
  width: number
  height: number
}
