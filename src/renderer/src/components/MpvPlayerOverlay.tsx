import React, { useEffect, useLayoutEffect, useState } from 'react'
import { Video } from '../types'
import VideoPlayer from './VideoPlayer'

/**
 * Root wrapper rendered inside the transparent mpv overlay BrowserWindow (?player=mpv).
 * Fetches the initial Video payload from main process and listens for seamless swaps.
 */
const MpvPlayerOverlay: React.FC = () => {
  const [video, setVideo] = useState<Video | null>(null)
  const [streamId, setStreamId] = useState<string | null>(null)

  useLayoutEffect(() => {
    document.documentElement.style.background = 'transparent'
    document.body.style.background = 'transparent'
    const root = document.getElementById('root')
    if (root) root.style.background = 'transparent'
  }, [])

  useEffect(() => {
    let mounted = true
    window.api.getMpvInitialVideo().then((initial) => {
      if (mounted && initial) {
        setVideo(initial)
        setStreamId(initial.streamSourceId || null)
      }
    }).catch(() => {})

    const unsubLoad = window.api.onMpvLoadVideo((nextVideo) => {
      if (nextVideo) {
        setVideo(nextVideo)
        setStreamId(nextVideo.streamSourceId || null)
      } else {
        setVideo(null)
        setStreamId(null)
      }
    })

    return () => {
      mounted = false
      unsubLoad()
    }
  }, [])

  if (!video) return <div className="fixed inset-0 bg-transparent" />

  return (
    <VideoPlayer
      video={video}
      engine="mpv"
      onClose={() => {
        void window.api.closeMpvPlayer({ streamId })
      }}
      onStreamChange={(nextStreamId) => {
        setStreamId(nextStreamId)
        void window.api.mpvSyncStreamId(nextStreamId)
      }}
    />
  )
}

export default MpvPlayerOverlay
