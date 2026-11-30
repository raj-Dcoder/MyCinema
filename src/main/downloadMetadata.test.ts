import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  extractUrlTitleHint,
  inspectDownloadPathArchiveState,
  parseContentDispositionFilename,
  resolveHttpDownloadInfo,
  shouldRecordPopupContentPage,
  stripPopupWindowSiteSuffix,
  titlesLikelyReferToSameWork
} from './downloadMetadata'

// 1. Generic CDN "Movie.zip" recovers real series/movie title + TMDB ID from popup context
const case1 = resolveHttpDownloadInfo({
  url: 'https://cdn.example.net/dl/Movie.zip?token=123',
  fileName: 'Movie.zip',
  mimeType: 'application/zip',
  pageTitle: 'HubCloud',
  popupContext: {
    initialTitle: 'Panchayat',
    tmdbId: 101352,
    mediaType: 'series',
    year: 2020,
    lastContentTitle: 'Download Panchayat (Season 3) Hindi Complete 1080p - Movies4u',
    lastContentUrl: 'https://new8.movies4u.garden/panchayat-season-3-hindi-complete/',
    updatedAt: Date.now()
  }
})
assert.equal(case1.title, 'Panchayat')
assert.equal(case1.archiveType, 'zip')
assert.equal(case1.tmdbId, 101352)
assert.equal(case1.mediaType, 'series')
assert.equal(case1.season, 3)
assert.equal(case1.wasGenericFileName, true)
assert.ok(case1.fileName.startsWith('Panchayat ') && case1.fileName.endsWith('.zip'))

// 2. If user searched a different show in popup, do NOT attach wrong initial TMDB ID
const case2 = resolveHttpDownloadInfo({
  url: 'https://cdn.example.net/dl/Movie%20(1).zip',
  fileName: 'Movie (1).zip',
  mimeType: 'application/zip',
  pageTitle: 'GDFlix',
  popupContext: {
    initialTitle: 'Inception',
    tmdbId: 27205,
    mediaType: 'movie',
    lastContentTitle: 'Dark (Season 1) Dual Audio [Hindi-English] 1080p - HDHub4u',
    lastContentUrl: 'https://new8.hdhub4u.cl/dark-season-1-dual-audio/',
    updatedAt: Date.now()
  }
})
assert.equal(case2.title, 'Dark')
assert.equal(case2.tmdbId, undefined)
assert.equal(case2.mediaType, 'series')
assert.equal(case2.season, 1)
assert.equal(case2.archiveType, 'zip')

// 3. Extensionless ZIP identified via MIME gets .zip appended cleanly
const case3 = resolveHttpDownloadInfo({
  url: 'https://fastdl.example/get?id=991122',
  fileName: 'Breaking_Bad_S02_720p',
  mimeType: 'application/x-zip-compressed'
})
assert.equal(case3.archiveType, 'zip')
assert.equal(case3.fileName, 'Breaking_Bad_S02_720p.zip')
assert.equal(case3.title, 'Breaking Bad')
assert.equal(case3.season, 2)

// 4. Content-Disposition header parsing + URL hint + interstitial page checks
assert.equal(
  parseContentDispositionFilename('attachment; filename="Stranger.Things.S01.1080p.zip"'),
  'Stranger.Things.S01.1080p.zip'
)
assert.equal(
  parseContentDispositionFilename("attachment; filename*=UTF-8''Mirzapur%20S03.zip"),
  'Mirzapur S03.zip'
)
assert.equal(stripPopupWindowSiteSuffix('Dune: Part Two — HDHub4u'), 'Dune: Part Two')
assert.equal(shouldRecordPopupContentPage('https://hubcloud.foo/drive/abc', 'Just a moment...'), false)
assert.equal(
  shouldRecordPopupContentPage('https://new8.hdhub4u.cl/fallout-season-1-hindi/', 'Download Fallout (Season 1) - HDHub4u'),
  true
)
assert.ok(extractUrlTitleHint('https://movies4u.garden/fallout-season-1-hindi-1080p/')?.includes('fallout'))
assert.equal(titlesLikelyReferToSameWork('Dune Part 2', 'Dune: Part Two'), true)
assert.equal(titlesLikelyReferToSameWork('Dark', 'Inception'), false)

// 5. Disk inspection distinguishes unextracted .zip folder from playable video folder
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mycinema-dl-meta-'))
try {
  const isVideo = (p: string) => ['.mp4', '.mkv'].includes(path.extname(p).toLowerCase())

  const zipFolder = path.join(tempRoot, 'torrent-zip')
  fs.mkdirSync(zipFolder, { recursive: true })
  const zipFile = path.join(zipFolder, 'The.Bear.S01.1080p.zip')
  fs.writeFileSync(zipFile, 'PK\x03\x04dummy')

  const zipInspection = inspectDownloadPathArchiveState([zipFolder], isVideo)
  assert.equal(zipInspection.exists, true)
  assert.equal(zipInspection.hasPlayableVideo, false)
  assert.equal(zipInspection.archiveType, 'zip')
  assert.equal(zipInspection.archiveFileName, 'The.Bear.S01.1080p.zip')

  const mixedFolder = path.join(tempRoot, 'torrent-video-plus-subs-zip')
  fs.mkdirSync(mixedFolder, { recursive: true })
  fs.writeFileSync(path.join(mixedFolder, 'subs.zip'), 'PK\x03\x04subs')
  fs.writeFileSync(path.join(mixedFolder, 'Episode.01.mkv'), 'video-bytes')

  const mixedInspection = inspectDownloadPathArchiveState([mixedFolder], isVideo)
  assert.equal(mixedInspection.exists, true)
  assert.equal(mixedInspection.hasPlayableVideo, true)
  assert.equal(mixedInspection.archiveType, undefined)
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true })
}
