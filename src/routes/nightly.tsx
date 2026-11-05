import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { usePageTitle } from '@/hooks/use-page-title'
import { NightlyScreen } from '@/screens/nightly/nightly-screen'

const searchSchema = z.object({
  date: z.string().optional(),
})

export const Route = createFileRoute('/nightly')({
  ssr: false,
  validateSearch: searchSchema,
  component: NightlyRoute,
})

function NightlyRoute() {
  usePageTitle('Nightly')
  return <NightlyScreen />
}
