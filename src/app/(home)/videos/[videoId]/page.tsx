import { z } from 'zod'
import { notFound } from 'next/navigation'

import { TRPCError } from '@trpc/server'
import { getQueryClient, HydrateClient, trpc } from '@/trpc/server'

import { DEFAULT_LIMIT } from '@/constants'
import { VideoView } from '@/modules/videos/ui/views/video-view'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{
    videoId: string
  }>
}

const Page = async ({ params }: PageProps) => {
  const { videoId } = await params

  if (!z.uuid().safeParse(videoId).success) {
    notFound()
  }

  try {
    await getQueryClient().query({
      queryKey: [
        ['videos', 'getOne'],
        { input: { id: videoId }, type: 'query' },
      ],
      queryFn: () => trpc.videos.getOne({ id: videoId }),
    })
  } catch (error) {
    if (error instanceof TRPCError && error.code === 'NOT_FOUND') {
      notFound()
    }

    throw error
  }
  void trpc.comments.getMany.prefetchInfinite({
    videoId,
    limit: DEFAULT_LIMIT,
  })
  void trpc.suggestions.getMany.prefetchInfinite({
    videoId,
    limit: DEFAULT_LIMIT,
  })

  return (
    <HydrateClient>
      <VideoView videoId={videoId} />
    </HydrateClient>
  )
}

export default Page
