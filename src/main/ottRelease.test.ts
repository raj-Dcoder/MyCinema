import assert from 'node:assert/strict'

import {
  detectDigitalPlatformFromTorrentText,
  parseMovieOttStatus,
} from './ottRelease'

const NOW = new Date('2026-12-13T15:00:00.000Z').getTime()

// 1. Regression: movie released in theaters yesterday with a FUTURE digital date must NOT report Digital / VOD
const theatricalYesterdayFutureDigital = parseMovieOttStatus(
  {
    releaseDate: '2026-12-12',
    type: 'theatrical',
    digitalReleaseDate: '2027-02-10T00:00:00.000Z',
    providers: [],
    region: 'IN',
  },
  NOW
)
assert.equal(theatricalYesterdayFutureDigital.isReleased, false)
assert.equal(theatricalYesterdayFutureDigital.ottPlatform, null)

// 2. Even if an upstream payload sets type: 'digital' while digitalReleaseDate is in the future,
// theatrical releaseDate must NEVER trigger Digital / VOD
const staleDigitalTypeFutureDate = parseMovieOttStatus(
  {
    releaseDate: '2026-12-12',
    type: 'digital',
    digitalReleaseDate: '2027-01-20T00:00:00.000Z',
    providers: [],
    region: 'IN',
  },
  NOW
)
assert.equal(staleDigitalTypeFutureDate.isReleased, false)
assert.equal(staleDigitalTypeFutureDate.ottPlatform, null)

// 3. No providers and no digitalReleaseDate, even with type: 'digital' and past theatrical releaseDate
const missingDigitalDate = parseMovieOttStatus(
  {
    releaseDate: '2026-12-12',
    type: 'digital',
    digitalReleaseDate: null,
    providers: [],
    region: 'IN',
  },
  NOW
)
assert.equal(missingDigitalDate.isReleased, false)

// 4. Actual past digitalReleaseDate triggers Digital / VOD
const actualDigitalReleased = parseMovieOttStatus(
  {
    releaseDate: '2026-10-01',
    type: 'digital',
    digitalReleaseDate: '2026-12-10T00:00:00.000Z',
    providers: [],
    region: 'IN',
  },
  NOW
)
assert.equal(actualDigitalReleased.isReleased, true)
assert.equal(actualDigitalReleased.ottPlatform, 'Digital / VOD')

// 5. Foreign VOD pre-order (buy/rent outside IN/US) does NOT falsely trigger release,
// while confirmed global streaming (flatrate) or regional IN/US provider DOES
const foreignVodOnly = parseMovieOttStatus(
  {
    releaseDate: '2026-12-12',
    type: 'theatrical',
    digitalReleaseDate: null,
    region: 'IN',
    providers: [{ provider_name: 'Apple TV', isVod: true, sourceRegion: 'DE' }],
  },
  NOW
)
assert.equal(foreignVodOnly.isReleased, false)

const confirmedStreaming = parseMovieOttStatus(
  {
    releaseDate: '2026-11-01',
    type: 'digital',
    digitalReleaseDate: '2026-12-12',
    region: 'IN',
    providers: [{ provider_name: 'Netflix', isStreaming: true, sourceRegion: 'US' }],
  },
  NOW
)
assert.equal(confirmedStreaming.isReleased, true)
assert.equal(confirmedStreaming.ottPlatform, 'Netflix')

// 6. Torrent fallback rejects HDTS / PreDVD / CAM and ambiguous title words without WEB-DL/BluRay tags
assert.equal(detectDigitalPlatformFromTorrentText('Movie.2026.1080p.HDTS.Prime.x264'), null)
assert.equal(detectDigitalPlatformFromTorrentText('Mad.Max.2026.1080p.PreDVD.x264'), null)
assert.equal(detectDigitalPlatformFromTorrentText('Mad.Max.2026.1080p.x264'), null)
assert.equal(detectDigitalPlatformFromTorrentText('Movie.2026.1080p.AMZN.WEB-DL.DDP5.1.H.264'), 'Prime Video')
assert.equal(detectDigitalPlatformFromTorrentText('Movie.2026.1080p.NF.WEB-DL.x264'), 'Netflix')
assert.equal(detectDigitalPlatformFromTorrentText('Movie.2026.1080p.WEB-DL.x264'), 'Digital / OTT')

console.log('ottRelease assertions passed')
