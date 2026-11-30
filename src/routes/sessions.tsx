import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { usePageTitle } from '@/hooks/use-page-title'
import { SessionsScreen } from '@/screens/sessions/sessions-screen'

const searchSchema = z.object({
  session: z.string().optional(),
  day: z.string().optional(),
})

export const Route = createFileRoute('/sessions')({
  ssr: false,
  validateSearch: searchSchema,
  component: SessionsRoute,
})

function SessionsRoute() {
  usePageTitle('Sessions')
  return <SessionsScreen />
}
