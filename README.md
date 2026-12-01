# 🎥 GroovyTube

> Une plateforme vidéo full-stack inspirée de YouTube, développée avec Next.js 15, TypeScript, tRPC et Drizzle ORM, avec une gestion maîtrisée des ressources cloud.

[![Next.js](https://img.shields.io/badge/Next.js-15-black?style=for-the-badge&logo=next.js&logoColor=white)](https://nextjs.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-blue?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind-3.4-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white)](https://tailwindcss.com/)
[![tRPC](https://img.shields.io/badge/tRPC-11-2596BE?style=for-the-badge&logo=trpc&logoColor=white)](https://trpc.io/)
[![Drizzle ORM](https://img.shields.io/badge/Drizzle-ORM-C5F74F?style=for-the-badge&logo=drizzle&logoColor=black)](https://orm.drizzle.team/)
[![Clerk](https://img.shields.io/badge/Clerk-Auth-6C47FF?style=for-the-badge&logo=clerk&logoColor=white)](https://clerk.com/)
[![Mux](https://img.shields.io/badge/Mux-Video-000000?style=for-the-badge&logo=mux&logoColor=white)](https://mux.com/)

---

## 🌟 Présentation du Projet

**GroovyTube** est un clone de YouTube riche en fonctionnalités, conçu pour reproduire l'expérience utilisateur de la plateforme de streaming tout en mettant en œuvre une architecture robuste, sécurisée et optimisée pour la gestion des quotas et des ressources cloud.

---

## 🚀 Fonctionnalités Clés & Spécifications Techniques

### 👤 1. Authentification & Gestion des Profils (Clerk)

- Authentification sécurisée intégrée via **Clerk**.
- Synchronisation automatique des utilisateurs en base de données par webhooks.
- Gestion des abonnements aux chaînes, avatars et pages de profil avec vidéos publiques.

### 🎬 2. Gestion & streaming vidéo (Mux & UploadThing)

- **Upload direct et sécurisé** de vidéos via l'interface du Studio.
- **Sécurité et accès privé :** URLs de lecture et images Mux signées par JWT temporaires. Accès aux vidéos privées réservé à leur propriétaire ; contrôles de propriété et de compte actif côté serveur.
- **Mux Robots :** génération à la demande de titres et descriptions en français et sélection intelligente de miniatures extraites de la vidéo. Jobs asynchrones, polling tRPC et vérification de leur appartenance à la vidéo.
- **Miniatures :** upload personnalisé via UploadThing, sélection assistée par IA et restauration de la miniature Mux par défaut.
- **Lecteur vidéo :** streaming adaptatif avec Mux Player et sous-titres générés automatiquement par Mux.
- **Gestion du Cycle de Vie et Quotas :**
  - Capacité globale stricte de **10 slots vidéo** en simultané.
  - Quota global partagé de **5 demandes de jobs IA par fenêtre glissante de 24 heures**, contrôlé par Upstash Redis et Ratelimit.
  - Réservation et libération des slots, gestion des uploads interrompus, réconciliation des assets et nettoyage des anciennes miniatures UploadThing.
  - Maintenance des vidéos et des suppressions de comptes via `/api/maintenance`, protégée par un secret. Planification quotidienne à 03:00 UTC dans `vercel.json`.
  - Feature flags serveur pour activer ou désactiver les uploads, les fonctionnalités IA et la maintenance.

### 💬 3. Social & Interactions

- **Commentaires et réponses** à un niveau, avec suppression de ses propres commentaires.
- **Réactions (Likes/Dislikes)** sur les vidéos ainsi que sur les commentaires.
- **Système de playlists complet** : Création, gestion, historique de visionnage, vidéos aimées et playlists personnalisées.

### 🔍 4. Recherche, Navigation & Performance UI

- Barre de recherche globale et filtrage dynamique par catégories.
- Pages tendances, flux des abonnements et suggestions vidéo.
- **Pagination basée sur les curseurs** (_cursor-based pagination_) avec défilement infini automatique et manuel.
- **Expérience utilisateur fluide :** Intégration de React Suspense, squelettes de chargement (_skeletons_), frontières d'erreur réutilisables (_error boundaries_), états vides contextuels et pages 404 personnalisées.
- Interface en français, incluant les contrôles du lecteur vidéo.

---

## 🏗️ Architecture du Code (Feature-based)

Le code est structuré de manière modulaire par domaine pour faciliter la maintenance et l’évolution du projet :

```text
📦 src
 ┣ 📂 app                  # Routes et pages Next.js App Router ((home), (studio), api)
 ┣ 📂 components           # Composants UI partagés (Shadcn UI, modaux, layouts)
 ┣ 📂 db                   # Configuration Drizzle ORM et schémas de base de données
 ┣ 📂 hooks                # Hooks React personnalisés (intersection observer, mobile, etc.)
 ┣ 📂 lib                  # Utilitaires (clients Mux, Uploadthing, sécurité, quotas, cycles de vie)
 ┣ 📂 modules              # Logique métier par domaine (auth, categories, comments, playlists, search, studio, subscriptions, suggestions, users, video-reactions, video-views, videos)
 ┃  ┗ 📂 <domaine>
 ┃     ┣ 📂 server         # Procédures tRPC du module
 ┃     ┗ 📂 ui             # Composants, vues et sections spécifiques au module
 ┗ 📂 trpc                 # Configuration globale de tRPC (client, serveur, routeurs)
```

---

## 🛠️ Stack Technique

- **Framework :** Next.js 15 (App Router, React 19)
- **Langage :** TypeScript
- **Style :** Tailwind CSS + Radix UI / Shadcn UI
- **API / RPC :** tRPC v11 + TanStack React Query
- **Base de données :** Neon (PostgreSQL serverless) + Drizzle ORM
- **Auth :** Clerk
- **Vidéo & Fichiers :** Mux (Streaming, Player, Robots) + UploadThing
- **Limitation des requêtes et quotas :** Upstash Redis + Upstash Ratelimit
- **Déploiement :** Vercel ; tunnel local via ngrok

---

## ⚙️ Installation & Configuration

### Prérequis

- Node.js ou **Bun** (recommandé)
- Un compte [Clerk](https://clerk.com)
- Un compte [Mux](https://mux.com)
- Un compte [UploadThing](https://uploadthing.com)
- Un compte [Upstash](https://upstash.com) avec une base Redis
- Une base PostgreSQL [Neon](https://neon.tech)
- ngrok ou un autre tunnel HTTPS pour recevoir les webhooks en local

### 1. Cloner le dépôt

```bash
git clone https://github.com/Didi518/groovy_tube.git
cd groovy_tube
```

### 2. Installer les dépendances

```bash
bun install --frozen-lockfile
```

### 3. Configurer les variables d'environnement

Copiez `.env.example` vers `.env.local` et renseignez les valeurs propres à votre environnement. Ne publiez jamais ce fichier ni les secrets de vos services.

| Groupe        | Variables principales                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL    | `DATABASE_URL`, `DATABASE_URL_UNPOOLED`                                                                                         |
| Clerk         | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `CLERK_SIGN_IN_SECRET` et les URLs Clerk présentes dans `.env.example` |
| Redis         | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`                                                                            |
| Mux           | `MUX_TOKEN_ID`, `MUX_SECRET_KEY`, `MUX_WEBHOOK_SECRET`, `MUX_SIGNING_KEY`, `MUX_PRIVATE_KEY`                                    |
| UploadThing   | `UPLOADTHING_TOKEN`                                                                                                             |
| Application   | `NEXT_PUBLIC_APP_URL` (ex. `http://localhost:3000` en local)                                                                    |
| Maintenance   | `CRON_SECRET`, `MAINTENANCE_ENABLED`                                                                                            |
| Feature flags | `MUX_UPLOADS_ENABLED`, `MUX_ROBOTS_ENABLED`                                                                                     |

Les flags `MUX_UPLOADS_ENABLED`, `MUX_ROBOTS_ENABLED` et `MAINTENANCE_ENABLED` doivent valoir `true` pour activer les fonctions correspondantes. Le jeton API Mux doit disposer des permissions Video et Robots nécessaires ; configurez également une clé de signature Mux pour la lecture et les images protégées.

### 4. Initialiser la Base de Données et les Catégories

Sur une base de développement neuve, synchronisez le schéma Drizzle puis initialisez les catégories une seule fois :

```bash
bunx drizzle-kit push
bun run src/scripts/seed-categories.ts
```

### 5. Configurer les webhooks

En local, démarrez un tunnel HTTPS vers le port 3000 avec `ngrok http 3000`. Utilisez l’URL publique fournie par le tunnel pour configurer les endpoints suivants :

- **Clerk :** `/api/users/webhook`, événements `user.created`, `user.updated` et `user.deleted`. Renseignez le secret de signature dans `CLERK_SIGN_IN_SECRET`.
- **Mux :** `/api/videos/webhook`, événements vidéo et upload nécessaires au suivi du cycle de vie des assets. Renseignez `MUX_WEBHOOK_SECRET`.

En production, utilisez le domaine public du déploiement pour ces webhooks et pour `NEXT_PUBLIC_APP_URL`.

### 6. Lancer le projet

```bash
bun run dev
```

Le script `bun run dev:all` lance Next.js et ngrok ensemble après adaptation du domaine dans `dev:webhook` dans `package.json`.

---

## 📜 Scripts disponibles

| Commande              | Description                      |
| --------------------- | -------------------------------- |
| `bun run dev`         | Serveur de développement Next.js |
| `bun run dev:webhook` | Tunnel ngrok (domaine à adapter) |
| `bun run dev:all`     | Serveur et tunnel en parallèle   |
| `bun run lint`        | Vérification ESLint              |
| `bunx tsc --noEmit`   | Vérification TypeScript          |
| `bun run build`       | Compilation de production        |
| `bun run start`       | Démarrage du build de production |

---

## ✅ État de validation

Les vérifications ESLint, TypeScript et le build de production sont passés. La recette locale en mode production a validé les fonctionnalités principales, notamment l’authentification, les interactions sociales, les accès privés, le cycle de vie des vidéos et la génération des titres et descriptions en français.

La sélection de miniatures via Mux Robots est implémentée et compilée ; son test de bout en bout reste à effectuer après libération du quota IA.
