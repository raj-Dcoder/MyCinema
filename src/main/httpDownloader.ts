import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import https from 'https'
import http from 'http'
import { app } from 'electron'
import * as db from './db'
import { ArchiveFormat, detectArchiveType, isGenericMediaTitle, parseTorrentTitle } from '../shared/downloadTitleParser'
import { parseContentDispositionFilename } from './downloadMetadata'

export interface HttpDownloadItem {
  id: string
  url: string
  fileName: string
  title: string
  savePath: string
  partPath: string
  totalBytes: number
  downloadedBytes: number
  status: 'downloading' | 'connecting' | 'paused' | 'done' | 'error' | 'queued'
  speed: number
  timeRemaining: number
  lastBytes: number
  lastTime: number
  abortController?: AbortController
  fileStream?: fs.WriteStream
  stream?: http.IncomingMessage
  throttledPaused?: boolean
  errorMessage?: string
  tmdbId?: number
  archiveType?: ArchiveFormat | null
  progressTimer?: NodeJS.Timeout
  referrer?: string
  resolveCookies?: (url: string) => Promise<string | undefined>
}

// Active in-flight HTTP downloads keyed by ID
const activeHttpDownloads = new Map<string, HttpDownloadItem>()

// Global HTTP bandwidth limiter (0 = unlimited)
let globalHttpSpeedLimitBytes = 0
let sharedHttpTokenBudget = 0
let httpThrottleTimer: NodeJS.Timeout | null = null

function resumeThrottledHttpStreams(): void {
  for (const item of activeHttpDownloads.values()) {
    if (item.throttledPaused && item.stream && !item.stream.destroyed && item.status === 'downloading') {
      item.throttledPaused = false
      try {
        item.stream.resume()
      } catch { /* ignore */ }
    }
  }
}

function stopHttpThrottleTimerIfIdle(): void {
  if (globalHttpSpeedLimitBytes <= 0 && httpThrottleTimer) {
    clearInterval(httpThrottleTimer)
    httpThrottleTimer = null
  }
}

function ensureHttpThrottleTimer(): void {
  if (globalHttpSpeedLimitBytes <= 0) {
    stopHttpThrottleTimerIfIdle()
    return
  }
  if (httpThrottleTimer) return
  httpThrottleTimer = setInterval(() => {
    if (globalHttpSpeedLimitBytes <= 0) {
      resumeThrottledHttpStreams()
      stopHttpThrottleTimerIfIdle()
      return
    }
    const effectiveLimit = Math.max(4096, Math.floor(globalHttpSpeedLimitBytes * 0.95))
    const refillPerTick = Math.max(2048, Math.floor(effectiveLimit / 20))
    const maxBurst = refillPerTick * 2
    sharedHttpTokenBudget = Math.min(maxBurst, sharedHttpTokenBudget + refillPerTick)
    if (sharedHttpTokenBudget > 0) {
      resumeThrottledHttpStreams()
    }
  }, 50)
  httpThrottleTimer.unref?.()
}

export function setGlobalHttpSpeedLimit(bytesPerSec: number): number {
  const clean = Number.isFinite(bytesPerSec) && bytesPerSec > 0 ? Math.floor(bytesPerSec) : 0
  globalHttpSpeedLimitBytes = clean
  if (clean <= 0) {
    sharedHttpTokenBudget = 0
    resumeThrottledHttpStreams()
    stopHttpThrottleTimerIfIdle()
  } else {
    // Start with a single 50ms slice (no initial burst) to avoid early speed spikes
    sharedHttpTokenBudget = Math.max(2048, Math.floor((clean * 0.95) / 20))
    ensureHttpThrottleTimer()
  }
  return globalHttpSpeedLimitBytes
}

export function getGlobalHttpSpeedLimit(): number {
  return globalHttpSpeedLimitBytes
}

// Progress callback registered by index.ts
type ProgressBroadcaster = (id: string, torrentLike: any, status: string, errorMessage?: string) => void
let progressBroadcaster: ProgressBroadcaster | null = null

type HttpCompleteCallback = (item: HttpDownloadItem) => void
let httpCompleteCallback: HttpCompleteCallback | null = null

export function registerHttpProgressBroadcaster(fn: ProgressBroadcaster): void {
  progressBroadcaster = fn
}

export function registerHttpCompleteCallback(fn: HttpCompleteCallback): void {
  httpCompleteCallback = fn
}

export function isHttpDownload(id: string): boolean {
  return activeHttpDownloads.has(id) || Boolean(
    db.getDownloads().find((d: any) => d.id === id && (d.magnet?.startsWith('http://') || d.magnet?.startsWith('https://')))
  )
}

export function getActiveHttpDownload(id: string): HttpDownloadItem | undefined {
  return activeHttpDownloads.get(id)
}

export function getActiveHttpDownloadCount(): number {
  return [...activeHttpDownloads.values()].filter(
    (i) => i.status === 'downloading' || i.status === 'connecting'
  ).length
}

let downloadDirResolver: (() => string) | null = null

export function registerDownloadDirResolver(fn: () => string): void {
  downloadDirResolver = fn
}

export function getDownloadRoot(): string {
  if (downloadDirResolver) {
    try {
      const resolved = downloadDirResolver()
      if (resolved && typeof resolved === 'string') return resolved
    } catch (err) {
      console.warn('[HttpDownloader] Resolver failed, falling back to default:', err)
    }
  }
  return path.join(app.getPath('downloads'), 'MyCinema')
}

export function getDownloadDestination(fileName: string, explicitRoot?: string, ensureUnique = false): { savePath: string; partPath: string } {
  const root = explicitRoot || getDownloadRoot()
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true })
  }
  let cleanName = fileName.replace(/[<>:"/\\|?*]+/g, '_')
  cleanName = cleanName.replace(/\.(part|crdownload|fdmdownload|!ut|bc!)$/i, '')
  if (ensureUnique) {
    const parsed = path.parse(cleanName)
    let candidate = cleanName
    for (let i = 2; i <= 50; i++) {
      const sp = path.join(root, candidate)
      if (!fs.existsSync(sp) && !fs.existsSync(`${sp}.part`)) {
        cleanName = candidate
        break
      }
      candidate = `${parsed.name} (${i})${parsed.ext}`
    }
  }
  const savePath = path.join(root, cleanName)
  const partPath = path.join(root, `${cleanName}.part`)
  return { savePath, partPath }
}

export async function safelyFinalizeDownloadFile(partPath: string, savePath: string, maxRetries = 15): Promise<boolean> {
  if (!fs.existsSync(partPath)) {
    return fs.existsSync(savePath)
  }

  // Allow OS file handles and antivirus filter drivers a moment to settle
  await new Promise(r => setTimeout(r, 200))

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      if (fs.existsSync(savePath)) {
        try {
          fs.unlinkSync(savePath)
        } catch (unlinkErr) {
          console.warn(`[HttpDownloader] Could not unlink existing file on attempt ${attempt}:`, unlinkErr)
        }
      }
      await fs.promises.rename(partPath, savePath)
      console.log(`[HttpDownloader] Successfully finalized file: ${savePath}`)
      return true
    } catch (err: any) {
      console.warn(`[HttpDownloader] Rename attempt ${attempt}/${maxRetries} failed (${err?.code || err?.message}). Retrying...`)
      if (attempt < maxRetries) {
        const waitTime = Math.min(1500, 200 + attempt * 150)
        await new Promise(r => setTimeout(r, waitTime))
      }
    }
  }

  // Fallback: try copyFile + unlink if rename fails (e.g. Windows cross-volume or persistent handle lock)
  try {
    console.log(`[HttpDownloader] Attempting fallback copyFile to finalize ${savePath}...`)
    await fs.promises.copyFile(partPath, savePath)
    try {
      await fs.promises.unlink(partPath)
    } catch (unlinkPartErr) {
      console.warn('[HttpDownloader] Could not unlink .part after copy:', unlinkPartErr)
    }
    return true
  } catch (copyErr) {
    console.error(`[HttpDownloader] Failed all attempts to finalize ${partPath} -> ${savePath}:`, copyErr)
    return false
  }
}

export async function repairPendingPartDownloads(): Promise<void> {
  try {
    const root = getDownloadRoot()
    if (!fs.existsSync(root)) return

    const entries = await fs.promises.readdir(root)
    for (const entry of entries) {
      if (entry.toLowerCase().endsWith('.part')) {
        const partPath = path.join(root, entry)
        const cleanName = entry.slice(0, -5)
        const savePath = path.join(root, cleanName)

        // Make sure it's not currently being downloaded
        const isActive = Array.from(activeHttpDownloads.values()).some(
          d => path.normalize(d.partPath).toLowerCase() === path.normalize(partPath).toLowerCase()
        )
        if (isActive) continue

        if (!fs.existsSync(savePath) && fs.existsSync(partPath)) {
          console.log(`[HttpDownloader] Found unfinalized .part file on startup: ${entry}`)
          const finalized = await safelyFinalizeDownloadFile(partPath, savePath, 5)
          if (finalized) {
            console.log(`[HttpDownloader] Auto-finalized orphan .part file: ${savePath}`)
            if (httpCompleteCallback) {
              httpCompleteCallback({
                id: '',
                url: '',
                fileName: cleanName,
                title: cleanName,
                savePath,
                partPath,
                totalBytes: 0,
                downloadedBytes: 0,
                status: 'done',
                speed: 0,
                timeRemaining: 0,
                lastBytes: 0,
                lastTime: Date.now()
              })
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn('[HttpDownloader] Startup part-repair error:', err)
  }
}

/**
 * Initiates an HTTP/HTTPS direct file download and registers it into MyCinema's downloads system.
 */
export async function startHttpDownload(params: {
  url: string
  fileName: string
  title?: string
  totalBytes?: number
  tmdbId?: number
  archiveType?: ArchiveFormat | null
  id?: string
  referrer?: string
  resolveCookies?: (url: string) => Promise<string | undefined>
}): Promise<string> {
  const id = params.id || crypto.randomUUID()
  const { savePath, partPath } = getDownloadDestination(params.fileName, undefined, true)
  const parsedFromFile = parseTorrentTitle(params.fileName, params.title)
  const title = params.title || (!isGenericMediaTitle(parsedFromFile.cleanTitle) ? parsedFromFile.cleanTitle : params.fileName.replace(/\.[^/.]+$/, '').replace(/[._]/g, ' '))
  const archiveType = params.archiveType ?? detectArchiveType(params.fileName) ?? detectArchiveType(params.url) ?? null

  // Check if partially downloaded
  let existingBytes = 0
  if (fs.existsSync(partPath)) {
    try {
      existingBytes = fs.statSync(partPath).size
    } catch {
      existingBytes = 0
    }
  }

  const item: HttpDownloadItem = {
    id,
    url: params.url,
    fileName: params.fileName,
    title,
    savePath,
    partPath,
    totalBytes: params.totalBytes || 0,
    downloadedBytes: existingBytes,
    status: 'downloading',
    speed: 0,
    timeRemaining: 0,
    lastBytes: existingBytes,
    lastTime: Date.now(),
    tmdbId: params.tmdbId,
    archiveType,
    referrer: params.referrer,
    resolveCookies: params.resolveCookies
  }

  activeHttpDownloads.set(id, item)

  // Persist into downloads SQLite table
  db.addDownload({
    id,
    title,
    name: params.fileName,
    magnet: params.url,
    progress: params.totalBytes && params.totalBytes > 0 ? (existingBytes / params.totalBytes) * 100 : 0,
    downloadSpeed: '0 B/s',
    timeRemaining: '—',
    status: 'downloading',
    size: params.totalBytes ? formatBytes(params.totalBytes) : '—',
    downloaded: formatBytes(existingBytes),
    tmdbId: params.tmdbId,
    downloadPath: savePath,
    archiveType
  })

  // Broadcast initial status
  notifyProgress(item, 'downloading')

  // Run the download worker stream
  runDownloadStream(item).catch(err => {
    if (item.status === 'paused' || item.status === 'queued' || item.abortController?.signal.aborted) {
      return
    }
    console.error(`[HttpDownloader] Stream error for ${item.fileName}:`, err)
    item.status = 'error'
    item.errorMessage = err?.message || 'Download failed'
    notifyProgress(item, 'error', item.errorMessage)
    activeHttpDownloads.delete(item.id)
  })

  return id
}

async function runDownloadStream(item: HttpDownloadItem, redirectCount = 0): Promise<void> {
  if (redirectCount > 8) {
    throw new Error('Too many HTTP redirects')
  }

  const urlObj = new URL(item.url)
  const isHttps = urlObj.protocol === 'https:'
  const client = isHttps ? https : http

  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Accept': '*/*',
    'Connection': 'keep-alive'
  }
  if (item.referrer) {
    headers['Referer'] = item.referrer
  }
  if (item.resolveCookies) {
    try {
      const cookieHeader = await item.resolveCookies(item.url)
      if (cookieHeader) headers['Cookie'] = cookieHeader
    } catch {}
  }

  if (item.downloadedBytes > 0) {
    headers['Range'] = `bytes=${item.downloadedBytes}-`
  }

  const abortController = new AbortController()
  item.abortController = abortController

  return new Promise((resolve, reject) => {
    const req = client.get(item.url, {
      headers,
      signal: abortController.signal
    }, async (res) => {
      // Handle HTTP redirects
      if (res.statusCode && [301, 302, 303, 307, 308].includes(res.statusCode)) {
        const redirectUrl = res.headers.location
        if (redirectUrl) {
          res.resume()
          const resolved = new URL(redirectUrl, item.url).toString()
          console.log(`[HttpDownloader] Redirecting to: ${resolved}`)
          item.url = resolved
          runDownloadStream(item, redirectCount + 1).then(resolve).catch(reject)
          return
        }
      }

      if (res.statusCode === 416) {
        res.resume()
        const cr = res.headers['content-range']
        const match416 = typeof cr === 'string' ? cr.match(/\/(\d+)$/) : null
        const serverTotal = match416 ? parseInt(match416[1], 10) : 0
        if (item.downloadedBytes > 0 && serverTotal > 0 && item.downloadedBytes >= serverTotal && fs.existsSync(item.partPath)) {
          const finalized = await safelyFinalizeDownloadFile(item.partPath, item.savePath)
          if (finalized) {
            item.totalBytes = item.downloadedBytes
            item.status = 'done'
            item.speed = 0
            item.timeRemaining = 0
            notifyProgress(item, 'done')
            if (httpCompleteCallback) {
              try { httpCompleteCallback(item) } catch {}
            }
            activeHttpDownloads.delete(item.id)
            resolve()
            return
          }
        }
        reject(new Error('HTTP 416 Range Not Satisfiable (partial file preserved; try fresh download if mirror rotated)'))
        return
      }

      if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
        res.resume()
        reject(new Error(`HTTP Server returned status ${res.statusCode}`))
        return
      }

      // Parse Content-Range / Content-Length to determine the true authoritative total size of the file
      const contentRange = res.headers['content-range']
      const contentLength = res.headers['content-length']
      if (contentRange) {
        const match = contentRange.match(/\/(\d+)$/)
        if (match) {
          const totalFromRange = parseInt(match[1], 10)
          if (Number.isFinite(totalFromRange) && totalFromRange > 0) {
            item.totalBytes = totalFromRange
          }
        }
      } else if (contentLength) {
        const parsedLen = parseInt(contentLength, 10)
        if (Number.isFinite(parsedLen) && parsedLen > 0) {
          if (res.statusCode === 206 && item.downloadedBytes > 0) {
            item.totalBytes = item.downloadedBytes + parsedLen
          } else {
            item.totalBytes = parsedLen
          }
        }
      }

      // Inspect response headers for archive MIME type or clearer Content-Disposition filename
      const rawContentType = Array.isArray(res.headers['content-type'])
        ? res.headers['content-type'][0]
        : res.headers['content-type']
      if (
        rawContentType &&
        /^text\/html\b/i.test(rawContentType) &&
        /\.(mkv|mp4|avi|mov|webm|m4v|ts|zip|rar|7z|tar|gz)$/i.test(item.fileName)
      ) {
        res.resume()
        reject(new Error('Host returned an HTML page instead of the file (link may have expired or require verification).'))
        return
      }
      const rawContentDisp = Array.isArray(res.headers['content-disposition'])
        ? res.headers['content-disposition'][0]
        : res.headers['content-disposition']
      const cdFileName = parseContentDispositionFilename(rawContentDisp)
      const detectedHeaderArchive =
        detectArchiveType(cdFileName, rawContentType) ||
        detectArchiveType(item.fileName, rawContentType) ||
        detectArchiveType(item.url, rawContentType)

      if (detectedHeaderArchive && !item.archiveType) {
        item.archiveType = detectedHeaderArchive
      }

      // If server returned a fresh Content-Disposition filename or archive MIME on an extensionless file before any bytes are written
      if (item.downloadedBytes === 0 && !fs.existsSync(item.partPath)) {
        const curParsed = parseTorrentTitle(item.fileName, item.title)
        const cdParsed = cdFileName ? parseTorrentTitle(cdFileName) : null
        let updatedName = item.fileName

        if (
          cdFileName &&
          cdParsed &&
          !isGenericMediaTitle(cdParsed.cleanTitle) &&
          (isGenericMediaTitle(curParsed.cleanTitle) || !path.extname(item.fileName))
        ) {
          updatedName = cdFileName
          if (isGenericMediaTitle(item.title)) {
            item.title = cdParsed.cleanTitle
          }
        } else if (item.archiveType && !path.extname(updatedName)) {
          updatedName = `${updatedName}.${item.archiveType}`
        }

        if (updatedName !== item.fileName) {
          const explicitRoot = path.dirname(item.savePath)
          const nextDest = getDownloadDestination(updatedName, explicitRoot, true)
          item.fileName = path.basename(nextDest.savePath)
          item.savePath = nextDest.savePath
          item.partPath = nextDest.partPath
        }
      }

      // If server does not support range and returned 200 instead of 206, reset offset
      const isRangeResponse = res.statusCode === 206
      const fileFlags = (item.downloadedBytes > 0 && isRangeResponse) ? 'a' : 'w'
      if (!isRangeResponse && item.downloadedBytes > 0) {
        item.downloadedBytes = 0
        item.lastBytes = 0
      }

      const fileStream = fs.createWriteStream(item.partPath, { flags: fileFlags })
      item.fileStream = fileStream
      item.stream = res
      item.throttledPaused = false

      res.on('data', (chunk: Buffer) => {
        item.downloadedBytes += chunk.length
        if (item.totalBytes > 0 && item.downloadedBytes > item.totalBytes) {
          item.totalBytes = item.downloadedBytes
        }
        if (globalHttpSpeedLimitBytes > 0 && item.status === 'downloading') {
          sharedHttpTokenBudget -= chunk.length
          if (sharedHttpTokenBudget <= 0 && !item.throttledPaused && !res.destroyed) {
            item.throttledPaused = true
            try {
              res.pause()
            } catch { /* ignore */ }
          }
        }
      })

      res.pipe(fileStream)

      const cleanupTimer = () => {
        item.throttledPaused = false
        item.stream = undefined
        if (item.progressTimer) {
          clearInterval(item.progressTimer)
          item.progressTimer = undefined
        }
      }

      item.progressTimer = setInterval(() => {
        if (item.status !== 'downloading' || abortController.signal.aborted) {
          cleanupTimer()
          return
        }
        calculateSpeedAndEta(item)
      }, 1000)

      fileStream.on('finish', () => {
        cleanupTimer()
        fileStream.close(async () => {
          if (item.status === 'downloading') {
            // Check for premature completion / dropped connection
            if (item.totalBytes > 0 && item.downloadedBytes < (item.totalBytes - 1024)) {
              console.warn(`[HttpDownloader] Stream ended prematurely: got ${item.downloadedBytes} / ${item.totalBytes} bytes.`)
              if (redirectCount < 5) {
                console.log(`[HttpDownloader] Auto-resuming download for ${item.fileName}...`)
                setTimeout(() => {
                  runDownloadStream(item, redirectCount + 1).then(resolve).catch(reject)
                }, 1500)
                return
              }
              item.status = 'error'
              item.errorMessage = 'Download interrupted prematurely'
              notifyProgress(item, 'error', item.errorMessage)
              resolve()
              return
            }

            const finalized = await safelyFinalizeDownloadFile(item.partPath, item.savePath)
            if (finalized) {
              if (item.downloadedBytes > 0) {
                item.totalBytes = Math.max(item.totalBytes, item.downloadedBytes)
              }
              item.status = 'done'
              item.speed = 0
              item.timeRemaining = 0
              notifyProgress(item, 'done')
              console.log(`[HttpDownloader] Download completed successfully: ${item.savePath}`)
              if (httpCompleteCallback) {
                try {
                  httpCompleteCallback(item)
                } catch (cbErr) {
                  console.error('[HttpDownloader] Complete callback error:', cbErr)
                }
              }
            } else {
              console.error(`[HttpDownloader] Download finished but file could not be renamed from .part: ${item.partPath}`)
              item.status = 'error'
              item.errorMessage = 'Download finished, but the temporary file is locked by another process. Close any app using it and retry.'
              notifyProgress(item, 'error', item.errorMessage)
            }
            activeHttpDownloads.delete(item.id)
            resolve()
          } else {
            resolve()
          }
        })
      })

      fileStream.on('error', (err) => {
        cleanupTimer()
        reject(err)
      })
    })

    req.on('error', (err: any) => {
      if (item.progressTimer) {
        clearInterval(item.progressTimer)
        item.progressTimer = undefined
      }
      if (abortController.signal.aborted) {
        // Normal abort on pause / cancel
        resolve()
      } else {
        reject(err)
      }
    })
  })
}

function existingOrSum(existing: number, fromHeader: number, status?: number): number {
  if (status === 206) {
    return existing + fromHeader
  }
  return fromHeader
}

function calculateSpeedAndEta(item: HttpDownloadItem): void {
  const now = Date.now()
  const elapsedSec = (now - item.lastTime) / 1000
  if (elapsedSec <= 0) return

  const bytesDelta = item.downloadedBytes - item.lastBytes
  item.speed = Math.max(0, bytesDelta / elapsedSec)
  item.lastBytes = item.downloadedBytes
  item.lastTime = now

  if (item.totalBytes > 0 && item.speed > 0) {
    const remainingBytes = Math.max(0, item.totalBytes - item.downloadedBytes)
    item.timeRemaining = (remainingBytes / item.speed) * 1000 // ms
  } else {
    item.timeRemaining = 0
  }

  notifyProgress(item, 'downloading')
}

function notifyProgress(item: HttpDownloadItem, status: string, errorMessage?: string): void {
  if (!progressBroadcaster) return
  if (item.downloadedBytes > item.totalBytes && item.totalBytes > 0) {
    item.totalBytes = item.downloadedBytes
  }
  const total = Math.max(item.totalBytes, item.downloadedBytes)
  let progressRatio = 0
  if (status === 'done') {
    progressRatio = 1
  } else if (total > 0) {
    progressRatio = Math.min(0.999, Math.max(0, item.downloadedBytes / total))
  }

  progressBroadcaster(
    item.id,
    {
      progress: progressRatio,
      downloadSpeed: item.status === 'paused' || item.status === 'queued' || item.status === 'done' ? 0 : item.speed,
      timeRemaining: item.status === 'paused' || item.status === 'queued' || item.status === 'done' ? 0 : item.timeRemaining,
      length: total,
      downloaded: item.downloadedBytes,
      name: item.fileName,
      path: item.savePath,
      _myCinemaTitle: item.title,
      _myCinemaName: item.fileName,
      _myCinemaPath: item.savePath,
      _myCinemaArchiveType: item.archiveType ?? detectArchiveType(item.fileName) ?? null
    },
    status,
    errorMessage
  )
}

export function pauseHttpDownload(id: string, newStatus: 'paused' | 'queued' = 'paused'): boolean {
  const item = activeHttpDownloads.get(id)
  if (!item) {
    // Check if recorded in DB
    const row = db.getDownloads().find((d: any) => d.id === id)
    if (row) {
      row.status = newStatus
      row.downloadSpeed = '0 B/s'
      row.timeRemaining = '—'
      db.updateDownload(row)
      return true
    }
    return false
  }

  item.status = newStatus
  item.speed = 0
  item.timeRemaining = 0
  if (item.progressTimer) {
    clearInterval(item.progressTimer)
    item.progressTimer = undefined
  }
  if (item.abortController) {
    item.abortController.abort()
  }
  if (item.fileStream) {
    item.fileStream.close()
  }

  const row = db.getDownloads().find((d: any) => d.id === id)
  if (row) {
    row.status = newStatus
    row.downloadSpeed = '0 B/s'
    row.timeRemaining = '—'
    try { db.updateDownload(row) } catch {}
  }

  notifyProgress(item, newStatus)
  return true
}

export async function resumeHttpDownload(
  id: string,
  extra?: { referrer?: string; resolveCookies?: (url: string) => Promise<string | undefined> }
): Promise<boolean> {
  const row = db.getDownloads().find((d: any) => d.id === id)
  if (!row) return false

  let item = activeHttpDownloads.get(id)
  if (!item) {
    let savePath = row.downloadPath || row.download_path
    let partPath = ''
    if (savePath) {
      if (savePath.toLowerCase().endsWith('.part')) {
        partPath = savePath
        savePath = savePath.slice(0, -5)
      } else {
        partPath = `${savePath}.part`
      }
    } else {
      const dest = getDownloadDestination(row.name || row.title)
      savePath = dest.savePath
      partPath = dest.partPath
    }
    let existingBytes = 0
    if (fs.existsSync(partPath)) {
      try { existingBytes = fs.statSync(partPath).size } catch {}
    }
    const parsedTotalBytes = parseFormattedSizeToBytes(row.size)

    item = {
      id,
      url: row.magnet,
      fileName: row.name || row.title,
      title: row.title,
      savePath,
      partPath,
      totalBytes: parsedTotalBytes,
      downloadedBytes: existingBytes,
      status: 'downloading',
      speed: 0,
      timeRemaining: 0,
      lastBytes: existingBytes,
      lastTime: Date.now(),
      tmdbId: row.tmdbId ?? row.tmdb_id,
      archiveType: row.archiveType ?? row.archive_type ?? detectArchiveType(row.name || savePath) ?? detectArchiveType(row.magnet) ?? null,
      referrer: extra?.referrer,
      resolveCookies: extra?.resolveCookies
    }
    activeHttpDownloads.set(id, item)
  } else {
    if (extra?.referrer && !item.referrer) item.referrer = extra.referrer
    if (extra?.resolveCookies && !item.resolveCookies) item.resolveCookies = extra.resolveCookies
  }

  item.status = 'downloading'
  item.lastTime = Date.now()
  item.lastBytes = item.downloadedBytes

  const dlRow = {
    ...row,
    status: 'downloading',
    downloadSpeed: '0 B/s'
  }
  try { db.updateDownload(dlRow) } catch {}

  notifyProgress(item, 'downloading')
  runDownloadStream(item).catch(err => {
    if (item.status === 'paused' || item.status === 'queued' || item.abortController?.signal.aborted) {
      return
    }
    console.error(`[HttpDownloader] Resume error for ${item?.fileName}:`, err)
    if (item) {
      item.status = 'error'
      item.errorMessage = err?.message || 'Resume failed'
      notifyProgress(item, 'error', item.errorMessage)
      activeHttpDownloads.delete(item.id)
    }
  })

  return true
}

export function getHttpDownloadDeleteTargets(id: string): string[] {
  const targets = new Set<string>()
  const item = activeHttpDownloads.get(id)
  if (item) {
    if (item.partPath) targets.add(item.partPath)
    if (item.savePath) targets.add(item.savePath)
  }
  const row = db.getDownloads().find((d: any) => d.id === id)
  if (row) {
    const savePath = row.download_path || getDownloadDestination(row.name || row.title).savePath
    if (savePath) {
      targets.add(`${savePath}.part`)
      targets.add(savePath)
    }
  }
  return Array.from(targets)
}

export function cancelHttpDownload(id: string, deleteFile = false): boolean {
  const item = activeHttpDownloads.get(id)
  if (item) {
    item.status = 'paused'
    if (item.progressTimer) {
      clearInterval(item.progressTimer)
      item.progressTimer = undefined
    }
    if (item.abortController) item.abortController.abort()
    if (item.fileStream) item.fileStream.close()
    if (deleteFile) {
      try { if (fs.existsSync(item.partPath)) fs.unlinkSync(item.partPath) } catch {}
      try { if (fs.existsSync(item.savePath)) fs.unlinkSync(item.savePath) } catch {}
    }
    activeHttpDownloads.delete(id)
  }

  const row = db.getDownloads().find((d: any) => d.id === id)
  if (row && deleteFile) {
    const savePath = row.download_path || getDownloadDestination(row.name || row.title).savePath
    const partPath = `${savePath}.part`
    try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath) } catch {}
    try { if (fs.existsSync(savePath)) fs.unlinkSync(savePath) } catch {}
  }

  return true
}

export function pauseAllActiveHttpDownloads(): void {
  for (const [id, item] of activeHttpDownloads.entries()) {
    if (item.status === 'downloading' || item.status === 'connecting') {
      pauseHttpDownload(id, 'paused')
    }
  }
}

function parseFormattedSizeToBytes(sizeStr?: string | null): number {
  if (!sizeStr || typeof sizeStr !== 'string') return 0
  const m = sizeStr.trim().match(/^([\d.]+)\s*(B|KB|MB|GB|TB|PB)$/i)
  if (!m) return 0
  const val = parseFloat(m[1])
  if (!Number.isFinite(val) || val <= 0) return 0
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  const idx = units.indexOf(m[2].toUpperCase())
  return idx >= 0 ? Math.round(val * Math.pow(1024, idx)) : 0
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0 || !Number.isFinite(bytes)) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  const i = Math.min(sizes.length - 1, Math.max(0, Math.floor(Math.log(bytes) / Math.log(k))))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i]
}
