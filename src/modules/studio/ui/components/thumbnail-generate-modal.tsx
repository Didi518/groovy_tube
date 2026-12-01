import { useState } from 'react'
import Image from 'next/image'
import { toast } from 'sonner'
import { Loader2Icon } from 'lucide-react'

import { trpc } from '@/trpc/client'
import { Button } from '@/components/ui/button'
import { ResponsiveModal } from '@/components/responsive-modal'

interface ThumbnailGenerateModalProps {
  videoId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

export const ThumbnailGenerateModal = ({
  videoId,
  open,
  onOpenChange,
}: ThumbnailGenerateModalProps) => {
  const utils = trpc.useUtils()
  const [jobId, setJobId] = useState<string | null>(null)
  const [selectedTime, setSelectedTime] = useState<number | null>(null)

  const generate = trpc.videos.generateThumbnail.useMutation({
    onSuccess: ({ jobId }) => {
      setJobId(jobId)
      setSelectedTime(null)
    },
    onError: (error) => toast.error(error.message),
  })

  const job = trpc.videos.getThumbnailJob.useQuery(
    { id: videoId, jobId: jobId ?? '' },
    {
      enabled: open && !!jobId,
      retry: false,
      refetchOnWindowFocus: false,
      refetchInterval: (query) => {
        if (query.state.status === 'error') return false
        const status = query.state.data?.status
        return !status || status === 'pending' || status === 'processing'
          ? 3000
          : false
      },
    },
  )

  const select = trpc.videos.selectThumbnail.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.studio.getMany.invalidate(),
        utils.studio.getOne.invalidate({ id: videoId }),
        utils.videos.invalidate(),
      ])
      toast.success('Miniature mise à jour')
      setJobId(null)
      setSelectedTime(null)
      onOpenChange(false)
    },
    onError: (error) => toast.error(error.message),
  })

  const status = job.data?.status
  const thumbnails = job.data?.thumbnails ?? []
  const isGenerating =
    generate.isPending ||
    (!!jobId &&
      !job.isError &&
      (!status || status === 'pending' || status === 'processing'))
  const hasFailed =
    status === 'errored' ||
    status === 'cancelled' ||
    (status === 'completed' && thumbnails.length === 0)

  return (
    <ResponsiveModal
      title="Choisir une miniature avec l'IA"
      open={open}
      onOpenChange={onOpenChange}
    >
      <div className="flex flex-col gap-4 p-4">
        <p className="text-sm text-muted-foreground">
          L&apos;IA sélectionne jusqu&apos;à trois images parmi les meilleures
          scènes de votre vidéo.
        </p>

        {isGenerating && (
          <div className="flex items-center justify-center gap-2 py-6 text-sm">
            <Loader2Icon className="size-4 animate-spin" />
            Analyse de la vidéo en cours...
          </div>
        )}

        {jobId && job.isError && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">
              Impossible de récupérer les propositions.
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={job.isFetching}
              onClick={() => job.refetch()}
            >
              Réessayer
            </Button>
          </div>
        )}

        {!jobId && !isGenerating && (
          <Button
            type="button"
            onClick={() => generate.mutate({ id: videoId })}
          >
            Rechercher les meilleures images
          </Button>
        )}

        {jobId && !job.isError && hasFailed && !isGenerating && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">
              Aucune proposition disponible. Vous pouvez relancer une
              génération.
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => generate.mutate({ id: videoId })}
            >
              Relancer la génération
            </Button>
          </div>
        )}

        {!job.isError && status === 'completed' && thumbnails.length > 0 && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {thumbnails.map(
                ({ time, url }, index) =>
                  url && (
                    <button
                      key={`${time}-${index}`}
                      type="button"
                      disabled={select.isPending}
                      aria-pressed={selectedTime === time}
                      onClick={() => setSelectedTime(time)}
                      className={`overflow-hidden rounded-md border text-left ${
                        selectedTime === time ? 'ring-2 ring-primary' : ''
                      }`}
                    >
                      <div className="relative aspect-video">
                        <Image
                          src={url}
                          alt={`Proposition ${index + 1}`}
                          fill
                          sizes="(max-width: 640px) 50vw, 160px"
                          className="object-cover"
                          unoptimized
                        />
                      </div>
                      <span className="block p-2 text-xs">
                        Image {index + 1}
                      </span>
                    </button>
                  ),
              )}
            </div>
            <Button
              type="button"
              disabled={selectedTime === null || select.isPending}
              onClick={() => {
                if (jobId && selectedTime !== null) {
                  select.mutate({ id: videoId, jobId, time: selectedTime })
                }
              }}
            >
              {select.isPending
                ? 'Enregistrement...'
                : 'Utiliser cette miniature'}
            </Button>
          </>
        )}
      </div>
    </ResponsiveModal>
  )
}
