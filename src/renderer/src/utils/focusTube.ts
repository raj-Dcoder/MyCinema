// ─── Focus Tube helpers ───────────────────────────────────────────────────────
// Pure presentation helpers. Kept out of the page so the card, the player and
// the empty states format values identically.

/** Tailwind dot classes per category colour, shared by the feed pills and the
 *  channel manager so a category looks identical wherever it is listed. */
export const CATEGORY_DOT: Record<string, string> = {
  red: 'bg-red-500',
  blue: 'bg-blue-500',
  emerald: 'bg-emerald-500',
  amber: 'bg-amber-500',
  violet: 'bg-violet-500',
  cyan: 'bg-cyan-500',
  rose: 'bg-rose-500',
  lime: 'bg-lime-500',
}

export function categoryDot(color: string | null | undefined): string {
  return CATEGORY_DOT[color || ''] || CATEGORY_DOT.red
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${minutes}:${String(secs).padStart(2, '0')}`
}

export function formatViews(views: number | null): string {
  if (views === null || !Number.isFinite(views) || views <= 0) return ''
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1).replace(/\.0$/, '')}M views`
  if (views >= 1_000) return `${(views / 1_000).toFixed(1).replace(/\.0$/, '')}K views`
  return `${views} views`
}

function parseDate(value: string): number {
  if (!value) return NaN
  // SQLite CURRENT_TIMESTAMP yields "YYYY-MM-DD HH:MM:SS" (UTC, no zone).
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? value.replace(' ', 'T') + 'Z'
    : value
  return Date.parse(normalized)
}

export function formatRelativeTime(value: string | null): string {
  if (!value) return ''
  const time = parseDate(value)
  if (!Number.isFinite(time)) return ''

  const seconds = Math.max(0, (Date.now() - time) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = seconds / 60
  if (minutes < 60) return `${Math.floor(minutes)}m ago`
  const hours = minutes / 60
  if (hours < 24) return `${Math.floor(hours)}h ago`
  const days = hours / 24
  if (days < 7) return `${Math.floor(days)}d ago`
  const weeks = days / 7
  if (weeks < 5) return `${Math.floor(weeks)}w ago`
  const months = days / 30
  if (months < 12) return `${Math.floor(months)}mo ago`
  return `${Math.floor(days / 365)}y ago`
}

/** "3d ago" style freshness used by the caught-up empty state. */
export function formatAgo(value: string | null): string {
  const relative = formatRelativeTime(value)
  return relative ? relative.replace(' ago', '') : ''
}

export function formatPublishedExact(value: string | null): string {
  if (!value) return ''
  const time = parseDate(value)
  if (!Number.isFinite(time)) return ''
  return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * YouTube thumbnail fallbacks.
 * maxresdefault.jpg gives crisp 1080p/720p HD.
 * If a video upload lacks maxres, it falls back directly to hqdefault.jpg (skipping obsolete sddefault).
 */
export const THUMBNAIL_FALLBACKS = [
  'maxresdefault.jpg',
  'hqdefault.jpg',
  'mqdefault.jpg'
]

const THUMB_VARIANT_CACHE_KEY = 'mycinema_ft_thumb_variants_v1'
const THUMB_VARIANT_CACHE_MAX = 600
const thumbVariantCache = new Map<string, number>()
let thumbVariantCacheLoaded = false

function loadThumbVariantCache(): void {
  if (thumbVariantCacheLoaded) return
  thumbVariantCacheLoaded = true
  try {
    const raw = localStorage.getItem(THUMB_VARIANT_CACHE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'number') {
          thumbVariantCache.set(entry[0], entry[1])
        }
      }
    }
  } catch {
    // Cache is best-effort only.
  }
}

function persistThumbVariantCache(): void {
  try {
    while (thumbVariantCache.size > THUMB_VARIANT_CACHE_MAX) {
      const oldestKey = thumbVariantCache.keys().next().value
      if (oldestKey === undefined) break
      thumbVariantCache.delete(oldestKey)
    }
    localStorage.setItem(THUMB_VARIANT_CACHE_KEY, JSON.stringify([...thumbVariantCache.entries()]))
  } catch {
    // Ignore storage quota / serialization errors.
  }
}

export function getCachedThumbnailVariant(videoId: string): number {
  loadThumbVariantCache()
  const cached = thumbVariantCache.get(videoId)
  if (cached === undefined) return 0
  // Refresh LRU order on read
  thumbVariantCache.delete(videoId)
  thumbVariantCache.set(videoId, cached)
  return cached
}

export function setCachedThumbnailVariant(videoId: string, variant: number): void {
  if (!videoId) return
  loadThumbVariantCache()
  if (thumbVariantCache.get(videoId) === variant) return
  thumbVariantCache.delete(videoId)
  thumbVariantCache.set(videoId, variant)
  persistThumbVariantCache()
}

export function thumbnailUrl(videoId: string, variant = 0): string {
  const safeIdx = Math.max(0, Math.min(variant, THUMBNAIL_FALLBACKS.length - 1))
  const file = THUMBNAIL_FALLBACKS[safeIdx]
  return `https://i.ytimg.com/vi/${videoId}/${file}`
}

export function watchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`
}

/**
 * Must stay in step with the trailer embed built in tmdb.ts — except for the
 * two deliberate differences below.
 *
 * Since late 2025 YouTube's embedded player refuses to initialise unless the
 * request identifies its embedding origin, and surfaces that refusal as
 * "Sign in to confirm you're not a bot" rather than as an error code. A
 * file:// page has an opaque origin and therefore no Referer to send, so the
 * identity comes from `widget_referrer` plus the Referer/Origin headers that
 * setupYoutubeEmbedHeaders injects in the main process.
 *
 * The `origin` param is deliberately OMITTED even though the docs call it
 * "optional but recommended". Verified empirically (Jan-2026 probe): with
 * `origin=https://mycinema.app` the player renders but the postMessage bridge
 * is dead in both directions — commands are ignored and no events arrive,
 * because our real origin (opaque `null`) never matches the declared one.
 * Without the param, YouTube falls back to the message event's own origin and
 * the full bridge works: commands, playerState, currentTime, duration.
 *
 * `controls=0` hides YouTube's chrome because MyCinema renders its own top
 * bar + bottom control bar as overlays over the video. Click-to-toggle and
 * the player's own keyboard shortcuts keep working as a fallback if the
 * bridge ever breaks.
 */
export const FOCUS_TUBE_EMBED_ORIGIN = 'https://mycinema.app'

/**
 * The embed is rendered CHROMELESS (controls=0) so MyCinema draws the only UI.
 *
 * Why: with controls=1 YouTube draws its own seekbar, title, buttons and logo
 * on top of the video, and any custom top/bottom bar overlaps it — double
 * seekbars, double titles, cluttered icons. Chromeless removes all of that:
 * a single MyCinema top bar + bottom bar, and nothing else.
 *
 * What YouTube keeps even chromeless (cannot be disabled by any param):
 * creator-baked endscreens and the end-of-video suggestion grid. The player
 * masks the last seconds with its own fade and auto-closes on ENDED.
 *
 * Quality is ALWAYS YouTube Auto — and that is not our choice. Verified live
 * (Oct-2026 probe against the real embed): setPlaybackQuality is a documented
 * no-op, setPlaybackQualityRange is now ignored too, loadVideoById's
 * suggestedQuality is ignored, and even the `vq` URL param is ignored. The
 * player picks by viewport size + bandwidth and answers getPlaybackQuality
 * truthfully, so we show the live rendition as a readout but offer no manual
 * selector (a menu that can't act would be a lie). Speed, captions and
 * fullscreen are driven by us through the IFrame API (setPlaybackRate,
 * loadModule/unloadModule captions).
 *
 * `cc_load_policy=0` means "do not force captions", which is NOT the same as
 * off. FocusTubePlayer additionally unloads the captions module on ready so
 * captions genuinely start off.
 *
 * The `origin` param is deliberately omitted even though Google's docs call it
 * "optional but recommended": with it set, our real (opaque) origin never
 * matches the declared one and the postMessage bridge is dead in both
 * directions. Without it, YouTube falls back to the message event's own origin
 * and the bridge works — which is how FocusTubePlayer tracks progress,
 * duration, end-of-video and keyboard shortcuts.
 */
export function embedUrl(videoId: string, startSeconds = 0, qualityPreference?: string | null): string {
  const params = new URLSearchParams({
    autoplay: '1',
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
    fs: '1',
    controls: '0',
    enablejsapi: '1',
    // No annotation overlays; they fight with our own overlays.
    iv_load_policy: '3',
    cc_load_policy: '0',
    disablekb: '1',
    widget_referrer: `${FOCUS_TUBE_EMBED_ORIGIN}/`,
  })
  if (startSeconds > 0) params.set('start', String(Math.floor(startSeconds)))
  if (qualityPreference && qualityPreference !== 'auto') {
    params.set('vq', qualityPreference)
  }
  return `https://www.youtube.com/embed/${videoId}?${params.toString()}`
}

export const PIP_QUALITY_PREF_KEY = 'mycinema_ft_pip_preferred_quality'
export const DEFAULT_PIP_QUALITY = 'medium' // 360p (Data Saver / Lightweight for PiP)

export function avatarHue(name: string | null | undefined): number {
  if (!name) return 0
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  return hash % 360
}
