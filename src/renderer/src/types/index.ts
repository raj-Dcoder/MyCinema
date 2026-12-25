export type WatchlistIntent = 'asap' | 'weekend' | 'someday'

export interface Video {
  id: number
  title: string
  file_path: string
  type: 'movie' | 'series' | 'video'
  series_name?: string
  season?: number
  episode?: number
  duration?: number
  poster_path?: string
  backdrop_path?: string
  still_path?: string
  logo_path?: string
  overview?: string
  tagline?: string
  genres?: string
  last_watched_time?: number
  completed?: boolean
  added_at?: string
  updated_at?: string
  episode_count?: number
  version_count?: number
  is_preferred?: boolean
  file_size?: number
  file_mtime?: number
  folder_name?: string
  vote_average?: number
  release_year?: number
  release_date?: string
  tmdb_id?: number
  imdb_id?: string
  isExternal?: boolean
  is_favorite?: boolean
  is_watchlist?: boolean
  category?: string
  origin_country?: string[]
  original_language?: string
  is_indian?: boolean
  popularity?: number
  streamUrl?: string
  streamReferrer?: string
  streamUserAgent?: string
  is_released_ott?: boolean
  // Watch-later intent lane: ASAP (up next) · Weekend (cozy binge) · Someday (backlog).
  // External rows use `priority`; local rows use `watchlist_priority`. Both are
  // normalized into `priority` by getWatchlist — the extras below are aliases
  // for rows built before normalization (trending cards, restored backups).
  priority?: WatchlistIntent | string
  watchlist_priority?: WatchlistIntent | string
  watchlistPriority?: WatchlistIntent | string
  media_type?: 'movie' | 'tv'
  keywords?: string[]
  streamSourceId?: string
  sourceMagnet?: string
  fetchedSources?: any[]
  // Online resume (#1): explicit seek target + whether the magnet was re-found.
  resumeFrom?: number
  sourceRefreshed?: boolean
  isOnlineResume?: boolean
  // #2: card points at the computed next episode (unwatched) rather than a
  // partially-watched one.
  isNextEpisode?: boolean
  onlineNextEpisode?: boolean
  // #3: that next episode dropped since the user last caught up.
  onlineNewEpisode?: boolean
  // #4: movie has dropped on OTT / Digital
  onlineOttRelease?: boolean
  ottPlatform?: string
  // Original torrent file position (?file=) — pins resume to the exact file
  // for packs whose filenames carry no parseable S/E tags.
  fileIndex?: number
  // Continuous local playlist / queue playback support
  playlist?: Video[]
  playlistIndex?: number
  season_number?: number
  episode_number?: number
  progress_percent?: number
}

export interface TmdbProvider {
  provider_id?: number
  provider_name: string
  logo_path: string
  link?: string | null
  direct_url?: string | null
  isStreaming?: boolean
  isVod?: boolean
  sourceRegion?: string
}

export interface TmdbCreditPerson {
  id: number
  name: string
  character?: string | null
  job?: string | null
  department?: string | null
  episodeCount?: number | null
  profilePath?: string | null
}

export interface TmdbExtraVideo {
  id: string
  key: string
  name: string
  type: string
  site: string
}

export interface TmdbPersonCreditItem {
  id: number
  title: string
  mediaType: 'movie' | 'series'
  role: string | null
  releaseDate: string | null
  releaseYear?: number
  posterPath: string | null
  backdropPath: string | null
  voteAverage?: number
  overview: string | null
}

export interface TmdbPersonDetails {
  id: number
  name: string
  biography: string | null
  birthday: string | null
  deathday: string | null
  placeOfBirth: string | null
  knownForDepartment: string | null
  profilePath: string | null
  externalIds: {
    imdbId: string | null
    instagramId: string | null
    twitterId: string | null
  }
  knownFor: TmdbPersonCreditItem[]
}

export interface TmdbImageItem {
  filePath: string
  thumbUrl: string
  fullUrl: string
  width?: number
  height?: number
}

export interface TmdbDiscoverVibeResult {
  id: number
  title: string
  mediaType: 'movie' | 'series'
  releaseDate: string | null
  releaseYear?: number
  posterPath: string | null
  backdropPath: string | null
  voteAverage?: number
  overview: string | null
}

export interface TmdbReleaseInfo {
  releaseDate: string | null
  title?: string | null
  originalTitle?: string | null
  spokenLanguages?: string[]
  cast?: TmdbCreditPerson[]
  crew?: TmdbCreditPerson[]
  certification?: string | null
  certificationRegion?: string | null
  digitalReleaseDate?: string | null
  digitalNote?: string | null
  providers: TmdbProvider[]
  type: 'theatrical' | 'digital' | 'tv' | null
  justWatchLink?: string | null
  region?: string | null
  budget?: number | null
  revenue?: number | null
  status?: string | null
  originalLanguage?: string | null
  networks?: Array<{
    id: number
    name: string
    logoPath: string | null
  }>
  nextEpisodeToAir?: {
    seasonNumber: number
    episodeNumber: number
    name: string | null
    airDate: string
  } | null
  images?: {
    backdrops: TmdbImageItem[]
    posters: TmdbImageItem[]
  }
  productionCompanies?: Array<{
    id: number
    name: string
    logoPath: string | null
  }>
  videos?: TmdbExtraVideo[]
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

// ─── Focus Tube ───────────────────────────────────────────────────────────────

export interface FtCategory {
  id: number
  name: string
  color: string
  position: number
  channelCount?: number
  playlistCount?: number
  unseenCount?: number
}

export interface FtChannel {
  channelId: string
  title: string
  handle: string | null
  avatarUrl: string | null
  url: string
  hideShorts: boolean
  position: number
  lastFetched: string | null
  lastError: string | null
  categoryIds: number[]
}

export interface FtPlaylist {
  playlistId: string
  channelId: string | null
  channelTitle: string | null
  title: string
  thumbnailUrl: string | null
  url: string
  position: number
  lastFetched: string | null
  lastError: string | null
  categoryIds: number[]
  videoCount?: number
}

export interface FtYouTubeImportChannel {
  channelId: string
  title: string
  handle: null
  avatarUrl: string | null
}

export interface FtYouTubeImportStatus {
  configured: boolean
  secureStorage: boolean
  connected: boolean
  hasSavedCredentials?: boolean
  error?: string
}

export interface FtYouTubeImportLoadResult {
  channels: FtYouTubeImportChannel[]
  complete: boolean
  pages: number
  error?: string
  cancelled?: boolean
}

export interface FtYouTubeImportRefreshProgress {
  requestId: string
  completed: number
  total: number
  channelId: string
  ok: boolean
  added: number
  error?: string
}

export interface FtVideo {
  videoId: string
  channelId: string
  channelTitle: string
  channelAvatarUrl?: string | null
  channelHandle?: string | null
  title: string
  thumbnail?: string | null
  publishedAt: string
  duration: number | null
  isLive: boolean
  isShort: boolean
  views: number | null
  description: string | null
  embeddable: boolean
  firstSeenAt: string
  seen: boolean
  seenAt: string | null
  saved: boolean
  position: number
  playlistId?: string | null
  playlistTitle?: string | null
}

export interface FtFeedOptions {
  categoryId: number | null
  includeSeen?: boolean
  includeSavedOnly?: boolean
  hideShorts?: boolean
  limit?: number
  search?: string | null
  sortOrder?: 'newest' | 'oldest'
  dateFilter?: 'all' | 'today' | 'week'
}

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

export interface FtVideoChannel {
  channelId: string
  title: string
  handle?: string | null
  avatarUrl?: string | null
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
