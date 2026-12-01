'use client'

import { Suspense } from 'react'
import { useAuth } from '@clerk/nextjs'

import { cn } from '@/lib/utils'
import { trpc } from '@/trpc/client'

import { VideoBanner } from '../components/video-banner'
import { SectionErrorBoundary } from '@/components/section-error-boundary'
import { VideoPlayer, VideoPlayerSkeleton } from '../components/video-player'
import { VideoTopRow, VideoTopRowSkeleton } from '../components/video-top-row'

interface VideoSectionProps {
  videoId: string
}

export const VideoSection = ({ videoId }: VideoSectionProps) => {
  return (
    <Suspense fallback={<VideoSectionSkeleton />}>
      <SectionErrorBoundary>
        <VideoSectionSuspense videoId={videoId} />
      </SectionErrorBoundary>
    </Suspense>
  )
}

const VideoSectionSkeleton = () => {
  return (
    <>
      <VideoPlayerSkeleton />
      <VideoTopRowSkeleton />
    </>
  )
}

const VideoSectionSuspense = ({ videoId }: VideoSectionProps) => {
  const { isSignedIn, isLoaded, userId } = useAuth()
  const utils = trpc.useUtils()

  const [video] = trpc.videos.getOne.useSuspenseQuery({
    id: videoId,
  })

  const playback = trpc.videos.getPlayback.useQuery(
    {
      id: videoId,
      playbackId: video.muxPlaybackId ?? '',
      viewerId: userId ?? null,
    },
    {
      enabled: isLoaded && !!video.muxPlaybackId,
      staleTime: Infinity,
      gcTime: 0,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: 'always',
      throwOnError: true,
    },
  )

  const createView = trpc.videoViews.create.useMutation({
    onSuccess: () => {
      utils.videos.getOne.invalidate({ id: videoId })
    },
  })

  const handlePlay = () => {
    if (!isSignedIn) return

    createView.mutate({ videoId })
  }

  return (
    <>
      <div
        className={cn(
          'aspect-video bg-black rounded-xl overflow-hidden relative',
          video.muxStatus !== 'ready' && 'rounded-b-none',
        )}
      >
        {video.muxPlaybackId && !playback.data ? (
          <VideoPlayerSkeleton />
        ) : (
          <VideoPlayer
            autoPlay
            onPlay={handlePlay}
            playbackId={playback.data?.playbackId}
            thumbnailUrl={playback.data?.thumbnailUrl ?? video.thumbnailUrl}
            tokens={playback.data?.tokens}
          />
        )}
      </div>
      <VideoBanner status={video.muxStatus} />
      <VideoTopRow video={video} />
    </>
  )
}
