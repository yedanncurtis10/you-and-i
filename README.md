# You & I

Espace privé pour un couple à distance : question du jour avec conversation, jeux à deux, défis, humeur, mots doux, compte à rebours et notifications push.

Site statique (HTML, CSS et JavaScript sans étape de build), hébergé sur GitHub Pages, avec Supabase pour les comptes, les données en temps réel, les fichiers et les notifications.

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Toute l'application (écrans, logique, styles) |
| `content.js` | Contenu : 194 questions du jour, 18 jeux (628 cartes), 72 défis, humeurs |
| `sw.js` | Service worker : fonctionnement hors connexion et réception des notifications |
| `manifest.webmanifest`, `icon-*.png`, `apple-touch-icon.png`, `badge-72.png` | Installation sur l'écran d'accueil |
| `vendor/supabase.min.js` | Client Supabase (v2.45.4, licence MIT dans `vendor/supabase-LICENSE`) |
| `supabase/schema.sql` | Tables, règles d'accès, stockage et déclencheur de notification |
| `supabase/functions/notify/index.ts` | Fonction qui envoie la notification push au partenaire |

## Fonctionnement

- Chaque personne crée un compte (e-mail et mot de passe), puis choisit son prénom. Le couple est limité à deux comptes (`join_couple`).
- Toutes les données sont dans la table `docs` (chemin → JSON). Seuls les deux membres du couple peuvent les lire ou les modifier.
- Photos, vidéos et vocaux sont dans le bucket privé `media`, affichés par des liens signés.
- Chaque action ajoute une ligne `activity/…`. Le déclencheur `docs_notify` appelle alors la fonction `notify`, qui envoie une notification push aux appareils du partenaire.

## Configuration côté Supabase

- Secrets de la fonction `notify` : `VAPID_PUBLIC`, `VAPID_PRIVATE`, `NOTIFY_SECRET`.
- Table `private_config` : `notify_url` et `notify_secret` (même valeur que le secret de la fonction).
- Authentification : confirmation d'e-mail désactivée, URL du site `https://yedanncurtis10.github.io/you-and-i/`.
