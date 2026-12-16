import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { app } from 'electron'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
// Using undici (built-in fetch engine) to override DNS lookups
const { fetch, Agent, setGlobalDispatcher } = require('undici')

// ─── DNS-over-HTTPS (DoH) Logic ──────────────────────────────────────────────

const TMDB_FETCH_TIMEOUT_MS = 12000
let cachedTmdbIp: string | null = null

export function getCachedTmdbIp(): string | null {
  return cachedTmdbIp
}

export function clearCachedTmdbIp(): void {
  cachedTmdbIp = null
}

// Pre-warm TMDB DNS-over-HTTPS resolution in the background on startup
void resolveDnsDoH('api.themoviedb.org').catch(() => {})

/**
 * Resolves a hostname using Cloudflare's or Google's DNS-over-HTTPS API.
 * This bypasses poisoned/blocked local ISP DNS servers.
 */
async function resolveDnsDoH(hostname: string): Promise<string | null> {
  if (cachedTmdbIp) return cachedTmdbIp

  const dohEndpoints = [
    `https://1.1.1.1/dns-query?name=${hostname}&type=A`,
    `https://dns.google/resolve?name=${hostname}&type=A`
  ]

  for (const endpoint of dohEndpoints) {
    try {
      console.log(`[DNS] Resolving ${hostname} via DoH (${endpoint.includes('1.1.1.1') ? 'Cloudflare' : 'Google'})...`)
      const response = await fetch(endpoint, {
        headers: { 'Accept': 'application/dns-json' },
        signal: AbortSignal.timeout(TMDB_FETCH_TIMEOUT_MS)
      })
      const data = await response.json() as any
      if (Array.isArray(data?.Answer) && data.Answer.length > 0) {
        for (const ans of data.Answer) {
          if (ans.type === 1 && typeof ans.data === 'string' && ans.data.includes('.')) {
            const ip = ans.data
            console.log(`[DNS] Resolved ${hostname} to ${ip}`)
            cachedTmdbIp = ip
            return ip
          }
        }
      }
    } catch (err: any) {
      console.warn(`[DNS] DoH resolution failed on ${endpoint}: ${err.message}`)
    }
  }
  return null
}

/**
 * A custom network dispatcher that uses our DoH result for specific hosts
 */
const tmdbDispatcher = new Agent({
  connect: {
    lookup: (hostname: string, options: any, callback: (err: Error | null, addresses: any[]) => void) => {
      // Only route api.themoviedb.org through the DoH-resolved API IP; image.tmdb.org
      // lives on a separate CDN and must use its own DNS resolution.
      if (hostname === 'api.themoviedb.org' && cachedTmdbIp) {
        return callback(null, [{ address: cachedTmdbIp, family: 4 }])
      }
      // Otherwise use standard system DNS
      require('dns').lookup(hostname, options, callback)
    }
  }
})

// ─── Environment ─────────────────────────────────────────────────────────────

// electron-vite injects MAIN_VITE_* env vars at build time via import.meta.env
function getTmdbApiKey(): string {
  // Vite build-time injection (primary) → runtime fallback
  const env = (import.meta as any).env || {}
  return env.MAIN_VITE_TMDB_API_KEY || process.env.MAIN_VITE_TMDB_API_KEY || ''
}

const TMDB_BASE    = 'https://api.themoviedb.org/3'
const TMDB_IMG     = 'https://image.tmdb.org/t/p/w500'
const TMDB_BACKDROP = 'https://image.tmdb.org/t/p/w1280'
const TMDB_ORIGINAL = 'https://image.tmdb.org/t/p/original'
const YOUTUBE_EMBED_ORIGIN = 'https://mycinema.app'

const TMDB_GENRE_MAP: Record<number, string> = {
  28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime',
  99: 'Documentary', 18: 'Drama', 10751: 'Family', 14: 'Fantasy', 36: 'History',
  27: 'Horror', 10402: 'Music', 9648: 'Mystery', 10749: 'Romance', 878: 'Sci-Fi',
  10770: 'TV Movie', 53: 'Thriller', 10752: 'War', 37: 'Western',
  10759: 'Action & Adventure', 10762: 'Kids', 10763: 'News', 10764: 'Reality',
  10765: 'Sci-Fi & Fantasy', 10766: 'Soap', 10767: 'Talk', 10768: 'War & Politics'
}

function getGenreNameFromIds(genreIds?: number[]): string | null {
  if (!Array.isArray(genreIds) || genreIds.length === 0) return null
  for (const id of genreIds) {
    if (TMDB_GENRE_MAP[id]) return TMDB_GENRE_MAP[id]
  }
  return null
}

// ─── Types ───────────────────────────────────────────────────────────────────

export interface TmdbResult {
  poster_path: string | null
  backdrop_path: string | null
  overview:    string | null
  tagline:     string | null
  genres:      string | null
  tmdb_id:     number | null
  vote_average: number | null
  release_year: number | null
}

export interface TmdbTrailer {
  key: string
  name: string
  site: 'YouTube'
  type: string
  official: boolean
  publishedAt: string | null
  thumbnailUrl: string
  watchUrl: string
  embedUrl: string
  source: 'movie' | 'series' | 'season'
  label: string
  seasonNumber: number | null
  availableSeasons: number[]
}

export interface TmdbSeriesEpisode {
  seasonNumber: number
  episodeNumber: number
  name: string
  overview: string | null
  airDate: string | null
  stillPath: string | null
  released: boolean
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getCacheDir(): string {
  const dir = path.join(app.getPath('userData'), 'poster_cache')
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return dir
}

function cacheKey(title: string, type: 'movie' | 'series'): string {
  return crypto.createHash('sha1').update(`${type}::${title.toLowerCase().trim()}`).digest('hex')
}

// ─── Trending Cache ──────────────────────────────────────────────────────────

const trendingCache: Record<string, { data: any[], timestamp: number }> = {}
const TRENDING_CACHE_TTL = 1000 * 60 * 60 * 12 // 12 hours (optimal 12-24h refresh window)

const youtubePlayableCache = new Map<string, { playable: boolean, timestamp: number }>()
const YOUTUBE_PLAYABLE_CACHE_TTL = 1000 * 60 * 60 * 12
const tmdbTrailerCache = new Map<string, { trailer: TmdbTrailer | null, timestamp: number }>()
const tmdbSeriesCatalogCache = new Map<number, { episodes: TmdbSeriesEpisode[], timestamp: number }>()
const TMDB_SERIES_CATALOG_CACHE_TTL = 1000 * 60 * 60 * 6
const TMDB_TRAILER_CACHE_TTL = 1000 * 60 * 30
const tmdbTitleLogoCache = new Map<string, { logoPath: string | null, timestamp: number }>()
const TMDB_TITLE_LOGO_CACHE_TTL = 1000 * 60 * 60 * 24 * 30
const TMDB_TITLE_LOGO_NEGATIVE_CACHE_TTL = 1000 * 60 * 60 * 24
const tmdbReleaseInfoCache = new Map<string, { data: any, timestamp: number }>()
const TMDB_RELEASE_INFO_CACHE_TTL = 1000 * 60 * 60 * 6 // 6 hours
const tmdbKeywordsCache = new Map<string, { keywords: string[], timestamp: number }>()
const TMDB_KEYWORDS_CACHE_TTL = 1000 * 60 * 60 * 12
const tmdbLatestReleasedCache = new Map<number, { latest: TmdbLatestReleased | null, timestamp: number }>()
const TMDB_LATEST_RELEASED_CACHE_TTL = 1000 * 60 * 60 * 6

export interface TmdbLatestReleased {
  seasonNumber: number
  episodeNumber: number
  airDate: string | null
  released: boolean
}

type TmdbTitleLogoDiskCache = {
  logoPath: string | null
  remoteUrl?: string | null
  timestamp: number
}

function getTmdbListCacheDir(): string {
  const dir = path.join(app.getPath('userData'), 'tmdb_list_cache')
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return dir
}

function getTmdbListCachePath(key: string): string {
  const safeKey = crypto.createHash('sha1').update(key).digest('hex')
  return path.join(getTmdbListCacheDir(), `${safeKey}.json`)
}

function getTmdbTitleLogoCacheDir(): string {
  const dir = path.join(getCacheDir(), 'title_logos')
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return dir
}

function getTmdbTitleLogoRecordPath(key: string): string {
  const safeKey = crypto.createHash('sha1').update(key).digest('hex')
  return path.join(getTmdbTitleLogoCacheDir(), `${safeKey}.json`)
}

function isRemoteImagePath(value: string): boolean {
  return value.startsWith('http://') || value.startsWith('https://')
}

function isUsableTitleLogoCache(entry: { logoPath: string | null, timestamp: number }): boolean {
  const age = Date.now() - entry.timestamp

  if (!entry.logoPath) {
    return age < TMDB_TITLE_LOGO_NEGATIVE_CACHE_TTL
  }

  if (isRemoteImagePath(entry.logoPath)) {
    return age < TMDB_TITLE_LOGO_CACHE_TTL
  }

  return fs.existsSync(entry.logoPath)
}

function readTmdbTitleLogoCache(key: string): string | null | undefined {
  const memoryHit = tmdbTitleLogoCache.get(key)
  if (memoryHit && isUsableTitleLogoCache(memoryHit)) {
    return memoryHit.logoPath
  }

  const recordPath = getTmdbTitleLogoRecordPath(key)
  if (!fs.existsSync(recordPath)) return undefined

  try {
    const cached = JSON.parse(fs.readFileSync(recordPath, 'utf8')) as Partial<TmdbTitleLogoDiskCache>
    if (typeof cached.timestamp !== 'number') return undefined
    const logoPath = typeof cached.logoPath === 'string' ? cached.logoPath : null
    const entry = { logoPath, timestamp: cached.timestamp }

    if (!isUsableTitleLogoCache(entry)) return undefined

    tmdbTitleLogoCache.set(key, entry)
    return entry.logoPath
  } catch (err: any) {
    console.warn(`[TMDB] Failed to read title logo cache: ${err.message}`)
    return undefined
  }
}

function writeTmdbTitleLogoCache(key: string, logoPath: string | null, remoteUrl?: string | null): void {
  const entry: TmdbTitleLogoDiskCache = {
    logoPath,
    remoteUrl: remoteUrl || logoPath,
    timestamp: Date.now()
  }

  tmdbTitleLogoCache.set(key, { logoPath, timestamp: entry.timestamp })

  try {
    fs.writeFileSync(getTmdbTitleLogoRecordPath(key), JSON.stringify(entry))
  } catch (err: any) {
    console.warn(`[TMDB] Failed to write title logo cache: ${err.message}`)
  }
}

function getImageExtensionFromUrl(imageUrl: string, contentType?: string | null): string {
  try {
    const ext = path.extname(new URL(imageUrl).pathname).toLowerCase()
    if (['.jpg', '.jpeg', '.png', '.webp', '.svg'].includes(ext)) {
      return ext === '.jpeg' ? '.jpg' : ext
    }
  } catch {
    // Fall through to content-type based detection.
  }

  if (contentType?.includes('svg')) return '.svg'
  if (contentType?.includes('webp')) return '.webp'
  if (contentType?.includes('png')) return '.png'
  if (contentType?.includes('jpeg') || contentType?.includes('jpg')) return '.jpg'
  return '.png'
}

async function cacheTmdbTitleLogoAsset(key: string, remoteUrl: string): Promise<string | null> {
  try {
    const response = await fetch(remoteUrl, {
      dispatcher: tmdbDispatcher,
      signal: AbortSignal.timeout(TMDB_FETCH_TIMEOUT_MS),
      headers: {
        'User-Agent': 'MyCinema/1.25.0',
        'Accept': 'image/avif,image/webp,image/png,image/svg+xml,image/*,*/*;q=0.8'
      }
    })

    if (!response.ok) throw new Error(`HTTP ${response.status}`)

    const ext = getImageExtensionFromUrl(remoteUrl, response.headers.get('content-type'))
    const safeKey = crypto.createHash('sha1').update(key).digest('hex')
    const logoPath = path.join(getTmdbTitleLogoCacheDir(), `${safeKey}${ext}`)

    const arrayBuffer = await response.arrayBuffer()
    fs.writeFileSync(logoPath, Buffer.from(arrayBuffer))
    return logoPath
  } catch (err: any) {
    console.warn(`[TMDB] Failed to cache title logo asset: ${err.message}`)
    return null
  }
}

function readTmdbListCache(key: string, label: string, allowExpired = false): any[] | null {
  const now = Date.now()
  const memoryHit = trendingCache[key]
  if (memoryHit && (now - memoryHit.timestamp) < TRENDING_CACHE_TTL) {
    console.log(`[TMDB] Serving ${label} from memory cache (age: ${Math.round((now - memoryHit.timestamp) / 1000 / 60)} mins)`)
    return memoryHit.data
  }
  if (memoryHit && allowExpired) {
    console.log(`[TMDB] Serving stale ${label} from memory cache (age: ${Math.round((now - memoryHit.timestamp) / 1000 / 60)} mins)`)
    return memoryHit.data
  }

  const cachePath = getTmdbListCachePath(key)
  if (!fs.existsSync(cachePath)) return null

  try {
    const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as { data?: unknown; timestamp?: unknown }
    if (!Array.isArray(cached.data) || typeof cached.timestamp !== 'number') return null

    const age = now - cached.timestamp
    if (age >= TRENDING_CACHE_TTL && !allowExpired) {
      console.log(`[TMDB] ${label} disk cache expired (age: ${Math.round(age / 1000 / 60)} mins)`)
      return null
    }

    trendingCache[key] = { data: cached.data, timestamp: cached.timestamp }
    console.log(`[TMDB] Serving ${age >= TRENDING_CACHE_TTL ? 'stale ' : ''}${label} from disk cache (age: ${Math.round(age / 1000 / 60)} mins)`)
    return cached.data
  } catch (err: any) {
    console.warn(`[TMDB] Failed to read ${label} disk cache: ${err.message}`)
    return null
  }
}

function writeTmdbListCache(key: string, label: string, data: any[]): void {
  const entry = { data, timestamp: Date.now() }
  trendingCache[key] = entry

  try {
    fs.writeFileSync(getTmdbListCachePath(key), JSON.stringify(entry))
  } catch (err: any) {
    console.warn(`[TMDB] Failed to write ${label} disk cache: ${err.message}`)
  }
}

function formatTmdbDate(date: Date): string {
  return date.toISOString().substring(0, 10)
}

type TmdbWatchableMediaType = 'movie' | 'tv'

// ─── Rate Limiter & Concurrency Queue for TMDB API ─────────────────────────────
const MAX_CONCURRENT_TMDB_REQUESTS = 6
let activeTmdbRequests = 0
const tmdbRequestQueue: Array<() => void> = []

function enqueueTmdbRequest<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = async () => {
      activeTmdbRequests++
      try {
        const result = await fn()
        resolve(result)
      } catch (err) {
        reject(err)
      } finally {
        activeTmdbRequests--
        if (tmdbRequestQueue.length > 0) {
          const next = tmdbRequestQueue.shift()!
          next()
        }
      }
    }
    if (activeTmdbRequests < MAX_CONCURRENT_TMDB_REQUESTS) {
      run()
    } else {
      tmdbRequestQueue.push(run)
    }
  })
}

async function fetchTmdbJson(url: string, apiKey: string, label: string, retries = 2): Promise<any | null> {
  return enqueueTmdbRequest(async () => {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        if (attempt === 0) {
          console.log(`[TMDB] Fetching ${label} from: ${url.replace(apiKey, 'REDACTED')}`)
        } else {
          console.log(`[TMDB] Retrying ${label} (attempt ${attempt + 1}/${retries + 1})...`)
        }

        const response = await fetch(url, {
          dispatcher: tmdbDispatcher,
          signal: AbortSignal.timeout(TMDB_FETCH_TIMEOUT_MS),
          headers: {
            'User-Agent': 'MyCinema/1.20.0',
            'Accept': 'application/json'
          }
        })

        if (response.status === 429) {
          const retryAfterSec = Math.max(1, Number(response.headers.get('retry-after')) || 1)
          console.warn(`[TMDB] 429 Too Many Requests for ${label}. Backing off for ${retryAfterSec}s...`)
          if (attempt < retries) {
            await new Promise(r => setTimeout(r, (retryAfterSec * 1000) + 300))
            continue
          }
        }

        if (!response.ok) throw new Error(`${label} HTTP ${response.status}`)
        return await response.json()
      } catch (err: any) {
        const isTransient = err?.message?.includes('timeout') || err?.code === 'ECONNRESET' || err?.code === 'ETIMEDOUT' || err?.message?.includes('fetch failed')
        if (isTransient) clearCachedTmdbIp()
        if (attempt < retries && isTransient) {
          console.warn(`[TMDB] Transient error for ${label} (${err.message}), retrying in ${(attempt + 1) * 800}ms...`)
          await new Promise(r => setTimeout(r, (attempt + 1) * 800))
          continue
        }
        throw err
      }
    }
    return null
  })
}

// ─── Intermediate Lookup Caches for Credits and TV Details ───────────────────
const tmdbCreditsMemoryCache = new Map<string, { topCast: string[], directors: string[], timestamp: number }>()
const TMDB_CREDITS_MEMORY_TTL = 1000 * 60 * 60 * 24 // 24 hours

async function fetchCachedCredits(mediaType: 'movie' | 'tv', tmdbId: number, apiKey: string): Promise<{ topCast: string[], directors: string[] }> {
  const cacheKey = `${mediaType}:${tmdbId}`
  const existing = tmdbCreditsMemoryCache.get(cacheKey)
  if (existing && (Date.now() - existing.timestamp) < TMDB_CREDITS_MEMORY_TTL) {
    return { topCast: existing.topCast, directors: existing.directors }
  }

  try {
    const creds = await fetchTmdbJson(`${TMDB_BASE}/${mediaType}/${tmdbId}/credits?api_key=${apiKey}`, apiKey, `credits ${cacheKey}`)
    if (creds) {
      const topCast = (creds.cast || []).slice(0, 8).map((c: any) => c.name)
      const directors = (creds.crew || []).filter((c: any) => c.job === 'Director').map((c: any) => c.name)
      const entry = { topCast, directors, timestamp: Date.now() }
      tmdbCreditsMemoryCache.set(cacheKey, entry)
      return { topCast, directors }
    }
  } catch (err: any) {
    console.warn(`[TMDB] Failed to fetch credits for ${cacheKey}:`, err?.message || err)
    if (existing) {
      return { topCast: existing.topCast, directors: existing.directors }
    }
  }
  return { topCast: [], directors: [] }
}

const tmdbTvDetailsMemoryCache = new Map<number, { details: any, timestamp: number }>()
const TMDB_TV_DETAILS_MEMORY_TTL = 1000 * 60 * 60 * 6 // 6 hours

async function fetchCachedTvDetails(tvId: number, apiKey: string): Promise<any | null> {
  const existing = tmdbTvDetailsMemoryCache.get(tvId)
  if (existing && (Date.now() - existing.timestamp) < TMDB_TV_DETAILS_MEMORY_TTL) {
    return existing.details
  }

  try {
    const details = await fetchTmdbJson(`${TMDB_BASE}/tv/${tvId}?api_key=${apiKey}`, apiKey, `tv details ${tvId}`)
    if (details) {
      tmdbTvDetailsMemoryCache.set(tvId, { details, timestamp: Date.now() })
      return details
    }
  } catch (err: any) {
    console.warn(`[TMDB] Failed to fetch TV details for ${tvId}:`, err?.message || err)
    if (existing) return existing.details
  }
  return existing ? existing.details : null
}

// ─── In-Flight Request Deduplication ──────────────────────────────────────────
const tmdbInFlightListMap = new Map<string, Promise<any[]>>()

function withInFlightDeduplication(key: string, fn: () => Promise<any[]>): Promise<any[]> {
  const existing = tmdbInFlightListMap.get(key)
  if (existing) {
    console.log(`[TMDB] Reusing in-flight request for: ${key}`)
    return existing
  }
  const promise = fn().finally(() => {
    tmdbInFlightListMap.delete(key)
  })
  tmdbInFlightListMap.set(key, promise)
  return promise
}

function getTmdbReleaseDate(item: any, mediaType: TmdbWatchableMediaType): string {
  return mediaType === 'tv'
    ? String(item.first_air_date || '')
    : String(item.release_date || '')
}
async function isYoutubeVideoPlayable(videoKey: string): Promise<boolean> {
  const cached = youtubePlayableCache.get(videoKey)
  if (cached && Date.now() - cached.timestamp < YOUTUBE_PLAYABLE_CACHE_TTL) {
    return cached.playable
  }

  try {
    const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoKey)}&hl=en`
    const response = await fetch(watchUrl, {
      signal: AbortSignal.timeout(10000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    })

    if (!response.ok) return true

    const html = await response.text()
    const statusMatch = html.match(/"playabilityStatus":\{"status":"([^"]+)"/)
    const embedMatch = html.match(/"playableInEmbed":(true|false)/)
    const status = statusMatch?.[1] || ''
    const playable = status === 'OK' && embedMatch?.[1] !== 'false'

    if (status) {
      youtubePlayableCache.set(videoKey, { playable, timestamp: Date.now() })
      return playable
    }
  } catch (err: any) {
    console.warn(`[YouTube] Could not verify trailer "${videoKey}": ${err.message}`)
  }

  return true
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/\\u0026/g, '&')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

function normalizeYoutubeMatchText(value: string): string {
  return decodeHtmlEntities(value)
    .toLowerCase()
    .replace(/\+/g, ' plus ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function isEpisodeSpecificTrailerName(value: string): boolean {
  const normalized = normalizeYoutubeMatchText(value)
  return /\b(episode|ep)\s*\d+\b/.test(normalized) || /\be\d{1,2}\b/.test(normalized) || /\bs\d{1,2}\s*e\d{1,2}\b/.test(normalized)
}

async function fetchTitleLogo(
  endpoint: 'movie' | 'tv',
  tmdbId: number,
  apiKey: string
): Promise<string | null> {
  try {
    const params = new URLSearchParams({
      api_key: apiKey,
      include_image_language: 'en,null'
    })
    const url = `${TMDB_BASE}/${endpoint}/${tmdbId}/images?${params.toString()}`
    const data = await fetchTmdbJson(url, apiKey, `title logo ${endpoint}/${tmdbId}`)
    const logos = Array.isArray(data?.logos) ? data.logos : []
    const selected = logos
      .filter((logo: any) => logo.file_path)
      .sort((a: any, b: any) => {
        const aEnglish = a.iso_639_1 === 'en' ? 1 : 0
        const bEnglish = b.iso_639_1 === 'en' ? 1 : 0
        if (aEnglish !== bEnglish) return bEnglish - aEnglish
        return (b.vote_average || 0) - (a.vote_average || 0) || (b.width || 0) - (a.width || 0)
      })[0]

    return selected ? `${TMDB_ORIGINAL}${selected.file_path}` : null
  } catch (err: any) {
    console.warn(`[TMDB] Logo fetch failed for ${endpoint}/${tmdbId}: ${err.message}`)
    return null
  }
}

// ─── Public API ──────────────────────────────────────────────────────────────

// In-memory cache for fast TMDB search results across all screens (Home, Download, Watchlist, Collections)
const tmdbSearchMemoryCache = new Map<string, { data: any[]; timestamp: number }>()
const TMDB_SEARCH_CACHE_TTL = 15 * 60 * 1000 // 15 minutes
const inFlightSearchMap = new Map<string, Promise<any[]>>()

export async function searchTMDB(query: string): Promise<any[]> {
  const trimmed = (query || '').trim()
  if (!trimmed) return []

  const cacheKey = trimmed.toLowerCase()
  const cached = tmdbSearchMemoryCache.get(cacheKey)
  if (cached && (Date.now() - cached.timestamp) < TMDB_SEARCH_CACHE_TTL) {
    return cached.data
  }

  // Deduplicate concurrent in-flight searches for identical queries
  const existingInFlight = inFlightSearchMap.get(cacheKey)
  if (existingInFlight) {
    return existingInFlight
  }

  const searchPromise = (async () => {
    try {
      const apiKey = getTmdbApiKey()
      if (!apiKey) {
        console.warn('[TMDB] searchTMDB: API key missing')
        return []
      }

      // Ensure DoH IP is resolved for instant bypass of ISP DNS poisoning/throttling
      if (!cachedTmdbIp) {
        await resolveDnsDoH('api.themoviedb.org')
      }

      const url = `${TMDB_BASE}/search/multi?api_key=${apiKey}&query=${encodeURIComponent(trimmed)}&include_adult=false&page=1`
      
      let response: any
      try {
        response = await fetch(url, {
          dispatcher: tmdbDispatcher,
          signal: AbortSignal.timeout(5000), // Strict 5s timeout to guarantee instant responsiveness
          headers: {
            'User-Agent': 'MyCinema/2.0 (Electron/Windows)',
            'Accept': 'application/json'
          }
        })
      } catch (firstErr: any) {
        // If connection failed/timed out, invalidate cached IP and re-resolve via DoH once
        console.warn(`[TMDB] Direct DoH fetch failed for search "${trimmed}", re-resolving DoH IP and retrying:`, firstErr?.message)
        cachedTmdbIp = null
        await resolveDnsDoH('api.themoviedb.org')
        response = await fetch(url, {
          dispatcher: tmdbDispatcher,
          signal: AbortSignal.timeout(5000),
          headers: {
            'User-Agent': 'MyCinema/2.0 (Electron/Windows)',
            'Accept': 'application/json'
          }
        })
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} searching TMDB`)
      }

      const data = await response.json() as any
      const results = (data?.results || [])
        .filter((r: any) => r.media_type === 'movie' || r.media_type === 'tv')
        .slice(0, 20)

      // Keep cache size bounded
      if (tmdbSearchMemoryCache.size > 500) {
        const oldestKey = tmdbSearchMemoryCache.keys().next().value
        if (oldestKey) tmdbSearchMemoryCache.delete(oldestKey)
      }
      tmdbSearchMemoryCache.set(cacheKey, { data: results, timestamp: Date.now() })
      return results
    } catch (err: any) {
      console.error('[TMDB] Search error for', trimmed, err?.message || err)
      return []
    } finally {
      inFlightSearchMap.delete(cacheKey)
    }
  })()

  inFlightSearchMap.set(cacheKey, searchPromise)
  return searchPromise
}

export async function fetchTmdbTitleLogo(type: 'movie' | 'series', tmdbId: number): Promise<string | null> {
  const normalizedTmdbId = Number(tmdbId)
  if (!Number.isFinite(normalizedTmdbId) || normalizedTmdbId <= 0) return null

  const endpoint = type === 'series' ? 'tv' : 'movie'
  const cacheKey = `${endpoint}:${normalizedTmdbId}`
  const cached = readTmdbTitleLogoCache(cacheKey)
  if (cached !== undefined) return cached

  const apiKey = getTmdbApiKey()
  if (!apiKey) return null

  if (!cachedTmdbIp) {
    await resolveDnsDoH('api.themoviedb.org')
  }

  const remoteLogoPath = await fetchTitleLogo(endpoint, normalizedTmdbId, apiKey)
  if (!remoteLogoPath) {
    writeTmdbTitleLogoCache(cacheKey, null, null)
    return null
  }

  const cachedLogoPath = await cacheTmdbTitleLogoAsset(cacheKey, remoteLogoPath)
  const logoPath = cachedLogoPath || remoteLogoPath
  writeTmdbTitleLogoCache(cacheKey, logoPath, remoteLogoPath)
  return logoPath
}

export async function fetchTrending(type: 'movie' | 'series', forceRefresh = false): Promise<any[]> {
  const cacheKey = `trending:v5:${type}:week`
  if (!forceRefresh) {
    const cached = readTmdbListCache(cacheKey, `trending ${type}`)
    if (cached && cached.length > 0) return cached
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) {
    console.warn('[TMDB] TMDB_API_KEY is not set — skipping trending fetch')
    return []
  }

  return withInFlightDeduplication(`trending:${type}:${Boolean(forceRefresh)}`, async () => {
    try {
      const endpoint = type === 'series' ? 'tv' : 'movie'
      if (!cachedTmdbIp) {
        await resolveDnsDoH('api.themoviedb.org')
      }

      const existingCached = readTmdbListCache(cacheKey, `trending ${type}`, true) || []

      // Fetch pages 1 and 2 to ensure we have a full rail of at least 20 watchable released titles after filtering
      const [p1, p2] = await Promise.all([
        fetchTmdbJson(`${TMDB_BASE}/trending/${endpoint}/week?api_key=${apiKey}&page=1`, apiKey, `trending ${type} p1`).catch(() => null),
        fetchTmdbJson(`${TMDB_BASE}/trending/${endpoint}/week?api_key=${apiKey}&page=2`, apiKey, `trending ${type} p2`).catch(() => null)
      ])

      const rawList = [
        ...(Array.isArray(p1?.results) ? p1.results : []),
        ...(Array.isArray(p2?.results) ? p2.results : [])
      ]

      const todayStr = formatTmdbDate(new Date())
      const seenIds = new Set<number>()
      const results: any[] = []

      for (const item of rawList) {
        if (!item?.id || item.adult) continue
        if (seenIds.has(item.id)) continue
        seenIds.add(item.id)

        const releaseDate = item.release_date || item.first_air_date
        // Strictly exclude unreleased content: must have a confirmed release date that is <= today
        if (!releaseDate || String(releaseDate).substring(0, 10) > todayStr) {
          continue
        }

        results.push({
          id: item.id,
          tmdb_id: item.id,
          title: item.title || item.name,
          overview: item.overview,
          poster_path: item.poster_path ? `${TMDB_IMG}${item.poster_path}` : null,
          backdrop_path: item.backdrop_path ? `${TMDB_BACKDROP}${item.backdrop_path}` : null,
          logo_path: null,
          vote_average: item.vote_average,
          release_year: parseInt((releaseDate || '').substring(0, 4), 10) || null,
          release_date: releaseDate,
          type: type,
          isExternal: true
        })

        if (results.length >= 20) break
      }

      // Safety check: if fresh fetch returned < 5 items while existingCached had >= 10, keep existing
      if (results.length < 5 && existingCached.length >= 10) {
        console.warn(`[TMDB] Trending ${type} fresh fetch returned low count (${results.length}), preserving healthy cache`)
        return existingCached
      }

      console.log(`[TMDB] Successfully fetched & filtered ${results.length} watchable released trending ${type}`)
      if (results.length > 0) {
        writeTmdbListCache(cacheKey, `trending ${type}`, results)
      }

      return results
    } catch (err) {
      console.error(`[TMDB] Error fetching trending ${type}:`, err)
      const stale = readTmdbListCache(cacheKey, `trending ${type}`, true)
      return stale && stale.length > 0 ? stale : []
    }
  })
}

async function fetchTrendingByCountry(
  countryCode: string,
  countryName: string,
  type: 'movie' | 'series' = 'movie',
  includeOttFilter = true,
  providerId?: string,
  skipDateWindow = false,
  limit = 20,
  sortBy = 'popularity.desc',
  minVoteCount = 0,
  forceRefresh = false
): Promise<any[]> {
  const cacheKey = providerId
    ? `trending:ott:${providerId}:${countryCode}:${type}:v8`
    : `trending:${countryCode}:watchable-now:v10:${type}`
  if (!forceRefresh) {
    const cached = readTmdbListCache(cacheKey, `${countryName} watchable trending ${type}`)
    if (cached && cached.length > 0) return cached
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) {
    console.warn(`[TMDB] TMDB_API_KEY is not set — skipping ${countryName} trending fetch`)
    return []
  }

  return withInFlightDeduplication(`country:${countryCode}:${providerId || 'none'}:${type}:${Boolean(forceRefresh)}`, async () => {
    try {
      const today = new Date()
      const recentCutoff = new Date(today)
      recentCutoff.setMonth(recentCutoff.getMonth() - 3)

      if (!cachedTmdbIp) {
        await resolveDnsDoH('api.themoviedb.org')
      }

      const existingCached = readTmdbListCache(cacheKey, `${countryName} watchable trending ${type}`, true) || []

    const watchableTasks: Array<Promise<{ data: any, mediaType: TmdbWatchableMediaType } | null>> = []

    const addWatchableTask = (mediaType: TmdbWatchableMediaType, params: URLSearchParams, label: string) => {
      const url = `${TMDB_BASE}/discover/${mediaType}?${params.toString()}`
      watchableTasks.push(
        fetchTmdbJson(url, apiKey, label)
          .then((data) => ({ data, mediaType }))
          .catch((err: any) => {
            console.warn(`[TMDB] ${label} failed: ${err.message}`)
            return null
          })
      )
    }

    const baseWatchParams: Record<string, string> = {
      api_key: apiKey,
      include_adult: 'false',
      language: 'en-US',
      page: '1',
      sort_by: sortBy,
      ...(countryCode ? { region: countryCode, watch_region: countryCode } : {})
    }

    if (minVoteCount > 0) {
      baseWatchParams['vote_count.gte'] = String(minVoteCount)
    }

    if (providerId) {
      baseWatchParams.with_watch_providers = providerId
    } else {
      baseWatchParams.region = countryCode
      baseWatchParams.with_origin_country = countryCode
    }

    if (includeOttFilter) {
      baseWatchParams.with_watch_monetization_types = 'flatrate|free|ads'
    }

    if (type === 'movie') {
      addWatchableTask('movie', new URLSearchParams({
        ...baseWatchParams,
        include_video: 'false',
        ...(skipDateWindow ? {} : {
          'primary_release_date.gte': formatTmdbDate(recentCutoff),
          'primary_release_date.lte': formatTmdbDate(today)
        })
      }), `${countryName} OTT popular movies`)
    } else {
      addWatchableTask('tv', new URLSearchParams({
        ...baseWatchParams,
        ...(skipDateWindow ? {} : {
          'first_air_date.gte': formatTmdbDate(recentCutoff),
          'first_air_date.lte': formatTmdbDate(today)
        })
      }), `${countryName} OTT popular series`)
    }

    const watchableResults = await Promise.all(watchableTasks)

    const candidates: Array<{ item: any, mediaType: TmdbWatchableMediaType, popularity: number, daysOld: number }> = []

    for (const result of watchableResults) {
      if (!result || !result.data || !result.data.results) continue

      for (const item of result.data.results) {
        if (!item?.id || item.adult) continue
        if (!item.poster_path && !item.backdrop_path) continue

        const releaseDate = getTmdbReleaseDate(item, result.mediaType)
        if (releaseDate && new Date(releaseDate).getTime() > Date.now()) continue

        const daysOld = releaseDate
          ? Math.max(0, (Date.now() - new Date(releaseDate).getTime()) / 86400000)
          : 90

        candidates.push({
          item,
          mediaType: result.mediaType,
          popularity: Number(item.popularity || 0),
          daysOld
        })
      }
    }

    candidates.sort((a, b) => {
      const scoreA = a.popularity * (1 + 90 / (a.daysOld + 30))
      const scoreB = b.popularity * (1 + 90 / (b.daysOld + 30))
      return scoreB - scoreA
    })

    const ranked = candidates.slice(0, limit)

    const results = ranked.map(({ item, mediaType }) => ({
      id: item.id,
      tmdb_id: item.id,
      title: item.title || item.name,
      overview: item.overview,
      poster_path: item.poster_path ? `${TMDB_IMG}${item.poster_path}` : null,
      backdrop_path: item.backdrop_path ? `${TMDB_BACKDROP}${item.backdrop_path}` : null,
      logo_path: null,
      vote_average: item.vote_average,
      release_year: getTmdbReleaseDate(item, mediaType).substring(0, 4),
      release_date: getTmdbReleaseDate(item, mediaType),
      type: mediaType === 'tv' ? 'series' : 'movie',
      isExternal: true
    }))

    // Safety floor: if fresh fetch returned < 5 items while existingCached had >= 10, keep existing
    if (results.length < 5 && existingCached && existingCached.length >= 10) {
      console.warn(`[TMDB] ${countryName} OTT trending ${type} returned low count (${results.length}), preserving healthy cache`)
      return existingCached
    }

    console.log(`[TMDB] Built ${results.length} ${countryName} OTT trending ${type}`)
    if (results.length > 0) {
      writeTmdbListCache(cacheKey, `${countryName} watchable trending ${type}`, results)
    }

    return results
  } catch (err) {
    console.error(`[TMDB] Error fetching ${countryName} watchable trending ${type}:`, err)
    const stale = readTmdbListCache(cacheKey, `${countryName} watchable trending ${type}`, true)
    if (stale && stale.length > 0) return stale
    return []
  }
  })
}

export async function fetchTrendingInIndia(type: 'movie' | 'series' = 'movie', forceRefresh = false): Promise<any[]> {
  const legacyCacheKey = `trending:IN:watchable-now:v8:${type}`
  const legacyCached = readTmdbListCache(legacyCacheKey, `legacy India OTT trending ${type}`, true)

  const results = await fetchTrendingByCountry('IN', 'India', type, true, undefined, false, 20, 'popularity.desc', 0, forceRefresh)

  if (results.length > 0) return results
  if (legacyCached && legacyCached.length > 0) return legacyCached
  return []
}

export async function fetchTrendingKdrama(forceRefresh = false): Promise<any[]> {
  return fetchTrendingByCountry('KR', 'Korea', 'series', true, undefined, false, 20, 'popularity.desc', 0, forceRefresh)
}

export async function fetchTrendingAnime(forceRefresh = false): Promise<any[]> {
  const cacheKey = 'trending:anime:v3'
  if (!forceRefresh) {
    const cached = readTmdbListCache(cacheKey, 'anime trending')
    if (cached && cached.length > 0) return cached
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) return []

  return withInFlightDeduplication(`anime:${Boolean(forceRefresh)}`, async () => {
    try {
      const today = new Date()
      const recentCutoff = new Date(today)
      recentCutoff.setMonth(recentCutoff.getMonth() - 6)

      if (!cachedTmdbIp) {
        await resolveDnsDoH('api.themoviedb.org')
      }

      const existingCached = readTmdbListCache(cacheKey, 'anime trending', true) || []

    const watchableTasks: Array<Promise<{ data: any, mediaType: TmdbWatchableMediaType } | null>> = []

    const addWatchableTask = (mediaType: TmdbWatchableMediaType, params: URLSearchParams, label: string) => {
      const url = `${TMDB_BASE}/discover/${mediaType}?${params.toString()}`
      watchableTasks.push(
        fetchTmdbJson(url, apiKey, label)
          .then((data) => ({ data, mediaType }))
          .catch((err: any) => {
            console.warn(`[TMDB] ${label} failed: ${err.message}`)
            return null
          })
      )
    }

    const baseParams: Record<string, string> = {
      api_key: apiKey,
      include_adult: 'false',
      language: 'en-US',
      page: '1',
      sort_by: 'popularity.desc',
      with_origin_country: 'JP',
      with_genres: '16',
      with_watch_monetization_types: 'flatrate|free|ads'
    }

    addWatchableTask('movie', new URLSearchParams({
      ...baseParams,
      include_video: 'false',
      'primary_release_date.gte': formatTmdbDate(recentCutoff),
      'primary_release_date.lte': formatTmdbDate(today)
    }), 'Anime movies')

    addWatchableTask('tv', new URLSearchParams({
      ...baseParams,
      'first_air_date.gte': formatTmdbDate(recentCutoff),
      'first_air_date.lte': formatTmdbDate(today)
    }), 'Anime series')

    const watchableResults = await Promise.all(watchableTasks)
    const candidates: Array<{ item: any, mediaType: TmdbWatchableMediaType, popularity: number, daysOld: number }> = []

    for (const result of watchableResults) {
      if (!result || !result.data || !result.data.results) continue
      for (const item of result.data.results) {
        if (!item?.id || item.adult) continue
        if (!item.poster_path && !item.backdrop_path) continue
        const releaseDate = getTmdbReleaseDate(item, result.mediaType)
        if (releaseDate && new Date(releaseDate).getTime() > Date.now()) continue
        const daysOld = releaseDate
          ? Math.max(0, (Date.now() - new Date(releaseDate).getTime()) / 86400000)
          : 90
        candidates.push({ item, mediaType: result.mediaType, popularity: Number(item.popularity || 0), daysOld })
      }
    }

    candidates.sort((a, b) => {
      const scoreA = a.popularity * (1 + 90 / (a.daysOld + 30))
      const scoreB = b.popularity * (1 + 90 / (b.daysOld + 30))
      return scoreB - scoreA
    })
    const ranked = candidates.slice(0, 20)

    const results = ranked.map(({ item, mediaType }) => ({
      id: item.id,
      tmdb_id: item.id,
      title: item.title || item.name,
      overview: item.overview,
      poster_path: item.poster_path ? `${TMDB_IMG}${item.poster_path}` : null,
      backdrop_path: item.backdrop_path ? `${TMDB_BACKDROP}${item.backdrop_path}` : null,
      logo_path: null,
      vote_average: item.vote_average,
      release_year: getTmdbReleaseDate(item, mediaType).substring(0, 4),
      release_date: getTmdbReleaseDate(item, mediaType),
      type: mediaType === 'tv' ? 'series' : 'movie',
      isExternal: true
    }))

    // Safety check: if fresh fetch returned < 5 items while existingCached had >= 10, keep existing
    if (results.length < 5 && existingCached && existingCached.length >= 10) {
      console.warn(`[TMDB] Trending anime fresh fetch returned low count (${results.length}), preserving healthy cache`)
      return existingCached
    }

    console.log(`[TMDB] Built ${results.length} trending anime`)
    if (results.length > 0) writeTmdbListCache(cacheKey, 'anime trending', results)
    return results
  } catch (err) {
    console.error('[TMDB] Error fetching trending anime:', err)
    const stale = readTmdbListCache(cacheKey, 'anime trending', true)
    if (stale && stale.length > 0) return stale
    return []
  }
  })
}

// ── OTT Platform helpers ──────────────────────────────────────

async function fetchTrendingOnProvider(providerId: string, providerName: string, type: 'movie' | 'series', region = 'US', forceRefresh = false): Promise<any[]> {
  return fetchTrendingByCountry(region, providerName, type, false, providerId, false, 12, 'popularity.desc', 0, forceRefresh)
}

export function fetchTrendingNetflix(type: 'movie' | 'series', forceRefresh = false): Promise<any[]> {
  return fetchTrendingOnProvider('8', 'Netflix', type, 'US', forceRefresh)
}

export function fetchTrendingPrimeVideo(type: 'movie' | 'series', forceRefresh = false): Promise<any[]> {
  return fetchTrendingOnProvider('9', 'Prime Video', type, 'US', forceRefresh)
}

export function fetchTrendingJioHotstar(type: 'movie' | 'series', forceRefresh = false): Promise<any[]> {
  return fetchTrendingOnProvider('2336', 'JioHotstar', type, 'IN', forceRefresh)
}

export function fetchTrendingAppleTv(type: 'movie' | 'series', forceRefresh = false): Promise<any[]> {
  return fetchTrendingOnProvider('2', 'Apple TV', type, 'US', forceRefresh)
}

// ── Recently Released & Upcoming ─────────────────────────────

// ── Recently Released & Upcoming (Top 5% High-Signal Curation) ──────

const INDIAN_LANGS_SET = new Set(['hi', 'te', 'ta', 'ml', 'kn', 'pa', 'bn', 'mr', 'gu', 'or', 'as', 'ur'])

function isIndianTmdbItem(item: any): boolean {
  if (!item) return false
  if (Array.isArray(item.origin_country) && item.origin_country.includes('IN')) return true
  if (typeof item.origin_country === 'string' && (item.origin_country as string).toUpperCase() === 'IN') return true
  if (item.original_language && INDIAN_LANGS_SET.has(String(item.original_language).toLowerCase())) return true
  return false
}

// ── Curated Marquee Talent & Visionary Directors Registry ──────────────
// Aggressively prioritizes celebrated pan-India cinema (South Indian + Bollywood)
// and major global blockbusters while eliminating unknown micro-budget clutter.

export const MARQUEE_INDIAN_STARS = new Set([
  // Hindi Superstars & A-List Leads
  'shah rukh khan', 'shahrukh khan', 'salman khan', 'aamir khan', 'hrithik roshan',
  'ranbir kapoor', 'ranveer singh', 'ajay devgn', 'akshay kumar', 'deepika padukone',
  'alia bhatt', 'vicky kaushal', 'shahid kapoor', 'kartik aaryan', 'varun dhawan',
  'ayushmann khurrana', 'shraddha kapoor', 'sunny deol', 'pankaj tripathi',

  // South Indian Superstars & A-List Leads
  'rajinikanth', 'kamal haasan', 'prabhas', 'allu arjun', 'jr. ntr', 'jr ntr', 'ntr jr', 'n.t. rama rao jr.',
  'ram charan', 'thalapathy vijay', 'vijay', 'ajith kumar', 'suriya', 'mahesh babu', 'pawan kalyan',
  'chiranjeevi', 'balakrishna', 'nandamuri balakrishna', 'yash', 'rishab shetty', 'dhanush',
  'vikram', 'chiyaan vikram', 'sivakarthikeyan', 'karthi', 'nani', 'mohanlal', 'mammootty',
  'fahadh faasil', 'dulquer salmaan', 'prithviraj sukumaran', 'tovino thomas', 'shiva rajkumar',
  'kichcha sudeep', 'vijay deverakonda', 'vijay devarakonda', 'vijay sethupathi', 'rashmika mandanna',
  'keerthy suresh', 'sai pallavi', 'priyanka chopra', 'priyanka chopra jonas'
])

export const MARQUEE_INDIAN_DIRECTORS = new Set([
  's. s. rajamouli', 'ss rajamouli', 'rajamouli', 'prashanth neel', 'lokesh kanagaraj',
  'sukumar', 'sandeep reddy vanga', 'sandeep vanga', 's. shankar', 'shankar shanmugam',
  'mani ratnam', 'rohit shetty', 'atlee', 'trivikram', 'trivikram srinivas', 'sanjay leela bhansali',
  'siddharth anand', 'sooraj barjatya', 'ayan mukerji', 'nag ashwin', 'nelson dilipkumar',
  'vetrimaaran', 'mysskin', 'laxman utekar', 'amal neerad', 'hanu raghavapudi', 'sujoy ghosh',
  'anurag kashyap', 'koratala siva', 'pa. ranjith', 'pa ranjith', 'karthik subbaraj',
  'boyapati srinu', 'gautham vasudev menon', 'gautham menon', 'tharun bhascker'
])

export const MARQUEE_INDIAN_FRANCHISES = [
  'pushpa', 'kalki', 'salaar', 'kgf', 'baahubali', 'coolie', 'jailer', 'war 2', 'spirit',
  'toxic', 'devara', 'game changer', 'vettaiyan', 'thug life', 'good bad ugly', 'leo',
  'kantara', 'singham', 'pathaan', 'tiger 3', 'dhoom', 'don 3', 'brahmastra', 'ramayana',
  'king', 'love & war', 'golmaal 5', 'dragon', 'fauzi', 'vaaranasi', 'vāranāsi', 'om: chapter 1'
]

export const MARQUEE_GLOBAL_TALENT = new Set([
  'christopher nolan', 'james cameron', 'denis villeneuve', 'quentin tarantino',
  'martin scorsese', 'ridley scott', 'david fincher', 'guillermo del toro', 'steven spielberg',
  'greta gerwig', 'tom cruise', 'leonardo dicaprio', 'cillian murphy', 'keanu reeves',
  'pedro pascal', 'zendaya', 'timothée chalamet', 'timothee chalamet'
])

export const MARQUEE_GLOBAL_FRANCHISES = [
  'marvel', 'avengers', 'spider-man', 'spiderman', 'batman', 'superman', 'dc studios',
  'star wars', 'avatar', 'dune', 'mission: impossible', 'mission impossible', 'gladiator',
  'jurassic', 'fast & furious', 'fast and furious', 'harry potter', 'lord of the rings',
  'sonic', 'jumanji', 'stranger things', 'blade runner', 'neuromancer', 'the last of us',
  'house of the dragon', 'game of thrones'
]

// Backward compatibility export if needed
export const MARQUEE_INDIAN_TALENT: string[] = [
  ...Array.from(MARQUEE_INDIAN_STARS),
  ...Array.from(MARQUEE_INDIAN_DIRECTORS),
  ...MARQUEE_INDIAN_FRANCHISES
]

export function matchesMarqueeRoster(item: any): boolean {
  if (!item) return false

  const title = (item.title || item.name || '').toLowerCase().trim()
  const origTitle = (item.original_title || item.original_name || '').toLowerCase().trim()

  // 1. Franchise or marquee title check (word boundary match, never check overview)
  for (const franchise of MARQUEE_INDIAN_FRANCHISES) {
    const pattern = new RegExp(`(^|[^a-z0-9])${franchise}([^a-z0-9]|$)`, 'i')
    if (pattern.test(title) || pattern.test(origTitle)) {
      return true
    }
  }

  for (const kw of MARQUEE_GLOBAL_FRANCHISES) {
    if (title.includes(kw) || origTitle.includes(kw)) {
      return true
    }
  }

  // 2. Check top 3 lead actors (exact normalized match)
  const topLeads = Array.isArray(item.topCast) ? item.topCast.slice(0, 3) : []
  for (const lead of topLeads) {
    const cleanLead = String(lead).toLowerCase().trim()
    if (MARQUEE_INDIAN_STARS.has(cleanLead) || MARQUEE_GLOBAL_TALENT.has(cleanLead)) {
      return true
    }
  }

  // 3. Check directors (exact normalized match)
  const dirs = Array.isArray(item.directors) ? item.directors : []
  for (const dir of dirs) {
    const cleanDir = String(dir).toLowerCase().trim()
    if (MARQUEE_INDIAN_DIRECTORS.has(cleanDir) || MARQUEE_GLOBAL_TALENT.has(cleanDir)) {
      return true
    }
  }

  return false
}

/**
 * Top 5% Quality & Hype Scoring Algorithm:
 * Eliminates the ~95% low-budget, obscure, direct-to-nowhere clutter on TMDB,
 * elevating only the buzzy, high-interest, mainstream releases that audiences actually want.
 */
function scoreHighSignalRelease(
  item: any,
  sources: Set<string>,
  mode: 'recent' | 'upcoming',
  mediaType: 'movie' | 'series'
): number {
  if (!item?.id || item.adult) return -999
  if (!item.poster_path) return -999
  if (mediaType === 'series' && Array.isArray(item.genre_ids)) {
    // Discard daily TV soap operas (10766), talk shows (10767), reality TV (10764), news (10763)
    if (item.genre_ids.some((id: number) => [10766, 10767, 10764, 10763].includes(id))) {
      return -999
    }
  }

  // Discard empty or stub overviews (indicates uncurated/placeholder DB entry for released items)
  // Upcoming releases often have brief loglines or placeholder descriptions before debut
  if (mode === 'recent') {
    if (!item.overview || String(item.overview).trim().length < 20) return -999
  } else {
    if (!item.overview || String(item.overview).trim().length < 5) {
      if (Number(item.popularity || 0) < 15) return -999
    }
  }

  const pop = Number(item.popularity || 0)
  const votes = Number(item.vote_count || 0)
  const rating = Number(item.vote_average || 0)
  const isInd = isIndianTmdbItem(item)
  const hasMarquee = matchesMarqueeRoster(item)

  // ─── 1. HARD NOISE REJECTION GATES (Rejects the 95% junk) ───
  if (mode === 'recent') {
    if (isInd) {
      if (hasMarquee) {
        // Star-backed / franchise Indian release: allow through even if vote counts are young
        if (pop < 8.0 && votes === 0) return -999
      } else {
        // Unknown Indian title: strictly reject low-budget obscure clutter
        // In TMDB, obscure Indian titles hover at 2.5 - 12.0 with few or zero votes.
        // True mainstream / buzzy releases have popularity >= 18.0 or 15+ verified audience votes.
        if (pop < 18.0 && votes < 15) return -999
        if (votes === 0 && pop < 25.0) return -999
      }
    } else {
      if (hasMarquee) {
        if (pop < 10.0 && votes === 0) return -999
      } else {
        // Discard low-budget straight-to-VOD titles that have virtually no audience
        if (votes < 25 && pop < 28.0) return -999
        if (pop < 14.0) return -999
      }
      // Mockbuster / universally panned trash filter (poor rating with decent vote count)
      if (votes >= 25 && rating > 0 && rating < 4.8 && pop < 60) return -999
    }
  } else {
    // Mode === 'upcoming'
    const isFromBaseline = sources.has('cached_baseline')
    if (isInd) {
      if (mediaType === 'movie') {
        // For upcoming Indian movies: require verified marquee star power, visionary director, blockbuster franchise, verified baseline or high popularity
        if (!hasMarquee && !isFromBaseline && pop < 6.0) return -999
        if (pop < 0.5 && !isFromBaseline) return -999
      } else {
        // For upcoming Indian series: require marquee, established baseline popularity, or verified baseline
        if (!hasMarquee && !isFromBaseline && pop < 0.3) return -999
      }
    } else {
      if (hasMarquee) {
        if (pop < 1.0 && !isFromBaseline) return -999
      } else {
        if (pop < 2.5 && !isFromBaseline) return -999
      }
    }
  }

  // ─── 2. MULTI-FACTOR SCORING FORMULA ───
  // A. Base Logarithmic Popularity (smooth curve: viral hits get ~100-130, indies get ~15-30)
  let score = Math.log10(pop + 1) * 35

  // B. Marquee Star-Power & Visionary Director Bonus (+55 points)
  if (hasMarquee) score += 55

  // C. High-Authority Curated Source Bonuses
  if (sources.has('cached_baseline')) score += 30 // Stability bonus for confirmed upcoming items
  if (sources.has('trending')) score += 30 // Actively trending on TMDB this week
  if (sources.has('now_playing') || sources.has('upcoming_theatrical')) score += 25 // Confirmed commercial theatrical run
  if (sources.has('ott')) score += 20 // Major streaming distributor (Netflix, Prime, JioHotstar, etc.)

  // D. Visual & Metadata Completeness Bonus
  if (item.backdrop_path) score += 10

  // E. Audience Approval & Engagement (for recent releases)
  if (mode === 'recent' && votes >= 15) {
    score += (rating - 5.0) * 8 // Rewards genuine crowd favorites (e.g. 7.5 gets +20)
    score += Math.min(votes / 10, 25) // Real audience volume confirmation
  }

  return score
}

export async function fetchRecentlyReleased(type: 'movie' | 'series', forceRefresh = false): Promise<any[]> {
  const cacheKey = `recent:v9:${type}`
  if (!forceRefresh) {
    const cached = readTmdbListCache(cacheKey, `recently released ${type}`)
    if (cached && cached.length > 0) return cached
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) {
    console.warn(`[TMDB] TMDB_API_KEY is not set — skipping recently released ${type} fetch`)
    return []
  }

  return withInFlightDeduplication(`recent:${type}:${Boolean(forceRefresh)}`, async () => {
    try {
      if (!cachedTmdbIp) {
        await resolveDnsDoH('api.themoviedb.org')
      }

      const today = new Date()
      const pastDate = new Date(today)
      if (type === 'movie') {
        pastDate.setDate(pastDate.getDate() - 75) // 75 days covers theatrical run & fresh OTT premieres
      } else {
        pastDate.setDate(pastDate.getDate() - 90) // 90 days for TV series premieres & season drops
      }

      const todayStr = formatTmdbDate(today)
      const pastStr = formatTmdbDate(pastDate)

      // ─── 1. Load & Prune Existing Cached Baseline ───
      const existingCached = readTmdbListCache(cacheKey, `recently released ${type}`, true) || []
      const baselineValidMap = new Map<number, any>()
      for (const item of existingCached) {
        if (!item) continue
        const id = Number(item.id || item.tmdb_id)
        if (!id) continue
        const releaseDate = item.release_date || item.first_air_date
        if (releaseDate && String(releaseDate).substring(0, 10) <= todayStr && String(releaseDate).substring(0, 10) >= pastStr) {
          baselineValidMap.set(id, item)
        }
      }

      const candidatesMap = new Map<number, { item: any, sources: Set<string> }>()
      const registerItems = (items: any[], sourceTag: string) => {
        if (!Array.isArray(items)) return
        for (const item of items) {
          if (!item?.id || item.adult) continue
          const releaseDate = item.release_date || item.first_air_date
          if (!releaseDate || String(releaseDate).substring(0, 10) > todayStr || String(releaseDate).substring(0, 10) < pastStr) continue

          const existing = candidatesMap.get(item.id)
          if (existing) {
            existing.sources.add(sourceTag)
            if ((item.popularity || 0) > (existing.item.popularity || 0)) {
              existing.item = item
            }
          } else {
            candidatesMap.set(item.id, { item, sources: new Set([sourceTag]) })
          }
        }
      }

      // ─── Curated Multi-Stream Ingestion (4 High-Authority Streams) ───
      const fetchTasks: Array<Promise<void>> = []

      if (type === 'movie') {
        // Stream 1: Real-time trending buzzy movies of the week
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/trending/movie/week?api_key=${apiKey}`, apiKey, 'recent trending movies')
            .then(data => registerItems(data?.results, 'trending'))
            .catch(() => {})
        )

        // Stream 2: Confirmed theatrical commercial releases (US & Global)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/movie/now_playing?api_key=${apiKey}&region=US&page=1`, apiKey, 'recent now playing US')
            .then(data => registerItems(data?.results, 'now_playing'))
            .catch(() => {})
        )

        // Stream 3: Confirmed theatrical commercial releases (India)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/movie/now_playing?api_key=${apiKey}&region=IN&page=1`, apiKey, 'recent now playing India')
            .then(data => registerItems(data?.results, 'now_playing'))
            .catch(() => {})
        )

        // Stream 4: Major Indian OTT streaming drops (Netflix, Prime, JioHotstar, Apple TV, Zee5)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/movie?api_key=${apiKey}&include_adult=false&language=en-US&sort_by=popularity.desc&watch_region=IN&with_watch_monetization_types=flatrate|free|ads&primary_release_date.gte=${pastStr}&primary_release_date.lte=${todayStr}`, apiKey, 'recent indian OTT movies')
            .then(data => registerItems(data?.results, 'ott'))
            .catch(() => {})
        )

        // Stream 5: High-popularity Indian cinema discover (Country of origin IN)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/movie?api_key=${apiKey}&include_adult=false&language=en-US&sort_by=popularity.desc&with_origin_country=IN&primary_release_date.gte=${pastStr}&primary_release_date.lte=${todayStr}`, apiKey, 'recent indian origin movies')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )

        // Stream 6: Regional Indian cinema discover
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/movie?api_key=${apiKey}&include_adult=false&language=en-US&sort_by=popularity.desc&with_original_language=hi|te|ta|ml|kn|pa|bn&primary_release_date.gte=${pastStr}&primary_release_date.lte=${todayStr}`, apiKey, 'recent indian discover movies')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )

        // Stream 7: International verified hits with high audience vote confirmation
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/movie?api_key=${apiKey}&include_adult=false&language=en-US&sort_by=popularity.desc&vote_count.gte=25&primary_release_date.gte=${pastStr}&primary_release_date.lte=${todayStr}`, apiKey, 'recent intl verified movies')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )
      } else {
        // ─── SERIES STREAMS ───
        // Stream 1: Trending TV series this week globally
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/trending/tv/week?api_key=${apiKey}`, apiKey, 'recent trending series')
            .then(data => registerItems(data?.results, 'trending'))
            .catch(() => {})
        )

        // Stream 2: Confirmed Indian OTT web series releases
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&sort_by=popularity.desc&watch_region=IN&with_watch_monetization_types=flatrate|free|ads&first_air_date.gte=${pastStr}&first_air_date.lte=${todayStr}`, apiKey, 'recent indian OTT series')
            .then(data => registerItems(data?.results, 'ott'))
            .catch(() => {})
        )

        // Stream 3: Confirmed Global OTT series releases
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&sort_by=popularity.desc&watch_region=US&with_watch_monetization_types=flatrate|free|ads&first_air_date.gte=${pastStr}&first_air_date.lte=${todayStr}`, apiKey, 'recent global OTT series')
            .then(data => registerItems(data?.results, 'ott'))
            .catch(() => {})
        )

        // Stream 4: Indian origin TV series discover
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&sort_by=popularity.desc&with_origin_country=IN&first_air_date.gte=${pastStr}&first_air_date.lte=${todayStr}`, apiKey, 'recent indian origin series')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )

        // Stream 5: Indian languages TV series discover
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&sort_by=popularity.desc&with_original_language=hi|te|ta|ml|kn|pa|bn&first_air_date.gte=${pastStr}&first_air_date.lte=${todayStr}`, apiKey, 'recent indian discover series')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )

        // Stream 6: High-popularity international series with audience confirmation
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&sort_by=popularity.desc&vote_count.gte=15&first_air_date.gte=${pastStr}&first_air_date.lte=${todayStr}`, apiKey, 'recent intl verified series')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )
      }

      await Promise.all(fetchTasks)

      // Re-inject still-valid recent items from baseline pool into candidatesMap
      for (const [id, baseItem] of baselineValidMap.entries()) {
        const existing = candidatesMap.get(id)
        if (existing) {
          existing.sources.add('cached_baseline')
          if (baseItem.topCast && !existing.item.topCast) existing.item.topCast = baseItem.topCast
          if (baseItem.directors && !existing.item.directors) existing.item.directors = baseItem.directors
        } else {
          candidatesMap.set(id, {
            item: {
              ...baseItem,
              id: Number(baseItem.id || baseItem.tmdb_id),
              first_air_date: baseItem.release_date || baseItem.first_air_date,
              release_date: baseItem.release_date || baseItem.first_air_date
            },
            sources: new Set(['cached_baseline'])
          })
        }
      }

      // Enrich Indian candidates with credits (cast & crew) to unlock marquee recognition
      const indianCandidates = Array.from(candidatesMap.values())
        .filter(cand => isIndianTmdbItem(cand.item) && (!cand.item.topCast || cand.item.topCast.length === 0))
        .slice(0, 30)

      await Promise.all(
        indianCandidates.map(async ({ item }) => {
          const { topCast, directors } = await fetchCachedCredits(type === 'series' ? 'tv' : 'movie', item.id, apiKey)
          item.topCast = topCast
          item.directors = directors
        })
      )

      // ─── Filter & Score Candidates via High-Signal Algo ───
      const indianList: Array<{ item: any, score: number }> = []
      const intlList: Array<{ item: any, score: number }> = []

      for (const [id, { item, sources }] of candidatesMap.entries()) {
        const score = scoreHighSignalRelease(item, sources, 'recent', type)
        if (score <= 0) continue // Rejected by noise gate!

        if (isIndianTmdbItem(item)) {
          item.origin_country = ['IN']
          item.is_indian = true
          indianList.push({ item, score })
        } else {
          intlList.push({ item, score })
        }
      }

      // Composite Quality-Hype + Freshness Ranking:
      const calculateRecentRank = (cand: { item: any, score: number }) => {
        let rank = cand.score
        const dateStr = cand.item.release_date || cand.item.first_air_date
        if (dateStr) {
          const diffMs = Date.now() - new Date(dateStr).getTime()
          const daysAgo = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)))
          if (daysAgo <= 7) rank += 20
          else if (daysAgo <= 21) rank += 12
          else if (daysAgo <= 45) rank += 5
          else if (daysAgo > 60) rank -= 10
        }
        return rank
      }

      const sortRecentGroup = (a: { item: any, score: number }, b: { item: any, score: number }) => {
        const rankDiff = calculateRecentRank(b) - calculateRecentRank(a)
        if (rankDiff !== 0) return rankDiff
        return Number(a.item.id || 0) - Number(b.item.id || 0)
      }

      const topIndian = indianList.sort(sortRecentGroup).slice(0, 25).map(x => x.item)
      const topIntl = intlList.sort(sortRecentGroup).slice(0, 25).map(x => x.item)

      // Smart Interleaving: Blend Indian and International releases
      const blendedList: any[] = []
      const seenIds = new Set<number>()
      const maxCount = Math.max(topIndian.length, topIntl.length)

      for (let i = 0; i < maxCount; i++) {
        if (i < topIndian.length && !seenIds.has(topIndian[i].id)) {
          blendedList.push(topIndian[i])
          seenIds.add(topIndian[i].id)
        }
        if (i < topIntl.length && !seenIds.has(topIntl[i].id)) {
          blendedList.push(topIntl[i])
          seenIds.add(topIntl[i].id)
        }
      }

      // Sort antichronologically: newest / most recently released titles appear first
      blendedList.sort((a: any, b: any) => {
        const dateA = a.release_date || a.first_air_date ? new Date(a.release_date || a.first_air_date).getTime() : 0
        const dateB = b.release_date || b.first_air_date ? new Date(b.release_date || b.first_air_date).getTime() : 0
        if (dateB !== dateA) return dateB - dateA
        const popDiff = (b.popularity || 0) - (a.popularity || 0)
        if (popDiff !== 0) return popDiff
        return Number(a.id || 0) - Number(b.id || 0)
      })

      const results = blendedList.map((item: any) => {
        const genreName = getGenreNameFromIds(item.genre_ids)
        return {
          id: item.id,
          tmdb_id: item.id,
          title: item.title || item.name,
          overview: item.overview,
          poster_path: item.poster_path ? (item.poster_path.startsWith('http') ? item.poster_path : `${TMDB_IMG}${item.poster_path}`) : null,
          backdrop_path: item.backdrop_path ? (item.backdrop_path.startsWith('http') ? item.backdrop_path : `${TMDB_BACKDROP}${item.backdrop_path}`) : null,
          logo_path: item.logo_path || null,
          vote_average: item.vote_average,
          release_year: parseInt((item.release_date || item.first_air_date || '').substring(0, 4), 10) || null,
          release_date: item.release_date || item.first_air_date,
          genres: genreName || item.genres || null,
          origin_country: item.origin_country || [],
          original_language: item.original_language || '',
          is_indian: item.is_indian || false,
          popularity: item.popularity || 0,
          type: type,
          isExternal: true
        }
      })

      // ─── Safety Floor: Never overwrite a rich baseline with an impoverished degraded list ───
      if (results.length < 5 && baselineValidMap.size >= 8) {
        console.warn(`[TMDB] Recently released ${type} fresh fetch returned low count (${results.length}), preserving healthy baseline pool (${baselineValidMap.size} items)`)
        return Array.from(baselineValidMap.values())
      }

      console.log(`[TMDB] Built ${results.length} Top-5% curated recently released ${type} (${topIndian.length} Indian, ${topIntl.length} Intl)`)
      if (results.length > 0) {
        writeTmdbListCache(cacheKey, `recently released ${type}`, results)
      }
      return results
    } catch (err: any) {
      console.error(`[TMDB] Error fetching recently released ${type}:`, err?.message || err)
      const stale = readTmdbListCache(cacheKey, `recently released ${type}`, true)
      return stale && stale.length > 0 ? stale : []
    }
  })
}

export async function fetchUpcoming(type: 'movie' | 'series', forceRefresh = false): Promise<any[]> {
  const cacheKey = `upcoming:v10:${type}`
  if (!forceRefresh) {
    const cached = readTmdbListCache(cacheKey, `upcoming ${type}`)
    if (cached && cached.length > 0) return cached
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) {
    console.warn(`[TMDB] TMDB_API_KEY is not set — skipping upcoming ${type} fetch`)
    return []
  }

  return withInFlightDeduplication(`upcoming:${type}:${Boolean(forceRefresh)}`, async () => {
    try {
      if (!cachedTmdbIp) {
        await resolveDnsDoH('api.themoviedb.org')
      }

      const today = new Date()
      const tomorrow = new Date(today)
      tomorrow.setDate(tomorrow.getDate() + 1)

      const futureDate = new Date(today)
      futureDate.setDate(futureDate.getDate() + 365) // 1 year horizon for anticipated upcoming releases

      const tomorrowStr = formatTmdbDate(tomorrow)
      const futureStr = formatTmdbDate(futureDate)

      // ─── 1. Load & Prune Existing Cached Baseline ───
      // Outdated items (release_date < tomorrowStr, i.e. released today or in the past) are pruned!
      const existingCached = readTmdbListCache(cacheKey, `upcoming ${type}`, true) || []
      const baselineValidMap = new Map<number, any>()
      for (const item of existingCached) {
        if (!item) continue
        const id = Number(item.id || item.tmdb_id)
        if (!id) continue
        const releaseDate = item.release_date || item.first_air_date
        if (releaseDate && String(releaseDate).substring(0, 10) >= tomorrowStr) {
          baselineValidMap.set(id, item)
        }
      }

      const candidatesMap = new Map<number, { item: any, sources: Set<string> }>()
      const registerItems = (items: any[], sourceTag: string, allowAiringCheck = false) => {
        if (!Array.isArray(items)) return
        for (const item of items) {
          if (!item?.id || item.adult) continue
          const releaseDate = item.release_date || item.first_air_date
          const isFutureDate = Boolean(releaseDate && String(releaseDate).substring(0, 10) >= tomorrowStr)

          // For series with an upcoming season/episode query (allowAiringCheck),
          // the series might have an older first_air_date, but its next season/episode airs in the future window.
          if (!isFutureDate && !allowAiringCheck) continue

          const existing = candidatesMap.get(item.id)
          if (existing) {
            existing.sources.add(sourceTag)
            if ((item.popularity || 0) > (existing.item.popularity || 0)) {
              existing.item = { ...item, _checkNextAiring: existing.item._checkNextAiring && !isFutureDate }
            }
          } else {
            candidatesMap.set(item.id, {
              item: { ...item, _checkNextAiring: !isFutureDate },
              sources: new Set([sourceTag])
            })
          }
        }
      }

      const fetchTasks: Array<Promise<void>> = []

      if (type === 'movie') {
        // Stream 1: TMDB's editorially verified upcoming theatrical schedule (US & Global)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/movie/upcoming?api_key=${apiKey}&region=US&page=1`, apiKey, 'upcoming theatrical US')
            .then(data => registerItems(data?.results, 'upcoming_theatrical'))
            .catch(() => {})
        )

        // Stream 2: TMDB's editorially verified upcoming theatrical schedule (India)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/movie/upcoming?api_key=${apiKey}&region=IN&page=1`, apiKey, 'upcoming theatrical India')
            .then(data => registerItems(data?.results, 'upcoming_theatrical'))
            .catch(() => {})
        )

        // Stream 3: Trending movies that are scheduled for upcoming release
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/trending/movie/week?api_key=${apiKey}`, apiKey, 'upcoming trending movies')
            .then(data => registerItems(data?.results, 'trending'))
            .catch(() => {})
        )

        // Stream 4: High-popularity upcoming blockbuster discover (Page 1 & 2)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/movie?api_key=${apiKey}&include_adult=false&language=en-US&page=1&sort_by=popularity.desc&primary_release_date.gte=${tomorrowStr}&primary_release_date.lte=${futureStr}`, apiKey, 'upcoming blockbusters p1')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/movie?api_key=${apiKey}&include_adult=false&language=en-US&page=2&sort_by=popularity.desc&primary_release_date.gte=${tomorrowStr}&primary_release_date.lte=${futureStr}`, apiKey, 'upcoming blockbusters p2')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )

        // Stream 5: Anticipated Indian blockbusters discover by country of origin (Page 1 & 2)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/movie?api_key=${apiKey}&include_adult=false&language=en-US&page=1&sort_by=popularity.desc&with_origin_country=IN&primary_release_date.gte=${tomorrowStr}&primary_release_date.lte=${futureStr}`, apiKey, 'upcoming indian blockbusters p1')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/movie?api_key=${apiKey}&include_adult=false&language=en-US&page=2&sort_by=popularity.desc&with_origin_country=IN&primary_release_date.gte=${tomorrowStr}&primary_release_date.lte=${futureStr}`, apiKey, 'upcoming indian blockbusters p2')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )

        // Stream 6: Anticipated Indian regional languages discover
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/movie?api_key=${apiKey}&include_adult=false&language=en-US&page=1&sort_by=popularity.desc&with_original_language=hi|te|ta|ml|kn&primary_release_date.gte=${tomorrowStr}&primary_release_date.lte=${futureStr}`, apiKey, 'upcoming regional indian blockbusters')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )
      } else {
        // ─── UPCOMING SERIES STREAMS (Strictly authentic upcoming premiere air dates) ───
        // Stream 1: High-popularity upcoming series discover globally (Brand-new series Page 1 & 2)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&page=1&sort_by=popularity.desc&first_air_date.gte=${tomorrowStr}&first_air_date.lte=${futureStr}`, apiKey, 'upcoming series discover p1')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&page=2&sort_by=popularity.desc&first_air_date.gte=${tomorrowStr}&first_air_date.lte=${futureStr}`, apiKey, 'upcoming series discover p2')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )

        // Stream 2: Trending series that have confirmed future premiere dates
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/trending/tv/week?api_key=${apiKey}`, apiKey, 'upcoming trending series')
            .then(data => registerItems(data?.results, 'trending'))
            .catch(() => {})
        )

        // Stream 3: Brand-new upcoming Hindi series discover (Page 1 & 2)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&page=1&sort_by=popularity.desc&with_original_language=hi&first_air_date.gte=${tomorrowStr}&first_air_date.lte=${futureStr}`, apiKey, 'upcoming hindi series debut p1')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&page=2&sort_by=popularity.desc&with_original_language=hi&first_air_date.gte=${tomorrowStr}&first_air_date.lte=${futureStr}`, apiKey, 'upcoming hindi series debut p2')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )

        // Stream 4: Upcoming returning seasons / episodes of popular Hindi series (Panchayat, Mirzapur, Family Man, Farzi, etc.)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&page=1&sort_by=popularity.desc&with_original_language=hi&air_date.gte=${tomorrowStr}&air_date.lte=${futureStr}`, apiKey, 'upcoming hindi series returning p1')
            .then(data => registerItems(data?.results, 'discover', true))
            .catch(() => {})
        )
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&page=2&sort_by=popularity.desc&with_original_language=hi&air_date.gte=${tomorrowStr}&air_date.lte=${futureStr}`, apiKey, 'upcoming hindi series returning p2')
            .then(data => registerItems(data?.results, 'discover', true))
            .catch(() => {})
        )

        // Stream 5: Hindi web series from major Indian OTT networks (Prime, Netflix, Hotstar, SonyLIV, Zee5)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&page=1&sort_by=popularity.desc&with_origin_country=IN&with_original_language=hi&air_date.gte=${tomorrowStr}&air_date.lte=${futureStr}`, apiKey, 'upcoming indian hindi ott series')
            .then(data => registerItems(data?.results, 'ott', true))
            .catch(() => {})
        )

        // Stream 6: Upcoming Indian origin series discover (Page 1 & 2)
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&page=1&sort_by=popularity.desc&with_origin_country=IN&first_air_date.gte=${tomorrowStr}&first_air_date.lte=${futureStr}`, apiKey, 'upcoming indian tv discover p1')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )
        fetchTasks.push(
          fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&include_adult=false&language=en-US&page=2&sort_by=popularity.desc&with_origin_country=IN&first_air_date.gte=${tomorrowStr}&first_air_date.lte=${futureStr}`, apiKey, 'upcoming indian tv discover p2')
            .then(data => registerItems(data?.results, 'discover'))
            .catch(() => {})
        )
      }

      await Promise.all(fetchTasks)

      // Re-inject still-valid upcoming items from baseline pool into candidatesMap
      // This ensures known upcoming releases (e.g. Panchayat, Avengers, Dune) are never lost due to single-query fluctuations
      for (const [id, baseItem] of baselineValidMap.entries()) {
        const existing = candidatesMap.get(id)
        if (existing) {
          existing.sources.add('cached_baseline')
          if (baseItem.topCast && !existing.item.topCast) existing.item.topCast = baseItem.topCast
          if (baseItem.directors && !existing.item.directors) existing.item.directors = baseItem.directors
          if (baseItem.upcoming_season && !existing.item.upcoming_season) existing.item.upcoming_season = baseItem.upcoming_season
        } else {
          candidatesMap.set(id, {
            item: {
              ...baseItem,
              id: Number(baseItem.id || baseItem.tmdb_id),
              first_air_date: baseItem.release_date || baseItem.first_air_date,
              release_date: baseItem.release_date || baseItem.first_air_date
            },
            sources: new Set(['cached_baseline'])
          })
        }
      }

      // For series candidates returned via air_date window (returning seasons),
      // fetch /tv/${id} to resolve authentic next_episode_to_air air_date
      const returningSeriesCandidates = Array.from(candidatesMap.values())
        .filter(cand => type === 'series' && cand.item._checkNextAiring)

      await Promise.all(
        returningSeriesCandidates.map(async ({ item }) => {
          try {
            const details = await fetchCachedTvDetails(item.id, apiKey)
            const nextEp = details?.next_episode_to_air
            if (nextEp?.air_date && String(nextEp.air_date).substring(0, 10) >= tomorrowStr) {
              item.release_date = nextEp.air_date
              item.first_air_date = nextEp.air_date
              if (nextEp.season_number) {
                item.upcoming_season = nextEp.season_number
              }
            } else {
              // Check if baseline had an authentic confirmed future date
              const baseItem = baselineValidMap.get(item.id)
              if (baseItem && baseItem.release_date && String(baseItem.release_date).substring(0, 10) >= tomorrowStr) {
                item.release_date = baseItem.release_date
                item.first_air_date = baseItem.release_date
                if (baseItem.upcoming_season) item.upcoming_season = baseItem.upcoming_season
              } else {
                candidatesMap.delete(item.id)
              }
            }
          } catch {
            const baseItem = baselineValidMap.get(item.id)
            if (baseItem && baseItem.release_date && String(baseItem.release_date).substring(0, 10) >= tomorrowStr) {
              item.release_date = baseItem.release_date
              item.first_air_date = baseItem.release_date
              if (baseItem.upcoming_season) item.upcoming_season = baseItem.upcoming_season
            } else {
              candidatesMap.delete(item.id)
            }
          }
        })
      )

      // Enrich candidates with credits (cast & crew) to unlock marquee recognition
      const indianCandidates = Array.from(candidatesMap.values())
        .filter(cand => isIndianTmdbItem(cand.item) && (!cand.item.topCast || cand.item.topCast.length === 0))
        .slice(0, 40)

      const intlCandidates = Array.from(candidatesMap.values())
        .filter(cand => !isIndianTmdbItem(cand.item) && (!cand.item.topCast || cand.item.topCast.length === 0))
        .slice(0, 30)

      await Promise.all([
        ...indianCandidates.map(async ({ item }) => {
          const { topCast, directors } = await fetchCachedCredits(type === 'series' ? 'tv' : 'movie', item.id, apiKey)
          item.topCast = topCast
          item.directors = directors
        }),
        ...intlCandidates.map(async ({ item }) => {
          const { topCast, directors } = await fetchCachedCredits(type === 'series' ? 'tv' : 'movie', item.id, apiKey)
          item.topCast = topCast
          item.directors = directors
        })
      ])

      // ─── Filter & Score Upcoming Candidates via High-Signal Algo ───
      const indianList: Array<{ item: any, score: number }> = []
      const intlList: Array<{ item: any, score: number }> = []

      for (const [id, { item, sources }] of candidatesMap.entries()) {
        const score = scoreHighSignalRelease(item, sources, 'upcoming', type)
        if (score <= 0) continue // Rejected by noise gate!

        if (type === 'series') {
          const lang = String(item.original_language || '').toLowerCase().trim()
          const isInd = isIndianTmdbItem(item)
          if (isInd) {
            // Strictly Hindi only for upcoming series, discarding other regional languages as requested
            if (lang === 'hi' || (!lang && item.is_indian)) {
              item.origin_country = ['IN']
              item.is_indian = true
              indianList.push({ item, score })
            }
          } else {
            intlList.push({ item, score })
          }
        } else {
          if (isIndianTmdbItem(item)) {
            item.origin_country = ['IN']
            item.is_indian = true
            indianList.push({ item, score })
          } else {
            intlList.push({ item, score })
          }
        }
      }

      // Anticipation-Weighted Ranking:
      const calculateUpcomingRank = (cand: { item: any, score: number }) => {
        let rank = cand.score
        const dateStr = cand.item.release_date || cand.item.first_air_date
        if (dateStr) {
          const diffMs = new Date(dateStr).getTime() - Date.now()
          const daysUntil = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)))
          if (daysUntil <= 14) rank += 25       // Imminent release hype
          else if (daysUntil <= 45) rank += 15  // Next in line
          else if (daysUntil <= 90) rank += 5   // In season
          else if (daysUntil > 180) rank -= 15  // Distant horizon
        }
        return rank
      }

      const sortUpcomingGroup = (a: { item: any, score: number }, b: { item: any, score: number }) => {
        const rankDiff = calculateUpcomingRank(b) - calculateUpcomingRank(a)
        if (rankDiff !== 0) return rankDiff
        return Number(a.item.id || 0) - Number(b.item.id || 0)
      }

      const topIndian = indianList.sort(sortUpcomingGroup).slice(0, 25).map(x => x.item)
      const topIntl = intlList.sort(sortUpcomingGroup).slice(0, 25).map(x => x.item)

      // Smart Interleaving: Blend Indian and International upcoming titles
      const blendedList: any[] = []
      const seenIds = new Set<number>()
      const maxCount = Math.max(topIndian.length, topIntl.length)

      for (let i = 0; i < maxCount; i++) {
        if (i < topIndian.length && !seenIds.has(topIndian[i].id)) {
          blendedList.push(topIndian[i])
          seenIds.add(topIndian[i].id)
        }
        if (i < topIntl.length && !seenIds.has(topIntl[i].id)) {
          blendedList.push(topIntl[i])
          seenIds.add(topIntl[i].id)
        }
      }

      // Sort chronologically: closest / earliest upcoming release dates appear first, with deterministic tie-breakers
      blendedList.sort((a: any, b: any) => {
        const dateA = a.release_date || a.first_air_date ? new Date(a.release_date || a.first_air_date).getTime() : Infinity
        const dateB = b.release_date || b.first_air_date ? new Date(b.release_date || b.first_air_date).getTime() : Infinity
        if (dateA !== dateB) return dateA - dateB
        const popDiff = (b.popularity || 0) - (a.popularity || 0)
        if (popDiff !== 0) return popDiff
        return Number(a.id || 0) - Number(b.id || 0)
      })

      const results = blendedList.map((item: any) => {
        const genreName = getGenreNameFromIds(item.genre_ids)
        const isSeriesSeason = type === 'series' && item.upcoming_season
        return {
          id: item.id,
          tmdb_id: item.id,
          title: item.title || item.name,
          overview: item.overview,
          tagline: isSeriesSeason ? `Season ${item.upcoming_season} Premiere` : undefined,
          poster_path: item.poster_path ? (item.poster_path.startsWith('http') ? item.poster_path : `${TMDB_IMG}${item.poster_path}`) : null,
          backdrop_path: item.backdrop_path ? (item.backdrop_path.startsWith('http') ? item.backdrop_path : `${TMDB_BACKDROP}${item.backdrop_path}`) : null,
          logo_path: item.logo_path || null,
          vote_average: item.vote_average,
          release_year: parseInt((item.release_date || item.first_air_date || '').substring(0, 4), 10) || null,
          release_date: item.release_date || item.first_air_date,
          genres: genreName || item.genres || null,
          origin_country: item.origin_country || [],
          original_language: item.original_language || '',
          is_indian: item.is_indian || false,
          popularity: item.popularity || 0,
          type: type,
          isExternal: true
        }
      })

      // ─── Safety Floor: Never overwrite a rich baseline with an impoverished degraded list ───
      if (results.length < 5 && baselineValidMap.size >= 8) {
        console.warn(`[TMDB] Upcoming ${type} fresh fetch returned low count (${results.length}), preserving healthy baseline pool (${baselineValidMap.size} items)`)
        return Array.from(baselineValidMap.values())
      }

      console.log(`[TMDB] Built ${results.length} Top-5% curated upcoming ${type} (${topIndian.length} Indian, ${topIntl.length} Intl)`)
      if (results.length > 0) {
        writeTmdbListCache(cacheKey, `upcoming ${type}`, results)
      }
      return results
    } catch (err: any) {
      console.error(`[TMDB] Error fetching upcoming ${type}:`, err?.message || err)
      const stale = readTmdbListCache(cacheKey, `upcoming ${type}`, true)
      return stale && stale.length > 0 ? stale : []
    }
  })
}

const NEGATIVE_SIDECAR_TTL_MS = 7 * 24 * 60 * 60 * 1000

export function hasCachedTmdbSidecar(
  title: string,
  type: 'movie' | 'series',
  year?: number,
  existingTmdbId?: number
): boolean {
  try {
    const cacheDir = getCacheDir()
    const identityKey = existingTmdbId
      ? `${type}::tmdb:${existingTmdbId}`
      : `${type}::${title.toLowerCase().trim()}::${year || ''}`
    const key = crypto.createHash('sha1').update(identityKey).digest('hex')
    const sidecarPath = path.join(cacheDir, `${key}.json`)
    if (!fs.existsSync(sidecarPath)) return false
    const sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'))
    if (sidecar.tagline === undefined && sidecar.genres === undefined) return false
    if (sidecar.tmdb_id === null && sidecar.cachedAt && Date.now() - Number(sidecar.cachedAt) > NEGATIVE_SIDECAR_TTL_MS) {
      return false
    }
    return true
  } catch {
    return false
  }
}

export async function fetchTmdbMetadata(
  videoId: number,
  title: string,
  type: 'movie' | 'series',
  year?: number,
  existingTmdbId?: number
): Promise<TmdbResult> {
  const empty: TmdbResult = { poster_path: null, backdrop_path: null, overview: null, tagline: null, genres: null, tmdb_id: null, vote_average: null, release_year: null }
  const apiKey = getTmdbApiKey()

  if (!apiKey) {
    console.warn('[TMDB] TMDB_API_KEY is not set — skipping API fetch')
    return empty
  }

  const cacheDir  = getCacheDir()
  const identityKey = existingTmdbId
    ? `${type}::tmdb:${existingTmdbId}`
    : `${type}::${title.toLowerCase().trim()}::${year || ''}`
  const key       = crypto.createHash('sha1').update(identityKey).digest('hex')
  const cachePath = path.join(cacheDir, `${key}.jpg`)
  const backdropCachePath = path.join(cacheDir, `${key}-bg.jpg`)
  const sidecarPath = path.join(cacheDir, `${key}.json`)

  // 1. Cache HIT (Metadata Sidecar)
  if (fs.existsSync(sidecarPath)) {
    console.log(`[TMDB] Cache hit (metadata) for "${title}" ${year ? `(${year})` : ''}`)
    try {
      const sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'))
      
      // Migration: if the sidecar exists but doesn't have tagline/genres,
      // we ignore the cache hit to force a fresh fetch with full details.
      const isExpiredNegative = sidecar.tmdb_id === null && sidecar.cachedAt && (Date.now() - Number(sidecar.cachedAt) > NEGATIVE_SIDECAR_TTL_MS)
      if (isExpiredNegative || (sidecar.tagline === undefined && sidecar.genres === undefined)) {
        console.log(`[TMDB] ${isExpiredNegative ? 'Expired negative cache entry' : 'Old cache entry missing tagline/genres'} — forcing re-fetch for "${title}"`)
        // Fall through to fetch section
      } else {
        const cachedTmdbId = typeof sidecar.tmdb_id === 'number' ? sidecar.tmdb_id : null
        if (existingTmdbId && cachedTmdbId && cachedTmdbId !== existingTmdbId) {
          console.log(`[TMDB] Cache TMDB ID mismatch for "${title}" — expected ${existingTmdbId}, cached ${cachedTmdbId}. Forcing re-fetch.`)
        } else {
          // Case A: Poster exists on disk
          if (fs.existsSync(cachePath)) {
            return {
              poster_path: cachePath,
              backdrop_path: fs.existsSync(backdropCachePath) ? backdropCachePath : null,
              overview: sidecar.overview,
              tagline: sidecar.tagline || null,
              genres: sidecar.genres || null,
              tmdb_id: sidecar.tmdb_id,
              vote_average: sidecar.vote_average || null,
              release_year: sidecar.release_year || null
            }
          }

          // Case B: We already searched and found NO results or NO poster
          // (Verified by the lack of a .jpg file but existence of a .json)
          return {
            poster_path: null,
            backdrop_path: null,
            overview: sidecar.overview,
            tagline: sidecar.tagline || null,
            genres: sidecar.genres || null,
            tmdb_id: sidecar.tmdb_id,
            vote_average: sidecar.vote_average || null,
            release_year: sidecar.release_year || null
          }
        }
      }
    } catch {
      // JSON corrupt? Fall through to fetch
    }
  }

  // 2. Fetch from TMDB using global fetch (available in Electron 29+)
  try {
    const endpoint = type === 'series' ? 'tv' : 'movie'
    const query = encodeURIComponent(title)
    
    // Bypass ISP DNS poisoning by resolving via Cloudflare DoH first
    if (!cachedTmdbIp) {
      await resolveDnsDoH('api.themoviedb.org')
    }

    let tmdb_id: number | null = existingTmdbId || null

    if (!tmdb_id) {
      // Add year to search if available for pinpoint accuracy
      let url = `${TMDB_BASE}/search/${endpoint}?api_key=${apiKey}&query=${query}&language=en-US&page=1`
      if (year) {
        url += type === 'series' ? `&first_air_date_year=${year}` : `&year=${year}`
      }

      console.log(`[TMDB] Fetching search results for "${title}" ${year ? `(${year})` : ''}…`)
      
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 30000)
      let data: any
      try {
        const response = await fetch(url, { 
          signal: controller.signal,
          dispatcher: tmdbDispatcher,
          headers: {
            'User-Agent': 'MyCinema/1.3.0 (Electron/29; Windows)',
            'Accept': 'application/json'
          }
        })

        if (!response.ok) {
          throw new Error(`HTTP ${response.status} for ${url}`)
        }

        data = await response.json() as any
      } finally {
        clearTimeout(timeoutId)
      }

      if (!data.results || data.results.length === 0) {
        console.log(`[TMDB] No results for "${title}" ${year ? `(${year})` : ''}`)
        fs.writeFileSync(sidecarPath, JSON.stringify({ overview: null, tmdb_id: null, tagline: null, genres: null, vote_average: null, release_year: null, cachedAt: Date.now() }))
        return empty
      }

      const searchHit = data.results[0]
      tmdb_id = searchHit.id
    }

    // Now fetch full details to get tagline and genres
    console.log(`[TMDB] Fetching full details for TMDB ID ${tmdb_id}…`)
    const detailsUrl = `${TMDB_BASE}/${endpoint}/${tmdb_id}?api_key=${apiKey}&language=en-US`
    
    const detailsResponse = await fetch(detailsUrl, {
      signal: AbortSignal.timeout(15000),
      dispatcher: tmdbDispatcher,
      headers: {
        'User-Agent': 'MyCinema/1.3.0',
        'Accept': 'application/json'
      }
    })
    
    if (!detailsResponse.ok) {
      throw new Error(`HTTP ${detailsResponse.status} for ${detailsUrl}`)
    }
    
    const hit = await detailsResponse.json() as any
    const remotePosterPath = hit.poster_path
    const remoteBackdropPath = hit.backdrop_path || null
    const overview = hit.overview || null
    const tagline = hit.tagline || null
    const genres = hit.genres ? hit.genres.map((g: any) => g.name).join(', ') : null
    
    // Parse Real Rating & Real Release Year
    const vote_average = typeof hit.vote_average === 'number' ? Number(hit.vote_average.toFixed(1)) : null
    const releaseStr = hit.release_date || hit.first_air_date
    const release_year = releaseStr ? parseInt(releaseStr.substring(0, 4)) : null

    let cachedPoster: string | null = null
    let cachedBackdrop: string | null = null

    // 3. Download poster BEFORE writing sidecar so a transient image failure doesn't poison cache
    if (remotePosterPath) {
      const posterUrl = `${TMDB_IMG}${remotePosterPath}`
      console.log(`[TMDB] Downloading poster for "${title}" from ${remotePosterPath}…`)
      
      try {
        const imgResponse = await fetch(posterUrl, {
          signal: AbortSignal.timeout(15000),
          dispatcher: tmdbDispatcher,
          headers: { 'User-Agent': 'MyCinema/1.3.0' }
        })
        if (imgResponse.ok) {
          const arrayBuffer = await imgResponse.arrayBuffer()
          fs.writeFileSync(cachePath, Buffer.from(arrayBuffer))
          cachedPoster = cachePath
          console.log(`[TMDB] Success! Poster cached for "${title}"`)
        }
      } catch (e: any) { console.error(`[TMDB] Failed to download poster: ${e.message}`) }
    }

    // Download backdrop
    if (remoteBackdropPath) {
      const backdropUrl = `${TMDB_BACKDROP}${remoteBackdropPath}`
      console.log(`[TMDB] Downloading backdrop for "${title}" from ${remoteBackdropPath}…`)
      
      try {
        const bgResponse = await fetch(backdropUrl, {
          signal: AbortSignal.timeout(15000),
          dispatcher: tmdbDispatcher,
          headers: { 'User-Agent': 'MyCinema/1.3.0' }
        })
        if (bgResponse.ok) {
          const arrayBuffer = await bgResponse.arrayBuffer()
          fs.writeFileSync(backdropCachePath, Buffer.from(arrayBuffer))
          cachedBackdrop = backdropCachePath
          console.log(`[TMDB] Success! Backdrop cached for "${title}"`)
        }
      } catch (e: any) { console.error(`[TMDB] Failed to download backdrop: ${e.message}`) }
    }

    // Only write sidecar if there was no remote poster expected OR poster cached successfully
    if (!remotePosterPath || cachedPoster) {
      fs.writeFileSync(sidecarPath, JSON.stringify({ overview, tmdb_id, tagline, genres, vote_average, release_year, cachedAt: Date.now() }))
    }

    return { poster_path: cachedPoster, backdrop_path: cachedBackdrop, overview, tagline, genres, tmdb_id, vote_average, release_year }

  } catch (err: any) {
    if (err?.message?.includes('timeout') || err?.code === 'ECONNRESET' || err?.code === 'ETIMEDOUT' || err?.message?.includes('fetch failed')) {
      clearCachedTmdbIp()
    }
    console.error(`[TMDB] Error for "${title}" ${year ? `(${year})` : ''}:`, err.message)
    return empty
  }
}

/**
 * Lightweight latest-release lookup: ONE /tv/{id} request instead of the full
 * per-season catalog crawl. Used by follow checks/baselines where only the
 * newest released episode matters (50x cheaper on long-runners like SNL).
 */
export async function fetchTmdbLatestReleased(tmdbId: number): Promise<TmdbLatestReleased | null> {
  const normalizedId = Number(tmdbId)
  if (!Number.isFinite(normalizedId) || normalizedId <= 0) return null

  const cached = tmdbLatestReleasedCache.get(normalizedId)
  if (cached && Date.now() - cached.timestamp < TMDB_LATEST_RELEASED_CACHE_TTL) {
    return cached.latest
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) return cached?.latest ?? null

  try {
    if (!cachedTmdbIp) await resolveDnsDoH('api.themoviedb.org')

    const response = await fetch(`${TMDB_BASE}/tv/${normalizedId}?api_key=${apiKey}&language=en-US`, {
      dispatcher: tmdbDispatcher,
      headers: { 'User-Agent': 'MyCinema/1.25.3', 'Accept': 'application/json' },
      signal: AbortSignal.timeout(TMDB_FETCH_TIMEOUT_MS)
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const details = await response.json() as any
    const last = details?.last_episode_to_air
    const seasonNumber = Number(last?.season_number)
    const episodeNumber = Number(last?.episode_number)
    if (!Number.isFinite(seasonNumber) || !Number.isFinite(episodeNumber)) {
      tmdbLatestReleasedCache.set(normalizedId, { latest: null, timestamp: Date.now() })
      return null
    }
    const airDate = typeof last?.air_date === 'string' && last.air_date ? last.air_date : null
    const today = new Date().toISOString().slice(0, 10)
    const latest: TmdbLatestReleased = {
      seasonNumber,
      episodeNumber,
      airDate,
      released: Boolean(airDate && airDate <= today)
    }
    tmdbLatestReleasedCache.set(normalizedId, { latest, timestamp: Date.now() })
    return latest
  } catch (err: any) {
    console.warn(`[TMDB] Latest-release lookup failed for ${normalizedId}: ${err.message}`)
    return cached?.latest ?? null
  }
}

export async function fetchTmdbSeriesCatalog(tmdbId: number): Promise<TmdbSeriesEpisode[]> {
  const normalizedId = Number(tmdbId)
  if (!Number.isFinite(normalizedId) || normalizedId <= 0) return []

  const cached = tmdbSeriesCatalogCache.get(normalizedId)
  if (cached && Date.now() - cached.timestamp < TMDB_SERIES_CATALOG_CACHE_TTL) {
    return cached.episodes
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) return []

  try {
    if (!cachedTmdbIp) await resolveDnsDoH('api.themoviedb.org')

    const request = async (url: string) => {
      const response = await fetch(url, {
        dispatcher: tmdbDispatcher,
        headers: { 'User-Agent': 'MyCinema/1.25.3', 'Accept': 'application/json' },
        signal: AbortSignal.timeout(TMDB_FETCH_TIMEOUT_MS)
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json() as any
    }

    const details = await request(`${TMDB_BASE}/tv/${normalizedId}?api_key=${apiKey}&language=en-US`)
    const seasonNumbers: number[] = (Array.isArray(details.seasons) ? details.seasons : [])
      .map((season: any) => Number(season?.season_number))
      .filter((seasonNumber: number) => Number.isFinite(seasonNumber) && seasonNumber > 0)

    const seasonResults = await Promise.allSettled(seasonNumbers.map(seasonNumber => (
      request(`${TMDB_BASE}/tv/${normalizedId}/season/${seasonNumber}?api_key=${apiKey}&language=en-US`)
    )))
    const today = new Date().toISOString().slice(0, 10)
    const episodes: TmdbSeriesEpisode[] = []

    for (const result of seasonResults) {
      if (result.status !== 'fulfilled') continue
      for (const episode of Array.isArray(result.value.episodes) ? result.value.episodes : []) {
        const seasonNumber = Number(episode?.season_number)
        const episodeNumber = Number(episode?.episode_number)
        if (!Number.isFinite(seasonNumber) || !Number.isFinite(episodeNumber)) continue
        const airDate = typeof episode.air_date === 'string' && episode.air_date ? episode.air_date : null
        episodes.push({
          seasonNumber,
          episodeNumber,
          name: String(episode.name || `Episode ${episodeNumber}`),
          overview: episode.overview || null,
          airDate,
          stillPath: episode.still_path ? `${TMDB_IMG}${episode.still_path}` : null,
          released: Boolean(airDate && airDate <= today)
        })
      }
    }

    episodes.sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber)
    tmdbSeriesCatalogCache.set(normalizedId, { episodes, timestamp: Date.now() })
    return episodes
  } catch (err: any) {
    console.warn(`[TMDB] Episode catalog fetch failed for ${normalizedId}: ${err.message}`)
    return cached?.episodes || []
  }
}

export async function fetchTmdbTrailer(params: {
  tmdbId?: number | null
  title: string
  type: 'movie' | 'series'
  year?: number | null
  seasonNumber?: number | null
  preferLatestSeason?: boolean
}): Promise<TmdbTrailer | null> {
  const cacheKey = JSON.stringify({
    tmdbId: params.tmdbId || null,
    title: params.title,
    type: params.type,
    year: params.year || null,
    seasonNumber: params.seasonNumber || null,
    preferLatestSeason: Boolean(params.preferLatestSeason)
  })
  const cachedTrailer = tmdbTrailerCache.get(cacheKey)
  if (cachedTrailer && Date.now() - cachedTrailer.timestamp < TMDB_TRAILER_CACHE_TTL) {
    return cachedTrailer.trailer
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) {
    console.warn('[TMDB] TMDB_API_KEY is not set — skipping trailer fetch')
    return null
  }

  try {
    if (!cachedTmdbIp) {
      await resolveDnsDoH('api.themoviedb.org')
    }

    const endpoint = params.type === 'series' ? 'tv' : 'movie'
    let tmdbId = params.tmdbId || null

    if (!tmdbId) {
      const queryParams = new URLSearchParams({
        api_key: apiKey,
        query: params.title,
        language: 'en-US',
        page: '1'
      })
      if (params.year) {
        queryParams.set(params.type === 'series' ? 'first_air_date_year' : 'year', String(params.year))
      }

      const searchUrl = `${TMDB_BASE}/search/${endpoint}?${queryParams.toString()}`
      const searchResponse = await fetch(searchUrl, {
        signal: AbortSignal.timeout(12000),
        dispatcher: tmdbDispatcher,
        headers: {
          'User-Agent': 'MyCinema/1.16.0',
          'Accept': 'application/json'
        }
      })

      if (!searchResponse.ok) throw new Error(`HTTP ${searchResponse.status}`)
      const searchData = await searchResponse.json() as any
      tmdbId = searchData.results?.[0]?.id || null
    }

    if (!tmdbId) return null

    let tvNetworkNames: string[] = []

    const fetchTvSeasons = async () => {
      if (params.type !== 'series') return []
      try {
        const detailsParams = new URLSearchParams({
          api_key: apiKey,
          language: 'en-US'
        })
        const detailsUrl = `${TMDB_BASE}/tv/${tmdbId}?${detailsParams.toString()}`
        const response = await fetch(detailsUrl, {
          signal: AbortSignal.timeout(12000),
          dispatcher: tmdbDispatcher,
          headers: {
            'User-Agent': 'MyCinema/1.16.0',
            'Accept': 'application/json'
          }
        })

        if (!response.ok) return []
        const data = await response.json() as any
        const today = Date.now()
        tvNetworkNames = (Array.isArray(data.networks) ? data.networks : [])
          .map((network: any) => String(network?.name || '').trim())
          .filter(Boolean)

        return (Array.isArray(data.seasons) ? data.seasons : [])
          .filter((season: any) => {
            if (!season || season.season_number <= 0) return false
            if (season.air_date && new Date(season.air_date).getTime() > today) return false
            return true
          })
          .map((season: any) => Number(season.season_number))
          .filter((seasonNumber: number) => Number.isFinite(seasonNumber))
          .sort((a: number, b: number) => a - b)
      } catch (err: any) {
        console.warn(`[TMDB] Season list fetch failed for "${params.title}": ${err.message}`)
        return []
      }
    }

    const availableSeasons = await fetchTvSeasons()
    const preferredSeason = params.type === 'series'
      ? (params.seasonNumber || (params.preferLatestSeason ? availableSeasons[availableSeasons.length - 1] : null) || null)
      : null

    const fetchVideos = async (language?: string, seasonNumber?: number | null) => {
      const videoParams = new URLSearchParams({ api_key: apiKey })
      if (language) videoParams.set('language', language)
      const seasonPath = params.type === 'series' && seasonNumber ? `/season/${seasonNumber}` : ''
      const videosUrl = `${TMDB_BASE}/${endpoint}/${tmdbId}${seasonPath}/videos?${videoParams.toString()}`
      const response = await fetch(videosUrl, {
        signal: AbortSignal.timeout(12000),
        dispatcher: tmdbDispatcher,
        headers: {
          'User-Agent': 'MyCinema/1.16.0',
          'Accept': 'application/json'
        }
      })

      if (!response.ok) return []
      const data = await response.json() as any
      return Array.isArray(data.results) ? data.results : []
    }

    const searchYoutubeTrailer = async (seasonNumber?: number | null) => {
      const primaryNetwork = tvNetworkNames[0] || ''
      const query = [
        `"${params.title}"`,
        params.type === 'series' && seasonNumber ? `season ${seasonNumber}` : '',
        params.type === 'series' ? primaryNetwork : '',
        'official trailer'
      ].filter(Boolean).join(' ')
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en`

      const exactTitle = normalizeYoutubeMatchText(params.title)
      const normalizedNetworks = tvNetworkNames.map(normalizeYoutubeMatchText).filter(Boolean)
      const isShortOrGenericTitle = exactTitle.length <= 5

      const belongsToRequestedTitle = (name: string, channelName?: string) => {
        const normalizedName = normalizeYoutubeMatchText(name)
        const normalizedChannel = normalizeYoutubeMatchText(channelName || '')
        const seasonPattern = seasonNumber
          ? new RegExp(`\\b(season\\s*${seasonNumber}|s0?${seasonNumber})\\b`)
          : null

        if (isEpisodeSpecificTrailerName(name)) return false
        if (seasonPattern && !seasonPattern.test(normalizedName)) return false
        if (!/\b(trailer|teaser)\b/.test(normalizedName)) return false

        const startsWithTitle = normalizedName === exactTitle || normalizedName.startsWith(`${exactTitle} `)
        const containsTitlePhrase = normalizedName.includes(` ${exactTitle} `)
        const hasNetworkHint = normalizedNetworks.some(network => normalizedName.includes(network))
        const hasTrustedChannel = normalizedNetworks.some(network => normalizedChannel.includes(network)) ||
          /\b(mgm|mgm plus|epix|prime video|amazon prime video|netflix|hbo|max|disney|hulu|apple tv|paramount plus|peacock)\b/.test(normalizedChannel)

        // Short names like "FROM" are too ambiguous unless the result is title-led and from a trusted channel.
        if (isShortOrGenericTitle) {
          return startsWithTitle && (hasTrustedChannel || hasNetworkHint)
        }

        return startsWithTitle || containsTitlePhrase || hasNetworkHint
      }

      try {
        const response = await fetch(searchUrl, {
          signal: AbortSignal.timeout(12000),
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9'
          }
        })

        if (!response.ok) return null

        const html = await response.text()
        const videos = new Map<string, any>()
        const videoRendererPattern = /"videoRenderer":\{"videoId":"([^"]+)".*?"title":\{"runs":\[\{"text":"([^"]+)"/gs
        let match: RegExpExecArray | null

        while ((match = videoRendererPattern.exec(html)) !== null && videos.size < 12) {
          const key = match[1]
          const name = decodeHtmlEntities(match[2])
          const rendererChunk = html.slice(match.index, match.index + 4500)
          const channelMatch = rendererChunk.match(/"ownerText":\{"runs":\[\{"text":"([^"]+)"/)
          const channelName = channelMatch ? decodeHtmlEntities(channelMatch[1]) : ''
          if (!videos.has(key)) {
            videos.set(key, {
              key,
              name,
              channelName,
              site: 'YouTube',
              type: /\bteaser\b/i.test(name) ? 'Teaser' : 'Trailer',
              official: /\bofficial\b/i.test(name),
              iso_639_1: 'en',
              published_at: null
            })
          }
        }

        const candidates = Array.from(videos.values())
          .filter((video: any) => belongsToRequestedTitle(video.name, video.channelName))
          .map((video: any) => ({ video, score: scoreTrailer(video) }))
          .filter(({ score }) => score > 120)
          .sort((a, b) => b.score - a.score)

        for (const candidate of candidates.slice(0, 6)) {
          if (await isYoutubeVideoPlayable(candidate.video.key)) {
            console.log(`[YouTube] Using search fallback trailer "${candidate.video.name}"`)
            return candidate.video
          }
        }
      } catch (err: any) {
        console.warn(`[YouTube] Search fallback failed for "${query}": ${err.message}`)
      }

      return null
    }

    const pickBestVideo = async (seasonNumber?: number | null) => {
      const englishVideos = await fetchVideos('en-US', seasonNumber)
      const allLanguageVideos = await fetchVideos(undefined, seasonNumber)
      const videosByKey = new Map<string, any>()
      for (const video of [...allLanguageVideos, ...englishVideos]) {
        if (video?.key) videosByKey.set(video.key, video)
      }

      const candidates = Array.from(videosByKey.values())
        .filter((video: any) => video.site === 'YouTube' && video.key)
        .filter((video: any) => !isEpisodeSpecificTrailerName(video.name || ''))
        .map((video: any) => ({ video, score: scoreTrailer(video) }))
        .sort((a, b) => b.score - a.score)

      for (const candidate of candidates.slice(0, 8)) {
        const playable = await isYoutubeVideoPlayable(candidate.video.key)
        if (playable) return candidate.video
        console.log(`[YouTube] Skipping blocked/unplayable trailer "${candidate.video.name || candidate.video.key}"`)
      }

      return await searchYoutubeTrailer(seasonNumber)
    }

    const scoreTrailer = (video: any) => {
      const name = String(video.name || '').toLowerCase()
      const type = String(video.type || '').toLowerCase()
      const publishedAt = video.published_at ? new Date(video.published_at).getTime() : 0
      let score = 0

      if (isEpisodeSpecificTrailerName(name)) score -= 300
      if (video.site === 'YouTube' && video.key) score += 100
      if (type === 'trailer') score += 80
      if (type === 'teaser') score -= 70
      if (type === 'clip') score -= 100
      if (video.official) score += 35
      if (video.iso_639_1 === 'en') score += 20

      if (/\bofficial\s+trailer\b/.test(name)) score += 80
      if (/\b(final|main|full|theatrical)\s+trailer\b/.test(name)) score += 55
      if (/\btrailer\b/.test(name)) score += 25
      if (/\bteaser\b|\bpromo\b|\bspot\b|\bannouncement\b|\bdate announcement\b|\bclip\b|\bsneak peek\b|\bsong\b|\blyrical\b|\bbehind the scenes\b|\bfeaturette\b/.test(name)) score -= 120
      if (/\btrailer\s*#?\s*2\b|\bofficial trailer 2\b/.test(name)) score += 10

      // Tiny tiebreaker for recency without letting new teasers beat real trailers.
      score += Math.min(10, publishedAt / 1000 / 60 / 60 / 24 / 365 / 10)

      return score
    }

    let selected = preferredSeason ? await pickBestVideo(preferredSeason) : null
    let selectedSeason = selected ? preferredSeason : null
    let source: TmdbTrailer['source'] = params.type === 'movie' ? 'movie' : 'series'

    if (!selected) {
      selected = await pickBestVideo(null)
      selectedSeason = null
      source = params.type === 'movie' ? 'movie' : 'series'
    } else {
      source = 'season'
    }

    if (!selected && preferredSeason) {
      for (const seasonNumber of [...availableSeasons].reverse()) {
        if (seasonNumber === preferredSeason) continue
        selected = await pickBestVideo(seasonNumber)
        if (selected) {
          selectedSeason = seasonNumber
          source = 'season'
          break
        }
      }
    }

    if (!selected) {
      tmdbTrailerCache.set(cacheKey, { trailer: null, timestamp: Date.now() })
      return null
    }

    const selectedLooksLikeFallback = String(selected.type || '').toLowerCase() !== 'trailer' ||
      /\bteaser\b|\bpromo\b|\bspot\b|\bannouncement\b|\bclip\b/.test(String(selected.name || '').toLowerCase())

    if (selectedLooksLikeFallback) {
      console.log(`[TMDB] No full trailer found for "${params.title}" — using best available video: ${selected.name || selected.type}`)
    }

    const label = source === 'season' && selectedSeason
      ? `Season ${selectedSeason} Trailer`
      : params.type === 'series'
        ? 'Series Trailer'
        : 'Movie Trailer'

    const embedParams = new URLSearchParams({
      autoplay: '1',
      rel: '0',
      modestbranding: '1',
      playsinline: '1',
      origin: YOUTUBE_EMBED_ORIGIN,
      widget_referrer: `${YOUTUBE_EMBED_ORIGIN}/`
    })

    const trailerResult: TmdbTrailer = {
      key: selected.key,
      name: selected.name || 'Official Trailer',
      site: 'YouTube',
      type: selected.type || 'Trailer',
      official: Boolean(selected.official),
      publishedAt: selected.published_at || null,
      thumbnailUrl: `https://img.youtube.com/vi/${selected.key}/hqdefault.jpg`,
      watchUrl: `https://www.youtube.com/watch?v=${selected.key}`,
      embedUrl: `https://www.youtube.com/embed/${selected.key}?${embedParams.toString()}`,
      source,
      label,
      seasonNumber: selectedSeason,
      availableSeasons
    }

    tmdbTrailerCache.set(cacheKey, { trailer: trailerResult, timestamp: Date.now() })
    return trailerResult
  } catch (err: any) {
    console.warn(`[TMDB] Trailer fetch failed for "${params.title}": ${err.message}`)
    return null
  }
}

function cleanProviderName(rawName: string): string {
  if (!rawName) return ''
  let name = rawName.trim()
  name = name.replace(/\s+(with ads|amazon channel|roku premium channel|apple tv channel|apple tv|essential|premium|channel)$/i, '').trim()

  const lower = name.toLowerCase()
  if (lower === 'amazon prime video' || lower === 'amazon video' || lower.includes('prime video')) {
    return 'Prime Video'
  }
  if (lower === 'disney+ hotstar' || lower === 'disney hotstar' || lower === 'jiohotstar') {
    return 'Hotstar'
  }
  if (lower === 'apple tv plus' || lower === 'apple tv+') {
    return 'Apple TV+'
  }
  if (lower === 'hbo max' || lower === 'max') {
    return 'Max'
  }
  if (lower.startsWith('paramount')) {
    return 'Paramount+'
  }
  if (lower.startsWith('peacock')) {
    return 'Peacock'
  }
  if (lower.startsWith('discovery')) {
    return 'Discovery+'
  }
  if (lower.startsWith('lionsgate')) {
    return 'Lionsgate Play'
  }

  return name
}

async function fetchJustWatchDirectOffers(url: string): Promise<Array<{ providerId?: number; providerName: string; targetUrl: string }>> {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      },
      signal: AbortSignal.timeout(4000)
    })
    if (!res.ok) return []
    const html = await res.text()
    const trackingLinks = html.match(/https:\/\/[a-z0-9.-]*justwatch\.com\/a\?[^\s"'>]+/gi) || []
    const offers: Array<{ providerId?: number; providerName: string; targetUrl: string }> = []

    for (const rawLink of trackingLinks) {
      const cleanLink = rawLink.replace(/&amp;/g, '&')
      try {
        const parsed = new URL(cleanLink)
        const r = parsed.searchParams.get('r')
        const cx = parsed.searchParams.get('cx')
        let cxData: any = null
        if (cx) {
          const decoded = Buffer.from(cx, 'base64').toString('utf8')
          const json = JSON.parse(decoded)
          const checkout = json.data?.find((d: any) => d.schema?.includes('clickout_context'))
          if (checkout) cxData = checkout.data
        }

        const monetizationType = cxData?.monetizationType || ''
        if (monetizationType === 'FLATRATE') {
          const targetUrl = r || cxData?.deepLinkFallback
          if (targetUrl && (targetUrl.startsWith('http://') || targetUrl.startsWith('https://'))) {
            offers.push({
              providerId: cxData?.providerId,
              providerName: cxData?.provider || '',
              targetUrl: targetUrl.replace(/&amp;/g, '&')
            })
          }
        }
      } catch {
        // skip malformed URLs
      }
    }

    // Prioritize direct domain / native platform links over channel add-on offers
    offers.sort((a, b) => {
      const isChannel = (o: { providerName: string; targetUrl: string }) => {
        const name = (o.providerName || '').toLowerCase()
        const target = (o.targetUrl || '').toLowerCase()
        if (name.includes('channel') || name.includes('roku')) return 1
        if (name.includes('paramount') && !target.includes('paramountplus.com')) return 1
        if (name.includes('apple') && !target.includes('apple.com')) return 1
        if (name.includes('peacock') && !target.includes('peacocktv.com')) return 1
        return 0
      }
      return isChannel(a) - isChannel(b)
    })

    return offers
  } catch {
    return []
  }
}

export async function fetchTmdbReleaseInfo(id: number, type: 'movie' | 'series'): Promise<any> {
  const cacheKey = `${type}:${id}`
  const cached = tmdbReleaseInfoCache.get(cacheKey)
  if (cached && Date.now() - cached.timestamp < TMDB_RELEASE_INFO_CACHE_TTL) {
    return cached.data
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) return null

  try {
    const endpoint = type === 'series' ? 'tv' : 'movie'
    const appendExtras = type === 'series'
      ? 'watch/providers,content_ratings,credits,aggregate_credits,videos,images'
      : 'watch/providers,release_dates,credits,videos,images'
    const url = `${TMDB_BASE}/${endpoint}/${id}?api_key=${apiKey}&append_to_response=${appendExtras}&include_image_language=en,null`
    
    if (!cachedTmdbIp) {
      await resolveDnsDoH('api.themoviedb.org')
    }

    const response = await fetch(url, {
      dispatcher: tmdbDispatcher,
      signal: AbortSignal.timeout(30000),
      headers: {
        'User-Agent': 'MyCinema/1.3.0',
        'Accept': 'application/json'
      }
    })

    if (!response.ok) return null
    const data = await response.json() as any
    const rawAggCast = type === 'series' && Array.isArray(data.aggregate_credits?.cast) && data.aggregate_credits.cast.length > 0
      ? data.aggregate_credits.cast
      : null
    const castSource = rawAggCast || (Array.isArray(data.credits?.cast) ? data.credits.cast : [])
    const cast = castSource
      .filter((person: any) => person?.id && person?.name)
      .slice(0, 30)
      .map((person: any) => ({
        id: person.id,
        name: person.name,
        character: rawAggCast
          ? (person.roles?.[0]?.character || null)
          : (person.character || null),
        episodeCount: rawAggCast && typeof person.total_episode_count === 'number'
          ? person.total_episode_count
          : null,
        profilePath: person.profile_path ? `https://image.tmdb.org/t/p/w185${person.profile_path}` : null
      }))

    const crewJobPriority: Record<string, number> = {
      'Director': 1,
      'Creator': 2,
      'Screenplay': 3,
      'Writer': 4,
      'Story': 5,
      'Original Music Composer': 6,
      'Music': 7,
      'Director of Photography': 8,
      'Cinematography': 9,
      'Producer': 10,
      'Executive Producer': 11,
      'Editor': 12
    }
    const rawAggCrew = type === 'series' && Array.isArray(data.aggregate_credits?.crew) && data.aggregate_credits.crew.length > 0
      ? data.aggregate_credits.crew.map((person: any) => ({
          id: person.id,
          name: person.name,
          job: person.jobs?.[0]?.job || null,
          department: person.department || null,
          episodeCount: typeof person.total_episode_count === 'number' ? person.total_episode_count : null,
          profile_path: person.profile_path
        }))
      : null
    const rawCrew: any[] = [
      ...(type === 'series' && Array.isArray(data.created_by)
        ? data.created_by.map((c: any) => ({ ...c, job: 'Creator', department: 'Directing', episodeCount: null }))
        : []),
      ...(rawAggCrew || (Array.isArray(data.credits?.crew) ? data.credits.crew : []))
    ].filter((person: any) => person?.id && person?.name && person?.job)

    rawCrew.sort((a, b) => (crewJobPriority[a.job] ?? 99) - (crewJobPriority[b.job] ?? 99))

    const crewMap = new Map<number, { id: number; name: string; jobs: string[]; department: string | null; episodeCount: number | null; profilePath: string | null }>()
    for (const person of rawCrew) {
      const existing = crewMap.get(person.id)
      const job = String(person.job).trim()
      if (existing) {
        if (job && !existing.jobs.includes(job) && existing.jobs.length < 2) {
          existing.jobs.push(job)
        }
        continue
      }
      if (crewMap.size >= 30) continue
      crewMap.set(person.id, {
        id: person.id,
        name: person.name,
        jobs: job ? [job] : [],
        department: person.department || null,
        episodeCount: typeof person.episodeCount === 'number' ? person.episodeCount : null,
        profilePath: person.profile_path ? `https://image.tmdb.org/t/p/w185${person.profile_path}` : null
      })
    }
    const crew = Array.from(crewMap.values()).map(person => ({
      id: person.id,
      name: person.name,
      job: person.jobs.length > 0 ? person.jobs.join(', ') : null,
      department: person.department,
      episodeCount: person.episodeCount,
      profilePath: person.profilePath
    }))

    const productionCompanies = (Array.isArray(data.production_companies) ? data.production_companies : [])
      .filter((c: any) => c?.id && c?.name)
      .slice(0, 4)
      .map((c: any) => ({
        id: c.id,
        name: c.name,
        logoPath: c.logo_path ? `https://image.tmdb.org/t/p/w185${c.logo_path}` : null
      }))

    const allowedVideoTypes = new Set(['Featurette', 'Behind the Scenes', 'Clip', 'Teaser'])
    const videos = (Array.isArray(data.videos?.results) ? data.videos.results : [])
      .filter((v: any) => v?.site === 'YouTube' && v?.key && v?.name && allowedVideoTypes.has(v.type))
      .slice(0, 6)
      .map((v: any) => ({
        id: String(v.id || v.key),
        key: String(v.key),
        name: String(v.name),
        type: String(v.type),
        site: String(v.site)
      }))

    // Prefer a locally relevant certification (IN -> US -> any other region)
    // for both movies (release_dates) and series (content_ratings).
    let certification: string | null = null
    let certificationRegion: string | null = null
    const preferredRegions = ['IN', 'US']
    if (type === 'movie') {
      const releaseResults = Array.isArray(data.release_dates?.results) ? data.release_dates.results : []
      const orderedRegions = [
        ...preferredRegions.map(code => releaseResults.find((item: any) => item.iso_3166_1 === code)).filter(Boolean),
        ...releaseResults.filter((item: any) => !preferredRegions.includes(item.iso_3166_1))
      ]
      for (const release of orderedRegions) {
        const entries = Array.isArray(release.release_dates) ? release.release_dates : []
        const ratedRelease = entries.find((item: any) => typeof item.certification === 'string' && item.certification.trim())
        if (ratedRelease) {
          certification = ratedRelease.certification.trim()
          certificationRegion = release.iso_3166_1 || null
          break
        }
      }
    } else if (type === 'series') {
      const ratingResults = Array.isArray(data.content_ratings?.results) ? data.content_ratings.results : []
      const orderedRegions = [
        ...preferredRegions.map(code => ratingResults.find((item: any) => item.iso_3166_1 === code)).filter(Boolean),
        ...ratingResults.filter((item: any) => !preferredRegions.includes(item.iso_3166_1))
      ]
      for (const entry of orderedRegions) {
        if (typeof entry.rating === 'string' && entry.rating.trim()) {
          certification = entry.rating.trim()
          certificationRegion = entry.iso_3166_1 || null
          break
        }
      }
    }

    let releaseDate = null
    let releaseType: 'theatrical' | 'digital' | 'tv' | null = null
    let digitalReleaseDate: string | null = null
    let digitalNote: string | null = null

    if (type === 'movie') {
      releaseDate = data.release_date || null
      const rdResults = data.release_dates?.results || []
      const nowMs = Date.now()
      const isFestivalOrPreviewNote = (note?: string | null) =>
        Boolean(note && /\b(festival|premiere|screening)\b/i.test(note))

      // 1. Check IN, US, or first region for theatrical & actual digital release dates
      const regionRelease = rdResults.find((r: any) => r.iso_3166_1 === 'IN') || rdResults.find((r: any) => r.iso_3166_1 === 'US') || rdResults[0]
      let hasTheatrical = false
      if (regionRelease && Array.isArray(regionRelease.release_dates)) {
        const digital = regionRelease.release_dates.find((d: any) => d.type === 4 && !isFestivalOrPreviewNote(d.note))
        const theatrical = regionRelease.release_dates.find((d: any) => d.type === 3 || d.type === 2)
        if (theatrical) {
          hasTheatrical = true
          releaseType = 'theatrical'
        }
        if (digital?.release_date) {
          digitalReleaseDate = digital.release_date
          digitalNote = digital.note || null
          const dTime = new Date(digital.release_date).getTime()
          if (Number.isFinite(dTime) && dTime <= nowMs) {
            releaseType = 'digital'
          }
        }
      }

      // 2. Scan primary/all regions for Type 4 (Digital) only — never treat Type 5 (Physical/Blu-ray)
      // or future planned digital dates as already-released digital drops.
      for (const r of rdResults) {
        if (!Array.isArray(r.release_dates)) continue
        for (const d of r.release_dates) {
          if (d.type !== 4 || isFestivalOrPreviewNote(d.note) || !d.release_date) continue
          const dTime = new Date(d.release_date).getTime()
          if (!Number.isFinite(dTime)) continue

          if (!digitalReleaseDate) {
            digitalReleaseDate = d.release_date
            if (d.note) digitalNote = d.note
            if (dTime <= nowMs) {
              releaseType = 'digital'
            }
          } else if (dTime <= nowMs) {
            const prevTime = new Date(digitalReleaseDate).getTime()
            if (isNaN(prevTime) || dTime < prevTime || prevTime > nowMs) {
              digitalReleaseDate = d.release_date
              if (d.note) digitalNote = d.note
              releaseType = 'digital'
            }
          }
        }
      }

      if (!releaseType && hasTheatrical) {
        releaseType = 'theatrical'
      }
    } else {
      releaseDate = data.first_air_date || null
      releaseType = 'tv'
    }

    const watchProviders = data['watch/providers']?.results || {}

    // Helper to extract streaming (flatrate, ads, free) and VOD (buy, rent)
    const extractProviders = (regObj: any, sourceRegion?: string) => {
      if (!regObj) return []
      const list: any[] = []
      const streamingGroups = [
        ...(Array.isArray(regObj.flatrate) ? regObj.flatrate : []),
        ...(Array.isArray(regObj.ads) ? regObj.ads : []),
        ...(Array.isArray(regObj.free) ? regObj.free : [])
      ]
      for (const p of streamingGroups) {
        if (p?.provider_name) list.push({ ...p, isStreaming: true, sourceRegion })
      }
      const vodGroups = [
        ...(Array.isArray(regObj.buy) ? regObj.buy : []),
        ...(Array.isArray(regObj.rent) ? regObj.rent : [])
      ]
      for (const p of vodGroups) {
        if (p?.provider_name) list.push({ ...p, isVod: true, sourceRegion })
      }
      return list
    }

    let regionalProviders = watchProviders['IN']
    let region = 'IN'
    let candidateList = extractProviders(regionalProviders, 'IN')

    // If IN doesn't have streaming options, check US
    if (!candidateList.some(p => p.isStreaming)) {
      if (watchProviders['US']) {
        const usList = extractProviders(watchProviders['US'], 'US')
        if (usList.some(p => p.isStreaming)) {
          regionalProviders = watchProviders['US']
          region = 'US'
          candidateList = usList
        }
      }
    }

    // Global major OTT platform sweep:
    // Only sweep confirmed subscription/ad/free streaming (`isStreaming`) across regions —
    // never treat foreign Buy/Rent pre-orders as an OTT drop.
    const GLOBAL_MAJOR_PROVIDERS = [
      'netflix', 'prime video', 'amazon video', 'disney', 'hotstar',
      'apple tv', 'max', 'hbo', 'paramount', 'hulu', 'peacock',
      'zee5', 'jiocinema', 'sonyliv', 'crunchyroll'
    ]

    const globalMatched: any[] = []
    for (const [cCode, cData] of Object.entries<any>(watchProviders)) {
      if (cCode === region) continue
      const cList = extractProviders(cData, cCode)
      for (const p of cList) {
        if (!p.isStreaming) continue
        const clean = cleanProviderName(p.provider_name).toLowerCase()
        if (GLOBAL_MAJOR_PROVIDERS.some(g => clean.includes(g))) {
          globalMatched.push(p)
        }
      }
    }

    const justWatchLink = typeof regionalProviders?.link === 'string' ? regionalProviders.link : null
    const providers: Array<{
      provider_id?: number
      provider_name: string
      logo_path: string
      link?: string | null
      direct_url?: string | null
      isStreaming?: boolean
      isVod?: boolean
      sourceRegion?: string
    }> = []

    const combinedRaw = [...candidateList, ...globalMatched]
    for (const p of combinedRaw) {
      if (!p || !p.provider_name) continue
      const cleaned = cleanProviderName(p.provider_name)
      const norm = cleaned.toLowerCase()

      const existing = providers.find(ep => ep.provider_name.toLowerCase() === norm)
      if (existing) {
        if (p.isStreaming) existing.isStreaming = true
        continue
      }

      providers.push({
        provider_id: p.provider_id,
        provider_name: cleaned,
        logo_path: p.logo_path ? `${TMDB_IMG}${p.logo_path}` : '',
        link: justWatchLink,
        direct_url: null,
        isStreaming: Boolean(p.isStreaming),
        isVod: Boolean(p.isVod),
        sourceRegion: p.sourceRegion
      })
    }

    const originalTitleRaw = type === 'series' ? data.original_name : data.original_title
    const originalTitle = typeof originalTitleRaw === 'string' && originalTitleRaw.trim() ? originalTitleRaw.trim() : null
    const spokenLanguages = (Array.isArray(data.spoken_languages) ? data.spoken_languages : [])
      .map((l: any) => String(l?.english_name || l?.name || '').trim())
      .filter(Boolean)
      .slice(0, 4)

    const networks = type === 'series' && Array.isArray(data.networks)
      ? data.networks
          .filter((n: any) => n?.id && n?.name)
          .slice(0, 3)
          .map((n: any) => ({
            id: n.id,
            name: String(n.name),
            logoPath: n.logo_path ? `https://image.tmdb.org/t/p/w185${n.logo_path}` : null
          }))
      : []

    const nextEpisodeToAir = type === 'series' && data.next_episode_to_air?.air_date
      ? {
          seasonNumber: Number(data.next_episode_to_air.season_number) || 1,
          episodeNumber: Number(data.next_episode_to_air.episode_number) || 1,
          name: typeof data.next_episode_to_air.name === 'string' && data.next_episode_to_air.name.trim()
            ? data.next_episode_to_air.name.trim()
            : null,
          airDate: String(data.next_episode_to_air.air_date)
        }
      : null

    const images = {
      backdrops: (Array.isArray(data.images?.backdrops) ? data.images.backdrops : [])
        .filter((img: any) => img?.file_path)
        .slice(0, 18)
        .map((img: any) => ({
          filePath: String(img.file_path),
          thumbUrl: `https://image.tmdb.org/t/p/w780${img.file_path}`,
          fullUrl: `https://image.tmdb.org/t/p/original${img.file_path}`,
          width: typeof img.width === 'number' ? img.width : undefined,
          height: typeof img.height === 'number' ? img.height : undefined
        })),
      posters: (Array.isArray(data.images?.posters) ? data.images.posters : [])
        .filter((img: any) => img?.file_path)
        .slice(0, 18)
        .map((img: any) => ({
          filePath: String(img.file_path),
          thumbUrl: `https://image.tmdb.org/t/p/w342${img.file_path}`,
          fullUrl: `https://image.tmdb.org/t/p/original${img.file_path}`,
          width: typeof img.width === 'number' ? img.width : undefined,
          height: typeof img.height === 'number' ? img.height : undefined
        }))
    }

    const result = {
      title: data.title || data.name || null,
      originalTitle,
      spokenLanguages,
      imdbId: data.imdb_id || (data.external_ids?.imdb_id) || null,
      releaseDate,
      cast,
      crew,
      certification,
      certificationRegion,
      type: releaseType,
      digitalReleaseDate,
      digitalNote,
      providers,
      justWatchLink,
      region,
      budget: typeof data.budget === 'number' && data.budget > 0 ? data.budget : null,
      revenue: typeof data.revenue === 'number' && data.revenue > 0 ? data.revenue : null,
      status: typeof data.status === 'string' && data.status.trim() ? data.status.trim() : null,
      originalLanguage: typeof data.original_language === 'string' && data.original_language.trim() ? data.original_language.trim().toUpperCase() : null,
      networks,
      nextEpisodeToAir,
      images,
      productionCompanies,
      videos
    }

    tmdbReleaseInfoCache.set(cacheKey, { data: result, timestamp: Date.now() })
    return result
  } catch (err) {
    console.warn(`[TMDB] fetchTmdbReleaseInfo failed for ${id}:`, err)
    return null
  }
}

const tmdbKeywordDiscoverCache = new Map<string, { data: any[]; timestamp: number }>()
const TMDB_KEYWORD_DISCOVER_TTL = 1000 * 60 * 60 * 6 // 6 hours

export async function fetchTmdbDiscoverByKeyword(keyword: string): Promise<any[]> {
  const cleanKw = String(keyword || '').trim().toLowerCase()
  if (!cleanKw) return []

  const cached = tmdbKeywordDiscoverCache.get(cleanKw)
  if (cached && Date.now() - cached.timestamp < TMDB_KEYWORD_DISCOVER_TTL) {
    return cached.data
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) return []

  try {
    if (!cachedTmdbIp) {
      await resolveDnsDoH('api.themoviedb.org')
    }
    const searchUrl = `${TMDB_BASE}/search/keyword?api_key=${apiKey}&query=${encodeURIComponent(cleanKw)}`
    const kwRes = await fetchTmdbJson(searchUrl, apiKey, `search keyword ${cleanKw}`)
    const kwList = Array.isArray(kwRes?.results) ? kwRes.results : []
    const exactMatch = kwList.find((k: any) => String(k?.name || '').toLowerCase() === cleanKw) || kwList[0]
    if (!exactMatch?.id) return []

    const [movieRes, tvRes] = await Promise.all([
      fetchTmdbJson(`${TMDB_BASE}/discover/movie?api_key=${apiKey}&with_keywords=${exactMatch.id}&sort_by=popularity.desc`, apiKey, `discover movie kw ${exactMatch.id}`),
      fetchTmdbJson(`${TMDB_BASE}/discover/tv?api_key=${apiKey}&with_keywords=${exactMatch.id}&sort_by=popularity.desc`, apiKey, `discover tv kw ${exactMatch.id}`)
    ])

    const mapItem = (item: any, mediaType: 'movie' | 'series') => {
      const rawDate = mediaType === 'series' ? item.first_air_date : item.release_date
      const yearNum = rawDate ? parseInt(String(rawDate).slice(0, 4), 10) : NaN
      return {
        id: item.id,
        title: item.title || item.name || 'Untitled',
        mediaType,
        releaseDate: rawDate || null,
        releaseYear: Number.isFinite(yearNum) ? yearNum : undefined,
        posterPath: item.poster_path ? `https://image.tmdb.org/t/p/w342${item.poster_path}` : null,
        backdropPath: item.backdrop_path ? `https://image.tmdb.org/t/p/w780${item.backdrop_path}` : null,
        voteAverage: typeof item.vote_average === 'number' && item.vote_average > 0 ? Number(item.vote_average.toFixed(1)) : undefined,
        overview: item.overview || null,
        _score: (Number(item.popularity) || 0) + (Number(item.vote_count) || 0) * 0.04
      }
    }

    const combined = [
      ...(Array.isArray(movieRes?.results) ? movieRes.results.map((m: any) => mapItem(m, 'movie')) : []),
      ...(Array.isArray(tvRes?.results) ? tvRes.results.map((t: any) => mapItem(t, 'series')) : [])
    ]
      .filter(item => item.id && item.posterPath)
      .sort((a, b) => b._score - a._score)
      .slice(0, 24)
      .map(({ _score, ...rest }) => rest)

    tmdbKeywordDiscoverCache.set(cleanKw, { data: combined, timestamp: Date.now() })
    return combined
  } catch (err) {
    console.warn(`[TMDB] fetchTmdbDiscoverByKeyword failed for "${cleanKw}":`, err)
    return []
  }
}

const tmdbPersonDetailsCache = new Map<number, { data: any; timestamp: number }>()
const TMDB_PERSON_CACHE_TTL = 1000 * 60 * 60 * 6 // 6 hours

export async function fetchTmdbPersonDetails(personId: number): Promise<any | null> {
  if (!personId) return null
  const cached = tmdbPersonDetailsCache.get(personId)
  if (cached && Date.now() - cached.timestamp < TMDB_PERSON_CACHE_TTL) {
    return cached.data
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) return null

  try {
    if (!cachedTmdbIp) {
      await resolveDnsDoH('api.themoviedb.org')
    }
    const url = `${TMDB_BASE}/person/${personId}?api_key=${apiKey}&append_to_response=combined_credits,external_ids`
    const data = await fetchTmdbJson(url, apiKey, `person/${personId}`)
    if (!data || !data.id) return null

    const combinedRaw = [
      ...(Array.isArray(data.combined_credits?.cast) ? data.combined_credits.cast.map((c: any) => ({ ...c, _role: c.character || null })) : []),
      ...(Array.isArray(data.combined_credits?.crew) ? data.combined_credits.crew.map((c: any) => ({ ...c, _role: c.job || null })) : [])
    ]

    const creditMap = new Map<string, any>()
    for (const item of combinedRaw) {
      if (!item?.id || (item.media_type !== 'movie' && item.media_type !== 'tv')) continue
      // Skip talk-show/news appearances that clutter actor filmographies
      if (item.media_type === 'tv' && Array.isArray(item.genre_ids) && (item.genre_ids.includes(10767) || item.genre_ids.includes(10763))) {
        continue
      }
      const key = `${item.media_type}:${item.id}`
      const existing = creditMap.get(key)
      const score = (Number(item.popularity) || 0) + (Number(item.vote_count) || 0) * 0.05
      if (!existing || score > existing._score) {
        const rawDate = item.media_type === 'tv' ? item.first_air_date : item.release_date
        const yearNum = rawDate ? parseInt(String(rawDate).slice(0, 4), 10) : NaN
        creditMap.set(key, {
          id: item.id,
          title: item.title || item.name || 'Untitled',
          mediaType: item.media_type === 'tv' ? 'series' : 'movie',
          role: item._role ? String(item._role).trim() : null,
          releaseDate: rawDate || null,
          releaseYear: Number.isFinite(yearNum) ? yearNum : undefined,
          posterPath: item.poster_path ? `https://image.tmdb.org/t/p/w342${item.poster_path}` : null,
          backdropPath: item.backdrop_path ? `https://image.tmdb.org/t/p/w780${item.backdrop_path}` : null,
          voteAverage: typeof item.vote_average === 'number' && item.vote_average > 0 ? Number(item.vote_average.toFixed(1)) : undefined,
          overview: item.overview || null,
          _score: score
        })
      }
    }

    const knownFor = Array.from(creditMap.values())
      .filter(item => item.posterPath)
      .sort((a, b) => b._score - a._score)
      .slice(0, 24)
      .map(({ _score, ...rest }) => rest)

    const result = {
      id: data.id,
      name: data.name || 'Unknown',
      biography: typeof data.biography === 'string' && data.biography.trim() ? data.biography.trim() : null,
      birthday: data.birthday || null,
      deathday: data.deathday || null,
      placeOfBirth: data.place_of_birth || null,
      knownForDepartment: data.known_for_department || null,
      profilePath: data.profile_path ? `https://image.tmdb.org/t/p/w342${data.profile_path}` : null,
      externalIds: {
        imdbId: data.external_ids?.imdb_id || null,
        instagramId: data.external_ids?.instagram_id || null,
        twitterId: data.external_ids?.twitter_id || null
      },
      knownFor
    }

    tmdbPersonDetailsCache.set(personId, { data: result, timestamp: Date.now() })
    return result
  } catch (err) {
    console.warn(`[TMDB] fetchTmdbPersonDetails failed for ${personId}:`, err)
    return null
  }
}

export async function fetchTmdbKeywords(id: number, type: 'movie' | 'series'): Promise<string[]> {
  const cacheKey = `${type}:${id}`
  const cached = tmdbKeywordsCache.get(cacheKey)
  if (cached && Date.now() - cached.timestamp < TMDB_KEYWORDS_CACHE_TTL) {
    return cached.keywords
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) return []

  try {
    const endpoint = type === 'series' ? 'tv' : 'movie'
    const url = `${TMDB_BASE}/${endpoint}/${id}/keywords?api_key=${apiKey}`
    
    if (!cachedTmdbIp) {
      await resolveDnsDoH('api.themoviedb.org')
    }

    const response = await fetch(url, {
      dispatcher: tmdbDispatcher,
      signal: AbortSignal.timeout(8000),
      headers: {
        'User-Agent': 'MyCinema/1.3.0',
        'Accept': 'application/json'
      }
    })

    if (!response.ok) return []
    const data = await response.json() as any
    const keywordsArray = type === 'series' ? data.results : data.keywords
    if (!Array.isArray(keywordsArray)) return []
    
    const keywords = keywordsArray.map((k: any) => k.name)
    tmdbKeywordsCache.set(cacheKey, { keywords, timestamp: Date.now() })
    return keywords
  } catch (err) {
    console.warn(`[TMDB] fetchTmdbKeywords failed for ${id}:`, err)
    return []
  }
}

export interface TmdbFranchisePart {
  id: number
  title: string
  overview: string | null
  releaseDate: string | null
  releaseYear?: number
  posterPath: string | null
  backdropPath: string | null
  voteAverage?: number
}

export interface TmdbFranchise {
  collectionId: number
  collectionName: string
  overview?: string | null
  backdropPath?: string | null
  posterPath?: string | null
  parts: TmdbFranchisePart[]
}

const tmdbFranchiseCache = new Map<number, { data: TmdbFranchise | null; timestamp: number }>()
const TMDB_FRANCHISE_CACHE_TTL = 1000 * 60 * 60 * 24 // 24 hours

export async function fetchTmdbFranchise(movieId: number): Promise<TmdbFranchise | null> {
  const cached = tmdbFranchiseCache.get(movieId)
  if (cached && Date.now() - cached.timestamp < TMDB_FRANCHISE_CACHE_TTL) {
    return cached.data
  }

  const apiKey = getTmdbApiKey()
  if (!apiKey) return null

  try {
    if (!cachedTmdbIp) {
      await resolveDnsDoH('api.themoviedb.org')
    }

    // Step 1: Query movie to check if it belongs to a collection
    const movieUrl = `${TMDB_BASE}/movie/${movieId}?api_key=${apiKey}&language=en-US`
    const movieRes = await fetch(movieUrl, {
      dispatcher: tmdbDispatcher,
      signal: AbortSignal.timeout(12000),
      headers: {
        'User-Agent': 'MyCinema/1.3.0',
        'Accept': 'application/json'
      }
    })

    if (!movieRes.ok) {
      tmdbFranchiseCache.set(movieId, { data: null, timestamp: Date.now() })
      return null
    }

    const movieData = await movieRes.json() as any
    const collectionInfo = movieData.belongs_to_collection
    if (!collectionInfo || !collectionInfo.id) {
      tmdbFranchiseCache.set(movieId, { data: null, timestamp: Date.now() })
      return null
    }

    // Step 2: Query TMDB Collection to fetch all parts
    const collectionUrl = `${TMDB_BASE}/collection/${collectionInfo.id}?api_key=${apiKey}&language=en-US`
    const collectionRes = await fetch(collectionUrl, {
      dispatcher: tmdbDispatcher,
      signal: AbortSignal.timeout(15000),
      headers: {
        'User-Agent': 'MyCinema/1.3.0',
        'Accept': 'application/json'
      }
    })

    if (!collectionRes.ok) {
      tmdbFranchiseCache.set(movieId, { data: null, timestamp: Date.now() })
      return null
    }

    const collectionData = await collectionRes.json() as any
    const rawParts: any[] = Array.isArray(collectionData.parts) ? collectionData.parts : []
    
    // If there is only 1 part in the collection, no prequel/sequel timeline is needed
    if (rawParts.length <= 1) {
      tmdbFranchiseCache.set(movieId, { data: null, timestamp: Date.now() })
      return null
    }

    const parts: TmdbFranchisePart[] = rawParts.map((p: any) => ({
      id: p.id,
      title: p.title || p.original_title || '',
      overview: p.overview || null,
      releaseDate: p.release_date || null,
      releaseYear: p.release_date ? parseInt(p.release_date.slice(0, 4), 10) || undefined : undefined,
      posterPath: p.poster_path ? `${TMDB_IMG}${p.poster_path}` : null,
      backdropPath: p.backdrop_path ? `${TMDB_ORIGINAL}${p.backdrop_path}` : null,
      voteAverage: typeof p.vote_average === 'number' ? Math.round(p.vote_average * 10) / 10 : undefined
    })).sort((a, b) => {
      if (!a.releaseDate) return 1
      if (!b.releaseDate) return -1
      return a.releaseDate.localeCompare(b.releaseDate)
    })

    const franchise: TmdbFranchise = {
      collectionId: collectionInfo.id,
      collectionName: collectionData.name || collectionInfo.name || 'Franchise',
      overview: collectionData.overview || null,
      backdropPath: collectionData.backdrop_path ? `${TMDB_ORIGINAL}${collectionData.backdrop_path}` : null,
      posterPath: collectionData.poster_path ? `${TMDB_IMG}${collectionData.poster_path}` : null,
      parts
    }

    tmdbFranchiseCache.set(movieId, { data: franchise, timestamp: Date.now() })
    return franchise
  } catch (err) {
    console.warn(`[TMDB] fetchTmdbFranchise failed for ${movieId}:`, err)
    return null
  }
}

export interface TmdbEndScreenContext {
  title: string
  year: number | null
  wikidataId: string | null
  imdbId: string | null
  budget: number
  revenue: number
  director: string | null
  composer: string | null
  collectionName: string | null
}

const tmdbEndScreenContextCache = new Map<string, TmdbEndScreenContext | null>()

export async function fetchTmdbEndScreenContext(
  tmdbId: number,
  type: 'movie' | 'series'
): Promise<TmdbEndScreenContext | null> {
  if (!tmdbId) return null
  const cacheKey = `${type}:${tmdbId}`
  if (tmdbEndScreenContextCache.has(cacheKey)) {
    return tmdbEndScreenContextCache.get(cacheKey) || null
  }
  const apiKey = getTmdbApiKey()
  if (!apiKey) return null

  try {
    if (!cachedTmdbIp) {
      await resolveDnsDoH('api.themoviedb.org')
    }
    const endpoint = type === 'series' ? 'tv' : 'movie'
    const url = `${TMDB_BASE}/${endpoint}/${tmdbId}?api_key=${apiKey}&append_to_response=external_ids,credits`
    const data = await fetchTmdbJson(url, apiKey, `end screen context ${endpoint}/${tmdbId}`)
    if (!data) {
      tmdbEndScreenContextCache.set(cacheKey, null)
      return null
    }

    const rawDate = type === 'series' ? data.first_air_date : data.release_date
    const year = rawDate ? parseInt(String(rawDate).slice(0, 4), 10) || null : null
    const crew: any[] = Array.isArray(data.credits?.crew) ? data.credits.crew : []
    const director =
      type === 'movie'
        ? (crew.find((c) => c.job === 'Director')?.name || null)
        : (Array.isArray(data.created_by) && data.created_by[0]?.name ? data.created_by[0].name : null)
    const composer =
      crew.find((c) => c.job === 'Original Music Composer' || c.job === 'Music')?.name || null

    const ctx: TmdbEndScreenContext = {
      title: String(data.title || data.name || '').trim(),
      year,
      wikidataId: data.external_ids?.wikidata_id || null,
      imdbId: data.external_ids?.imdb_id || null,
      budget: Number(data.budget) || 0,
      revenue: Number(data.revenue) || 0,
      director,
      composer,
      collectionName: data.belongs_to_collection?.name || null,
    }
    tmdbEndScreenContextCache.set(cacheKey, ctx)
    return ctx
  } catch {
    return null
  }
}

