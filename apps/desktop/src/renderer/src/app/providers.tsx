import { useEffect } from 'react'
import { RouterProvider } from 'react-router-dom'
import { ToastProvider } from '../components/ui/toast'
import { TooltipProvider } from '../components/ui/tooltip'
import { appRouter } from './router'

export function AppProviders() {
  // A clicked interview reminder opens its round; the call popup opens settings, or where to add a CV.
  useEffect(
    () =>
      window.nestor?.liveAssistant?.onOpenRound?.((target) => {
        if ('settings' in target) {
          void appRouter.navigate(`/live-assistant?settings=${target.settings}`)
          return
        }
        if ('cv' in target) {
          void appRouter.navigate('/job-finder/profile?section=files')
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
