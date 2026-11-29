'use client'

import { Suspense, useState, useRef, useEffect } from 'react'
import { SearchIcon, XIcon } from 'lucide-react'
import { useRouter, useSearchParams } from 'next/navigation'

import { APP_URL } from '@/constants'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

interface SearchInputProps {
  autoFocus?: boolean
  onSearch?: () => void
}

export const SearchInput = (props: SearchInputProps) => {
  return (
    <Suspense fallback={<Skeleton className="h-10 w-full" />}>
      <SearchInputSuspense {...props} />
    </Suspense>
  )
}

export const SearchInputSuspense = ({
  autoFocus = false,
  onSearch,
}: SearchInputProps) => {
  const router = useRouter()
  const searchParams = useSearchParams()
  const query = searchParams.get('query') || ''
  const categoryId = searchParams.get('categoryId') || ''

  const [value, setValue] = useState(query)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (autoFocus) {
      inputRef.current?.focus()
    }
  }, [autoFocus])

  const handleSearch = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()

    const url = new URL('/recherche', APP_URL)
    const newQuery = value.trim()

    url.searchParams.set('query', newQuery)

    if (categoryId) {
      url.searchParams.set('categoryId', categoryId)
    }

    if (newQuery === '') {
      url.searchParams.delete('query')
    }

    setValue(newQuery)
    router.push(url.toString())

    onSearch?.()
  }

  return (
    <form className="flex w-full min-w-0 max-w-[600px]" onSubmit={handleSearch}>
      <div className="relative w-full min-w-0">
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          type="text"
          placeholder="Rechercher"
          aria-label="Rechercher"
          className="w-full pl-4 py-2 pr-12 rounded-l-full border focus:outline-none focus:border-blue-500 bg-background"
        />

        {value && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Effacer la recherche"
            onClick={() => setValue('')}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full"
          >
            <XIcon className="text-muted-foreground" />
          </Button>
        )}
      </div>

      <button
        disabled={!value.trim()}
        type="submit"
        aria-label="Lancer la recherche"
        className="shrink-0 px-5 py-2.5 bg-muted border border-l-0 rounded-r-full hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <SearchIcon className="size-5" />
      </button>
    </form>
  )
}
