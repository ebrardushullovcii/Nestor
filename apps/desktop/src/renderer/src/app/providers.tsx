import { useEffect } from 'react'
import { RouterProvider } from 'react-router-dom'
import { ToastProvider } from '../components/ui/toast'
import { TooltipProvider } from '../components/ui/tooltip'
import { appRouter } from './router'

export function AppProviders() {
  // A clicked interview reminder opens its round in Live Assistant.
  useEffect(
    () =>
      window.nestor?.liveAssistant?.onOpenRound?.(({ jobId, eventId }) => {
        const round = `${jobId}:${eventId ?? 'waiting'}`
        void appRouter.navigate(`/live-assistant?round=${encodeURIComponent(round)}`)
      }),
    [],
  )
  return (
    <TooltipProvider delayDuration={300} skipDelayDuration={120}>
      <ToastProvider>
        <RouterProvider router={appRouter} />
      </ToastProvider>
    </TooltipProvider>
  )
}
