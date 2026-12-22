# Changelog

## [10.5.5] - 2026-12-22

### Nouveautés
- **Mise à jour ordonnée de la chaîne `yt-dlp` au démarrage** : ajout de `docker-entrypoint.sh` (`deno` -> `yt-dlp-ejs` -> `yt-dlp[default]` -> `bgutil-ytdlp-pot-provider`, désactivable via `YTDLP_AUTO_UPDATE=false`) et `pull_policy: always` sur `ytdlp-pot`.
- **Détection active des cookies YouTube Music expirés ou révoqués** : capture des warnings internes `yt-dlp`, sonde HTTP réelle au-delà de 1 Mo et vérification en arrière-plan au démarrage puis toutes les 30 minutes.
- **Alerte visuelle dans l'interface** : point rouge sur l'onglet **Outils** (desktop et mobile), encadré d'alerte sur la carte Cookies, badge **Expiré / Révoqué** et traductions FR/EN.
- **Sélecteur de bibliothèque dans la déduplication** : filtrage dédié par bibliothèque (`library_id` sur `/api/duplicates`) avec désactivation automatique de l'option *Entre 2 bibliothèques* lorsqu'une bibliothèque spécifique est sélectionnée.

### Performances
- **Accélération massive de la recherche de doublons** : index inversé trigramme exact avec *prefix filtering* (`tracks`, `albums`, `artists` en ~150-270 ms) et index inversé LSH + `int.bit_count()` pour `fingerprint` (~1,17 s).

### Corrections
- **Pré-écoute YouTube Music (`HTTP 502`)** : proxy `/api/ytdlp/stream/{video_id}` passé en requêtes `Range` bornées de 512 Ko avec transfert des cookies de session.
- **Empreintes Chromaprint** : correction du dépassement `integer out of range` dans `chromaprint_similarity` (`int` -> `bigint`).
- **PostgreSQL `AmbiguousParameter`** : ajout de casts explicites sur les paramètres optionnels de `/api/duplicates`.

