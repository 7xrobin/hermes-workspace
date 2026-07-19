/**
 * AI-OS — POST /api/audio/transcribe
 * Relays recorded audio to Hermes' native STT (local faster-whisper by default).
 */
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { isAuthenticated } from '../../server/auth-middleware'
import { requireJsonContentType } from '../../server/rate-limit'
import {
  transcribeAudio,
  MAX_AUDIO_DATA_URL_CHARS,
} from '../../server/hermes-audio'

export const Route = createFileRoute('/api/audio/transcribe')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!isAuthenticated(request)) {
          return json({ ok: false, error: 'Unauthorized' }, { status: 401 })
        }
        const csrfCheck = requireJsonContentType(request)
        if (csrfCheck) return csrfCheck

        try {
          const body = (await request.json().catch(() => ({}))) as Record<
            string,
            unknown
          >
          const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : ''
          const mimeType =
            typeof body.mimeType === 'string' ? body.mimeType : undefined

          if (!dataUrl.startsWith('data:')) {
            return json(
              { ok: false, error: 'dataUrl must be a data: URL' },
              { status: 400 },
            )
          }
          if (dataUrl.length > MAX_AUDIO_DATA_URL_CHARS) {
            return json(
              { ok: false, error: 'Recording too long' },
              { status: 413 },
            )
          }

          const { transcript } = await transcribeAudio(dataUrl, mimeType)
          return json({ ok: true, transcript })
        } catch (error) {
          return json(
            {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            },
            { status: 500 },
          )
        }
      },
    },
  },
})
