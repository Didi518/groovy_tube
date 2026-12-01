import 'server-only'

import { mux } from '@/lib/mux'

export async function getMuxPlaybackTokens(playbackId: string | null) {
  if (!playbackId) return undefined

  const expiration = '1h'

  const [playback, thumbnail, storyboard] = await Promise.all([
    mux.jwt.signPlaybackId(playbackId, {
      type: 'video',
      expiration,
    }),
    mux.jwt.signPlaybackId(playbackId, {
      type: 'thumbnail',
      expiration,
    }),
    mux.jwt.signPlaybackId(playbackId, {
      type: 'storyboard',
      expiration,
    }),
  ])

  return { playback, thumbnail, storyboard }
}

export async function signMuxImageUrl(url: string | null) {
  if (!url) return null

  const match = url.match(
    /^https:\/\/image\.mux\.com\/([a-zA-Z0-9_-]+)\/(thumbnail\.jpg|animated\.gif)(?:\?time=(\d+(?:\.\d+)?))?$/,
  )

  if (!match) return url

  const [, playbackId, resource, time] = match

  const token = await mux.jwt.signPlaybackId(playbackId, {
    type: resource === 'animated.gif' ? 'gif' : 'thumbnail',
    expiration: '1h',
    ...(time !== undefined ? { params: { time } } : {}),
  })

  return `https://image.mux.com/${playbackId}/${resource}?token=${token}`
}

export async function signMuxImages<
  T extends {
    thumbnailUrl: string | null
    previewUrl: string | null
  },
>(video: T) {
  const [thumbnailUrl, previewUrl] = await Promise.all([
    signMuxImageUrl(video.thumbnailUrl),
    signMuxImageUrl(video.previewUrl),
  ])

  return {
    ...video,
    thumbnailUrl,
    previewUrl,
  }
}
