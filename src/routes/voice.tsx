import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { VoiceScreen } from '@/screens/voice/voice-screen'

/**
 * `?session=<key>` opens a past talk read-only on the Hermes page. Anything
 * that is not a non-empty string is dropped, so a bad link lands on the
 * current talk instead of an error.
 */
export const voiceSearchSchema = z.object({
  session: z.string().trim().min(1).optional().catch(undefined),
})

export type VoiceSearch = z.infer<typeof voiceSearchSchema>

export const Route = createFileRoute('/voice')({
  ssr: false,
  validateSearch: voiceSearchSchema,
  component: VoiceScreen,
})
