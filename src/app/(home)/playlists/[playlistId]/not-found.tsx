import { ListMusicIcon } from 'lucide-react'

import { ResourceNotFound } from '@/components/resource-not-found'

const NotFound = () => (
  <ResourceNotFound
    icon={ListMusicIcon}
    title="Playlist introuvable"
    description="Cette playlist n'est pas disponible ou n'est plus accessible."
    href="/playlists"
    buttonLabel="Retour à mes playlists"
  />
)

export default NotFound
