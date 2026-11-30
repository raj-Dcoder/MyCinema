import assert from 'node:assert/strict'
import {
  detectArchiveType,
  isGenericMediaTitle,
  parseTorrentTitle
} from './downloadTitleParser'

// 1. Archive detection from extensions, partial files, URLs, and MIME types
assert.equal(detectArchiveType('Stranger.Things.S01.1080p.zip'), 'zip')
assert.equal(detectArchiveType('Movie.ZIP'), 'zip')
assert.equal(detectArchiveType('Dark.S01.zip.part'), 'zip')
assert.equal(detectArchiveType('https://cdn.example.com/get?dn=Fallout.S01.zip&token=abc'), 'zip')
assert.equal(detectArchiveType('download_file', 'application/zip'), 'zip')
assert.equal(detectArchiveType('download_file', 'application/x-zip-compressed'), 'zip')
assert.equal(detectArchiveType('pack.rar'), 'rar')
assert.equal(detectArchiveType('pack.7z'), '7z')
assert.equal(detectArchiveType('Inception.2010.1080p.mkv'), undefined)

// 2. Generic title detection guards real short movie titles while flagging placeholders
assert.equal(isGenericMediaTitle('Movie'), true)
assert.equal(isGenericMediaTitle('Movie.zip'), true)
assert.equal(isGenericMediaTitle('movie (1).zip'), true)
assert.equal(isGenericMediaTitle('Torrent Download'), true)
assert.equal(isGenericMediaTitle('Season 1 Complete 1080p'), true)
assert.equal(isGenericMediaTitle('S01E01-E08'), true)
assert.equal(isGenericMediaTitle('123456'), true)
assert.equal(isGenericMediaTitle('8f7a6c5d12'), true)
assert.equal(isGenericMediaTitle('1917'), false)
assert.equal(isGenericMediaTitle('Up'), false)
assert.equal(isGenericMediaTitle('Us'), false)
assert.equal(isGenericMediaTitle('Scary Movie'), false)
assert.equal(isGenericMediaTitle('Dune: Part Two'), false)

// 3. Parsing .zip release filenames from the 3 sites & torrents cleanly
const p1 = parseTorrentTitle('[Movies4u.Foo] Stranger.Things.S01.1080p.WEB-DL.Hindi-English.zip')
assert.equal(p1.cleanTitle, 'Stranger Things')
assert.equal(p1.season, 1)
assert.equal(p1.quality, '1080p')
assert.equal(p1.source, 'WEB-DL')
assert.deepEqual(p1.audio, ['Dual Audio'])
assert.equal(p1.archiveType, 'zip')
assert.equal(p1.isZip, true)

const p2 = parseTorrentTitle('KatMovieHD.nl - Fallout (2024) Season 1 Complete 1080p.zip')
assert.equal(p2.cleanTitle, 'Fallout')
assert.equal(p2.year, '2024')
assert.equal(p2.season, 1)
assert.equal(p2.quality, '1080p')
assert.equal(p2.isZip, true)

const p3 = parseTorrentTitle('Download_Mirzapur_S03_Hindi_1080p_HDHub4u.zip')
assert.equal(p3.cleanTitle, 'Mirzapur')
assert.equal(p3.season, 3)
assert.equal(p3.quality, '1080p')
assert.deepEqual(p3.audio, ['Hindi'])
assert.equal(p3.isZip, true)

// Simple .zip with no quality/year metadata must never leave "zip" in cleanTitle
const p4 = parseTorrentTitle('Inception.zip')
assert.equal(p4.cleanTitle, 'Inception')
assert.equal(p4.isZip, true)

// Numeric titles & release years stay intact
const p5 = parseTorrentTitle('1917 (2019) 1080p BluRay.zip')
assert.equal(p5.cleanTitle, '1917')
assert.equal(p5.year, '2019')
assert.equal(p5.quality, '1080p')
assert.equal(p5.source, 'BluRay')
assert.equal(p5.isZip, true)

const p6 = parseTorrentTitle('Blade.Runner.2049.(2017).1080p.BluRay.x264.mkv')
assert.equal(p6.cleanTitle, 'Blade Runner 2049')
assert.equal(p6.year, '2017')
assert.equal(p6.isZip, false)

// 4. Combining generic archive filename with clean or quality-tagged knownTitle
const p7 = parseTorrentTitle('Movie.zip', 'Stranger Things')
assert.equal(p7.cleanTitle, 'Stranger Things')
assert.equal(p7.isZip, true)

const p8 = parseTorrentTitle('Season.01.1080p.Hindi.zip', 'The Bear (1080p)')
assert.equal(p8.cleanTitle, 'The Bear')
assert.equal(p8.season, 1)
assert.equal(p8.quality, '1080p')
assert.deepEqual(p8.audio, ['Hindi'])
assert.equal(p8.isZip, true)

// Generic bad knownTitle ('Movie') must lose to real title inside raw filename
const p9 = parseTorrentTitle('Dark.S01.1080p.WEB-DL.x265.zip', 'Movie')
assert.equal(p9.cleanTitle, 'Dark')
assert.equal(p9.season, 1)
assert.equal(p9.codec, 'HEVC')
assert.equal(p9.isZip, true)
