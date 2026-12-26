/// <reference types="vite/client" />

import { electronAPI } from '@electron-toolkit/preload'

interface ImportMetaEnv {
  readonly VITE_MYCINEMA_SHARE_BASE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

export type DeleteMode = 'trash' | 'permanent' | 'metadata-only'

export interface DeleteResult {
  ok: boolean
  deletedCount: number
  failedPaths: string[]
  errorCode?: string
  errorMessage?: string
  freedBytes: number
  removedMetadataOnly?: boolean
}

interface Api {
  selectFolder: () => Promise<string | null>
  getVideos: () => Promise<any[]>
  deleteVideoFile: (video: any, options?: { mode?: DeleteMode }) => Promise<DeleteResult>
  getVideoProgress: (videoId: number) => Promise<any>
  updateVideoProgress: (videoId: number, time: number, completed: boolean, isClosing?: boolean) => void
  scanFolder: (path: string) => Promise<void>
  getContinueWatching: () => Promise<any[]>
  playVideo: (videoId: number) => Promise<any>
  findVideoByTmdbId: (tmdbId: number) => Promise<any>
  getSeriesInfo: (seriesName: string) => Promise<any[]>
  setPreferredVideoVersion: (videoId: number) => Promise<boolean>
  getSubtitlePath: (filePath: string) => Promise<string | null>
  getEmbeddedSubtitles: (filePath: string) => Promise<any[]>
  getEmbeddedAudio: (filePath: string) => Promise<any[]>
  preConvertSubtitle: (filePath: string, trackIndex: number, isExternal: boolean) => Promise<string | null>
  onOpenExternalFile: (callback: (filePath: string) => void) => () => void
  getPendingExternalFile: () => Promise<string | null>
  getPendingExternalFileSync?: () => string | null
  onLibraryUpdated: (callback: () => void) => () => void
  removeAllLibraryUpdateListeners: () => void
  getFolders: () => Promise<any[]>
  removeFolder: (folderPath: string) => Promise<boolean>
  exportUserBackup: () => Promise<{
    exported: boolean
    canceled?: boolean
    filePath?: string
    folders?: number
    externalWatchlist?: number
    localWatchlist?: number
    favorites?: number
    streamProgress?: number
    followedSeries?: number
    followedMovies?: number
    focusTubeCategories?: number
    focusTubeChannels?: number
    error?: string
  }>
  importUserBackup: () => Promise<{
    imported: boolean
    canceled?: boolean
    filePath?: string
    foldersAdded?: number
    foldersScanned?: number
    foldersMissing?: number
    externalWatchlistImported?: number
    localWatchlistRestored?: number
    favoritesRestored?: number
    streamProgressRestored?: number
    followedSeriesRestored?: number
    followedMoviesRestored?: number
    focusTubeCategoriesRestored?: number
    focusTubeChannelsRestored?: number
    error?: string
  }>
  clearAllData: () => Promise<boolean>
  fetchTrending: (type: 'movie' | 'series', forceRefresh?: boolean) => Promise<any[]>
  fetchTrendingIndia: (type?: 'movie' | 'series', forceRefresh?: boolean) => Promise<any[]>
  fetchTrendingKdrama: (forceRefresh?: boolean) => Promise<any[]>
  fetchTrendingAnime: (forceRefresh?: boolean) => Promise<any[]>
  fetchTrendingNetflix: (type: 'movie' | 'series', forceRefresh?: boolean) => Promise<any[]>
  fetchTrendingPrimeVideo: (type: 'movie' | 'series', forceRefresh?: boolean) => Promise<any[]>
  fetchTrendingJioHotstar: (type: 'movie' | 'series', forceRefresh?: boolean) => Promise<any[]>
  fetchTrendingAppleTv: (type: 'movie' | 'series', forceRefresh?: boolean) => Promise<any[]>
  fetchRecentlyReleased: (type: 'movie' | 'series', forceRefresh?: boolean) => Promise<any[]>
  fetchUpcoming: (type: 'movie' | 'series', forceRefresh?: boolean) => Promise<any[]>
  getTmdbTitleLogo: (type: 'movie' | 'series', tmdbId: number) => Promise<string | null>
  getTmdbMetadata: (params: { videoId?: number; title: string; type: 'movie' | 'series'; year?: number | null; tmdbId?: number | null }) => Promise<{
    poster_path: string | null
    backdrop_path: string | null
    overview: string | null
    tagline: string | null
    genres: string | null
    tmdb_id: number | null
    vote_average: number | null
    release_year: number | null
  } | null>
  getTmdbReleaseInfo: (id: number, type: 'movie' | 'series') => Promise<import('./types').TmdbReleaseInfo | null>
  getTmdbPersonDetails: (personId: number) => Promise<import('./types').TmdbPersonDetails | null>
  discoverTmdbByKeyword: (keyword: string) => Promise<import('./types').TmdbDiscoverVibeResult[]>
  getTmdbFranchise: (movieId: number) => Promise<import('./types').TmdbFranchise | null>
  getTmdbKeywords: (id: number, type: 'movie' | 'series') => Promise<string[]>
  saveVideoKeywords: (id: number, keywords: string[]) => Promise<any>
  getTmdbTrailer: (params: { tmdbId?: number | null; title: string; type: 'movie' | 'series'; year?: number | null; seasonNumber?: number | null; preferLatestSeason?: boolean }) => Promise<any | null>
  getTmdbSeriesCatalog: (tmdbId: number) => Promise<Array<{ seasonNumber: number; episodeNumber: number; name: string; overview: string | null; airDate: string | null; stillPath: string | null; released: boolean }>>
  getIntroDbSegments: (params: { imdbId?: string | null; tmdbId?: number | null; season?: number | null; episode?: number | null; filePath?: string | null; duration?: number | null }) => Promise<{
    imdbId: string | null
    season: number | null
    episode: number | null
    segments: Array<{
      type: 'intro' | 'recap' | 'outro'
      startSec: number
      endSec: number
      confidence: number | null
      submissionCount: number | null
      updatedAt: string | null
      source: 'theintrodb' | 'introdb' | 'chapters'
    }>
    sources: Array<'theintrodb' | 'introdb' | 'chapters'>
    error?: string
  }>
  getPendingSharedMediaTarget: () => Promise<{ type: 'movie' | 'series'; tmdbId: number; source?: any } | null>
  getPendingSharedCollectionTarget: () => Promise<any | null>
  getCollectionShareData: (collectionId: number) => Promise<{ encoded: string; items: number }>
  getCollectionShareFile: (collectionId: number) => Promise<{ filename?: string; json?: string; items?: number; error?: string }>
  openChatShare: (target: 'whatsapp', text: string) => Promise<{ opened: boolean; via?: string; error?: string }>
  importSharedCollection: (payload: any) => Promise<{ imported: boolean; id?: number; matched?: number; addedOnline?: number; total?: number; error?: string }>
  onOpenSharedCollection: (callback: (payload: any) => void) => () => void
  getSharedMediaByTmdbId: (type: 'movie' | 'series', tmdbId: number) => Promise<any | null>
  onOpenSharedMedia: (callback: (target: { type: 'movie' | 'series'; tmdbId: number; source?: any }) => void) => () => void
  toggleFavorite: (id: number) => Promise<number | null>
  toggleWatchlist: (id: number) => Promise<number | null>
  addLocalToWatchlist: (id: number, category: string, priority?: string) => Promise<any>
  addToWatchlistExternal: (item: any) => Promise<any>
  removeFromWatchlistExternal: (tmdbId: number) => Promise<any>
  setWatchlistPriority: (input: { videoId?: number | null; tmdbId?: number | null; isExternal?: boolean; priority: string }) => Promise<any>
  getWatchlist: () => Promise<any[]>
  getFavorites: () => Promise<any[]>
  getCollections: () => Promise<any[]>
  getCollectionMembers: (collectionId: number) => Promise<any[]>
  createCollection: (input: any) => Promise<any>
  updateCollection: (collectionId: number, patch: any) => Promise<any>
  deleteCollection: (collectionId: number) => Promise<boolean>
  reorderCollections: (ids: number[]) => Promise<boolean>
  pinCollectionVideo: (collectionId: number, videoId: number) => Promise<boolean>
  unpinCollectionVideo: (collectionId: number, videoId: number) => Promise<boolean>
  addCollectionExternal: (collectionId: number, item: any) => Promise<any>
  removeCollectionExternal: (externalId: number) => Promise<boolean>
  exportCollection: (collectionId: number) => Promise<{ exported: boolean; canceled?: boolean; filePath?: string; items?: number; error?: string }>
  importCollection: () => Promise<{ imported: boolean; canceled?: boolean; filePath?: string; id?: number; matched?: number; addedOnline?: number; total?: number; error?: string }>
  onUpdateDownloaded: (callback: (info: { version?: string; releaseSummary?: string }) => void) => () => void
  onUpdateStatusChanged: (callback: (status: {
    status: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'
    version?: string
    percent?: number
    releaseSummary?: string
    error?: string
    checkedAt?: string
  }) => void) => () => void
  onOpenUpdatesTab: (callback: () => void) => () => void
  getUpdateStatus: () => Promise<{
    ready: boolean
    version?: string
    status?: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'
    percent?: number
    releaseSummary?: string
    error?: string
    checkedAt?: string
  }>
  checkForUpdates: () => Promise<{
    status: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'
    version?: string
    percent?: number
    releaseSummary?: string
    error?: string
    checkedAt?: string
    devMode?: boolean
  }>
  installUpdate: () => void
  // Torrent download APIs
  searchTMDB: (query: string) => Promise<any[]>
  getEndScreenFacts: (params: { title: string; type: 'movie' | 'series'; year?: number | null; tmdbId?: number | null }) => Promise<{ facts: string[]; sourceTitle: string } | null>
  searchTorrentSources: (title: string, year: string, mediaType: string, tmdbId: number, requestId?: string) => Promise<any[]>
  cancelTorrentSourceSearch: (requestId: string) => Promise<boolean>
  onTorrentSourcesProgress: (callback: (data: any) => void) => () => void
  startTorrentDownload: (magnetUrl: string, title: string, tmdbId?: number, name?: string, media?: { mediaType?: 'movie' | 'series'; season?: number; episode?: number }) => Promise<string | boolean>
  cancelTorrentDownload: (id: string) => Promise<boolean>
  removeDownload: (id: string, deleteFile?: boolean, options?: { mode?: DeleteMode }) => Promise<DeleteResult>
  pauseResumeTorrent: (id: string) => Promise<boolean>
  retryTorrentDownload: (id: string) => Promise<boolean>
  getMaxConcurrentDownloads: () => Promise<number>
  setMaxConcurrentDownloads: (value: number) => Promise<number>
  getDownloadSpeedLimit: () => Promise<number>
  setDownloadSpeedLimit: (bytesPerSec: number) => Promise<number>
  reorderQueuedDownload: (id: string, direction: 'top' | 'up' | 'down') => Promise<boolean>
  getPostDownloadAction: () => Promise<'none' | 'close-app' | 'sleep' | 'shutdown'>
  setPostDownloadAction: (action: 'none' | 'close-app' | 'sleep' | 'shutdown') => Promise<'none' | 'close-app' | 'sleep' | 'shutdown'>
  cancelPostDownloadAction: () => Promise<'none'>
  onPostDownloadActionChanged: (callback: (action: 'none' | 'close-app' | 'sleep' | 'shutdown') => void) => () => void
  onPostDownloadActionPending: (callback: (payload: { action: 'close-app' | 'sleep' | 'shutdown'; countdownSeconds: number }) => void) => () => void
  setTaskbarProgress?: (progress: number, mode?: 'normal' | 'paused' | 'error' | 'indeterminate' | 'none') => Promise<void>
  getActiveDownloads: () => Promise<any[]>
  getPlayableVideoForDownload?: (downloadId: string) => Promise<any | null>
  getDetailMediaForDownload?: (downloadId: string) => Promise<any | null>
  extractDownloadArchive?: (downloadId: string) => Promise<{
    ok: boolean
    code?: string
    error?: string
    alreadyExtracted?: boolean
    finalPath?: string
    requiredBytes?: number
    freeBytes?: number
    shortfallBytes?: number
  }>
  prepareTorrentStream: (id: string) => Promise<{ url?: string; fileName?: string; size?: number; error?: string }>
  startTempStream: (magnetUrl: string, title?: string, options?: { fileIndex?: number; season?: number; episode?: number }) => Promise<{ url?: string; fileName?: string; size?: number; streamId?: string; parsedSeason?: number | null; parsedEpisode?: number | null; error?: string }>
  stopTempStream: (id: string) => Promise<boolean>
  prioritizeTempFiles: (streamId: string, fileIndexes: number[]) => Promise<boolean>
  getTempStreamEpisodes: (streamId: string) => Promise<{ error?: string; episodes?: { index: number; fileName: string; size: number; season: number | null; episode: number | null; isSeasonPack: boolean }[] }>
  onDownloadsChanged: (callback: () => void) => () => void
  onTorrentProgress: (callback: (data: any) => void) => () => void
  // File utilities
  openFolder: (filePath: string) => Promise<boolean>
  getMediaInfo: (filePath: string) => Promise<any>
  getSeekPreviewThumbnail: (filePath: string, time: number) => Promise<string | null>
  updateVideoTitle: (id: number, newTitle: string) => Promise<{ success: boolean; title?: string; error?: string }>
  getLocalVideoStats: (videoIdsOrPaths: Array<number | string>) => Promise<Record<string, {
    exists: boolean
    path?: string
    size?: number
    sizeFormatted?: string
    mtime?: number
    birthtime?: number
    extension?: string
    folderName?: string
    fileName?: string
  }>>
  regenerateVideoThumbnail: (videoId: number, timestamp?: number) => Promise<{ success: boolean; posterPath?: string; error?: string }>
  openDownloadsFolder: () => Promise<void>
  getDownloadsStorage: () => Promise<{
    path: string
    free: number
    total: number
    used: number
    percentUsed: number
    error?: string
  }>
  getDownloadDir: () => Promise<{
    currentPath: string
    defaultPath: string
    isCustom: boolean
  }>
  setDownloadDir: (dirPath: string) => Promise<{
    currentPath: string
    defaultPath: string
    isCustom: boolean
  }>
  resetDownloadDir: () => Promise<{
    currentPath: string
    defaultPath: string
    isCustom: boolean
  }>
  onDownloadDirChanged?: (callback: (info: { currentPath: string; defaultPath: string; isCustom: boolean }) => void) => () => void
  // OpenSubtitles API
  searchOnlineSubtitles: (params: { query?: string; tmdbId?: number; season?: number; episode?: number; languages?: string; mediaType?: string; videoFilePath?: string }) => Promise<any>
  downloadOnlineSubtitle: (params: { fileId: number; videoFilePath: string; fileName?: string }) => Promise<any>
  minimizeWindow: () => Promise<void>
  restoreWindow: (opts?: { enterFullscreen?: boolean }) => Promise<void>
  setPipThumbar: (payload: { isPlaying: boolean; icons: { play: string; pause: string; back: string; fwd: string } }) => Promise<void>
  clearPipThumbar: () => Promise<void>
  onThumbarCommand: (callback: (command: string) => void) => () => void
  openWebPopup: (
    url: string,
    title?: string,
    autoSearch?: string,
    mediaContext?: { title?: string; tmdbId?: number; mediaType?: 'movie' | 'series'; year?: number | string }
  ) => Promise<boolean>
  openExternalUrl: (url: string) => Promise<boolean>
  openExternal: (url: string) => Promise<boolean>
  getDownloadSites: () => Promise<Array<{
    id: string
    name: string
    shortLabel: string
    portalUrl: string
    accent: string
    domain: string | null
    updatedAt: string | null
    manual: boolean
    stale: boolean
  }>>
  resolveDownloadSiteUrl: (siteId: string, title: string, year?: string | number | null) => Promise<{
    siteId: string
    domain: string
    searchUrl: string
    source: 'portal' | 'portal-fallback' | 'manual' | 'cache' | 'remote'
    updatedAt: string | null
    stale: boolean
  }>
  setDownloadSiteDomain: (siteId: string, domain: string) => Promise<{ domain: string; updatedAt: string; manual: boolean }>
  resetDownloadSiteDomain: (siteId: string) => Promise<boolean>
  refreshDownloadSiteDomain: (siteId: string) => Promise<{
    siteId: string
    domain: string
    searchUrl: string
    source: 'portal' | 'portal-fallback' | 'manual' | 'cache' | 'remote'
    updatedAt: string | null
    stale: boolean
  }>
  toggleFullscreen: () => Promise<boolean>
  isFullscreen: () => Promise<boolean>
  closeWindow: () => Promise<void>
  onFullscreenChanged: (callback: (isFullscreen: boolean) => void) => () => void
  getAppSettings: () => Promise<{ launchFullscreen: boolean; rememberOnlineProgress: boolean; notifyNewEpisodes: boolean; focusTubeEnabled: boolean; browserTabEnabled?: boolean; openLinksInBrowserTab?: boolean; moviePlayerEngine?: 'mpv' | 'chromium'; showDownloadTray?: boolean; downloadPath?: string; userName?: string; profileImage?: string | null }>
  setUserProfile: (profile: { userName?: string; profileImage?: string | null }) => Promise<{ launchFullscreen: boolean; rememberOnlineProgress: boolean; notifyNewEpisodes: boolean; focusTubeEnabled: boolean; showDownloadTray?: boolean; downloadPath?: string; userName?: string; profileImage?: string | null }>
  setLaunchFullscreen: (launchFullscreen: boolean) => Promise<{ launchFullscreen: boolean; rememberOnlineProgress: boolean; notifyNewEpisodes: boolean; focusTubeEnabled: boolean; showDownloadTray?: boolean; downloadPath?: string }>
  setRememberOnlineProgress: (enabled: boolean) => Promise<{ launchFullscreen: boolean; rememberOnlineProgress: boolean; notifyNewEpisodes: boolean; focusTubeEnabled: boolean; showDownloadTray?: boolean; downloadPath?: string }>
  setNotifyNewEpisodes: (enabled: boolean) => Promise<{ launchFullscreen: boolean; rememberOnlineProgress: boolean; notifyNewEpisodes: boolean; focusTubeEnabled: boolean; showDownloadTray?: boolean; downloadPath?: string }>
  setFocusTubeEnabled: (enabled: boolean) => Promise<{ launchFullscreen: boolean; rememberOnlineProgress: boolean; notifyNewEpisodes: boolean; focusTubeEnabled: boolean; browserTabEnabled?: boolean; openLinksInBrowserTab?: boolean; showDownloadTray?: boolean; downloadPath?: string }>
  setBrowserTabEnabled: (enabled: boolean) => Promise<{ launchFullscreen: boolean; rememberOnlineProgress: boolean; notifyNewEpisodes: boolean; focusTubeEnabled: boolean; browserTabEnabled?: boolean; openLinksInBrowserTab?: boolean; showDownloadTray?: boolean; downloadPath?: string }>
  setOpenLinksInBrowserTab: (enabled: boolean) => Promise<{ launchFullscreen: boolean; rememberOnlineProgress: boolean; notifyNewEpisodes: boolean; focusTubeEnabled: boolean; browserTabEnabled?: boolean; openLinksInBrowserTab?: boolean; showDownloadTray?: boolean; downloadPath?: string }>
  setMoviePlayerEngine: (engine: 'mpv' | 'chromium') => Promise<{ launchFullscreen: boolean; rememberOnlineProgress: boolean; notifyNewEpisodes: boolean; focusTubeEnabled: boolean; moviePlayerEngine?: 'mpv' | 'chromium'; showDownloadTray?: boolean; downloadPath?: string }>
  setShowDownloadTray: (enabled: boolean) => Promise<{ launchFullscreen: boolean; rememberOnlineProgress: boolean; notifyNewEpisodes: boolean; focusTubeEnabled: boolean; showDownloadTray?: boolean; downloadPath?: string }>
  followSeries: (input: { tmdb_id: number; title?: string; poster_path?: string | null; backdrop_path?: string | null; overview?: string | null; season?: number | null; episode?: number | null }) => Promise<{ followed: boolean; isNew?: boolean; hasNewDrop?: boolean; dropSeason?: number; dropEpisode?: number }>
  unfollowSeries: (tmdbId: number) => Promise<{ unfollowed: boolean }>
  getFollowedSeries: () => Promise<any[]>
  markFollowedSeen: (tmdbId: number) => Promise<{ seen: boolean }>
  checkFollowedUpdates: (opts?: { force?: boolean }) => Promise<any[]>
  checkSeriesUpdates: (tmdbId: number) => Promise<{ checked: boolean; hasNew?: boolean; season?: number; episode?: number }>
  followMovie: (input: { tmdb_id: number; title?: string; poster_path?: string | null; backdrop_path?: string | null; overview?: string | null; theatrical_date?: string | null; release_date?: string | null }) => Promise<{ followed: boolean; isNew?: boolean; isReleased?: boolean; ottPlatform?: string | null }>
  unfollowMovie: (tmdbId: number) => Promise<{ unfollowed: boolean }>
  getFollowedMovies: () => Promise<any[]>
  markFollowedMovieSeen: (tmdbId: number) => Promise<{ seen: boolean }>
  checkFollowedMovieUpdates: (opts?: { force?: boolean }) => Promise<any[]>
  checkMovieUpdates: (tmdbId: number) => Promise<{ checked: boolean; hasNew?: boolean; isReleased?: boolean; ottPlatform?: string | null }>
  getStreamProgress: (tmdbId: number, mediaType: string, season?: number | null, episode?: number | null) => Promise<any>
  updateStreamProgress: (entry: any) => void
  getStreamContinueWatching: () => Promise<any[]>
  getStreamHistory: (limit?: number) => Promise<any[]>
  deleteStreamProgress: (tmdbId: number, mediaType: string, season?: number | null, episode?: number | null) => Promise<any>
  onAppSettingsChanged: (callback: (settings: { launchFullscreen: boolean; rememberOnlineProgress: boolean; notifyNewEpisodes: boolean; focusTubeEnabled: boolean; browserTabEnabled?: boolean; openLinksInBrowserTab?: boolean; moviePlayerEngine?: 'mpv' | 'chromium'; showDownloadTray?: boolean; downloadPath?: string; userName?: string; profileImage?: string | null }) => void) => () => void
  getTmdbReleaseInfo: (id: number, type: 'movie' | 'series') => Promise<import('./types').TmdbReleaseInfo | null>
  getTmdbPersonDetails: (personId: number) => Promise<import('./types').TmdbPersonDetails | null>
  discoverTmdbByKeyword: (keyword: string) => Promise<import('./types').TmdbDiscoverVibeResult[]>

  // ─── Focus Tube ────────────────────────────────────────────────────────────
  ftListCategories: () => Promise<import('./types').FtCategory[]>
  ftCreateCategory: (name: string, color?: string) => Promise<import('./types').FtCategory>
  ftUpdateCategory: (id: number, name: string, color?: string) => Promise<import('./types').FtCategory>
  ftDeleteCategory: (id: number) => Promise<boolean>
  ftReorderCategories: (ids: number[]) => Promise<boolean>
  ftListChannels: (categoryId?: number | null) => Promise<import('./types').FtChannel[]>
  ftUpsertChannel: (input: { channelId: string; title: string; handle?: string | null; avatarUrl?: string | null; url?: string | null }) => Promise<import('./types').FtChannel>
  ftDeleteChannel: (channelId: string) => Promise<boolean>
  ftSetChannelCategories: (channelId: string, categoryIds: number[]) => Promise<boolean>
  ftSetChannelHideShorts: (channelId: string, hideShorts: boolean) => Promise<boolean>
  ftListPlaylists: (categoryId?: number | null) => Promise<import('./types').FtPlaylist[]>
  ftUpsertPlaylist: (input: { playlistId: string; title: string; channelId?: string | null; channelTitle?: string | null; thumbnailUrl?: string | null; url?: string | null }) => Promise<import('./types').FtPlaylist>
  ftDeletePlaylist: (playlistId: string) => Promise<boolean>
  ftSetPlaylistCategories: (playlistId: string, categoryIds: number[]) => Promise<boolean>
  ftResolvePlaylist: (query: string) => Promise<{ playlistId: string; title: string; channelId: string | null; channelTitle: string | null; thumbnailUrl: string | null; videoCount?: number } | { error: string }>
  ftAddPlaylist: (query: string, categoryIds: number[]) => Promise<import('./types').FtPlaylist | { error: string }>
  ftRefreshPlaylist: (playlistId: string) => Promise<{ playlistId: string; ok: boolean; added: number; error?: string }>
  ftGetFeed: (options?: import('./types').FtFeedOptions) => Promise<import('./types').FtVideo[]>
  ftGetVideo: (videoId: string) => Promise<import('./types').FtVideo | null>
  ftSetVideoSeen: (videoId: string, seen: boolean) => Promise<boolean>
  ftMarkAllSeen: (categoryId: number | null) => Promise<{ changed: number }>
  ftToggleSaved: (videoId: string, saved: boolean) => Promise<boolean>
  ftGetProgress: (videoId: string) => Promise<{ position: number }>
  ftUpdateProgress: (videoId: string, position: number) => Promise<boolean>
  ftGetCategorySummary: (categoryId: number | null) => Promise<{ unseen: number; latestPublished: string | null }>
  ftRefreshFeeds: (options?: { force?: boolean }) => Promise<{ added: number; channelIds: string[]; failed: string[] }>
  ftResolveChannel: (query: string) => Promise<{ channelId: string; title: string; handle: string | null; avatarUrl: string | null; url: string } | { error: string }>
  ftSearchChannels: (query: string) => Promise<Array<{ channelId: string; title: string; handle: string | null; avatarUrl: string | null; subscriberText: string | null; videoCountText: string | null; descriptionSnippet: string | null }> | { error: string }>
  ftSearchVideos: (input: string | { query: string; limit?: number; uploadDate?: 'today' | 'this_week' | 'this_month' | 'this_year' | 'relevance' | 'all'; sp?: string }, limit?: number) => Promise<import('./types').FtVideo[]>
  ftGetVideoDetails: (videoId: string) => Promise<import('./types').FtVideoDetails>
  ftRefreshChannelAvatars: () => Promise<{ checked: number; updated: number } | { error: string }>
  ftSubscribeChannel: (channel: { channelId: string; title: string; handle?: string | null; avatarUrl?: string | null; url?: string | null; videoId?: string }, categoryIds: number[]) => Promise<import('./types').FtChannel | { error: string }>
  ftAddChannel: (query: string, categoryIds: number[]) => Promise<import('./types').FtChannel | { error: string }>
  ftYouTubeImportStatus: () => Promise<import('./types').FtYouTubeImportStatus>
  ftYouTubeImportConnect: () => Promise<import('./types').FtYouTubeImportLoadResult | { error: string; cancelled?: boolean }>
  ftYouTubeImportCancel: () => Promise<boolean>
  ftYouTubeImportSave: (
    channels: import('./types').FtYouTubeImportChannel[],
    categoryAssignments: Record<string, number[]>,
  ) => Promise<{
    added: string[]
    alreadyPresent: string[]
    skipped: string[]
    createdMemberships: Array<{ channelId: string; categoryId: number }>
    undoId: string | null
  } | { error: string }>
  ftYouTubeImportRefresh: (channelIds: string[], requestId: string) => Promise<{ added: number; failed: string[] }>
  ftYouTubeImportDisconnect: () => Promise<{ disconnected: boolean; revoked: boolean }>
  ftYouTubeImportUndo: (undoId: string) => Promise<{
    removedChannels: number
    removedChannelIds: string[]
    removedMemberships: number
    retainedChannels: string[]
  } | { error: string }>
  onFtYouTubeImportProgress: (callback: (progress: { stage: 'authorization' | 'subscriptions'; page?: number; found?: number }) => void) => () => void
  onFtYouTubeImportRefreshProgress: (callback: (progress: import('./types').FtYouTubeImportRefreshProgress) => void) => () => void
  ftRecordPlayback: (videoId: string, observation: { duration?: number | null; ended?: boolean }) => Promise<{ ok: boolean }>
  ftMarkNotEmbeddable: (videoId: string) => Promise<{ ok: boolean }>
  ftGetSponsorSegments: (videoId: string) => Promise<{ segments: Array<{ category: string; start: number; end: number }> }>
  ftGetComments: (videoId: string, options?: { sortBy?: 'top' | 'new'; continuation?: string | null }) => Promise<{ comments: import('./types').FtComment[]; continuation: string | null; commentCount: number | null; disabled: boolean } | { error: string }>
  ftSetFrameQuality?: (quality: string) => Promise<{ ok: boolean; error?: string }>
  ftGetFrameQuality?: () => Promise<{ quality: string | null; available?: string[] }>
  ftGetFrameTime?: () => Promise<{ currentTime: number; duration?: number | null; playerState?: number | null } | null>
  ftSeekFrame?: (input: { seconds: number; play?: boolean } | number, play?: boolean) => Promise<{ ok: boolean; error?: string }>
  ftGetAmbientFrame?: (bounds?: { x: number; y: number; width: number; height: number }) => Promise<{ dataUrl: string | null }>
  ftRequestImportAccess: (input: { name: string; email: string }) => Promise<{ ok?: boolean; message?: string; error?: string }>
  getAppVersion?: () => Promise<string>
  openBugReportEmailDraft?: (input: {
    category: string
    title?: string
    description: string
  }) => Promise<{ ok?: boolean; error?: string }>
  submitBugReport: (input: {
    category: string
    title?: string
    description: string
    contactEmail?: string
    includeDiagnostics?: boolean
    attachments?: Array<{ name: string; type?: string; size?: number; bytes: Uint8Array }>
  }) => Promise<{ ok?: boolean; message?: string; error?: string }>
  onFeedUpdated: (callback: (payload: { added: number; channelIds: string[] }) => void) => () => void
  ftOpenPip: (payload: any) => Promise<boolean>
  ftClosePip: () => Promise<void>
  ftRestorePip: (payload?: any) => Promise<void>
  ftGetPipState: () => Promise<any>
  ftSyncPipState: (state: any) => Promise<void>
  onFtPipInit: (callback: (payload: any) => void) => () => void
  onFtPipSync: (callback: (state: any) => void) => () => void
  onFtPipClosed: (callback: (state: any) => void) => () => void
  isMpvAvailable: () => Promise<boolean>
  openMpvPlayer: (video: any) => Promise<{ ok: boolean; error?: string }>
  closeMpvPlayer: (payload?: { streamId?: string | null }) => Promise<boolean>
  getMpvInitialVideo: () => Promise<any>
  mpvLoadFile: (filePath: string, opts?: { startSeconds?: number; paused?: boolean }) => Promise<{ ok: boolean; error?: string }>
  mpvCommand: (cmd: string, ...args: any[]) => Promise<any>
  mpvSetMinimizedDock: (minimized: boolean) => Promise<boolean>
  mpvSetPipMode: (enabled: boolean) => Promise<boolean>
  mpvGetPipBounds?: () => Promise<{ x: number; y: number; width: number; height: number } | null>
  mpvSetPipBounds?: (bounds: { x: number; y: number; width: number; height: number }, immediate?: boolean) => void
  mpvSyncStreamId: (streamId: string | null) => Promise<boolean>
  onMpvEvent: (callback: (event: any) => void) => () => void
  onMpvLoadVideo: (callback: (video: any) => void) => () => void
  onMpvPlayerClosed: (callback: (payload: { streamId?: string | null }) => void) => () => void
  onMpvStreamChanged: (callback: (streamId: string | null) => void) => () => void
  // ─── Integrated Cinema Browser Tab ────────────────────────────────────────
  browserGetState: () => Promise<import('../../shared/browserTypes').BrowserWorkspaceState>
  browserSetHostState: (params: { tabActive: boolean; visible: boolean; bounds?: import('../../shared/browserTypes').BrowserViewportBounds }) => Promise<boolean>
  browserCreateTab: (opts?: { url?: string; title?: string; autoSearch?: string; mediaContext?: any; activate?: boolean }) => Promise<import('../../shared/browserTypes').BrowserSubTabState>
  browserSwitchTab: (tabId: string) => Promise<boolean>
  browserCloseTab: (tabId: string) => Promise<boolean>
  browserReopenClosedTab: () => Promise<import('../../shared/browserTypes').BrowserSubTabState | null>
  browserNavigate: (params: { tabId: string; input: string; autoSearch?: string; mediaContext?: any }) => Promise<boolean>
  browserGoBack: (tabId: string) => Promise<boolean>
  browserGoForward: (tabId: string) => Promise<boolean>
  browserReload: (tabId: string) => Promise<boolean>
  browserStop: (tabId: string) => Promise<boolean>
  browserTogglePin: (tabId: string) => Promise<boolean>
  browserToggleMute: (tabId: string) => Promise<boolean>
  browserDuplicateTab: (tabId: string) => Promise<import('../../shared/browserTypes').BrowserSubTabState | null>
  browserCloseOtherTabs: (tabId: string) => Promise<boolean>
  browserCloseTabsToRight: (tabId: string) => Promise<boolean>
  browserShowTabContextMenu: (tabId: string) => Promise<boolean>
  browserSetContextMatch: (params: {
    tabId: string
    match: import('../../shared/browserTypes').BrowserContextMatch | null
  }) => Promise<boolean>
  browserToggleShield: (tabId: string) => Promise<boolean>
  browserSetAdblockConfig: (params: {
    config: Partial<import('../../shared/browserTypes').BrowserAdblockConfig>
    reloadActive?: boolean
  }) => Promise<import('../../shared/browserTypes').BrowserAdblockConfig>
  browserSetHomeLayout: (
    layout: import('../../shared/browserTypes').BrowserHomeLayout
  ) => Promise<import('../../shared/browserTypes').BrowserHomeLayout>
  browserSetZoom: (params: { tabId: string; zoomFactor: number }) => Promise<boolean>
  browserHibernateTab: (tabId: string) => Promise<boolean>
  browserFindInPage: (params: { tabId: string; text: string; forward?: boolean; findNext?: boolean }) => Promise<boolean>
  browserStopFind: (tabId: string) => Promise<boolean>
  browserRescanMedia: (tabId: string) => Promise<import('../../shared/browserTypes').DetectedMediaItem[]>
  browserDownloadDetected: (params: { tabId: string; url: string; label?: string }) => Promise<boolean>
  browserPopOutTab: (tabId: string) => Promise<boolean>
  browserOpenExternalTab: (tabId: string) => Promise<boolean>
  browserAddShortcut: (params: { title: string; url: string }) => Promise<boolean>
  browserRemoveShortcut: (shortcutId: string) => Promise<boolean>
  browserClearHistory: () => Promise<boolean>
  browserClearData: () => Promise<boolean>
  browserOpenUrl: (params: { url: string; title?: string; autoSearch?: string; mediaContext?: any }) => Promise<import('../../shared/browserTypes').BrowserSubTabState>
  onBrowserStateUpdated: (callback: (state: import('../../shared/browserTypes').BrowserWorkspaceState) => void) => () => void
  onBrowserFindResult: (callback: (payload: { tabId: string; activeMatchOrdinal: number; matches: number; finalUpdate: boolean }) => void) => () => void
  onBrowserShortcut: (callback: (payload: { action: string }) => void) => () => void
  onBrowserPlayStreamRequest: (callback: (payload: { url: string; title?: string; referrer?: string }) => void) => () => void
  onBrowserDownloadStarted: (callback: (payload: { fileName: string; tabId?: string | null }) => void) => () => void

}

declare global {
  interface Window {
    electron: typeof electronAPI
    api: Api
    controlsTimeout: any
  }
}
