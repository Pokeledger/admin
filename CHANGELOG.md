# Changelog

Toutes les modifications notables de PokeLedger Admin sont consignées ici.
Le format suit [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) et le projet suit le [versionnement sémantique](https://semver.org/lang/fr/).

## [1.0.0] - 2026-12-04

Première version stable du portail interne, alignée sur la production (Auth v0.3.1, Core v0.3.4, catalog-sync v0.3.3).

### Modifié
- Documentation OpenAPI régénérée depuis les versions en production : Auth v0.3.1 et Core v0.3.4 (elle datait de v0.2.0-preview). Nouvelles routes : `DELETE /auth/account` (corps `password`, session Bearer), `GET`/`PATCH /profiles/me/preferences`, `POST /trade-proposals/{id}/complete` ; références de lignes mises à jour.
- `develop` reçoit les releases 0.3.0 à 0.3.2 de `main` (version `0.3.2`, CHANGELOG), jamais reportées.

### Ajouté
- APK Android de production sur la page Synchronisation, réservé aux administrateurs : téléversement (`POST /api/apk`, CSRF et Origin, 200 Mo au plus, archive ZIP exigée, version `x.y.z`, remplace l'APK précédent) et téléchargement public, sans connexion (`/apk/download`, bouton sur la page de connexion), avec version, taille et SHA-256. Stocké dans le volume Docker `/data/apk` (`APK_DIR`), gardé quand le conteneur est recréé ; aucun changement d'infra requis. Bouton désactivé et message clair sans APK.
- Bilan d'une synchronisation terminée : couverture des prix avant et après (`priceCoverage` de catalog-sync v0.3.2+) et nombre de diagnostics par type (`missing_price_match`, `price_source_error`, `price_source_paused`, `provider_total_exceeded`), au-dessus du JSON brut. Une couverture absente ou incohérente n'est pas affichée ; un code inconnu garde son nom.

## [0.3.2] - 2026-11-26

### Corrigé
- Explorateur du catalogue : une extension s'ouvre de nouveau quand Core renvoie `printedTotal: null` (Core v0.3.1, P2A26E1-208). La ligne sous son nom affiche « total imprimé non fourni » au lieu de planter; sans métadonnées d'extension, le total imprimé reste inconnu au lieu de reprendre le nombre de cartes enregistrées.

## [0.3.1] - 2026-11-25

### Ajouté
- Portail interne du ticket P2A26E1-206 (Node 24, Fastify, HTML rendu côté serveur) : connexion avec les comptes Auth, rôle admin confirmé par Core, lancement des synchronisations du catalogue (`full` et `incremental`) et suivi en direct (progression, chronomètre, bilan et erreurs), galerie des extensions validées avec recherche de cartes, documentation OpenAPI d'Auth et de Core en lecture seule.
- Sécurité : session dans un cookie chiffré AES-256-GCM (`HttpOnly`, `SameSite=Strict`), protection CSRF et contrôle de l'origine sur chaque écriture, pages et OpenAPI refusés sans rôle admin, aucun accès direct à la base ni à Redis.
- `Dockerfile` : le portail se lance avec le profil `admin` de Docker Compose du dépôt infra (`localhost:3002`, clé `ADMIN_SESSION_KEY`).

## [0.3.0] - 2026-11-25

Première version du dépôt.

### Ajouté
- Pipeline Bitbucket : étape « Qualité du code » et étape « Claude review » (`bitbucket-pipelines.yml`, `scripts/prepare-review.mjs`).
