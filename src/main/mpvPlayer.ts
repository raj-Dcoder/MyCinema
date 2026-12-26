import { app, BrowserWindow, ipcMain, powerMonitor, screen } from 'electron'
import { ChildProcess, ChildProcessByStdio, execFile, spawn } from 'child_process'
import type { Writable } from 'stream'
import crypto from 'crypto'
import fs from 'fs'
import http from 'http'
import net from 'net'
import path from 'path'
import { is } from '@electron-toolkit/utils'
import {
  PIP_MIN_HEIGHT,
  PIP_MIN_WIDTH,
  clampPipBounds as clampPipBoundsToWorkArea,
  computeDefaultPipBounds,
  getMaxPipWidth,
  parseSavedPipBounds,
  serializePipBounds
} from './pipBounds'

export interface MpvPlayerDeps {
  getMainWindow: () => BrowserWindow | null
  preloadPath: string
  iconPath?: string
  isSafeFilePath: (filePath: string) => boolean
  getPreparedTorrentFile: (downloadId: string, fileIndex?: number) => Promise<any>
  resolveTorrentExternalAudio: (torrentUrl: string, trackIndex: string) => Promise<{ localPath: string } | null>
  parseRangeHeader: (rangeHeader: string, fileSize: number) => { start: number; end: number } | null
  getContentTypeForPath: (filePath: string) => string
  getTorrentStreamIdFromPath: (filePath: string) => string | null
  getTorrentStreamFileIndexFromPath: (filePath: string) => number | null
  getInitialResumeSeconds?: (video: any) => number
  onOverlayFocusChange?: (focused: boolean) => void
}

export interface MpvEnhancements {
  sharpness: boolean
  vibrance: boolean
  audioBoost: boolean
  audioBoostProfile: string
  audioBoostIntensity: string
}

const OBSERVED_PROPERTIES: Array<{ id: number; name: string }> = [
  { id: 1, name: 'time-pos' },
  { id: 2, name: 'duration' },
  { id: 3, name: 'pause' },
  { id: 4, name: 'eof-reached' },
  { id: 5, name: 'paused-for-cache' },
  { id: 6, name: 'track-list' },
  { id: 7, name: 'video-params' },
  { id: 8, name: 'hwdec-current' },
  { id: 9, name: 'aid' },
  { id: 10, name: 'sid' },
  { id: 11, name: 'volume' },
  { id: 12, name: 'mute' },
  { id: 13, name: 'speed' },
  { id: 14, name: 'estimated-vf-fps' },
  { id: 15, name: 'frame-drop-count' },
  { id: 16, name: 'decoder-frame-drop-count' },
  { id: 17, name: 'video-codec' },
  { id: 18, name: 'audio-codec-name' },
  { id: 19, name: 'core-idle' },
  { id: 20, name: 'vo-configured' }
]

const PROP_NAME_BY_ID = new Map(OBSERVED_PROPERTIES.map((p) => [p.id, p.name]))

/** Resolve the bundled mpv executable in dev, preview, and packaged builds. */
export function resolveMpvBinaryPath(): string | null {
  const candidates = !app.isPackaged
    ? [
        path.join(app.getAppPath(), 'resources', 'mpv', 'mpv.exe'),
        path.join(process.cwd(), 'resources', 'mpv', 'mpv.exe')
      ]
    : [
        path.join(process.resourcesPath, 'mpv', 'mpv.exe'),
        path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'mpv', 'mpv.exe')
      ]

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      // Try next candidate
    }
  }
  return null
}

export function isMpvAvailable(): boolean {
  return resolveMpvBinaryPath() !== null
}

function formatMpvGeometry(bounds: Electron.Rectangle): string {
  const w = Math.max(100, Math.round(bounds.width))
  const h = Math.max(60, Math.round(bounds.height))
  const x = Math.round(bounds.x)
  const y = Math.round(bounds.y)
  const xPart = x >= 0 ? `+${x}` : `${x}`
  const yPart = y >= 0 ? `+${y}` : `${y}`
  return `${w}x${h}${xPart}${yPart}`
}

export class MpvPlayerManager {
  private deps: MpvPlayerDeps
  private overlayWindow: BrowserWindow | null = null
  private pipAnchorWindow: BrowserWindow | null = null
  private mpvProcess: ChildProcess | null = null
  private ipcSocket: net.Socket | null = null
  private pipePath: string | null = null
  private httpServer: http.Server | null = null
  private httpPort: number | null = null
  private readonly httpToken = crypto.randomBytes(24).toString('hex')
  private currentVideo: any = null
  private activeStreamId: string | null = null
  private isMinimizedDock = false
  private isPipMode = false
  private isActiveSession = false
  private isDisposing = false
  private warmPromise: Promise<boolean> | null = null
  private isClosing = false
  private openEpoch = 0
  private mpvHasWindow = false
  private ipcBuffer = ''
  private nextRequestId = 1
  private commandQueue: Array<Record<string, any>> = []
  private mainWindowListeners: Array<{ event: string; fn: (...args: any[]) => void }> = []
  private focusDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private win32BindTimer: ReturnType<typeof setTimeout> | null = null
  private win32ChainBound = false
  private win32HelperExePath: string | null = null
  private win32HelperPromise: Promise<string | null> | null = null
  private win32SyncProc: ChildProcessByStdio<Writable, null, null> | null = null
  private cachedProps = new Map<string, any>()
  private cachedFileLoaded = false
  private activeLoadTarget: string | null = null
  private activeLoadAt = 0
  private inFlightLoad: { rawPath: string; promise: Promise<{ ok: boolean; error?: string }> } | null = null
  private sessionSeq = 0
  private lastGeometry = ''
  private savedPipBounds: Electron.Rectangle | null = null
  private pipBoundsLoaded = false
  private pipBoundsSaveTimer: ReturnType<typeof setTimeout> | null = null
  private suppressPipBoundsSync = false
  private pipTransitionQueue: Promise<boolean> = Promise.resolve(true)
  private pipEnteredAt = 0
  private wasMainFullscreenBeforePip = false
  private pipVerifyTimers: Array<ReturnType<typeof setTimeout>> = []
  private wakeRecoveryTimers: Array<ReturnType<typeof setTimeout>> = []
  private lastOverlayFocusAttemptAt = 0
  private systemListenersAttached = false
  private suppressOverlayAutoShow = false

  constructor(deps: MpvPlayerDeps) {
    this.deps = deps
    this.registerIpcHandlers()
    void this.ensureWin32HelperExe()
  }

  private async ensureHttpServer(): Promise<number> {
    if (this.httpServer && this.httpPort) {
      return this.httpPort
    }

    this.httpServer = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
        if (reqUrl.searchParams.get('token') !== this.httpToken) {
          res.writeHead(403)
          res.end('Forbidden')
          return
        }

        if (reqUrl.pathname === '/torrent') {
          const downloadId = reqUrl.searchParams.get('id')
          if (!downloadId) {
            res.writeHead(400)
            res.end('Missing id')
            return
          }
          const rawFile = reqUrl.searchParams.get('file')
          const fileIndex = rawFile !== null && rawFile !== '' ? parseInt(rawFile, 10) : undefined
          const file = await this.deps.getPreparedTorrentFile(
            downloadId,
            Number.isFinite(fileIndex) ? fileIndex : undefined
          )
          const fileSize = Number(file.length || 0)
          if (!fileSize) {
            res.writeHead(503)
            res.end('File not ready')
            return
          }

          const contentType = this.deps.getContentTypeForPath(file.path || file.name || '')
          const range = req.headers.range
          if (range) {
            const parsedRange = this.deps.parseRangeHeader(range, fileSize)
            if (!parsedRange) {
              res.writeHead(416, {
                'Content-Range': `bytes */${fileSize}`,
                'Accept-Ranges': 'bytes'
              })
              res.end()
              return
            }
            const { start, end } = parsedRange
            const chunkSize = end - start + 1
            const stream = file.createReadStream({ start, end })
            res.writeHead(206, {
              'Content-Range': `bytes ${start}-${end}/${fileSize}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': String(chunkSize),
              'Content-Type': contentType,
              'Cache-Control': 'no-cache'
            })
            res.on('close', () => {
              try { stream.destroy() } catch {}
            })
            stream.on('error', () => {
              try { res.destroy() } catch {}
            })
            stream.pipe(res)
            return
          }

          const stream = file.createReadStream()
          res.writeHead(200, {
            'Content-Length': String(fileSize),
            'Accept-Ranges': 'bytes',
            'Content-Type': contentType,
            'Cache-Control': 'no-cache'
          })
          res.on('close', () => {
            try { stream.destroy() } catch {}
          })
          stream.on('error', () => {
            try { res.destroy() } catch {}
          })
          stream.pipe(res)
          return
        }

        res.writeHead(404)
        res.end('Not found')
      } catch (err: any) {
        if (!res.headersSent) {
          res.writeHead(500)
          res.end(err?.message || 'Internal error')
        } else {
          try { res.destroy() } catch {}
        }
      }
    })

    await new Promise<void>((resolve, reject) => {
      this.httpServer!.once('error', reject)
      this.httpServer!.listen(0, '127.0.0.1', () => {
        const addr = this.httpServer?.address()
        if (addr && typeof addr === 'object') {
          this.httpPort = addr.port
          resolve()
        } else {
          reject(new Error('Failed to bind local mpv stream bridge'))
        }
      })
    })

    return this.httpPort!
  }

  private async resolvePlayableTarget(rawPath: string): Promise<string> {
    if (!rawPath) throw new Error('Missing video path')

    if (rawPath.startsWith('torrent://stream/')) {
      const torrentId = this.deps.getTorrentStreamIdFromPath(rawPath)
      if (!torrentId) throw new Error('Invalid torrent stream URL')
      const fileIndex = this.deps.getTorrentStreamFileIndexFromPath(rawPath)
      const port = await this.ensureHttpServer()
      const params = new URLSearchParams({
        id: torrentId,
        token: this.httpToken
      })
      if (fileIndex != null) {
        params.set('file', String(fileIndex))
      }
      return `http://127.0.0.1:${port}/torrent?${params.toString()}`
    }

    if (rawPath.startsWith('http://') || rawPath.startsWith('https://')) {
      return rawPath
    }

    let normalized = path.normalize(rawPath)
    if (!this.deps.isSafeFilePath(normalized)) {
      console.error(`[MPV] Forbidden media path: raw="${rawPath}" normalized="${normalized}"`)
      throw new Error(`Forbidden media path: ${normalized}`)
    }
    if (!fs.existsSync(normalized)) {
      if (normalized.toLowerCase().endsWith('.part') && fs.existsSync(normalized.slice(0, -5))) {
        normalized = normalized.slice(0, -5)
      } else if (fs.existsSync(normalized + '.part')) {
        normalized = normalized + '.part'
      }
    }
    if (!fs.existsSync(normalized)) {
      throw new Error(`Media file not found: ${normalized}`)
    }
    return normalized
  }

  private loadSavedPipBounds(): Electron.Rectangle | null {
    if (this.pipBoundsLoaded) return this.savedPipBounds
    this.pipBoundsLoaded = true
    try {
      const filePath = path.join(app.getPath('userData'), 'mpv-pip-bounds.json')
      if (fs.existsSync(filePath)) {
        const parsed = parseSavedPipBounds(fs.readFileSync(filePath, 'utf8'))
        if (parsed) {
          this.savedPipBounds = parsed
        }
      }
    } catch {
      // Ignore corrupt PiP bounds file
    }
    return this.savedPipBounds
  }

  private persistPipBounds(bounds: Electron.Rectangle | null, immediate = false): void {
    if (!bounds) return
    this.savedPipBounds = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height)
    }
    if (this.pipBoundsSaveTimer) {
      clearTimeout(this.pipBoundsSaveTimer)
      this.pipBoundsSaveTimer = null
    }
    const writeNow = () => {
      if (!this.savedPipBounds) return
      try {
        const filePath = path.join(app.getPath('userData'), 'mpv-pip-bounds.json')
        fs.mkdirSync(path.dirname(filePath), { recursive: true })
        fs.writeFileSync(filePath, serializePipBounds(this.savedPipBounds), 'utf8')
      } catch {
        // Ignore PiP bounds write failures
      }
    }
    if (immediate) {
      writeNow()
    } else {
      this.pipBoundsSaveTimer = setTimeout(() => {
        this.pipBoundsSaveTimer = null
        writeNow()
      }, 250)
    }
  }

  private getPipWorkArea(bounds?: Electron.Rectangle): Electron.Rectangle {
    const mainWin = this.deps.getMainWindow()
    const display = bounds
      ? screen.getDisplayMatching({
          x: Math.round(bounds.x),
          y: Math.round(bounds.y),
          width: Math.max(1, Math.round(bounds.width)),
          height: Math.max(1, Math.round(bounds.height))
        })
      : (mainWin && !mainWin.isDestroyed() && !mainWin.isMinimized()
          ? screen.getDisplayMatching(mainWin.getBounds())
          : (this.overlayWindow && !this.overlayWindow.isDestroyed()
              ? screen.getDisplayMatching(this.overlayWindow.getBounds())
              : screen.getPrimaryDisplay()))
    return (display || screen.getPrimaryDisplay()).workArea
  }

  private clampPipBounds(bounds: Electron.Rectangle): Electron.Rectangle {
    const wa = this.getPipWorkArea(bounds)
    return clampPipBoundsToWorkArea(bounds, wa)
  }

  private applyLivePipBounds(nextBounds: { x: number; y: number; width: number; height: number }, immediate = false): void {
    const overlayWin = this.overlayWindow
    if (!this.isPipMode || !overlayWin || overlayWin.isDestroyed()) return
    const clamped = this.clampPipBounds({
      x: Number(nextBounds?.x) || 0,
      y: Number(nextBounds?.y) || 0,
      width: Number(nextBounds?.width) || 340,
      height: Number(nextBounds?.height) || 191
    })
    this.persistPipBounds(clamped, immediate)
    this.suppressPipBoundsSync = true
    try {
      overlayWin.setBounds(clamped)
    } finally {
      this.suppressPipBoundsSync = false
    }
    this.syncMpvBoundsViaWin32(true)
    if (!this.win32SyncProc) {
      const phys = this.toPhysicalMpvRect(clamped)
      const geom = formatMpvGeometry(phys)
      if (geom !== this.lastGeometry) {
        this.lastGeometry = geom
        void this.sendMpvCommand(['set_property', 'geometry', geom])
      }
    }
  }

  private computeTargetBounds(): Electron.Rectangle | null {
    const mainWin = this.deps.getMainWindow()
    if (!mainWin || mainWin.isDestroyed()) return null
    if (this.isPipMode) {
      const saved = this.loadSavedPipBounds()
      if (saved) {
        return this.clampPipBounds(saved)
      }
      const wa = this.getPipWorkArea()
      return computeDefaultPipBounds(wa)
    }
    const display = screen.getDisplayMatching(mainWin.getBounds())
    const base = mainWin.isFullScreen() ? mainWin.getBounds() : display.bounds
    if (!this.isMinimizedDock) return base

    const dockWidth = Math.max(240, Math.min(380, base.width - 32))
    const dockHeight = Math.round((dockWidth * 9) / 16)
    return {
      x: base.x + base.width - dockWidth - 16,
      y: base.y + base.height - dockHeight - 16,
      width: dockWidth,
      height: dockHeight
    }
  }

  private toPhysicalMpvRect(bounds: Electron.Rectangle): Electron.Rectangle {
    return this.toPhysicalRect(bounds)
  }

  private toPhysicalRect(bounds: Electron.Rectangle): Electron.Rectangle {
    const refWin = this.isPipMode && this.overlayWindow && !this.overlayWindow.isDestroyed()
      ? this.overlayWindow
      : this.deps.getMainWindow()
    if (process.platform === 'win32' && refWin && !refWin.isDestroyed() && !refWin.isMinimized()) {
      try {
        return screen.dipToScreenRect(refWin, bounds)
      } catch {
        // Fallback to display scale factor
      }
    }
    if (process.platform === 'win32') {
      try {
        const display = screen.getDisplayMatching(bounds)
        const sf = display.scaleFactor || 1
        return {
          x: Math.round(bounds.x * sf),
          y: Math.round(bounds.y * sf),
          width: Math.round(bounds.width * sf),
          height: Math.round(bounds.height * sf)
        }
      } catch {
        // Fallback to raw bounds
      }
    }
    return bounds
  }

  private focusOverlaySafely(): void {
    const overlayWin = this.overlayWindow
    if (!overlayWin || overlayWin.isDestroyed() || !overlayWin.isVisible()) return
    const now = Date.now()
    if (now - this.lastOverlayFocusAttemptAt < 300) return
    this.lastOverlayFocusAttemptAt = now
    try {
      overlayWin.moveTop()
      overlayWin.focus()
    } catch {
      // Ignore transient focus errors
    }
  }

  private ensureOverlayAboveMpv(): void {
    if (!this.isActiveSession) return
    if (this.isPipMode) {
      if (this.overlayWindow && !this.overlayWindow.isDestroyed() && this.overlayWindow.isVisible()) {
        this.overlayWindow.setAlwaysOnTop(true, 'screen-saver')
        this.overlayWindow.moveTop()
      }
      this.syncMpvBoundsViaWin32(true)
      return
    }
    const mainWin = this.deps.getMainWindow()
    if (!mainWin || mainWin.isDestroyed() || mainWin.isMinimized() || !mainWin.isVisible()) return
    const appFocused = mainWin.isFocused() || Boolean(this.overlayWindow && !this.overlayWindow.isDestroyed() && this.overlayWindow.isFocused())
    if (appFocused && this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      if (!this.overlayWindow.isVisible()) this.overlayWindow.showInactive()
      this.focusOverlaySafely()
    }
  }

  private syncWindowZOrder = (): void => {
    if (!this.isActiveSession || this.isPipMode) return
    if (this.focusDebounceTimer) {
      clearTimeout(this.focusDebounceTimer)
    }
    this.focusDebounceTimer = setTimeout(() => {
      this.focusDebounceTimer = null
      const mainWin = this.deps.getMainWindow()
      if (!mainWin || mainWin.isDestroyed()) return
      if (mainWin.isMinimized() || !mainWin.isVisible()) return

      const overlayFocused = Boolean(this.overlayWindow && !this.overlayWindow.isDestroyed() && this.overlayWindow.isFocused())
      const mainFocused = mainWin.isFocused()
      const appFocused = mainFocused || overlayFocused
      if (this.overlayWindow && !this.overlayWindow.isDestroyed() && appFocused) {
        if (!this.overlayWindow.isVisible()) {
          this.overlayWindow.showInactive()
        }
        this.overlayWindow.moveTop()
        if (mainFocused && !overlayFocused) {
          this.focusOverlaySafely()
        }
      }
      this.syncMpvBoundsViaWin32(false)
      void this.sendMpvCommand(['set_property', 'ontop', false])
    }, 80)
  }

  private readNativeHwndDecimal(win: BrowserWindow): string | null {
    try {
      const buf = win.getNativeWindowHandle()
      if (buf.length >= 8) return buf.readBigUInt64LE(0).toString()
      if (buf.length >= 4) return buf.readUInt32LE(0).toString()
    } catch {
      // Ignore native handle read errors
    }
    return null
  }

  private ensureWin32HelperExe(): Promise<string | null> {
    if (process.platform !== 'win32') return Promise.resolve(null)
    if (this.win32HelperExePath && fs.existsSync(this.win32HelperExePath)) {
      return Promise.resolve(this.win32HelperExePath)
    }
    if (this.win32HelperPromise) return this.win32HelperPromise

    this.win32HelperPromise = (async () => {
      try {
        const userDataDir = app.getPath('userData')
        const exePath = path.join(userDataDir, 'mpv-win32-bind-v25.exe')
        if (fs.existsSync(exePath)) {
          this.win32HelperExePath = exePath
          return exePath
        }
        const winDir = process.env.WINDIR || 'C:\\Windows'
        const cscPath = path.join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
        if (!fs.existsSync(cscPath)) return null

        fs.mkdirSync(userDataDir, { recursive: true })
        const csPath = path.join(userDataDir, 'mpv-win32-bind-v25.cs')
        const csSource = `
using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
class Program {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int awareness);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT pt);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetWindowLongPtr(IntPtr h, int idx);
  [DllImport("user32.dll")] static extern IntPtr SetWindowLongPtr(IntPtr h, int idx, IntPtr val);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int h2, uint flags);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("gdi32.dll")] static extern IntPtr CreateRoundRectRgn(int x1, int y1, int x2, int y2, int cx, int cy);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr hObj);
  [DllImport("user32.dll")] static extern int SetWindowRgn(IntPtr h, IntPtr rgn, bool redraw);
  [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int attrValue, int attrSize);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
  const long WS_THICKFRAME = 0x00040000L;
  const long WS_MINIMIZEBOX = 0x00020000L;
  const long WS_MAXIMIZEBOX = 0x00010000L;
  const long WS_EX_TOOLWINDOW = 0x00000080L;
  const long WS_EX_APPWINDOW = 0x00040000L;
  const long WS_EX_TRANSPARENT = 0x00000020L;
  const long WS_EX_LAYERED = 0x00080000L;
  const uint SWP_NOSIZE = 0x0001;
  const uint SWP_NOMOVE = 0x0002;
  const uint SWP_NOZORDER = 0x0004;
  const uint SWP_NOACTIVATE = 0x0010;
  const uint SWP_FRAMECHANGED = 0x0020;
  const uint SWP_SHOWWINDOW = 0x0040;
  const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
  const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
  const int DWMWA_BORDER_COLOR = 34;
  const int DWMWCP_DONOTROUND = 1;
  const int DWMWCP_ROUND = 2;
  const uint DWMWA_COLOR_NONE = 0xFFFFFFFE;
  const uint DWMWA_COLOR_DEFAULT = 0xFFFFFFFF;
  const uint PIP_BORDER_COLOR = 0x00383838;
  [ComImport, Guid("56FDF342-FD6D-11d0-958A-006097C9A090"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ITaskbarList {
    void HrInit();
    void AddTab(IntPtr hwnd);
    void DeleteTab(IntPtr hwnd);
    void ActivateTab(IntPtr hwnd);
    void SetActiveAlt(IntPtr hwnd);
  }
  [ComImport, Guid("602D4995-B13A-429b-A66E-1935E44F4317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ITaskbarList2 {
    void HrInit();
    void AddTab(IntPtr hwnd);
    void DeleteTab(IntPtr hwnd);
    void ActivateTab(IntPtr hwnd);
    void SetActiveAlt(IntPtr hwnd);
    void MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fFullscreen);
  }
  static void EnablePerMonitorDpi() {
    try { SetProcessDpiAwarenessContext((IntPtr)(-4)); return; } catch {}
    try { SetProcessDpiAwareness(2); } catch {}
  }
  static void UpdateTaskbar(IntPtr hwnd, bool show) {
    if (hwnd == IntPtr.Zero) return;
    try {
      Type t = Type.GetTypeFromCLSID(new Guid("56FDF344-FD6D-11d0-958A-006097C9A090"));
      if (t == null) return;
      ITaskbarList tb = (ITaskbarList)Activator.CreateInstance(t);
      tb.HrInit();
      if (show) tb.AddTab(hwnd);
      else tb.DeleteTab(hwnd);
    } catch {}
  }
  static void MarkFullscreen(IntPtr hwnd, bool isFullscreen) {
    if (hwnd == IntPtr.Zero) return;
    try {
      Type t = Type.GetTypeFromCLSID(new Guid("56FDF344-FD6D-11d0-958A-006097C9A090"));
      if (t == null) return;
      ITaskbarList2 tb = (ITaskbarList2)Activator.CreateInstance(t);
      tb.HrInit();
      tb.MarkFullscreenWindow(hwnd, isFullscreen);
    } catch {}
  }
  static int SetCornerRounding(IntPtr h, int pref) {
    try { return DwmSetWindowAttribute(h, DWMWA_WINDOW_CORNER_PREFERENCE, ref pref, 4); } catch { return -1; }
  }
  static int GetCornerRounding(IntPtr h) {
    try {
      int pref = 0;
      return DwmGetWindowAttribute(h, DWMWA_WINDOW_CORNER_PREFERENCE, out pref, 4) == 0 ? pref : -1;
    } catch { return -1; }
  }
  static void SetBorderColor(IntPtr h, uint colorRef) {
    try {
      int val = unchecked((int)colorRef);
      DwmSetWindowAttribute(h, DWMWA_BORDER_COLOR, ref val, 4);
    } catch {}
  }
  static void SetDarkFrame(IntPtr h, bool dark) {
    try {
      int val = dark ? 1 : 0;
      DwmSetWindowAttribute(h, DWMWA_USE_IMMERSIVE_DARK_MODE, ref val, 4);
    } catch {}
  }
  static void ApplyStyle(IntPtr h, long add, long remove) {
    if (h == IntPtr.Zero) return;
    long cur = GetWindowLongPtr(h, -16).ToInt64();
    long next = (cur | add) & ~remove;
    if (cur == next) return;
    SetWindowLongPtr(h, -16, (IntPtr)next);
    SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
  }
  static void ApplyExStyle(IntPtr h, long add, long remove) {
    if (h == IntPtr.Zero) return;
    long cur = GetWindowLongPtr(h, -20).ToInt64();
    long next = (cur | add) & ~remove;
    if (cur == next) return;
    SetWindowLongPtr(h, -20, (IntPtr)next);
    SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
  }
  static IntPtr FindMpv(uint mpvPid) {
    IntPtr fallback = IntPtr.Zero;
    IntPtr exact = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint pid = 0; GetWindowThreadProcessId(h, out pid);
      if (pid != mpvPid) return true;
      StringBuilder cls = new StringBuilder(64);
      GetClassName(h, cls, 64);
      StringBuilder title = new StringBuilder(128);
      GetWindowText(h, title, 128);
      string c = cls.ToString();
      string t = title.ToString();
      if (c == "mpv" || t == "MyCinema Video") { exact = h; return false; }
      if (IsWindowVisible(h) && fallback == IntPtr.Zero) fallback = h;
      return true;
    }, IntPtr.Zero);
    return exact != IntPtr.Zero ? exact : fallback;
  }
  static IntPtr s_lastRgnMpv = IntPtr.Zero;
  static int s_lastRgnW = 0;
  static int s_lastRgnH = 0;
  static int s_lastRgnDia = 0;
  static void ClearRoundedRegion(IntPtr mpv) {
    if (mpv == IntPtr.Zero) return;
    if (s_lastRgnMpv != mpv && s_lastRgnW == 0 && s_lastRgnH == 0) return;
    SetWindowRgn(mpv, IntPtr.Zero, true);
    s_lastRgnMpv = IntPtr.Zero;
    s_lastRgnW = 0;
    s_lastRgnH = 0;
    s_lastRgnDia = 0;
  }
  static void ApplyRoundedRegion(IntPtr mpv, IntPtr oH, int mpvW, int mpvH) {
    if (mpv == IntPtr.Zero || mpvW <= 0 || mpvH <= 0) return;
    uint dpi = 96;
    try { if (oH != IntPtr.Zero) dpi = GetDpiForWindow(oH); } catch {}
    if (dpi == 0) dpi = 96;
    int radius = (int)Math.Round(8.0 * dpi / 96.0);
    int dia = radius * 2 + 2;
    if (s_lastRgnMpv == mpv && s_lastRgnW == mpvW && s_lastRgnH == mpvH && s_lastRgnDia == dia) return;
    IntPtr rgn = CreateRoundRectRgn(0, 0, mpvW + 1, mpvH + 1, dia, dia);
    if (rgn != IntPtr.Zero) {
      if (SetWindowRgn(mpv, rgn, true) == 0) {
        DeleteObject(rgn);
      } else {
        s_lastRgnMpv = mpv;
        s_lastRgnW = mpvW;
        s_lastRgnH = mpvH;
        s_lastRgnDia = dia;
      }
    }
  }
  static void EnsurePipDwmStyle(IntPtr mpv, IntPtr oH, int w, int h) {
    if (GetCornerRounding(mpv) != DWMWCP_ROUND) {
      int hr = SetCornerRounding(mpv, DWMWCP_ROUND);
      SetDarkFrame(mpv, true);
      SetBorderColor(mpv, PIP_BORDER_COLOR);
      if (hr == 0) {
        ClearRoundedRegion(mpv);
      } else {
        ApplyRoundedRegion(mpv, oH, w, h);
      }
    } else {
      ClearRoundedRegion(mpv);
    }
    if (oH != IntPtr.Zero && GetCornerRounding(oH) != DWMWCP_DONOTROUND) {
      SetCornerRounding(oH, DWMWCP_DONOTROUND);
      SetBorderColor(oH, DWMWA_COLOR_NONE);
    }
  }
  static void SyncRectToOverlay(IntPtr mpv, IntPtr oH, bool ensureOverlayTopmost) {
    SyncRectToOverlay(mpv, oH, ensureOverlayTopmost, IntPtr.Zero);
  }
  static void SyncRectToOverlay(IntPtr mpv, IntPtr oH, bool ensureOverlayTopmost, IntPtr mH) {
    if (mpv == IntPtr.Zero || oH == IntPtr.Zero) return;
    RECT cr;
    if (!GetClientRect(oH, out cr)) return;
    POINT pt = new POINT { X = 0, Y = 0 };
    if (!ClientToScreen(oH, ref pt)) return;
    int w = cr.Right - cr.Left;
    int h = cr.Bottom - cr.Top;
    if (w <= 0 || h <= 0) return;
    if (ensureOverlayTopmost) {
      EnsurePipDwmStyle(mpv, oH, w, h);
      // Guarantee both mpv and oH have WS_EX_TOPMOST, with oH strictly above mpv
      if ((GetWindowLongPtr(mpv, -20).ToInt64() & 0x8L) == 0) {
        SetWindowLongPtr(oH, -8, IntPtr.Zero);
        SetWindowPos(mpv, (IntPtr)(-1), pt.X, pt.Y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        SetWindowPos(oH, (IntPtr)(-1), 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
        SetWindowLongPtr(oH, -8, mpv);
      } else {
        SetWindowPos(mpv, (IntPtr)(-1), pt.X, pt.Y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        SetWindowPos(oH, (IntPtr)(-1), 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
      }
    } else {
      ClearRoundedRegion(mpv);
      if (GetCornerRounding(mpv) != DWMWCP_DONOTROUND) {
        SetCornerRounding(mpv, DWMWCP_DONOTROUND);
        SetBorderColor(mpv, DWMWA_COLOR_DEFAULT);
      }
      if (GetCornerRounding(oH) != DWMWCP_DONOTROUND) {
        SetCornerRounding(oH, DWMWCP_DONOTROUND);
      }
      SetWindowPos(oH, (IntPtr)0, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
      SetWindowPos(mpv, oH, pt.X, pt.Y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
      // Push mainWindow behind mpv so the fullscreen opaque surface cannot cover the video
      if (mH != IntPtr.Zero) {
        SetWindowPos(mH, mpv, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
      }
    }
  }
  [STAThread]
  static int Main(string[] args) {
    EnablePerMonitorDpi();
    if (args.Length >= 1 && args[0] == "--daemon") {
      string line;
      while ((line = Console.In.ReadLine()) != null) {
        string[] parts = line.Trim().Split(' ');
        if (parts.Length >= 4 && parts[0] == "sync") {
          uint dPid; long dOH; int dTm;
          if (uint.TryParse(parts[1], out dPid) && long.TryParse(parts[2], out dOH) && int.TryParse(parts[3], out dTm)) {
            IntPtr dMpv = FindMpv(dPid);
            if (dMpv != IntPtr.Zero && dOH > 0) {
              long dMH = 0;
              if (parts.Length >= 5) long.TryParse(parts[4], out dMH);
              SyncRectToOverlay(dMpv, (IntPtr)dOH, dTm != 0, dMH > 0 ? (IntPtr)dMH : IntPtr.Zero);
            }
          }
        }
      }
      return 0;
    }
    if (args.Length < 3) return 2;
    uint mpvPid = uint.Parse(args[0]);
    long mH = long.Parse(args[1]);
    long oH = long.Parse(args[2]);
    string mode = args.Length >= 4 ? args[3] : "bind";
    IntPtr mpv = FindMpv(mpvPid);
    if (mpv == IntPtr.Zero) { Console.WriteLine("NOT_FOUND"); return 1; }
    if (mode == "hide") {
      if (oH > 0) {
        MarkFullscreen((IntPtr)oH, false);
        SetCornerRounding((IntPtr)oH, DWMWCP_DONOTROUND);
        ApplyExStyle((IntPtr)oH, WS_EX_TOOLWINDOW, WS_EX_APPWINDOW);
        if (mH > 0) SetWindowLongPtr((IntPtr)oH, -8, (IntPtr)mH);
      }
      MarkFullscreen(mpv, false);
      ClearRoundedRegion(mpv);
      ApplyStyle(mpv, 0, WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX);
      SetCornerRounding(mpv, DWMWCP_DONOTROUND);
      SetBorderColor(mpv, DWMWA_COLOR_DEFAULT);
      if (mH > 0) SetWindowLongPtr(mpv, -8, (IntPtr)mH);
      ShowWindow(mpv, 0);
      Console.WriteLine("HIDDEN:" + mpv.ToInt64());
      return 0;
    }
    if (mode == "detach") {
      MarkFullscreen(mpv, false);
      ApplyExStyle(mpv, WS_EX_TOOLWINDOW, WS_EX_APPWINDOW);
      SetWindowLongPtr(mpv, -8, IntPtr.Zero);
      UpdateTaskbar(mpv, false);
      if (oH > 0) {
        MarkFullscreen((IntPtr)oH, false);
        ApplyExStyle((IntPtr)oH, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW);
        SetCornerRounding((IntPtr)oH, DWMWCP_DONOTROUND);
        SetBorderColor((IntPtr)oH, DWMWA_COLOR_NONE);
        SetWindowLongPtr((IntPtr)oH, -8, mpv);
        UpdateTaskbar((IntPtr)oH, true);
        SetForegroundWindow((IntPtr)oH);
      }
      Console.WriteLine("BOUND:" + mpv.ToInt64());
      return 0;
    }
    if (mode == "pip" || mH == 0) {
      MarkFullscreen(mpv, false);
      if (oH > 0) MarkFullscreen((IntPtr)oH, false);
      if (mH > 0) MarkFullscreen((IntPtr)mH, false);
      ShowWindow(mpv, 4);
      ApplyStyle(mpv, 0, WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX);
      ApplyExStyle(mpv, WS_EX_TOOLWINDOW, WS_EX_APPWINDOW | WS_EX_TRANSPARENT | WS_EX_LAYERED);
      SetWindowLongPtr(mpv, -8, IntPtr.Zero);
      ShowWindow(mpv, 4);
      UpdateTaskbar(mpv, false);
      if (oH > 0) {
        SetWindowLongPtr((IntPtr)oH, -8, IntPtr.Zero);
        SetWindowPos(mpv, (IntPtr)(-1), 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
        ApplyExStyle((IntPtr)oH, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW);
        SetCornerRounding((IntPtr)oH, DWMWCP_DONOTROUND);
        SetBorderColor((IntPtr)oH, DWMWA_COLOR_NONE);
        SetWindowPos((IntPtr)oH, (IntPtr)(-1), 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
        SetWindowLongPtr((IntPtr)oH, -8, mpv);
        int hr = SetCornerRounding(mpv, DWMWCP_ROUND);
        SetDarkFrame(mpv, true);
        SetBorderColor(mpv, PIP_BORDER_COLOR);
        if (hr == 0) ClearRoundedRegion(mpv);
        SyncRectToOverlay(mpv, (IntPtr)oH, true);
        UpdateTaskbar((IntPtr)oH, true);
        SetForegroundWindow((IntPtr)oH);
      } else {
        SetCornerRounding(mpv, DWMWCP_ROUND);
        SetDarkFrame(mpv, true);
        SetBorderColor(mpv, PIP_BORDER_COLOR);
        SetWindowPos(mpv, (IntPtr)(-1), 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
      }
    } else {
      ShowWindow(mpv, 4);
      ApplyStyle(mpv, 0, WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX);
      ApplyExStyle(mpv, 0, WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT | WS_EX_LAYERED);
      ClearRoundedRegion(mpv);
      ApplyStyle(mpv, 0, WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX);
      SetCornerRounding(mpv, DWMWCP_DONOTROUND);
      SetBorderColor(mpv, DWMWA_COLOR_DEFAULT);
      if (mH > 0) SetWindowLongPtr(mpv, -8, (IntPtr)mH);
      ShowWindow(mpv, 4);
      if (oH > 0) {
        SetCornerRounding((IntPtr)oH, DWMWCP_DONOTROUND);
        SetWindowLongPtr((IntPtr)oH, -8, IntPtr.Zero);
        ApplyExStyle((IntPtr)oH, WS_EX_TOOLWINDOW, WS_EX_APPWINDOW);
        SyncRectToOverlay(mpv, (IntPtr)oH, false, mH > 0 ? (IntPtr)mH : IntPtr.Zero);
        SetForegroundWindow((IntPtr)oH);
        MarkFullscreen((IntPtr)mH, true);
        MarkFullscreen(mpv, true);
        MarkFullscreen((IntPtr)oH, true);
      } else {
        SetWindowPos(mpv, (IntPtr)0, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
        MarkFullscreen((IntPtr)mH, true);
        MarkFullscreen(mpv, true);
      }
      Console.WriteLine("BOUND_OWNER:" + GetWindow(mpv, 4).ToInt64());
    }
    Console.WriteLine("BOUND:" + mpv.ToInt64());
    return 0;
  }
}
`
        fs.writeFileSync(csPath, csSource, 'utf8')
        await new Promise<void>((resolve, reject) => {
          execFile(
            cscPath,
            ['/nologo', '/optimize+', `/out:${exePath}`, csPath],
            { timeout: 15000, windowsHide: true },
            (err) => (err ? reject(err) : resolve())
          )
        })
        if (fs.existsSync(exePath)) {
          this.win32HelperExePath = exePath
          return exePath
        }
      } catch (err: any) {
        console.warn('[MPV] Win32 helper compile skipped:', err?.message || err)
      }
      return null
    })()

    return this.win32HelperPromise
  }

  private scheduleWin32OwnershipBind(mpvPid: number, sessionId: number, attempt = 0): void {
    if (process.platform !== 'win32') return
    if (this.win32BindTimer) {
      clearTimeout(this.win32BindTimer)
      this.win32BindTimer = null
    }

    const delays = this.win32HelperExePath
      ? (this.ipcSocket ? [0, 25, 60, 120, 220, 400] : [15, 45, 90, 160, 300, 550])
      : [140, 260, 450, 750, 1200]
    const delay = delays[Math.min(attempt, delays.length - 1)]

    this.win32BindTimer = setTimeout(() => {
      this.win32BindTimer = null
      if (this.isClosing || !this.isActiveSession || sessionId !== this.sessionSeq || this.win32ChainBound) return

      const mainWin = this.deps.getMainWindow()
      const overlayWin = this.overlayWindow
      if (!mainWin || mainWin.isDestroyed() || !overlayWin || overlayWin.isDestroyed()) {
        if (attempt < 7) this.scheduleWin32OwnershipBind(mpvPid, sessionId, attempt + 1)
        return
      }

      const mainHwnd = this.readNativeHwndDecimal(mainWin)
      const overlayHwnd = this.readNativeHwndDecimal(overlayWin)
      if (!mainHwnd || !overlayHwnd) return

      const onBindResult = (err: any, stdout?: string) => {
        if (this.isClosing || !this.isActiveSession || sessionId !== this.sessionSeq) return
        const out = (stdout || '').trim()
        if (!err && out.includes('BOUND:')) {
          this.win32ChainBound = true
          if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
            if (this.isPipMode) {
              this.overlayWindow.setAlwaysOnTop(true, 'screen-saver')
            }
            if (this.overlayWindow.isVisible()) {
              this.overlayWindow.moveTop()
              this.overlayWindow.focus()
            }
          }
          void this.sendMpvCommand(['set_property', 'ontop', false])
          this.syncWindowBounds()
          setTimeout(() => {
            if (this.isActiveSession && !this.isPipMode && !this.isClosing) {
              this.syncWindowBounds()
            }
          }, 120)
          this.sendToOverlay('mpv-event', { type: 'win32-chain-bound' })
          console.log(`[MPV] Win32 ownership bound (${out})`)
          return
        }
        if (attempt < 7) {
          this.scheduleWin32OwnershipBind(mpvPid, sessionId, attempt + 1)
        } else {
          console.warn('[MPV] Win32 ownership bind skipped, using fallback z-order:', err?.message || out)
        }
      }

      if (this.win32HelperExePath && fs.existsSync(this.win32HelperExePath)) {
        execFile(
          this.win32HelperExePath,
          [String(mpvPid), mainHwnd, overlayHwnd, 'bind'],
          { encoding: 'utf8', timeout: 3000, windowsHide: true },
          onBindResult
        )
        return
      }

      const psScript = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class MyCinemaMpvWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr SetWindowLongPtr(IntPtr h, int idx, IntPtr val);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int h2, uint flags);
  public static string Bind(uint mpvPid, long mH, long oH) {
    IntPtr mpv = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      uint pid = 0; GetWindowThreadProcessId(h, out pid);
      if (pid == mpvPid) { mpv = h; return false; }
      return true;
    }, IntPtr.Zero);
    if (mpv == IntPtr.Zero) return "NOT_FOUND";
    SetWindowLongPtr(mpv, -8, (IntPtr)mH);
    SetWindowPos(mpv, (IntPtr)(-2), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
    SetWindowLongPtr((IntPtr)oH, -8, mpv);
    SetWindowPos((IntPtr)oH, (IntPtr)0, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
    return "BOUND:" + mpv.ToInt64();
  }
}
"@
[MyCinemaMpvWin]::Bind(${mpvPid}, ${mainHwnd}, ${overlayHwnd})
`
      execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], { encoding: 'utf8', timeout: 12000, windowsHide: true }, onBindResult)
    }, delay)
  }

  private syncWindowBounds = (): void => {
    if (!this.isActiveSession) return
    // In PiP mode, bounds are owned exclusively by overlayWindow drag/resize and
    // savedPipBounds — never let mainWin minimize/move/resize events overwrite PiP.
    if (this.isPipMode) return
    const mainWin = this.deps.getMainWindow()
    if (!mainWin || mainWin.isDestroyed()) return

    if (mainWin.isMinimized() || !mainWin.isVisible()) {
      if (this.overlayWindow && !this.overlayWindow.isDestroyed() && this.overlayWindow.isVisible()) {
        this.overlayWindow.hide()
      }
      void this.sendMpvCommand(['set_property', 'ontop', false])
      void this.sendMpvCommand(['set_property', 'window-minimized', true])
      return
    }

    const bounds = this.computeTargetBounds()
    if (!bounds) return
    const physBounds = this.toPhysicalRect(bounds)

    void this.sendMpvCommand(['set_property', 'window-minimized', false])
    const geom = formatMpvGeometry(physBounds)
    if (geom !== this.lastGeometry) {
      this.lastGeometry = geom
      void this.sendMpvCommand(['set_property', 'geometry', geom])
    }

    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      if (!this.overlayWindow.isVisible()) this.overlayWindow.showInactive()
      this.overlayWindow.setBounds(bounds)
    }
    this.syncMpvBoundsViaWin32(false)
    this.syncWindowZOrder()
  }

  private clearWakeRecoveryTimers(): void {
    while (this.wakeRecoveryTimers.length > 0) {
      const t = this.wakeRecoveryTimers.pop()
      if (t) clearTimeout(t)
    }
  }

  private recoverOverlayStackAfterWake = (reason: string): void => {
    if (!this.isActiveSession || this.isClosing || this.isDisposing) return
    this.clearWakeRecoveryTimers()
    console.log(`[MPV] Recovering overlay/z-order after ${reason}`)

    const runPass = (rebindChain: boolean) => {
      if (!this.isActiveSession || this.isClosing || this.isDisposing) return
      if (this.isPipMode) {
        this.ensureOverlayAboveMpv()
        return
      }
      const mainWin = this.deps.getMainWindow()
      if (!mainWin || mainWin.isDestroyed() || mainWin.isMinimized() || !mainWin.isVisible()) return

      this.syncWindowBounds()
      this.ensureOverlayAboveMpv()

      if (rebindChain && this.mpvProcess?.pid && this.overlayWindow && !this.overlayWindow.isDestroyed()) {
        const mH = this.readNativeHwndDecimal(mainWin)
        const oH = this.readNativeHwndDecimal(this.overlayWindow)
        if (mH && oH) {
          void this.runWin32ModeBind(this.mpvProcess.pid, mH, oH, 'bind').then((ok) => {
            if (ok && this.isActiveSession && !this.isPipMode && !this.isClosing) {
              this.syncWindowBounds()
              this.ensureOverlayAboveMpv()
            }
          })
        }
      }
    }

    runPass(true)
    for (const delay of [180, 550]) {
      this.wakeRecoveryTimers.push(setTimeout(() => runPass(false), delay))
    }
  }

  private onSystemResume = (): void => {
    this.recoverOverlayStackAfterWake('powerMonitor:resume')
  }

  private onSystemUnlock = (): void => {
    this.recoverOverlayStackAfterWake('powerMonitor:unlock-screen')
  }

  private onDisplayChange = (): void => {
    this.recoverOverlayStackAfterWake('screen:display-change')
  }

  private attachSystemListeners(): void {
    if (this.systemListenersAttached) return
    this.systemListenersAttached = true
    try {
      powerMonitor.on('resume', this.onSystemResume)
      powerMonitor.on('unlock-screen', this.onSystemUnlock)
    } catch {}
    try {
      screen.on('display-metrics-changed', this.onDisplayChange)
      screen.on('display-added', this.onDisplayChange)
      screen.on('display-removed', this.onDisplayChange)
    } catch {}
  }

  private detachSystemListeners(): void {
    if (!this.systemListenersAttached) return
    this.systemListenersAttached = false
    try {
      powerMonitor.removeListener('resume', this.onSystemResume)
      powerMonitor.removeListener('unlock-screen', this.onSystemUnlock)
    } catch {}
    try {
      screen.removeListener('display-metrics-changed', this.onDisplayChange)
      screen.removeListener('display-added', this.onDisplayChange)
      screen.removeListener('display-removed', this.onDisplayChange)
    } catch {}
  }

  private clearPipVerifyTimers(): void {
    while (this.pipVerifyTimers.length > 0) {
      const t = this.pipVerifyTimers.pop()
      if (t) clearTimeout(t)
    }
  }

  private ensureWin32SyncDaemon(): ChildProcessByStdio<Writable, null, null> | null {
    if (process.platform !== 'win32' || this.isDisposing) return null
    if (this.win32SyncProc && !this.win32SyncProc.killed) return this.win32SyncProc
    const exePath = this.win32HelperExePath
    if (!exePath || !fs.existsSync(exePath)) return null
    try {
      const proc = spawn(exePath, ['--daemon'], {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true
      })
      proc.on('exit', () => {
        if (this.win32SyncProc === proc) {
          this.win32SyncProc = null
        }
      })
      proc.on('error', () => {
        if (this.win32SyncProc === proc) {
          this.win32SyncProc = null
        }
      })
      this.win32SyncProc = proc
      return proc
    } catch {
      this.win32SyncProc = null
      return null
    }
  }

  private stopWin32SyncDaemon(): void {
    const proc = this.win32SyncProc
    this.win32SyncProc = null
    if (!proc) return
    try { proc.stdin.end() } catch {}
    try { proc.kill() } catch {}
  }

  /**
   * Authoritatively snap mpv's native Win32 HWND directly to overlayWindow's
   * physical Win32 RECT (GetWindowRect -> SetWindowPos). Eliminates mpv
   * set_property geometry lag/ignores and DPI scale mismatches.
   */
  private syncMpvBoundsViaWin32(topmost: boolean): void {
    if (process.platform !== 'win32' || !this.mpvProcess?.pid) return
    const overlayWin = this.overlayWindow
    if (!overlayWin || overlayWin.isDestroyed()) return
    const oH = this.readNativeHwndDecimal(overlayWin)
    if (!oH) return
    const mainWin = this.deps.getMainWindow()
    const mH = !topmost && mainWin && !mainWin.isDestroyed() ? (this.readNativeHwndDecimal(mainWin) || '0') : '0'
    const proc = this.ensureWin32SyncDaemon()
    if (proc && proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
      try {
        const ok = proc.stdin.write(`sync ${this.mpvProcess.pid} ${oH} ${topmost ? 1 : 0} ${mH}\n`)
        if (ok) return
      } catch {
        // Fall through to restart daemon
      }
      try { proc.kill() } catch {}
      this.win32SyncProc = null
      const retryProc = this.ensureWin32SyncDaemon()
      if (retryProc && retryProc.stdin && !retryProc.stdin.destroyed && retryProc.stdin.writable) {
        try {
          retryProc.stdin.write(`sync ${this.mpvProcess.pid} ${oH} ${topmost ? 1 : 0} ${mH}\n`)
        } catch {}
      }
    }
  }

  private destroyPipAnchorWindow(): void {
    if (this.pipAnchorWindow && !this.pipAnchorWindow.isDestroyed()) {
      try { this.pipAnchorWindow.destroy() } catch {}
    }
    this.pipAnchorWindow = null
  }

  private ensurePipAnchorWindow(): BrowserWindow | null {
    if (this.pipAnchorWindow && !this.pipAnchorWindow.isDestroyed()) {
      return this.pipAnchorWindow
    }
    this.pipAnchorWindow = new BrowserWindow({
      width: 1,
      height: 1,
      x: -32000,
      y: -32000,
      frame: false,
      transparent: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      hasShadow: false,
      show: false
    })
    return this.pipAnchorWindow
  }

  private async runWin32ModeBind(mpvPid: number, mainHwndDecimal: string, overlayHwndDecimal: string, mode: 'bind' | 'hide' | 'pip' | 'detach' = 'bind'): Promise<boolean> {
    if (process.platform !== 'win32') return false
    const exePath = this.win32HelperExePath || (await this.ensureWin32HelperExe())
    if (exePath && fs.existsSync(exePath)) {
      return await new Promise<boolean>((resolve) => {
        execFile(
          exePath,
          [String(mpvPid), mainHwndDecimal, overlayHwndDecimal, mode],
          { encoding: 'utf8', timeout: 3000, windowsHide: true },
          (err, stdout) => {
            const text = stdout || ''
            resolve(!err && (text.includes('BOUND:') || text.includes('HIDDEN:')))
          }
        )
      })
    }
    return false
  }

  private async hideWarmMpvWindow(): Promise<void> {
    if (process.platform !== 'win32' || !this.mpvProcess?.pid) return
    const mainWin = this.deps.getMainWindow()
    const mH = mainWin && !mainWin.isDestroyed() ? (this.readNativeHwndDecimal(mainWin) || '0') : '0'
    const overlayWin = this.overlayWindow
    const oH = overlayWin && !overlayWin.isDestroyed() ? (this.readNativeHwndDecimal(overlayWin) || '0') : '0'
    const delays = [80, 180, 350]
    for (const d of delays) {
      if (this.isActiveSession || this.isDisposing || !this.mpvProcess?.pid) return
      const ok = await this.runWin32ModeBind(this.mpvProcess.pid, mH, oH, 'hide')
      if (ok) return
      await new Promise<void>((r) => setTimeout(r, d))
    }
  }

  public setPipMode(enabled: boolean, opts?: { skipMainRestore?: boolean }): Promise<boolean> {
    const run = this.pipTransitionQueue.then(
      () => this.runSetPipMode(enabled, opts),
      () => this.runSetPipMode(enabled, opts)
    )
    this.pipTransitionQueue = run.catch(() => false)
    return run
  }

  private async runSetPipMode(enabled: boolean, opts?: { skipMainRestore?: boolean }): Promise<boolean> {
    const mainWin = this.deps.getMainWindow()
    const overlayWin = this.overlayWindow
    if (!mainWin || mainWin.isDestroyed() || !overlayWin || overlayWin.isDestroyed() || !this.mpvProcess) {
      return false
    }

    const next = Boolean(enabled)
    this.clearPipVerifyTimers()

    if (next === this.isPipMode) {
      if (next) {
        this.syncMpvBoundsViaWin32(true)
      } else {
        this.syncWindowBounds()
      }
      return true
    }

    this.isPipMode = next
    if (next) {
      this.isMinimizedDock = false
      this.wasMainFullscreenBeforePip = mainWin.isFullScreen()
      this.pipEnteredAt = Date.now()
      const pipBounds = this.computeTargetBounds()

      // Suppress resize/move persistence across the ENTIRE PiP entry transition so
      // OS size-constraint clamping or Win32 style changes never poison saved bounds.
      this.suppressPipBoundsSync = true
      try {
        // Keep overlayWin non-resizable to Windows OS WM_NCHITTEST so native bottom/edge
        // grabs can never stretch PiP out of 16:9; all resizing flows through React's
        // 16:9-locked beginPipWindowAction -> overlayWin.setBounds().
        try { overlayWin.setParentWindow(null) } catch {}
        if (this.deps.iconPath) {
          try { overlayWin.setIcon(this.deps.iconPath) } catch {}
        }
        overlayWin.setTitle(this.currentVideo?.title ? `${this.currentVideo.title} — MyCinema PiP` : 'MyCinema PiP')
        overlayWin.setSkipTaskbar(false)
        overlayWin.setAspectRatio(0)
        overlayWin.setMinimumSize(0, 0)
        overlayWin.setMaximumSize(0, 0)
        overlayWin.setResizable(false)

        const oH = this.readNativeHwndDecimal(overlayWin)
        const anchorWin = this.ensurePipAnchorWindow()
        const anchorH = anchorWin ? (this.readNativeHwndDecimal(anchorWin) || '0') : '0'
        const pid = this.mpvProcess.pid

        // 1. Detach mpv & overlayWin from mainWin WHILE still fullscreen covering mainWin.
        if (pid && oH) {
          await this.ensureWin32HelperExe()
          await this.runWin32ModeBind(pid, anchorH, oH, 'detach')
        }

        // 2. Make mainWin invisible & minimize it BEFORE shrinking PiP so Home/Detail never flashes behind PiP.
        if (!mainWin.isDestroyed()) {
          try { mainWin.setOpacity(0) } catch {}
          if (!mainWin.isMinimized()) {
            mainWin.minimize()
          }
          await new Promise<void>((r) => setTimeout(r, 55))
        }

        // 3. Now shrink overlayWin + mpv cleanly to PiP bounds.
        this.lastGeometry = ''
        if (pipBounds) {
          overlayWin.setBounds(pipBounds)
          const phys = this.toPhysicalMpvRect(pipBounds)
          const geom = formatMpvGeometry(phys)
          this.lastGeometry = geom
          await Promise.all([
            this.sendMpvCommand(['set_property', 'fullscreen', false]),
            this.sendMpvCommand(['set_property', 'window-maximized', false]),
            this.sendMpvCommand(['set_property', 'window-minimized', false]),
            this.sendMpvCommand(['set_property', 'ontop', false]),
            this.sendMpvCommand(['set_property', 'window-corners', 'round']),
            this.sendMpvCommand(['set_property', 'geometry', geom]),
            this.sendMpvCommand(['set_property', 'sub-scale', 0.78]),
            this.sendMpvCommand(['set_property', 'sub-margin-y', 26])
          ])
        } else {
          await Promise.all([
            this.sendMpvCommand(['set_property', 'ontop', false]),
            this.sendMpvCommand(['set_property', 'window-corners', 'round']),
            this.sendMpvCommand(['set_property', 'sub-scale', 0.78]),
            this.sendMpvCommand(['set_property', 'sub-margin-y', 26])
          ])
        }

        overlayWin.setAlwaysOnTop(true, 'screen-saver')
        if (!overlayWin.isVisible()) overlayWin.showInactive()
        overlayWin.moveTop()

        if (pid && oH) {
          if (pipBounds && !overlayWin.isDestroyed()) {
            overlayWin.setBounds(pipBounds)
          }
          await this.runWin32ModeBind(pid, anchorH, oH, 'pip')
          this.ensureWin32SyncDaemon()
          this.syncMpvBoundsViaWin32(true)
        }

        if (!overlayWin.isDestroyed()) {
          if (pipBounds) overlayWin.setBounds(pipBounds)
          overlayWin.setAlwaysOnTop(false)
          overlayWin.setAlwaysOnTop(true, 'screen-saver')
          overlayWin.moveTop()
          this.syncMpvBoundsViaWin32(true)
        }
      } finally {
        this.suppressPipBoundsSync = false
        setTimeout(() => {
          try {
            if (!mainWin.isDestroyed()) mainWin.setOpacity(1)
          } catch {}
        }, 260)
      }

      // Post-minimize safety passes: catch any DWM/mpv frame reconfig jitter after mainWin minimizes.
      for (const delay of [80, 220, 480]) {
        const timer = setTimeout(() => {
          if (!this.isPipMode || !this.isActiveSession || this.isClosing || this.isDisposing) return
          if (!overlayWin.isDestroyed()) {
            if (pipBounds && Date.now() - this.pipEnteredAt < 600) {
              this.suppressPipBoundsSync = true
              try { overlayWin.setBounds(pipBounds) } finally { this.suppressPipBoundsSync = false }
            }
            overlayWin.setAlwaysOnTop(true, 'screen-saver')
            overlayWin.moveTop()
          }
          this.syncMpvBoundsViaWin32(true)
        }, delay)
        this.pipVerifyTimers.push(timer)
      }

      this.sendToOverlay('mpv-event', {
        type: 'pip-changed',
        active: true,
        bounds: pipBounds,
        roundedCorners: true
      })
      return true
    }

    // Exit PiP mode and restore normal playback inside the main window.
    if (this.savedPipBounds) {
      this.persistPipBounds(this.savedPipBounds, true)
    }
    const shouldRestoreFullscreen = this.wasMainFullscreenBeforePip
    this.wasMainFullscreenBeforePip = false
    if (!opts?.skipMainRestore) {
      try { mainWin.setOpacity(0) } catch {}
      if (mainWin.isMinimized()) mainWin.restore()
      mainWin.show()
      mainWin.focus()
      if (shouldRestoreFullscreen && !mainWin.isFullScreen()) {
        mainWin.setFullScreen(true)
      }
    }
    console.log(`[MPV] Exiting PiP (mainMinimized=${mainWin.isMinimized()}, mH=${this.readNativeHwndDecimal(mainWin)})`)
    this.suppressPipBoundsSync = true
    try {
      overlayWin.setAspectRatio(0)
      overlayWin.setMinimumSize(0, 0)
      overlayWin.setMaximumSize(0, 0)
      overlayWin.setResizable(false)
      overlayWin.setSkipTaskbar(true)
      overlayWin.setTitle('MyCinema')
      try { overlayWin.setParentWindow(null) } catch {}
      overlayWin.setAlwaysOnTop(false)
    } finally {
      this.suppressPipBoundsSync = false
    }
    await this.sendMpvCommand(['set_property', 'ontop', false])
    await this.sendMpvCommand(['set_property', 'window-corners', 'donotround'])
    await this.sendMpvCommand(['set_property', 'sub-scale', 1])
    await this.sendMpvCommand(['set_property', 'sub-margin-y', 22])

    this.win32ChainBound = false
    this.lastGeometry = ''
    this.syncWindowBounds()
    if (this.mpvProcess.pid) {
      const mH = this.readNativeHwndDecimal(mainWin)
      const oH = this.readNativeHwndDecimal(overlayWin)
      if (mH && oH) {
        this.win32ChainBound = await this.runWin32ModeBind(this.mpvProcess.pid, mH, oH)
      }
      if (!this.win32ChainBound) {
        this.scheduleWin32OwnershipBind(this.mpvProcess.pid, this.sessionSeq)
      }
    }
    this.destroyPipAnchorWindow()
    this.syncWindowBounds()
    setTimeout(() => {
      this.syncWindowBounds()
      try { if (!mainWin.isDestroyed()) mainWin.setOpacity(1) } catch {}
    }, 180)
    this.sendToOverlay('mpv-event', { type: 'pip-changed', active: false })
    return true
  }

  private attachMainWindowListeners(): void {
    this.detachMainWindowListeners()
    const mainWin = this.deps.getMainWindow()
    if (!mainWin || mainWin.isDestroyed()) return

    const delayedSync = () => {
      if (this.isPipMode) return
      this.syncWindowBounds()
      setTimeout(this.syncWindowBounds, 80)
    }

    const onRestoreFromTaskbar = () => {
      if (this.isPipMode) {
        // Ignore Windows minimize-transition jitter immediately after entering PiP.
        if (Date.now() - this.pipEnteredAt < 450) return
        void this.setPipMode(false, { skipMainRestore: true })
        return
      }
      delayedSync()
    }

    const bindings: Array<[string, (...args: any[]) => void]> = [
      ['move', this.syncWindowBounds],
      ['resize', this.syncWindowBounds],
      ['maximize', delayedSync],
      ['unmaximize', delayedSync],
      ['enter-full-screen', delayedSync],
      ['leave-full-screen', delayedSync],
      ['restore', onRestoreFromTaskbar],
      ['show', delayedSync],
      ['minimize', this.syncWindowBounds],
      ['hide', this.syncWindowBounds],
      ['focus', this.syncWindowZOrder],
      ['blur', this.syncWindowZOrder],
      ['closed', () => { void this.closePlayer({ fromMainWindowClose: true }) }]
    ]

    for (const [event, fn] of bindings) {
      mainWin.on(event as any, fn)
      this.mainWindowListeners.push({ event, fn })
    }
  }

  private detachMainWindowListeners(): void {
    const mainWin = this.deps.getMainWindow()
    if (mainWin && !mainWin.isDestroyed()) {
      for (const { event, fn } of this.mainWindowListeners) {
        mainWin.removeListener(event as any, fn)
      }
    }
    this.mainWindowListeners = []
  }

  private sendToOverlay(channel: string, ...args: any[]): void {
    if (this.overlayWindow && !this.overlayWindow.isDestroyed() && !this.overlayWindow.webContents.isDestroyed()) {
      this.overlayWindow.webContents.send(channel, ...args)
    }
  }

  private sendMpvCommand(command: any[]): Promise<any> {
    const requestId = this.nextRequestId++
    const payload = { command, request_id: requestId }

    if (!this.ipcSocket || this.ipcSocket.destroyed || !this.ipcSocket.writable) {
      this.commandQueue.push(payload)
      return Promise.resolve(null)
    }

    try {
      this.ipcSocket.write(JSON.stringify(payload) + '\n')
    } catch {
      this.commandQueue.push(payload)
    }
    return Promise.resolve(null)
  }

  private flushCommandQueue(): void {
    if (!this.ipcSocket || this.ipcSocket.destroyed || !this.ipcSocket.writable) return
    while (this.commandQueue.length > 0) {
      const msg = this.commandQueue.shift()
      if (!msg) continue
      try {
        this.ipcSocket.write(JSON.stringify(msg) + '\n')
      } catch {
        break
      }
    }
  }

  private connectIpcPipe(pipePath: string, sessionId: number): void {
    const startedAt = Date.now()
    const attemptConnect = () => {
      if (this.isClosing || sessionId !== this.sessionSeq) return
      const socket = net.connect(pipePath)

      socket.once('connect', () => {
        if (this.isClosing || sessionId !== this.sessionSeq) {
          socket.destroy()
          return
        }
        this.ipcSocket = socket
        this.ipcBuffer = ''

        for (const prop of OBSERVED_PROPERTIES) {
          socket.write(JSON.stringify({ command: ['observe_property', prop.id, prop.name] }) + '\n')
        }
        this.flushCommandQueue()
        this.sendToOverlay('mpv-event', { type: 'ipc-ready' })
      })

      socket.on('data', (chunk) => {
        this.ipcBuffer += chunk.toString('utf8')
        let newlineIdx = this.ipcBuffer.indexOf('\n')
        while (newlineIdx !== -1) {
          const line = this.ipcBuffer.slice(0, newlineIdx).trim()
          this.ipcBuffer = this.ipcBuffer.slice(newlineIdx + 1)
          if (line) {
            try {
              const msg = JSON.parse(line)
              this.handleMpvMessage(msg)
            } catch {
              // Ignore malformed partial line
            }
          }
          newlineIdx = this.ipcBuffer.indexOf('\n')
        }
      })

      socket.on('error', () => {
        socket.destroy()
        if (this.ipcSocket === socket) this.ipcSocket = null
        if (!this.isClosing && sessionId === this.sessionSeq && Date.now() - startedAt < 6000) {
          setTimeout(attemptConnect, 45)
        }
      })

      socket.on('close', () => {
        if (this.ipcSocket === socket) this.ipcSocket = null
      })
    }

    attemptConnect()
  }

  private handleMpvMessage(msg: any): void {
    if (!msg || typeof msg !== 'object') return

    if (msg.event === 'property-change') {
      const name = msg.name || PROP_NAME_BY_ID.get(msg.id)
      if (!name) return
      if (
        name === 'duration' ||
        name === 'video-params' ||
        name === 'track-list' ||
        name === 'hwdec-current' ||
        name === 'video-codec' ||
        name === 'audio-codec-name' ||
        name === 'vo-configured' ||
        name === 'pause' ||
        name === 'paused-for-cache' ||
        name === 'core-idle' ||
        name === 'time-pos'
      ) {
        this.cachedProps.set(name, msg.data)
      }
      if (!this.isActiveSession) return
      if (name === 'vo-configured' && msg.data === true) {
        this.ensureOverlayAboveMpv()
      }
      this.sendToOverlay('mpv-event', {
        type: 'property-change',
        name,
        data: msg.data
      })
      return
    }

    if (msg.event) {
      if (msg.event === 'file-loaded') {
        this.cachedFileLoaded = true
        // Guarantee MPV never automatically activates embedded subtitle tracks without explicit user command
        void this.sendMpvCommand(['set_property', 'sid', 'no'])
        void this.sendMpvCommand(['set_property', 'sub-visibility', false])
        void this.sendMpvCommand(['set_property', 'secondary-sid', 'no'])
      }
      if (!this.isActiveSession) {
        if (this.mpvHasWindow && (msg.event === 'end-file' || msg.event === 'idle' || msg.event === 'video-reconfig')) {
          void this.hideWarmMpvWindow()
        }
        return
      }
      if (msg.event === 'file-loaded' || msg.event === 'playback-restart' || msg.event === 'video-reconfig') {
        this.mpvHasWindow = true
        if (!this.win32ChainBound && this.mpvProcess?.pid) {
          this.scheduleWin32OwnershipBind(this.mpvProcess.pid, this.sessionSeq)
        }
        this.ensureOverlayAboveMpv()
      }
      this.sendToOverlay('mpv-event', {
        type: msg.event,
        data: msg
      })
    }
  }

  private spawnMpv(bounds: Electron.Rectangle, pipePath: string, sessionId: number, bindOnSpawn = true): void {
    const mpvBinary = resolveMpvBinaryPath()
    if (!mpvBinary) {
      throw new Error('mpv.exe binary not found')
    }

    const physBounds = this.toPhysicalRect(bounds)
    const geometry = formatMpvGeometry(physBounds)
    this.lastGeometry = geometry

    const args = [
      '--no-config',
      '--no-osc',
      '--no-osd-bar',
      '--osd-level=0',
      '--idle=yes',
      '--pause=yes',
      '--keep-open=yes',
      // Only force an idle window immediately when opening an active playback
      // session. During background warm-up on startup, creating a visible Win32
      // window causes Windows Shell to pop the taskbar over fullscreen mainWindow.
      `--force-window=${bindOnSpawn ? 'yes' : 'no'}`,
      '--no-border',
      '--no-window-dragging',
      '--auto-window-resize=no',
      '--keepaspect-window=no',
      '--input-default-bindings=no',
      '--input-vo-keyboard=no',
      '--focus-on=never',
      '--input-cursor=no',
      '--cursor-autohide=no',
      '--taskbar-progress=no',
      '--ontop=no',
      '--window-corners=donotround',
      '--background-color=#000000',
      '--title=MyCinema Video',
      `--geometry=${geometry}`,
      `--input-ipc-server=${pipePath}`,
      '--hwdec=auto-safe',
      '--vo=gpu',
      '--d3d11-flip=no',
      '--ao=wasapi',
      '--sub-auto=no',
      '--sid=no',
      '--sub-visibility=no',
      '--subs-with-matching-audio=no',
      '--sub-forced-events-only=no',
      '--secondary-sid=no',
      '--audio-file-auto=no',
      '--ytdl=no',
      '--demuxer-max-bytes=150MiB',
      '--demuxer-max-back-bytes=50MiB',
      '--hr-seek=yes'
    ]

    this.mpvHasWindow = bindOnSpawn
    console.log(`[MPV] Spawning native window (${mpvBinary}) geom=${geometry} pipe=${pipePath} warm=${!bindOnSpawn}`)
    const proc = spawn(mpvBinary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: !bindOnSpawn
    })
    this.mpvProcess = proc

    if (proc.pid && bindOnSpawn && this.isActiveSession) {
      this.scheduleWin32OwnershipBind(proc.pid, sessionId)
    }

    proc.stdout?.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim()
      if (text && /error|fail|fatal|warning|option/i.test(text)) {
        console.warn(`[MPV stdout] ${text}`)
      }
    })

    proc.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim()
      if (text) console.warn(`[MPV stderr] ${text}`)
    })

    proc.on('exit', (code) => {
      console.log(`[MPV] Process exited code=${code}`)
      if (this.mpvProcess === proc) {
        this.mpvProcess = null
        this.mpvHasWindow = false
      }
      if (this.isActiveSession && !this.isClosing && !this.isDisposing && sessionId === this.sessionSeq) {
        this.sendToOverlay('mpv-event', { type: 'process-exit', code })
      }
    })

    proc.on('error', (err) => {
      console.error('[MPV] Process error:', err)
      if (this.isActiveSession) {
        this.sendToOverlay('mpv-event', { type: 'process-error', message: err.message })
      }
    })

    this.connectIpcPipe(pipePath, sessionId)
  }

  public async warmUp(): Promise<void> {
    if (this.isDisposing || !isMpvAvailable()) return
    const mainWin = this.deps.getMainWindow()
    if (!mainWin || mainWin.isDestroyed()) return
    try {
      await this.ensureWin32HelperExe()
      await this.ensureWarmSession()
      if (!this.isActiveSession) {
        void this.hideWarmMpvWindow()
      }
    } catch (err: any) {
      console.warn('[MPV] Warm-up skipped:', err?.message || err)
    }
  }

  private async ensureWarmSession(): Promise<boolean> {
    if (this.isDisposing || !isMpvAvailable()) return false
    if (this.overlayWindow && !this.overlayWindow.isDestroyed() && this.mpvProcess) {
      return true
    }
    if (this.warmPromise) {
      return this.warmPromise
    }

    this.warmPromise = (async () => {
      const mainWin = this.deps.getMainWindow()
      if (!mainWin || mainWin.isDestroyed()) return false

      // Tear down any half-dead session before creating a clean warm pair.
      // Preserve active-session state when ensureWarmSession is called from openPlayer().
      if (this.overlayWindow || this.mpvProcess || this.ipcSocket) {
        const wasActive = this.isActiveSession
        const prevVideo = this.currentVideo
        const prevStreamId = this.activeStreamId
        await this.closePlayer({ silent: true, forceDispose: true })
        if (wasActive) {
          this.isActiveSession = true
          this.currentVideo = prevVideo
          this.activeStreamId = prevStreamId
        }
      }

      const bounds = this.computeTargetBounds() || mainWin.getBounds()
      const sessionId = ++this.sessionSeq
      const pipePath = `\\\\.\\pipe\\mycinema-mpv-${process.pid}-${sessionId}`
      this.pipePath = pipePath
      this.win32ChainBound = false
      this.commandQueue = []

      const overlayWin = new BrowserWindow({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        frame: false,
        transparent: true,
        resizable: false,
        hasShadow: false,
        skipTaskbar: true,
        title: 'MyCinema',
        ...(this.deps.iconPath ? { icon: this.deps.iconPath } : {}),
        backgroundColor: '#00000000',
        show: false,
        webPreferences: {
          preload: this.deps.preloadPath,
          sandbox: false,
          webSecurity: false,
          backgroundThrottling: false
        }
      })
      this.overlayWindow = overlayWin

      overlayWin.on('focus', () => {
        if (!this.isActiveSession) return
        this.deps.onOverlayFocusChange?.(true)
        this.syncWindowZOrder()
      })
      overlayWin.on('blur', () => {
        if (!this.isActiveSession) return
        this.deps.onOverlayFocusChange?.(false)
        this.syncWindowZOrder()
      })

      const syncFromOverlayResizeOrMove = () => {
        if (!this.isPipMode || this.suppressPipBoundsSync || overlayWin.isDestroyed()) return
        // Ignore OS/DWM resize-move jitter while PiP is still settling.
        if (Date.now() - this.pipEnteredAt < 650) return
        const current = overlayWin.getBounds()
        const clamped = this.clampPipBounds(current)
        if (clamped.width !== current.width || clamped.height !== current.height) {
          this.suppressPipBoundsSync = true
          try { overlayWin.setBounds(clamped) } finally { this.suppressPipBoundsSync = false }
        }
        this.persistPipBounds(clamped)
        if (!this.win32SyncProc) {
          const phys = this.toPhysicalMpvRect(clamped)
          const geom = formatMpvGeometry(phys)
          if (geom !== this.lastGeometry) {
            this.lastGeometry = geom
            void this.sendMpvCommand(['set_property', 'geometry', geom])
          }
        }
        this.syncMpvBoundsViaWin32(true)
      }
      overlayWin.on('resize', syncFromOverlayResizeOrMove)
      overlayWin.on('moved', syncFromOverlayResizeOrMove)

      overlayWin.webContents.on('did-fail-load', (_e, code, desc, url) => {
        console.error(`[MPV Overlay] did-fail-load code=${code} desc=${desc} url=${url}`)
      })
      overlayWin.webContents.on('console-message', (_e, level, message) => {
        if (level >= 2) console.error(`[MPV Overlay console] ${message}`)
      })

      overlayWin.once('ready-to-show', () => {
        if (!overlayWin.isDestroyed() && this.isActiveSession && !this.suppressOverlayAutoShow) {
          const latestBounds = this.computeTargetBounds() || bounds
          overlayWin.setBounds(latestBounds)
          if (!overlayWin.isVisible()) overlayWin.show()
          overlayWin.moveTop()
          overlayWin.focus()
          this.syncWindowBounds()
        }
      })

      overlayWin.on('closed', () => {
        if (this.overlayWindow === overlayWin) {
          this.overlayWindow = null
        }
        if (!this.isClosing && !this.isDisposing && this.isActiveSession) {
          void this.closePlayer()
        }
      })

      try {
        this.spawnMpv(bounds, pipePath, sessionId, this.isActiveSession)
      } catch (err: any) {
        console.error('[MPV] Warm spawn failed:', err)
        await this.closePlayer({ silent: true, forceDispose: true })
        return false
      }

      if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
        await overlayWin.loadURL(`${process.env['ELECTRON_RENDERER_URL']}?player=mpv#mpv-player`)
      } else {
        await overlayWin.loadFile(path.join(__dirname, '../renderer/index.html'), {
          query: { player: 'mpv' },
          hash: 'mpv-player'
        })
      }

      console.log(`[MPV] Warm session ready (active=${this.isActiveSession})`)
      return Boolean(this.overlayWindow && !this.overlayWindow.isDestroyed() && this.mpvProcess)
    })().finally(() => {
      this.warmPromise = null
    })

    return this.warmPromise
  }

  public async openPlayer(video: any): Promise<{ ok: boolean; error?: string }> {
    const tOpenStart = Date.now()
    const mainWin = this.deps.getMainWindow()
    if (!mainWin || mainWin.isDestroyed()) {
      return { ok: false, error: 'Main window unavailable' }
    }
    if (!isMpvAvailable()) {
      return { ok: false, error: 'mpv binary unavailable' }
    }

    const hasWarmSession = Boolean(
      this.overlayWindow &&
      !this.overlayWindow.isDestroyed() &&
      this.mpvProcess
    )
    const isHotSwap = Boolean(this.isActiveSession && hasWarmSession)

    this.openEpoch += 1
    this.isClosing = false
    this.isActiveSession = true
    this.suppressOverlayAutoShow = !hasWarmSession
    this.currentVideo = video
    this.activeStreamId = video?.streamSourceId || null
    this.isMinimizedDock = false
    this.isPipMode = false
    this.activeLoadTarget = null
    this.activeLoadAt = 0
    this.inFlightLoad = null
    this.cachedProps.clear()
    this.cachedFileLoaded = false

    // Ensure mainWindow is visible, focused, and settled in fullscreen BEFORE
    // spawning a visible mpv.exe window or showing overlayWindow on a cold launch
    // (e.g. double-clicking a movie file in Windows Explorer). Otherwise Windows
    // Shell locks Shell_TrayWnd (the taskbar) on top of the video.
    let neededFullscreenSettle = !hasWarmSession || !mainWin.isVisible() || mainWin.isMinimized()
    if (mainWin.isMinimized()) {
      mainWin.restore()
    }
    if (!mainWin.isVisible()) {
      mainWin.show()
    }
    if (!mainWin.isFullScreen()) {
      neededFullscreenSettle = true
      const fsPromise = new Promise<void>((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          clearTimeout(timer)
          mainWin.removeListener('enter-full-screen', finish)
          resolve()
        }
        const timer = setTimeout(finish, 350)
        mainWin.once('enter-full-screen', finish)
      })
      mainWin.setFullScreen(true)
      mainWin.focus()
      await fsPromise
    } else {
      mainWin.focus()
    }
    if (neededFullscreenSettle) {
      await new Promise<void>((resolve) => setTimeout(resolve, 180))
    }

    let ready = false
    try {
      ready = await this.ensureWarmSession()
    } finally {
      this.suppressOverlayAutoShow = false
    }
    if (!ready || !this.overlayWindow || this.overlayWindow.isDestroyed()) {
      this.isActiveSession = false
      this.currentVideo = null
      this.activeStreamId = null
      return { ok: false, error: 'Failed to prepare mpv session' }
    }

    const resolvedResume = Number(this.deps.getInitialResumeSeconds?.(video) ?? video?.resumeFrom ?? 0)
    const startSeconds = Number.isFinite(resolvedResume) && resolvedResume > 0.25 ? resolvedResume : 0
    const overlayVideoPayload =
      startSeconds > 0 && !(Number(video?.resumeFrom) > 0)
        ? { ...video, resumeFrom: startSeconds }
        : video
    this.currentVideo = overlayVideoPayload

    if (!mainWin.isFullScreen()) {
      mainWin.setFullScreen(true)
    }

    const bounds = this.computeTargetBounds() || mainWin.getBounds()
    this.suppressPipBoundsSync = true
    try {
      this.overlayWindow.setAspectRatio(0)
      this.overlayWindow.setMinimumSize(0, 0)
      this.overlayWindow.setMaximumSize(0, 0)
      this.overlayWindow.setResizable(false)
      this.overlayWindow.setSkipTaskbar(true)
      this.overlayWindow.setTitle('MyCinema')
      try { this.overlayWindow.setParentWindow(null) } catch {}
      this.overlayWindow.setBounds(bounds)
    } catch {} finally {
      this.suppressPipBoundsSync = false
    }
    this.mpvHasWindow = true
    void this.sendMpvCommand(['set_property', 'force-window', 'yes'])
    void this.sendMpvCommand(['set_property', 'window-minimized', false])
    if (!this.overlayWindow.isVisible()) {
      this.overlayWindow.show()
    }
    this.overlayWindow.moveTop()
    this.overlayWindow.focus()
    this.attachSystemListeners()
    this.attachMainWindowListeners()
    this.syncWindowBounds()
    setTimeout(() => {
      if (this.isActiveSession && !this.isPipMode && !this.isClosing) {
        this.syncWindowBounds()
      }
    }, 150)

    if (!this.win32ChainBound && this.mpvProcess?.pid) {
      this.scheduleWin32OwnershipBind(this.mpvProcess.pid, this.sessionSeq)
    } else if (isHotSwap) {
      this.syncWindowZOrder()
    }

    if (video?.file_path) {
      void this.handleLoadFile(video.file_path, {
        paused: false,
        startSeconds,
        referrer: typeof video?.streamReferrer === 'string' ? video.streamReferrer : undefined,
        userAgent: typeof video?.streamUserAgent === 'string' ? video.streamUserAgent : undefined
      })
    }

    this.sendToOverlay('mpv-load-video', overlayVideoPayload)
    console.log(
      `[MPV] openPlayer ready in ${Date.now() - tOpenStart}ms (hotSwap=${isHotSwap}, start=${startSeconds.toFixed(1)}s)`
    )
    return { ok: true }
  }

  public async closePlayer(
    opts: { silent?: boolean; fromMainWindowClose?: boolean; forceDispose?: boolean; streamId?: string | null } = {}
  ): Promise<void> {
    if (this.isClosing) return
    this.isClosing = true
    const closeEpoch = this.openEpoch

    const closingStreamId = opts.streamId !== undefined ? opts.streamId : this.activeStreamId

    if (this.focusDebounceTimer) {
      clearTimeout(this.focusDebounceTimer)
      this.focusDebounceTimer = null
    }
    if (this.win32BindTimer) {
      clearTimeout(this.win32BindTimer)
      this.win32BindTimer = null
    }
    this.clearPipVerifyTimers()
    this.clearWakeRecoveryTimers()
    this.win32ChainBound = false
    this.detachMainWindowListeners()
    this.commandQueue = []

    const wasPipMode = this.isPipMode
    const shouldRestoreFullscreen = wasPipMode && this.wasMainFullscreenBeforePip
    this.wasMainFullscreenBeforePip = false
    if (wasPipMode && this.savedPipBounds) {
      this.persistPipBounds(this.savedPipBounds, true)
    }
    this.isActiveSession = false
    this.currentVideo = null
    this.activeStreamId = null
    this.isMinimizedDock = false
    this.isPipMode = false
    this.activeLoadTarget = null
    this.activeLoadAt = 0
    this.inFlightLoad = null
    this.cachedProps.clear()
    this.cachedFileLoaded = false

    const shouldDestroy = Boolean(opts.forceDispose || opts.fromMainWindowClose || this.isDisposing)
    const mainWin = this.deps.getMainWindow()

    if (shouldDestroy) {
      this.stopWin32SyncDaemon()
      this.destroyPipAnchorWindow()
      if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
        try { this.overlayWindow.destroy() } catch {}
      }
      this.overlayWindow = null

      if (this.ipcSocket) {
        try {
          this.ipcSocket.write(JSON.stringify({ command: ['quit'] }) + '\n')
        } catch {}
        try { this.ipcSocket.destroy() } catch {}
        this.ipcSocket = null
      }

      if (this.mpvProcess) {
        const proc = this.mpvProcess
        this.mpvProcess = null
        this.mpvHasWindow = false
        try { proc.kill() } catch {}
      }

      this.pipePath = null
      this.lastGeometry = ''
    } else {
      // Transfer focus back to mainWin BEFORE hiding overlay/mpv so Windows never promotes
      // a background app (e.g. Chrome) to the foreground when the active overlay hides.
      if (!opts.silent && mainWin && !mainWin.isDestroyed()) {
        try { mainWin.setOpacity(1) } catch {}
        if (wasPipMode && mainWin.isMinimized()) {
          mainWin.restore()
        }
        if (!mainWin.isMinimized()) {
          mainWin.show()
          mainWin.moveTop()
          mainWin.focus()
          if (shouldRestoreFullscreen && !mainWin.isFullScreen()) {
            setTimeout(() => {
              if (!mainWin.isDestroyed() && !this.isActiveSession && !mainWin.isFullScreen()) {
                mainWin.setFullScreen(true)
              }
            }, 180)
          }
        }
      }

      // Keep overlayWindow + mpv.exe alive and hidden so the next movie opens instantly.
      this.stopWin32SyncDaemon()
      this.destroyPipAnchorWindow()
      if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
        if (wasPipMode && mainWin && !mainWin.isDestroyed()) {
          try { this.overlayWindow.setParentWindow(null) } catch {}
        }
        try {
          this.overlayWindow.setAspectRatio(0)
          this.overlayWindow.setMinimumSize(0, 0)
          this.overlayWindow.setMaximumSize(0, 0)
          this.overlayWindow.setResizable(false)
          this.overlayWindow.setSkipTaskbar(true)
          this.overlayWindow.setTitle('MyCinema')
          this.overlayWindow.setAlwaysOnTop(false)
        } catch {}
        this.sendToOverlay('mpv-load-video', null)
        if (this.overlayWindow.isVisible()) {
          this.overlayWindow.hide()
        }
      }

      if (this.ipcSocket) {
        await Promise.race([
          Promise.all([
            this.sendMpvCommand(['stop']),
            this.sendMpvCommand(['set_property', 'force-window', 'no']),
            this.sendMpvCommand(['set_property', 'pause', true]),
            this.sendMpvCommand(['set_property', 'speed', 1]),
            this.sendMpvCommand(['set_property', 'vf', '']),
            this.sendMpvCommand(['set_property', 'af', '']),
            this.sendMpvCommand(['set_property', 'saturation', 0]),
            this.sendMpvCommand(['set_property', 'contrast', 0]),
            this.sendMpvCommand(['set_property', 'panscan', 0]),
            this.sendMpvCommand(['set_property', 'keepaspect', true]),
            this.sendMpvCommand(['set_property', 'sub-visibility', 'no']),
            this.sendMpvCommand(['set_property', 'ontop', false]),
            this.sendMpvCommand(['set_property', 'window-corners', 'donotround'])
          ]),
          new Promise<void>((r) => setTimeout(r, 250))
        ])
      }
      await this.hideWarmMpvWindow()
    }

    if (this.openEpoch !== closeEpoch) {
      this.isClosing = false
      return
    }

    if (!opts.silent && !opts.fromMainWindowClose) {
      if (mainWin && !mainWin.isDestroyed() && !mainWin.webContents.isDestroyed()) {
        mainWin.webContents.send('mpv-player-closed', { streamId: closingStreamId })
        if (wasPipMode && mainWin.isMinimized()) {
          mainWin.restore()
        }
        if (!mainWin.isMinimized()) {
          mainWin.moveTop()
          mainWin.focus()
        }
      }
    }

    this.isClosing = false
  }

  public isOwnedWindow(win: BrowserWindow | null | undefined): boolean {
    if (!win) return false
    return win === this.overlayWindow || win === this.pipAnchorWindow
  }

  public isOverlayWebContents(wc: Electron.WebContents | null | undefined): boolean {
    if (!wc || !this.overlayWindow || this.overlayWindow.isDestroyed()) return false
    return this.overlayWindow.webContents === wc
  }

  public dispose(): void {
    this.isDisposing = true
    this.clearPipVerifyTimers()
    this.clearWakeRecoveryTimers()
    this.detachSystemListeners()
    this.stopWin32SyncDaemon()
    void this.closePlayer({ silent: true, fromMainWindowClose: true, forceDispose: true })
    // Synchronous fallback in case closePlayer() was already mid-flight and returned early.
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      try { this.overlayWindow.destroy() } catch {}
    }
    this.overlayWindow = null
    this.destroyPipAnchorWindow()
    if (this.ipcSocket) {
      try { this.ipcSocket.write(JSON.stringify({ command: ['quit'] }) + '\n') } catch {}
      try { this.ipcSocket.destroy() } catch {}
      this.ipcSocket = null
    }
    if (this.mpvProcess) {
      const proc = this.mpvProcess
      this.mpvProcess = null
      try { proc.kill() } catch {}
    }
    if (this.httpServer) {
      try { this.httpServer.close() } catch {}
      this.httpServer = null
      this.httpPort = null
    }
  }

  private replayCachedStateToOverlay(): void {
    if (this.win32ChainBound) {
      this.sendToOverlay('mpv-event', { type: 'win32-chain-bound' })
    }
    for (const [name, data] of this.cachedProps.entries()) {
      this.sendToOverlay('mpv-event', { type: 'property-change', name, data })
    }
    if (this.cachedFileLoaded) {
      this.sendToOverlay('mpv-event', { type: 'file-loaded', data: { event: 'file-loaded' } })
    }
  }

  private async handleLoadFile(
    rawPath: string,
    opts?: { startSeconds?: number; paused?: boolean; referrer?: string; userAgent?: string }
  ): Promise<{ ok: boolean; error?: string }> {
    if (this.inFlightLoad && this.inFlightLoad.rawPath === rawPath) {
      const result = await this.inFlightLoad.promise
      const startSeconds = Number(opts?.startSeconds)
      if (result.ok && Number.isFinite(startSeconds) && startSeconds > 0.25) {
        await this.sendMpvCommand(['seek', startSeconds, 'absolute'])
      }
      this.replayCachedStateToOverlay()
      return result
    }

    const loadPromise = (async (): Promise<{ ok: boolean; error?: string }> => {
      try {
        const target = await this.resolvePlayableTarget(rawPath)
        const startSeconds = Number(opts?.startSeconds)

        // Deduplicate pre-load + React.StrictMode double mount for the exact same file.
        if (this.activeLoadTarget === target && Date.now() - this.activeLoadAt < 8000) {
          if (Number.isFinite(startSeconds) && startSeconds > 0.25) {
            await this.sendMpvCommand(['seek', startSeconds, 'absolute'])
          }
          this.replayCachedStateToOverlay()
          return { ok: true }
        }

        this.activeLoadTarget = target
        this.activeLoadAt = Date.now()
        this.cachedProps.clear()
        this.cachedFileLoaded = false

        const initialPaused = Boolean(opts?.paused)
        this.cachedProps.set('pause', initialPaused)
        this.cachedProps.set('core-idle', true)
        this.cachedProps.set('paused-for-cache', false)
        if (this.isActiveSession) {
          this.sendToOverlay('mpv-event', { type: 'property-change', name: 'pause', data: initialPaused })
        }

        console.log(`[MPV] handleLoadFile target="${target.slice(0, 120)}" start=${startSeconds || 0} paused=${initialPaused}`)
        if (target.startsWith('http://') || target.startsWith('https://')) {
          await this.sendMpvCommand(['set_property', 'referrer', opts?.referrer || ''])
          if (opts?.userAgent) {
            await this.sendMpvCommand(['set_property', 'user-agent', opts.userAgent])
          }
        } else {
          await this.sendMpvCommand(['set_property', 'referrer', ''])
        }
        await this.sendMpvCommand(['set_property', 'sid', 'no'])
        await this.sendMpvCommand(['set_property', 'sub-visibility', false])
        await this.sendMpvCommand(['set_property', 'secondary-sid', 'no'])
        await this.sendMpvCommand(['set_property', 'pause', initialPaused])
        if (Number.isFinite(startSeconds) && startSeconds > 0.25) {
          await this.sendMpvCommand(['set_property', 'start', startSeconds.toFixed(3)])
        } else {
          await this.sendMpvCommand(['set_property', 'start', 'none'])
        }
        await this.sendMpvCommand(['loadfile', target, 'replace'])
        return { ok: true }
      } catch (err: any) {
        return { ok: false, error: err?.message || 'Failed to load media in mpv' }
      }
    })()

    this.inFlightLoad = { rawPath, promise: loadPromise }
    try {
      return await loadPromise
    } finally {
      if (this.inFlightLoad?.promise === loadPromise) {
        this.inFlightLoad = null
      }
    }
  }

  private async applyEnhancements(enhancements: MpvEnhancements): Promise<void> {
    const vfList: string[] = []
    if (enhancements.sharpness) {
      vfList.push('unsharp=5:5:0.75:5:5:0.0')
    }
    await this.sendMpvCommand(['set_property', 'vf', vfList.length > 0 ? vfList.join(',') : ''])
    await this.sendMpvCommand(['set_property', 'saturation', enhancements.vibrance ? 14 : 0])
    await this.sendMpvCommand(['set_property', 'contrast', enhancements.vibrance ? 5 : 0])

    if (enhancements.audioBoost) {
      const intensity = enhancements.audioBoostIntensity || 'medium'
      const amount = intensity === 'high' ? 1.28 : intensity === 'low' ? 0.72 : 1
      const profileKey = enhancements.audioBoostProfile || 'auto'

      const profileConfigs: Record<string, {
        thresholdDb: number
        ratio: number
        attackMs: number
        releaseMs: number
        makeupDb: number
        bassGain: number
        lowMidGain: number
        dialogGain: number
        presenceGain: number
      }> = {
        auto: { thresholdDb: -24, ratio: 4.5, attackMs: 8, releaseMs: 200, makeupDb: 4, bassGain: 2.5, lowMidGain: -2.2, dialogGain: 4.0, presenceGain: 2.0 },
        dialogue: { thresholdDb: -26, ratio: 4.8, attackMs: 6, releaseMs: 180, makeupDb: 4, bassGain: 0.5, lowMidGain: -3.5, dialogGain: 5.8, presenceGain: 3.0 },
        voice: { thresholdDb: -26, ratio: 4.8, attackMs: 6, releaseMs: 180, makeupDb: 4, bassGain: 0.5, lowMidGain: -3.5, dialogGain: 5.8, presenceGain: 3.0 },
        night: { thresholdDb: -30, ratio: 7.0, attackMs: 5, releaseMs: 260, makeupDb: 3.5, bassGain: -1.5, lowMidGain: -2.0, dialogGain: 4.8, presenceGain: 1.5 },
        laptop: { thresholdDb: -26, ratio: 5.2, attackMs: 5, releaseMs: 190, makeupDb: 5, bassGain: 1.5, lowMidGain: -4.2, dialogGain: 4.8, presenceGain: 3.5 },
        cinema: { thresholdDb: -22, ratio: 3.8, attackMs: 10, releaseMs: 200, makeupDb: 4, bassGain: 4.8, lowMidGain: -1.5, dialogGain: 2.8, presenceGain: 1.5 },
        bass: { thresholdDb: -22, ratio: 3.8, attackMs: 10, releaseMs: 200, makeupDb: 4, bassGain: 4.8, lowMidGain: -1.5, dialogGain: 2.8, presenceGain: 1.5 }
      }

      const cfg = profileConfigs[profileKey] || profileConfigs.auto
      const scaledMakeup = Number((cfg.makeupDb * amount).toFixed(1))
      const scaledRatio = Number(Math.max(1.5, Math.min(12, cfg.ratio * (0.85 + amount * 0.2))).toFixed(1))
      const filters = [
        `lavfi=[acompressor=threshold=${cfg.thresholdDb}dB:ratio=${scaledRatio}:attack=${cfg.attackMs}:release=${cfg.releaseMs}:makeup=${scaledMakeup}dB]`,
        `lavfi=[equalizer=f=90:width_type=o:width=1.3:g=${(cfg.bassGain * amount).toFixed(1)}]`,
        `lavfi=[equalizer=f=320:width_type=o:width=1.2:g=${(cfg.lowMidGain * amount).toFixed(1)}]`,
        `lavfi=[equalizer=f=2200:width_type=o:width=1.6:g=${(cfg.dialogGain * amount).toFixed(1)}]`,
        `lavfi=[equalizer=f=5000:width_type=o:width=1.4:g=${(cfg.presenceGain * amount).toFixed(1)}]`
      ]
      await this.sendMpvCommand(['set_property', 'af', filters.join(',')])
    } else {
      await this.sendMpvCommand(['set_property', 'af', ''])
    }
  }

  private registerIpcHandlers(): void {
    ipcMain.handle('mpv-is-available', () => isMpvAvailable())

    ipcMain.handle('mpv-open-player', async (_event, video: any) => {
      return this.openPlayer(video)
    })

    ipcMain.handle('mpv-close-player', async (_event, payload?: { streamId?: string | null }) => {
      await this.closePlayer({ streamId: payload?.streamId })
      return true
    })

    ipcMain.handle('mpv-get-initial-video', () => {
      return this.currentVideo
    })

    ipcMain.handle('mpv-sync-stream-id', (_event, streamId: string | null) => {
      this.activeStreamId = streamId
      const mainWin = this.deps.getMainWindow()
      if (mainWin && !mainWin.isDestroyed() && !mainWin.webContents.isDestroyed()) {
        mainWin.webContents.send('mpv-stream-changed', streamId)
      }
      return true
    })

    ipcMain.handle('mpv-set-minimized-dock', (_event, minimized: boolean) => {
      if (this.isPipMode) return false
      this.isMinimizedDock = Boolean(minimized)
      this.syncWindowBounds()
      return true
    })

    ipcMain.handle('mpv-set-pip-mode', (_event, enabled: boolean) => {
      return this.setPipMode(Boolean(enabled))
    })

    ipcMain.handle('mpv-get-pip-bounds', () => {
      if (!this.isPipMode || !this.overlayWindow || this.overlayWindow.isDestroyed()) return null
      return this.overlayWindow.getBounds()
    })

    ipcMain.on('mpv-set-pip-bounds', (_event, bounds: { x: number; y: number; width: number; height: number }, immediate?: boolean) => {
      if (this.isPipMode && bounds) {
        this.applyLivePipBounds(bounds, Boolean(immediate))
      }
    })

    ipcMain.handle('mpv-load-file', async (_event, filePath: string, opts?: { startSeconds?: number; paused?: boolean }) => {
      return this.handleLoadFile(filePath, opts)
    })

    ipcMain.handle('mpv-command', async (_event, cmd: string, ...args: any[]) => {
      switch (cmd) {
        case 'play':
          return this.sendMpvCommand(['set_property', 'pause', false])
        case 'pause':
          return this.sendMpvCommand(['set_property', 'pause', true])
        case 'seek': {
          const target = Number(args[0])
          if (!Number.isFinite(target)) return null
          return this.sendMpvCommand(['seek', Math.max(0, target), 'absolute'])
        }
        case 'setVolume': {
          const vol = Math.max(0, Math.min(1, Number(args[0] ?? 1)))
          return this.sendMpvCommand(['set_property', 'volume', Math.round(vol * 100)])
        }
        case 'setMute':
          return this.sendMpvCommand(['set_property', 'mute', Boolean(args[0])])
        case 'setSpeed': {
          const rate = Math.max(0.1, Math.min(5, Number(args[0] ?? 1)))
          return this.sendMpvCommand(['set_property', 'speed', rate])
        }
        case 'setAid': {
          const aid = args[0]
          return this.sendMpvCommand(['set_property', 'aid', aid === 'no' ? 'no' : Number(aid)])
        }
        case 'setSid': {
          const sid = args[0]
          return this.sendMpvCommand(['set_property', 'sid', sid === 'no' ? 'no' : Number(sid)])
        }
        case 'addExternalTorrentAudio': {
          const [torrentUrl, trackIndex] = args
          const resolved = await this.deps.resolveTorrentExternalAudio(String(torrentUrl), String(trackIndex))
          if (!resolved?.localPath) return { ok: false }
          await this.sendMpvCommand(['audio-add', resolved.localPath, 'select'])
          return { ok: true }
        }
        case 'setAspectMode': {
          const mode = args[0] as 'contain' | 'cover' | 'fill'
          if (mode === 'cover') {
            await this.sendMpvCommand(['set_property', 'keepaspect', true])
            await this.sendMpvCommand(['set_property', 'panscan', 1.0])
          } else if (mode === 'fill') {
            await this.sendMpvCommand(['set_property', 'panscan', 0.0])
            await this.sendMpvCommand(['set_property', 'keepaspect', false])
          } else {
            await this.sendMpvCommand(['set_property', 'panscan', 0.0])
            await this.sendMpvCommand(['set_property', 'keepaspect', true])
          }
          return true
        }
        case 'setEnhancements':
          await this.applyEnhancements(args[0] as MpvEnhancements)
          return true
        default:
          return null
      }
    })
  }
}
