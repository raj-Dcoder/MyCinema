import { XMLParser } from 'fast-xml-parser'
import { net } from 'electron'
import https from 'https'
import dns from 'dns'
import * as focusTube from './focusTube'
import {
  decodeEntities,
  decodeNumericEntities,
  extractWatchPageChannels,
  findBrowseEndpointChannel,
  normalizeAvatarUrl,
  normalizeHandle,
  pickBestThumbnail,
  pickHandle,
  textFromTextContainer,
  unescapeJsString,
  type FtVideoChannel,
} from './focusTubeChannels'

export { normalizeAvatarUrl, type FtVideoChannel }

// ─── Focus Tube: feed network layer ───────────────────────────────────────────
// Everything that talks to YouTube lives here. `focusTube.ts` owns storage; this
// module owns the wire.
//
// What YouTube actually lets us reach without credentials, established by
// probing the live endpoints rather than by assumption:
//
//   1. Channel Atom feed — youtube.com/feeds/videos.xml?channel_id=UC…
//      WORKS. Gives the latest ~15 uploads with title, publish date,
//      description, view count and a 4:3 thumbnail. Advertises
//      `Cache-Control: max-age=900` and sends neither ETag nor Last-Modified, so
//      conditional GET is impossible: we poll on an interval and diff video ids.
//      Notably it does NOT include duration, live state or embeddability.
//
//   2. The RSS feed is also the authority on channel *identity*. It echoes the
//      canonical channel id, so we use it to verify anything scraped from HTML.
//
//   3. The watch page — DOES NOT WORK for what we need. ytInitialPlayerResponse
//      comes back with playabilityStatus "LOGIN_REQUIRED" / "Sign in to confirm
//      you're not a bot" and contains no lengthSeconds, isLiveContent or
//      playableInEmbed. Scraping it for duration is not possible without
//      cookies, so duration is instead learned from the player at watch time.
//
// Consequence: duration, live state and embeddability are NOT known before
// playback. `ft_videos.embeddable` therefore defaults to optimistic (true) and
// the embed itself is treated as the authority — FocusTubePlayer watches for
// YouTube's own error 101/150 and flips the flag if embedding is refused.

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

const FEED_URL = 'https://www.youtube.com/feeds/videos.xml?channel_id='
const PLAYLIST_FEED_URL = 'https://www.youtube.com/feeds/videos.xml?playlist_id='
const CHANNEL_ID_PATTERN = /^UC[\w-]{22}$/
const BARE_ID_PATTERN = /^[\w-]{22}$/
export const PLAYLIST_ID_PATTERN = /^(PL|UU|FL|RD|OLAK5uy_)[\w-]{10,}$/

// YouTube refreshes channel feeds roughly every 15 minutes; polling faster is
// both wasteful and a good way to get rate-limited.
export const FEED_MIN_POLL_MINUTES = 15

// Per-channel fetch concurrency. Deliberately modest.
const POLL_CONCURRENCY = 6

const FETCH_TIMEOUT_MS = 15_000

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: true,
})

/**
 * Performs a GET over Electron's Chromium network stack rather than Node's
 * built-in fetch.
 *
 * This is not a cosmetic choice. Measured side by side against the same URL:
 *
 *   net.fetch  (Chromium) -> 200, 22 KB of Atom feed
 *   fetch      (undici)   -> 500/404, YouTube error page
 *
 * YouTube rejects undici's requests (different TLS/HTTP2 fingerprint) on the
 * feed, Shorts and watch-page endpoints, which silently breaks the whole
 * feature. net.fetch also routes through the app's session, so the user's proxy
 * settings and any YouTube sign-in cookies are honoured.
 *
 * Falls back to global fetch so the module stays testable outside Electron.
 */
function httpGet(url: string, init: RequestInit): Promise<Response> {
  if (net && typeof net.fetch === 'function') {
    return net.fetch(url, init as any) as unknown as Promise<Response>
  }
  return fetch(url, init)
}

// YouTube's edge answers the first request of a fresh Chromium network session
// with 404/500, and the request immediately following a *failed* one is
// typically rejected once as well before succeeding (reproduced: first request
// 500, feed-after-a-timed-out-request 404, same feed immediately after 200).
// The startup poll lands exactly in that window, so a few patient retries are
// the difference between a populated stack and an empty one on first launch.
const FETCH_ATTEMPTS = 4
const RETRY_DELAYS_MS = [700, 2000, 4000]

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function fetchTextOnce(url: string, timeoutMs: number): Promise<{ text: string; finalUrl: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await httpGet(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
    } as RequestInit)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return { text: await response.text(), finalUrl: response.url || url }
  } finally {
    clearTimeout(timer)
  }
}

async function fetchText(url: string, timeoutMs = FETCH_TIMEOUT_MS, attempts = FETCH_ATTEMPTS): Promise<{ text: string; finalUrl: string }> {
  const tries = Math.min(Math.max(Number(attempts) || 1, 1), FETCH_ATTEMPTS)
  let lastError: unknown
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    try {
      return await fetchTextOnce(url, timeoutMs)
    } catch (err) {
      lastError = err
      // Retry 404 as well: on a cold network session YouTube's edge answers the
      // first feed request with 404/500 and serves 200 moments later, so
      // treating 404 as final left first launch with an empty stack. A genuinely
      // missing channel costs two extra requests and ~1.6s, which is far
      // cheaper than silently showing nothing.
      const message = err instanceof Error ? err.message : String(err)
      const status = Number(/HTTP (\d+)/.exec(message)?.[1] ?? 0)
      const retryable = status === 0 || status === 404 || status === 429 || status >= 500
      if (!retryable || attempt === tries) throw err
      console.warn(`[FocusTube] ${url.slice(0, 70)}… ${message} (attempt ${attempt}/${tries}), retrying`)
      await sleep(RETRY_DELAYS_MS[attempt - 1] ?? 1500)
    }
  }
  throw lastError
}

/**
 * Per-call network budget. Background polls keep the patient defaults;
 * interactive search passes fewer attempts + shorter timeouts so the UI fails
 * fast into its fallbacks instead of spinning for a minute.
 */
export interface FetchOptions {
  timeoutMs?: number
  attempts?: number
}

function resolveFetchArgs(opts?: FetchOptions): { timeoutMs: number; attempts: number } {
  return {
    timeoutMs: opts?.timeoutMs ?? FETCH_TIMEOUT_MS,
    attempts: opts?.attempts ?? FETCH_ATTEMPTS,
  }
}

/** XML nodes are either a string, an array (repeated tags) or { '#text': … }. */
function textOf(node: any): string {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return textOf(node[0])
  if (typeof node === 'object' && '#text' in node) return textOf(node['#text'])
  return ''
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === null || value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

function toInt(value: unknown): number | null {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * The Atom feed writes `<yt:channelId>` WITHOUT the leading "UC" (the feed id is
 * `yt:channel:sBjUR…`), so the value cannot be trusted as a channel id on its
 * own. The id we asked for is authoritative.
 */
function normalizeChannelId(value: string, fallback: string): string {
  const trimmed = String(value || '').trim()
  if (CHANNEL_ID_PATTERN.test(trimmed)) return trimmed
  if (BARE_ID_PATTERN.test(trimmed)) return `UC${trimmed}`
  return fallback
}

/** fast-xml-parser decodes named entities but not numeric character refs. */
// ─── Channel feed ─────────────────────────────────────────────────────────────

export interface ParsedFeed {
  channelId: string
  title: string | null
  entries: focusTube.FtFeedEntry[]
}

export function parseChannelFeed(xml: string, fallbackChannelId: string): ParsedFeed {
  let parsed: any
  try {
    parsed = parser.parse(xml)
  } catch {
    return { channelId: fallbackChannelId, title: null, entries: [] }
  }

  const feed = parsed?.feed
  if (!feed) return { channelId: fallbackChannelId, title: null, entries: [] }

  const channelId = normalizeChannelId(textOf(feed['yt:channelId']), fallbackChannelId)
  const feedTitle = textOf(feed.title) || null

  const entries: focusTube.FtFeedEntry[] = []
  for (const entry of asArray<any>(feed.entry)) {
    const videoId = textOf(entry['yt:videoId'])
    if (!videoId) continue

    const group = entry['media:group'] || {}
    const community = group['media:community'] || {}
    const statistics = asArray<any>(community['media:statistics'])[0] || {}

    entries.push({
      videoId,
      channelId: normalizeChannelId(textOf(entry['yt:channelId']), channelId),
      title: decodeNumericEntities(textOf(entry.title) || textOf(group['media:title']) || 'Untitled'),
      publishedAt: textOf(entry.published) || textOf(entry.updated) || new Date().toISOString(),
      views: toInt(statistics['@_views']),
      description: decodeNumericEntities(textOf(group['media:description']) || '') || null,
    })
  }

  return { channelId, title: feedTitle, entries }
}

export async function fetchChannelFeed(channelId: string, opts?: FetchOptions): Promise<ParsedFeed> {
  const id = normalizeChannelId(channelId, channelId)
  const args = resolveFetchArgs(opts)
  const { text } = await fetchText(FEED_URL + encodeURIComponent(id), args.timeoutMs, args.attempts)
  return parseChannelFeed(text, id)
}

/**
 * Returns the video ids currently listed on a channel's Shorts tab. This is the
 * only reliable Shorts signal available to us: the Atom feed has no Shorts flag
 * and watch pages are bot-gated, so duration and page metadata are both out.
 * The tab shows roughly the latest 48 Shorts; anything it lists is positively a
 * Short (the links use /shorts/ playback URLs backed by reelWatchEndpoint).
 */
export async function fetchChannelShorts(channelId: string): Promise<string[]> {
  const id = normalizeChannelId(channelId, channelId)
  const { text } = await fetchText(`https://www.youtube.com/channel/${encodeURIComponent(id)}/shorts`)
  const ids = new Set<string>()
  const pattern = /\/shorts\/([A-Za-z0-9_-]{11})/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    ids.add(match[1])
  }
  return [...ids]
}

// ─── Playlist parsing & fetching ──────────────────────────────────────────────

export function extractPlaylistId(input: string): string | null {
  const trimmed = String(input || '').trim()
  if (!trimmed) return null
  if (PLAYLIST_ID_PATTERN.test(trimmed)) return trimmed
  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    const url = new URL(withProtocol)
    const list = url.searchParams.get('list')
    if (list && PLAYLIST_ID_PATTERN.test(list)) return list
  } catch {}
  const match = trimmed.match(/[?&]list=([A-Za-z0-9_-]+)/)
  if (match && PLAYLIST_ID_PATTERN.test(match[1])) return match[1]
  return null
}

export function sanitizeChannelTitle(title: string | null | undefined): string | null {
  if (!title || typeof title !== 'string') return null
  const cleaned = title.trim()
  if (!cleaned) return null
  if (cleaned.toLowerCase() === 'youtube creator') return null
  if (/\b\d+[\d,.]*\s*[kmb]?\s*views?\b/i.test(cleaned) || /^\d+[\d,.]*\s*views?$/i.test(cleaned) || cleaned.toLowerCase() === 'views') return null
  if (/\b(ago|yesterday|today|streamed)\b/i.test(cleaned)) return null
  return cleaned
}

/**
 * Normalizes and chronologically organizes playlist entries.
 * Prevents videos without an explicit upload timestamp from defaulting to Date.now() (which
 * pushes all playlist items to the top of the user's feed above regular channel videos).
 */
export function resolvePlaylistTimestamps(entries: focusTube.FtFeedEntry[], playlistPublishedAt?: string | null): void {
  if (!entries || entries.length === 0) return

  const now = Date.now()
  const isValidPastDate = (iso: string | null | undefined): boolean => {
    if (!iso) return false
    const ms = Date.parse(iso)
    return Number.isFinite(ms) && ms > 0
  }

  const knownIndices: number[] = []
  for (let i = 0; i < entries.length; i++) {
    if (isValidPastDate(entries[i].publishedAt)) {
      knownIndices.push(i)
    }
  }

  if (knownIndices.length === 0) {
    const baseMs = playlistPublishedAt && isValidPastDate(playlistPublishedAt)
      ? Date.parse(playlistPublishedAt)
      : now - (30 * 86400 * 1000)
    for (let i = 0; i < entries.length; i++) {
      entries[i].publishedAt = new Date(baseMs + (i * 60_000)).toISOString()
    }
    return
  }

  const firstIdx = knownIndices[0]
  const lastIdx = knownIndices[knownIndices.length - 1]
  const firstMs = Date.parse(entries[firstIdx].publishedAt)
  const lastMs = Date.parse(entries[lastIdx].publishedAt)
  const isAscending = firstIdx !== lastIdx ? firstMs <= lastMs : true

  let avgStep = 86400_000 // 1 day default
  if (knownIndices.length > 1) {
    avgStep = Math.max(60_000, Math.round(Math.abs(lastMs - firstMs) / (lastIdx - firstIdx)))
  }

  for (let i = firstIdx - 1; i >= 0; i--) {
    const step = (firstIdx - i) * (isAscending ? -avgStep : avgStep)
    entries[i].publishedAt = new Date(firstMs + step).toISOString()
  }

  for (let k = 0; k < knownIndices.length - 1; k++) {
    const startIdx = knownIndices[k]
    const endIdx = knownIndices[k + 1]
    const diff = endIdx - startIdx
    if (diff > 1) {
      const startMs = Date.parse(entries[startIdx].publishedAt)
      const endMs = Date.parse(entries[endIdx].publishedAt)
      for (let i = startIdx + 1; i < endIdx; i++) {
        const factor = (i - startIdx) / diff
        entries[i].publishedAt = new Date(Math.round(startMs + factor * (endMs - startMs))).toISOString()
      }
    }
  }

  for (let i = lastIdx + 1; i < entries.length; i++) {
    const step = (i - lastIdx) * (isAscending ? avgStep : -avgStep)
    const extrapolatedMs = Math.min(lastMs + step, now - 60_000)
    entries[i].publishedAt = new Date(extrapolatedMs).toISOString()
  }

  for (let i = 1; i < entries.length; i++) {
    const prevMs = Date.parse(entries[i - 1].publishedAt)
    let currMs = Date.parse(entries[i].publishedAt)
    if (isAscending) {
      if (currMs <= prevMs) {
        currMs = prevMs + 60_000
        entries[i].publishedAt = new Date(currMs).toISOString()
      }
    } else {
      if (currMs >= prevMs) {
        currMs = prevMs - 60_000
        entries[i].publishedAt = new Date(currMs).toISOString()
      }
    }
  }
}

export interface ParsedPlaylistFeed {
  playlistId: string
  title: string | null
  channelId: string | null
  channelTitle: string | null
  thumbnailUrl: string | null
  publishedAt?: string | null
  entries: focusTube.FtFeedEntry[]
}

export function parsePlaylistFeed(xml: string, fallbackPlaylistId: string): ParsedPlaylistFeed {
  let parsed: any
  try {
    parsed = parser.parse(xml)
  } catch {
    return { playlistId: fallbackPlaylistId, title: null, channelId: null, channelTitle: null, thumbnailUrl: null, entries: [] }
  }

  const feed = parsed?.feed
  if (!feed) return { playlistId: fallbackPlaylistId, title: null, channelId: null, channelTitle: null, thumbnailUrl: null, entries: [] }

  const playlistId = textOf(feed['yt:playlistId']) || fallbackPlaylistId
  const channelId = normalizeChannelId(textOf(feed['yt:channelId']), '') || null
  const feedTitle = decodeNumericEntities(textOf(feed.title) || '') || null
  const feedChannelTitle = sanitizeChannelTitle(decodeNumericEntities(textOf(feed.author?.name) || '')) || null
  const feedPublished = textOf(feed.published) || textOf(feed.updated) || null

  const entries: focusTube.FtFeedEntry[] = []
  let firstThumbnail: string | null = null

  for (const entry of asArray<any>(feed.entry)) {
    const videoId = textOf(entry['yt:videoId'])
    if (!videoId) continue

    const group = entry['media:group'] || {}
    const community = group['media:community'] || {}
    const statistics = asArray<any>(community['media:statistics'])[0] || {}
    const thumb = textOf(group['media:thumbnail']?.['@_url']) || null
    if (!firstThumbnail && thumb) firstThumbnail = thumb

    const entryChannelId = normalizeChannelId(textOf(entry['yt:channelId']), channelId || 'UCunknown')
    const entryAuthorName = sanitizeChannelTitle(decodeNumericEntities(textOf(entry.author?.name) || ''))
    const entryChannelTitle = entryAuthorName || feedChannelTitle || null

    entries.push({
      videoId,
      channelId: entryChannelId,
      channelTitle: entryChannelTitle,
      title: decodeNumericEntities(textOf(entry.title) || textOf(group['media:title']) || 'Untitled'),
      publishedAt: textOf(entry.published) || textOf(entry.updated) || feedPublished || '',
      views: toInt(statistics['@_views']),
      description: decodeNumericEntities(textOf(group['media:description']) || '') || null,
    })
  }

  resolvePlaylistTimestamps(entries, feedPublished)

  return {
    playlistId,
    title: feedTitle,
    channelId,
    channelTitle: feedChannelTitle,
    thumbnailUrl: firstThumbnail,
    publishedAt: feedPublished,
    entries,
  }
}

export async function fetchPlaylistFeed(playlistId: string, opts?: FetchOptions): Promise<ParsedPlaylistFeed> {
  const args = resolveFetchArgs(opts)
  const { text } = await fetchText(PLAYLIST_FEED_URL + encodeURIComponent(playlistId), args.timeoutMs, args.attempts)
  return parsePlaylistFeed(text, playlistId)
}

export async function fetchPlaylistInnerTube(playlistId: string): Promise<ParsedPlaylistFeed | null> {
  const browseId = playlistId.startsWith('VL') ? playlistId : `VL${playlistId}`
  try {
    const response = await httpGet('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': BROWSER_UA,
        'X-YouTube-Client-Name': '1',
        'X-YouTube-Client-Version': '2.20240410.01.00',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20240410.01.00',
            hl: 'en',
            gl: 'US',
          },
        },
        browseId,
      }),
    } as any)

    if (!response.ok) return null
    const json = (await response.json()) as any
    if (!json || typeof json !== 'object') return null

    const title =
      json.header?.pageHeaderRenderer?.pageTitle ||
      json.header?.playlistHeaderRenderer?.title?.simpleText ||
      json.metadata?.playlistMetadataRenderer?.title ||
      null

    let channelTitle: string | null = null
    let channelId: string | null = null
    let channelAvatarUrl: string | null = null
    const headerStr = JSON.stringify(json.header || {})
    const chMatch = headerStr.match(/"browseId":"(UC[A-Za-z0-9_-]{22})"/)
    if (chMatch) channelId = chMatch[1]

    // Also attempt to get header channel title
    const headerTitle =
      json.header?.playlistHeaderRenderer?.ownerText?.runs?.[0]?.text ||
      json.header?.pageHeaderRenderer?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content ||
      null
    const sanitizedHeaderTitle = sanitizeChannelTitle(headerTitle)
    if (sanitizedHeaderTitle) channelTitle = sanitizedHeaderTitle

    const entries: focusTube.FtFeedEntry[] = []
    const seenVideos = new Set<string>()

    function walk(node: any) {
      if (!node || typeof node !== 'object') return
      if (node.lockupViewModel && node.lockupViewModel.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO') {
        const vm = node.lockupViewModel
        const videoId = vm.contentId
        if (videoId && !seenVideos.has(videoId)) {
          seenVideos.add(videoId)
          const meta = vm.metadata?.lockupMetadataViewModel
          const videoTitle = meta?.title?.content || 'Untitled'
          const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows || []

          const avatarVm = meta?.image?.decoratedAvatarViewModel
          const cAvatar = avatarVm?.avatar?.avatarViewModel?.image?.sources?.[0]?.url || null
          const cId =
            avatarVm?.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint?.browseId ||
            meta?.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint?.browseId ||
            channelId ||
            'UCunknown'

          // Extract channel title from avatar accessibility label (e.g. "Go to channel Coder Army")
          let extractedChannelTitle: string | null = null
          if (typeof avatarVm?.a11yLabel === 'string') {
            const match = avatarVm.a11yLabel.match(/^(?:Go to channel|Visit channel)\s+(.+)$/i)
            if (match) extractedChannelTitle = sanitizeChannelTitle(match[1])
          }

          let views: number | null = null
          let publishedAt: string | null = null

          // Inspect ALL metadata rows and parts
          for (const row of rows) {
            for (const part of row?.metadataParts || []) {
              const txt = part?.text?.content
              if (typeof txt !== 'string' || !txt.trim()) continue
              const trimmed = txt.trim()
              const lower = trimmed.toLowerCase()

              const browseEndpoint = part?.text?.commandRuns?.[0]?.onTap?.innertubeCommand?.browseEndpoint
              if (browseEndpoint?.browseId && !extractedChannelTitle && !lower.includes('view') && !lower.includes('ago')) {
                const sanitized = sanitizeChannelTitle(trimmed)
                if (sanitized) {
                  extractedChannelTitle = sanitized
                  continue
                }
              }

              if (lower.includes('view')) {
                views = parseViewsText(lower)
              } else if (lower.includes('ago') || lower.includes('streamed') || lower.includes('yesterday') || lower.includes('today')) {
                publishedAt = parseRelativeTimeToIso(lower.replace('streamed', '').trim())
              } else if (!extractedChannelTitle && !/^[\s•·|–—-]+$/.test(trimmed) && !lower.includes('subscribed') && !/^\d+:\d+$/.test(trimmed)) {
                const sanitized = sanitizeChannelTitle(trimmed)
                if (sanitized) extractedChannelTitle = sanitized
              }
            }
          }

          const cTitle = sanitizeChannelTitle(extractedChannelTitle) || sanitizeChannelTitle(channelTitle) || null

          if (!channelTitle && cTitle) channelTitle = cTitle
          if (!channelId && cId && cId !== 'UCunknown') channelId = cId
          if (!channelAvatarUrl && cAvatar) channelAvatarUrl = cAvatar

          entries.push({
            videoId,
            channelId: cId,
            channelTitle: cTitle,
            channelAvatarUrl: cAvatar,
            title: videoTitle,
            publishedAt: publishedAt || '',
            views,
            description: null,
          })
        }
      }
      if (node.playlistVideoRenderer) {
        const pvr = node.playlistVideoRenderer
        const videoId = pvr.videoId
        if (videoId && !seenVideos.has(videoId)) {
          seenVideos.add(videoId)
          const videoTitle = pvr.title?.runs?.[0]?.text || pvr.title?.simpleText || 'Untitled'
          const cId = pvr.shortBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId || channelId || 'UCunknown'
          const rawCTitle = pvr.shortBylineText?.runs?.[0]?.text || null
          const cTitle = sanitizeChannelTitle(rawCTitle) || sanitizeChannelTitle(channelTitle) || null
          const cAvatar = pvr.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails?.[0]?.url || null

          if (!channelTitle && cTitle) channelTitle = cTitle
          if (!channelId && cId && cId !== 'UCunknown') channelId = cId
          if (!channelAvatarUrl && cAvatar) channelAvatarUrl = cAvatar

          let views: number | null = null
          if (pvr.videoInfo?.runs) {
            for (const r of pvr.videoInfo.runs) {
              const txt = r.text?.toLowerCase() || ''
              if (txt.includes('view')) views = parseViewsText(txt)
            }
          }

          let publishedAt: string | null = null
          const timeText = pvr.publishedTimeText?.simpleText || pvr.publishedTimeText?.runs?.[0]?.text
          if (timeText) {
            publishedAt = parseRelativeTimeToIso(timeText)
          }

          entries.push({
            videoId,
            channelId: cId,
            channelTitle: cTitle,
            channelAvatarUrl: cAvatar,
            title: videoTitle,
            publishedAt: publishedAt || '',
            views,
            description: null,
          })
        }
      }
      if (Array.isArray(node)) {
        for (const item of node) walk(item)
      } else {
        for (const k of Object.keys(node)) walk(node[k])
      }
    }

    walk(json)
    if (!entries.length) return null

    resolvePlaylistTimestamps(entries)

    // Ensure all entries have valid channel metadata
    for (const e of entries) {
      if (!sanitizeChannelTitle(e.channelTitle) && channelTitle) {
        e.channelTitle = channelTitle
      }
    }

    return {
      playlistId,
      title,
      channelId,
      channelTitle,
      thumbnailUrl: channelAvatarUrl,
      entries,
    }
  } catch {
    return null
  }
}

export async function resolvePlaylist(input: string): Promise<{
  playlistId: string
  title: string
  channelId: string | null
  channelTitle: string | null
  thumbnailUrl: string | null
  url: string
  videoCount?: number
}> {
  const playlistId = extractPlaylistId(input)
  if (!playlistId) throw new Error('That does not look like a valid YouTube playlist URL or ID')

  let feed: ParsedPlaylistFeed
  try {
    feed = await fetchPlaylistFeed(playlistId)
  } catch (err: any) {
    const it = await fetchPlaylistInnerTube(playlistId)
    if (it && it.title) feed = it
    else throw new Error(`Could not load playlist: ${err?.message || 'Not found'}`)
  }

  const url = `https://www.youtube.com/playlist?list=${playlistId}`
  const title = feed.title || 'Untitled Playlist'
  return {
    playlistId,
    title,
    channelId: feed.channelId,
    channelTitle: feed.channelTitle,
    thumbnailUrl: feed.thumbnailUrl,
    url,
    videoCount: feed.entries.length,
  }
}

export async function refreshPlaylistFeed(playlistId: string): Promise<{ playlistId: string; ok: boolean; added: number; error?: string }> {
  const playlist = focusTube.getPlaylist(playlistId)
  if (!playlist) return { playlistId, ok: false, added: 0, error: 'Playlist is no longer in Focus Tube.' }

  try {
    let feed: ParsedPlaylistFeed | null = null
    // Attempt InnerTube fetch to get comprehensive playlist video list (up to 100+ videos)
    try {
      feed = await fetchPlaylistInnerTube(playlist.playlistId)
    } catch {
      // InnerTube failed; fallback to Atom feed
    }

    // Always fetch official Atom feed — it carries exact down-to-the-second upload dates (<published>)
    let atomFeed: ParsedPlaylistFeed | null = null
    try {
      atomFeed = await fetchPlaylistFeed(playlist.playlistId)
    } catch {
      // Ignore if Atom feed fails
    }

    if (atomFeed && atomFeed.entries.length) {
      if (!feed || !feed.entries.length) {
        feed = atomFeed
      } else {
        // Overlay exact upload timestamps, views and channel metadata from Atom feed onto the matching InnerTube entries
        const atomMap = new Map(atomFeed.entries.map((e) => [e.videoId, e]))
        for (const entry of feed.entries) {
          const exact = atomMap.get(entry.videoId)
          if (exact) {
            entry.publishedAt = exact.publishedAt
            if (exact.views && !entry.views) entry.views = exact.views
            if (exact.channelTitle && (!entry.channelTitle || entry.channelTitle === 'YouTube Creator')) {
              entry.channelTitle = exact.channelTitle
            }
            if (exact.channelId && (!entry.channelId || entry.channelId === 'UCunknown')) {
              entry.channelId = exact.channelId
            }
          }
        }
        // Append any Atom entries that InnerTube might not have indexed yet
        const seen = new Set(feed.entries.map((e) => e.videoId))
        for (const a of atomFeed.entries) {
          if (!seen.has(a.videoId)) {
            feed.entries.push(a)
            seen.add(a.videoId)
          }
        }
      }
    }

    if (!feed || !feed.entries.length) {
      return { playlistId, ok: false, added: 0, error: 'No videos found in this playlist' }
    }

    // Resolve & organize timestamps chronologically so playlist videos sort antichronologically
    // alongside other channel videos without clustering at "now".
    resolvePlaylistTimestamps(feed.entries, atomFeed?.publishedAt || feed.publishedAt)

    const canonicalChannelTitle = sanitizeChannelTitle(feed.channelTitle) || sanitizeChannelTitle(atomFeed?.channelTitle) || sanitizeChannelTitle(playlist.channelTitle) || null
    const canonicalChannelId = (feed.channelId && feed.channelId !== 'UCunknown') ? feed.channelId : (atomFeed?.channelId || playlist.channelId || null)

    for (const entry of feed.entries) {
      if (!sanitizeChannelTitle(entry.channelTitle) && canonicalChannelTitle) {
        entry.channelTitle = canonicalChannelTitle
      }
      if ((!entry.channelId || entry.channelId === 'UCunknown') && canonicalChannelId) {
        entry.channelId = canonicalChannelId
      }
    }

    const upsert = focusTube.upsertPlaylistVideos(playlist.playlistId, feed.entries)
    focusTube.setPlaylistLastFetched(playlist.playlistId, null)

    if (upsert.newVideoIds.length > 0) {
      queueDurationEnrichment(upsert.newVideoIds)
    }

    // Ensure all creator channel avatars and titles are resolved
    for (const entry of feed.entries) {
      if (entry.channelId && entry.channelId !== 'UCunknown') {
        const cleanTitle = sanitizeChannelTitle(entry.channelTitle) || canonicalChannelTitle
        focusTube.ensureChannelPlaceholder(entry.channelId, cleanTitle, entry.channelAvatarUrl)
        if (entry.channelAvatarUrl) {
          focusTube.updateChannelAvatar(entry.channelId, entry.channelAvatarUrl)
        }
        const existing = focusTube.getChannel(entry.channelId)
        const isGarbage = !existing?.title || existing.title === 'YouTube Creator' || /\bviews?\b/i.test(existing.title)
        const isBadHandle = !existing?.handle || /^UC[\w-]{21,24}$/i.test(existing.handle.replace(/^@/, ''))
        if (isGarbage || !existing?.avatarUrl || isBadHandle) {
          void refreshChannelAvatar(entry.channelId)
        }
      }
    }

    if ((feed.title && feed.title !== playlist.title) || canonicalChannelTitle || canonicalChannelId) {
      focusTube.upsertPlaylist({
        playlistId: playlist.playlistId,
        title: feed.title || playlist.title,
        channelId: canonicalChannelId || playlist.channelId,
        channelTitle: canonicalChannelTitle || playlist.channelTitle,
        thumbnailUrl: feed.thumbnailUrl || playlist.thumbnailUrl,
        url: playlist.url,
      })
    }

    console.log(`[FocusTube] Playlist "${playlist.title}": +${upsert.inserted} new (${upsert.existing} existing)`)
    return { playlistId, ok: true, added: upsert.inserted }
  } catch (err: any) {
    const message = err?.message || 'Unknown error'
    focusTube.setPlaylistLastFetched(playlist.playlistId, message)
    console.warn(`[FocusTube] Playlist feed failed for "${playlist.title}" (${playlistId}): ${message}`)
    return { playlistId, ok: false, added: 0, error: message }
  }
}

// ─── Channel resolution ───────────────────────────────────────────────────────

export interface ResolvedChannel {
  channelId: string
  title: string
  handle: string | null
  avatarUrl: string | null
  url: string
}

/**
 * Turns whatever the user pasted into a channel. Accepts a bare UC id, a bare
 * name or @handle, a channel/vanity/c/user URL, or even a single video URL (we
 * read the owning channel off the watch page).
 */
export function normalizeChannelInput(input: string): { kind: 'id' | 'url' | 'search'; value: string } {
  const raw = String(input || '').trim().replace(/\s+/g, ' ')
  if (!raw) throw new Error('Enter a channel name, @handle, or URL')

  if (CHANNEL_ID_PATTERN.test(raw)) return { kind: 'id', value: raw }

  // Multi-word names ("Tanmay Bhat") are keyword searches. Previously this
  // threw "does not look like a YouTube channel", dead-ending the Subscribe
  // button whenever live search had no options to offer.
  if (/\s/.test(raw)) return { kind: 'search', value: raw }

  // Bare name or handle typed without punctuation.
  if (/^@?[\w.-]{3,30}$/.test(raw)) {
    return { kind: 'url', value: `https://www.youtube.com/@${raw.replace(/^@/, '')}` }
  }

  const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  let parsed: URL
  try {
    parsed = new URL(withProtocol)
  } catch {
    throw new Error('That does not look like a YouTube channel')
  }

  if (!/(^|\.)youtube\.com$|(^|\.)youtu\.be$/i.test(parsed.hostname)) {
    throw new Error('That does not look like a YouTube channel')
  }
  return { kind: 'url', value: parsed.toString() }
}

function pickChannelIds(html: string, isWatchPage: boolean): string[] {
  const ids: string[] = []
  const push = (value: string | null | undefined) => {
    if (value && CHANNEL_ID_PATTERN.test(value) && !ids.includes(value)) ids.push(value)
  }

  if (isWatchPage) {
    // On a watch page the first "channelId" is the owner. The authoritative
    // markers below also appear and are preferred when present.
    push(html.match(/"channelId":"(UC[\w-]{22})"/)?.[1])
  }

  // On a CHANNEL page these three are unique and correct, whereas a bare
  // "channelId" match belongs to unrelated channels in a shelf — verified
  // against a live channel page, which had 0 correct "channelId" hits.
  push(html.match(/<link[^>]+rel="canonical"[^>]+href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/)?.[1])
  push(html.match(/<meta[^>]+itemprop="identifier"[^>]+content="(UC[\w-]{22})"/)?.[1])
  push(html.match(/"externalId":"(UC[\w-]{22})"/)?.[1])

  if (!isWatchPage) {
    push(html.match(/"channelId":"(UC[\w-]{22})"/)?.[1])
  }
  return ids
}

function pickChannelName(html: string, isWatchPage: boolean): string | null {
  if (isWatchPage) {
    const owner = html.match(/"ownerChannelName":"([^"]+)"/)
    if (owner) return decodeEntities(owner[1])
  }
  const itemprop = html.match(/<meta[^>]+itemprop="name"[^>]+content="([^"]+)"/)
  if (itemprop) return decodeEntities(itemprop[1])
  const og = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/)
  if (og) return decodeEntities(og[1])
  return null
}

function pickAvatar(html: string): string | null {
  const avatar = html.match(/"avatar":\{"thumbnails":\[\{"url":"([^"]+)"/)
  if (avatar) return normalizeAvatarUrl(avatar[1])
  // Newer channel markup nests the avatar under channelThumbnailWithLinkRenderer.
  const linked = html.match(/"channelThumbnailWithLinkRenderer":\{"thumbnail":\{"thumbnails":\[\{"url":"([^"]+)"/)
  if (linked) return normalizeAvatarUrl(linked[1])
  // og:image on a channel page is the channel avatar. On a watch page it is the
  // video thumbnail, so callers must not use it there.
  const og = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/)
  return og ? normalizeAvatarUrl(og[1]) : null
}

/**
 * Resolves a pasted link to a channel and verifies it against the channel's own
 * RSS feed. The feed is the authority: it echoes the canonical channel id and
 * the true channel title, which removes the whole class of "scraped the wrong
 * channel id out of a shelf of recommendations" bugs. If verification fails we
 * still fall back to the best scraped candidate rather than refusing outright.
 */
export async function resolveChannel(input: string, opts?: FetchOptions): Promise<ResolvedChannel> {
  const normalized = normalizeChannelInput(input)
  const args = resolveFetchArgs(opts)

  // Plain names resolve through keyword search: top result wins, verified
  // against its feed when reachable, search metadata otherwise. Subscribing
  // must not fail just because verification did — videos backfill on poll.
  if (normalized.kind === 'search') {
    const options = await searchChannels(normalized.value, 5, opts)
    const top = options[0]
    if (!top) throw new Error(`No channels found for "${String(input).trim()}". Try the @handle or paste the channel URL.`)
    try {
      return await verifyByFeed(top.channelId, { handle: top.handle, avatarUrl: top.avatarUrl }, opts)
    } catch {
      console.warn(`[FocusTube] Feed verify failed for search pick ${top.channelId}; subscribing from search metadata`)
      return {
        channelId: top.channelId,
        title: top.title,
        handle: top.handle,
        avatarUrl: top.avatarUrl,
        url: `https://www.youtube.com/channel/${top.channelId}`,
      }
    }
  }

  if (normalized.kind === 'id') {
    try {
      return await verifyByFeed(normalized.value, {
        handle: null,
        avatarUrl: null,
      }, opts)
    } catch (feedErr) {
      // The feed edge flakes (cold-session 404/500s). Fall back to the channel
      // page for identity; videos backfill on the next poll.
      console.warn(`[FocusTube] Feed verify failed for ${normalized.value}; falling back to page metadata`)
      try {
        const { text } = await fetchText(
          `https://www.youtube.com/channel/${encodeURIComponent(normalized.value)}`,
          args.timeoutMs,
          args.attempts,
        )
        return {
          channelId: normalized.value,
          title: pickChannelName(text, false) || normalized.value,
          handle: pickHandle(text),
          avatarUrl: pickAvatar(text),
          url: `https://www.youtube.com/channel/${normalized.value}`,
        }
      } catch {
        throw feedErr
      }
    }
  }

  const { text, finalUrl } = await fetchText(normalized.value, args.timeoutMs, args.attempts)
  const isWatchPage = /[?&]v=/.test(normalized.value) || /\/watch(\?|$)/.test(normalized.value)
  const scrapedName = pickChannelName(text, isWatchPage)
  const handle = pickHandle(text)
  const avatarUrl = pickAvatar(text)

  const candidates = pickChannelIds(text, isWatchPage)

  // Legacy /c/ and /user/ vanity URLs redirect to /channel/UC…, so the final URL
  // is often the cleanest source of the id.
  const fromRedirect = finalUrl.match(/\/channel\/(UC[\w-]{22})/)
  if (fromRedirect && !candidates.includes(fromRedirect[1])) candidates.unshift(fromRedirect[1])

  if (!candidates.length) {
    throw new Error('Could not find a channel at that link. Try pasting the @handle or the channel URL.')
  }

  for (const candidate of candidates.slice(0, 3)) {
    try {
      return await verifyByFeed(candidate, { handle, avatarUrl }, opts)
    } catch {
      // Wrong candidate — try the next one.
    }
  }

  // Nothing verified. Return the first candidate with scraped metadata so the
  // user can see what would be added and correct it themselves.
  const channelId = candidates[0]
  return {
    channelId,
    title: scrapedName || channelId,
    handle,
    avatarUrl,
    url: `https://www.youtube.com/channel/${channelId}`,
  }
}

/** Confirms a channel id by reading its feed, and prefers the feed's own title. */
async function verifyByFeed(
  channelId: string,
  extra: { handle: string | null; avatarUrl: string | null },
  opts?: FetchOptions,
): Promise<ResolvedChannel> {
  const feed = await fetchChannelFeed(channelId, opts)
  if (!feed.entries.length && !feed.title) {
    throw new Error(`No feed available for ${channelId}`)
  }
  // The feed carries no avatar/handle, and the bare-ID path never scraped a
  // page — so without this the subscribed list shows a blank placeholder logo.
  // One channel-page fetch fills both; failure keeps the feed data.
  let handle = extra.handle
  let avatarUrl = normalizeAvatarUrl(extra.avatarUrl)
  if (!avatarUrl || !handle) {
    try {
      const args = resolveFetchArgs(opts)
      const { text } = await fetchText(
        `https://www.youtube.com/channel/${encodeURIComponent(feed.channelId)}`,
        args.timeoutMs,
        args.attempts,
      )
      if (!avatarUrl) avatarUrl = pickAvatar(text)
      if (!handle) handle = pickHandle(text)
    } catch {
      // Keep feed data; avatar refreshes on the next poll that scrapes it.
    }
  }
  return {
    channelId: feed.channelId,
    title: feed.title || channelId,
    handle,
    avatarUrl,
    url: `https://www.youtube.com/channel/${feed.channelId}`,
  }
}

/** A cheap, always-available probe for a video's channel (no auth, no bot gate). */
export async function fetchOembed(videoId: string): Promise<{ title: string; authorName: string; authorUrl: string } | null> {
  try {
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`
    const { text } = await fetchText(url)
    const data = JSON.parse(text)
    return {
      title: String(data.title || ''),
      authorName: String(data.author_name || ''),
      authorUrl: String(data.author_url || ''),
    }
  } catch {
    return null
  }
}

// ─── Channel search ─────────────────────────────────────────────────────────

export interface FtChannelSearchResult {
  channelId: string
  title: string
  handle: string | null
  avatarUrl: string | null
  subscriberText: string | null
  videoCountText: string | null
  descriptionSnippet: string | null
}

/** `ytInitialData` is a giant JSON blob assigned in a script tag. Extracts it
 * with brace balancing (string-aware, double-quote strings only — tracking
 * single quotes misfires on apostrophes in prose). */
function extractYtInitialData(html: string): any | null {
  const marker = html.indexOf('ytInitialData')
  if (marker < 0) return null
  const start = html.indexOf('{', marker)
  if (start < 0) return null
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i]
    if (inStr) {
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

/** Walks the parsed blob and collects every channelRenderer node. */
function collectChannelRenderers(node: unknown, out: any[], depth = 0): void {
  if (!node || typeof node !== 'object' || depth > 40 || out.length >= 25) return
  if (Array.isArray(node)) {
    for (const item of node) collectChannelRenderers(item, out, depth + 1)
    return
  }
  const record = node as Record<string, unknown>
  if (record.channelRenderer && typeof record.channelRenderer === 'object') {
    out.push(record.channelRenderer)
  }
  for (const key of Object.keys(record)) {
    const value = record[key]
    if (value && typeof value === 'object') collectChannelRenderers(value, out, depth + 1)
  }
}

function parseChannelRenderer(renderer: any): FtChannelSearchResult | null {
  const channelId = typeof renderer?.channelId === 'string' ? renderer.channelId : null
  if (!channelId || !CHANNEL_ID_PATTERN.test(channelId)) return null
  const title = textFromTextContainer(renderer.title) || channelId
  const browse = renderer?.navigationEndpoint?.browseEndpoint
  let handle: string | null = null
  const canonical = typeof browse?.canonicalBaseUrl === 'string' ? browse.canonicalBaseUrl : null
  if (canonical && canonical.startsWith('/@')) handle = canonical.slice(1)
  if (!handle) {
    const byline = textFromTextContainer(renderer.shortBylineText)
    if (byline && byline.startsWith('@')) handle = byline.split(/\s/)[0]
  }
  return {
    channelId,
    title,
    handle,
    avatarUrl: pickBestThumbnail(renderer.thumbnail),
    subscriberText: textFromTextContainer(renderer.subscriberCountText),
    videoCountText: textFromTextContainer(renderer.videoCountText),
    descriptionSnippet: textFromTextContainer(renderer.descriptionSnippet),
  }
}

/** Regex fallback when the JSON blob cannot be parsed: channelRenderer blocks
 * start with the channel id, with title and avatar following within a few KB. */
function fallbackScanChannelRenderers(html: string): FtChannelSearchResult[] {
  const results: FtChannelSearchResult[] = []
  const seen = new Set<string>()
  const headPattern = /"channelRenderer":\{"channelId":"(UC[\w-]{22})"/g
  let head: RegExpExecArray | null
  while ((head = headPattern.exec(html)) !== null && results.length < 10) {
    const channelId = head[1]
    if (seen.has(channelId)) continue
    seen.add(channelId)
    const windowText = html.slice(head.index, head.index + 6000)
    const simpleTitle = windowText.match(/"title":\{"simpleText":"((?:[^"\\]|\\.)*)"\}/)
    const runsTitleMatch: RegExpMatchArray | null = !simpleTitle
      ? windowText.match(/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/)
      : null
    const rawTitle = simpleTitle?.[1] ?? runsTitleMatch?.[1] ?? null
    const avatarMatch = windowText.match(/"thumbnails":\[.*?{"url":"(https?:[^"]+|[^"]*yt3[^"]*)"/)
    const handleMatch = windowText.match(/"canonicalBaseUrl":"\/@([^"]+)"/)
    const subsMatch = windowText.match(/"subscriberCountText":\{"simpleText":"((?:[^"\\]|\\.)*)"\}/)
    results.push({
      channelId,
      title: rawTitle ? decodeEntities(unescapeJsString(rawTitle)) : channelId,
      handle: handleMatch ? `@${handleMatch[1]}` : null,
      avatarUrl: normalizeAvatarUrl(avatarMatch?.[1] ?? null),
      subscriberText: subsMatch?.[1] ? decodeEntities(unescapeJsString(subsMatch[1])) : null,
      videoCountText: null,
      descriptionSnippet: null,
    })
  }
  return results
}

/**
 * Detects YouTube's bot/consent wall on a 200 response. These pages carry no
 * usable search data, so recognizing them lets us skip straight to the
 * Invidious fallback instead of reporting a misleading "no channels found".
 */
function detectSearchBlock(text: string, finalUrl: string): 'consent' | 'bot-check' | null {
  if (/consent\.youtube\.com/i.test(finalUrl || '')) return 'consent'
  if (/not a bot/i.test(text)) return 'bot-check'
  return null
}

/** Scrapes YouTube's own results page (channel filter). Throws on HTTP errors. */
async function searchYouTubeScrape(
  query: string,
  capped: number,
  opts?: FetchOptions,
): Promise<{ results: FtChannelSearchResult[]; blocked: 'consent' | 'bot-check' | null }> {
  const args = resolveFetchArgs(opts)
  const { text, finalUrl } = await fetchText(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAg%3D%3D`,
    args.timeoutMs,
    args.attempts,
  )

  const blocked = detectSearchBlock(text, finalUrl)
  if (blocked) return { results: [], blocked }

  const merged: FtChannelSearchResult[] = []
  const seen = new Set<string>()
  const push = (item: FtChannelSearchResult | null) => {
    if (!item || seen.has(item.channelId) || merged.length >= capped) return
    seen.add(item.channelId)
    merged.push(item)
  }

  const data = extractYtInitialData(text)
  if (data) {
    const renderers: any[] = []
    collectChannelRenderers(data, renderers)
    for (const renderer of renderers) push(parseChannelRenderer(renderer))
  }
  if (!merged.length) {
    for (const item of fallbackScanChannelRenderers(text)) push(item)
  }
  return { results: merged, blocked: null }
}

// Public Invidious instances backing the no-key JSON search fallback AND the
// comments section. Tried in order with a short per-instance timeout — a dead
// instance costs seconds, never the whole feature. The list is intentionally
// redundant: instances come and go, the rotation absorbs that. Verified alive
// 2026-09-30; keep alive-first when editing.
const INVIDIOUS_INSTANCES = [
  'https://invidious.nerdvpn.de',
  'https://invidious.f5.si',
  'https://inv.nadeko.net',
  'https://iv.melmac.space',
]
const INVIDIOUS_TIMEOUT_MS = 7000

function formatCount(value: unknown, word: string): string | null {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n < 0) return null
  const compact = n >= 1_000_000_000
    ? `${(n / 1_000_000_000).toFixed(1)}B`
    : n >= 1_000_000
      ? `${(n / 1_000_000).toFixed(1)}M`
      : n >= 1000
        ? `${(n / 1000).toFixed(1)}K`
        : `${Math.floor(n)}`
  return `${compact.replace(/\.0$/, '')} ${word}${n === 1 ? '' : 's'}`
}

function mapInvidiousChannel(item: any): FtChannelSearchResult | null {
  const channelId = typeof item?.authorId === 'string' ? item.authorId : null
  if (!channelId || !CHANNEL_ID_PATTERN.test(channelId)) return null
  // Thumbnails arrive ascending; the last usable URL is the largest.
  let avatar: string | null = null
  for (const thumb of Array.isArray(item?.authorThumbnails) ? item.authorThumbnails : []) {
    if (typeof thumb?.url === 'string' && thumb.url) avatar = thumb.url
  }
  const author = typeof item?.author === 'string' && item.author.trim() ? item.author.trim() : channelId
  return {
    channelId,
    title: author,
    handle: null,
    avatarUrl: normalizeAvatarUrl(avatar),
    subscriberText: formatCount(item?.subCount, 'subscriber'),
    videoCountText: formatCount(item?.videoCount, 'video'),
    descriptionSnippet:
      typeof item?.description === 'string' && item.description.trim()
        ? item.description.trim().slice(0, 140)
        : null,
  }
}

async function fetchJsonWithFetcher(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  url: string,
  timeoutMs: number,
): Promise<any> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetcher(url, {
      signal: controller.signal,
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    } as RequestInit)
    if (!response.ok) {
      let detail = ''
      try {
        const text = await response.text()
        try {
          const parsed = JSON.parse(text)
          if (typeof parsed?.error === 'string') detail = parsed.error
        } catch {
          detail = text.slice(0, 200)
        }
      } catch { /* body unreadable — status alone will do */ }
      throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ''}`)
    }
    return JSON.parse(await response.text())
  } finally {
    clearTimeout(timer)
  }
}

// Custom DNS (Google/Cloudflare) to bypass ISP blocks — same approach as the
// main-process HTTP helper. Last resort for mirrors whose TLS gets intercepted
// (ERR_CERT_COMMON_NAME_INVALID from an ISP block page): resolving over public
// DNS reaches the real host instead of the hijacked IP.
const publicCommentDns = new dns.Resolver()
try {
  publicCommentDns.setServers(['8.8.8.8', '1.1.1.1'])
} catch { /* keep system DNS */ }

function lookupViaPublicDns(
  hostname: string,
  _options: unknown,
  callback: (err: unknown, address: string, family: number) => void,
): void {
  publicCommentDns.resolve4(hostname, (err, addresses) => {
    if (!err && addresses?.length) {
      callback(null, addresses[0], 4)
      return
    }
    dns.lookup(hostname, (err2, address, family) => callback(err2, String(address || ''), Number(family || 4)))
  })
}

function fetchJsonViaNodeHttps(url: string, timeoutMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    let settled = false
    let req: any = null
    const timer = setTimeout(() => {
      try { req?.destroy() } catch { /* ignore */ }
      if (!settled) {
        settled = true
        reject(new Error('Timed out reaching the comments service'))
      }
    }, timeoutMs)
    const fail = (err: unknown) => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        reject(err)
      }
    }
    try {
      req = https.get(url, {
        lookup: lookupViaPublicDns as any,
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'application/json',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      } as any, (res: any) => {
        const status = Number(res?.statusCode || 0)
        let body = ''
        res.on('data', (chunk: any) => { body += String(chunk) })
        res.on('end', () => {
          clearTimeout(timer)
          if (settled) return
          if (status < 200 || status >= 300) {
            let detail = body.slice(0, 200)
            try {
              const parsed = JSON.parse(body)
              if (typeof parsed?.error === 'string') detail = parsed.error
            } catch { /* keep raw slice */ }
            settled = true
            reject(new Error(`HTTP ${status}${detail ? `: ${detail}` : ''}`))
            return
          }
          try {
            settled = true
            resolve(JSON.parse(body))
          } catch {
            settled = true
            reject(new Error('Unexpected comments response'))
          }
        })
      })
      req.on('error', fail)
    } catch (err) {
      fail(err)
    }
  })
}

async function fetchJson(url: string, timeoutMs: number): Promise<any> {
  try {
    return await fetchJsonWithFetcher(httpGet, url, timeoutMs)
  } catch (chromiumErr) {
    // Chromium's stack (net.fetch) can fail on TLS/proxy quirks that Node's
    // own stack sails through — retry the SAME mirror over undici, then over
    // Node https with public-DNS resolution, before moving to the next mirror.
    try {
      return await fetchJsonWithFetcher(fetch, url, timeoutMs)
    } catch {
      try {
        return await fetchJsonViaNodeHttps(url, Math.max(timeoutMs, 10000))
      } catch {
        throw chromiumErr
      }
    }
  }
}

/** Raw network failures become something a user can act on. Never leaks net:: codes. */
function friendlyCommentsError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err)
  if (/CERT|certificate|SSL|TLS/i.test(message)) {
    return new Error('The comments service is blocked on this network (certificate mismatch). Try a VPN, or open the video on YouTube for comments.')
  }
  if (/abort|timed out|timeout|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|network|fetch failed|HTTP 429|HTTP 5\d\d/i.test(message)) {
    return new Error('Could not reach the comments service. Check your connection and retry.')
  }
  return err instanceof Error ? err : new Error(String(err))
}

/**
 * Channel search through the public Invidious API (no key, stable JSON).
 * Exists so a YouTube-side block on the scraped results page degrades into
 * slightly sparser options instead of a dead search.
 */
export async function searchChannelsInvidious(query: string, limit = 8): Promise<FtChannelSearchResult[]> {
  const capped = Math.min(Math.max(limit, 1), 12)
  let lastError: unknown = new Error('No search mirrors reachable')
  for (const base of INVIDIOUS_INSTANCES) {
    try {
      const data = await fetchJson(
        `${base}/api/v1/search?q=${encodeURIComponent(query)}&type=channel`,
        INVIDIOUS_TIMEOUT_MS,
      )
      if (!Array.isArray(data)) throw new Error('Unexpected search response')
      const out: FtChannelSearchResult[] = []
      const seen = new Set<string>()
      for (const item of data) {
        if (item?.type !== 'channel') continue
        const mapped = mapInvidiousChannel(item)
        if (!mapped || seen.has(mapped.channelId) || out.length >= capped) continue
        seen.add(mapped.channelId)
        out.push(mapped)
      }
      // A valid-but-empty page can be instance staleness; keep looking.
      if (out.length) return out
    } catch (err) {
      lastError = err
    }
  }
  throw lastError
}

/** Technical failure → actionable message. Never leaks bare HTTP codes alone. */
function friendlySearchError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err)
  if (/HTTP 429/.test(message)) {
    return new Error('YouTube is rate-limiting search right now. Wait a minute, or paste the channel URL — that path is more reliable.')
  }
  if (/HTTP 403/.test(message)) {
    return new Error('YouTube refused the search request. Paste the channel URL or @handle instead — that still works.')
  }
  if (/abort|timed out|timeout|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|network|fetch failed/i.test(message)) {
    return new Error('Search timed out. Check your connection and try again, or paste the channel URL.')
  }
  return err instanceof Error ? err : new Error(String(err))
}

/**
 * Searches YouTube for channels by name, handle or keywords and returns the
 * options list (deduped, best first). A bare UC id or a pasted
 * channel/video URL resolves to its single exact channel instead.
 *
 * Resilience design — every layer degrades into the next, so the search only
 * hard-fails when there is genuinely nothing to offer:
 *   1. YouTube results-page scrape + public Invidious API run IN PARALLEL and
 *      merge (YouTube first), so one blocked source never sinks the search.
 *   2. Block/consent pages are detected and treated as "source down", never
 *      misreported as "no channels match".
 *   3. Single-token handles get an exact-resolve pin attempt (best effort).
 *   4. Technical errors are translated into actionable messages.
 */
export async function searchChannels(
  query: string,
  limit = 8,
  opts?: FetchOptions,
): Promise<FtChannelSearchResult[]> {
  const trimmed = String(query || '').trim().replace(/\s+/g, ' ')
  if (!trimmed || trimmed.length < 2) return []
  const capped = Math.min(Math.max(limit, 1), 12)

  // Exact identifiers need no search page: one verified result.
  if (CHANNEL_ID_PATTERN.test(trimmed) || /youtube\.com|youtu\.be/i.test(trimmed)) {
    try {
      const resolved = await resolveChannel(trimmed, opts)
      return [{
        channelId: resolved.channelId,
        title: resolved.title,
        handle: resolved.handle,
        avatarUrl: normalizeAvatarUrl(resolved.avatarUrl),
        subscriberText: null,
        videoCountText: null,
        descriptionSnippet: null,
      }]
    } catch (err) {
      throw friendlySearchError(err)
    }
  }

  // Interactive budget: fail fast into fallbacks instead of spinning through
  // four 15s attempts per request. Background callers can pass their own.
  const interactive: FetchOptions = {
    timeoutMs: opts?.timeoutMs ?? 10_000,
    attempts: opts?.attempts ?? 2,
  }
  const [yt, iv] = await Promise.allSettled([
    searchYouTubeScrape(trimmed, capped, interactive),
    searchChannelsInvidious(trimmed, capped),
  ])

  const merged: FtChannelSearchResult[] = []
  const seen = new Set<string>()
  const push = (item: FtChannelSearchResult | null) => {
    if (!item || seen.has(item.channelId) || merged.length >= capped) return
    seen.add(item.channelId)
    merged.push(item)
  }
  if (yt.status === 'fulfilled') {
    for (const item of yt.value.results) push(item)
  }
  if (iv.status === 'fulfilled') {
    for (const item of iv.value) push(item)
  }
  const blocked = yt.status === 'fulfilled' ? yt.value.blocked : null

  // A single-token name/handle may also be an exact @handle: resolve it and
  // pin it on top so "@mkbhd" finds its channel first, then the alternatives.
  // Single attempt, short timeout — best effort, never delays failure.
  if (/^@?[\w.-]{3,30}$/.test(trimmed)) {
    try {
      const exact = await resolveChannel(trimmed.startsWith('@') ? trimmed : `@${trimmed}`, {
        timeoutMs: 8000,
        attempts: 1,
      })
      if (!seen.has(exact.channelId)) {
        merged.unshift({
          channelId: exact.channelId,
          title: exact.title,
          handle: exact.handle,
          avatarUrl: normalizeAvatarUrl(exact.avatarUrl),
          subscriberText: null,
          videoCountText: null,
          descriptionSnippet: null,
        })
      }
    } catch {
      // Not an exact handle — the scraped options stand on their own.
    }
  }

  if (!merged.length) {
    const youtubeDown = blocked !== null || yt.status === 'rejected'
    const mirrorsDown = iv.status === 'rejected'
    if (youtubeDown && mirrorsDown) {
      const detail = yt.status === 'rejected'
        ? (yt.reason instanceof Error ? yt.reason.message : String(yt.reason))
        : null
      console.warn(`[FocusTube] Channel search fully blocked for "${trimmed.slice(0, 60)}"${detail ? `: ${detail}` : ''}`)
      throw new Error('Search is throttled right now. Paste the channel URL or @handle above and press Subscribe — that path is more reliable.')
    }
    if (youtubeDown) {
      throw new Error('YouTube blocked this search. Try again in a bit, or paste the channel URL — that still works.')
    }
    throw new Error('No channels found for that search. Try the @handle or paste the channel URL.')
  }
  return merged.slice(0, capped)
}

// ─── Comments (keyless, via Invidious mirrors) ───────────────────────────────
// The watch page is bot-gated and there is no YouTube Data API key in the app,
// so top-level comments + replies come from the public Invidious JSON API,
// rotating the same mirrors the channel search already uses. One instance down
// costs a few seconds, never the whole section.
//
// Invidious `GET /api/v1/comments/:id?sort_by=top|new&continuation=…` answers:
//   { comments: [{ author, authorId, authorUrl, authorThumbnails[],
//                  content, published, publishedText, likeCount,
//                  replyCount, replies: { continuation } }],
//     continuation, commentCount }
// or `{ error: "…" }` (e.g. "Comments disabled"). The same endpoint serves
// reply pages when called with a reply continuation.

export interface FtComment {
  commentId: string | null
  author: string
  authorId: string | null
  avatarUrl: string | null
  content: string
  publishedText: string | null
  likeCount: number | null
  replyCount: number
  replyContinuation: string | null
}

export interface FtCommentsResult {
  comments: FtComment[]
  continuation: string | null
  commentCount: number | null
  disabled: boolean
}

function mapInvidiousComment(item: any): FtComment | null {
  if (!item || typeof item !== 'object') return null
  const rawContent = typeof item.content === 'string' ? item.content.trim() : ''
  const author = typeof item.author === 'string' && item.author.trim() ? item.author.trim() : 'Unknown'
  if (!rawContent) return null
  // `content` is plain text but still carries entities (&#39;) on some builds.
  const content = decodeEntities(rawContent)
  // Current builds send `authorThumbnail` (singular string); older ones sent an
  // `authorThumbnails` array. Accept both so avatars don't silently vanish.
  let avatar: string | null = null
  if (typeof item.authorThumbnail === 'string' && item.authorThumbnail) {
    avatar = item.authorThumbnail
  } else {
    for (const thumb of Array.isArray(item.authorThumbnails) ? item.authorThumbnails : []) {
      if (typeof thumb?.url === 'string' && thumb.url) avatar = thumb.url
    }
  }
  const replies = item.replies && typeof item.replies === 'object' ? item.replies : null
  const replyContinuation = replies && typeof replies.continuation === 'string' && replies.continuation
    ? replies.continuation
    : null
  const likeCount = typeof item.likeCount === 'number' && Number.isFinite(item.likeCount) ? item.likeCount : null
  const replyCount = typeof item.replyCount === 'number' && Number.isFinite(item.replyCount)
    ? item.replyCount
    : (typeof replies?.replyCount === 'number' && Number.isFinite(replies.replyCount) ? replies.replyCount : 0)
  return {
    commentId: typeof item.commentId === 'string' ? item.commentId : null,
    author,
    authorId: typeof item.authorId === 'string' ? item.authorId : null,
    avatarUrl: normalizeAvatarUrl(avatar),
    content,
    publishedText: typeof item.publishedText === 'string' && item.publishedText.trim() ? item.publishedText.trim() : null,
    likeCount,
    replyCount,
    replyContinuation,
  }
}

export async function fetchVideoComments(
  videoId: string,
  opts?: { sortBy?: 'top' | 'new'; continuation?: string | null },
): Promise<FtCommentsResult> {
  const id = String(videoId || '').trim()
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) throw new Error('Invalid video id')
  const sortBy = opts?.sortBy === 'new' ? 'new' : 'top'
  const continuation = opts?.continuation ? String(opts.continuation) : null

  let lastError: unknown = new Error('No comment mirrors reachable')
  for (const base of INVIDIOUS_INSTANCES) {
    try {
      const params = new URLSearchParams({ sort_by: sortBy })
      if (continuation) params.set('continuation', continuation)
      const data = await fetchJson(
        `${base}/api/v1/comments/${encodeURIComponent(id)}?${params.toString()}`,
        INVIDIOUS_TIMEOUT_MS,
      )
      if (data && typeof data === 'object' && typeof (data as any).error === 'string') {
        const message = String((data as any).error)
        if (/disabled/i.test(message)) {
          return { comments: [], continuation: null, commentCount: null, disabled: true }
        }
        throw new Error(message)
      }
      const raw = Array.isArray((data as any)?.comments) ? (data as any).comments : []
      const comments: FtComment[] = []
      for (const item of raw) {
        const mapped = mapInvidiousComment(item)
        if (mapped) comments.push(mapped)
      }
      return {
        comments,
        continuation:
          typeof (data as any)?.continuation === 'string' && (data as any).continuation
            ? String((data as any).continuation)
            : null,
        commentCount:
          typeof (data as any)?.commentCount === 'number' && Number.isFinite((data as any).commentCount)
            ? Number((data as any).commentCount)
            : null,
        disabled: false,
      }
    } catch (err) {
      // Disabled-comments failures are definitive (every mirror agrees) — report
      // the state instead of burning through the rotation into a scary error.
      const message = err instanceof Error ? err.message : String(err)
      if (/disabled/i.test(message)) {
        return { comments: [], continuation: null, commentCount: null, disabled: true }
      }
      lastError = err
    }
  }
  console.warn(`[FocusTube] Comments unreachable for ${id}: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
  throw friendlyCommentsError(lastError)
}

// ─── Playback-time reporting ──────────────────────────────────────────────────

/**
 * Records what the player actually observed. The feed cannot tell us duration,
 * so `getDuration` from the embed is the only reliable source — meaning cards
 * learn their runtime the first time a video is played.
 */
export function recordPlaybackObservation(videoId: string, observation: { duration?: number | null; ended?: boolean }): void {
  if (typeof observation.duration === 'number' && observation.duration > 0) {
    focusTube.setVideoEnrichment(videoId, { duration: observation.duration })
  }
  if (observation.ended) {
    focusTube.setVideoSeen(videoId, true)
  }
}

/** Flips the embeddable flag when YouTube itself refuses playback (error 101/150). */
export function markNotEmbeddable(videoId: string): void {
  focusTube.setVideoEnrichment(videoId, { embeddable: false })
  console.warn(`[FocusTube] ${videoId} refused embedding (YouTube error 101/150)`)
}

// ─── Video Duration Enrichment Backfill ─────────────────────────────────────

const durationEnrichQueue = new Set<string>()
let isEnrichingDurations = false
let durationEnrichBroadcastTimer: NodeJS.Timeout | null = null
let onDurationEnrichedCallback: (() => void) | null = null

export function setOnDurationEnrichedCallback(cb: () => void): void {
  onDurationEnrichedCallback = cb
}

export function queueDurationEnrichment(videoIds: string[]): void {
  let added = 0
  for (const id of videoIds) {
    if (typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id.trim())) {
      durationEnrichQueue.add(id.trim())
      added++
    }
  }
  if (added > 0) {
    void processDurationEnrichmentQueue()
  }
}

async function processDurationEnrichmentQueue(): Promise<void> {
  if (isEnrichingDurations || durationEnrichQueue.size === 0) return
  isEnrichingDurations = true

  let updatedCount = 0

  try {
    while (durationEnrichQueue.size > 0) {
      // Process in small batches of 6 videos
      const batch: string[] = []
      for (const id of durationEnrichQueue) {
        batch.push(id)
        durationEnrichQueue.delete(id)
        if (batch.length >= 6) break
      }

      let batchUpdated = 0
      await withConcurrency(batch, 3, async (id) => {
        try {
          const video = focusTube.getVideo(id)
          if (video && typeof video.duration === 'number' && video.duration > 0) {
            return
          }
          const details = await fetchVideoDetails(id)
          if (details?.duration && details.duration > 0) {
            batchUpdated++
            updatedCount++
          }
        } catch {
          // Ignore individual fetch errors
        }
      })

      if (batchUpdated > 0 && onDurationEnrichedCallback) {
        if (durationEnrichBroadcastTimer) clearTimeout(durationEnrichBroadcastTimer)
        durationEnrichBroadcastTimer = setTimeout(() => {
          onDurationEnrichedCallback?.()
        }, 300)
      }

      if (durationEnrichQueue.size > 0) {
        await sleep(150)
      }
    }
  } finally {
    isEnrichingDurations = false
    if (updatedCount > 0 && onDurationEnrichedCallback) {
      onDurationEnrichedCallback()
    }
  }
}

// ─── Avatar backfill ────────────────────────────────────────────────────────

/**
 * Channels subscribed before logos existed (or via a bare ID) sit in the DB
 * with avatar_url NULL and show a letter placeholder forever — nothing ever
 * rewrote them. Refreshes one channel's logo + handle from its channel page.
 * Returns true when an avatar was stored.
 */
export async function refreshChannelAvatar(channelId: string): Promise<boolean> {
  const id = normalizeChannelId(channelId, channelId)
  try {
    const { text } = await fetchText(`https://www.youtube.com/channel/${encodeURIComponent(id)}`)
    const avatarUrl = pickAvatar(text)
    const handle = pickHandle(text)
    const scrapedTitle = sanitizeChannelTitle(pickChannelName(text, false))
    const existing = focusTube.getChannel(id)
    const currentTitle = sanitizeChannelTitle(existing?.title)
    const finalTitle = scrapedTitle || currentTitle || id

    if (!avatarUrl && !handle && !scrapedTitle) return false

    if (existing) {
      focusTube.updateChannelMetadata(id, {
        title: scrapedTitle || null,
        handle: handle || null,
        avatarUrl: avatarUrl || null,
      })
    } else {
      focusTube.ensureChannelPlaceholder(id, finalTitle, avatarUrl, handle)
    }
    return avatarUrl !== null || scrapedTitle !== null || handle !== null
  } catch (err: any) {
    console.warn(`[FocusTube] Channel info refresh failed for ${id}: ${err?.message}`)
    return false
  }
}

/**
 * Backfills logos and clean titles for subscribed channels that are missing an avatar
 * or stuck with placeholder names (e.g. "YouTube Creator" or view count strings).
 */
export async function refreshMissingAvatars(): Promise<{ checked: number; updated: number }> {
  const isGarbage = (t: string | null | undefined) =>
    !t || t === 'YouTube Creator' || /\b\d+[\d,.]*\s*[kmb]?\s*views?\b/i.test(t) || /\bviews?\b/i.test(t) || /\bago\b/i.test(t)
  const isBadHandle = (h: string | null | undefined) =>
    !h || /^UC[\w-]{21,24}$/i.test(h.replace(/^@/, ''))
  const missing = focusTube.listChannels(null, true).filter((c) => !c.avatarUrl || isGarbage(c.title) || isBadHandle(c.handle))
  if (!missing.length) return { checked: 0, updated: 0 }
  const done = await withConcurrency(missing, 3, async (channel) => refreshChannelAvatar(channel.channelId))
  const updated = done.filter(Boolean).length
  console.log(`[FocusTube] Channel metadata backfill: ${updated}/${missing.length} channels updated`)
  return { checked: missing.length, updated }
}

// ─── Polling ──────────────────────────────────────────────────────────────────

export interface PollResult {
  added: number
  channelIds: string[]
  failed: string[]
  playlistIds?: string[]
}

export interface ChannelRefreshResult {
  channelId: string
  ok: boolean
  added: number
  error?: string
}

async function withConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await worker(items[index])
    }
  })

  await Promise.all(runners)
  return results
}

/** Shared feed and Shorts upsert path for polling, imports, and retry. */
export async function refreshChannelFeed(channelId: string): Promise<ChannelRefreshResult> {
  const channel = focusTube.getChannel(channelId)
  if (!channel) return { channelId, ok: false, added: 0, error: 'Channel is no longer in Focus Tube.' }
  try {
    const feed = await fetchChannelFeed(channel.channelId)
    const upsert = focusTube.upsertFeedEntries(channel.channelId, feed.entries)
    focusTube.setChannelLastFetched(channel.channelId, null)

    if (upsert.newVideoIds.length > 0) {
      queueDurationEnrichment(upsert.newVideoIds)
    }

    // The feed is authoritative for a channel's name; this path only runs for
    // newly imported channels or normal refreshes, never review metadata.
    if (feed.title && feed.title !== channel.title) {
      focusTube.upsertChannel({ channelId: channel.channelId, title: feed.title, url: channel.url })
    }

    let shortsMarked = 0
    try {
      const shortIds = await fetchChannelShorts(channel.channelId)
      shortsMarked = focusTube.setVideosShort(shortIds)
    } catch (shortsErr: any) {
      console.warn(`[FocusTube] Shorts tab failed for ${channel.title}: ${shortsErr?.message}`)
    }
    console.log(`[FocusTube] ${channel.title}: +${upsert.inserted} new (${upsert.existing} existing), ${shortsMarked} flagged as Shorts`)
    return { channelId, ok: true, added: upsert.inserted }
  } catch (err: any) {
    const message = err?.message || 'Unknown error'
    focusTube.setChannelLastFetched(channel.channelId, message)
    console.warn(`[FocusTube] Feed failed for ${channel.title} (${channel.channelId}): ${message}`)
    return { channelId, ok: false, added: 0, error: message }
  }
}

/**
 * Refreshes selected channels with bounded concurrency. Feed failures leave the
 * imported channel in place and are reported per channel for retry.
 */
export async function refreshChannels(
  channelIds: string[],
  onProgress?: (progress: { completed: number; total: number; result: ChannelRefreshResult }) => void,
): Promise<{ added: number; failed: string[] }> {
  const ids = [...new Set((channelIds || []).map((id) => String(id || '').trim()).filter(Boolean))]
  let completed = 0
  let added = 0
  const failed: string[] = []
  await withConcurrency(ids, POLL_CONCURRENCY, async (channelId) => {
    const result = await refreshChannelFeed(channelId)
    completed += 1
    added += result.added
    if (!result.ok) failed.push(channelId)
    onProgress?.({ completed, total: ids.length, result })
  })
  return { added, failed }
}

/**
 * Refreshes every due channel and diffs in whatever is new. One channel failing
 * never blocks the others — a dead feed leaves its last_error set and the stack
 * keeps serving whatever was stored before.
 */
export async function pollFeeds(options?: { force?: boolean }): Promise<PollResult> {
  const force = options?.force ?? false
  const dueChannels = focusTube.getChannelsDueForFetch(FEED_MIN_POLL_MINUTES, force)
  const duePlaylists = focusTube.getPlaylistsDueForFetch(FEED_MIN_POLL_MINUTES, force)
  const result: PollResult = { added: 0, channelIds: [], failed: [], playlistIds: [] }

  await withConcurrency(dueChannels, POLL_CONCURRENCY, async (channel) => {
    const refreshed = await refreshChannelFeed(channel.channelId)
    if (refreshed.added > 0) {
      result.added += refreshed.added
      result.channelIds.push(channel.channelId)
    }
    if (!refreshed.ok) result.failed.push(channel.channelId)
  })

  await withConcurrency(duePlaylists, POLL_CONCURRENCY, async (playlist) => {
    const refreshed = await refreshPlaylistFeed(playlist.playlistId)
    if (refreshed.added > 0) {
      result.added += refreshed.added
      result.playlistIds?.push(playlist.playlistId)
    }
    if (!refreshed.ok) result.failed.push(playlist.playlistId)
  })

  return result
}


// ── Video search ─────────────────────────────────────────────────────────────

function collectVideoRenderers(node: unknown, out: any[], max: number, depth = 0): void {
  if (!node || typeof node !== 'object' || depth > 50 || out.length >= max) return
  if (Array.isArray(node)) {
    for (const item of node) {
      if (out.length >= max) return
      collectVideoRenderers(item, out, max, depth + 1)
    }
    return
  }
  const record = node as Record<string, unknown>
  if (record.videoRenderer && typeof record.videoRenderer === 'object') {
    out.push(record.videoRenderer)
    if (out.length >= max) return
  }
  for (const key of Object.keys(record)) {
    if (out.length >= max) return
    const value = record[key]
    if (value && typeof value === 'object') collectVideoRenderers(value, out, max, depth + 1)
  }
}

function parseDurationText(text: string | null | undefined): number | null {
  if (!text || typeof text !== 'string') return null
  const parts = text.trim().split(':').map((p) => parseInt(p, 10))
  if (parts.some((n) => Number.isNaN(n))) return null
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return null
}

function parseRelativeTimeToIso(text: string | null | undefined): string {
  if (!text || typeof text !== 'string') return ''
  const lower = text.toLowerCase().trim()
  const now = Date.now()

  if (lower === 'yesterday' || lower.includes('yesterday')) {
    return new Date(now - 86400 * 1000).toISOString()
  }
  if (lower === 'today' || lower === 'just now') {
    return new Date(now - 3600 * 1000).toISOString()
  }

  // Match: (\d+)\s*(seconds?|sec|s|minutes?|min|m|hours?|hr|h|days?|d|weeks?|w|months?|mo|years?|yr|y)
  const match = lower.match(/(\d+)\s*(seconds?|sec|s|minutes?|min|m|hours?|hr|h|days?|d|weeks?|w|months?|mo|years?|yr|y)(?:\s|$|ago)/i)

  if (!match) return ''
  const num = parseInt(match[1], 10)
  if (Number.isNaN(num) || num <= 0) return ''
  const unit = match[2].toLowerCase()

  let ms = 0
  if (unit.startsWith('sec') || unit === 's') {
    ms = num * 1000
  } else if (unit === 'mo' || unit.startsWith('month')) {
    ms = num * 30 * 86400 * 1000
  } else if (unit.startsWith('min') || unit === 'm') {
    ms = num * 60 * 1000
  } else if (unit.startsWith('hour') || unit.startsWith('hr') || unit === 'h') {
    ms = num * 3600 * 1000
  } else if (unit.startsWith('day') || unit === 'd') {
    ms = num * 86400 * 1000
  } else if (unit.startsWith('week') || unit === 'w') {
    ms = num * 7 * 86400 * 1000
  } else if (unit.startsWith('year') || unit.startsWith('yr') || unit === 'y') {
    ms = num * 365 * 86400 * 1000
  } else {
    return ''
  }

  return new Date(Math.max(0, now - ms)).toISOString()
}

function parseViewsText(text: string | null | undefined): number | null {
  if (!text || typeof text !== 'string') return null
  const cleaned = text.trim()
  const match = cleaned.match(/([\d,.]+)\s*([KMBkmb])?/)
  if (!match) return null
  const num = parseFloat(match[1].replace(/,/g, ''))
  if (Number.isNaN(num)) return null
  const multiplier = (match[2] || '').toUpperCase()
  if (multiplier === 'K') return Math.round(num * 1_000)
  if (multiplier === 'M') return Math.round(num * 1_000_000)
  if (multiplier === 'B') return Math.round(num * 1_000_000_000)
  return Math.round(num)
}

function parseVideoRenderer(renderer: any): focusTube.FtVideo | null {
  const videoId = typeof renderer.videoId === 'string' ? renderer.videoId : null
  if (!videoId) return null

  const title = textFromTextContainer(renderer.title) || ''
  const ownerText = renderer.ownerText || renderer.shortBylineText
  const channelTitle = textFromTextContainer(ownerText) || ''
  const runs = ownerText?.runs || []
  let channelId = ''
  let channelHandle: string | null = null
  for (const r of runs) {
    const browse = r?.navigationEndpoint?.browseEndpoint
    if (browse?.browseId && !channelId) channelId = browse.browseId
    if (browse?.canonicalBaseUrl && !channelHandle) {
      channelHandle = normalizeHandle(browse.canonicalBaseUrl)
    }
  }

  // Collaboration / newer YouTube renderers may nest browseEndpoint inside
  // longBylineText, channelThumbnailSupportedRenderers, or command wrappers.
  if (!channelId) {
    const fallbackBrowse =
      findBrowseEndpointChannel(ownerText) ||
      findBrowseEndpointChannel(renderer.longBylineText) ||
      findBrowseEndpointChannel(renderer.channelThumbnailSupportedRenderers)
    if (fallbackBrowse) {
      channelId = fallbackBrowse.channelId
      if (!channelHandle) channelHandle = fallbackBrowse.handle
    }
  }

  const avatar = renderer.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail
  const channelAvatarUrl = pickBestThumbnail(avatar)

  const durationStr = textFromTextContainer(renderer.lengthText)
  const duration = parseDurationText(durationStr)

  const viewsStr = textFromTextContainer(renderer.viewCountText)
  const views = parseViewsText(viewsStr)

  const publishedStr = textFromTextContainer(renderer.publishedTimeText)
  const publishedAt = parseRelativeTimeToIso(publishedStr) || new Date(Date.now() - 86400 * 1000).toISOString()

  const isLive = Array.isArray(renderer.badges) && renderer.badges.some((b: any) => {
    const label = b?.metadataBadgeRenderer?.label || b?.metadataBadgeRenderer?.style
    return typeof label === 'string' && /live/i.test(label)
  })

  const isShort = !isLive && duration !== null && duration > 0 && duration <= 60
  const desc = textFromTextContainer(renderer.descriptionSnippet) || null

  return {
    videoId,
    channelId: channelId || '',
    channelTitle: channelTitle || 'YouTube Creator',
    channelAvatarUrl: normalizeAvatarUrl(channelAvatarUrl),
    channelHandle,
    title,
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    publishedAt,
    duration,
    isLive,
    isShort,
    views,
    description: desc,
    embeddable: true,
    firstSeenAt: new Date().toISOString(),
    seen: false,
    seenAt: null,
    saved: false,
    position: 0,
  }
}

async function searchVideosInvidious(query: string, limit = 30): Promise<focusTube.FtVideo[]> {
  let anySucceeded = false
  let lastError: any = null
  for (const instance of INVIDIOUS_INSTANCES) {
    try {
      const url = `${instance}/api/v1/search?q=${encodeURIComponent(query)}&type=video`
      const data = await fetchJson(url, INVIDIOUS_TIMEOUT_MS) as any[]
      if (!Array.isArray(data)) continue
      anySucceeded = true
      if (!data.length) continue
      const results: focusTube.FtVideo[] = []
      for (const item of data) {
        if (!item || item.type !== 'video' || !item.videoId) continue
        const duration = typeof item.lengthSeconds === 'number' ? item.lengthSeconds : null
        const isLive = !!item.liveNow || !!item.isLive
        results.push({
          videoId: item.videoId,
          channelId: item.authorId || '',
          channelTitle: item.author || '',
          channelAvatarUrl: item.authorThumbnails?.[0]?.url ? normalizeAvatarUrl(item.authorThumbnails[0].url) : null,
          channelHandle: null,
          title: item.title || '',
          thumbnail: `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`,
          publishedAt: item.published ? new Date(item.published * 1000).toISOString() : parseRelativeTimeToIso(item.publishedText),
          duration,
          isLive,
          isShort: !isLive && duration !== null && duration > 0 && duration <= 60,
          views: typeof item.viewCount === 'number' ? item.viewCount : null,
          description: typeof item.description === 'string' ? item.description : null,
          embeddable: true,
          firstSeenAt: new Date().toISOString(),
          seen: false,
          seenAt: null,
          saved: false,
          position: 0,
        })
        if (results.length >= limit) break
      }
      if (results.length > 0) return results
    } catch (err) {
      lastError = err
      // Try next instance
    }
  }
  if (!anySucceeded && lastError) {
    throw lastError
  }
  return []
}

/**
 * Searches YouTube for video results matching a query.
 * Scrapes YouTube directly (filtering for videos) with redundant Invidious fallback.
 * Maps to FtVideo items enriched with local seen status & watch progress.
 */
export async function searchYouTubeVideos(query: string, limit = 30, spFilter?: string): Promise<focusTube.FtVideo[]> {
  const trimmed = String(query || '').trim()
  if (!trimmed) return []

  const spParam = spFilter || 'EgIQAQ%3D%3D'
  let directSucceeded = false
  let directError: string | null = null
  try {
    const { text, finalUrl } = await fetchText(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(trimmed)}&sp=${spParam}`,
      12_000,
      2,
    )
    const blocked = detectSearchBlock(text, finalUrl)
    if (!blocked) {
      const data = extractYtInitialData(text)
      if (data) {
        directSucceeded = true
        const renderers: any[] = []
        collectVideoRenderers(data, renderers, limit)
        const mapped: focusTube.FtVideo[] = []
        const seen = new Set<string>()
        for (const r of renderers) {
          const v = parseVideoRenderer(r)
          if (v && !seen.has(v.videoId)) {
            seen.add(v.videoId)
            mapped.push(v)
            if (mapped.length >= limit) break
          }
        }
        if (mapped.length > 0) {
          return focusTube.attachVideoState(mapped)
        }
      } else {
        directError = 'YouTube returned an unexpected search page format.'
      }
    } else {
      directError = 'YouTube temporarily blocked this search request.'
    }
  } catch (err: any) {
    directError = err?.message || 'Direct YouTube search failed'
    console.warn(`[FocusTube] Direct YouTube video search failed for "${trimmed}": ${err.message}; trying Invidious fallback`)
  }

  let invidiousSucceeded = false
  let invidiousError: string | null = null
  try {
    const invidiousResults = await searchVideosInvidious(trimmed, limit)
    invidiousSucceeded = true
    if (invidiousResults.length > 0) {
      return focusTube.attachVideoState(invidiousResults)
    }
  } catch (err: any) {
    invidiousError = err?.message || 'Fallback search failed'
    console.warn(`[FocusTube] Invidious fallback video search failed: ${err.message}`)
  }

  if (!directSucceeded && !invidiousSucceeded) {
    throw new Error(directError || invidiousError || 'Could not reach YouTube search. Check your connection and try again.')
  }

  return []
}

function parseIsoDuration(iso: string): number | null {
  const match = iso.match(/(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/i)
  if (!match) return null
  const hours = parseInt(match[1] || '0', 10)
  const minutes = parseInt(match[2] || '0', 10)
  const seconds = parseInt(match[3] || '0', 10)
  const total = hours * 3600 + minutes * 60 + seconds
  return total > 0 ? total : null
}

export interface FtVideoDetails {
  videoId: string
  description: string | null
  duration?: number | null
  chapters?: Array<{ start: number; title: string }>
  channelId?: string | null
  channelTitle?: string | null
  channelHandle?: string | null
  channelAvatarUrl?: string | null
  collaborators?: FtVideoChannel[]
}

export async function fetchVideoDetails(videoId: string): Promise<FtVideoDetails> {
  const id = String(videoId || '').trim()
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) {
    throw new Error('Invalid video id')
  }

  // 1. Direct YouTube watch page fetch
  try {
    const { text } = await fetchText(`https://www.youtube.com/watch?v=${encodeURIComponent(id)}`, 10_000, 2)
    if (text) {
      let description: string | null = null
      let duration: number | null = null
      let playerVideoDetails: { channelId?: string; author?: string } | null = null
      const chapters: Array<{ start: number; title: string }> = []

      // Try ytInitialPlayerResponse JSON
      const playerResponseMatch = text.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\});(?:var|<\/script>)/s)
      if (playerResponseMatch) {
        try {
          const data = JSON.parse(playerResponseMatch[1])
          const videoDetails = data?.videoDetails
          if (videoDetails && typeof videoDetails === 'object') {
            playerVideoDetails = {
              channelId: typeof videoDetails.channelId === 'string' ? videoDetails.channelId : undefined,
              author: typeof videoDetails.author === 'string' ? videoDetails.author : undefined,
            }
          }
          if (typeof videoDetails?.shortDescription === 'string') {
            description = videoDetails.shortDescription
          }
          if (videoDetails?.lengthSeconds) {
            const sec = Number(videoDetails.lengthSeconds)
            if (Number.isFinite(sec) && sec > 0) duration = sec
          }
        } catch {}
      }

      // Fallback regex for lengthSeconds / approxDurationMs
      if (!duration) {
        const lenMatch = text.match(/"lengthSeconds":"(\d+)"/) || text.match(/"approxDurationMs":"(\d+)"/)
        if (lenMatch) {
          const val = Number(lenMatch[1])
          duration = val > 10000 ? Math.round(val / 1000) : val
        }
      }

      // Fallback regex for ISO duration: itemprop="duration" content="PT3M34S"
      if (!duration) {
        const isoMatch = text.match(/itemprop="duration"\s+content="PT([^"]+)"/i)
        if (isoMatch) {
          duration = parseIsoDuration(isoMatch[1])
        }
      }

      // Fallback regex for lengthText: {"simpleText":"12:34"}
      if (!duration) {
        const simpleTextMatch = text.match(/"lengthText":\{"accessibility":\{"accessibilityData":\{"label":"[^"]*"\}\},"simpleText":"([^"]*)"\}/)
        if (simpleTextMatch) {
          duration = parseDurationText(simpleTextMatch[1])
        }
      }

      // Fallback regex for shortDescription
      if (!description) {
        const rawMatch = text.match(/"shortDescription":"(.*?)(?<!\\)"/s)
        if (rawMatch) {
          try {
            const jsonSafe = rawMatch[1].replace(/\r?\n/g, '\\n')
            description = JSON.parse(`"${jsonSafe}"`)
          } catch {
            description = rawMatch[1]
              .replace(/\\n/g, '\n')
              .replace(/\\r/g, '\r')
              .replace(/\\"/g, '"')
              .replace(/\\\\/g, '\\')
              .trim() || null
          }
        }
      }

      // Extract native chapter markers from HTML
      const chapterMatches = [...text.matchAll(/"chapterRenderer":\{"title":\{"simpleText":"(.*?)"\},"timeRangeStartMillis":(\d+)/g)]
      if (chapterMatches.length > 0) {
        const seen = new Set<number>()
        for (const m of chapterMatches) {
          const title = m[1].replace(/\\"/g, '"').trim()
          const start = Math.floor(Number(m[2]) / 1000)
          if (!seen.has(start) && title) {
            seen.add(start)
            chapters.push({ start, title })
          }
        }
        chapters.sort((a, b) => a.start - b.start)
      }

      const initialData = extractYtInitialData(text)
      const channelInfo = extractWatchPageChannels(initialData, playerVideoDetails, text)

      // Channel handle backfill if present
      if (channelInfo.channelId && channelInfo.channelHandle) {
        try {
          focusTube.updateChannelHandle(channelInfo.channelId, channelInfo.channelHandle)
        } catch {}
      }

      if (duration !== null || description || chapters.length > 0 || channelInfo.channelId) {
        // Cache into local SQLite if this video exists in ft_videos
        try {
          focusTube.setVideoEnrichment(id, { description, duration })
        } catch {}

        return {
          videoId: id,
          description,
          duration,
          chapters: chapters.length > 0 ? chapters : undefined,
          channelId: channelInfo.channelId,
          channelTitle: channelInfo.channelTitle,
          channelHandle: channelInfo.channelHandle,
          channelAvatarUrl: channelInfo.channelAvatarUrl,
          collaborators: channelInfo.collaborators.length > 0 ? channelInfo.collaborators : undefined,
        }
      }
    }
  } catch (err: any) {
    console.warn(`[FocusTube] Direct watch page fetch failed for ${id}:`, err?.message)
  }

  // 2. Invidious fallback
  for (const base of INVIDIOUS_INSTANCES) {
    try {
      const data = await fetchJson(`${base}/api/v1/videos/${encodeURIComponent(id)}`, INVIDIOUS_TIMEOUT_MS) as any
      if (data && (typeof data.description === 'string' || typeof data.lengthSeconds === 'number' || typeof data.authorId === 'string')) {
        const desc = typeof data.description === 'string' ? data.description : null
        const dur = typeof data.lengthSeconds === 'number' && data.lengthSeconds > 0 ? data.lengthSeconds : null
        const channelId = typeof data.authorId === 'string' && /^UC[\w-]{21,24}$/.test(data.authorId) ? data.authorId : null
        const channelTitle = typeof data.author === 'string' && data.author.trim() ? data.author.trim() : null
        const channelAvatarUrl = Array.isArray(data.authorThumbnails) && data.authorThumbnails[0]?.url
          ? normalizeAvatarUrl(data.authorThumbnails[0].url)
          : null

        try {
          focusTube.setVideoEnrichment(id, { description: desc, duration: dur })
        } catch {}

        return {
          videoId: id,
          description: desc,
          duration: dur,
          channelId,
          channelTitle,
          channelAvatarUrl,
          collaborators: channelId ? [{
            channelId,
            title: channelTitle || channelId,
            avatarUrl: channelAvatarUrl,
          }] : undefined,
        }
      }
    } catch {}
  }

  return {
    videoId: id,
    description: null,
  }
}
