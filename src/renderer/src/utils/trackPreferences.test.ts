import assert from 'node:assert/strict'

import {
  SERIES_SUBTITLE_AUTO_LOAD_VALUE,
  buildSubtitleCandidates,
  findMatchingTrackCandidate,
  getAudioPrefStorageKey,
  getPreferenceSeriesKey,
  getSeriesSubtitleAutoLoadStorageKey,
  getSubtitlePrefStorageKey,
  isStoredTrackPreferenceOff,
  resolveRestoredSubtitleId,
  serializeTrackPreference,
  type TrackMatchCandidate,
} from './trackPreferences'
import type { Video } from '../types'

const baseSeriesVideo: Video = {
  id: 101,
  title: 'Episode 1',
  file_path: 'C:/Shows/Show/S01E01.mkv',
  type: 'series',
  series_name: 'Breaking Bad',
  season: 1,
  episode: 1,
}

const ep2SeriesVideo: Video = {
  ...baseSeriesVideo,
  id: 102,
  title: 'Episode 2',
  file_path: 'C:/Shows/Show/S01E02.mkv',
  episode: 2,
}

// 1. Series key stays identical across episodes and uses consistent prefix
assert.equal(getPreferenceSeriesKey(baseSeriesVideo), 'series_Breaking Bad')
assert.equal(getPreferenceSeriesKey(ep2SeriesVideo), 'series_Breaking Bad')
assert.equal(
  getAudioPrefStorageKey(getPreferenceSeriesKey(baseSeriesVideo)),
  'mycinema_audio_pref_series_Breaking Bad'
)
assert.equal(
  getSubtitlePrefStorageKey(getPreferenceSeriesKey(baseSeriesVideo)),
  'mycinema_sub_pref_series_Breaking Bad'
)
assert.equal(
  getSeriesSubtitleAutoLoadStorageKey(getPreferenceSeriesKey(baseSeriesVideo)),
  'mycinema_series_subtitle_auto_series_Breaking Bad'
)

// 2. Playlist / queue videos share preference key, standalone movies stay isolated
const queueEp1: Video = {
  id: 1,
  title: 'Part 1',
  file_path: 'C:/Videos/Show/ep1.mkv',
  type: 'video',
  folder_name: 'Show',
  playlist: [
    { id: 1, title: 'Part 1', file_path: 'C:/Videos/Show/ep1.mkv', type: 'video' },
    { id: 2, title: 'Part 2', file_path: 'C:/Videos/Show/ep2.mkv', type: 'video' },
  ],
}
const queueEp2: Video = { ...queueEp1, id: 2, title: 'Part 2', file_path: 'C:/Videos/Show/ep2.mkv' }
assert.equal(getPreferenceSeriesKey(queueEp1), getPreferenceSeriesKey(queueEp2))
assert.notEqual(
  getPreferenceSeriesKey({ id: 10, title: 'Movie A', file_path: 'C:/a.mkv', type: 'movie' }),
  getPreferenceSeriesKey({ id: 11, title: 'Movie B', file_path: 'C:/b.mkv', type: 'movie' })
)

// 3. Duplicate labels: selecting 3rd "English" subtitle restores 3rd "English" subtitle (not 1st)
const ep1Subs = buildSubtitleCandidates(null, [
  { index: 2, language: 'eng', title: '' },
  { index: 3, language: 'eng', title: '' },
  { index: 4, language: 'eng', title: '' },
])
const savedSub3 = serializeTrackPreference(ep1Subs, 'embedded-4')
const ep2Subs = buildSubtitleCandidates(null, [
  { index: 2, language: 'eng', title: '' },
  { index: 3, language: 'eng', title: '' },
  { index: 4, language: 'eng', title: '' },
])
assert.equal(
  resolveRestoredSubtitleId(ep2Subs, {
    savedSubPref: savedSub3,
    seriesSubtitleAutoLoad: null,
    isSeries: true,
    hasExternalSrt: false,
  }),
  'embedded-4'
)

// 4. Duplicate labels for audio: selecting 2nd "English" audio track restores 2nd (not 1st)
const ep1Audio: TrackMatchCandidate[] = [
  { id: 'nat-1', index: 0, label: 'English', language: 'eng', title: '' },
  { id: 'nat-2', index: 1, label: 'English', language: 'eng', title: '' },
]
const savedAudio2 = serializeTrackPreference(ep1Audio, 'nat-2')
const ep2Audio: TrackMatchCandidate[] = [
  { id: 'nat-1', index: 0, label: 'English', language: 'eng', title: '' },
  { id: 'nat-2', index: 1, label: 'English', language: 'eng', title: '' },
]
assert.equal(findMatchingTrackCandidate(ep2Audio, savedAudio2)?.id, 'nat-2')

// 5. Generic labels ("Track N") with shifted stream indices across episodes restore by position
const genericEp1Subs = buildSubtitleCandidates(null, [
  { index: 2, language: 'Unknown', title: '' },
  { index: 3, language: 'Unknown', title: '' },
  { index: 4, language: 'Unknown', title: '' },
])
const savedGenericSub3 = serializeTrackPreference(genericEp1Subs, 'embedded-4')
const genericEp2Subs = buildSubtitleCandidates(null, [
  { index: 3, language: 'Unknown', title: '' },
  { index: 4, language: 'Unknown', title: '' },
  { index: 5, language: 'Unknown', title: '' },
])
assert.equal(
  resolveRestoredSubtitleId(genericEp2Subs, {
    savedSubPref: savedGenericSub3,
    seriesSubtitleAutoLoad: null,
    isSeries: true,
    hasExternalSrt: false,
  }),
  'embedded-5'
)

// 6. Stale seriesSubtitleAutoLoad ('external') does NOT override embedded subtitle preference
const ep2WithExternalSrt = buildSubtitleCandidates('C:/Shows/Show/S01E02.srt', [
  { index: 2, language: 'spa', title: '' },
  { index: 3, language: 'eng', title: '' },
])
const ep1WithExternalSrt = buildSubtitleCandidates('C:/Shows/Show/S01E01.srt', [
  { index: 2, language: 'spa', title: '' },
  { index: 3, language: 'eng', title: '' },
])
const savedEmbeddedEnglish = serializeTrackPreference(ep1WithExternalSrt, 'embedded-3')
assert.equal(
  resolveRestoredSubtitleId(ep2WithExternalSrt, {
    savedSubPref: savedEmbeddedEnglish,
    seriesSubtitleAutoLoad: SERIES_SUBTITLE_AUTO_LOAD_VALUE,
    isSeries: true,
    hasExternalSrt: true,
  }),
  'embedded-3'
)

// 7. Off preference stays Off even when external SRT exists
assert.equal(isStoredTrackPreferenceOff('Off'), true)
assert.equal(
  resolveRestoredSubtitleId(ep2WithExternalSrt, {
    savedSubPref: 'Off',
    seriesSubtitleAutoLoad: SERIES_SUBTITLE_AUTO_LOAD_VALUE,
    isSeries: true,
    hasExternalSrt: true,
  }),
  null
)

// 8. Legacy plain-string preferences remain backwards compatible
assert.equal(findMatchingTrackCandidate(ep2Audio, 'English')?.id, 'nat-1')

console.log('trackPreferences assertions passed')
