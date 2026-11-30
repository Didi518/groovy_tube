import { headers } from 'next/headers'
import { and, eq, isNull, or, sql } from 'drizzle-orm'
import type {
  VideoAssetCreatedWebhookEvent,
  VideoAssetDeletedWebhookEvent,
  VideoAssetErroredWebhookEvent,
  VideoAssetReadyWebhookEvent,
  VideoAssetTrackReadyWebhookEvent,
  VideoUploadCancelledWebhookEvent,
} from '@mux/ts/resources/webhooks/webhooks'

import { db } from '@/db'
import { mux } from '@/lib/mux'
import { videos } from '@/db/schema'
import { syncMuxAssetSlot } from '@/lib/mux-quota'
import {
  finalizeDeletedMuxAsset,
  finalizeInactiveMuxUpload,
} from '@/lib/mux-lifecycle'

const SIGNING_SECRET = process.env.MUX_WEBHOOK_SECRET

type WebhookEvent =
  | VideoAssetCreatedWebhookEvent
  | VideoAssetReadyWebhookEvent
  | VideoAssetErroredWebhookEvent
  | VideoAssetTrackReadyWebhookEvent
  | VideoAssetDeletedWebhookEvent
  | VideoUploadCancelledWebhookEvent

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

      const slot = await syncMuxAssetSlot(data)

      if (!slot) {
        console.warn('Mux asset without matching slot', {
          assetId: data.id,
        })
        break
      }

      await db
        .update(videos)
        .set({
          muxAssetId: data.id,
          muxUploadId: slot.muxUploadId,
          muxStatus: sql`
        CASE
          WHEN ${videos.muxStatus} IN ('ready', 'errored')
          THEN ${videos.muxStatus}
          ELSE ${data.status}
        END
      `,
          updatedAt: new Date(),
        })
        .where(eq(videos.id, slot.videoId))

      break
    }

    case 'video.asset.ready': {
      const data = payload.data as VideoAssetReadyWebhookEvent['data']
      const playbackId = data.playback_ids?.[0]?.id

      const slot = await syncMuxAssetSlot(data)

      if (!slot) {
        console.warn('Ready Mux asset without matching slot', {
          assetId: data.id,
        })
        break
      }

      if (!playbackId) {
        return new Response('Id de lecture introuvable', {
          status: 400,
        })
      }

      const thumbnailUrl = `https://image.mux.com/${playbackId}/thumbnail.jpg`

      const previewUrl = `https://image.mux.com/${playbackId}/animated.gif`

      const duration = data.duration ? Math.round(data.duration * 1000) : 0

      await db
        .update(videos)
        .set({
          muxStatus: data.status,
          muxPlaybackId: playbackId,
          muxAssetId: data.id,
          muxUploadId: slot.muxUploadId,
          thumbnailUrl: sql<string>`
        COALESCE(${videos.thumbnailUrl}, ${thumbnailUrl})
      `,
          previewUrl: sql<string>`
        COALESCE(${videos.previewUrl}, ${previewUrl})
      `,
          duration,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(videos.id, slot.videoId),
            or(isNull(videos.muxAssetId), eq(videos.muxAssetId, data.id)),
          ),
        )

      break
    }

    case 'video.asset.errored': {
      const data = payload.data as VideoAssetErroredWebhookEvent['data']

      const slot = await syncMuxAssetSlot(data)

      if (!slot) {
        console.warn('Errored Mux asset without matching slot', {
          assetId: data.id,
        })
        break
      }

      await db
        .update(videos)
        .set({
          muxAssetId: data.id,
          muxUploadId: slot.muxUploadId,
          muxStatus: data.status,
          updatedAt: new Date(),
        })
        .where(eq(videos.id, slot.videoId))

      break
    }

    case 'video.asset.deleted': {
      const data = payload.data as VideoAssetDeletedWebhookEvent['data']

      await finalizeDeletedMuxAsset(data.id)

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

    case 'video.upload.cancelled': {
      const data = payload.data as VideoUploadCancelledWebhookEvent['data']

      if (data.status === 'cancelled' && !data.asset_id) {
        await finalizeInactiveMuxUpload(data.id)
      }

      break
    }
  }

  return new Response('OK', { status: 200 })
}
