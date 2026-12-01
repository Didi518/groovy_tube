'use client'

import { useState } from 'react'
import { SearchIcon, ChevronLeftIcon } from 'lucide-react'

import Link from 'next/link'
import Image from 'next/image'

import { Button } from '@/components/ui/button'
import { ThemeToggle } from '@/components/theme-toggle'
import { SidebarTrigger } from '@/components/ui/sidebar'

import { AuthButton } from '@/modules/auth/ui/components/auth-button'

import { SearchInput } from './search-input'

export const HomeNavbar = () => {
  const [isSearchOpen, setIsSearchOpen] = useState(false)

  return (
    <nav className="fixed top-0 left-0 right-0 h-16 bg-background flex items-center px-2 pr-5 z-50">
      <div className="flex items-center gap-4 w-full">
        {/* Sidebar & Logo */}
        <div
          className={`items-center shrink-0 ${
            isSearchOpen ? 'hidden md:flex' : 'flex'
          }`}
        >
          <SidebarTrigger />
          <Link prefetch href="/" className="hidden md:block">
            <div className="p-4 flex items-center gap-1">
              <Image src="/logo.svg" height={32} width={32} alt="Logo" />
              <p className="text-xl font-semibold tracking-tight">GroovyTube</p>
            </div>
          </Link>
        </div>

        {/* Searchbar */}
        <div
          className={`flex-1 min-w-0 items-center justify-center gap-2 max-w-[720px] mx-auto ${
            isSearchOpen ? 'flex' : 'hidden md:flex'
          }`}
        >
          {isSearchOpen && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Fermer la recherche"
              onClick={() => setIsSearchOpen(false)}
              className="md:hidden shrink-0 rounded-full"
            >
              <ChevronLeftIcon className="size-6" />
            </Button>
          )}

          <SearchInput
            autoFocus={isSearchOpen}
            onSearch={() => setIsSearchOpen(false)}
          />
        </div>

        {/* Mobile Search & Auth */}
        <div
          className={`shrink-0 items-center gap-4 ml-auto md:ml-0 ${
            isSearchOpen ? 'hidden md:flex' : 'flex'
          }`}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Ouvrir la recherche"
            onClick={() => setIsSearchOpen(true)}
            className="md:hidden rounded-full"
          >
            <SearchIcon className="size-5" />
          </Button>

          <ThemeToggle />
          <AuthButton />
        </div>
      </div>
    </nav>
  )
}
