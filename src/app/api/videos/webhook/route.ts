import { eq } from 'drizzle-orm'
import { headers } from 'next/headers'
import { UTApi } from 'uploadthing/server'
import type {
  VideoAssetCreatedWebhookEvent,
  VideoAssetDeletedWebhookEvent,
  VideoAssetErroredWebhookEvent,
  VideoAssetReadyWebhookEvent,
  VideoAssetTrackReadyWebhookEvent,
} from '@mux/mux-node/resources/webhooks/webhooks'

import { db } from '@/db'
import { mux } from '@/lib/mux'
import { videos } from '@/db/schema'

const SIGNING_SECRET = process.env.MUX_WEBHOOK_SECRET

type WebhookEvent =
  | VideoAssetCreatedWebhookEvent
  | VideoAssetReadyWebhookEvent
  | VideoAssetErroredWebhookEvent
  | VideoAssetTrackReadyWebhookEvent
  | VideoAssetDeletedWebhookEvent

export const POST = async (request: Request) => {
  if (!SIGNING_SECRET) {
    throw new Error("MUX_WEBHOOK_SECRET n'est pas paramétré")
  }

  const headersPayload = await headers()
  const muxSignature = headersPayload.get('mux-signature')

  if (!muxSignature) {
    return new Response('Signature introuvable', { status: 401 })
  }

  const body = await request.text()

  try {
    await mux.webhooks.verifySignature(
      body,
      {
        'mux-signature': muxSignature,
      },
      SIGNING_SECRET,
    )
  } catch {
    return new Response('Signature invalide', { status: 401 })
  }

  const payload = JSON.parse(body)

  switch (payload.type as WebhookEvent['type']) {
    case 'video.asset.created': {
      const data = payload.data as VideoAssetCreatedWebhookEvent['data']

      if (!data.upload_id) {
        return new Response("ID de l'upload introuvable", { status: 400 })
      }

      console.log('Création de la vidéo: ', { uploadId: data.upload_id })

      await db
        .update(videos)
        .set({
          muxAssetId: data.id,
          muxStatus: data.status,
        })
        .where(eq(videos.muxUploadId, data.upload_id))
      break
    }

    case 'video.asset.ready': {
      const data = payload.data as VideoAssetReadyWebhookEvent['data']
      const playbackId = data.playback_ids?.[0]?.id

      if (!data.upload_id) {
        return new Response("ID d'upload introuvable", { status: 400 })
      }

      if (!playbackId) {
        return new Response('Id de lecture introuvable', { status: 400 })
      }

      const tempThumbnailUrl = `https://image.mux.com/${playbackId}/thumbnail.jpg`
      const tempPreviewUrl = `https://image.mux.com/${playbackId}/animated.gif`
      const duration = data.duration ? Math.round(data.duration * 1000) : 0

      const utapi = new UTApi()
      const [uploadedThumbnail, uploadedPreview] =
        await utapi.uploadFilesFromUrl([tempThumbnailUrl, tempPreviewUrl])

      if (!uploadedThumbnail.data || !uploadedPreview.data) {
        return new Response(
          'Echec lors du chargement de la miniature ou de la prévisualisation',
          { status: 500 },
        )
      }

      const { key: thumbnailKey, url: thumbnailUrl } = uploadedThumbnail.data
      const { key: previewKey, url: previewUrl } = uploadedPreview.data

      await db
        .update(videos)
        .set({
          muxStatus: data.status,
          muxPlaybackId: playbackId,
          muxAssetId: data.id,
          thumbnailUrl,
          thumbnailKey,
          previewUrl,
          previewKey,
          duration,
        })
        .where(eq(videos.muxUploadId, data.upload_id))
      break
    }

    case 'video.asset.errored': {
      const data = payload.data as VideoAssetErroredWebhookEvent['data']

      if (!data.upload_id) {
        return new Response("ID d'upload introuvable", { status: 400 })
      }

      await db
        .update(videos)
        .set({
          muxStatus: data.status,
        })
        .where(eq(videos.muxUploadId, data.upload_id))
      break
    }

    case 'video.asset.deleted': {
      const data = payload.data as VideoAssetDeletedWebhookEvent['data']

      if (!data.upload_id) {
        return new Response("ID d'upload introuvable", { status: 400 })
      }

      console.log('Suppression de la vidéo: ', { uploadId: data.upload_id })

      await db.delete(videos).where(eq(videos.muxUploadId, data.upload_id))
      break
    }

    case 'video.asset.track.ready': {
      const data = payload.data as VideoAssetTrackReadyWebhookEvent['data'] & {
        asset_id: string
      }

      const assetId = data.asset_id
      const trackId = data.id
      const status = data.status

      if (!assetId) {
        return new Response("ID de l'asset introuvable", { status: 400 })
      }

      console.log('Track OK')

      await db
        .update(videos)
        .set({
          muxTrackId: trackId,
          muxTrackStatus: status,
        })
        .where(eq(videos.muxAssetId, assetId))
      break
    }
  }

  return new Response('OK', { status: 200 })
}
