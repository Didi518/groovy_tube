'use client'

import 'media-chrome/lang/fr.js'
import MuxPlayer from '@mux/mux-player-react'

import { THUMBNAIL_FALLBACK } from '../../constants'

interface VideoPlayerProps {
  playbackId?: string | null | undefined
  thumbnailUrl?: string | null | undefined
  autoPlay?: boolean
  onPlay?: () => void
  tokens?: {
    playback: string
    thumbnail: string
    storyboard: string
  }
}

export const VideoPlayerSkeleton = () => {
  return <div className="aspect-video bg-black rounded-xl" />
}

export const VideoPlayer = ({
  playbackId,
  thumbnailUrl,
  autoPlay,
  onPlay,
  tokens,
}: VideoPlayerProps) => {
  return (
    <MuxPlayer
      playbackId={playbackId || ''}
      tokens={tokens}
      poster={thumbnailUrl || (tokens ? undefined : THUMBNAIL_FALLBACK)}
      playerInitTime={0}
      autoPlay={autoPlay}
      className="w-full h-full object-contain"
      accentColor="#FF2056"
      onPlay={onPlay}
    />
  )
}
