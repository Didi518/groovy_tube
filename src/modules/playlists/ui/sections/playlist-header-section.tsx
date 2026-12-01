'use client'

import { toast } from 'sonner'
import { Suspense } from 'react'
import { Trash2Icon } from 'lucide-react'
import { useRouter } from 'next/navigation'

import { trpc } from '@/trpc/client'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { SectionErrorBoundary } from '@/components/section-error-boundary'

interface PlaylistHeaderSectionProps {
  playlistId: string
}

export const PlaylistHeaderSection = ({
  playlistId,
}: PlaylistHeaderSectionProps) => {
  return (
    <Suspense fallback={<PlaylistHeaderSectionSkeleton />}>
      <SectionErrorBoundary>
        <PlaylistHeaderSectionSuspense playlistId={playlistId} />
      </SectionErrorBoundary>
    </Suspense>
  )
}

const PlaylistHeaderSectionSkeleton = () => {
  return (
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-6 w-24" />
      <Skeleton className="h-4 w-32" />
    </div>
  )
}

const PlaylistHeaderSectionSuspense = ({
  playlistId,
}: PlaylistHeaderSectionProps) => {
  const router = useRouter()
  const utils = trpc.useUtils()
  const [playlist] = trpc.playlists.getOne.useSuspenseQuery({ id: playlistId })

  const remove = trpc.playlists.remove.useMutation({
    onSuccess: () => {
      toast.success('Playlist supprimée')
      utils.playlists.getMany.invalidate()
      router.push('/playlists')
    },
    onError: () => {
      toast.error('Une erreur est survenue')
    },
  })

  return (
    <div className="flex justify-between items-center">
      <div>
        <h1 className="text-2xl font-bold">{playlist.name}</h1>
        <p className="text-xs text-muted-foreground">Vidéos de la playlist</p>
      </div>
      <Button
        variant="outline"
        size="icon"
        className="rounded-full"
        onClick={() => remove.mutate({ id: playlistId })}
        disabled={remove.isPending}
      >
        <Trash2Icon />
      </Button>
    </div>
  )
}
