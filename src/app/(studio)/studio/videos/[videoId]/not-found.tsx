import { VideoOffIcon } from 'lucide-react'

import { ResourceNotFound } from '@/components/resource-not-found'

const NotFound = () => (
  <ResourceNotFound
    icon={VideoOffIcon}
    title="Vidéo introuvable"
    description="Cette vidéo n'est pas disponible ou n'est plus accessible depuis votre espace Studio."
    href="/studio"
    buttonLabel="Retour au Studio"
  />
)

export default NotFound
