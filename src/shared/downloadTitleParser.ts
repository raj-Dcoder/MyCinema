export type ArchiveFormat = 'zip' | 'rar' | '7z' | 'tar'

export interface ParsedTorrentInfo {
  cleanTitle: string
  year?: string
  season?: number
  episode?: number
  quality?: string
  source?: string
  codec?: string
  audio?: string[]
  releaseGroup?: string
  rawTitle: string
  archiveType?: ArchiveFormat
  isArchive?: boolean
  isZip?: boolean
}

const COMMON_AUDIO_PATTERNS: { pattern: RegExp; label: string }[] = [
  { pattern: /\b(hindi[\s._-]*english|dual[\s._-]*audio)\b/i, label: 'Dual Audio' },
  { pattern: /\bmulti[\s._-]*audio\b/i, label: 'Multi Audio' },
  { pattern: /\bhindi\b/i, label: 'Hindi' },
  { pattern: /\benglish\b/i, label: 'English' },
  { pattern: /\bkorean\b/i, label: 'Korean' },
  { pattern: /\btamil\b/i, label: 'Tamil' },
  { pattern: /\btelugu\b/i, label: 'Telugu' },
  { pattern: /\b(ddp?[\s._-]*5\.?1|dd\+[\s._-]*5\.?1)\b/i, label: '5.1 Audio' },
  { pattern: /\batmos\b/i, label: 'Atmos' }
]

const COMMON_SOURCES: { pattern: RegExp; label: string }[] = [
  { pattern: /\b(web[\s._-]*dl|webrip|web)\b/i, label: 'WEB-DL' },
  { pattern: /\b(bluray|blu-?ray|bdrip|brrip)\b/i, label: 'BluRay' },
  { pattern: /\bhdtc\b/i, label: 'HDTC' },
  { pattern: /\bhdrip\b/i, label: 'HDRip' },
  { pattern: /\bhdtv\b/i, label: 'HDTV' }
]

const MEDIA_EXTENSION_REGEX = /\.(?:mkv|mp4|avi|webm|ts|mov|m4v|flv|wmv|mpg|mpeg|zip|rar|7z|tar(?:\.gz)?|tgz)(?:\.part)?$/i

const SITE_BRAND_NAMES =
  'hdhub4u|hdhub|katmoviehd|katmovieshd|katworld|movies4u|hdmovies4u|hdmovies24|hdmovies|vegamovies|uhdmovies|dotmovies|luxmovies|bolly4u|bollyshare|desiremovies|moviespapa|moviesnation|moviesflix|themoviesflix|filmyzilla|filmyhit|downloadhub|1tamilmv|tamilmv|tamilblasters|7starhd|skymovies|skymovieshd|mkvcinemas|mkvmoviespoint|mkvmad|mkvking|extramovies|9xmovies|world4ufree|worldfree4u|khatrimaza|moviespur|hubcloud|gdflix|gdtot|filepress|olamovies|pahe|psa|mkvcage|yts|yify|rarbg|1337x|torrentgalaxy|tgx|eztv|nyaa|cinevood'

const GENERIC_MEDIA_TITLES = new Set([
  'movie',
  'movies',
  'full movie',
  'hindi movie',
  'series',
  'tv series',
  'web series',
  'tv show',
  'show',
  'shows',
  'video',
  'videos',
  'download',
  'downloads',
  'downloading',
  'torrent',
  'torrent download',
  'file',
  'files',
  'archive',
  'zip',
  'rar',
  '7z',
  'tar',
  'unknown',
  'untitled',
  'untitled download',
  'sample',
  'clip',
  'episode',
  'episodes',
  'season',
  'complete',
  'complete series',
  'complete season',
  'full season',
  'pack',
  'media',
  'stream',
  'direct',
  'browser',
  'hindi',
  'hindi dubbed',
  'dual audio',
  'multi audio',
  'english',
  'hubcloud',
  'gdflix',
  'gdtot',
  'filepress',
  'hdhub4u',
  'katmoviehd',
  'movies4u'
])

const ARCHIVE_MIME_MAP: Record<string, ArchiveFormat> = {
  'application/zip': 'zip',
  'application/x-zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'multipart/x-zip': 'zip',
  'application/x-rar-compressed': 'rar',
  'application/vnd.rar': 'rar',
  'application/rar': 'rar',
  'application/x-7z-compressed': '7z',
  'application/x-tar': 'tar',
  'application/x-gtar': 'tar',
  'application/x-gzip': 'tar'
}

export function detectArchiveType(
  candidate?: string | null,
  mimeType?: string | null
): ArchiveFormat | undefined {
  if (mimeType) {
    const cleanMime = mimeType.split(';')[0].trim().toLowerCase()
    const fromMime = ARCHIVE_MIME_MAP[cleanMime]
    if (fromMime) return fromMime
  }

  if (!candidate || typeof candidate !== 'string') return undefined
  const trimmed = candidate.trim()
  if (!trimmed) return undefined

  const withoutPart = trimmed.replace(/\.part(?=$|[?#&"'])/i, '')
  const checkExtension = (value: string): ArchiveFormat | undefined => {
    const lower = value.toLowerCase()
    if (/\.(?:zip)(?:$|[?#&"'\\/\s])/i.test(lower)) return 'zip'
    if (/\.(?:rar)(?:$|[?#&"'\\/\s])/i.test(lower)) return 'rar'
    if (/\.(?:7z)(?:$|[?#&"'\\/\s])/i.test(lower)) return '7z'
    if (/\.(?:tar\.gz|tgz|tar)(?:$|[?#&"'\\/\s])/i.test(lower)) return 'tar'
    return undefined
  }

  const direct = checkExtension(withoutPart)
  if (direct) return direct

  // Check URL query parameters like ?dn=Series.S01.zip or ?filename=Show.zip
  if (withoutPart.includes('=')) {
    const queryCandidates = withoutPart.split(/[?&]/).slice(1)
    for (const pair of queryCandidates) {
      const eqIdx = pair.indexOf('=')
      if (eqIdx === -1) continue
      const key = pair.slice(0, eqIdx).toLowerCase()
      if (!['dn', 'file', 'filename', 'name', 'title'].includes(key)) continue
      try {
        const decoded = decodeURIComponent(pair.slice(eqIdx + 1).replace(/\+/g, ' '))
        const found = checkExtension(decoded.replace(/\.part$/i, ''))
        if (found) return found
      } catch {
        const found = checkExtension(pair.slice(eqIdx + 1).replace(/\.part$/i, ''))
        if (found) return found
      }
    }
  }

  return undefined
}

export function stripMediaAndArchiveExtensions(value: string): string {
  let current = value.trim()
  current = current.replace(/\.part$/i, '')
  current = current.replace(/\s*\(\d{1,2}\)(?=\.(?:mkv|mp4|avi|webm|ts|mov|m4v|flv|wmv|mpg|mpeg|zip|rar|7z|tar(?:\.gz)?|tgz)$)/i, '')
  current = current.replace(MEDIA_EXTENSION_REGEX, '')
  return current.trim()
}

export function isGenericMediaTitle(value?: string | null): boolean {
  if (!value || typeof value !== 'string') return true
  const stripped = stripMediaAndArchiveExtensions(value)
    .replace(/\s*\(\d{1,2}\)$/, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

  if (!stripped) return true
  if (GENERIC_MEDIA_TITLES.has(stripped)) return true
  if (/^\d{5,}$/.test(stripped)) return true
  if (/^(?=.*\d)[0-9a-f]{8,}$/i.test(stripped)) return true
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stripped)) return true
  if (/^(?:season|series|part|pt|ep|episode|cd|disc|disk|vol|volume)\s*\d+(?:\s*[-–to]+\s*(?:ep(?:isode)?\s*)?\d+)?(?:\s+(?:complete|pack|full|hindi|english|dual\s*audio|\d{3,4}p|4k|web-?dl|hd))*$/i.test(stripped)) {
    return true
  }
  if (/^s\d{1,2}(?:\s*[-–]\s*s?\d{1,2})?(?:\s*e(?:p)?\s*\d{1,3}(?:\s*[-–]\s*e?\d{1,3})?)?(?:\s+(?:complete|pack|\d{3,4}p|4k|hindi|english|dual\s*audio|web-?dl|hd))*$/i.test(stripped)) {
    return true
  }
  if (/^(?:2160p|1080p|720p|480p|360p|4k|uhd|hd)(?:\s+(?:web-?dl|bluray|hdrip|hindi|english|dual\s*audio|x264|x265|hevc))*$/i.test(stripped)) return true
  return false
}

function normalizeTextSeparators(value: string): string {
  return value
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function isReleaseTagChunk(chunk: string): boolean {
  const clean = normalizeTextSeparators(chunk).toLowerCase()
  if (!clean) return true
  if (/^(?:19\d\d|20\d\d)$/.test(clean)) return true
  if (/^\d{1,2}$/.test(clean)) return true
  if (new RegExp(`\\b(?:${SITE_BRAND_NAMES}|2160p|1080p|720p|480p|360p|4k|uhd|web-?dl|webrip|bluray|bdrip|brrip|hdrip|hdtc|dvdrip|x264|x265|hevc|hindi|english|dual audio|multi audio|esub|esubs|complete|season\\s*\\d+|all episodes)\\b`, 'i').test(clean)) {
    return true
  }
  if (/\.(?:com|org|net|tv|to|cc|me|ws|cl|top|vip|fo|foo|ms|nl|lol|in|io|xyz|garden)\b/i.test(chunk)) {
    return true
  }
  return false
}

function stripLeadingNoisePrefixes(input: string): string {
  let working = input.trim()
  for (let i = 0; i < 6; i++) {
    const before = working

    // Strip leading bracketed release/site tags ([Movies4u.Foo], [HDHub4u], [Dual Audio])
    working = working.replace(/^[\s._\-:|–—]*\[[^\]]*\][\s._\-:|–—]*/, '')

    // Strip leading parenthesized tags ONLY if they hold a year, numeric counter, or release/site tag
    const parenMatch = working.match(/^[\s._\-:|–—]*\(([^)]*)\)[\s._\-:|–—]*(.+)$/)
    if (parenMatch && parenMatch[2]?.trim() && isReleaseTagChunk(parenMatch[1])) {
      working = parenMatch[2].trim()
    }

    // Strip leading URLs or domain prefixes like www.site.com - or Movies4u.Org_
    working = working.replace(
      /^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+\.(?:com|org|net|tv|to|cc|me|ws|cl|top|vip|fo|foo|ms|nl|lol|in|io|biz|info|club|live|fun|pro|site|online|xyz|garden|cfd|ink|fit|mom|lat|rest)\b[\s._\-:|–—]*/i,
      ''
    )

    // Strip leading "You searched for ...", "Download ...", "Watch Online ..."
    working = working.replace(
      /^(?:you\s+searched\s+for\s+|free\s+download\s+|download\s+|watch\s+online\s+|watch\s+)(?=[a-z0-9"'(])/i,
      ''
    )

    // Strip leading standalone known site prefix followed by separator
    working = working.replace(
      new RegExp(`^(?:${SITE_BRAND_NAMES})(?:\\.[a-z0-9]{2,8})?[\\s._\\-:|–—]+(?=[a-z0-9"'(])`, 'i'),
      ''
    )

    // Strip leading generic category prefix when followed by separator + actual title (e.g. "Movie - Fallout")
    working = working.replace(
      /^(?:full\s+)?(?:movies?|web\s*series|tv\s*series|series|hindi\s+movies?|hollywood\s+movies?|bollywood\s+movies?)[\s._]*[-:|–—]+[\s._]*(?=\S)/i,
      ''
    )

    // Also strip "Download_" / "Movies4u_" with underscore separator when non-empty remainder follows
    working = working.replace(
      /^(?:download|watch)[._-]+(?=[a-z0-9])/i,
      ''
    )

    if (working === before) break
  }
  return working.trim()
}

function stripTrailingSiteSuffix(input: string): string {
  return input
    .replace(
      new RegExp(`\\s*[-–—|:]\\s*(?:(?:free\\s+)?download.*|watch\\s+online.*|(?:${SITE_BRAND_NAMES}).*)$`, 'i'),
      ''
    )
    .trim()
}

function extractReleaseYear(working: string): string | undefined {
  // Prefer bracketed/parenthesized release years in valid range 1920..2035
  const bracketMatches = [...working.matchAll(/[([](19\d\d|20\d\d)[)\]]/g)]
    .map(m => m[1])
    .filter(y => Number(y) >= 1920 && Number(y) <= 2035)
  if (bracketMatches.length > 0) {
    return bracketMatches[bracketMatches.length - 1]
  }

  const normalized = working.replace(/[._]/g, ' ')
  const matches = [...normalized.matchAll(/\b(19\d\d|20\d\d)\b/g)]
    .map(m => m[1])
    .filter(y => Number(y) >= 1920 && Number(y) <= 2035)
  if (matches.length === 0) return undefined
  if (matches.length > 1) return matches[matches.length - 1]
  return matches[0]
}

interface CleanedCandidate {
  cleanTitle: string
  year?: string
  season?: number
  episode?: number
  quality?: string
  source?: string
  codec?: string
  audio: string[]
  archiveType?: ArchiveFormat
  hasReleaseSignals: boolean
  isGeneric: boolean
}

const RELEASE_SIGNAL_TEST = new RegExp(
  `\\b(?:2160p|1080p|720p|480p|360p|4k|uhd|web-?dl|webrip|bluray|blu-?ray|bdrip|brrip|hdtc|hdrip|dvdrip|hdtv|yts|yify|x264|x265|hevc|av1|s\\d{1,2}(?:e\\d{1,3})?|season\\s*\\d+|complete|dual[\\s._-]*audio|multi[\\s._-]*audio|${SITE_BRAND_NAMES})\\b`,
  'i'
)

function cleanMediaCandidate(rawInput: string): CleanedCandidate {
  const original = (rawInput || '').trim()
  if (!original) {
    return {
      cleanTitle: '',
      audio: [],
      hasReleaseSignals: false,
      isGeneric: true
    }
  }

  const archiveType = detectArchiveType(original)
  const working = stripMediaAndArchiveExtensions(original).replace(/_+/g, ' ').trim()
  const year = extractReleaseYear(working)

  // Extract season & episode (handles S01E02, 1x02, Season 1 Episode 2, S01, Season 1)
  let season: number | undefined
  let episode: number | undefined
  const seMatch =
    working.match(/\bs(\d{1,2})[\s._-]*e(?:p)?[\s._-]*(\d{1,3})\b/i) ||
    working.match(/\b(\d{1,2})x(\d{1,3})\b/i) ||
    working.match(/\bseason[\s._-]*(\d{1,2})[\s._-]*(?:episode|ep)[\s._-]*(\d{1,3})\b/i)
  if (seMatch) {
    season = parseInt(seMatch[1], 10)
    episode = parseInt(seMatch[2], 10)
  } else {
    const sOnly =
      working.match(/\bs(\d{1,2})\b/i) ||
      working.match(/\bseason[\s._-]*(\d{1,2})\b/i)
    if (sOnly) {
      season = parseInt(sOnly[1], 10)
    }
  }

  // Extract quality
  let quality: string | undefined
  if (/\b(2160p|4k|uhd)\b/i.test(working)) quality = '4K'
  else if (/\b1080p?\b/i.test(working)) quality = '1080p'
  else if (/\b720p?\b/i.test(working)) quality = '720p'
  else if (/\b480p?\b/i.test(working)) quality = '480p'

  // Extract source
  let source: string | undefined
  for (const s of COMMON_SOURCES) {
    if (s.pattern.test(working)) {
      source = s.label
      break
    }
  }

  // Extract codec
  let codec: string | undefined
  if (/\b(hevc|h\.?265|x265)\b/i.test(working)) codec = 'HEVC'
  else if (/\b(h\.?264|x264|avc)\b/i.test(working)) codec = 'x264'
  else if (/\b(av1)\b/i.test(working)) codec = 'AV1'

  // Extract audio tags
  const audio: string[] = []
  for (const a of COMMON_AUDIO_PATTERNS) {
    if (a.pattern.test(working)) {
      if (!audio.includes(a.label)) {
        if (a.label === 'Hindi' && audio.includes('Dual Audio')) continue
        if (a.label === 'English' && audio.includes('Dual Audio') && /\bhindi[\s._-]*english\b/i.test(working)) continue
        audio.push(a.label)
      }
    }
  }

  const hasReleaseSignals =
    Boolean(archiveType) ||
    RELEASE_SIGNAL_TEST.test(original) ||
    MEDIA_EXTENSION_REGEX.test(original) ||
    original.includes('.20') ||
    original.includes('.19')

  // Prepare cleaned title string
  let titleSpace = stripTrailingSiteSuffix(working)
  titleSpace = stripLeadingNoisePrefixes(titleSpace)
  titleSpace = titleSpace.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim()

  // Prefer cutting at bracketed/parenthesized release year first (preserves numeric title tokens like "Blade Runner 2049 (2017)")
  let extracted = ''
  if (year) {
    const parenYearMatch = titleSpace.match(new RegExp(`^(.*?)(?:\\s*[(\\[]\\s*${year}\\s*[)\\]])`, 'i'))
    if (parenYearMatch && parenYearMatch[1]?.trim()) {
      extracted = parenYearMatch[1]
    }
  }

  const cutoffSource = extracted || titleSpace
  const cutoffRegex = new RegExp(
    `^(.*?)(?=[\\s\\-:|–—]+(?:\\[(?:19\\d\\d|20\\d\\d|[^\\]]*(?:1080p|720p|480p|2160p|4k|hindi|english|dual|esub|season|complete|${SITE_BRAND_NAMES})[^\\]]*)\\]|\\((?:19\\d\\d|20\\d\\d|season\\s*\\d+|1080p|720p|480p|2160p|4k|hindi|english|dual|dubbed|complete)[^)]*\\)|\\bs\\d{1,2}(?:\\s*[-–]\\s*s?\\d{1,2})?(?:\\s*e(?:p)?\\s*\\d{1,3})?\\b|\\bseason\\s*\\d{1,2}\\b|\\bep(?:isode)?s?\\s*\\d{1,3}(?:\\s*[-–]\\s*\\d{1,3})?\\b|\\b(?:complete|all\\s+episodes|full\\s+season|season\\s+pack|zip\\s+pack)\\b|\\b(?:2160p|1080p|720p|480p|360p|4k|uhd|web-?dl|webrip|bluray|blu-?ray|bdrip|brrip|hdtc|hdrip|dvdrip|hdts|hdtv|camrip|hdcam|x264|x265|h\\.?264|h\\.?265|hevc|av1|10bit|aac|ddp?5\\.?1|atmos|dual\\s+audio|multi\\s+audio|hindi|dubbed|esub|esubs|yts|yify|${SITE_BRAND_NAMES})\\b))`,
    'i'
  )

  let cutResult = ''
  const markerMatch = cutoffSource.match(cutoffRegex)
  if (markerMatch && markerMatch[1]?.trim()) {
    cutResult = markerMatch[1]
  } else if (year) {
    // Also allow cutting at standalone release year after leading tokens (e.g. "1917 2019 1080p" -> "1917")
    const yearIdxMatch = cutoffSource.match(new RegExp(`^(.+?)\\s+${year}\\b`))
    cutResult = yearIdxMatch && yearIdxMatch[1]?.trim() ? yearIdxMatch[1] : cutoffSource
  } else {
    cutResult = cutoffSource
  }

  let cleanTitle = cutResult
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*(?:19\d\d|20\d\d|1080p|720p|480p|2160p|4k|season\s*\d+|hindi|english|dual|dubbed|complete|\d{1,2})[^)]*\)/gi, ' ')
    .replace(/[()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—:|.]+|[\s\-–—:|.]+$/g, '')
    .trim()

  // Strip trailing standalone year if still attached after a non-empty title
  if (year && cleanTitle.length > year.length + 1) {
    cleanTitle = cleanTitle.replace(new RegExp(`\\s+${year}$`), '').trim()
  }

  // Strip trailing standalone category noise (like "Full Movie" / "Hindi Dubbed") only if title stays non-empty
  cleanTitle = cleanTitle
    .replace(/\s+(?:full\s+movie|hindi\s+dubbed|web\s+series|archive)$/i, '')
    .replace(/[\s([{\-–—.|_:]+$/, '')
    .trim()

  return {
    cleanTitle,
    year,
    season,
    episode,
    quality,
    source,
    codec,
    audio: audio.slice(0, 2),
    archiveType,
    hasReleaseSignals,
    isGeneric: isGenericMediaTitle(cleanTitle)
  }
}

export function parseTorrentTitle(raw: string, knownTitle?: string | null): ParsedTorrentInfo {
  const original = (raw || '').trim()
  const knownTrimmed = (knownTitle || '').trim()

  if (!original && !knownTrimmed) {
    return { cleanTitle: 'Unknown', rawTitle: '' }
  }

  const rawInfo = cleanMediaCandidate(original)
  const knownInfo = knownTrimmed ? cleanMediaCandidate(knownTrimmed) : null

  const archiveType = rawInfo.archiveType || knownInfo?.archiveType
  const audio = rawInfo.audio.length > 0 ? rawInfo.audio : (knownInfo?.audio || [])

  let cleanTitle = ''
  const rawUsable = Boolean(rawInfo.cleanTitle && !rawInfo.isGeneric)
  const knownUsable = Boolean(knownInfo?.cleanTitle && !knownInfo.isGeneric)

  if (knownUsable && !rawUsable) {
    // e.g. raw is "Movie.zip" / "S01.1080p.zip" while knownTitle is "Stranger Things" or "The Bear (1080p)"
    cleanTitle = knownInfo!.cleanTitle
  } else if (knownUsable && knownInfo && !knownInfo.hasReleaseSignals) {
    // Clean known title (e.g. from TMDB / site context) keeps exact official punctuation while dropping trailing year/site noise
    cleanTitle = knownInfo.cleanTitle
  } else if (rawUsable) {
    cleanTitle = rawInfo.cleanTitle
  } else if (knownUsable) {
    cleanTitle = knownInfo!.cleanTitle
  } else {
    cleanTitle = rawInfo.cleanTitle || knownInfo?.cleanTitle || stripMediaAndArchiveExtensions(original || knownTrimmed) || original || 'Unknown'
  }

  cleanTitle = cleanTitle.replace(/[\s([{\-–—.]+$/, '').trim()

  return {
    cleanTitle: cleanTitle || original || knownTrimmed || 'Unknown',
    year: rawInfo.year || knownInfo?.year,
    season: rawInfo.season ?? knownInfo?.season,
    episode: rawInfo.episode ?? knownInfo?.episode,
    quality: rawInfo.quality || knownInfo?.quality,
    source: rawInfo.source || knownInfo?.source,
    codec: rawInfo.codec || knownInfo?.codec,
    audio: audio.slice(0, 2),
    rawTitle: original || knownTrimmed,
    archiveType,
    isArchive: Boolean(archiveType),
    isZip: archiveType === 'zip'
  }
}
