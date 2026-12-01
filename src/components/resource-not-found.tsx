import Link from 'next/link'
import type { LucideIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'

interface ResourceNotFoundProps {
  icon: LucideIcon
  title: string
  description: string
  href: string
  buttonLabel: string
}

export const ResourceNotFound = ({
  icon: Icon,
  title,
  description,
  href,
  buttonLabel,
}: ResourceNotFoundProps) => {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4 text-center">
      <div className="rounded-full bg-muted p-5">
        <Icon className="size-8 text-muted-foreground" />
      </div>

      <h1 className="text-xl font-semibold">{title}</h1>

      <p className="max-w-sm text-sm text-muted-foreground">{description}</p>

      <Button asChild className="rounded-full">
        <Link href={href}>{buttonLabel}</Link>
      </Button>
    </div>
  )
}
