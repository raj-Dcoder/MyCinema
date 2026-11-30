import assert from 'node:assert/strict'
import {
  PIP_MAX_CAP_WIDTH,
  PIP_MIN_HEIGHT,
  PIP_MIN_WIDTH,
  clampPipBounds,
  computeDefaultPipBounds,
  getMaxPipWidth,
  parseSavedPipBounds,
  serializePipBounds
} from './pipBounds'

const laptopWorkArea = { x: 0, y: 0, width: 1536, height: 824 }
const desktopWorkArea = { x: 0, y: 0, width: 1920, height: 1040 }
const secondaryLeftMonitor = { x: -1920, y: 0, width: 1920, height: 1040 }

// 1. Default PiP placement is compact and anchored to the bottom-right corner
const defaultLaptop = computeDefaultPipBounds(laptopWorkArea)
assert.equal(defaultLaptop.width, 369)
assert.equal(defaultLaptop.height, 208)
assert.equal(defaultLaptop.x, laptopWorkArea.width - defaultLaptop.width - 20)
assert.equal(defaultLaptop.y, laptopWorkArea.height - defaultLaptop.height - 20)

const defaultDesktop = computeDefaultPipBounds(desktopWorkArea)
assert.equal(defaultDesktop.width, 380)
assert.equal(defaultDesktop.height, 214)
assert.equal(defaultDesktop.x, desktopWorkArea.width - defaultDesktop.width - 20)
assert.equal(defaultDesktop.y, desktopWorkArea.height - defaultDesktop.height - 20)

// 2. Poisoned legacy v1 bounds (960x540 at top-left 0,0) are rejected
assert.equal(parseSavedPipBounds('{"x":0,"y":0,"width":960,"height":540}'), null)
assert.equal(parseSavedPipBounds('{"v":1,"x":0,"y":0,"width":960,"height":540}'), null)
assert.equal(parseSavedPipBounds('not-json'), null)
assert.equal(parseSavedPipBounds('{"v":2,"x":0,"y":0,"width":960,"height":540}'), null)
assert.equal(parseSavedPipBounds('{"v":2,"x":0,"y":0,"width":200,"height":112}'), null)

// 3. Valid v2 user-saved bottom-right small bounds round-trip cleanly
const userSmallBottomRight = { x: 1180, y: 615, width: 320, height: 180 }
const parsed = parseSavedPipBounds(serializePipBounds(userSmallBottomRight))
assert.deepEqual(parsed, userSmallBottomRight)

// 4. Clamping respects min/max PiP sizes, 16:9 ratio, and work-area boundaries
assert.equal(getMaxPipWidth(1536), PIP_MAX_CAP_WIDTH)
assert.equal(getMaxPipWidth(1280), 538)

const oversized = clampPipBounds({ x: -50, y: -20, width: 960, height: 540 }, laptopWorkArea)
assert.equal(oversized.width, PIP_MAX_CAP_WIDTH)
assert.equal(oversized.height, Math.round((PIP_MAX_CAP_WIDTH * 9) / 16))
assert.equal(oversized.x, 0)
assert.equal(oversized.y, 0)

const undersized = clampPipBounds({ x: 9999, y: 9999, width: 100, height: 50 }, laptopWorkArea)
assert.equal(undersized.width, PIP_MIN_WIDTH)
assert.equal(undersized.height, PIP_MIN_HEIGHT)
assert.equal(undersized.x, laptopWorkArea.width - PIP_MIN_WIDTH)
assert.equal(undersized.y, laptopWorkArea.height - PIP_MIN_HEIGHT)

// 5. Negative-coordinate secondary monitors remain valid
const leftMonitorPip = clampPipBounds({ x: -340, y: 800, width: 320, height: 180 }, secondaryLeftMonitor)
assert.deepEqual(leftMonitorPip, { x: -340, y: 800, width: 320, height: 180 })
