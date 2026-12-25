import assert from 'node:assert/strict'
import {
  classifyDetectedMediaUrl,
  extractTitleCandidatesFromPage,
  isDrmOttUrl,
  isYoutubeAdUrl,
  mergeDetectedMedia,
  normalizeOmniboxInput,
  pickTabsToHibernate
} from './browserTabUtils'
import { BrowserSubTabState, NEW_TAB_URL } from '../shared/browserTypes'

// 1. Omnibox input normalization & safety
assert.equal(normalizeOmniboxInput(''), null)
assert.equal(normalizeOmniboxInput('javascript:alert(1)'), null)
assert.equal(normalizeOmniboxInput('data:text/html,hi'), null)
assert.equal(normalizeOmniboxInput('file:///C:/Windows'), null)
assert.equal(normalizeOmniboxInput('mycinema://newtab'), NEW_TAB_URL)
assert.equal(normalizeOmniboxInput('letterboxd.com/film/dune-part-two'), 'https://letterboxd.com/film/dune-part-two')
assert.equal(normalizeOmniboxInput('https://www.moctale.in/'), 'https://www.moctale.in/')
assert.equal(
  normalizeOmniboxInput('oppenheimer 2023 review'),
  'https://www.google.com/search?q=oppenheimer%202023%20review'
)

// 2. Media sniffer classification (optimized noise filtering + tokenized deduplication)
const hls = classifyDetectedMediaUrl('https://cdn.example.com/hls/1080p/master.m3u8?token=abc')
assert.ok(hls)
assert.equal(hls.kind, 'hls')
assert.equal(hls.qualityHint, '1080p')

const mp4 = classifyDetectedMediaUrl('https://files.example.com/Dune.Part.Two.2024.2160p.WEB-DL.mp4?sig=1')
assert.ok(mp4)
assert.equal(mp4.kind, 'video')
assert.equal(mp4.qualityHint, '4K')

const mag = classifyDetectedMediaUrl('magnet:?xt=urn:btih:1234567890abcdef&dn=Fallout+S01E01+1080p')
assert.ok(mag)
assert.equal(mag.kind, 'magnet')
assert.equal(mag.label, 'Fallout S01E01 1080p')
assert.equal(mag.qualityHint, '1080p')

// Ignore ads, YouTube/googlevideo chunk noise & byte-range fragments
assert.equal(classifyDetectedMediaUrl('https://doubleclick.net/video.mp4'), null)
assert.equal(classifyDetectedMediaUrl('https://rr1---sn-4g5e6ns7.googlevideo.com/videoplayback?mime=video/mp4'), null)
assert.equal(classifyDetectedMediaUrl('https://cdn.example.com/video.mp4?range=0-1024'), null)

// Tokenized URL deduplication replaces older token cleanly
const mp4Refreshed = classifyDetectedMediaUrl('https://files.example.com/Dune.Part.Two.2024.2160p.WEB-DL.mp4?sig=2')!
const merged = mergeDetectedMedia([mp4], { ...mp4Refreshed, label: 'Updated' })
assert.equal(merged.length, 1)
assert.equal(merged[0].label, 'Updated')

// 3. Page context extraction
const tmdbExtracted = extractTitleCandidatesFromPage(
  'https://www.themoviedb.org/movie/693134-dune-part-two',
  'Dune: Part Two (2024) — The Movie Database (TMDB)'
)
assert.equal(tmdbExtracted.tmdbId, 693134)
assert.equal(tmdbExtracted.mediaType, 'movie')
assert.equal(tmdbExtracted.title, 'Dune: Part Two')
assert.equal(tmdbExtracted.year, 2024)

const imdbExtracted = extractTitleCandidatesFromPage(
  'https://www.imdb.com/title/tt15239678/',
  'Dune: Part Two (2024) - IMDb'
)
assert.equal(imdbExtracted.imdbId, 'tt15239678')
assert.equal(imdbExtracted.title, 'Dune: Part Two')
assert.equal(imdbExtracted.year, 2024)

// Download portal homepage must NOT falsely match a random movie/series title
const portalHome = extractTitleCandidatesFromPage(
  'https://new18.hdhub4u.cl/',
  'HDHub4u Official – Download Movies & Web Series'
)
assert.equal(portalHome.title, null)

// Download portal detail page DOES extract the movie title
const portalDetail = extractTitleCandidatesFromPage(
  'https://new18.hdhub4u.cl/dune-part-two-2024-hindi/',
  'Dune: Part Two (2024) Hindi Dubbed — HDHub4u'
)
assert.equal(portalDetail.title, 'Dune: Part Two')
assert.equal(portalDetail.year, 2024)

// Filehosts, link aggregators & generic single-word page titles must NOT match random TMDB items
const filehostPage = extractTitleCandidatesFromPage(
  'https://hubcloud.dad/drive/abc1234',
  'Avengers.Doomsday.2026.1080p.mkv'
)
assert.equal(filehostPage.title, null)

const weakGenericTitle = extractTitleCandidatesFromPage(
  'https://example-mirror.org/redirect/123',
  'Direct Link - Download Ready'
)
assert.equal(weakGenericTitle.title, null)

const imdbSearch = extractTitleCandidatesFromPage(
  'https://www.imdb.com/find/?q=avengers',
  'Find - IMDb'
)
assert.equal(imdbSearch.title, null)

// 4. DRM OTT detection
assert.equal(isDrmOttUrl('https://www.netflix.com/title/80057281'), true)
assert.equal(isDrmOttUrl('https://www.hotstar.com/in/home'), true)
assert.equal(isDrmOttUrl('https://letterboxd.com/films/'), false)

// 4b. YouTube AdBlocker URL detection (blocks ad endpoints, preserves normal playback)
assert.equal(isYoutubeAdUrl('https://www.youtube.com/api/stats/ads?ns=yt'), true)
assert.equal(isYoutubeAdUrl('https://www.youtube.com/pagead/conversion/?ai=123'), true)
assert.equal(isYoutubeAdUrl('https://www.youtube.com/youtubei/v1/player/ad_break'), true)
assert.equal(isYoutubeAdUrl('https://googleads.g.doubleclick.net/pagead/id'), true)
assert.equal(isYoutubeAdUrl('https://rr1---sn-4g5e6ns7.googlevideo.com/videoplayback?expire=1&oad=1&itag=18'), true)
assert.equal(isYoutubeAdUrl('https://rr1---sn-4g5e6ns7.googlevideo.com/videoplayback?expire=1&ctier=L&itag=248'), true)
assert.equal(isYoutubeAdUrl('https://rr1---sn-4g5e6ns7.googlevideo.com/videoplayback?expire=1&itag=248&mime=video/webm'), false)
assert.equal(isYoutubeAdUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), false)

// 5. Tab hibernation respects active, pinned, audio, and LRU order
const makeTab = (id: string, overrides: Partial<BrowserSubTabState> = {}): BrowserSubTabState => ({
  id,
  url: `https://example.com/${id}`,
  title: id,
  favicon: null,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  isPinned: false,
  isAudioPlaying: false,
  hibernated: false,
  lastActiveAt: 1000,
  blockedCount: 0,
  blockedBreakdown: {
    easylistCore: 0,
    youtubeAdblock: 0,
    popupGuard: 0,
    strictCosmetic: 0
  },
  shieldPaused: false,
  zoomFactor: 1,
  detectedMedia: [],
  contextMatch: null,
  error: null,
  ...overrides
})

const now = 100_000
const tabs: BrowserSubTabState[] = [
  makeTab('t1', { lastActiveAt: 1000 }), // oldest idle -> hibernated
  makeTab('t2', { lastActiveAt: 2000, isPinned: true }), // pinned -> spared
  makeTab('t3', { lastActiveAt: 3000, isAudioPlaying: true }), // audio -> spared
  makeTab('t4', { lastActiveAt: 95000 }),
  makeTab('t5', { lastActiveAt: 96000 }),
  makeTab('t6', { lastActiveAt: 97000 }),
  makeTab('t7', { lastActiveAt: 98000 }) // active -> spared
]

const hibernateIds = pickTabsToHibernate(tabs, 't7', now, 5, 10 * 60 * 1000)
assert.ok(hibernateIds.includes('t1'))
assert.ok(!hibernateIds.includes('t2'))
assert.ok(!hibernateIds.includes('t3'))
assert.ok(!hibernateIds.includes('t7'))
assert.equal(hibernateIds.length, 2) // 7 live -> 5 live means 2 hibernated (t1, t4)
assert.ok(hibernateIds.includes('t4'))
