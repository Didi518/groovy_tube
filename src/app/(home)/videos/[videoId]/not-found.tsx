import { VideoOffIcon } from 'lucide-react'

import { ResourceNotFound } from '@/components/resource-not-found'

const NotFound = () => (
  <ResourceNotFound
    icon={VideoOffIcon}
    title="Vidéo indisponible"
    description="Cette vidéo n'est pas disponible ou n'est plus accessible."
    href="/"
    buttonLabel="Retour à l'accueil"
  />
)

export default NotFound
