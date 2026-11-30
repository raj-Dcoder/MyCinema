export interface PipRect {
  x: number
  y: number
  width: number
  height: number
}

export const PIP_BOUNDS_VERSION = 2
export const PIP_MIN_WIDTH = 260
export const PIP_MIN_HEIGHT = 146
export const PIP_MAX_CAP_WIDTH = 640

/** Maximum PiP width allowed for a given display work-area width (16:9). */
export function getMaxPipWidth(workAreaWidth: number): number {
  const safeWaWidth = Number.isFinite(workAreaWidth) && workAreaWidth > 0 ? workAreaWidth : 1280
  return Math.min(PIP_MAX_CAP_WIDTH, Math.max(320, Math.round(safeWaWidth * 0.42)))
}

/** Default compact PiP rectangle anchored at the bottom-right corner of the work area. */
export function computeDefaultPipBounds(workArea: PipRect): PipRect {
  const pipWidth = Math.max(300, Math.min(380, Math.round(workArea.width * 0.24)))
  const pipHeight = Math.round((pipWidth * 9) / 16)
  return {
    x: Math.round(workArea.x + workArea.width - pipWidth - 20),
    y: Math.round(workArea.y + workArea.height - pipHeight - 20),
    width: pipWidth,
    height: pipHeight
  }
}

/** Clamp a PiP rectangle to 16:9 and keep it inside the target display work area. */
export function clampPipBounds(bounds: PipRect, workArea: PipRect): PipRect {
  const maxW = Math.min(getMaxPipWidth(workArea.width), Math.max(PIP_MIN_WIDTH, workArea.width - 24))
  const width = Math.max(PIP_MIN_WIDTH, Math.min(maxW, Math.round(bounds.width)))
  const height = Math.round((width * 9) / 16)
  const minX = Math.round(workArea.x)
  const maxX = Math.max(minX, Math.round(workArea.x + workArea.width - width))
  const minY = Math.round(workArea.y)
  const maxY = Math.max(minY, Math.round(workArea.y + workArea.height - height))
  const x = Math.max(minX, Math.min(maxX, Math.round(bounds.x)))
  const y = Math.max(minY, Math.min(maxY, Math.round(bounds.y)))
  return { x, y, width, height }
}

/**
 * Parse persisted v2 PiP bounds from disk.
 * Legacy v1 files (which could contain the poisoned 960x540@(0,0) state) are ignored
 * so the player resets cleanly to the bottom-right default.
 */
export function parseSavedPipBounds(rawJson: string): PipRect | null {
  try {
    const parsed = JSON.parse(rawJson)
    if (parsed?.v !== PIP_BOUNDS_VERSION) return null
    const w = Number(parsed?.width)
    const h = Number(parsed?.height)
    const x = Number(parsed?.x)
    const y = Number(parsed?.y)
    if (!Number.isFinite(w) || !Number.isFinite(h) || !Number.isFinite(x) || !Number.isFinite(y)) {
      return null
    }
    if (w < PIP_MIN_WIDTH || w > PIP_MAX_CAP_WIDTH || h < PIP_MIN_HEIGHT) {
      return null
    }
    return {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(w),
      height: Math.round(h)
    }
  } catch {
    return null
  }
}

export function serializePipBounds(bounds: PipRect): string {
  return JSON.stringify({
    v: PIP_BOUNDS_VERSION,
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height)
  })
}
