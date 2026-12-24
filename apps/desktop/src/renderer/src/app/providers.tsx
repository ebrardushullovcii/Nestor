import { useEffect } from 'react'
import { RouterProvider } from 'react-router-dom'
import { ToastProvider } from '../components/ui/toast'
import { TooltipProvider } from '../components/ui/tooltip'
import { appRouter } from './router'

export function AppProviders() {
  // A clicked interview reminder opens its round; the call popup opens settings.
  useEffect(
    () =>
      window.nestor?.liveAssistant?.onOpenRound?.((target) => {
        if ('settings' in target) {
          void appRouter.navigate(`/live-assistant?settings=${target.settings}`)
          return
        }
        const round = `${target.jobId}:${target.eventId ?? 'waiting'}`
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
