import fs from 'fs'
import path from 'path'
import {
  ArchiveFormat,
  ParsedTorrentInfo,
  detectArchiveType,
  isGenericMediaTitle,
  parseTorrentTitle,
  stripMediaAndArchiveExtensions
} from '../shared/downloadTitleParser'

export interface PopupMediaContext {
  initialTitle?: string
  tmdbId?: number
  mediaType?: 'movie' | 'series'
  year?: number
  lastContentTitle?: string
  lastContentUrl?: string
  updatedAt: number
}

export interface ResolvedHttpDownloadInfo {
  fileName: string
  title: string
  archiveType?: ArchiveFormat
  tmdbId?: number
  mediaType?: 'movie' | 'series'
  season?: number
  episode?: number
  wasGenericFileName: boolean
}

export interface DiskArchiveInspection {
  exists: boolean
  hasPlayableVideo: boolean
  archiveType?: ArchiveFormat
  archiveFileName?: string
  archiveFilePath?: string
}

const ARCHIVE_EXTENSION_PRIORITY: Record<string, ArchiveFormat> = {
  '.zip': 'zip',
  '.rar': 'rar',
  '.7z': '7z',
  '.tar': 'tar',
  '.tgz': 'tar'
}

const INTERSTITIAL_OR_HOST_TITLE_REGEX =
  /^(?:just a moment|one moment|attention required|cloudflare|ddos-guard|checking your browser|security check|human verification|verify you are human|please wait|redirecting|loading|access denied|untitled|about:blank|google|google search|search|home|download|downloads|hubcloud|gdflix|gdtot|filepress|filebee|filesdl|fastdl|hdhub4u|katmoviehd|katworld|movies4u)$/i

const NON_CONTENT_HOST_OR_PATH_REGEX =
  /(?:cloudflare|challenges\.|accounts\.google|hubcloud|gdflix|gdtot|filepress|filebee|filesdl|fastdl|gamerxyt|cryptonewz|rockybhai|greenmotors|hblinks|workers\.dev|googleusercontent|sharepoint|1drv\.ms)/i

const INTERMEDIATE_SLUGS = new Set([
  'download',
  'downloads',
  'file',
  'files',
  'drive',
  'd',
  'u',
  'go',
  'link',
  'links',
  'view',
  'watch',
  'get',
  'direct',
  'index',
  'redirect',
  'verify',
  'wait',
  'token',
  'share',
  'search',
  'search html',
  'category',
  'tag',
  'page',
  'wp content',
  'uploads',
  'archives',
  'homelander'
])

export function stripPopupWindowSiteSuffix(windowTitle?: string | null): string | undefined {
  if (!windowTitle || typeof windowTitle !== 'string') return undefined
  const cleaned = windowTitle.split(/\s+[—–|]\s+/)[0]?.trim()
  if (!cleaned || isGenericMediaTitle(cleaned)) return undefined
  return cleaned
}

export function sanitizeDownloadFileName(rawName: string): string {
  return rawName
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function parseContentDispositionFilename(headerValue?: string | null): string | null {
  if (!headerValue || typeof headerValue !== 'string') return null

  const extMatch = headerValue.match(/filename\*\s*=\s*(?:utf-8''|UTF-8'')?([^;\r\n]+)/i)
  if (extMatch && extMatch[1]) {
    const raw = extMatch[1].trim().replace(/^["']|["']$/g, '')
    try {
      const decoded = path.basename(decodeURIComponent(raw)).trim()
      if (decoded) return decoded
    } catch {
      const fallback = path.basename(raw).trim()
      if (fallback) return fallback
    }
  }

  const basicMatch = headerValue.match(/filename\s*=\s*("([^"]+)"|([^;\r\n]+))/i)
  const rawBasic = (basicMatch?.[2] || basicMatch?.[3] || '').trim().replace(/^["']|["']$/g, '')
  if (!rawBasic) return null

  try {
    return path.basename(decodeURIComponent(rawBasic)).trim() || null
  } catch {
    return path.basename(rawBasic).trim() || null
  }
}

function normalizeComparisonTokens(value?: string | null): string[] {
  if (!value) return []
  const cleaned = parseTorrentTitle(value).cleanTitle
  return cleaned
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(token => token.length > 0 && !['the', 'a', 'an', 'and', 'of'].includes(token))
}

export function titlesLikelyReferToSameWork(a?: string | null, b?: string | null): boolean {
  const tokensA = normalizeComparisonTokens(a)
  const tokensB = normalizeComparisonTokens(b)
  if (tokensA.length === 0 || tokensB.length === 0) return false

  const strA = tokensA.join(' ')
  const strB = tokensB.join(' ')
  if (strA === strB) return true
  if (strA.length >= 4 && strB.length >= 4 && (strA.includes(strB) || strB.includes(strA))) {
    return true
  }

  const setB = new Set(tokensB)
  const overlap = tokensA.filter(t => setB.has(t)).length
  const minLen = Math.min(tokensA.length, tokensB.length)
  return minLen >= 2 && overlap >= Math.ceil(minLen * 0.6)
}

export function extractUrlTitleHint(rawUrl?: string | null): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined
  try {
    const parsedUrl = new URL(rawUrl)

    for (const key of ['dn', 'filename', 'file', 'name', 'title', 'q', 's']) {
      const val = parsedUrl.searchParams.get(key)
      if (val && !INTERMEDIATE_SLUGS.has(val.toLowerCase().trim())) {
        const candidate = parseTorrentTitle(val)
        if (candidate.cleanTitle && !isGenericMediaTitle(candidate.cleanTitle)) {
          return val.trim()
        }
      }
    }

    const segments = parsedUrl.pathname
      .split('/')
      .map(seg => {
        try {
          return decodeURIComponent(seg)
        } catch {
          return seg
        }
      })
      .filter(Boolean)

    // Prefer longest slug segment from right to left that yields a meaningful title
    const opaqueIdParents = new Set(['drive', 'file', 'd', 'u', 'go', 'redirect', 'token', 'share', 'v'])
    for (let i = segments.length - 1; i >= 0; i--) {
      const seg = segments[i]
      const prevSeg = i > 0 ? segments[i - 1].toLowerCase() : ''
      if (opaqueIdParents.has(prevSeg) && !/[.\-_\s]/.test(seg)) continue
      const cleanSeg = stripMediaAndArchiveExtensions(seg).replace(/[-_+]+/g, ' ').trim()
      if (!cleanSeg || INTERMEDIATE_SLUGS.has(cleanSeg.toLowerCase())) continue
      if (/^[a-z0-9]{16,}$/i.test(seg)) continue
      const parsed = parseTorrentTitle(seg)
      if (parsed.cleanTitle && !isGenericMediaTitle(parsed.cleanTitle)) {
        return seg
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

export function shouldRecordPopupContentPage(url?: string | null, pageTitle?: string | null): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false
  const cleanPageTitle = (pageTitle || '').trim()
  if (cleanPageTitle) {
    const normalizedForInterstitial = cleanPageTitle.replace(/[.…!\s]+$/g, '').trim()
    const stripped = normalizedForInterstitial.replace(/\s*[-–—|]\s*[^-–—|]+$/, '').trim()
    if (
      INTERSTITIAL_OR_HOST_TITLE_REGEX.test(normalizedForInterstitial) ||
      INTERSTITIAL_OR_HOST_TITLE_REGEX.test(stripped)
    ) {
      return false
    }
    const parsed = parseTorrentTitle(cleanPageTitle)
    if (parsed.cleanTitle && !isGenericMediaTitle(parsed.cleanTitle)) {
      return true
    }
  }

  if (NON_CONTENT_HOST_OR_PATH_REGEX.test(url)) return false
  return Boolean(extractUrlTitleHint(url))
}

function buildDescriptiveArchiveFileName(
  title: string,
  originalFileName: string,
  meta: ParsedTorrentInfo,
  archiveType?: ArchiveFormat
): string {
  const rawExt = path.extname(originalFileName)
  const ext = rawExt || (archiveType ? `.${archiveType}` : '')
  const parts: string[] = [title]
  if (meta.season != null && meta.episode != null) {
    parts.push(`S${String(meta.season).padStart(2, '0')}E${String(meta.episode).padStart(2, '0')}`)
  } else if (meta.season != null) {
    parts.push(`S${String(meta.season).padStart(2, '0')}`)
  }
  if (meta.quality) parts.push(meta.quality)
  if (meta.audio && meta.audio.length > 0) parts.push(meta.audio[0])

  const base = sanitizeDownloadFileName(parts.join(' ')) || sanitizeDownloadFileName(title) || 'Download'
  return ext ? `${base}${ext}` : base
}

export function resolveHttpDownloadInfo(params: {
  url: string
  urlChain?: string[]
  fileName: string
  mimeType?: string
  pageTitle?: string
  referrer?: string
  popupContext?: PopupMediaContext
}): ResolvedHttpDownloadInfo {
  const archiveType =
    detectArchiveType(params.fileName, params.mimeType) ||
    detectArchiveType(params.url, params.mimeType) ||
    params.urlChain?.map(u => detectArchiveType(u, params.mimeType)).find(Boolean)

  let normalizedFileName = (params.fileName || '').trim()
  if (!normalizedFileName) {
    normalizedFileName = path.basename(extractUrlTitleHint(params.url) || 'download')
  }
  const currentExt = path.extname(normalizedFileName).toLowerCase()
  if (archiveType && (!currentExt || currentExt === '.bin' || currentExt === '.php' || currentExt === '.html')) {
    const stem = currentExt ? normalizedFileName.slice(0, -currentExt.length) : normalizedFileName
    normalizedFileName = `${stem || 'archive'}.${archiveType}`
  }

  const fileParsed = parseTorrentTitle(normalizedFileName)
  const fileHasRealTitle = Boolean(fileParsed.cleanTitle && !isGenericMediaTitle(fileParsed.cleanTitle))

  // Collect fallback context candidates in reliability order
  const candidateStrings: string[] = []
  if (params.pageTitle && !INTERSTITIAL_OR_HOST_TITLE_REGEX.test(params.pageTitle.trim())) {
    candidateStrings.push(params.pageTitle.trim())
  }
  if (params.popupContext?.lastContentTitle) {
    candidateStrings.push(params.popupContext.lastContentTitle)
  }
  for (const chainUrl of [...(params.urlChain || []), params.url, params.referrer || '', params.popupContext?.lastContentUrl || '']) {
    const urlHint = extractUrlTitleHint(chainUrl)
    if (urlHint) candidateStrings.push(urlHint)
  }
  if (params.popupContext?.initialTitle) {
    candidateStrings.push(params.popupContext.initialTitle)
  }

  let bestContextParsed: ParsedTorrentInfo | null = null
  for (const cand of candidateStrings) {
    const parsed = parseTorrentTitle(cand)
    if (parsed.cleanTitle && !isGenericMediaTitle(parsed.cleanTitle)) {
      bestContextParsed = parsed
      break
    }
  }

  let resolvedTitle = fileHasRealTitle
    ? fileParsed.cleanTitle
    : (bestContextParsed?.cleanTitle || params.popupContext?.initialTitle || fileParsed.cleanTitle || 'Download')

  const season = fileParsed.season ?? bestContextParsed?.season
  const episode = fileParsed.episode ?? bestContextParsed?.episode
  const quality = fileParsed.quality || bestContextParsed?.quality
  const audio = fileParsed.audio?.length ? fileParsed.audio : bestContextParsed?.audio

  const mergedMeta: ParsedTorrentInfo = {
    ...fileParsed,
    cleanTitle: resolvedTitle,
    season,
    episode,
    quality,
    audio,
    archiveType: archiveType || fileParsed.archiveType
  }

  let finalFileName = normalizedFileName
  const wasGenericFileName = !fileHasRealTitle
  if (wasGenericFileName && resolvedTitle && !isGenericMediaTitle(resolvedTitle)) {
    finalFileName = buildDescriptiveArchiveFileName(resolvedTitle, normalizedFileName, mergedMeta, archiveType)
  }

  const popupInitialTitle = params.popupContext?.initialTitle
  const matchesPopupTmdb = Boolean(
    params.popupContext?.tmdbId &&
    popupInitialTitle &&
    titlesLikelyReferToSameWork(resolvedTitle, popupInitialTitle)
  )

  const tmdbId = matchesPopupTmdb ? params.popupContext?.tmdbId : undefined
  const mediaType: 'movie' | 'series' | undefined =
    (season != null || episode != null)
      ? 'series'
      : (matchesPopupTmdb ? params.popupContext?.mediaType : undefined)

  // If TMDB context title is clean and matches (preserves punctuation like "Dune: Part Two"), prefer it
  if (matchesPopupTmdb && popupInitialTitle && !isGenericMediaTitle(popupInitialTitle)) {
    resolvedTitle = parseTorrentTitle(popupInitialTitle, popupInitialTitle).cleanTitle
  }

  return {
    fileName: finalFileName,
    title: resolvedTitle,
    archiveType,
    tmdbId,
    mediaType,
    season,
    episode,
    wasGenericFileName
  }
}

export function ensureUniqueHttpFileName(
  downloadRoot: string,
  desiredFileName: string,
  wasGenericFileName: boolean
): string {
  const safeName = desiredFileName.replace(/[<>:"/\\|?*]+/g, '_').trim() || 'download'
  if (!wasGenericFileName) return safeName

  const parsed = path.parse(safeName)
  let candidate = safeName
  for (let i = 2; i <= 50; i++) {
    const savePath = path.join(downloadRoot, candidate)
    const partPath = `${savePath}.part`
    if (!fs.existsSync(savePath) && !fs.existsSync(partPath)) {
      return candidate
    }
    candidate = `${parsed.name} (${i})${parsed.ext}`
  }
  return `${parsed.name}-${Date.now()}${parsed.ext}`
}

export function inspectDownloadPathArchiveState(
  candidatePaths: string[],
  isVideoFile: (filePath: string) => boolean
): DiskArchiveInspection {
  let exists = false
  let hasPlayableVideo = false
  const archives: { name: string; fullPath: string; type: ArchiveFormat; size: number }[] = []

  const scanDir = (dir: string, depth: number) => {
    if (depth > 2) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    if (entries.length > 0) exists = true
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name.startsWith('._extract_')) continue
        scanDir(fullPath, depth + 1)
      } else if (entry.isFile()) {
        if (isVideoFile(entry.name)) {
          hasPlayableVideo = true
        } else {
          const ext = path.extname(entry.name).toLowerCase()
          const archiveType = ARCHIVE_EXTENSION_PRIORITY[ext]
          if (archiveType) {
            let size = 0
            try { size = fs.statSync(fullPath).size } catch {}
            if (size > 0) {
              archives.push({ name: entry.name, fullPath, type: archiveType, size })
            }
          }
        }
      }
    }
  }

  for (const cand of candidatePaths) {
    if (!cand) continue
    try {
      if (!fs.existsSync(cand)) continue
      const stat = fs.statSync(cand)
      if (stat.isFile()) {
        if (stat.size > 0) exists = true
        if (isVideoFile(cand)) {
          hasPlayableVideo = true
        } else {
          const ext = path.extname(cand).toLowerCase()
          const archiveType = ARCHIVE_EXTENSION_PRIORITY[ext]
          if (archiveType && stat.size > 0) {
            archives.push({ name: path.basename(cand), fullPath: cand, type: archiveType, size: stat.size })
          }
        }
      } else if (stat.isDirectory()) {
        scanDir(cand, 0)
      }
    } catch {
      // Ignore inaccessible path
    }
  }

  if (archives.length > 0 && !hasPlayableVideo) {
    // Prefer .zip first, then largest archive file
    archives.sort((a, b) => {
      if (a.type === 'zip' && b.type !== 'zip') return -1
      if (b.type === 'zip' && a.type !== 'zip') return 1
      return b.size - a.size
    })
    return {
      exists,
      hasPlayableVideo: false,
      archiveType: archives[0].type,
      archiveFileName: archives[0].name,
      archiveFilePath: archives[0].fullPath
    }
  }

  return {
    exists,
    hasPlayableVideo,
    archiveType: undefined
  }
}
