import {
  BrowserSubTabState,
  DetectedMediaItem,
  DetectedMediaKind,
  MAX_LIVE_BROWSER_VIEWS,
  NEW_TAB_URL,
  TAB_HIBERNATE_IDLE_MS
} from '../shared/browserTypes'
import { stripPopupWindowSiteSuffix } from './downloadMetadata'
import { parseTorrentTitle } from '../shared/downloadTitleParser'

const BLOCKED_OMNIBOX_SCHEMES = /^(javascript|data|vbscript|file|blob|filesystem):/i

const KNOWN_DRM_OTT_HOSTS = [
  'netflix.com',
  'primevideo.com',
  'amazon.com',
  'hotstar.com',
  'jiocinema.com',
  'tv.apple.com',
  'play.max.com',
  'max.com',
  'hulu.com',
  'disneyplus.com',
  'sonyliv.com',
  'zee5.com',
  'crunchyroll.com',
  'mubi.com'
]

export function isDrmOttUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || !/^https?:/i.test(rawUrl)) return false
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '')
    return KNOWN_DRM_OTT_HOSTS.some(d => host === d || host.endsWith(`.${d}`))
  } catch {
    return false
  }
}

const YOUTUBE_AD_HOST_RE =
  /^(?:googleads\.g|static|pubads\.g|ad)\.doubleclick\.net$|^(?:pagead2|tpc)\.googlesyndication\.com$|^www\.googleadservices\.com$/i

/**
 * Identifies YouTube ad/telemetry/midroll endpoints and ad-tagged googlevideo chunks
 * without breaking regular video playback or embeds.
 */
export function isYoutubeAdUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || !/^https?:/i.test(rawUrl)) return false
  try {
    const u = new URL(rawUrl)
    const host = u.hostname.toLowerCase()
    const pathAndSearch = `${u.pathname}${u.search}`.toLowerCase()

    if (YOUTUBE_AD_HOST_RE.test(host)) return true

    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com' || host.endsWith('.youtube-nocookie.com')) {
      if (
        u.pathname.startsWith('/api/stats/ads') ||
        u.pathname.startsWith('/pagead/') ||
        u.pathname.startsWith('/ptracking') ||
        u.pathname.startsWith('/get_midroll_info') ||
        u.pathname.startsWith('/pcs/activeview') ||
        u.pathname.includes('/youtubei/v1/player/ad_break')
      ) {
        return true
      }
    }

    if (host.endsWith('.googlevideo.com') && u.pathname.includes('/videoplayback')) {
      if (
        /[?&](?:oad|adformat|ad_type)=/i.test(pathAndSearch) ||
        /[?&]ctier=l(?:&|$)/i.test(pathAndSearch)
      ) {
        return true
      }
    }

    return false
  } catch {
    return false
  }
}

/**
 * Resolves user input in the omnibox into a safe navigable URL or Google search.
 * Returns null for empty or unsafe schemes (javascript:, data:, file:, etc.).
 */
export function normalizeOmniboxInput(rawInput: string): string | null {
  const trimmed = (rawInput || '').trim()
  if (!trimmed) return null
  if (trimmed.toLowerCase() === NEW_TAB_URL) return NEW_TAB_URL
  if (BLOCKED_OMNIBOX_SCHEMES.test(trimmed)) return null

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString()
      }
      return null
    } catch {
      return null
    }
  }

  // Hostname/domain-like pattern (no spaces, contains a dot or localhost)
  const looksLikeHost =
    !/\s/.test(trimmed) &&
    (/^localhost(?::\d+)?(?:\/.*)?$/i.test(trimmed) ||
      /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/.*)?$/.test(trimmed) ||
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:[/?#].*)?$/i.test(trimmed))

  if (looksLikeHost) {
    const scheme = /^(localhost|127\.|192\.168\.|10\.)/i.test(trimmed) ? 'http://' : 'https://'
    try {
      return new URL(`${scheme}${trimmed}`).toString()
    } catch {
      return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`
    }
  }

  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`
}

const IGNORED_MEDIA_URL_RE =
  /(doubleclick\.net|googlesyndication\.com|google-analytics\.com|googletagmanager\.com|facebook\.net|taboola\.com|outbrain\.com|adsterra|propeller|popads|googlevideo\.com|\/favicon\.|\/sprite|\/thumb|\/preview-?gif|\/hover[-_]|pixel\.(gif|png|mp4)|[?&]range=)/i

export function extractMediaQualityHint(rawUrl: string): string | null {
  const text = rawUrl.toLowerCase()
  if (/(?:^|[^\d])(2160p|4k|uhd)(?:[^\d]|$)/i.test(text)) return '4K'
  if (/(?:^|[^\d])1440p(?:[^\d]|$)/i.test(text)) return '1440p'
  if (/(?:^|[^\d])1080p(?:[^\d]|$)/i.test(text)) return '1080p'
  if (/(?:^|[^\d])720p(?:[^\d]|$)/i.test(text)) return '720p'
  if (/(?:^|[^\d])480p(?:[^\d]|$)/i.test(text)) return '480p'
  if (/(?:^|[^\d])360p(?:[^\d]|$)/i.test(text)) return '360p'
  return null
}

/**
 * Classifies a network/DOM media URL into a playable/downloadable stream entry.
 * Filters out ad networks, YouTube/googlevideo segmented chunks, and byte-range fragments.
 */
export function classifyDetectedMediaUrl(
  rawUrl: string,
  opts?: { mimeType?: string | null; referrer?: string | null; source?: 'network' | 'dom' }
): DetectedMediaItem | null {
  const trimmed = (rawUrl || '').trim()
  if (!trimmed) return null

  if (/^magnet:\?/i.test(trimmed)) {
    let label = 'Magnet Link'
    try {
      const u = new URL(trimmed)
      const dn = u.searchParams.get('dn')
      if (dn) label = dn.trim()
    } catch {}
    return {
      id: `magnet:${trimmed.slice(0, 120)}`,
      url: trimmed,
      kind: 'magnet',
      label,
      qualityHint: extractMediaQualityHint(label),
      mimeType: 'application/x-bittorrent',
      referrer: opts?.referrer || null,
      source: opts?.source || 'dom',
      detectedAt: Date.now()
    }
  }

  if (!/^https?:\/\//i.test(trimmed)) return null
  if (IGNORED_MEDIA_URL_RE.test(trimmed)) return null

  let pathname = ''
  let host = ''
  let originAndPath = ''
  try {
    const parsed = new URL(trimmed)
    pathname = parsed.pathname.toLowerCase()
    host = parsed.hostname.toLowerCase()
    originAndPath = `${parsed.origin}${parsed.pathname}`.toLowerCase()
  } catch {
    return null
  }

  if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') {
    return null
  }

  const mime = (opts?.mimeType || '').toLowerCase()
  let kind: DetectedMediaKind | null = null
  let label = ''

  if (/\.m3u8(\?|$)/i.test(pathname) || mime.includes('mpegurl')) {
    kind = 'hls'
    label = `HLS Stream · ${host}`
  } else if (/\.mpd(\?|$)/i.test(pathname) || mime.includes('dash+xml')) {
    kind = 'dash'
    label = `DASH Stream · ${host}`
  } else if (
    /\.(mp4|mkv|webm|mov|m4v|avi)(\?|$)/i.test(pathname) ||
    (mime.startsWith('video/') && !mime.includes('mp2t'))
  ) {
    kind = 'video'
    const fileSegment = pathname.split('/').pop() || ''
    const cleanSeg = decodeURIComponent(fileSegment).replace(/\?.*$/, '').trim()
    label = cleanSeg && cleanSeg.length > 3 ? cleanSeg : `Video · ${host}`
  }

  if (!kind) return null

  return {
    id: `${kind}:${originAndPath}`,
    url: trimmed,
    kind,
    label,
    qualityHint: extractMediaQualityHint(trimmed),
    mimeType: opts?.mimeType || null,
    referrer: opts?.referrer || null,
    source: opts?.source || 'network',
    detectedAt: Date.now()
  }
}

export function mergeDetectedMedia(
  existing: DetectedMediaItem[],
  incoming: DetectedMediaItem,
  maxItems = 15
): DetectedMediaItem[] {
  const filtered = existing.filter(item => item.id !== incoming.id && item.url.split('#')[0] !== incoming.url.split('#')[0])
  const next = [incoming, ...filtered]
  return next.slice(0, maxItems)
}

export interface ExtractedPageMediaCandidate {
  title: string | null
  year: number | null
  imdbId: string | null
  tmdbId: number | null
  mediaType: 'movie' | 'series' | null
}

const GENERIC_NON_MEDIA_HOSTS = [
  'google.com',
  'bing.com',
  'duckduckgo.com',
  'github.com',
  'opensubtitles.org',
  'opensubtitles.com',
  'wikipedia.org',
  'youtube.com',
  'youtu.be',
  'pixeldrain.com',
  'buzzheavier.com',
  'gofile.io',
  'mega.nz',
  'mediafire.com',
  '1fichier.com',
  'drive.google.com',
  'cloudflare.com',
  'bit.ly',
  'tinyurl.com',
  't.me',
  'telegram.org',
  'discord.com'
]

const FILEHOST_SUBSTRING_RE =
  /(?:hubcloud|hubdrive|katdrive|gdflix|filepress|gdtot|hblinks|hubcdn|fastdl|vcloud|streamtape|dood|mixdrop|filemoon|vidhide|earn4link)/i

const PORTAL_BRAND_AND_LISTING_RE =
  /\b(hdhub4u|hdhub|katmoviehd|katmovie|katworld|movies4u|vegamovies|bolly4u|dotmovies|moviesflix|official|homepage|index|direct link|generating link|please wait|human verification|download ready|file manager|cloud drive|access denied|attention required|just a moment)\b/i

const WEAK_SINGLE_WORD_TITLE_RE =
  /^(home|search|find|index|just a moment|cloudflare|404|error|official|download|downloads|watch|stream|movie|movies|series|videos|video|episode|episodes|season|trailer|trailers|review|reviews|cloud|drive|mirror|mirrors|link|links|login|sign in|redirect|redirecting|continue|verify|wait|loading|file|files|page|next|play|hub|hd)$/i

const NON_CONTENT_LISTING_PATH_RE =
  /^\/(?:$|page\/\d+|category\/|genre\/|tag\/|year\/|language\/|search\.html$|search\/?$|films\/?$|lists\/?$|members\/?$|explore\/?$|find\/?$|chart\/?|movie\/?$|tv\/?$)/i

/**
 * Extracts likely movie/series identifiers or title+year from a browsed URL and page title.
 */
export function extractTitleCandidatesFromPage(
  rawUrl?: string | null,
  pageTitle?: string | null
): ExtractedPageMediaCandidate {
  const result: ExtractedPageMediaCandidate = {
    title: null,
    year: null,
    imdbId: null,
    tmdbId: null,
    mediaType: null
  }
  if (!rawUrl || rawUrl === NEW_TAB_URL || !/^https?:/i.test(rawUrl)) return result

  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    const path = parsed.pathname

    // Direct IMDb ID
    const imdbMatch = path.match(/\/title\/(tt\d{6,10})/i)
    if (host.includes('imdb.com') && imdbMatch) {
      result.imdbId = imdbMatch[1].toLowerCase()
    }

    // Direct TMDB URL
    const tmdbMatch = path.match(/^\/(movie|tv)\/(\d+)/i)
    if (host.includes('themoviedb.org') && tmdbMatch) {
      result.mediaType = tmdbMatch[1].toLowerCase() === 'tv' ? 'series' : 'movie'
      result.tmdbId = Number(tmdbMatch[2])
    }

    // Skip generic search/utility/filehost engines
    if (
      GENERIC_NON_MEDIA_HOSTS.some(h => host === h || host.endsWith(`.${h}`)) ||
      FILEHOST_SUBSTRING_RE.test(host)
    ) {
      return result
    }

    // On IMDb / TMDB, only match actual title detail pages (/title/tt... or /movie|tv/123)
    if (host.includes('imdb.com') && !result.imdbId) {
      return result
    }
    if (host.includes('themoviedb.org') && !result.tmdbId) {
      return result
    }

    // Skip homepages & listing pages unless a search query param is present
    const hasSearchParam = Boolean(parsed.searchParams.get('q') || parsed.searchParams.get('s'))
    if (!result.imdbId && !result.tmdbId && NON_CONTENT_LISTING_PATH_RE.test(path) && !hasSearchParam) {
      return result
    }

    const strippedTitle = (stripPopupWindowSiteSuffix(pageTitle || '') || '')
      .replace(/\s+[-—–|]\s+(?:imdb|tmdb|the movie database.*|letterboxd|moctale|justwatch|hdhub4u.*|katmoviehd.*|movies4u.*|vegamovies.*)$/i, '')
      .trim()
    const cleanedTitle = strippedTitle
      .replace(/\s*[-–|]\s*(watch online|download|full movie|free hd|reviews|ratings).*$/i, '')
      .replace(/\s*\(\d{4}\)\s*$/i, (m) => {
        const y = Number(m.replace(/[^\d]/g, ''))
        if (y >= 1900 && y <= 2100) result.year = y
        return ''
      })
      .trim()

    if (
      cleanedTitle &&
      cleanedTitle.length >= 2 &&
      !PORTAL_BRAND_AND_LISTING_RE.test(cleanedTitle)
    ) {
      const parsedTitle = parseTorrentTitle(cleanedTitle)
      const candidate = (parsedTitle.cleanTitle || cleanedTitle).trim()
      if (!result.year && parsedTitle.year) {
        const parsedYear = Number(parsedTitle.year)
        if (Number.isFinite(parsedYear)) result.year = parsedYear
      }
      const words = candidate.split(/\s+/).filter(Boolean)
      const isTooWeakWithoutMeta =
        words.length === 1 && candidate.length <= 4 && !result.year && !result.tmdbId && !result.imdbId
      if (
        candidate &&
        candidate.length >= 2 &&
        !isTooWeakWithoutMeta &&
        !WEAK_SINGLE_WORD_TITLE_RE.test(candidate) &&
        !PORTAL_BRAND_AND_LISTING_RE.test(candidate)
      ) {
        result.title = candidate
        if (!result.mediaType && (parsedTitle.season != null || parsedTitle.episode != null || /\bseason\s*\d+\b/i.test(cleanedTitle))) {
          result.mediaType = 'series'
        }
      }
    }

    // Fallback: Letterboxd / Moctale / JustWatch URL slug when title wasn't helpful
    if (!result.title && (host.includes('letterboxd.com') || host.includes('moctale.in') || host.includes('justwatch.com'))) {
      const slugMatch = path.match(/\/(?:film|content|movie|tv-show)\/([a-z0-9-]+?)(?:-\d{4})?\/?$/i)
      if (slugMatch?.[1]) {
        result.title = slugMatch[1].replace(/-/g, ' ').trim()
      }
    }
  } catch {
    return result
  }

  return result
}

/**
 * Picks which sub-tab IDs should be hibernated to keep live BrowserView memory bounded.
 */
export function pickTabsToHibernate(
  tabs: BrowserSubTabState[],
  activeTabId: string,
  now = Date.now(),
  maxLiveViews = MAX_LIVE_BROWSER_VIEWS,
  idleMs = TAB_HIBERNATE_IDLE_MS
): string[] {
  const candidates = tabs.filter(
    t =>
      t.id !== activeTabId &&
      !t.hibernated &&
      t.url !== NEW_TAB_URL &&
      !t.isPinned &&
      !t.isAudioPlaying
  )

  const toHibernate = new Set<string>()

  // 1. Idle timeout hibernation
  for (const tab of candidates) {
    if (now - tab.lastActiveAt >= idleMs) {
      toHibernate.add(tab.id)
    }
  }

  // 2. Cap total live views (including active + pinned + audio tabs)
  const liveTabs = tabs.filter(t => !t.hibernated && t.url !== NEW_TAB_URL)
  let remainingLiveCount = liveTabs.filter(t => !toHibernate.has(t.id)).length

  if (remainingLiveCount > maxLiveViews) {
    const lruCandidates = candidates
      .filter(t => !toHibernate.has(t.id))
      .sort((a, b) => a.lastActiveAt - b.lastActiveAt)

    for (const tab of lruCandidates) {
      if (remainingLiveCount <= maxLiveViews) break
      toHibernate.add(tab.id)
      remainingLiveCount--
    }
  }

  return Array.from(toHibernate)
}
