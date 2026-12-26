import { app, BrowserView, BrowserWindow, ipcMain, Menu, shell } from 'electron'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import {
  AdblockBlockedBreakdown,
  AdblockModuleKey,
  BrowserAdblockConfig,
  BrowserContextMatch,
  BrowserFindResult,
  BrowserHistoryEntry,
  BrowserHomeLayout,
  BrowserShortcut,
  BrowserSubTabState,
  BrowserViewportBounds,
  BrowserWorkspaceState,
  DEFAULT_ADBLOCK_CONFIG,
  DEFAULT_BROWSER_HOME_LAYOUT,
  MAX_BROWSER_TABS,
  MAX_LIVE_BROWSER_VIEWS,
  NEW_TAB_URL,
  TAB_HIBERNATE_IDLE_MS
} from '../shared/browserTypes'
import {
  classifyDetectedMediaUrl,
  extractTitleCandidatesFromPage,
  mergeDetectedMedia,
  normalizeOmniboxInput,
  pickTabsToHibernate
} from './browserTabUtils'
import {
  PopupMediaContext,
  shouldRecordPopupContentPage,
  stripPopupWindowSiteSuffix,
  titlesLikelyReferToSameWork
} from './downloadMetadata'
import {
  POPUP_COSMETIC_CSS,
  POPUP_PARTITION,
  YOUTUBE_COSMETIC_CSS,
  getPopupSession,
  isBlockedAdUrl,
  isShieldPausedForHost,
  registerPopupAdblock,
  setAdblockConfig as applyPopupAdblockConfig,
  setAdblockObserver,
  setMediaSniffObserver,
  setShieldPausedForHost
} from './popupAdblock'

export interface BrowserManagerDeps {
  getMainWindow: () => BrowserWindow | null
  routeSessionWillDownload: (sourceTag: string, item: Electron.DownloadItem, wc?: Electron.WebContents | null) => void
  handlePopupMagnetDownload: (magnetUrl: string, wc?: Electron.WebContents | null) => void
  startHttpDownload: (params: {
    url: string
    fileName: string
    mimeType?: string
    triggeringWc?: Electron.WebContents | null
    pageTitle?: string
    referrer?: string
    popupContext?: PopupMediaContext
  }) => Promise<string | false>
  openWebPopupFallback: (
    url: string,
    title?: string,
    autoSearch?: string,
    mediaContext?: PopupMediaContext
  ) => Promise<boolean>
  setPopupDownloadContext: (wcId: number, ctx: PopupMediaContext | null) => void
  isTrustedPopupDestination: (destUrl: string, currentUrl: string) => boolean
  antiAdScript: string
  autoSearchScript: string
  getLocalVideos: () => any[]
  getWatchlist: () => any[]
  searchTmdb: (query: string) => Promise<any[]>
  getTmdbMetadata: (params: {
    title: string
    type: 'movie' | 'series'
    year?: number | null
    tmdbId?: number | null
  }) => Promise<any>
}

interface PersistedPinnedTab {
  url: string
  title: string
  favicon?: string | null
  mediaContext?: PopupMediaContext
}

interface PersistedBrowserState {
  history: BrowserHistoryEntry[]
  shortcuts: BrowserShortcut[]
  adblockConfig?: Partial<BrowserAdblockConfig>
  homeLayout?: BrowserHomeLayout
  pinnedTabs?: PersistedPinnedTab[]
}

const DEFAULT_SHORTCUTS: BrowserShortcut[] = [
  { id: 'tmdb', title: 'TMDB', url: 'https://www.themoviedb.org/', accent: '#01b4e4', isBuiltin: true },
  { id: 'letterboxd', title: 'Letterboxd', url: 'https://letterboxd.com/', accent: '#00e054', isBuiltin: true },
  { id: 'imdb', title: 'IMDb', url: 'https://www.imdb.com/', accent: '#f5c518', isBuiltin: true },
  { id: 'moctale', title: 'Moctale', url: 'https://www.moctale.in/', accent: '#ef4444', isBuiltin: true },
  { id: 'justwatch', title: 'JustWatch', url: 'https://www.justwatch.com/', accent: '#fbc500', isBuiltin: true },
  { id: 'opensubtitles', title: 'OpenSubtitles', url: 'https://www.opensubtitles.com/', accent: '#38bdf8', isBuiltin: true }
]

const DOM_MEDIA_SCAN_SCRIPT = `(() => {
  try {
    const found = [];
    const seen = new Set();
    const push = (u, kindHint) => {
      if (!u || typeof u !== 'string') return;
      const trimmed = u.trim();
      if (!trimmed || seen.has(trimmed)) return;
      if (/^(blob|data):/i.test(trimmed)) return;
      seen.add(trimmed);
      found.push({ url: trimmed, kindHint: kindHint || null });
    };
    document.querySelectorAll('video').forEach(v => {
      const rect = v.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && (rect.width < 120 || rect.height < 80)) return;
      push(v.currentSrc || v.src, 'video');
      v.querySelectorAll('source').forEach(s => push(s.src, s.type || 'video'));
    });
    document.querySelectorAll('a[href^="magnet:"]').forEach(a => {
      push(a.getAttribute('href'), 'magnet');
    });
    document.querySelectorAll('a[href]').forEach(a => {
      const href = a.getAttribute('href') || '';
      if (/\\.(m3u8|mpd|mp4|mkv|webm|mov)(\\?|$)/i.test(href)) {
        try { push(new URL(href, window.location.href).toString(), 'video'); } catch {}
      }
    });
    return found.slice(0, 20);
  } catch {
    return [];
  }
})()`

function getHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

function normalizeIncomingMediaContext(raw?: any): PopupMediaContext | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const initialTitle =
    (typeof raw.initialTitle === 'string' && raw.initialTitle.trim()) ||
    (typeof raw.title === 'string' && raw.title.trim()) ||
    undefined
  const parsedYear = raw.year !== undefined && raw.year !== null ? Number(raw.year) : undefined
  const parsedTmdb = raw.tmdbId !== undefined && raw.tmdbId !== null ? Number(raw.tmdbId) : undefined
  return {
    initialTitle,
    tmdbId: Number.isFinite(parsedTmdb) && parsedTmdb! > 0 ? parsedTmdb : undefined,
    mediaType: raw.mediaType === 'series' ? 'series' : raw.mediaType === 'movie' ? 'movie' : undefined,
    year: Number.isFinite(parsedYear) ? parsedYear : undefined,
    lastContentTitle: typeof raw.lastContentTitle === 'string' ? raw.lastContentTitle : undefined,
    lastContentUrl: typeof raw.lastContentUrl === 'string' ? raw.lastContentUrl : undefined,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now()
  }
}

export class BrowserManager {
  private deps: BrowserManagerDeps
  private tabs: BrowserSubTabState[] = []
  private activeTabId: string
  private closedTabs: Array<{ url: string; title: string; favicon: string | null; mediaContext?: PopupMediaContext }> = []
  private history: BrowserHistoryEntry[] = []
  private shortcuts: BrowserShortcut[] = [...DEFAULT_SHORTCUTS]
  private adblockConfig: BrowserAdblockConfig = { ...DEFAULT_ADBLOCK_CONFIG }
  private homeLayout: BrowserHomeLayout = DEFAULT_BROWSER_HOME_LAYOUT
  private views = new Map<string, BrowserView>()
  private wcToTabId = new Map<number, string>()
  private attachedTabId: string | null = null
  private lastAppliedBounds: { tabId: string; x: number; y: number; width: number; height: number } | null = null
  private hostTabActive = false
  private hostOverlayVisible = true
  private viewportBounds: BrowserViewportBounds = { x: 0, y: 0, width: 0, height: 0 }
  private persistTimer: NodeJS.Timeout | null = null
  private stateBroadcastTimer: NodeJS.Timeout | null = null
  private hibernateTimer: NodeJS.Timeout | null = null
  private contextCache = new Map<string, BrowserContextMatch | null>()
  private contextMatchTimers = new Map<string, NodeJS.Timeout>()
  private contextMatchSeq = new Map<string, number>()
  private tabsWithHomeBack = new Set<string>()
  private tabsForwardFromHome = new Map<string, string>()
  private attachedMainWinIds = new WeakSet<BrowserWindow>()
  private persistedPinnedTabs: PersistedPinnedTab[] = []
  private htmlFullscreenTabId: string | null = null
  private wasMainWindowFullscreenBeforeHtmlFs = false

  constructor(deps: BrowserManagerDeps) {
    this.deps = deps
    this.loadPersistedState()
    applyPopupAdblockConfig(this.adblockConfig)
    this.installPopupShieldPreload()
    const restoredPinned = this.persistedPinnedTabs.map(p => {
      const tab = this.createEmptyTabState(p.url, p.title, p.mediaContext)
      tab.isPinned = true
      tab.favicon = p.favicon || null
      tab.loading = false
      tab.hibernated = p.url !== NEW_TAB_URL
      return tab
    })
    const initialTab = this.createEmptyTabState(NEW_TAB_URL, 'New Tab')
    this.tabs = [...restoredPinned, initialTab]
    this.activeTabId = initialTab.id

    setAdblockObserver((wcId, _blockedUrl, moduleKey) => {
      this.recordBlockedHit(wcId, moduleKey)
    })

    setMediaSniffObserver((wcId, url, mimeType, referrer) => {
      const tabId = this.wcToTabId.get(wcId)
      if (!tabId) return
      const tab = this.tabs.find(t => t.id === tabId)
      if (!tab) return
      const item = classifyDetectedMediaUrl(url, {
        mimeType,
        referrer: referrer || tab.url,
        source: 'network'
      })
      if (!item) return
      tab.detectedMedia = mergeDetectedMedia(tab.detectedMedia, item)
      this.scheduleBroadcast()
    })

    this.hibernateTimer = setInterval(() => {
      this.runHibernationSweep()
    }, 60_000)
    this.hibernateTimer.unref?.()

    this.registerIpcHandlers()
  }

  private getStateFilePath(): string {
    return path.join(app.getPath('userData'), 'browser-state.json')
  }

  private loadPersistedState(): void {
    try {
      const file = this.getStateFilePath()
      if (!fs.existsSync(file)) return
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<PersistedBrowserState>
      if (Array.isArray(parsed.history)) {
        this.history = parsed.history
          .filter(h => h && typeof h.url === 'string' && /^https?:/i.test(h.url))
          .slice(0, 200)
      }
      if (Array.isArray(parsed.shortcuts) && parsed.shortcuts.length > 0) {
        this.shortcuts = parsed.shortcuts.filter(s => s && typeof s.url === 'string' && typeof s.title === 'string')
      }
      if (parsed.adblockConfig && typeof parsed.adblockConfig === 'object') {
        this.adblockConfig = {
          easylistCore: parsed.adblockConfig.easylistCore !== false,
          youtubeAdblock: parsed.adblockConfig.youtubeAdblock !== false,
          popupGuard: parsed.adblockConfig.popupGuard !== false,
          strictCosmetic: parsed.adblockConfig.strictCosmetic !== false
        }
      }
      this.homeLayout = 'linear'
      if (Array.isArray(parsed.pinnedTabs)) {
        this.persistedPinnedTabs = parsed.pinnedTabs
          .filter(
            (p): p is PersistedPinnedTab =>
              Boolean(p) &&
              typeof p.url === 'string' &&
              (p.url === NEW_TAB_URL || /^https?:/i.test(p.url))
          )
          .slice(0, MAX_BROWSER_TABS)
          .map(p => ({
            url: p.url,
            title: typeof p.title === 'string' && p.title.trim() ? p.title : p.url === NEW_TAB_URL ? 'New Tab' : p.url,
            favicon: typeof p.favicon === 'string' ? p.favicon : null,
            ...(p.mediaContext ? { mediaContext: p.mediaContext } : {})
          }))
      }
    } catch (err) {
      console.warn('[BrowserManager] Failed to load persisted state:', err)
    }
  }

  private persistNow(): void {
    try {
      const file = this.getStateFilePath()
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const pinnedTabs: PersistedPinnedTab[] = this.tabs
        .filter(t => t.isPinned && (t.url === NEW_TAB_URL || /^https?:/i.test(t.url)))
        .map(t => ({
          url: t.url,
          title: t.title,
          favicon: t.favicon,
          ...(t.mediaContext ? { mediaContext: t.mediaContext } : {})
        }))
      const payload: PersistedBrowserState = {
        history: this.history.slice(0, 200),
        shortcuts: this.shortcuts,
        adblockConfig: this.adblockConfig,
        homeLayout: this.homeLayout,
        pinnedTabs
      }
      fs.writeFileSync(file, JSON.stringify(payload, null, 2))
    } catch (err) {
      console.warn('[BrowserManager] Failed to persist state:', err)
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer)
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.persistNow()
    }, 400)
  }

  private installPopupShieldPreload(): void {
    try {
      const preloadPath = path.join(__dirname, '../preload/browserShield.js')
      if (!fs.existsSync(preloadPath)) return
      const ses = getPopupSession()
      const current = ses.getPreloads()
      if (!current.includes(preloadPath)) {
        ses.setPreloads([...current, preloadPath])
      }
    } catch (err) {
      console.warn('[BrowserManager] Failed to register shield preload:', err)
    }
  }

  private recordBlockedHit(wcId: number, moduleKey: AdblockModuleKey): void {
    const tabId = this.wcToTabId.get(wcId)
    if (!tabId) return
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return
    tab.blockedCount += 1
    tab.blockedBreakdown[moduleKey] = (tab.blockedBreakdown[moduleKey] || 0) + 1
    this.scheduleBroadcast()
  }

  private createEmptyBreakdown(): AdblockBlockedBreakdown {
    return {
      easylistCore: 0,
      youtubeAdblock: 0,
      popupGuard: 0,
      strictCosmetic: 0
    }
  }

  private createEmptyTabState(
    url: string,
    title?: string,
    mediaContext?: PopupMediaContext
  ): BrowserSubTabState {
    return {
      id: crypto.randomUUID(),
      url,
      title: title || (url === NEW_TAB_URL ? 'New Tab' : url),
      favicon: null,
      loading: url !== NEW_TAB_URL,
      canGoBack: false,
      canGoForward: false,
      isPinned: false,
      isMuted: false,
      isAudioPlaying: false,
      hibernated: false,
      lastActiveAt: Date.now(),
      blockedCount: 0,
      blockedBreakdown: this.createEmptyBreakdown(),
      shieldPaused: url !== NEW_TAB_URL ? isShieldPausedForHost(url) : false,
      zoomFactor: 1,
      detectedMedia: [],
      contextMatch: null,
      error: null,
      mediaContext
    }
  }

  public getWorkspaceState(): BrowserWorkspaceState {
    const totalBlockedCount = this.tabs.reduce((sum, t) => sum + (t.blockedCount || 0), 0)
    return {
      tabs: this.tabs.map(t => ({ ...t, blockedBreakdown: { ...t.blockedBreakdown } })),
      activeTabId: this.activeTabId,
      canReopenClosed: this.closedTabs.length > 0,
      history: this.history.slice(0, 80),
      shortcuts: this.shortcuts.map(s => ({ ...s })),
      liveViewCount: this.views.size,
      totalBlockedCount,
      adblockConfig: { ...this.adblockConfig },
      homeLayout: this.homeLayout
    }
  }

  private broadcastNow(): void {
    const win = this.deps.getMainWindow()
    if (!win || win.isDestroyed()) return
    try {
      win.webContents.send('browser-state-updated', this.getWorkspaceState())
    } catch {}
  }

  private scheduleBroadcast(): void {
    if (this.stateBroadcastTimer) return
    this.stateBroadcastTimer = setTimeout(() => {
      this.stateBroadcastTimer = null
      this.broadcastNow()
    }, 90)
  }

  private wireMainWindowSync(mainWin: BrowserWindow): void {
    if (this.attachedMainWinIds.has(mainWin)) return
    this.attachedMainWinIds.add(mainWin)
    const resync = () => {
      setImmediate(() => this.syncAttachedView())
    }
    mainWin.on('resize', resync)
    mainWin.on('maximize', resync)
    mainWin.on('unmaximize', resync)
    mainWin.on('enter-full-screen', resync)
    mainWin.on('leave-full-screen', resync)
    mainWin.on('app-command', (_e, cmd) => {
      if (!this.hostTabActive) return
      const activeTab = this.tabs.find(t => t.id === this.activeTabId)
      if (!activeTab) return
      if (cmd === 'browser-backward') {
        if (activeTab.canGoBack || this.tabsWithHomeBack.has(activeTab.id)) {
          this.goBack(activeTab.id)
        } else {
          mainWin.webContents.send('browser-shortcut', { action: 'smart-back' })
        }
      } else if (cmd === 'browser-forward') {
        this.goForward(activeTab.id)
      }
    })
    mainWin.on('closed', () => {
      this.teardownAll()
    })
  }

  public setHostState(params: {
    tabActive: boolean
    visible: boolean
    bounds?: BrowserViewportBounds
  }): void {
    this.hostTabActive = Boolean(params.tabActive)
    this.hostOverlayVisible = Boolean(params.visible)
    if (params.bounds) {
      this.viewportBounds = {
        x: Math.max(0, Math.round(params.bounds.x)),
        y: Math.max(0, Math.round(params.bounds.y)),
        width: Math.max(0, Math.round(params.bounds.width)),
        height: Math.max(0, Math.round(params.bounds.height))
      }
    }
    this.syncAttachedView()
  }

  private detachAllManagedViews(mainWin: BrowserWindow): void {
    try {
      const currentViews = mainWin.getBrowserViews()
      for (const v of currentViews) {
        for (const managed of this.views.values()) {
          if (managed === v) {
            try { mainWin.removeBrowserView(v) } catch {}
          }
        }
      }
    } catch {}
    this.attachedTabId = null
    this.lastAppliedBounds = null
  }

  private syncAttachedView(): void {
    const mainWin = this.deps.getMainWindow()
    if (!mainWin || mainWin.isDestroyed()) return
    this.wireMainWindowSync(mainWin)

    const activeTab = this.tabs.find(t => t.id === this.activeTabId)
    const isHtmlFullscreen = Boolean(activeTab && this.htmlFullscreenTabId === activeTab.id)
    const shouldShow =
      this.hostTabActive &&
      this.hostOverlayVisible &&
      Boolean(activeTab) &&
      activeTab!.url !== NEW_TAB_URL &&
      !activeTab!.error &&
      (isHtmlFullscreen || (this.viewportBounds.width > 40 && this.viewportBounds.height > 40))

    if (!shouldShow || !activeTab) {
      this.detachAllManagedViews(mainWin)
      return
    }

    if (activeTab.hibernated) {
      this.wakeTab(activeTab.id)
    }

    const view = this.ensureViewForTab(activeTab)
    if (!view || view.webContents.isDestroyed()) {
      this.detachAllManagedViews(mainWin)
      return
    }

    if (this.attachedTabId !== activeTab.id) {
      this.detachAllManagedViews(mainWin)
      try {
        mainWin.addBrowserView(view)
        view.setAutoResize({ width: false, height: false })
        this.attachedTabId = activeTab.id
      } catch (err) {
        console.error('[BrowserManager] Failed to attach BrowserView:', err)
        this.attachedTabId = null
        return
      }
    }

    try {
      const targetBounds: BrowserViewportBounds = isHtmlFullscreen
        ? (() => {
            const [cw, ch] = mainWin.getContentSize()
            return { x: 0, y: 0, width: Math.max(0, cw), height: Math.max(0, ch) }
          })()
        : this.viewportBounds

      const sameBounds =
        this.lastAppliedBounds &&
        this.lastAppliedBounds.tabId === activeTab.id &&
        this.lastAppliedBounds.x === targetBounds.x &&
        this.lastAppliedBounds.y === targetBounds.y &&
        this.lastAppliedBounds.width === targetBounds.width &&
        this.lastAppliedBounds.height === targetBounds.height
      if (!sameBounds) {
        view.setBounds(targetBounds)
        this.lastAppliedBounds = { tabId: activeTab.id, ...targetBounds }
      }
    } catch {}
  }

  private exitHtmlFullscreenIfActive(tabId?: string): void {
    if (!this.htmlFullscreenTabId) return
    if (tabId && this.htmlFullscreenTabId !== tabId) return
    this.htmlFullscreenTabId = null
    this.lastAppliedBounds = null
    const mainWin = this.deps.getMainWindow()
    const shouldRestoreWindow = !this.wasMainWindowFullscreenBeforeHtmlFs
    this.wasMainWindowFullscreenBeforeHtmlFs = false
    if (shouldRestoreWindow && mainWin && !mainWin.isDestroyed() && mainWin.isFullScreen()) {
      try {
        mainWin.setFullScreen(false)
      } catch {}
    }
    this.syncAttachedView()
    setTimeout(() => this.syncAttachedView(), 80)
  }

  private ensureViewForTab(tab: BrowserSubTabState, autoSearch?: string): BrowserView {
    const existing = this.views.get(tab.id)
    if (existing && !existing.webContents.isDestroyed()) {
      return existing
    }

    const view = new BrowserView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: true,
        partition: POPUP_PARTITION
      }
    })
    try {
      view.setBackgroundColor('#080A0F')
    } catch {}

    const wc = view.webContents
    const wcId = wc.id
    this.views.set(tab.id, view)
    this.wcToTabId.set(wcId, tab.id)

    if (tab.mediaContext) {
      this.deps.setPopupDownloadContext(wcId, tab.mediaContext)
    }

    // Clean Chrome User-Agent for DDoS/verification compatibility
    const ses = getPopupSession()
    try {
      const defaultUa = ses.getUserAgent()
      const cleanUa = defaultUa.replace(/Electron\/\S+\s*/i, '').replace(/MyCinema\/\S+\s*/i, '')
      ses.setUserAgent(cleanUa)
    } catch {}

    registerPopupAdblock(ses)

    if (!(ses as any).__downloadHandlerAttached) {
      (ses as any).__downloadHandlerAttached = true
      ses.on('will-download', (_event, item, triggeringWc) => {
        if (triggeringWc && this.wcToTabId.has(triggeringWc.id)) {
          const mainWin = this.deps.getMainWindow()
          if (mainWin && !mainWin.isDestroyed()) {
            try {
              mainWin.webContents.send('browser-download-started', {
                fileName: item.getFilename() || 'Download',
                tabId: this.wcToTabId.get(triggeringWc.id) || null
              })
            } catch {}
          }
        }
        this.deps.routeSessionWillDownload('Browser Download', item, triggeringWc)
      })
    }

    const syncNavFlags = () => {
      if (wc.isDestroyed()) return
      const target = this.tabs.find(t => t.id === tab.id)
      if (!target) return
      target.canGoBack = wc.canGoBack() || this.tabsWithHomeBack.has(tab.id)
      target.canGoForward = wc.canGoForward()
      const currentUrl = wc.getURL()
      if (currentUrl && /^https?:/i.test(currentUrl)) {
        target.url = currentUrl
        target.shieldPaused = isShieldPausedForHost(currentUrl)
      }
    }

    const recordHistoryAndContext = () => {
      if (wc.isDestroyed()) return
      const target = this.tabs.find(t => t.id === tab.id)
      if (!target) return
      const currentUrl = wc.getURL()
      const currentTitle = wc.getTitle() || currentUrl
      if (currentUrl && /^https?:/i.test(currentUrl)) {
        target.url = currentUrl
        target.title = currentTitle
        target.shieldPaused = isShieldPausedForHost(currentUrl)
        this.recordHistory(currentUrl, currentTitle, target.favicon)

        if (shouldRecordPopupContentPage(currentUrl, currentTitle)) {
          const prev = target.mediaContext || { updatedAt: Date.now() }
          const nextCtx: PopupMediaContext = {
            ...prev,
            lastContentTitle: currentTitle.trim() || prev.lastContentTitle,
            lastContentUrl: currentUrl,
            updatedAt: Date.now()
          }
          target.mediaContext = nextCtx
          this.deps.setPopupDownloadContext(wcId, nextCtx)
        }

        this.scheduleContextMatch(target.id, currentUrl, currentTitle)
      }
      this.scheduleBroadcast()
    }

    const injectPageEnhancements = () => {
      if (wc.isDestroyed()) return
      const target = this.tabs.find(t => t.id === tab.id)
      const currentUrl = wc.getURL() || target?.url || ''
      const paused = isShieldPausedForHost(currentUrl)
      const host = getHostname(currentUrl)
      const isYoutubeHost = host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com' || host.endsWith('.youtube-nocookie.com')
      const cfg = this.adblockConfig

      const cosmeticParts: string[] = []
      if (!paused && (cfg.easylistCore || cfg.strictCosmetic)) {
        cosmeticParts.push(POPUP_COSMETIC_CSS)
      }
      if (!paused && cfg.youtubeAdblock && isYoutubeHost) {
        cosmeticParts.push(YOUTUBE_COSMETIC_CSS)
      }

      wc.insertCSS(`
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.2); border-radius: 4px; }
        ::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.32); }
        ${cosmeticParts.join('\n')}
      `).catch(() => {})

      if (!paused && (cfg.popupGuard || cfg.strictCosmetic) && this.deps.antiAdScript) {
        wc.executeJavaScript(this.deps.antiAdScript).catch(() => {})
      }
    }

    wc.on('did-start-loading', () => {
      const target = this.tabs.find(t => t.id === tab.id)
      if (!target) return
      target.loading = true
      target.error = null
      this.scheduleBroadcast()
    })

    wc.on('did-stop-loading', () => {
      const target = this.tabs.find(t => t.id === tab.id)
      if (!target) return
      target.loading = false
      syncNavFlags()
      this.scheduleBroadcast()
    })

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return // Ignore ERR_ABORTED
      const target = this.tabs.find(t => t.id === tab.id)
      if (!target) return
      target.loading = false
      target.error = {
        code: errorCode,
        description: errorDescription || 'Failed to load page',
        url: validatedURL || target.url
      }
      this.syncAttachedView()
      this.broadcastNow()
    })

    wc.on('dom-ready', () => {
      injectPageEnhancements()
      syncNavFlags()
      this.scheduleBroadcast()
    })

    wc.on('did-finish-load', () => {
      recordHistoryAndContext()
      void this.scanTabDomMedia(tab.id)
    })

    wc.on('did-navigate', (_event, navUrl) => {
      const target = this.tabs.find(t => t.id === tab.id)
      if (target) {
        const prevHost = getHostname(target.url)
        const nextHost = getHostname(navUrl || wc.getURL() || '')
        target.detectedMedia = []
        target.error = null
        if (prevHost && nextHost && prevHost !== nextHost) {
          target.blockedCount = 0
          target.blockedBreakdown = this.createEmptyBreakdown()
        }
        if (target.contextMatch && target.contextMatch.sourceUrl !== (navUrl || wc.getURL())) {
          target.contextMatch = null
        }
      }
      injectPageEnhancements()
      syncNavFlags()
      recordHistoryAndContext()
      this.syncAttachedView()
      if (target?.isPinned) this.schedulePersist()
    })

    wc.on('did-navigate-in-page', () => {
      injectPageEnhancements()
      syncNavFlags()
      recordHistoryAndContext()
      const target = this.tabs.find(t => t.id === tab.id)
      if (target?.isPinned) this.schedulePersist()
    })

    wc.on('page-title-updated', (_event, title) => {
      const target = this.tabs.find(t => t.id === tab.id)
      if (!target) return
      target.title = title || target.url
      const currentUrl = wc.getURL()
      if (currentUrl && /^https?:/i.test(currentUrl)) {
        this.recordHistory(currentUrl, target.title, target.favicon)
        this.scheduleContextMatch(target.id, currentUrl, target.title)
      }
      if (target.isPinned) this.schedulePersist()
      this.scheduleBroadcast()
    })

    wc.on('page-favicon-updated', (_event, favicons) => {
      const target = this.tabs.find(t => t.id === tab.id)
      if (!target || !favicons?.length) return
      target.favicon = favicons[0]
      if (target.isPinned) this.schedulePersist()
      const host = getHostname(target.url)
      if (host) {
        let shortcutUpdated = false
        for (const sc of this.shortcuts) {
          if (getHostname(sc.url) === host && sc.favicon !== favicons[0]) {
            sc.favicon = favicons[0]
            shortcutUpdated = true
          }
        }
        if (shortcutUpdated) this.schedulePersist()
      }
      this.scheduleBroadcast()
    })

    wc.on('media-started-playing', () => {
      const target = this.tabs.find(t => t.id === tab.id)
      if (!target) return
      target.isAudioPlaying = true
      this.scheduleBroadcast()
    })

    wc.on('media-paused', () => {
      const target = this.tabs.find(t => t.id === tab.id)
      if (!target) return
      target.isAudioPlaying = false
      this.scheduleBroadcast()
    })

    wc.on('enter-html-full-screen', () => {
      const mainWin = this.deps.getMainWindow()
      if (!mainWin || mainWin.isDestroyed()) return
      if (tab.id !== this.activeTabId) return
      if (this.htmlFullscreenTabId !== tab.id) {
        this.wasMainWindowFullscreenBeforeHtmlFs = mainWin.isFullScreen()
      }
      this.htmlFullscreenTabId = tab.id
      this.lastAppliedBounds = null
      try {
        if (!mainWin.isFullScreen()) {
          mainWin.setFullScreen(true)
        }
      } catch {}
      this.syncAttachedView()
      try {
        if (!wc.isDestroyed()) wc.focus()
      } catch {}
      setTimeout(() => this.syncAttachedView(), 80)
      setTimeout(() => this.syncAttachedView(), 220)
    })

    wc.on('leave-html-full-screen', () => {
      this.exitHtmlFullscreenIfActive(tab.id)
    })

    wc.on('found-in-page', (_event, result) => {
      const mainWin = this.deps.getMainWindow()
      if (mainWin && !mainWin.isDestroyed()) {
        const payload: BrowserFindResult = {
          activeMatchOrdinal: result.activeMatchOrdinal,
          matches: result.matches,
          finalUpdate: result.finalUpdate
        }
        mainWin.webContents.send('browser-find-result', { tabId: tab.id, ...payload })
      }
    })

    wc.on('render-process-gone', (_event, details) => {
      console.warn(`[BrowserManager] Sub-tab ${tab.id} crashed:`, details.reason)
      const target = this.tabs.find(t => t.id === tab.id)
      this.destroyViewForTab(tab.id)
      if (target) {
        target.loading = false
        target.error = {
          code: -1,
          description: `Tab crashed (${details.reason}). Click Reload to restore.`,
          url: target.url
        }
      }
      this.syncAttachedView()
      this.broadcastNow()
    })

    wc.on('will-prevent-unload', (event) => {
      event.preventDefault()
    })

    wc.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('magnet:')) {
        this.deps.handlePopupMagnetDownload(url, wc)
        return { action: 'deny' }
      }
      const shieldActive = !isShieldPausedForHost(wc.getURL() || '') && this.adblockConfig.popupGuard
      if (shieldActive && isBlockedAdUrl(url)) {
        this.recordBlockedHit(wcId, 'popupGuard')
        return { action: 'deny' }
      }
      const currentUrl = wc.getURL() || ''
      if (!shieldActive || this.deps.isTrustedPopupDestination(url, currentUrl)) {
        // Open trusted new-window links as a fresh sub-tab in the Browser workspace
        if (this.tabs.length < MAX_BROWSER_TABS) {
          this.createTab({ url, mediaContext: tab.mediaContext, activate: true })
        } else {
          void wc.loadURL(url).catch(() => {})
        }
      } else {
        this.recordBlockedHit(wcId, 'popupGuard')
      }
      return { action: 'deny' }
    })

    wc.on('will-redirect', (event, redirectUrl) => {
      if (
        this.adblockConfig.popupGuard &&
        !isShieldPausedForHost(wc.getURL() || '') &&
        isBlockedAdUrl(redirectUrl)
      ) {
        event.preventDefault()
        this.recordBlockedHit(wcId, 'popupGuard')
      }
    })

    wc.on('will-navigate', (event, navUrl) => {
      if (navUrl.startsWith('mycinema-action://magnet')) {
        event.preventDefault()
        try {
          const u = new URL(navUrl)
          const magnetUrl = u.searchParams.get('url')
          if (magnetUrl) this.deps.handlePopupMagnetDownload(magnetUrl, wc)
        } catch {}
        return
      }
      if (navUrl.startsWith('magnet:')) {
        event.preventDefault()
        this.deps.handlePopupMagnetDownload(navUrl, wc)
        return
      }
      if (navUrl.startsWith('mycinema-action://open-external')) {
        event.preventDefault()
        try {
          const u = new URL(navUrl)
          const targetUrl = u.searchParams.get('url')
          if (targetUrl && /^https?:\/\//i.test(targetUrl)) void shell.openExternal(targetUrl)
        } catch {}
        return
      }
      if (
        this.adblockConfig.popupGuard &&
        !isShieldPausedForHost(wc.getURL() || '') &&
        isBlockedAdUrl(navUrl)
      ) {
        event.preventDefault()
        this.recordBlockedHit(wcId, 'popupGuard')
      }
    })

    wc.on('context-menu', (_event, params) => {
      const menuItems: Electron.MenuItemConstructorOptions[] = []
      if (params.linkURL) {
        if (params.linkURL.startsWith('magnet:')) {
          menuItems.push({
            label: 'Download Magnet in MyCinema',
            click: () => this.deps.handlePopupMagnetDownload(params.linkURL, wc)
          })
        } else if (/^https?:/i.test(params.linkURL)) {
          menuItems.push(
            {
              label: 'Open Link in New Tab',
              click: () => this.createTab({ url: params.linkURL, mediaContext: tab.mediaContext, activate: true })
            },
            {
              label: 'Download Link in MyCinema',
              click: () => {
                void this.deps.startHttpDownload({
                  url: params.linkURL,
                  fileName: path.basename(params.linkURL.split('?')[0]) || 'download',
                  triggeringWc: wc,
                  pageTitle: wc.getTitle(),
                  referrer: wc.getURL(),
                  popupContext: tab.mediaContext
                })
              }
            }
          )
        }
      }
      if (params.srcURL && /^https?:/i.test(params.srcURL) && params.mediaType === 'video') {
        menuItems.push({
          label: 'Stream Video in MPV Player',
          click: () => {
            const win = this.deps.getMainWindow()
            win?.webContents.send('browser-play-stream-request', {
              url: params.srcURL,
              title: wc.getTitle() || 'Web Video',
              referrer: wc.getURL()
            })
          }
        })
      }
      if (params.isEditable || params.selectionText) {
        menuItems.push({ type: 'separator' })
        if (params.selectionText) {
          menuItems.push({ role: 'copy' })
          menuItems.push({
            label: `Search Google for "${params.selectionText.slice(0, 24)}${params.selectionText.length > 24 ? '…' : ''}"`,
            click: () => {
              this.createTab({
                url: `https://www.google.com/search?q=${encodeURIComponent(params.selectionText)}`,
                activate: true
              })
            }
          })
        }
        if (params.isEditable) menuItems.push({ role: 'paste' })
      }
      menuItems.push(
        { type: 'separator' },
        { label: 'Back', enabled: wc.canGoBack(), click: () => wc.goBack() },
        { label: 'Forward', enabled: wc.canGoForward(), click: () => wc.goForward() },
        { label: 'Reload', click: () => wc.reload() },
        {
          label: 'Scan Page for Media Streams',
          click: () => {
            void this.scanTabDomMedia(tab.id).then(() => {
              this.broadcastNow()
              const win = this.deps.getMainWindow()
              win?.webContents.send('browser-shortcut', { action: 'open-media' })
            })
          }
        },
        {
          label: 'Open Page in External Browser',
          click: () => {
            const u = wc.getURL()
            if (u && /^https?:/i.test(u)) void shell.openExternal(u)
          }
        }
      )
      const menu = Menu.buildFromTemplate(menuItems)
      menu.popup({ window: this.deps.getMainWindow() || undefined })
    })

    // Forward common browser keyboard shortcuts when focus is inside BrowserView
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const ctrl = input.control || input.meta
      const key = input.key.toLowerCase()
      const mainWin = this.deps.getMainWindow()

      if (ctrl && !input.shift && key === 't') {
        event.preventDefault()
        this.createTab({ url: NEW_TAB_URL, activate: true })
        return
      }
      if (ctrl && input.shift && key === 't') {
        event.preventDefault()
        this.reopenClosedTab()
        return
      }
      if (ctrl && !input.shift && key === 'w') {
        event.preventDefault()
        this.closeTab(tab.id)
        return
      }
      if ((ctrl && key === 'r') || key === 'F5' || key === 'f5') {
        event.preventDefault()
        wc.reload()
        return
      }
      if (ctrl && key === 'l') {
        event.preventDefault()
        mainWin?.webContents.send('browser-shortcut', { action: 'focus-omnibox' })
        return
      }
      if (ctrl && key === 'f') {
        event.preventDefault()
        mainWin?.webContents.send('browser-shortcut', { action: 'toggle-find' })
        return
      }
      if (input.alt && input.key === 'ArrowLeft') {
        event.preventDefault()
        if (wc.canGoBack() || this.tabsWithHomeBack.has(tab.id)) {
          this.goBack(tab.id)
        } else {
          mainWin?.webContents.send('browser-shortcut', { action: 'return-to-app' })
        }
        return
      }
      if (input.alt && input.key === 'ArrowRight') {
        event.preventDefault()
        this.goForward(tab.id)
        return
      }
    })

    if (autoSearch && autoSearch.trim()) {
      this.scheduleAutoSearch(wc, autoSearch.trim())
    }

    if (tab.zoomFactor && tab.zoomFactor !== 1) {
      try { wc.setZoomFactor(tab.zoomFactor) } catch {}
    }

    if (tab.isMuted) {
      try { wc.setAudioMuted(true) } catch {}
    }

    if (tab.url && tab.url !== NEW_TAB_URL) {
      void wc.loadURL(tab.url).catch(() => {})
    }

    this.runHibernationSweep()
    return view
  }

  private scheduleAutoSearch(wc: Electron.WebContents, query: string): void {
    const script = this.deps.autoSearchScript.replace('%%QUERY%%', JSON.stringify(query))
    let settled = false
    const timers: NodeJS.Timeout[] = []
    const cancel = () => {
      settled = true
      for (const t of timers) clearTimeout(t)
      timers.length = 0
    }
    const attempt = () => {
      if (settled || wc.isDestroyed()) {
        cancel()
        return
      }
      wc.executeJavaScript(script, true)
        .then(result => {
          if (result === 'submitted' || result === 'form-submitted' || result === 'already') {
            cancel()
          }
        })
        .catch(() => {})
    }
    wc.once('destroyed', cancel)
    wc.once('did-finish-load', () => {
      for (const delay of [800, 2500, 4500]) {
        timers.push(setTimeout(attempt, delay))
      }
    })
  }

  private async scanTabDomMedia(tabId: string): Promise<void> {
    const tab = this.tabs.find(t => t.id === tabId)
    const view = this.views.get(tabId)
    if (!tab || !view || view.webContents.isDestroyed()) return
    try {
      const items = (await view.webContents.executeJavaScript(DOM_MEDIA_SCAN_SCRIPT, true)) as Array<{
        url: string
        kindHint?: string | null
      }>
      if (!Array.isArray(items) || items.length === 0) return
      let changed = false
      for (const raw of items) {
        const classified = classifyDetectedMediaUrl(raw.url, {
          referrer: tab.url,
          source: 'dom'
        })
        if (classified) {
          tab.detectedMedia = mergeDetectedMedia(tab.detectedMedia, classified)
          changed = true
        }
      }
      if (changed) this.scheduleBroadcast()
    } catch {}
  }

  private isSameContextMatch(a: BrowserContextMatch | null, b: BrowserContextMatch | null): boolean {
    if (a === b) return true
    if (!a || !b) return false
    return (
      a.title === b.title &&
      a.tmdbId === b.tmdbId &&
      a.imdbId === b.imdbId &&
      a.mediaType === b.mediaType &&
      a.year === b.year &&
      a.inLibrary === b.inLibrary &&
      a.inWatchlist === b.inWatchlist &&
      a.watchlistPriority === b.watchlistPriority
    )
  }

  private scheduleContextMatch(tabId: string, url: string, pageTitle: string, delayMs = 320): void {
    const existing = this.contextMatchTimers.get(tabId)
    if (existing) clearTimeout(existing)
    const seq = (this.contextMatchSeq.get(tabId) || 0) + 1
    this.contextMatchSeq.set(tabId, seq)
    const timer = setTimeout(() => {
      this.contextMatchTimers.delete(tabId)
      void this.resolveTabContextMatch(tabId, url, pageTitle, seq)
    }, delayMs)
    this.contextMatchTimers.set(tabId, timer)
  }

  private async resolveTabContextMatch(tabId: string, url: string, pageTitle: string, seq?: number): Promise<void> {
    if (seq !== undefined && this.contextMatchSeq.get(tabId) !== seq) return
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return

    const candidate = extractTitleCandidatesFromPage(url, pageTitle)
    const fallbackTitle = (tab.mediaContext?.lastContentTitle || tab.mediaContext?.initialTitle || '').trim() || null
    const lookupTitle = candidate.title || fallbackTitle
    const lookupYear = candidate.year || (tab.mediaContext?.year ? Number(tab.mediaContext.year) : null)
    const lookupTmdbId = candidate.tmdbId || tab.mediaContext?.tmdbId || null
    const lookupType = candidate.mediaType || tab.mediaContext?.mediaType || null

    if (!lookupTitle && !lookupTmdbId && !candidate.imdbId) {
      if (tab.contextMatch && tab.contextMatch.sourceUrl !== url) {
        tab.contextMatch = null
        this.scheduleBroadcast()
      }
      return
    }

    const cacheKey = `${lookupTmdbId || ''}|${candidate.imdbId || ''}|${(lookupTitle || '').toLowerCase()}|${lookupYear || ''}`
    if (this.contextCache.has(cacheKey)) {
      const cached = this.contextCache.get(cacheKey) || null
      const nextMatch = cached ? { ...cached, sourceUrl: url } : null
      if (!this.isSameContextMatch(tab.contextMatch, nextMatch)) {
        tab.contextMatch = nextMatch
        this.scheduleBroadcast()
      } else if (tab.contextMatch && nextMatch) {
        tab.contextMatch = nextMatch
      }
      return
    }

    try {
      let matchedTmdb: any = null
      if (lookupTmdbId && lookupType) {
        matchedTmdb = await this.deps.getTmdbMetadata({
          title: lookupTitle || '',
          type: lookupType,
          year: lookupYear,
          tmdbId: lookupTmdbId
        }).catch(() => null)
      } else if (lookupTitle) {
        const searchResults = await this.deps.searchTmdb(lookupTitle).catch(() => [])
        if (Array.isArray(searchResults) && searchResults.length > 0) {
          const normalizeCmp = (s: string) =>
            (s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
          const normLookup = normalizeCmp(lookupTitle)
          const lookupWords = normLookup.split(' ').filter(Boolean)

          let bestCandidate: any = null
          let bestScore = -Infinity

          for (const r of searchResults) {
            const candRaw = String(r.title || r.name || '').trim()
            const normCand = normalizeCmp(candRaw)
            if (!normCand) continue

            const exactTitle = normCand === normLookup
            const similar =
              exactTitle ||
              (lookupWords.length >= 2 && titlesLikelyReferToSameWork(candRaw, lookupTitle))
            if (!similar) continue

            let score = exactTitle ? 75 : 35
            const candDate = String(r.release_date || r.first_air_date || '')
            const candYear = /^\d{4}/.test(candDate) ? Number(candDate.slice(0, 4)) : null
            if (lookupYear && candYear) {
              const diff = Math.abs(candYear - lookupYear)
              if (diff === 0) score += 50
              else if (diff === 1) score += 15
              else if (diff >= 3) score -= 45
            }

            if (lookupType) {
              const rType = r.media_type === 'tv' || r.type === 'series' ? 'series' : 'movie'
              if (rType === lookupType) score += 10
            }

            const pop = Number(r.popularity || 0)
            const votes = Number(r.vote_count || 0)
            score += Math.min(18, Math.log10(1 + Math.max(0, pop)) * 6)
            if (votes >= 20) score += 8

            if (score > bestScore) {
              bestScore = score
              bestCandidate = r
            }
          }

          matchedTmdb = bestScore >= 45 ? bestCandidate : null
        }
      }

      const resolvedTmdbId = Number(matchedTmdb?.tmdb_id || matchedTmdb?.id || lookupTmdbId || 0) || null
      const resolvedTitle = matchedTmdb?.title || matchedTmdb?.name || ''
      if (!resolvedTitle) {
        this.contextCache.set(cacheKey, null)
        if (tab.contextMatch) {
          tab.contextMatch = null
          this.scheduleBroadcast()
        }
        return
      }

      const resolvedType: 'movie' | 'series' | undefined =
        matchedTmdb?.media_type === 'tv' || matchedTmdb?.type === 'series'
          ? 'series'
          : matchedTmdb?.media_type === 'movie' || matchedTmdb?.type === 'movie'
            ? 'movie'
            : (lookupType || undefined)

      const { localVideo, wlEntry } = this.findLocalAndWatchlistMatch(resolvedTmdbId, resolvedTitle)

      const posterRaw = matchedTmdb?.poster_path
      const backdropRaw = matchedTmdb?.backdrop_path
      const normalizeImg = (p?: string | null, size = 'w342') =>
        !p ? null : p.startsWith('http') ? p : `https://image.tmdb.org/t/p/${size}${p}`

      const releaseDate = matchedTmdb?.release_date || matchedTmdb?.first_air_date || ''
      const resolvedYear =
        (releaseDate && /^\d{4}/.test(releaseDate) ? Number(releaseDate.slice(0, 4)) : null) ||
        lookupYear ||
        null

      const match: BrowserContextMatch = {
        query: lookupTitle || resolvedTitle,
        title: resolvedTitle,
        year: resolvedYear,
        mediaType: resolvedType,
        tmdbId: resolvedTmdbId,
        imdbId: candidate.imdbId || matchedTmdb?.imdb_id || null,
        posterPath: normalizeImg(posterRaw, 'w342') || localVideo?.poster_path || null,
        backdropPath: normalizeImg(backdropRaw, 'w780') || localVideo?.backdrop_path || null,
        overview: matchedTmdb?.overview || localVideo?.overview || null,
        voteAverage: typeof matchedTmdb?.vote_average === 'number' ? matchedTmdb.vote_average : (localVideo?.vote_average ?? null),
        inLibrary: Boolean(localVideo),
        localVideo,
        inWatchlist: Boolean(wlEntry || localVideo?.is_watchlist),
        watchlistPriority: wlEntry?.priority || wlEntry?.watchlist_priority || null,
        sourceUrl: url,
        resolvedAt: Date.now()
      }

      if (this.contextCache.size > 150) this.contextCache.clear()
      this.contextCache.set(cacheKey, match)

      if (seq !== undefined && this.contextMatchSeq.get(tabId) !== seq) return
      const latestTab = this.tabs.find(t => t.id === tabId)
      if (latestTab && latestTab.url === url) {
        if (!this.isSameContextMatch(latestTab.contextMatch, match)) {
          latestTab.contextMatch = match
          this.scheduleBroadcast()
        } else {
          latestTab.contextMatch = match
        }
      }
    } catch {
      /* non-fatal */
    }
  }

  private recordHistory(url: string, title: string, favicon?: string | null): void {
    if (!url || !/^https?:/i.test(url)) return
    const cleanTitle = (title || url).trim()
    const existingIdx = this.history.findIndex(h => h.url === url)
    if (existingIdx >= 0) {
      this.history.splice(existingIdx, 1)
    }
    this.history.unshift({
      url,
      title: cleanTitle,
      favicon: favicon || null,
      visitedAt: Date.now()
    })
    if (this.history.length > 200) {
      this.history = this.history.slice(0, 200)
    }
    this.schedulePersist()
  }

  private destroyViewForTab(tabId: string): void {
    if (this.htmlFullscreenTabId === tabId) {
      this.exitHtmlFullscreenIfActive(tabId)
    }
    const pendingMatch = this.contextMatchTimers.get(tabId)
    if (pendingMatch) {
      clearTimeout(pendingMatch)
      this.contextMatchTimers.delete(tabId)
    }
    const view = this.views.get(tabId)
    if (!view) return
    this.views.delete(tabId)
    const wc = view.webContents
    const wcId = wc?.id
    if (wcId !== undefined) {
      this.wcToTabId.delete(wcId)
      this.deps.setPopupDownloadContext(wcId, null)
    }
    const mainWin = this.deps.getMainWindow()
    if (mainWin && !mainWin.isDestroyed()) {
      try { mainWin.removeBrowserView(view) } catch {}
    }
    if (this.attachedTabId === tabId) {
      this.attachedTabId = null
    }
    try {
      if (wc && !wc.isDestroyed()) {
        wc.close()
      }
    } catch {}
  }

  private runHibernationSweep(): void {
    const ids = pickTabsToHibernate(
      this.tabs,
      this.activeTabId,
      Date.now(),
      MAX_LIVE_BROWSER_VIEWS,
      TAB_HIBERNATE_IDLE_MS
    )
    if (ids.length === 0) return
    for (const id of ids) {
      const tab = this.tabs.find(t => t.id === id)
      if (!tab) continue
      this.destroyViewForTab(id)
      tab.hibernated = true
      tab.loading = false
    }
    this.scheduleBroadcast()
  }

  public createTab(opts?: {
    url?: string
    title?: string
    autoSearch?: string
    mediaContext?: PopupMediaContext
    activate?: boolean
    insertAfterTabId?: string
  }): BrowserSubTabState {
    const rawUrl = opts?.url ? normalizeOmniboxInput(opts.url) : NEW_TAB_URL
    const targetUrl = rawUrl || NEW_TAB_URL
    const activate = opts?.activate !== false

    // If max tabs reached, reuse oldest non-pinned, non-active tab or hibernate/close
    if (this.tabs.length >= MAX_BROWSER_TABS) {
      const victim =
        this.tabs.find(t => t.id !== this.activeTabId && !t.isPinned) ||
        this.tabs.find(t => t.id !== this.activeTabId)
      if (victim) {
        this.closeTab(victim.id)
      }
    }

    const tab = this.createEmptyTabState(targetUrl, opts?.title, normalizeIncomingMediaContext(opts?.mediaContext))
    if (opts?.insertAfterTabId) {
      const afterIdx = this.tabs.findIndex(t => t.id === opts.insertAfterTabId)
      if (afterIdx >= 0) {
        this.tabs.splice(afterIdx + 1, 0, tab)
      } else {
        this.tabs.push(tab)
      }
    } else {
      this.tabs.push(tab)
    }
    if (activate) {
      this.activeTabId = tab.id
    }

    if (targetUrl !== NEW_TAB_URL) {
      this.ensureViewForTab(tab, opts?.autoSearch)
    }

    this.syncAttachedView()
    this.broadcastNow()
    return tab
  }

  public switchTab(tabId: string): void {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return
    if (this.htmlFullscreenTabId && this.htmlFullscreenTabId !== tabId) {
      this.exitHtmlFullscreenIfActive(this.htmlFullscreenTabId)
    }
    this.activeTabId = tab.id
    tab.lastActiveAt = Date.now()
    if (tab.hibernated && tab.url !== NEW_TAB_URL) {
      this.wakeTab(tab.id)
    }
    this.syncAttachedView()
    this.broadcastNow()
  }

  public wakeTab(tabId: string): void {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab || !tab.hibernated) return
    tab.hibernated = false
    tab.lastActiveAt = Date.now()
    if (tab.url !== NEW_TAB_URL) {
      tab.loading = true
      this.ensureViewForTab(tab)
    }
  }

  public hibernateTab(tabId: string): void {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab || tab.url === NEW_TAB_URL) return
    if (tab.id === this.activeTabId) {
      const fallback = this.tabs.find(t => t.id !== tabId)
      if (fallback) {
        this.activeTabId = fallback.id
      }
    }
    this.destroyViewForTab(tabId)
    tab.hibernated = true
    tab.loading = false
    this.syncAttachedView()
    this.broadcastNow()
  }

  public closeTab(tabId: string): void {
    const idx = this.tabs.findIndex(t => t.id === tabId)
    if (idx < 0) return
    const [removed] = this.tabs.splice(idx, 1)

    if (removed.url !== NEW_TAB_URL) {
      this.closedTabs.unshift({
        url: removed.url,
        title: removed.title,
        favicon: removed.favicon,
        mediaContext: removed.mediaContext
      })
      if (this.closedTabs.length > 15) this.closedTabs.length = 15
    }

    this.destroyViewForTab(tabId)
    this.tabsWithHomeBack.delete(tabId)
    this.tabsForwardFromHome.delete(tabId)

    if (this.tabs.length === 0) {
      const fresh = this.createEmptyTabState(NEW_TAB_URL, 'New Tab')
      this.tabs.push(fresh)
      this.activeTabId = fresh.id
    } else if (this.activeTabId === tabId) {
      const next = this.tabs[Math.min(idx, this.tabs.length - 1)]
      this.activeTabId = next.id
      next.lastActiveAt = Date.now()
      if (next.hibernated && next.url !== NEW_TAB_URL) {
        this.wakeTab(next.id)
      }
    }

    this.syncAttachedView()
    if (removed.isPinned) this.schedulePersist()
    this.broadcastNow()
  }

  public reopenClosedTab(): BrowserSubTabState | null {
    const last = this.closedTabs.shift()
    if (!last) return null
    return this.createTab({
      url: last.url,
      title: last.title,
      mediaContext: last.mediaContext,
      activate: true
    })
  }

  public navigateTab(tabId: string, rawInput: string, opts?: { autoSearch?: string; mediaContext?: PopupMediaContext }): boolean {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return false

    const resolved = normalizeOmniboxInput(rawInput)
    if (!resolved) return false

    const pendingMatch = this.contextMatchTimers.get(tabId)
    if (pendingMatch) {
      clearTimeout(pendingMatch)
      this.contextMatchTimers.delete(tabId)
    }
    const prevHost = getHostname(tab.url)
    const nextHost = getHostname(resolved)
    tab.lastActiveAt = Date.now()
    tab.error = null
    tab.detectedMedia = []
    tab.contextMatch = null
    if (resolved === NEW_TAB_URL || (prevHost && nextHost && prevHost !== nextHost)) {
      tab.blockedCount = 0
      tab.blockedBreakdown = this.createEmptyBreakdown()
    }
    if (opts?.mediaContext) {
      tab.mediaContext = normalizeIncomingMediaContext(opts.mediaContext)
    }

    if (resolved === NEW_TAB_URL) {
      this.destroyViewForTab(tab.id)
      this.tabsWithHomeBack.delete(tab.id)
      tab.url = NEW_TAB_URL
      tab.title = 'New Tab'
      tab.favicon = null
      tab.loading = false
      tab.canGoBack = false
      tab.canGoForward = this.tabsForwardFromHome.has(tab.id)
      tab.hibernated = false
      tab.shieldPaused = false
      this.syncAttachedView()
      this.broadcastNow()
      return true
    }

    if (tab.url === NEW_TAB_URL) {
      this.tabsWithHomeBack.add(tab.id)
      this.tabsForwardFromHome.delete(tab.id)
    }

    tab.url = resolved
    tab.hibernated = false
    tab.loading = true
    tab.canGoBack = this.tabsWithHomeBack.has(tab.id)
    tab.canGoForward = false
    tab.shieldPaused = isShieldPausedForHost(resolved)

    const existingView = this.views.get(tab.id)
    const isReusingView = Boolean(existingView && !existingView.webContents.isDestroyed())
    const view = this.ensureViewForTab(tab, opts?.autoSearch)
    if (tab.mediaContext) {
      this.deps.setPopupDownloadContext(view.webContents.id, tab.mediaContext)
    }
    if (isReusingView && !view.webContents.isDestroyed()) {
      const current = view.webContents.getURL()
      if (current !== resolved) {
        void view.webContents.loadURL(resolved).catch(() => {})
      } else {
        view.webContents.reload()
      }
    }
    this.syncAttachedView()
    this.broadcastNow()
    return true
  }

  public goBack(tabId: string): void {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return
    const view = this.views.get(tabId)
    if (view && !view.webContents.isDestroyed() && view.webContents.canGoBack()) {
      view.webContents.goBack()
      return
    }
    if (tab.url !== NEW_TAB_URL && this.tabsWithHomeBack.has(tabId)) {
      this.tabsForwardFromHome.set(tabId, tab.url)
      this.tabsWithHomeBack.delete(tabId)
      this.destroyViewForTab(tabId)
      tab.url = NEW_TAB_URL
      tab.title = 'New Tab'
      tab.favicon = null
      tab.loading = false
      tab.error = null
      tab.detectedMedia = []
      tab.contextMatch = null
      tab.blockedCount = 0
      tab.blockedBreakdown = this.createEmptyBreakdown()
      tab.canGoBack = false
      tab.canGoForward = true
      tab.hibernated = false
      tab.shieldPaused = false
      this.syncAttachedView()
      this.broadcastNow()
    }
  }

  public goForward(tabId: string): void {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return
    if (tab.url === NEW_TAB_URL) {
      const forwardUrl = this.tabsForwardFromHome.get(tabId)
      if (forwardUrl) {
        this.tabsForwardFromHome.delete(tabId)
        this.tabsWithHomeBack.add(tabId)
        this.navigateTab(tabId, forwardUrl)
      }
      return
    }
    const view = this.views.get(tabId)
    if (view && !view.webContents.isDestroyed() && view.webContents.canGoForward()) {
      view.webContents.goForward()
    }
  }

  public reloadTab(tabId: string): void {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab || tab.url === NEW_TAB_URL) return
    tab.error = null
    if (tab.hibernated) {
      this.wakeTab(tabId)
      this.syncAttachedView()
      this.broadcastNow()
      return
    }
    const view = this.views.get(tabId)
    if (view && !view.webContents.isDestroyed()) {
      if (!view.webContents.getURL()) {
        void view.webContents.loadURL(tab.url).catch(() => {})
      } else {
        view.webContents.reload()
      }
    } else {
      this.ensureViewForTab(tab)
    }
    this.syncAttachedView()
    this.broadcastNow()
  }

  public stopTab(tabId: string): void {
    const view = this.views.get(tabId)
    if (view && !view.webContents.isDestroyed()) {
      view.webContents.stop()
    }
  }

  public togglePinTab(tabId: string): void {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return
    tab.isPinned = !tab.isPinned
    this.tabs.sort((a, b) => Number(b.isPinned) - Number(a.isPinned))
    this.schedulePersist()
    this.broadcastNow()
  }

  public toggleMuteTab(tabId: string): void {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return
    tab.isMuted = !tab.isMuted
    const view = this.views.get(tabId)
    if (view && !view.webContents.isDestroyed()) {
      try { view.webContents.setAudioMuted(Boolean(tab.isMuted)) } catch {}
    }
    this.broadcastNow()
  }

  public duplicateTab(tabId: string): BrowserSubTabState | null {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return null
    return this.createTab({
      url: tab.url,
      title: tab.title,
      mediaContext: tab.mediaContext,
      activate: true,
      insertAfterTabId: tabId
    })
  }

  public closeOtherTabs(tabId: string): void {
    const target = this.tabs.find(t => t.id === tabId)
    if (!target) return
    const toClose = this.tabs.filter(t => t.id !== tabId && !t.isPinned).map(t => t.id)
    for (const id of toClose) {
      this.closeTab(id)
    }
    this.switchTab(tabId)
  }

  public closeTabsToRight(tabId: string): void {
    const idx = this.tabs.findIndex(t => t.id === tabId)
    if (idx < 0) return
    const toClose = this.tabs.slice(idx + 1).filter(t => !t.isPinned).map(t => t.id)
    for (const id of toClose) {
      this.closeTab(id)
    }
  }

  private findLocalAndWatchlistMatch(
    resolvedTmdbId: number | null,
    resolvedTitle: string
  ): { localVideo: any | null; wlEntry: any | null } {
    const videos = this.deps.getLocalVideos() || []
    const watchlist = this.deps.getWatchlist() || []
    const lowerTitle = (resolvedTitle || '').trim().toLowerCase()
    const localVideo =
      videos.find((v: any) => resolvedTmdbId && Number(v.tmdb_id) === resolvedTmdbId) ||
      videos.find((v: any) => ((v.series_name || v.title || '').trim().toLowerCase() === lowerTitle)) ||
      null
    const wlEntry =
      watchlist.find((w: any) => resolvedTmdbId && Number(w.tmdb_id) === resolvedTmdbId) ||
      watchlist.find((w: any) => ((w.title || '').trim().toLowerCase() === lowerTitle)) ||
      null
    return { localVideo, wlEntry }
  }

  public setTabContextMatch(tabId: string, match: BrowserContextMatch | null): void {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return
    if (match) {
      const { localVideo, wlEntry } = this.findLocalAndWatchlistMatch(match.tmdbId || null, match.title)
      const enriched: BrowserContextMatch = {
        ...match,
        inLibrary: Boolean(localVideo),
        localVideo,
        posterPath: match.posterPath || localVideo?.poster_path || null,
        backdropPath: match.backdropPath || localVideo?.backdrop_path || null,
        inWatchlist: Boolean(wlEntry || localVideo?.is_watchlist),
        watchlistPriority: wlEntry?.priority || wlEntry?.watchlist_priority || match.watchlistPriority || null
      }
      tab.contextMatch = enriched
      tab.mediaContext = {
        ...tab.mediaContext,
        initialTitle: enriched.title,
        lastContentTitle: enriched.title,
        tmdbId: enriched.tmdbId || undefined,
        mediaType: enriched.mediaType,
        year: enriched.year || undefined,
        updatedAt: Date.now()
      }
    } else {
      tab.contextMatch = null
    }
    this.broadcastNow()
  }

  public showTabContextMenu(tabId: string): void {
    const mainWin = this.deps.getMainWindow()
    if (!mainWin || mainWin.isDestroyed()) return
    const idx = this.tabs.findIndex(t => t.id === tabId)
    if (idx < 0) return
    const tab = this.tabs[idx]
    const isNewTab = tab.url === NEW_TAB_URL
    const hasOtherClosable = this.tabs.some(t => t.id !== tabId && !t.isPinned)
    const hasRightClosable = this.tabs.slice(idx + 1).some(t => !t.isPinned)

    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: 'New Tab to the Right',
        click: () => this.createTab({ url: NEW_TAB_URL, activate: true, insertAfterTabId: tabId })
      },
      { type: 'separator' },
      {
        label: 'Reload',
        enabled: !isNewTab,
        click: () => this.reloadTab(tabId)
      },
      {
        label: 'Duplicate Tab',
        click: () => this.duplicateTab(tabId)
      },
      {
        label: tab.isPinned ? 'Unpin Tab' : 'Pin Tab',
        click: () => this.togglePinTab(tabId)
      },
      {
        label: tab.isMuted ? 'Unmute Tab' : 'Mute Tab',
        enabled: !isNewTab,
        click: () => this.toggleMuteTab(tabId)
      },
      {
        label: 'Sleep Tab (Free RAM)',
        enabled: !isNewTab && !tab.hibernated && this.tabs.length > 1,
        click: () => this.hibernateTab(tabId)
      },
      { type: 'separator' },
      {
        label: 'Pop Out Window',
        enabled: !isNewTab,
        click: () => void this.popOutTab(tabId)
      },
      {
        label: 'Open in Chrome / Edge',
        enabled: !isNewTab,
        click: () => void this.openExternalTab(tabId)
      },
      { type: 'separator' },
      {
        label: 'Close Tab',
        click: () => this.closeTab(tabId)
      },
      {
        label: 'Close Other Tabs',
        enabled: hasOtherClosable,
        click: () => this.closeOtherTabs(tabId)
      },
      {
        label: 'Close Tabs to the Right',
        enabled: hasRightClosable,
        click: () => this.closeTabsToRight(tabId)
      },
      {
        label: 'Reopen Closed Tab',
        enabled: this.closedTabs.length > 0,
        click: () => this.reopenClosedTab()
      }
    ]

    const menu = Menu.buildFromTemplate(template)
    menu.popup({ window: mainWin })
  }

  public toggleShieldPause(tabId: string): void {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab || tab.url === NEW_TAB_URL) return
    const host = getHostname(tab.url)
    if (!host) return
    const next = !isShieldPausedForHost(host)
    setShieldPausedForHost(host, next)
    for (const t of this.tabs) {
      if (getHostname(t.url) === host) {
        t.shieldPaused = next
      }
    }
    this.reloadTab(tabId)
    this.broadcastNow()
  }

  public setZoomFactor(tabId: string, zoomFactor: number): void {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab) return
    const clamped = Math.max(0.5, Math.min(2.0, Math.round(zoomFactor * 20) / 20))
    tab.zoomFactor = clamped
    const view = this.views.get(tabId)
    if (view && !view.webContents.isDestroyed()) {
      try { view.webContents.setZoomFactor(clamped) } catch {}
    }
    this.broadcastNow()
  }

  public findInPage(tabId: string, text: string, forward = true, findNext = false): void {
    const view = this.views.get(tabId)
    if (!view || view.webContents.isDestroyed()) return
    const trimmed = (text || '').trim()
    if (!trimmed) {
      view.webContents.stopFindInPage('clearSelection')
      return
    }
    view.webContents.findInPage(trimmed, { forward, findNext })
  }

  public stopFindInPage(tabId: string): void {
    const view = this.views.get(tabId)
    if (view && !view.webContents.isDestroyed()) {
      view.webContents.stopFindInPage('clearSelection')
    }
  }

  public async popOutTab(tabId: string): Promise<boolean> {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab || tab.url === NEW_TAB_URL) return false
    return this.deps.openWebPopupFallback(tab.url, tab.title, undefined, tab.mediaContext)
  }

  public async openExternalTab(tabId: string): Promise<boolean> {
    const tab = this.tabs.find(t => t.id === tabId)
    if (!tab || !/^https?:/i.test(tab.url)) return false
    try {
      await shell.openExternal(tab.url)
      return true
    } catch {
      return false
    }
  }

  public addShortcut(title: string, rawUrl: string): boolean {
    const url = normalizeOmniboxInput(rawUrl)
    if (!url || url === NEW_TAB_URL) return false
    const host = getHostname(url)
    const knownFavicon =
      this.tabs.find(t => getHostname(t.url) === host && t.favicon)?.favicon ||
      this.history.find(h => getHostname(h.url) === host && h.favicon)?.favicon ||
      null
    const cleanTitle = (title || host || 'Site').trim().slice(0, 40)
    this.shortcuts.push({
      id: crypto.randomUUID(),
      title: cleanTitle,
      url,
      favicon: knownFavicon,
      accent: '#38bdf8',
      isBuiltin: false
    })
    this.schedulePersist()
    this.broadcastNow()
    return true
  }

  public removeShortcut(shortcutId: string): void {
    this.shortcuts = this.shortcuts.filter(s => s.id !== shortcutId || s.isBuiltin)
    this.schedulePersist()
    this.broadcastNow()
  }

  public clearHistory(): void {
    this.history = []
    this.schedulePersist()
    this.broadcastNow()
  }

  public async clearBrowsingData(): Promise<boolean> {
    try {
      const ses = getPopupSession()
      await ses.clearStorageData()
      await ses.clearCache()
      this.history = []
      this.schedulePersist()
      this.broadcastNow()
      return true
    } catch (err) {
      console.warn('[BrowserManager] Failed to clear browsing data:', err)
      return false
    }
  }

  public teardownAll(): void {
    this.exitHtmlFullscreenIfActive()
    for (const timer of this.contextMatchTimers.values()) {
      clearTimeout(timer)
    }
    this.contextMatchTimers.clear()
    if (this.stateBroadcastTimer) {
      clearTimeout(this.stateBroadcastTimer)
      this.stateBroadcastTimer = null
    }
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    this.persistNow()
    for (const id of Array.from(this.views.keys())) {
      this.destroyViewForTab(id)
    }
    const mainWin = this.deps.getMainWindow()
    if (mainWin && !mainWin.isDestroyed()) {
      this.detachAllManagedViews(mainWin)
    }
    for (const t of this.tabs) {
      if (t.url !== NEW_TAB_URL) {
        t.hibernated = true
        t.loading = false
      }
    }
    this.broadcastNow()
  }

  public openUrlFromApp(params: {
    url: string
    title?: string
    autoSearch?: string
    mediaContext?: PopupMediaContext
  }): BrowserSubTabState {
    return this.createTab({
      url: params.url,
      title: params.title,
      autoSearch: params.autoSearch,
      mediaContext: params.mediaContext,
      activate: true
    })
  }

  public setHomeLayout(_layout: BrowserHomeLayout): BrowserHomeLayout {
    this.homeLayout = 'linear'
    this.schedulePersist()
    this.broadcastNow()
    return this.homeLayout
  }

  public updateAdblockConfig(partial: Partial<BrowserAdblockConfig>, reloadActive = true): BrowserAdblockConfig {
    this.adblockConfig = applyPopupAdblockConfig(partial)
    this.schedulePersist()
    if (reloadActive) {
      const active = this.tabs.find(t => t.id === this.activeTabId)
      if (active && active.url !== NEW_TAB_URL && !active.hibernated) {
        this.reloadTab(active.id)
      }
    }
    this.broadcastNow()
    return { ...this.adblockConfig }
  }

  private registerIpcHandlers(): void {
    ipcMain.on('browser-get-effective-shield-config', (event, pageUrl: string) => {
      event.returnValue = {
        ...this.adblockConfig,
        shieldPaused: isShieldPausedForHost(pageUrl || '')
      }
    })

    ipcMain.on('browser-shield-hit', (event, moduleKey: AdblockModuleKey) => {
      if (
        moduleKey === 'easylistCore' ||
        moduleKey === 'youtubeAdblock' ||
        moduleKey === 'popupGuard' ||
        moduleKey === 'strictCosmetic'
      ) {
        this.recordBlockedHit(event.sender.id, moduleKey)
      }
    })

    ipcMain.on('browser-mouse-nav', (event, dir: 'back' | 'forward') => {
      const tabId = this.wcToTabId.get(event.sender.id)
      if (!tabId) return
      const mainWin = this.deps.getMainWindow()
      if (dir === 'back') {
        const view = this.views.get(tabId)
        if ((view && !view.webContents.isDestroyed() && view.webContents.canGoBack()) || this.tabsWithHomeBack.has(tabId)) {
          this.goBack(tabId)
        } else {
          mainWin?.webContents.send('browser-shortcut', { action: 'smart-back' })
        }
      } else if (dir === 'forward') {
        this.goForward(tabId)
      }
    })

    ipcMain.handle('browser-set-adblock-config', (_e, params: { config: Partial<BrowserAdblockConfig>; reloadActive?: boolean }) => {
      return this.updateAdblockConfig(params?.config || {}, params?.reloadActive !== false)
    })

    ipcMain.handle('browser-set-home-layout', (_e, layout: BrowserHomeLayout) => {
      return this.setHomeLayout(layout)
    })

    ipcMain.handle('browser-get-state', () => this.getWorkspaceState())

    ipcMain.handle('browser-set-host-state', (_e, params: { tabActive: boolean; visible: boolean; bounds?: BrowserViewportBounds }) => {
      this.setHostState(params || { tabActive: false, visible: false })
      return true
    })

    ipcMain.handle('browser-create-tab', (_e, opts?: { url?: string; title?: string; autoSearch?: string; mediaContext?: PopupMediaContext; activate?: boolean }) => {
      return this.createTab(opts)
    })

    ipcMain.handle('browser-switch-tab', (_e, tabId: string) => {
      this.switchTab(tabId)
      return true
    })

    ipcMain.handle('browser-close-tab', (_e, tabId: string) => {
      this.closeTab(tabId)
      return true
    })

    ipcMain.handle('browser-reopen-closed-tab', () => {
      return this.reopenClosedTab()
    })

    ipcMain.handle('browser-navigate', (_e, params: { tabId: string; input: string; autoSearch?: string; mediaContext?: PopupMediaContext }) => {
      return this.navigateTab(params.tabId, params.input, {
        autoSearch: params.autoSearch,
        mediaContext: params.mediaContext
      })
    })

    ipcMain.handle('browser-go-back', (_e, tabId: string) => {
      this.goBack(tabId)
      return true
    })

    ipcMain.handle('browser-go-forward', (_e, tabId: string) => {
      this.goForward(tabId)
      return true
    })

    ipcMain.handle('browser-reload', (_e, tabId: string) => {
      this.reloadTab(tabId)
      return true
    })

    ipcMain.handle('browser-stop', (_e, tabId: string) => {
      this.stopTab(tabId)
      return true
    })

    ipcMain.handle('browser-toggle-pin', (_e, tabId: string) => {
      this.togglePinTab(tabId)
      return true
    })

    ipcMain.handle('browser-toggle-mute', (_e, tabId: string) => {
      this.toggleMuteTab(tabId)
      return true
    })

    ipcMain.handle('browser-duplicate-tab', (_e, tabId: string) => {
      return this.duplicateTab(tabId)
    })

    ipcMain.handle('browser-close-other-tabs', (_e, tabId: string) => {
      this.closeOtherTabs(tabId)
      return true
    })

    ipcMain.handle('browser-close-tabs-to-right', (_e, tabId: string) => {
      this.closeTabsToRight(tabId)
      return true
    })

    ipcMain.handle('browser-show-tab-context-menu', (_e, tabId: string) => {
      this.showTabContextMenu(tabId)
      return true
    })

    ipcMain.handle('browser-set-context-match', (_e, params: { tabId: string; match: BrowserContextMatch | null }) => {
      this.setTabContextMatch(params.tabId, params.match)
      return true
    })

    ipcMain.handle('browser-toggle-shield', (_e, tabId: string) => {
      this.toggleShieldPause(tabId)
      return true
    })

    ipcMain.handle('browser-set-zoom', (_e, params: { tabId: string; zoomFactor: number }) => {
      this.setZoomFactor(params.tabId, params.zoomFactor)
      return true
    })

    ipcMain.handle('browser-hibernate-tab', (_e, tabId: string) => {
      this.hibernateTab(tabId)
      return true
    })

    ipcMain.handle('browser-find-in-page', (_e, params: { tabId: string; text: string; forward?: boolean; findNext?: boolean }) => {
      this.findInPage(params.tabId, params.text, params.forward ?? true, params.findNext ?? false)
      return true
    })

    ipcMain.handle('browser-stop-find', (_e, tabId: string) => {
      this.stopFindInPage(tabId)
      return true
    })

    ipcMain.handle('browser-rescan-media', async (_e, tabId: string) => {
      await this.scanTabDomMedia(tabId)
      this.broadcastNow()
      return this.tabs.find(t => t.id === tabId)?.detectedMedia || []
    })

    ipcMain.handle('browser-download-detected', async (_e, params: { tabId: string; url: string; label?: string }) => {
      const tab = this.tabs.find(t => t.id === params.tabId)
      const view = this.views.get(params.tabId)
      const wc = view && !view.webContents.isDestroyed() ? view.webContents : null
      if (params.url.startsWith('magnet:')) {
        this.deps.handlePopupMagnetDownload(params.url, wc)
        return true
      }
      const cleanName = (params.label || path.basename(params.url.split('?')[0]) || 'video.mp4').replace(/[\\/:*?"<>|]/g, '_')
      const res = await this.deps.startHttpDownload({
        url: params.url,
        fileName: cleanName,
        triggeringWc: wc,
        pageTitle: tab?.title,
        referrer: tab?.url,
        popupContext: tab?.mediaContext
      })
      if (res) {
        const mainWin = this.deps.getMainWindow()
        if (mainWin && !mainWin.isDestroyed()) {
          try {
            mainWin.webContents.send('browser-download-started', {
              fileName: cleanName,
              tabId: params.tabId
            })
          } catch {}
        }
      }
      return Boolean(res)
    })

    ipcMain.handle('browser-popout-tab', async (_e, tabId: string) => {
      return this.popOutTab(tabId)
    })

    ipcMain.handle('browser-open-external-tab', async (_e, tabId: string) => {
      return this.openExternalTab(tabId)
    })

    ipcMain.handle('browser-add-shortcut', (_e, params: { title: string; url: string }) => {
      return this.addShortcut(params.title, params.url)
    })

    ipcMain.handle('browser-remove-shortcut', (_e, shortcutId: string) => {
      this.removeShortcut(shortcutId)
      return true
    })

    ipcMain.handle('browser-clear-history', () => {
      this.clearHistory()
      return true
    })

    ipcMain.handle('browser-clear-data', () => {
      return this.clearBrowsingData()
    })

    ipcMain.handle('browser-open-url', (_e, params: { url: string; title?: string; autoSearch?: string; mediaContext?: PopupMediaContext }) => {
      return this.openUrlFromApp(params)
    })
  }
}
