import fs from 'fs'
import path from 'path'
import { addVideo, getVideos, updateVideoMetadata, deleteVideo, getDownloadById, getDownloadByTorrentName, updateVideoFilePath } from './db'
import { fetchTmdbMetadata, hasCachedTmdbSidecar } from './tmdb'
import ffmpeg from 'fluent-ffmpeg'
import ffmpegStatic from 'ffmpeg-static'
import ffprobeStatic from 'ffprobe-static'

import { app, BrowserWindow } from 'electron'

// Set ffmpeg/ffprobe paths
const isDev = !app.isPackaged
const ffmpegPath = isDev 
  ? path.join(app.getAppPath(), 'node_modules', 'ffmpeg-static', 'ffmpeg.exe') 
  : path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')
  
const ffprobePath = isDev 
  ? path.join(app.getAppPath(), 'node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe')
  : path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe')

ffmpeg.setFfprobePath(ffprobePath)
ffmpeg.setFfmpegPath(ffmpegPath)

const VIDEO_EXTENSIONS = ['.mp4', '.mkv', '.avi', '.mov', '.webm', '.flv', '.wmv', '.mpg', '.mpeg', '.mpe', '.mpv', '.m2v', '.m4v', '.ts', '.m2ts', '.mts', '.vob', '.rm', '.rmvb', '.asf', '.ogv', '.3gp', '.3g2', '.amv', '.nsv', '.roq', '.svi', '.divx', '.xvid', '.dat', '.f4v', '.f4p']
const LIBRARY_UPDATE_DEBOUNCE_MS = 1200

function normalizeVideoPath(filePath: string) {
  return path.normalize(filePath).toLowerCase()
}

function sendLibraryUpdated() {
  BrowserWindow.getAllWindows().forEach(w => {
    try {
      if (!w.isDestroyed() && !w.webContents.isDestroyed()) {
        w.webContents.send('library-updated')
      }
    } catch {}
  })
}

function createLibraryUpdateNotifier() {
  let timer: ReturnType<typeof setTimeout> | null = null

  const flush = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    sendLibraryUpdated()
  }

  const schedule = () => {
    if (timer) return
    timer = setTimeout(flush, LIBRARY_UPDATE_DEBOUNCE_MS)
  }

  return { schedule, flush }
}

async function getVideoDuration(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      console.warn(`[Scanner] ffprobe timed out after 15s for: ${filePath}`)
      resolve(0)
    }, 15000)

    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) {
        console.error(`Error probing file ${filePath}:`, err)
        resolve(0)
      } else {
        resolve(metadata.format.duration || 0)
      }
    })
  })
}

interface VideoMetadata {
  title: string
  file_path: string
  type: 'movie' | 'series' | 'video'
  series_name?: string
  season?: number
  episode?: number
  year?: number
}

function hasAnyPattern(value: string, patterns: RegExp[]) {
  return patterns.some(pattern => pattern.test(value))
}

function classifyNonSeriesFile(filePath: string, duration: number, year?: number): 'movie' | 'video' {
  const fileName = path.basename(filePath, path.extname(filePath))
  const folderParts = path.dirname(filePath).split(path.sep).slice(-4)
  const context = [fileName, ...folderParts].join(' ').toLowerCase()

  const releasePatterns = [
    /\b(480p|720p|1080p|1440p|2160p|4k|uhd)\b/i,
    /\b(web[- .]?dl|webrip|bluray|b[dr]rip|hdrip|dvdrip|remux|hdtv)\b/i,
    /\b(x264|x265|h\.?264|h\.?265|hevc|av1|aac|dts|ddp?5\.1|10bit)\b/i,
    /\b(dual audio|multi audio|esub|proper|repack|extended|uncut|remastered)\b/i
  ]
  const movieFolderPatterns = [
    /\b(movie|movies|film|films|cinema|hollywood|bollywood|tollywood|kollywood)\b/i
  ]
  const videoFolderPatterns = [
    /\b(video|videos|clips|recordings?|captures?|screen ?recordings?|camera|dcim|lecture|lectures|course|courses|tutorials?|classes|meet|zoom)\b/i
  ]
  const personalVideoPatterns = [
    /^(vid|img|dsc|mov|mvi|wa|whatsapp)[-_ ]?\d{4,}/i,
    /\b(screen ?recording|recording|capture|obs|gameplay|meeting|zoom|google meet|lecture|tutorial|class|course|lesson|webinar|vlog|sample|clip)\b/i,
    /\b(youtube|y2mate|screenrec|bandicam|camtasia)\b/i,
    /\d{4}[-_]\d{2}[-_]\d{2}|\d{8}[-_]\d{6}/
  ]

  const hasReleaseSignal = hasAnyPattern(context, releasePatterns)
  const hasMovieFolder = hasAnyPattern(context, movieFolderPatterns)
  const hasVideoFolder = hasAnyPattern(context, videoFolderPatterns)
  const hasPersonalSignal = hasAnyPattern(context, personalVideoPatterns)
  const hasYear = typeof year === 'number'
  const isShort = duration > 0 && duration < 3600
  if (hasPersonalSignal || (hasVideoFolder && !hasReleaseSignal && !hasMovieFolder && !hasYear && duration < 3600)) return 'video'
  if (isShort && !hasReleaseSignal && !hasMovieFolder && !hasYear) return 'video'
  if (hasYear || hasReleaseSignal || hasMovieFolder) return 'movie'

  return 'video'
}

const IGNORED_SCAN_FOLDERS = new Set([
  'windows',
  'system32',
  'syswow64',
  'program files',
  'program files (x86)',
  'programdata',
  '$recycle.bin',
  'system volume information',
  'recovery',
  'appdata',
  '$windows.~bt',
  '$windows.~ws',
  'node_modules',
  '.git',
  '.cache'
])

export function isRootOrSystemDirectory(targetPath: string): boolean {
  if (!targetPath || typeof targetPath !== 'string') return true
  const resolved = path.resolve(targetPath)
  const parsed = path.parse(resolved)

  // Check if target is a drive root (e.g. "C:\", "D:\", "/", "\" )
  if (resolved === parsed.root || /^[a-zA-Z]:[\\/]?$/.test(targetPath.trim())) {
    return true
  }

  // Check for critical system directories
  const baseName = parsed.base.toLowerCase()
  if (IGNORED_SCAN_FOLDERS.has(baseName)) {
    return true
  }

  // Prevent scanning anything inside Windows OS directory
  const winDir = process.env.WINDIR || process.env.SYSTEMROOT || 'C:\\Windows'
  if (winDir && resolved.toLowerCase().startsWith(path.resolve(winDir).toLowerCase())) {
    return true
  }

  return false
}

async function getAllFiles(
  dirPath: string,
  fileList: string[] = [],
  currentDepth: number = 0,
  visitedDirs: Set<string> = new Set()
): Promise<string[]> {
  if (currentDepth > 8) return fileList
  try {
    const realDir = await fs.promises.realpath(dirPath)
    const key = realDir.toLowerCase()
    if (visitedDirs.has(key)) return fileList
    visitedDirs.add(key)
  } catch {
    return fileList
  }

  let files: string[]
  try {
    files = await fs.promises.readdir(dirPath)
  } catch (err: any) {
    console.warn(`[Scanner] Skipping unreadable folder "${dirPath}": ${err.message}`)
    return fileList
  }

  for (const file of files) {
    if (IGNORED_SCAN_FOLDERS.has(file.toLowerCase()) || file.startsWith('._extract_')) continue
    const filePath = path.join(dirPath, file)
    let stat: fs.Stats
    try {
      stat = await fs.promises.stat(filePath)
    } catch (err: any) {
      console.warn(`[Scanner] Skipping inaccessible path "${filePath}": ${err.message}`)
      continue
    }

    if (stat.isDirectory()) {
      await getAllFiles(filePath, fileList, currentDepth + 1, visitedDirs)
    } else if (VIDEO_EXTENSIONS.includes(path.extname(file).toLowerCase())) {
      fileList.push(filePath)
    }
  }

  return fileList
}

async function findLocalPoster(videoPath: string): Promise<string | null> {
  const dir = path.dirname(videoPath)
  const posterNames = ['poster.jpg', 'poster.png', 'folder.jpg', 'cover.jpg', 'cover.png']
  
  for (const name of posterNames) {
    const fullPath = path.join(dir, name)
    if (fs.existsSync(fullPath)) return fullPath
  }
  
  // Also check for image with same name as video
  const baseName = path.basename(videoPath, path.extname(videoPath))
  const sameNameJpg = path.join(dir, `${baseName}.jpg`)
  const sameNamePng = path.join(dir, `${baseName}.png`)
  if (fs.existsSync(sameNameJpg)) return sameNameJpg
  if (fs.existsSync(sameNamePng)) return sameNamePng
  
  return null
}

function getCachedPosterTmdbId(posterPath?: string | null): number | null | undefined {
  if (!posterPath) return undefined

  const parsed = path.parse(posterPath)
  const sidecarPath = path.join(parsed.dir, `${parsed.name}.json`)
  if (!fs.existsSync(sidecarPath)) return undefined

  try {
    const sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'))
    return typeof sidecar.tmdb_id === 'number' ? sidecar.tmdb_id : null
  } catch {
    return undefined
  }
}

export async function extractOfflineThumbnail(videoPath: string, videoId: number, duration: number = 0, timestamp?: number): Promise<string | null> {
  const posterDir = path.join(app.getPath('userData'), 'posters')
  if (!fs.existsSync(posterDir)) {
    fs.mkdirSync(posterDir, { recursive: true })
  }
  return new Promise((resolve) => {
    const ext = '.jpg'
    const fileName = typeof timestamp === 'number'
      ? `${videoId}-snap-${Math.round(timestamp)}${ext}`
      : `${videoId}-snap${ext}`
    const localPath = path.join(posterDir, fileName)
    
    if (typeof timestamp !== 'number' && fs.existsSync(localPath)) {
      const stats = fs.statSync(localPath)
      if (stats.size > 0) {
        console.log(`[FFMPEG] Cache Hit: Snapshot for ${videoId} already exists on disk.`)
        resolve(localPath)
        return
      } else {
        console.warn(`[FFMPEG] Found corrupted 0-byte ghost thumb at ${localPath}. Purging and regenerating...`)
        try { fs.unlinkSync(localPath) } catch (e) {}
      }
    }

    let stamp = 1
    if (typeof timestamp === 'number' && timestamp >= 0) {
      stamp = timestamp
    } else if (duration > 10) {
      stamp = Math.min(10, Math.max(2, duration * 0.1))
    } else if (duration > 0 && duration < 2) {
      stamp = 0.1
    }

    ffmpeg(videoPath)
      .screenshots({
        timestamps: [stamp],
        filename: fileName,
        folder: posterDir
      })
      .on('end', () => {
        if (fs.existsSync(localPath)) {
          const stats = fs.statSync(localPath)
          if (stats.size > 0) {
            console.log(`[FFMPEG] Extracted frame to ${localPath}`)
            return resolve(localPath)
          } else {
            fs.unlinkSync(localPath) // cleanup corrupted 0 byte file
          }
        }
        console.error(`[FFMPEG] Failed: file not generated correctly at ${localPath}`)
        resolve(null)
      })
      .on('error', (err) => {
        console.error('[FFMPEG] Thumbnail extraction failed:', err.message)
        resolve(null)
      })
  })
}

let scanFolderQueue: Promise<void> = Promise.resolve()

export function scanFolder(rootPath: string): Promise<void> {
  const next = scanFolderQueue.then(
    () => runScanFolderInternal(rootPath),
    () => runScanFolderInternal(rootPath)
  )
  scanFolderQueue = next.catch(() => {})
  return next
}

async function runScanFolderInternal(rootPath: string) {
  const libraryUpdates = createLibraryUpdateNotifier()
  const allInitialVideos = getVideos()
  const videoByPath = new Map(
    (allInitialVideos as any[]).map(video => [normalizeVideoPath(video.file_path), video])
  )
  const seriesMetaCache = new Map<string, any>()
  for (const video of allInitialVideos as any[]) {
    if (video.type === 'series' && video.series_name && video.tmdb_id && video.poster_path && !video.poster_path.includes('-snap.jpg')) {
      const sKey = video.series_name.trim().toLowerCase()
      if (!seriesMetaCache.has(sKey)) {
        seriesMetaCache.set(sKey, {
          poster_path: video.poster_path,
          backdrop_path: video.backdrop_path,
          overview: video.overview,
          tagline: video.tagline,
          genres: video.genres,
          tmdb_id: video.tmdb_id,
          vote_average: video.vote_average,
          release_year: video.release_year
        })
      }
    }
  }

  // 0. Repair any legacy videos in DB that were mistakenly indexed with .part extension
  for (const dbVideo of allInitialVideos as any[]) {
    if (typeof dbVideo.file_path === 'string' && dbVideo.file_path.toLowerCase().endsWith('.part')) {
      const targetPath = dbVideo.file_path.slice(0, -5)
      if (fs.existsSync(targetPath)) {
        console.log(`[Scanner] Auto-repairing legacy .part video in DB: "${dbVideo.file_path}" -> "${targetPath}"`)
        updateVideoFilePath(dbVideo.id, targetPath)
        videoByPath.delete(normalizeVideoPath(dbVideo.file_path))
        dbVideo.file_path = targetPath
        videoByPath.set(normalizeVideoPath(targetPath), dbVideo)
      } else if (fs.existsSync(dbVideo.file_path)) {
        try {
          fs.renameSync(dbVideo.file_path, targetPath)
          console.log(`[Scanner] Finalized .part video on disk and updated DB: "${targetPath}"`)
          updateVideoFilePath(dbVideo.id, targetPath)
          videoByPath.delete(normalizeVideoPath(dbVideo.file_path))
          dbVideo.file_path = targetPath
          videoByPath.set(normalizeVideoPath(targetPath), dbVideo)
        } catch (e) {
          console.warn(`[Scanner] Could not rename .part video:`, e)
        }
      }
    }
  }

  // 1. Purge missing files ONLY inside the folder currently being scanned
  // (so temporarily unplugged external drives or other watched folders keep their metadata/progress).
  const normRoot = path.normalize(rootPath)
  const rootPrefix = (normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`).toLowerCase()
  const normRootLower = normRoot.toLowerCase()
  const rootExists = fs.existsSync(normRoot)

  if (rootExists) {
    for (const dbVideo of allInitialVideos as any[]) {
      const dbPathLower = normalizeVideoPath(dbVideo.file_path || '')
      if (dbPathLower !== normRootLower && !dbPathLower.startsWith(rootPrefix)) continue
      if (!fs.existsSync(dbVideo.file_path)) {
        console.log(`[Scanner] Purging physically deleted file from DB: ${dbVideo.file_path}`)
        deleteVideo(dbVideo.id)
        videoByPath.delete(dbPathLower)

        // Reclaim disk space if it was a dynamically generated extraction
        if (dbVideo.poster_path && dbVideo.poster_path.includes('-snap.jpg')) {
          try {
            if (fs.existsSync(dbVideo.poster_path)) {
              fs.unlinkSync(dbVideo.poster_path)
            }
          } catch {}
        }
        libraryUpdates.schedule()
      }
    }
  }

  // Load download folder paths ONCE per scan rather than synchronously inside the file loop.
  const defaultDlPath = path.normalize(path.join(app.getPath('downloads'), 'MyCinema'))
  let customDlPath: string | null = null
  try {
    const raw = fs.readFileSync(path.join(app.getPath('userData'), 'app-settings.json'), 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed.downloadPath && typeof parsed.downloadPath === 'string' && parsed.downloadPath.trim()) {
      customDlPath = path.normalize(parsed.downloadPath.trim())
    }
  } catch {}
  const dlCandidateRoots = [customDlPath, defaultDlPath].filter(Boolean) as string[]

  const videoFiles = await getAllFiles(rootPath)
  let libraryChanged = false

  for (const filePath of videoFiles) {
    const fileStat = await fs.promises.stat(filePath).catch(() => null)
    const fileSize = fileStat?.size || 0
    const fileMtime = fileStat ? Math.round(fileStat.mtimeMs) : 0
    const normalizedFilePath = normalizeVideoPath(filePath)
    const existingBeforeScan = videoByPath.get(normalizedFilePath)

    const metadata = parseFilename(filePath)
    // Skip expensive ffprobe spawn on unchanged files that already have duration cached.
    const unchangedWithDuration = Boolean(
      existingBeforeScan &&
      Number(existingBeforeScan.duration) > 0 &&
      Number(existingBeforeScan.file_size) === fileSize &&
      Math.abs(Number(existingBeforeScan.file_mtime) - fileMtime) < 1500
    )
    const duration = unchangedWithDuration ? Number(existingBeforeScan.duration) : await getVideoDuration(filePath)
    if (metadata.type === 'movie') {
      metadata.type = classifyNonSeriesFile(filePath, duration, metadata.year)
    }
    const localPoster = await findLocalPoster(filePath)
    
    // ─── Link with Download ──────────────────────────────────────────────────
    // If the file is inside the MyCinema downloads folder, try to find a matching 
    // download record to inherit its TMDB ID (prevents metadata mismatch)
    let tmdbIdFromDownload: number | null = null
    let downloadMediaType: string | null = null
    try {
      const normFilePath = path.normalize(filePath)
      const normFileLower = normFilePath.toLowerCase()

      for (const dlPath of dlCandidateRoots) {
        const dlPrefix = (dlPath.endsWith(path.sep) ? dlPath : `${dlPath}${path.sep}`).toLowerCase()
        if (normFileLower === dlPath.toLowerCase() || normFileLower.startsWith(dlPrefix)) {
          const relative = path.relative(dlPath, normFilePath)
          const torrentName = relative.split(path.sep)[0]
          const download = getDownloadById(torrentName) || getDownloadByTorrentName(torrentName)
          if (download && download.tmdb_id) {
            tmdbIdFromDownload = download.tmdb_id
            downloadMediaType = download.media_type || null
            console.log(`[Scanner] Linked file to download: "${torrentName}" -> TMDB ID: ${tmdbIdFromDownload}`)
            break
          }
        }
      }
    } catch (e) {
      console.warn('[Scanner] Failed to link download:', e)
    }

    if (metadata.type === 'video' && tmdbIdFromDownload) {
      metadata.type = downloadMediaType === 'series' ? 'series' : 'movie'
    }

    const addResult = addVideo({
      ...metadata,
      file_path: filePath,
      duration: duration,
      poster_path: localPoster,
      tmdb_id: tmdbIdFromDownload,
      file_size: fileSize,
      file_mtime: fileMtime
    })

    const resolvedVideoId = Number((addResult as any)?.id || existingBeforeScan?.id || (addResult as any)?.lastInsertRowid || 0)
    const currentVideoNode = existingBeforeScan
      ? {
          ...existingBeforeScan,
          ...metadata,
          id: existingBeforeScan.id || resolvedVideoId,
          file_path: filePath,
          duration,
          poster_path: localPoster || existingBeforeScan.poster_path,
          tmdb_id: tmdbIdFromDownload || existingBeforeScan.tmdb_id
        }
      : {
          ...metadata,
          id: resolvedVideoId,
          file_path: filePath,
          duration,
          poster_path: localPoster,
          tmdb_id: tmdbIdFromDownload
        }
    videoByPath.set(normalizedFilePath, currentVideoNode)
    const videoId = currentVideoNode ? currentVideoNode.id : 0

    if (videoId > 0) {
      const isSnap = currentVideoNode && currentVideoNode.poster_path && currentVideoNode.poster_path.includes('-snap.jpg');
      const isMissingPoster = !localPoster && (!currentVideoNode || !currentVideoNode.poster_path || currentVideoNode.poster_path === 'N/A' || isSnap);
      const isMissingMetadata = currentVideoNode && (!currentVideoNode.tagline && !currentVideoNode.genres);
      const downloadTmdbChanged = Boolean(tmdbIdFromDownload && existingBeforeScan?.tmdb_id !== tmdbIdFromDownload);
      const cachedPosterTmdbId = getCachedPosterTmdbId(currentVideoNode?.poster_path)
      const cachedPosterTmdbMismatch = Boolean(tmdbIdFromDownload && cachedPosterTmdbId !== undefined && cachedPosterTmdbId !== tmdbIdFromDownload)

      if (metadata.type === 'video') {
        console.log(`[Scanner] Skipping TMDB for local video ${videoId} (Duration: ${duration}s). Falls under Videos tab.`)
        let posterPath = localPoster || null
        if (!posterPath) {
          console.log(`[Scanner] Taking manual snapshot for local video ${videoId}`)
          posterPath = await extractOfflineThumbnail(filePath, videoId, duration)
        }
        updateVideoMetadata(videoId, {
          poster_path: posterPath || currentVideoNode?.poster_path || null,
          backdrop_path: null,
          overview: null,
          tagline: null,
          genres: null,
          tmdb_id: null,
          vote_average: null,
          release_year: null
        })
        libraryUpdates.schedule()
        continue
      }
      
      // If we are missing metadata, we should ALSO check if we have a TMDB ID.
      // If we have a TMDB ID but no metadata, we can fetch it directly.
      if (isMissingPoster || isMissingMetadata || downloadTmdbChanged || cachedPosterTmdbMismatch) {
        const seriesKey = metadata.type === 'series' && metadata.series_name
          ? metadata.series_name.trim().toLowerCase()
          : null
        const cachedSeriesMeta = seriesKey ? seriesMetaCache.get(seriesKey) : null

        if (cachedSeriesMeta && cachedSeriesMeta.poster_path) {
          updateVideoMetadata(videoId, {
            poster_path: cachedSeriesMeta.poster_path,
            backdrop_path: cachedSeriesMeta.backdrop_path,
            overview: cachedSeriesMeta.overview,
            tagline: cachedSeriesMeta.tagline,
            genres: cachedSeriesMeta.genres,
            tmdb_id: cachedSeriesMeta.tmdb_id,
            vote_average: cachedSeriesMeta.vote_average,
            release_year: cachedSeriesMeta.release_year
          })
          libraryUpdates.schedule()
          continue
        }

        const searchTitle = metadata.series_name || metadata.title
        const tmdbSidecarExists = hasCachedTmdbSidecar(searchTitle, metadata.type, metadata.year, currentVideoNode?.tmdb_id)
        if (existingBeforeScan && isSnap && tmdbSidecarExists && !downloadTmdbChanged && !cachedPosterTmdbMismatch) {
          // Verify snap file is still intact, otherwise regenerate without burning 500ms/API call
          let validSnap = false
          try { validSnap = Boolean(currentVideoNode.poster_path && fs.existsSync(currentVideoNode.poster_path) && fs.statSync(currentVideoNode.poster_path).size > 0) } catch {}
          if (validSnap) continue
        }

        // Junk title filter: skip GUIDs, hashes, and extremely long descriptive titles
        const isGuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(searchTitle) || /^[0-9a-f]{32,40}$/i.test(searchTitle.replace(/\s/g, ''));
        const spaceCount = (searchTitle.match(/ /g) || []).length;
        const isTooLong = searchTitle.length > 80 && spaceCount > 6;
        
        if (isGuid || isTooLong || (spaceCount > 6 && !metadata.series_name)) {
          console.log(`[Scanner] Skipping TMDB for "${searchTitle}" (likely junk/personal file)`)
          
          if (isMissingPoster) {
            console.log(`[Scanner] Taking manual snapshot for junk/personal video ${videoId}`)
            const snapPath = await extractOfflineThumbnail(filePath, videoId, duration)
            if (snapPath) {
               updateVideoMetadata(videoId, { 
                 poster_path: snapPath, 
                 backdrop_path: null,
                 overview: null, tagline: null, genres: null, tmdb_id: null, vote_average: null, release_year: null 
               })
               libraryChanged = true
            }
          }
          continue;
        }
        
        if (!tmdbSidecarExists) {
          console.log(`[Scanner] Requesting TMDB API for video ${videoId} with title: "${searchTitle}" ${metadata.year ? `(${metadata.year})` : ''}`)
          // Anti-rate-limit throttle only when actually calling the live TMDB API
          await new Promise(resolve => setTimeout(resolve, 500))
        }
        
        // Pass tmdb_id if we already have it to avoid searching
        const tmdbMetadata = await fetchTmdbMetadata(
          videoId, 
          searchTitle, 
          metadata.type, 
          metadata.year, 
          currentVideoNode?.tmdb_id
        )
        if (!tmdbMetadata || !tmdbMetadata.poster_path) {
           console.log(`[Scanner] TMDB search for ${videoId} ("${searchTitle}") yielded no poster or failed.`)
           if (isSnap && currentVideoNode) {
             // Already have a snap, but let's see if we should try snapping again ONLY if snap is missing or 0 bytes
             const p = currentVideoNode.poster_path
             let isValidSnap = false
             try { isValidSnap = fs.existsSync(p) && fs.statSync(p).size > 0 } catch(e) {}
             
             if (!isValidSnap) {
                console.log(`[Scanner] Snap file missing or corrupt for ${videoId}, re-extracting…`)
                const snapPath = await extractOfflineThumbnail(filePath, videoId, duration)
                if (snapPath) {
                  updateVideoMetadata(videoId, {
                    poster_path: snapPath,
                    backdrop_path: tmdbMetadata?.backdrop_path || null,
                    overview: null, 
                    tagline: null, 
                    genres: null, 
                    tmdb_id: null,
                    vote_average: null,
                    release_year: null
                  })
                }
             }
             continue; // Don't snap again if we already have it!
           }
           console.log(`[Scanner] Falling back to FFmpeg screenshot for ${videoId}`)
           const snapPath = await extractOfflineThumbnail(filePath, videoId, duration)
           if (snapPath) {
             console.log(`[Scanner] Saving FFmpeg thumbnail to DB for video ${videoId}`)
             const existingMeta = currentVideoNode 
              ? { 
                  overview: currentVideoNode.overview, 
                  tagline: currentVideoNode.tagline,
                  genres: currentVideoNode.genres,
                  tmdb_id: currentVideoNode.tmdb_id,
                  vote_average: currentVideoNode.vote_average,
                  release_year: currentVideoNode.release_year,
                  backdrop_path: currentVideoNode.backdrop_path || (tmdbMetadata ? tmdbMetadata.backdrop_path : null)
                } 
              : { overview: null, tagline: null, genres: null, tmdb_id: null, vote_average: null, release_year: null, backdrop_path: tmdbMetadata ? tmdbMetadata.backdrop_path : null }
             updateVideoMetadata(videoId, { 
               poster_path: snapPath, 
               backdrop_path: existingMeta.backdrop_path,
               overview: existingMeta.overview, 
               tagline: existingMeta.tagline,
               genres: existingMeta.genres,
               tmdb_id: existingMeta.tmdb_id,
               vote_average: existingMeta.vote_average,
               release_year: existingMeta.release_year
             })
           }
        } else {
           if (seriesKey && tmdbMetadata.poster_path) {
             seriesMetaCache.set(seriesKey, tmdbMetadata)
           }
           console.log(`[Scanner] Retrieved official TMDB poster for video ${videoId}!`)
           updateVideoMetadata(videoId, { 
             poster_path: tmdbMetadata.poster_path, 
             backdrop_path: tmdbMetadata.backdrop_path,
             overview: tmdbMetadata.overview, 
             tagline: tmdbMetadata.tagline,
             genres: tmdbMetadata.genres,
             tmdb_id: tmdbMetadata.tmdb_id,
             vote_average: tmdbMetadata.vote_average,
             release_year: tmdbMetadata.release_year
           })
        }
      }
      if (!existingBeforeScan || downloadTmdbChanged) {
        libraryChanged = true
      }
    }
  }

  if (libraryChanged) {
    libraryUpdates.flush()
  }
}

export async function getEmbeddedSubtitles(filePath: string): Promise<any[]> {
  return new Promise((resolve) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err || !metadata || !metadata.streams) {
        console.error('Error probing file for subtitles:', err)
        resolve([])
        return
      }
      const subs = metadata.streams.filter(s => 
        s.codec_type === 'subtitle' && 
        s.codec_name !== 'hdmv_pgs_subtitle' && 
        s.codec_name !== 'dvd_subtitle' &&
        s.codec_name !== 'dvbsub'
      )
      const formatted = subs.map(s => ({
        index: s.index,
        language: s.tags?.language || 'Unknown',
        title: s.tags?.title || ''
      }))
      resolve(formatted)
    })
  })
}

export async function getEmbeddedAudio(filePath: string): Promise<any[]> {
  return new Promise((resolve) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err || !metadata || !metadata.streams) {
        console.error('Error probing file for audio:', err)
        resolve([])
        return
      }
      const audios = metadata.streams.filter(s => s.codec_type === 'audio')
      const formatted = audios.map(s => ({
        index: s.index,
        language: s.tags?.language || 'Unknown',
        title: s.tags?.title || '',
        codec: s.codec_name || 'unknown',
        channels: s.channels || 2
      }))
      resolve(formatted)
    })
  })
}

function parseFilename(filePath: string): VideoMetadata {
  const fileName = path.basename(filePath, path.extname(filePath))
  const parentDir = path.basename(path.dirname(filePath))
  const grandParentDir = path.basename(path.dirname(path.dirname(filePath)))

  // 1. Extract the LAST plausible release year (so titles like "Blade Runner 2049 (2017)" keep "2049")
  let year: number | undefined
  let yearMatchIndex: number | undefined
  const maxReleaseYear = new Date().getFullYear() + 2
  const yearMatches = [...fileName.matchAll(/[._\s(]((?:19|20)\d{2})(?=[._\s)]|$)/g)]
  for (let i = yearMatches.length - 1; i >= 0; i--) {
    const m = yearMatches[i]
    const parsedYear = parseInt(m[1], 10)
    if (parsedYear >= 1900 && parsedYear <= maxReleaseYear) {
      year = parsedYear
      yearMatchIndex = m.index
      break
    }
  }

  // 2. Robust Series patterns (applied to the FULL filename)
  const seriesPatterns = [
    /(.+?)[. ]s(\d+)e(\d+)(.*)/i,
    /(.+?)[. ](\d+)x(\d+)(.*)/i,
    /(.+?)[. ]season[. ](\d+)[. ]episode[. ](\d+)(.*)/i,
    /(.+?)[. ]s(\d+)[. ]e(\d+)(.*)/i,
    /(.+?)[. ]episode[. ](\d+)(.*)/i,
    /(.+?)[. ]ep[. ]?(\d+)(.*)/i
  ]

  for (let i = 0; i < seriesPatterns.length; i++) {
    const pattern = seriesPatterns[i]
    const match = fileName.match(pattern)
    
    if (match) {
      const isAggressivePattern = i === seriesPatterns.length - 1
      if (isAggressivePattern && year && !fileName.toLowerCase().includes('episode') && !fileName.toLowerCase().includes('ep')) {
         // If it's just a number at the end and we have a year, it's likely a movie sequel
         continue;
      }

      let seriesName = match[1].trim()
      
      // Clean seriesName of "Season X" suffixes
      seriesName = seriesName.replace(/[._\s]season[._\s]\d+$/i, '').trim()
      seriesName = seriesName.replace(/[._\s]s\d+$/i, '').trim()

      // Clean seriesName of year and noise
      const seriesYearMatch = seriesName.match(/[._\s(](19|20)\d{2}([._\s)]|$)/)
      if (seriesYearMatch) {
        seriesName = seriesName.substring(0, seriesYearMatch.index).trim()
      }

      const noise = [
        /\b\d{3,4}p\b/gi, /\bWEBRip\b/gi, /\bBluRay\b/gi, /\bx264\b/gi, /\bx265\b/gi, /\bh264\b/gi, /\bh265\b/gi,
        /\bHDR\b/gi, /\bDVDRip\b/gi, /\bBDRip\b/gi, /\bHDRip\b/gi, /\bAAC\b/gi, /\bDTS\b/gi, /\bDD5\.1\b/gi, /\b10bit\b/gi, /\bWEB-DL\b/gi,
        /\[.*?\]/g, /\(.*?\)/g, /[._-]/g
      ]
      noise.forEach(p => { seriesName = seriesName.replace(p, ' ') })
      seriesName = seriesName.replace(/\s+/g, ' ').trim()

      const isShortMatch = i >= 4
      const season = isShortMatch ? 1 : parseInt(match[2], 10)
      const episode = isShortMatch ? parseInt(match[2], 10) : parseInt(match[3], 10)
      const rawExtra = (isShortMatch ? match[3] : match[4]) || ''
      
      if (isShortMatch && (episode > 1900 && episode < 2100)) continue;

      let cleanedExtra = rawExtra.replace(/^[. -]+/, '').trim()
      const extraNoise = [
        /\b\d{3,4}p\b/gi, /\bWEBRip\b/gi, /\bBluRay\b/gi, /\bx264\b/gi, /\bx265\b/gi, /\bh264\b/gi, /\bh265\b/gi,
        /\bHDR\b/gi, /\bDVDRip\b/gi, /\bBDRip\b/gi, /\bHDRip\b/gi, /\bAAC\b/gi, /\bDTS\b/gi, /\bDD5\.1\b/gi, /\b10bit\b/gi, /\bWEB-DL\b/gi,
        /\bHDTV\b/gi, /\bProper\b/gi, /\bRepack\b/gi, /\bDual Audio\b/gi, /\bMulti Audio\b/gi, /\bHindi\b/gi, /\bEnglish\b/gi, /\bESub\b/gi,
        /\[.*?\]/g, /\(.*?\)/g, /[._-]/g
      ]
      extraNoise.forEach(p => { cleanedExtra = cleanedExtra.replace(p, ' ') })
      cleanedExtra = cleanedExtra.replace(/\s+/g, ' ').trim()

      if (isAggressivePattern && episode < 10 && !cleanedExtra) continue;

      const sTag = `S${season.toString().padStart(2, '0')}E${episode.toString().padStart(2, '0')}`
      const episodeTitle = cleanedExtra ? `${sTag} - ${cleanedExtra}` : sTag

      return {
        title: `${seriesName} - ${episodeTitle}`,
        type: 'series',
        series_name: seriesName,
        season,
        episode,
        file_path: filePath
      }
    }
  }

  // 3. Check folder structure (Season/Series) using strict token boundaries
  // so folders like "Downloads2" or "Movies1" do not trigger series detection.
  const seasonMatch = parentDir.match(/(?:^|[\s._-])(?:season[\s._-]?|s)(\d{1,2})(?:$|[\s._-])/i)
  if (seasonMatch) {
    const season = parseInt(seasonMatch[1])
    const episodeMatch = fileName.match(/episode[. ](\d+)/i) || fileName.match(/e(\d+)/i) || fileName.match(/^(\d+)/)
    
    if (episodeMatch) {
      const episode = parseInt(episodeMatch[1])
      const seriesName = grandParentDir.replace(/[._]/g, ' ').trim()
      
      return {
        title: `${seriesName} - S${season.toString().padStart(2, '0')}E${episode.toString().padStart(2, '0')}`,
        type: 'series',
        series_name: seriesName,
        season,
        episode,
        file_path: filePath
      }
    }
  }

  // 4. Movie (fallback) - Now we do the heavy cleaning for movie title
  let cleanName = fileName
  if (yearMatchIndex !== undefined) {
    cleanName = fileName.substring(0, yearMatchIndex).trim()
  }

  const movieNoise = [
    /\b\d{3,4}p\b/gi, /\bWEBRip\b/gi, /\bBluRay\b/gi, /\bx264\b/gi, /\bx265\b/gi, /\bh264\b/gi, /\bh265\b/gi,
    /\bHDR\b/gi, /\bDVDRip\b/gi, /\bBDRip\b/gi, /\bHDRip\b/gi, /\bAAC\b/gi, /\bDTS\b/gi, /\bDD5\.1\b/gi, /\b10bit\b/gi, /\bWEB-DL\b/gi,
    /\bDirectors?\.Cut\b/gi, /\bRemastered\b/gi, /\bExtended\b/gi, /\bUncut\b/gi, /\bRepack\b/gi, /\bProper\b/gi,
    /\[.*?\]/g, /\(.*?\)/g, /www\..*?\.[a-z]{2,3}/gi, /\bHDHub4u\b/gi, /\bKatMovieHD\b/gi, /\bMovies4u\b/gi, /\bHindi\b/gi, /\bEnglish\b/gi, /\bDual Audio\b/gi, /\bESub\b/gi, /\bHD\b/gi
  ]
  movieNoise.forEach(pattern => { cleanName = cleanName.replace(pattern, '') })
  cleanName = cleanName.replace(/[._-]/g, ' ').replace(/\s+/g, ' ').trim()

  if (cleanName.toLowerCase().endsWith(' the movie')) {
    cleanName = cleanName.substring(0, cleanName.length - 10).trim()
  }
  if (cleanName.length > 100) cleanName = cleanName.substring(0, 100).trim()

  return {
    title: cleanName,
    type: 'movie',
    file_path: filePath,
    year
  }
}
