# PokeLedger Admin

Portail interne du ticket **P2A26E1-206**. Sixième dépôt, distinct de l’application
Android `pokeledger-frontend`. TypeScript, Node 24, Fastify et interface HTML rendue
côté serveur ; client TypeScript compilé avec esbuild. Swagger UI est livré
localement, sans CDN ni validateur externe.

## Fonctions

- Connexion avec les identifiants Auth existants ; le rôle admin est confirmé par Core.
- Synchronisation du catalogue, modes `full` et `incremental`.
- Consultation par `runId`, actualisation chaque seconde tant que l’exécution
  est `queued` ou `running`, bilan et erreurs, arrêt sur `completed`/`partial`/`failed`.
  En onglet masqué, la lecture passe à 5 secondes ; les requêtes ne se chevauchent pas.
  L’identifiant suivi est retrouvé après rechargement, sans stocker de token.
- Progression pendant l’import : extensions validées, cartes enregistrées et temps
  écoulé. Les compteurs viennent du checkpoint de Core et avancent après chaque
  extension enregistrée, pas à chaque carte téléchargée. Aucun pourcentage ni ETA
  n’est inventé en l’absence de total attaché à l’exécution.
- Chronomètre indépendant au format `HH:MM:SS`, recalculé chaque seconde depuis
  les dates du serveur, puis figé à la date de fin.
- Galerie des extensions validées pour l’exécution suivie : recherche par nom ou
  identifiant, cartes par pages de 24, recherche de cartes et fiche détaillée.
  Seuls les identifiants présents dans le checkpoint apparaissent dans la galerie.
- Documentation d’Auth et Core en lecture seule ; téléchargement OpenAPI protégé.
- APK Android de production, réservé aux administrateurs (page Synchronisation) :
  - **Téléverser** (« Téléverser l’APK » / « Remplacer l’APK ») : `POST /api/apk`, corps brut
    `application/vnd.android.package-archive`, en-têtes `X-Apk-Version: x.y.z` et `X-CSRF-Token`, Origin vérifiée.
    200 Mo au plus, archive ZIP exigée (un APK en est une), écrit d’abord dans un fichier temporaire puis
    renommé `pokeledger-<x.y.z>.apk` ; les autres APK du dossier sont retirés. La signature Android n’est pas
    vérifiable par le portail : n’y déposer que l’APK release signé.
  - **Télécharger** (public, bouton sur la page de connexion et sur la page Synchronisation) : `/apk/download`,
    sans connexion ni cookie, le plus récent `pokeledger-<x.y.z>.apk` du dossier `APK_DIR`, avec sa
    taille et son SHA-256 (`/api/apk`, en-tête `X-Checksum-SHA256`). Aucun chemin n’est lu depuis la requête ;
    sans APK, le bouton est désactivé et le dit. L’APK n’est jamais versionné.
  - Stockage : l’image Docker déclare `VOLUME /data/apk` (`APK_DIR=/data/apk`). Le volume est gardé quand le
    conteneur est recréé (`docker compose up --build`, redéploiement) ; un `docker compose down` puis `up` en
    crée un nouveau : téléverser l’APK de nouveau. Nommer ce volume dans le compose d’infra le rendrait permanent.
- Déconnexion qui révoque la session dans Auth. Les pannes sont affichées sans faux succès.

## Démarrage local

Prérequis : Node 24+, Auth sur 3001 et Core sur 3000 **avec `GET /admin/session`**.

```bash
npm ci --ignore-scripts
cp .env.example .env
# Ajouter dans .env une SESSION_KEY générée par openssl rand -hex 32 ; ne pas la versionner.
npm run build
npm start
```

Ouvrir <http://localhost:3002>. Le compte doit déjà être admin. Aucun compte, rôle,
mot de passe ou token de démonstration n’est fourni au runtime de production.
Sans Auth/Core disponibles, le portail refuse l’accès ; il ne bascule jamais vers des mocks.

## Architecture et sécurité

Navigateur → portail → **Auth et Core seulement**. Aucune connexion SQL, Redis,
catalog-sync ou API Cardex depuis ce dépôt. Core relit `auth.sessions` à chaque requête
protégée avec ses gardes existants ; le portail n’a aucun droit sur la base.

Les lectures du catalogue utilisent uniquement les routes Core existantes `/sets`
et `/catalog/cards`, via deux routes Admin protégées aux paramètres limités.
Le navigateur affiche les illustrations publiques reçues de Core depuis
`https://cdn.cardex-api.dev` exclusivement ; aucune clé Cardex n’est transmise.
Les polices Manrope sont servies localement. Les couvertures se chargent à l’approche
de la zone visible, avec au plus trois lectures de couvertures simultanées.

Le token opaque Auth est conservé dans un cookie chiffré **AES-256-GCM**, `HttpOnly`,
`SameSite=Strict`, `Secure` en HTTPS. Il n’est jamais disponible au JavaScript de
l’interface, journalisé, envoyé dans une URL ou conservé dans localStorage. Le rôle
n’est pas autorisé sur la seule réponse de login : Core le confirme en base. L’expiration
Auth n’est jamais prolongée. Les pages ouvertes vérifient aussi la session au focus et
au plus toutes les 30 secondes ; les requêtes serveur la revérifient systématiquement.

Origin exact et CSRF par session sont exigés sur toutes les mutations, connexion et
déconnexion comprises. `/login`, son script `/login.js`, `/style.css` et `/health/live`
sont publics. `GET /csrf` exige un cookie de session valide (y compris la session
préconnexion), ne crée aucun cookie et renvoie seulement son nonce, sans token Auth.
Le client récupère ce nonce immédiatement avant chaque mutation, pour éviter un
formulaire périmé après un renouvellement de cookie ; les erreurs de connexion
s’affichent dans le formulaire. Aucune autorisation CORS n’est accordée.
Les pages, les assets JavaScript/Swagger et les JSON OpenAPI sont refusés sans admin.
Aucun proxy générique vers les API ; Swagger ne peut pas exécuter d’opérations.
La promotion admin reste manuelle en SQL, avec suppression des sessions selon le contrat Auth.

Le serveur ne journalise ni requêtes ni erreurs brutes. Les réponses sont `no-store`,
non intégrables dans un iframe, avec une CSP et `Referrer-Policy: same-origin`.
Une panne de Core refuse la ressource protégée, sans supprimer une session encore valide.
Le token n’est effacé après logout que si Auth a confirmé la révocation (ou répond 401).
Une rotation de clé invalide les cookies du portail ; elle ne révoque pas à elle seule les
sessions Auth, lesquelles restent soumises à leur expiration/révocation en base.

## Configuration

| Variable | Description |
|---|---|
| `PORT`, `HOST` | 3002, 127.0.0.1 en local ; 3000, 0.0.0.0 dans Docker |
| `PUBLIC_ORIGIN` | Origine exacte, sans chemin, query ou slash final ; ex. `http://localhost:3002` |
| `AUTH_BASE_URL`, `CORE_BASE_URL` | Origines des services, définies par l’opérateur, jamais par le navigateur |
| `SESSION_KEY` | 64 caractères hex pour 32 octets aléatoires ; obligatoire |
| `COOKIE_SECURE` | `true` par défaut ; `false` en HTTP local seulement |
| `ALLOW_LOCAL_HTTP` | Exception explicite à `NODE_ENV=production` pour Docker local lié à 127.0.0.1 |
| `APK_DIR` | Dossier des APK téléversés (`/data/apk` dans l’image Docker, volume). Absent en local : téléversement refusé (`503`) et bouton désactivé |

En production HTTPS, utiliser une origine HTTPS, `COOKIE_SECURE=true` et ne pas activer
`ALLOW_LOCAL_HTTP`. La pile locale d’infra lie le port du portail à 127.0.0.1 et définit
explicitement les deux options HTTP local. Le service tourne sans privilèges (utilisateur `node`).

## Stack d’infra

Le changement associé à `pokeledger-infra` ajoute `admin` au compose, le dépôt à
`repos.txt`, le profil à `start-all.sh`, les variables et la génération locale de la clé.
Le service consomme Auth et Core par le réseau Docker. Déployer le changement Core
avant d’activer le portail. Pendant la revue, sélectionner la branche
`P2A26E1-206-admin-site` dans `repos.txt` pour les dépôts Admin et Core ;
`develop` d’Admin ne contient que l’initialisation tant que la PR n’est pas fusionnée.

## Documentation OpenAPI

`openapi/auth.json` et `openapi/core.json` sont des instantanés générés depuis les
contrôleurs NestJS. Ils indiquent la révision Git, les modifications locales, les
méthodes, chemins (alias compris), paramètres déclarés et gardes d’accès.

```bash
# Les clones frères sont utilisés par défaut ; AUTH_SOURCE / CORE_SOURCE peuvent les remplacer.
npm run docs:generate
npm run build
npm test
```

**Limite actuelle :** les services ne fournissent pas de schémas OpenAPI complets pour
les corps et réponses. Le générateur laisse ces schémas explicitement ouverts et cite
le contrôleur source au lieu d’inventer des contraintes. Les corps de connexion,
inscription, récupération de mot de passe et lancement de synchro sont renseignés.
L’enrichissement des schémas métier et leur génération automatique dans la CI des API
restent nécessaires pour une documentation exhaustive. Régénérer les instantanés quand
une route d’Auth/Core change ; leur contrôle CI inter-dépôts n’est pas encore connecté.

## Validation

```bash
npm run build   # TypeScript strict + compilation du client
npm test        # scénarios HTTP via Fastify inject
```

La pipeline Bitbucket exécute ces contrôles et un audit des dépendances de production.
Les tests couvrent les refus anonymes/user, révocation, changement de rôle, expiration,
cookie altéré, CSRF, Origin, synchronisation, codes 401/403/404/5xx et logout,
ainsi que les paramètres du catalogue, les extensions validées et les illustrations autorisées.
La suite du portail utilise des doubles d’API. Une validation complémentaire contre
Auth/Core/PostgreSQL/Redis/catalog-sync réels a également réussi : 71 contrôles HTTP,
avec Cardex remplacé par une fixture locale. Résultats et limites :
[validation locale](docs/validation-locale.txt).

Pour la QA visuelle isolée : `node test/preview.ts` après build. Cette fixture n’est
jamais copiée dans l’image Docker et n’est jamais utilisée par `npm start`.

## État de livraison

Implémentation publiée sur la branche de travail `P2A26E1-206-admin-site` après
validation locale. La branche `develop` contient seulement l’initialisation du dépôt ;
les fonctionnalités attendent la revue de l’équipe. Le ticket reste en cours :
contrats OpenAPI détaillés, CI distante et revues
restent à terminer. Les changements Core/Infra associés doivent être livrés
séparément. Aucune mise à jour du ticket Jira n’est effectuée par cette publication.
