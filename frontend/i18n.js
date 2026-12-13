// --- JELLYTAG I18N ENGINE (AUTO BROWSER LANG + LIVE DOM & TOAST TRANSLATOR) ---
(() => {
    const STORAGE_KEY = "jellytag_lang";

    const FR_TO_EN = {
        // Général & Navigation
        "Éditeur de métadonnées & synchronisation Jellyfin": "Metadata editor & Jellyfin synchronization",
        "Identifiant": "Username",
        "Mot de passe": "Password",
        "Identifiants invalides.": "Invalid credentials.",
        "Se connecter": "Sign in",
        "Bibliothèque": "Library",
        "Fichiers": "Files",
        "Outils": "Tools",
        "Déconnexion": "Log out",
        "Retour à la bibliothèque": "Back to library",
        "Enregistrer": "Save",
        "Lecture seule": "Read-only",
        "Annuler": "Cancel",
        "Annuler (Échap)": "Cancel (Esc)",
        "Valider (Entrée)": "Confirm (Enter)",
        "Fermer": "Close",
        "Fermer les résultats": "Close results",
        "Supprimer": "Delete",
        "Éditer": "Edit",
        "Édition": "Editing",
        "Édition rapide": "Quick edit",
        "Rechercher": "Search",
        "Actualiser": "Refresh",
        "Rafraîchir": "Refresh",
        "Réessayer": "Retry",
        "Vérifier": "Check",
        "Vérification...": "Checking...",
        "Vérif...": "Checking...",
        "Résoudre": "Resolve",
        "Fixer": "Lock",
        "Fixe": "Fixed",
        "Résolution...": "Resolving...",
        "Démarrage...": "Starting...",
        "Arrêt en cours...": "Stopping...",
        "Prêt": "Ready",
        "Activé": "Enabled",
        "Désactivé": "Disabled",
        "Lié": "Linked",
        "Présent": "Present",
        "Présentes": "Present",
        "Ignoré": "Ignored",
        "Sélectionné": "Selected",
        "Copié !": "Copied!",
        "Adresse copiée": "Address copied",
        "Non configuré": "Not configured",
        "Élément introuvable": "Item not found",
        "Session expirée": "Session expired",
        "Erreur réseau": "Network error",
        "L'opération n'a pas pu aboutir.": "The operation could not be completed.",
        "Paramètres sauvegardés.": "Settings saved.",
        "Toutes les modifications sont enregistrées": "All changes saved",
        "Instruction enregistrée — vous pouvez continuer": "Instruction saved — you can continue",
        "Le serveur met trop de temps à répondre.": "Server took too long to respond.",
        "La connexion au serveur a expiré. Clique sur Réessayer.": "Connection to server timed out. Click Retry.",
        "Délai dépassé (12s)": "Request timed out (12s)",
        "Démarrage du conteneur jellytag_web...": "Starting jellytag_web container...",
        "En attente des flux système...": "Waiting for system logs...",
        "Génération de l'atlas en cours...": "Generating cover atlas...",
        "Préparation du moteur audio, de la base et de l'atlas haute densité": "Preparing audio engine, database, and high-density cover atlas",

        // KPI & Filtres Bibliothèque
        "Toutes": "All",
        "Sans titre": "Missing title",
        "Sans artiste": "Missing artist",
        "Sans album": "Missing album",
        "Sans année": "Missing year",
        "Sans genre": "Missing genre",
        "Sans pochette": "Missing cover",
        "Bitrate faible": "Low bitrate",
        "Sans paroles": "Missing lyrics",
        "Pistes": "Tracks",
        "Albums": "Albums",
        "Artistes": "Artists",
        "Toutes les bibliothèques": "All libraries",
        "Filtrer par bibliothèque musicale": "Filter by music library",
        "Chargement de la bibliothèque...": "Loading library...",
        "Erreur chargement bibliothèque": "Error loading library",
        "Erreur réseau bibliothèque": "Library network error",
        "Vue filtrée": "Filtered view",
        "Sélection issue d'une vue filtrée": "Selection from filtered view",
        "Plusieurs pochettes": "Multiple covers",
        "Plusieurs pistes": "Multiple tracks",
        "Plusieurs artistes d'album": "Multiple album artists",
        "Plusieurs années": "Multiple years",
        "Sans image": "No image",
        "Aucun résultat trouvé.": "No results found.",
        "Aucune piste ne correspond à cette recherche.": "No tracks match this search.",
        "Aucun album ne correspond à ces critères.": "No albums match these criteria.",
        "Aucun artiste ne correspond à ces critères.": "No artists match these criteria.",
        "Aucun album renseigné": "No album set",
        "Artiste Inconnu": "Unknown Artist",
        "Album Inconnu": "Unknown Album",
        "Pistes sélectionnées": "Selected tracks",
        "Non modifiable en édition groupée": "Not editable in batch mode",

        // Colonnes, Qualité & Tris
        "Pochette": "Cover",
        "Titre": "Title",
        "Artiste": "Artist",
        "Artiste de l'album": "Album artist",
        "Album": "Album",
        "Année": "Year",
        "Genre": "Genre",
        "Durée": "Duration",
        "Paroles": "Lyrics",
        "Paroles ✓": "Lyrics ✓",
        "Qualité": "Quality",
        "Haute qualité": "High quality",
        "Qualité correcte": "Good quality",
        "Faible qualité": "Low quality",
        "Dim. Pochette": "Cover Dim.",
        "Définition de la pochette": "Cover resolution",
        "— faible résolution (< 400 px)": "— low resolution (< 400 px)",
        "— format non carré": "— non-square aspect ratio",
        "Pochette < 400 px ou non carrée (écart > 10 %, ex: miniature YouTube)": "Cover < 400 px or non-square (> 10% ratio diff, e.g. YouTube thumbnail)",
        "Tri : Année (↑ ancien)": "Sort: Year (↑ oldest)",
        "Tri : Année (↓ récent)": "Sort: Year (↓ newest)",
        "Tri : Durée (↑)": "Sort: Duration (↑)",
        "Tri : Durée (↓)": "Sort: Duration (↓)",
        "Tri : Modifié (↑ ancien)": "Sort: Modified (↑ oldest)",
        "Tri : Modifié (↓ récent)": "Sort: Modified (↓ newest)",
        "Tri : Pistes (↑)": "Sort: Tracks (↑)",
        "Tri : Pistes (↓)": "Sort: Tracks (↓)",

        // Modale Piste & Paroles
        "Édition de la piste": "Edit track",
        // Upload direct Audio / ZIP
        "Envoyer des fichiers audio ou une archive ZIP": "Upload audio files or a ZIP archive",
        "Importation directe depuis ton appareil (.mp3, .flac, .m4a, .ogg, .wav, .zip) avec classement automatique": "Direct upload from your device (.mp3, .flac, .m4a, .ogg, .wav, .zip) with automatic organization",
        "Cliquer ou déposer des fichiers audio / .zip...": "Click or drop audio / .zip files...",
        "Envoyer": "Upload",
        "Envoi en cours...": "Uploading...",
        "Extraction & traitement serveur...": "Extracting & processing on server...",
        "Sélectionne au moins un fichier audio ou .zip.": "Select at least one audio or .zip file.",
        "Fichiers envoyés — importation lancée": "Files uploaded — import started",
        "Échec de l'envoi": "Upload failed",
        // Boot Screen (HTML + auth-navigation.js + backend/main.py)
        "Initialisation": "Initializing",
        "Connexion au conteneur jellytag_web...": "Connecting to jellytag_web container...",
        "flux direct": "live stream",
        "Attente de la sortie standard du conteneur...": "Waiting for container standard output...",
        "Attente de l'ouverture du port HTTP...": "Waiting for HTTP port to open...",
        "Initialisation du conteneur...": "Initializing container...",
        "Ouverture du serveur web": "Opening web server",
        "Nettoyage & préparation du stockage": "Cleaning & preparing storage",
        "Purge de la corbeille temporaire...": "Purging temporary trash...",
        "Schéma & index PostgreSQL": "PostgreSQL schema & indexes",
        "Vérification des extensions pg_trgm et index B-Tree...": "Checking pg_trgm extensions and B-Tree indexes...",
        "Index acoustiques Chromaprint": "Chromaprint acoustic indexes",
        "Synchronisation des jetons d'empreintes LSH...": "Synchronizing LSH fingerprint tokens...",
        "Métadonnées fichiers": "File metadata",
        "Indexation initiale des paroles": "Initial lyrics indexing",
        "Vérification rapide des pistes & paroles": "Quick check of tracks & lyrics",
        "Contrôle d'intégrité des chemins audio...": "Verifying audio file path integrity...",
        "Préparation du cache de miniatures": "Preparing thumbnail cache",
        "Assemblage des planches d'atlas HD": "Assembling HD cover atlas sheets",
        "Synchronisation des emplacements de pochettes...": "Synchronizing cover slots...",
        "Jellytag est prêt": "Jellytag is ready",
        "Ouverture de la bibliothèque...": "Opening library...",
        "Démarrage terminé avec avertissement": "Startup completed with warning",
        // Round 4 - Files, Tools, Albums & Artists
        "Aucun traitement actif.": "No active tasks.",
        "Bibliothèque principale ★": "Main library ★",
        "Identification acoustique (AcoustID)": "Acoustic Identification (AcoustID)",
        "Serveur Jellyfin": "Jellyfin Server",
        "Renseigne ta clé API gratuite (": "Enter your free API key (",
        ") pour identifier les pistes sans tags.": ") to identify untagged tracks.",
        "Applique tags & UUID MusicBrainz": "Applies tags & MusicBrainz UUIDs",
        "uniquement": "only",
        "si l'empreinte AcoustID, le texte existant et la durée (±5s) concordent.": "when AcoustID fingerprint, existing text, and duration (±5s) match.",
        "Cible": "Targets",
        "uniquement les pistes dépourvues de paroles": "only tracks missing lyrics",
        "(ni fichier": "(no",
        ", ni tag embarqué — zéro écrasement) avec validation Artiste + Titre + Durée (±3s).": "file or embedded tag — zero overwrite) with Artist + Title + Duration (±3s) validation.",
        "Ignorés (": "Ignored (",
        "Tri : Nom (A → Z)": "Sort: Name (A → Z)",
        "Tri : Nom (Z → A)": "Sort: Name (Z → A)",
        "Tri : Artiste (A → Z)": "Sort: Artist (A → Z)",
        "Tri : Artiste (Z → A)": "Sort: Artist (Z → A)",
        "Tri : Albums (↑)": "Sort: Albums (↑)",
        "Tri : Albums (↓)": "Sort: Albums (↓)",
        // Vue Files
        "Synchronisation & Import": "Synchronization & Import",
        "Scanner": "Scan",
        "Défaut": "Default",
        "Ajouter": "Add",
        "Nom (ex: Jazz)": "Name (e.g. Jazz)",
        "Informations": "Details",
        "Lancer le Scan": "Start Scan",
        "Importation depuis Sources": "Import from Sources",
        "Supprimer la source (vérif. hash)": "Delete source (hash verified)",
        "Manuel": "Manual",
        "Lancer l'Import (One-Time)": "Start Import (One-Time)",
        "Colle une URL YouTube / YT Music (piste ou playlist) ou saisis une recherche...": "Paste a YouTube / YT Music URL (track or playlist) or enter a search...",
        "TRAITEMENTS EN COURS": "ACTIVE TASKS",
        "Aucun traitement actif": "No active tasks",
        "Purger": "Clear",
        "Tous": "All",
        "Filtrer titre, artiste, chemin...": "Filter title, artist, path...",

        // Vue Tools
        "Retester": "Re-test",
        "Importer un fichier": "Upload file",
        "Renseigne ta clé API gratuite (acoustid.org) pour identifier les pistes sans tags.": "Enter your free API key (acoustid.org) to identify untagged tracks.",
        "Tester": "Test",
        "Rafraîchit automatiquement la médiathèque musicale Jellyfin après chaque scan ou import.": "Automatically refreshes your Jellyfin music library after every scan or import.",
        "Tag auto par empreinte + validation texte": "Auto-tag by fingerprint + text validation",
        "Applique tags & UUID MusicBrainz uniquement si l'empreinte AcoustID, le texte existant et la durée (±5s) concordent.": "Applies tags & MusicBrainz UUIDs only when AcoustID fingerprint, existing text, and duration (±5s) match.",
        "Empreinte min (%)": "Min fingerprint (%)",
        "Texte min (%)": "Min text (%)",
        "Lot max (0 = Tout)": "Max batch (0 = All)",
        "Appliquer": "Apply",
        "Cible uniquement les pistes dépourvues de paroles (ni fichier .lrc, ni tag embarqué — zéro écrasement) avec validation Artiste + Titre + Durée (±3s).": "Targets only tracks missing lyrics (no .lrc file or embedded tag — zero overwrite) with Artist + Title + Duration (±3s) validation.",
        "Renommage de champs": "Bulk field rename",
        "Remplace une valeur existante par une valeur cible sur l'ensemble des pistes correspondantes.": "Replaces an existing value with a target value across all matching tracks.",
        "Champ": "Field",
        "Valeur source": "Source value",
        "Respecter la casse": "Case sensitive",
        "Valeur cible": "Target value",
        "Ex: french pop": "e.g. french pop",
        "Renommer": "Rename",
        "Rechercher les doublons": "Find duplicates",

        // Vue Library
        "Rechercher (\"casse\", /exact/)...": "Search (\"case\", /exact/)...",
        "Piste": "Track",
        "Providers texte": "Text providers",
        "Empreinte audio": "Audio fingerprint",
        "Aucune parole": "No lyrics",
        "Importer .lrc": "Import .lrc",
        "Chercher paroles": "Search lyrics",
        "Édition de la piste (mode album)": "Edit track (album mode)",
        "Éditer cette piste": "Edit this track",
        "Éditer la piste (1)": "Edit track (1)",
        "Éditer (0)": "Edit (0)",
        "Erreur : aucune piste sélectionnée.": "Error: no track selected.",
        "Ce fichier n'est plus présent sur le disque.": "This file no longer exists on disk.",
        "Supprimer définitivement le fichier": "Permanently delete file",
        "BPM calculé (brouillon)": "BPM calculated (draft)",
        "Attends la fin du téléchargement pour analyser le BPM.": "Wait for download to finish before analyzing BPM.",
        "Année actuelle : aucune": "Current year: none",
        "Année appliquée": "Year applied",
        "Aucune année de sortie trouvée.": "No release year found.",
        "Dates de sortie (du plus ancien au plus récent)": "Release dates (oldest to newest)",
        "Recherche des dates de sortie (de la plus ancienne à la plus récente)...": "Searching release dates (oldest to newest)...",
        "Rechercher l'année de sortie (du plus ancien au plus récent)": "Search release year (oldest to newest)",
        "Renseigne au moins un titre, un artiste ou un album pour chercher l'année.": "Enter at least a title, artist, or album to search the year.",
        "Genre appliqué": "Genre applied",
        "Genres trouvés": "Genres found",
        "Genres trouvés (piste)": "Genres found (track)",
        "Genres trouvés (album)": "Genres found (album)",
        "Genres trouvés (artiste)": "Genres found (artist)",
        "Rechercher le genre (piste → album → artiste)": "Search genre (track → album → artist)",
        "Sépare plusieurs genres avec / (ex: Pop / Electro)": "Separate multiple genres with / (e.g. Pop / Electro)",
        "Ex: chanson française": "e.g. Indie Rock",
        "Numéro de piste": "Track number",
        "Numéro de piste actuel (DB) — cliquer pour modifier": "Current track number (DB) — click to edit",
        "Numéro de piste appliqué": "Track number applied",
        "Numéro de piste proposé par l'API": "Track number suggested by API",
        "Numéros de piste proposés (par album)": "Suggested track numbers (by album)",
        "Numéroter": "Number",
        "Recherche du numéro de piste dans les albums correspondants...": "Searching track number in matching albums...",
        "Rechercher le numéro de piste dans les albums correspondants": "Search track number in matching albums",
        "Renseigne d'abord le titre de la piste pour trouver son numéro.": "Enter the track title first to find its number.",
        "Aucun numéro de piste correspondant trouvé dans les albums.": "No matching track number found in albums.",
        "Tags récupérés": "Tags fetched",
        "Correspondances trouvées": "Matches found",
        "Aucune correspondance trouvée.": "No matches found.",
        "Critères insuffisants": "Insufficient criteria",
        "Compléter uniquement les champs vides (ne jamais écraser mes tags)": "Fill empty fields only (never overwrite existing tags)",

        // Pochettes & Paroles
        "Pochette actuelle : aucune": "Current cover: none",
        "Cliquer ou déposer": "Click or drop",
        "Cliquer ou déposer une image pour ajouter une pochette": "Click or drop an image to add a cover",
        "Glisser-déposer ou JPG/PNG": "Drag & drop or JPG/PNG",
        "Veuillez sélectionner ou déposer un fichier image (JPG, PNG, WEBP).": "Please select or drop an image file (JPG, PNG, WEBP).",
        "Rechercher une pochette en ligne": "Search cover online",
        "Supprimer la pochette": "Remove cover",
        "Rogner en carré (conserve le centre)": "Crop to square (keeps center)",
        "Étirer en carré (dimension la plus petite vers la plus grande)": "Stretch to square (smallest dimension to largest)",
        "Pochette déjà carrée": "Cover is already square",
        "Pochette rognée (brouillon)": "Cover cropped (draft)",
        "Pochette étirée (brouillon)": "Cover stretched (draft)",
        "Nouvelle pochette sélectionnée": "New cover selected",
        "Nouvelle pochette d'album sélectionnée": "New album cover selected",
        "Nouvelle pochette à appliquer à tout l'album": "New cover to apply to whole album",
        "Pochette sélectionnée pour tout l'album": "Cover selected for whole album",
        "Pochette reprise depuis l'album": "Cover copied from album",
        "Pochette reprise depuis l'album (cliquer pour agrandir)": "Cover copied from album (click to enlarge)",
        "Pochette proposée depuis la discographie": "Cover suggested from discography",
        "Pochette récupérée depuis YouTube": "Cover fetched from YouTube",
        "Pochette obsolète retirée": "Obsolete cover removed",
        "Pochettes différentes": "Different covers",
        "Pochettes présentes dans l'album": "Covers present in album",
        "Pochettes trouvées": "Covers found",
        "Aucune pochette valide trouvée.": "No valid cover found.",
        "Impossible de générer la nouvelle image.": "Unable to generate the new image.",
        "Cliquer pour appliquer à tout l'album": "Click to apply to whole album",
        "Cliquer sur une image pour la sélectionner": "Click an image to select it",

        "Paroles (.lrc & tags)": "Lyrics (.lrc & tags)",
        "Paroles (.lrc)": "Lyrics (.lrc)",
        "Synchronisées (.lrc)": "Synced (.lrc)",
        "Paroles synchronisées (.lrc)": "Synchronized lyrics (.lrc)",
        "Paroles synchronisées (.lrc) — cliquer pour voir / éditer": "Synchronized lyrics (.lrc) — click to view / edit",
        "Paroles texte brut (non synchronisées)": "Plain text lyrics (unsynced)",
        "Paroles texte brut (non synchronisées) — cliquer pour voir / éditer": "Plain text lyrics (unsynced) — click to view / edit",
        "Aucun fichier .lrc ni paroles embarquées dans les tags": "No .lrc file or embedded lyrics in tags",
        "Colle ici les paroles (texte brut ou format synchronisé [mm:ss.xx]), importe un fichier .lrc ou lance une recherche...": "Paste lyrics here (plain text or synced [mm:ss.xx]), import a .lrc file, or search online...",
        "Effacer les paroles (supprimera le .lrc et le tag à l'enregistrement)": "Clear lyrics (will delete .lrc and tag on save)",
        "Paroles trouvées (LRCLIB, NetEase, Lyrics.ovh)": "Lyrics found (LRCLIB, NetEase, Lyrics.ovh)",
        "Aucune parole trouvée pour cette piste.": "No lyrics found for this track.",
        "Récupérer .lrc": "Fetch .lrc",

        // Upgrade Audio & YouTube Music
        "Rechercher et remplacer par un bitrate supérieur": "Search and replace with a higher bitrate",
        "Rechercher et sélectionner manuellement la bonne version": "Search and manually select the right version",
        "Rechercher / Remplacer": "Search / Replace",
        "Écouter": "Listen",
        "Nouvel audio prêt à comparer": "New audio ready to compare",
        "Écoute les 2 lecteurs puis clique sur « Enregistrer ».": "Listen to both players then click \"Save\".",
        "Audio prêt — vérifie et clique sur Enregistrer": "Audio ready — check and click Save",
        "Audio remplacé & tags enregistrés": "Audio replaced & tags saved",
        "Audio remplacé & enregistré en arrière-plan": "Audio replaced & saved in background",
        "Audio non remplacé — Tags sauvegardés": "Audio not replaced — Tags saved",
        "Tags enregistrés — remplacement audio en file": "Tags saved — audio replacement queued",
        "Tags programmés sur le serveur": "Tags scheduled on server",
        "Aucune source audio trouvée.": "No audio source found.",
        "Aucune source supérieure fiable": "No reliable higher-quality source",
        "Aucune source supérieure fiable, mais vos tags ont été enregistrés.": "No reliable higher-quality source, but your tags were saved.",
        "Échec du téléchargement audio": "Audio download failed",
        "Échec audio — Tags sauvegardés sur l'original": "Audio failed — Tags saved on original",
        "Téléchargement audio...": "Downloading audio...",
        "Téléchargement audio en cours... (vous pouvez déjà remplir et enregistrer les tags)": "Downloading audio... (you can already fill and save tags)",
        "Indisponible pendant le téléchargement audio": "Unavailable while downloading audio",
        "Pré-remplir les tags pendant le téléchargement": "Pre-fill tags while downloading",
        "Ils seront appliqués automatiquement dès la fin du téléchargement.": "They will be applied automatically once download completes.",

        // Modale Album & Artiste
        "Édition de l'album": "Edit album",
        "Éditer l'album (1)": "Edit album (1)",
        "Pochette & infos album": "Cover & album info",
        "Pistes de l'album": "Album tracks",
        "Albums présents dans la bibliothèque": "Albums in library",
        "Albums trouvés": "Albums found",
        "Album complet chargé": "Full album loaded",
        "Album mis à jour": "Album updated",
        "Album enregistré — file serveur active": "Album saved — server queue active",
        "Les fichiers de cet album ne sont plus présents sur le disque.": "Files for this album no longer exist on disk.",
        "Aucune tracklist trouvée pour cet album.": "No tracklist found for this album.",
        "Conflit détecté entre le #DB et la piste API : non relié automatiquement": "Conflict detected between DB # and API track: not auto-linked",
        "Résoudre les conflits": "Resolve conflicts",
        "Tout télécharger": "Download all",
        "Piste manquante ajoutée": "Missing track added",
        "Pistes introuvables": "Missing tracks",
        "Supprimer cette piste de l'album (effectif à l'enregistrement)": "Remove this track from album (effective on save)",
        "Aucune fiche éditoriale": "No editorial overview",
        "Aucune critique Wikipedia ou note MusicBrainz trouvée pour cet album.": "No Wikipedia review or MusicBrainz rating found for this album.",
        "Description chargée en brouillon": "Description loaded in draft",
        "Vérifie le texte puis clique sur Enregistrer pour l'écrire dans album.nfo.": "Check the text then click Save to write it into album.nfo.",
        "Une variante introuvable sur le disque a été nettoyée.": "A variant missing from disk was cleaned up.",

        "Discographie en ligne (Albums & Singles)": "Online Discography (Albums & Singles)",
        "Aucun album ou single trouvé pour cet artiste.": "No album or single found for this artist.",
        "Cliquer ou déposer une image pour ajouter folder.jpg": "Click or drop an image to add folder.jpg",
        "Enregistrer folder.jpg": "Save folder.jpg",
        "Fichier folder.jpg retiré du dossier artiste.": "folder.jpg file removed from artist folder.",
        "Photos trouvées": "Photos found",
        "Aucune photo trouvée pour cette recherche.": "No photo found for this search.",

        // Onglet Fichiers, Bibliothèques, Scan, Import & Historique
        "Bibliothèques musicales (racines)": "Music libraries (roots)",
        "Bibliothèque cible": "Target library",
        "Bibliothèque cible (rangement)": "Target library (organization)",
        "Bibliothèque par défaut": "Default library",
        "Bibliothèque par défaut mise à jour": "Default library updated",
        "Bibliothèque principale": "Main library",
        "Bibliothèque retirée": "Library removed",
        "Scanner uniquement cette bibliothèque": "Scan only this library",
        "— Bibliothèques multiples (conserver) —": "— Multiple libraries (keep) —",
        "Route mise à jour": "Path updated",
        "Route refusée": "Path rejected",
        "Indexation, Préparation & Optimisation": "Indexing, Preparation & Optimization",
        "Scan Jellyfin": "Jellyfin Scan",
        "Scan Jellyfin terminé": "Jellyfin scan completed",
        "Scan lancé": "Scan started",
        "Forcer la revérification complète (Rebuild)": "Force full re-check (Rebuild)",
        "Attention — Rebuild complet activé :": "Warning — Full rebuild enabled:",
        "Tous les traitements sont appliqués": "All processing steps are applied",
        "Analyse le dossier musical et prépare automatiquement l'audio, les tags, les visuels et les métadonnées pour Jellyfin.": "Scans the music folder and automatically prepares audio, tags, artwork, and metadata for Jellyfin.",
        "Copie depuis les dossiers sources vers Jellyfin avec classement et création .nfo.": "Copies from source folders to Jellyfin with auto-organization and .nfo creation.",
        "Aucun dossier source configuré.": "No source folder configured.",
        "Importation terminée": "Import completed",
        "Suppression après vérification SHA-256": "Delete after SHA-256 verification",
        "Vérifie l'empreinte SHA-256 avant de supprimer le fichier source": "Verifies SHA-256 checksum before deleting the source file",
        "Recherche et téléchargement YouTube Music": "YouTube Music search and download",
        "Rechercher par mots-clés ou coller un lien (piste ou playlist)": "Search by keywords or paste a link (track or playlist)",
        "Seuls les liens YouTube ou YouTube Music sont acceptés.": "Only YouTube or YouTube Music links are accepted.",
        "Traitement du lien partagé...": "Processing shared link...",
        "Ouverture du lien partagé...": "Opening shared link...",
        "Pochette de la playlist": "Playlist cover",
        "Pochette de la playlist (tu peux cliquer sur Rechercher pour récupérer une pochette HD carrée)": "Playlist cover (you can click Search to fetch a square HD cover)",
        "Pistes de la playlist": "Playlist tracks",
        "Aucune piste exploitable trouvée dans cette playlist.": "No usable tracks found in this playlist.",
        "Impossible de récupérer la playlist.": "Unable to fetch playlist.",
        "Le nom de la chaîne correspond à l'artiste": "Channel name matches artist",
        "Chaîne artiste": "Artist channel",
        "Télécharger": "Download",
        "Téléchargé": "Downloaded",
        "Téléchargement direct terminé": "Direct download completed",
        "Téléchargement échoué": "Download failed",
        "Échec du téléchargement direct": "Direct download failed",
        "Téléchargement déjà pris en charge par le serveur": "Download already handled by server",
        "Téléchargement pris en charge par la file serveur...": "Download handled by server queue...",
        "Récupération des infos & mise en file...": "Fetching info & queuing...",
        "Impossible d'ajouter à la file": "Unable to add to queue",
        "Impossible de lancer le téléchargement.": "Unable to start download.",
        "Impossible de mettre en file le téléchargement.": "Unable to queue download.",
        "Échec de mise en file": "Failed to queue",
        "Cliquer pour annuler ce téléchargement": "Click to cancel this download",
        "Piste d'album téléchargée en arrière-plan": "Album track downloaded in background",
        "Historique des ajouts & téléchargements (30 derniers jours)": "Additions & downloads history (last 30 days)",
        "Aucun élément enregistré sur les 30 derniers jours pour ce filtre.": "No items recorded in the last 30 days for this filter.",
        "Historique purgé": "History cleared",
        "Échec de la purge": "Failed to clear history",
        "Via Scan": "Via Scan",
        "Échecs": "Failed",
        "Échec • Import": "Failed • Import",
        "Échec • Upload": "Failed • Upload",
        "Échec • Piste d'album": "Failed • Album track",
        "Échec • Remplacement": "Failed • Replacement",
        "Échec • YouTube Music": "Failed • YouTube Music",
        "Retirer cet échec de l'historique": "Remove this failure from history",
        "Retirer cette entrée de l'historique": "Remove this entry from history",
        "Cliquer pour ouvrir ou télécharger": "Click to open or download",
        "Vérifie le contenu du fichier.": "Check file contents.",
        "Vérifie le fichier ou réessaie.": "Check the file or try again.",
        "Échec de conversion": "Conversion failed",
        "Échec de la modification": "Edit failed",
        "Échec du traitement": "Processing failed",
        "Échec ou source jugée peu fiable.": "Failed or source deemed unreliable.",
        "échec réseau": "network error",
        "échec téléchargement": "download failed",

        // Onglet Outils (Jellyfin, AcoustID, Cookies, Batch, Déduplication)
        "Synchronisation et réglages": "Synchronization and settings",
        "Serveur Jellyfin connecté": "Jellyfin server connected",
        "Serveur joint et activé.": "Server reached and enabled.",
        "Clé API Jellyfin...": "Jellyfin API key...",
        "Renseigne l'URL du serveur et la clé API Jellyfin.": "Enter the Jellyfin server URL and API key.",
        "Paramètres Jellyfin incomplets": "Incomplete Jellyfin settings",
        "Connexion Jellyfin échouée": "Jellyfin connection failed",
        "Configuration Jellyfin enregistrée": "Jellyfin configuration saved",
        "Configuration Jellyfin refusée": "Jellyfin configuration rejected",
        "Configuration Jellyfin supprimée": "Jellyfin configuration deleted",
        "Activation Jellyfin refusée": "Jellyfin activation rejected",
        "Supprimer la configuration Jellyfin": "Delete Jellyfin configuration",
        "Supprimer la configuration Jellyfin enregistrée en base ?": "Delete saved Jellyfin configuration from database?",
        "Jellyfin notifié": "Jellyfin notified",
        "Rafraîchissement de la médiathèque lancé.": "Library refresh triggered.",
        "Échec du rafraîchissement Jellyfin": "Jellyfin refresh failed",
        "Le rafraîchissement automatique est désactivé.": "Automatic refresh is disabled.",
        "Déclencher immédiatement un rafraîchissement de la médiathèque Jellyfin": "Trigger an immediate refresh of the Jellyfin music library",
        "Contrôle de la bibliothèque musicale Jellyfin": "Jellyfin music library check",
        "Réglages de la bibliothèque musicale Jellyfin": "Jellyfin music library settings",
        "Les réglages de la bibliothèque musicale sont alignés avec Jellytag.": "Music library settings are aligned with Jellytag.",
        "Les réglages de la bibliothèque musicale Jellyfin ont été mis à jour.": "Jellyfin music library settings have been updated.",
        "Vérification Jellyfin terminée": "Jellyfin check completed",
        "Vérification impossible": "Check failed",
        "Impossible de vérifier la bibliothèque Jellyfin.": "Unable to check Jellyfin library.",
        "Impossible de mettre à jour Jellyfin.": "Unable to update Jellyfin.",
        "Conflits résolus": "Conflicts resolved",
        "Échec de la résolution": "Resolution failed",

        "Clé API AcoustID...": "AcoustID API key...",
        "Clé API AcoustID manquante ou désactivée (Outils & Doublons)": "AcoustID API key missing or disabled (Tools & Duplicates)",
        "L'identification AcoustID est désactivée.": "AcoustID identification is disabled.",
        "AcoustID activé": "AcoustID enabled",
        "AcoustID désactivé": "AcoustID disabled",
        "Clé AcoustID valide": "Valid AcoustID key",
        "Clé AcoustID valide et activée": "Valid and enabled AcoustID key",
        "Clé AcoustID invalide": "Invalid AcoustID key",
        "Clé AcoustID manquante": "Missing AcoustID key",
        "Clé AcoustID refusée": "AcoustID key rejected",
        "Clé AcoustID supprimée": "AcoustID key deleted",
        "Saisis une clé API avant de lancer le test.": "Enter an API key before running the test.",
        "Tester la clé auprès d'api.acoustid.org": "Test key with api.acoustid.org",
        "Clé vérifiée auprès d'api.acoustid.org et activée.": "Key verified with api.acoustid.org and enabled.",
        "Clé vérifiée et sauvegardée en base.": "Key verified and saved to database.",
        "Clé validée : la recherche par empreinte audio est disponible.": "Key validated: audio fingerprint search is available.",
        "Supprimer la clé AcoustID": "Delete AcoustID key",
        "Supprimer la clé API AcoustID enregistrée en base ?": "Delete saved AcoustID API key from database?",
        "Aucune clé active.": "No active key.",
        "Afficher / masquer la clé": "Show / hide key",
        "Afficher / masquer la procédure d'export": "Show / hide export procedure",
        "Procédure": "Instructions",
        "Ouvrir dans un nouvel onglet pour vérifier": "Open in a new tab to verify",
        "Fichier cookies.txt détecté": "cookies.txt file detected",
        "Aucun fichier cookies.txt configuré (mode anonyme actif).": "No cookies.txt configured (anonymous mode active).",
        "Fichier cookies.txt invalide ou expiré.": "Invalid or expired cookies.txt file.",
        "cookies.txt importé et valide": "cookies.txt imported and valid",
        "cookies.txt importé mais invalide": "cookies.txt imported but invalid",
        "cookies.txt supprimé": "cookies.txt deleted",
        "Échec de l'import cookies.txt": "cookies.txt import failed",
        "Échec du test cookies.txt": "cookies.txt test failed",
        "Échec session YouTube Music": "YouTube Music session failed",
        "Cookies non exploités": "Cookies not used",
        "Cookies non utilisés pour cette piste (mode sans cookies)": "Cookies not used for this track (cookieless mode)",
        "Supprimer cookies.txt": "Delete cookies.txt",
        "Supprimer le fichier cookies.txt enregistré ?": "Delete saved cookies.txt file?",

        "Paroles .lrc automatiques de précision": "Precision auto-fetch .lrc lyrics",
        "Exiger des paroles synchronisées horodatées (.lrc) uniquement": "Require timestamped synchronized lyrics (.lrc) only",
        "Pistes sans paroles uniquement": "Tracks without lyrics only",
        "Précision min (%)": "Min accuracy (%)",
        "Simuler (Aperçu)": "Simulate (Preview)",
        "Aucune piste du lot n'a franchi le double seuil demandé.": "No track in the batch passed the requested dual threshold.",
        "Champ renommé": "Field renamed",
        "Échec du renommage": "Rename failed",
        "Saisis ou sélectionne la valeur à renommer.": "Enter or select the value to rename.",

        "Cible de la déduplication": "Deduplication target",
        "Pistes (Artiste + Titre)": "Tracks (Artist + Title)",
        "Similarité (%)": "Similarity (%)",
        "Le bouton Empreinte audio est désactivé.": "The Audio Fingerprint button is disabled.",
        "Lance une recherche pour détecter les doublons par similarité ou empreinte audio.": "Run a search to detect duplicates by similarity or audio fingerprint.",
        "Ignorer cette paire (Flèche Bas)": "Ignore this pair (Down Arrow)",
        "Précédent": "Previous",
        "Doublon ignoré": "Duplicate ignored",
        "Doublon restauré": "Duplicate restored",
        "Doublon supprimé": "Duplicate deleted",
        "Impossible d'annuler : le délai de 20 secondes est dépassé.": "Unable to undo: the 20-second window has expired.",
        "Impossible d'enregistrer la paire ignorée.": "Unable to save ignored pair.",
        "Impossible de retirer la paire des ignorés.": "Unable to remove pair from ignored list.",
        "Retirer de la liste des ignorés": "Remove from ignored list",
        "Activation refusée": "Activation rejected",
        "NFO désactivé": "NFO disabled",
        ".lrc désactivé": ".lrc disabled"
    };

    const REGEX_RULES = [
        [/^(\d+) lignes?$/, (_, n) => `${n} ${Number(n) > 1 ? "lines" : "line"}`],
        [/^Calcul de la taille sur (\d+) fichier\(s\)\.\.\.$/, (_, n) => `Calculating file size on ${n} file(s)...`],
        [/^0 \/ (\d+) pistes vérifiées$/, (_, tot) => `0 / ${tot} tracks checked`],
        [/^Paroles vérifiées : (\d+) \/ (\d+)$/, (_, a, b) => `Lyrics checked: ${a} / ${b}`],
        [/^Pistes inspectées : (\d+) \/ (\d+)$/, (_, a, b) => `Tracks inspected: ${a} / ${b}`],
        [/^Extraction des pochettes : (\d+) \/ (\d+)$/, (_, a, b) => `Extracting covers: ${a} / ${b}`],
        [/^Planche (\d+) \/ (\d+)$/, (_, a, b) => `Sheet ${a} / ${b}`],
        [/^(\d+) piste\(s\)$/, (_, n) => `${n} track(s)`],
        [/^(\d+) album\(s\)$/, (_, n) => `${n} album(s)`],
        [/^(.+?) ★$/, (_, name) => `${translateText(name)} ★`],
        [/^Afficher plus \((\d+) piste\(s\) restante\(s\)\)$/, (_, n) => `Show more (${n} track(s) remaining)`],
        [/^(\d+) pistes?$/, (_, n) => `${n} ${Number(n) > 1 ? "tracks" : "track"}`],
        [/^Aujourd'hui à (\d{2}:\d{2})$/, (_, t) => `Today at ${t}`],
        [/^Hier à (\d{2}:\d{2})$/, (_, t) => `Yesterday at ${t}`],
        [/^Compte YouTube Music Premium vérifié • Débit max : (.+)$/, (_, b) => `Verified YouTube Music Premium account • Max bitrate: ${b}`],
        [/^Éditer la fiche de l'artiste \((.+)\)$/, (_, a) => `Edit artist profile (${a})`],
        [/^Définition de la pochette : (.+)$/, (_, d) => `Cover resolution: ${d}`],
        [/^Écart de durée par rapport au fichier local \((.+)\)$/, (_, d) => `Duration delta vs local file (${d})`],
        [/^Supprimer définitivement "(.+)" du dossier Jellyfin \?$/, (_, l) => `Permanently delete "${l}" from the Jellyfin folder?`],
        [/^Pochette (\d+)$/, (_, n) => `Cover ${n}`],
        [/^Ignorés \((\d+)\)$/, (_, n) => `Ignored (${n})`],
        [/^Éditer l'album \((\d+)\)$/, (_, n) => `Edit album (${n})`],
        [/^Éditer la piste \((\d+)\)$/, (_, n) => `Edit track (${n})`],
        [/^Éditer \((\d+)\)$/, (_, n) => `Edit (${n})`],
        [/^(\d+) piste\(s\) analysée\(s\)\.$/, (_, n) => `${n} track(s) analyzed.`],
        [/^(\d+) conflit\(s\) détecté\(s\)\.$/, (_, n) => `${n} conflict(s) detected.`],
    ];

    function detectBrowserLang() {
        const saved = (localStorage.getItem(STORAGE_KEY) || "").toLowerCase().trim();
        if (saved === "fr" || saved === "en") return saved;
        const candidates = Array.isArray(navigator.languages) && navigator.languages.length
            ? navigator.languages
            : [navigator.language || navigator.userLanguage || "en"];
        for (const raw of candidates) {
            const code = String(raw || "").toLowerCase().split("-")[0];
            if (code === "fr") return "fr";
            if (code === "en") return "en";
        }
        return "en";
    }

    let CURRENT_LANG = detectBrowserLang();
    let _observerPaused = false;

    function translateText(raw) {
        if (!raw || typeof raw !== "string") return raw;
        if (CURRENT_LANG === "fr") return raw;
        const leading = raw.match(/^\s*/)[0];
        const trailing = raw.match(/\s*$/)[0];
        const core = raw.trim();
        if (!core) return raw;
        if (Object.prototype.hasOwnProperty.call(FR_TO_EN, core)) {
            return leading + FR_TO_EN[core] + trailing;
        }
        for (const [rx, fn] of REGEX_RULES) {
            const m = core.match(rx);
            if (m) return leading + fn(...m) + trailing;
        }
        return raw;
    }

    function t(key, vars = null) {
        let out = translateText(key);
        if (vars && typeof vars === "object") {
            for (const [k, v] of Object.entries(vars)) {
                out = out.replaceAll(`{${k}}`, String(v ?? ""));
            }
        }
        return out;
    }

    const ATTRS_TO_TRANSLATE = ["placeholder", "title", "aria-label"];
    const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TEXTAREA", "CODE", "PRE", "SVG", "PATH"]);
    const _trackedTextNodes = new Set();
    const _trackedElements = new Set();

    function processElement(el) {
        if (!el || el.nodeType !== 1) return;
        if (el.tagName !== "TEXTAREA" && SKIP_TAGS.has(el.tagName)) return;
        let hasAttr = false;
        for (const attr of ATTRS_TO_TRANSLATE) {
            if (!el.hasAttribute(attr)) continue;
            hasAttr = true;
            const origKey = `_i18n_orig_${attr}`;
            const curVal = el.getAttribute(attr);
            if (el[origKey] === undefined) {
                el[origKey] = curVal;
            } else if (CURRENT_LANG === "en" && curVal !== translateText(el[origKey])) {
                el[origKey] = curVal;
            }
            const nextVal = CURRENT_LANG === "fr" ? el[origKey] : translateText(el[origKey]);
            if (curVal !== nextVal) el.setAttribute(attr, nextVal);
        }
        if (hasAttr) _trackedElements.add(el);
    }

    function processTextNode(node) {
        if (!node || node.nodeType !== 3) return;
        const parent = node.parentElement;
        if (!parent || SKIP_TAGS.has(parent.tagName)) return;
        const cur = node.nodeValue;
        if (!cur || !cur.trim()) return;
        if (node._i18nOrig === undefined) {
            // Ne mémoriser et traduire que si une traduction existe réellement
            const tr = translateText(cur);
            if (tr === cur && CURRENT_LANG === "en") return;
            node._i18nOrig = cur;
        } else if (CURRENT_LANG === "en" && cur !== translateText(node._i18nOrig)) {
            node._i18nOrig = cur;
        }
        _trackedTextNodes.add(node);
        const target = CURRENT_LANG === "fr" ? node._i18nOrig : translateText(node._i18nOrig);
        if (cur !== target) node.nodeValue = target;
    }

    function scanSubtree(root) {
        if (!root) return;
        if (root.nodeType === 1) {
            if (SKIP_TAGS.has(root.tagName)) return;
            processElement(root);
        } else if (root.nodeType === 3) {
            processTextNode(root);
            return;
        }
        const walker = document.createTreeWalker(
            root,
            NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
            {
                acceptNode(node) {
                    if (node.nodeType === 1 && SKIP_TAGS.has(node.tagName)) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    return NodeFilter.FILTER_ACCEPT;
                }
            }
        );
        let n = walker.currentNode;
        while (n) {
            if (n.nodeType === 1) processElement(n);
            else if (n.nodeType === 3) processTextNode(n);
            n = walker.nextNode();
        }
    }

    function applyI18nDom(root = document) {
        _observerPaused = true;
        try {
            document.documentElement.lang = CURRENT_LANG;
            const langBtn = document.getElementById("lang-toggle-btn");
            if (langBtn) {
                langBtn.textContent = CURRENT_LANG.toUpperCase();
                langBtn.title = CURRENT_LANG === "fr" ? "Switch language to English" : "Passer l'interface en Français";
            }
            if (root !== document) {
                scanSubtree(root);
                return;
            }
            // Si déjà indexé, mise à jour directe O(k) uniquement sur les nœuds traduisibles (pas tout le DOM)
            if (_trackedTextNodes.size > 0 || _trackedElements.size > 0) {
                _trackedTextNodes.forEach((node) => {
                    if (!node.isConnected) { _trackedTextNodes.delete(node); return; }
                    const target = CURRENT_LANG === "fr" ? node._i18nOrig : translateText(node._i18nOrig);
                    if (node.nodeValue !== target) node.nodeValue = target;
                });
                _trackedElements.forEach((el) => {
                    if (!el.isConnected) { _trackedElements.delete(el); return; }
                    processElement(el);
                });
            } else if (CURRENT_LANG === "en" && document.body) {
                scanSubtree(document.body);
            }
        } finally {
            _observerPaused = false;
        }
    }

    const _origConfirm = window.confirm.bind(window);
    window.confirm = (msg) => _origConfirm(translateText(String(msg ?? "")));

    let _pendingRoots = new Set();
    let _flushScheduled = false;

    function flushPendingMutations() {
        _flushScheduled = false;
        if (CURRENT_LANG === "fr" || _pendingRoots.size === 0) {
            _pendingRoots.clear();
            return;
        }
        _observerPaused = true;
        try {
            _pendingRoots.forEach((node) => {
                if (node && node.isConnected) scanSubtree(node);
            });
            _pendingRoots.clear();
        } finally {
            _observerPaused = false;
        }
    }

    function startObserver() {
        if (CURRENT_LANG === "en") applyI18nDom(document);
        else {
            const langBtn = document.getElementById("lang-toggle-btn");
            if (langBtn) langBtn.textContent = "FR";
        }
        if (!document.body) return;
        const obs = new MutationObserver((mutations) => {
            if (_observerPaused || CURRENT_LANG === "fr") return;
            for (const m of mutations) {
                if (m.type === "characterData") _pendingRoots.add(m.target);
                else if (m.type === "attributes") _pendingRoots.add(m.target);
                else if (m.type === "childList") {
                    m.addedNodes.forEach((n) => _pendingRoots.add(n));
                }
            }
            if (!_flushScheduled && _pendingRoots.size > 0) {
                _flushScheduled = true;
                requestAnimationFrame(flushPendingMutations);
            }
        });
        obs.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ATTRS_TO_TRANSLATE,
        });
    }

    function setLanguage(lang) {
        CURRENT_LANG = String(lang || "").toLowerCase().startsWith("fr") ? "fr" : "en";
        localStorage.setItem(STORAGE_KEY, CURRENT_LANG);
        applyI18nDom(document);
    }

    function toggleLanguage() {
        setLanguage(CURRENT_LANG === "fr" ? "en" : "fr");
    }

    window.JELLYTAG_I18N = { getLang: () => CURRENT_LANG, setLanguage, toggleLanguage, t, applyI18nDom };
    window.t = t;
    window.applyI18nDom = applyI18nDom;
    window.setJellytagLanguage = setLanguage;
    window.toggleJellytagLanguage = toggleLanguage;

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", startObserver);
    } else {
        startObserver();
    }
})();
