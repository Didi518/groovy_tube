import { z } from 'zod'
import { notFound } from 'next/navigation'
import { TRPCError } from '@trpc/server'

import { DEFAULT_LIMIT } from '@/constants'
import { HydrateClient, trpc, getQueryClient } from '@/trpc/server'

import { UserView } from '@/modules/users/ui/views/user-view'

interface PageProps {
  params: Promise<{
    userId: string
  }>
}

const Page = async ({ params }: PageProps) => {
  const { userId } = await params

  if (!z.uuid().safeParse(userId).success) {
    notFound()
  }

  try {
    await getQueryClient().query({
      queryKey: [['users', 'getOne'], { input: { id: userId }, type: 'query' }],
      queryFn: () => trpc.users.getOne({ id: userId }),
    })
  } catch (error) {
    if (error instanceof TRPCError && error.code === 'NOT_FOUND') {
      notFound()
    }

    throw error
  }

  void trpc.videos.getMany.prefetchInfinite({
    userId,
    limit: DEFAULT_LIMIT,
  })

  return (
    <HydrateClient>
      <UserView userId={userId} />
    </HydrateClient>
  )
}

export default Page
