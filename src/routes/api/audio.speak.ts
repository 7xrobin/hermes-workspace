/**
 * AI-OS — POST /api/audio/speak
 * Synthesizes a reply through Hermes' TTS chain (Edge TTS by default) and
 * returns it as a base64 data URL for the browser to play.
 */
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { isAuthenticated } from '../../server/auth-middleware'
import { requireJsonContentType } from '../../server/rate-limit'
import { speakText } from '../../server/hermes-audio'

export const Route = createFileRoute('/api/audio/speak')({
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
          const text = typeof body.text === 'string' ? body.text.trim() : ''
          if (!text) {
            return json({ ok: false, error: 'text is required' }, { status: 400 })
          }

          const { audioDataUrl } = await speakText(text)
          return json({ ok: true, audioDataUrl })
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
