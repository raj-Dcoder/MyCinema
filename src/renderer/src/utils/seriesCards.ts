import { Video } from '../types'
import { getEpisodeIdentity, pickPreferredVersion } from './mediaVersions'

const getSeriesKey = (video: Video) => video.series_name?.trim().toLowerCase()

const getProgressUpdatedTime = (video: Video) => {
  if (!video.updated_at) return 0
  const timestamp = new Date(video.updated_at).getTime()
  return Number.isFinite(timestamp) ? timestamp : 0
}

const isInProgressEpisode = (video: Video) => {
  return video.type === 'series' && !video.completed && (video.last_watched_time ?? 0) > 0
}

export function groupSeriesCards(videos: Video[]) {
  const seriesEpisodes = videos.filter(video => video.type === 'series' && video.series_name)
  const episodeIds = new Map<string, Set<string>>()
  const fallbackBySeries = new Map<string, Video>()
  const resumeBySeries = new Map<string, Video>()
  const watchlistBySeries = new Set<string>()
  const versionsByEpisode = new Map<string, Video[]>()

  for (const episode of seriesEpisodes) {
    const key = getSeriesKey(episode)
    if (key && episode.is_watchlist) {
      watchlistBySeries.add(key)
    }
    const episodeKey = getEpisodeIdentity(episode)
    const versions = versionsByEpisode.get(episodeKey) || []
    versions.push(episode)
    versionsByEpisode.set(episodeKey, versions)
  }

  for (const versions of versionsByEpisode.values()) {
    const episode = pickPreferredVersion(versions)
    if (!episode) continue
    const key = getSeriesKey(episode)
    if (!key) continue

    const ids = episodeIds.get(key) || new Set<string>()
    ids.add(getEpisodeIdentity(episode))
    episodeIds.set(key, ids)
    const existingFallback = fallbackBySeries.get(key)
    if (!existingFallback) {
      fallbackBySeries.set(key, episode)
    } else {
      const currentHasPoster = Boolean(existingFallback.poster_path && !existingFallback.poster_path.includes('-snap.jpg'))
      const newHasPoster = Boolean(episode.poster_path && !episode.poster_path.includes('-snap.jpg'))
      if (!currentHasPoster && newHasPoster) {
        fallbackBySeries.set(key, episode)
      } else if (currentHasPoster === newHasPoster) {
        const currentSeason = Number(existingFallback.season ?? 1)
        const newSeason = Number(episode.season ?? 1)
        if (newSeason < currentSeason || (newSeason === currentSeason && Number(episode.episode ?? 0) < Number(existingFallback.episode ?? 0))) {
          fallbackBySeries.set(key, episode)
        }
      }
    }

    if (isInProgressEpisode(episode)) {
      const currentResume = resumeBySeries.get(key)
      if (!currentResume || getProgressUpdatedTime(episode) > getProgressUpdatedTime(currentResume)) {
        resumeBySeries.set(key, episode)
      }
    }
  }

  return Array.from(fallbackBySeries.entries()).map(([key, fallback]) => {
    const chosen = resumeBySeries.get(key) || fallback
    return {
      ...chosen,
      is_watchlist: watchlistBySeries.has(key) || Boolean(chosen.is_watchlist),
      episode_count: episodeIds.get(key)?.size || 1
    }
  })
}
