import { RouterProvider } from 'react-router-dom'
import { ToastProvider } from '../components/ui/toast'
import { TooltipProvider } from '../components/ui/tooltip'
import { appRouter } from './router'

export function AppProviders() {
  return (
    <TooltipProvider delayDuration={300} skipDelayDuration={120}>
      <ToastProvider>
        <RouterProvider router={appRouter} />
      </ToastProvider>
    </TooltipProvider>
  )
}
