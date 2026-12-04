# PokeLedger Admin

Ticket P2A26E1-206. Prose en français ; code et identifiants en anglais.
TypeScript, Node 24, Fastify, HTML rendu serveur et client TypeScript.

- Le portail parle seulement à Auth et Core, jamais aux bases, à Redis, catalog-sync ou à l’API Cardex. Seules les illustrations publiques fournies par Core peuvent être affichées depuis https://cdn.cardex-api.dev, sans clé ni token.
- Core `GET /admin/session` valide chaque requête protégée, sans cache du rôle.
- Session opaque Auth, jamais JWT. Token chiffré AES-GCM dans un cookie HttpOnly ; jamais dans une URL, localStorage, une réponse JSON ou un log.
- Aucun fichier OpenAPI ni asset Swagger sans validation admin. Seuls login, son script, CSS, health et le téléchargement de l’APK Android (`/apk/download`) sont publics ; téléverser l’APK reste réservé aux administrateurs ; /csrf exige un cookie préconnexion ou authentifié et ne révèle que le nonce, jamais le token Auth.
- CSRF + Origin obligatoires pour chaque mutation, connexion comprise.
- Aucune promotion de compte. Aucune opération métier depuis Swagger (lecture seule).
- `npm run build` et `npm test` avant de livrer. Pas de faux succès sur erreurs d'API.
- `npm run docs:generate` extrait les routes des clones Auth/Core frères. Ne pas inventer les schémas absents ; indiquer les limites.
- Branches `P2A26E1-<n>-...`. Ne committer ni pousser sans demande de l'utilisateur.
