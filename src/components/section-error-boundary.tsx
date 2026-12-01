'use client'

import type { ReactNode } from 'react'
import { CircleAlertIcon } from 'lucide-react'
import { ErrorBoundary } from 'react-error-boundary'
import { QueryErrorResetBoundary } from '@tanstack/react-query'

import { Button } from '@/components/ui/button'

interface SectionErrorBoundaryProps {
  children: ReactNode
}

export const SectionErrorBoundary = ({
  children,
}: SectionErrorBoundaryProps) => {
  return (
    <QueryErrorResetBoundary>
      {({ reset }) => (
        <ErrorBoundary
          onReset={reset}
          fallbackRender={({ resetErrorBoundary }) => (
            <div className="flex flex-col items-center justify-center gap-3 px-4 py-8 text-center">
              <div className="rounded-full bg-muted p-3">
                <CircleAlertIcon className="size-6 text-muted-foreground" />
              </div>

              <h2 className="text-sm font-semibold">Une erreur est survenue</h2>

              <p className="text-sm text-muted-foreground">
                Impossible de charger ce contenu.
              </p>

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-full"
                onClick={() => resetErrorBoundary()}
              >
                Réessayer
              </Button>
            </div>
          )}
        >
          {children}
        </ErrorBoundary>
      )}
    </QueryErrorResetBoundary>
  )
}
