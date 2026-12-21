import assert from 'node:assert/strict'

import {
  buildSeekbarSegments,
  computeSeekFeedbackNext,
  findSeekbarSegmentIndex,
  formatSeekDelta,
  parseChapters,
} from './focusCinema'

// 1. Standard YouTube chapters + range stripping
const standardDesc = `
0:00 - 1:30 Intro
1:30 Setup
4:00 Deep Dive
`
const standardChapters = parseChapters(standardDesc, 600)
assert.equal(standardChapters.length, 3)
assert.equal(standardChapters[0].title, 'Intro')
assert.equal(standardChapters[1].start, 90)
assert.equal(standardChapters[2].start, 240)

// 2. Two chapters starting at 0:00 are accepted
const twoChapters = parseChapters('0:00 Part One\n3:00 Part Two', 400)
assert.equal(twoChapters.length, 2)

// 3. 3+ timestamps starting after 0:10 prepend an Intro segment
const lateChapters = parseChapters('1:00 Topic A\n2:30 Topic B\n4:00 Topic C', 400)
assert.equal(lateChapters.length, 4)
assert.deepEqual(lateChapters[0], { start: 0, title: 'Intro' })

// 4. Single timestamp in prose does NOT fragment the seekbar
assert.deepEqual(parseChapters('Check out 2:15 for the funny moment!', 400), [])

// 5. Seekbar segment proportions cover [0, duration] contiguously
const segments = buildSeekbarSegments(standardChapters, 600)
assert.equal(segments.length, 3)
assert.equal(segments[0].start, 0)
assert.equal(segments[0].end, 90)
assert.equal(segments[0].widthPct, 15)
assert.equal(segments[2].end, 600)
assert.equal(findSeekbarSegmentIndex(segments, 45), 0)
assert.equal(findSeekbarSegmentIndex(segments, 90), 1)
assert.equal(findSeekbarSegmentIndex(segments, 599), 2)

// 6. Seek delta formatting
assert.equal(formatSeekDelta(5), '+5s')
assert.equal(formatSeekDelta(-10), '-10s')
assert.equal(formatSeekDelta(60), '+60s')
assert.equal(formatSeekDelta(135), '+2:15')
assert.equal(formatSeekDelta(-135), '-2:15')

// 7. Rapid consecutive skips accumulate same direction, reset on direction reversal
const first = computeSeekFeedbackNext(null, 40, 45, 'forward', 1)
assert.ok(first)
assert.equal(first.deltaSeconds, 5)
assert.equal(first.originTime, 40)

const second = computeSeekFeedbackNext(first, 45, 50, 'forward', 2)
assert.ok(second)
assert.equal(second.deltaSeconds, 10)
assert.equal(second.originTime, 40)
assert.equal(second.targetTime, 50)

const reversed = computeSeekFeedbackNext(second, 50, 45, 'backward', 3)
assert.ok(reversed)
assert.equal(reversed.deltaSeconds, -5)
assert.equal(reversed.originTime, 50)
assert.equal(reversed.targetTime, 45)

// Boundary clamp (0 -> 0 produces null)
assert.equal(computeSeekFeedbackNext(null, 0, 0, 'backward', 4), null)
