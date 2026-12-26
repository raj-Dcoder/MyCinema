import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

// Custom APIs for renderer
const api = {
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  getVideos: () => ipcRenderer.invoke('get-videos'),
  deleteVideoFile: (video: any, options?: { mode?: 'trash' | 'permanent' | 'metadata-only' }) =>
    ipcRenderer.invoke('delete-video-file', video, options),
  getVideoProgress: (videoId: number) => ipcRenderer.invoke('get-video-progress', videoId),
  updateVideoProgress: (videoId: number, time: number, completed: boolean, isClosing?: boolean) => 
    ipcRenderer.send('update-video-progress', videoId, time, completed, isClosing),
  scanFolder: (path: string) => ipcRenderer.invoke('scan-folder', path),
  getContinueWatching: () => ipcRenderer.invoke('get-continue-watching'),
  playVideo: (videoId: number) => ipcRenderer.invoke('play-video', videoId),
  findVideoByTmdbId: (tmdbId: number) => ipcRenderer.invoke('find-video-by-tmdb-id', tmdbId),
  getSeriesInfo: (seriesName: string) => ipcRenderer.invoke('get-series-info', seriesName),
  setPreferredVideoVersion: (videoId: number) => ipcRenderer.invoke('set-preferred-video-version', videoId),
  getSubtitlePath: (filePath: string) => ipcRenderer.invoke('get-subtitles', filePath),
  getEmbeddedSubtitles: (filePath: string) => ipcRenderer.invoke('get-embedded-subtitles', filePath),
  getEmbeddedAudio: (filePath: string) => ipcRenderer.invoke('get-embedded-audio', filePath),
  preConvertSubtitle: (filePath: string, trackIndex: number, isExternal: boolean) => ipcRenderer.invoke('pre-convert-subtitle', filePath, trackIndex, isExternal),
  onOpenExternalFile: (callback: (filePath: string) => void) => {
    const handler = (_e: any, filePath: string) => callback(filePath)
    ipcRenderer.on('open-external-file', handler)
    return () => ipcRenderer.removeListener('open-external-file', handler)
  },
  getPendingExternalFile: () => ipcRenderer.invoke('get-pending-external-file'),
  getPendingExternalFileSync: () => ipcRenderer.sendSync('get-pending-external-file-sync'),
  onLibraryUpdated: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('library-updated', handler)
    return () => ipcRenderer.removeListener('library-updated', handler)
  },
  removeAllLibraryUpdateListeners: () => ipcRenderer.removeAllListeners('library-updated'),
  getFolders: () => ipcRenderer.invoke('get-folders'),
  removeFolder: (folderPath: string) => ipcRenderer.invoke('remove-folder', folderPath),
  exportUserBackup: () => ipcRenderer.invoke('export-user-backup'),
  importUserBackup: () => ipcRenderer.invoke('import-user-backup'),
  clearAllData: () => ipcRenderer.invoke('clear-all-data'),
  fetchTrending: (type: 'movie' | 'series', forceRefresh?: boolean) => ipcRenderer.invoke('fetch-trending', type, forceRefresh),
  fetchTrendingIndia: (type: 'movie' | 'series' = 'movie', forceRefresh?: boolean) => ipcRenderer.invoke('fetch-trending-india', type, forceRefresh),
  fetchTrendingKdrama: (forceRefresh?: boolean) => ipcRenderer.invoke('fetch-trending-kdrama', forceRefresh),
  fetchTrendingAnime: (forceRefresh?: boolean) => ipcRenderer.invoke('fetch-trending-anime', forceRefresh),
  fetchTrendingNetflix: (type: 'movie' | 'series', forceRefresh?: boolean) => ipcRenderer.invoke('fetch-trending-netflix', type, forceRefresh),
  fetchTrendingPrimeVideo: (type: 'movie' | 'series', forceRefresh?: boolean) => ipcRenderer.invoke('fetch-trending-prime-video', type, forceRefresh),
  fetchTrendingJioHotstar: (type: 'movie' | 'series', forceRefresh?: boolean) => ipcRenderer.invoke('fetch-trending-jiohotstar', type, forceRefresh),
  fetchTrendingAppleTv: (type: 'movie' | 'series', forceRefresh?: boolean) => ipcRenderer.invoke('fetch-trending-apple-tv', type, forceRefresh),
  fetchRecentlyReleased: (type: 'movie' | 'series', forceRefresh?: boolean) => ipcRenderer.invoke('fetch-recently-released', type, forceRefresh),
  fetchUpcoming: (type: 'movie' | 'series', forceRefresh?: boolean) => ipcRenderer.invoke('fetch-upcoming', type, forceRefresh),
  getTmdbTitleLogo: (type: 'movie' | 'series', tmdbId: number) => ipcRenderer.invoke('get-tmdb-title-logo', type, tmdbId),
  getTmdbMetadata: (params: { videoId?: number; title: string; type: 'movie' | 'series'; year?: number | null; tmdbId?: number | null }) =>
    ipcRenderer.invoke('get-tmdb-metadata', params),
  getTmdbKeywords: (id: number, type: 'movie' | 'series') => ipcRenderer.invoke('get-tmdb-keywords', id, type),
  saveVideoKeywords: (id: number, keywords: string[]) => ipcRenderer.invoke('save-video-keywords', id, keywords),
  getTmdbReleaseInfo: (id: number, type: 'movie' | 'series') => ipcRenderer.invoke('get-tmdb-release-info', id, type),
  getTmdbPersonDetails: (personId: number) => ipcRenderer.invoke('get-tmdb-person-details', personId),
  discoverTmdbByKeyword: (keyword: string) => ipcRenderer.invoke('discover-tmdb-by-keyword', keyword),
  getTmdbFranchise: (movieId: number) => ipcRenderer.invoke('get-tmdb-franchise', movieId),
  getTmdbTrailer: (params: { tmdbId?: number | null; title: string; type: 'movie' | 'series'; year?: number | null; seasonNumber?: number | null; preferLatestSeason?: boolean }) =>
    ipcRenderer.invoke('get-tmdb-trailer', params),
  getTmdbSeriesCatalog: (tmdbId: number) => ipcRenderer.invoke('get-tmdb-series-catalog', tmdbId),
  getIntroDbSegments: (params: { imdbId?: string | null; tmdbId?: number | null; season?: number | null; episode?: number | null; filePath?: string | null; duration?: number | null }) =>
    ipcRenderer.invoke('get-introdb-segments', params),
  getPendingSharedMediaTarget: () => ipcRenderer.invoke('get-pending-shared-media-target'),
  getPendingSharedCollectionTarget: () => ipcRenderer.invoke('get-pending-shared-collection-target'),
  getCollectionShareData: (collectionId: number) => ipcRenderer.invoke('get-collection-share-data', collectionId),
  getCollectionShareFile: (collectionId: number) => ipcRenderer.invoke('get-collection-share-file', collectionId),
  openChatShare: (target: 'whatsapp', text: string) => ipcRenderer.invoke('open-chat-share', target, text),
  importSharedCollection: (payload: any) => ipcRenderer.invoke('import-shared-collection', payload),
  onOpenSharedCollection: (callback: (payload: any) => void) => {
    const handler = (_event: any, payload: any) => callback(payload)
    ipcRenderer.on('open-shared-collection', handler)
    return () => ipcRenderer.removeListener('open-shared-collection', handler)
  },
  getSharedMediaByTmdbId: (type: 'movie' | 'series', tmdbId: number) => ipcRenderer.invoke('get-shared-media-by-tmdb-id', type, tmdbId),
  onOpenSharedMedia: (callback: (target: { type: 'movie' | 'series'; tmdbId: number; source?: any }) => void) => {
    const handler = (_event: any, target: { type: 'movie' | 'series'; tmdbId: number; source?: any }) => callback(target)
    ipcRenderer.on('open-shared-media', handler)
    return () => ipcRenderer.removeListener('open-shared-media', handler)
  },
  toggleFavorite: (id: number) => ipcRenderer.invoke('toggle-favorite', id),
  toggleWatchlist: (id: number) => ipcRenderer.invoke('toggle-watchlist', id),
  addLocalToWatchlist: (id: number, category: string, priority?: string) => ipcRenderer.invoke('add-local-to-watchlist', id, category, priority),
  addToWatchlistExternal: (item: any) => ipcRenderer.invoke('add-to-watchlist-external', item),
  removeFromWatchlistExternal: (tmdbId: number) => ipcRenderer.invoke('remove-from-watchlist-external', tmdbId),
  setWatchlistPriority: (input: { videoId?: number | null; tmdbId?: number | null; isExternal?: boolean; priority: string }) => ipcRenderer.invoke('set-watchlist-priority', input),
  getWatchlist: () => ipcRenderer.invoke('get-watchlist'),
  getFavorites: () => ipcRenderer.invoke('get-favorites'),
  // Collections Auto-Curator
  getCollections: () => ipcRenderer.invoke('get-collections'),
  getCollectionMembers: (collectionId: number) => ipcRenderer.invoke('get-collection-members', collectionId),
  createCollection: (input: any) => ipcRenderer.invoke('create-collection', input),
  updateCollection: (collectionId: number, patch: any) => ipcRenderer.invoke('update-collection', collectionId, patch),
  deleteCollection: (collectionId: number) => ipcRenderer.invoke('delete-collection', collectionId),
  reorderCollections: (ids: number[]) => ipcRenderer.invoke('reorder-collections', ids),
  pinCollectionVideo: (collectionId: number, videoId: number) => ipcRenderer.invoke('pin-collection-video', collectionId, videoId),
  unpinCollectionVideo: (collectionId: number, videoId: number) => ipcRenderer.invoke('unpin-collection-video', collectionId, videoId),
  addCollectionExternal: (collectionId: number, item: any) => ipcRenderer.invoke('add-collection-external', collectionId, item),
  removeCollectionExternal: (externalId: number) => ipcRenderer.invoke('remove-collection-external', externalId),
  exportCollection: (collectionId: number) => ipcRenderer.invoke('export-collection', collectionId),
  importCollection: () => ipcRenderer.invoke('import-collection'),
  // Auto-update
  onUpdateDownloaded: (callback: (info: { version?: string; releaseSummary?: string }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, info?: { version?: string; releaseSummary?: string }) => callback(info ?? {})
    ipcRenderer.on('update-downloaded', handler)
    return () => ipcRenderer.removeListener('update-downloaded', handler)
  },
  onUpdateStatusChanged: (callback: (status: {
    status: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'
    version?: string
    percent?: number
    releaseSummary?: string
    error?: string
    checkedAt?: string
  }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, status: any) => callback(status)
    ipcRenderer.on('update-status-changed', handler)
    return () => ipcRenderer.removeListener('update-status-changed', handler)
  },
  onOpenUpdatesTab: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('open-updates-tab', handler)
    return () => ipcRenderer.removeListener('open-updates-tab', handler)
  },
  getUpdateStatus: () => ipcRenderer.invoke('get-update-status'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  installUpdate: () => ipcRenderer.send('install-update'),
  // Torrent download APIs
  searchTMDB: (query: string) => ipcRenderer.invoke('search-tmdb', query),
  getEndScreenFacts: (params: { title: string; type: 'movie' | 'series'; year?: number | null; tmdbId?: number | null }) =>
    ipcRenderer.invoke('get-end-screen-facts', params),
  searchTorrentSources: (title: string, year: string, mediaType: string, tmdbId: number, requestId?: string) =>
    ipcRenderer.invoke('search-torrent-sources', title, year, mediaType, tmdbId, requestId),
  cancelTorrentSourceSearch: (requestId: string) =>
    ipcRenderer.invoke('cancel-torrent-source-search', requestId),
  onTorrentSourcesProgress: (callback: (data: any) => void) => {
    const handler = (_event: any, data: any) => callback(data)
    ipcRenderer.on('torrent-sources-progress', handler)
    return () => ipcRenderer.removeListener('torrent-sources-progress', handler)
  },
  startTorrentDownload: (magnetUrl: string, title: string, tmdbId?: number, name?: string, media?: { mediaType?: 'movie' | 'series'; season?: number; episode?: number }) =>
    ipcRenderer.invoke('start-torrent-download', magnetUrl, title, tmdbId, name, media),
  cancelTorrentDownload: (id: string) => 
    ipcRenderer.invoke('cancel-torrent-download', id),
  removeDownload: (id: string, deleteFile?: boolean, options?: { mode?: 'trash' | 'permanent' | 'metadata-only' }) =>
    ipcRenderer.invoke('remove-download', id, deleteFile, options),
  pauseResumeTorrent: (id: string) => 
    ipcRenderer.invoke('pause-resume-torrent', id),
  retryTorrentDownload: (id: string) =>
    ipcRenderer.invoke('retry-torrent-download', id),
  getMaxConcurrentDownloads: () =>
    ipcRenderer.invoke('get-max-concurrent-downloads'),
  setMaxConcurrentDownloads: (value: number) =>
    ipcRenderer.invoke('set-max-concurrent-downloads', value),
  getDownloadSpeedLimit: () =>
    ipcRenderer.invoke('get-download-speed-limit'),
  setDownloadSpeedLimit: (bytesPerSec: number) =>
    ipcRenderer.invoke('set-download-speed-limit', bytesPerSec),
  reorderQueuedDownload: (id: string, direction: 'top' | 'up' | 'down') =>
    ipcRenderer.invoke('reorder-queued-download', id, direction),
  getPostDownloadAction: () =>
    ipcRenderer.invoke('get-post-download-action'),
  setPostDownloadAction: (action: 'none' | 'close-app' | 'sleep' | 'shutdown') =>
    ipcRenderer.invoke('set-post-download-action', action),
  cancelPostDownloadAction: () =>
    ipcRenderer.invoke('cancel-post-download-action'),
  onPostDownloadActionChanged: (callback: (action: 'none' | 'close-app' | 'sleep' | 'shutdown') => void) => {
    const handler = (_event: any, action: 'none' | 'close-app' | 'sleep' | 'shutdown') => callback(action)
    ipcRenderer.on('post-download-action-changed', handler)
    return () => ipcRenderer.removeListener('post-download-action-changed', handler)
  },
  onPostDownloadActionPending: (callback: (payload: { action: 'close-app' | 'sleep' | 'shutdown'; countdownSeconds: number }) => void) => {
    const handler = (_event: any, payload: { action: 'close-app' | 'sleep' | 'shutdown'; countdownSeconds: number }) => callback(payload)
    ipcRenderer.on('post-download-action-pending', handler)
    return () => ipcRenderer.removeListener('post-download-action-pending', handler)
  },
  setTaskbarProgress: (progress: number, mode?: 'normal' | 'paused' | 'error' | 'indeterminate' | 'none') =>
    ipcRenderer.invoke('set-taskbar-progress', progress, mode),
  getActiveDownloads: () => 
    ipcRenderer.invoke('get-active-downloads'),
  getPlayableVideoForDownload: (downloadId: string) =>
    ipcRenderer.invoke('get-playable-video-for-download', downloadId),
  getDetailMediaForDownload: (downloadId: string) =>
    ipcRenderer.invoke('get-detail-media-for-download', downloadId),
  extractDownloadArchive: (downloadId: string) =>
    ipcRenderer.invoke('extract-download-archive', downloadId),
  prepareTorrentStream: (id: string) =>
    ipcRenderer.invoke('prepare-torrent-stream', id),
  startTempStream: (magnetUrl: string, title?: string, options?: { fileIndex?: number; season?: number; episode?: number }) =>
    ipcRenderer.invoke('start-temp-stream', magnetUrl, title, options),
  stopTempStream: (id: string) =>
    ipcRenderer.invoke('stop-temp-stream', id),
  prioritizeTempFiles: (streamId: string, fileIndexes: number[]) =>
    ipcRenderer.invoke('prioritize-temp-files', streamId, fileIndexes).catch(() => false),
  getTempStreamEpisodes: (streamId: string) =>
    ipcRenderer.invoke('get-temp-stream-episodes', streamId),
  onDownloadsChanged: (callback: () => void) => {
    ipcRenderer.on('downloads-changed', callback)
    return () => ipcRenderer.removeListener('downloads-changed', callback)
  },
  onTorrentProgress: (callback: (data: any) => void) => {
    const handler = (_event: any, data: any) => callback(data)
    ipcRenderer.on('torrent-progress', handler)
    return () => ipcRenderer.removeListener('torrent-progress', handler)
  },
  // File utilities
  openFolder: (filePath: string) => ipcRenderer.invoke('open-folder', filePath),
  getMediaInfo: (filePath: string) => ipcRenderer.invoke('get-media-info', filePath),
  getSeekPreviewThumbnail: (filePath: string, time: number) => ipcRenderer.invoke('get-seek-preview-thumbnail', filePath, time),
  updateVideoTitle: (id: number, newTitle: string) => ipcRenderer.invoke('update-video-title', id, newTitle),
  getLocalVideoStats: (videoIdsOrPaths: Array<number | string>) => ipcRenderer.invoke('get-local-video-stats', videoIdsOrPaths),
  regenerateVideoThumbnail: (videoId: number, timestamp?: number) => ipcRenderer.invoke('regenerate-video-thumbnail', videoId, timestamp),
  openDownloadsFolder: () => ipcRenderer.invoke('open-downloads-folder'),
  getDownloadsStorage: () => ipcRenderer.invoke('get-downloads-storage'),
  getDownloadDir: () => ipcRenderer.invoke('get-download-dir'),
  setDownloadDir: (dirPath: string) => ipcRenderer.invoke('set-download-dir', dirPath),
  resetDownloadDir: () => ipcRenderer.invoke('reset-download-dir'),
  onDownloadDirChanged: (callback: (info: { currentPath: string; defaultPath: string; isCustom: boolean }) => void) => {
    const handler = (_event: any, info: { currentPath: string; defaultPath: string; isCustom: boolean }) => callback(info)
    ipcRenderer.on('download-dir-changed', handler)
    return () => ipcRenderer.removeListener('download-dir-changed', handler)
  },
  // OpenSubtitles API
  searchOnlineSubtitles: (params: { query?: string; tmdbId?: number; season?: number; episode?: number; languages?: string; mediaType?: string; videoFilePath?: string }) =>
    ipcRenderer.invoke('search-opensubtitles', params),
  downloadOnlineSubtitle: (params: { fileId: number; videoFilePath: string; fileName?: string }) =>
    ipcRenderer.invoke('download-opensubtitle', params),
  minimizeWindow: () => ipcRenderer.invoke('window-minimize'),
  restoreWindow: (opts?: { enterFullscreen?: boolean }) => ipcRenderer.invoke('window-restore', opts),
  setPipThumbar: (payload: { isPlaying: boolean; icons: { play: string; pause: string; back: string; fwd: string } }) =>
    ipcRenderer.invoke('pip-thumbar-update', payload),
  clearPipThumbar: () => ipcRenderer.invoke('pip-thumbar-clear'),
  onThumbarCommand: (callback: (command: string) => void) => {
    const handler = (_event: any, command: string) => callback(command)
    ipcRenderer.on('thumbar-command', handler)
    return () => ipcRenderer.removeListener('thumbar-command', handler)
  },
  openWebPopup: (
    url: string,
    title?: string,
    autoSearch?: string,
    mediaContext?: { title?: string; tmdbId?: number; mediaType?: 'movie' | 'series'; year?: number | string }
  ) => ipcRenderer.invoke('open-web-popup', url, title, autoSearch, mediaContext),
  openExternalUrl: (url: string) => ipcRenderer.invoke('open-external-url', url),
  openExternal: (url: string) => ipcRenderer.invoke('open-external-url', url),
  getDownloadSites: () => ipcRenderer.invoke('get-download-sites'),
  resolveDownloadSiteUrl: (siteId: string, title: string, year?: string | number | null) =>
    ipcRenderer.invoke('resolve-download-site-url', siteId, title, year),
  setDownloadSiteDomain: (siteId: string, domain: string) =>
    ipcRenderer.invoke('set-download-site-domain', siteId, domain),
  resetDownloadSiteDomain: (siteId: string) =>
    ipcRenderer.invoke('reset-download-site-domain', siteId),
  refreshDownloadSiteDomain: (siteId: string) =>
    ipcRenderer.invoke('refresh-download-site-domain', siteId),
  toggleFullscreen: () => ipcRenderer.invoke('window-toggle-fullscreen'),
  isFullscreen: () => ipcRenderer.invoke('window-is-fullscreen'),
  closeWindow: () => ipcRenderer.invoke('window-close'),
  onFullscreenChanged: (callback: (isFullscreen: boolean) => void) => {
    const handler = (_event: any, isFullscreen: boolean) => callback(isFullscreen)
    ipcRenderer.on('window-fullscreen-changed', handler)
    return () => ipcRenderer.removeListener('window-fullscreen-changed', handler)
  },
  getAppSettings: () => ipcRenderer.invoke('get-app-settings'),
  setUserProfile: (profile: { userName?: string; profileImage?: string | null }) =>
    ipcRenderer.invoke('set-user-profile', profile),
  setLaunchFullscreen: (launchFullscreen: boolean) => ipcRenderer.invoke('set-launch-fullscreen', launchFullscreen),
  setRememberOnlineProgress: (enabled: boolean) => ipcRenderer.invoke('set-remember-online-progress', enabled),
  getStreamProgress: (tmdbId: number, mediaType: string, season?: number | null, episode?: number | null) =>
    ipcRenderer.invoke('get-stream-progress', tmdbId, mediaType, season ?? null, episode ?? null),
  updateStreamProgress: (entry: any) => ipcRenderer.send('update-stream-progress', entry),
  getStreamContinueWatching: () => ipcRenderer.invoke('get-stream-continue-watching'),
  getStreamHistory: (limit?: number) => ipcRenderer.invoke('get-stream-history', limit ?? 100),
  setShowDownloadTray: (enabled: boolean) => ipcRenderer.invoke('set-show-download-tray', enabled),
  setNotifyNewEpisodes: (enabled: boolean) => ipcRenderer.invoke('set-notify-new-episodes', enabled),
  setFocusTubeEnabled: (enabled: boolean) => ipcRenderer.invoke('set-focus-tube-enabled', enabled),
  setBrowserTabEnabled: (enabled: boolean) => ipcRenderer.invoke('set-browser-tab-enabled', enabled),
  setOpenLinksInBrowserTab: (enabled: boolean) => ipcRenderer.invoke('set-open-links-in-browser-tab', enabled),
  setMoviePlayerEngine: (engine: 'mpv' | 'chromium') => ipcRenderer.invoke('set-movie-player-engine', engine),
  followSeries: (input: { tmdb_id: number; title?: string; poster_path?: string | null; backdrop_path?: string | null; overview?: string | null; season?: number | null; episode?: number | null }) =>
    ipcRenderer.invoke('follow-series', input),
  unfollowSeries: (tmdbId: number) => ipcRenderer.invoke('unfollow-series', tmdbId),
  getFollowedSeries: () => ipcRenderer.invoke('get-followed-series'),
  markFollowedSeen: (tmdbId: number) => ipcRenderer.invoke('mark-followed-seen', tmdbId),
  checkFollowedUpdates: (opts?: any) => ipcRenderer.invoke('check-followed-updates', opts),
  checkSeriesUpdates: (tmdbId: number) => ipcRenderer.invoke('check-series-updates', tmdbId),
  followMovie: (input: { tmdb_id: number; title?: string; poster_path?: string | null; backdrop_path?: string | null; overview?: string | null; theatrical_date?: string | null; release_date?: string | null }) =>
    ipcRenderer.invoke('follow-movie', input),
  unfollowMovie: (tmdbId: number) => ipcRenderer.invoke('unfollow-movie', tmdbId),
  getFollowedMovies: () => ipcRenderer.invoke('get-followed-movies'),
  markFollowedMovieSeen: (tmdbId: number) => ipcRenderer.invoke('mark-followed-movie-seen', tmdbId),
  checkFollowedMovieUpdates: (opts?: any) => ipcRenderer.invoke('check-followed-movies-updates', opts),
  checkMovieUpdates: (tmdbId: number) => ipcRenderer.invoke('check-movie-updates', tmdbId),
  deleteStreamProgress: (tmdbId: number, mediaType: string, season?: number | null, episode?: number | null) =>
    ipcRenderer.invoke('delete-stream-progress', tmdbId, mediaType, season ?? null, episode ?? null),
  onAppSettingsChanged: (callback: (settings: any) => void) => {
    const handler = (_event: any, settings: any) => callback(settings)
    ipcRenderer.on('app-settings-changed', handler)
    return () => ipcRenderer.removeListener('app-settings-changed', handler)
  },
  // ─── Focus Tube ────────────────────────────────────────────────────────────
  ftListCategories: () => ipcRenderer.invoke('ft-list-categories'),
  ftCreateCategory: (name: string, color?: string) => ipcRenderer.invoke('ft-create-category', { name, color }),
  ftUpdateCategory: (id: number, name: string, color?: string) => ipcRenderer.invoke('ft-update-category', { id, name, color }),
  ftDeleteCategory: (id: number) => ipcRenderer.invoke('ft-delete-category', id),
  ftReorderCategories: (ids: number[]) => ipcRenderer.invoke('ft-reorder-categories', ids),
  ftListChannels: (categoryId?: number | null) => ipcRenderer.invoke('ft-list-channels', categoryId ?? null),
  ftUpsertChannel: (input: { channelId: string; title: string; handle?: string | null; avatarUrl?: string | null; url?: string | null }) =>
    ipcRenderer.invoke('ft-upsert-channel', input),
  ftDeleteChannel: (channelId: string) => ipcRenderer.invoke('ft-delete-channel', channelId),
  ftSetChannelCategories: (channelId: string, categoryIds: number[]) =>
    ipcRenderer.invoke('ft-set-channel-categories', { channelId, categoryIds }),
  ftSetChannelHideShorts: (channelId: string, hideShorts: boolean) =>
    ipcRenderer.invoke('ft-set-channel-hide-shorts', { channelId, hideShorts }),
  ftListPlaylists: (categoryId?: number | null) => ipcRenderer.invoke('ft-list-playlists', categoryId ?? null),
  ftUpsertPlaylist: (input: { playlistId: string; title: string; channelId?: string | null; channelTitle?: string | null; thumbnailUrl?: string | null; url?: string | null }) =>
    ipcRenderer.invoke('ft-upsert-playlist', input),
  ftDeletePlaylist: (playlistId: string) => ipcRenderer.invoke('ft-delete-playlist', playlistId),
  ftSetPlaylistCategories: (playlistId: string, categoryIds: number[]) =>
    ipcRenderer.invoke('ft-set-playlist-categories', { playlistId, categoryIds }),
  ftResolvePlaylist: (query: string) => ipcRenderer.invoke('ft-resolve-playlist', query),
  ftAddPlaylist: (query: string, categoryIds: number[]) =>
    ipcRenderer.invoke('ft-add-playlist', { query, categoryIds }),
  ftRefreshPlaylist: (playlistId: string) => ipcRenderer.invoke('ft-refresh-playlist', playlistId),
  ftGetFeed: (options?: {
    categoryId?: number | null
    includeSeen?: boolean
    includeSavedOnly?: boolean
    hideShorts?: boolean
    limit?: number
    search?: string | null
    sortOrder?: 'newest' | 'oldest'
    dateFilter?: 'all' | 'today' | 'week'
  }) => ipcRenderer.invoke('ft-get-feed', options ?? {}),
  ftGetVideo: (videoId: string) => ipcRenderer.invoke('ft-get-video', videoId),
  ftSetVideoSeen: (videoId: string, seen: boolean) => ipcRenderer.invoke('ft-set-video-seen', { videoId, seen }),
  ftMarkAllSeen: (categoryId: number | null) => ipcRenderer.invoke('ft-mark-all-seen', categoryId),
  ftToggleSaved: (videoId: string, saved: boolean) => ipcRenderer.invoke('ft-toggle-saved', { videoId, saved }),
  ftGetProgress: (videoId: string) => ipcRenderer.invoke('ft-get-progress', videoId),
  ftUpdateProgress: (videoId: string, position: number) => ipcRenderer.invoke('ft-update-progress', { videoId, position }),
  ftGetCategorySummary: (categoryId: number | null) => ipcRenderer.invoke('ft-get-category-summary', categoryId),
  ftRefreshFeeds: (options?: { force?: boolean }) => ipcRenderer.invoke('ft-refresh-feeds', options ?? { force: true }),
  ftResolveChannel: (query: string) => ipcRenderer.invoke('ft-resolve-channel', query),
  ftSearchChannels: (query: string) => ipcRenderer.invoke('ft-search-channels', query),
  ftSearchVideos: (input: string | { query: string; limit?: number; uploadDate?: string; sp?: string }, limit?: number) => {
    if (typeof input === 'string') {
      return ipcRenderer.invoke('ft-search-videos', { query: input, limit })
    }
    return ipcRenderer.invoke('ft-search-videos', input)
  },
  ftGetVideoDetails: (videoId: string) => ipcRenderer.invoke('ft-get-video-details', videoId),
  ftRefreshChannelAvatars: () => ipcRenderer.invoke('ft-refresh-avatars'),
  ftSubscribeChannel: (channel: { channelId: string; title: string; handle?: string | null; avatarUrl?: string | null; url?: string | null; videoId?: string }, categoryIds: number[]) =>
    ipcRenderer.invoke('ft-subscribe-channel', { channel, categoryIds }),
  ftAddChannel: (query: string, categoryIds: number[]) => ipcRenderer.invoke('ft-add-channel', { query, categoryIds }),
  ftYouTubeImportStatus: () => ipcRenderer.invoke('ft-youtube-import-status'),
  ftYouTubeImportConnect: () => ipcRenderer.invoke('ft-youtube-import-connect'),
  ftYouTubeImportCancel: () => ipcRenderer.invoke('ft-youtube-import-cancel'),
  ftYouTubeImportSave: (
    channels: import('../renderer/src/types').FtYouTubeImportChannel[],
    categoryAssignments: Record<string, number[]>,
  ) => ipcRenderer.invoke('ft-youtube-import-save', { channels, categoryAssignments }),
  ftYouTubeImportRefresh: (channelIds: string[], requestId: string) =>
    ipcRenderer.invoke('ft-youtube-import-refresh', { channelIds, requestId }),
  ftYouTubeImportDisconnect: () => ipcRenderer.invoke('ft-youtube-import-disconnect'),
  ftYouTubeImportUndo: (undoId: string) => ipcRenderer.invoke('ft-youtube-import-undo', undoId),
  onFtYouTubeImportProgress: (callback: (progress: { stage: 'authorization' | 'subscriptions'; page?: number; found?: number }) => void) => {
    const handler = (_event: any, progress: { stage: 'authorization' | 'subscriptions'; page?: number; found?: number }) => callback(progress)
    ipcRenderer.on('ft-youtube-import-progress', handler)
    return () => ipcRenderer.removeListener('ft-youtube-import-progress', handler)
  },
  onFtYouTubeImportRefreshProgress: (callback: (progress: import('../renderer/src/types').FtYouTubeImportRefreshProgress) => void) => {
    const handler = (_event: any, progress: import('../renderer/src/types').FtYouTubeImportRefreshProgress) => callback(progress)
    ipcRenderer.on('ft-youtube-import-refresh-progress', handler)
    return () => ipcRenderer.removeListener('ft-youtube-import-refresh-progress', handler)
  },
  ftRecordPlayback: (videoId: string, observation: { duration?: number | null; ended?: boolean }) =>
    ipcRenderer.invoke('ft-record-playback', { videoId, ...observation }),
  ftMarkNotEmbeddable: (videoId: string) => ipcRenderer.invoke('ft-mark-not-embeddable', videoId),
  ftGetSponsorSegments: (videoId: string) =>
    ipcRenderer.invoke('ft-get-sponsor-segments', videoId),
  ftGetComments: (videoId: string, options?: { sortBy?: 'top' | 'new'; continuation?: string | null }) =>
    ipcRenderer.invoke('ft-get-comments', { videoId, ...options }),
  ftSetFrameQuality: (quality: string) => ipcRenderer.invoke('ft-set-frame-quality', quality),
  ftGetFrameQuality: () => ipcRenderer.invoke('ft-get-frame-quality'),
  ftGetFrameTime: () => ipcRenderer.invoke('ft-get-frame-time'),
  ftSeekFrame: (input: { seconds: number; play?: boolean } | number, play?: boolean) => {
    if (typeof input === 'object' && input !== null) {
      return ipcRenderer.invoke('ft-seek-frame', input)
    }
    return ipcRenderer.invoke('ft-seek-frame', { seconds: input, play })
  },
  ftGetAmbientFrame: (bounds?: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.invoke('ft-get-ambient-frame', bounds),
  ftRequestImportAccess: (input: { name: string; email: string }) =>
    ipcRenderer.invoke('ft-request-import-access', input),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  openBugReportEmailDraft: (input: { category: string; title?: string; description: string }) =>
    ipcRenderer.invoke('open-bug-report-email-draft', input),
  submitBugReport: (input: {
    category: string
    title?: string
    description: string
    contactEmail?: string
    includeDiagnostics?: boolean
    attachments?: Array<{ name: string; type?: string; size?: number; bytes: Uint8Array }>
  }) => ipcRenderer.invoke('submit-bug-report', input),
  onFeedUpdated: (callback: (payload: { added: number; channelIds: string[]; playlistIds?: string[] }) => void) => {
    const handler = (_event: any, payload: { added: number; channelIds: string[]; playlistIds?: string[] }) => callback(payload)
    ipcRenderer.on('ft-feed-updated', handler)
    return () => ipcRenderer.removeListener('ft-feed-updated', handler)
  },
    ftOpenPip: (payload: any) => ipcRenderer.invoke('ft-open-pip', payload),
  ftClosePip: () => ipcRenderer.invoke('ft-close-pip'),
  ftRestorePip: (payload?: any) => ipcRenderer.invoke('ft-restore-pip', payload),
  ftGetPipState: () => ipcRenderer.invoke('ft-get-pip-state'),
  ftSyncPipState: (state: any) => ipcRenderer.invoke('ft-sync-pip-state', state),
  onFtPipInit: (callback: (payload: any) => void) => {
    const handler = (_event: any, payload: any) => callback(payload)
    ipcRenderer.on('ft-pip-init', handler)
    return () => ipcRenderer.removeListener('ft-pip-init', handler)
  },
  onFtPipSync: (callback: (state: any) => void) => {
    const handler = (_event: any, state: any) => callback(state)
    ipcRenderer.on('ft-pip-synced', handler)
    return () => ipcRenderer.removeListener('ft-pip-synced', handler)
  },
  onFtPipClosed: (callback: (state: any) => void) => {
    const handler = (_event: any, state: any) => callback(state)
    ipcRenderer.on('ft-pip-closed', handler)
    return () => ipcRenderer.removeListener('ft-pip-closed', handler)
  },
  // ─── Embedded MPV Player Engine ───────────────────────────────────────────
  isMpvAvailable: () => ipcRenderer.invoke('mpv-is-available'),
  openMpvPlayer: (video: any) => ipcRenderer.invoke('mpv-open-player', video),
  closeMpvPlayer: (payload?: { streamId?: string | null }) => ipcRenderer.invoke('mpv-close-player', payload),
  getMpvInitialVideo: () => ipcRenderer.invoke('mpv-get-initial-video'),
  mpvLoadFile: (filePath: string, opts?: { startSeconds?: number; paused?: boolean }) =>
    ipcRenderer.invoke('mpv-load-file', filePath, opts),
  mpvCommand: (cmd: string, ...args: any[]) => ipcRenderer.invoke('mpv-command', cmd, ...args),
  mpvSetMinimizedDock: (minimized: boolean) => ipcRenderer.invoke('mpv-set-minimized-dock', minimized),
  mpvSetPipMode: (enabled: boolean) => ipcRenderer.invoke('mpv-set-pip-mode', enabled),
  mpvGetPipBounds: () => ipcRenderer.invoke('mpv-get-pip-bounds'),
  mpvSetPipBounds: (bounds: { x: number; y: number; width: number; height: number }, immediate?: boolean) =>
    ipcRenderer.send('mpv-set-pip-bounds', bounds, Boolean(immediate)),
  mpvSyncStreamId: (streamId: string | null) => ipcRenderer.invoke('mpv-sync-stream-id', streamId),
  onMpvEvent: (callback: (event: any) => void) => {
    const handler = (_event: any, payload: any) => callback(payload)
    ipcRenderer.on('mpv-event', handler)
    return () => ipcRenderer.removeListener('mpv-event', handler)
  },
  onMpvLoadVideo: (callback: (video: any) => void) => {
    const handler = (_event: any, video: any) => callback(video)
    ipcRenderer.on('mpv-load-video', handler)
    return () => ipcRenderer.removeListener('mpv-load-video', handler)
  },
  onMpvPlayerClosed: (callback: (payload: { streamId?: string | null }) => void) => {
    const handler = (_event: any, payload: { streamId?: string | null }) => callback(payload)
    ipcRenderer.on('mpv-player-closed', handler)
    return () => ipcRenderer.removeListener('mpv-player-closed', handler)
  },
  onMpvStreamChanged: (callback: (streamId: string | null) => void) => {
    const handler = (_event: any, streamId: string | null) => callback(streamId)
    ipcRenderer.on('mpv-stream-changed', handler)
    return () => ipcRenderer.removeListener('mpv-stream-changed', handler)
  },
  // ─── Integrated Cinema Browser Tab ────────────────────────────────────────
  browserGetState: () => ipcRenderer.invoke('browser-get-state'),
  browserSetHostState: (params: { tabActive: boolean; visible: boolean; bounds?: { x: number; y: number; width: number; height: number } }) =>
    ipcRenderer.invoke('browser-set-host-state', params),
  browserCreateTab: (opts?: { url?: string; title?: string; autoSearch?: string; mediaContext?: any; activate?: boolean }) =>
    ipcRenderer.invoke('browser-create-tab', opts),
  browserSwitchTab: (tabId: string) => ipcRenderer.invoke('browser-switch-tab', tabId),
  browserCloseTab: (tabId: string) => ipcRenderer.invoke('browser-close-tab', tabId),
  browserReopenClosedTab: () => ipcRenderer.invoke('browser-reopen-closed-tab'),
  browserNavigate: (params: { tabId: string; input: string; autoSearch?: string; mediaContext?: any }) =>
    ipcRenderer.invoke('browser-navigate', params),
  browserGoBack: (tabId: string) => ipcRenderer.invoke('browser-go-back', tabId),
  browserGoForward: (tabId: string) => ipcRenderer.invoke('browser-go-forward', tabId),
  browserReload: (tabId: string) => ipcRenderer.invoke('browser-reload', tabId),
  browserStop: (tabId: string) => ipcRenderer.invoke('browser-stop', tabId),
  browserTogglePin: (tabId: string) => ipcRenderer.invoke('browser-toggle-pin', tabId),
  browserToggleMute: (tabId: string) => ipcRenderer.invoke('browser-toggle-mute', tabId),
  browserDuplicateTab: (tabId: string) => ipcRenderer.invoke('browser-duplicate-tab', tabId),
  browserCloseOtherTabs: (tabId: string) => ipcRenderer.invoke('browser-close-other-tabs', tabId),
  browserCloseTabsToRight: (tabId: string) => ipcRenderer.invoke('browser-close-tabs-to-right', tabId),
  browserShowTabContextMenu: (tabId: string) => ipcRenderer.invoke('browser-show-tab-context-menu', tabId),
  browserSetContextMatch: (params: { tabId: string; match: any | null }) =>
    ipcRenderer.invoke('browser-set-context-match', params),
  browserToggleShield: (tabId: string) => ipcRenderer.invoke('browser-toggle-shield', tabId),
  browserSetAdblockConfig: (params: { config: Record<string, boolean>; reloadActive?: boolean }) =>
    ipcRenderer.invoke('browser-set-adblock-config', params),
  browserSetHomeLayout: (layout: 'linear') =>
    ipcRenderer.invoke('browser-set-home-layout', layout),
  browserSetZoom: (params: { tabId: string; zoomFactor: number }) => ipcRenderer.invoke('browser-set-zoom', params),
  browserHibernateTab: (tabId: string) => ipcRenderer.invoke('browser-hibernate-tab', tabId),
  browserFindInPage: (params: { tabId: string; text: string; forward?: boolean; findNext?: boolean }) =>
    ipcRenderer.invoke('browser-find-in-page', params),
  browserStopFind: (tabId: string) => ipcRenderer.invoke('browser-stop-find', tabId),
  browserRescanMedia: (tabId: string) => ipcRenderer.invoke('browser-rescan-media', tabId),
  browserDownloadDetected: (params: { tabId: string; url: string; label?: string }) =>
    ipcRenderer.invoke('browser-download-detected', params),
  browserPopOutTab: (tabId: string) => ipcRenderer.invoke('browser-popout-tab', tabId),
  browserOpenExternalTab: (tabId: string) => ipcRenderer.invoke('browser-open-external-tab', tabId),
  browserAddShortcut: (params: { title: string; url: string }) => ipcRenderer.invoke('browser-add-shortcut', params),
  browserRemoveShortcut: (shortcutId: string) => ipcRenderer.invoke('browser-remove-shortcut', shortcutId),
  browserClearHistory: () => ipcRenderer.invoke('browser-clear-history'),
  browserClearData: () => ipcRenderer.invoke('browser-clear-data'),
  browserOpenUrl: (params: { url: string; title?: string; autoSearch?: string; mediaContext?: any }) =>
    ipcRenderer.invoke('browser-open-url', params),
  onBrowserStateUpdated: (callback: (state: any) => void) => {
    const handler = (_event: any, state: any) => callback(state)
    ipcRenderer.on('browser-state-updated', handler)
    return () => ipcRenderer.removeListener('browser-state-updated', handler)
  },
  onBrowserFindResult: (callback: (payload: { tabId: string; activeMatchOrdinal: number; matches: number; finalUpdate: boolean }) => void) => {
    const handler = (_event: any, payload: any) => callback(payload)
    ipcRenderer.on('browser-find-result', handler)
    return () => ipcRenderer.removeListener('browser-find-result', handler)
  },
  onBrowserShortcut: (callback: (payload: { action: string }) => void) => {
    const handler = (_event: any, payload: any) => callback(payload)
    ipcRenderer.on('browser-shortcut', handler)
    return () => ipcRenderer.removeListener('browser-shortcut', handler)
  },
  onBrowserPlayStreamRequest: (callback: (payload: { url: string; title?: string; referrer?: string }) => void) => {
    const handler = (_event: any, payload: any) => callback(payload)
    ipcRenderer.on('browser-play-stream-request', handler)
    return () => ipcRenderer.removeListener('browser-play-stream-request', handler)
  },
  onBrowserDownloadStarted: (callback: (payload: { fileName: string; tabId?: string | null }) => void) => {
    const handler = (_event: any, payload: any) => callback(payload)
    ipcRenderer.on('browser-download-started', handler)
    return () => ipcRenderer.removeListener('browser-download-started', handler)
  },
  log: (message: string) => ipcRenderer.send('log-to-main', message),
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in d.ts)
  window.electron = electronAPI
  // @ts-ignore (define in d.ts)
  window.api = api
}
