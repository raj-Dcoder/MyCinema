import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { execFile, spawn } from 'child_process'
import { ArchiveFormat, detectArchiveType, stripMediaAndArchiveExtensions } from '../shared/downloadTitleParser'

const EOCD_SIGNATURE = 0x06054b50
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50
const ZIP64_EOCD_SIGNATURE = 0x06064b50
const CENTRAL_DIR_SIGNATURE = 0x02014b50
const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50

const MAX_EOCD_SEARCH_BYTES = 66 * 1024 // 22-byte EOCD + max 64KB comment
const MIN_SAFETY_BUFFER_BYTES = 64 * 1024 * 1024 // 64 MB
const MAX_SAFETY_BUFFER_BYTES = 256 * 1024 * 1024 // 256 MB

export interface ZipEntryMetadata {
  fileName: string
  compressedSize: number
  uncompressedSize: number
  compressionMethod: number
  localHeaderOffset: number
  isDirectory: boolean
  isEncrypted: boolean
}

export interface ArchiveInspection {
  archivePath: string
  format: ArchiveFormat
  archiveSizeBytes: number
  totalUncompressedBytes: number
  isSizeEstimated: boolean
  entryCount: number
  isEncrypted: boolean
  hasUnsupportedZipMethod: boolean
  entries: ZipEntryMetadata[]
}

export interface StoragePreflightResult {
  ok: boolean
  freeBytes: number
  totalBytes: number
  uncompressedBytes: number
  safetyBufferBytes: number
  requiredFreeBytes: number
  shortfallBytes: number
  isSizeEstimated: boolean
}

export interface ExtractProgressUpdate {
  phase: 'checking' | 'extracting' | 'verifying'
  extractedBytes: number
  totalBytes: number
  percent: number
  currentFile?: string
}

export interface ExtractArchiveOptions {
  archivePath: string
  destinationRoot: string
  desiredFolderName: string
  downloadId: string
  isVideoFile: (filePath: string) => boolean
  signal?: AbortSignal
  onProgress?: (update: ExtractProgressUpdate) => void
  safetyBufferBytes?: number
  wrapperFolderToCleanIfEmpty?: string | null
  statfsFn?: (targetPath: string) => Promise<{ bsize: number; blocks: number; bavail?: number; bfree?: number }>
}

export interface ExtractArchiveResult {
  ok: boolean
  code?: 'insufficient_space' | 'encrypted' | 'no_video' | 'unsupported' | 'aborted' | 'not_found' | 'failed'
  error?: string
  finalPath?: string
  extractedVideoFiles?: string[]
  extractedBytes?: number
  archiveDeleted?: boolean
  storage?: StoragePreflightResult
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const idx = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(bytes) / Math.log(1024))))
  const val = bytes / Math.pow(1024, idx)
  return `${val >= 10 || idx === 0 ? val.toFixed(1).replace(/\.0$/, '') : val.toFixed(2).replace(/\.00$/, '')} ${units[idx]}`
}

export function calculateSafetyBufferBytes(uncompressedBytes: number): number {
  if (!Number.isFinite(uncompressedBytes) || uncompressedBytes <= 0) {
    return MIN_SAFETY_BUFFER_BYTES
  }
  const threePercent = Math.round(uncompressedBytes * 0.03)
  return Math.min(MAX_SAFETY_BUFFER_BYTES, Math.max(MIN_SAFETY_BUFFER_BYTES, threePercent))
}

export function evaluateStorageForExtraction(params: {
  freeBytes: number
  totalBytes?: number
  uncompressedBytes: number
  isSizeEstimated?: boolean
  safetyBufferBytes?: number
}): StoragePreflightResult {
  const freeBytes = Math.max(0, Number(params.freeBytes) || 0)
  const totalBytes = Math.max(0, Number(params.totalBytes) || 0)
  const uncompressedBytes = Math.max(0, Number(params.uncompressedBytes) || 0)
  const safetyBufferBytes =
    params.safetyBufferBytes !== undefined
      ? Math.max(0, params.safetyBufferBytes)
      : calculateSafetyBufferBytes(uncompressedBytes)
  const requiredFreeBytes = uncompressedBytes + safetyBufferBytes
  const shortfallBytes = Math.max(0, requiredFreeBytes - freeBytes)

  return {
    ok: freeBytes >= requiredFreeBytes,
    freeBytes,
    totalBytes,
    uncompressedBytes,
    safetyBufferBytes,
    requiredFreeBytes,
    shortfallBytes,
    isSizeEstimated: Boolean(params.isSizeEstimated)
  }
}

export function resolveSafeEntryPath(stageDir: string, entryName: string): string | null {
  const normalizedRaw = String(entryName || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .trim()
  if (!normalizedRaw || normalizedRaw.includes('\0')) return null
  if (/^[a-zA-Z]:/.test(normalizedRaw)) return null

  const root = path.resolve(stageDir)
  const candidate = path.resolve(root, normalizedRaw)
  const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`
  if (candidate !== root && !candidate.startsWith(rootWithSep)) {
    return null
  }
  return candidate
}

function findEocdOffset(tailBuffer: Buffer): number {
  for (let i = tailBuffer.length - 22; i >= 0; i--) {
    if (tailBuffer.readUInt32LE(i) === EOCD_SIGNATURE) {
      const commentLen = tailBuffer.readUInt16LE(i + 20)
      if (i + 22 + commentLen === tailBuffer.length) {
        return i
      }
    }
  }
  // Fallback without strict comment length check
  for (let i = tailBuffer.length - 22; i >= 0; i--) {
    if (tailBuffer.readUInt32LE(i) === EOCD_SIGNATURE) {
      return i
    }
  }
  return -1
}

function readZip64ExtraFields(
  extra: Buffer,
  needUncompressed: boolean,
  needCompressed: boolean,
  needOffset: boolean
): { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } {
  const result: { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } = {}
  let pos = 0
  while (pos + 4 <= extra.length) {
    const headerId = extra.readUInt16LE(pos)
    const dataSize = extra.readUInt16LE(pos + 2)
    const dataStart = pos + 4
    const dataEnd = dataStart + dataSize
    if (dataEnd > extra.length) break

    if (headerId === 0x0001) {
      let cursor = dataStart
      if (needUncompressed && cursor + 8 <= dataEnd) {
        result.uncompressedSize = Number(extra.readBigUInt64LE(cursor))
        cursor += 8
      }
      if (needCompressed && cursor + 8 <= dataEnd) {
        result.compressedSize = Number(extra.readBigUInt64LE(cursor))
        cursor += 8
      }
      if (needOffset && cursor + 8 <= dataEnd) {
        result.localHeaderOffset = Number(extra.readBigUInt64LE(cursor))
      }
      return result
    }
    pos = dataEnd
  }
  return result
}

export async function inspectZipCentralDirectory(archivePath: string): Promise<ArchiveInspection> {
  const handle = await fs.promises.open(archivePath, 'r')
  try {
    const stat = await handle.stat()
    const fileSize = stat.size
    if (fileSize < 22) {
      throw new Error('Archive file is truncated or invalid')
    }

    const tailSize = Math.min(fileSize, MAX_EOCD_SEARCH_BYTES)
    const tailOffset = fileSize - tailSize
    const tailBuf = Buffer.allocUnsafe(tailSize)
    await handle.read(tailBuf, 0, tailSize, tailOffset)

    const eocdRel = findEocdOffset(tailBuf)
    if (eocdRel < 0) {
      throw new Error('Not a valid ZIP archive (central directory footer missing)')
    }

    const eocdAbs = tailOffset + eocdRel
    let cdEntriesCount = tailBuf.readUInt16LE(eocdRel + 10)
    let cdSize = tailBuf.readUInt32LE(eocdRel + 12)
    let cdOffset = tailBuf.readUInt32LE(eocdRel + 16)

    // Check ZIP64 End of Central Directory Locator immediately preceding EOCD
    if (
      cdEntriesCount === 0xffff ||
      cdSize === 0xffffffff ||
      cdOffset === 0xffffffff
    ) {
      const locatorAbs = eocdAbs - 20
      if (locatorAbs >= 0) {
        const locBuf = Buffer.allocUnsafe(20)
        await handle.read(locBuf, 0, 20, locatorAbs)
        if (locBuf.readUInt32LE(0) === ZIP64_EOCD_LOCATOR_SIGNATURE) {
          const zip64EocdOffset = Number(locBuf.readBigUInt64LE(8))
          if (zip64EocdOffset >= 0 && zip64EocdOffset + 56 <= fileSize) {
            const z64Buf = Buffer.allocUnsafe(56)
            await handle.read(z64Buf, 0, 56, zip64EocdOffset)
            if (z64Buf.readUInt32LE(0) === ZIP64_EOCD_SIGNATURE) {
              const totalEntries64 = Number(z64Buf.readBigUInt64LE(32))
              const cdSize64 = Number(z64Buf.readBigUInt64LE(40))
              const cdOffset64 = Number(z64Buf.readBigUInt64LE(48))
              if (cdEntriesCount === 0xffff) cdEntriesCount = totalEntries64
              if (cdSize === 0xffffffff) cdSize = cdSize64
              if (cdOffset === 0xffffffff) cdOffset = cdOffset64
            }
          }
        }
      }
    }

    if (cdOffset < 0 || cdOffset + cdSize > fileSize) {
      throw new Error('Invalid ZIP central directory bounds')
    }

    const cdBuf = Buffer.allocUnsafe(cdSize)
    let totalRead = 0
    while (totalRead < cdSize) {
      const { bytesRead } = await handle.read(cdBuf, totalRead, cdSize - totalRead, cdOffset + totalRead)
      if (bytesRead <= 0) break
      totalRead += bytesRead
    }

    const entries: ZipEntryMetadata[] = []
    let pos = 0
    let totalUncompressedBytes = 0
    let isEncrypted = false
    let hasUnsupportedZipMethod = false

    while (pos + 46 <= totalRead) {
      if (cdBuf.readUInt32LE(pos) !== CENTRAL_DIR_SIGNATURE) break

      const gpFlags = cdBuf.readUInt16LE(pos + 8)
      const compressionMethod = cdBuf.readUInt16LE(pos + 10)
      let compressedSize = cdBuf.readUInt32LE(pos + 20)
      let uncompressedSize = cdBuf.readUInt32LE(pos + 24)
      const fileNameLen = cdBuf.readUInt16LE(pos + 28)
      const extraLen = cdBuf.readUInt16LE(pos + 30)
      const commentLen = cdBuf.readUInt16LE(pos + 32)
      let localHeaderOffset = cdBuf.readUInt32LE(pos + 42)

      const nameStart = pos + 46
      const nameEnd = nameStart + fileNameLen
      const extraEnd = nameEnd + extraLen
      if (extraEnd + commentLen > totalRead) break

      const encoding: BufferEncoding = (gpFlags & 0x0800) !== 0 ? 'utf8' : 'latin1'
      const fileName = cdBuf.subarray(nameStart, nameEnd).toString(encoding)

      if (
        uncompressedSize === 0xffffffff ||
        compressedSize === 0xffffffff ||
        localHeaderOffset === 0xffffffff
      ) {
        const extra = cdBuf.subarray(nameEnd, extraEnd)
        const z64 = readZip64ExtraFields(
          extra,
          uncompressedSize === 0xffffffff,
          compressedSize === 0xffffffff,
          localHeaderOffset === 0xffffffff
        )
        if (z64.uncompressedSize !== undefined) uncompressedSize = z64.uncompressedSize
        if (z64.compressedSize !== undefined) compressedSize = z64.compressedSize
        if (z64.localHeaderOffset !== undefined) localHeaderOffset = z64.localHeaderOffset
      }

      const isDirectory = fileName.endsWith('/') || fileName.endsWith('\\')
      const entryEncrypted = (gpFlags & 0x0001) !== 0
      if (entryEncrypted && !isDirectory) isEncrypted = true
      if (!isDirectory && compressionMethod !== 0 && compressionMethod !== 8) {
        hasUnsupportedZipMethod = true
      }

      if (!isDirectory) {
        totalUncompressedBytes += Math.max(0, uncompressedSize)
      }

      entries.push({
        fileName,
        compressedSize: Math.max(0, compressedSize),
        uncompressedSize: Math.max(0, uncompressedSize),
        compressionMethod,
        localHeaderOffset,
        isDirectory,
        isEncrypted: entryEncrypted
      })

      pos = extraEnd + commentLen
    }

    return {
      archivePath,
      format: 'zip',
      archiveSizeBytes: fileSize,
      totalUncompressedBytes,
      isSizeEstimated: false,
      entryCount: entries.filter(e => !e.isDirectory).length,
      isEncrypted,
      hasUnsupportedZipMethod,
      entries
    }
  } finally {
    await handle.close()
  }
}

async function inspectWithTarListing(archivePath: string, format: ArchiveFormat, archiveSizeBytes: number): Promise<ArchiveInspection> {
  return await new Promise((resolve) => {
    const tarBin = process.platform === 'win32' ? 'tar.exe' : 'tar'
    execFile(tarBin, ['-tvf', archivePath], { timeout: 15000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const diag = `${stderr || ''} ${err?.message || ''}`
      const detectedEncrypted = /(passphrase|password|encrypted|wrong key|headers are encrypted)/i.test(diag)
      if (err || !stdout) {
        resolve({
          archivePath,
          format,
          archiveSizeBytes,
          totalUncompressedBytes: Math.ceil(archiveSizeBytes * 1.15),
          isSizeEstimated: true,
          entryCount: 1,
          isEncrypted: detectedEncrypted,
          hasUnsupportedZipMethod: false,
          entries: []
        })
        return
      }

      let totalSize = 0
      let count = 0
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('d')) continue
        // bsdtar -tvf format: "-rw-r--r--  0 user group  1234567890 Mon DD HH:MM filename"
        const match = trimmed.match(/^\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+/)
        if (match) {
          totalSize += Number(match[1]) || 0
          count++
        }
      }

      resolve({
        archivePath,
        format,
        archiveSizeBytes,
        totalUncompressedBytes: totalSize > 0 ? totalSize : Math.ceil(archiveSizeBytes * 1.15),
        isSizeEstimated: totalSize <= 0,
        entryCount: Math.max(1, count),
        isEncrypted: detectedEncrypted,
        hasUnsupportedZipMethod: false,
        entries: []
      })
    })
  })
}

export async function inspectArchiveForExtraction(archivePath: string): Promise<ArchiveInspection> {
  const stat = await fs.promises.stat(archivePath)
  const format = detectArchiveType(archivePath) || 'zip'
  if (format === 'zip') {
    return await inspectZipCentralDirectory(archivePath)
  }
  return await inspectWithTarListing(archivePath, format, stat.size)
}

export async function checkExtractionStorage(params: {
  archivePath: string
  targetParentDir: string
  safetyBufferBytes?: number
  statfsFn?: (targetPath: string) => Promise<{ bsize: number; blocks: number; bavail?: number; bfree?: number }>
}): Promise<{ inspection: ArchiveInspection; storage: StoragePreflightResult }> {
  const inspection = await inspectArchiveForExtraction(params.archivePath)
  const checkDir = fs.existsSync(params.targetParentDir)
    ? params.targetParentDir
    : path.dirname(params.archivePath)

  const readStatfs = params.statfsFn || ((p: string) => fs.promises.statfs(p) as Promise<any>)
  const stats = await readStatfs(checkDir)
  const blockSize = Number(stats.bsize || 0)
  const totalBytes = Number(stats.blocks || 0) * blockSize
  const freeBytes = Number(stats.bavail ?? stats.bfree ?? 0) * blockSize

  const storage = evaluateStorageForExtraction({
    freeBytes,
    totalBytes,
    uncompressedBytes: inspection.totalUncompressedBytes,
    isSizeEstimated: inspection.isSizeEstimated,
    safetyBufferBytes: params.safetyBufferBytes
  })

  return { inspection, storage }
}

async function extractZipStreaming(params: {
  archivePath: string
  stageDir: string
  inspection: ArchiveInspection
  signal?: AbortSignal
  onProgress?: (update: ExtractProgressUpdate) => void
}): Promise<void> {
  const { archivePath, stageDir, inspection, signal, onProgress } = params
  const handle = await fs.promises.open(archivePath, 'r')

  let extractedBytes = 0
  const totalBytes = Math.max(1, inspection.totalUncompressedBytes)
  let lastEmitAt = 0

  const emitProgress = (currentFile?: string, force = false) => {
    const now = Date.now()
    if (!force && now - lastEmitAt < 180) return
    lastEmitAt = now
    const percent = Math.min(99.5, Math.max(0, (extractedBytes / totalBytes) * 100))
    onProgress?.({
      phase: 'extracting',
      extractedBytes,
      totalBytes,
      percent,
      currentFile
    })
  }

  try {
    for (const entry of inspection.entries) {
      if (signal?.aborted) {
        throw Object.assign(new Error('Extraction aborted'), { code: 'ABORTED' })
      }

      const destPath = resolveSafeEntryPath(stageDir, entry.fileName)
      if (!destPath) continue

      if (entry.isDirectory) {
        await fs.promises.mkdir(destPath, { recursive: true })
        continue
      }

      await fs.promises.mkdir(path.dirname(destPath), { recursive: true })

      // Read 30-byte Local File Header to locate actual compressed payload start
      const lfhBuf = Buffer.allocUnsafe(30)
      const { bytesRead } = await handle.read(lfhBuf, 0, 30, entry.localHeaderOffset)
      if (bytesRead < 30 || lfhBuf.readUInt32LE(0) !== LOCAL_FILE_HEADER_SIGNATURE) {
        throw new Error(`Corrupt local header for "${entry.fileName}"`)
      }
      const lfhNameLen = lfhBuf.readUInt16LE(26)
      const lfhExtraLen = lfhBuf.readUInt16LE(28)
      const dataStart = entry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen

      if (entry.compressedSize === 0) {
        await fs.promises.writeFile(destPath, Buffer.alloc(0))
        emitProgress(path.basename(destPath), true)
        continue
      }

      const dataEnd = dataStart + entry.compressedSize - 1
      await new Promise<void>((resolve, reject) => {
        const readStream = fs.createReadStream(archivePath, {
          start: dataStart,
          end: dataEnd,
          highWaterMark: 1024 * 1024
        })
        const writeStream = fs.createWriteStream(destPath, { highWaterMark: 1024 * 1024 })
        const inflateStream = entry.compressionMethod === 8 ? zlib.createInflateRaw() : null

        let settled = false
        const fail = (err: any) => {
          if (settled) return
          settled = true
          cleanupAbort()
          try { readStream.destroy() } catch {}
          try { inflateStream?.destroy() } catch {}
          try { writeStream.destroy() } catch {}
          reject(err)
        }

        const onAbort = () => fail(Object.assign(new Error('Extraction aborted'), { code: 'ABORTED' }))
        const cleanupAbort = () => {
          signal?.removeEventListener('abort', onAbort)
        }
        signal?.addEventListener('abort', onAbort, { once: true })

        readStream.on('error', fail)
        writeStream.on('error', fail)

        if (inflateStream) {
          inflateStream.on('error', fail)
          inflateStream.on('data', (chunk: Buffer) => {
            extractedBytes += chunk.length
            emitProgress(path.basename(destPath))
          })
          readStream.pipe(inflateStream).pipe(writeStream)
        } else {
          readStream.on('data', (chunk: string | Buffer) => {
            extractedBytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length
            emitProgress(path.basename(destPath))
          })
          readStream.pipe(writeStream)
        }

        writeStream.on('finish', () => {
          if (settled) return
          settled = true
          cleanupAbort()
          emitProgress(path.basename(destPath), true)
          resolve()
        })
      })
    }
  } finally {
    await handle.close()
  }
}

async function getDirectoryByteSize(dirPath: string): Promise<number> {
  let total = 0
  let entries: fs.Dirent[]
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      total += await getDirectoryByteSize(full)
    } else if (entry.isFile()) {
      try {
        const stat = await fs.promises.stat(full)
        total += stat.size
      } catch {}
    }
  }
  return total
}

async function extractWithTarExe(params: {
  archivePath: string
  stageDir: string
  totalBytes: number
  signal?: AbortSignal
  onProgress?: (update: ExtractProgressUpdate) => void
}): Promise<void> {
  const { archivePath, stageDir, totalBytes, signal, onProgress } = params
  const tarBin = process.platform === 'win32' ? 'tar.exe' : 'tar'

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(tarBin, ['-xf', archivePath, '-C', stageDir], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })

    let stderr = ''
    proc.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })

    const pollTimer = setInterval(async () => {
      if (signal?.aborted) return
      const currentBytes = await getDirectoryByteSize(stageDir)
      const denom = Math.max(1, totalBytes)
      const percent = Math.min(99, Math.max(1, (currentBytes / denom) * 100))
      onProgress?.({
        phase: 'extracting',
        extractedBytes: currentBytes,
        totalBytes: denom,
        percent
      })
    }, 450)

    const onAbort = () => {
      clearInterval(pollTimer)
      try { proc.kill() } catch {}
      reject(Object.assign(new Error('Extraction aborted'), { code: 'ABORTED' }))
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    proc.on('error', (err) => {
      clearInterval(pollTimer)
      signal?.removeEventListener('abort', onAbort)
      reject(err)
    })

    proc.on('exit', (code) => {
      clearInterval(pollTimer)
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) return
      if (code === 0) {
        onProgress?.({
          phase: 'extracting',
          extractedBytes: totalBytes,
          totalBytes: Math.max(1, totalBytes),
          percent: 99
        })
        resolve()
      } else {
        reject(new Error(stderr.trim() || `Archive extractor exited with code ${code}`))
      }
    })
  })
}

async function collectVideoFiles(dirPath: string, isVideoFile: (p: string) => boolean): Promise<{ path: string; size: number }[]> {
  const results: { path: string; size: number }[] = []
  let entries: fs.Dirent[]
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true })
  } catch {
    return results
  }

  for (const entry of entries) {
    const full = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__MACOSX') continue
      const nested = await collectVideoFiles(full, isVideoFile)
      results.push(...nested)
    } else if (entry.isFile() && isVideoFile(entry.name)) {
      try {
        const stat = await fs.promises.stat(full)
        if (stat.size > 0) results.push({ path: full, size: stat.size })
      } catch {}
    }
  }
  return results
}

function sanitizeFolderName(raw: string): string {
  const base = stripMediaAndArchiveExtensions(raw || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return base || 'Extracted Media'
}

function resolveUniqueFolderPath(parentDir: string, desiredName: string): string {
  const safeName = sanitizeFolderName(desiredName)
  let candidate = path.join(parentDir, safeName)
  if (!fs.existsSync(candidate)) return candidate

  for (let i = 2; i <= 50; i++) {
    candidate = path.join(parentDir, `${safeName} (${i})`)
    if (!fs.existsSync(candidate)) return candidate
  }
  return path.join(parentDir, `${safeName}-${Date.now()}`)
}

async function removeFileWithRetry(filePath: string): Promise<boolean> {
  const delays = [0, 120, 300, 700, 1400]
  for (const delay of delays) {
    if (delay > 0) {
      await new Promise(r => setTimeout(r, delay))
    }
    try {
      if (!fs.existsSync(filePath)) return true
      await fs.promises.unlink(filePath)
      return true
    } catch (err: any) {
      if (err?.code === 'ENOENT') return true
      if (err?.code !== 'EBUSY' && err?.code !== 'EPERM' && err?.code !== 'EACCES') {
        return false
      }
    }
  }
  return false
}

export async function extractDownloadArchive(opts: ExtractArchiveOptions): Promise<ExtractArchiveResult> {
  const { archivePath, destinationRoot, desiredFolderName, downloadId, isVideoFile, signal, onProgress } = opts
  if (!archivePath || !fs.existsSync(archivePath)) {
    return { ok: false, code: 'not_found', error: 'Archive file was not found on disk.' }
  }

  const safeId = downloadId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'archive'
  const stageDir = path.join(destinationRoot, `._extract_${safeId}_${Date.now()}`)

  try {
    onProgress?.({
      phase: 'checking',
      extractedBytes: 0,
      totalBytes: 1,
      percent: 0
    })

    const { inspection, storage } = await checkExtractionStorage({
      archivePath,
      targetParentDir: destinationRoot,
      safetyBufferBytes: opts.safetyBufferBytes,
      statfsFn: opts.statfsFn
    })

    if (inspection.isEncrypted) {
      return {
        ok: false,
        code: 'encrypted',
        error: 'This archive is password-protected and cannot be extracted automatically.',
        storage
      }
    }

    if (!storage.ok) {
      return {
        ok: false,
        code: 'insufficient_space',
        error: `Need ${formatStorageBytes(storage.requiredFreeBytes)} free to extract, but only ${formatStorageBytes(storage.freeBytes)} is available. Free up at least ${formatStorageBytes(storage.shortfallBytes)} and retry.`,
        storage
      }
    }

    if (signal?.aborted) {
      return { ok: false, code: 'aborted', error: 'Extraction was cancelled.', storage }
    }

    await fs.promises.mkdir(stageDir, { recursive: true })

    if (inspection.format === 'zip' && !inspection.hasUnsupportedZipMethod) {
      await extractZipStreaming({
        archivePath,
        stageDir,
        inspection,
        signal,
        onProgress
      })
    } else {
      await extractWithTarExe({
        archivePath,
        stageDir,
        totalBytes: inspection.totalUncompressedBytes,
        signal,
        onProgress
      })
    }

    onProgress?.({
      phase: 'verifying',
      extractedBytes: inspection.totalUncompressedBytes,
      totalBytes: Math.max(1, inspection.totalUncompressedBytes),
      percent: 99.5
    })

    const stagedVideos = await collectVideoFiles(stageDir, isVideoFile)
    if (stagedVideos.length === 0) {
      await fs.promises.rm(stageDir, { recursive: true, force: true }).catch(() => {})
      return {
        ok: false,
        code: 'no_video',
        error: 'No playable video files were found inside this archive.',
        storage
      }
    }

    // Flatten a single-folder archive to avoid ugly duplicate nesting
    const topEntries = (await fs.promises.readdir(stageDir, { withFileTypes: true })).filter(
      e => e.name !== '__MACOSX' && e.name !== '.DS_Store' && e.name !== 'Thumbs.db'
    )

    let sourceContentDir = stageDir
    let preferredFolderName = desiredFolderName || path.parse(archivePath).name
    if (topEntries.length === 1 && topEntries[0].isDirectory()) {
      sourceContentDir = path.join(stageDir, topEntries[0].name)
      const innerName = topEntries[0].name.trim()
      if (!desiredFolderName && innerName && innerName.length > 2) {
        preferredFolderName = innerName
      }
    }

    const finalTargetDir = resolveUniqueFolderPath(destinationRoot, preferredFolderName)
    let renamed = false
    let lastRenameErr: any = null
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await fs.promises.rename(sourceContentDir, finalTargetDir)
        renamed = true
        break
      } catch (renameErr: any) {
        lastRenameErr = renameErr
        if (renameErr?.code !== 'EBUSY' && renameErr?.code !== 'EPERM' && renameErr?.code !== 'EACCES') {
          throw renameErr
        }
        await new Promise(r => setTimeout(r, 250 * (attempt + 1)))
      }
    }
    if (!renamed && lastRenameErr) throw lastRenameErr
    if (sourceContentDir !== stageDir) {
      await fs.promises.rm(stageDir, { recursive: true, force: true }).catch(() => {})
    }

    // Double-check final committed directory has valid playable video(s) BEFORE deleting archive
    const committedVideos = await collectVideoFiles(finalTargetDir, isVideoFile)
    if (committedVideos.length === 0) {
      return {
        ok: false,
        code: 'no_video',
        error: 'Extraction finished, but video verification failed. Original archive was kept intact.',
        storage
      }
    }

    const totalCommittedBytes = committedVideos.reduce((sum, v) => sum + v.size, 0)
    const archiveDeleted = await removeFileWithRetry(archivePath)
    if (archiveDeleted) {
      await cleanupMultipartSiblings(archivePath)
    }

    // If the archive lived alone inside its per-torrent UUID directory, remove the empty wrapper folder
    if (archiveDeleted && opts.wrapperFolderToCleanIfEmpty) {
      try {
        const remaining = await fs.promises.readdir(opts.wrapperFolderToCleanIfEmpty)
        if (remaining.length === 0) {
          await fs.promises.rmdir(opts.wrapperFolderToCleanIfEmpty)
        }
      } catch {}
    }

    return {
      ok: true,
      finalPath: finalTargetDir,
      extractedVideoFiles: committedVideos.map(v => v.path),
      extractedBytes: totalCommittedBytes,
      archiveDeleted,
      storage
    }
  } catch (err: any) {
    await fs.promises.rm(stageDir, { recursive: true, force: true }).catch(() => {})

    if (err?.code === 'ABORTED' || signal?.aborted) {
      return { ok: false, code: 'aborted', error: 'Extraction was cancelled.' }
    }
    if (err?.code === 'ENOSPC') {
      return {
        ok: false,
        code: 'insufficient_space',
        error: 'Ran out of free disk space during extraction. Partial files were cleaned up and the original archive was kept safe.'
      }
    }
    return {
      ok: false,
      code: 'failed',
      error: err?.message || 'Unable to extract archive.'
    }
  }
}

async function cleanupMultipartSiblings(primaryArchivePath: string): Promise<void> {
  try {
    const dir = path.dirname(primaryArchivePath)
    const base = path.basename(primaryArchivePath)
    const entries = await fs.promises.readdir(dir)

    const partRarMatch = base.match(/^(.*)\.part\d+\.rar$/i)
    const splitNumMatch = base.match(/^(.*\.(?:zip|7z|rar))\.001$/i)
    const oldRarMatch = !partRarMatch && /\.rar$/i.test(base) ? base.slice(0, -4) : null

    for (const entry of entries) {
      if (entry === base) continue
      const lower = entry.toLowerCase()
      let isSibling = false
      if (partRarMatch && lower.startsWith(`${partRarMatch[1].toLowerCase()}.part`) && lower.endsWith('.rar')) {
        isSibling = true
      } else if (splitNumMatch && lower.startsWith(`${splitNumMatch[1].toLowerCase()}.`) && /\.\d{3}$/.test(lower)) {
        isSibling = true
      } else if (oldRarMatch && lower.startsWith(`${oldRarMatch.toLowerCase()}.`) && /\.(?:r\d{2,3}|rev)$/.test(lower)) {
        isSibling = true
      }
      if (isSibling) {
        await removeFileWithRetry(path.join(dir, entry))
      }
    }
  } catch {}
}

export function cleanupStaleExtractionStagingDirs(downloadRoot: string): void {
  try {
    if (!downloadRoot || !fs.existsSync(downloadRoot)) return
    for (const entry of fs.readdirSync(downloadRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('._extract_')) {
        fs.rmSync(path.join(downloadRoot, entry.name), { recursive: true, force: true })
      }
    }
  } catch {}
}
