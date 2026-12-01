import { z } from 'zod'
import { notFound } from 'next/navigation'
import { TRPCError } from '@trpc/server'

import { DEFAULT_LIMIT } from '@/constants'
import { HydrateClient, trpc, getQueryClient } from '@/trpc/server'

import { VideosView } from '@/modules/playlists/ui/views/videos-view'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ playlistId: string }>
}

const Page = async ({ params }: PageProps) => {
  const { playlistId } = await params

  if (!z.uuid().safeParse(playlistId).success) {
    notFound()
  }

  try {
    await getQueryClient().query({
      queryKey: [
        ['playlists', 'getOne'],
        { input: { id: playlistId }, type: 'query' },
      ],
      queryFn: () => trpc.playlists.getOne({ id: playlistId }),
    })
  } catch (error) {
    if (error instanceof TRPCError && error.code === 'NOT_FOUND') {
      notFound()
    }

    throw error
  }

  void trpc.playlists.getVideos.prefetchInfinite({
    playlistId,
    limit: DEFAULT_LIMIT,
  })

  return (
    <HydrateClient>
      <VideosView playlistId={playlistId} />
    </HydrateClient>
  )
}

export default Page
