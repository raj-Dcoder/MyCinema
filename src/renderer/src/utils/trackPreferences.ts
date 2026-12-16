import type { Video } from '../types'

export const SERIES_SUBTITLE_AUTO_LOAD_VALUE = 'external'

export interface TrackMatchCandidate {
  id: string
  label: string
  index: number
  language?: string
  title?: string
  isExternal?: boolean
}

export interface StoredTrackPreference {
  v: 2
  off?: boolean
  id?: string
  label: string
  language?: string
  title?: string
  occurrence: number
  index: number
  isExternal?: boolean
}

function normalizeText(value?: string | null): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function isMeaningfulLanguage(language?: string | null): boolean {
  const normalized = normalizeText(language)
  return Boolean(normalized && normalized !== 'unknown' && normalized !== 'und')
}

export function isGenericTrackLabel(label?: string | null): boolean {
  return /^track\s+\d+$/i.test((label || '').trim())
}

export function formatTrackLabel(track: any, defaultIndex: number): string {
  let langName = ''
  if (track?.language && track.language !== 'und' && track.language !== 'Unknown') {
    try {
      const displayNames = new Intl.DisplayNames(['en'], { type: 'language' })
      langName = displayNames.of(track.language) || track.language
    } catch {
      langName = String(track.language).toUpperCase()
    }
  }

  if (langName) {
    langName = langName.charAt(0).toUpperCase() + langName.slice(1)
  }

  const title = track?.title
  if (
    title &&
    title.toLowerCase() !== track?.language?.toLowerCase() &&
    title.toLowerCase() !== langName.toLowerCase()
  ) {
    return langName ? `${langName} (${title})` : title
  }

  if (langName) return langName
  return `Track ${defaultIndex}`
}

export function buildSubtitleCandidates(
  externalSubtitlePath: string | null | undefined,
  embeddedSubs: any[] | null | undefined
): TrackMatchCandidate[] {
  const candidates: TrackMatchCandidate[] = []
  let idx = 0

  if (externalSubtitlePath) {
    candidates.push({
      id: 'external-0',
      label: 'External SRT',
      index: idx++,
      isExternal: true,
    })
  }

  for (const sub of embeddedSubs || []) {
    candidates.push({
      id: `embedded-${sub.index}`,
      label: formatTrackLabel(sub, sub.index),
      index: idx++,
      language: sub.language,
      title: sub.title,
      isExternal: false,
    })
  }

  return candidates
}

/**
 * Computes a stable localStorage key scope so series episodes (and queued playlists)
 * share audio/subtitle preferences while standalone movies stay isolated per movie.
 */
export function getPreferenceSeriesKey(video: Video): string {
  if (video.type === 'series') {
    if (video.series_name && video.series_name.trim()) {
      return `series_${video.series_name}`
    }
    if (video.tmdb_id) {
      return `series_tmdb_${video.tmdb_id}`
    }
    if (video.title && video.title.trim()) {
      return `series_${video.title.trim()}`
    }
  }

  if (Array.isArray(video.playlist) && video.playlist.length > 1) {
    if (video.folder_name && video.folder_name.trim()) {
      return `playlist_${video.folder_name.trim()}`
    }
    const first = video.playlist[0]
    return `playlist_${first?.id || first?.title || 'queue'}`
  }

  return `movie_${video.id || video.file_path || video.title || 'single'}`
}

export function getAudioPrefStorageKey(seriesKey: string): string {
  return `mycinema_audio_pref_${seriesKey}`
}

export function getSubtitlePrefStorageKey(seriesKey: string): string {
  return `mycinema_sub_pref_${seriesKey}`
}

export function getSeriesSubtitleAutoLoadStorageKey(seriesKey: string): string {
  return `mycinema_series_subtitle_auto_${seriesKey}`
}

export function serializeTrackPreference(
  candidates: TrackMatchCandidate[],
  selectedId: string | null
): string {
  if (selectedId === null) {
    return 'Off'
  }

  const targetIdx = candidates.findIndex(c => c.id === selectedId)
  const target = targetIdx >= 0 ? candidates[targetIdx] : undefined
  if (!target) {
    return selectedId === 'external-0' ? 'External SRT' : selectedId
  }

  const normalizedLabel = normalizeText(target.label)
  let occurrence = 0
  for (let i = 0; i < targetIdx; i++) {
    if (normalizeText(candidates[i].label) === normalizedLabel) {
      occurrence += 1
    }
  }

  const payload: StoredTrackPreference = {
    v: 2,
    id: target.id,
    label: target.label,
    language: target.language,
    title: target.title,
    occurrence,
    index: targetIdx,
    isExternal: target.isExternal,
  }
  return JSON.stringify(payload)
}

export function parseStoredTrackPreference(raw: string | null | undefined): StoredTrackPreference | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed === 'Off') {
    return { v: 2, off: true, label: 'Off', occurrence: 0, index: -1 }
  }

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object') {
        if (parsed.off) {
          return { v: 2, off: true, label: 'Off', occurrence: 0, index: -1 }
        }
        return {
          v: 2,
          id: typeof parsed.id === 'string' ? parsed.id : undefined,
          label: typeof parsed.label === 'string' ? parsed.label : '',
          language: typeof parsed.language === 'string' ? parsed.language : undefined,
          title: typeof parsed.title === 'string' ? parsed.title : undefined,
          occurrence: Number.isFinite(parsed.occurrence) ? Math.max(0, Number(parsed.occurrence)) : 0,
          index: Number.isFinite(parsed.index) ? Number(parsed.index) : 0,
          isExternal: typeof parsed.isExternal === 'boolean' ? parsed.isExternal : undefined,
        }
      }
    } catch {
      // Fall through to legacy plain-label parsing
    }
  }

  return {
    v: 2,
    label: trimmed,
    occurrence: 0,
    index: -1,
  }
}

export function isStoredTrackPreferenceOff(raw: string | null | undefined): boolean {
  return Boolean(parseStoredTrackPreference(raw)?.off)
}

export function findMatchingTrackCandidate(
  candidates: TrackMatchCandidate[],
  rawPref: string | null | undefined
): TrackMatchCandidate | null {
  if (candidates.length === 0) return null
  const pref = parseStoredTrackPreference(rawPref)
  if (!pref || pref.off) return null

  const prefLabel = normalizeText(pref.label)
  const prefGeneric = isGenericTrackLabel(pref.label)

  // Generic fallback labels like "Track 4" encode raw stream indices that can shift across
  // episodes when audio/attachment stream counts change; match by track position first.
  if (prefGeneric && pref.index >= 0) {
    const pool =
      typeof pref.isExternal === 'boolean'
        ? candidates.filter(c => Boolean(c.isExternal) === pref.isExternal)
        : candidates
    if (pref.index < candidates.length && (typeof pref.isExternal !== 'boolean' || Boolean(candidates[pref.index].isExternal) === pref.isExternal)) {
      return candidates[pref.index]
    }
    if (pool.length > 0) {
      return pool[Math.min(pref.index, pool.length - 1)]
    }
  }

  // 1. External SRT preference
  if (pref.isExternal === true || prefLabel === 'external srt') {
    const ext = candidates.find(c => c.isExternal || normalizeText(c.label) === 'external srt')
    if (ext) return ext
  }

  // 2. Match by normalized label + occurrence (distinguishes 2nd/3rd "English" track from 1st)
  if (prefLabel) {
    const labelPool =
      pref.isExternal === false
        ? candidates.filter(c => !c.isExternal && normalizeText(c.label) === prefLabel)
        : candidates.filter(c => normalizeText(c.label) === prefLabel)

    if (labelPool.length > 0) {
      const clampedIdx = Math.min(Math.max(0, pref.occurrence), labelPool.length - 1)
      return labelPool[clampedIdx]
    }
  }

  // 3. Match by language (+ title if available) when display labels differ slightly across episodes
  if (isMeaningfulLanguage(pref.language)) {
    const prefLang = normalizeText(pref.language)
    const prefTitle = normalizeText(pref.title)
    const langPool = candidates.filter(c => normalizeText(c.language) === prefLang)
    if (langPool.length > 0) {
      if (prefTitle) {
        const titlePool = langPool.filter(c => normalizeText(c.title) === prefTitle)
        if (titlePool.length > 0) {
          return titlePool[Math.min(Math.max(0, pref.occurrence), titlePool.length - 1)]
        }
      }
      return langPool[Math.min(Math.max(0, pref.occurrence), langPool.length - 1)]
    }
  }

  // 4. If the target episode has an untagged track at the same position, preserve positional choice
  if (pref.index >= 0 && pref.index < candidates.length) {
    const atIndex = candidates[pref.index]
    if (!isMeaningfulLanguage(atIndex.language) || isGenericTrackLabel(atIndex.label)) {
      return atIndex
    }
  }

  return null
}

export function resolveRestoredSubtitleId(
  candidates: TrackMatchCandidate[],
  options: {
    savedSubPref: string | null | undefined
    seriesSubtitleAutoLoad: string | null | undefined
    isSeries: boolean
    hasExternalSrt: boolean
  }
): string | null {
  const { savedSubPref, seriesSubtitleAutoLoad, isSeries, hasExternalSrt } = options
  const parsed = parseStoredTrackPreference(savedSubPref)
  if (parsed?.off) return null

  const matched = findMatchingTrackCandidate(candidates, savedSubPref)
  if (matched) return matched.id

  // Only auto-load external SRT when no non-external subtitle preference is saved
  const wantsExternalAutoLoad =
    isSeries &&
    hasExternalSrt &&
    seriesSubtitleAutoLoad === SERIES_SUBTITLE_AUTO_LOAD_VALUE &&
    (!parsed || parsed.isExternal === true || normalizeText(parsed.label) === 'external srt')

  if (wantsExternalAutoLoad) {
    const ext = candidates.find(c => c.id === 'external-0')
    if (ext) return ext.id
  }

  return null
}
