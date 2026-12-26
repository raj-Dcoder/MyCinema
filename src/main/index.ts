import { app, shell, BrowserWindow, ipcMain, dialog, protocol, net, session, screen, Notification } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import * as db from './db'
import * as collections from './collections'
import * as focusTube from './focusTube'
import * as focusTubeFeed from './focusTubeFeed'
import * as focusTubeYouTubeImport from './focusTubeYouTubeImport'
import * as sponsorBlock from './sponsorBlock'
import * as downloadSites from './downloadSites'
import { POPUP_PARTITION, POPUP_COSMETIC_CSS, getPopupSession, isBlockedAdUrl, registerPopupAdblock } from './popupAdblock'
import { scanFolder, getEmbeddedSubtitles, getEmbeddedAudio, extractOfflineThumbnail, isRootOrSystemDirectory } from './scanner'
import * as tmdb from './tmdb'
import { fetchEndScreenFacts } from './wikiFacts'
import * as httpDownloader from './httpDownloader'
import fs from 'fs'
import crypto from 'crypto'
import ffmpeg from 'fluent-ffmpeg'
import ffmpegStatic from 'ffmpeg-static'
import { PassThrough } from 'stream'
import { autoUpdater } from 'electron-updater'
import path from 'path'
import { pathToFileURL } from 'url'
import https from 'https'
import dns from 'dns'
import { AsyncLocalStorage } from 'async_hooks'
import { exec, execFileSync } from 'child_process'
import { MpvPlayerManager } from './mpvPlayer'
import {
  detectDigitalPlatformFromTorrentText,
  isFutureDate,
  parseMovieOttStatus
} from './ottRelease'
import {
  detectArchiveType,
  isGenericMediaTitle,
  parseTorrentTitle
} from '../shared/downloadTitleParser'
import {
  PopupMediaContext,
  ensureUniqueHttpFileName,
  inspectDownloadPathArchiveState,
  resolveHttpDownloadInfo,
  shouldRecordPopupContentPage,
  stripPopupWindowSiteSuffix,
  titlesLikelyReferToSameWork
} from './downloadMetadata'
import {
  cleanupStaleExtractionStagingDirs,
  extractDownloadArchive
} from './archiveExtractor'
import { BugReportPayload, buildBugReportMailtoUrl, submitBugReport } from './bugReport'
import { BrowserManager } from './browserManager'

const popupDownloadContextMap = new Map<number, PopupMediaContext>()
let browserManager: BrowserManager | null = null

function isExpectedCloseAbort(error: unknown): boolean {
  const message = error instanceof Error
    ? `${error.name}: ${error.message}`
    : String(error)

  return message.includes('OperationError') &&
    message.includes('User-Initiated Abort') &&
    message.includes('Close called')
}

process.on('uncaughtException', (error) => {
  if (isExpectedCloseAbort(error)) {
    console.warn('[Shutdown] Ignored expected close-abort from pending async work:', error.message)
    return
  }

  console.error('[Main] Uncaught exception:', error)

  // Node.js internal assertion (e.g. ERR_INTERNAL_ASSERTION in the net module's
  // family autoselection) is a Node bug, not app code — don't kill the whole app.
  const errorCode = (error as any)?.code
  if (errorCode === 'ERR_INTERNAL_ASSERTION') {
    console.warn('[Main] Ignoring Node internal assertion; continuing.')
    return
  }

  throw error
})

process.on('unhandledRejection', (reason) => {
  if (isExpectedCloseAbort(reason)) {
    console.warn('[Shutdown] Ignored expected close-abort rejection from pending async work:', reason)
    return
  }

  console.error('[Main] Unhandled rejection:', reason)
})

// Custom DNS resolver using Google/Cloudflare to bypass ISP blocks
const customDns = new dns.Resolver()
customDns.setServers(['8.8.8.8', '1.1.1.1'])

const devProfileRoot = process.env.MYCINEMA_USER_DATA_DIR
if (is.dev && devProfileRoot) {
  fs.mkdirSync(devProfileRoot, { recursive: true })
  app.setPath('userData', devProfileRoot)
  console.log(`[Dev] Using MyCinema profile: ${devProfileRoot}`)
}

function resolveHostname(hostname: string, timeoutMs: number = 1500, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }

    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', handleAbort)
    }
    const finish = (value: string) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const handleAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => finish(hostname), timeoutMs)
    signal?.addEventListener('abort', handleAbort, { once: true })

    customDns.resolve4(hostname, (err, addresses) => {
      if (err || !addresses?.length) {
        // Fallback: try system DNS, then let https use the hostname normally.
        dns.lookup(hostname, { family: 4 }, (err2, address) => {
          if (err2 || !address) finish(hostname)
          else finish(address)
        })
      } else {
        finish(addresses[0])
      }
    })
  })
}

const torrentSourceAbortContext = new AsyncLocalStorage<AbortSignal>()

function getActiveTorrentSourceSignal(): AbortSignal | undefined {
  return torrentSourceAbortContext.getStore()
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.message === 'Aborted')
}

function parseHttpResponse(data: string): any {
  try { return JSON.parse(data) } catch { return data }
}

function nodeHttpsRequestOnce(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; resolvedHost?: string; redirectsCount?: number; signal?: AbortSignal } = {}
): Promise<string> {
  const { method = 'GET', headers = {}, body, timeoutMs = 30000, resolvedHost, redirectsCount = 0, signal = getActiveTorrentSourceSignal() } = opts
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }

    let req: any = null
    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', handleAbort)
    }
    const finishResolve = (value: string | Promise<string>) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const finishReject = (err: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }
    const handleAbort = () => {
      if (req) req.destroy()
      finishReject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      if (req) req.destroy()
      finishReject(new Error(`Timeout ${method} ${url} after ${timeoutMs}ms`))
    }, timeoutMs)
    signal?.addEventListener('abort', handleAbort, { once: true })

    try {
      const parsed = new URL(url)
      const requestOpts: any = {
        hostname: resolvedHost || parsed.hostname,
        port: 443,
        path: parsed.pathname + parsed.search,
        method,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) MyCinema/1.20',
          'Accept': 'application/json,text/html;q=0.9,*/*;q=0.8',
          'Host': parsed.hostname,
          ...headers,
        },
        servername: parsed.hostname,
      }

      if (body) {
        requestOpts.headers['Content-Length'] = Buffer.byteLength(body)
      }

      req = https.request(requestOpts, (res) => {
        res.setEncoding('utf8')
        let data = ''
        res.on('data', (chunk: string) => { data += chunk })
        res.on('end', () => {
          if (res.statusCode && [301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirectsCount < 3) {
            let redirectUrl = res.headers.location
            if (redirectUrl.startsWith('/')) {
              const parsed = new URL(url)
              redirectUrl = `${parsed.protocol}//${parsed.host}${redirectUrl}`
            }
            const newOpts = { ...opts, redirectsCount: redirectsCount + 1 }
            delete newOpts.resolvedHost
            finishResolve(nodeHttpsRequestOnce(redirectUrl, newOpts))
            return
          }
          if (res.statusCode && res.statusCode >= 400) {
            finishReject(new Error(`HTTP ${res.statusCode} fetching ${url}`))
            return
          }
          finishResolve(data)
        })
      }).on('error', (err) => {
        finishReject(err)
      })
      req.setTimeout(timeoutMs, () => req.destroy(new Error(`Timeout ${method} ${url} after ${timeoutMs}ms`)))

      if (body) req.write(body)
      req.end()
    } catch (err) {
      finishReject(err)
    }
  })
}

// Make HTTPS GET requests using the OS resolver first; custom DNS is only a fallback.
function nodeHttpGet(url: string, timeoutMs: number = 30000): Promise<any> {
  return nodeHttpRequest(url, { timeoutMs }).then((data) => {
    if (typeof data !== 'string') return data
    try { return JSON.parse(data) } catch { return null }
  })
}

// Cache resolved hostnames to eliminate repetitive 15s-20s OS DNS timeouts
const hostDnsCache = new Map<string, string>()

// Generic HTTPS request helper — supports GET/POST + custom headers (needed for OpenSubtitles API)
async function nodeHttpRequest(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<any> {
  const signal = opts.signal || getActiveTorrentSourceSignal()
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

  const parsed = new URL(url)
  const isTmdb = parsed.hostname.includes('themoviedb.org') || parsed.hostname.includes('tmdb.org')
  const tmdbIp = isTmdb ? tmdb.getCachedTmdbIp() : null
  const cachedHost = tmdbIp || hostDnsCache.get(parsed.hostname)

  if (cachedHost) {
    try {
      return parseHttpResponse(await nodeHttpsRequestOnce(url, { ...opts, resolvedHost: cachedHost, signal }))
    } catch (cachedErr) {
      if (signal?.aborted || isAbortError(cachedErr)) throw cachedErr
      hostDnsCache.delete(parsed.hostname)
      if (isTmdb) tmdb.clearCachedTmdbIp()
    }
  }

  try {
    return parseHttpResponse(await nodeHttpsRequestOnce(url, { ...opts, signal }))
  } catch (directErr) {
    if (signal?.aborted || isAbortError(directErr)) throw directErr
    const resolvedHost = await resolveHostname(parsed.hostname, 1500, signal)
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (resolvedHost === parsed.hostname) throw directErr
    hostDnsCache.set(parsed.hostname, resolvedHost)
    if (process.env.MYCINEMA_DEBUG_DNS === '1') {
      console.log(`[DNS fallback] ${parsed.hostname} -> ${resolvedHost}`)
    }
    return parseHttpResponse(await nodeHttpsRequestOnce(url, { ...opts, resolvedHost, signal }))
  }
}

// ─── File-system Watcher Registry ────────────────────────────────────────────
const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.avi', '.mov', '.webm', '.flv', '.wmv', '.mpg', '.mpeg', '.mpe', '.mpv', '.m2v', '.m4v', '.ts', '.m2ts', '.mts', '.vob', '.rm', '.rmvb', '.asf', '.ogv', '.3gp', '.3g2', '.amv', '.nsv', '.roq', '.svi', '.divx', '.xvid', '.dat', '.f4v', '.f4p'])
const folderWatchers = new Map<string, fs.FSWatcher>()

/**
 * Debounce helper — collapses rapid fire events (e.g. file still being copied)
 * into a single scan kick-off after `delay` ms of silence.
 */
function debounce<T extends (...args: any[]) => void>(fn: T, delay: number): T {
  let timer: ReturnType<typeof setTimeout>
  return ((...args: any[]) => {
    clearTimeout(timer)
    timer = setTimeout(() => fn(...args), delay)
  }) as T
}

function attachFolderWatcher(folderPath: string): void {
  if (folderWatchers.has(folderPath)) return // already watching
  if (!fs.existsSync(folderPath)) return

  const triggerRescan = debounce(async () => {
    console.log(`[Watcher] Change detected in "${folderPath}" — rescanning…`)
    try {
      await scanFolder(folderPath)
    } catch (err) {
      console.error('[Watcher] Rescan error:', err)
    }
  }, 3000) // 3 s quiet period before scanning

  try {
    const watcher = fs.watch(folderPath, { recursive: true }, (_event, filename) => {
      if (!filename) return
      // Never rescan temporary archive extraction staging directories
      if (filename.startsWith('._extract_') || /[/\\]\._extract_/.test(filename)) return
      const ext = path.extname(filename).toLowerCase()
      if (VIDEO_EXTS.has(ext)) {
        console.log(`[Watcher] Video file event: ${filename}`)
        triggerRescan()
      }
    })
    watcher.on('error', (err) => {
      console.warn(`[Watcher] Error watching "${folderPath}": ${err.message} — removing watcher`)
      folderWatchers.delete(folderPath)
    })
    folderWatchers.set(folderPath, watcher)
    console.log(`[Watcher] Now watching: ${folderPath}`)
  } catch (err) {
    console.warn(`[Watcher] Could not watch "${folderPath}": ${(err as Error).message}`)
  }
}

function detachFolderWatcher(folderPath: string): void {
  const watcher = folderWatchers.get(folderPath)
  if (watcher) {
    watcher.close()
    folderWatchers.delete(folderPath)
    console.log(`[Watcher] Stopped watching: ${folderPath}`)
  }
}

// ─── File Path Security Guard ─────────────────────────────────────────────────
/**
 * Validates that a file path is within one of the user's registered library
 * folders, the MyCinema downloads folder, or the app userData directory.
 * Prevents path-traversal attacks where a malicious torrent/subtitle could
 * craft a URL like media://file/C:/sensitive/passwords.txt to exfiltrate
 * arbitrary files from the user's system.
 */
let cachedSafeFolderRoots: string[] | null = null

function invalidateSafePathCache(): void {
  cachedSafeFolderRoots = null
}

function getCachedSafeFolderRoots(): string[] {
  if (!cachedSafeFolderRoots) {
    cachedSafeFolderRoots = (db.getFolders() as any[]).map((f: any) => path.normalize(f.path).toLowerCase())
  }
  return cachedSafeFolderRoots
}

function isSafeFilePath(inputPath: string): boolean {
  try {
    const normalized = path.normalize(inputPath).toLowerCase()
    const allowedRoots = [
      // User's registered library folders (cached in memory; invalidated on add/remove)
      ...getCachedSafeFolderRoots(),
      // The MyCinema default download destination
      path.normalize(path.join(app.getPath('downloads'), 'MyCinema')).toLowerCase(),
      // Configured download destination (custom or default)
      path.normalize(getDownloadPath()).toLowerCase(),
      // App userData: poster cache, subtitle cache, window state, db
      path.normalize(app.getPath('userData')).toLowerCase(),
      // Temp dir used by subtitle pre-conversion
      path.normalize(app.getPath('temp')).toLowerCase(),
      // Dirs implicitly allowed by user opening a file from the shell
      ...Array.from(allowedExternalDirs).map(d => d.toLowerCase())
    ]
    
    return allowedRoots.some(root => {
      // Direct match
      if (normalized === root) return true;
      // Is inside directory (ensure trailing slash comparison to avoid partial name matches)
      const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
      return normalized.startsWith(rootWithSep);
    })
  } catch (err) {
    console.error('[isSafeFilePath] Error checking path:', inputPath, err)
    return false
  }
}

function isPathInsideRoot(candidatePath: string, rootPath: string): boolean {
  const resolvedCandidate = path.resolve(candidatePath).toLowerCase()
  const resolvedRoot = path.resolve(rootPath).toLowerCase()
  const rootWithSep = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`
  return resolvedCandidate === resolvedRoot || resolvedCandidate.startsWith(rootWithSep)
}


/**
 * Startup scan: silently rescan every saved folder in the background.
 * Runs after the window is visible so it doesn't slow down first-paint.
 */
async function runStartupScan(): Promise<void> {
  // Auto-repair any existing .part video entries in DB
  try {
    const fixedVideos = db.fixPartVideoPaths()
    const fixedDownloads = db.fixPartDownloadPaths()
    if (fixedVideos > 0 || fixedDownloads > 0) {
      console.log(`[Startup] Repaired ${fixedVideos} video(s) and ${fixedDownloads} download(s) with legacy .part paths.`)
    }
  } catch (err) {
    console.warn('[Startup] Path repair error:', err)
  }
  void httpDownloader.repairPendingPartDownloads()

  const folders = db.getFolders() as any[]
  if (folders.length === 0) return
  console.log(`[Startup] Auto-scanning ${folders.length} saved folder(s)…`)
  for (const folder of folders) {
    if (isRootOrSystemDirectory(folder.path)) {
      console.warn(`[Startup] Skipping legacy unsafe root folder from scan: "${folder.path}"`)
      continue
    }
    try {
      await scanFolder(folder.path)
    } catch (err) {
      console.error(`[Startup] Scan failed for "${folder.path}":`, err)
    }
  }
  console.log('[Startup] Auto-scan complete.')
}

const isDev = !app.isPackaged
const appIconPath = isDev
  ? join(app.getAppPath(), 'build', 'icon.png')
  : join(process.resourcesPath, 'icon.ico')

const ffmpegExecPath = isDev 
  ? path.join(app.getAppPath(), 'node_modules', 'ffmpeg-static', 'ffmpeg.exe') 
  : path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')
  
const ffprobeExecPath = isDev 
  ? path.join(app.getAppPath(), 'node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe')
  : path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe')

ffmpeg.setFfmpegPath(ffmpegExecPath)
ffmpeg.setFfprobePath(ffprobeExecPath)

const YOUTUBE_EMBED_ORIGIN = 'https://mycinema.app'

/**
 * True for the sign-in / account-creation flows YouTube can raise from an
 * embed. Anything that is just a video, channel or help page is a normal
 * external link and still goes to the user's browser.
 */
function isYouTubeAuthUrl(url: string): boolean {
  if (url.startsWith('https://accounts.google.com')) return true
  if (!/^https?:\/\/([\w-]+\.)*(youtube\.com|youtube-nocookie\.com)\//i.test(url)) return false
  return /\/(accounts|signin|login|serviceLogin|o\/oauth|get_account_info)/i.test(url)
}

/**
 * In-app YouTube sign-in. Shares the default session (no custom partition) so
 * the cookies it sets are the ones the embed player will read, and deliberately
 * runs with no preload and no node integration since it renders a Google page.
 */
function openYouTubeAuthWindow(parent: BrowserWindow, url: string): void {
  try {
    const auth = new BrowserWindow({
      parent,
      modal: false,
      show: true,
      width: 520,
      height: 720,
      title: 'Sign in to YouTube',
      autoHideMenuBar: true,
      backgroundColor: '#0f0f0f',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        // No preload: this window renders a Google account page, so it must
        // never see the MyCinema IPC bridge.
      },
    })

    // Keep any secondary popups (2FA, recovery) inside the app too, and never
    // let this window spawn arbitrary children.
    auth.webContents.setWindowOpenHandler(({ url: childUrl }) => {
      if (/^https:\/\//i.test(childUrl)) shell.openExternal(childUrl)
      return { action: 'deny' }
    })
    auth.webContents.on('will-navigate', (event, target) => {
      // Allow the auth flow to move between Google/YouTube pages only.
      if (!/^https:\/\/([\w-]+\.)*(youtube\.com|youtube-nocookie\.com|google\.com|accounts\.google\.com|gstatic\.com)\//i.test(target)) {
        event.preventDefault()
        shell.openExternal(target)
      }
    })

    auth.loadURL(url)
    auth.on('closed', () => { /* session cookies persist on their own */ })
  } catch (err: any) {
    console.error('[YouTube] Failed to open in-app sign-in window:', err?.message)
    shell.openExternal(url)
  }
}

function setupYoutubeEmbedHeaders(): void {
  try {
    const defaultUa = session.defaultSession.getUserAgent()
    const cleanUa = defaultUa.replace(/Electron\/\S+\s*/gi, '').replace(/MyCinema\/\S+\s*/gi, '').trim()
    session.defaultSession.setUserAgent(cleanUa)
  } catch (err) {
    console.warn('[YouTube] Failed to clean default session user-agent:', err)
  }

  const filter = {
    urls: [
      '*://*.youtube.com/*',
      '*://*.youtube-nocookie.com/*',
      '*://*.googlevideo.com/*'
    ]
  }

  session.defaultSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const requestHeaders = { ...details.requestHeaders }

    // Strip Electron & MyCinema tokens so Google's edge CDN never throttles video streaming chunks
    if (requestHeaders['User-Agent']) {
      requestHeaders['User-Agent'] = requestHeaders['User-Agent']
        .replace(/Electron\/\S+\s*/gi, '')
        .replace(/MyCinema\/\S+\s*/gi, '')
        .trim()
    }

    if (requestHeaders['sec-ch-ua']) {
      requestHeaders['sec-ch-ua'] = requestHeaders['sec-ch-ua']
        .replace(/"Electron";v="[^"]*"/gi, '')
        .replace(/,\s*,/g, ', ')
        .replace(/^[\s,]+|[\s,]+$/g, '')
    }

    if (details.url.includes('/embed/')) {
      requestHeaders['Referer'] = `${YOUTUBE_EMBED_ORIGIN}/`
      requestHeaders['Origin'] = YOUTUBE_EMBED_ORIGIN
    }

    callback({ requestHeaders })
  })
}

// Register custom protocol as privileged
// This MUST be called before app is ready
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: true,
      secure: true,
      bypassCSP: true,
      allowServiceWorkers: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  },
  {
    scheme: 'subtitle',
    privileges: {
      standard: true,
      secure: true,
      bypassCSP: true,
      allowServiceWorkers: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  },
  {
    scheme: 'audio',
    privileges: {
      standard: true,
      secure: true,
      bypassCSP: true,
      allowServiceWorkers: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  },
  {
    scheme: 'torrent',
    privileges: {
      standard: true,
      secure: true,
      bypassCSP: true,
      allowServiceWorkers: false,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  }
])

// ─── Window State Management ─────────────────────────────────────────────────
function loadWindowState() {
  try {
    const raw = fs.readFileSync(join(app.getPath('userData'), 'window-state.json'), 'utf8')
    return JSON.parse(raw)
  } catch {
    return { width: 1200, height: 800, isMaximized: false }
  }
}

function saveWindowState(win: BrowserWindow) {
  try {
    if (win.isFullScreen()) return
    const isMaximized = win.isMaximized()
    const bounds = win.getNormalBounds ? win.getNormalBounds() : win.getBounds()
    const state = { width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y, isMaximized }
    fs.writeFileSync(join(app.getPath('userData'), 'window-state.json'), JSON.stringify(state))
  } catch (err) {
    console.error('Failed to save window state:', err)
  }
}

type AppSettings = {
  launchFullscreen: boolean
  rememberOnlineProgress: boolean
  notifyNewEpisodes: boolean
  // Max simultaneous persistent downloads. 0 (or <= 0) = unlimited.
  // Extras wait with status 'queued' and auto-start oldest-first.
  maxConcurrentDownloads: number
  // Focus Tube visibility. Turning this off hides the tab and stops all of its
  // background work, but never deletes anything: categories, subscriptions,
  // watch progress and seen state all stay in the database and come straight
  // back when it is switched on again.
  focusTubeEnabled: boolean
  // Integrated Cinema Browser Tab visibility & link routing
  browserTabEnabled: boolean
  openLinksInBrowserTab: boolean
  // Movie player engine: 'mpv' (dedicated GPU-accelerated mpv) or 'chromium' (built-in <video>)
  moviePlayerEngine?: 'mpv' | 'chromium'
  // Custom directory for all file downloads (magnets, torrents, web downloads)
  downloadPath?: string
  // Floating download progress HUD in bottom right corner
  showDownloadTray?: boolean
  // Global download bandwidth cap in bytes/sec (0 = unlimited)
  downloadSpeedLimitBytes?: number
  // User profile
  userName?: string
  profileImage?: string | null
}

const defaultAppSettings: AppSettings = {
  launchFullscreen: true,
  rememberOnlineProgress: true,
  notifyNewEpisodes: true,
  maxConcurrentDownloads: 0,
  focusTubeEnabled: true,
  browserTabEnabled: true,
  openLinksInBrowserTab: true,
  moviePlayerEngine: 'mpv',
  downloadPath: '',
  showDownloadTray: true,
  downloadSpeedLimitBytes: 0,
  userName: 'User',
  profileImage: null
}

const BUILTIN_PROFILE_AVATAR_PREFIX = 'mycinema-avatar:'
const BUILTIN_PROFILE_AVATAR_IDS = ['anime', 'clay', 'vector', 'y2k'] as const

function normalizeBuiltinProfileImage(image: string | null | undefined): string | null | undefined {
  if (typeof image !== 'string') return image
  if (image.startsWith(BUILTIN_PROFILE_AVATAR_PREFIX)) return image

  const avatarId = BUILTIN_PROFILE_AVATAR_IDS.find((id) =>
    new RegExp(`(?:^|[/\\\\])${id}(?:--[^/\\\\?#]+)?\\.png(?:[?#].*)?$`, 'i').test(image)
  )

  return avatarId ? `${BUILTIN_PROFILE_AVATAR_PREFIX}${avatarId}` : image
}

let cachedAppSettings: AppSettings | null = null
let cachedDownloadDirPath: string | null = null
let concurrencyEnforceTimer: NodeJS.Timeout | null = null

function getAppSettingsPath() {
  return join(app.getPath('userData'), 'app-settings.json')
}

function loadAppSettings(): AppSettings {
  if (cachedAppSettings) return cachedAppSettings
  try {
    const raw = fs.readFileSync(getAppSettingsPath(), 'utf8')
    const settings = { ...defaultAppSettings, ...JSON.parse(raw) }
    const profileImage = normalizeBuiltinProfileImage(settings.profileImage)
    if (profileImage !== settings.profileImage) {
      const migratedSettings = { ...settings, profileImage }
      saveAppSettings(migratedSettings)
      return migratedSettings
    }
    cachedAppSettings = settings
    return settings
  } catch {
    cachedAppSettings = { ...defaultAppSettings }
    return cachedAppSettings
  }
}

function saveAppSettings(settings: AppSettings) {
  cachedAppSettings = settings
  cachedDownloadDirPath = null
  fs.writeFileSync(getAppSettingsPath(), JSON.stringify(settings))
}

function getDownloadPath(): string {
  if (cachedDownloadDirPath && fs.existsSync(cachedDownloadDirPath)) {
    return cachedDownloadDirPath
  }
  try {
    const settings = loadAppSettings()
    const custom = settings.downloadPath?.trim()
    if (custom) {
      if (!fs.existsSync(custom)) {
        fs.mkdirSync(custom, { recursive: true })
      }
      cachedDownloadDirPath = custom
      return custom
    }
  } catch (err) {
    console.warn('[Download Path] Failed to access or create custom path, falling back:', err)
  }
  const defaultPath = path.join(app.getPath('downloads'), 'MyCinema')
  if (!fs.existsSync(defaultPath)) {
    try { fs.mkdirSync(defaultPath, { recursive: true }) } catch {}
  }
  cachedDownloadDirPath = defaultPath
  return defaultPath
}

let thirdPartyCookieNoticeShown = false

function createWindow(): void {
  const state = loadWindowState()
  const settings = loadAppSettings()

  const mainWindow = new BrowserWindow({
    width: state.width || 1200,
    height: state.height || 800,
    x: state.x,
    y: state.y,
    show: false,
    // Set fullscreen=true in the constructor so Windows Shell registers the
    // window as fullscreen BEFORE it is ever shown. This avoids the race where
    // the Shell first sees a non-fullscreen window, locks the taskbar z-order,
    // and then ignores the later setFullScreen(true) call.
    fullscreen: settings.launchFullscreen,
    backgroundColor: '#0a0a0c',
    autoHideMenuBar: true,
    icon: appIconPath,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      // webSecurity remains false for local media serving: the real path-traversal
      // protection is the isSafeFilePath() whitelist guard on every IPC handler and
      // protocol handler. Enabling webSecurity caused cross-origin CSP rejections
      // for the custom media:// / subtitle:// / audio:// schemes in some Electron builds.
      webSecurity: false,
      backgroundThrottling: false
    }
  })

  // Hook resize/move events to auto-save bounds
  let saveDebounceTimer: ReturnType<typeof setTimeout>
  const scheduleSave = () => {
    clearTimeout(saveDebounceTimer)
    saveDebounceTimer = setTimeout(() => saveWindowState(mainWindow), 500)
  }

  mainWindow.on('resize', scheduleSave)
  mainWindow.on('move', scheduleSave)
  mainWindow.on('maximize', scheduleSave)
  mainWindow.on('unmaximize', scheduleSave)
  mainWindow.on('enter-full-screen', () => {
    broadcastToWindows('window-fullscreen-changed', true)
  })
  mainWindow.on('leave-full-screen', () => {
    broadcastToWindows('window-fullscreen-changed', false)
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
    mainWindow.focus()
    if (!settings.launchFullscreen && state.isMaximized) {
      mainWindow.maximize()
    }
    setupAutoUpdater(mainWindow)
    // Kick off startup scan after window is visible (non-blocking)
    setImmediate(() => {
      runStartupScan().catch(err => console.error('[Startup] Scan error:', err))
      backfillDownloadQueueOrder()
      applyDownloadSpeedLimit(Number(settings.downloadSpeedLimitBytes) || 0)
      autoResumeDownloads().catch(err => console.error('[Startup] Auto-resume error:', err))
    })
    setTimeout(() => {
      void mpvPlayerManager?.warmUp()
    }, 2500) // Delayed past fullscreen-enforcement window to avoid stealing focus
    // Keep the simultaneous-download limit enforced even if extra downloads
    // slipped past the gate (stale rows, races). No-op when Unlimited.
    if (concurrencyEnforceTimer) clearInterval(concurrencyEnforceTimer)
    concurrencyEnforceTimer = setInterval(() => enforceDownloadConcurrency(), 5000)
    handleCommandLine(process.argv, mainWindow)
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (details.url.startsWith('magnet:')) {
      void handleStartTorrentDownload(details.url)
      return { action: 'deny' }
    }
    // Only allow safe external URLs — block javascript:, file:, data: etc.
    if (details.url.startsWith('https://') || details.url.startsWith('http://')) {
      // The YouTube embed raises a sign-in flow when it wants to verify the
      // viewer. Handing that to the external browser is pointless: a login
      // completed there cannot satisfy the embed inside this app, so the video
      // would stay blocked. Run it in an in-app window on the default session
      // instead, so the resulting cookies land in the session the embed uses.
      if (isYouTubeAuthUrl(details.url)) {
        openYouTubeAuthWindow(mainWindow, details.url)
        return { action: 'deny' }
      }
      shell.openExternal(details.url)
    } else if (details.url === 'about:blank') {
      // Document Picture-in-Picture (video mini-player) opens an about:blank
      // popup from our own renderer — nothing else in the app opens
      // about:blank, so this can only be the PiP window. Allowed plainly
      // (no option overrides) so Chromium adopts it as a genuine PiP
      // window instead of discarding it.
      return { action: 'allow' }
    } else {
      console.warn(`[Security] Blocked unsafe openExternal URL: ${details.url.slice(0, 80)}`)
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, navUrl) => {
    if (navUrl.startsWith('magnet:')) {
      event.preventDefault()
      void handleStartTorrentDownload(navUrl)
    }
  })

  // Mirror renderer console output into the main-process terminal so UI
  // errors are visible without opening DevTools.
  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    if (level < 1) return
    // Electron refuses to store third-party cookies and exposes no API to
    // allow them (electron/electron#39021), so the YouTube embed logs one
    // "Third-party cookie will be blocked" notice per cookie it attempts.
    // This is expected platform behaviour, not an app fault: the embed lives in
    // a cross-site context, playback is unaffected (verified end-to-end), and
    // only YouTube's ad/analytics/consent cookies are dropped. Deduplicated to
    // a single line so it cannot flood the terminal. Every other message,
    // including real errors, still passes through untouched.
    if (/third-party cookie will be blocked/i.test(String(message))) {
      if (thirdPartyCookieNoticeShown) return
      thirdPartyCookieNoticeShown = true
      console.log('[Renderer] Third-party cookie notices suppressed (Electron blocks 3p cookies; playback is unaffected)')
      return
    }
    // Suppress DoubleClick / YouTube ad tracking beacons blocked by CORS (harmless analytics, not video stream)
    if (/viewthroughconversion|doubleclick\.net/i.test(String(message))) {
      return
    }
    const tag = sourceId ? String(sourceId).split('/').pop() : 'renderer'
    console.log(`[Renderer:${tag}:${line}] ${message}`)
  })

  mainWindow.on('close', (e) => {
    if (isInstallingUpdate) {
      return
    }

    const activeDownloadCount = activeTorrents.size + httpDownloader.getActiveHttpDownloadCount()
    const activeExtractions = activeExtractionControllers.size
    if (activeDownloadCount > 0 || activeExtractions > 0) {
      const choice = dialog.showMessageBoxSync(mainWindow, {
        type: 'warning',
        buttons: ['Cancel', 'Yes, Quit Application'],
        defaultId: 0,
        cancelId: 0,
        title: activeExtractions > 0 ? 'Active Tasks in Progress' : 'Active Downloads',
        message: activeExtractions > 0
          ? 'An archive extraction or download is currently in progress. Closing the app will interrupt it. Are you sure you want to quit?'
          : 'There are ongoing downloads. Closing the app will pause/cancel them. Are you sure you want to quit?'
      })
      if (choice === 0) {
        e.preventDefault()
      }
    }
  })

  mainWindow.on('closed', () => {
    try { mpvPlayerManager?.dispose() } catch {}
    try { closeFtPip() } catch {}
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// Custom Protocol Handler to serve local media files with seeking support
function parseRangeHeader(range: string, fileSize: number): { start: number; end: number } | null {
  const match = range.match(/^bytes=(\d*)-(\d*)/)
  if (!match || fileSize <= 0) return null

  const [, rawStart, rawEnd] = match
  let start: number
  let end: number

  if (rawStart === '' && rawEnd === '') return null

  if (rawStart === '') {
    const suffixLength = Number.parseInt(rawEnd, 10)
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null
    start = Math.max(fileSize - suffixLength, 0)
    end = fileSize - 1
  } else {
    start = Number.parseInt(rawStart, 10)
    end = rawEnd ? Number.parseInt(rawEnd, 10) : fileSize - 1
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  }

  if (start < 0 || start >= fileSize || end < start) return null
  return { start, end: Math.min(end, fileSize - 1) }
}

function getContentTypeForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.png') return 'image/png'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.svg') return 'image/svg+xml'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.mkv') return 'video/x-matroska'
  if (ext === '.webm') return 'video/webm'
  if (ext === '.avi') return 'video/x-msvideo'
  if (ext === '.mov') return 'video/quicktime'
  if (ext === '.m4v') return 'video/mp4'
  if (ext === '.flv' || ext === '.f4v' || ext === '.f4p') return 'video/x-flv'
  if (ext === '.wmv') return 'video/x-ms-wmv'
  if (ext === '.mpg' || ext === '.mpeg' || ext === '.m2v' || ext === '.mpe' || ext === '.mpv') return 'video/mpeg'
  if (ext === '.ts' || ext === '.m2ts' || ext === '.mts') return 'video/mp2t'
  if (ext === '.vob') return 'video/dvd'
  if (ext === '.rm' || ext === '.rmvb') return 'application/vnd.rn-realmedia'
  if (ext === '.asf') return 'video/x-ms-asf'
  if (ext === '.ogv') return 'video/ogg'
  if (ext === '.3gp') return 'video/3gpp'
  if (ext === '.3g2') return 'video/3gpp2'
  if (ext === '.divx' || ext === '.xvid') return 'video/x-msvideo'
  return 'video/mp4'
}

function waitForTorrentReady(torrent: any, timeoutMs = 25000): Promise<void> {
  if (!torrent || torrent.destroyed) return Promise.reject(new Error('Torrent is not active'))
  if (torrent.ready || (Array.isArray(torrent.files) && torrent.files.length > 0)) {
    // Metadata is in — record the ground-truth total size (see learnedTorrentSizes).
    rememberTorrentSize(torrent.infoHash, torrent.length)
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      torrent.removeListener?.('ready', onReady)
      torrent.removeListener?.('error', onError)
    }
    const onReady = () => {
      cleanup()
      rememberTorrentSize(torrent.infoHash, torrent.length)
      resolve()
    }
    const onError = (err: Error) => {
      cleanup()
      reject(err)
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('Torrent metadata is not ready yet'))
    }, timeoutMs)

    torrent.once?.('ready', onReady)
    torrent.once?.('error', onError)
  })
}

// Wait until the beginning of a torrent file has actual downloaded bytes.
// WebTorrent pre-creates sparse files on disk, so fs.existsSync is NOT enough
// to know a file is playable — ffmpeg must read real data from the file header.
function waitForTorrentFilePrefix(torrent: any, file: any, targetBytes: number, timeoutMs = 20000): Promise<boolean> {
  if (!file || !torrent || torrent.destroyed || file.length === 0) return Promise.resolve(false)
  const target = Math.min(file.length, targetBytes)
  if ((file.downloaded || 0) >= target) return Promise.resolve(true)
  return new Promise((resolve) => {
    const startedAt = Date.now()
    let settled = false
    const cleanup = () => {
      clearInterval(interval)
      torrent.removeListener?.('download', onDownload)
    }
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(ok)
    }
    const check = () => {
      if (torrent.destroyed) { finish(false); return }
      if ((file.downloaded || 0) >= target) { finish(true); return }
      if (Date.now() - startedAt > timeoutMs) { finish((file.downloaded || 0) > 0); return }
    }
    const onDownload = () => check()
    const interval = setInterval(check, 400)
    torrent.on('download', onDownload)
    check()
  })
}

function findLargestVideoInDir(dirPath: string): string | null {
  try {
    if (!fs.existsSync(dirPath)) return null
    const stat = fs.statSync(dirPath)
    if (stat.isFile() && isVideoFilePath(dirPath)) return dirPath
    if (!stat.isDirectory()) return null

    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    const videoFiles: { path: string; size: number }[] = []
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name)
      if (entry.isDirectory()) {
        const sub = findLargestVideoInDir(full)
        if (sub) {
          try {
            const subStat = fs.statSync(sub)
            videoFiles.push({ path: sub, size: subStat.size })
          } catch {}
        }
      } else if (entry.isFile() && isVideoFilePath(entry.name)) {
        try {
          const fStat = fs.statSync(full)
          videoFiles.push({ path: full, size: fStat.size })
        } catch {}
      }
    }
    if (videoFiles.length > 0) {
      videoFiles.sort((a, b) => b.size - a.size)
      return videoFiles[0].path
    }
  } catch (err) {
    console.warn('[findLargestVideoInDir] Dir check error:', dirPath, err)
  }
  return null
}

function probeVideoDuration(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(0)
    }, 15000)
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) {
        resolve(0)
        return
      }
      const dur = parseFloat(metadata.format?.duration as any)
      resolve(Number.isFinite(dur) && dur > 0 ? dur : 0)
    })
  })
}

function getPlayableTorrentFile(torrent: any): any | null {
  if (!torrent || !Array.isArray(torrent.files)) return null
  const videoFiles = torrent.files.filter((file: any) => isVideoFilePath(file?.path || file?.name))
  if (videoFiles.length === 0) return null
  return videoFiles.sort((a: any, b: any) => (b.length || 0) - (a.length || 0))[0]
}

async function getPreparedTorrentFile(downloadId: string, fileIndex?: number): Promise<any> {
  const tempEntry = tempStreams.get(downloadId)
  const torrent = activeTorrents.get(downloadId) || tempEntry?.torrent
  if (!torrent || torrent.destroyed) {
    // A temp-stream torrent can be destroyed by WebTorrent on transient
    // network errors; recreate it from the stored magnet so playback survives.
    if (tempEntry?.magnetUrl) {
      const revived = await reviveTempStream(downloadId, tempEntry.magnetUrl, fileIndex)
      return revived
    }
    // A completed persistent download may have had its torrent destroyed while
    // the video element is still streaming — serve the file from disk instead.
    const completed = completedTorrentStreams.get(downloadId)
    if (completed) {
      let fileName: string | null = null
      if (typeof fileIndex === 'number' && Number.isFinite(fileIndex)) {
        const candidate = completed.files[fileIndex]
        if (candidate && isVideoFilePath(candidate)) fileName = candidate
      }
      if (!fileName) {
        const videos = completed.files.filter(isVideoFilePath)
        fileName = videos.sort((a, b) => {
          const sa = fs.existsSync(path.join(completed.folder, a)) ? fs.statSync(path.join(completed.folder, a)).size : 0
          const sb = fs.existsSync(path.join(completed.folder, b)) ? fs.statSync(path.join(completed.folder, b)).size : 0
          return sb - sa
        })[0] || null
      }
      if (fileName) {
        const stub = makeDiskFileStub(downloadId, fileName)
        if (stub) {
          console.log(`[TorrentStream] Serving completed download "${downloadId}" from disk: ${fileName}`)
          return stub
        }
      }
    }
    throw new Error('Download is not active')
  }

  await waitForTorrentReady(torrent)
  let file: any = null
  if (typeof fileIndex === 'number' && Number.isFinite(fileIndex)) {
    const candidate = torrent.files?.[fileIndex]
    if (candidate && isVideoFilePath(candidate?.path || candidate?.name)) file = candidate
  }
  if (!file) file = getPlayableTorrentFile(torrent)
  if (!file) throw new Error('No playable video file found in this torrent')

  prioritizeTorrentPlaybackFiles(torrent, file)

  return file
}

async function reviveTempStream(id: string, magnetUrl: string, fileIndex?: number): Promise<any> {
  const client = await getWebTorrentClient()

  // If the destroyed torrent is still mid-removal from the client, wait for it
  // to fully leave before re-adding (otherwise client.add returns the dead one).
  for (let attempt = 0; attempt < 20; attempt++) {
    const existing = await client.get(magnetUrl)
    if (!existing) break
    if (!existing.destroyed) {
      await waitForTorrentReady(existing)
      let file: any = null
      if (typeof fileIndex === 'number' && Number.isFinite(fileIndex)) {
        const candidate = existing.files?.[fileIndex]
        if (candidate && isVideoFilePath(candidate?.path || candidate?.name)) file = candidate
      }
      if (!file) file = getPlayableTorrentFile(existing)
      if (!file) throw new Error('No playable video file found in this torrent')
      tempStreams.set(id, { torrent: existing, folder: tempStreams.get(id)?.folder || path.join(getTempStreamPath(), id), magnetUrl })
      prioritizeTorrentPlaybackFiles(existing, file)
      return file
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }

  console.warn('[TorrentStream] Temp stream torrent died, recreating:', id)
  const folder = path.join(getTempStreamPath(), id)
  fs.mkdirSync(folder, { recursive: true })
  const torrent = client.add(magnetUrl, {
    path: folder,
    announce: EXTRA_TRACKERS
  })
  tempStreams.set(id, { torrent, folder, magnetUrl })

  try {
    await waitForTorrentReady(torrent)
    let file: any = null
    if (typeof fileIndex === 'number' && Number.isFinite(fileIndex)) {
      const candidate = torrent.files?.[fileIndex]
      if (candidate && isVideoFilePath(candidate?.path || candidate?.name)) file = candidate
    }
    if (!file) file = getPlayableTorrentFile(torrent)
    if (!file) throw new Error('No playable video file found in this torrent')
    prioritizeTorrentPlaybackFiles(torrent, file)
    return file
  } catch (err) {
    cleanupTempStream(id)
    throw err
  }
}

function registerMediaProtocol(): void {
  protocol.handle('media', (request) => {
    try {
      const prefix = 'media://file/'
      const encodedPath = request.url.startsWith(prefix)
        ? request.url.slice(prefix.length).split('?')[0].split('#')[0]
        : request.url.slice('media://'.length).split('?')[0].split('#')[0]
      
      let normalizedPath = decodeURIComponent(encodedPath)
      if (normalizedPath.startsWith('/') && normalizedPath.includes(':')) {
        normalizedPath = normalizedPath.slice(1)
      }

      // Security: block path traversal — only serve files within allowed roots
      if (!isSafeFilePath(normalizedPath)) {
        console.error(`[Protocol] 403 Forbidden path: ${normalizedPath}`)
        return new Response('Forbidden', { status: 403 })
      }

      if (!fs.existsSync(normalizedPath)) {
        if (normalizedPath.toLowerCase().endsWith('.part')) {
          const stripped = normalizedPath.slice(0, -5)
          if (fs.existsSync(stripped)) {
            normalizedPath = stripped
          }
        } else if (fs.existsSync(normalizedPath + '.part')) {
          normalizedPath = normalizedPath + '.part'
        }
      }

      if (!fs.existsSync(normalizedPath)) {
        console.error(`[Protocol] 404 Not Found: ${normalizedPath}`)
        return new Response('Not Found', { 
          status: 404,
          headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
        })
      }

      if (normalizedPath.includes('-snap')) {
        console.log(`[Protocol] Serving snap: ${normalizedPath}`)
      }

      let stat = fs.statSync(normalizedPath)
      if (stat.isDirectory()) {
        const resolvedVideo = findLargestVideoInDir(normalizedPath)
        if (resolvedVideo && fs.existsSync(resolvedVideo)) {
          normalizedPath = resolvedVideo
          stat = fs.statSync(normalizedPath)
        } else {
          console.error(`[Protocol] Directory contains no video: ${normalizedPath}`)
          return new Response('Directory contains no video', { status: 400 })
        }
      }

      const fileSize = stat.size
      const range = request.headers.get('range')

      const contentType = getContentTypeForPath(normalizedPath)

      if (range) {
        const parsedRange = parseRangeHeader(range, fileSize)
        if (!parsedRange) {
          return new Response(null, {
            status: 416,
            statusText: 'Range Not Satisfiable',
            headers: {
              'Content-Range': `bytes */${fileSize}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-cache',
              'Access-Control-Allow-Origin': '*'
            }
          })
        }

        const { start, end } = parsedRange
        const chunksize = (end - start) + 1
        
        // Use 5MB chunks to prevent Node->Web streams fragmentation and I/O starvation (fixes random glitches)
        const fileStream = fs.createReadStream(normalizedPath, { 
          start, 
          end,
          highWaterMark: 5 * 1024 * 1024 
        })
        
        return new Response(fileStream as any, {
          status: 206,
          statusText: 'Partial Content',
          headers: {
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunksize.toString(),
            'Content-Type': contentType,
            'Cache-Control': 'no-cache',
            'Access-Control-Allow-Origin': '*'
          }
        })
      } else {
        const fileStream = fs.createReadStream(normalizedPath, { highWaterMark: 5 * 1024 * 1024 })
        return new Response(fileStream as any, {
          headers: {
            'Content-Length': fileSize.toString(),
            'Accept-Ranges': 'bytes',
            'Content-Type': contentType,
            'Cache-Control': 'no-cache',
            'Access-Control-Allow-Origin': '*'
          }
        })
      }
    } catch (error) {
      console.error('Failed to fetch media:', error)
      return new Response('Error', { status: 500 })
    }
  })

  protocol.handle('torrent', async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname !== 'stream') return new Response('Not Found', { status: 404 })

      const downloadId = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
      if (!downloadId) return new Response('Missing download id', { status: 400 })

      const fileParam = url.searchParams.get('file')
      const fileIndex = fileParam !== null && fileParam !== ''
        ? parseInt(fileParam, 10)
        : undefined
      const file = await getPreparedTorrentFile(downloadId, Number.isFinite(fileIndex) ? fileIndex : undefined)
      const fileSize = Number(file.length || 0)
      if (!fileSize) return new Response('File is not ready', { status: 503 })

      const range = request.headers.get('range')
      const contentType = getContentTypeForPath(file.path || file.name || '')

      if (range) {
        const parsedRange = parseRangeHeader(range, fileSize)
        if (!parsedRange) {
          return new Response(null, {
            status: 416,
            statusText: 'Range Not Satisfiable',
            headers: {
              'Content-Range': `bytes */${fileSize}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-cache'
            }
          })
        }

        const { start, end } = parsedRange
        const chunksize = (end - start) + 1
        const stream = file.createReadStream({ start, end })
        request.signal?.addEventListener('abort', () => {
          try { stream.destroy() } catch {}
        })
        return new Response(stream as any, {
          status: 206,
          statusText: 'Partial Content',
          headers: {
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunksize.toString(),
            'Content-Type': contentType,
            'Cache-Control': 'no-cache'
          }
        })
      }

      const stream = file.createReadStream()
      request.signal?.addEventListener('abort', () => {
        try { stream.destroy() } catch {}
      })
      return new Response(stream as any, {
        headers: {
          'Content-Length': fileSize.toString(),
          'Accept-Ranges': 'bytes',
          'Content-Type': contentType,
          'Cache-Control': 'no-cache'
        }
      })
    } catch (error: any) {
      if (error?.message !== 'Download is not active') {
        console.error('[TorrentStream] Failed to serve torrent stream:', error?.message || error, '| URL:', request.url)
      }
      return new Response(error?.message || 'Torrent stream unavailable', { status: 404 })
    }
  })
}

function registerSubtitleProtocol(): void {
  protocol.handle('subtitle', async (request) => {
    try {
      const url = new URL(request.url)
      const prefix = 'subtitle://file/'
      const encodedPath = request.url.startsWith(prefix) ? request.url.slice(prefix.length).split('?')[0] : url.pathname
      let normalizedPath = decodeURIComponent(encodedPath)
      if (normalizedPath.startsWith('/') && normalizedPath.includes(':')) {
        normalizedPath = normalizedPath.slice(1)
      }

      let targetPath = normalizedPath
      const torrentId = getTorrentStreamIdFromPath(normalizedPath)
      if (torrentId) {
        const local = await resolveTorrentLocalVideoPath(normalizedPath)
        if (!local) return new Response('Not Found', { status: 404 })
        targetPath = local
      } else {
        // Security: block path traversal
        if (!isSafeFilePath(normalizedPath)) {
          console.error(`[Protocol] 403 Forbidden subtitle path: ${normalizedPath}`)
          return new Response('Forbidden', { status: 403 })
        }
      }

      if (!fs.existsSync(targetPath)) {
        return new Response('Not Found', { status: 404 })
      }

      const trackIndex = url.searchParams.get('track') || '0'
      const pass = new PassThrough()

      const cmd = ffmpeg(targetPath)
        .outputOptions([`-map 0:${trackIndex}`, '-c:s webvtt', '-f webvtt'])
        .on('error', (err) => {
          if (!request.signal?.aborted) {
            console.error('FFmpeg subtitle extr error:', err.message)
          }
          if (!pass.destroyed) pass.destroy()
        })

      cmd.pipe(pass)

      request.signal?.addEventListener('abort', () => {
        try {
          (cmd as any).kill('SIGKILL')
        } catch {}
        try {
          pass.destroy()
        } catch {}
      })

      return new Response(pass as any, {
        headers: {
          'Content-Type': 'text/vtt',
          'Access-Control-Allow-Origin': '*'
        }
      })
    } catch (error) {
      console.error('Failed to fetch subtitle stream:', error)
      return new Response('Error', { status: 500 })
    }
  })
}

function getTorrentStreamIdFromPath(filePath: string): string | null {
  const prefix = 'torrent://stream/'
  if (!filePath || !filePath.startsWith(prefix)) return null
  const raw = filePath.slice(prefix.length).split(/[?#]/)[0]
  if (!raw) return null
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function getTorrentStreamFileIndexFromPath(filePath: string): number | null {
  const qIndex = filePath.indexOf('?')
  if (qIndex < 0) return null
  try {
    const raw = new URLSearchParams(filePath.slice(qIndex + 1)).get('file')
    if (raw == null) return null
    const idx = parseInt(raw, 10)
    return Number.isFinite(idx) ? idx : null
  } catch {
    return null
  }
}

async function getTorrentAudioTracks(torrentId: string, fileIndex?: number | null): Promise<any[]> {
  const entry = tempStreams.get(torrentId)
  const torrent = entry?.torrent || activeTorrents.get(torrentId)
  if (!torrent || torrent.destroyed) {
    // Completed persistent download whose torrent was cleaned up — probe the
    // files from disk.
    const completed = completedTorrentStreams.get(torrentId)
    if (!completed) return []
    const result: any[] = []
    const videos = completed.files.filter(isVideoFilePath)
    const videoName = videos[0]
    if (videoName) {
      const localPath = path.join(completed.folder, videoName)
      if (fs.existsSync(localPath)) {
        try {
          const embedded = await getEmbeddedAudio(localPath)
          for (const e of embedded) {
            result.push({ ...e, embedded: true })
          }
        } catch (err) {
          console.error('Torrent video embedded audio probe failed:', err)
        }
      }
    }
    const audioFiles = completed.files.filter(isAudioFilePath)
    for (let i = 0; i < audioFiles.length; i++) {
      result.push({
        embedded: false,
        index: i,
        language: 'Unknown',
        title: audioFiles[i] || `Audio track ${i + 1}`,
        codec: String(audioFiles[i] || '').split('.').pop()?.toLowerCase() || 'unknown',
        channels: 0
      })
    }
    return result
  }

  try {
    await waitForTorrentReady(torrent)
  } catch {
    return []
  }

  const result: any[] = []

  // Probe the video file itself for embedded audio streams so they can be
  // switched through the ffmpeg audio:// pipeline. Chromium's audioTracks API
  // is unreliable, so embedded streams get routed there instead of native
  // track toggling. Embedded streams come first so they stay the default.
  try {
    const opts: { fileIndex?: number } = {}
    if (typeof fileIndex === 'number' && Number.isFinite(fileIndex)) opts.fileIndex = fileIndex
    const selected = selectTorrentVideoFile(torrent, opts)
    if (selected && selected.file) {
      selected.file.select?.(50)
      const enoughBytes = Math.min(selected.file.length || 0, 1024 * 1024)
      await waitForTorrentFilePrefix(torrent, selected.file, enoughBytes, 6000)
      const localPath = path.join(torrent.path, selected.file.path || selected.file.name || '')
      if (fs.existsSync(localPath)) {
        const embedded = await getEmbeddedAudio(localPath)
        for (const e of embedded) {
          result.push({ ...e, embedded: true })
        }
      }
    }
  } catch (err) {
    console.error('Torrent video embedded audio probe failed:', err)
  }

  const audioFiles = (torrent.files || []).filter((f: any) => isAudioFilePath(f?.path || f?.name))
  for (let i = 0; i < audioFiles.length; i++) {
    const f = audioFiles[i]
    result.push({
      embedded: false,
      index: i,
      language: 'Unknown',
      title: f.name || f.path || `Audio track ${i + 1}`,
      codec: String(f.name || f.path || '').split('.').pop()?.toLowerCase() || 'unknown',
      channels: 0
    })
  }
  return result
}

async function resolveTorrentAudioSource(filePath: string, trackIndex: string): Promise<{ localPath: string } | null> {
  const torrentId = getTorrentStreamIdFromPath(filePath)
  if (!torrentId) return null
  const entry = tempStreams.get(torrentId)
  const torrent = entry?.torrent || activeTorrents.get(torrentId)
  if (!torrent || torrent.destroyed) {
    // Completed persistent download — serve the audio file from disk.
    const completed = completedTorrentStreams.get(torrentId)
    if (!completed) return null
    const index = parseInt(trackIndex, 10)
    if (!Number.isFinite(index)) return null
    const audioFiles = completed.files.filter(isAudioFilePath)
    const fileName = audioFiles[index]
    if (!fileName) return null
    const localPath = path.join(completed.folder, fileName)
    return fs.existsSync(localPath) ? { localPath } : null
  }
  try {
    await waitForTorrentReady(torrent)
  } catch {
    return null
  }
  const audioFiles = (torrent.files || []).filter((f: any) => isAudioFilePath(f?.path || f?.name))
  const index = parseInt(trackIndex, 10)
  if (!Number.isFinite(index)) return null
  const audioFile = audioFiles[index]
  if (!audioFile) return null

  // The audio file must have REAL bytes on disk before ffmpeg can read it —
  // WebTorrent leaves sparse/empty files otherwise, which made track switching
  // appear to do nothing. Prioritize its pieces and wait for the header.
  try {
    audioFile.select?.(50)
    const enoughBytes = Math.min(audioFile.length || 0, 3 * 1024 * 1024)
    await waitForTorrentFilePrefix(torrent, audioFile, enoughBytes)
  } catch {
    // fall through — if the file still has no data, the existsSync check below wins
  }
  const localPath = path.join(torrent.path, audioFile.path || audioFile.name || '')
  if (!fs.existsSync(localPath)) {
    console.error(`[Audio] Separate track "${audioFile.name || audioFile.path}" for "${torrentId}" missing on disk`)
    return null
  }
  return { localPath }
}

async function resolveTorrentLocalVideoPath(filePath: string): Promise<string | null> {
  const torrentId = getTorrentStreamIdFromPath(filePath)
  if (!torrentId) return null
  const entry = tempStreams.get(torrentId)
  const torrent = entry?.torrent || activeTorrents.get(torrentId)
  if (!torrent || torrent.destroyed) {
    // Completed persistent download — probe the video file from disk.
    const completed = completedTorrentStreams.get(torrentId)
    if (!completed) return null
    const videos = completed.files.filter(isVideoFilePath)
    const videoName = videos[0]
    if (!videoName) return null
    const localPath = path.join(completed.folder, videoName)
    return fs.existsSync(localPath) ? localPath : null
  }
  try {
    await waitForTorrentReady(torrent)
  } catch {
    return null
  }

  const fileIndex = getTorrentStreamFileIndexFromPath(filePath)
  const opts: { fileIndex?: number } = {}
  if (fileIndex != null) opts.fileIndex = fileIndex
  const selected = selectTorrentVideoFile(torrent, opts)
  if (!selected || !selected.file) return null

  try {
    selected.file.select?.(50)
    const enoughBytes = Math.min(selected.file.length || 0, 1024 * 1024)
    await waitForTorrentFilePrefix(torrent, selected.file, enoughBytes, 6000)
  } catch {
    // fall through — if the file still has no data, the existsSync check below wins
  }
  const localPath = path.join(torrent.path, selected.file.path || selected.file.name || '')
  if (!fs.existsSync(localPath)) {
    console.error(`[Torrent] Local video "${selected.file.name || selected.file.path}" for "${torrentId}" missing on disk`)
    return null
  }
  return localPath
}

async function resolveTorrentEmbeddedAudioSource(filePath: string, streamIndex: string): Promise<{ localPath: string; streamIndex: number } | null> {
  const index = parseInt(streamIndex, 10)
  if (!Number.isFinite(index)) return null
  const localPath = await resolveTorrentLocalVideoPath(filePath)
  if (!localPath) return null
  return { localPath, streamIndex: index }
}

function registerAudioProtocol(): void {
  protocol.handle('audio', async (request) => {
    try {
      const url = new URL(request.url)
      const prefix = 'audio://file/'
      const encodedPath = request.url.startsWith(prefix) ? request.url.slice(prefix.length).split('?')[0] : url.pathname
      let normalizedPath = decodeURIComponent(encodedPath)
      if (normalizedPath.startsWith('/') && normalizedPath.includes(':')) {
        normalizedPath = normalizedPath.slice(1)
      }

      const trackIndex = url.searchParams.get('track') || '1'
      const streamIndex = url.searchParams.get('stream')
      const start = parseFloat(url.searchParams.get('time') || '0')

      let sourcePath: string
      let mapArg: string
      if (normalizedPath.startsWith('torrent://stream/')) {
        if (streamIndex != null && streamIndex !== '') {
          // Embedded audio stream inside the torrent video file
          const resolved = await resolveTorrentEmbeddedAudioSource(normalizedPath, streamIndex)
          if (!resolved) return new Response('Audio track unavailable', { status: 404 })
          sourcePath = resolved.localPath
          // streamIndex is the 0-based position among AUDIO streams (see
          // availableAudio in VideoPlayer) — map with the audio selector.
          mapArg = `0:a:${resolved.streamIndex}`
        } else {
          // Separate audio file inside a temp stream / active download torrent
          const resolved = await resolveTorrentAudioSource(normalizedPath, trackIndex)
          if (!resolved) return new Response('Audio track unavailable', { status: 404 })
          sourcePath = resolved.localPath
          mapArg = '0:a:0'
        }
      } else {
        // Security: block path traversal
        if (!isSafeFilePath(normalizedPath)) {
          console.error(`[Protocol] 403 Forbidden audio path: ${normalizedPath}`)
          return new Response('Forbidden', { status: 403 })
        }

        if (!fs.existsSync(normalizedPath)) {
          return new Response('Not Found', { status: 404 })
        }
        let targetFile = normalizedPath
        if (fs.statSync(targetFile).isDirectory()) {
          const resolvedVideo = findLargestVideoInDir(targetFile)
          if (resolvedVideo && fs.existsSync(resolvedVideo)) {
            targetFile = resolvedVideo
          } else {
            return new Response('Directory contains no audio', { status: 400 })
          }
        }
        sourcePath = targetFile
        // Both params are 0-based positions among AUDIO streams — map with
        // the audio selector so video/subtitle streams never shift the pick.
        mapArg = streamIndex != null && streamIndex !== '' ? `0:a:${streamIndex}` : `0:a:${trackIndex}`
      }

      const pass = new PassThrough()

      const cmd = ffmpeg(sourcePath)
      // Sample-accurate seek: a pure input seek (`-ss` before `-i`) can land
      // on a packet boundary before/after `start`, baking a constant A/V
      // offset into the MP3 stream (heard as permanently early/late audio
      // that the renderer's drift corrector can never fully remove).
      // Combine a fast coarse input seek with an accurate output seek
      // (decode-and-drop) so the stream starts EXACTLY at `start`.
      if (Number.isFinite(start) && start > 0) {
        const ACCURATE_WINDOW = 5
        if (start > ACCURATE_WINDOW) {
          cmd.seekInput(Math.max(0, start - ACCURATE_WINDOW))
          cmd.seekOutput(ACCURATE_WINDOW)
        } else {
          cmd.seekOutput(start)
        }
      }
      cmd.inputOptions('-accurate_seek')
      cmd.outputOptions([
        `-map ${mapArg}`,
        '-vn',
        '-sn',
        '-c:a libmp3lame',
        '-b:a 192k',
        '-ac 2',
        '-avoid_negative_ts make_zero',
        '-preset ultrafast',
        '-threads 2',
        '-f mp3'
      ])
        .on('error', (err) => {
          if (!err.message.includes('Output stream closed') && !err.message.includes('SIGKILL') && !err.message.includes('The operation was aborted')) {
            // Gracefully fall back — d3d11va may not be supported on all machines
            // so we silently swallow init errors and let the stream naturally fall back
            if (!err.message.includes('Cannot load d3d11') && !err.message.includes('No device available')) {
              console.error('FFmpeg audio extr error:', err.message)
            }
          }
          if (!pass.destroyed) pass.destroy()
        })
        
      cmd.pipe(pass)
      
      request.signal.addEventListener('abort', () => {
        try { cmd.kill('SIGKILL') } catch {}
        try { if (!pass.destroyed) pass.destroy() } catch {}
      })

      return new Response(pass as any, {
        headers: {
          'Content-Type': 'audio/mpeg',
          'Access-Control-Allow-Origin': '*',
          'Accept-Ranges': 'none',
          'Cache-Control': 'no-cache'
        }
      })
    } catch (error) {
      console.error('Failed to fetch audio stream:', error)
      return new Response('Error', { status: 500 })
    }
  })
}

app.commandLine.appendSwitch('enable-blink-features', 'AudioVideoTracks')

// FocusTube / Chromium uses software video decoding to avoid D3D11 buffer stalls on Windows;
// Movies & Series run on the dedicated GPU-accelerated mpv engine (--hwdec=auto-safe).
app.commandLine.appendSwitch('disable-accelerated-video-decode')
app.commandLine.appendSwitch('disable-accelerated-video-encode')
app.commandLine.appendSwitch('disable-gpu-memory-buffer-video-frames')
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
// Prevent UDP/QUIC packet loss and ISP throttling from stalling YouTube (googlevideo.com) DASH streams
app.commandLine.appendSwitch('disable-quic')
// Prevent Windows from throttling backgrounded or overlay-covered renderer video streams
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
// Generous media & disk cache capacity (1GB) for stutter-free video buffering at high resolutions & speeds
app.commandLine.appendSwitch('disk-cache-size', '1073741824') // 1GB
app.commandLine.appendSwitch('media-cache-size', '1073741824') // 1GB

const APP_PROTOCOL = 'mycinema'

type SharedMediaTarget = {
  type: 'movie' | 'series'
  tmdbId: number
  source?: {
    title: string
    quality?: string
    size?: string
    magnet: string
    seeds?: number
    peers?: number
    isHindi?: boolean
  }
}

const allowDevMultiClient = is.dev && process.env.MYCINEMA_MULTI_CLIENT === '1'
const gotTheLock = allowDevMultiClient || app.requestSingleInstanceLock()

if (!gotTheLock) {
  app.quit()
  process.exit(0)
}

function broadcastToWindows(channel: string, ...args: any[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (!win.isDestroyed() && !win.webContents?.isDestroyed?.()) {
        win.webContents.send(channel, ...args)
      }
    } catch {
      // Ignore destroyed window race conditions
    }
  }
}

function broadcastLibraryUpdated(): void {
  broadcastToWindows('library-updated')
}

let pendingExternalFilePath: string | null = null;
let pendingSharedMediaTarget: SharedMediaTarget | null = null
const allowedExternalDirs = new Set<string>();

if (!allowDevMultiClient) {
  app.on('second-instance', (_event, commandLine, _workingDirectory) => {
    const mainWindow = BrowserWindow.getAllWindows()[0]
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
      handleCommandLine(commandLine, mainWindow)
    }
  })
}

function parseSharedMediaUrl(rawUrl: string): SharedMediaTarget | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== `${APP_PROTOCOL}:`) return null

    const hostType = parsed.hostname.toLowerCase()
    const pathParts = parsed.pathname.split('/').filter(Boolean)
    const rawType = hostType || pathParts[0] || ''
    const rawId = hostType ? pathParts[0] : pathParts[1]
    const type = rawType === 'tv' ? 'series' : rawType
    const tmdbId = Number.parseInt(rawId || parsed.searchParams.get('tmdbId') || parsed.searchParams.get('id') || '', 10)

    if ((type !== 'movie' && type !== 'series') || !Number.isFinite(tmdbId) || tmdbId <= 0) {
      return null
    }

    let source: SharedMediaTarget['source']
    const encodedSource = parsed.searchParams.get('source')
    if (encodedSource) {
      try {
        const normalized = encodedSource.replace(/-/g, '+').replace(/_/g, '/')
        const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
        const parsedSource = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'))
        if (
          parsedSource &&
          typeof parsedSource.title === 'string' &&
          typeof parsedSource.magnet === 'string' &&
          parsedSource.magnet.startsWith('magnet:')
        ) {
          source = {
            title: parsedSource.title,
            quality: typeof parsedSource.quality === 'string' ? parsedSource.quality : undefined,
            size: typeof parsedSource.size === 'string' ? parsedSource.size : undefined,
            magnet: parsedSource.magnet,
            seeds: typeof parsedSource.seeds === 'number' ? parsedSource.seeds : undefined,
            peers: typeof parsedSource.peers === 'number' ? parsedSource.peers : undefined,
            isHindi: Boolean(parsedSource.isHindi)
          }
        }
      } catch {
        source = undefined
      }
    }

    return { type, tmdbId, source }
  } catch {
    return null
  }
}

function dispatchSharedMediaTarget(target: SharedMediaTarget, mainWindow: BrowserWindow | null) {
  pendingSharedMediaTarget = target
  if (mainWindow && mainWindow.webContents && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send('open-shared-media', target)
  }
}

let pendingSharedCollectionTarget: any | null = null

function parseSharedCollectionUrl(rawUrl: string): any | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== `${APP_PROTOCOL}:`) return null
    if (parsed.hostname.toLowerCase() !== 'collection') return null
    const encoded = parsed.searchParams.get('data')
    if (!encoded) return null
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/')
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
    const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'))
    if (!payload || payload.app !== 'MyCinema' || payload.kind !== 'collection') return null
    if (!payload.collection || typeof payload.collection.name !== 'string') return null
    if (!Array.isArray(payload.snapshot)) return null
    return payload
  } catch {
    return null
  }
}

function dispatchSharedCollectionTarget(payload: any, mainWindow: BrowserWindow | null) {
  pendingSharedCollectionTarget = payload
  if (mainWindow && mainWindow.webContents && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send('open-shared-collection', payload)
  }
}

function handleCommandLine(argv: string[], mainWindow: BrowserWindow | null) {
  const sharedUrl = argv.find(arg => arg.startsWith(`${APP_PROTOCOL}://`))
  if (sharedUrl) {
    const target = parseSharedMediaUrl(sharedUrl)
    if (target) {
      dispatchSharedMediaTarget(target, mainWindow)
      return
    }
    const collectionPayload = parseSharedCollectionUrl(sharedUrl)
    if (collectionPayload) {
      dispatchSharedCollectionTarget(collectionPayload, mainWindow)
      return
    }
  }

  const filePath = argv.find(arg => 
    !arg.startsWith('--') && 
    arg !== process.execPath &&
    arg !== app.getAppPath() &&
    ['.mp4', '.mkv', '.avi', '.mov', '.webm'].includes(path.extname(arg).toLowerCase())
  );
  if (filePath) {
    const normalizedDir = path.normalize(path.dirname(filePath))
    allowedExternalDirs.add(normalizedDir)
    pendingExternalFilePath = filePath;
    if (mainWindow && mainWindow.webContents && !mainWindow.webContents.isLoading()) {
      mainWindow.webContents.send('open-external-file', filePath)
    }
  }
}

app.on('open-url', (event, url) => {
  event.preventDefault()
  const mainWindow = BrowserWindow.getAllWindows()[0] || null
  const target = parseSharedMediaUrl(url)
  if (target) {
    dispatchSharedMediaTarget(target, mainWindow)
  } else {
    const collectionPayload = parseSharedCollectionUrl(url)
    if (!collectionPayload) return
    dispatchSharedCollectionTarget(collectionPayload, mainWindow)
  }
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

const MAX_SEEK_PREVIEW_JOBS = 2
const seekPreviewJobs = new Map<string, Promise<string | null>>()

function getSeekPreviewCachePath(filePath: string, time: number): string | null {
  try {
    const normalizedPath = path.normalize(filePath)
    const stat = fs.statSync(normalizedPath)
    const cacheRoot = path.join(app.getPath('userData'), 'seek_previews')
    const cacheKey = crypto
      .createHash('sha1')
      .update(`${normalizedPath}:${stat.size}:${stat.mtimeMs}`)
      .digest('hex')
    const cacheDir = path.join(cacheRoot, cacheKey)
    const bucketTime = Math.max(0, Math.floor(time / 5) * 5)

    return path.join(cacheDir, `${bucketTime.toString().padStart(6, '0')}.jpg`)
  } catch {
    return null
  }
}

function generateSeekPreviewThumbnail(filePath: string, time: number): Promise<string | null> {
  const normalizedPath = path.normalize(filePath)
  const localPath = getSeekPreviewCachePath(normalizedPath, time)
  if (!localPath) return Promise.resolve(null)

  if (fs.existsSync(localPath)) {
    try {
      if (fs.statSync(localPath).size > 0) return Promise.resolve(localPath)
      fs.unlinkSync(localPath)
    } catch {
      return Promise.resolve(null)
    }
  }

  const existingJob = seekPreviewJobs.get(localPath)
  if (existingJob) return existingJob
  if (seekPreviewJobs.size >= MAX_SEEK_PREVIEW_JOBS) return Promise.resolve(null)

  const job = new Promise<string | null>((resolve) => {
    fs.mkdirSync(path.dirname(localPath), { recursive: true })
    const bucketTime = Math.max(0, Math.floor(time / 5) * 5)

    ffmpeg(normalizedPath)
      .seekInput(bucketTime)
      .frames(1)
      .videoFilters('scale=-2:144')
      .outputOptions(['-q:v 10'])
      .output(localPath)
      .on('end', () => {
        try {
          if (fs.existsSync(localPath) && fs.statSync(localPath).size > 0) {
            resolve(localPath)
            return
          }
        } catch {}
        resolve(null)
      })
      .on('error', (err) => {
        console.warn(`[FFMPEG] Seek preview thumbnail failed: ${err.message}`)
        try {
          if (fs.existsSync(localPath) && fs.statSync(localPath).size === 0) fs.unlinkSync(localPath)
        } catch {}
        resolve(null)
      })
      .run()
  }).finally(() => {
    seekPreviewJobs.delete(localPath)
  })

  seekPreviewJobs.set(localPath, job)
  return job
}

type BackupImportSummary = {
  imported: boolean
  canceled?: boolean
  filePath?: string
  foldersAdded: number
  foldersScanned: number
  foldersMissing: number
  externalWatchlistImported: number
  localWatchlistRestored: number
  favoritesRestored: number
  streamProgressRestored: number
  followedSeriesRestored: number
  followedMoviesRestored?: number
  focusTubeCategoriesRestored?: number
  focusTubeChannelsRestored?: number
}

const BACKUP_FORMAT = 'mycinema.backup'
const BACKUP_VERSION = 1

function getBackupDefaultPath(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return join(app.getPath('documents'), `mycinema-backup-${stamp}.json`)
}

function parseBackupFile(filePath: string): any {
  const raw = fs.readFileSync(filePath, 'utf8')
  let parsed: any
  try {
    parsed = JSON.parse(raw)
  } catch (err: any) {
    throw new Error(`Corrupted backup file: ${err?.message || 'Invalid JSON format'}`)
  }

  if (
    !parsed ||
    parsed.app !== 'MyCinema' ||
    parsed.format !== BACKUP_FORMAT ||
    typeof parsed.version !== 'number' ||
    !parsed.data
  ) {
    throw new Error('Selected file is not a valid MyCinema backup.')
  }

  return parsed
}



// File dialogs MUST be parented to the app window. An ownerless dialog on
// Windows opens behind the app, forcing users to hunt it via the taskbar.
const getDialogParentWindow = (): BrowserWindow | undefined =>
  BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]

const showAppOpenDialog = (options: any) => {
  const parent = getDialogParentWindow()
  return parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options)
}

const showAppSaveDialog = (options: any) => {
  const parent = getDialogParentWindow()
  return parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options)
}

// Focus Tube poll cadence. Hoisted so before-quit can clear it; created in
// app.whenReady() once the database is up.
let focusTubePollTimer: NodeJS.Timeout | null = null

// ─── Active Popup Windows Registry & Notification Banner ────────────────────
const activePopupWindows = new Set<BrowserWindow>()

function getDownloadAddedBannerScript(fileName: string, isPopup: boolean): string {
  const safeName = JSON.stringify(fileName || 'Download')
  const safeCaption = JSON.stringify(
    isPopup
      ? 'Downloading in background • Safe to close window'
      : 'Downloading in background • Check the Downloads tab'
  )
  return `
    (() => {
      try {
        const fileName = ${safeName};
        const caption = ${safeCaption};
        const render = () => {
          if (!document.body) {
            setTimeout(render, 80);
            return;
          }
          let banner = document.getElementById('mycinema-added-banner');
          if (!banner) {
            banner = document.createElement('div');
            banner.id = 'mycinema-added-banner';
            Object.assign(banner.style, {
              position: 'fixed',
              top: '24px',
              left: '50%',
              transform: 'translateX(-50%) translateY(-10px)',
              zIndex: '2147483647',
              padding: '14px 24px',
              backgroundColor: 'rgba(15, 23, 42, 0.95)',
              backdropFilter: 'blur(16px)',
              webkitBackdropFilter: 'blur(16px)',
              border: '1px solid #06b6d4',
              borderRadius: '16px',
              color: '#ffffff',
              boxShadow: '0 12px 36px rgba(0, 0, 0, 0.75), 0 0 24px rgba(6, 182, 212, 0.3)',
              display: 'flex',
              alignItems: 'center',
              gap: '14px',
              fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
              pointerEvents: 'none',
              transition: 'opacity 0.3s ease, transform 0.3s cubic-bezier(0.16, 1, 0.3, 1)',
              opacity: '0',
              maxWidth: '90vw'
            });
            document.body.appendChild(banner);
            requestAnimationFrame(() => {
              if (banner) {
                banner.style.opacity = '1';
                banner.style.transform = 'translateX(-50%) translateY(0)';
              }
            });
          } else {
            banner.style.opacity = '1';
            banner.style.transform = 'translateX(-50%) translateY(0)';
          }
          banner.innerHTML = \`
            <div style="width:36px;height:36px;border-radius:50%;background:rgba(6,182,212,0.2);display:flex;align-items:center;justify-content:center;color:#22d3ee;font-size:18px;flex-shrink:0;">📥</div>
            <div style="min-width:0;">
              <div style="font-size:13px;font-weight:700;color:#22d3ee;letter-spacing:0.02em;">Added to MyCinema Downloads!</div>
              <div id="mycinema-added-banner-name" style="font-size:11px;color:#cbd5e1;margin-top:2px;max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></div>
              <div style="font-size:10px;color:#94a3b8;margin-top:3px;">\${caption}</div>
            </div>
          \`;
          const nameEl = document.getElementById('mycinema-added-banner-name');
          if (nameEl) {
            nameEl.textContent = fileName;
          }
          if (banner.__dismissTimer) clearTimeout(banner.__dismissTimer);
          banner.__dismissTimer = setTimeout(() => {
            if (banner && banner.parentNode) {
              banner.style.opacity = '0';
              banner.style.transform = 'translateX(-50%) translateY(-10px)';
              setTimeout(() => {
                if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
              }, 350);
            }
          }, 7000);
        };
        render();
      } catch (e) {
        console.error('[MyCinema Banner] Render error:', e);
      }
    })();
  `
}

function notifyDownloadAdded(fileName: string, triggeringWc?: Electron.WebContents | null): void {
  // Only inject the in-page download banner into popup browser windows (not into the main React UI)
  for (const win of activePopupWindows) {
    if (win.isDestroyed()) continue
    const script = getDownloadAddedBannerScript(fileName, true)
    try {
      win.webContents.executeJavaScript(script).catch(() => {})
    } catch {}
  }

  if (triggeringWc && !triggeringWc.isDestroyed()) {
    const ownerWin = BrowserWindow.fromWebContents(triggeringWc)
    if (ownerWin && activePopupWindows.has(ownerWin)) {
      try {
        triggeringWc.executeJavaScript(getDownloadAddedBannerScript(fileName, true)).catch(() => {})
      } catch {}
    }
  }
}

function getWebContentsDownloadContext(webContents?: Electron.WebContents | null): {
  pageTitle?: string
  referrer?: string
  popupContext?: PopupMediaContext
} {
  if (!webContents || webContents.isDestroyed()) return {}
  let pageTitle: string | undefined
  let referrer: string | undefined
  try {
    pageTitle = webContents.getTitle() || undefined
  } catch {}
  try {
    referrer = webContents.getURL() || undefined
  } catch {}
  return {
    pageTitle,
    referrer,
    popupContext: popupDownloadContextMap.get(webContents.id)
  }
}

function routeSessionWillDownload(
  sourceTag: string,
  item: Electron.DownloadItem,
  webContents?: Electron.WebContents | null
): void {
  const downloadUrl = item.getURL()
  const urlChain = typeof item.getURLChain === 'function' ? item.getURLChain() : [downloadUrl]
  const fileName = item.getFilename()
  const mimeType = typeof item.getMimeType === 'function' ? item.getMimeType() : undefined
  const totalBytes = item.getTotalBytes()
  const ctx = getWebContentsDownloadContext(webContents)

  item.cancel()
  console.log(`[${sourceTag}] Intercepted "${fileName}" (${mimeType || 'unknown mime'}), routing to MyCinema Downloads: ${downloadUrl}`)

  handleStartHttpDownload({
    url: downloadUrl,
    urlChain,
    fileName,
    mimeType,
    totalBytes,
    triggeringWc: webContents,
    pageTitle: ctx.pageTitle,
    referrer: ctx.referrer,
    popupContext: ctx.popupContext
  }).catch(err => {
    console.error(`[${sourceTag}] Failed to start HTTP download:`, err)
  })
}

function handlePopupMagnetDownload(magnetUrl: string, webContents?: Electron.WebContents | null): void {
  const ctx = getWebContentsDownloadContext(webContents)
  const magnetName = getMagnetDisplayName(magnetUrl)
  const parsedMagnet = magnetName ? parseTorrentTitle(magnetName) : null
  const contextTitle =
    (ctx.popupContext?.lastContentTitle && parseTorrentTitle(ctx.popupContext.lastContentTitle).cleanTitle) ||
    ctx.popupContext?.initialTitle ||
    (ctx.pageTitle && parseTorrentTitle(ctx.pageTitle).cleanTitle)

  const resolvedTitle =
    parsedMagnet && !isGenericMediaTitle(parsedMagnet.cleanTitle)
      ? parsedMagnet.cleanTitle
      : (!isGenericMediaTitle(contextTitle) ? contextTitle : undefined)

  const tmdbId =
    ctx.popupContext?.tmdbId &&
    resolvedTitle &&
    ctx.popupContext.initialTitle &&
    titlesLikelyReferToSameWork(resolvedTitle, ctx.popupContext.initialTitle)
      ? ctx.popupContext.tmdbId
      : undefined

  const bannerName = magnetName && !isGenericMediaTitle(magnetName) ? magnetName : (resolvedTitle || 'Torrent Download')
  notifyDownloadAdded(bannerName, webContents)

  const inferredSeason = parsedMagnet?.season
  const inferredMedia = (inferredSeason != null || parsedMagnet?.episode != null)
    ? { mediaType: 'series' as const, season: inferredSeason, episode: parsedMagnet?.episode }
    : (tmdbId && ctx.popupContext?.mediaType ? { mediaType: ctx.popupContext.mediaType } : undefined)

  void handleStartTorrentDownload(magnetUrl, resolvedTitle, tmdbId, magnetName || resolvedTitle, inferredMedia).then(() => {
    notifyDownloadAdded(bannerName, webContents)
  })
}

app.whenReady().then(() => {
  // Configure Chromium DNS-over-HTTPS (DoH) with Google & Cloudflare to bypass ISP blocks on download portals
  try {
    app.configureHostResolver({
      enableBuiltInResolver: true,
      secureDnsMode: 'automatic',
      secureDnsServers: [
        'https://dns.google/dns-query',
        'https://cloudflare-dns.com/dns-query'
      ]
    })
  } catch (e) {
    console.warn('[Main] Host resolver DoH setup failed:', e)
  }

  // Pre-warm download site mirrors in background so button clicks on detail screen are always instant
  setTimeout(() => {
    downloadSites.prewarmDownloadSites().catch(() => {})
  }, 2500)

  // Purge any stale temporary stream folders left over from previous ungraceful exits
  purgeStaleTempStreamFolder()

  // Register media protocol
  registerMediaProtocol()
  registerSubtitleProtocol()
  registerAudioProtocol()
  setupYoutubeEmbedHeaders()
  mpvPlayerManager = new MpvPlayerManager({
    getMainWindow,
    preloadPath: join(__dirname, '../preload/index.js'),
    iconPath: appIconPath,
    isSafeFilePath,
    getPreparedTorrentFile,
    resolveTorrentExternalAudio: resolveTorrentAudioSource,
    parseRangeHeader,
    getContentTypeForPath,
    getTorrentStreamIdFromPath,
    getTorrentStreamFileIndexFromPath,
    getInitialResumeSeconds: (video: any) => {
      try {
        const explicit = Math.max(0, Number(video?.resumeFrom) || 0)
        if (explicit > 0) return explicit
        if (video?.id > 0) {
          const row = db.getVideoProgress(video.id) as { last_watched_time?: number; completed?: number | boolean } | null
          if (row && !row.completed && Number(row.last_watched_time) > 0) {
            return Number(row.last_watched_time)
          }
        }
      } catch {
        // Ignore progress lookup errors
      }
      return 0
    }
  })
  db.initDb()
  collections.initCollections()
  focusTube.initFocusTube()
  browserManager = new BrowserManager({
    getMainWindow,
    routeSessionWillDownload,
    handlePopupMagnetDownload,
    startHttpDownload: handleStartHttpDownload,
    openWebPopupFallback: (url, title, autoSearch, mediaContext) =>
      Promise.resolve(openStandaloneWebPopup(getMainWindow(), url, title, autoSearch, mediaContext)),
    setPopupDownloadContext: (wcId, ctx) => {
      if (ctx) popupDownloadContextMap.set(wcId, ctx)
      else popupDownloadContextMap.delete(wcId)
    },
    isTrustedPopupDestination,
    antiAdScript: POPUP_ANTI_AD_SCRIPT,
    autoSearchScript: POPUP_AUTO_SEARCH_FN,
    getLocalVideos: () => {
      try { return db.getVideos() } catch { return [] }
    },
    getWatchlist: () => {
      try { return db.getWatchlist() } catch { return [] }
    },
    searchTmdb: async (query: string) => {
      try { return await tmdb.searchTMDB(query) } catch { return [] }
    },
    getTmdbMetadata: async (params) => {
      try {
        return await tmdb.fetchTmdbMetadata(0, params.title || '', params.type, params.year ?? undefined, params.tmdbId ?? undefined)
      } catch {
        return null
      }
    }
  })
  try {
    const { migrated } = collections.migrateWatchlistCategoriesToCollections()
    if (migrated.length > 0) console.log(`[Collections] Migrated watchlist lists to collections: ${migrated.join(', ')}`)
    const retired = collections.retireSmartCollections()
    if (retired.converted.length > 0 || retired.deleted.length > 0) {
      console.log(`[Collections] Retired smart collections — kept: ${retired.converted.join(', ') || 'none'}, removed empty: ${retired.deleted.join(', ') || 'none'}`)
    }
  } catch (err) {
    console.error('[Collections] Watchlist migration failed:', err)
  }
  electronApp.setAppUserModelId('com.electron')

  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient(APP_PROTOCOL, process.execPath, [path.resolve(process.argv[1])])
  } else {
    app.setAsDefaultProtocolClient(APP_PROTOCOL)
  }

  // Attach default session download handler to catch file downloads from any window
  if (!(session.defaultSession as any).__downloadHandlerAttached) {
    (session.defaultSession as any).__downloadHandlerAttached = true
    session.defaultSession.on('will-download', (_event, item, webContents) => {
      routeSessionWillDownload('DefaultSession Download', item, webContents)
    })
  }

  // Attach file-system watchers for all already-saved folders
  const savedFolders = db.getFolders() as any[]
  savedFolders.forEach(f => attachFolderWatcher(f.path))
  try {
    const downloadFolder = getDownloadPath()
    if (downloadFolder && fs.existsSync(downloadFolder)) {
      attachFolderWatcher(downloadFolder)
    }
  } catch (err) {
    console.warn('[Watcher] Failed to watch download folder:', err)
  }

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  createWindow()

  // Focus Tube polls only while the user has the feature switched on. Its tables
  // are always created (see focusTube.initFocusTube) so that turning the feature
  // off and on again never loses categories, subscriptions or watch progress.
  startFocusTubePolling()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  clearAutoUpdaterTimers()
  if (concurrencyEnforceTimer) {
    clearInterval(concurrencyEnforceTimer)
    concurrencyEnforceTimer = null
  }
  try { mpvPlayerManager?.dispose() } catch {}
  try { closeFtPip() } catch {}
  folderWatchers.forEach(w => w.close())
  folderWatchers.clear()
  stopFocusTubePolling()
  // Gracefully pause any active HTTP downloads so .part files flush cleanly
  try { httpDownloader.pauseAllActiveHttpDownloads() } catch {}
  // Gracefully destroy all active torrents
  torrentProgressIntervals.forEach(interval => clearInterval(interval))
  torrentProgressIntervals.clear()
  activeTorrents.forEach(t => { try { t.destroy() } catch {} })
  activeTorrents.clear()
  pausedTorrentIds.clear()
  cleanupAllTempStreams()
  for (const controller of activeExtractionControllers.values()) {
    try { controller.abort() } catch {}
  }
  activeExtractionControllers.clear()
  pendingExtractionIds.clear()
  cleanupStaleExtractionStagingDirs(getDownloadPath())
  if (webtorrentClient) { try { webtorrentClient.destroy() } catch {} }
  // Last-resort synchronous sweep: async cleanup may not have finished by the
  // time Node exits, so forcibly delete any surviving temp stream folders now.
  forceSyncPurgeTempStreamFolder()
})

app.on('will-quit', () => {
  try { db.getRawDb().close() } catch {}
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// IPC Handlers
ipcMain.on('log-to-main', (_event, message) => {
  const timestamp = new Date().toLocaleTimeString();
  console.log(`[Renderer Log][${timestamp}] ${message}`);
})

let mpvPlayerManager: MpvPlayerManager | null = null

function resolveTargetWindowForSender(sender: Electron.WebContents): BrowserWindow | null {
  if (mpvPlayerManager?.isOverlayWebContents(sender)) {
    return getMainWindow()
  }
  return BrowserWindow.fromWebContents(sender)
}

ipcMain.handle('window-minimize', (event) => {
  resolveTargetWindowForSender(event.sender)?.minimize()
})

ipcMain.handle('window-restore', (event, opts?: { enterFullscreen?: boolean }) => {
  const win = resolveTargetWindowForSender(event.sender)
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  // Enforce fullscreen after the restore settles: issuing setFullScreen
  // while the window is still minimized gets dropped on Windows.
  if (opts?.enterFullscreen && !win.isFullScreen()) {
    setTimeout(() => {
      if (!win.isDestroyed() && !win.isFullScreen()) win.setFullScreen(true)
    }, 200)
  }
})

ipcMain.handle('window-toggle-fullscreen', (event) => {
  const win = resolveTargetWindowForSender(event.sender)
  if (!win) return false

  const nextState = !win.isFullScreen()
  win.setFullScreen(nextState)
  if (nextState) {
    win.focus()
  }
  return nextState
})

ipcMain.handle('window-is-fullscreen', (event) => {
  return resolveTargetWindowForSender(event.sender)?.isFullScreen() ?? false
})

ipcMain.handle('window-close', (event) => {
  resolveTargetWindowForSender(event.sender)?.close()
})

// PiP companion: Windows taskbar thumbnail buttons (-10s / play-pause /
// +10s) shown while the overlay PiP window floats and the app is minimized.
// Icons arrive as dataURLs generated by the renderer (no asset files needed).
ipcMain.handle('pip-thumbar-update', (event, payload?: { isPlaying?: boolean; icons?: { play?: string; pause?: string; back?: string; fwd?: string } }) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    const { nativeImage } = require('electron')
    const toImage = (dataUrl?: string) => {
      try {
        return dataUrl ? nativeImage.createFromDataURL(dataUrl) : null
      } catch (err) {
        return null
      }
    }
    const isPlaying = !!payload?.isPlaying
    const icons = payload?.icons || {}
    const sendCmd = (cmd: string) => {
      try { win.webContents.send('thumbar-command', cmd) } catch (err) { /* ignore */ }
    }
    const buttons: any[] = []
    const backIcon = toImage(icons.back)
    if (backIcon && !backIcon.isEmpty()) {
      buttons.push({ tooltip: 'Back 10 seconds', icon: backIcon, click: () => sendCmd('seek-back') })
    }
    const playPauseIcon = toImage(isPlaying ? icons.pause : icons.play)
    if (playPauseIcon && !playPauseIcon.isEmpty()) {
      buttons.push({ tooltip: isPlaying ? 'Pause' : 'Play', icon: playPauseIcon, click: () => sendCmd('toggle-play') })
    }
    const fwdIcon = toImage(icons.fwd)
    if (fwdIcon && !fwdIcon.isEmpty()) {
      buttons.push({ tooltip: 'Forward 10 seconds', icon: fwdIcon, click: () => sendCmd('seek-forward') })
    }
    win.setThumbarButtons(buttons)
  } catch (err) {
    // Taskbar buttons are Windows-only niceties — never break playback.
  }
})

ipcMain.handle('pip-thumbar-clear', (event) => {
  try {
    BrowserWindow.fromWebContents(event.sender)?.setThumbarButtons([])
  } catch (err) { /* ignore */ }
})

// ─── Focus Tube Picture-in-Picture Window ──────────────────────────────────────
let ftPipWindow: BrowserWindow | null = null
let currentFtPipPayload: any = null
let lastFtPipState: { videoId?: string; currentTime?: number; isPlaying?: boolean } = {}
let lastFtPipBounds: { x?: number; y?: number; width: number; height: number } | null = null

function getMainWindow(): BrowserWindow | null {
  return BrowserWindow.getAllWindows().find((w) => w !== ftPipWindow && !mpvPlayerManager?.isOwnedWindow(w)) || null
}

function openFtPip(payload: any): boolean {
  currentFtPipPayload = payload
  if (payload) {
    lastFtPipState = {
      videoId: payload.video?.videoId,
      currentTime: payload.currentTime,
      isPlaying: payload.isPlaying
    }
  }

  if (ftPipWindow && !ftPipWindow.isDestroyed()) {
    ftPipWindow.webContents.send('ft-pip-init', payload)
    ftPipWindow.show()
    ftPipWindow.focus()
    return true
  }

  const primaryDisplay = screen.getPrimaryDisplay()
  const { width: screenWidth, height: screenHeight, x: displayX, y: displayY } = primaryDisplay.workArea

  const defaultWidth = 360
  const defaultHeight = 203
  const width = Math.min(Math.max(lastFtPipBounds?.width || defaultWidth, 260), screenWidth)
  const height = lastFtPipBounds?.height ? Math.round(lastFtPipBounds.height) : Math.round(width * 9 / 16)
  const x = lastFtPipBounds?.x ?? (displayX + screenWidth - width - 20)
  const y = lastFtPipBounds?.y ?? (displayY + screenHeight - height - 20)

  ftPipWindow = new BrowserWindow({
    width,
    height,
    x,
    y,
    minWidth: 260,
    minHeight: 146,
    maxWidth: 960,
    maxHeight: 540,
    alwaysOnTop: true,
    frame: false,
    resizable: true,
    show: false,
    backgroundColor: '#0a0a0a',
    title: 'Focus Tube Mini Player',
    skipTaskbar: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      webSecurity: true,
      backgroundThrottling: false
    }
  })

  // Float over ALL windows, including fullscreen windows and other apps
  ftPipWindow.setAspectRatio(16 / 9)
  ftPipWindow.setAlwaysOnTop(true, 'screen-saver')
  if (typeof (ftPipWindow as any).setVisibleOnAllWorkspaces === 'function') {
    (ftPipWindow as any).setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  ftPipWindow.on('moved', () => {
    if (ftPipWindow && !ftPipWindow.isDestroyed()) {
      const b = ftPipWindow.getBounds()
      lastFtPipBounds = { x: b.x, y: b.y, width: b.width, height: b.height }
    }
  })

  ftPipWindow.on('resize', () => {
    if (ftPipWindow && !ftPipWindow.isDestroyed()) {
      const b = ftPipWindow.getBounds()
      lastFtPipBounds = { x: b.x, y: b.y, width: b.width, height: b.height }
    }
  })

  ftPipWindow.webContents.setWindowOpenHandler((details) => {
    if (details.url.startsWith('https://') || details.url.startsWith('http://')) {
      shell.openExternal(details.url)
    }
    return { action: 'deny' }
  })

  ftPipWindow.webContents.on('will-navigate', (event, navUrl) => {
    if (!navUrl.includes('#ft-pip') && !navUrl.includes('pip=focustube')) {
      event.preventDefault()
      if (navUrl.startsWith('http://') || navUrl.startsWith('https://')) {
        shell.openExternal(navUrl)
      }
    }
  })

  ftPipWindow.webContents.on('did-finish-load', () => {
    if (ftPipWindow && !ftPipWindow.isDestroyed()) {
      ftPipWindow.show()
      if (currentFtPipPayload) {
        ftPipWindow.webContents.send('ft-pip-init', currentFtPipPayload)
      }
    }
  })

  ftPipWindow.on('closed', () => {
    if (!isRestoringFtPip) {
      const mainWin = getMainWindow()
      if (mainWin && !mainWin.isDestroyed()) {
        mainWin.webContents.send('ft-pip-closed', {
          ...lastFtPipState,
          isPlaying: false,
          restoreRequested: false
        })
      }
    }
    ftPipWindow = null
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    ftPipWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#ft-pip`)
  } else {
    ftPipWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'ft-pip' })
  }

  return true
}

let isRestoringFtPip = false

function closeFtPip(): void {
  if (ftPipWindow && !ftPipWindow.isDestroyed()) {
    ftPipWindow.close()
  }
}

function restoreFromFtPip(pipState?: any): void {
  isRestoringFtPip = true
  const mainWin = getMainWindow()
  if (mainWin && !mainWin.isDestroyed()) {
    if (mainWin.isMinimized()) mainWin.restore()
    if (!mainWin.isVisible()) mainWin.show()
    mainWin.setAlwaysOnTop(true)
    mainWin.show()
    mainWin.focus()
    mainWin.setAlwaysOnTop(false)

    const mergedState = { ...lastFtPipState, ...(pipState || {}), restoreRequested: true }
    mainWin.webContents.send('ft-pip-closed', mergedState)
  }
  closeFtPip()
  setTimeout(() => {
    isRestoringFtPip = false
  }, 600)
}

ipcMain.handle('ft-open-pip', (_event, payload: any) => {
  return openFtPip(payload)
})

ipcMain.handle('ft-close-pip', () => {
  if (lastFtPipState) {
    lastFtPipState.isPlaying = false
  }
  closeFtPip()
})

ipcMain.handle('ft-restore-pip', (_event, payload?: any) => {
  restoreFromFtPip(payload)
})

ipcMain.handle('ft-get-pip-state', () => {
  return currentFtPipPayload
})

ipcMain.handle('ft-sync-pip-state', (_event, state: any) => {
  if (state) {
    lastFtPipState = { ...lastFtPipState, ...state }
    if (state.videoId && Number(state.currentTime) > 3) {
      try {
        focusTube.updateVideoProgress(state.videoId, Number(state.currentTime))
      } catch {}
    }
    const mainWin = getMainWindow()
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.webContents.send('ft-pip-synced', state)
    }
  }
})


// Types the query into the page's own search box and submits it — for JS-only
// (SPA) sites whose URL query params are ignored. Runs on first load only,
// retried a few times while the app hydrates. Harmless on pages that already
// show server-side results (same query, same page).
const POPUP_AUTO_SEARCH_FN = `(() => {
  try {
    const q = %%QUERY%%;
    const input = document.querySelector('input[placeholder*="earch" i], input[type="search"], input[name="s"], input[aria-label*="earch" i]');
    if (!input) return 'no-input';
    if (input.value === q && input.dataset.mycinemaSearched === '1') return 'already';
    input.focus();
    const proto = (window.HTMLInputElement && window.HTMLInputElement.prototype) || Object.getPrototypeOf(input);
    const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value') && Object.getOwnPropertyDescriptor(proto, 'value').set;
    if (setter) setter.call(input, q); else input.value = q;
    input.dataset.mycinemaSearched = '1';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const form = input.closest('form');
    if (form) { if (form.requestSubmit) form.requestSubmit(); else form.submit(); return 'form-submitted'; }
    ['keydown', 'keypress', 'keyup'].forEach(t => input.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })));
    const btn = (input.parentElement && input.parentElement.querySelector('button')) || document.querySelector('button[type="submit"]');
    if (btn) btn.click();
    return 'submitted';
  } catch (e) { return 'error'; }
})()`;

function schedulePopupAutoSearch(popup: BrowserWindow, query: string): void {
  const script = POPUP_AUTO_SEARCH_FN.replace('%%QUERY%%', JSON.stringify(query))
  let settled = false
  const attempt = () => {
    if (settled || popup.isDestroyed()) return
    popup.webContents.executeJavaScript(script, true)
      .then(result => {
        if (result === 'submitted' || result === 'form-submitted' || result === 'already') {
          settled = true
        }
      })
      .catch(() => {})
  }
  popup.webContents.once('did-finish-load', () => {
    for (const delay of [800, 2500, 4500]) {
      setTimeout(attempt, delay)
    }
  })
}

const POPUP_ANTI_AD_SCRIPT = `(() => {
  try {
    if (window.__mycinema_anti_ad_installed) return;
    window.__mycinema_anti_ad_installed = true;

    // 1. Defuse popunder window.open spawners & intercept magnet window.open
    const _origOpen = window.open;
    window.open = function(url, target, features) {
      if (!url) return null;
      try {
        const strUrl = String(url).trim();
        if (strUrl.toLowerCase().startsWith('magnet:')) {
          window.location.href = 'mycinema-action://magnet?url=' + encodeURIComponent(strUrl);
          return null;
        }
        const u = new URL(strUrl, window.location.href);
        const host = u.hostname.toLowerCase().replace(/^www\\./, '');
        // Block if popunder geometry is specified (ad popunder fingerprint)
        if (features && /width=|height=|top=|left=|toolbar=|menubar=/i.test(features)) {
          console.warn('[MyCinema AdBlock] Blocked window.open popunder features:', features, url);
          return null;
        }
        // Block explicit ad/tracker domains BEFORE checking permissive download host keywords.
        if (/\b(ad|ads|popunder|popup|adserver|doubleclick|googlesyndication|propeller|propush|onclick|bonuscaf)\b/i.test(host)) {
          console.warn('[MyCinema AdBlock] Blocked window.open ad keyword domain:', host);
          return null;
        }
        // Block if host looks like an ad / tracker rotator domain, but allow trusted download & mediator domains
        const isTrustedHost = /hub|drive|cloud|stream|movie|kat|movies4u|m4u|rockybhai|greenmotors|hblinks|gamerxyt|cryptonewz|fast|storage|drain|file/i.test(host);
        if (!isTrustedHost && /\b(ad|ads|pop|bet|affiliate|promo|banner|bonus)\b/i.test(host)) {
          console.warn('[MyCinema AdBlock] Blocked window.open ad domain:', host);
          return null;
        }
        // Legitimate URL (download host, file host, etc.) — let Electron's
        // setWindowOpenHandler receive it so it can navigate the popup in-place.
        return _origOpen.call(window, url, target || '_self', features);
      } catch (e) {
        return null;
      }
    };

    // 2. Prevent malicious back-button hijacking (e.g. bonuscaf onpopstate)
    try {
      window.onpopstate = null;
      Object.defineProperty(window, 'onpopstate', {
        get: () => null,
        set: () => {
          console.warn('[MyCinema AdBlock] Prevented onpopstate back-button hijack attempt');
        },
        configurable: true
      });
    } catch (e) {}

    // 2b. Neutralize anti-adblock bait probes (e.g. movies4u bait.offsetWidth check)
    try {
      const _origGetComputedStyle = window.getComputedStyle;
      window.getComputedStyle = function(el, pseudo) {
        if (el && el.className && typeof el.className === 'string' && el.className.includes('adsbox')) {
          return { display: 'block', visibility: 'visible', opacity: '1', width: '300px', height: '250px' };
        }
        return _origGetComputedStyle.call(window, el, pseudo);
      };
      const origOffsetW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
      const origOffsetH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
      Object.defineProperty(HTMLDivElement.prototype, 'offsetWidth', {
        get() {
          if (this.className && typeof this.className === 'string' && this.className.includes('adsbox')) return 300;
          return origOffsetW ? origOffsetW.get.call(this) : (this.clientWidth || 300);
        },
        configurable: true
      });
      Object.defineProperty(HTMLDivElement.prototype, 'offsetHeight', {
        get() {
          if (this.className && typeof this.className === 'string' && this.className.includes('adsbox')) return 250;
          return origOffsetH ? origOffsetH.get.call(this) : (this.clientHeight || 250);
        },
        configurable: true
      });
    } catch (e) {}

    // 3. Intercept clicks on magnet links anywhere on the page
    document.addEventListener('click', (e) => {
      try {
        const anchor = e.target && e.target.closest ? e.target.closest('a') : null;
        if (!anchor) return;
        const href = anchor.getAttribute('href') || anchor.href || '';
        if (typeof href === 'string' && href.trim().toLowerCase().startsWith('magnet:')) {
          e.preventDefault();
          e.stopPropagation();
          window.location.href = 'mycinema-action://magnet?url=' + encodeURIComponent(href.trim());
        }
      } catch (err) {}
    }, true);

    // 3. Remove transparent / full-screen clickjack overlays and ad banners
    const defuseOverlays = () => {
      try {
        const winW = window.innerWidth;
        const winH = window.innerHeight;
        const adSelectors = [
          '#bb-overlay-x7m4q2', '.bb-overlay-x7m4q2',
          '#banner-container', '.banner-container',
          '.popunder', '#popunder', '[id*="popunder"]',
          '.ad-banner', '.ads-banner', '.advertisement',
          '[id*="inpage-push"]', '[class*="inpage-push"]',
          '[id*="social-bar"]', '[class*="social-bar"]',
          '[id*="ipush"]', '[class*="ipush"]',
          '[data-zone]', '[data-ad-zone]',
          'iframe[src*="agl002"]', 'iframe[src*="ads"]',
          'iframe[src*="highperformanceformat"]', 'iframe[src*="effectivegatecpm"]',
          'iframe[src*="profitablecpmrate"]', 'iframe[src*="topcreativeformat"]',
          'iframe[src*="magsrv"]', 'iframe[src*="realsrv"]', 'iframe[src*="exdynsrv"]',
          'iframe[src*="tsyndicate"]', 'iframe[src*="acscdn"]',
          'a[href*="bonuscaf"]', 'a[href*="adsboosters"]',
          '[class*="code-block"]', '[class*="ai-viewport"]'
        ];
        document.querySelectorAll(adSelectors.join(',')).forEach(el => {
          try { el.remove(); } catch (e) {}
        });

        // Defuse anti-adblock warnings and unhide download links (e.g. Movies4u .warn-box)
        document.querySelectorAll('.warn-box, .warn-box-inner, .open-chrome').forEach(el => {
          try {
            el.classList.add('hide-popup');
            el.style.setProperty('display', 'none', 'important');
          } catch (e) {}
        });
        document.querySelectorAll('.download-links-div, .watch-links-div').forEach(el => {
          try {
            el.style.setProperty('display', 'block', 'important');
            el.style.setProperty('visibility', 'visible', 'important');
            el.style.setProperty('opacity', '1', 'important');
          } catch (e) {}
        });

        // Scan for invisible full-page clickjack overlays AND floating corner in-page push popup ads
        const adTextRe = /operagx|opera\\s*gx|free\\s*download|download\\s*now|डाउनलोड\\s*करें|install\\s*now|update\\s*required|allow\\s*notifications|click\\s*allow|sponsored|in-?page\\s*push/i;
        const adHostRe = /bonuscaf|adsboosters|agl002|moraeirrupt|onclickalgo|onclickmega|deloplen|propeller|propush|notix|adsterra|monetag|highperformanceformat|profitablegatecpm|profitablecpmrate|effectivegatecpm|topcreativeformat|magsrv|realsrv|exdynsrv|tsyndicate|acscdn|zoneid=|clickid=/i;
        const elements = document.querySelectorAll('body > div, body > aside, body > section, body > iframe, body > a, body > span, [style*="z-index"], [style*="position: fixed"], [style*="position:fixed"]');
        for (const el of elements) {
          if (el.id === 'mycinema-back-btn' || el.id === 'mycinema-popup-toolbar' || el.id === 'mycinema-download-hud' || el.id === 'mycinema-added-banner') continue;
          if (el.id === 'movie_player' || (el.querySelector && el.querySelector('video'))) continue;
          const style = window.getComputedStyle(el);
          if (style.position === 'fixed' || style.position === 'absolute') {
            const z = parseInt(style.zIndex, 10) || 0;
            if (z >= 500) {
              const rect = el.getBoundingClientRect();
              const w = rect.width || el.offsetWidth;
              const h = rect.height || el.offsetHeight;
              if (w > winW * 0.7 && h > winH * 0.7) {
                const op = parseFloat(style.opacity);
                const bg = style.backgroundColor;
                if (op < 0.1 || bg === 'transparent' || bg.includes('rgba(0, 0, 0, 0)')) {
                  console.warn('[MyCinema AdBlock] Removed invisible clickjack overlay');
                  el.remove();
                  continue;
                }
              }
              if (style.position === 'fixed' && z >= 99999 && w >= 120 && w <= 560 && h >= 50 && h <= 480) {
                const nearCorner =
                  (winW - rect.right <= 80 || rect.left <= 80) &&
                  (rect.top <= 120 || winH - rect.bottom <= 120);
                if (nearCorner) {
                  const hasAdIframe = el.tagName === 'IFRAME' || Boolean(el.querySelector && el.querySelector('iframe'));
                  const text = (el.textContent || '').trim();
                  let hasAdLink = false;
                  if (el.querySelectorAll) {
                    for (const a of el.querySelectorAll('a[href]')) {
                      if (adHostRe.test(a.getAttribute('href') || '')) { hasAdLink = true; break; }
                    }
                  }
                  if (z >= 2147483000 || el.shadowRoot || hasAdIframe || hasAdLink || (text && adTextRe.test(text))) {
                    console.warn('[MyCinema AdBlock] Removed floating in-page push popup ad');
                    el.remove();
                  }
                }
              }
            }
          }
        }
      } catch (e) {}
    };

    defuseOverlays();
    if (window.__mycinemaDefuseInterval) clearInterval(window.__mycinemaDefuseInterval);
    window.__mycinemaDefuseInterval = setInterval(defuseOverlays, 2500);
  } catch (e) {}
})()`;

const TRUSTED_DOWNLOAD_DOMAINS = [
  // HDHub4u ecosystem (mirrors, mediator pages, link generators, storage)
  'hdhub',
  'hub4u',
  '4khdhub',
  'greenmotors',
  'hblinks',
  'hubdrive',
  'hubcdn',
  'hubcloud',
  'gamerxyt',
  'cryptonewz',
  'hdstream4u',
  'vidaraa',
  'snvhost',

  // KatmovieHD ecosystem
  'katmovie',
  'katmoviehd',
  'katmovieshd',
  'katworld',
  'katdrive',
  'kmhd',
  'katlinks',

  // Movies4u ecosystem
  'movies4u',
  'movies4',
  'm4uplay',
  'm4ulinks',
  'rockybhai',

  // Vegamovies / Dotmovies / Bolly4u / Moviesflix ecosystem
  'vegamovies',
  'dotmovies',
  'bolly4u',
  'moviesflix',
  'vcloud',
  'v-cloud',
  'vegalinks',

  // Fast direct download CDNs & Cloud Object Storage
  'cloudflarestorage.com',
  'r2.cloudflarestorage.com',
  'pixeldrain.com',
  'pixeldrain.dev',
  'pixeldrain',
  'fuckingfast.net',
  'fuckingfast.co',
  'fuckingfast',
  'fastdl',
  'gdflix',
  'gdtot',
  'gdlink',
  'filepress',
  'filelions',
  'buzzheavier.com',
  'buzzheavier',

  // Cloud & File Hosting
  'drive.google.com',
  'google.com',
  'mega.nz',
  'mediafire.com',
  '1fichier.com',
  'gofile.io',
  'krakenfiles.com',
  'streamtape',
  'doodstream',
  'sendcm',
  'send.cm',
  'streamwish',
  'mixdrop',
  'hxfile',
  'droplink',
  'shareus',
  'technorozen',
  'rezahub',
  'bestlinks',
  'links.hub',
  'workers.dev',
  'pages.dev',
  'terabox.com',
  'terabox.app',
  'terabox'
]

function isTrustedPopupDestination(destUrl: string, currentUrl: string): boolean {
  try {
    const dest = new URL(destUrl)
    const cur = new URL(currentUrl)
    const destHost = dest.hostname.toLowerCase().replace(/^www\./, '')
    const curHost = cur.hostname.toLowerCase().replace(/^www\./, '')

    // Never allow known ad/tracker URLs
    if (isBlockedAdUrl(destUrl)) {
      return false
    }

    // 1. Same host or same base domain
    if (destHost === curHost || destHost.endsWith(`.${curHost}`) || curHost.endsWith(`.${destHost}`)) {
      return true
    }

    // 2. Any download site mirror / brand hints (e.g. katmovie, hdhub, hub4u)
    for (const site of downloadSites.DOWNLOAD_SITES) {
      if (site.domainHints.some(hint => destHost.includes(hint.toLowerCase()))) return true
      try {
        const portalHost = new URL(site.portalUrl).hostname.toLowerCase().replace(/^www\./, '')
        if (destHost === portalHost || destHost.endsWith(`.${portalHost}`)) return true
      } catch {}
    }

    // 3. Trusted download & cloud hosting services
    if (TRUSTED_DOWNLOAD_DOMAINS.some(trusted => destHost.includes(trusted.toLowerCase()))) {
      return true
    }

    // 4. Direct video or archive file downloads (e.g. .mkv, .mp4, .zip)
    if (/\.(mkv|mp4|avi|webm|mov|m4v|zip|rar|7z|tar|gz|iso)(\?|$)/i.test(dest.pathname + dest.search)) {
      return true
    }

    // 5. Common file-sharing & mediator link signatures from legitimate download / mediator pages
    const pathname = dest.pathname.toLowerCase()
    const isCurDownloadSite =
      downloadSites.DOWNLOAD_SITES.some(s => s.domainHints.some(h => curHost.includes(h.toLowerCase()))) ||
      TRUSTED_DOWNLOAD_DOMAINS.some(t => curHost.includes(t.toLowerCase()))

    if (isCurDownloadSite) {
      if (
        pathname.startsWith('/file/') ||
        pathname.startsWith('/drive/') ||
        pathname.startsWith('/archives/') ||
        pathname.startsWith('/download/') ||
        pathname.startsWith('/homelander/') ||
        pathname.startsWith('/d/') ||
        pathname.startsWith('/u/') ||
        dest.searchParams.has('id') ||
        dest.searchParams.has('token') ||
        dest.searchParams.has('host')
      ) {
        return true
      }
    }

    return false
  } catch {
    return false
  }
}

const POPUP_LOADING_BAR_SCRIPT = `(() => {
  try {
    if (window.__mycinemaLoadingBarInstalled) return;
    window.__mycinemaLoadingBarInstalled = true;

    let progressTimer = null;
    let currentProgress = 0;

    function ensureBar() {
      let bar = document.getElementById('mycinema-top-progress-bar');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'mycinema-top-progress-bar';
        Object.assign(bar.style, {
          position: 'fixed',
          top: '0',
          left: '0',
          height: '3px',
          width: '0%',
          background: 'linear-gradient(90deg, #06b6d4, #e50914, #38bdf8)',
          boxShadow: '0 0 10px rgba(6, 182, 212, 0.8), 0 0 5px rgba(229, 9, 20, 0.6)',
          zIndex: '2147483647',
          pointerEvents: 'none',
          opacity: '0',
          transition: 'width 0.25s cubic-bezier(0.1, 0.9, 0.2, 1), opacity 0.3s ease'
        });
        (document.body || document.documentElement).appendChild(bar);
      }
      return bar;
    }

    window.__mycinemaStartLoading = function() {
      try {
        const bar = ensureBar();
        if (progressTimer) clearInterval(progressTimer);
        currentProgress = Math.max(currentProgress, 25);
        bar.style.transition = 'width 0.25s cubic-bezier(0.1, 0.9, 0.2, 1), opacity 0.2s ease';
        bar.style.opacity = '1';
        bar.style.width = currentProgress + '%';

        progressTimer = setInterval(() => {
          if (currentProgress < 85) {
            const step = Math.max(1, Math.floor((90 - currentProgress) / 7));
            currentProgress += step;
            bar.style.width = currentProgress + '%';
          }
        }, 220);
      } catch {}
    };

    window.__mycinemaFinishLoading = function() {
      try {
        const bar = ensureBar();
        if (progressTimer) {
          clearInterval(progressTimer);
          progressTimer = null;
        }
        currentProgress = 100;
        bar.style.transition = 'width 0.18s ease-out, opacity 0.3s ease 0.18s';
        bar.style.width = '100%';
        bar.style.opacity = '0';
        setTimeout(() => {
          if (currentProgress === 100) {
            bar.style.transition = 'none';
            bar.style.width = '0%';
            currentProgress = 0;
          }
        }, 500);
      } catch {}
    };

    // Instant click listener on interactive elements to give zero-latency feedback
    document.addEventListener('click', (e) => {
      try {
        const el = e.target;
        if (!el || typeof el.closest !== 'function') return;
        const clickable = el.closest('a, button, input[type="submit"], input[type="button"], [role="button"], form');
        if (clickable) {
          window.__mycinemaStartLoading();
          setTimeout(() => {
            if (currentProgress > 0 && currentProgress < 100) {
              window.__mycinemaFinishLoading();
            }
          }, 9000);
        }
      } catch {}
    }, true);
  } catch {}
})();`

function openStandaloneWebPopup(
  parentWin: BrowserWindow | null | undefined,
  url: string,
  title?: string,
  autoSearch?: string,
  mediaContext?: { title?: string; tmdbId?: number; mediaType?: 'movie' | 'series'; year?: number | string }
): boolean {
  const parent = parentWin || BrowserWindow.getAllWindows()[0]
  const popup = new BrowserWindow({
    parent,
    modal: false,
    show: false,
    width: 1000,
    height: 700,
    title: title || 'Browser',
    autoHideMenuBar: true,
    backgroundColor: '#0f172a',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // Dedicated partition: the popup adblocker only touches this session,
      // never the main window (YouTube embeds, TMDB, streaming stay intact).
      partition: POPUP_PARTITION
    }
  })

  const popupWcId = popup.webContents.id
  const initialTitle = mediaContext?.title?.trim() || stripPopupWindowSiteSuffix(title)
  const parsedYear = mediaContext?.year !== undefined ? Number(mediaContext.year) : undefined
  popupDownloadContextMap.set(popupWcId, {
    initialTitle,
    tmdbId: mediaContext?.tmdbId ? Number(mediaContext.tmdbId) : undefined,
    mediaType: mediaContext?.mediaType,
    year: Number.isFinite(parsedYear) ? parsedYear : undefined,
    updatedAt: Date.now()
  })

  activePopupWindows.add(popup)
  popup.on('closed', () => {
    activePopupWindows.delete(popup)
    popupDownloadContextMap.delete(popupWcId)
  })

  // Clean User-Agent so mediator verification and DDoS protection pages treat the popup like standard Chrome
  const popupSession = popup.webContents.session
  try {
    const defaultUa = popupSession.getUserAgent()
    const cleanUa = defaultUa.replace(/Electron\/\S+\s*/i, '').replace(/MyCinema\/\S+\s*/i, '')
    popupSession.setUserAgent(cleanUa)
  } catch {}

  // Lightweight uBlock-style filtering for the popup only.
  registerPopupAdblock(popup.webContents.session)

  // Automatic file download handler: route all web downloads into MyCinema's resilient background Downloads manager
  if (!(popupSession as any).__downloadHandlerAttached) {
    (popupSession as any).__downloadHandlerAttached = true
    popupSession.on('will-download', (_event, item, webContents) => {
      // Cancel the fragile Chromium window-bound download inside routeSessionWillDownload so closing the popup doesn't abort it
      routeSessionWillDownload('Popup Download', item, webContents)
    })
  }

  const updateBackButton = () => {
    const canGoBack = popup.webContents.canGoBack()
    popup.webContents.executeJavaScript(`
      (() => {
        let bar = document.getElementById('mycinema-popup-toolbar');
        if (!bar) {
          bar = document.createElement('div');
          bar.id = 'mycinema-popup-toolbar';
          Object.assign(bar.style, {
            position: 'fixed',
            bottom: '24px',
            left: '24px',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '6px',
            backgroundColor: 'rgba(15, 23, 42, 0.85)',
            backdropFilter: 'blur(16px)',
            webkitBackdropFilter: 'blur(16px)',
            border: '1px solid rgba(255, 255, 255, 0.15)',
            borderRadius: '28px',
            zIndex: '2147483647',
            boxShadow: '0 8px 32px rgba(0, 0, 0, 0.5)',
            transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
            fontFamily: 'system-ui, -apple-system, sans-serif'
          });
          document.body.appendChild(bar);
        }

        bar.innerHTML = '';

        // Back button (shown only if previous history exists)
        if (${canGoBack}) {
          const backBtn = document.createElement('button');
          backBtn.title = 'Go back';
          backBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>';
          Object.assign(backBtn.style, {
            width: '36px',
            height: '36px',
            borderRadius: '50%',
            border: 'none',
            background: 'rgba(255, 255, 255, 0.08)',
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer'
          });
          backBtn.onclick = () => window.history.back();
          bar.appendChild(backBtn);
        }

        // Open in Browser button
        const openExtBtn = document.createElement('button');
        openExtBtn.title = 'Open this page in your default browser (Chrome/Edge)';
        openExtBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg><span style="margin-left:6px;font-size:11px;font-weight:700;letter-spacing:0.04em;">Browser</span>';
        Object.assign(openExtBtn.style, {
          height: '36px',
          padding: '0 12px',
          borderRadius: '18px',
          border: '1px solid rgba(6, 182, 212, 0.3)',
          background: 'rgba(6, 182, 212, 0.15)',
          color: '#22d3ee',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer'
        });
        openExtBtn.onclick = () => {
          window.location.href = 'mycinema-action://open-external?url=' + encodeURIComponent(window.location.href);
        };
        bar.appendChild(openExtBtn);

        // Copy Link button
        const copyBtn = document.createElement('button');
        copyBtn.title = 'Copy link';
        copyBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
        Object.assign(copyBtn.style, {
          width: '36px',
          height: '36px',
          borderRadius: '50%',
          border: 'none',
          background: 'rgba(255, 255, 255, 0.08)',
          color: '#cbd5e1',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer'
        });
        copyBtn.onclick = () => {
          navigator.clipboard.writeText(window.location.href).then(() => {
            copyBtn.style.color = '#34d399';
            setTimeout(() => { copyBtn.style.color = '#cbd5e1'; }, 1500);
          });
        };
        bar.appendChild(copyBtn);

        // Download HUD handler
        if (!window.__downloadHudInstalled) {
          window.__downloadHudInstalled = true;
          window.__updateDownloadHud = (name, pct, recv, total) => {
            let hud = document.getElementById('mycinema-download-hud');
            if (!hud) {
              hud = document.createElement('div');
              hud.id = 'mycinema-download-hud';
              Object.assign(hud.style, {
                position: 'fixed',
                top: '20px',
                right: '20px',
                zIndex: '2147483647',
                padding: '12px 18px',
                backgroundColor: 'rgba(15, 23, 42, 0.95)',
                border: '1px solid rgba(6, 182, 212, 0.4)',
                borderRadius: '14px',
                color: '#fff',
                fontFamily: 'system-ui, -apple-system, sans-serif',
                boxShadow: '0 10px 30px rgba(0,0,0,0.6)',
                minWidth: '280px'
              });
              document.body.appendChild(hud);
            }
            const mbRecv = (recv / (1024 * 1024)).toFixed(1);
            const mbTotal = (total / (1024 * 1024)).toFixed(1);
            hud.innerHTML = \`
              <div style="font-size:12px;font-weight:700;color:#22d3ee;margin-bottom:6px;display:flex;justify-content:space-between;">
                <span>Downloading File</span>
                <span>\${pct}%</span>
              </div>
              <div style="font-size:11px;color:#94a3b8;margin-bottom:8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:260px;">\${name}</div>
              <div style="width:100%;height:6px;background:rgba(255,255,255,0.1);border-radius:3px;overflow:hidden;">
                <div style="width:\${pct}%;height:100%;background:#06b6d4;border-radius:3px;transition:width 0.3s ease;"></div>
              </div>
              <div style="font-size:10px;color:#64748b;margin-top:6px;text-align:right;">\${mbRecv} MB / \${mbTotal} MB (Saving to Downloads)</div>
            \`;
          };

          window.__downloadDone = (name, path) => {
            const hud = document.getElementById('mycinema-download-hud');
            if (hud) {
              hud.innerHTML = \`
                <div style="font-size:12px;font-weight:700;color:#34d399;margin-bottom:4px;">Download Complete!</div>
                <div style="font-size:11px;color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:260px;">\${name}</div>
                <div style="font-size:10px;color:#64748b;margin-top:4px;">Saved to Downloads folder</div>
              \`;
              setTimeout(() => { hud.remove(); }, 6000);
            }
          };

          window.__showDownloadAddedBanner = (name) => {
            let banner = document.getElementById('mycinema-added-banner');
            if (!banner) {
              banner = document.createElement('div');
              banner.id = 'mycinema-added-banner';
              Object.assign(banner.style, {
                position: 'fixed',
                top: '24px',
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: '2147483647',
                padding: '12px 20px',
                backgroundColor: 'rgba(15, 23, 42, 0.95)',
                backdropFilter: 'blur(16px)',
                webkitBackdropFilter: 'blur(16px)',
                border: '1px solid #06b6d4',
                borderRadius: '16px',
                color: '#fff',
                boxShadow: '0 12px 36px rgba(0,0,0,0.7)',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                fontFamily: 'system-ui, -apple-system, sans-serif'
              });
              document.body.appendChild(banner);
            }
            banner.innerHTML = \`
              <div style="width:32px;height:32px;border-radius:50%;background:rgba(6,182,212,0.2);display:flex;align-items:center;justify-content:center;color:#22d3ee;font-size:16px;">📥</div>
              <div>
                <div style="font-size:13px;font-weight:700;color:#22d3ee;">Added to MyCinema Downloads!</div>
                <div style="font-size:11px;color:#cbd5e1;margin-top:2px;max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">\${name}</div>
                <div style="font-size:10px;color:#64748b;margin-top:3px;">Downloading in background • Safe to close window</div>
              </div>
            \`;
            setTimeout(() => { if (banner) banner.remove(); }, 7000);
          };
        }
      })();
    `).catch(() => {})
  }

  const injectAntiAd = () => {
    popup.webContents.executeJavaScript(POPUP_ANTI_AD_SCRIPT).catch(() => {})
    popup.webContents.executeJavaScript(POPUP_LOADING_BAR_SCRIPT).catch(() => {})
  }

  popup.webContents.on('did-start-loading', () => {
    popup.webContents.executeJavaScript('if (typeof window.__mycinemaStartLoading === "function") window.__mycinemaStartLoading();').catch(() => {})
  })

  popup.webContents.on('did-stop-loading', () => {
    popup.webContents.executeJavaScript('if (typeof window.__mycinemaFinishLoading === "function") window.__mycinemaFinishLoading();').catch(() => {})
  })

  popup.webContents.on('did-fail-load', () => {
    popup.webContents.executeJavaScript('if (typeof window.__mycinemaFinishLoading === "function") window.__mycinemaFinishLoading();').catch(() => {})
  })

  popup.webContents.on('dom-ready', () => {
    popup.webContents.insertCSS(`
      ::-webkit-scrollbar { width: 8px; height: 8px; }
      ::-webkit-scrollbar-track { background: transparent; }
      ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.2); border-radius: 4px; }
      ::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.3); }
      ${POPUP_COSMETIC_CSS}
    `).catch(() => {})
    injectAntiAd()
    updateBackButton()
    popup.webContents.executeJavaScript('if (typeof window.__mycinemaFinishLoading === "function") window.__mycinemaFinishLoading();').catch(() => {})
  })

  const capturePopupContext = () => {
    if (popup.isDestroyed()) return
    const currentUrl = popup.webContents.getURL()
    const currentTitle = popup.webContents.getTitle()
    if (!shouldRecordPopupContentPage(currentUrl, currentTitle)) return
    const prev = popupDownloadContextMap.get(popupWcId) || { updatedAt: Date.now() }
    popupDownloadContextMap.set(popupWcId, {
      ...prev,
      lastContentTitle: currentTitle?.trim() || prev.lastContentTitle,
      lastContentUrl: currentUrl || prev.lastContentUrl,
      updatedAt: Date.now()
    })
  }

  popup.webContents.on('did-finish-load', capturePopupContext)
  popup.webContents.on('page-title-updated', capturePopupContext)

  popup.webContents.on('did-navigate-in-page', () => {
    injectAntiAd()
    updateBackButton()
    capturePopupContext()
  })
  popup.webContents.on('did-navigate', () => {
    injectAntiAd()
    updateBackButton()
    capturePopupContext()
  })

  // Prevent popup window ad hijacking on click (popunders / ad rotators)
  popup.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('magnet:')) {
      console.log('[Popup] Intercepted magnet link popup request:', url.slice(0, 80))
      handlePopupMagnetDownload(url, popup.webContents)
      return { action: 'deny' }
    }
    if (isBlockedAdUrl(url)) {
      console.log('[Popup] Blocked ad window:', url)
      return { action: 'deny' }
    }
    const currentUrl = popup.webContents.getURL() || ''
    // Only allow new-window navigations to trusted download hosts or the site itself
    if (isTrustedPopupDestination(url, currentUrl)) {
      console.log('[Popup] Allowed trusted navigation to:', url)
      popup.loadURL(url).catch(() => {})
    } else {
      console.log('[Popup] Denied untrusted new window (prevented ad navigation):', url)
    }
    return { action: 'deny' }
  })

  // Ad hijacks that steer the page itself (script redirects, link shortener
  // chains landing on ad networks) are stopped. Legit download hosts pass through.
  popup.webContents.on('will-redirect', (event, redirectUrl) => {
    if (isBlockedAdUrl(redirectUrl)) {
      console.log('[Popup] Prevented ad redirect to:', redirectUrl)
      event.preventDefault()
    }
  })
  popup.webContents.on('will-navigate', (event, navUrl) => {
    if (navUrl.startsWith('mycinema-action://magnet')) {
      event.preventDefault()
      try {
        const u = new URL(navUrl)
        const magnetUrl = u.searchParams.get('url')
        if (magnetUrl) {
          console.log('[Popup] Intercepted mycinema magnet action:', magnetUrl.slice(0, 80))
          handlePopupMagnetDownload(magnetUrl, popup.webContents)
        }
      } catch (e) {
        console.error('[Popup] Failed to process mycinema magnet action:', e)
      }
      return
    }
    if (navUrl.startsWith('magnet:')) {
      event.preventDefault()
      console.log('[Popup] Intercepted navigation to magnet link:', navUrl.slice(0, 80))
      handlePopupMagnetDownload(navUrl, popup.webContents)
      return
    }
    if (navUrl.startsWith('mycinema-action://open-external')) {
      event.preventDefault()
      try {
        const u = new URL(navUrl)
        const target = u.searchParams.get('url')
        if (target) shell.openExternal(target)
      } catch {}
      return
    }
    if (isBlockedAdUrl(navUrl)) {
      console.log('[Popup] Prevented ad navigation to:', navUrl)
      event.preventDefault()
    }
  })

  // Handle hardware/mouse back buttons
  popup.on('app-command', (e, cmd) => {
    if (cmd === 'browser-backward' && popup.webContents.canGoBack()) {
      popup.webContents.goBack()
    }
  })

  // Prevent guest pages from trapping the user with `beforeunload` dialogs / close blocking
  popup.webContents.on('will-prevent-unload', (e) => {
    e.preventDefault()
  })

  // Allow closing easily with Escape key
  popup.webContents.on('before-input-event', (_event, input) => {
    if (input.key === 'Escape' && input.type === 'keyDown') {
      popup.close()
    }
  })

  popup.loadURL(url)
  let popupShown = false
  const showPopup = () => {
    if (!popupShown && !popup.isDestroyed()) {
      popupShown = true
      popup.show()
    }
  }
  popup.once('ready-to-show', showPopup)
  setTimeout(showPopup, 800)
  if (autoSearch && autoSearch.trim()) {
    schedulePopupAutoSearch(popup, autoSearch.trim())
  }
  return true
}

ipcMain.handle('open-web-popup', (
  event,
  url: string,
  title?: string,
  autoSearch?: string,
  mediaContext?: { title?: string; tmdbId?: number; mediaType?: 'movie' | 'series'; year?: number | string }
) => {
  const parent = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getAllWindows()[0]
  return openStandaloneWebPopup(parent, url, title, autoSearch, mediaContext)
})

ipcMain.handle('open-external-url', async (_event, url: string) => {
  if (!url || typeof url !== 'string') return false
  if (!/^https?:\/\//i.test(url)) return false
  try {
    await shell.openExternal(url)
    return true
  } catch (err) {
    console.warn('[Main] shell.openExternal failed:', err)
    return false
  }
})

// ─── Download sites (portal-resolved mirrors + search deep-links) ───────────
// Domains rotate/ban often, so the renderer never hardcodes one: it asks main
// to resolve the live domain from the site's portal page (cached 12h), with a
// manual Settings override as backup.
ipcMain.handle('get-download-sites', () => {
  return downloadSites.getDownloadSitesStatus()
})

ipcMain.handle('resolve-download-site-url', async (_event, siteId: string, title: string, year?: string | number | null) => {
  return downloadSites.resolveDownloadSiteUrl(siteId, title, year)
})

ipcMain.handle('set-download-site-domain', (_event, siteId: string, domain: string) => {
  return downloadSites.setDownloadSiteDomain(siteId, domain)
})

ipcMain.handle('reset-download-site-domain', (_event, siteId: string) => {
  downloadSites.resetDownloadSiteDomain(siteId)
  return true
})

ipcMain.handle('refresh-download-site-domain', (_event, siteId: string) => {
  return downloadSites.refreshDownloadSiteDomain(siteId)
})

ipcMain.handle('set-focus-tube-enabled', (event, enabled: boolean) => {
  const settings = { ...loadAppSettings(), focusTubeEnabled: enabled !== false }
  saveAppSettings(settings)

  // Start or stop the background polling to match the new state. No user data
  // is touched either way — the tables stay exactly as they are.
  if (settings.focusTubeEnabled) {
    console.log('[FocusTube] enabled — background polling started')
    startFocusTubePolling()
  } else {
    console.log('[FocusTube] disabled — tab hidden, background polling stopped (saved data kept)')
    stopFocusTubePolling()
  }

  BrowserWindow.getAllWindows().forEach(window => {
    window.webContents.send('app-settings-changed', settings)
  })

  return settings
})

ipcMain.handle('set-browser-tab-enabled', (_event, enabled: boolean) => {
  const settings = { ...loadAppSettings(), browserTabEnabled: enabled !== false }
  saveAppSettings(settings)

  if (!settings.browserTabEnabled) {
    browserManager?.teardownAll()
  }

  BrowserWindow.getAllWindows().forEach(window => {
    if (!window.isDestroyed()) {
      window.webContents.send('app-settings-changed', settings)
    }
  })

  return settings
})

ipcMain.handle('set-open-links-in-browser-tab', (_event, enabled: boolean) => {
  const settings = { ...loadAppSettings(), openLinksInBrowserTab: enabled !== false }
  saveAppSettings(settings)

  BrowserWindow.getAllWindows().forEach(window => {
    if (!window.isDestroyed()) {
      window.webContents.send('app-settings-changed', settings)
    }
  })

  return settings
})

ipcMain.handle('get-app-settings', () => {
  return loadAppSettings()
})

ipcMain.handle('set-launch-fullscreen', (event, launchFullscreen: boolean) => {
  const settings = { ...loadAppSettings(), launchFullscreen }
  saveAppSettings(settings)

  const win = BrowserWindow.fromWebContents(event.sender)
  if (win) {
    win.setFullScreen(launchFullscreen)
  }

  BrowserWindow.getAllWindows().forEach(window => {
    window.webContents.send('app-settings-changed', settings)
  })

  return settings
})

ipcMain.handle('set-remember-online-progress', (event, rememberOnlineProgress: boolean) => {
  const settings = { ...loadAppSettings(), rememberOnlineProgress }
  saveAppSettings(settings)

  BrowserWindow.getAllWindows().forEach(window => {
    window.webContents.send('app-settings-changed', settings)
  })

  return settings
})

ipcMain.handle('set-notify-new-episodes', (event, notifyNewEpisodes: boolean) => {
  const settings = { ...loadAppSettings(), notifyNewEpisodes }
  saveAppSettings(settings)
  // Turning alerts off clears pending flags so re-enabling doesn't resurface
  // stale drops.
  if (!notifyNewEpisodes) {
    try { db.clearAllFollowedNewFlags() } catch { /* best-effort */ }
  }

  BrowserWindow.getAllWindows().forEach(window => {
    window.webContents.send('app-settings-changed', settings)
  })

  return settings
})

ipcMain.handle('set-show-download-tray', (_event, enabled: boolean) => {
  const settings = { ...loadAppSettings(), showDownloadTray: enabled !== false }
  saveAppSettings(settings)

  BrowserWindow.getAllWindows().forEach(window => {
    if (!window.isDestroyed()) {
      window.webContents.send('app-settings-changed', settings)
    }
  })

  return settings
})

ipcMain.handle('set-movie-player-engine', (_event, engine: 'mpv' | 'chromium') => {
  const normalized: 'mpv' | 'chromium' = engine === 'chromium' ? 'chromium' : 'mpv'
  const settings: AppSettings = { ...loadAppSettings(), moviePlayerEngine: normalized }
  saveAppSettings(settings)
  broadcastToWindows('app-settings-changed', settings)
  return settings
})

ipcMain.handle('set-user-profile', (_event, { userName, profileImage }: { userName?: string; profileImage?: string | null }) => {
  const current = loadAppSettings()
  let processedImage = current.profileImage

  if (profileImage !== undefined) {
    const normalizedBuiltinImage = normalizeBuiltinProfileImage(profileImage)
    if (normalizedBuiltinImage !== profileImage) {
      processedImage = normalizedBuiltinImage
    } else if (!profileImage) {
      processedImage = null
      try {
        const avatarPath = join(app.getPath('userData'), 'user-avatar.png')
        if (fs.existsSync(avatarPath)) fs.unlinkSync(avatarPath)
      } catch {}
    } else if (profileImage.startsWith('data:image/')) {
      try {
        const match = profileImage.match(/^data:image\/([a-zA-Z0-9]+);base64,(.+)$/)
        if (match) {
          const ext = match[1] === 'jpeg' ? 'jpg' : match[1]
          const avatarPath = join(app.getPath('userData'), `user-avatar.${ext}`)
          fs.writeFileSync(avatarPath, Buffer.from(match[2], 'base64'))
          processedImage = `media://file/${avatarPath.replace(/\\/g, '/')}?t=${Date.now()}`
        } else {
          processedImage = profileImage
        }
      } catch (err) {
        console.error('[Profile] Failed to save avatar to disk:', err)
        processedImage = profileImage
      }
    } else {
      processedImage = profileImage
    }
  }

  const settings: AppSettings = {
    ...current,
    ...(userName !== undefined ? { userName: userName.trim() || 'User' } : {}),
    ...(profileImage !== undefined ? { profileImage: processedImage } : {})
  }
  saveAppSettings(settings)

  BrowserWindow.getAllWindows().forEach(window => {
    if (!window.isDestroyed()) {
      window.webContents.send('app-settings-changed', settings)
    }
  })

  return settings
})

ipcMain.handle('get-max-concurrent-downloads', () => {
  return getMaxConcurrentDownloads()
})

ipcMain.handle('set-max-concurrent-downloads', (_, value: number) => {
  const parsed = Math.floor(Number(value))
  const settings = {
    ...loadAppSettings(),
    maxConcurrentDownloads: Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 99) : 0
  }
  saveAppSettings(settings)

  BrowserWindow.getAllWindows().forEach(window => {
    window.webContents.send('app-settings-changed', settings)
  })

  // Converge on the new budget right away: raising it starts waiting items,
  // lowering it parks the newest extras.
  void pumpDownloadQueue()
  setTimeout(() => enforceDownloadConcurrency(), 50)
  return settings.maxConcurrentDownloads
})

function applyDownloadSpeedLimit(bytesPerSec: number): number {
  const clean = Number.isFinite(bytesPerSec) && bytesPerSec > 0 ? Math.floor(bytesPerSec) : 0
  httpDownloader.setGlobalHttpSpeedLimit(clean)
  if (webtorrentClient && typeof webtorrentClient.throttleDownload === 'function') {
    try {
      webtorrentClient.throttleDownload(clean > 0 ? Math.max(4096, Math.floor(clean * 0.95)) : -1)
    } catch { /* ignore */ }
  }
  return clean
}

ipcMain.handle('get-download-speed-limit', () => {
  const settings = loadAppSettings()
  return Number(settings.downloadSpeedLimitBytes) > 0 ? Math.floor(Number(settings.downloadSpeedLimitBytes)) : 0
})

ipcMain.handle('set-download-speed-limit', (_, bytesPerSec: number) => {
  const clean = applyDownloadSpeedLimit(Number(bytesPerSec))
  const settings = {
    ...loadAppSettings(),
    downloadSpeedLimitBytes: clean
  }
  saveAppSettings(settings)
  BrowserWindow.getAllWindows().forEach(window => {
    window.webContents.send('app-settings-changed', settings)
  })
  return clean
})

type PostDownloadAction = 'none' | 'close-app' | 'sleep' | 'shutdown'
let currentPostDownloadAction: PostDownloadAction = 'none'
let postDownloadActionTimer: NodeJS.Timeout | null = null
let postDownloadCheckTimer: NodeJS.Timeout | null = null

function clearPostDownloadTimers(): void {
  if (postDownloadActionTimer) {
    clearTimeout(postDownloadActionTimer)
    postDownloadActionTimer = null
  }
  if (postDownloadCheckTimer) {
    clearTimeout(postDownloadCheckTimer)
    postDownloadCheckTimer = null
  }
}

function executePostDownloadPowerAction(action: PostDownloadAction): void {
  currentPostDownloadAction = 'none'
  broadcastToWindows('post-download-action-changed', 'none')
  if (action === 'close-app') {
    app.quit()
  } else if (action === 'sleep') {
    if (process.platform === 'win32') {
      exec('powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState(\'Suspend\', $false, $false)"')
    } else if (process.platform === 'darwin') {
      exec('pmset sleepnow')
    } else {
      exec('systemctl suspend')
    }
  } else if (action === 'shutdown') {
    if (process.platform === 'win32') {
      exec('shutdown /s /t 5')
    } else if (process.platform === 'darwin') {
      exec('osascript -e \'tell app "System Events" to shut down\'')
    } else {
      exec('systemctl poweroff')
    }
  }
}

function schedulePostDownloadPowerActionCheck(): void {
  if (currentPostDownloadAction === 'none') return
  if (postDownloadCheckTimer) clearTimeout(postDownloadCheckTimer)
  postDownloadCheckTimer = setTimeout(() => {
    postDownloadCheckTimer = null
    if (currentPostDownloadAction === 'none') return
    try {
      const hasPendingOrActive = db.getDownloads().some((d: any) => {
        const cached = downloadRecordsCache.get(d.id)
        const status = cached?.status || d.status
        return status === 'downloading' || status === 'connecting' || status === 'queued' || status === 'extracting'
      })
      if (hasPendingOrActive || claimedDownloadSlots.size > 0) return

      const pendingAction = currentPostDownloadAction
      const countdownSeconds = 30
      broadcastToWindows('post-download-action-pending', { action: pendingAction, countdownSeconds })
      if (postDownloadActionTimer) clearTimeout(postDownloadActionTimer)
      postDownloadActionTimer = setTimeout(() => {
        postDownloadActionTimer = null
        executePostDownloadPowerAction(pendingAction)
      }, countdownSeconds * 1000)
    } catch (err: any) {
      console.warn('[PowerAction] Failed to evaluate completion state:', err?.message || err)
    }
  }, 600)
}

ipcMain.handle('get-post-download-action', () => currentPostDownloadAction)

ipcMain.handle('set-post-download-action', (_, action: PostDownloadAction) => {
  const valid: PostDownloadAction =
    action === 'close-app' || action === 'sleep' || action === 'shutdown' ? action : 'none'
  clearPostDownloadTimers()
  currentPostDownloadAction = valid
  broadcastToWindows('post-download-action-changed', valid)
  return valid
})

ipcMain.handle('cancel-post-download-action', () => {
  clearPostDownloadTimers()
  currentPostDownloadAction = 'none'
  broadcastToWindows('post-download-action-changed', 'none')
  return 'none'
})

ipcMain.handle('reorder-queued-download', (_, id: string, direction: 'top' | 'up' | 'down') => {
  try {
    const queued = getQueuedDownloads()
    const idx = queued.findIndex((d: any) => d.id === id)
    if (idx === -1 || queued.length < 2) return false

    const slotOrders = queued
      .map((d: any, i: number) => (Number.isFinite(Number(d.queueOrder)) ? Number(d.queueOrder) : i + 1))
      .sort((a: number, b: number) => a - b)

    const reordered = [...queued]
    if (direction === 'top' && idx > 0) {
      const [moved] = reordered.splice(idx, 1)
      reordered.unshift(moved)
    } else if (direction === 'up' && idx > 0) {
      ;[reordered[idx - 1], reordered[idx]] = [reordered[idx], reordered[idx - 1]]
    } else if (direction === 'down' && idx < reordered.length - 1) {
      ;[reordered[idx], reordered[idx + 1]] = [reordered[idx + 1], reordered[idx]]
    } else {
      return false
    }

    reordered.forEach((item: any, i: number) => {
      const nextOrder = slotOrders[i]
      db.setDownloadQueueOrder(item.id, nextOrder)
      const cached = downloadRecordsCache.get(item.id)
      const updated = { ...(cached || item), queueOrder: nextOrder, status: 'queued' }
      downloadRecordsCache.set(item.id, updated)
      broadcastToWindows('torrent-progress', {
        ...updated,
        status: 'queued',
        downloadSpeed: '0 B/s',
        timeRemaining: '—'
      })
    })
    return true
  } catch (err: any) {
    console.warn('[Queue] Reorder failed:', err?.message || err)
    return false
  }
})

ipcMain.handle('set-taskbar-progress', (event, progress: number, mode?: 'normal' | 'paused' | 'error' | 'indeterminate' | 'none') => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getAllWindows()[0]
    if (win && !win.isDestroyed()) {
      const cleanProgress = typeof progress === 'number' ? progress : -1
      if (cleanProgress < 0) {
        win.setProgressBar(-1)
      } else if (mode === 'indeterminate') {
        win.setProgressBar(2, { mode: 'indeterminate' })
      } else if (mode) {
        win.setProgressBar(Math.max(0, Math.min(1, cleanProgress)), { mode })
      } else {
        win.setProgressBar(Math.max(0, Math.min(1, cleanProgress)))
      }
    }
  } catch (err) {
    console.error('[TaskbarProgress] Failed to set taskbar progress:', err)
  }
})

ipcMain.handle('get-download-dir', () => {
  const defaultPath = path.join(app.getPath('downloads'), 'MyCinema')
  const currentPath = getDownloadPath()
  const settings = loadAppSettings()
  const customPath = (settings.downloadPath || '').trim()
  return {
    currentPath,
    defaultPath,
    isCustom: Boolean(customPath && path.resolve(customPath) !== path.resolve(defaultPath))
  }
})

ipcMain.handle('set-download-dir', async (_, targetPath: string) => {
  const trimmed = (targetPath || '').trim()
  if (!trimmed) {
    throw new Error('Download folder path cannot be empty')
  }
  const resolved = path.resolve(trimmed)
  if (!fs.existsSync(resolved)) {
    try {
      fs.mkdirSync(resolved, { recursive: true })
    } catch (err: any) {
      throw new Error(`Cannot create folder at "${resolved}": ${err.message}`)
    }
  }

  // Verify write permission
  const testFile = path.join(resolved, `.mycinema-test-${Date.now()}`)
  try {
    fs.writeFileSync(testFile, 'test')
    fs.unlinkSync(testFile)
  } catch (err: any) {
    throw new Error(`Folder is not writable: ${err.message}`)
  }

  const oldPath = getDownloadPath()
  const isOldLibraryFolder = (db.getFolders() as any[]).some(f => path.resolve(f.path) === path.resolve(oldPath))
  if (!isOldLibraryFolder) {
    detachFolderWatcher(oldPath)
  }

  const defaultPath = path.join(app.getPath('downloads'), 'MyCinema')
  const isCustom = path.resolve(resolved) !== path.resolve(defaultPath)
  const settings = { ...loadAppSettings(), downloadPath: isCustom ? resolved : '' }
  saveAppSettings(settings)
  attachFolderWatcher(resolved)

  const payload = {
    currentPath: isCustom ? resolved : defaultPath,
    defaultPath,
    isCustom
  }

  BrowserWindow.getAllWindows().forEach(window => {
    if (!window.isDestroyed()) {
      window.webContents.send('app-settings-changed', settings)
      window.webContents.send('download-dir-changed', payload)
    }
  })

  return payload
})

ipcMain.handle('reset-download-dir', async () => {
  const oldPath = getDownloadPath()
  const isOldLibraryFolder = (db.getFolders() as any[]).some(f => path.resolve(f.path) === path.resolve(oldPath))
  if (!isOldLibraryFolder) {
    detachFolderWatcher(oldPath)
  }

  const defaultPath = path.join(app.getPath('downloads'), 'MyCinema')
  if (!fs.existsSync(defaultPath)) {
    try { fs.mkdirSync(defaultPath, { recursive: true }) } catch {}
  }

  const settings = { ...loadAppSettings(), downloadPath: '' }
  saveAppSettings(settings)
  attachFolderWatcher(defaultPath)

  const payload = {
    currentPath: defaultPath,
    defaultPath,
    isCustom: false
  }

  BrowserWindow.getAllWindows().forEach(window => {
    if (!window.isDestroyed()) {
      window.webContents.send('app-settings-changed', settings)
      window.webContents.send('download-dir-changed', payload)
    }
  })

  return payload
})

// Assign FIFO positions to rows that predate the queue_order migration.
function backfillDownloadQueueOrder(): void {
  try {
    const rows = db.getDownloads().filter((d: any) => d.queueOrder == null)
    if (rows.length === 0) return
    let order = db.getDownloads().reduce((max: number, d: any) => {
      const v = Number(d.queueOrder)
      return Number.isFinite(v) && v > max ? v : max
    }, 0)
    for (const row of rows.sort((a: any, b: any) => new Date(a.addedAt || 0).getTime() - new Date(b.addedAt || 0).getTime())) {
      order += 1
      db.setDownloadQueueOrder(row.id, order)
    }
  } catch (err: any) {
    console.warn('[Torrent] Queue order backfill failed:', err?.message || err)
  }
}

// Followed series: new-episode alerts (#3)
const FOLLOW_CHECK_THROTTLE_MS = 2 * 3600 * 1000 // max one TMDB check per series per 2h

function parseSqliteUtcMs(value?: string | null): number {
  if (!value) return 0
  const trimmed = String(value).trim()
  if (!trimmed) return 0
  const iso = trimmed.includes('T') || trimmed.endsWith('Z')
    ? trimmed
    : `${trimmed.replace(' ', 'T')}Z`
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : 0
}

function isFollowCheckDue(lastChecked?: string | null) {
  if (!lastChecked) return true
  const ms = parseSqliteUtcMs(lastChecked)
  return !ms || Date.now() - ms > FOLLOW_CHECK_THROTTLE_MS
}

ipcMain.handle('follow-series', async (_, input) => {
  const tmdbId = Number(input?.tmdb_id)
  if (!tmdbId) return { followed: false }
  const followResult = db.upsertFollowedSeries({
    tmdb_id: tmdbId,
    title: input.title,
    poster_path: input.poster_path,
    backdrop_path: input.backdrop_path,
    overview: input.overview
  })
  // Baseline to the latest RELEASED episode so only future drops alert.
  // Lightweight single-request lookup (not the full catalog crawl).
  // Following is ALWAYS silent: everything already released becomes the
  // baseline, never an alert — even if it aired recently and is unwatched
  // (flagging it would claim something "just dropped" that was out before
  // the user started watching). If the lookup fails, the baseline stays
  // unknown (NULL) and the first successful check adopts it silently instead
  // of falling back to the watched position (which would false-alert every
  // already-aired episode in between).
  let latest: { seasonNumber: number; episodeNumber: number; airDate?: string | null } | null = null
  try {
    const lookedUp = await tmdb.fetchTmdbLatestReleased(tmdbId)
    if (lookedUp?.released) latest = lookedUp
  } catch { /* baseline stays unknown; first check adopts silently */ }
  if (latest) db.setFollowedBaseline(tmdbId, latest.seasonNumber, latest.episodeNumber)
  return {
    followed: true,
    isNew: Boolean(followResult?.isNew),
    hasNewDrop: false
  }
})

ipcMain.handle('unfollow-series', (_, tmdbId) => {
  db.unfollowSeries(Number(tmdbId))
  return { unfollowed: true }
})

ipcMain.handle('get-followed-series', () => {
  return db.getFollowedSeries()
})

ipcMain.handle('mark-followed-seen', (_, tmdbId) => {
  db.markFollowedSeen(Number(tmdbId))
  return { seen: true }
})

type EpisodeCursor = { season: number; episode: number }

function isEpisodeAfter(a: EpisodeCursor, b: EpisodeCursor) {
  return a.season > b.season || (a.season === b.season && a.episode > b.episode)
}

// Episodes become alertable a few hours after their air date — TMDB flips
// "released" at UTC midnight but the episode airs that evening and torrents
// land later. Alerting immediately would point at unwatchable episodes.
const ALERT_AVAILABILITY_GRACE_MS = 6 * 3600 * 1000

function isAlertAvailable(airDate?: string | null) {
  if (!airDate) return false
  const airTime = new Date(airDate).getTime()
  if (!Number.isFinite(airTime)) return false
  return Date.now() - airTime >= ALERT_AVAILABILITY_GRACE_MS
}

// Candidate-only source check: is the newly-dropped episode actually
// watchable right now (single episode or covering season pack, any
// provider)? Only runs when an alert would otherwise fire, so the daily
// sweep stays cheap. Inconclusive (lookup/provider failure) fails OPEN —
// better a banner with few sources than a swallowed real drop. A successful
// round with no match fails CLOSED (hold until sources appear).
async function hasWatchableFollowedEpisode(f: any, ep: EpisodeCursor): Promise<boolean> {
  const title = String(f.title || '').trim()
  if (!title) return true
  try {
    const imdbId = await Promise.race([
      getImdbIdForTmdb('series', Number(f.tmdb_id)),
      new Promise<null>((_, reject) => setTimeout(() => reject(new Error('imdb lookup timeout')), 8000))
    ]).catch(() => null)
    if (!imdbId) return true
    const settled = await Promise.allSettled([
      fetchEztvSources(imdbId),
      fetchTorrentioSources(imdbId, title, 'series')
    ])
    const raw: any[] = []
    for (const s of settled) {
      if (s.status !== 'fulfilled' || !Array.isArray(s.value)) return true
      raw.push(...s.value)
    }
    if (raw.length === 0) return false
    return raw.some(r => {
      const seeds = Number(r?.seeds) || 0
      if (seeds <= 0) return false
      const meta = parseTvTorrentMetadata(String(r?.title || ''))
      return (meta.parsedSeason === ep.season && meta.parsedEpisode === ep.episode) ||
        (Boolean(meta.isSeasonPack) && meta.parsedSeason === ep.season)
    })
  } catch {
    return true
  }
}

// Single-series check shared by the throttled bulk pass and explicit UI
// refreshes. Alert rule: the latest released episode must be newer than the
// baseline captured at follow time AND newer than anything watched — i.e.
// it dropped AFTER the user started following — plus engaged, past the
// availability grace, and backed by at least one watchable source.
async function checkOneFollowedSeries(f: any, opts: { explicit?: boolean } = {}): Promise<{ hasNew: boolean; season?: number; episode?: number }> {
  const latest = await tmdb.fetchTmdbLatestReleased(f.tmdb_id)
  if (!latest || !latest.released) {
    db.touchFollowedChecked(f.tmdb_id)
    return { hasNew: false }
  }
  const newest: EpisodeCursor = { season: latest.seasonNumber, episode: latest.episodeNumber }
  const watchedRow = db.getStreamMaxWatched(f.tmdb_id)
  const watched: EpisodeCursor | null = watchedRow && watchedRow.season != null && watchedRow.episode != null
    ? { season: Number(watchedRow.season), episode: Number(watchedRow.episode) }
    : null
  const known: EpisodeCursor | null = f.last_known_season != null && f.last_known_episode != null
    ? { season: Number(f.last_known_season), episode: Number(f.last_known_episode) }
    : null
  const newerThanWatched = !watched || isEpisodeAfter(newest, watched)
  const newerThanKnown = !known || isEpisodeAfter(newest, known)

  // Never-baselined: if the user followed before initial check, adopt baseline
  if (!known) {
    const followedAtMs = parseSqliteUtcMs(f.added_at)
    const airedAtMs = latest.airDate ? Date.parse(`${latest.airDate}T23:59:59Z`) : 0
    const droppedAfterFollow = followedAtMs > 0 && Number.isFinite(airedAtMs) && airedAtMs > followedAtMs
    if (!droppedAfterFollow || !newerThanWatched) {
      db.setFollowedBaseline(f.tmdb_id, newest.season, newest.episode)
      return { hasNew: false }
    }
  }

  // If a new episode dropped that is newer than baseline and newer than watched:
  if (newerThanWatched && newerThanKnown) {
    console.log(`[Followed] New episode drop detected for ${f.title || f.tmdb_id}: S${newest.season}E${newest.episode}`)
    db.touchFollowedChecked(f.tmdb_id, newest.season, newest.episode, true)
    return { hasNew: true, season: newest.season, episode: newest.episode }
  }

  // Already caught up to latest released
  db.touchFollowedChecked(f.tmdb_id, newest.season, newest.episode, false)
  return { hasNew: false }
}

ipcMain.handle('check-followed-updates', async (_, opts?: { force?: boolean }) => {
  try {
    if (!loadAppSettings().rememberOnlineProgress || !loadAppSettings().notifyNewEpisodes) {
      return db.getFollowedSeries()
    }
  } catch { /* fall through and check */ }
  const followed = db.getFollowedSeries()
  const force = Boolean(opts?.force)
  for (const f of followed) {
    if (!force && !isFollowCheckDue(f.last_checked)) continue
    try {
      await checkOneFollowedSeries(f, { explicit: force })
    } catch (err) {
      console.warn('[Followed] update check failed for', f.tmdb_id, err)
    }
  }
  return db.getFollowedSeries()
})

// Explicit per-series refresh (e.g. opening a show's Detail screen).
// Bypasses the daily throttle — the user asked for it right now.
ipcMain.handle('check-series-updates', async (_, tmdbId) => {
  const id = Number(tmdbId)
  if (!id) return { checked: false }
  const f = db.getFollowed(id)
  if (!f) return { checked: false, followed: false }
  try {
    if (!loadAppSettings().rememberOnlineProgress || !loadAppSettings().notifyNewEpisodes) {
      return { checked: false }
    }
  } catch { /* fall through and check */ }
  try {
    const result = await checkOneFollowedSeries(f, { explicit: true })
    return { checked: true, ...result }
  } catch (err) {
    console.warn('[Followed] explicit check failed for', id, err)
    return { checked: false }
  }
})

// ─── Followed movies: OTT release alerts ──────────────────────────────────

async function detectMovieDigitalDrop(
  tmdbId: number,
  title: string,
  info: any
): Promise<{ isReleased: boolean; ottPlatform?: string | null; digitalDate?: string | null }> {
  const tmdbParsed = parseMovieOttStatus(info)
  if (tmdbParsed.isReleased) {
    return tmdbParsed
  }

  // Never probe torrent feeds for a movie whose theatrical release hasn't even occurred yet.
  if (isFutureDate(info?.releaseDate)) {
    return { isReleased: false, ottPlatform: null, digitalDate: info?.digitalReleaseDate || null }
  }

  // Fallback: If TMDB hasn't updated watch providers or digital release dates yet,
  // query Torrentio (with qualityfilter=cam,screener) to see if a clean digital rip
  // (NF, AMZN, DSNP, ZEE5, JIO, ATVP, WEB-DL) has already dropped.
  try {
    const imdbId = info?.imdbId || await Promise.race([
      getImdbIdForTmdb('movie', tmdbId),
      new Promise<null>((_, reject) => setTimeout(() => reject(new Error('imdb lookup timeout')), 2500))
    ]).catch(() => null)

    if (imdbId) {
      const yearStr = info?.releaseDate ? String(info.releaseDate).slice(0, 4) : ''
      const searchTitle = String(title || info?.title || '').trim()

      const streams = await Promise.race([
        fetchTorrentioSources(imdbId, searchTitle, 'movie'),
        new Promise<any[]>((_, reject) => setTimeout(() => reject(new Error('torrentio timeout')), 3000))
      ]).catch(() => [])

      if (Array.isArray(streams) && streams.length > 0) {
        for (const s of streams) {
          const rawText = `${s.name || ''} ${s.title || ''}`
          // If searchTitle is provided, verify title relevance
          if (searchTitle && !isRelevanceMatch(rawText, searchTitle, 'movie', yearStr)) continue

          const detectedPlatform = detectDigitalPlatformFromTorrentText(rawText)
          if (detectedPlatform) {
            console.log(`[Followed Movie] Real-world digital drop confirmed for ${searchTitle || tmdbId} on ${detectedPlatform}`)
            return {
              isReleased: true,
              ottPlatform: detectedPlatform,
              digitalDate: new Date().toISOString()
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn('[detectMovieDigitalDrop] Fallback check skipped:', err)
  }

  return { isReleased: false, ottPlatform: null, digitalDate: info?.digitalReleaseDate || null }
}

async function checkOneFollowedMovie(f: any, opts: { explicit?: boolean } = {}): Promise<{ hasNew: boolean; isReleased: boolean; ottPlatform?: string | null }> {
  const tmdbId = Number(f.tmdb_id)
  if (!tmdbId) return { hasNew: false, isReleased: false }

  const info = await tmdb.fetchTmdbReleaseInfo(tmdbId, 'movie')
  const { isReleased, ottPlatform, digitalDate } = await detectMovieDigitalDrop(tmdbId, f.title || '', info)

  const wasAlreadyReleased = Boolean(f.is_released_ott)

  // If newly released on OTT (transition from 0 -> 1)
  if (isReleased && !wasAlreadyReleased) {
    console.log(`[Followed Movie] OTT drop detected for ${f.title || tmdbId} on ${ottPlatform || 'OTT'}`)
    db.touchFollowedMovieChecked(tmdbId, true, ottPlatform, true, digitalDate)

    // Trigger Desktop Notification if supported
    try {
      if (Notification.isSupported()) {
        const notif = new Notification({
          title: '🎬 OTT Release Alert!',
          body: `${f.title} is now streaming on ${ottPlatform || 'OTT'}! Tap to watch.`
        })
        notif.on('click', () => {
          const win = BrowserWindow.getAllWindows()[0]
          if (win && !win.isDestroyed()) {
            if (win.isMinimized()) win.restore()
            win.focus()
            win.webContents.send('open-shared-media', { type: 'movie', tmdbId })
          }
        })
        notif.show()
      }
    } catch (notifErr) {
      console.warn('[Followed Movie] Notification error:', notifErr)
    }

    return { hasNew: true, isReleased: true, ottPlatform }
  }

  db.touchFollowedMovieChecked(tmdbId, isReleased, ottPlatform, false, digitalDate)
  return { hasNew: false, isReleased, ottPlatform }
}

ipcMain.handle('follow-movie', async (_, input) => {
  const tmdbId = Number(input?.tmdb_id)
  if (!tmdbId) return { followed: false }
  const followResult = db.upsertFollowedMovie({
    tmdb_id: tmdbId,
    title: input.title,
    poster_path: input.poster_path,
    backdrop_path: input.backdrop_path,
    overview: input.overview,
    theatrical_date: input.theatrical_date || input.release_date
  })

  // Baseline check: adopt current state silently so already-released movies don't false alert
  try {
    const info = await tmdb.fetchTmdbReleaseInfo(tmdbId, 'movie')
    const { isReleased, ottPlatform, digitalDate } = await detectMovieDigitalDrop(tmdbId, input.title || '', info)
    db.setFollowedMovieBaseline(tmdbId, isReleased, digitalDate, ottPlatform)
    return {
      followed: true,
      isNew: Boolean(followResult?.isNew),
      isReleased,
      ottPlatform
    }
  } catch {
    return { followed: true, isNew: Boolean(followResult?.isNew), isReleased: false }
  }
})

ipcMain.handle('unfollow-movie', (_, tmdbId) => {
  db.unfollowMovie(Number(tmdbId))
  return { unfollowed: true }
})

ipcMain.handle('get-followed-movies', () => {
  return db.getFollowedMovies()
})

ipcMain.handle('mark-followed-movie-seen', (_, tmdbId) => {
  db.markFollowedMovieSeen(Number(tmdbId))
  return { seen: true }
})

ipcMain.handle('check-followed-movies-updates', async (_, opts?: { force?: boolean }) => {
  const followed = db.getFollowedMovies()
  const force = Boolean(opts?.force)
  for (const f of followed) {
    if (!force && f.is_released_ott) continue
    if (!force && !isFollowCheckDue(f.last_checked)) continue
    try {
      await checkOneFollowedMovie(f, { explicit: force })
    } catch (err) {
      console.warn('[Followed Movie] update check failed for', f.tmdb_id, err)
    }
  }
  return db.getFollowedMovies()
})

ipcMain.handle('check-movie-updates', async (_, tmdbId) => {
  const id = Number(tmdbId)
  if (!id) return { checked: false }
  const f = db.getFollowedMovie(id)
  if (!f) return { checked: false, followed: false }
  try {
    const result = await checkOneFollowedMovie(f, { explicit: true })
    return { checked: true, ...result }
  } catch (err) {
    console.warn('[Followed Movie] explicit check failed for', id, err)
    return { checked: false }
  }
})

ipcMain.handle('select-folder', async () => {
  const result = await showAppOpenDialog({
    properties: ['openDirectory']
  })
  if (result.canceled || !result.filePaths?.[0]) return null
  const selectedPath = result.filePaths[0]

  if (isRootOrSystemDirectory(selectedPath)) {
    const parentWin = getDialogParentWindow() || BrowserWindow.getFocusedWindow()
    const boxOpts = {
      type: 'warning' as const,
      title: 'Invalid Media Folder',
      message: 'Scanning an entire drive root (like C:\\) or system directories is not allowed.',
      detail: 'Please select a specific folder where your movies or videos are located (such as Downloads, Movies, or Videos) to ensure fast and smooth app performance.'
    }
    if (parentWin) {
      dialog.showMessageBoxSync(parentWin, boxOpts)
    } else {
      dialog.showMessageBoxSync(boxOpts)
    }
    return null
  }

  return selectedPath
})

ipcMain.handle('get-videos', () => {
  return db.getVideos();
})

ipcMain.handle('play-video', (_, videoId: number) => {
  return db.getVideos().find((v: any) => v.id === videoId) || null
})

ipcMain.handle('get-video-progress', (_, videoId) => {
  return db.getVideoProgress(videoId)
})

ipcMain.on('update-video-progress', (_, videoId, time, completed, isClosing) => {
  if (typeof videoId !== 'number' || !Number.isFinite(videoId) || videoId <= 0) return; // Don't save progress for non-positive or invalid IDs (crashes DB FK constraint)
  try {
    db.updateVideoProgress(videoId, time, completed, Boolean(isClosing))
    if (isClosing) {
      broadcastLibraryUpdated()
    }
  } catch (err) {
    console.error('Failed to update video progress:', err)
  }
})

ipcMain.handle('get-continue-watching', () => {
  return db.getContinueWatching();
})

ipcMain.handle('get-stream-progress', (_, tmdbId, mediaType, season, episode) => {
  return db.getStreamProgress(Number(tmdbId), mediaType, season ?? null, episode ?? null)
})

ipcMain.on('update-stream-progress', (_, entry) => {
  if (!entry || !entry.tmdb_id) return
  // Gate on the persisted toggle so "off" means zero writes.
  try {
    if (!loadAppSettings().rememberOnlineProgress) return
  } catch { /* default to writing if settings unreadable */ }
  try {
    db.upsertStreamProgress(entry)
    if (entry.isClosing) {
      broadcastLibraryUpdated()
    }
  } catch (err) {
    console.error('[StreamProgress] update failed:', err)
  }
})

ipcMain.handle('get-stream-continue-watching', () => {
  try {
    if (!loadAppSettings().rememberOnlineProgress) return []
  } catch { /* fall through and return rows */ }
  return db.getStreamContinueWatching(10)
})

ipcMain.handle('delete-stream-progress', (_, tmdbId, mediaType, season, episode) => {
  return db.deleteStreamProgress(Number(tmdbId), mediaType, season ?? null, episode ?? null)
})

ipcMain.handle('get-stream-history', (_, limit) => {
  try {
    if (!loadAppSettings().rememberOnlineProgress) return []
  } catch { /* fall through and return rows */ }
  return db.getStreamHistory(Math.max(1, Math.min(200, Number(limit) || 100)))
})

ipcMain.handle('get-series-info', (_, seriesName) => {
  return db.getSeriesInfo(seriesName)
})

ipcMain.handle('set-preferred-video-version', (_, videoId: number) => {
  const changed = db.setPreferredVideoVersion(videoId)
  if (changed) {
    broadcastLibraryUpdated()
  }
  return changed
})

ipcMain.handle('get-folders', () => {
  return db.getFolders()
})

ipcMain.handle('export-user-backup', async () => {
  try {
    const result = await showAppSaveDialog({
      title: 'Export MyCinema Backup',
      defaultPath: getBackupDefaultPath(),
      filters: [
        { name: 'MyCinema Backup', extensions: ['json'] }
      ]
    })

    if (result.canceled || !result.filePath) {
      return { exported: false, canceled: true }
    }

    // Focus Tube is included even while the feature is switched off: turning it
    // off hides the tab and stops polling, but the user's categories,
    // subscriptions and watch progress are theirs and must survive a backup.
    // db.ts cannot import focusTube (focusTube already imports db), so the
    // snapshot is attached here where both are in scope.
    const ftData = focusTube.getBackupData()
    const backup = {
      app: 'MyCinema',
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      data: {
        ...db.getBackupData(),
        focusTube: ftData
      }
    }

    fs.writeFileSync(result.filePath, JSON.stringify(backup, null, 2), 'utf8')

    return {
      exported: true,
      filePath: result.filePath,
      folders: backup.data.folders.length,
      externalWatchlist: backup.data.watchlist.external.length,
      localWatchlist: backup.data.watchlist.local.length,
      favorites: backup.data.favorites.length,
      streamProgress: (backup.data.streamProgress || []).length,
      followedSeries: (backup.data.followedSeries || []).length,
      followedMovies: (backup.data.followedMovies || []).length,
      focusTubeCategories: (ftData?.categories || []).length,
      focusTubeChannels: (ftData?.channels || []).length
    }
  } catch (err) {
    console.error('[Backup] Export failed:', err)
    return {
      exported: false,
      error: err instanceof Error ? err.message : 'Export failed.'
    }
  }
})

ipcMain.handle('import-user-backup', async (): Promise<BackupImportSummary | { imported: false; canceled?: boolean; error?: string }> => {
  try {
    const result = await showAppOpenDialog({
      title: 'Import MyCinema Backup',
      properties: ['openFile'],
      filters: [
        { name: 'MyCinema Backup', extensions: ['json'] }
      ]
    })

    if (result.canceled || result.filePaths.length === 0) {
      return { imported: false, canceled: true }
    }

    const filePath = result.filePaths[0]
    const backup = parseBackupFile(filePath)
    const folders = Array.isArray(backup.data.folders) ? backup.data.folders : []
    const externalWatchlist = Array.isArray(backup.data.watchlist?.external) ? backup.data.watchlist.external : []
    const localWatchlist = Array.isArray(backup.data.watchlist?.local) ? backup.data.watchlist.local : []
    const favorites = Array.isArray(backup.data.favorites) ? backup.data.favorites : []
    const streamProgress = Array.isArray(backup.data.streamProgress) ? backup.data.streamProgress : []
    const followedSeries = Array.isArray(backup.data.followedSeries) ? backup.data.followedSeries : []
    const followedMovies = Array.isArray(backup.data.followedMovies) ? backup.data.followedMovies : []

    const summary: BackupImportSummary = {
      imported: true,
      filePath,
      foldersAdded: 0,
      foldersScanned: 0,
      foldersMissing: 0,
      externalWatchlistImported: 0,
      localWatchlistRestored: 0,
      favoritesRestored: 0,
      streamProgressRestored: 0,
      followedSeriesRestored: 0,
      followedMoviesRestored: 0
    }

    for (const folder of folders) {
      const folderPath = typeof folder === 'string' ? folder : folder?.path
      if (!folderPath || typeof folderPath !== 'string') continue

      const addResult = db.addFolder(folderPath)
      invalidateSafePathCache()
      summary.foldersAdded += addResult.changes

      if (!fs.existsSync(folderPath)) {
        summary.foldersMissing += 1
        continue
      }

      attachFolderWatcher(folderPath)
      await scanFolder(folderPath)
      summary.foldersScanned += 1
    }

    for (const item of externalWatchlist) {
      if (!item || typeof item.tmdb_id !== 'number' || !item.title || !['movie', 'series'].includes(item.type)) {
        continue
      }

      db.importExternalWatchlistItem(item)
      summary.externalWatchlistImported += 1
    }

    for (const item of localWatchlist) {
      if (!item || !['movie', 'series', 'video'].includes(item.type)) continue
      const restoreResult = db.restoreLocalWatchlistItem(item)
      summary.localWatchlistRestored += restoreResult.changes > 0 ? 1 : 0
    }

    for (const item of favorites) {
      if (!item || !['movie', 'series', 'video'].includes(item.type)) continue
      const restoreResult = db.restoreFavoriteItem(item)
      summary.favoritesRestored += restoreResult.changes > 0 ? 1 : 0
    }

    for (const item of streamProgress) {
      if (!item || typeof item.tmdb_id !== 'number' || !['movie', 'series'].includes(item.media_type)) continue
      const restoreResult = db.restoreStreamProgressRow(item)
      summary.streamProgressRestored += restoreResult.changes > 0 ? 1 : 0
    }

    for (const item of followedSeries) {
      if (!item || typeof item.tmdb_id !== 'number' || !item.title) continue
      const restoreResult = db.restoreFollowedSeriesRow(item)
      summary.followedSeriesRestored += restoreResult.changes > 0 ? 1 : 0
    }

    for (const item of followedMovies) {
      if (!item || typeof item.tmdb_id !== 'number' || !item.title) continue
      const restoreResult = db.restoreFollowedMovieRow(item)
      summary.followedMoviesRestored = (summary.followedMoviesRestored || 0) + (restoreResult.changes > 0 ? 1 : 0)
    }

    // Focus Tube, when the backup contains it. Restored regardless of whether
    // the feature is currently switched on, so a restore never quietly drops it.
    let ftCategoriesRestored = 0
    let ftChannelsRestored = 0
    try {
      const focusTubeData = (backup as any)?.data?.focusTube
      if (focusTubeData && Array.isArray(focusTubeData.categories)) {
        const ftRes = focusTube.restoreBackupData(focusTubeData)
        ftCategoriesRestored = ftRes.categoriesRestored
        ftChannelsRestored = ftRes.channelsRestored
        console.log(`[Backup] Restored Focus Tube: ${ftCategoriesRestored} categories, ${ftChannelsRestored} channels`)
      }
    } catch (err) {
      console.error('[Backup] Focus Tube restore failed:', err)
    }

    summary.focusTubeCategoriesRestored = ftCategoriesRestored
    summary.focusTubeChannelsRestored = ftChannelsRestored

    // Legacy backups may carry watchlist categories — absorb them into
    // collections the same way the startup migration does.
    try {
      const { migrated } = collections.migrateWatchlistCategoriesToCollections()
      if (migrated.length > 0) console.log(`[Collections] Absorbed restored watchlist lists: ${migrated.join(', ')}`)
    } catch (err) {
      console.error('[Collections] Post-restore migration failed:', err)
    }

    BrowserWindow.getAllWindows().forEach(w => {
      w.webContents.send('library-updated')
      w.webContents.send('ft-feed-updated', { type: 'restore' })
    })
    return summary
  } catch (err) {
    console.error('[Backup] Import failed:', err)
    return {
      imported: false,
      error: err instanceof Error ? err.message : 'Import failed.'
    }
  }
})

ipcMain.handle('remove-folder', (_, folderPath: string) => {
  detachFolderWatcher(folderPath) // stop watching before removing
  db.removeFolder(folderPath)
  invalidateSafePathCache()
  broadcastLibraryUpdated()
  return true
})

type DeleteMode = 'trash' | 'permanent' | 'metadata-only'

interface DeleteResult {
  ok: boolean
  deletedCount: number
  failedPaths: string[]
  errorCode?: string
  errorMessage?: string
  freedBytes: number
  removedMetadataOnly?: boolean
}

function classifyDeleteError(err: any): { code: string; message: string } {
  const code = String(err?.code || 'DELETE_FAILED')
  const rawMessage = String(err?.message || '')
  if (code === 'EPERM' || code === 'EACCES' || /access.*denied|permission|administrator/i.test(rawMessage)) {
    return {
      code,
      message: 'Permission denied. The file may be locked by another program or require Administrator permission.'
    }
  }
  if (code === 'EBUSY' || code === 'ENOTEMPTY' || /being used by another process|busy/i.test(rawMessage)) {
    return {
      code,
      message: 'This file is currently in use by another program. Close any open player or process and try again.'
    }
  }
  return {
    code,
    message: rawMessage || 'Could not delete the file from disk. It may be locked or require Administrator permission.'
  }
}

function getPathSizeBytes(targetPath: string): number {
  try {
    if (!fs.existsSync(targetPath)) return 0
    const stat = fs.statSync(targetPath)
    if (!stat.isDirectory()) return stat.size
    let total = 0
    for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
      const childPath = path.join(targetPath, entry.name)
      if (entry.isDirectory()) {
        total += getPathSizeBytes(childPath)
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(childPath).size
        } catch {
          // ignore unreadable entry
        }
      }
    }
    return total
  } catch {
    return 0
  }
}

async function deletePathWithMode(
  targetPath: string,
  mode: 'trash' | 'permanent'
): Promise<{ ok: boolean; freedBytes: number; errorCode?: string; errorMessage?: string }> {
  if (!fs.existsSync(targetPath)) {
    return { ok: true, freedBytes: 0 }
  }
  const sizeBytes = getPathSizeBytes(targetPath)
  let lastErr: any = null

  for (const delay of [0, 500, 1500]) {
    if (delay > 0) {
      await new Promise(resolve => setTimeout(resolve, delay))
    }
    try {
      if (!fs.existsSync(targetPath)) {
        return { ok: true, freedBytes: sizeBytes }
      }
      if (mode === 'trash') {
        await shell.trashItem(targetPath)
      } else {
        fs.rmSync(targetPath, { recursive: true, force: true, maxRetries: 2, retryDelay: 250 })
      }
      if (!fs.existsSync(targetPath)) {
        return { ok: true, freedBytes: sizeBytes }
      }
    } catch (err) {
      lastErr = err
    }
  }

  const classified = classifyDeleteError(lastErr)
  console.error(`[Delete] Failed to ${mode} "${targetPath}":`, lastErr)
  return {
    ok: false,
    freedBytes: 0,
    errorCode: classified.code,
    errorMessage: classified.message
  }
}

ipcMain.handle('delete-video-file', async (_, video: any, options?: { mode?: DeleteMode }): Promise<DeleteResult> => {
  const mode: DeleteMode = options?.mode || 'trash'
  try {
    const itemsToDelete = db.getVideosToDelete(video)
    
    // Add fallback if array is empty but we have file_path (e.g. external media)
    if (itemsToDelete.length === 0 && video.file_path && video.id) {
      itemsToDelete.push({ id: video.id, file_path: video.file_path })
    }

    if (mode === 'metadata-only') {
      let removedCount = 0
      for (const item of itemsToDelete) {
        try {
          db.deleteVideoAndProgress(item.id)
          removedCount += 1
        } catch (err) {
          console.error('Error removing DB record:', err)
        }
      }
      if (removedCount > 0) {
        BrowserWindow.getAllWindows().forEach(w => {
          w.webContents.send('library-updated')
        })
      }
      return {
        ok: removedCount > 0,
        deletedCount: removedCount,
        failedPaths: [],
        freedBytes: 0,
        removedMetadataOnly: true
      }
    }

    // Stop any active torrents associated with these files before deleting
    const downloadRoot = getDownloadPath()
    const defaultDownloadRoot = path.join(app.getPath('downloads'), 'MyCinema')
    const allowedRoots = [downloadRoot, defaultDownloadRoot].filter(Boolean)
    for (const item of itemsToDelete) {
      if (item.file_path && allowedRoots.some(root => isPathInsideRoot(item.file_path, root))) {
        const root = allowedRoots.find(r => isPathInsideRoot(item.file_path, r))!
        const relative = path.relative(root, item.file_path)
        const torrentId = relative.split(path.sep)[0]
        if (torrentId) {
          const torrent = activeTorrents.get(torrentId)
          if (torrent) {
            pausedTorrentIds.delete(torrentId)
            clearTorrentProgressInterval(torrentId)
            await destroyTorrentForDelete(torrent)
            activeTorrents.delete(torrentId)
          }
        }
      }
    }

    let deletedCount = 0
    let freedBytes = 0
    const failedPaths: string[] = []
    let firstErrorCode: string | undefined
    let firstErrorMessage: string | undefined
    const deletedTorrentDirs = new Set<string>()

    for (const item of itemsToDelete) {
      if (item.file_path && !isSafeFilePath(item.file_path)) {
        console.warn('[DeleteVideo] Blocked unsafe file_path deletion:', item.file_path)
        failedPaths.push(item.file_path)
        if (!firstErrorMessage) {
          firstErrorCode = 'UNSAFE_PATH'
          firstErrorMessage = 'Cannot delete a file outside safe media directories.'
        }
        continue
      }

      let fileDeleted = false
      if (item.file_path && fs.existsSync(item.file_path)) {
        if (isPathInsideRoot(item.file_path, downloadRoot)) {
          const relative = path.relative(downloadRoot, item.file_path)
          const torrentRoot = path.resolve(downloadRoot, relative.split(path.sep)[0])
          if (torrentRoot && deletedTorrentDirs.has(torrentRoot)) {
            fileDeleted = !fs.existsSync(torrentRoot)
          } else if (torrentRoot && fs.existsSync(torrentRoot)) {
            const res = await deletePathWithMode(torrentRoot, mode)
            if (res.ok) {
              deletedTorrentDirs.add(torrentRoot)
              fileDeleted = true
              freedBytes += res.freedBytes
            } else {
              failedPaths.push(item.file_path)
              if (!firstErrorMessage) {
                firstErrorCode = res.errorCode
                firstErrorMessage = res.errorMessage
              }
            }
          }
        } else {
          const res = await deletePathWithMode(item.file_path, mode)
          if (res.ok) {
            fileDeleted = true
            freedBytes += res.freedBytes
            try {
              const dir = path.dirname(item.file_path)
              if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
                fs.rmdirSync(dir)
              }
            } catch {
              // ignore non-empty or locked parent cleanup
            }
          } else {
            failedPaths.push(item.file_path)
            if (!firstErrorMessage) {
              firstErrorCode = res.errorCode
              firstErrorMessage = res.errorMessage
            }
          }
        }
      } else if (item.file_path) {
        fileDeleted = true
      }

      if (fileDeleted) {
        try {
          db.deleteVideoAndProgress(item.id)
          deletedCount += 1
          // Auto-remove corresponding download row so Downloads stays 100% clean
          try {
            const allDownloads = db.getDownloads()
            for (const dl of allDownloads) {
              const matchesPath = dl.downloadPath && (dl.downloadPath === item.file_path || isPathInsideRoot(item.file_path, dl.downloadPath))
              const matchesExactSeriesEp = Boolean(
                dl.tmdbId && video?.tmdb_id &&
                Number(dl.tmdbId) === Number(video.tmdb_id) &&
                video?.type === 'series' &&
                dl.season != null && dl.episode != null &&
                Number(dl.season) === Number(video?.season) &&
                Number(dl.episode) === Number(video?.episode)
              )
              const matchesMovie = Boolean(
                dl.tmdbId && video?.tmdb_id &&
                Number(dl.tmdbId) === Number(video.tmdb_id) &&
                video?.type === 'movie'
              )
              if (matchesPath || matchesExactSeriesEp || matchesMovie) {
                db.removeDownloadRow(dl.id)
                downloadRecordsCache.delete(dl.id)
              }
            }
          } catch (dlErr) {
            console.warn('[DeleteVideo] Error cleaning download rows:', dlErr)
          }
        } catch (err) {
          console.error('Error removing DB record:', err)
        }
      }
    }
    
    if (deletedCount > 0) {
      BrowserWindow.getAllWindows().forEach(w => {
        w.webContents.send('library-updated')
        w.webContents.send('downloads-changed')
      })
    }

    return {
      ok: failedPaths.length === 0 && deletedCount > 0,
      deletedCount,
      failedPaths,
      errorCode: firstErrorCode,
      errorMessage: firstErrorMessage,
      freedBytes
    }
  } catch (error: any) {
    console.error('Failed to delete video file:', error)
    const classified = classifyDeleteError(error)
    return {
      ok: false,
      deletedCount: 0,
      failedPaths: video?.file_path ? [video.file_path] : [],
      errorCode: classified.code,
      errorMessage: classified.message,
      freedBytes: 0
    }
  }
})

ipcMain.handle('scan-folder', async (_, folderPath) => {
  if (!folderPath || isRootOrSystemDirectory(folderPath)) {
    console.warn(`[Scanner] Blocked attempt to scan root/system directory: "${folderPath}"`)
    return { ok: false, error: 'Root or system directories cannot be added.' }
  }
  db.addFolder(folderPath)
  invalidateSafePathCache()
  attachFolderWatcher(folderPath) // start watching immediately after adding
  await scanFolder(folderPath)
  return { ok: true }
})

ipcMain.handle('get-embedded-subtitles', async (_, filePath: string) => {
  const torrentId = getTorrentStreamIdFromPath(filePath)
  if (torrentId) {
    const local = await resolveTorrentLocalVideoPath(filePath)
    if (local) {
      return await getEmbeddedSubtitles(local)
    }
    return []
  }
  if (!isSafeFilePath(filePath)) {
    console.error(`[IPC] 403 Forbidden path in get-embedded-subtitles: ${filePath}`)
    return []
  }
  return await getEmbeddedSubtitles(filePath)
})

ipcMain.handle('get-embedded-audio', async (_, filePath: string) => {
  const torrentId = getTorrentStreamIdFromPath(filePath)
  if (torrentId) {
    return await getTorrentAudioTracks(torrentId, getTorrentStreamFileIndexFromPath(filePath))
  }
  if (!isSafeFilePath(filePath)) {
    console.error(`[IPC] 403 Forbidden path in get-embedded-audio: ${filePath}`)
    return []
  }
  return await getEmbeddedAudio(filePath)
})

ipcMain.handle('get-pending-external-file', () => {
  const file = pendingExternalFilePath;
  pendingExternalFilePath = null;
  return file;
})

ipcMain.on('get-pending-external-file-sync', (event) => {
  event.returnValue = pendingExternalFilePath;
})

function tokenizeSubtitleName(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .split(/[^a-z0-9]+/i)
    .filter(token =>
      token.length >= 2 &&
      !/^(srt|sub|vtt|utf|utf8|default|english|eng|en|cc|sdh|subtitles?)$/.test(token)
    )
}

type EpisodeSignature = {
  season?: number
  episode: number
}

function parseSeasonNumber(value: string): number | null {
  const match =
    value.match(/\bseason[\s._-]*(\d{1,2})\b/i) ||
    value.match(/\bs(\d{1,2})\b/i)

  if (!match) return null
  const season = Number(match[1])
  return Number.isFinite(season) ? season : null
}

function parseEpisodeSignature(value: string): EpisodeSignature | null {
  const normalized = value.toLowerCase()
  const seasonEpisodeMatch =
    normalized.match(/\bs(\d{1,2})[\s._-]*e(\d{1,3})\b/i) ||
    normalized.match(/\bseason[\s._-]*(\d{1,2})[\s._-]*(?:episode|ep)[\s._-]*(\d{1,3})\b/i) ||
    normalized.match(/\b(\d{1,2})x(\d{1,3})\b/i)

  if (seasonEpisodeMatch) {
    const season = Number(seasonEpisodeMatch[1])
    const episode = Number(seasonEpisodeMatch[2])
    if (Number.isFinite(season) && Number.isFinite(episode)) {
      return { season, episode }
    }
  }

  const episodeSeasonMatch = normalized.match(/\b(?:episode|ep)[\s._-]*(\d{1,3})\b[\s\S]*?\bseason[\s._-]*(\d{1,2})\b/i)
  if (episodeSeasonMatch) {
    const episode = Number(episodeSeasonMatch[1])
    const season = Number(episodeSeasonMatch[2])
    if (Number.isFinite(season) && Number.isFinite(episode)) {
      return { season, episode }
    }
  }

  const episodeOnlyMatch =
    normalized.match(/\b(?:episode|ep)[\s._-]*(\d{1,3})\b/i) ||
    normalized.match(/\be(\d{1,3})\b/i)

  if (episodeOnlyMatch) {
    const episode = Number(episodeOnlyMatch[1])
    if (Number.isFinite(episode)) return { episode }
  }

  return null
}

function getEpisodeSignature(filePath: string): EpisodeSignature | null {
  const baseName = path.basename(filePath, path.extname(filePath))
  const parentDir = path.basename(path.dirname(filePath))
  const signature = parseEpisodeSignature(baseName)
  const parentSeason = parseSeasonNumber(parentDir)

  if (signature) {
    return {
      season: signature.season ?? parentSeason ?? undefined,
      episode: signature.episode,
    }
  }

  if (!parentSeason) return null
  const leadingEpisodeMatch = baseName.match(/^(?:episode|ep)?[\s._-]*(\d{1,3})(?:\D|$)/i)
  if (!leadingEpisodeMatch) return null

  const episode = Number(leadingEpisodeMatch[1])
  return Number.isFinite(episode) ? { season: parentSeason, episode } : null
}

function isSubtitleEpisodeCompatible(videoFilePath: string, subtitlePath: string): boolean {
  const videoBaseName = path.basename(videoFilePath, path.extname(videoFilePath)).toLowerCase()
  const subtitleFileName = path.basename(subtitlePath).toLowerCase()
  const subtitleBaseName = path.basename(subtitlePath, path.extname(subtitlePath)).toLowerCase()

  if (
    subtitleFileName.includes('.opensubtitles.') &&
    !subtitleBaseName.startsWith(`${videoBaseName}.opensubtitles.`)
  ) {
    return false
  }

  const videoSignature = getEpisodeSignature(videoFilePath)
  if (!videoSignature) return true

  const subtitleSignature = getEpisodeSignature(subtitlePath)
  if (!subtitleSignature) return true

  if (
    videoSignature.season !== undefined &&
    subtitleSignature.season !== undefined &&
    videoSignature.season !== subtitleSignature.season
  ) {
    return false
  }

  return videoSignature.episode === subtitleSignature.episode
}

function scoreSubtitleCandidate(videoFilePath: string, subtitlePath: string): number {
  const videoBaseName = path.basename(videoFilePath, path.extname(videoFilePath)).toLowerCase()
  const subtitleFileName = path.basename(subtitlePath).toLowerCase()
  const subtitleBaseName = path.basename(subtitlePath, path.extname(subtitlePath)).toLowerCase()

  if (subtitleBaseName === videoBaseName) return 1_000
  if (subtitleBaseName === `${videoBaseName}.en` || subtitleBaseName === `${videoBaseName}.eng`) return 980
  if (subtitleBaseName.startsWith(`${videoBaseName}.`) || subtitleBaseName.startsWith(`${videoBaseName} `)) return 940

  let score = 0
  const videoTokens = new Set(tokenizeSubtitleName(videoBaseName))
  for (const token of tokenizeSubtitleName(subtitleBaseName)) {
    if (videoTokens.has(token)) score += 25
  }

  const parentDir = path.basename(path.dirname(subtitlePath)).toLowerCase()
  if (parentDir === 'subs' || parentDir === 'subtitles') score += 10
  if (subtitleFileName.includes('opensubtitles')) score -= 15
  if (subtitleBaseName === 'english' || subtitleBaseName === 'eng' || subtitleBaseName === 'en') score -= 30

  return score
}

function findBestExternalSubtitle(videoFilePath: string): string | null {
  const dir = path.dirname(videoFilePath)
  const baseName = path.basename(videoFilePath, path.extname(videoFilePath))
  const candidatePaths = new Set<string>([
    path.join(dir, `${baseName}.srt`),
    path.join(dir, `${baseName}.en.srt`),
    path.join(dir, `${baseName}.eng.srt`),
    path.join(dir, 'English.srt'),
    path.join(dir, 'english.srt'),
    path.join(dir, 'subs', `${baseName}.srt`),
    path.join(dir, 'Subtitles', `${baseName}.srt`),
  ])

  const directoriesToScan = [
    dir,
    path.join(dir, 'subs'),
    path.join(dir, 'Subtitles'),
  ]

  for (const scanDir of directoriesToScan) {
    if (!fs.existsSync(scanDir)) continue
    for (const entry of fs.readdirSync(scanDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      if (path.extname(entry.name).toLowerCase() !== '.srt') continue
      candidatePaths.add(path.join(scanDir, entry.name))
    }
  }

  const rankedCandidates = Array.from(candidatePaths)
    .filter(candidate => fs.existsSync(candidate))
    .filter(candidate => isSubtitleEpisodeCompatible(videoFilePath, candidate))
    .map(candidate => ({ candidate, score: scoreSubtitleCandidate(videoFilePath, candidate) }))
    .sort((a, b) => b.score - a.score)

  if (rankedCandidates.length === 0) return null
  if (rankedCandidates[0].score < 30) return null
  return rankedCandidates[0].candidate
}

ipcMain.handle('get-subtitles', async (_, filePath: string) => {
  if (getTorrentStreamIdFromPath(filePath)) {
    return null
  }
  if (!isSafeFilePath(filePath)) {
    console.error(`[IPC] 403 Forbidden path in get-subtitles: ${filePath}`)
    return null
  }
  try {
    return findBestExternalSubtitle(filePath)
  } catch (error) {
    console.error('Failed to get subtitles:', error)
    return null
  }
})

// Pre-convert subtitle track to static WebVTT file to avoid live FFmpeg streaming glitches during playback
ipcMain.handle('pre-convert-subtitle', async (_, filePath: string, trackIndex: number, isExternal: boolean) => {
  let targetPath = filePath
  const torrentId = getTorrentStreamIdFromPath(filePath)
  if (torrentId) {
    const local = await resolveTorrentLocalVideoPath(filePath)
    if (!local) return null
    targetPath = local
  } else if (!isSafeFilePath(filePath)) {
    console.error(`[IPC] 403 Forbidden path in pre-convert-subtitle: ${filePath}`)
    return null
  }
  try {
    const subsDir = path.join(app.getPath('userData'), 'subtitles')
    if (!fs.existsSync(subsDir)) fs.mkdirSync(subsDir, { recursive: true })
    
    // Include file metadata so a replaced/updated subtitle does not reuse an
    // older converted VTT with stale timings.
    const stat = fs.statSync(targetPath)
    const cacheKey = `${targetPath}-${trackIndex}-${stat.size}-${Math.floor(stat.mtimeMs)}`
    const hash = crypto.createHash('sha1').update(cacheKey).digest('hex').slice(0, 16)
    const outPath = path.join(subsDir, `${hash}.vtt`)
    
    // Return cached file if it already exists
    if (fs.existsSync(outPath)) {
      console.log(`[Subtitle] Serving cached WebVTT: ${outPath}`)
      return outPath
    }
    
    console.log(`[Subtitle] Pre-converting track ${trackIndex} from "${targetPath}" to WebVTT...`)
    
    return new Promise<string | null>((resolve) => {
      const inputArgs = isExternal 
        ? [targetPath]           // external SRT: just input the SRT file directly
        : [targetPath]           // embedded: input the video file
      
      const mapTrack = isExternal ? '0:0' : `0:${trackIndex}`
      let settled = false
      let cmd: any = null
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        console.warn(`[Subtitle] Pre-conversion timed out after 90s for ${targetPath}`)
        try { cmd?.kill('SIGKILL') } catch {}
        if (fs.existsSync(outPath)) try { fs.unlinkSync(outPath) } catch {}
        resolve(null)
      }, 90000)

      cmd = ffmpeg(inputArgs[0])
        .outputOptions([`-map ${mapTrack}`, '-c:s webvtt', '-f webvtt'])
        .output(outPath)
        .on('end', () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          console.log(`[Subtitle] Pre-conversion done: ${outPath}`)
          resolve(outPath)
        })
        .on('error', (err) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          console.error(`[Subtitle] Pre-conversion failed:`, err.message)
          // Clean up partial file
          if (fs.existsSync(outPath)) try { fs.unlinkSync(outPath) } catch {}
          resolve(null)
        })
      
      cmd.run()
    })
  } catch (err) {
    console.error('[Subtitle] pre-convert-subtitle error:', err)
    return null
  }
})




// ─── Open Folder in Explorer ─────────────────────────────────────────────────
ipcMain.handle('open-folder', (_event, filePath: string) => {
  let targetPath = filePath
  if (!fs.existsSync(targetPath) && typeof targetPath === 'string' && targetPath.toLowerCase().endsWith('.part')) {
    const stripped = targetPath.slice(0, -5)
    if (fs.existsSync(stripped)) {
      targetPath = stripped
    }
  }
  if (!isSafeFilePath(targetPath)) {
    console.error(`[IPC] 403 Forbidden path in open-folder: ${targetPath}`)
    return false
  }
  if (!fs.existsSync(targetPath)) {
    console.warn(`[IPC] open-folder missing file: ${targetPath}`)
    return false
  }
  shell.showItemInFolder(targetPath)
  return true
})

ipcMain.handle('open-downloads-folder', () => {
  const dlPath = getDownloadPath()
  if (!fs.existsSync(dlPath)) fs.mkdirSync(dlPath, { recursive: true })
  shell.openPath(dlPath)
})

ipcMain.handle('get-downloads-storage', async () => {
  const dlPath = getDownloadPath()
  try {
    if (!fs.existsSync(dlPath)) fs.mkdirSync(dlPath, { recursive: true })
    const stats = await fs.promises.statfs(dlPath)
    const blockSize = Number(stats.bsize || 0)
    const total = Number(stats.blocks || 0) * blockSize
    const free = Number((stats as any).bavail ?? stats.bfree ?? 0) * blockSize
    const used = Math.max(0, total - free)

    return {
      path: dlPath,
      free,
      total,
      used,
      percentUsed: total > 0 ? Math.min(100, Math.max(0, (used / total) * 100)) : 0
    }
  } catch (err: any) {
    console.error('[Storage] Failed to read downloads storage:', err?.message || err)
    return {
      path: dlPath,
      free: 0,
      total: 0,
      used: 0,
      percentUsed: 0,
      error: err?.message || 'Unable to read storage'
    }
  }
})

// ─── Get Media Info via ffprobe ───────────────────────────────────────────────
ipcMain.handle('get-media-info', (_event, filePath: string): Promise<any> => {
  return new Promise((resolve) => {
    if (!isSafeFilePath(filePath)) {
      console.error(`[IPC] 403 Forbidden path in get-media-info: ${filePath}`)
      resolve({ error: 'Access denied' })
      return
    }
    if (!fs.existsSync(filePath)) {
      resolve({ error: 'File not found' })
      return
    }

    const stat = fs.statSync(filePath)
    const fileSizeBytes = stat.size

    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) {
        resolve({ error: err.message })
        return
      }

      const format = metadata.format || {}
      const streams = metadata.streams || []

      const videoStream = streams.find((s: any) => s.codec_type === 'video')
      const audioStreams = streams.filter((s: any) => s.codec_type === 'audio')
      const subtitleStreams = streams.filter((s: any) => s.codec_type === 'subtitle')

      const formatFileSize = (bytes: number) => {
        if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`
        if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`
        return `${(bytes / 1e3).toFixed(0)} KB`
      }

      const formatBitrate = (bps?: number) => {
        if (!bps) return null
        if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} Mbps`
        return `${(bps / 1e3).toFixed(0)} Kbps`
      }

      const parseFrameRate = (r?: string) => {
        if (!r) return null
        const parts = r.split('/')
        if (parts.length === 2) {
          const fps = parseFloat(parts[0]) / parseFloat(parts[1])
          return isNaN(fps) ? null : `${fps.toFixed(2).replace(/\.00$/, '')} fps`
        }
        return r
      }

      const channelLayout = (s: any) => {
        if (s.channel_layout) return s.channel_layout
        const ch = s.channels
        if (ch === 1) return 'Mono'
        if (ch === 2) return 'Stereo'
        if (ch === 6) return '5.1'
        if (ch === 8) return '7.1'
        return ch ? `${ch}ch` : null
      }

      resolve({
        file: {
          name: path.basename(filePath),
          path: filePath,
          size: formatFileSize(fileSizeBytes),
          sizeBytes: fileSizeBytes,
        },
        container: {
          format: (format.format_long_name || format.format_name || '').replace('Matroska / WebM', 'MKV'),
          duration: format.duration ? parseFloat(format.duration as any) : null,
          bitrate: formatBitrate(format.bit_rate ? parseInt(format.bit_rate as any) : undefined),
        },
        video: videoStream ? {
          codec: videoStream.codec_name?.toUpperCase() || null,
          codecLong: videoStream.codec_long_name || null,
          width: videoStream.width || null,
          height: videoStream.height || null,
          resolution: videoStream.width && videoStream.height ? `${videoStream.width}×${videoStream.height}` : null,
          frameRate: parseFrameRate(videoStream.r_frame_rate),
          bitDepth: videoStream.bits_per_raw_sample ? `${videoStream.bits_per_raw_sample}-bit` : null,
          colorSpace: videoStream.color_space || null,
          bitrate: formatBitrate(videoStream.bit_rate ? parseInt(videoStream.bit_rate as any) : undefined),
          profile: videoStream.profile || null,
        } : null,
        audio: audioStreams.map((s: any, i: number) => ({
          index: i + 1,
          codec: s.codec_name?.toUpperCase() || null,
          channels: channelLayout(s),
          sampleRate: s.sample_rate ? `${parseInt(s.sample_rate) / 1000} kHz` : null,
          language: s.tags?.language || s.tags?.lang || null,
          title: s.tags?.title || null,
          bitrate: formatBitrate(s.bit_rate ? parseInt(s.bit_rate as any) : undefined),
        })),
        subtitles: subtitleStreams.map((s: any, i: number) => ({
          index: i + 1,
          codec: s.codec_name?.toUpperCase() || null,
          language: s.tags?.language || s.tags?.lang || null,
          title: s.tags?.title || null,
        })),
      })
    })
  })
})

// ─── Local Video Management Utilities (Videos Tab Upgrade) ─────────────────────
ipcMain.handle('update-video-title', async (_event, id: number, newTitle: string) => {
  if (!id || typeof newTitle !== 'string' || !newTitle.trim()) {
    return { success: false, error: 'Invalid ID or title' }
  }
  try {
    const cleanTitle = newTitle.trim()
    db.updateVideoTitle(id, cleanTitle)
    BrowserWindow.getAllWindows().forEach(w => {
      try {
        if (!w.isDestroyed() && !w.webContents.isDestroyed()) {
          w.webContents.send('library-updated')
        }
      } catch {}
    })
    return { success: true, title: cleanTitle }
  } catch (err: any) {
    console.error('[IPC] Failed to update video title:', err)
    return { success: false, error: err.message }
  }
})

ipcMain.handle('get-local-video-stats', async (_event, videoIdsOrPaths: Array<number | string>) => {
  const results: Record<string, any> = {}
  if (!Array.isArray(videoIdsOrPaths)) return results

  const formatBytes = (bytes: number) => {
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`
    if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`
    if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(0)} KB`
    return `${bytes} B`
  }

  for (const item of videoIdsOrPaths) {
    try {
      let filePath = ''
      let videoId: number | null = null

      if (typeof item === 'number') {
        videoId = item
        const v = db.getVideoById(item)
        if (v?.file_path) filePath = v.file_path
      } else if (typeof item === 'string') {
        filePath = item
      }

      if (!filePath || !fs.existsSync(filePath)) {
        results[String(item)] = { exists: false }
        continue
      }

      const stat = fs.statSync(filePath)
      const ext = path.extname(filePath).replace('.', '').toUpperCase()
      const dir = path.dirname(filePath)
      const folderName = path.basename(dir)
      const fileName = path.basename(filePath)

      // Auto-backfill DB if size or mtime missing
      if (videoId && stat.size > 0) {
        try {
          db.updateVideoFileSizeAndMtime(videoId, stat.size, Math.round(stat.mtimeMs))
        } catch {}
      }

      results[String(item)] = {
        exists: true,
        path: filePath,
        size: stat.size,
        sizeFormatted: formatBytes(stat.size),
        mtime: Math.round(stat.mtimeMs),
        birthtime: Math.round(stat.birthtimeMs),
        extension: ext,
        folderName: folderName,
        fileName: fileName
      }
    } catch {
      results[String(item)] = { exists: false }
    }
  }
  return results
})

ipcMain.handle('regenerate-video-thumbnail', async (_event, videoId: number, timestamp?: number) => {
  try {
    const video = db.getVideoById(videoId)
    if (!video || !video.file_path || !fs.existsSync(video.file_path)) {
      return { success: false, error: 'Video file not found' }
    }
    const newPoster = await extractOfflineThumbnail(video.file_path, video.id, video.duration || 0, timestamp)
    if (newPoster) {
      db.updateVideoPosterPath(videoId, newPoster)
      BrowserWindow.getAllWindows().forEach(w => {
        try {
          if (!w.isDestroyed() && !w.webContents.isDestroyed()) {
            w.webContents.send('library-updated')
          }
        } catch {}
      })
      return { success: true, posterPath: newPoster }
    }
    return { success: false, error: 'Failed to extract frame' }
  } catch (err: any) {
    console.error('[IPC] regenerate-video-thumbnail error:', err)
    return { success: false, error: err.message }
  }
})

ipcMain.handle('get-seek-preview-thumbnail', async (_event, filePath: string, time: number): Promise<string | null> => {
  if (!isSafeFilePath(filePath)) {
    console.error(`[IPC] 403 Forbidden path in get-seek-preview-thumbnail: ${filePath}`)
    return null
  }

  const safeTime = Number.isFinite(time) ? Math.max(0, time) : 0
  return generateSeekPreviewThumbnail(filePath, safeTime)
})

ipcMain.handle('clear-all-data', async () => {
  try {
    const parentWin = getDialogParentWindow()
    const boxOpts = {
      type: 'warning' as const,
      buttons: ['Cancel', 'Clear Everything'],
      defaultId: 0,
      cancelId: 0,
      title: 'Clear All Data',
      message: 'Are you absolutely sure?',
      detail: 'This will delete your entire library, all watch progress, and reset all settings. This action cannot be undone.',
      noLink: true
    }
    const { response } = parentWin
      ? await dialog.showMessageBox(parentWin, boxOpts)
      : await dialog.showMessageBox(boxOpts)

    if (response === 0) return false

    console.log('[Main] Starting full data wipe...')

    // 0. Stop active workers & handles before deleting files (prevents Windows EBUSY/EPERM locks)
    try { folderWatchers.forEach(w => w.close()); folderWatchers.clear() } catch {}
    try { stopFocusTubePolling() } catch {}
    try { mpvPlayerManager?.dispose() } catch {}
    try { closeFtPip() } catch {}
    try { httpDownloader.pauseAllActiveHttpDownloads() } catch {}
    try {
      torrentProgressIntervals.forEach(interval => clearInterval(interval))
      torrentProgressIntervals.clear()
      activeTorrents.forEach(t => { try { t.destroy() } catch {} })
      activeTorrents.clear()
      cleanupAllTempStreams()
      activeExtractionControllers.forEach(c => { try { c.abort() } catch {} })
      activeExtractionControllers.clear()
    } catch {}

    // 1. Close database
    try { db.default.close() } catch {}
    cachedAppSettings = null
    cachedDownloadDirPath = null
    invalidateSafePathCache()

    // 2. Clear Electron session (localStorage, cookies, IndexedDB, etc)
    await session.defaultSession.clearStorageData()

    // 3. Define paths to delete
    const userData = app.getPath('userData')
    const toDelete = [
      join(userData, 'mycinema.db'),
      join(userData, 'mycinema.db-wal'),
      join(userData, 'mycinema.db-shm'),
      join(userData, 'poster_cache'),
      join(userData, 'posters'),
      join(userData, 'subtitles'),
      join(userData, 'tmdb_list_cache'),
      join(userData, 'seek_previews'),
      join(userData, 'window-state.json'),
      join(userData, 'app-settings.json'),
      join(userData, 'Local Storage'),
      join(userData, 'Session Storage'),
      join(userData, 'Cache'),
      join(userData, 'Network'),
      join(app.getPath('temp'), 'MyCinemaStreams')
    ]

    // 4. Delete files/folders
    for (const p of toDelete) {
      if (fs.existsSync(p)) {
        try {
          fs.rmSync(p, { recursive: true, force: true })
          console.log(`[Main] Deleted: ${p}`)
        } catch (e: any) {
          console.warn(`[Main] Could not delete ${p}: ${e.message}`)
        }
      }
    }

    // 5. Relaunch
    console.log('[Main] Wipe complete. Relaunching...')
    app.relaunch()
    app.exit(0)
    
    return true
  } catch (err) {
    console.error('[Main] Clear all data failed:', err)
    return false
  }
})

// ─── Auto Updater Setup ──────────────────────────────────────────────────────

const UPDATE_STARTUP_DELAY_MS = 15 * 1000
const UPDATE_CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000

export interface UpdaterStatusPayload {
  status: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'
  version?: string
  percent?: number
  releaseSummary?: string
  error?: string
  checkedAt?: string
}

function extractReleaseSummary(rawNotes: unknown): string | undefined {
  let text = ''
  if (typeof rawNotes === 'string') {
    text = rawNotes
  } else if (Array.isArray(rawNotes)) {
    text = rawNotes
      .map((entry: any) => (typeof entry === 'string' ? entry : entry?.note || ''))
      .filter(Boolean)
      .join(' ')
  }
  if (!text) return undefined
  const cleaned = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[#*_`>\[\]]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return undefined
  return cleaned.length > 130 ? `${cleaned.slice(0, 127).trimEnd()}...` : cleaned
}

let isInstallingUpdate = false
let autoUpdaterInitialized = false
let readyUpdateVersion: string | null = null
let notifiedUpdateVersion: string | null = null
let updateStartupTimer: NodeJS.Timeout | null = null
let updatePollInterval: NodeJS.Timeout | null = null
let currentUpdaterState: UpdaterStatusPayload = { status: 'idle' }

function setUpdaterState(patch: UpdaterStatusPayload): void {
  currentUpdaterState = {
    ...patch,
    checkedAt: patch.checkedAt ?? currentUpdaterState.checkedAt ?? new Date().toISOString()
  }
  broadcastToWindows('update-status-changed', currentUpdaterState)
}

function clearAutoUpdaterTimers(): void {
  if (updateStartupTimer) {
    clearTimeout(updateStartupTimer)
    updateStartupTimer = null
  }
  if (updatePollInterval) {
    clearInterval(updatePollInterval)
    updatePollInterval = null
  }
}

ipcMain.handle('get-update-status', () => ({
  ...currentUpdaterState,
  ready: Boolean(readyUpdateVersion),
  version: readyUpdateVersion ?? currentUpdaterState.version ?? undefined
}))

ipcMain.handle('check-for-updates', async () => {
  if (!app.isPackaged) {
    const devState: UpdaterStatusPayload = {
      status: 'not-available',
      version: app.getVersion(),
      checkedAt: new Date().toISOString()
    }
    setUpdaterState(devState)
    return { ...devState, devMode: true }
  }
  if (currentUpdaterState.status === 'checking' || currentUpdaterState.status === 'downloading') {
    return currentUpdaterState
  }
  try {
    setUpdaterState({ status: 'checking', checkedAt: new Date().toISOString() })
    await autoUpdater.checkForUpdates()
    return currentUpdaterState
  } catch (err: any) {
    const errState: UpdaterStatusPayload = {
      status: 'error',
      error: err?.message || 'Could not check for updates.',
      checkedAt: new Date().toISOString()
    }
    setUpdaterState(errState)
    return errState
  }
})

ipcMain.on('install-update', () => {
  if (isInstallingUpdate) return
  isInstallingUpdate = true
  clearAutoUpdaterTimers()
  try {
    // With nsis.oneClick: true, isSilent=false displays NSIS's minimal centered
    // progress dialog with zero prompts and relaunches the app automatically.
    autoUpdater.quitAndInstall(false, true)
  } catch (err) {
    isInstallingUpdate = false
    console.error('[AutoUpdater] quitAndInstall failed:', err)
  }
})

function setupAutoUpdater(_win: BrowserWindow): void {
  // Only run auto-update in packaged (production) builds
  if (!app.isPackaged || autoUpdaterInitialized) return
  autoUpdaterInitialized = true

  // Automatic background download + live sidebar progress + optional install on quit:
  // updates download quietly with visual feedback, notify once ready, and apply smoothly.
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.autoRunAppAfterInstall = true

  autoUpdater.on('checking-for-update', () => {
    setUpdaterState({ status: 'checking', checkedAt: new Date().toISOString() })
  })

  autoUpdater.on('update-available', (info) => {
    const releaseSummary = extractReleaseSummary((info as any)?.releaseNotes)
    setUpdaterState({
      status: 'available',
      version: info?.version ?? undefined,
      releaseSummary,
      checkedAt: new Date().toISOString()
    })
  })

  autoUpdater.on('update-not-available', (info) => {
    setUpdaterState({ status: 'not-available', version: info?.version ?? app.getVersion(), checkedAt: new Date().toISOString() })
  })

  autoUpdater.on('download-progress', (progress) => {
    setUpdaterState({
      status: 'downloading',
      version: currentUpdaterState.version,
      releaseSummary: currentUpdaterState.releaseSummary,
      percent: Math.round(Number(progress?.percent || 0))
    })
  })

  autoUpdater.on('update-downloaded', (info) => {
    readyUpdateVersion = info?.version ?? null
    const releaseSummary =
      extractReleaseSummary((info as any)?.releaseNotes) ?? currentUpdaterState.releaseSummary
    setUpdaterState({
      status: 'downloaded',
      version: readyUpdateVersion ?? undefined,
      releaseSummary,
      percent: 100
    })
    broadcastToWindows('update-downloaded', {
      version: readyUpdateVersion ?? undefined,
      releaseSummary
    })

    // Show a single native Windows notification per downloaded version
    if (readyUpdateVersion && notifiedUpdateVersion !== readyUpdateVersion) {
      notifiedUpdateVersion = readyUpdateVersion
      try {
        if (Notification.isSupported()) {
          const notif = new Notification({
            title: `MyCinema v${readyUpdateVersion} is ready`,
            body: releaseSummary
              ? `${releaseSummary} — Click to view and restart.`
              : 'A new update has finished downloading. Click to restart and install.',
            silent: false
          })
          notif.on('click', () => {
            const win = _win && !_win.isDestroyed() ? _win : BrowserWindow.getAllWindows()[0]
            if (win && !win.isDestroyed()) {
              if (win.isMinimized()) win.restore()
              win.show()
              win.focus()
              win.webContents.send('open-updates-tab')
            }
          })
          notif.show()
        }
      } catch (err) {
        console.warn('[AutoUpdater] Desktop notification failed:', err)
      }
    }
  })

  autoUpdater.on('error', (err) => {
    isInstallingUpdate = false
    console.error('Auto updater error:', err.message)
    setUpdaterState({ status: 'error', error: err?.message || 'Update failed.' })
  })

  // Delay initial check past app startup & media warmup so boot stays instant
  updateStartupTimer = setTimeout(() => {
    updateStartupTimer = null
    autoUpdater.checkForUpdates().catch(err => console.error('Update check failed:', err))
    updatePollInterval = setInterval(() => {
      autoUpdater.checkForUpdates().catch(() => {})
    }, UPDATE_CHECK_INTERVAL_MS)
  }, UPDATE_STARTUP_DELAY_MS)
}

// ─── WebTorrent Download Engine ──────────────────────────────────────────────
let webtorrentClient: any = null
const activeTorrents = new Map<string, any>() // id -> torrent instance
const torrentProgressIntervals = new Map<string, NodeJS.Timeout>()
const pausedTorrentIds = new Set<string>()

// ─── Temp Stream (watch & forget) Engine ────────────────────────────────────
const tempStreams = new Map<string, { torrent: any; folder: string; magnetUrl: string }>()

// Ground-truth torrent sizes (infohash -> total bytes) learned when metadata
// resolves. Provider-reported sizes are estimates and sometimes badly wrong
// (e.g. a per-file size stamped on a whole season pack: "5.82 GB" on a
// 50.5 GB torrent). Learned values override them in source lists.
const learnedTorrentSizes = new Map<string, number>()
function rememberTorrentSize(infoHash: string | undefined | null, length: number): void {
  if (!infoHash || !Number.isFinite(length) || length <= 0) return
  learnedTorrentSizes.set(infoHash.toLowerCase(), Math.floor(length))
  if (learnedTorrentSizes.size > 500) {
    const oldest = learnedTorrentSizes.keys().next().value
    if (oldest) learnedTorrentSizes.delete(oldest)
  }
}
function getLearnedTorrentSizeBytes(infoHash?: string | null, magnet?: string | null): number | null {
  const rawHash = (typeof infoHash === 'string' && infoHash)
    ? infoHash
    : getMagnetInfoHash(typeof magnet === 'string' ? magnet : null)
  if (!rawHash) return null
  return learnedTorrentSizes.get(rawHash.toLowerCase()) ?? null
}

// Persistent downloads that completed get their torrent destroyed — but a video
// element may still be streaming from them. Record their disk layout so the
// torrent:// and audio:// handlers can serve the files straight from disk.
const completedTorrentStreams = new Map<string, { folder: string; files: string[] }>()

function makeDiskFileStub(downloadId: string, fileName: string): any {
  const entry = completedTorrentStreams.get(downloadId)
  if (!entry) return null
  const localPath = path.join(entry.folder, fileName)
  if (!fs.existsSync(localPath)) return null
  const size = fs.statSync(localPath).size
  return {
    length: size,
    name: fileName,
    path: fileName,
    createReadStream: (opts: { start?: number; end?: number } = {}) =>
      fs.createReadStream(localPath, {
        start: opts.start ?? 0,
        end: opts.end ?? size - 1,
        highWaterMark: 5 * 1024 * 1024
      })
  }
}

function getTempStreamPath(): string {
  return path.join(app.getPath('temp'), 'MyCinemaStreams')
}

function purgeStaleTempStreamFolder(): void {
  try {
    const tempDir = getTempStreamPath()
    if (!fs.existsSync(tempDir)) return
    const items = fs.readdirSync(tempDir)
    for (const item of items) {
      const itemPath = path.join(tempDir, item)
      // Retry up to 3 times with short delays at startup — OS may still have
      // the folder indexed/scanned after a crash.
      ;(async () => {
        const delays = [0, 500, 1500]
        for (const delay of delays) {
          if (delay > 0) await new Promise(r => setTimeout(r, delay))
          try {
            if (!fs.existsSync(itemPath)) break
            fs.rmSync(itemPath, { recursive: true, force: true })
            console.log(`[TempStream] Startup cleanup purged stale temp stream folder: ${item}`)
            break
          } catch (err: any) {
            console.warn(`[TempStream] Startup purge attempt (delay=${delay}ms) failed for "${item}": ${err?.message}`)
          }
        }
      })()
    }
  } catch (err) {
    console.warn('[TempStream] Startup temp folder purge warning:', err)
  }
}

/**
 * Destroys a WebTorrent torrent instance and waits for the internal 'close'
 * event (or a timeout) before resolving. This ensures WebTorrent has released
 * all file descriptors before we attempt to delete the folder on disk.
 */
function destroyTorrentAndWait(torrent: any, timeoutMs = 5000): Promise<void> {
  if (!torrent || torrent.destroyed) return Promise.resolve()
  return new Promise<void>(resolve => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    try {
      // WebTorrent v2 supports a callback on destroy()
      torrent.destroy(done)
      // Also listen for the 'close' event as a belt-and-suspenders measure
      torrent.once?.('close', done)
    } catch {
      done()
    }
  })
}

/**
 * Delete a folder with exponential-backoff retries.
 * On Windows, antivirus / OS indexing can hold file handles for several
 * seconds after a torrent is destroyed. We retry up to maxAttempts times
 * before giving up, logging each failure.
 */
async function deleteWithRetry(folder: string, label: string, maxAttempts = 8): Promise<void> {
  const baseDelayMs = 250
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      if (!fs.existsSync(folder)) return // already gone
      fs.rmSync(folder, { recursive: true, force: true })
      if (attempt > 1) {
        console.log(`[TempStream] Deleted "${label}" on attempt ${attempt}`)
      }
      return
    } catch (err: any) {
      const delay = baseDelayMs * Math.pow(2, attempt - 1) // 250, 500, 1000, 2000, 4000, 8000 …
      console.warn(
        `[TempStream] Delete attempt ${attempt}/${maxAttempts} failed for "${label}" ` +
        `(${err?.code || err?.message}). Retrying in ${delay}ms …`
      )
      if (attempt < maxAttempts) {
        await new Promise(r => setTimeout(r, delay))
      } else {
        console.error(`[TempStream] Gave up deleting "${label}" after ${maxAttempts} attempts. ` +
          'The folder may remain on disk until the next app restart.')
      }
    }
  }
}

function cleanupTempStream(id: string): void {
  const entry = tempStreams.get(id)
  if (!entry) return
  console.log(`[TempStream] Cleaning up stream "${id}" (${entry.torrent ? entry.torrent.name || 'unnamed' : 'no torrent'})`)
  tempStreams.delete(id)
  // Destroy the torrent first and WAIT for its internal close event so that
  // WebTorrent releases all file handles before we try to delete the folder.
  // Then run the retry loop. All of this is fire-and-forget from the caller's
  // perspective (cleanupTempStream stays synchronous for API compatibility).
  ;(async () => {
    try {
      await destroyTorrentAndWait(entry.torrent)
    } catch { /* ignore — we still try to delete */ }
    if (entry.folder) {
      await deleteWithRetry(entry.folder, id)
    }
  })()
}

function cleanupAllTempStreams(): void {
  for (const id of Array.from(tempStreams.keys())) cleanupTempStream(id)
}

/**
 * Synchronous last-resort sweep of any temp stream folders that survived the
 * async cleanup (e.g. during app quit where we can't await async work).
 * Uses rmSync with OS-level retries so it works within the before-quit window.
 */
function forceSyncPurgeTempStreamFolder(): void {
  try {
    const tempDir = getTempStreamPath()
    if (!fs.existsSync(tempDir)) return
    const items = fs.readdirSync(tempDir)
    for (const item of items) {
      const itemPath = path.join(tempDir, item)
      try {
        fs.rmSync(itemPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
        console.log(`[TempStream] Force-sync purged: ${item}`)
      } catch (err: any) {
        console.warn(`[TempStream] Force-sync purge failed for "${item}": ${err?.message}`)
      }
    }
  } catch (err) {
    console.warn('[TempStream] Force-sync purge warning:', err)
  }
}

function clearTorrentProgressInterval(id: string): void {
  const interval = torrentProgressIntervals.get(id)
  if (interval) {
    clearInterval(interval)
    torrentProgressIntervals.delete(id)
  }
}

function markTorrentInactive(id: string): void {
  clearTorrentProgressInterval(id)
  // A finished/errored/cancelled torrent frees its slot reservation too.
  claimedDownloadSlots.delete(id)
  activeTorrents.delete(id)
}

async function getWebTorrentClient(): Promise<any> {
  if (!webtorrentClient) {
    // Hide the dynamic import from Vite/Rollup so it doesn't try to bundle ESM into CJS
    const dynamicImport = new Function('modulePath', 'return import(modulePath)')
    const mod = await dynamicImport('webtorrent')
    const WebTorrent = mod.default || mod
    
    webtorrentClient = new WebTorrent({
      // Privacy: DHT enabled for better magnet resolution, but with privacy caution
      dht: true,
      // Privacy: LSD disabled by default
      lsd: false,
      // Keep enough peers for healthy swarms without pushing home routers or CPU too hard.
      maxConns: 120,
    })
    
    webtorrentClient.on('error', (err: Error) => {
      console.error('[WebTorrent] Client error:', err.message)
    })
    const savedLimit = Number(loadAppSettings().downloadSpeedLimitBytes) || 0
    if (savedLimit > 0 && typeof webtorrentClient.throttleDownload === 'function') {
      try { webtorrentClient.throttleDownload(savedLimit) } catch {}
    }
  }
  return webtorrentClient
}


function formatBytes(bytes: any): string {
  // Some provider APIs (notably EZTV's size_bytes) return raw byte counts as
  // STRINGS. The old code passed strings straight through, so the UI showed
  // "3868391446" instead of "3.6 GB". Coerce numeric strings; leave already-
  // formatted values ("1.2 GB", "—") untouched.
  if (typeof bytes === 'string') {
    const trimmed = bytes.trim()
    if (trimmed !== '' && Number.isFinite(Number(trimmed))) {
      bytes = Number(trimmed)
    } else {
      return bytes
    }
  }
  if (typeof bytes !== 'number' || isNaN(bytes)) return '—'
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i]
}

function formatTime(seconds: any): string {
  if (typeof seconds === 'string') return seconds
  if (!isFinite(seconds) || seconds <= 0) return '—'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

const downloadRecordsCache = new Map<string, any>()
const downloadLastDbSaveTime = new Map<string, number>()

function broadcastProgress(id: string, torrent: any, status: string, errorMessage?: string): void {
  // Use memory cache first to avoid synchronous full-table disk SELECT * on every progress tick
  let existing = downloadRecordsCache.get(id)
  if (!existing) {
    try {
      existing = db.getDownloadById(id)
      if (existing) downloadRecordsCache.set(id, existing)
    } catch {
      existing = null
    }
  }

  // Calculate new progress percentage
  let newProgress = existing?.progress || 0
  if (status === 'done') {
    newProgress = 100
  } else if (torrent.progress !== undefined) {
    const rawPct = (Number(torrent.progress) || 0) * 100
    // WebTorrent/HTTP progress is ratio (0..1) or percentage (0..100)
    // Clamp to [0, 99.9] while downloading so it never exceeds 100% or jumps back and forth
    const clampedPct = Math.min(99.9, Math.max(0, rawPct > 100 ? 99.9 : rawPct))
    const calculated = Math.round(clampedPct * 100) / 100

    if (status === 'queued' && calculated === 0) {
      newProgress = 0
    } else if (calculated > newProgress) {
      newProgress = calculated
    }
  }
  newProgress = Math.max(0, Math.min(status === 'done' ? 100 : 99.9, newProgress))

  // Determine actual status - if it's "downloading" but has no size, it's resolving metadata
  let displayStatus = status
  if (status === 'downloading' && (!torrent.length || torrent.length === 0)) {
    displayStatus = 'connecting'
  }
  if (pausedTorrentIds.has(id) && displayStatus !== 'done' && displayStatus !== 'error') {
    displayStatus = 'paused'
  }

  const rawNameCandidate = torrent.name || (torrent as any)._myCinemaName || existing?.name || null
  const downloadPath = (torrent as any).path || (torrent as any)._myCinemaPath || existing?.downloadPath || null
  const archiveType =
    (torrent as any)._myCinemaArchiveType !== undefined
      ? (torrent as any)._myCinemaArchiveType
      : (existing?.archiveType ?? detectArchiveType(rawNameCandidate) ?? detectArchiveType(downloadPath) ?? null)

  const data: any = {
    id,
    title: (torrent as any)._myCinemaTitle || existing?.title || torrent.name || 'Download',
    name: rawNameCandidate,
    progress: newProgress,
    downloadSpeed: displayStatus === 'paused'
      ? '0 B/s'
      : torrent.downloadSpeed !== undefined 
      ? formatBytes(torrent.downloadSpeed || 0) + '/s' 
      : (existing?.downloadSpeed || '0 B/s'),
    timeRemaining: displayStatus === 'paused'
      ? '—'
      : torrent.timeRemaining !== undefined 
      ? formatTime(torrent.timeRemaining ? torrent.timeRemaining / 1000 : Infinity) 
      : (existing?.timeRemaining || '—'),
    status: displayStatus,
    // Only update size/downloaded if they are greater than 0, or if we don't have existing data
    size: status === 'done' && (torrent.length || torrent.downloaded)
      ? formatBytes(torrent.length || torrent.downloaded)
      : (torrent.length && torrent.length > 0) 
      ? formatBytes(torrent.length) 
      : (existing?.size || '—'),
    downloaded: status === 'done' && (torrent.length || torrent.downloaded)
      ? formatBytes(torrent.length || torrent.downloaded)
      : (torrent.downloaded && torrent.downloaded > 0) 
      ? formatBytes(torrent.downloaded) 
      : (existing?.downloaded || '0 B'),
    tmdbId: existing?.tmdbId || null,
    mediaType: existing?.mediaType || null,
    archiveType,
    downloadPath
  }
  if ((torrent as any)._myCinemaHasPlayableVideo !== undefined) {
    data.hasPlayableVideo = Boolean((torrent as any)._myCinemaHasPlayableVideo)
  } else if (existing?.hasPlayableVideo !== undefined) {
    data.hasPlayableVideo = existing.hasPlayableVideo
  }
  if (errorMessage) data.errorMessage = errorMessage

  // Keep memory cache updated synchronously so lookups are 0ms
  downloadRecordsCache.set(id, { ...existing, ...data })

  // Throttle SQLite disk writes:
  // Write immediately on state changes or completion; throttle progress updates to disk every 5s.
  const now = Date.now()
  const lastSave = downloadLastDbSaveTime.get(id) || 0
  const isStateChange = existing?.status !== displayStatus || displayStatus === 'done' || displayStatus === 'error' || displayStatus === 'paused'
  if (isStateChange || now - lastSave >= 5000) {
    downloadLastDbSaveTime.set(id, now)
    try {
      db.updateDownload(data)
    } catch (err) {
      console.warn('[Downloads] Failed to persist progress to DB:', err)
    }
  }

  BrowserWindow.getAllWindows().forEach(w => {
    if (!w.isDestroyed()) w.webContents.send('torrent-progress', data)
  })
}

httpDownloader.registerHttpProgressBroadcaster(broadcastProgress)
httpDownloader.registerDownloadDirResolver(getDownloadPath)
httpDownloader.registerHttpCompleteCallback((item) => {
  void pumpDownloadQueue()
  schedulePostDownloadPowerActionCheck()
  const diskInfo = inspectDownloadPathArchiveState([item.savePath], isVideoFilePath)
  const existingCached = downloadRecordsCache.get(item.id)
  const archiveType = diskInfo.hasPlayableVideo
    ? null
    : (diskInfo.archiveType ?? item.archiveType ?? detectArchiveType(item.savePath) ?? null)

  if (existingCached) {
    const updated = {
      ...existingCached,
      archiveType,
      hasPlayableVideo: diskInfo.hasPlayableVideo
    }
    downloadRecordsCache.set(item.id, updated)
    try { db.updateDownload(updated) } catch {}
    broadcastToWindows('torrent-progress', updated)
  }

  if (archiveType && !diskInfo.hasPlayableVideo) {
    void extractDownloadArchiveById(item.id, 'auto')
    return
  }

  const targetDir = path.dirname(item.savePath) || getDownloadPath()
  void scanFolder(targetDir).catch(err => {
    console.error('[HttpDownloader] Post-download library scan error:', err)
  })
})

// ─── IPC: Search TMDB ────────────────────────────────────────────────────────
// Read the key from the environment (injected by electron-vite from .env at build time).
// Never hardcode API keys in source files.
const TMDB_API_KEY = process.env.MAIN_VITE_TMDB_API_KEY || (import.meta as any).env?.MAIN_VITE_TMDB_API_KEY || ''
const OPENSUBTITLES_API_KEY = process.env.MAIN_VITE_OPENSUBTITLES_API_KEY || (import.meta as any).env?.MAIN_VITE_OPENSUBTITLES_API_KEY || ''

async function fetchSharedMediaByTmdbId(type: 'movie' | 'series', tmdbId: number): Promise<any | null> {
  const localVideo = db.findVideoByTmdbId(tmdbId) as any
  if (localVideo && (!localVideo.type || localVideo.type === type)) {
    return localVideo
  }

  if (!TMDB_API_KEY) {
    console.warn('[TMDB] TMDB_API_KEY is not set — cannot resolve shared media link')
    return null
  }

  const endpoint = type === 'series' ? 'tv' : 'movie'
  const data = await nodeHttpGet(`https://api.themoviedb.org/3/${endpoint}/${tmdbId}?api_key=${TMDB_API_KEY}&language=en-US`)
  if (!data || data.success === false) return null

  const title = type === 'series' ? data.name : data.title
  const releaseDate = type === 'series' ? data.first_air_date : data.release_date

  return {
    id: -tmdbId,
    title: title || 'Untitled',
    file_path: '',
    type,
    series_name: type === 'series' ? title || 'Untitled' : undefined,
    poster_path: data.poster_path ? `https://image.tmdb.org/t/p/w780${data.poster_path}` : undefined,
    backdrop_path: data.backdrop_path ? `https://image.tmdb.org/t/p/w1280${data.backdrop_path}` : undefined,
    overview: data.overview || undefined,
    tagline: data.tagline || undefined,
    genres: Array.isArray(data.genres) ? data.genres.map((genre: any) => genre.name).filter(Boolean).join(', ') : undefined,
    vote_average: typeof data.vote_average === 'number' ? data.vote_average : undefined,
    release_year: releaseDate ? Number(String(releaseDate).slice(0, 4)) : undefined,
    tmdb_id: tmdbId,
    isExternal: true
  }
}

function computeOpenSubtitlesHash(filePath: string): { moviehash: string; moviebytesize: number } | null {
  try {
    const stat = fs.statSync(filePath)
    const chunkSize = 64 * 1024
    if (stat.size < chunkSize * 2) return null

    const fd = fs.openSync(filePath, 'r')
    try {
      const buffer = Buffer.alloc(chunkSize)
      let hash = BigInt(stat.size)

      fs.readSync(fd, buffer, 0, chunkSize, 0)
      for (let i = 0; i < chunkSize; i += 8) {
        hash = (hash + buffer.readBigUInt64LE(i)) & BigInt('0xffffffffffffffff')
      }

      fs.readSync(fd, buffer, 0, chunkSize, stat.size - chunkSize)
      for (let i = 0; i < chunkSize; i += 8) {
        hash = (hash + buffer.readBigUInt64LE(i)) & BigInt('0xffffffffffffffff')
      }

      return {
        moviehash: hash.toString(16).padStart(16, '0'),
        moviebytesize: stat.size,
      }
    } finally {
      fs.closeSync(fd)
    }
  } catch (err: any) {
    console.error('[OpenSubtitles] Failed to compute movie hash:', err.message)
    return null
  }
}

function getReleaseTokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .split(/[^a-z0-9]+/i)
    .filter(token => token.length >= 3 && !/^(720p|1080p|2160p|480p|x264|x265|h264|h265|web|webrip|bluray|brrip|hdrip|dvdrip|aac|dts|yts|rarbg)$/.test(token))
}

function scoreSubtitleReleaseMatch(videoFilePath: string | undefined, releaseName: string, fileName: string): number {
  if (!videoFilePath) return 0
  const videoName = path.basename(videoFilePath, path.extname(videoFilePath)).toLowerCase()
  const combined = `${releaseName} ${fileName}`.toLowerCase()
  if (combined.includes(videoName)) return 100

  const videoTokens = new Set(getReleaseTokens(videoName))
  if (videoTokens.size === 0) return 0

  let score = 0
  for (const token of getReleaseTokens(combined)) {
    if (videoTokens.has(token)) score += 6
  }
  return Math.min(score, 60)
}

ipcMain.handle('search-tmdb', async (_, query: string) => {
  try {
    return await tmdb.searchTMDB(query)
  } catch (err) {
    console.error('[TMDB] Search error:', err)
    return []
  }
})

ipcMain.handle('fetch-trending', async (_, type: 'movie' | 'series', forceRefresh?: boolean) => {
  return await tmdb.fetchTrending(type, forceRefresh)
})

ipcMain.handle('get-end-screen-facts', async (_, params: { title: string; type: 'movie' | 'series'; year?: number | null; tmdbId?: number | null }) => {
  try {
    return await fetchEndScreenFacts(params)
  } catch {
    return null
  }
})

ipcMain.handle('fetch-trending-india', async (_, type: 'movie' | 'series' = 'movie', forceRefresh?: boolean) => {
  return await tmdb.fetchTrendingInIndia(type, forceRefresh)
})

ipcMain.handle('fetch-trending-kdrama', async (_, forceRefresh?: boolean) => {
  return await tmdb.fetchTrendingKdrama(forceRefresh)
})

ipcMain.handle('fetch-trending-anime', async (_, forceRefresh?: boolean) => {
  return await tmdb.fetchTrendingAnime(forceRefresh)
})

ipcMain.handle('fetch-trending-netflix', async (_, type: 'movie' | 'series', forceRefresh?: boolean) => {
  return await tmdb.fetchTrendingNetflix(type, forceRefresh)
})

ipcMain.handle('fetch-trending-prime-video', async (_, type: 'movie' | 'series', forceRefresh?: boolean) => {
  return await tmdb.fetchTrendingPrimeVideo(type, forceRefresh)
})

ipcMain.handle('fetch-trending-jiohotstar', async (_, type: 'movie' | 'series', forceRefresh?: boolean) => {
  return await tmdb.fetchTrendingJioHotstar(type, forceRefresh)
})

ipcMain.handle('fetch-trending-apple-tv', async (_, type: 'movie' | 'series', forceRefresh?: boolean) => {
  return await tmdb.fetchTrendingAppleTv(type, forceRefresh)
})

ipcMain.handle('fetch-recently-released', async (_, type: 'movie' | 'series', forceRefresh?: boolean) => {
  return await tmdb.fetchRecentlyReleased(type, forceRefresh)
})

ipcMain.handle('fetch-upcoming', async (_, type: 'movie' | 'series', forceRefresh?: boolean) => {
  return await tmdb.fetchUpcoming(type, forceRefresh)
})

ipcMain.handle('get-tmdb-release-info', async (_, id: number, type: 'movie' | 'series') => {
  const info = await tmdb.fetchTmdbReleaseInfo(id, type)
  if (type === 'movie' && info && (!info.providers || info.providers.length === 0) && !info.digitalReleaseDate) {
    try {
      const digitalDrop = await detectMovieDigitalDrop(id, info.title || '', info)
      if (digitalDrop.isReleased && digitalDrop.ottPlatform) {
        info.providers = [{
          provider_name: digitalDrop.ottPlatform,
          logo_path: '',
          link: null,
          direct_url: null
        }]
        info.digitalReleaseDate = digitalDrop.digitalDate || new Date().toISOString()
        info.type = 'digital'
      }
    } catch {
      // Non-fatal fallback
    }
  }
  return info
})

ipcMain.handle('get-tmdb-person-details', async (_, personId: number) => {
  return await tmdb.fetchTmdbPersonDetails(personId)
})

ipcMain.handle('discover-tmdb-by-keyword', async (_, keyword: string) => {
  return await tmdb.fetchTmdbDiscoverByKeyword(keyword)
})

ipcMain.handle('get-tmdb-keywords', async (_, id: number, type: 'movie' | 'series') => {
  return await tmdb.fetchTmdbKeywords(id, type)
})

ipcMain.handle('get-tmdb-franchise', async (_, movieId: number) => {
  return await tmdb.fetchTmdbFranchise(movieId)
})

ipcMain.handle('save-video-keywords', (_, id: number, keywords: string[]) => {
  try {
    return db.saveVideoKeywords(id, keywords)
  } catch (err) {
    console.error('[Main] saveVideoKeywords error:', err)
    return null
  }
})

ipcMain.handle('get-tmdb-title-logo', async (_, type: 'movie' | 'series', tmdbId: number) => {
  if (type !== 'movie' && type !== 'series') return null
  return await tmdb.fetchTmdbTitleLogo(type, tmdbId)
})

ipcMain.handle('get-tmdb-metadata', async (_, params: { videoId?: number; title: string; type: 'movie' | 'series'; year?: number | null; tmdbId?: number | null }) => {
  if (!params || (params.type !== 'movie' && params.type !== 'series')) return null
  if (!params.tmdbId && !params.title?.trim()) return null
  return await tmdb.fetchTmdbMetadata(
    params.videoId || 0,
    params.title || '',
    params.type,
    params.year ?? undefined,
    params.tmdbId ?? undefined
  )
})

ipcMain.handle('get-tmdb-trailer', async (_, params: { tmdbId?: number | null; title: string; type: 'movie' | 'series'; year?: number | null; seasonNumber?: number | null; preferLatestSeason?: boolean }) => {
  return await tmdb.fetchTmdbTrailer(params)
})

ipcMain.handle('get-tmdb-series-catalog', async (_, tmdbId: number) => {
  return await tmdb.fetchTmdbSeriesCatalog(tmdbId)
})

ipcMain.handle('get-introdb-segments', async (_, params: { imdbId?: string | null; tmdbId?: number | null; season?: number | null; episode?: number | null; filePath?: string | null; duration?: number | null }) => {
  return await getIntroDbSegments(params || {})
})

ipcMain.handle('get-pending-shared-media-target', () => {
  const target = pendingSharedMediaTarget
  pendingSharedMediaTarget = null
  return target
})

ipcMain.handle('get-pending-shared-collection-target', () => {
  const target = pendingSharedCollectionTarget
  pendingSharedCollectionTarget = null
  return target
})

ipcMain.handle('get-collection-share-data', (_, collectionId: number) => {
  return collections.buildShareData(Number(collectionId))
})

ipcMain.handle('get-collection-share-file', (_, collectionId: number) => {
  try {
    const payload = collections.buildSharePayload(Number(collectionId))
    const safeName = String(payload.collection.name || 'collection')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'collection'
    return {
      filename: `mycinema-collection-${safeName}.json`,
      json: JSON.stringify(payload, null, 2),
      items: payload.snapshot.length,
    }
  } catch (err: any) {
    return { error: err?.message || String(err) }
  }
})

ipcMain.handle('import-shared-collection', (_, payload: any) => {
  try {
    const result = collections.importSharePayload(payload)
    broadcastLibraryUpdated()
    return { imported: true, ...result }
  } catch (err: any) {
    return { imported: false, error: err?.message || String(err) }
  }
})

ipcMain.handle('get-shared-media-by-tmdb-id', async (_, type: 'movie' | 'series', tmdbId: number) => {
  try {
    return await fetchSharedMediaByTmdbId(type, tmdbId)
  } catch (err) {
    console.error('[TMDB] Shared media lookup failed:', err)
    return null
  }
})

ipcMain.handle('toggle-favorite', (_, id: number) => {
  return db.toggleFavorite(id)
})

ipcMain.handle('toggle-watchlist', (_, id: number) => {
  return db.toggleWatchlist(id)
})

ipcMain.handle('add-local-to-watchlist', (_, id: number, category: string, priority?: unknown) => {
  return db.addLocalVideoToWatchlist(id, category, priority)
})

ipcMain.handle('add-to-watchlist-external', (_, item: any) => {
  return db.addToWatchlistExternal(item)
})

ipcMain.handle('remove-from-watchlist-external', (_, tmdbId: number) => {
  return db.removeFromWatchlistExternal(tmdbId)
})

ipcMain.handle('set-watchlist-priority', (_, input: { videoId?: number | null; tmdbId?: number | null; isExternal?: boolean; priority: unknown }) => {
  const result = db.setWatchlistPriority(input || ({} as any))
  broadcastLibraryUpdated()
  return result
})

ipcMain.handle('get-watchlist', () => {
  return db.getWatchlist()
})

ipcMain.handle('get-favorites', () => {
  return db.getFavorites()
})

// ─── Collections Auto-Curator ───────────────────────────────────────────────
ipcMain.handle('get-collections', () => {
  return collections.getCollections()
})

ipcMain.handle('get-collection-members', (_, collectionId: number) => {
  return collections.getCollectionMembers(Number(collectionId))
})

ipcMain.handle('create-collection', (_, input: any) => {
  const created = collections.createCollection(input || {})
  broadcastLibraryUpdated()
  return created
})

ipcMain.handle('update-collection', (_, collectionId: number, patch: any) => {
  const updated = collections.updateCollection(Number(collectionId), patch || {})
  broadcastLibraryUpdated()
  return updated
})

ipcMain.handle('delete-collection', (_, collectionId: number) => {
  const deleted = collections.deleteCollection(Number(collectionId))
  broadcastLibraryUpdated()
  return deleted
})

ipcMain.handle('reorder-collections', (_, ids: number[]) => {
  const reordered = collections.reorderCollections(ids || [])
  broadcastLibraryUpdated()
  return reordered
})

ipcMain.handle('pin-collection-video', (_, collectionId: number, videoId: number) => {
  const pinned = collections.pinVideoToCollection(Number(collectionId), Number(videoId))
  broadcastLibraryUpdated()
  return pinned
})

ipcMain.handle('unpin-collection-video', (_, collectionId: number, videoId: number) => {
  const unpinned = collections.unpinVideoFromCollection(Number(collectionId), Number(videoId))
  broadcastLibraryUpdated()
  return unpinned
})

ipcMain.handle('add-collection-external', (_, collectionId: number, item: any) => {
  const added = collections.addExternalToCollection(Number(collectionId), item || {})
  broadcastLibraryUpdated()
  return added
})

ipcMain.handle('remove-collection-external', (_, externalId: number) => {
  const removed = collections.removeExternalFromCollection(Number(externalId))
  broadcastLibraryUpdated()
  return removed
})

ipcMain.handle('export-collection', async (_, collectionId: number) => {
  try {
    const payload = collections.buildSharePayload(Number(collectionId))
    const safeName = String(payload.collection.name || 'collection')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'collection'
    const result = await showAppSaveDialog({
      title: 'Save Collection File',
      defaultPath: path.join(app.getPath('downloads'), `mycinema-collection-${safeName}.json`),
      filters: [{ name: 'MyCinema Collection', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePath) return { exported: false, canceled: true }
    fs.writeFileSync(result.filePath, JSON.stringify(payload, null, 2))
    // The user explicitly chose this location in the save dialog, so it is
    // trusted for reveal-in-folder afterwards (same principle as opening a
    // file from the shell).
    try {
      allowedExternalDirs.add(path.normalize(path.dirname(result.filePath)))
    } catch { /* reveal is best-effort */ }
    return { exported: true, filePath: result.filePath, items: payload.snapshot.length }
  } catch (err: any) {
    return { exported: false, error: err?.message || String(err) }
  }
})

// Open WhatsApp directly for sharing (no browser in the middle when the
// native app is installed). WhatsApp registers the whatsapp:// scheme, so it
// can be launched straight into the chat picker with pre-filled text,
// falling back to WhatsApp Web otherwise.
// (Telegram has no text-only share route — its share page requires a URL and
// we never share links — so Telegram always opens in the browser and the
// user hands off to the app from there.)
function isWindowsProtocolRegistered(scheme: string): boolean {
  if (process.platform !== 'win32') return false
  try {
    execFileSync('reg', ['query', `HKCR\\${scheme}`], { stdio: ['ignore', 'pipe', 'ignore'] })
    return true
  } catch {
    return false
  }
}

ipcMain.handle('open-chat-share', async (_, target: 'whatsapp', text: string) => {
  const encoded = encodeURIComponent(String(text || ''))
  const candidates: string[] = isWindowsProtocolRegistered('whatsapp')
    ? [`whatsapp://send?text=${encoded}`, `https://wa.me/?text=${encoded}`]
    : [`https://wa.me/?text=${encoded}`]
  for (const url of candidates) {
    try {
      await shell.openExternal(url)
      return { opened: true, via: url.startsWith('https://') ? 'browser' : 'app' }
    } catch (err: any) {
      console.warn(`[Share] openExternal failed for ${url.slice(0, 40)}:`, err?.message || String(err))
    }
  }
  return { opened: false, error: 'Could not open the chat app' }
})

ipcMain.handle('import-collection', async () => {
  try {
    const result = await showAppOpenDialog({
      title: 'Import Shared Collection',
      filters: [{ name: 'MyCinema Collection', extensions: ['json'] }],
      properties: ['openFile']
    })
    if (result.canceled || result.filePaths.length === 0) return { imported: false, canceled: true }
    const raw = fs.readFileSync(result.filePaths[0], 'utf-8')
    const imported = collections.importSharePayload(JSON.parse(raw))
    broadcastLibraryUpdated()
    return { imported: true, filePath: result.filePaths[0], ...imported }
  } catch (err: any) {
    return { imported: false, error: err?.message || String(err) }
  }
})

ipcMain.handle('find-video-by-tmdb-id', (_, tmdbId: number) => {
  return db.findVideoByTmdbId(tmdbId)
})

// ─── Hindi Detection & Ranking Helpers ────────────────────────────────────────
function normalizeLanguageProbe(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[\[\](){}|:;,_./\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function isHindiContent(title: string): boolean {
  const lower = normalizeLanguageProbe(title)
  return (
    lower.includes('hindi') ||
    lower.includes('हिंदी') ||
    lower.includes('audio hindi') ||
    lower.includes('hindi audio') ||
    lower.includes('hindi dubbed') ||
    lower.includes('hin eng') ||
    lower.includes('eng hin') ||
    lower.includes('katmoviehd') ||
    lower.includes('katmovieshd') ||
    lower.includes('hdhub4u') ||
    lower.includes('vegamovies') ||
    lower.includes('dotmovies') ||
    lower.includes('bolly4u') ||
    lower.includes('gdtot') ||
    lower.includes('hubcloud') ||
    lower.includes('extramovies') ||
    lower.includes('9xmovies') ||
    lower.includes('world4ufree') ||
    lower.includes('moviesflix') ||
    lower.includes('skymovieshd') ||
    lower.includes('uhdmovies') ||
    lower.includes('luxmovies') ||
    lower.includes('mkvmoviespoint') ||
    lower.includes('mkvmad') ||
    lower.includes('u3p') ||
    lower.includes('darksiderg') ||
    lower.includes('mkvcinemas') ||
    lower.includes('bollyshare') ||
    lower.includes('desiremovies') ||
    lower.includes('moviespapa') ||
    lower.includes('moviesnation') ||
    lower.includes('hdmovies24') ||
    lower.includes('hdmovies4u') ||
    lower.includes('movies4u') ||
    lower.includes('filmyzilla') ||
    lower.includes('downloadhub') ||
    lower.includes('khatrimaza') ||
    lower.includes('moviespur') ||
    lower.includes('7starhd') ||
    /\bhin(di?)?\b/i.test(lower) ||
    /\b(hin|hindi)\s*(audio|dub|dubbed|voice|lang|language)\b/i.test(lower) ||
    /\b(audio|dub|dubbed|voice|lang|language)\s*(hin|hindi)\b/i.test(lower) ||
    /\bhin\s*(eng|tam|tel|mal|kan)\b/i.test(lower) ||
    /\b(eng|tam|tel|mal|kan)\s*hin\b/i.test(lower) ||
    title.includes('🇮🇳')
  )
}

function getTorrentSourceLanguageProbe(source: any): string {
  return [
    source?.title,
    source?.name,
    source?.description,
    source?.filename,
    source?.language,
    source?.behaviorHints?.bingeGroup,
    source?.behaviorHints?.videoHash
  ].filter(Boolean).join(' ')
}

function normalizeTorrentSourceHindiFlag<T extends { isHindi?: boolean }>(source: T): T {
  return {
    ...source,
    isHindi: isHindiContent(getTorrentSourceLanguageProbe(source))
  }
}

function getHindiScore(title: string): number {
  const lower = normalizeLanguageProbe(title)
  let score = 0
  
  // High quality sites / Indian release groups — consistently provide Hindi dubbed content
  const premiumSites = [
    'katmoviehd', 'katmovieshd', 'vegamovies', 'dotmovies', 'hdhub4u', 'uhdmovies', 
    'luxmovies', 'darksiderg', 'bolly4u', 'hdmovies4u', 'movies4u', 
    'bollyshare', 'desiremovies', 'moviespapa', 'moviesnation', 'hdmovies24',
    'filmyzilla', 'downloadhub', 'tamilblasters', '7starhd', 'skymovies', 'skymovieshd',
    'mkvcinemas', 'mkvmoviespoint', 'mkvmad', 'extramovies', '9xmovies', 'world4ufree',
    'moviesflix', 'khatrimaza', 'moviespur', '1tamilmv', 'tamilmv', 'gdtot', 'hubcloud',
    'torrentgalaxy hindi', 'dual audio', 'pahe', 'psa', 'mkvcage', 'ssrmovies',
    'worldfree4u', 'hdmovieshub', 'cinevood', 'filmyhit', 'jalshamovie', 'uncutmaza',
    'coolmoviez', 'hdmoviearea', 'themoviesflix', 'mlwbd', 'mkvking', 'ofilmywap'
  ]
  
  for (const site of premiumSites) {
    if (lower.includes(site)) {
      score += 50
      break
    }
  }

  if (lower.includes('hindi dubbed')) score += 40
  if (lower.includes('hindi audio')) score += 35
  if (lower.includes('hindi')) score += 25
  if (/\bhin(di?)?\b/i.test(lower) || lower.includes('hin eng') || lower.includes('eng hin')) score += 25
  if (lower.includes('dual audio') || lower.includes('multi audio')) score += 20
  if (lower.includes('official')) score += 10

  // Quality bonuses — push higher quality Hindi to the top
  if (lower.includes('2160p') || lower.includes('4k') || lower.includes('uhd')) score += 25
  if (lower.includes('1080p')) score += 12
  if (lower.includes('bluray') || lower.includes('blu ray') || lower.includes('bdrip') || lower.includes('brrip')) score += 8
  if (lower.includes('web dl') || lower.includes('web-dl') || lower.includes('webdl') || lower.includes('webrip')) score += 5
  if (lower.includes('x265') || lower.includes('h265') || lower.includes('hevc')) score += 3
  if (lower.includes('10bit') || lower.includes('10 bit')) score += 2
  if (lower.includes('atmos') || lower.includes('dd5 1') || lower.includes('ddp5 1') || lower.includes('dts')) score += 3
  
  return score
}

// ─── Torrentio Stream Parser Helper ──────────────────────────────────────────
const TORRENTIO_BASE = 'https://torrentio.strem.fun/sort=seeders|qualityfilter=cam,screener'

function parseTorrentioStream(stream: any, fallbackTitle: string, options: { provider?: string } = {}): any | null {
  if (!stream.infoHash) return null
  const streamTitle = stream.title || ''
  const languageProbe = getTorrentSourceLanguageProbe({
    ...stream,
    provider: options.provider
  })
  
  // Parse quality
  const qualityMatch = `${streamTitle} ${stream.name || ''}`.match(/(2160p|1080p|720p|480p)/i)
  const quality = qualityMatch ? qualityMatch[1] : (stream.name?.includes('1080p') ? '1080p' : 'HD')
  
  // Parse size e.g. "💾 2.34 GB" or "💾 980 MB".
  // Season-pack listings from Stremio aggregators often carry PER-FILE sizes
  // ("E01 … 1.4 GB … E02 … 1.5 GB …") — taking the first match shows a single
  // episode's size on a whole-season pack. Combine every mention into the
  // total; single-file results (one mention) are unchanged.
  const sizeToBytes = (num: number, unit: string) => {
    const u = unit.toUpperCase()
    const k = 1024
    if (u.charAt(0) === 'T') return num * k * k * k * k
    if (u.charAt(0) === 'G') return num * k * k * k
    if (u.charAt(0) === 'M') return num * k * k
    if (u.charAt(0) === 'K') return num * k
    return num
  }
  const sizeMentions = streamTitle.match(/[0-9.]+\s*(?:TB|GB|MB|KB|TIB|GIB|MIB|KIB)/gi) || []
  let size = '—'
  if (sizeMentions.length === 1) {
    size = sizeMentions[0]
  } else if (sizeMentions.length > 1) {
    let totalBytes = 0
    for (const mention of sizeMentions) {
      const parts = /([0-9.]+)\s*((?:TB|GB|MB|KB|TIB|GIB|MIB|KIB))/i.exec(mention)
      if (parts) totalBytes += sizeToBytes(parseFloat(parts[1]), parts[2])
    }
    if (totalBytes > 0) size = formatBytes(totalBytes)
  }

  // Parse seeds e.g. "👤 123"
  const seedMatch = streamTitle.match(/(?:👤|Seeders:)\s*([0-9]+)/i)
  const seeds = seedMatch ? parseInt(seedMatch[1]) : 0
  if (seeds === 0) return null
  
  const isHindi = isHindiContent(languageProbe)
  
  // Clean up title: multi-line strings in Stremio APIs usually have the release name on line 2 if line 1 is a tracker or uploader name
  const lines = streamTitle.split('\n')
  let cleanTitle = lines[0]
  if (lines.length > 1) {
    const normFallback = fallbackTitle.toLowerCase().replace(/[^a-z0-9]/g, '')
    const normLine0 = lines[0].toLowerCase().replace(/[^a-z0-9]/g, '')
    const normLine1 = lines[1].toLowerCase().replace(/[^a-z0-9]/g, '')
    if (!normLine0.includes(normFallback) && normLine1.includes(normFallback)) {
      cleanTitle = lines[1]
    } else if (lines[0].toLowerCase().includes('imdb') || lines[0].length < 15) {
      cleanTitle = lines[1]
    }
  }

  cleanTitle = cleanTitle.replace(/[\[\(][A-Za-z0-9 ]*[\]\)]/g, '').replace(/💾.*/, '').replace(/👤.*/, '').trim() || `${fallbackTitle} (Aggregated)`

  return {
    title: cleanTitle.substring(0, 100),
    quality,
    size,
    magnet: `magnet:?xt=urn:btih:${stream.infoHash}&dn=${encodeURIComponent(cleanTitle)}`,
    seeds,
    peers: Math.floor(seeds * 0.2),
    type: 'web',
    provider: options.provider,
    isHindi
  }
}

// ─── Shared Tracker List & Magnet Enrichment ─────────────────────────────────
const EXTRA_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.moeking.me:6969/announce',
  'udp://tracker.bitsearch.to:1337/announce',
  'udp://tracker.dler.org:6969/announce',
  'udp://9.rarbg.com:2810/announce',
  'udp://p4p.arenabg.com:1337',
  'udp://open.tracker.cl:1337/announce',
  'udp://tracker.tryhackx.org:6969/announce',
  'udp://tracker-udp.gbitt.info:80/announce',
  'udp://uploads.gamecoast.net:6969/announce',
  'https://tracker.gbitt.info/announce',
  'https://tracker.bt4g.com:443/announce',
  'https://tracker.nanoha.org/announce',
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.btorrent.xyz',
]

function isRelevanceMatch(resultTitle: string, searchTitle: string, mediaType: string, year: string): boolean {
  const normalize = (value: string) => value
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.\-_:()[\]]/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const rt = normalize(resultTitle)
  const st = normalize(searchTitle)
  const titleWords = st
    .split(' ')
    .filter(word => word.length > 1 && !['the', 'and', 'of', 'a', 'an'].includes(word))
  
  // Prefer exact phrase matches, but allow torrent titles that include all meaningful title words.
  const exactTitleMatch = st.length > 0 && rt.includes(st)
  const wordMatch = titleWords.length > 0 && titleWords.every(word => new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(rt))
  if (!exactTitleMatch && !wordMatch) return false

  // 3. For movies, if year is provided, check if a different year exists in the result title.
  // TV results are intentionally allowed without Sxx/episode markers because many
  // providers label show packs generically, especially for new or regional series.
  if (mediaType === 'movie' && year) {
    const yearsInTitle = rt.match(/\b(19|20)\d{2}\b/g);
    if (yearsInTitle && !yearsInTitle.includes(year)) return false;
  }

  return true;
}

function enrichMagnetWithTrackers(magnetUrl: string): string {
  if (!magnetUrl || !magnetUrl.startsWith('magnet:')) return magnetUrl
  
  let enriched = magnetUrl
  // Ensure we have a query separator
  if (!enriched.includes('?')) enriched += '?'
  
  for (const tr of EXTRA_TRACKERS) {
    const encodedTr = encodeURIComponent(tr)
    // Check both encoded and unencoded to avoid duplicates
    if (!enriched.includes(encodedTr) && !enriched.includes(tr)) {
      // Use & if we already have parameters, otherwise ? (though xt is usually first)
      const separator = enriched.endsWith('?') ? '' : '&'
      enriched += `${separator}tr=${encodedTr}`
    }
  }
  return enriched
}

const torrentSourceCache = new Map<string, { sources: any[]; timestamp: number }>()
const TORRENT_SOURCE_CACHE_TTL_MS = 6 * 60 * 60 * 1000
const activeTorrentSourceRequests = new Map<number, { requestId: string; controller: AbortController }>()

function getTorrentSourceCacheKey(title: string, year: string, mediaType: string, tmdbId: number): string {
  return `${mediaType}:${tmdbId}:${title.toLowerCase()}:${year || ''}`
}

function parseTvTorrentMetadata(sourceTitle: string): { parsedSeason?: number; parsedEpisode?: number; isSeasonPack?: boolean } {
  // NOTE: input is often a full torrent-relative path (folders included), e.g.
  // "Show S01/Show.S01E01.mkv" or "Season 1/E01.mkv" — separators include "/".
  const titleLower = sourceTitle.toLowerCase()
  const SEP = '[\\s._\\-/]*'
  const seasonEpisodeMatch =
    titleLower.match(new RegExp(`\\bs(\\d{1,2})${SEP}e(?:p)?${SEP}(\\d{1,3})(?=e\\d|\\b)`, 'i')) ||
    titleLower.match(/\b(\d{1,2})x(\d{1,3})\b/i) ||
    titleLower.match(new RegExp(`\\bseason${SEP}(\\d{1,2})${SEP}(?:episode|ep)${SEP}(\\d{1,3})\\b`, 'i')) ||
    titleLower.match(/\b(?:episode|ep)\s*(\d{1,3})\b[\s\S]*?\bseason\s*(\d{1,2})\b/i)

  if (seasonEpisodeMatch) {
    const episodeFirst = /^(?:episode|ep)/i.test(seasonEpisodeMatch[0])
    return {
      parsedSeason: parseInt(seasonEpisodeMatch[episodeFirst ? 2 : 1]),
      parsedEpisode: parseInt(seasonEpisodeMatch[episodeFirst ? 1 : 2]),
      isSeasonPack: false
    }
  }

  // Bare episode token ("E01", "EP 3", "Episode 4") with the season stated
  // anywhere else in the path ("Season 1/E01.mkv", "Show.S01/E02.mkv").
  const bareEpisodeMatch = titleLower.match(new RegExp(`\\b(?:e(?:p)?|episode)${SEP}(\\d{1,3})\\b`, 'i'))
  const seasonTokenMatch =
    titleLower.match(/\bs(\d{1,2})\b/i) ||
    titleLower.match(new RegExp(`\\bseason${SEP}(\\d{1,2})\\b`, 'i'))
  if (bareEpisodeMatch && seasonTokenMatch) {
    return {
      parsedSeason: parseInt(seasonTokenMatch[1]),
      parsedEpisode: parseInt(bareEpisodeMatch[1]),
      isSeasonPack: false
    }
  }

  const seasonMatch =
    titleLower.match(/\bs(\d{1,2})\b/i) ||
    titleLower.match(/\bseason\s*(\d{1,2})\b/i)

  if (!seasonMatch) return {}

  const hasEpisodeSignal =
    /\be(?:p)?[\s._-]*\d{1,3}\b/i.test(titleLower) ||
    /\b(?:episode|ep)[\s._-]*\d{1,3}\b/i.test(titleLower)

  return {
    parsedSeason: parseInt(seasonMatch[1]),
    isSeasonPack: !hasEpisodeSignal
  }
}

// Sample/proof stubs are unwatchable and often carry the real episode's
// number ("Show.S01E01.Sample.mkv") — never let them win file selection or
// pollute the episode roster when real files exist.
function isSampleVideoFile(filePath?: string | null): boolean {
  return /\b(sample|proof|samplehd)\b/i.test(filePath || '')
}

function normalizeTorrentSources(sources: any[], mediaType: string): any[] {
    // Parse Season / Episode metadata
    let enrichedSources = sources.map(src => {
      const normalized = normalizeTorrentSourceHindiFlag({ ...src })
      normalized.isHevc = /\b(hevc|h\.?265|x265|265)\b/i.test(normalized.title || '')
      if (mediaType === 'tv') {
        const metadata = parseTvTorrentMetadata(normalized.title)
        normalized.parsedSeason = metadata.parsedSeason
        normalized.parsedEpisode = metadata.parsedEpisode
        normalized.isSeasonPack = Boolean(metadata.isSeasonPack)
      }
      return normalized
    })

    // Correct wrong provider sizes with ground truth. Providers sometimes stamp
    // a per-file size on a whole pack (e.g. "5.82 GB" on a 50.5 GB season),
    // but once we've resolved a torrent's metadata — via an earlier download
    // or stream — we know its real total length. Real data wins.
    const realSizeByHash = new Map<string, string>()
    try {
      for (const dl of db.getDownloads()) {
        const hash = getMagnetInfoHash((dl as any)?.magnet)
        const sizeText = String((dl as any)?.size || '').trim()
        if (hash && sizeText && sizeText !== '—' && sizeText !== '0 B') {
          realSizeByHash.set(hash.toLowerCase(), sizeText)
        }
      }
    } catch { /* best-effort */ }
    enrichedSources = enrichedSources.map(src => {
      const hash = ((src as any).infoHash && String((src as any).infoHash)) ||
        getMagnetInfoHash(src.magnet)
      if (!hash) return src
      const learnedBytes = getLearnedTorrentSizeBytes(hash, null)
      if (learnedBytes != null && learnedBytes > 0) {
        return { ...src, size: formatBytes(learnedBytes) }
      }
      const knownSize = realSizeByHash.get(hash.toLowerCase())
      if (knownSize) {
        return { ...src, size: knownSize }
      }
      return src
    })

    // Improve quality label using file size when no explicit tag is present
    enrichedSources = enrichedSources.map(src => {
      const qualityText = `${src.quality || ''} ${src.title || ''}`.toLowerCase()
      if (!/\b(480p|720p|1080p|2160p|4k|uhd)\b/i.test(qualityText)) {
        // Estimate quality from file size for unlabeled torrents
        const sizeMatch = (src.size || '').match(/([\d.]+)\s*(GB|MB|TB)/i)
        if (sizeMatch) {
          const sizeInMB = sizeMatch[2].toUpperCase() === 'GB' ? parseFloat(sizeMatch[1]) * 1024
            : sizeMatch[2].toUpperCase() === 'TB' ? parseFloat(sizeMatch[1]) * 1024 * 1024
            : parseFloat(sizeMatch[1])
          if (sizeInMB > 8000) src.quality = '2160p'
          else if (sizeInMB > 2500) src.quality = '1080p'
          else if (sizeInMB > 800) src.quality = '720p'
          else src.quality = '480p'
        }
      }
      return src
    })

    // Quality filter: Keep 1080p+ by default, but allow 720p for Hindi content
    // (many Hindi dubs only exist in 720p — dropping them loses most Hindi results)
    enrichedSources = enrichedSources.filter(src => {
      const qualityText = `${src.quality || ''} ${src.title || ''}`.toLowerCase()
      const is1080pPlus = /\b(1080p|2160p|4k|uhd)\b/i.test(qualityText)
      if (is1080pPlus) return true
      // Allow 720p for Hindi content since it's often the best available
      const is720p = /\b720p\b/i.test(qualityText)
      if (is720p && src.isHindi) return true
      return false
    })

    // Filter Season Packs that are not 1080p+
    if (mediaType === 'tv') {
      enrichedSources = enrichedSources.filter(src => {
        if (src.isSeasonPack) {
          if (src.quality === 'SD' || src.quality === '480p' || src.quality === '720p') {
            return false
          }
        }
        return true
      })
    }

    // Sort heavily by requirements — Hindi content and premium sites prioritized
    enrichedSources.sort((a, b) => {
      const scoreA = getHindiScore(getTorrentSourceLanguageProbe(a)) + (a.isHindi ? 25 : 0)
      const scoreB = getHindiScore(getTorrentSourceLanguageProbe(b)) + (b.isHindi ? 25 : 0)
      const qualityScore = (source: any) => {
        const quality = String(source.quality || '').toLowerCase()
        if (quality.includes('2160') || quality.includes('4k')) return 30
        if (quality.includes('1080')) return 20
        if (quality.includes('720')) return 10
        if (quality.includes('480')) return 2
        return 6
      }
      const healthScore = (source: any) => (Number(source.seeds) || 0) * 3 + (Number(source.peers) || 0) * 0.4 + qualityScore(source) + getHindiScore(getTorrentSourceLanguageProbe(source)) + (source.isHindi ? 25 : 0)

      if (mediaType === 'movie') {
        // Priority 1: Hindi Score (includes site priority)
        if (scoreA !== scoreB) return scoreB - scoreA
        
        // Priority 2: Health and quality
        return healthScore(b) - healthScore(a)
      } else {
        // TV Series logic
        // Both are Season Packs
        if (a.isSeasonPack && b.isSeasonPack) {
          if (a.parsedSeason !== b.parsedSeason) return (a.parsedSeason || 0) - (b.parsedSeason || 0)
          
          // Same season pack: Hindi score first
          if (scoreA !== scoreB) return scoreB - scoreA
          return healthScore(b) - healthScore(a)
        }
        
        // Pack vs Episode
        if (a.isSeasonPack && !b.isSeasonPack) return -1
        if (!a.isSeasonPack && b.isSeasonPack) return 1

        // Both are Episodes
        if (a.parsedSeason !== b.parsedSeason) return (a.parsedSeason || 0) - (b.parsedSeason || 0)
        if (a.parsedEpisode !== b.parsedEpisode) return (a.parsedEpisode || 0) - (b.parsedEpisode || 0)
        
        // Same Episode: Hindi score first, then seeds
        if (scoreA !== scoreB) return scoreB - scoreA
        if (a.seeds !== b.seeds) return b.seeds - a.seeds
        
        // Tiebreaker: Resolution
        const qA = a.quality === '2160p' ? 3 : a.quality === '1080p' ? 2 : a.quality === '720p' ? 1 : 0
        const qB = b.quality === '2160p' ? 3 : b.quality === '1080p' ? 2 : b.quality === '720p' ? 1 : 0
        return qB - qA
      }
    })

    // Deduplicate by infoHash/magnet to avoid clutter
    const uniqueSources: any[] = []
    const seenHashes = new Set()
    for (const src of enrichedSources) {
      const match = src.magnet.match(/urn:btih:([a-zA-Z0-9]+)/i)
      const hash = match ? match[1].toLowerCase() : src.magnet
      if (!seenHashes.has(hash)) {
        seenHashes.add(hash)
        uniqueSources.push({
          ...src,
          magnet: enrichMagnetWithTrackers(src.magnet)
        })
      }
    }

    return uniqueSources
}

function sendTorrentSourceProgress(
  event: Electron.IpcMainInvokeEvent | null,
  requestId: string | undefined,
  payload: { sources: any[]; provider?: string; done?: boolean; cached?: boolean; completedProviders?: number; totalProviders?: number; error?: string }
) {
  if (!event || !requestId) return
  if (activeTorrentSourceRequests.get(event.sender.id)?.requestId !== requestId) return
  event.sender.send('torrent-sources-progress', { requestId, ...payload })
}

function isTorrentSourceRequestActive(event: Electron.IpcMainInvokeEvent | null, requestId?: string): boolean {
  if (!event || !requestId) return true
  const activeRequest = activeTorrentSourceRequests.get(event.sender.id)
  return activeRequest?.requestId === requestId && !activeRequest.controller.signal.aborted
}

function clearTorrentSourceRequest(event: Electron.IpcMainInvokeEvent | null, requestId?: string): void {
  if (!event || !requestId) return
  if (activeTorrentSourceRequests.get(event.sender.id)?.requestId === requestId) {
    activeTorrentSourceRequests.delete(event.sender.id)
  }
}

type IntroDbSegmentType = 'intro' | 'recap' | 'outro'
type SkipSegmentSource = 'theintrodb' | 'introdb' | 'chapters'

type IntroDbSegment = {
  type: IntroDbSegmentType
  startSec: number
  endSec: number
  confidence: number | null
  submissionCount: number | null
  updatedAt: string | null
  source: SkipSegmentSource
}

type IntroDbSegmentsResult = {
  imdbId: string | null
  season: number | null
  episode: number | null
  segments: IntroDbSegment[]
  sources: SkipSegmentSource[]
  error?: string
}

const TMDB_IMDB_CACHE_TTL = 1000 * 60 * 60 * 24 * 7
const INTRODB_SEGMENT_CACHE_TTL = 1000 * 60 * 60 * 12
const tmdbImdbIdCache = new Map<string, { imdbId: string; timestamp: number }>()
const introDbSegmentCache = new Map<string, { result: IntroDbSegmentsResult; timestamp: number }>()

function readTimedCache<T>(cache: Map<string, { timestamp: number } & T>, key: string, ttlMs: number): T | null {
  const cached = cache.get(key)
  if (!cached || Date.now() - cached.timestamp > ttlMs) return null
  const { timestamp: _timestamp, ...value } = cached
  return value as T
}

async function getImdbIdForTmdb(mediaType: string, tmdbId: number): Promise<string> {
  if (!TMDB_API_KEY || !tmdbId) return ''

  const cacheKey = `${mediaType}:${tmdbId}`
  const cached = readTimedCache<{ imdbId: string }>(tmdbImdbIdCache, cacheKey, TMDB_IMDB_CACHE_TTL)
  if (cached) return cached.imdbId

  try {
    const extUrl = `https://api.themoviedb.org/3/${mediaType}/${tmdbId}/external_ids?api_key=${TMDB_API_KEY}`
    const extData: any = await nodeHttpGet(extUrl)
    const imdbId = typeof extData?.imdb_id === 'string' ? extData.imdb_id : ''
    tmdbImdbIdCache.set(cacheKey, { imdbId, timestamp: Date.now() })
    return imdbId
  } catch (e) {
    console.error('[TMDB] Failed to get IMDb ID:', e)
    return ''
  }
}

function normalizeImdbId(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return /^tt\d+$/i.test(trimmed) ? trimmed.toLowerCase() : ''
}

function parseIntroDbTime(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null

  const trimmed = value.trim()
  if (!trimmed) return null

  const numeric = Number(trimmed)
  if (Number.isFinite(numeric)) return numeric

  const parts = trimmed.split(':').map(part => Number(part))
  if (parts.some(part => !Number.isFinite(part))) return null
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return null
}

function parseMillisToSeconds(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value / 1000 : null
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed / 1000 : null
  }
  return null
}

function parseIntroDbSegment(type: IntroDbSegmentType, raw: any): IntroDbSegment | null {
  if (!raw) return null

  const startSec = parseIntroDbTime(raw.start_sec ?? raw.start)
  const endSec = parseIntroDbTime(raw.end_sec ?? raw.end)
  if (startSec === null || endSec === null || endSec <= startSec) return null

  return {
    type,
    startSec,
    endSec,
    confidence: typeof raw.confidence === 'number' ? raw.confidence : null,
    submissionCount: typeof raw.submission_count === 'number' ? raw.submission_count : null,
    updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    source: 'introdb'
  }
}

function parseTheIntroDbSegment(type: IntroDbSegmentType, raw: any, durationSec: number | null): IntroDbSegment | null {
  if (!raw) return null

  const startSec = parseMillisToSeconds(raw.start_ms) ?? (type === 'intro' ? 0 : null)
  let endSec = parseMillisToSeconds(raw.end_ms)
  if (endSec === null && type === 'outro') {
    endSec = durationSec && durationSec > 0 ? durationSec : (startSec !== null ? startSec + 180 : null)
  }

  if (startSec === null || endSec === null || endSec <= startSec) return null

  return {
    type,
    startSec,
    endSec,
    confidence: null,
    submissionCount: null,
    updatedAt: null,
    source: 'theintrodb'
  }
}

function normalizeChapterTitle(value: unknown): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function classifyChapterTitle(value: unknown): IntroDbSegmentType | null {
  const normalized = normalizeChapterTitle(value)
  if (!normalized) return null

  const tokens = new Set(normalized.split(/\s+/).filter(Boolean))
  if (tokens.has('recap') || normalized.includes('previously on') || normalized.includes('last time')) return 'recap'
  if (
    tokens.has('outro') ||
    tokens.has('credits') ||
    tokens.has('ending') ||
    tokens.has('ed') ||
    normalized.includes('end credits') ||
    normalized.includes('closing credits')
  ) return 'outro'
  if (
    tokens.has('intro') ||
    tokens.has('opening') ||
    tokens.has('op') ||
    normalized.includes('title sequence') ||
    normalized.includes('opening credits')
  ) return 'intro'

  return null
}

function addMissingSegmentTypes(target: IntroDbSegment[], candidates: IntroDbSegment[]): void {
  for (const candidate of candidates) {
    if (!target.some(segment => segment.type === candidate.type)) {
      target.push(candidate)
    }
  }
}

function uniqueSegmentSources(segments: IntroDbSegment[]): SkipSegmentSource[] {
  return Array.from(new Set(segments.map(segment => segment.source)))
}

async function getIntroDbSegments(params: {
  imdbId?: string | null
  tmdbId?: number | null
  season?: number | null
  episode?: number | null
  filePath?: string | null
  duration?: number | null
}): Promise<IntroDbSegmentsResult> {
  const season = Number(params.season)
  const episode = Number(params.episode)
  const tmdbId = Number(params.tmdbId)
  const durationSec = Number.isFinite(Number(params.duration)) && Number(params.duration) > 0 ? Number(params.duration) : null
  const filePath = typeof params.filePath === 'string' ? params.filePath : null

  if (!Number.isFinite(season) || !Number.isFinite(episode) || season < 0 || episode <= 0) {
    return { imdbId: null, season: null, episode: null, segments: [], sources: [] }
  }

  const safeFileKey = filePath ? crypto.createHash('sha1').update(path.normalize(filePath).toLowerCase()).digest('hex') : 'none'
  const cacheKey = `skip-segments:${Number.isFinite(tmdbId) && tmdbId > 0 ? tmdbId : 'no-tmdb'}:${normalizeImdbId(params.imdbId) || 'no-imdb'}:${season}:${episode}:${safeFileKey}:${durationSec || 'no-duration'}`
  const cached = readTimedCache<{ result: IntroDbSegmentsResult }>(introDbSegmentCache, cacheKey, INTRODB_SEGMENT_CACHE_TTL)
  if (cached) return cached.result

  const segments: IntroDbSegment[] = []
  let imdbId = normalizeImdbId(params.imdbId)

  if (Number.isFinite(tmdbId) && tmdbId > 0) {
    addMissingSegmentTypes(segments, await fetchTheIntroDbSegments(tmdbId, season, episode, durationSec))
  }

  if (!imdbId && Number.isFinite(tmdbId) && tmdbId > 0) {
    imdbId = normalizeImdbId(await getImdbIdForTmdb('tv', tmdbId))
  }

  if (imdbId && segments.length < 3) {
    addMissingSegmentTypes(segments, await fetchIntroDbSegments(imdbId, season, episode))
  }

  if (filePath && segments.length < 3) {
    addMissingSegmentTypes(segments, await getChapterSkipSegments(filePath, durationSec))
  }

  segments.sort((a, b) => a.startSec - b.startSec)
  const result = { imdbId: imdbId || null, season, episode, segments, sources: uniqueSegmentSources(segments) }
  introDbSegmentCache.set(cacheKey, { result, timestamp: Date.now() })
  return result
}

async function fetchTheIntroDbSegments(
  tmdbId: number,
  season: number,
  episode: number,
  durationSec: number | null
): Promise<IntroDbSegment[]> {
  try {
    const query = new URLSearchParams({
      tmdb_id: String(tmdbId),
      season: String(season),
      episode: String(episode)
    })
    const data: any = await nodeHttpGet(`https://api.theintrodb.org/v2/media?${query.toString()}`, 7000)
    const rawIntro = Array.isArray(data?.intro) ? data.intro : []
    const rawCredits = Array.isArray(data?.credits) ? data.credits : []
    const rawRecap = Array.isArray(data?.recap) ? data.recap : []

    return [
      ...rawRecap.map((segment: any) => parseTheIntroDbSegment('recap', segment, durationSec)),
      ...rawIntro.map((segment: any) => parseTheIntroDbSegment('intro', segment, durationSec)),
      ...rawCredits.map((segment: any) => parseTheIntroDbSegment('outro', segment, durationSec))
    ]
      .filter((segment): segment is IntroDbSegment => segment !== null)
      .sort((a, b) => a.startSec - b.startSec)
  } catch (e) {
    console.warn('[TheIntroDB] Failed to fetch skip segments:', e)
    return []
  }
}

async function fetchIntroDbSegments(imdbId: string, season: number, episode: number): Promise<IntroDbSegment[]> {
  try {
    const query = new URLSearchParams({
      imdb_id: imdbId,
      season: String(season),
      episode: String(episode)
    })
    const data: any = await nodeHttpGet(`https://api.introdb.app/segments?${query.toString()}`, 7000)
    return (['recap', 'intro', 'outro'] as IntroDbSegmentType[])
      .map(type => parseIntroDbSegment(type, data?.[type]))
      .filter((segment): segment is IntroDbSegment => segment !== null)
      .sort((a, b) => a.startSec - b.startSec)
  } catch (e) {
    console.warn('[IntroDB] Failed to fetch skip segments:', e)
    return []
  }
}

async function getChapterSkipSegments(filePath: string, durationSec: number | null): Promise<IntroDbSegment[]> {
  if (!isSafeFilePath(filePath) || !fs.existsSync(filePath)) return []

  return new Promise((resolve) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) {
        console.warn('[Chapters] Failed to inspect skip chapters:', err.message)
        resolve([])
        return
      }

      const metadataDuration = parseIntroDbTime(metadata.format?.duration)
      const inferredDuration = durationSec || (metadataDuration && metadataDuration > 0 ? metadataDuration : null)

      const chapters = Array.isArray((metadata as any).chapters) ? (metadata as any).chapters : []
      const segments = chapters
        .map((chapter: any) => {
          const type = classifyChapterTitle(chapter?.tags?.title || chapter?.title)
          if (!type) return null

          const startSec = parseIntroDbTime(chapter.start_time ?? chapter.start)
          let endSec = parseIntroDbTime(chapter.end_time ?? chapter.end)
          if (endSec !== null && endSec > 100000 && startSec !== null && startSec < 100000) {
            endSec = endSec / 1000
          }
          if (endSec === null && type === 'outro' && inferredDuration) endSec = inferredDuration
          if (startSec === null || endSec === null || endSec <= startSec) return null

          return {
            type,
            startSec,
            endSec,
            confidence: null,
            submissionCount: null,
            updatedAt: null,
            source: 'chapters' as SkipSegmentSource
          }
        })
        .filter((segment: IntroDbSegment | null): segment is IntroDbSegment => segment !== null)
        .sort((a: IntroDbSegment, b: IntroDbSegment) => a.startSec - b.startSec)

      resolve(segments)
    })
  })
}

async function fetchYtsSources(imdbId: string): Promise<any[]> {
  if (!imdbId) return []
  const mirrors = ['yts.mx', 'yts.rs', 'yts.do', 'yts.lt', 'yts.ag']
  let ytsData: any = null

  for (const domain of mirrors) {
    try {
      const searchUrl = `https://${domain}/api/v2/list_movies.json?query_term=${imdbId}&limit=10&sort_by=seeds`
      const res = await nodeHttpGet(searchUrl, 4500)
      if (res?.status === 'ok' && res?.data?.movies?.length > 0) {
        ytsData = res
        break
      }
    } catch {
      console.log(`[Torrent] YTS mirror ${domain} failed`)
    }
  }

  const sources: any[] = []
  for (const movie of (ytsData?.data?.movies || [])) {
    for (const torrent of (movie.torrents || [])) {
      const seeds = torrent.seeds || 0
      const peers = torrent.peers || 0
      if (seeds === 0 && peers === 0) continue
      sources.push({
        title: `${movie.title_long} [${torrent.type?.toUpperCase() || 'WEB'}] (YTS)`,
        quality: torrent.quality || '720p',
        size: torrent.size || '—',
        magnet: `magnet:?xt=urn:btih:${torrent.hash}&dn=${encodeURIComponent(movie.title_long)}`,
        seeds,
        peers,
        type: torrent.type || 'web',
        isHindi: isHindiContent(movie.title_long || '')
      })
    }
  }
  return sources
}

async function fetchEztvSources(imdbId: string): Promise<any[]> {
  if (!imdbId) return []
  const imdbNumeric = imdbId.replace(/^tt/, '')
  const eztvMirrors = ['eztvx.to', 'eztv.re', 'eztv.wf', 'eztv.tf', 'eztv.yt']
  let data: any = null

  for (const domain of eztvMirrors) {
    try {
      const searchUrl = `https://${domain}/api/get-torrents?imdb_id=${imdbNumeric}&limit=100&page=1`
      const res = await nodeHttpGet(searchUrl, 7500)
      if (res && res.torrents) {
        data = res
        break
      }
    } catch {
      console.log(`[Torrent] EZTV mirror ${domain} failed`)
    }
  }

  return (data?.torrents || []).flatMap((t: any) => {
    if (!t.magnet_url) return []
    const seeds = t.seeds || 0
    const peers = t.peers || 0
    if (seeds === 0 && peers === 0) return []
    const torrentTitle = t.title || t.filename || 'Unknown'
    return [{
      title: torrentTitle,
      quality: torrentTitle.match(/(720p|1080p|2160p|480p)/i)?.[1] || 'SD',
      size: formatBytes(t.size_bytes || 0),
      magnet: t.magnet_url,
      seeds,
      peers,
      type: 'web',
      isHindi: isHindiContent(torrentTitle)
    }]
  })
}

async function fetchTorrentioSources(imdbId: string, title: string, mediaType: string): Promise<any[]> {
  if (!imdbId) return []
  const url = `${TORRENTIO_BASE}/stream/${mediaType === 'movie' ? 'movie' : 'series'}/${imdbId}.json`
  const data: any = await nodeHttpGet(url, 6500)
  return (data?.streams || []).flatMap((stream: any) => {
    const parsed = parseTorrentioStream(stream, title, { provider: 'Torrentio' })
    if (!parsed) return []
    parsed.title = `${parsed.title} (Torrentio)`
    return [parsed]
  })
}

async function fetchTorrentioHindiSources(imdbId: string, title: string, mediaType: string): Promise<any[]> {
  if (!imdbId) return []
  const url = `https://torrentio.strem.fun/sort=seeders|language=hindi/stream/${mediaType === 'movie' ? 'movie' : 'series'}/${imdbId}.json`
  const data: any = await nodeHttpGet(url, 6500)
  return (data?.streams || []).flatMap((stream: any) => {
    const parsed = parseTorrentioStream(stream, title, { provider: 'Torrentio Hindi' })
    if (!parsed) return []
    parsed.title = `${parsed.title} (Torrentio)`
    return [parsed]
  })
}

// ─── MediaFusion — specifically great for Indian/Hindi content ───────────────
async function fetchMediaFusionSources(imdbId: string, title: string, mediaType: string): Promise<any[]> {
  if (!imdbId) return []
  // Use public elfhosted mediafusion instance
  const url = `https://mediafusion.elfhosted.com/stream/${mediaType === 'movie' ? 'movie' : 'series'}/${imdbId}.json`
  const data: any = await nodeHttpGet(url, 7500)
  return (data?.streams || []).flatMap((stream: any) => {
    // MediaFusion stream format is similar to Torrentio
    const parsed = parseTorrentioStream(stream, title, { provider: 'MediaFusion' })
    if (!parsed) return []
    // Add MediaFusion tag and make sure hindi content is marked
    parsed.title = `${parsed.title} (MF)`
    const streamInfo = `${stream.title || ''} ${stream.name || ''} ${stream.description || ''}`
    if (/hindi|hin\s*eng|eng\s*hin|dual\s*audio|multi\s*audio|हिंदी|🇮🇳/i.test(streamInfo)) {
      parsed.isHindi = true
    }
    return [parsed]
  })
}

async function fetchApiBaySources(imdbId: string): Promise<any[]> {
  if (!imdbId) return []
  const apiBayData: any = await nodeHttpGet(`https://apibay.org/q.php?q=${imdbId}`, 6000)
  if (!Array.isArray(apiBayData) || apiBayData[0]?.id === '0') return []
  return apiBayData.flatMap((t: any) => {
    const seeders = parseInt(t.seeders) || 0
    if (seeders === 0) return []
    const titleName = t.name || ''
    return [{
      title: `${titleName.substring(0, 80)} (TPB)`,
      quality: titleName.match(/(2160p|1080p|720p|480p)/i)?.[1] || 'HD',
      size: formatBytes(parseInt(t.size) || 0),
      magnet: `magnet:?xt=urn:btih:${t.info_hash}&dn=${encodeURIComponent(titleName)}`,
      seeds: seeders,
      peers: parseInt(t.leechers) || 0,
      type: 'web',
      isHindi: isHindiContent(titleName)
    }]
  })
}

async function fetchApiBayTitleSources(title: string, year: string, mediaType: string): Promise<any[]> {
  const baseQuery = mediaType === 'movie' && year ? `${title} ${year}` : title
  const queries = Array.from(new Set([
    baseQuery,
    `${baseQuery} 1080p`,
    `${baseQuery} 2160p`,
    `${baseQuery} Hindi`,
    `${baseQuery} Hindi Audio`,
    `${baseQuery} Hindi Dubbed`,
    `${baseQuery} Hin Eng`,
    `${baseQuery} Dual Audio`,
    mediaType === 'tv' ? `${title} S01` : '',
    mediaType === 'tv' ? `${title} Season` : ''
  ].filter(Boolean)))
  const results = await Promise.allSettled(queries.map(async (query) => {
    const apiBayData: any = await nodeHttpGet(`https://apibay.org/q.php?q=${encodeURIComponent(query)}`, 7500)
    if (!Array.isArray(apiBayData) || apiBayData[0]?.id === '0') return []
    return apiBayData.flatMap((t: any) => {
      const titleName = t.name || ''
      if (!isRelevanceMatch(titleName, title, mediaType, year)) return []
      return [{
        title: `${titleName.substring(0, 80)} (TPB)`,
        quality: titleName.match(/(2160p|1080p|720p|480p)/i)?.[1] || 'HD',
        size: formatBytes(parseInt(t.size) || 0),
        magnet: `magnet:?xt=urn:btih:${t.info_hash}&dn=${encodeURIComponent(titleName)}`,
        seeds: parseInt(t.seeders) || 0,
        peers: parseInt(t.leechers) || 0,
        type: 'web',
        isHindi: isHindiContent(titleName)
      }]
    })
  }))
  return results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
}



async function fetchSolidSources(title: string, year: string, mediaType: string): Promise<any[]> {
  const baseQuery = mediaType === 'movie' && year ? `${title} ${year}` : title
  const solidQueries = Array.from(new Set([
    baseQuery,
    `${baseQuery} 1080p`,
    `${baseQuery} 2160p`,
    `${baseQuery} Hindi`,
    `${baseQuery} Hindi Audio`,
    `${baseQuery} Hindi Dubbed`,
    `${baseQuery} Hin Eng`,
    `${baseQuery} Dual Audio`,
    mediaType === 'tv' ? `${title} S01` : '',
    mediaType === 'tv' ? `${title} Season` : ''
  ].filter(Boolean)))
  const batches = await Promise.allSettled(solidQueries.map(async (q) => {
    const solidUrl = `https://solidtorrents.to/api/v1/search?q=${encodeURIComponent(q)}&category=all&sort=seeders`
    const solidData: any = await nodeHttpGet(solidUrl, 7500)
    return (solidData?.results || []).flatMap((t: any) => {
      const seeds = t.swarm?.seeders || 0
      const titleName = t.title || ''
      if (!isRelevanceMatch(titleName, title, mediaType, year)) return []
      return [{
        title: `${titleName.substring(0, 80)} (Solid)`,
        quality: titleName.match(/(2160p|1080p|720p|480p)/i)?.[1] || 'HD',
        size: formatBytes(t.size || 0),
        magnet: t.magnet || `magnet:?xt=urn:btih:${t.infoHash}&dn=${encodeURIComponent(titleName)}`,
        seeds,
        peers: t.swarm?.leechers || 0,
        type: 'web',
        isHindi: isHindiContent(titleName)
      }]
    })
  }))
  return batches.flatMap(result => result.status === 'fulfilled' ? result.value : [])
}

async function fetchBitsearchSources(title: string, year: string, mediaType: string): Promise<any[]> {
  const siteKeywords = ['Hindi', 'KatmovieHD', 'HDhub4u', 'Movies4u', 'Vegamovies', 'UHDmovies', 'Dotmovies', 'Bolly4u', 'Hdmovies4u', '1TamilMV', 'TamilMV', 'Moviesflix', 'Filmyzilla', 'Downloadhub', 'TamilBlasters', '7starhd']
  const queryYear = (mediaType === 'movie' && year) ? ` ${year}` : ''
  const queries = Array.from(new Set([
    `${title}${queryYear}`,
    `${title}${queryYear} 1080p`,
    `${title}${queryYear} 2160p`,
    `${title}${queryYear} Hindi`,
    `${title}${queryYear} Hindi Audio`,
    `${title}${queryYear} Hindi Dubbed`,
    `${title}${queryYear} Hin Eng`,
    `${title}${queryYear} Dual Audio`,
    ...siteKeywords.map(keyword => `${title}${queryYear} ${keyword}`)
  ]))
  const results = await Promise.allSettled(queries.map(async (query) => {
    const bitUrl = `https://bitsearch.to/search?q=${encodeURIComponent(query)}&sort=seeders`
    const html = await nodeHttpRequest(bitUrl, { timeoutMs: 9000 })
    const sources: any[] = []
    if (typeof html === 'string') {
      const resultRegex = /<li class="search-result[\s\S]*?<h3 class="title">[\s\S]*?<a href="([^"]+)">([^<]+)<\/a>[\s\S]*?<div class="stats">[\s\S]*?<div>[\s\S]*?([0-9.]+\s*[GMK]B)[\s\S]*?<div>[\s\S]*?([0-9,]+)[\s\S]*?<div>[\s\S]*?([0-9,]+)[\s\S]*?<a class="dl-magnet" href="([^"]+)"/g
      let match
      while ((match = resultRegex.exec(html)) !== null) {
        const [, , tTitle, tSize, tSeeds, tPeers, tMagnet] = match
        const cleanTitle = tTitle.trim()
        const seeds = parseInt(tSeeds.replace(/,/g, '')) || 0
        if (!isRelevanceMatch(cleanTitle, title, mediaType, year)) continue
        sources.push({
          title: `${cleanTitle.substring(0, 80)} (Bit)`,
          quality: cleanTitle.match(/(2160p|1080p|720p|480p)/i)?.[1] || 'HD',
          size: tSize.trim(),
          magnet: tMagnet,
          seeds,
          peers: parseInt(tPeers.replace(/,/g, '')) || 0,
          type: 'web',
          isHindi: isHindiContent(cleanTitle)
        })
      }
    }
    return sources
  }))
  return results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
}

async function fetch1337xSources(title: string, year: string, mediaType: string): Promise<any[]> {
  const x1337Mirrors = ['1337x.to', '1337x.st', 'x1337x.ws']
  const baseQuery = mediaType === 'movie' && year ? `${title} ${year}` : title
  const xQueries = Array.from(new Set([
    baseQuery,
    `${baseQuery} 1080p`,
    `${baseQuery} 2160p`,
    `${baseQuery} Hindi Audio`,
    `${baseQuery} Hindi Dubbed`,
    `${baseQuery} Hin Eng`,
    `${baseQuery} Dual Audio`,
    mediaType === 'movie' && year ? `${title} ${year}` : title,
    mediaType === 'movie' && year ? `${title} ${year} Hindi` : `${title} Hindi`
  ]))
  const allSources: any[] = []
  for (const domain of x1337Mirrors) {
    for (const xQuery of xQueries) try {
      const xUrl = `https://${domain}/sort-search/${encodeURIComponent(xQuery)}/seeders/desc/1/`
      const html = await nodeHttpRequest(xUrl, { timeoutMs: 8500 })
      if (typeof html !== 'string') continue
      const rowRegex = /<td class="coll-1 name">[\s\S]*?<a href="\/torrent\/(\d+)\/([^/]+)\/">([^<]+)<\/a>[\s\S]*?<td class="coll-2 seeds">(\d+)<\/td>[\s\S]*?<td class="coll-3 leeches">(\d+)<\/td>[\s\S]*?<td class="coll-4 size">([^<]+)<span/g
      let match
      const torrentsToFetch = []
      while ((match = rowRegex.exec(html)) !== null) {
        const [, tId, tSlug, tTitle, tSeeds, tLeeches, tSize] = match
        const seeds = parseInt(tSeeds) || 0
        if (!isRelevanceMatch(tTitle, title, mediaType, year)) continue
        torrentsToFetch.push({ id: tId, slug: tSlug, title: tTitle, seeds, peers: parseInt(tLeeches) || 0, size: tSize.trim() })
        if (torrentsToFetch.length >= 10) break
      }
      const magnets = await Promise.allSettled(torrentsToFetch.map(async (t) => {
        const detailUrl = `https://${domain}/torrent/${t.id}/${t.slug}/`
        const detailHtml = await nodeHttpRequest(detailUrl, { timeoutMs: 7500 })
        const magnetMatch = detailHtml.match(/href="(magnet:\?xt=urn:btih:[^"]+)"/)
        if (!magnetMatch) return null
        return {
          title: `${t.title.substring(0, 80)} (1337x)`,
          quality: t.title.match(/(2160p|1080p|720p|480p)/i)?.[1] || 'HD',
          size: t.size,
          magnet: magnetMatch[1],
          seeds: t.seeds,
          peers: t.peers,
          type: 'web',
          isHindi: isHindiContent(t.title)
        }
      }))
      const sources = magnets.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : [])
      allSources.push(...sources)
    } catch {}
  }
  return allSources
}

async function fetchKnightCrawlerSources(imdbId: string, title: string, mediaType: string): Promise<any[]> {
  if (!imdbId) return []
  const kcUrl = `https://knightcrawler.elfhosted.com/stream/${mediaType === 'movie' ? 'movie' : 'series'}/${imdbId}.json`
  const kcData: any = await nodeHttpGet(kcUrl, 6500)
  return (kcData?.streams || []).flatMap((stream: any) => {
    const parsed = parseTorrentioStream(stream, title, { provider: 'KnightCrawler' })
    if (!parsed) return []
    parsed.title = `${parsed.title} (KC)`
    return [parsed]
  })
}

async function fetchAnnatarSources(imdbId: string, title: string, mediaType: string): Promise<any[]> {
  if (!imdbId) return []
  const url = `https://annatar.elfhosted.com/stream/${mediaType === 'movie' ? 'movie' : 'series'}/${imdbId}.json`
  const data: any = await nodeHttpGet(url, 6500)
  return (data?.streams || []).flatMap((stream: any) => {
    const parsed = parseTorrentioStream(stream, title, { provider: 'Annatar' })
    if (!parsed) return []
    parsed.title = `${parsed.title} (Annatar)`
    return [parsed]
  })
}

async function fetchCometSources(imdbId: string, title: string, mediaType: string): Promise<any[]> {
  if (!imdbId) return []
  const url = `https://comet.elfhosted.com/stream/${mediaType === 'movie' ? 'movie' : 'series'}/${imdbId}.json`
  const data: any = await nodeHttpGet(url, 6500)
  return (data?.streams || []).flatMap((stream: any) => {
    const parsed = parseTorrentioStream(stream, title, { provider: 'Comet' })
    if (!parsed) return []
    parsed.title = `${parsed.title} (Comet)`
    return [parsed]
  })
}

async function fetchJackettioSources(imdbId: string, title: string, mediaType: string): Promise<any[]> {
  if (!imdbId) return []
  const url = `https://jackettio.elfhosted.com/stream/${mediaType === 'movie' ? 'movie' : 'series'}/${imdbId}.json`
  const data: any = await nodeHttpGet(url, 6500)
  return (data?.streams || []).flatMap((stream: any) => {
    const parsed = parseTorrentioStream(stream, title, { provider: 'Jackettio' })
    if (!parsed) return []
    parsed.title = `${parsed.title} (Jackettio)`
    return [parsed]
  })
}

async function fetchShluflixSources(imdbId: string, title: string, mediaType: string): Promise<any[]> {
  if (!imdbId) return []
  const url = `https://shluflix.elfhosted.com/stream/${mediaType === 'movie' ? 'movie' : 'series'}/${imdbId}.json`
  const data: any = await nodeHttpGet(url, 6500)
  return (data?.streams || []).flatMap((stream: any) => {
    const parsed = parseTorrentioStream(stream, title, { provider: 'Shluflix' })
    if (!parsed) return []
    parsed.title = `${parsed.title} (Shluflix)`
    return [parsed]
  })
}

async function fetchPeerflixSources(imdbId: string, title: string, mediaType: string): Promise<any[]> {
  if (!imdbId) return []
  const url = `https://peerflix.elfhosted.com/stream/${mediaType === 'movie' ? 'movie' : 'series'}/${imdbId}.json`
  const data: any = await nodeHttpGet(url, 6500)
  return (data?.streams || []).flatMap((stream: any) => {
    const parsed = parseTorrentioStream(stream, title, { provider: 'Peerflix' })
    if (!parsed) return []
    parsed.title = `${parsed.title} (Peerflix)`
    return [parsed]
  })
}

async function fetchStremifySources(imdbId: string, title: string, mediaType: string): Promise<any[]> {
  if (!imdbId) return []
  const url = `https://stremify.elfhosted.com/stream/${mediaType === 'movie' ? 'movie' : 'series'}/${imdbId}.json`
  const data: any = await nodeHttpGet(url, 6500)
  return (data?.streams || []).flatMap((stream: any) => {
    const parsed = parseTorrentioStream(stream, title, { provider: 'Stremify' })
    if (!parsed) return []
    parsed.title = `${parsed.title} (Stremify)`
    return [parsed]
  })
}

async function fetchNyaaSources(title: string, year: string, mediaType: string): Promise<any[]> {
  const baseQuery = mediaType === 'movie' && year ? `${title} ${year}` : title
  const queries = [baseQuery, `${baseQuery} 1080p`, `${baseQuery} Hindi`]
  const allSources: any[] = []
  
  for (const q of queries) {
    try {
      const url = `https://nyaa.si/?page=rss&q=${encodeURIComponent(q)}&c=0_0&f=0`
      const xml = await nodeHttpRequest(url, { timeoutMs: 7000 })
      if (typeof xml !== 'string') continue
      
      const itemRegex = /<item>[\s\S]*?<title>(.*?)<\/title>[\s\S]*?<link>(.*?)<\/link>[\s\S]*?<nyaa:seeders>(\d+)<\/nyaa:seeders>[\s\S]*?<nyaa:leechers>(\d+)<\/nyaa:leechers>[\s\S]*?<nyaa:size>([^<]+)<\/nyaa:size>[\s\S]*?<\/item>/g
      let match
      while ((match = itemRegex.exec(xml)) !== null) {
        const [, tTitle, tMagnet, tSeeds, tPeers, tSize] = match
        const cleanTitle = tTitle.trim().replace(/<!\[CDATA\[(.*?)\]\]>/g, '$1')
        const seeds = parseInt(tSeeds) || 0
        if (seeds === 0) continue
        if (!isRelevanceMatch(cleanTitle, title, mediaType, year)) continue
        
        allSources.push({
          title: `${cleanTitle.substring(0, 80)} (Nyaa)`,
          quality: cleanTitle.match(/(2160p|1080p|720p|480p)/i)?.[1] || 'HD',
          size: tSize.trim(),
          magnet: tMagnet.trim(),
          seeds,
          peers: parseInt(tPeers) || 0,
          type: 'web',
          isHindi: isHindiContent(cleanTitle)
        })
      }
    } catch (e) {}
  }
  return allSources
}

// ─── Torrentio Dual Audio (separate config for dual-audio/multi-audio content) ─
async function fetchTorrentioDualAudioSources(imdbId: string, title: string, mediaType: string): Promise<any[]> {
  if (!imdbId) return []
  // Use multiple Torrentio configurations optimized for Hindi/dual audio content
  const configs = [
    'sort=seeders|language=hindi|qualityfilter=cam,screener',
    'sort=seeders|qualityfilter=cam,screener'
  ]
  const allSources: any[] = []
  for (const config of configs) {
    try {
      const url = `https://torrentio.strem.fun/${config}/stream/${mediaType === 'movie' ? 'movie' : 'series'}/${imdbId}.json`
      const data: any = await nodeHttpGet(url, 6500)
      for (const stream of (data?.streams || [])) {
        const streamInfo = `${stream.title || ''} ${stream.name || ''}`
        // Only keep results that mention dual audio, multi audio, or Hindi
        const isDualOrHindi = /dual\s*audio|multi\s*audio|hindi|hin\s*eng|eng\s*hin|हिंदी|🇮🇳/i.test(streamInfo)
        if (!isDualOrHindi) continue
        const parsed = parseTorrentioStream(stream, title, { provider: 'Torrentio DA' })
        if (!parsed) continue
        parsed.title = `${parsed.title} (Dual Audio)`
        parsed.isHindi = true
        allSources.push(parsed)
      }
    } catch {}
  }
  return allSources
}

// ─── TorrentGalaxy — popular public tracker with strong Hindi/Indian content ──
async function fetchTorrentGalaxySources(title: string, year: string, mediaType: string): Promise<any[]> {
  const baseQuery = mediaType === 'movie' && year ? `${title} ${year}` : title
  const tgxMirrors = ['torrentgalaxy.to', 'torrentgalaxy.mx', 'tgx.rs']
  const hindiQueries = Array.from(new Set([
    `${baseQuery} 1080p Hindi`,
    `${baseQuery} 2160p Hindi`,
    `${baseQuery} Hindi Dubbed`,
    `${baseQuery} 1080p Dual Audio`,
    `${baseQuery} Dual Audio`,
    `${baseQuery} Hindi`,
    baseQuery
  ]))
  const allSources: any[] = []

  for (const domain of tgxMirrors) {
    let succeeded = false
    for (const query of hindiQueries) {
      try {
        const searchUrl = `https://${domain}/torrents.php?search=${encodeURIComponent(query)}&sort=seeders&order=desc&lang=0`
        const html = await nodeHttpRequest(searchUrl, { timeoutMs: 9000 })
        if (typeof html !== 'string' || html.length < 500) continue
        succeeded = true

        // Parse TorrentGalaxy HTML results
        // Each result row contains: title, magnet, seeds, leechers, size
        const rowRegex = /<a href="\/torrent\/[^"]*" title="([^"]*)"[\s\S]*?<a href="(magnet:\?[^"]+)"[\s\S]*?font color[^>]*>(\d+)<[\s\S]*?<\/font>[\s\S]*?<font[^>]*>(\d+)<\/font>[\s\S]*?<span class="badge[^"]*">([^<]+)<\/span>/g
        let match
        while ((match = rowRegex.exec(html)) !== null) {
          const [, tTitle, tMagnet, tSeeds, tLeeches, tSize] = match
          const cleanTitle = tTitle.trim()
          const seeds = parseInt(tSeeds) || 0
          if (seeds === 0) continue
          if (!isRelevanceMatch(cleanTitle, title, mediaType, year)) continue
          allSources.push({
            title: `${cleanTitle.substring(0, 80)} (TGx)`,
            quality: cleanTitle.match(/(2160p|1080p|720p|480p)/i)?.[1] || 'HD',
            size: tSize.trim(),
            magnet: tMagnet,
            seeds,
            peers: parseInt(tLeeches) || 0,
            type: 'web',
            isHindi: isHindiContent(cleanTitle)
          })
        }
      } catch {}
    }
    if (succeeded) break // Got results from this mirror, skip others
  }
  return allSources
}

// ─── LimeTorrents — good international tracker with Hindi content ─────────────
async function fetchLimeTorrentsSources(title: string, year: string, mediaType: string): Promise<any[]> {
  const baseQuery = mediaType === 'movie' && year ? `${title} ${year}` : title
  const queries = Array.from(new Set([
    baseQuery,
    `${baseQuery} Hindi`,
    `${baseQuery} Hindi Dubbed`,
    `${baseQuery} Dual Audio`
  ]))
  const allSources: any[] = []

  for (const query of queries) {
    try {
      // LimeTorrents RSS feed for search
      const rssUrl = `https://www.limetorrents.lol/searchrss/${encodeURIComponent(query)}/seeds/1/`
      const xml = await nodeHttpRequest(rssUrl, { timeoutMs: 8000 })
      if (typeof xml !== 'string') continue

      // Parse RSS items
      const itemRegex = /<item>[\s\S]*?<title><!\[CDATA\[(.*?)\]\]><\/title>[\s\S]*?<link>(.*?)<\/link>[\s\S]*?<description><!\[CDATA\[Size: ([^\s]+)\s+([^\s]+)[\s\S]*?Seeds: (\d+)[\s\S]*?Leechers: (\d+)[\s\S]*?\]\]><\/description>[\s\S]*?<enclosure[^>]*url="(magnet:\?[^"]*)"[\s\S]*?<\/item>/g
      let match
      while ((match = itemRegex.exec(xml)) !== null) {
        const [, tTitle, , tSizeVal, tSizeUnit, tSeeds, tLeeches, tMagnet] = match
        const cleanTitle = tTitle.trim()
        const seeds = parseInt(tSeeds) || 0
        if (seeds === 0) continue
        if (!isRelevanceMatch(cleanTitle, title, mediaType, year)) continue
        allSources.push({
          title: `${cleanTitle.substring(0, 80)} (Lime)`,
          quality: cleanTitle.match(/(2160p|1080p|720p|480p)/i)?.[1] || 'HD',
          size: `${tSizeVal} ${tSizeUnit}`,
          magnet: tMagnet,
          seeds,
          peers: parseInt(tLeeches) || 0,
          type: 'web',
          isHindi: isHindiContent(cleanTitle)
        })
      }

      // Fallback: simpler RSS format (some mirrors use this format)
      if (allSources.length === 0) {
        const simpleItemRegex = /<item>[\s\S]*?<title>(.*?)<\/title>[\s\S]*?<enclosure[^>]*url="(magnet:\?[^"]*)"[\s\S]*?<\/item>/g
        let simpleMatch
        while ((simpleMatch = simpleItemRegex.exec(xml)) !== null) {
          const [, tTitle, tMagnet] = simpleMatch
          const cleanTitle = tTitle.trim().replace(/<!\[CDATA\[(.*?)\]\]>/g, '$1')
          if (!isRelevanceMatch(cleanTitle, title, mediaType, year)) continue
          allSources.push({
            title: `${cleanTitle.substring(0, 80)} (Lime)`,
            quality: cleanTitle.match(/(2160p|1080p|720p|480p)/i)?.[1] || 'HD',
            size: '—',
            magnet: tMagnet,
            seeds: 1,
            peers: 0,
            type: 'web',
            isHindi: isHindiContent(cleanTitle)
          })
        }
      }
    } catch {}
  }
  return allSources
}

// ─── GloTorrents — international tracker known for dual-audio releases ────────
async function fetchGloTorrentsSources(title: string, year: string, mediaType: string): Promise<any[]> {
  const baseQuery = mediaType === 'movie' && year ? `${title} ${year}` : title
  const queries = Array.from(new Set([
    `${baseQuery} Hindi`,
    `${baseQuery} Dual Audio`,
    `${baseQuery} Hindi Dubbed`,
    `${baseQuery} 1080p Hindi`
  ]))
  const allSources: any[] = []

  for (const query of queries) {
    try {
      const searchUrl = `https://glodls.to/search_results.php?search=${encodeURIComponent(query)}&cat=1&incldead=0&inclexternal=0&lang=0&sort=seeders&order=desc`
      const html = await nodeHttpRequest(searchUrl, { timeoutMs: 8500 })
      if (typeof html !== 'string' || html.length < 500) continue

      // Parse GloTorrents HTML table rows
      const rowRegex = /<td class="ttable_col1"[\s\S]*?<a[^>]*title="([^"]*)"[\s\S]*?<a[^>]*href="(magnet:\?[^"]+)"[\s\S]*?<td[^>]*class="ttable_col1"[^>]*>([\d,.]+\s*[GMKT]B)[\s\S]*?<td[^>]*class="ttable_col2"[^>]*><font[^>]*>(\d+)<\/font>[\s\S]*?<td[^>]*class="ttable_col1"[^>]*><font[^>]*>(\d+)<\/font>/g
      let match
      while ((match = rowRegex.exec(html)) !== null) {
        const [, tTitle, tMagnet, tSize, tSeeds, tLeeches] = match
        const cleanTitle = tTitle.trim()
        const seeds = parseInt(tSeeds) || 0
        if (seeds === 0) continue
        if (!isRelevanceMatch(cleanTitle, title, mediaType, year)) continue
        allSources.push({
          title: `${cleanTitle.substring(0, 80)} (Glo)`,
          quality: cleanTitle.match(/(2160p|1080p|720p|480p)/i)?.[1] || 'HD',
          size: tSize.trim(),
          magnet: tMagnet,
          seeds,
          peers: parseInt(tLeeches) || 0,
          type: 'web',
          isHindi: isHindiContent(cleanTitle)
        })
      }
    } catch {}
  }
  return allSources
}

// ─── Dedicated 1337x Hindi Scraper — targets Indian release groups directly ───
async function fetch1337xHindiSources(title: string, year: string, mediaType: string): Promise<any[]> {
  const x1337Mirrors = ['1337x.to', '1337x.st', 'x1337x.ws']
  const queryYear = (mediaType === 'movie' && year) ? ` ${year}` : ''
  
  // Indian release group branded searches — these groups consistently tag Hindi dubbed releases
  const hindiGroupKeywords = [
    'KatmovieHD', 'HDhub4u', 'Movies4u', 'Vegamovies', 'UHDmovies', 'Dotmovies',
    'Bolly4u', 'Filmyzilla', 'Moviesflix', 'DesireMovies', 'MoviesPapa',
    'MoviesNation', '7StarHD', 'SkymoviesHD', 'MKVCinemas', 'Downloadhub',
    'Hdmovies4u', 'ExtraMovies', 'Luxmovies', 'BollyShare', 'MKVMoviesPoint',
    'TamilBlasters', '1TamilMV', 'KhatriMaza'
  ]
  
  const queries = Array.from(new Set([
    `${title}${queryYear} 1080p Hindi Dubbed`,
    `${title}${queryYear} 2160p Hindi Dubbed`,
    `${title}${queryYear} Hindi Dubbed`,
    `${title}${queryYear} 1080p Dual Audio`,
    `${title}${queryYear} Hindi 1080p`,
    `${title}${queryYear} Hindi 2160p`,
    ...hindiGroupKeywords.slice(0, 6).flatMap(group => [
      `${title}${queryYear} ${group} 1080p`,
      `${title}${queryYear} ${group}`
    ])
  ]))
  
  const allSources: any[] = []
  for (const domain of x1337Mirrors) {
    let mirrorWorked = false
    for (const xQuery of queries) {
      try {
        const xUrl = `https://${domain}/sort-search/${encodeURIComponent(xQuery)}/seeders/desc/1/`
        const html = await nodeHttpRequest(xUrl, { timeoutMs: 8500 })
        if (typeof html !== 'string') continue
        mirrorWorked = true

        const rowRegex = /<td class="coll-1 name">[\s\S]*?<a href="\/torrent\/(\d+)\/([^/]+)\/">([\s\S]*?)<\/a>[\s\S]*?<td class="coll-2 seeds">(\d+)<\/td>[\s\S]*?<td class="coll-3 leeches">(\d+)<\/td>[\s\S]*?<td class="coll-4 size">([^<]+)<span/g
        let match
        const torrentsToFetch: any[] = []
        while ((match = rowRegex.exec(html)) !== null) {
          const [, tId, tSlug, tTitleHtml, tSeeds, tLeeches, tSize] = match
          const tTitle = tTitleHtml.replace(/<[^>]+>/g, '').trim()
          const seeds = parseInt(tSeeds) || 0
          if (!isRelevanceMatch(tTitle, title, mediaType, year)) continue
          // Only keep results that look like Hindi content
          if (!isHindiContent(tTitle)) continue
          torrentsToFetch.push({ id: tId, slug: tSlug, title: tTitle, seeds, peers: parseInt(tLeeches) || 0, size: tSize.trim() })
          if (torrentsToFetch.length >= 8) break
        }

        const magnets = await Promise.allSettled(torrentsToFetch.map(async (t) => {
          const detailUrl = `https://${domain}/torrent/${t.id}/${t.slug}/`
          const detailHtml = await nodeHttpRequest(detailUrl, { timeoutMs: 7500 })
          const magnetMatch = detailHtml.match(/href="(magnet:\?xt=urn:btih:[^"]+)"/)
          if (!magnetMatch) return null
          return {
            title: `${t.title.substring(0, 80)} (1337x Hindi)`,
            quality: t.title.match(/(2160p|1080p|720p|480p)/i)?.[1] || 'HD',
            size: t.size,
            magnet: magnetMatch[1],
            seeds: t.seeds,
            peers: t.peers,
            type: 'web',
            isHindi: true
          }
        }))
        allSources.push(...magnets.flatMap(r => r.status === 'fulfilled' && r.value ? [r.value] : []))
      } catch {}
    }
    if (mirrorWorked && allSources.length > 0) break
  }
  return allSources
}

// ─── BTDIG — DHT search engine with good coverage of Hindi releases ──────────
async function fetchBtdigSources(title: string, year: string, mediaType: string): Promise<any[]> {
  const baseQuery = mediaType === 'movie' && year ? `${title} ${year}` : title
  const queries = Array.from(new Set([
    `${baseQuery} Hindi`,
    `${baseQuery} Hindi Dubbed`,
    `${baseQuery} Dual Audio`,
    `${baseQuery} Hin Eng`
  ]))
  const allSources: any[] = []

  for (const query of queries) {
    try {
      const searchUrl = `https://btdig.com/search?q=${encodeURIComponent(query)}&order=0`
      const html = await nodeHttpRequest(searchUrl, { timeoutMs: 9000 })
      if (typeof html !== 'string' || html.length < 300) continue

      // Parse BTDigg results
      const rowRegex = /<div class="one_result">[\s\S]*?<div class="torrent_name">[\s\S]*?<a href="[^"]*">([\s\S]*?)<\/a>[\s\S]*?<div class="torrent_size">\s*([^<]+)<\/div>[\s\S]*?<div class="torrent_magnet">[\s\S]*?<a href="(magnet:\?[^"]+)"/g
      let match
      while ((match = rowRegex.exec(html)) !== null) {
        const [, tTitleHtml, tSize, tMagnet] = match
        const cleanTitle = tTitleHtml.replace(/<[^>]+>/g, '').trim()
        if (!isRelevanceMatch(cleanTitle, title, mediaType, year)) continue
        allSources.push({
          title: `${cleanTitle.substring(0, 80)} (BTDig)`,
          quality: cleanTitle.match(/(2160p|1080p|720p|480p)/i)?.[1] || 'HD',
          size: tSize.trim(),
          magnet: tMagnet,
          seeds: 1, // BTDigg doesn't show live seed counts; we mark as 1 so normalization doesn't discard
          peers: 0,
          type: 'web',
          isHindi: isHindiContent(cleanTitle)
        })
      }
    } catch {}
  }
  return allSources
}

function createChildAbortController(parentSignal?: AbortSignal): { controller: AbortController; release: () => void } {
  const controller = new AbortController()
  if (!parentSignal) return { controller, release: () => {} }

  if (parentSignal.aborted) {
    controller.abort()
    return { controller, release: () => {} }
  }

  const abortChild = () => controller.abort()
  parentSignal.addEventListener('abort', abortChild, { once: true })
  const release = () => parentSignal.removeEventListener('abort', abortChild)
  controller.signal.addEventListener('abort', release, { once: true })
  return { controller, release }
}

function withTimeout<T>(run: () => Promise<T>, timeoutMs: number, label: string, parentSignal?: AbortSignal): Promise<T> {
  const { controller, release } = createChildAbortController(parentSignal)
  return new Promise((resolve, reject) => {
    if (controller.signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }

    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      controller.signal.removeEventListener('abort', handleAbort)
      release()
    }
    const finishResolve = (value: T) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const finishReject = (err: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }
    const handleAbort = () => {
      finishReject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      finishReject(new Error(`${label} timed out after ${timeoutMs}ms`))
      controller.abort()
    }, timeoutMs)

    controller.signal.addEventListener('abort', handleAbort, { once: true })
    torrentSourceAbortContext.run(controller.signal, run)
      .then((value) => {
        finishResolve(value)
      })
      .catch((err) => {
        finishReject(err)
      })
  })
}

const TORRENT_SOURCE_PROVIDER_CONCURRENCY = 5

async function searchTorrentSourcesProgressive(
  event: Electron.IpcMainInvokeEvent | null,
  title: string,
  year: string,
  mediaType: string,
  tmdbId: number,
  requestId?: string
): Promise<any[]> {
  const previousRequest = event ? activeTorrentSourceRequests.get(event.sender.id) : null
  if (previousRequest && previousRequest.requestId !== requestId) {
    previousRequest.controller.abort()
  }
  const controller = new AbortController()
  if (event && requestId) {
    activeTorrentSourceRequests.set(event.sender.id, { requestId, controller })
  }

  return torrentSourceAbortContext.run(controller.signal, async () => {
  try {
    console.log(`[Torrent] Searching sources for: "${title}" (${year}) type=${mediaType} tmdbId=${tmdbId}`)
    const cacheKey = getTorrentSourceCacheKey(title, year, mediaType, tmdbId)
    const cached = torrentSourceCache.get(cacheKey)
    const cachedFresh = cached && Date.now() - cached.timestamp < TORRENT_SOURCE_CACHE_TTL_MS
    if (cachedFresh) {
      sendTorrentSourceProgress(event, requestId, { sources: cached.sources, cached: true, completedProviders: 0, totalProviders: 0 })
    }

    const rawSources: any[] = cachedFresh ? [...cached.sources] : []
    const imdbPromise = getImdbIdForTmdb(mediaType, tmdbId).then((id) => {
      console.log(`[Torrent] Got IMDB ID: ${id}`)
      return id
    })
    const providers: Array<{ name: string; timeoutMs: number; run: () => Promise<any[]> }> = [
      ...(mediaType === 'movie'
        ? [{ name: 'YTS', timeoutMs: 12000, run: async () => fetchYtsSources(await imdbPromise) }]
        : [{ name: 'EZTV', timeoutMs: 14000, run: async () => fetchEztvSources(await imdbPromise) }]),
      { name: 'Torrentio', timeoutMs: 8000, run: async () => fetchTorrentioSources(await imdbPromise, title, mediaType) },
      { name: 'Torrentio Hindi', timeoutMs: 8000, run: async () => fetchTorrentioHindiSources(await imdbPromise, title, mediaType) },
      { name: 'Torrentio Dual Audio', timeoutMs: 10000, run: async () => fetchTorrentioDualAudioSources(await imdbPromise, title, mediaType) },
      { name: 'MediaFusion', timeoutMs: 10000, run: async () => fetchMediaFusionSources(await imdbPromise, title, mediaType) },
      // Elfhosted addons are intentionally omitted here: current public endpoints
      // return 403/404, deprecated pages, config prompts, or no usable infoHash streams.
      { name: '1337x', timeoutMs: 15000, run: () => fetch1337xSources(title, year, mediaType) },
      { name: '1337x Hindi', timeoutMs: 18000, run: () => fetch1337xHindiSources(title, year, mediaType) },
      { name: 'TorrentGalaxy', timeoutMs: 14000, run: () => fetchTorrentGalaxySources(title, year, mediaType) },
      { name: 'APIBay Title', timeoutMs: 10000, run: () => fetchApiBayTitleSources(title, year, mediaType) },
      { name: 'APIBay', timeoutMs: 8000, run: async () => fetchApiBaySources(await imdbPromise) },
      { name: 'SolidTorrents', timeoutMs: 10000, run: () => fetchSolidSources(title, year, mediaType) },
      { name: 'Bitsearch', timeoutMs: 12000, run: () => fetchBitsearchSources(title, year, mediaType) },
      { name: 'LimeTorrents', timeoutMs: 10000, run: () => fetchLimeTorrentsSources(title, year, mediaType) },
      { name: 'GloTorrents', timeoutMs: 10000, run: () => fetchGloTorrentsSources(title, year, mediaType) },
      { name: 'BTDig', timeoutMs: 12000, run: () => fetchBtdigSources(title, year, mediaType) },
      { name: 'Nyaa', timeoutMs: 8000, run: async () => fetchNyaaSources(title, year, mediaType) }
    ]

    let completedProviders = 0
    const totalProviders = providers.length
    sendTorrentSourceProgress(event, requestId, {
      sources: normalizeTorrentSources(rawSources, mediaType),
      completedProviders,
      totalProviders,
      cached: Boolean(cachedFresh)
    })

    const pendingProviders = [...providers]
    const activeProviders: Array<{
      provider: { name: string; timeoutMs: number; run: () => Promise<any[]> }
      task: Promise<{ sources: any[]; error: string | null }>
    }> = []

    const startNextProviders = () => {
      while (
        pendingProviders.length > 0 &&
        activeProviders.length < TORRENT_SOURCE_PROVIDER_CONCURRENCY &&
        isTorrentSourceRequestActive(event, requestId)
      ) {
        const provider = pendingProviders.shift()!
        activeProviders.push({
          provider,
          task: withTimeout(provider.run, provider.timeoutMs, provider.name, controller.signal)
            .then((sources) => ({ sources, error: null as string | null }))
            .catch((err: any) => ({ sources: [] as any[], error: err?.message || 'Provider failed' }))
        })
      }
    }

    startNextProviders()

    while (activeProviders.length > 0) {
      if (!isTorrentSourceRequestActive(event, requestId)) {
        sendTorrentSourceProgress(event, requestId, {
          sources: normalizeTorrentSources(rawSources, mediaType),
          done: true,
          completedProviders,
          totalProviders,
          error: 'Source search canceled'
        })
        return normalizeTorrentSources(rawSources, mediaType)
      }

      const { index, provider, sources, error } = await Promise.race(
        activeProviders.map((entry, index) =>
          entry.task.then((result) => ({
            index,
            provider: entry.provider,
            sources: result.sources,
            error: result.error
          }))
        )
      )
      activeProviders.splice(index, 1)

      if (!isTorrentSourceRequestActive(event, requestId)) {
        sendTorrentSourceProgress(event, requestId, {
          sources: normalizeTorrentSources(rawSources, mediaType),
          done: true,
          completedProviders,
          totalProviders,
          error: 'Source search canceled'
        })
        return normalizeTorrentSources(rawSources, mediaType)
      }

      completedProviders += 1
      if (error) {
        console.error(`[Torrent] ${provider.name} fetch failed:`, error)
        sendTorrentSourceProgress(event, requestId, {
          sources: normalizeTorrentSources(rawSources, mediaType),
          provider: provider.name,
          completedProviders,
          totalProviders,
          error
        })
        startNextProviders()
        continue
      }

      console.log(`[Torrent] ${provider.name} returned ${sources.length} source(s) for "${title}"`)
      if (sources.length > 0) {
        rawSources.push(...sources)
      }
      const normalized = normalizeTorrentSources(rawSources, mediaType)
      sendTorrentSourceProgress(event, requestId, {
        sources: normalized,
        provider: provider.name,
        completedProviders,
        totalProviders
      })
      startNextProviders()
    }

    const finalSources = normalizeTorrentSources(rawSources, mediaType)
    torrentSourceCache.set(cacheKey, { sources: finalSources, timestamp: Date.now() })
    sendTorrentSourceProgress(event, requestId, {
      sources: finalSources,
      done: true,
      completedProviders: totalProviders,
      totalProviders
    })
    return finalSources
  } catch (err) {
    if (controller.signal.aborted || isAbortError(err)) {
      sendTorrentSourceProgress(event, requestId, {
        sources: [],
        done: true,
        error: 'Source search canceled'
      })
      return []
    }
    console.error('[Torrent] Source search error:', err)
    sendTorrentSourceProgress(event, requestId, { sources: [], done: true, error: 'Source search failed' })
    return []
  } finally {
    controller.abort()
    clearTorrentSourceRequest(event, requestId)
  }
  })
}

// ─── IPC: Search Torrent Sources ─────────────────────────────────────────────
ipcMain.handle('search-torrent-sources', async (event, title: string, year: string, mediaType: string, tmdbId: number, requestId?: string) => {
  return searchTorrentSourcesProgressive(event, title, year, mediaType, tmdbId, requestId)
})

ipcMain.handle('cancel-torrent-source-search', async (event, requestId: string) => {
  const activeRequest = activeTorrentSourceRequests.get(event.sender.id)
  if (!activeRequest || activeRequest.requestId !== requestId) return false
  activeRequest.controller.abort()
  activeTorrentSourceRequests.delete(event.sender.id)
  event.sender.send('torrent-sources-progress', {
    requestId,
    sources: [],
    done: true,
    error: 'Source search canceled'
  })
  return true
})

// ΓöÇΓöÇΓöÇ IPC: Start Torrent Download ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

// ─── Download queue: max simultaneous downloads ─────────────────────────────
// 0 (or <= 0) = unlimited. Anything over the limit waits with status 'queued'
// and auto-starts oldest-first as slots free up.
function getMaxConcurrentDownloads(): number {
  const v = Number(loadAppSettings().maxConcurrentDownloads)
  if (!Number.isFinite(v) || v <= 0) return 0
  return Math.min(Math.floor(v), 99)
}

// Slots claimed synchronously, BEFORE the async start begins. The gate used to
// read the running count and then await startWebTorrent() — which awaits
// getWebTorrentClient() before writing any status — so several starts in that
// window all read the same "nothing running" and ALL launched. That's how
// extra torrents got past a limit of 1: they resolved metadata (real sizes in
// the list) and then sat at 0 B/s. A reservation makes the check atomic.
const claimedDownloadSlots = new Set<string>()

function getDownloadRow(id: string): any | undefined {
  try {
    return db.getDownloads().find((d: any) => d.id === id)
  } catch {
    return undefined
  }
}

function countRunningDownloads(): number {
  let rows: any[] = []
  try {
    rows = db.getDownloads()
  } catch {
    const activeHttpCount = httpDownloader.getActiveHttpDownloadCount()
    return activeTorrents.size + activeHttpCount + claimedDownloadSlots.size
  }
  const running = rows.filter((d: any) => {
    const cached = downloadRecordsCache.get(d.id)
    const status = cached?.status || d.status
    return status === 'downloading' || status === 'connecting'
  }).length
  // Claims whose start hasn't reached the DB yet still hold their slot.
  const starting = [...claimedDownloadSlots].filter((id) => {
    const row = rows.find((d: any) => d.id === id)
    const cached = downloadRecordsCache.get(id)
    const status = cached?.status || row?.status
    return !status || (status !== 'downloading' && status !== 'connecting')
  }).length
  return running + starting
}

// True FIFO: monotonic queue_order (set when the download was added), with
// added_at only as a legacy fallback. Sorting by added_at alone was unstable
// for downloads created within the same second.
function compareDownloadQueueOrder(a: any, b: any): number {
  const aOrder = Number(a.queueOrder)
  const bOrder = Number(b.queueOrder)
  if (Number.isFinite(aOrder) && Number.isFinite(bOrder) && aOrder !== bOrder) {
    return aOrder - bOrder
  }
  return new Date(a.addedAt || 0).getTime() - new Date(b.addedAt || 0).getTime()
}

function getQueuedDownloads(): any[] {
  try {
    return db.getDownloads()
      .filter((d: any) => {
        const cached = downloadRecordsCache.get(d.id)
        const status = cached?.status || d.status
        return status === 'queued'
      })
      .sort(compareDownloadQueueOrder)
  } catch {
    return []
  }
}

function broadcastQueuedState(id: string): void {
  const row = db.getDownloads().find((d: any) => d.id === id)
  if (!row) return
  broadcastToWindows('torrent-progress', {
    ...row,
    status: 'queued',
    downloadSpeed: '0 B/s',
    timeRemaining: '—'
  })
}

const httpDownloadSessionContextMap = new Map<string, {
  referrer?: string
  resolveCookies?: (url: string) => Promise<string | undefined>
}>()

// Start now if a slot is free, otherwise park as queued. The slot is claimed
// synchronously so a burst of starts can't all pass the same check.
async function startDownloadRespectingQueue(id: string, magnetOrUrl: string, title: string, progress: number): Promise<'started' | 'queued'> {
  const max = getMaxConcurrentDownloads()
  const isHttp = magnetOrUrl?.startsWith('http://') || magnetOrUrl?.startsWith('https://') || httpDownloader.isHttpDownload(id)

  if (max > 0 && countRunningDownloads() >= max) {
    const row = getDownloadRow(id)
    if (row) {
      const queuedRow = { ...row, status: 'queued', downloadSpeed: '0 B/s', timeRemaining: '—' }
      db.updateDownload(queuedRow)
      downloadRecordsCache.set(id, queuedRow)
    }
    console.log(`[${isHttp ? 'HttpDownloader' : 'Torrent'}] Slot full (${countRunningDownloads()}/${max}) — "${title}" queued`)
    broadcastQueuedState(id)
    return 'queued'
  }
  claimedDownloadSlots.add(id)
  try {
    if (isHttp) {
      console.log(`[HttpDownloader] Starting download within queue budget: "${title}" (${countRunningDownloads() + 1}/${max || '∞'})`)
      await httpDownloader.resumeHttpDownload(id, httpDownloadSessionContextMap.get(id))
    } else {
      console.log(`[Torrent] Starting download within queue budget: "${title}" (${countRunningDownloads() + 1}/${max || '∞'})`)
      await startWebTorrent(id, magnetOrUrl, title, progress || 0)
    }
    return 'started'
  } finally {
    // The DB row now carries the running state, so the claim is redundant.
    claimedDownloadSlots.delete(id)
  }
}

// Fill free slots with the oldest queued downloads.
// Safety net: whatever path started extra downloads (stale rows, races,
// older builds), the running count converges back to the limit — oldest
// wins, extras are parked as queued. Runs every few seconds; no-op when
// unlimited or already within budget.
function enforceDownloadConcurrency(): void {
  try {
    const max = getMaxConcurrentDownloads()
    if (max <= 0) return
    const running = db.getDownloads()
      .filter((d: any) => {
        const cached = downloadRecordsCache.get(d.id)
        const status = cached?.status || d.status
        return status === 'downloading' || status === 'connecting'
      })
      .sort(compareDownloadQueueOrder)
    if (running.length <= max) return
    for (const extra of running.slice(max)) {
      if (httpDownloader.isHttpDownload(extra.id)) {
        httpDownloader.pauseHttpDownload(extra.id, 'queued')
      } else {
        const live = activeTorrents.get(extra.id)
        if (live && !live.destroyed) {
          try { live.destroy() } catch { /* ignore */ }
          activeTorrents.delete(extra.id)
        }
        clearTorrentProgressInterval(extra.id)
      }
      const queuedRow = { ...extra, status: 'queued', downloadSpeed: '0 B/s', timeRemaining: '—' }
      db.updateDownload(queuedRow)
      downloadRecordsCache.set(extra.id, queuedRow)
      broadcastQueuedState(extra.id)
      console.log(`[Queue] Over limit (${running.length}/${max}) — "${extra.title}" requeued`)
    }
  } catch (err: any) {
    console.warn('[Queue] Concurrency enforce failed:', err?.message || err)
  }
}

// Fill free slots with the oldest queued downloads.
let downloadPumpRunning = false
async function pumpDownloadQueue(): Promise<void> {
  if (downloadPumpRunning) return
  downloadPumpRunning = true
  try {
    const max = getMaxConcurrentDownloads()
    for (;;) {
      if (max > 0 && countRunningDownloads() >= max) return
      const next = getQueuedDownloads()[0]
      if (!next) return
      const live = activeTorrents.get(next.id)
      if (live && !live.destroyed) {
        // Already running (race) — fix the stale flag and move on.
        try { db.updateDownload({ ...next, status: 'connecting' }) } catch { /* ignore */ }
        continue
      }
      const liveHttp = httpDownloader.getActiveHttpDownload(next.id)
      if (liveHttp && (liveHttp.status === 'downloading' || liveHttp.status === 'connecting')) {
        try { db.updateDownload({ ...next, status: liveHttp.status }) } catch { /* ignore */ }
        continue
      }

      if (next.magnet?.startsWith('http://') || next.magnet?.startsWith('https://')) {
        console.log(`[HttpDownloader] Starting queued download: "${next.title}" (${countRunningDownloads() + 1}/${max || '∞'})`)
        claimedDownloadSlots.add(next.id)
        try {
          await httpDownloader.resumeHttpDownload(next.id, httpDownloadSessionContextMap.get(next.id))
        } catch (err: any) {
          console.error(`[HttpDownloader] Queued start failed for "${next.title}":`, err?.message || err)
        } finally {
          claimedDownloadSlots.delete(next.id)
        }
        continue
      }

      console.log(`[Torrent] Starting queued download: "${next.title}" (${countRunningDownloads() + 1}/${max || '∞'})`)
      // Claim before the await so a concurrent start/pump can't double-start it.
      claimedDownloadSlots.add(next.id)
      try {
        await startWebTorrent(next.id, next.magnet, next.title, next.progress || 0)
      } catch (err: any) {
        console.error(`[Torrent] Queued start failed for "${next.title}":`, err?.message || err)
        return
      } finally {
        claimedDownloadSlots.delete(next.id)
      }
    }
  } finally {
    downloadPumpRunning = false
  }
}

async function startWebTorrent(torrentId: string, magnetUrl: string, title: string, initialProgress: number = 0, initialName?: string | null) {
  pausedTorrentIds.delete(torrentId)
  clearTorrentProgressInterval(torrentId)
  const client = await getWebTorrentClient()
  const enrichedMagnetUrl = enrichMagnetWithTrackers(magnetUrl)
  const existingDownload = db.getDownloads().find((d: any) => d.id === torrentId)
  const downloadPath = existingDownload?.downloadPath || getDownloadPath()
  fs.mkdirSync(downloadPath, { recursive: true })
  const displayName = initialName || existingDownload?.name || getMagnetDisplayName(enrichedMagnetUrl) || title

  console.log(`[Torrent] Starting download: "${title}" -> ${downloadPath}`)
  console.log(`[Torrent] Magnet: ${enrichedMagnetUrl.slice(0, 80)}...`)

  broadcastProgress(torrentId, { downloadSpeed: 0, timeRemaining: 0, length: 0, downloaded: 0, progress: initialProgress / 100, name: displayName, _myCinemaTitle: title, _myCinemaName: displayName } as any, 'downloading')

  const torrent = client.add(enrichedMagnetUrl, { 
    path: downloadPath,
    announce: EXTRA_TRACKERS
  })
  console.log(`[Torrent] Added to client. infoHash: ${torrent.infoHash}`)
  
  torrent._myCinemaTitle = title
  torrent._myCinemaName = displayName
  torrent._myCinemaArchiveType = existingDownload?.archiveType ?? detectArchiveType(displayName) ?? null
  
  // Set internal name as soon as we can, even before 'ready'
  // WebTorrent often sets .name from the magnet 'dn' parameter if available
  if (torrent.name) {
    torrent._myCinemaName = torrent.name
    torrent._myCinemaArchiveType = torrent._myCinemaArchiveType ?? detectArchiveType(torrent.name) ?? null
  }

  activeTorrents.set(torrentId, torrent)

  torrent.on('ready', () => {
    console.log(`[Torrent] Metadata resolved: ${torrent.name} (${formatBytes(torrent.length)})`)
    console.log(`[Torrent] Peers: ${torrent.numPeers}`)
    torrent._myCinemaName = torrent.name

    const torrentFileNames: string[] = Array.isArray(torrent.files)
      ? torrent.files.map((f: any) => f?.path || f?.name || '').filter(Boolean)
      : []
    const hasVideoFile = torrentFileNames.some(fp => isVideoFilePath(fp))
    const archiveFiles = torrentFileNames.filter(fp => Boolean(detectArchiveType(fp)))
    const detectedArchive = !hasVideoFile
      ? (detectArchiveType(archiveFiles[0]) || detectArchiveType(torrent.name) || torrent._myCinemaArchiveType || null)
      : null

    torrent._myCinemaHasPlayableVideo = hasVideoFile
    torrent._myCinemaArchiveType = detectedArchive

    if (isGenericMediaTitle(torrent._myCinemaTitle)) {
      const candidateName = torrent.name || (archiveFiles[0] ? path.basename(archiveFiles[0]) : '')
      if (candidateName) {
        const parsed = parseTorrentTitle(candidateName)
        if (parsed.cleanTitle && !isGenericMediaTitle(parsed.cleanTitle)) {
          torrent._myCinemaTitle = parsed.cleanTitle
        }
      }
    }

    broadcastProgress(torrentId, torrent, torrent.paused ? 'paused' : 'downloading')
  })

  // Periodic progress updates (every 1s)
  const progressInterval = setInterval(() => {
    if (torrent.destroyed) {
      clearTorrentProgressInterval(torrentId)
      return
    }
    broadcastProgress(torrentId, torrent, torrent.paused ? 'paused' : 'downloading')
  }, 1000)
  torrentProgressIntervals.set(torrentId, progressInterval)

  torrent.on('done', () => {
    pausedTorrentIds.delete(torrentId)
    clearTorrentProgressInterval(torrentId)
    const dlFolder = torrent.path || downloadPath || getDownloadPath()
    const diskInfo = inspectDownloadPathArchiveState([dlFolder], isVideoFilePath)
    torrent._myCinemaHasPlayableVideo = diskInfo.hasPlayableVideo
    torrent._myCinemaArchiveType = diskInfo.hasPlayableVideo
      ? null
      : (diskInfo.archiveType ?? torrent._myCinemaArchiveType ?? detectArchiveType(torrent.name) ?? null)

    if (isGenericMediaTitle(torrent._myCinemaTitle)) {
      const candidateName = diskInfo.archiveFileName || torrent.name || ''
      if (candidateName) {
        const parsed = parseTorrentTitle(candidateName)
        if (parsed.cleanTitle && !isGenericMediaTitle(parsed.cleanTitle)) {
          torrent._myCinemaTitle = parsed.cleanTitle
        }
      }
    }

    broadcastProgress(torrentId, torrent, 'done')
    console.log(`[Torrent] Download complete: ${torrent._myCinemaTitle || title}`)
    // A slot just freed up — start the next queued download.
    void pumpDownloadQueue()
    schedulePostDownloadPowerActionCheck()

    const shouldAutoExtract = Boolean(torrent._myCinemaArchiveType && !diskInfo.hasPlayableVideo)
    if (!shouldAutoExtract) {
      // Scan download destination to ingest media into library immediately
      void scanFolder(dlFolder).catch(err => {
        console.error('[Torrent] Post-download library scan error:', err)
      })
    }
    // Remember the disk layout so an in-flight video stream can keep reading
    // after the torrent instance is destroyed below.
    if (torrent.path) {
      completedTorrentStreams.set(torrentId, {
        folder: torrent.path,
        files: (torrent.files || []).map((f: any) => f.path || f.name || '')
      })
    }
    if (shouldAutoExtract) {
      // Release file handles promptly so post-extraction cleanup can unlink the archive cleanly
      markTorrentInactive(torrentId)
      if (!torrent.destroyed) {
        try { torrent.destroy() } catch {}
      }
      void extractDownloadArchiveById(torrentId, 'auto')
    } else {
      setTimeout(() => {
        markTorrentInactive(torrentId)
        if (!torrent.destroyed) {
          try { torrent.destroy() } catch (e) {
            console.warn('[Torrent] Destroy already in progress:', e)
          }
        }
      }, 5000)
    }
  })

  torrent.on('error', (err: Error) => {
    pausedTorrentIds.delete(torrentId)
    clearTorrentProgressInterval(torrentId)
    broadcastProgress(torrentId, torrent, 'error', err.message)
    console.error(`[Torrent] Error: ${err.message}`)
    if (!torrent.destroyed) {
      torrent.destroy()
    }
    markTorrentInactive(torrentId)
    void pumpDownloadQueue()
  })

  return torrent
}

const activeExtractionControllers = new Map<string, AbortController>()
const pendingExtractionIds = new Set<string>()
let extractionQueueChain: Promise<void> = Promise.resolve()

function getDownloadCandidatePaths(record: any, downloadRoot: string): string[] {
  const candidates: string[] = []
  if (record?.downloadPath) candidates.push(record.downloadPath)
  if (record?.name) {
    candidates.push(path.join(downloadRoot, record.name))
    if (record?.id) candidates.push(path.join(downloadRoot, record.id, record.name))
  }
  if (record?.id) candidates.push(path.join(downloadRoot, record.id))
  return candidates
}

function buildArchiveExtractionFolderName(record: any, archiveFileName?: string): string {
  const parsed = parseTorrentTitle(record?.name || archiveFileName || record?.title || '', record?.title)
  const baseTitle = (!isGenericMediaTitle(parsed.cleanTitle) ? parsed.cleanTitle : '') ||
    (!isGenericMediaTitle(record?.title) ? record.title : '') ||
    parsed.cleanTitle ||
    'Extracted Media'

  const seasonNum = record?.season ?? parsed.season
  const episodeNum = record?.episode ?? parsed.episode
  if (seasonNum != null && episodeNum != null) {
    return `${baseTitle} S${String(seasonNum).padStart(2, '0')}E${String(episodeNum).padStart(2, '0')}`
  }
  if (seasonNum != null) {
    return `${baseTitle} S${String(seasonNum).padStart(2, '0')}`
  }
  return baseTitle
}

function extractDownloadArchiveById(
  id: string,
  trigger: 'auto' | 'manual' = 'manual'
): Promise<{
  ok: boolean
  code?: string
  error?: string
  alreadyExtracted?: boolean
  finalPath?: string
  requiredBytes?: number
  freeBytes?: number
  shortfallBytes?: number
}> {
  if (activeExtractionControllers.has(id) || pendingExtractionIds.has(id)) {
    return Promise.resolve({ ok: true })
  }
  pendingExtractionIds.add(id)

  // Surface queued feedback immediately if another extraction is already running.
  if (activeExtractionControllers.size > 0) {
    const dbRow = db.getDownloads().find((d: any) => d.id === id)
    const live = downloadRecordsCache.get(id)
    const queuedRecord = live ? { ...(dbRow || {}), ...live } : dbRow
    if (queuedRecord) {
      const next = {
        ...queuedRecord,
        status: 'extracting',
        progress: 0,
        downloadSpeed: 'Queued for extraction...',
        timeRemaining: 'Waiting in extraction queue',
        extractPhase: 'checking',
        errorMessage: null,
      }
      downloadRecordsCache.set(id, next)
      broadcastToWindows('torrent-progress', next)
    }
  }

  const run = async () => {
    const controller = new AbortController()
    activeExtractionControllers.set(id, controller)
    pendingExtractionIds.delete(id)

    try {
      const dbRow = db.getDownloads().find((d: any) => d.id === id)
      const live = downloadRecordsCache.get(id)
      const record = live ? { ...(dbRow || {}), ...live } : dbRow
      if (!record) {
        return { ok: false, code: 'not_found', error: 'Download record not found.' }
      }

      // Release any lingering WebTorrent instance holding file handles to the archive
      const torrent = activeTorrents.get(id)
      if (torrent) {
        clearTorrentProgressInterval(id)
        await destroyTorrentForDelete(torrent)
        activeTorrents.delete(id)
      }

      const downloadRoot = getDownloadPath()
      const candidates = getDownloadCandidatePaths(record, downloadRoot)
      const diskInfo = inspectDownloadPathArchiveState(candidates, isVideoFilePath)

      if (diskInfo.hasPlayableVideo) {
        const finalized = {
          ...record,
          status: 'done',
          progress: 100,
          downloadSpeed: '0 B/s',
          timeRemaining: '—',
          archiveType: null,
          clearArchiveType: true,
          hasPlayableVideo: true,
          extractionState: null,
          errorMessage: null
        }
        downloadRecordsCache.set(id, finalized)
        try { db.updateDownload(finalized) } catch {}
        broadcastToWindows('torrent-progress', finalized)
        return { ok: true, alreadyExtracted: true, finalPath: record.downloadPath }
      }

      if (!diskInfo.archiveFilePath) {
        return { ok: false, code: 'not_found', error: 'Archive file was not found on disk.' }
      }

      const detectedFormat = diskInfo.archiveType || record.archiveType || detectArchiveType(diskInfo.archiveFilePath) || 'zip'
      const torrentWrapperDir = path.join(downloadRoot, id)
      const archiveParent = path.dirname(diskInfo.archiveFilePath)
      const wrapperFolderToCleanIfEmpty =
        path.resolve(archiveParent).toLowerCase() === path.resolve(torrentWrapperDir).toLowerCase()
          ? torrentWrapperDir
          : null

      const emitExtractState = (patch: Record<string, any>, persist = false) => {
        const current = downloadRecordsCache.get(id) || record
        const next = { ...current, ...patch }
        downloadRecordsCache.set(id, next)
        if (persist) {
          try { db.updateDownload(next) } catch {}
        }
        broadcastToWindows('torrent-progress', next)
      }

      emitExtractState({
        status: 'extracting',
        progress: 0,
        downloadSpeed: 'Checking space...',
        timeRemaining: '',
        extractPhase: 'checking',
        extractionState: null,
        errorMessage: null,
        extractionRequiredBytes: undefined,
        extractionFreeBytes: undefined,
        extractionShortfallBytes: undefined,
        archiveType: detectedFormat,
        hasPlayableVideo: false
      }, true)

      const result = await extractDownloadArchive({
        archivePath: diskInfo.archiveFilePath,
        destinationRoot: downloadRoot,
        desiredFolderName: buildArchiveExtractionFolderName(record, diskInfo.archiveFileName),
        downloadId: id,
        isVideoFile: isVideoFilePath,
        signal: controller.signal,
        wrapperFolderToCleanIfEmpty,
        onProgress: (upd) => {
          if (controller.signal.aborted) return
          emitExtractState({
            status: 'extracting',
            progress: Math.max(0, Math.min(99.5, upd.percent)),
            downloadSpeed: upd.phase === 'verifying' ? 'Verifying video files...' : (upd.phase === 'checking' ? 'Checking space...' : `${formatBytes(upd.extractedBytes)} / ${formatBytes(upd.totalBytes)}`),
            timeRemaining: upd.currentFile || '',
            extractPhase: upd.phase,
            archiveType: detectedFormat,
            hasPlayableVideo: false
          }, false)
        }
      })

      if (!result.ok) {
        if (result.code === 'aborted' || controller.signal.aborted) {
          return { ok: false, code: 'aborted', error: result.error }
        }
        const extractionState = result.code === 'insufficient_space' ? 'insufficient_space' : 'failed'
        emitExtractState({
          status: 'done',
          progress: 100,
          downloadSpeed: '0 B/s',
          timeRemaining: '—',
          extractPhase: undefined,
          archiveType: detectedFormat,
          hasPlayableVideo: false,
          extractionState,
          errorMessage: result.error || 'Archive extraction failed.',
          extractionRequiredBytes: result.storage?.requiredFreeBytes,
          extractionFreeBytes: result.storage?.freeBytes,
          extractionShortfallBytes: result.storage?.shortfallBytes
        }, true)
        broadcastToWindows('downloads-changed')
        console.warn(`[Archive] ${trigger} extraction did not complete for "${record.title}": ${result.error}`)
        return {
          ok: false,
          code: result.code,
          error: result.error,
          requiredBytes: result.storage?.requiredFreeBytes,
          freeBytes: result.storage?.freeBytes,
          shortfallBytes: result.storage?.shortfallBytes
        }
      }

      const finalPath = result.finalPath || downloadRoot
      const updatedSize = result.extractedBytes && result.extractedBytes > 0
        ? formatBytes(result.extractedBytes)
        : record.size

      emitExtractState({
        status: 'done',
        progress: 100,
        downloadSpeed: '0 B/s',
        timeRemaining: '—',
        size: updatedSize,
        downloaded: updatedSize,
        downloadPath: finalPath,
        extractPhase: undefined,
        extractionState: null,
        errorMessage: null,
        extractionRequiredBytes: undefined,
        extractionFreeBytes: undefined,
        extractionShortfallBytes: undefined,
        archiveType: null,
        clearArchiveType: true,
        hasPlayableVideo: true
      }, true)

      try {
        await scanFolder(finalPath)
      } catch (scanErr) {
        console.error('[Archive] Post-extraction library scan error:', scanErr)
      }
      broadcastToWindows('downloads-changed')
      broadcastLibraryUpdated()
      console.log(`[Archive] Extracted "${record.title}" -> "${finalPath}" (archiveDeleted=${Boolean(result.archiveDeleted)})`)
      return { ok: true, finalPath }
    } finally {
      activeExtractionControllers.delete(id)
    }
  }

  const chained = extractionQueueChain.then(run, run)
  extractionQueueChain = chained.then(() => undefined, () => undefined)
  return chained
}

ipcMain.handle('extract-download-archive', async (_, id: string) => {
  return await extractDownloadArchiveById(id, 'manual')
})

async function autoResumeDownloads() {
  cleanupStaleExtractionStagingDirs(getDownloadPath())
  const downloads = [...db.getDownloads()].sort(compareDownloadQueueOrder)
  // Stale 'downloading' rows from the last session aren't actually running —
  // if left as-is they'd occupy phantom slots and deadlock the queue.
  // Stale 'extracting' rows are restored to 'done' so the user can trigger Extract cleanly.
  // Requeue everything, then fill slots oldest-first.
  let requeued = false
  for (const dl of downloads) {
    if (dl.status === 'extracting') {
      try {
        db.updateDownload({
          ...dl,
          status: 'done',
          progress: 100,
          downloadSpeed: '0 B/s',
          timeRemaining: '—',
          errorMessage: null
        })
      } catch (e: any) {
        console.error(`[AutoResume] Failed to recover extracting row ${dl.id}:`, e.message)
      }
    } else if (dl.status === 'downloading' || dl.status === 'connecting') {
      console.log(`[AutoResume] Requeueing incomplete download: ${dl.title}`)
      try {
        db.updateDownload({ ...dl, status: 'queued', downloadSpeed: '0 B/s', timeRemaining: '—' })
        requeued = true
      } catch (e: any) {
        console.error(`[AutoResume] Failed to requeue ${dl.id}:`, e.message)
      }
    }
  }
  if (requeued || getQueuedDownloads().length > 0) {
    await pumpDownloadQueue()
  }
  // Show the effective budget + outcome so the queue state is verifiable in
  // the console (mirrored from the renderer terminal).
  console.log(`[TorrentQueue] Limit: ${getMaxConcurrentDownloads() || 'Unlimited'} · running: ${countRunningDownloads()} · queued: ${getQueuedDownloads().length}`)
}

async function handleStartTorrentDownload(
  magnetUrl: string,
  title?: string,
  tmdbId?: number,
  name?: string,
  media?: {
    mediaType?: 'movie' | 'series'
    season?: number
    episode?: number
  }
): Promise<string | false> {
  try {
    const enrichedMagnetUrl = enrichMagnetWithTrackers(magnetUrl)
    const existingDownload = db.getDownloads().find((download: any) => (
      download.magnet === enrichedMagnetUrl && download.status !== 'error'
    ))
    if (existingDownload) {
      if (existingDownload.status === 'paused') {
        pausedTorrentIds.delete(existingDownload.id)
        await startDownloadRespectingQueue(existingDownload.id, enrichedMagnetUrl, existingDownload.title || title || 'Torrent Download', existingDownload.progress || 0)
        BrowserWindow.getAllWindows().forEach(w => {
          if (!w.isDestroyed()) w.webContents.send('downloads-changed')
        })
      }
      notifyDownloadAdded(existingDownload.name || existingDownload.title || 'Torrent Download')
      return existingDownload.id
    }

    const torrentId = crypto.randomUUID()
    const magnetDisplayName = getMagnetDisplayName(enrichedMagnetUrl)
    const displayName = name || magnetDisplayName || title || 'Torrent Download'
    const parsedMeta = parseTorrentTitle(displayName, title)
    const finalTitle =
      (title && !isGenericMediaTitle(title) ? title : undefined) ||
      (!isGenericMediaTitle(parsedMeta.cleanTitle) ? parsedMeta.cleanTitle : undefined) ||
      magnetDisplayName ||
      title ||
      'Torrent Download'
    const archiveType = detectArchiveType(displayName) || detectArchiveType(enrichedMagnetUrl) || null
    const downloadPath = path.join(getDownloadPath(), torrentId)
    
    // Broadcast notification to all active windows
    notifyDownloadAdded(displayName)

    db.addDownload({
      id: torrentId,
      title: finalTitle,
      name: displayName,
      magnet: enrichedMagnetUrl,
      // Park as queued FIRST — the gate starts it if a slot is free. Writing
      // 'downloading' here would make the row count itself as running and
      // deadlock the queue (everything queues, nothing starts).
      status: 'queued',
      tmdbId,
      mediaType: media?.mediaType || (parsedMeta.season != null || parsedMeta.episode != null ? 'series' : undefined),
      season: media?.season ?? parsedMeta.season,
      episode: media?.episode ?? parsedMeta.episode,
      downloadPath,
      archiveType
    })

    await startDownloadRespectingQueue(torrentId, enrichedMagnetUrl, finalTitle, 0)
    BrowserWindow.getAllWindows().forEach(w => {
      if (!w.isDestroyed()) {
        w.webContents.send('downloads-changed')
      }
    })
    return torrentId
  } catch (err) {
    console.error('[Torrent] Start download error:', err)
    return false
  }
}

async function handleStartHttpDownload(params: {
  url: string
  urlChain?: string[]
  fileName: string
  mimeType?: string
  totalBytes?: number
  triggeringWc?: Electron.WebContents | null
  pageTitle?: string
  referrer?: string
  popupContext?: PopupMediaContext
}): Promise<string | false> {
  try {
    const targetSession = (params.triggeringWc && !params.triggeringWc.isDestroyed())
      ? params.triggeringWc.session
      : getPopupSession()
    const buildCookieResolver = () => async (targetUrl: string): Promise<string | undefined> => {
      try {
        const cookies = await targetSession.cookies.get({ url: targetUrl })
        if (!cookies.length) return undefined
        return cookies.map(c => `${c.name}=${c.value}`).join('; ')
      } catch {
        return undefined
      }
    }

    const existingDownload = db.getDownloads().find((download: any) => (
      download.magnet === params.url && download.status !== 'error'
    ))
    if (existingDownload) {
      httpDownloadSessionContextMap.set(existingDownload.id, {
        referrer: params.referrer,
        resolveCookies: buildCookieResolver(),
      })
      if (existingDownload.status === 'paused') {
        await startDownloadRespectingQueue(existingDownload.id, params.url, existingDownload.title || params.fileName, existingDownload.progress || 0)
        BrowserWindow.getAllWindows().forEach(w => {
          if (!w.isDestroyed()) w.webContents.send('downloads-changed')
        })
      }
      notifyDownloadAdded(existingDownload.name || existingDownload.title || params.fileName, params.triggeringWc)
      return existingDownload.id
    }

    const id = crypto.randomUUID()
    httpDownloadSessionContextMap.set(id, {
      referrer: params.referrer,
      resolveCookies: buildCookieResolver(),
    })
    const resolved = resolveHttpDownloadInfo({
      url: params.url,
      urlChain: params.urlChain,
      fileName: params.fileName,
      mimeType: params.mimeType,
      pageTitle: params.pageTitle,
      referrer: params.referrer,
      popupContext: params.popupContext
    })

    const downloadRoot = getDownloadPath()
    const uniqueFileName = ensureUniqueHttpFileName(downloadRoot, resolved.fileName, resolved.wasGenericFileName)
    const { savePath, partPath } = httpDownloader.getDownloadDestination(uniqueFileName, downloadRoot)
    const title = resolved.title

    let existingBytes = 0
    if (fs.existsSync(partPath)) {
      try {
        existingBytes = fs.statSync(partPath).size
      } catch {
        existingBytes = 0
      }
    }

    notifyDownloadAdded(uniqueFileName || title, params.triggeringWc)

    db.addDownload({
      id,
      title,
      name: uniqueFileName,
      magnet: params.url,
      progress: params.totalBytes && params.totalBytes > 0 ? (existingBytes / params.totalBytes) * 100 : 0,
      downloadSpeed: '0 B/s',
      timeRemaining: '—',
      status: 'queued',
      size: params.totalBytes ? formatBytes(params.totalBytes) : '—',
      downloaded: formatBytes(existingBytes),
      tmdbId: resolved.tmdbId,
      mediaType: resolved.mediaType,
      season: resolved.season,
      episode: resolved.episode,
      downloadPath: savePath,
      archiveType: resolved.archiveType || null
    })

    await startDownloadRespectingQueue(id, params.url, title, 0)

    BrowserWindow.getAllWindows().forEach(w => {
      if (!w.isDestroyed()) {
        w.webContents.send('downloads-changed')
      }
    })

    return id
  } catch (err) {
    console.error('[HttpDownloader] Start download error:', err)
    return false
  }
}

ipcMain.handle('start-torrent-download', async (_, magnetUrl: string, title?: string, tmdbId?: number, name?: string, media?: {
  mediaType?: 'movie' | 'series'
  season?: number
  episode?: number
}) => {
  return handleStartTorrentDownload(magnetUrl, title, tmdbId, name, media)
})

// ─── IPC: Cancel Torrent ─────────────────────────────────────────────────────
ipcMain.handle('cancel-torrent-download', async (_, id: string) => {
  try {
    if (httpDownloader.isHttpDownload(id)) {
      const res = httpDownloader.pauseHttpDownload(id, 'paused')
      void pumpDownloadQueue()
      return res
    }

    const torrent = activeTorrents.get(id)
    pausedTorrentIds.add(id)
    clearTorrentProgressInterval(id)
    
    // Capture state before destroying
    const finalProgress = torrent ? torrent.progress : null
    const finalLength = torrent ? torrent.length : null
    const finalDownloaded = torrent ? torrent.downloaded : null

    if (torrent && !torrent.destroyed) {
      torrent.destroy()
    }
    activeTorrents.delete(id)
    
    const dlDbData = db.getDownloads().find((d: any) => d.id === id)
    if (dlDbData) {
      dlDbData.status = 'paused'
      db.updateDownload(dlDbData)
      downloadRecordsCache.set(id, dlDbData)
      // Broadcast it so UI updates immediately
      broadcastProgress(id, { 
        downloadSpeed: 0, 
        timeRemaining: 0, 
        length: finalLength || 0, 
        downloaded: finalDownloaded || 0, 
        progress: finalProgress !== null ? finalProgress : (dlDbData.progress / 100), 
        name: dlDbData.name || getMagnetDisplayName(dlDbData.magnet) || dlDbData.title
      } as any, 'paused')
    }
    // Cancelling freed a slot — start the next queued download.
    void pumpDownloadQueue()
    return true
  } catch (err) {
    console.error('[Torrent] Cancel error:', err)
    return false
  }
})

// ─── IPC: Pause / Resume Torrent ─────────────────────────────────────────────
ipcMain.handle('pause-resume-torrent', async (_, id: string) => {
  try {
    const existing = db.getDownloads().find((d: any) => d.id === id)
    if (!existing) return false

    // Dequeue: a queued item goes back to paused (it was waiting in line).
    if (existing.status === 'queued') {
      if (httpDownloader.isHttpDownload(id)) {
        httpDownloader.pauseHttpDownload(id, 'paused')
      }
      const updated = { ...existing, status: 'paused', downloadSpeed: '0 B/s', timeRemaining: '—' }
      db.updateDownload(updated)
      downloadRecordsCache.set(id, updated)
      broadcastToWindows('torrent-progress', updated)
      return true
    }

    if (httpDownloader.isHttpDownload(id)) {
      if (existing.status === 'paused' || existing.status === 'error') {
        const res = await startDownloadRespectingQueue(id, existing.magnet, existing.title, existing.progress || 0)
        void pumpDownloadQueue()
        return res === 'started' || res === 'queued'
      } else {
        const res = httpDownloader.pauseHttpDownload(id, 'paused')
        void pumpDownloadQueue()
        return res
      }
    }

    const torrent = activeTorrents.get(id)
    
    // Resume Logic
    if (!torrent || torrent.destroyed) {
      pausedTorrentIds.delete(id)
      console.log(`[Torrent] Resuming "${existing.title}" from ${existing.progress}%`)
      // Queues when slots are full instead of forcing an extra download.
      await startDownloadRespectingQueue(id, existing.magnet, existing.title, existing.progress || 0)
      return true
    }
    
    // Pause Logic (Stop & Destroy pattern for reliability)
    console.log(`[Torrent] Pausing download: ${id}`)
    pausedTorrentIds.add(id)
    clearTorrentProgressInterval(id)
    
    // Capture state before destroying
    const finalProgress = torrent.progress
    const finalLength = torrent.length
    const finalDownloaded = torrent.downloaded
    
    torrent.destroy()
    activeTorrents.delete(id)
    
    existing.status = 'paused'
    db.updateDownload(existing)
    downloadRecordsCache.set(id, existing)
    broadcastProgress(id, { 
      downloadSpeed: 0, 
      timeRemaining: 0, 
      length: finalLength || 0, 
      downloaded: finalDownloaded || 0, 
      progress: finalProgress, 
      name: existing.name || getMagnetDisplayName(existing.magnet) || existing.title
    } as any, 'paused')

    // Pausing freed a slot — start the next queued download.
    void pumpDownloadQueue()
    
    return true
  } catch (err) {
    console.error('[Torrent] Pause/Resume error:', err)
    return false
  }
})

// ─── IPC: Retry Failed Torrent ────────────────────────────────────────────────
ipcMain.handle('retry-torrent-download', async (_, id: string) => {
  try {
    const dbDl = db.getDownloads().find((d: any) => d.id === id)
    if (!dbDl) return false

    if (httpDownloader.isHttpDownload(id)) {
      downloadRecordsCache.delete(id)
      const resetDl = {
        ...dbDl,
        progress: 0,
        downloaded: '0 B',
        downloadSpeed: '0 B/s',
        timeRemaining: '—',
        status: 'queued',
        errorMessage: null
      }
      db.updateDownload(resetDl)
      downloadRecordsCache.set(id, resetDl)

      broadcastProgress(id, {
        downloadSpeed: 0,
        timeRemaining: 0,
        length: 0,
        downloaded: 0,
        progress: 0,
        name: dbDl.name || dbDl.title
      } as any, 'queued')

      await startDownloadRespectingQueue(id, dbDl.magnet, dbDl.title, 0)
      return true
    }

    pausedTorrentIds.delete(id)
    const existingTorrent = activeTorrents.get(id)
    if (existingTorrent && !existingTorrent.destroyed) {
      clearTorrentProgressInterval(id)
      existingTorrent.destroy()
      activeTorrents.delete(id)
    }

    try {
      const client = await getWebTorrentClient()
      const duplicateTorrent = typeof client.get === 'function' ? client.get(dbDl.magnet) : null
      if (duplicateTorrent && !duplicateTorrent.destroyed) {
        await destroyTorrentForDelete(duplicateTorrent)
      }
    } catch (err: any) {
      console.warn('[Torrent] Could not clear previous failed torrent before retry:', err.message)
    }

    downloadRecordsCache.delete(id)
    const resetDl = {
      ...dbDl,
      progress: 0,
      downloaded: '0 B',
      downloadSpeed: '0 B/s',
      timeRemaining: '—',
      status: 'queued',
      errorMessage: null
    }
    db.updateDownload(resetDl)
    downloadRecordsCache.set(id, resetDl)

    broadcastProgress(id, {
      downloadSpeed: 0,
      timeRemaining: 0,
      length: 0,
      downloaded: 0,
      progress: 0,
      name: dbDl.name || getMagnetDisplayName(dbDl.magnet) || dbDl.title
    } as any, 'queued')

    await startDownloadRespectingQueue(id, dbDl.magnet, dbDl.title, 0)
    return true
  } catch (err) {
    console.error('[Torrent] Retry error:', err)
    return false
  }
})

// ─── IPC: Get Active Downloads ───────────────────────────────────────────────
ipcMain.handle('get-active-downloads', async () => {
  const downloads = db.getDownloads()
  const downloadRoot = getDownloadPath()
  return downloads.map((dl: any) => {
    // Merge live in-memory progress cache so renderer never gets stale 5-second-old progress from DB
    const live = downloadRecordsCache.get(dl.id)
    const record = live ? { ...dl, ...live } : dl

    let fileExists = true
    let archiveType = record.archiveType || detectArchiveType(record.name || record.downloadPath || record.magnet) || null
    let hasPlayableVideo: boolean | undefined = typeof record.hasPlayableVideo === 'boolean' ? record.hasPlayableVideo : undefined
    let resolvedTitle = record.title

    if (record.status === 'extracting' && !activeExtractionControllers.has(record.id) && !pendingExtractionIds.has(record.id)) {
      record.status = 'done'
      record.progress = 100
      record.downloadSpeed = '0 B/s'
      record.timeRemaining = '—'
      try { db.updateDownload(record) } catch {}
    }

    if (record.status === 'done') {
      const candidates: string[] = []
      if (record.downloadPath) {
        candidates.push(record.downloadPath)
      }
      if (record.name) {
        candidates.push(path.join(downloadRoot, record.name))
        candidates.push(path.join(downloadRoot, record.id, record.name))
      }
      if (record.id) {
        candidates.push(path.join(downloadRoot, record.id))
      }

      const diskInfo = inspectDownloadPathArchiveState(candidates, isVideoFilePath)
      fileExists = diskInfo.exists
      if (!fileExists) {
        // Auto-remove deleted download so downloads list stays 100% clean
        try {
          db.removeDownloadRow(record.id)
          downloadRecordsCache.delete(record.id)
        } catch {}
        return null
      }

      hasPlayableVideo = diskInfo.hasPlayableVideo
      archiveType = diskInfo.hasPlayableVideo
        ? null
        : (diskInfo.archiveType || archiveType || null)

      if (isGenericMediaTitle(resolvedTitle)) {
        const diskParsed = diskInfo.archiveFileName ? parseTorrentTitle(diskInfo.archiveFileName) : null
        const nameParsed = record.name ? parseTorrentTitle(record.name) : null
        if (diskParsed && !isGenericMediaTitle(diskParsed.cleanTitle)) {
          resolvedTitle = diskParsed.cleanTitle
        } else if (nameParsed && !isGenericMediaTitle(nameParsed.cleanTitle)) {
          resolvedTitle = nameParsed.cleanTitle
        } else if (record.tmdbId) {
          try {
            const linkedVideo = db.findVideoByTmdbId(Number(record.tmdbId)) as any
            const localTitle = linkedVideo?.series_name || linkedVideo?.title
            if (localTitle && !isGenericMediaTitle(localTitle)) {
              resolvedTitle = localTitle
            }
          } catch {}
        }
      }
    } else if (isGenericMediaTitle(resolvedTitle) && record.name) {
      const nameParsed = parseTorrentTitle(record.name)
      if (nameParsed && !isGenericMediaTitle(nameParsed.cleanTitle)) {
        resolvedTitle = nameParsed.cleanTitle
      }
    }

    return {
      ...record,
      title: resolvedTitle,
      archiveType,
      ...(hasPlayableVideo ? { errorMessage: null, extractionState: null } : {}),
      ...(hasPlayableVideo !== undefined ? { hasPlayableVideo } : {}),
      fileExists
    }
  }).filter(Boolean)
})

// ─── IPC: Get Playable Video for Completed Download ───────────────────────────
ipcMain.handle('get-playable-video-for-download', async (_, downloadId: string) => {
  try {
    const downloads = db.getDownloads() as any[]
    const dl = downloads.find((d: any) => d.id === downloadId)
    if (!dl) return null

    const downloadRoot = getDownloadPath()
    const allVideos = (db.getVideos() as any[]) || []

    // 1. Check if video already exists in SQLite library:
    if (dl.tmdbId) {
      const byTmdb = allVideos.find(v => Number(v.tmdb_id) === Number(dl.tmdbId))
      if (byTmdb && byTmdb.file_path && fs.existsSync(byTmdb.file_path) && !fs.statSync(byTmdb.file_path).isDirectory()) {
        return byTmdb
      }
    }

    if (dl.downloadPath) {
      const byPath = allVideos.find(v => 
        (v.file_path === dl.downloadPath || isPathInsideRoot(v.file_path, dl.downloadPath)) &&
        fs.existsSync(v.file_path) &&
        !fs.statSync(v.file_path).isDirectory()
      )
      if (byPath) {
        return byPath
      }
    }

    // 2. Search on disk for playable video file
    const candidatePaths: string[] = []
    if (dl.downloadPath) candidatePaths.push(dl.downloadPath)
    if (dl.name) {
      candidatePaths.push(path.join(downloadRoot, dl.name))
      candidatePaths.push(path.join(downloadRoot, dl.id, dl.name))
    }
    if (dl.id) {
      candidatePaths.push(path.join(downloadRoot, dl.id))
    }

    let foundVideoFile: string | null = null
    for (const cand of candidatePaths) {
      foundVideoFile = findLargestVideoInDir(cand)
      if (foundVideoFile) break
    }

    if (!foundVideoFile) return null

    // 3. If foundVideoFile matches any existing row in allVideos, return that library video!
    const normFound = path.resolve(foundVideoFile).toLowerCase()
    const byExactPath = allVideos.find(v => path.resolve(v.file_path).toLowerCase() === normFound)
    if (byExactPath) {
      return byExactPath
    }

    const foundBase = path.basename(foundVideoFile).toLowerCase()
    const byBaseName = allVideos.find(v => path.basename(v.file_path).toLowerCase() === foundBase)
    if (byBaseName) {
      return byBaseName
    }

    // 4. Probe duration using ffprobe so the video player has the real duration
    const probedDuration = await probeVideoDuration(foundVideoFile)

    // Check if TMDB metadata is available:
    let tmdbMeta: any = null
    if (dl.tmdbId) {
      tmdbMeta = await fetchSharedMediaByTmdbId(dl.mediaType === 'series' ? 'series' : 'movie', dl.tmdbId)
    }

    const cleanTitle = parseTorrentTitle(dl.name || dl.title || '', dl.title).cleanTitle

    return {
      id: Math.abs(Date.now()),
      title: tmdbMeta?.title || cleanTitle || 'Downloaded Video',
      file_path: foundVideoFile,
      type: dl.mediaType || tmdbMeta?.type || 'movie',
      category: dl.mediaType === 'series' ? 'Series' : 'Movies',
      tmdb_id: dl.tmdbId || tmdbMeta?.tmdb_id,
      poster_path: tmdbMeta?.poster_path,
      backdrop_path: tmdbMeta?.backdrop_path,
      overview: tmdbMeta?.overview,
      genres: tmdbMeta?.genres,
      vote_average: tmdbMeta?.vote_average,
      release_year: tmdbMeta?.release_year,
      duration: probedDuration,
      is_favorite: false,
      is_watchlist: false,
      isExternal: true,
      updated_at: new Date().toISOString()
    }
  } catch (err) {
    console.error('[get-playable-video-for-download] Error:', err)
    return null
  }
})

// ─── IPC: Get Detail Media for Download (with TMDB enrichment) ────────────────
ipcMain.handle('get-detail-media-for-download', async (_, downloadId: string) => {
  try {
    const downloads = db.getDownloads() as any[]
    const dl = downloads.find((d: any) => d.id === downloadId)
    if (!dl) return null

    const allVideos = (db.getVideos() as any[]) || []

    // 1. If library has full video with poster/overview:
    if (dl.tmdbId) {
      const match = allVideos.find(v => Number(v.tmdb_id) === Number(dl.tmdbId))
      if (match && (match.overview || match.poster_path)) {
        return match
      }
    }

    // 2. If download has tmdbId, fetch shared media:
    if (dl.tmdbId) {
      const shared = await fetchSharedMediaByTmdbId(dl.mediaType === 'series' ? 'series' : 'movie', dl.tmdbId)
      if (shared) {
        if (dl.downloadPath) {
          let resolved = dl.downloadPath
          if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
            resolved = findLargestVideoInDir(resolved) || resolved
          }
          shared.file_path = resolved
        }
        return shared
      }
    }

    // 3. Search TMDB by clean title
    const parsedForTmdb = parseTorrentTitle(dl.name || dl.title || '', dl.title)
    const cleanTitle = !isGenericMediaTitle(parsedForTmdb.cleanTitle) ? parsedForTmdb.cleanTitle : ''
    const year = parsedForTmdb.year
    const isTv = Boolean(parsedForTmdb.season != null || parsedForTmdb.episode != null || dl.mediaType === 'series')

    if (cleanTitle) {
      const results = await tmdb.searchTMDB(cleanTitle)
      if (results.length > 0) {
        let best = results.find((r: any) => {
          if (year) {
            const rel = r.release_date || r.first_air_date || ''
            if (rel.startsWith(year)) return true
          }
          return false
        })
        if (!best) {
          best = results.find((r: any) => isTv ? r.media_type === 'tv' : r.media_type === 'movie') || results[0]
        }

        const resolvedType = best.media_type === 'tv' ? 'series' : 'movie'
        const shared = await fetchSharedMediaByTmdbId(resolvedType, best.id)
        if (shared) {
          if (dl.downloadPath) {
            let resolved = dl.downloadPath
            if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
              resolved = findLargestVideoInDir(resolved) || resolved
            }
            shared.file_path = resolved
          }
          try {
            db.updateDownload({ ...dl, tmdbId: best.id, mediaType: resolvedType })
            downloadRecordsCache.set(dl.id, { ...dl, tmdbId: best.id, mediaType: resolvedType })
          } catch {}
          return shared
        }
      }
    }

    return null
  } catch (err) {
    console.error('[get-detail-media-for-download] Error:', err)
    return null
  }
})

ipcMain.handle('prepare-torrent-stream', async (_, id: string) => {
  try {
    const file = await getPreparedTorrentFile(id)
    return {
      url: `torrent://stream/${encodeURIComponent(id)}`,
      fileName: file.name || file.path || 'Torrent video',
      size: file.length || 0
    }
  } catch (err: any) {
    console.error('[TorrentStream] Prepare failed:', err)
    return { error: err?.message || 'Torrent stream unavailable' }
  }
})

function getMagnetInfoHash(magnetUrl?: string | null): string | null {
  if (!magnetUrl) return null
  const match = magnetUrl.match(/urn:btih:([a-zA-Z0-9]+)/i)
  return match ? match[1].toLowerCase() : null
}

// ─── IPC: Temp Stream (watch & forget) ───────────────────────────────────────
function getTorrentFileTvMeta(file: any): { parsedSeason: number | null; parsedEpisode: number | null } {
  const meta = parseTvTorrentMetadata(file?.path || file?.name || '')
  return {
    parsedSeason: meta.parsedSeason ?? null,
    parsedEpisode: meta.parsedEpisode ?? null
  }
}

// Pick which video file a temp stream should play.
// - fileIndex: exact file
// - season/episode: closest episode match (exact, then first of the season)
// - otherwise: first episode of the pack (or largest file for movies/singles)
function selectTorrentVideoFile(
  torrent: any,
  opts: { fileIndex?: number; season?: number; episode?: number } = {}
): { file: any; index: number } | null {
  if (!torrent || !Array.isArray(torrent.files)) return null
  const allVideoFiles = (torrent.files as any[])
    .map((f: any, i: number) => ({ f, i }))
    .filter(({ f }) => isVideoFilePath(f?.path || f?.name))
  if (allVideoFiles.length === 0) return null
  // Prefer real episodes over sample/proof stubs (which often spoof S/E tags).
  const nonSample = allVideoFiles.filter(({ f }) => !isSampleVideoFile(f?.path || f?.name))
  const videoFiles = nonSample.length > 0 ? nonSample : allVideoFiles

  if (typeof opts.fileIndex === 'number' && Number.isFinite(opts.fileIndex)) {
    const exactFile = videoFiles.find(v => v.i === opts.fileIndex)
    if (exactFile) return { file: exactFile.f, index: exactFile.i }
  }

  if (opts.episode != null || opts.season != null) {
    const parsed = videoFiles.map(({ f, i }) => ({ f, i, meta: parseTvTorrentMetadata(f?.path || f?.name || '') }))
    const targetSeason = opts.season ?? 1
    const exact = parsed.find(p => p.meta.parsedEpisode === opts.episode && (p.meta.parsedSeason ?? 1) === targetSeason)
    if (exact) return { file: exact.f, index: exact.i }
    const sameSeason = parsed
      .filter(p => (p.meta.parsedSeason ?? 1) === targetSeason && typeof p.meta.parsedEpisode === 'number')
      .sort((a, b) => (a.meta.parsedEpisode as number) - (b.meta.parsedEpisode as number))
    if (sameSeason.length > 0) return { file: sameSeason[0].f, index: sameSeason[0].i }
  }

  // Default: first episode (season packs play E01..E0N in one go)
  const withEpisodes = videoFiles
    .map(({ f, i }) => ({ f, i, meta: parseTvTorrentMetadata(f?.path || f?.name || '') }))
    .filter(p => typeof p.meta.parsedEpisode === 'number')
    .sort((a, b) =>
      (a.meta.parsedSeason ?? 1) - (b.meta.parsedSeason ?? 1) ||
      (a.meta.parsedEpisode as number) - (b.meta.parsedEpisode as number)
    )
  if (withEpisodes.length > 0) return { file: withEpisodes[0].f, index: withEpisodes[0].i }

  // Series with unparseable filenames: torrent order is near-always episode
  // order — start at the first file, not the largest (which may be any ep).
  if (opts.episode != null || opts.season != null) {
    const firstOrdered = [...videoFiles].sort((a, b) => a.i - b.i)[0]
    if (firstOrdered) return { file: firstOrdered.f, index: firstOrdered.i }
  }

  const bySize = videoFiles.sort((a, b) => (b.f.length || 0) - (a.f.length || 0))[0]
  return { file: bySize.f, index: bySize.i }
}

function buildTempStreamResult(
  torrentId: string,
  file: any,
  fileIndex: number,
  streamId?: string
): { url: string; fileName: string; size: number; streamId?: string; parsedSeason: number | null; parsedEpisode: number | null } {
  return {
    url: `torrent://stream/${encodeURIComponent(torrentId)}?file=${fileIndex}`,
    fileName: file.name || file.path || 'Torrent video',
    size: file.length || 0,
    streamId,
    ...getTorrentFileTvMeta(file)
  }
}

ipcMain.handle('start-temp-stream', async (_, magnetUrl: string, title?: string, options?: { fileIndex?: number; season?: number; episode?: number }) => {
  try {
    const enrichedMagnetUrl = enrichMagnetWithTrackers(magnetUrl)
    const infoHash = getMagnetInfoHash(enrichedMagnetUrl)

    // If this magnet is already an active persistent download, stream from it
    // instead of adding a second torrent (WebTorrent dedupes by infoHash anyway).
    for (const [id, torrent] of activeTorrents) {
      if (!torrent || torrent.destroyed) continue
      if (infoHash && torrent.infoHash?.toLowerCase() === infoHash) {
        await waitForTorrentReady(torrent)
        const selected = selectTorrentVideoFile(torrent, options)
        if (!selected) throw new Error('No playable video file found in this torrent')
        console.log(`[TempStream] Reusing ACTIVE download "${id}" (no temp entry created) for magnet ${infoHash}`)
        return buildTempStreamResult(id, selected.file, selected.index)
      }
    }

    // If a temp stream for this magnet is already running, reuse it
    for (const [sid, entry] of tempStreams) {
      if (!entry.torrent || entry.torrent.destroyed) continue
      if (infoHash && entry.torrent.infoHash?.toLowerCase() === infoHash) {
        await waitForTorrentReady(entry.torrent)
        const selected = selectTorrentVideoFile(entry.torrent, options)
        if (!selected) throw new Error('No playable video file found in this torrent')
        return buildTempStreamResult(sid, selected.file, selected.index, sid)
      }
    }

    const streamId = crypto.randomUUID()
    const folder = path.join(getTempStreamPath(), streamId)
    fs.mkdirSync(folder, { recursive: true })

    const client = await getWebTorrentClient()
    const torrent = client.add(enrichedMagnetUrl, {
      path: folder,
      announce: EXTRA_TRACKERS,
      maxConns: 55
    })
    tempStreams.set(streamId, { torrent, folder, magnetUrl: enrichedMagnetUrl })

    try {
      await waitForTorrentReady(torrent)
      const selected = selectTorrentVideoFile(torrent, options)
      if (!selected) throw new Error('No playable video file found in this torrent')
      prioritizeTorrentPlaybackFiles(torrent, selected.file)
      console.log(`[TempStream] Started stream "${streamId}" for ${title} -> ${selected.file.name || selected.file.path}`)
      return buildTempStreamResult(streamId, selected.file, selected.index, streamId)
    } catch (err: any) {
      cleanupTempStream(streamId)
      throw err
    }
  } catch (err: any) {
    console.error('[TempStream] Start failed:', err)
    return { error: err?.message || 'Temp stream unavailable' }
  }
})

ipcMain.handle('stop-temp-stream', async (_, id: string) => {
  cleanupTempStream(id)
  return true
})

ipcMain.handle('prioritize-temp-files', (_, streamId: string, fileIndexes: number[]) => {
  const entry = tempStreams.get(streamId)
  const torrent = entry?.torrent
  if (!torrent || torrent.destroyed) return false
  return prioritizeUpcomingPackFiles(torrent, fileIndexes)
})

ipcMain.handle('get-temp-stream-episodes', async (_, streamId: string) => {
  const entry = tempStreams.get(streamId)
  const torrent = entry?.torrent
  if (!torrent || torrent.destroyed) return { error: 'Stream is not active' }
  try {
    await waitForTorrentReady(torrent)
  } catch (err: any) {
    return { error: err?.message || 'Torrent metadata is not ready yet' }
  }
  // NOTE: `index` below must stay the ORIGINAL torrent file position — the
  // player switches files via `?file=<index>`.
  const allFiles = (torrent.files || []).map((f: any, index: number) => ({ f, index }))
  const videoFiles = allFiles.filter(({ f }: any) => isVideoFilePath(f?.path || f?.name || ''))
  const nonSample = videoFiles.filter(({ f }: any) => !isSampleVideoFile(f?.path || f?.name))
  const rosterFiles = nonSample.length > 0 ? nonSample : videoFiles
  const rosterSet = new Set(rosterFiles.map(({ index }: any) => index))
  const episodes: any[] = []
  ;(allFiles || []).forEach(({ f, index }: any) => {
    if (!rosterSet.has(index)) return
    const filePath = f?.path || f?.name || ''
    if (!isVideoFilePath(filePath)) return
    const meta = parseTvTorrentMetadata(filePath)
    episodes.push({
      index,
      fileName: f.name || f.path || '',
      size: f.length || 0,
      season: meta.parsedSeason ?? null,
      episode: meta.parsedEpisode ?? null,
      isSeasonPack: Boolean(meta.isSeasonPack)
    })
  })
  episodes.sort((a, b) => {
    const sa = a.season ?? 1
    const sb = b.season ?? 1
    if (sa !== sb) return sa - sb
    if (a.episode != null && b.episode != null && a.episode !== b.episode) {
      return a.episode - b.episode
    }
    if (a.episode != null && b.episode == null) return -1
    if (a.episode == null && b.episode != null) return 1
    const comp = (a.fileName || '').localeCompare(b.fileName || '', undefined, { numeric: true, sensitivity: 'base' })
    if (comp !== 0) return comp
    return a.index - b.index
  })
  return { episodes }
})

function normalizeTorrentRelativePath(relativePath: string): string {
  return path.normalize(relativePath).replace(/^(\.\.(\\|\/|$))+/, '')
}

function getTopLevelDownloadTarget(downloadRoot: string, relativePath: string): string | null {
  const normalized = normalizeTorrentRelativePath(relativePath)
  const firstSegment = normalized.split(/[\\/]/).filter(Boolean)[0]
  if (!firstSegment) return null
  return path.resolve(downloadRoot, firstSegment)
}

function getMagnetDisplayName(magnet?: string | null): string | null {
  if (!magnet) return null
  try {
    const params = new URLSearchParams(magnet.split('?')[1] || '')
    return params.get('dn')
  } catch {
    return null
  }
}

function normalizeSearchName(value?: string | null): string {
  return (value || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(480p|720p|1080p|2160p|4k|hdrip|webrip|web-dl|bluray|x264|x265|hevc|hindi|dual|audio)\b/gi, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function collectMatchingDownloadRootTargets(downloadRoot: string, download: any): string[] {
  const targets: string[] = []
  const searchNames = [
    normalizeSearchName(download?.title),
    normalizeSearchName(download?.name),
    normalizeSearchName(getMagnetDisplayName(download?.magnet))
  ].filter(name => name.length >= 3)

  if (searchNames.length === 0 || !fs.existsSync(downloadRoot)) return targets

  try {
    const entries = fs.readdirSync(downloadRoot, { withFileTypes: true })
    for (const entry of entries) {
      const entryName = normalizeSearchName(entry.name)
      if (!entryName) continue

      const isMatch = searchNames.some(searchName =>
        entryName.includes(searchName) || searchName.includes(entryName)
      )
      if (isMatch) {
        targets.push(path.resolve(downloadRoot, entry.name))
      }
    }
  } catch (err: any) {
    console.warn('[Torrent] Could not scan download root for paused delete fallback:', err.message)
  }

  return targets
}

function getDownloadSearchNames(torrent: any, download: any): string[] {
  const sourceNames = [
    torrent?.name,
    torrent?._myCinemaName,
    download?.name,
    getMagnetDisplayName(download?.magnet)
  ]
    .map(name => normalizeSearchName(name))
    .filter(name => name.length >= 6)

  if (sourceNames.length > 0) return sourceNames

  return [download?.title]
    .map(name => normalizeSearchName(name))
    .filter(name => name.length >= 6)
}

function isLikelyDownloadMatch(candidatePath: string, torrent: any, download: any): boolean {
  const candidateName = normalizeSearchName(candidatePath)
  if (!candidateName) return false

  const searchNames = getDownloadSearchNames(torrent, download)
  if (searchNames.length === 0) return true

  return searchNames.some(searchName =>
    candidateName.includes(searchName) || searchName.includes(candidateName)
  )
}

function collectMatchingEpisodeFileTargets(
  downloadRoot: string,
  torrent: any,
  download: any,
  tvMeta: { parsedSeason?: number; parsedEpisode?: number }
): string[] {
  if (typeof tvMeta.parsedEpisode !== 'number' || !fs.existsSync(downloadRoot)) return []

  const targets: string[] = []
  const stack = [downloadRoot]
  let visited = 0

  while (stack.length > 0 && visited < 5000) {
    const current = stack.pop()
    if (!current) continue
    visited++

    let entries: any[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      const entryPath = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(entryPath)
        continue
      }

      if (!entry.isFile() || !isVideoFilePath(entry.name)) continue
      const meta = parseTvTorrentMetadata(entryPath)
      const sameEpisode = Number(meta.parsedSeason || 1) === Number(tvMeta.parsedSeason || 1) &&
        Number(meta.parsedEpisode) === Number(tvMeta.parsedEpisode)
      if (sameEpisode && isLikelyDownloadMatch(path.relative(downloadRoot, entryPath), torrent, download)) {
        targets.push(entryPath)
      }
    }
  }

  return targets
}

function isVideoFilePath(candidate?: string | null): boolean {
  return Boolean(candidate && VIDEO_EXTS.has(path.extname(candidate).toLowerCase()))
}

const AUDIO_EXTS = new Set([
  '.mka', '.aac', '.ac3', '.eac3', '.dts', '.dtshd', '.dtsma', '.mp3', '.flac',
  '.opus', '.ogg', '.oga', '.m4a', '.wav', '.wma', '.amr', '.aiff', '.aif', '.ape'
])

function isAudioFilePath(candidate?: string | null): boolean {
  return Boolean(candidate && AUDIO_EXTS.has(path.extname(candidate).toLowerCase()))
}

// Prioritize the playable video file and any separate audio track files so
// playback (video + audio) can start immediately, while deselecting everything
// else (subtitles, extras, other episodes) to avoid downloading the whole pack.
function prioritizeTorrentPlaybackFiles(torrent: any, playable: any): void {
  if (!Array.isArray(torrent.files)) return
  try {
    for (const other of torrent.files) {
      const otherPath = other?.path || other?.name
      if (other === playable || isAudioFilePath(otherPath)) {
        other.select?.(50)
      } else {
        other.deselect?.()
      }
    }
  } catch (err) {
    console.warn('[TorrentStream] Could not reprioritize torrent files:', err)
  }
}

// Binge helper: keep the upcoming pack file(s) selected so the next episode
// is already buffered when the player advances. Never deselects — the stream
// setup owns the baseline selection.
function prioritizeUpcomingPackFiles(torrent: any, wantedIndexes: number[]): boolean {
  if (!torrent || torrent.destroyed || !Array.isArray(torrent.files)) return false
  try {
    const wanted = new Set((wantedIndexes || []).map(Number).filter(Number.isFinite))
    if (wanted.size === 0) return false
    let applied = false
    torrent.files.forEach((file: any, i: number) => {
      if (!wanted.has(i)) return
      if (!isVideoFilePath(file?.path || file?.name)) return
      file.select?.(50)
      applied = true
    })
    return applied
  } catch (err) {
    console.warn('[TorrentStream] Could not prioritize upcoming pack files:', err)
    return false
  }
}

function getDownloadSourceNames(torrent: any, download: any): string[] {
  return [
    torrent?.name,
    torrent?._myCinemaName,
    download?.name,
    getMagnetDisplayName(download?.magnet),
    download?.title
  ].filter(Boolean)
}

function inferDownloadTvMetadata(torrent: any, download: any): { parsedSeason?: number; parsedEpisode?: number; isSeasonPack?: boolean } {
  const videoFileMetas: ReturnType<typeof parseTvTorrentMetadata>[] = Array.isArray(torrent?.files)
    ? torrent.files
        .map((file: any) => file?.path || file?.name)
        .filter((filePath: string | undefined) => isVideoFilePath(filePath))
        .map((filePath: string) => parseTvTorrentMetadata(filePath))
    : []

  const episodeMetas = videoFileMetas.filter(meta => typeof meta.parsedEpisode === 'number')
  const episodeKeys = new Set(episodeMetas.map(meta => `${meta.parsedSeason || 1}:${meta.parsedEpisode}`))
  if (episodeKeys.size > 1) {
    const seasons = new Set(episodeMetas.map(meta => meta.parsedSeason).filter((season): season is number => typeof season === 'number'))
    return {
      parsedSeason: seasons.size === 1 ? Array.from(seasons)[0] : undefined,
      isSeasonPack: true
    }
  }
  if (episodeMetas.length === 1) return { ...episodeMetas[0], isSeasonPack: false }

  for (const name of getDownloadSourceNames(torrent, download)) {
    const meta = parseTvTorrentMetadata(name)
    if (typeof meta.parsedEpisode === 'number') return { ...meta, isSeasonPack: false }
  }

  for (const meta of videoFileMetas) {
    if (meta.isSeasonPack) return meta
  }

  for (const name of getDownloadSourceNames(torrent, download)) {
    const meta = parseTvTorrentMetadata(name)
    if (meta.isSeasonPack) return meta
  }

  return {}
}

function getMatchingDownloadedVideos(downloadRoot: string, download: any, tvMeta: { parsedSeason?: number; parsedEpisode?: number; isSeasonPack?: boolean }): any[] {
  if (!download?.tmdbId) return []

  return (db.getVideos() as any[]).filter((video: any) => {
    if (video.tmdb_id !== download.tmdbId || !isPathInsideRoot(video.file_path, downloadRoot)) return false

    if (typeof tvMeta.parsedEpisode === 'number') {
      return Number(video.season || 1) === Number(tvMeta.parsedSeason || 1) && Number(video.episode) === Number(tvMeta.parsedEpisode)
    }

    if (tvMeta.isSeasonPack && typeof tvMeta.parsedSeason === 'number') {
      return Number(video.season || 1) === Number(tvMeta.parsedSeason)
    }

    return Boolean(tvMeta.isSeasonPack)
  })
}

function collectDownloadDeleteTargets(id: string, torrent: any, download: any): string[] {
  const downloadRoot = getDownloadPath()
  const defaultDownloadRoot = path.join(app.getPath('downloads'), 'MyCinema')
  const allowedRoots = [downloadRoot, defaultDownloadRoot].filter(Boolean)
  const targets = new Set<string>()
  const tvMeta = inferDownloadTvMetadata(torrent, download)
  const isSingleEpisodeDownload = typeof tvMeta.parsedEpisode === 'number' && tvMeta.isSeasonPack === false

  const addTarget = (candidate?: string | null) => {
    if (!candidate) return
    const resolved = path.resolve(downloadRoot, candidate)
    if (isPathInsideRoot(resolved, downloadRoot) && resolved !== path.resolve(downloadRoot)) {
      targets.add(resolved)
    }
  }

  const addAbsoluteTarget = (candidate?: string | null) => {
    if (!candidate) return
    const resolved = path.resolve(candidate)
    if (allowedRoots.some(r => isPathInsideRoot(resolved, r) && resolved !== path.resolve(r))) {
      targets.add(resolved)
    }
  }

  // New downloads live in an ID-scoped directory. This is the authoritative
  // boundary for deleting one download and prevents another version of the
  // same title from being collected through a broad TMDB match.
  if (download?.downloadPath) {
    addAbsoluteTarget(download.downloadPath)
    if (targets.size > 0) return Array.from(targets)
  }

  const matchingVideos = getMatchingDownloadedVideos(downloadRoot, download, tvMeta)
  for (const video of matchingVideos) {
    addAbsoluteTarget(video.file_path)
  }

  if (!isSingleEpisodeDownload) {
    addTarget(torrent?.name)
    addTarget(torrent?._myCinemaName)
    addTarget(download?.name)
    addTarget(getMagnetDisplayName(download?.magnet))
  }

  if (Array.isArray(torrent?.files)) {
    for (const file of torrent.files) {
      const relativeFilePath = file?.path || file?.name
      if (!relativeFilePath) continue

      addTarget(relativeFilePath)
      if (!isSingleEpisodeDownload) {
        addAbsoluteTarget(getTopLevelDownloadTarget(downloadRoot, relativeFilePath))
      }
    }
  }

  if (targets.size === 0 && !isSingleEpisodeDownload) {
    for (const target of collectMatchingDownloadRootTargets(downloadRoot, download)) {
      addAbsoluteTarget(target)
    }
  }

  if (targets.size === 0 && isSingleEpisodeDownload) {
    for (const target of collectMatchingEpisodeFileTargets(downloadRoot, torrent, download, tvMeta)) {
      addAbsoluteTarget(target)
    }
  }

  if (targets.size === 0) {
    const fallbackName = download?.name || torrent?.name || torrent?._myCinemaName || download?.title || id
    if (!isSingleEpisodeDownload || isVideoFilePath(fallbackName)) {
      addTarget(fallbackName)
    }
  }

  return Array.from(targets).sort((a, b) => a.length - b.length)
}

function destroyTorrentForDelete(torrent: any): Promise<void> {
  if (!torrent || torrent.destroyed) return Promise.resolve()

  return new Promise(resolve => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      resolve()
    }

    try {
      torrent.destroy(done)
      setTimeout(done, 1000)
    } catch {
      done()
    }
  })
}

async function hardDeletePaths(
  pathsToDelete: string[],
  mode: 'trash' | 'permanent' = 'trash'
): Promise<{
  ok: boolean
  deletedTargets: string[]
  failedPaths: string[]
  errorCode?: string
  errorMessage?: string
  freedBytes: number
}> {
  const downloadRoot = getDownloadPath()
  const defaultDownloadRoot = path.join(app.getPath('downloads'), 'MyCinema')
  const allowedRoots = [downloadRoot, defaultDownloadRoot].filter(Boolean)

  const isSafeDelete = (target: string) => {
    return allowedRoots.some(root => isPathInsideRoot(target, root) && path.resolve(target) !== path.resolve(root))
  }

  const uniquePaths = Array.from(new Set(pathsToDelete))
    .filter(target => isSafeDelete(target))
    .sort((a, b) => b.length - a.length)

  const deletedTargets: string[] = []
  const failedPaths: string[] = []
  let freedBytes = 0
  let firstErrorCode: string | undefined
  let firstErrorMessage: string | undefined

  for (const target of uniquePaths) {
    if (!fs.existsSync(target)) {
      deletedTargets.push(target)
      continue
    }
    console.log(`[Torrent] Deleting (${mode}) from disk: ${target}`)
    const res = await deletePathWithMode(target, mode)
    if (res.ok) {
      deletedTargets.push(target)
      freedBytes += res.freedBytes
    } else {
      failedPaths.push(target)
      if (!firstErrorMessage) {
        firstErrorCode = res.errorCode
        firstErrorMessage = res.errorMessage
      }
    }
  }

  // Only remove library metadata for paths that were actually deleted from disk
  for (const target of deletedTargets) {
    db.removeVideosUnderPath(target)
  }

  return {
    ok: failedPaths.length === 0,
    deletedTargets,
    failedPaths,
    errorCode: firstErrorCode,
    errorMessage: firstErrorMessage,
    freedBytes
  }
}

// ─── IPC: Remove Download ────────────────────────────────────────────────────
ipcMain.handle('remove-download', async (_, id: string, deleteFile: boolean = false, options?: { mode?: DeleteMode }): Promise<DeleteResult> => {
  const mode: DeleteMode = options?.mode || (deleteFile ? 'trash' : 'metadata-only')
  try {
    const activeExtractController = activeExtractionControllers.get(id)
    if (activeExtractController) {
      activeExtractController.abort()
    }
    pendingExtractionIds.delete(id)

    if (httpDownloader.isHttpDownload(id)) {
      const httpTargets = (deleteFile && mode !== 'metadata-only')
        ? httpDownloader.getHttpDownloadDeleteTargets(id)
        : []
      httpDownloader.cancelHttpDownload(id, false)

      if (!deleteFile || mode === 'metadata-only') {
        downloadRecordsCache.delete(id)
        db.removeDownloadRow(id)
        broadcastToWindows('downloads-changed')
        void pumpDownloadQueue()
        return {
          ok: true,
          deletedCount: 0,
          failedPaths: [],
          freedBytes: 0,
          removedMetadataOnly: mode === 'metadata-only'
        }
      }

      const deleteRes = await hardDeletePaths(httpTargets, mode === 'permanent' ? 'permanent' : 'trash')
      if (deleteRes.ok) {
        downloadRecordsCache.delete(id)
        db.removeDownloadRow(id)
        broadcastToWindows('downloads-changed')
        void pumpDownloadQueue()
        broadcastLibraryUpdated()
      } else {
        // Keep metadata intact on failure, just refresh window state
        broadcastToWindows('downloads-changed')
      }
      return {
        ok: deleteRes.ok,
        deletedCount: deleteRes.deletedTargets.length,
        failedPaths: deleteRes.failedPaths,
        errorCode: deleteRes.errorCode,
        errorMessage: deleteRes.errorMessage,
        freedBytes: deleteRes.freedBytes
      }
    }

    const torrent = activeTorrents.get(id)
    const download = db.getDownloads().find((d: any) => d.id === id)
    const deleteTargets = (deleteFile && mode !== 'metadata-only')
      ? collectDownloadDeleteTargets(id, torrent, download)
      : []

    // 1. Stop and remove active torrent handle from memory so file locks are released
    pausedTorrentIds.delete(id)
    clearTorrentProgressInterval(id)
    if (torrent) {
      await destroyTorrentForDelete(torrent)
      activeTorrents.delete(id)
    }

    // 2. Metadata-only removal (keep files on disk)
    if (!deleteFile || mode === 'metadata-only') {
      downloadRecordsCache.delete(id)
      db.removeDownloadRow(id)
      broadcastToWindows('downloads-changed')
      void pumpDownloadQueue()
      return {
        ok: true,
        deletedCount: 0,
        failedPaths: [],
        freedBytes: 0,
        removedMetadataOnly: mode === 'metadata-only'
      }
    }

    // 3. Delete physical files FIRST; only remove DB download row if disk deletion succeeds
    const deleteRes = await hardDeletePaths(deleteTargets, mode === 'permanent' ? 'permanent' : 'trash')
    if (deleteRes.ok) {
      downloadRecordsCache.delete(id)
      db.removeDownloadRow(id)
      broadcastToWindows('downloads-changed')
      void pumpDownloadQueue()
      broadcastLibraryUpdated()
    } else {
      broadcastToWindows('downloads-changed')
    }

    return {
      ok: deleteRes.ok,
      deletedCount: deleteRes.deletedTargets.length,
      failedPaths: deleteRes.failedPaths,
      errorCode: deleteRes.errorCode,
      errorMessage: deleteRes.errorMessage,
      freedBytes: deleteRes.freedBytes
    }
  } catch (err: any) {
    console.error('[Torrent] Remove error:', err)
    const classified = classifyDeleteError(err)
    return {
      ok: false,
      deletedCount: 0,
      failedPaths: [],
      errorCode: classified.code,
      errorMessage: classified.message,
      freedBytes: 0
    }
  }
})

// ─── OpenSubtitles: Search Subtitles ─────────────────────────────────────────
ipcMain.handle('search-opensubtitles', async (_, params: {
  query?: string
  tmdbId?: number
  season?: number
  episode?: number
  languages?: string
  mediaType?: string
  videoFilePath?: string
}) => {
  if (!OPENSUBTITLES_API_KEY) {
    console.error('[OpenSubtitles] No API key configured')
    return { error: 'No OpenSubtitles API key configured. Add MAIN_VITE_OPENSUBTITLES_API_KEY to your .env file.' }
  }

  try {
    const searchParams = new URLSearchParams()
    const videoFilePath = params.videoFilePath && isSafeFilePath(params.videoFilePath)
      ? params.videoFilePath
      : undefined
    const fileHash = videoFilePath ? computeOpenSubtitlesHash(videoFilePath) : null

    if (params.tmdbId) {
      searchParams.set('tmdb_id', params.tmdbId.toString())
      if (params.mediaType === 'tv' || params.mediaType === 'series') {
        searchParams.set('type', 'episode')
      }
    } else if (params.query) {
      searchParams.set('query', params.query)
    } else {
      return { error: 'No search query or TMDB ID provided' }
    }

    if (params.season) searchParams.set('season_number', params.season.toString())
    if (params.episode) searchParams.set('episode_number', params.episode.toString())
    if (fileHash) {
      searchParams.set('moviehash', fileHash.moviehash)
      searchParams.set('moviebytesize', fileHash.moviebytesize.toString())
    }
    searchParams.set('languages', params.languages || 'en,hi')
    searchParams.set('order_by', 'download_count')
    searchParams.set('order_direction', 'desc')

    const url = `https://api.opensubtitles.com/api/v1/subtitles?${searchParams.toString()}`
    console.log('[OpenSubtitles] Searching:', url)

    // Use Electron's net.fetch (Chromium network stack) to bypass ISP blocks
    const response = await net.fetch(url, {
      method: 'GET',
      headers: {
        'Api-Key': OPENSUBTITLES_API_KEY,
        'Content-Type': 'application/json',
        'User-Agent': 'MyCinema v1.7',
      },
    })

    const data = await response.json()

    if (data.errors || data.error) {
      console.error('[OpenSubtitles] API error:', data.errors || data.error)
      return { error: data.errors?.[0] || data.error || 'API request failed' }
    }

    const results = (data.data || []).map((item: any) => {
      const attrs = item.attributes || {}
      const bestFile = attrs.files?.[0]
      const releaseName = attrs.release || attrs.feature_details?.movie_name || 'Subtitle'
      const fileName = bestFile?.file_name || 'subtitle.srt'
      const hashMatch = Boolean(attrs.moviehash_match)
      const releaseMatchScore = scoreSubtitleReleaseMatch(videoFilePath, releaseName, fileName)
      return {
        id: item.id,
        fileId: bestFile?.file_id,
        language: attrs.language || 'unknown',
        releaseName,
        downloadCount: attrs.download_count || 0,
        fileName,
        rating: attrs.ratings || 0,
        hashMatch,
        releaseMatchScore,
        hearingImpaired: attrs.hearing_impaired || false,
        aiTranslated: attrs.ai_translated || false,
        machineTranslated: attrs.machine_translated || false,
      }
    }).filter((result: any) => result.fileId)
      .sort((a: any, b: any) => {
        if (a.hashMatch !== b.hashMatch) return a.hashMatch ? -1 : 1
        if (a.releaseMatchScore !== b.releaseMatchScore) return b.releaseMatchScore - a.releaseMatchScore
        return (b.downloadCount || 0) - (a.downloadCount || 0)
      })

    console.log(`[OpenSubtitles] Found ${results.length} results`)
    return { results }
  } catch (err: any) {
    console.error('[OpenSubtitles] Search error:', err.message)
    return { error: err.message }
  }
})

// ─── OpenSubtitles: Download Subtitle ────────────────────────────────────────
ipcMain.handle('download-opensubtitle', async (_, params: {
  fileId: number
  videoFilePath: string
  fileName?: string
}) => {
  if (!OPENSUBTITLES_API_KEY) {
    return { error: 'No OpenSubtitles API key configured' }
  }
  const isTorrentStream = getTorrentStreamIdFromPath(params.videoFilePath) !== null
  if (!isTorrentStream && !isSafeFilePath(params.videoFilePath)) {
    console.error(`[OpenSubtitles] 403 Forbidden video path: ${params.videoFilePath}`)
    return { error: 'Invalid video path' }
  }

  try {
    // Step 1: Request download link from OpenSubtitles
    console.log(`[OpenSubtitles] Requesting download link for file_id: ${params.fileId}`)
    const dlResponse = await net.fetch('https://api.opensubtitles.com/api/v1/download', {
      method: 'POST',
      headers: {
        'Api-Key': OPENSUBTITLES_API_KEY,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': 'MyCinema v1.7',
      },
      body: JSON.stringify({ file_id: params.fileId }),
    })

    const dlData = await dlResponse.json()

    if (dlData.errors || dlData.error) {
      console.error('[OpenSubtitles] Download API error:', dlData)
      return { error: dlData.errors?.[0] || dlData.error || 'Download request failed' }
    }

    const downloadUrl = dlData.link
    if (!downloadUrl) {
      return { error: 'No download link received from OpenSubtitles' }
    }

    const remaining = dlData.remaining
    console.log(`[OpenSubtitles] Download link received. Remaining downloads today: ${remaining}`)

    // Step 2: Download the SRT file content using Electron's net.fetch
    const srtResponse = await net.fetch(downloadUrl)
    const srtContent = await srtResponse.text()

    // Step 3: Save the SRT file alongside the video (or in userData for streams)
    let videoDir: string
    let videoBaseName: string
    if (isTorrentStream) {
      videoDir = path.join(app.getPath('userData'), 'subtitles', 'streams')
      fs.mkdirSync(videoDir, { recursive: true })
      const safeName = String(params.fileName || 'torrent-stream').replace(/[\\/:*?"<>|]/g, '_')
      videoBaseName = safeName.replace(/\.[a-z0-9]{2,5}$/i, '')
    } else {
      videoDir = path.dirname(params.videoFilePath)
      videoBaseName = path.basename(params.videoFilePath, path.extname(params.videoFilePath))
    }
    const srtPath = path.join(videoDir, `${videoBaseName}.opensubtitles.${params.fileId}.srt`)

    fs.writeFileSync(srtPath, srtContent, 'utf-8')
    console.log(`[OpenSubtitles] Saved subtitle to: ${srtPath}`)

    // Step 4: Pre-convert to WebVTT for the player
    const subsDir = path.join(app.getPath('userData'), 'subtitles')
    if (!fs.existsSync(subsDir)) fs.mkdirSync(subsDir, { recursive: true })
    const hash = crypto.createHash('sha1').update(`${srtPath}-0`).digest('hex').slice(0, 16)
    const vttPath = path.join(subsDir, `${hash}.vtt`)

    // Remove stale cache if exists
    if (fs.existsSync(vttPath)) fs.unlinkSync(vttPath)

    const vttResult: string | null = await new Promise((resolve) => {
      ffmpeg(srtPath)
        .outputOptions(['-map 0:0', '-c:s webvtt', '-f webvtt'])
        .output(vttPath)
        .on('end', () => {
          console.log(`[OpenSubtitles] Converted to VTT: ${vttPath}`)
          resolve(vttPath)
        })
        .on('error', (err) => {
          console.error('[OpenSubtitles] VTT conversion failed:', err.message)
          if (fs.existsSync(vttPath)) try { fs.unlinkSync(vttPath) } catch {}
          resolve(null)
        })
        .run()
    })

    return {
      srtPath,
      vttPath: vttResult,
      remaining,
    }
  } catch (err: any) {
    console.error('[OpenSubtitles] Download error:', err.message)
    return { error: err.message }
  }
})

// ─── Focus Tube: user-controlled YouTube ──────────────────────────────────────
// Categories + subscribed channels, merged latest-first. Playback uses the
// official YouTube embed; no direct stream extraction anywhere in this feature.

function ftGuard<T>(label: string, fn: () => T): T | { error: string } {
  try {
    return fn()
  } catch (err: any) {
    console.error(`[FocusTube] ${label} failed:`, err?.message)
    return { error: err?.message || 'Unknown error' }
  }
}

ipcMain.handle('ft-list-categories', () => ftGuard('listCategories', () => focusTube.listCategories()))

ipcMain.handle('ft-create-category', (_e, { name, color }: { name: string; color?: string }) =>
  ftGuard('createCategory', () => focusTube.createCategory(name, color)))

ipcMain.handle('ft-update-category', (_e, { id, name, color }: { id: number; name: string; color?: string }) =>
  ftGuard('updateCategory', () => focusTube.renameCategory(id, name, color)))

ipcMain.handle('ft-delete-category', (_e, id: number) =>
  ftGuard('deleteCategory', () => focusTube.deleteCategory(id)))

ipcMain.handle('ft-reorder-categories', (_e, ids: number[]) =>
  ftGuard('reorderCategories', () => focusTube.reorderCategories(ids)))

ipcMain.handle('ft-list-channels', (_e, categoryId?: number | null) =>
  ftGuard('listChannels', () => focusTube.listChannels(categoryId ?? null)))

ipcMain.handle('ft-upsert-channel', (_e, input: { channelId: string; title: string; handle?: string | null; avatarUrl?: string | null; url?: string | null }) =>
  ftGuard('upsertChannel', () => focusTube.upsertChannel(input)))

ipcMain.handle('ft-delete-channel', (_e, channelId: string) =>
  ftGuard('deleteChannel', () => focusTube.deleteChannel(channelId)))

ipcMain.handle('ft-set-channel-categories', (_e, { channelId, categoryIds }: { channelId: string; categoryIds: number[] }) =>
  ftGuard('setChannelCategories', () => focusTube.setChannelCategories(channelId, categoryIds)))

ipcMain.handle('ft-set-channel-hide-shorts', (_e, { channelId, hideShorts }: { channelId: string; hideShorts: boolean }) =>
  ftGuard('setChannelHideShorts', () => focusTube.setChannelHideShorts(channelId, hideShorts)))

ipcMain.handle('ft-list-playlists', (_e, categoryId?: number | null) =>
  ftGuard('listPlaylists', () => focusTube.listPlaylists(categoryId ?? null)))

ipcMain.handle('ft-upsert-playlist', (_e, input: { playlistId: string; title: string; channelId?: string | null; channelTitle?: string | null; thumbnailUrl?: string | null; url?: string | null }) =>
  ftGuard('upsertPlaylist', () => focusTube.upsertPlaylist(input)))

ipcMain.handle('ft-delete-playlist', (_e, playlistId: string) =>
  ftGuard('deletePlaylist', () => focusTube.deletePlaylist(playlistId)))

ipcMain.handle('ft-set-playlist-categories', (_e, { playlistId, categoryIds }: { playlistId: string; categoryIds: number[] }) =>
  ftGuard('setPlaylistCategories', () => focusTube.setPlaylistCategories(playlistId, categoryIds)))

ipcMain.handle('ft-resolve-playlist', async (_e, query: string) => {
  try {
    return await focusTubeFeed.resolvePlaylist(query)
  } catch (err: any) {
    console.error('[FocusTube] Resolve playlist failed:', err?.message)
    return { error: err?.message || 'Could not resolve that playlist' }
  }
})

ipcMain.handle('ft-add-playlist', async (_e, input: { query: string; categoryIds: number[] }) => {
  try {
    const resolved = await focusTubeFeed.resolvePlaylist(input.query)
    const playlist = focusTube.upsertPlaylist(resolved)
    if (Array.isArray(input.categoryIds) && input.categoryIds.length) {
      focusTube.setPlaylistCategories(playlist.playlistId, input.categoryIds)
    }
    const refreshed = await focusTubeFeed.refreshPlaylistFeed(playlist.playlistId)
    broadcastFeedUpdated({ added: refreshed.added, channelIds: [] })
    return focusTube.getPlaylist(playlist.playlistId)
  } catch (err: any) {
    console.error('[FocusTube] Add playlist failed:', err?.message)
    return { error: err?.message || 'Could not add that playlist' }
  }
})

ipcMain.handle('ft-refresh-playlist', async (_e, playlistId: string) => {
  try {
    const refreshed = await focusTubeFeed.refreshPlaylistFeed(playlistId)
    if (refreshed.added > 0) {
      broadcastFeedUpdated({ added: refreshed.added, channelIds: [] })
    }
    return refreshed
  } catch (err: any) {
    console.error('[FocusTube] Refresh playlist failed:', err?.message)
    return { playlistId, ok: false, added: 0, error: err?.message }
  }
})

ipcMain.handle('ft-get-feed', (_e, options?: Partial<{
  categoryId: number | null
  includeSeen: boolean
  includeSavedOnly: boolean
  hideShorts: boolean
  limit: number
  search: string | null
  sortOrder: 'newest' | 'oldest'
  dateFilter: 'all' | 'today' | 'week'
}>) => ftGuard('getFeed', () => {
  const feed = focusTube.getFeed({
    categoryId: options?.categoryId ?? null,
    includeSeen: options?.includeSeen ?? false,
    includeSavedOnly: options?.includeSavedOnly ?? false,
    hideShorts: options?.hideShorts ?? false,
    limit: options?.limit ?? 60,
    search: options?.search ?? null,
    sortOrder: options?.sortOrder ?? 'newest',
    dateFilter: options?.dateFilter ?? 'all',
  })
  // Automatically queue background duration enrichment for videos in active feed missing duration
  const missing = feed
    .filter((v) => v.duration === null || v.duration === undefined || v.duration <= 0)
    .map((v) => v.videoId)
  if (missing.length > 0) {
    focusTubeFeed.queueDurationEnrichment(missing.slice(0, 30))
  }
  return feed
}))

ipcMain.handle('ft-get-video', (_e, videoId: string) =>
  ftGuard('getVideo', () => focusTube.getVideo(videoId)))

ipcMain.handle('ft-set-video-seen', (_e, { videoId, seen }: { videoId: string; seen: boolean }) =>
  ftGuard('setVideoSeen', () => focusTube.setVideoSeen(videoId, seen)))

ipcMain.handle('ft-mark-all-seen', (_e, categoryId: number | null) =>
  ftGuard('markAllSeen', () => ({ changed: focusTube.markAllSeen(categoryId) })))

ipcMain.handle('ft-toggle-saved', (_e, { videoId, saved }: { videoId: string; saved: boolean }) =>
  ftGuard('toggleSaved', () => focusTube.toggleVideoSaved(videoId, saved)))

ipcMain.handle('ft-get-progress', (_e, videoId: string) =>
  ftGuard('getProgress', () => ({ position: focusTube.getVideoProgress(videoId) })))

ipcMain.handle('ft-update-progress', (_e, { videoId, position }: { videoId: string; position: number }) =>
  ftGuard('updateProgress', () => focusTube.updateVideoProgress(videoId, position)))

ipcMain.handle('ft-get-category-summary', (_e, categoryId: number | null) =>
  ftGuard('getCategorySummary', () => ({
    unseen: focusTube.getUnseenCount(categoryId),
    latestPublished: focusTube.getLatestPublished(categoryId),
  })))

// ─── Focus Tube: network ──────────────────────────────────────────────────────

function broadcastFeedUpdated(payload: { added: number; channelIds: string[]; playlistIds?: string[] }): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    window.webContents.send('ft-feed-updated', payload)
  }
}

// Connect duration enrichment listener to broadcast feed update when video durations are learned
focusTubeFeed.setOnDurationEnrichedCallback(() => {
  broadcastFeedUpdated({ added: 0, channelIds: [], playlistIds: [] })
})

let ftPollInFlight = false
let ftPollStartTimer: NodeJS.Timeout | null = null

function isFocusTubeEnabled(): boolean {
  return loadAppSettings().focusTubeEnabled !== false
}

async function runFocusTubePoll(force: boolean): Promise<{ added: number; channelIds: string[]; playlistIds?: string[]; failed: string[] }> {
  // Defence in depth: the tab cannot be opened while the feature is off, but
  // this also guarantees no network request can escape while it is disabled,
  // whatever calls it.
  if (!isFocusTubeEnabled()) return { added: 0, channelIds: [], playlistIds: [], failed: [] }
  if (ftPollInFlight) return { added: 0, channelIds: [], playlistIds: [], failed: [] }
  ftPollInFlight = true
  try {
    const result = await focusTubeFeed.pollFeeds({ force })
    if (result.added > 0) broadcastFeedUpdated({ added: result.added, channelIds: result.channelIds, playlistIds: result.playlistIds || [] })

    // Also queue duration enrichment backfill for any videos in database still missing duration
    const missingInDb = focusTube.getVideosMissingDuration(25)
    if (missingInDb.length > 0) {
      focusTubeFeed.queueDurationEnrichment(missingInDb)
    }

    return result
  } finally {
    ftPollInFlight = false
  }
}

/** Starts the recurring poll plus the delayed first pass. No-op when disabled. */
function startFocusTubePolling(): void {
  if (!isFocusTubeEnabled()) return
  if (focusTubePollTimer) return
  // Delayed past the app's initial TMDB burst: the feed request that lands
  // immediately after a burst of other traffic is the one YouTube's edge tends
  // to reject once, which would leave the stack empty until the next cycle.
  ftPollStartTimer = setTimeout(() => {
    ftPollStartTimer = null
    runFocusTubePoll(false)
      .then(() => focusTubeFeed.refreshMissingAvatars())
      .catch((err) => console.warn('[FocusTube] Startup poll failed:', err))
  }, 9000)
  focusTubePollTimer = setInterval(() => {
    runFocusTubePoll(false).catch((err) => console.warn('[FocusTube] Scheduled poll failed:', err))
  }, focusTubeFeed.FEED_MIN_POLL_MINUTES * 60_000)
  focusTubePollTimer.unref?.()
}

/** Stops all Focus Tube background work. Touches no user data. */
function stopFocusTubePolling(): void {
  if (ftPollStartTimer) {
    clearTimeout(ftPollStartTimer)
    ftPollStartTimer = null
  }
  if (focusTubePollTimer) {
    clearInterval(focusTubePollTimer)
    focusTubePollTimer = null
  }
}

ipcMain.handle('ft-refresh-feeds', async (_e, options?: { force?: boolean }) => {
  console.log(`[FocusTube] Manual refresh (force=${Boolean(options?.force)})`)
  return await runFocusTubePoll(options?.force ?? true)
})

ipcMain.handle('ft-resolve-channel', async (_e, query: string) =>
  ftGuard('resolveChannel', () => focusTubeFeed.resolveChannel(query)))

ipcMain.handle('ft-search-channels', async (_e, query: string) => {
  try {
    return await focusTubeFeed.searchChannels(query)
  } catch (err: any) {
    console.error('[FocusTube] Search channels failed:', err?.message)
    return { error: err?.message || 'Search failed' }
  }
})

ipcMain.handle('ft-search-videos', async (_e, input: { query: string; limit?: number; uploadDate?: string; sp?: string } | string) => {
  try {
    const q = typeof input === 'string' ? input : input?.query
    const limit = typeof input === 'object' && typeof input?.limit === 'number' ? input.limit : 30
    let sp: string | undefined = typeof input === 'object' ? input?.sp : undefined
    if (!sp && typeof input === 'object' && input?.uploadDate) {
      if (input.uploadDate === 'today') sp = 'EgIIAg%3D%3D'
      else if (input.uploadDate === 'this_week') sp = 'EgIIAw%3D%3D'
      else if (input.uploadDate === 'this_month') sp = 'EgIIBA%3D%3D'
      else if (input.uploadDate === 'this_year') sp = 'EgIIBQ%3D%3D'
      else if (input.uploadDate === 'relevance' || input.uploadDate === 'all') sp = 'EgIQAQ%3D%3D'
    }
    return await focusTubeFeed.searchYouTubeVideos(q, limit, sp)
  } catch (err: any) {
    console.error('[FocusTube] Video search failed:', err?.message)
    throw new Error(err?.message || 'Failed to search YouTube.')
  }
})

ipcMain.handle('ft-get-video-details', async (_e, videoId: string) => {
  try {
    return await focusTubeFeed.fetchVideoDetails(videoId)
  } catch (err: any) {
    console.error('[FocusTube] Fetch video details failed:', err?.message)
    return { videoId, description: null }
  }
})

// Backfills logos for previously-subscribed channels stored without one.
ipcMain.handle('ft-refresh-avatars', async () => {
  try {
    return await focusTubeFeed.refreshMissingAvatars()
  } catch (err: any) {
    console.error('[FocusTube] Avatar refresh failed:', err?.message)
    return { error: err?.message || 'Avatar refresh failed' }
  }
})

// Google OAuth and YouTube API calls stay in the main process. Only reviewed
// channel metadata and progress counts cross the context bridge; tokens never do.
ipcMain.handle('ft-youtube-import-status', async () => focusTubeYouTubeImport.getStatus())

ipcMain.handle('ft-youtube-import-connect', async () => {
  try {
    return await focusTubeYouTubeImport.connectAndList((progress) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send('ft-youtube-import-progress', progress)
      }
    })
  } catch (err: any) {
    console.error('[FocusTube] YouTube import connection failed:', err?.message || 'Unknown error')
    return { error: err?.message || 'Could not connect to Google.' }
  }
})

ipcMain.handle('ft-youtube-import-cancel', () => focusTubeYouTubeImport.cancel())

const youtubeImportUndoSnapshots = new Map<string, {
  channelIds: string[]
  memberships: Array<{ channelId: string; categoryId: number }>
}>()

ipcMain.handle('ft-youtube-import-disconnect', async () => {
  try {
    return await focusTubeYouTubeImport.disconnect()
  } catch (err: any) {
    console.error('[FocusTube] Google disconnect cleanup failed:', err?.message || 'Unknown error')
    return { disconnected: false, revoked: false, error: 'Could not remove the saved Google credentials.' }
  }
})

ipcMain.handle('ft-youtube-import-save', (_event, input: {
  channels: focusTube.FtImportedChannel[]
  categoryAssignments: Record<string, number[]>
}) => {
  try {
    const result = focusTube.importChannels(
      Array.isArray(input?.channels) ? input.channels : [],
      input?.categoryAssignments && typeof input.categoryAssignments === 'object' ? input.categoryAssignments : {},
    )
    const undoId = result.added.length || result.createdMemberships.length ? crypto.randomUUID() : null
    if (undoId) {
      youtubeImportUndoSnapshots.set(undoId, { channelIds: result.added, memberships: result.createdMemberships })
      while (youtubeImportUndoSnapshots.size > 20) {
        const oldestId = youtubeImportUndoSnapshots.keys().next().value
        if (!oldestId) break
        youtubeImportUndoSnapshots.delete(oldestId)
      }
    }
    return { ...result, undoId }
  } catch (err: any) {
    console.error('[FocusTube] Local YouTube import save failed:', err?.message || 'Unknown error')
    return { error: err?.message || 'Could not save the selected channels.' }
  }
})

ipcMain.handle('ft-youtube-import-undo', (_event, undoId: string) => {
  const snapshot = youtubeImportUndoSnapshots.get(String(undoId || ''))
  if (!snapshot) return { error: 'This import is no longer available to undo.' }
  try {
    const result = focusTube.undoImportedChannels(snapshot.channelIds, snapshot.memberships)
    youtubeImportUndoSnapshots.delete(String(undoId))
    return result
  } catch (err: any) {
    console.error('[FocusTube] YouTube import undo failed:', err?.message || 'Unknown error')
    return { error: err?.message || 'Could not undo the import.' }
  }
})

ipcMain.handle('ft-youtube-import-refresh', async (_event, input: { channelIds?: string[]; requestId?: string }) => {
  const channelIds = Array.isArray(input?.channelIds)
    ? [...new Set(input.channelIds.map((id) => String(id || '').trim()).filter((id) => /^UC[A-Za-z0-9_-]{22}$/.test(id)))].slice(0, 10_000)
    : []
  const requestId = typeof input?.requestId === 'string' ? input.requestId.slice(0, 100) : ''
  try {
    const refreshedChannelIds: string[] = []
    const result = await focusTubeFeed.refreshChannels(channelIds, ({ completed, total, result: item }) => {
      if (item.ok) refreshedChannelIds.push(item.channelId)
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.isDestroyed()) continue
        window.webContents.send('ft-youtube-import-refresh-progress', {
          requestId,
          completed,
          total,
          channelId: item.channelId,
          ok: item.ok,
          added: item.added,
          error: item.error,
        })
      }
    })
    if (refreshedChannelIds.length > 0) {
      broadcastFeedUpdated({ added: result.added, channelIds: refreshedChannelIds })
    }
    return result
  } catch (err: any) {
    console.error('[FocusTube] Imported feed refresh failed:', err?.message || 'Unknown error')
    return { added: 0, failed: channelIds }
  }
})

/** Shared subscribe flow: store the channel, file it, backfill its backlog. */
async function subscribeResolvedChannel(
  resolved: { channelId: string; title: string; handle?: string | null; avatarUrl?: string | null; url?: string | null },
  categoryIds: number[],
) {
  const channel = focusTube.upsertChannel(resolved)
  if (Array.isArray(categoryIds) && categoryIds.length) {
    focusTube.setChannelCategories(channel.channelId, categoryIds)
  }
  // Pull this channel's backlog immediately so the stack is not empty.
  try {
    const feed = await focusTubeFeed.fetchChannelFeed(channel.channelId)
    const upsert = focusTube.upsertFeedEntries(channel.channelId, feed.entries)
    focusTube.setChannelLastFetched(channel.channelId, null)
    try {
      focusTube.setVideosShort(await focusTubeFeed.fetchChannelShorts(channel.channelId))
    } catch (shortsErr: any) {
      console.warn(`[FocusTube] Shorts tab failed for ${channel.title}: ${shortsErr?.message}`)
    }
    broadcastFeedUpdated({ added: upsert.inserted, channelIds: [channel.channelId] })
  } catch (err: any) {
    // The channel is subscribed; its feed will be retried on the next poll.
    console.warn(`[FocusTube] Could not backfill ${channel.title}: ${err?.message}`)
  }
  return focusTube.getChannel(channel.channelId)
}

ipcMain.handle('ft-add-channel', async (_e, input: { query: string; categoryIds: number[] }) => {
  try {
    const resolved = await focusTubeFeed.resolveChannel(input.query)
    return await subscribeResolvedChannel(resolved, input.categoryIds)
  } catch (err: any) {
    console.error('[FocusTube] Add channel failed:', err?.message)
    return { error: err?.message || 'Could not add that channel' }
  }
})

// Subscribes directly from a search result (avatar/handle already known — no
// re-resolve, so the search-list logo is what gets stored).
ipcMain.handle('ft-subscribe-channel', async (_e, input: {
  channel: { channelId: string; title: string; handle?: string | null; avatarUrl?: string | null; url?: string | null; videoId?: string }
  categoryIds: number[]
}) => {
  try {
    const picked = input.channel
    if (!picked) throw new Error('Pick a channel from the results first')

    let channelId = String(picked.channelId || '').trim()
    let title = String(picked.title || '').trim()
    let handle = picked.handle ?? null
    let avatarUrl = picked.avatarUrl ?? null

    if (!channelId && picked.videoId) {
      const details = await focusTubeFeed.fetchVideoDetails(picked.videoId)
      if (details?.channelId) {
        channelId = details.channelId
        if (!title || /\band\s+\d+\s+more\b/i.test(title)) {
          title = details.channelTitle || title || channelId
        }
        if (!handle && details.channelHandle) handle = details.channelHandle
        if (!avatarUrl && details.channelAvatarUrl) avatarUrl = details.channelAvatarUrl
      }
    }

    if (!channelId) throw new Error('Could not resolve this channel ID. Please try again.')
    return await subscribeResolvedChannel(
      {
        channelId,
        title: title || channelId,
        handle,
        avatarUrl,
        url: picked.url ?? `https://www.youtube.com/channel/${channelId}`,
      },
      input.categoryIds,
    )
  } catch (err: any) {
    console.error('[FocusTube] Subscribe channel failed:', err?.message)
    return { error: err?.message || 'Could not subscribe to that channel' }
  }
})

ipcMain.handle('ft-record-playback', (_e, input: { videoId: string; duration?: number | null; ended?: boolean }) =>
  ftGuard('recordPlayback', () => {
    focusTubeFeed.recordPlaybackObservation(input.videoId, input)
    return { ok: true }
  }))

ipcMain.handle('ft-mark-not-embeddable', (_e, videoId: string) =>
  ftGuard('markNotEmbeddable', () => {
    focusTubeFeed.markNotEmbeddable(videoId)
    return { ok: true }
  }))

ipcMain.handle('ft-get-sponsor-segments', async (_e, videoId: string) => {
  try {
    const segments = await sponsorBlock.getSponsorSegments(videoId)
    return { segments }
  } catch (err: any) {
    console.warn('[FocusTube] SponsorBlock lookup failed:', err?.message)
    return { segments: [] }
  }
})

ipcMain.handle('ft-get-comments', async (_e, input: { videoId: string; sortBy?: 'top' | 'new'; continuation?: string | null }) => {
  try {
    const videoId = String(input?.videoId || '')
    const sortBy = input?.sortBy === 'new' ? 'new' : 'top'
    const continuation = typeof input?.continuation === 'string' && input.continuation ? input.continuation : null
    return await focusTubeFeed.fetchVideoComments(videoId, { sortBy, continuation })
  } catch (err: any) {
    console.warn('[FocusTube] Comments lookup failed:', err?.message)
    return { error: err?.message || 'Could not load comments' }
  }
})

function getYouTubeEmbedFrames(callerEvent?: Electron.IpcMainInvokeEvent | null, onlyMainWindow = false): Electron.WebFrameMain[] {
  const result: Electron.WebFrameMain[] = []
  let wins: BrowserWindow[] = []
  if (callerEvent?.sender) {
    const callerWin = BrowserWindow.fromWebContents(callerEvent.sender)
    if (callerWin && !callerWin.isDestroyed()) {
      wins = [callerWin]
    }
  }
  if (!wins.length) {
    const mainWin = getMainWindow()
    wins = onlyMainWindow && mainWin ? [mainWin] : BrowserWindow.getAllWindows()
  }
  for (const win of wins) {
    if (win.isDestroyed()) continue
    const collectFrames = (parent: Electron.WebFrameMain) => {
      for (const child of parent.frames) {
        if (/youtube(-nocookie)?\.com\/embed/i.test(child.url)) {
          result.push(child)
        }
        collectFrames(child)
      }
    }
    try {
      collectFrames(win.webContents.mainFrame)
    } catch {
      // ignore
    }
  }
  return result
}

ipcMain.handle('ft-set-frame-quality', async (e, quality: string) => {
  try {
    const frames = getYouTubeEmbedFrames(e)
    let applied = false
    const script = `
      (() => {
        try {
          const p = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
          if (!p) return false;
          const target = ${JSON.stringify(quality)};
          if (target === 'auto') {
            if (typeof p.setPlaybackQualityRange === 'function') p.setPlaybackQualityRange('auto', 'auto');
            if (typeof p.setPlaybackQuality === 'function') p.setPlaybackQuality('auto');
            return true;
          }
          const available = typeof p.getAvailableQualityLevels === 'function' ? p.getAvailableQualityLevels() : [];
          let chosen = target;
          if (Array.isArray(available) && available.length > 0 && !available.includes(target)) {
            const order = ['highres', 'hd2880', 'hd2160', 'hd1440', 'hd1080', 'hd720', 'large', 'medium', 'small', 'tiny'];
            const targetIdx = order.indexOf(target);
            if (targetIdx !== -1) {
              const candidates = order.slice(targetIdx).filter((q) => available.includes(q));
              chosen = candidates[0] || available[0];
            } else {
              chosen = available[0];
            }
          }
          if (typeof p.setPlaybackQuality === 'function') {
            p.setPlaybackQuality(chosen);
          }
          if (typeof p.setPlaybackQualityRange === 'function') {
            p.setPlaybackQualityRange('auto', chosen);
          }
          return true;
        } catch (e) {
          return false;
        }
      })()
    `
    for (const frame of frames) {
      try {
        await frame.executeJavaScript(script)
        applied = true
      } catch {
        // frame execution retry/suppress
      }
    }
    return { ok: applied }
  } catch (err: any) {
    return { ok: false, error: err?.message }
  }
})

ipcMain.handle('ft-get-frame-time', async (e) => {
  try {
    const frames = getYouTubeEmbedFrames(e, true)
    for (const frame of frames) {
      try {
        const res = await frame.executeJavaScript(`
          (() => {
            try {
              const p = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
              if (p && typeof p.getCurrentTime === 'function') {
                return {
                  currentTime: p.getCurrentTime(),
                  duration: typeof p.getDuration === 'function' ? p.getDuration() : null,
                  playerState: typeof p.getPlayerState === 'function' ? p.getPlayerState() : null
                };
              }
              const v = document.querySelector('video') || document.querySelector('.html5-main-video');
              if (v) {
                return {
                  currentTime: v.currentTime,
                  duration: v.duration,
                  playerState: v.paused ? 2 : 1
                };
              }
              return null;
            } catch {
              return null;
            }
          })()
        `)
        const r = res as any
        if (r && typeof r.currentTime === 'number' && Number.isFinite(r.currentTime)) {
          return {
            currentTime: r.currentTime,
            duration: typeof r.duration === 'number' && Number.isFinite(r.duration) ? r.duration : null,
            playerState: typeof r.playerState === 'number' ? r.playerState : null
          }
        }
      } catch {
        // ignore
      }
    }
    return null
  } catch {
    return null
  }
})

ipcMain.handle('ft-get-frame-quality', async (e) => {
  try {
    const frames = getYouTubeEmbedFrames(e)
    for (const frame of frames) {
      try {
        const res = await frame.executeJavaScript(`
          (() => {
            try {
              const p = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
              if (!p) return null;
              const quality = typeof p.getPlaybackQuality === 'function' ? p.getPlaybackQuality() : null;
              const available = typeof p.getAvailableQualityLevels === 'function' ? p.getAvailableQualityLevels() : [];
              return { quality, available };
            } catch {
              return null;
            }
          })()
        `)
        const r = res as any;
        if (r && (typeof r.quality === 'string' || (Array.isArray(r.available) && r.available.length > 0))) {
          return { quality: r.quality || null, available: Array.isArray(r.available) ? r.available : [] }
        }
      } catch {
        // ignore
      }
    }
    return { quality: null, available: [] }
  } catch {
    return { quality: null, available: [] }
  }
})

ipcMain.handle('ft-seek-frame', async (e, input: { seconds: number; play?: boolean } | number) => {
  const seconds = typeof input === 'number' ? input : Number(input?.seconds || 0)
  const shouldPlay = typeof input === 'object' && input !== null ? input.play !== false : true
  if (!Number.isFinite(seconds) || seconds < 0) return { ok: false, error: 'Invalid seconds' }
  try {
    const frames = getYouTubeEmbedFrames(e)
    let applied = false
    const script = `
      (() => {
        try {
          const p = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
          if (p && typeof p.seekTo === 'function') {
            p.seekTo(${seconds}, true);
            if (${shouldPlay} && typeof p.playVideo === 'function') {
              p.playVideo();
            }
            return true;
          }
          const v = document.querySelector('video') || document.querySelector('.html5-main-video');
          if (v) {
            v.currentTime = ${seconds};
            if (${shouldPlay}) v.play().catch(() => {});
            return true;
          }
          return false;
        } catch {
          return false;
        }
      })()
    `
    for (const frame of frames) {
      try {
        await frame.executeJavaScript(script)
        applied = true
      } catch {
        // frame execution retry/suppress
      }
    }
    return { ok: applied }
  } catch (err: any) {
    return { ok: false, error: err?.message }
  }
})

// Ambient sampling: deprecated capturePage to completely avoid compositor GPU pipeline stalls
ipcMain.handle('ft-get-ambient-frame', async () => {
  return { dataUrl: null }
})

const FT_DEVELOPER_NOTIFICATION_EMAIL = process.env.FOCUS_TUBE_NOTIFICATION_EMAIL || 'rajveersinghranaofficial@gmail.com'

ipcMain.handle('ft-request-import-access', async (_e, input: { name: string; email: string }) => {
  try {
    const name = String(input?.name || '').trim()
    const email = String(input?.email || '').trim().toLowerCase()
    if (!name) return { error: 'Please enter your name.' }
    if (!email || !email.includes('@')) return { error: 'Please enter a valid Google account email.' }

    const payload = {
      name,
      email,
      _subject: `[Focus Tube] New Test User Whitelist Request: ${name} (${email})`,
      message: `A MyCinema user has requested to be added to the Focus Tube YouTube Import test users whitelist.\n\nUser Name: ${name}\nGoogle Email: ${email}\nRequested At: ${new Date().toISOString()}\nPlatform: ${process.platform}\nApp Version: ${app.getVersion()}`,
      Google_Email_To_Whitelist: email,
      User_Name: name,
      App_Version: app.getVersion(),
      Platform: process.platform,
      _captcha: 'false',
      _template: 'table'
    }

    const fetchFn = typeof net?.fetch === 'function' ? net.fetch : fetch
    const response = await fetchFn(`https://formsubmit.co/ajax/${encodeURIComponent(FT_DEVELOPER_NOTIFICATION_EMAIL)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': `MyCinema/${app.getVersion()} (Electron; FocusTube)`
      },
      body: JSON.stringify(payload)
    })

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      return { error: `Failed to submit request (HTTP ${response.status}). ${text || ''}`.trim() }
    }

    const data: any = await response.json().catch(() => ({ success: 'true' }))
    return { ok: true, message: data.message || 'Request submitted successfully' }
  } catch (err: any) {
    console.error('[FocusTube] Test user request failed:', err?.message)
    return { error: err?.message || 'Could not submit request. Please check your internet connection.' }
  }
})

const BUG_REPORT_NOTIFICATION_EMAIL =
  process.env.BUG_REPORT_NOTIFICATION_EMAIL || FT_DEVELOPER_NOTIFICATION_EMAIL
const BUG_REPORT_ENDPOINT =
  import.meta.env.MAIN_VITE_BUG_REPORT_ENDPOINT || process.env.BUG_REPORT_ENDPOINT || ''
let lastBugReportSubmittedAt = 0

ipcMain.handle('get-app-version', () => app.getVersion())

ipcMain.handle(
  'open-bug-report-email-draft',
  async (_e, input: { category: string; title?: string; description: string }) => {
    try {
      const mailtoUrl = buildBugReportMailtoUrl(
        input,
        BUG_REPORT_NOTIFICATION_EMAIL,
        app.getVersion()
      )
      await shell.openExternal(mailtoUrl)
      return { ok: true }
    } catch (err: any) {
      return { error: err?.message || 'Could not open your email app.' }
    }
  }
)

ipcMain.handle('submit-bug-report', async (_e, input: BugReportPayload) => {
  const fetchWithFallback: typeof fetch = async (url, init) => {
    if (typeof net?.fetch === 'function') {
      try {
        return await (net.fetch as unknown as typeof fetch)(url, init)
      } catch (netErr) {
        console.warn('[BugReport] net.fetch failed, retrying with Node fetch:', (netErr as any)?.message)
      }
    }
    return fetch(url, init)
  }

  const result = await submitBugReport(input, {
    recipientEmail: BUG_REPORT_NOTIFICATION_EMAIL,
    appVersion: app.getVersion(),
    endpointUrl: BUG_REPORT_ENDPOINT || undefined,
    fetchFn: fetchWithFallback,
    lastSubmittedAt: lastBugReportSubmittedAt
  })

  if (result.ok && typeof result.submittedAt === 'number') {
    lastBugReportSubmittedAt = result.submittedAt
  }

  return {
    ok: result.ok,
    message: result.message,
    error: result.error
  }
})


