export interface MpvTrackInfo {
  id: number
  type: 'video' | 'audio' | 'sub'
  title?: string
  lang?: string
  codec?: string
  selected?: boolean
  external?: boolean
  'demux-channel-count'?: number
}

export interface MpvPlaybackStats {
  hwdec: string
  videoCodec: string
  audioCodec: string
  fps: number
  droppedFrames: number
}

/**
 * Lightweight HTMLVideoElement-compatible adapter backed by main-process mpv IPC.
 * Lets VideoPlayer, SubtitleOverlay, and VideoStatsOverlay drive mpv without
 * duplicating player UI or state machines.
 */
export class MpvMediaAdapter extends EventTarget {
  private _currentTime = 0
  private _duration = 0
  private _paused = true
  private _ended = false
  private _volume = 1
  private _muted = false
  private _playbackRate = 1
  private _videoWidth = 0
  private _videoHeight = 0
  private _readyState = 0
  private _error: { code: number; message: string } | null = null
  private _trackList: MpvTrackInfo[] = []
  private _totalVideoFrames = 0
  private _lastFrameTickMs = 0
  private _fps = 0
  private _droppedFrames = 0
  private _hwdec = ''
  private _videoCodec = ''
  private _audioCodec = ''
  private _src = ''
  private _hasEmittedMetadata = false
  private _awaitingSeekRestart = false
  private _seekTargetTime = 0
  private _seekStartedAt = 0
  private _pendingStartSeconds = 0
  private _voConfigured = false
  private _win32ChainBound = false
  private _pausedForCache = false
  private _coreIdle = true
  private _hasPlaybackStarted = false
  private _lastTimePosUpdatedAt = 0

  public get isVoConfigured(): boolean { return this._voConfigured }
  public get isWin32ChainBound(): boolean { return this._win32ChainBound }
  public get isPausedForCache(): boolean { return this._pausedForCache }
  public get isCoreIdle(): boolean { return this._coreIdle }
  public get hasPlaybackStarted(): boolean { return this._hasPlaybackStarted }
  public get isSurfaceReady(): boolean {
    return this._win32ChainBound && (this._voConfigured || this._readyState >= 2 || this._currentTime > 0)
  }

  public setPendingStartSeconds(sec: number): void {
    this._pendingStartSeconds = Math.max(0, Number(sec) || 0)
  }

  public get src(): string { return this._src }
  public set src(value: string) { this._src = value }

  public get currentSrc(): string { return this._src }
  public get currentTime(): number { return this._currentTime }
  public get seeking(): boolean { return this._awaitingSeekRestart }
  public set currentTime(value: number) {
    const next = Math.max(0, Number(value) || 0)
    this._currentTime = next
    this._ended = false
    this._awaitingSeekRestart = true
    this._seekTargetTime = next
    this._seekStartedAt = performance.now()
    void window.api?.mpvCommand?.('seek', next)
    this.dispatchEvent(new Event('timeupdate'))
  }

  public get duration(): number { return this._duration }
  public get paused(): boolean { return this._paused }
  public get ended(): boolean { return this._ended }
  public get readyState(): number { return this._readyState }
  public get videoWidth(): number { return this._videoWidth }
  public get videoHeight(): number { return this._videoHeight }
  public get clientWidth(): number { return typeof window !== 'undefined' ? window.innerWidth : 0 }
  public get clientHeight(): number { return typeof window !== 'undefined' ? window.innerHeight : 0 }
  public get error(): { code: number; message: string } | null { return this._error }

  public get volume(): number { return this._volume }
  public set volume(value: number) {
    const clamped = Math.max(0, Math.min(1, Number(value) ?? 1))
    this._volume = clamped
    void window.api?.mpvCommand?.('setVolume', clamped)
  }

  public get muted(): boolean { return this._muted }
  public set muted(value: boolean) {
    this._muted = Boolean(value)
    void window.api?.mpvCommand?.('setMute', this._muted)
  }

  public get playbackRate(): number { return this._playbackRate }
  public set playbackRate(value: number) {
    const clamped = Math.max(0.1, Math.min(5, Number(value) || 1))
    this._playbackRate = clamped
    void window.api?.mpvCommand?.('setSpeed', clamped)
  }

  public get mpvTrackList(): MpvTrackInfo[] { return this._trackList }

  public get mpvStats(): MpvPlaybackStats {
    return {
      hwdec: this._hwdec,
      videoCodec: this._videoCodec,
      audioCodec: this._audioCodec,
      fps: this._fps,
      droppedFrames: this._droppedFrames
    }
  }

  public getVideoPlaybackQuality(): { totalVideoFrames: number; droppedVideoFrames: number } {
    return {
      totalVideoFrames: Math.round(this._totalVideoFrames),
      droppedVideoFrames: this._droppedFrames
    }
  }

  public removeAttribute(name: string): void {
    if (name === 'src') this._src = ''
  }

  public load(): void {
    // Explicit loading is driven via window.api.mpvLoadFile(...)
  }

  public resetForNewFile(filePath: string): void {
    if (this._src === filePath && (this._duration > 0 || this._readyState >= 1)) {
      this._ended = false
      this.dispatchEvent(new Event('loadedmetadata'))
      return
    }
    this._src = filePath
    this._currentTime = 0
    this._duration = 0
    this._paused = false
    this._ended = false
    this._videoWidth = 0
    this._videoHeight = 0
    this._readyState = 0
    this._error = null
    this._trackList = []
    this._totalVideoFrames = 0
    this._lastFrameTickMs = 0
    this._droppedFrames = 0
    this._hwdec = ''
    this._videoCodec = ''
    this._audioCodec = ''
    this._hasEmittedMetadata = false
    this._awaitingSeekRestart = false
    this._seekTargetTime = 0
    this._seekStartedAt = 0
    this._voConfigured = false
    this._pausedForCache = false
    this._coreIdle = true
    this._hasPlaybackStarted = false
    this._lastTimePosUpdatedAt = 0
  }

  public async play(): Promise<void> {
    const wasPaused = this._paused
    this._paused = false
    this._ended = false
    if (wasPaused) {
      this.dispatchEvent(new Event('play'))
    }
    await window.api?.mpvCommand?.('play')
    if (!this._paused && !this._pausedForCache && !this._coreIdle && this._hasPlaybackStarted) {
      this.dispatchEvent(new Event('playing'))
    }
  }

  public pause(): void {
    const wasPaused = this._paused
    this._paused = true
    if (!wasPaused) {
      this.dispatchEvent(new Event('pause'))
    }
    void window.api?.mpvCommand?.('pause')
  }

  public handleMpvEvent(evt: any): void {
    if (!evt || typeof evt !== 'object') return

    if (evt.type === 'win32-chain-bound') {
      this._win32ChainBound = true
      this.dispatchEvent(new Event('mpvsurfaceready'))
      return
    }

    if (evt.type === 'pip-changed') {
      this.dispatchEvent(new CustomEvent('mpvpipchange', {
        detail: {
          active: Boolean(evt.active),
          bounds: evt.bounds || null,
          roundedCorners: Boolean(evt.roundedCorners)
        }
      }))
      return
    }

    if (evt.type === 'property-change') {
      const { name, data } = evt
      switch (name) {
        case 'vo-configured':
          if (data === true) {
            this._voConfigured = true
            this.dispatchEvent(new Event('mpvsurfaceready'))
          }
          break
        case 'time-pos': {
          if (typeof data === 'number' && Number.isFinite(data)) {
            const now = performance.now()
            if (this._awaitingSeekRestart) {
              const elapsed = now - this._seekStartedAt
              const landedNearTarget = Math.abs(data - this._seekTargetTime) <= 2.5
              if (!landedNearTarget && elapsed < 4000) {
                break
              }
              this._awaitingSeekRestart = false
              if (landedNearTarget) {
                this.dispatchEvent(new Event('seeked'))
              }
            }
            const advanced = this._lastTimePosUpdatedAt > 0 && Math.abs(data - this._currentTime) > 0.02
            if (!this._paused && this._lastFrameTickMs > 0) {
              const dtSec = Math.max(0, (now - this._lastFrameTickMs) / 1000)
              const estFps = this._fps > 0 ? this._fps : 24
              this._totalVideoFrames += dtSec * estFps
            }
            this._lastFrameTickMs = now
            this._lastTimePosUpdatedAt = now
            this._currentTime = data
            this.dispatchEvent(new Event('timeupdate'))
            if (advanced && !this._paused && !this._pausedForCache && this._readyState >= 2 && !this._hasPlaybackStarted) {
              this._coreIdle = false
              this._readyState = 4
              this._hasPlaybackStarted = true
              this.dispatchEvent(new Event('canplay'))
              this.dispatchEvent(new Event('playing'))
              this.dispatchEvent(new Event('mpvsurfaceready'))
            }
          }
          break
        }
        case 'duration': {
          if (typeof data === 'number' && Number.isFinite(data) && data > 0) {
            this._duration = data
            this.dispatchEvent(new Event('durationchange'))
            this.maybeEmitLoadedMetadata()
          }
          break
        }
        case 'video-params': {
          if (data && typeof data === 'object') {
            const w = Number(data.dw || data.w || 0)
            const h = Number(data.dh || data.h || 0)
            if (w > 0 && h > 0 && (w !== this._videoWidth || h !== this._videoHeight)) {
              this._videoWidth = w
              this._videoHeight = h
              this.dispatchEvent(new Event('resize'))
              this.maybeEmitLoadedMetadata()
            }
          }
          break
        }
        case 'track-list': {
          if (Array.isArray(data)) {
            this._trackList = data
          }
          break
        }
        case 'pause': {
          const nextPaused = Boolean(data)
          if (nextPaused !== this._paused) {
            this._paused = nextPaused
            this.dispatchEvent(new Event(nextPaused ? 'pause' : 'play'))
            if (!nextPaused) {
              this._lastFrameTickMs = performance.now()
              if (!this._pausedForCache && !this._coreIdle && this._readyState >= 2) {
                this._hasPlaybackStarted = true
                this._readyState = 4
                this.dispatchEvent(new Event('playing'))
              }
            }
          }
          break
        }
        case 'eof-reached': {
          if (data === true && !this._ended) {
            this._ended = true
            this._paused = true
            this.dispatchEvent(new Event('ended'))
          } else if (data === false) {
            this._ended = false
          }
          break
        }
        case 'core-idle': {
          const nextIdle = Boolean(data)
          this._coreIdle = nextIdle
          if (!nextIdle && !this._paused && !this._pausedForCache && this._readyState >= 2) {
            this._readyState = 4
            this._hasPlaybackStarted = true
            this.dispatchEvent(new Event('canplay'))
            this.dispatchEvent(new Event('playing'))
          }
          break
        }
        case 'paused-for-cache': {
          const nextBuffering = Boolean(data)
          this._pausedForCache = nextBuffering
          if (nextBuffering) {
            this.dispatchEvent(new Event('waiting'))
          } else if (!this._paused && !this._coreIdle && this._readyState >= 2) {
            this._readyState = 4
            this._hasPlaybackStarted = true
            this.dispatchEvent(new Event('canplay'))
            this.dispatchEvent(new Event('playing'))
          }
          break
        }
        case 'hwdec-current':
          if (typeof data === 'string') this._hwdec = data
          break
        case 'video-codec':
          if (typeof data === 'string') this._videoCodec = data
          break
        case 'audio-codec-name':
          if (typeof data === 'string') this._audioCodec = data
          break
        case 'estimated-vf-fps':
          if (typeof data === 'number' && Number.isFinite(data)) this._fps = data
          break
        case 'frame-drop-count':
        case 'decoder-frame-drop-count':
          if (typeof data === 'number' && Number.isFinite(data)) {
            this._droppedFrames = Math.max(this._droppedFrames, data)
          }
          break
      }
      return
    }

    if (evt.type === 'file-loaded') {
      if (this._readyState < 2) this._readyState = 2
      this.maybeEmitLoadedMetadata()
      this.dispatchEvent(new Event('loadeddata'))
      this.dispatchEvent(new Event('mpvsurfaceready'))
      if (!this._paused && !this._pausedForCache && !this._coreIdle) {
        this._readyState = 4
        this._hasPlaybackStarted = true
        this.dispatchEvent(new Event('canplay'))
        this.dispatchEvent(new Event('playing'))
      }
      return
    }

    if (evt.type === 'seek') {
      // mpv emits `seek` when the seek begins, not when it finishes.
      return
    }

    if (evt.type === 'playback-restart') {
      if (this._awaitingSeekRestart) {
        this._awaitingSeekRestart = false
        this.dispatchEvent(new Event('seeked'))
      }
      if (!this._paused && !this._pausedForCache) {
        this._coreIdle = false
        this._readyState = 4
        this._hasPlaybackStarted = true
        this.dispatchEvent(new Event('canplay'))
        this.dispatchEvent(new Event('playing'))
      }
      this.dispatchEvent(new Event('mpvsurfaceready'))
      return
    }

    if (evt.type === 'end-file') {
      const reason = evt.data?.reason
      if (reason === 'error') {
        this._error = { code: 4, message: evt.data?.file_error || 'mpv playback failed' }
        this.dispatchEvent(new Event('error'))
      } else if (reason === 'eof' && !this._ended) {
        this._ended = true
        this._paused = true
        this.dispatchEvent(new Event('ended'))
      }
      return
    }

    if (evt.type === 'process-error' || evt.type === 'process-exit') {
      const codeInfo = evt.type === 'process-exit' && evt.code != null ? ` (code ${evt.code})` : ''
      this._error = {
        code: 4,
        message: evt.message || `mpv player exited unexpectedly${codeInfo}`
      }
      this.dispatchEvent(new Event('error'))
    }
  }

  public maybeEmitLoadedMetadata(): void {
    if (this._hasEmittedMetadata) return
    if (this._duration > 0 || (this._videoWidth > 0 && this._videoHeight > 0) || this._readyState >= 1) {
      this._hasEmittedMetadata = true
      if (this._readyState < 1) this._readyState = 1
      if (this._pendingStartSeconds > 0 && this._currentTime < 0.25) {
        this._currentTime = this._pendingStartSeconds
      }
      this.dispatchEvent(new Event('loadedmetadata'))
    }
  }
}
