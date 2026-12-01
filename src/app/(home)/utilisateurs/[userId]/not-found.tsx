import { UserXIcon } from 'lucide-react'

import { ResourceNotFound } from '@/components/resource-not-found'

const NotFound = () => (
  <ResourceNotFound
    icon={UserXIcon}
    title="Utilisateur introuvable"
    description="Ce profil n'est pas disponible ou n'existe plus."
    href="/"
    buttonLabel="Retour à l'accueil"
  />
)

export default NotFound
