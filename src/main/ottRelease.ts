export interface OttProviderCandidate {
  provider_id?: number
  provider_name: string
  logo_path?: string
  link?: string | null
  direct_url?: string | null
  isStreaming?: boolean
  isVod?: boolean
  sourceRegion?: string
}

export interface MovieReleaseInfoLike {
  title?: string | null
  imdbId?: string | null
  releaseDate?: string | null
  type?: 'theatrical' | 'digital' | 'tv' | null
  digitalReleaseDate?: string | null
  digitalNote?: string | null
  providers?: OttProviderCandidate[] | null
  region?: string | null
}

export interface MovieOttStatus {
  isReleased: boolean
  ottPlatform: string | null
  digitalDate: string | null
}

const CAM_OR_SCREENER_RE = /\b(cam|hdcam|camrip|hdcamrip|ts|hdts|telesync|tc|telecine|screener|scr|dvdscr|predvd|pre-dvd|r5|hqcam|workprint|wp)\b/i
const DIGITAL_SOURCE_TAG_RE = /\b(WEB-?DL|WEBRip|WEB|BluRay|Blu-Ray|BRRip|BDRip|HDRip|DVDRip|NF|Netflix|AMZN|PrimeVideo|DSNP|ATVP|AppleTV|HMAX|ZEE5|JioCinema|SonyLIV)\b/i

export function isPastOrPresentDate(dateStr?: string | null, nowMs = Date.now()): boolean {
  if (!dateStr || typeof dateStr !== 'string') return false
  const parsed = new Date(dateStr).getTime()
  return Number.isFinite(parsed) && parsed <= nowMs
}

export function isFutureDate(dateStr?: string | null, nowMs = Date.now()): boolean {
  if (!dateStr || typeof dateStr !== 'string') return false
  const parsed = new Date(dateStr).getTime()
  return Number.isFinite(parsed) && parsed > nowMs
}

export function isConfirmableWatchProvider(
  provider: OttProviderCandidate | null | undefined,
  primaryRegion?: string | null
): boolean {
  if (!provider || !provider.provider_name) return false
  if (provider.isStreaming === true) return true
  if (provider.isVod === true) {
    // Only trust transactional Buy/Rent (VOD) in the user's primary/supported regions,
    // never unverified foreign pre-order or regional VOD listings.
    if (!provider.sourceRegion) return true
    return provider.sourceRegion === primaryRegion || provider.sourceRegion === 'IN' || provider.sourceRegion === 'US'
  }
  return !provider.sourceRegion || provider.sourceRegion === primaryRegion || provider.sourceRegion === 'IN' || provider.sourceRegion === 'US'
}

/**
 * Evaluates whether TMDB release metadata proves a movie has actually dropped on OTT / VOD.
 * Never falls back to `info.releaseDate` (which is the theatrical release date).
 */
export function parseMovieOttStatus(
  info: MovieReleaseInfoLike | null | undefined,
  nowMs = Date.now()
): MovieOttStatus {
  if (!info) return { isReleased: false, ottPlatform: null, digitalDate: null }

  let isReleased = false
  let ottPlatform: string | null = null
  const digitalDate: string | null = info.digitalReleaseDate || null

  // 1. Confirmed watch providers (subscription streaming or primary-region VOD)
  if (Array.isArray(info.providers) && info.providers.length > 0) {
    const validProvider = info.providers.find(p => isConfirmableWatchProvider(p, info.region))
    if (validProvider) {
      isReleased = true
      ottPlatform = validProvider.provider_name || null
    }
  }

  // 2. Actual digital release date has arrived (strictly `digitalReleaseDate`, never theatrical `releaseDate`)
  if (digitalDate && isPastOrPresentDate(digitalDate, nowMs)) {
    isReleased = true
    if (!ottPlatform) {
      ottPlatform = info.digitalNote || 'Digital / VOD'
    }
  }

  return { isReleased, ottPlatform, digitalDate }
}

/**
 * Detects whether a torrent listing represents a genuine clean digital/OTT rip
 * (excluding CAM/TS/PreDVD screeners and ambiguous title-word matches).
 */
export function detectDigitalPlatformFromTorrentText(rawText: string): string | null {
  if (!rawText || CAM_OR_SCREENER_RE.test(rawText)) {
    return null
  }

  // Require an explicit digital/disc release tag so movie titles containing words like
  // "Max", "Prime", or "Apple" cannot falsely trigger an OTT release alert on untagged rips.
  if (!DIGITAL_SOURCE_TAG_RE.test(rawText)) {
    return null
  }

  if (/\b(NF|Netflix)\b/i.test(rawText)) return 'Netflix'
  if (/\b(AMZN|PrimeVideo|Prime\s*Video)\b/i.test(rawText)) return 'Prime Video'
  if (/\b(DSNP|Hotstar|Disney\+|Disney\s*Plus)\b/i.test(rawText)) return 'Hotstar'
  if (/\b(ZEE5)\b/i.test(rawText)) return 'Zee5'
  if (/\b(JIO|JioCinema)\b/i.test(rawText)) return 'JioCinema'
  if (/\b(ATVP|AppleTV|Apple\s*TV\+?)\b/i.test(rawText)) return 'Apple TV'
  if (/\b(HMAX|HBO\s*Max)\b/i.test(rawText)) return 'Max'
  if (/\b(SonyLIV)\b/i.test(rawText)) return 'SonyLIV'
  if (/\b(WEB-?DL|WEBRip|BluRay|Blu-Ray|BRRip|BDRip)\b/i.test(rawText)) return 'Digital / OTT'

  return null
}
