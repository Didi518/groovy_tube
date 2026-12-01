import { FileQuestionIcon } from 'lucide-react'

import { ResourceNotFound } from '@/components/resource-not-found'

const NotFound = () => (
  <ResourceNotFound
    icon={FileQuestionIcon}
    title="Page introuvable"
    description="La page que vous recherchez n'existe pas ou a été déplacée."
    href="/"
    buttonLabel="Retour à l'accueil"
  />
)

export default NotFound
