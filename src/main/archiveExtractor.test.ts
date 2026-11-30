import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import {
  checkExtractionStorage,
  evaluateStorageForExtraction,
  extractDownloadArchive,
  inspectZipCentralDirectory,
  resolveSafeEntryPath
} from './archiveExtractor'

interface TestZipEntry {
  name: string
  content: Buffer
  deflate?: boolean
  encrypted?: boolean
}

function buildTestZipBuffer(entries: TestZipEntry[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const raw = entry.content
    const compressed = entry.deflate ? zlib.deflateRawSync(raw) : raw
    const method = entry.deflate ? 8 : 0
    const flags = 0x0800 | (entry.encrypted ? 0x0001 : 0)

    const lfh = Buffer.alloc(30)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(20, 4)
    lfh.writeUInt16LE(flags, 6)
    lfh.writeUInt16LE(method, 8)
    lfh.writeUInt32LE(compressed.length, 18)
    lfh.writeUInt32LE(raw.length, 22)
    lfh.writeUInt16LE(nameBuf.length, 26)
    lfh.writeUInt16LE(0, 28)

    localParts.push(lfh, nameBuf, compressed)

    const cdh = Buffer.alloc(46)
    cdh.writeUInt32LE(0x02014b50, 0)
    cdh.writeUInt16LE(20, 4)
    cdh.writeUInt16LE(20, 6)
    cdh.writeUInt16LE(flags, 8)
    cdh.writeUInt16LE(method, 10)
    cdh.writeUInt32LE(compressed.length, 20)
    cdh.writeUInt32LE(raw.length, 24)
    cdh.writeUInt16LE(nameBuf.length, 28)
    cdh.writeUInt32LE(offset, 42)

    centralParts.push(cdh, nameBuf)
    offset += 30 + nameBuf.length + compressed.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

const isTestVideo = (p: string) => /\.(mkv|mp4|avi)$/i.test(p)

test('evaluateStorageForExtraction blocks 3GB archive when only 2GB free', () => {
  const threeGb = 3 * 1024 * 1024 * 1024
  const twoGb = 2 * 1024 * 1024 * 1024

  const res = evaluateStorageForExtraction({
    freeBytes: twoGb,
    totalBytes: 256 * 1024 * 1024 * 1024,
    uncompressedBytes: threeGb
  })

  assert.equal(res.ok, false)
  assert.ok(res.requiredFreeBytes > threeGb)
  assert.ok(res.shortfallBytes > 1 * 1024 * 1024 * 1024)
})

test('resolveSafeEntryPath prevents zip-slip traversal', () => {
  const stage = path.resolve('C:\\Downloads\\_stage')
  assert.equal(resolveSafeEntryPath(stage, '../../Windows/System32/bad.mkv'), null)
  assert.equal(resolveSafeEntryPath(stage, 'D:/outside.mkv'), null)
  assert.ok(resolveSafeEntryPath(stage, 'Mirzapur S03/Ep01.mkv')?.startsWith(stage))
})

test('extractDownloadArchive refuses insufficient disk space and keeps original ZIP intact', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mycinema-zip-lowspace-'))
  try {
    const zipPath = path.join(tmpDir, 'Mirzapur.S03.1080p.zip')
    const payload = Buffer.alloc(512 * 1024, 7)
    fs.writeFileSync(zipPath, buildTestZipBuffer([
      { name: 'Mirzapur S03/Ep01.mkv', content: payload, deflate: false }
    ]))

    const check = await checkExtractionStorage({
      archivePath: zipPath,
      targetParentDir: tmpDir,
      safetyBufferBytes: 128 * 1024,
      statfsFn: async () => ({ bsize: 1024, blocks: 100000, bavail: 200 }) // only 200 KB free
    })
    assert.equal(check.storage.ok, false)

    const result = await extractDownloadArchive({
      archivePath: zipPath,
      destinationRoot: tmpDir,
      desiredFolderName: 'Mirzapur S03',
      downloadId: 'dl-low-space',
      isVideoFile: isTestVideo,
      safetyBufferBytes: 128 * 1024,
      statfsFn: async () => ({ bsize: 1024, blocks: 100000, bavail: 200 })
    })

    assert.equal(result.ok, false)
    assert.equal(result.code, 'insufficient_space')
    assert.equal(fs.existsSync(zipPath), true)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('extractDownloadArchive extracts Store + Deflate videos cleanly, flattens single folder, and deletes archive', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mycinema-zip-ok-'))
  const torrentWrapper = path.join(tmpDir, 'torrent-uuid-1')
  fs.mkdirSync(torrentWrapper, { recursive: true })
  try {
    const zipPath = path.join(torrentWrapper, 'Mirzapur.S03.Complete.zip')
    const ep1 = Buffer.from('FAKE_MKV_EP1_'.repeat(5000))
    const ep2 = Buffer.from('FAKE_MKV_EP2_'.repeat(5000))
    fs.writeFileSync(zipPath, buildTestZipBuffer([
      { name: 'Mirzapur.S03/', content: Buffer.alloc(0) },
      { name: 'Mirzapur.S03/Ep01.mkv', content: ep1, deflate: true },
      { name: 'Mirzapur.S03/Ep02.mkv', content: ep2, deflate: false }
    ]))

    const inspected = await inspectZipCentralDirectory(zipPath)
    assert.equal(inspected.entryCount, 2)
    assert.equal(inspected.totalUncompressedBytes, ep1.length + ep2.length)

    const seenPhases = new Set<string>()
    const result = await extractDownloadArchive({
      archivePath: zipPath,
      destinationRoot: tmpDir,
      desiredFolderName: 'Mirzapur S03',
      downloadId: 'torrent-uuid-1',
      isVideoFile: isTestVideo,
      safetyBufferBytes: 1024,
      wrapperFolderToCleanIfEmpty: torrentWrapper,
      statfsFn: async () => ({ bsize: 4096, blocks: 1000000, bavail: 500000 }),
      onProgress: (u) => seenPhases.add(u.phase)
    })

    assert.equal(result.ok, true)
    assert.equal(result.archiveDeleted, true)
    assert.equal(fs.existsSync(zipPath), false)
    assert.equal(fs.existsSync(torrentWrapper), false)
    assert.ok(result.finalPath)
    assert.equal(fs.existsSync(path.join(result.finalPath!, 'Ep01.mkv')), true)
    assert.equal(fs.existsSync(path.join(result.finalPath!, 'Ep02.mkv')), true)
    assert.equal(fs.readFileSync(path.join(result.finalPath!, 'Ep01.mkv')).equals(ep1), true)
    assert.ok(seenPhases.has('checking'))
    assert.ok(seenPhases.has('extracting'))
    assert.ok(seenPhases.has('verifying'))
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('extractDownloadArchive refuses to delete ZIP when no playable video is inside', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mycinema-zip-novideo-'))
  try {
    const zipPath = path.join(tmpDir, 'ReadmeOnly.zip')
    fs.writeFileSync(zipPath, buildTestZipBuffer([
      { name: 'readme.txt', content: Buffer.from('not a video') }
    ]))

    const result = await extractDownloadArchive({
      archivePath: zipPath,
      destinationRoot: tmpDir,
      desiredFolderName: 'ReadmeOnly',
      downloadId: 'dl-no-video',
      isVideoFile: isTestVideo,
      safetyBufferBytes: 1024,
      statfsFn: async () => ({ bsize: 4096, blocks: 1000000, bavail: 500000 })
    })

    assert.equal(result.ok, false)
    assert.equal(result.code, 'no_video')
    assert.equal(fs.existsSync(zipPath), true)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('extractDownloadArchive detects encrypted ZIPs before writing files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mycinema-zip-enc-'))
  try {
    const zipPath = path.join(tmpDir, 'Locked.zip')
    fs.writeFileSync(zipPath, buildTestZipBuffer([
      { name: 'movie.mkv', content: Buffer.from('encrypted'), encrypted: true }
    ]))

    const result = await extractDownloadArchive({
      archivePath: zipPath,
      destinationRoot: tmpDir,
      desiredFolderName: 'Locked',
      downloadId: 'dl-enc',
      isVideoFile: isTestVideo,
      safetyBufferBytes: 1024,
      statfsFn: async () => ({ bsize: 4096, blocks: 1000000, bavail: 500000 })
    })

    assert.equal(result.ok, false)
    assert.equal(result.code, 'encrypted')
    assert.equal(fs.existsSync(zipPath), true)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
