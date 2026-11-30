import React, { useEffect, useRef } from 'react'
import { resolveSubtitleCue, type SubCue } from '../../utils/subtitleSync'

export type SubtitleStyle = 'default' | 'clean' | 'ott'

export const SUBTITLE_STYLE_KEY = 'mycinema_subtitle_style'
export const SUBTITLE_FONT_SIZE_KEY = 'mycinema_subtitle_font_size'
export const SUBTITLE_POSITION_KEY = 'mycinema_subtitle_position'

export interface SubtitleOverlayProps {
  videoRef: React.RefObject<HTMLVideoElement>
  activeSubKey: string | null
  subtitleCuesRef: React.MutableRefObject<SubCue[]>
  subtitleOffsetMs: number
  subtitleBottom: string
  subtitleLoading: boolean
  subtitleStyle?: SubtitleStyle
  subtitleFontSize?: number
  subtitlePositionOffset?: number
  compact?: boolean
}

export const SubtitleOverlay: React.FC<SubtitleOverlayProps> = ({
  videoRef,
  activeSubKey,
  subtitleCuesRef,
  subtitleOffsetMs,
  subtitleBottom,
  subtitleLoading,
  subtitleStyle = 'default',
  subtitleFontSize = 24,
  subtitlePositionOffset = 0,
  compact = false,
}) => {
  const subtitleDivRef = useRef<HTMLDivElement>(null)
  const activeSubtitleCueIndexRef = useRef<number>(-1)
  const rafRef = useRef<number>()

  const renderSubtitleAtTime = (playbackTime: number) => {
    if (!subtitleDivRef.current || activeSubKey === null) return

    const { cue, index } = resolveSubtitleCue(
      subtitleCuesRef.current,
      playbackTime,
      subtitleOffsetMs,
      activeSubtitleCueIndexRef.current
    )

    activeSubtitleCueIndexRef.current = index

    const nextText = cue ? cue.text : ''
    if (subtitleDivRef.current.textContent !== nextText) {
      subtitleDivRef.current.textContent = nextText
      subtitleDivRef.current.style.display = nextText ? 'block' : 'none'
    }
  }

  // Handle RAF loop & media events
  useEffect(() => {
    if (activeSubKey === null) {
      if (subtitleDivRef.current) {
        subtitleDivRef.current.textContent = ''
        subtitleDivRef.current.style.display = 'none'
      }
      return
    }

    const videoEl = videoRef.current

    const renderLoop = () => {
      if (videoEl) {
        renderSubtitleAtTime(videoEl.currentTime)
        if (!videoEl.paused) {
          rafRef.current = requestAnimationFrame(renderLoop)
        }
      }
    }

    const startLoop = () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(renderLoop)
    }

    const handleTimeUpdate = () => {
      if (videoEl) renderSubtitleAtTime(videoEl.currentTime)
    }

    if (videoEl) {
      videoEl.addEventListener('play', startLoop)
      videoEl.addEventListener('timeupdate', handleTimeUpdate)
      videoEl.addEventListener('seeked', handleTimeUpdate)
      if (!videoEl.paused) startLoop()
      else renderSubtitleAtTime(videoEl.currentTime)
    }

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      if (videoEl) {
        videoEl.removeEventListener('play', startLoop)
        videoEl.removeEventListener('timeupdate', handleTimeUpdate)
        videoEl.removeEventListener('seeked', handleTimeUpdate)
      }
    }
  }, [activeSubKey, subtitleOffsetMs])

  // Clear cue index when track changes, or offset changes, or loading finishes
  useEffect(() => {
    activeSubtitleCueIndexRef.current = -1
    if (videoRef.current) {
       renderSubtitleAtTime(videoRef.current.currentTime)
    }
  }, [activeSubKey, subtitleOffsetMs, subtitleLoading])

  const baseBottom = parseInt(subtitleBottom, 10)
  const adjustedBottom = compact ? subtitleBottom : `${baseBottom + subtitlePositionOffset}px`
  const userScale = Math.min(1.25, Math.max(0.8, subtitleFontSize / 24))
  const resolvedFontSize = compact
    ? `clamp(${Math.max(9, Math.round(10 * userScale))}px, ${(3.2 * userScale).toFixed(2)}cqi, ${Math.round(15 * userScale)}px)`
    : `${subtitleFontSize}px`

  const styleMap: Record<SubtitleStyle, React.CSSProperties> = {
    default: {
      fontWeight: 600,
      color: 'white',
      backgroundColor: compact ? 'rgba(0, 0, 0, 0.72)' : 'rgba(0, 0, 0, 0.65)',
      padding: compact ? '2px 8px' : '6px 22px',
      borderRadius: compact ? '6px' : '12px',
      backdropFilter: compact ? 'none' : 'blur(8px)',
      border: '1px solid rgba(255, 255, 255, 0.1)',
      textShadow: compact ? '0px 1px 2px rgba(0,0,0,0.6)' : '0px 2px 4px rgba(0,0,0,0.5)',
    },
    clean: {
      fontWeight: 600,
      color: 'white',
      background: 'none',
      padding: '0px',
      borderRadius: '0px',
      border: 'none',
      textShadow: compact
        ? '0px 1px 3px rgba(0,0,0,0.85), 0px 0px 2px rgba(0,0,0,0.9)'
        : '0px 1px 3px rgba(0,0,0,0.6)',
      backdropFilter: 'none',
    },
    ott: {
      fontWeight: compact ? 500 : 400,
      color: 'white',
      backgroundColor: compact ? 'rgba(0, 0, 0, 0.78)' : 'rgba(0, 0, 0, 0.75)',
      padding: compact ? '1px 6px' : '2px 10px',
      borderRadius: compact ? '3px' : '4px',
      border: 'none',
      textShadow: 'none',
      backdropFilter: 'none',
    },
  }

  const dynamicStyle: React.CSSProperties = {
    bottom: adjustedBottom,
    fontSize: resolvedFontSize,
    textAlign: 'center',
    maxWidth: compact ? '92%' : '85%',
    lineHeight: compact ? 1.25 : 1.4,
    whiteSpace: 'pre-line',
    display: 'none',
    ...styleMap[subtitleStyle],
  }

  return (
    <div
      ref={subtitleDivRef}
      className="absolute left-1/2 -translate-x-1/2 pointer-events-none z-30 transition-[bottom] duration-300"
      style={dynamicStyle}
    />
  )
}
