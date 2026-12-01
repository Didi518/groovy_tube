import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { notFound } from 'next/navigation'

import { VideoView } from '@/modules/studio/ui/views/video-view'
import { HydrateClient, trpc, getQueryClient } from '@/trpc/server'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ videoId: string }>
}

const Page = async ({ params }: PageProps) => {
  const { videoId } = await params

  if (!z.uuid().safeParse(videoId).success) {
    notFound()
  }

  try {
    await getQueryClient().query({
      queryKey: [
        ['studio', 'getOne'],
        { input: { id: videoId }, type: 'query' },
      ],
      queryFn: () => trpc.studio.getOne({ id: videoId }),
    })
  } catch (error) {
    if (error instanceof TRPCError && error.code === 'NOT_FOUND') {
      notFound()
    }

    throw error
  }

  void trpc.categories.getMany.prefetch()

  return (
    <HydrateClient>
      <VideoView videoId={videoId} />
    </HydrateClient>
  )
}

export default Page
