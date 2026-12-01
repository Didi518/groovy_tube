'use client'

import { Suspense } from 'react'

import { trpc } from '@/trpc/client'
import { Separator } from '@/components/ui/separator'
import { SectionErrorBoundary } from '@/components/section-error-boundary'

import {
  UserPageInfo,
  UserPageInfoSkeleton,
} from '../components/user-page-info'
import {
  UserPageBanner,
  UserPageBannerSkeleton,
} from '../components/user-page-banner'

interface UserSectionProps {
  userId: string
}

export const UserSection = (props: UserSectionProps) => {
  return (
    <Suspense fallback={<UserSectionSkeleton />}>
      <SectionErrorBoundary>
        <UserSectionSuspense {...props} />
      </SectionErrorBoundary>
    </Suspense>
  )
}

const UserSectionSkeleton = () => {
  return (
    <div className="flex flex-col">
      <UserPageBannerSkeleton />
      <UserPageInfoSkeleton />
      <Separator />
    </div>
  )
}

const UserSectionSuspense = ({ userId }: UserSectionProps) => {
  const [user] = trpc.users.getOne.useSuspenseQuery({ id: userId })

  return (
    <div className="flex flex-col">
      <UserPageBanner user={user} />
      <UserPageInfo user={user} />
      <Separator />
    </div>
  )
}
