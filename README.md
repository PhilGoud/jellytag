# Jellytag

[![Docker Hub](https://img.shields.io/docker/v/philgoud/jellytag?label=Docker%20Hub&logo=docker&color=2496ED)](https://hub.docker.com/r/philgoud/jellytag)
[![GitHub](https://img.shields.io/github/v/tag/PhilGoud/jellytag?label=GitHub&logo=github)](https://github.com/PhilGoud/jellytag)

**Jellytag** (`philgoud/jellytag:latest`) est une application web (**PWA**) auto-hébergée de gestion musicale, de contrôle qualité et d'édition de métadonnées conçue pour **Jellyfin**.

Déployée via Docker Compose, elle centralise le rangement, l'enrichissement (tags, UUID MusicBrainz, BPM, pochettes, paroles `.lrc`, **ReplayGain**), la synchronisation directe avec l'API **Jellyfin**, la déduplication acoustique et l'upgrade audio de vos bibliothèques (`MP3`, `FLAC`, `M4A`, `AAC`, `OGG`, `OPUS`, `WAV`), en maintenant une cohérence stricte avec Jellyfin (`album.nfo`, `artist.nfo`, pochettes intégrées + `cover.jpg`, fichiers `.lrc` et `folder.jpg`).

![Bibliothèque Jellytag — Vue par Pistes](https://i.imgur.com/HjQ8uXY.png)

---

## Pourquoi choisir Jellytag ?

- **Tout-en-un web & mobile (PWA)** : réunit dans le navigateur l'édition de tags, la gestion des paroles (`.lrc` + tags), le **ReplayGain** automatique, la détection de **BPM**, le rangement, la déduplication acoustique, le téléchargement (`yt-dlp`) et le partage direct depuis YouTube Music sur mobile.
- **Multi-bibliothèques musicales** : gérez plusieurs bibliothèques distinctes (ex. *Musique*, *Compilations*, *Enfants*, *FLAC*), filtrez instantanément les KPI et les vues via le sélecteur dédié ou lancez un **scan ciblé par bibliothèque**.
- **Intégration native avec Jellyfin** : vos tags audio et fichiers locaux restent la source de vérité. Jellytag synchronise `album.nfo` et `artist.nfo` (avec UUID MusicBrainz), gère `folder.jpg` et `cover.jpg`, notifie Jellyfin de manière ciblée après chaque modification (sans déclencher de scan complet qui perturberait Symfonium) et intègre un **audit automatique de la médiathèque Jellyfin** avec résolution des conflits en un clic.
- **Mode brouillon & sécurité** : les retouches de pochettes (import, rognage, étirement, suppression), les paroles, les critiques/notes d'albums et les éditions d'albums ne sont écrites sur disque qu'au clic sur **Enregistrer** (annulation simple à la fermeture). Double lecteur **Actuel vs Nouveau** avant tout remplacement audio.
- **Normalisation ReplayGain, précision durée/bitrate & streaming sans perte** : applique automatiquement le drapeau `faststart` sur les M4A/MP4, sonde la durée réelle des flux audio via `ffmpeg` (correction automatique des en-têtes Xing/VBR corrompus) et calcule le gain et le pic (EBU R128 / ReplayGain 2.0, piste & album) dans les tags sans réencoder l'audio, au scan, à l'import, au téléchargement et après chaque upgrade.
- **Albums complets & file serveur autonome** : réconciliation avec les tracklists officielles, téléchargement/upgrade en arrière-plan avec **PO Tokens**, `cookies.txt` isolé et pauses progressives anti-blocage (`HTTP 403`/`429`).
- **Rapide sur de gros volumes** : démarrage non bloquant avec console Docker en direct et barre de progression, planches d'atlas de pochettes HD pré-générées, cache mémoire versionné avec compression GZip et indexation PostgreSQL (`pg_trgm`).

---

## Comparatif avec d'autres solutions

Jellytag vise un compromis précis : **Jellyfin + web/mobile + contrôle qualité + YouTube Music**. Voici ses forces et limites face aux alternatives courantes :

| Solution | Type | Points forts | Limites | Ce qu'il fait mieux que Jellytag |
| :--- | :--- | :--- | :--- | :--- |
| **Jellytag** | Web / PWA (Docker) | Tout-en-un web/mobile orienté Jellyfin (multi-bibliothèques, `album.nfo`, `artist.nfo`, `folder.jpg`, `.lrc`, **ReplayGain**, audit API Jellyfin), KPI qualité, retouche pochette (rogner/étirer), recherche & batch `.lrc`, déduplication acoustique au clavier, upgrade YT Music. | Pas de torrent/Usenet/Soulseek, pas de scripting avancé, pas de suivi auto des nouvelles sorties. | — |
| **Mp3tag** | Desktop (Win / Mac) | Référence pour le taggage manuel de masse, regex, scripts complexes, support de tous les champs exotiques. | Pas de web/mobile, pas de téléchargement audio ni de déduplication acoustique, payant sur macOS. | Scripting puissant, motifs de renommage avancés, champs personnalisés exotiques. |
| **MusicBrainz Picard** | Desktop (Win / Mac / Linux) | Identification AcoustID poussée, base MusicBrainz complète, nombreux plugins, open-source. | Interface lourde, pas de web/mobile, pas de téléchargement audio, pas de gestion `folder.jpg` / audit Jellyfin. | Précision sur les éditions/pressages MusicBrainz complexes, écosystème de plugins. |
| **Lidarr** | Web (Docker) | Automatisation façon *arr* : suivi d'artistes, détection des sorties, téléchargement Usenet/Torrents, profils FLAC. | Lourd en ressources, peu adapté au nettoyage piste par piste, pas de lecteur comparatif ni retouche pochette. | Automatisation complète de l'acquisition (discographies, FLAC via Usenet/Torrent). |
| **Beets** | CLI + plugins | Très automatisable, écosystème riche (transcodage, Discogs, Spotify, Last.fm). | Ligne de commande, courbe d'apprentissage élevée, config YAML dense, pas pensé pour le mobile. | Règles fines, transcodage à la volée, intégration Discogs. |
| **Soulsolid / slskd** | Web (Docker) | Recherche et téléchargement P2P (Soulseek), idéal pour les raretés et albums en **FLAC**. | Orienté acquisition P2P plutôt que maintenance Jellyfin (pas de KPI, tracklists, `album.nfo` / `folder.jpg`). | Accès au réseau Soulseek pour du vrai **FLAC / lossless** introuvable sur YouTube. |

---

## Fonctionnalités détaillées

### 1. Bibliothèque & Contrôle Qualité

L'accueil filtre vos bibliothèques sur 3 niveaux, avec floutage léger pendant les requêtes et cache HTTP `ETag` instantané :

1. **Bandeau KPI dynamique** : compteurs PostgreSQL en temps réel (*Toutes*, *Sans titre*, *Sans artiste*, *Sans album*, *Sans année*, *Sans genre*, *Sans pochette*, *Dim. Pochette < 400 px ou non carrée*, *Bitrate faible*, *Sans paroles*). Les compteurs à `0` disparaissent automatiquement et s'actualisent selon la bibliothèque sélectionnée.
2. **Onglets `Pistes`, `Albums`, `Artistes`** : affichent le nombre d'éléments (`filtrés / total`) et se grisent s'ils sont vides.
3. **Barre d'outils** : sélecteur **Toutes les bibliothèques / Bibliothèque spécifique**, sous-filtres contextuels, tri, édition de masse et recherche avancée (`"..."` sensible à la casse, `/.../` correspondance exacte aux bornes).

#### Vue par Pistes

- **Tri bidirectionnel** sur chaque colonne (en-têtes compacts à icônes pour pochette, année, durée, paroles `.lrc` et dimensions) et **édition rapide en ligne** avec autocomplétion (`Tab`), affichage discret du chemin complet du fichier sous la ligne en cours d'édition, et accès direct aux modales Paroles, Artiste et Album.
- **Indicateur de paroles (`LRC`)** : distingue les paroles synchronisées horodatées (`.lrc` vert) des paroles texte brut, avec ouverture directe de l'éditeur de paroles au clic.
- **Pilule de pochette** : affiche la résolution minimale, préfixée par **`R-`** (ex. `R-720px`) si le format n'est pas carré.
- **Diagnostic du débit** (calculé à partir de la durée audio réelle sondée par `ffmpeg`) :

| Famille de formats | Faible (rouge) | Correct (ambre) | Haute qualité (vert) |
| :--- | :--- | :--- | :--- |
| **Sans perte** (`FLAC`, `WAV`, `ALAC`) | — | — | Toujours |
| **Moderne** (`AAC`, `M4A`, `OPUS`, `OGG`) | `< 96 kbps` | `96` à `191 kbps` | `≥ 192 kbps` |
| **Ancien** (`MP3`, `WMA`) | `≤ 128 kbps` | `129` à `255 kbps` | `≥ 256 kbps` |

#### Vue par Albums

- Filtres **Plusieurs pochettes**, **Plusieurs pistes** et **Plusieurs artistes d'album**, tri par nom ou nombre de titres, et vision complète de chaque album.

![Bibliothèque Jellytag — Vue par Albums](https://i.imgur.com/D26CynV.png)

#### Vue par Artistes

- Filtre **Sans image**, exploration de la discographie en ligne (albums, EP, singles) et gestion directe de `folder.jpg` via **Deezer**, **Wikimedia Commons**, **Wikipedia** (affichés dans leur ratio réel) ou glisser-déposer local.

![Bibliothèque Jellytag — Vue par Artistes](https://i.imgur.com/lHlr3ht.png)

---

### 2. Modales d'Édition & Upgrade Audio

#### Gestion avancée des pochettes (Piste & Album)

- **Ratio réel** : aperçu complet dans les modales et résultats de recherche pour repérer les miniatures 16:9.
- **Barre d'icônes contextuelle** : **Importer**, **Rechercher** et **Supprimer**. Si l'image n'est pas carrée, **Rogner** (recadrage centré) et **Étirer** (mise au carré) apparaissent automatiquement.
- **Mode brouillon** : aucune écriture disque avant le clic sur **Enregistrer** (rollback immédiat en fermant la modale).

#### Modale Piste, BPM & Paroles (`.lrc` + tags)

- **Recherches ciblées** par champ (**Piste**, **Année**, **Genre**, **Pochette**) avec bouton **Tag** pour importer toutes les métadonnées et UUID MusicBrainz d'un résultat, plus calcul/recalcul manuel ou automatique du **BPM** (exploité par les Smart Mix de Jellyfin).
- **Identification globale** sur **iTunes**, **Deezer**, **MusicBrainz** (pénalisation des compilations) ou par empreinte acoustique **AcoustID / Chromaprint**.
- **Éditeur & recherche de paroles** : lecture automatique du fichier `.lrc` ou des tags embarqués (`USLT`/`SYLT`, `LYRICS`, `©lyr`), copier-coller libre, import `.lrc`/`.txt` et recherche en ligne (**LRCLIB**, **NetEase**, **Lyrics.ovh**) avec score `% match`, badge *Synchronisées (.lrc)* et aperçu. À l'enregistrement, Jellytag écrit simultanément dans le fichier `.lrc` et dans les tags audio (ou supprime les deux si vidé).
- **Remplacement audio** : pré-écoute YouTube Music, téléchargement `yt-dlp`, comparaison dans le double lecteur **Actuel** vs **Nouveau** et recalcul automatique du **ReplayGain**, du **BPM** et de l'empreinte acoustique.

![Modale d'édition d'une piste](https://i.imgur.com/5HhvwmA.png)

#### Modale Album & Éditorial (`album.nfo`)

- **Vue unifiée DB + API** : compare vos pistes locales (lecteur, durée, bitrate, édition au clic) aux tracklists officielles.
- **Note (`/10`) & description éditoriale** : recherche en ligne ou saisie libre de la critique de l'album écrite directement dans `album.nfo` pour Jellyfin.
- **Actions en lot** : **Résoudre les conflits** de numérotation en un clic, **Tout télécharger** (pistes manquantes avec héritage de pochette), **Tout upgrader** (pistes à faible débit) et harmonisation des variantes de pochettes.

![Modale d'édition d'un album](https://i.imgur.com/Wi1EBvS.png)

---

### 3. Fichiers : Multi-Bibliothèques, Scan ciblé, Import, YouTube Music & Historique

- **Bibliothèques musicales & scan ciblé** : ajoutez autant de dossiers racines que nécessaire (ex. `/music`, `/medias/Musique` pour l'aligner avec Jellyfin) et lancez soit un **scan global**, soit un **scan dédié à une bibliothèque**.
- **Indexation, Préparation & Optimisation (accordéon *Informations*)** :
  - **Audio & streaming** : optimisation `faststart` sans réencodage sur M4A/MP4, sondage de durée exacte via `ffmpeg`, normalisation **ReplayGain EBU R128** (piste & album) et empreintes acoustiques Chromaprint.
  - **Tags Jellyfin** : nettoyage des valeurs génériques (*Album Inconnu*, `Track XX`, `0000`…), tags de tri sans articles/accents (`*SORT`), détection `DISCNUMBER`, marquage `COMPILATION` et séparation des `feat.` / multi-artistes.
  - **Visuels, paroles & NFO** : synchro bidirectionnelle `cover.jpg` ↔ tags (conversion JPEG standard, conserve la meilleure définition) et `.lrc` ↔ paroles embarquées, mise à jour `album.nfo` & `artist.nfo`, photo artiste `folder.jpg` auto (Deezer ≥ 95 %) et atlas de miniatures.
  - **Rangement & hygiène** : normalisation en **Title Case**, classement dans `<Dossier>/<Artiste>/<Album>/<Piste> - <Titre>.<ext>` (`1-01` si multi-disque), conservation du fichier le plus volumineux en cas de doublon, suppression des fichiers vides (`0 octet`) / dossiers orphelins et notification ciblée de Jellyfin.
- **Import sécurisé (`/import`)** : manuel ou auto (60 s), sélection de la bibliothèque de destination, copie des fichiers `.lrc` compagnons, avec option **Supprimer la source (vérif. hash SHA-256)**.
- **YouTube Music & playlists** : recherche streamée par mots-clés, URL de piste ou de **playlist/album** (ouvre la modale d'album pré-remplie), avec pré-remplissage des tags pendant le téléchargement.
- **File serveur & anti-blocage** : file visuelle empilée avec pauses progressives (`1, 2, 3, 5, 7, 11 min`) en cas d'erreur `HTTP 403`/`429`.
- **Historique unifié (30 jours)** : filtres **Via Import**, **Via Scan**, **YouTube Music** et **Échecs** (boutons **Corriger** et **Éditer**).

![Onglet Fichiers — Scan, Import, YouTube Music et Historique](https://i.imgur.com/bkOYziB.png)

---

### 4. Outils : Jellyfin, Enrichissement Auto, Cookies YTM, AcoustID & Déduplication

- **Serveur Jellyfin & Audit de compatibilité** : configuration de l'URL et de la clé API, rafraîchissement manuel ou automatique ciblé, et **vérification complète des réglages de la médiathèque musicale Jellyfin** (lecture `.nfo` active, désactivation de l'écriture `.nfo` et d'`inotify` côté Jellyfin pour préserver les IDs Symfonium, désactivation des scrapers distants concurrents, conseil d'alignement des chemins) avec bouton **Résoudre** en un clic.
- **Tag auto par empreinte + validation texte** : enrichit en lot (simulation ou application) les champs vides et UUID MusicBrainz **uniquement** si l'empreinte AcoustID, le texte existant et la durée (±5 s) franchissent le double seuil configuré.
- **Paroles `.lrc` automatiques de précision** : récupère en lot les paroles synchronisées (`.lrc`) uniquement sur les pistes sans paroles (zéro écrasement) avec double validation Artiste + Titre + Durée (±3 s).
- **Cookies YouTube Music (`cookies.txt`)** : guide d'export en navigation privée, import et test de session (**Premium 256 kbps AAC**).
- **Clé API AcoustID** : configuration et test en un clic auprès d'`api.acoustid.org`.
- **Renommage global** : remplace un genre, artiste, album, titre ou année sur toute la bibliothèque (casse optionnelle + rangement auto).
- **Déduplication au clavier** : détecte les doublons **Pistes**, **Albums**, **Artistes** (`pg_trgm` ou **Chromaprint**), écoute côte à côte, raccourcis (`Gauche`/`Droite` garder/fusionner, `Bas` ignorer, `Haut` précédent) et **corbeille d'annulation 20 s**.

![Onglet Outils — Cookies, AcoustID, Renommage et Déduplication](https://i.imgur.com/Y1l7Zqd.png)

---

## Services & API externes

Fonctionne **sans clé API ni inscription** pour la majorité des sources :

| Service / API | Usage | Prérequis |
| :--- | :--- | :--- |
| **Jellyfin API** | Notifications ciblées (`/Library/Media/Updated`), rafraîchissement et audit/alignement des réglages de médiathèque. | URL + Clé API Jellyfin (optionnel, dans **Outils**) |
| **iTunes** (`itunes.apple.com`) | Pistes, albums, tracklists, années, genres, pochettes (`600x600`). | Aucun |
| **Deezer** (`api.deezer.com`) | Pistes, albums, tracklists, genres, pochettes HD (`1000x1000`), discographies et photos d'artistes. | Aucun |
| **MusicBrainz & Cover Art Archive** | Enregistrements, sorties, UUID, dates originales, tracklists, pochettes. | Aucun |
| **LRCLIB, NetEase & Lyrics.ovh** | Paroles synchronisées (`.lrc`) et texte brut avec calcul de correspondance. | Aucun |
| **AcoustID** (`api.acoustid.org/v2`) | Reconnaissance acoustique **Chromaprint** (`fpcalc`) manuelle et en lot. | Clé gratuite optionnelle ([acoustid.org](https://acoustid.org/new-application)) |
| **Wikimedia & Wikipedia** | Photos haute résolution pour `folder.jpg` et descriptions d'albums (`album.nfo`). | Aucun |
| **YouTube / YT Music** (`yt-dlp` + `pot`) | Recherche, pré-écoute, playlists, téléchargement/upgrade avec **PO Tokens**. | Sans compte (`128k`) ou `cookies.txt` Premium (`256k AAC`) |

---

## Déploiement avec Docker Compose

L'architecture repose sur 3 conteneurs : **`db`** (`postgres:15`), **`ytdlp-pot`** (`bgutil-ytdlp-pot-provider`, générateur local de PO Tokens anti-403) et **`web`** (`philgoud/jellytag:latest`, écoutant en interne sur le port `1233`).

> **Avant de démarrer** : remplacez `change_me_db_password`, `change_me_admin_password` et `change_me_random_secret_key`. Le conteneur `web` doit avoir les droits **lecture/écriture** sur vos dossiers musicaux et `/import`. Conservez `./pgdata` et `./cache` pour la persistance.
>
> **Astuce Jellyfin** : montez vos bibliothèques musicales sous les mêmes chemins que dans Jellyfin (et déclarez-les dans **Fichiers → Bibliothèques musicales**).

```yaml
services:
  db:
    image: postgres:15
    container_name: jellytag_db
    shm_size: 256m
    restart: unless-stopped
    environment:
      POSTGRES_USER: jellytag
      POSTGRES_PASSWORD: change_me_db_password
      POSTGRES_DB: jellytag_db
    volumes:
      - ./pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U jellytag -d jellytag_db"]
      interval: 5s
      timeout: 5s
      retries: 10

  ytdlp-pot:
    image: brainicism/bgutil-ytdlp-pot-provider:latest
    container_name: jellytag_pot
    mem_limit: 256m
    restart: unless-stopped

  web:
    image: philgoud/jellytag:latest
    container_name: jellytag_web
    restart: unless-stopped
    depends_on:
      db:
        condition: service_healthy
      ytdlp-pot:
        condition: service_started
    ports:
      - "8000:1233"
    environment:
      PYTHONUNBUFFERED: "1"
      DATABASE_URL: postgresql://jellytag:change_me_db_password@db:5432/jellytag_db
      ADMIN_USER: admin
      ADMIN_PASS: change_me_admin_password
      SECRET_KEY: change_me_random_secret_key
      MUSIC_DIR: /music
      ACOUSTID_API_KEY: ""
      YTDLP_POT_BASE_URL: http://ytdlp-pot:4416
    volumes:
      - ./cache:/tmp/jellytag_covers
      - /chemin/vers/votre/bibliotheque/musique:/music
      - /chemin/vers/votre/dossier/import:/import
```

```bash
docker compose up -d
```

Interface accessible sur `http://votre-serveur:8000`. Au premier démarrage (ou après reconstruction des planches d'atlas), un écran d'initialisation affiche en direct la console du conteneur et la barre de progression avant d'ouvrir la bibliothèque.

---

## Prise en main rapide

1. **Connexion & premier scan** : connectez-vous avec `ADMIN_USER` / `ADMIN_PASS`, déclarez si besoin vos différentes bibliothèques musicales dans **Fichiers**, puis lancez un scan global ou ciblé par bibliothèque (indexation, empreintes Chromaprint, BPM et calcul automatique du ReplayGain).
2. **Connexion Jellyfin & options recommandées** : dans **Outils**, renseignez votre serveur **Jellyfin** et cliquez sur **Vérifier** (puis **Résoudre** si des conflits de scrapers ou d'`inotify` sont signalés), ajoutez votre clé gratuite [AcoustID](https://acoustid.org/new-application) et votre `cookies.txt` (via **Procédure**) pour le `256 kbps AAC`.
3. **Nettoyage & enrichissement** : filtrez par bibliothèque si besoin, traitez les cartes **KPI** (y compris *Sans paroles* et pochettes `R-`), complétez/upgradez vos albums depuis la vue **Albums**, illustrez vos artistes (`Sans image`) et lancez la déduplication au clavier dans **Outils**.
4. **Mobile (PWA)** : ajoutez Jellytag à l'écran d'accueil pour partager directement des titres ou playlists depuis YouTube Music.

---

## Dépannage rapide (FAQ)

- **Erreurs `HTTP 403` / `429` sur YouTube** : vérifiez que `ytdlp-pot` tourne et que `YTDLP_POT_BASE_URL=http://ytdlp-pot:4416`. Les pauses progressives (`1` à `11 min`) gèrent automatiquement les `429`.
- **`cookies.txt` expire vite ou reste en `128 kbps`** : exportez les cookies depuis une **fenêtre de navigation privée** (cf. bouton **Procédure** dans **Outils**) puis fermez-la sans vous déconnecter.
- **Modifications invisibles dans Jellyfin ou IDs Symfonium régénérés** : configurez le **Serveur Jellyfin** dans **Outils** et lancez **Vérifier → Résoudre** afin de désactiver `EnableRealtimeMonitor` (inotify) et les scrapers distants côté Jellyfin au profit des notifications API ciblées de Jellytag.
- **Chemin musical différent entre Jellyfin et Jellytag** : Jellytag traduit automatiquement le préfixe lors des notifications ciblées, mais vous pouvez aussi monter les mêmes chemins dans le `docker-compose.yml` et les déclarer dans **Fichiers → Bibliothèques musicales** pour éviter l'appel de traduction.
- **Annuler une erreur** : fermez une modale sans enregistrer pour annuler toute retouche de pochette ou de paroles (mode brouillon) ; lors d'une déduplication, utilisez la **corbeille 20 s**.

---

## Référence de configuration

| Variable | Requis | Description | Défaut |
| :--- | :---: | :--- | :--- |
| `DATABASE_URL` | **Oui** | Connexion PostgreSQL (`postgresql://...`) | — |
| `SECRET_KEY` | **Oui** | Clé secrète de signature des jetons | — |
| `ADMIN_USER` / `ADMIN_PASS` | Non | Identifiants de connexion | `admin` / `jellytag` |
| `MUSIC_DIR` | Non | Route du dossier musical par défaut dans le conteneur (configurable dans **Fichiers**) | `/music` |
| `ACOUSTID_API_KEY` | Non | Clé API [AcoustID](https://acoustid.org) (modifiable dans **Outils**) | `""` |
| `JELLYFIN_URL` / `JELLYFIN_API_KEY` | Non | URL et clé API Jellyfin (modifiables dans **Outils**) | `""` |
| `YTDLP_POT_BASE_URL` | Non | URL interne du conteneur `bgutil-ytdlp-pot-provider` | `http://ytdlp-pot:4416` |
| `YTDLP_COOKIES_FILE` | Non | Chemin vers `cookies.txt` | `/tmp/jellytag_covers/cookies.txt` |
| `YTDLP_QUEUE_MIN_COOLDOWN` / `MAX` | Non | Pause min / max (s) entre deux téléchargements | `4.0` / `7.0` |

**Volumes Docker** : `/music` (et vos éventuelles bibliothèques musicales supplémentaires en R/W), `/import` (dossiers sources), `/tmp/jellytag_covers` (cache atlas, miniatures & `cookies.txt`).