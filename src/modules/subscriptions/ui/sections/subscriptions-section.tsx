'use client'

import Link from 'next/link'
import { toast } from 'sonner'
import { Suspense } from 'react'

import { trpc } from '@/trpc/client'
import { DEFAULT_LIMIT } from '@/constants'
import { InfiniteScroll } from '@/components/infinite-scroll'
import { SectionErrorBoundary } from '@/components/section-error-boundary'

import {
  SubscriptionItem,
  SubscriptionItemSkeleton,
} from '../components/subscription-item'

export const SubscriptionsSection = () => {
  return (
    <Suspense fallback={<SubscriptionsSectionSkeleton />}>
      <SectionErrorBoundary>
        <SubscriptionsSectionSuspense />
      </SectionErrorBoundary>
    </Suspense>
  )
}

const SubscriptionsSectionSkeleton = () => {
  return (
    <div className="flex flex-col gap-4">
      {Array.from({ length: 8 }).map((_, index) => (
        <SubscriptionItemSkeleton key={index} />
      ))}
    </div>
  )
}

const SubscriptionsSectionSuspense = () => {
  const utils = trpc.useUtils()
  const [subscriptions, query] =
    trpc.subscriptions.getMany.useSuspenseInfiniteQuery(
      {
        limit: DEFAULT_LIMIT,
      },
      {
        getNextPageParam: (lastPage) => lastPage.nextCursor,
      },
    )

  const unsubscribe = trpc.subscriptions.remove.useMutation({
    onSuccess: (data) => {
      toast.success('Désabonné')
      utils.subscriptions.getMany.invalidate()
      utils.videos.getManySubscribed.invalidate()
      utils.users.getOne.invalidate({ id: data.creatorId })
    },

    onError() {
      toast.error('Une erreur est survenue')
    },
  })

  return (
    <div>
      <div className="flex flex-col gap-4">
        {subscriptions.pages
          .flatMap((page) => page.items)
          .map((subscription) => (
            <Link
              prefetch
              key={subscription.creatorId}
              href={`/utilisateurs/${subscription.user.id}`}
            >
              <SubscriptionItem
                name={subscription.user.name}
                imageUrl={subscription.user.imageUrl}
                subscriberCount={subscription.user.subscriberCount}
                onUnsubscribe={() => {
                  unsubscribe.mutate({
                    userId: subscription.creatorId,
                  })
                }}
                disabled={unsubscribe.isPending}
              />
            </Link>
          ))}
      </div>
      <InfiniteScroll
        isEmpty={subscriptions.pages.every((page) => page.items.length === 0)}
        emptyMessage="Vous n'avez encore aucun abonnement."
        hasNextPage={query.hasNextPage}
        isFetchingNextPage={query.isFetchingNextPage}
        fetchNextPage={query.fetchNextPage}
      />
    </div>
  )
}
