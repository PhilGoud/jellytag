// --- JELLYTAG I18N ENGINE (AUTO BROWSER LANG + LIVE DOM & TOAST TRANSLATOR) ---
(() => {
    const STORAGE_KEY = "jellytag_lang";

    const FR_TO_EN = {
        "Analyse...": "Analyzing...",
        "Bibliothèque marquée Fixe": "Library marked as Fixed",
        "Bibliothèque renommée": "Library renamed",
        "Chargement de l'historique...": "Loading history...",
        "Chargement...": "Loading...",
        "Effacer le filtre": "Clear filter",
        "Erreur d'importation": "Import error",
        "Erreur lors du traitement de l'image.": "Error while processing image.",
        "Erreur serveur": "Server error",
        "Impossible d'importer vers une bibliothèque :ro.": "Cannot import into a :ro library.",
        "Mise à jour partielle": "Partial update",
        "Mode Fixe désactivé": "Fixed mode disabled",
        "Mode bibliothèque mis à jour": "Library mode updated",
        "Piste introuvable": "Track not found",
        "Recharge la page ou lance un scan pour retrouver le fichier.": "Reload the page or run a scan to locate the file.",
        "Renseigne au moins le titre ou l'artiste pour chercher les paroles.": "Enter at least a title or artist to search for lyrics.",
        "Renseigne au moins un titre, un artiste ou un album pour chercher le genre.": "Enter at least a title, artist, or album to search for the genre.",
        "Retour au mode sans cookies.": "Switched back to cookie-free mode.",
        "Saisis une recherche ou colle un lien YouTube / YouTube Music.": "Enter a search query or paste a YouTube / YouTube Music link.",
        "Tempo BPM (pour Smart Mix Jellyfin) — modifiable manuellement": "BPM tempo (for Jellyfin Smart Mix) — manually editable",
        "Tout upgrader": "Upgrade all",
        "Tri : Avec paroles d'abord": "Sort: With lyrics first",
        "Tri : N° piste (↑)": "Sort: Track # (↑)",
        "Tri : N° piste (↓)": "Sort: Track # (↓)",
        "Tri : Sans paroles d'abord": "Sort: Without lyrics first",
        "conflit détecté": "conflict detected",
        "conflits détectés": "conflicts detected",
        "entrée supprimée": "entry deleted",
        "entrées supprimées": "entries deleted",
        "fichier traité": "file processed",
        "fichiers traités": "files processed",
        "piste affichée": "track displayed",
        "piste analysée": "track analyzed",
        "piste renumérotée": "track renumbered",
        "piste synchronisée": "track synced",
        "pistes affichées": "tracks displayed",
        "pistes analysées": "tracks analyzed",
        "pistes renumérotées": "tracks renumbered",
        "pistes synchronisées": "tracks synced",
        "point nécessite": "item requires",
        "points nécessitent": "items require",
        "Expiré / Révoqué": "Expired / Revoked",
        "Cookies YouTube Music expirés ou invalides": "YouTube Music cookies expired or invalid",
        "Attention : cookies.txt expiré ou invalide (mode anonyme actif)": "Warning: cookies.txt expired or invalid (anonymous mode active)",
        "Session YouTube Music expirée ou révoquée par YouTube (ré-exporte cookies.txt en navigation privée).": "YouTube Music session expired or revoked by YouTube (re-export cookies.txt in a private window).",
        "Session YouTube Music expirée ou révoquée (ré-exporte cookies.txt depuis /robots.txt en privé).": "YouTube Music session expired or revoked (re-export cookies.txt from /robots.txt in a private window).",
        "Flux YouTube Music bloqué (HTTP 403) — vérifie ytdlp-pot ou ré-exporte cookies.txt en navigation privée.": "YouTube Music stream blocked (HTTP 403) — check ytdlp-pot or re-export cookies.txt in a private window.",
        "Actif (env)": "Active (env)",
        "Connexion Jellyfin valide": "Valid Jellyfin connection",
        "Impossible de tester la connexion Jellyfin.": "Unable to test Jellyfin connection.",
        "Suppression Jellyfin impossible": "Unable to delete Jellyfin configuration",
        "Supprimer la configuration Jellyfin enregistrée ?": "Delete saved Jellyfin configuration?",
        "Envoi...": "Sending...",
        "Valeur source manquante": "Missing source value",
        "Renommage...": "Renaming...",
        "Bibliothèque en lecture seule": "Read-only library",
        "Aucune modification possible sur une bibliothèque :ro.": "No modifications allowed on a :ro library.",
        "Aucune piste correspondante trouvée.": "No matching tracks found.",
        "Erreur lors du renommage": "Rename error",
        "Impossible de renommer le champ.": "Unable to rename field.",
        "N° de piste": "Track #",
        "Dimensions pochette": "Cover dimensions",
        "Bitrate": "Bitrate",
        "Aucune parole — cliquer pour en ajouter": "No lyrics — click to add",
        "Tous les tags, pochette & providers": "All tags, cover & providers",
        "Ouvrir la modale de l'album": "Open album modal",
        "Ouvrir la modale de l'artiste": "Open artist modal",
        "Retirer ce filtre": "Remove this filter",
        "Titre manquant": "Missing title",
        "Artiste manquant": "Missing artist",
        "Album manquant": "Missing album",
        "Afficher les pistes de cet artiste": "Show tracks from this artist",
        "Aucune photo": "No photo",
        "Afficher les pistes de cet album": "Show tracks from this album",
        "Recherche des tracklists sur iTunes, Deezer et MusicBrainz...": "Searching tracklists on iTunes, Deezer, and MusicBrainz...",
        "Analyse acoustique et interrogation AcoustID...": "Analyzing audio and querying AcoustID...",
        "Recherche d'album sur iTunes, Deezer et MusicBrainz...": "Searching albums on iTunes, Deezer, and MusicBrainz...",
        "Recherche de pochettes sur iTunes, Deezer et MusicBrainz...": "Searching covers on iTunes, Deezer, and MusicBrainz...",
        "Recherche du genre musical...": "Searching musical genre...",
        "Recherche des paroles sur LRCLIB, NetEase et Lyrics.ovh...": "Searching lyrics on LRCLIB, NetEase, and Lyrics.ovh...",
        "Initialisation de la recherche YouTube Music...": "Initializing YouTube Music search...",
        "Recherche en cours...": "Searching...",
        "(bascule en mode anonyme 128k max)": "(falling back to anonymous 128k max mode)",
        "Erreur lors de l'analyse acoustique.": "Error during acoustic analysis.",
        "Tu peux quand même cliquer sur": "You can still click",
        "pour récupérer une nouvelle version audio, ou sur": "to fetch a new audio version, or",
        "en bas de la modale.": "at the bottom of the modal.",
        "Recherche sur iTunes, Deezer et MusicBrainz...": "Searching iTunes, Deezer, and MusicBrainz...",
        "Correspondances AcoustID (empreinte audio)": "AcoustID matches (audio fingerprint)",
        "Sources audio disponibles": "Available audio sources",
        "Flux extrait avec ta session cookies.txt": "Stream extracted with your cookies.txt session",
        "Session YouTube Music valide": "Valid YouTube Music session",
        "Test session YTM...": "Testing YTM session...",
        "Session YouTube Music active": "Active YouTube Music session",
        "Impossible de tester la session YTM.": "Unable to test YTM session.",
        "Erreur lors de la recherche yt-dlp.": "Error during yt-dlp search.",
        "Passer l'interface en Français": "Switch interface to French",
        "Trier les pistes": "Sort tracks",
        "Ordre de tri des albums": "Album sort order",
        "Guillemets \"...\" pour la casse exacte ; / au début ou à la fin (/texte/) pour exclure ce qui précède ou suit": "Quotes \"...\" for exact case; / at start or end (/text/) to exclude what precedes or follows",
        "Ne déplace ni ne renomme les fichiers (métadonnées et remplacement sur place uniquement)": "Does not move or rename files (metadata and in-place replacement only)",
        "Tous les modes (Par défaut, Fixe & ReadOnly)": "All modes (Default, Fixed & ReadOnly)",
        "Indexation & atlas (lecture seule) :": "Indexing & atlas (read-only):",
        "lecture des tags, durée réelle (": "reading tags, true duration (",
        "), empreintes acoustiques Chromaprint (doublons) et génération des planches d'atlas.": "), Chromaprint audio fingerprints (duplicates), and atlas sheet generation.",
        "Multi-bibliothèques & Rebuild :": "Multi-libraries & Rebuild:",
        "renommage au clic, scan individuel et option Rebuild complet (réindexation forcée et régénération de l'atlas).": "click-to-rename, individual library scan, and Full Rebuild option (forced reindexing and atlas regeneration).",
        "Mode Fixe (cadenas fermé)": "Fixed mode (closed padlock)",
        "Scan 100 % passif :": "100% passive scan:",
        "le scan ne modifie aucun fichier audio, ne déplace/renomme rien et ne crée aucun fichier annexe (cover.jpg, folder.jpg, album.nfo, artist.nfo, .lrc).": "scans never modify audio files, never move/rename anything, and never create sidecar files (cover.jpg, folder.jpg, album.nfo, artist.nfo, .lrc).",
        "Éditions manuelles uniquement :": "Manual edits only:",
        "les modifications (tags, pochettes et paroles embarquées, remplacement audio sur place) ne s'appliquent que lors d'un enregistrement manuel depuis la bibliothèque.": "modifications (tags, embedded cover art and lyrics, in-place audio replacement) only apply when manually saving from the library.",
        "Par défaut uniquement": "Default mode only",
        "Audio & tags automatiques :": "Automatic audio & tags:",
        "optimisation": "optimization",
        "M4A/MP4, normalisation": "M4A/MP4, normalizing",
        "(piste & album), nettoyage des tags génériques,": "(track & album), generic placeholder cleanup,",
        "et séparation des": "and splitting of",
        "Visuels, paroles & NFO :": "Artwork, lyrics & NFO:",
        "synchro bidirectionnelle": "two-way sync",
        "↔ tags (JPEG standard, meilleure résolution) et": "↔ tags (standard JPEG, highest resolution) and",
        "↔ paroles embarquées, mise à jour": "↔ embedded lyrics, updating",
        "et photo artiste": "and auto artist photo",
        "auto (Deezer ≥ 95 %).": "(Deezer ≥ 95%).",
        "Rangement & hygiène :": "Organization & hygiene:",
        "normalisation Title Case, classement dans": "Title Case normalization, filing into",
        ", conservation du plus gros fichier en doublon, suppression des fichiers vides (0 octet) et dossiers orphelins, retrait des suffixes": ", keeping largest file on duplicates, removing empty files (0 bytes) and orphan folders, stripping",
        "Si liée à Jellyfin": "When linked to Jellyfin",
        "Synchronisation serveur :": "Server synchronization:",
        "notification ciblée de Jellyfin en fin de scan ou d'édition pour actualiser immédiatement les médiathèques associées.": "targeted Jellyfin notification at the end of a scan or edit to immediately refresh linked libraries.",
        "Résultats": "Results",
        "Ouvre une": "Open a",
        "Dans": "In",
        "Exporte les cookies au format": "Export cookies in",
        "0 = toutes les pistes éligibles": "0 = all eligible tracks",
        "0 = toutes les pistes sans paroles": "0 = all tracks without lyrics",
        "Cliquer pour charger toutes les pistes de cet album dans la modale": "Click to load all tracks from this album into the modal",
        "Écrasera l'original uniquement si tu cliques sur Enregistrer": "Will overwrite the original only if you click Save",
        "Annuler ce remplacement audio et supprimer le fichier temporaire": "Cancel this audio replacement and delete the temporary file",
        "Importer une pochette": "Import cover",
        "Plusieurs artistes distincts : cliquer pour unifier ou laisser tel quel": "Multiple distinct artists: click to unify or leave as is",
        "Plusieurs artistes d'album distincts : cliquer pour unifier ou laisser tel quel": "Multiple distinct album artists: click to unify or leave as is",
        "Calculer / recalculer le BPM depuis l'audio": "Compute / recompute BPM from audio",
        "Relancer cette recherche avec les tags actuels du formulaire": "Re-run this search with the current form tags",
        "Aucune": "None",
        "Importer un fichier .lrc ou .txt": "Import a .lrc or .txt file",
        "Fermer (Échap)": "Close (Esc)",
        "Cliquer pour renommer la bibliothèque": "Click to rename library",
        "Basculer le mode Fixe (sans déplacer ni renommer les fichiers)": "Toggle Fixed mode (without moving or renaming files)",
        "Chemin et nom de fichier verrouillés (bibliothèque fixe)": "File path and name locked (Fixed library)",
        "Bibliothèque fixe (cliquer pour déverrouiller)": "Fixed library (click to unlock)",
        "Verrouiller en mode fixe": "Lock in Fixed mode",
        "Confirmation": "Confirmation",
        "Confirmer": "Confirm",
        "Attention": "Warning",
        "Par défaut": "Default",
        "Rebuild complet activé": "Full Rebuild enabled",
        "La base des pistes sera entièrement réindexée et toutes les planches de l'atlas seront régénérées.": "The track database will be completely reindexed and all atlas sheets will be regenerated.",
        "Bibliothèques Par défaut": "Default libraries",
        "Normalisation des tags et noms de fichiers (Title Case, classement Artiste/Album/01 - Titre.ext), ReplayGain EBU R128 et faststart M4A.": "Tag and filename normalization (Title Case, filing into Artist/Album/01 - Title.ext), EBU R128 ReplayGain, and M4A faststart.",
        "Synchronisation bidirectionnelle de .lrc, cover.jpg et album.nfo / artist.nfo (le fichier le plus volumineux est conservé en cas de doublon).": "Two-way sync of .lrc, cover.jpg, and album.nfo / artist.nfo (largest file is kept on duplicate conflicts).",
        "Bibliothèques Fixes (cadenas fermé)": "Fixed libraries (closed padlock)",
        "Scan 100 % passif : indexation, durée réelle et empreintes acoustiques uniquement.": "100% passive scan: indexing, true duration, and audio fingerprints only.",
        "Aucun déplacement, renommage ni écriture sur disque (ni tags, ni cover.jpg, folder.jpg, album.nfo, artist.nfo ou .lrc).": "No moving, renaming, or disk writes (no tags, cover.jpg, folder.jpg, album.nfo, artist.nfo, or .lrc).",
        "Bibliothèques ReadOnly (:ro)": "ReadOnly libraries (:ro)",
        "Indexation et empreintes acoustiques en lecture seule : toute écriture ou suppression est bloquée.": "Read-only indexing and audio fingerprints: all writes and deletions are blocked.",
        "Bibliothèques synchronisées": "Libraries to sync",
        "Jellyfin sera notifié à la fin du scan si le serveur est lié.": "Jellyfin will be notified at the end of the scan if linked.",
        "Scanner la bibliothèque": "Scan library",
        "Lancer la synchronisation des bibliothèques": "Start library synchronization",
        "Purger l'historique": "Purge history",
        "Purger définitivement": "Permanently purge",
        "Retirer la bibliothèque": "Remove library",
        "Vos fichiers audio et dossiers sur le disque seront conservés intacts ; seules les données associées dans Jellytag (pistes en base, historique d'import/scan) seront supprimées.": "Your audio files and folders on disk will remain untouched; only Jellytag database records (tracks, import/scan history) will be removed.",
        "Retirer": "Remove",
        "Appliquer l'Auto-Tag": "Apply Auto-Tag",
        "Télécharger les paroles": "Download lyrics",
        "Configurer Jellyfin": "Configure Jellyfin",
        "Appliquer les réglages recommandés sur la bibliothèque musicale Jellyfin (métadonnées locales activées, téléchargeurs distants désactivés) ?": "Apply recommended settings to the Jellyfin music library (local metadata enabled, remote scrapers disabled)?",
        "Édition par lot": "Batch edit",
        "Continuer": "Continue",
        "Format non pris en charge": "Unsupported format",
        "Erreur d'enregistrement": "Save error",
        "Aucune piste sélectionnée": "No track selected",
        "Supprimer la piste": "Delete track",
        "Valide": "Valid",
        "Supprimer la bibliothèque": "Delete library",
        "Lecture seule (:ro) : modifications et suppression interdites": "Read-only (:ro): modifications and deletion disabled",
        "Agrandir la pochette": "Enlarge cover",
        "Identifier via l'empreinte audio AcoustID": "Identify via AcoustID audio fingerprint",
        "Chemins traduits auto": "Auto-translated paths",
        "NFO local OK": "Local NFO OK",
        ".lrc local OK": "Local .lrc OK",
        "Aucune médiathèque musicale trouvée sur Jellyfin.": "No music library found on Jellyfin.",
        "Aucun conflit détecté.": "No conflicts detected.",
        "Conseil de performance : chemin musical direct": "Performance tip: direct music path",
        "Bibliothèque locale (non liée à Jellyfin)": "Local library (not linked to Jellyfin)",
        "Présent sur Jellyfin": "Present on Jellyfin",
        "Stopper": "Stop",
        "Sélection stricte des pistes sans paroles...": "Strict selection of tracks without lyrics...",
        "Sélection des pistes éligibles...": "Selecting eligible tracks...",

        "Importe un export Netscape (renommé automatiquement en cookies.txt).": "Import a Netscape export (automatically renamed to cookies.txt).",
        "Importe un export Netscape (renommé automatiquement en": "Import a Netscape export (automatically renamed to",

        "Pour éviter que YouTube ne révoque les cookies par rotation en arrière-plan, effectue l'export avec l'extension": "To prevent YouTube from revoking cookies via background rotation, export them using the",
        "(autorisée en navigation privée) :": "(allowed in private browsing):",
        "1. Ouvre une": "1. Open a",
        "nouvelle fenêtre de navigation privée": "new private/incognito window",
        "et connecte-toi à ton compte sur :": "and sign in to your account at:",
        "Copier": "Copy",
        "Copié": "Copied",
        "Copié !": "Copied!",
        "2. Dans": "2. In",
        "ce même onglet privé": "this same private tab",
        ", colle et ouvre cette page statique (fige la rotation des cookies) :": ", paste and open this static page (freezes cookie rotation):",
        "3. Exporte les cookies au format": "3. Export cookies in",
        "depuis cette page,": "format from this page,",
        "ferme immédiatement la fenêtre privée": "immediately close the private window",
        "sans revenir en arrière, puis importe le fichier ici.": "without going back, then upload the file here.",

        "paires restantes à traiter": "pairs left to process",
        "paire restante à traiter": "pair left to process",

        "Recherche de photos sur Deezer, Wikimedia et Wikipedia...": "Searching photos on Deezer, Wikimedia and Wikipedia...",
        "Pistes de l'album": "Album tracks",
        "Pistes de l'album (": "Album tracks (",
        "Pistes sélectionnées": "Selected tracks",
        "Pistes sélectionnées (": "Selected tracks (",
        "Durée totale :": "Total duration:",
        "Durée totale": "Total duration",

        "Existant (folder.jpg)": "Existing (folder.jpg)",
        "Recherche en ligne (Deezer, Wikimedia Commons, Wikipedia)": "Online search (Deezer, Wikimedia Commons, Wikipedia)",
        "Chercher albums / singles": "Search albums / singles",
        "Importer une photo": "Upload a photo",
        "Supprimer folder.jpg": "Delete folder.jpg",
        "Voir les pistes": "View tracks",

        "Non modifiable en vue album": "Not editable in album view",
        "Durée totale :": "Total duration:",

        "ReadOnly": "ReadOnly",
        "/import/nouveaux_albums": "/import/new_albums",

        "Traitement des doublons": "Duplicate resolution",
        "Paire active": "Active pair",
        "Ignorer": "Ignore",
        "Passer": "Skip",
        "Ignoré": "Ignored",
        "Ne plus ignorer": "Unignore",
        "Pochettes différentes": "Different covers",
        "CARTE A": "CARD A",
        "CARTE B": "CARD B",
        "ARTISTE A": "ARTIST A",
        "ARTISTE B": "ARTIST B",
        "Garder A (supprimer B)": "Keep A (delete B)",
        "Garder B (supprimer A)": "Keep B (delete A)",
        "Fusionner vers A": "Merge into A",
        "Fusionner vers B": "Merge into B",
        "Reprendre": "Resume",
        "Aucun doublon restant à traiter": "No duplicates left to process",
        "Recherche des doublons en cours...": "Searching for duplicates...",
        "Annuler la dernière action (↑)": "Undo last action (↑)",

        "Cookies YouTube Music": "YouTube Music Cookies",
        "Champ à modifier": "Field to modify",
        "Respecter exactement la casse (majuscules / minuscules)": "Match exact case (uppercase / lowercase)",
        "Détection & traitement des doublons": "Duplicate detection & resolution",
        "Compare et résout les pistes, albums ou artistes similaires dans une vue comparative plein écran.": "Compare and resolve similar tracks, albums, or artists in a fullscreen comparison view.",
        "Trier par": "Sort by",
        "Similarité (↓)": "Similarity (↓)",
        "Similarité (↑)": "Similarity (↑)",
        "Nom / Titre (A → Z)": "Name / Title (A → Z)",
        "Taille / Bitrate (↓)": "Size / Bitrate (↓)",
        "Filtre texte": "Text filter",
        "Entre 2 bibliothèques": "Across 2 libraries",
        "Inclut les ignorés": "Include ignored",

        "— réindexe toute la base, retraite les fichiers inchangés et régénère toutes les planches de l'atlas.": "— reindexes the entire database, reprocesses unchanged files, and regenerates all atlas sheets.",
        "Traitements en cours": "Running tasks",

        "Plusieurs": "Multiple",
        "Plusieurs albums": "Multiple albums",
        "Plusieurs genres": "Multiple genres",
        "Note & Description de l'album (album.nfo)": "Album Rating & Review (album.nfo)",
        "UUID MusicBrainz actif": "MusicBrainz UUID active",
        "Note /10": "Rating /10",
        "Chercher description": "Fetch review",
        "Critique ou présentation de l'album affichée dans Jellyfin (enregistrée dans album.nfo uniquement si tu cliques sur Enregistrer)...": "Album review or description displayed in Jellyfin (saved to album.nfo only when you click Save)...",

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
        "Empreintes audio (Chromaprint)": "Audio fingerprints (Chromaprint)",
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
        "Durée AcoustID": "AcoustID duration",
        "prête à être scannée": "ready to be scanned",
        "Suppression en attente": "Deletion pending",
        "Toucher pour choisir": "Tap to choose",
        "Version": "Version",
        "Live, Instrumental,...": "Live, Instrumental,...",
        "Tag de version / sous-titre (TIT3 en ID3, SUBTITLE en Vorbis/MP4)": "Version / subtitle tag (TIT3 in ID3, SUBTITLE in Vorbis/MP4)",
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
        ".lrc désactivé": ".lrc disabled",
        "Lancer le scan": "Start scan",
        "Scanner la bibliothèque « {name} »": "Scan library \"{name}\"",
        "Texte brut": "Plain text",
        "Charger ces paroles en texte brut (sans horodatages)": "Load these lyrics as plain text (without timestamps)",
        "Sans timing": "No timing",
        "Utiliser": "Use"
    };

    const REGEX_RULES = [
        [/^Connecté à (.+?) • Rafraîchissement automatique après scan \/ import\.$/i, (_, srv) => `Connected to ${srv} • Auto-refresh after scan / import.`],
        [/^Serveur (.+?) joint et activé\.$/i, (_, srv) => `Server ${srv} reached and enabled.`],
        [/^Synchronisation automatique active avec (.+?)\.$/i, (_, srv) => `Automatic sync active with ${srv}.`],
        [/^Rafraîchissement lancé sur (\d+) médiathèques? musicales?\.$/i, (_, n) => `Refresh triggered on ${n} music ${Number(n) === 1 ? "library" : "libraries"}.`],
        [/^(\d+) pistes? modifiées? \((.+?) → (.+?)\)\.?$/i, (_, n, src, dst) => `${n} ${Number(n) === 1 ? "track" : "tracks"} updated (${src} → ${dst}).`],
        [/^Trier par\s+(.+)$/i, (_, col) => `Sort by ${translateText(col)}`],
        [/^Artiste\s*:\s*(.+)$/i, (_, a) => `Artist: ${a}`],
        [/^Album\s*:\s*(.+)$/i, (_, a) => `Album: ${a}`],
        [/^(\d{4})\s*•\s*(\d+)\s+pistes?$/i, (_, y, n) => `${y} • ${n} ${Number(n) === 1 ? "track" : "tracks"}`],
        [/^Pistes de l'album \((\d+)\)$/i, (_, n) => `Album tracks (${n})`],
        [/^Durée totale\s*:\s*(.+)$/i, (_, d) => `Total duration: ${d}`],
        [/^Tout télécharger \((\d+)\)$/i, (_, n) => `Download all (${n})`],
        [/^Pochette actuelle\s*:\s*(.+)$/i, (_, dim) => `Current cover: ${dim}`],
        [/^—\s*(.+?)\s*•\s*(\d+)\s+pistes?$/i, (_, prefix, n) => `— ${prefix} • ${n} ${Number(n) === 1 ? "track" : "tracks"}`],
        [/^Erreur lors de la recherche\s*:\s*(.+)$/i, (_, err) => `Search error: ${translateText(err)}`],
        [/^Erreur lors de l\'analyse acoustique\s*:\s*(.+)$/i, (_, err) => `Acoustic analysis error: ${translateText(err)}`],
        [/^Erreur lors de la recherche d\'album\s*:\s*(.+)$/i, (_, err) => `Album search error: ${translateText(err)}`],
        [/^Erreur lors de la recherche de pochettes\s*:\s*(.+)$/i, (_, err) => `Cover search error: ${translateText(err)}`],
        [/^Erreur lors de la recherche d\'année\s*:\s*(.+)$/i, (_, err) => `Year search error: ${translateText(err)}`],
        [/^Erreur lors de la recherche de genre\s*:\s*(.+)$/i, (_, err) => `Genre search error: ${translateText(err)}`],
        [/^Erreur lors de la recherche du numéro de piste\s*:\s*(.+)$/i, (_, err) => `Track number search error: ${translateText(err)}`],
        [/^Erreur lors de la recherche des paroles\s*:\s*(.+)$/i, (_, err) => `Lyrics search error: ${translateText(err)}`],
        [/^Année actuelle\s*:\s*(.+)$/i, (_, y) => `Current year: ${y}`],
        [/^Genre actuel\s*:\s*(.+)$/i, (_, g) => `Current genre: ${g}`],
        [/^Piste actuelle\s*:\s*(.+)$/i, (_, trk) => `Current track: ${trk}`],
        [/^Compte Premium actif \((\d+) kbps AAC débloqué\)\.$/i, (_, br) => `Active Premium account (${br} kbps AAC unlocked).`],
        [/^Compte gratuit détecté \(plafonné à (\d+) kbps\)\.$/i, (_, br) => `Free account detected (capped at ${br} kbps).`],
        [/^Compte gratuit \((\d+k)\)$/i, (_, br) => `Free account (${br})`],
        [/^Session valide mais compte sans abonnement Premium \(plafonné à (\d+) kbps\)$/i, (_, br) => `Valid session, but account has no Premium subscription (capped at ${br} kbps)`],
        [/^Tri des (\d+) sources? audio trouvées?\.\.\.$/i, (_, n) => `Sorting ${n} audio ${Number(n) === 1 ? "source" : "sources"} found...`],
        [/^Étape (\d+)\/(\d+) — Recherche de « (.+) » sur YouTube Music \((.+)\)\.\.\.$/i, (_, s, tot, q, mode) => {
            const mEn = /avec session cookies/i.test(mode) ? "with cookies session" : (/sans cookies|anonyme/i.test(mode) ? "without cookies" : mode);
            return `Step ${s}/${tot} — Searching "${q}" on YouTube Music (${mEn})...`;
        }],
        [/^Étape (\d+)\/(\d+) — Analyse audio du candidat (\d+)\/(\d+) : « (.+) »\.\.\.$/i, (_, s, tot, idx, cnt, title) => `Step ${s}/${tot} — Analyzing audio for candidate ${idx}/${cnt}: "${title}"...`],
        [/^Étape (\d+)\/(\d+) — (.+)$/i, (_, s, tot, rest) => `Step ${s}/${tot} — ${translateText(rest)}`],
        [/^Connexion interrompue avec le serveur \((.+)\)\. Réessaie dans quelques secondes\.$/i, (_, err) => `Connection to server interrupted (${err}). Try again in a few seconds.`],
        [/^Haute qualité\s*:\s*(.+)$/i, (_, q) => `High quality: ${q}`],
        [/^Qualité correcte\s*:\s*(.+)$/i, (_, q) => `Fair quality: ${q}`],
        [/^Qualité faible\s*:\s*(.+)$/i, (_, q) => `Low quality: ${q}`],
        [/^(?:Médiathèque|Library)\s+"([^"]+)"\s*:\s*(Chemin aligné \(([^)]+)\)|Chemins traduits auto|Aligned path \(([^)]+)\)|Auto-translated paths)\s*•\s*(NFO local OK|NFO désactivé|NFO disabled)\s*•\s*(\d+)\s+(?:scrapers?\s+tags?|tag\s+scrapers?)\s*•\s*(\d+)\s+(?:scrapers?\s+images?|image\s+scrapers?)\s*•\s*(\.lrc local OK|\.lrc désactivé|\.lrc disabled)$/i, (_, lib, pathPart, p1, _p2, nfoPart, dlCount, imgCount, lrcPart) => {
            const pathEn = /^Chemin aligné/i.test(pathPart) ? `Aligned path (${p1})` : (/^Chemins traduits auto/i.test(pathPart) ? "Auto-translated paths" : pathPart);
            const nfoEn = /désactivé/i.test(nfoPart) ? "NFO disabled" : nfoPart;
            const lrcEn = /désactivé/i.test(lrcPart) ? ".lrc disabled" : lrcPart;
            const dlN = Number(dlCount);
            const imgN = Number(imgCount);
            return `Library "${lib}": ${pathEn} • ${nfoEn} • ${dlN} ${dlN === 1 ? "tag scraper" : "tag scrapers"} • ${imgN} ${imgN === 1 ? "image scraper" : "image scrapers"} • ${lrcEn}`;
        }],
        [/^Aucun conflit détecté(?:\s+sur\s+(.+?))?\.?(?:\s*\((\d{2}:\d{2}:\d{2})\))?$/i, (_, lib, ts) => `No conflicts detected${lib ? ` on ${lib}` : ""}.${ts ? ` (${ts})` : ""}`],
        [/^(\d+)\s+conflits?\s+détectés?(?:\s+sur\s+(.+?))?\.?(?:\s*\((\d{2}:\d{2}:\d{2})\))?$/i, (_, n, lib, ts) => `${n} ${Number(n) === 1 ? "conflict" : "conflicts"} detected${lib ? ` on ${lib}` : ""}.${ts ? ` (${ts})` : ""}`],
        [/^Contrôle de la bibliothèque musicale Jellyfin\s*\((\d{2}:\d{2}:\d{2})\)$/i, (_, ts) => `Jellyfin music library check (${ts})`],
        [/^Les réglages et les chemins \((.+)\) de la bibliothèque musicale sont alignés avec Jellytag\.$/i, (_, p) => `Music library settings and paths (${p}) are aligned with Jellytag.`],
        [/^Actuel\s*:\s*/i, () => "Current: "],
        [/^Présent sur Jellyfin \((.+)\) — chemins non identiques \((.+)\)$/i, (_, name, paths) => `Present on Jellyfin (${name}) — paths do not match (${paths})`],
        [/^Présent sur Jellyfin — chemins non identiques \((.+)\)$/i, (_, paths) => `Present on Jellyfin — paths do not match (${paths})`],
        [/^Présent sur Jellyfin \((.+)\)$/i, (_, name) => `Present on Jellyfin (${name})`],
        [/^•\s*(\d+) albums?$/, (_, n) => `• ${n} ${Number(n) === 1 ? "album" : "albums"}`],
        [/^Afficher plus \((\d+) albums? restants?\)$/, (_, n) => `Show more (${n} ${Number(n) === 1 ? "album" : "albums"} remaining)`],
        [/^Afficher plus \((\d+) artistes? restants?\)$/, (_, n) => `Show more (${n} ${Number(n) === 1 ? "artist" : "artists"} remaining)`],
        [/^(\d+) pistes? dans la bibliothèque$/, (_, n) => `${n} ${Number(n) === 1 ? "track" : "tracks"} in library`],
        [/^(\d+) pistes? renommées?\.$/, (_, n) => `${n} ${Number(n) === 1 ? "track" : "tracks"} renamed.`],
        [/^(\d+) pistes? mises? à jour\.$/, (_, n) => `${n} ${Number(n) === 1 ? "track" : "tracks"} updated.`],
        [/^(\d+) pistes? mises? à jour \((.+)\)\.$/, (_, n, d) => `${n} ${Number(n) === 1 ? "track" : "tracks"} updated (${d}).`],
        [/^(\d+) retenues? • (\d+) ignorées? sur (\d+\/\d+)$/, (_, m1, m2, p) => `${m1} matched • ${m2} skipped out of ${p}`],
        [/^(\d+) cookies? actifs?$/, (_, n) => `${n} active ${Number(n) === 1 ? "cookie" : "cookies"}`],
        [/^Médiathèque "(.+)" : (.+) • (.+) • (\d+) scrapers? tags • (\d+) scrapers? images • (.+)$/, (_, lib, p, nfo, d, i, lrc) => `Library "${lib}": ${p} • ${nfo} • ${d} tag ${Number(d) === 1 ? "scraper" : "scrapers"} • ${i} image ${Number(i) === 1 ? "scraper" : "scrapers"} • ${lrc}`],
        [/^(\d+) (?:points nécessitent|point nécessite) encore une attention\.$/, (_, n) => `${n} ${Number(n) === 1 ? "item still needs" : "items still need"} attention.`],
        [/^(\d+) résultats?$/, (_, n) => `${n} ${Number(n) === 1 ? "result" : "results"}`],
        [/^(\d+) pistes? de cet album masquées? par le filtre — cliquer pour charger tout l'album \((\d+) pistes?\)$/, (_, h, tot) => `${h} ${Number(h) === 1 ? "track" : "tracks"} from this album hidden by filter — click to load full album (${tot} ${Number(tot) === 1 ? "track" : "tracks"})`],
        [/^(\d+) pistes? affichées? dans la modale\.$/, (_, n) => `${n} ${Number(n) === 1 ? "track" : "tracks"} displayed in modal.`],
        [/^(\d+) pistes? renumérotées? en brouillon\.$/, (_, n) => `${n} ${Number(n) === 1 ? "track" : "tracks"} renumbered in draft.`],
        [/^(\d+) pistes? enregistrées? • (\d+) pistes? en file sur le serveur\.$/, (_, u, q) => `${u} ${Number(u) === 1 ? "track" : "tracks"} saved • ${q} ${Number(q) === 1 ? "track" : "tracks"} queued on server.`],
        [/^(\d+) pistes? synchronisées?\.$/, (_, n) => `${n} ${Number(n) === 1 ? "track" : "tracks"} synchronized.`],
        [/^(\d+) sources?$/, (_, n) => `${n} ${Number(n) === 1 ? "source" : "sources"}`],
        [/^(\d+) entrées? supprimées?\.$/, (_, n) => `${n} ${Number(n) === 1 ? "entry" : "entries"} deleted.`],
        [/^(\d+) fichiers? traités? en arrière-plan\.$/, (_, n) => `${n} ${Number(n) === 1 ? "file" : "files"} processed in background.`],
        [/^(\d+) sorties? — Cliquer pour ouvrir$/, (_, n) => `${n} ${Number(n) === 1 ? "release" : "releases"} — Click to open`],

        [/^Photo de l'artiste\s*[—–-]\s*(.+)$/i, (m) => `Artist photo — ${m[1]}`],
        [/^(\d{4})\s*•\s*(\d+)\s*pistes?$/i, (m) => `${m[1]} • ${m[2]} ${m[2] === "1" ? "track" : "tracks"}`],

        [/^Cible\s*:\s*(.+)$/i, (m) => `Target: ${m[1]}`],
        [/^Similarité\s*≥\s*(\d+)%$/i, (m) => `Similarity ≥ ${m[1]}%`],
        [/^Filtre\s*:\s*(.+)$/i, (m) => `Filter: ${m[1]}`],
        [/^Tri\s*:\s*(.+)$/i, (m) => `Sort: ${m[1]}`],
        [/^(\d+)% similaire$/i, (m) => `${m[1]}% similar`],
        [/^([\d.,]+)\s*Mo$/i, (m) => `${m[1]} MB`],
        [/^([\d.,]+)\s*Ko$/i, (m) => `${m[1]} KB`],
        [/^([\d.,]+)\s*Go$/i, (m) => `${m[1]} GB`],
        [/^Annuler \((Supprimé|Ignoré|Précédent)\s*:\s*(.+)\)$/i, (m) => {
            const map = { "supprimé": "Deleted", "ignoré": "Ignored", "précédent": "Previous" };
            return `Undo (${map[m[1].toLowerCase()] || m[1]}: ${m[2]})`;
        }],
        [/^Précédent\s*:\s*(.+)$/i, (m) => `Previous: ${m[1]}`],

        [/^(\d+) lignes?$/, (_, n) => `${n} ${Number(n) > 1 ? "lines" : "line"}`],
        [/^(Synchronisées \(\.lrc\)|Texte)\s*•\s*(\d+)\s*lignes?\s*\(brouillon\)$/i, (_, kind, n) => `${/sync/i.test(kind) ? "Synced (.lrc)" : "Text"} • ${n} ${Number(n) > 1 ? "lines" : "line"} (draft)`],
        [/^(Fichier \.lrc|Tags audio|Présentes)(\s*•\s*sync)?\s*•\s*(\d+)\s*lignes?$/i, (_, src, sync, n) => {
            const srcEn = /fichier/i.test(src) ? ".lrc file" : (/tags/i.test(src) ? "Audio tags" : "Present");
            return `${srcEn}${sync ? " • sync" : ""} • ${n} ${Number(n) > 1 ? "lines" : "line"}`;
        }],
        [/^Calcul de la taille sur (\d+) fichiers?\.\.\.$/, (_, n) => `Calculating file size on ${n} ${Number(n) === 1 ? "file" : "files"}...`],
        [/^0 \/ (\d+) pistes vérifiées$/, (_, tot) => `0 / ${tot} tracks checked`],
        [/^Paroles vérifiées : (\d+) \/ (\d+)$/, (_, a, b) => `Lyrics checked: ${a} / ${b}`],
        [/^Pistes inspectées : (\d+) \/ (\d+)$/, (_, a, b) => `Tracks inspected: ${a} / ${b}`],
        [/^Extraction des pochettes : (\d+) \/ (\d+)$/, (_, a, b) => `Extracting covers: ${a} / ${b}`],
        [/^Planche (\d+) \/ (\d+)$/, (_, a, b) => `Sheet ${a} / ${b}`],
        [/^(\d+) pistes?$/, (_, n) => `${n} ${Number(n) === 1 ? "track" : "tracks"}`],
        [/^(\d+) albums?$/, (_, n) => `${n} ${Number(n) === 1 ? "album" : "albums"}`],
        [/^(\d+) pochettes?$/, (_, n) => `${n} ${Number(n) === 1 ? "cover" : "covers"}`],
        [/^(\d+) artistes?$/, (_, n) => `${n} ${Number(n) === 1 ? "artist" : "artists"}`],
        [/^Bibliothèque principale( ★)? \(((\/|[A-Za-z]:\\).+)\)$/, (_, star, path) => `Main library${star || ""} (${path})`],
        [/^Scanner la bibliothèque « (.+) »$/, (_, name) => `Scan library "${name === "Bibliothèque principale" ? "Main library" : name}"`],
        [/^(.+?) ★$/, (_, name) => `${translateText(name)} ★`],
        [/^Afficher plus \((\d+) pistes? restantes?\)$/, (_, n) => `Show more (${n} ${Number(n) === 1 ? "track" : "tracks"} remaining)`],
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
        [/^(\d+) pistes? analysées?\.$/, (_, n) => `${n} ${Number(n) === 1 ? "track" : "tracks"} analyzed.`],
        [/^(\d+) conflits? détectés?\.$/, (_, n) => `${n} ${Number(n) === 1 ? "conflict" : "conflicts"} detected.`],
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

    const _reportedBugs = new Set();
    const _reportedMissing = new Map();

    const RX_FR_ACCENTS = /[àâäéèêëîïôöùûüÿçœæÀÂÄÉÈÊËÎÏÔÖÙÛÜŸÇŒÆ]/;
    const RX_FR_UI_WORDS = /\b(aucun|aucune|piste|pistes|bibliothèque|médiathèque|doublon|doublons|fichier|fichiers|dossier|dossiers|paramètres|réglages|synchronisation|vérification|vérifier|résoudre|enregistrer|supprimer|annuler|fermer|modifier|éditer|ajouter|importer|exporter|rechercher|filtrer|trier|écouter|garder|fusionner|ignorer|passer|détecté|détectés|aligné|alignés|désactivé|activé|lecture seule|chemin|chemins|paroles|pochette|pochettes|empreinte|similarité|aperçu|simuler|appliquer|lot|casse|remplacer|champ|champs|procédure|compte|débit|erreur|échec|impossible|disponible|obligatoire|optionnel|sélectionner|cliquer|glisser|déposer|introuvable|restante|restantes|valeur|manquant|manquante|manquants|manquantes|cible|renommage|incomplet|incomplets|incomplète|incomplètes|refusé|refusée|expiré|expirée|invalide|valide|actif|active|connecté|connectée|configuré|configurée|sauvegardé|sauvegardés)\b/i;
    const RX_FR_GRAMMAR = /(?:^|\s)(?:l'|d'|n'|s'|c'|qu'|jusqu'|lorsqu'|puisqu'|aujourd'hui|les|des|une|dans|pour|avec|sans|sur|sous|vers|depuis|cette|cet|ces|tous|toutes|votre|vos|notre|nos)(?:\s|$)|\s+[?!:;»]|«\s+/i;
    const RX_NON_UI_VALUE = /^(?:\/[a-zA-Z0-9_.-]+\/|[A-Za-z]:\\|https?:\/\/|[\d\s:.,/%+-]+(?:k|kbps|Mo|Go|Ko|Hz|s|min|h)?$)/;

    function checkInvalidTranslation(core, result) {
        if (/\b(?:undefined|null|NaN)\b/.test(result) && !/\b(?:undefined|null|NaN)\b/.test(core)) {
            const sig = `${core} => ${result}`;
            if (!_reportedBugs.has(sig)) {
                _reportedBugs.add(sig);
                console.error("[i18n bug] Valeur invalide générée :", { source: core, result });
            }
        }
    }

    function isMediaDataNode(el) {
        if (!el || el.nodeType !== 1) return false;
        if (el.closest("[data-i18n-ignore], #modal-filepath, #artist-modal-folder, #modal-lyrics-textarea, .dedup-filepath-box")) {
            return true;
        }
        if (el.closest("[data-i18n-ui]")) {
            return false;
        }
        if (el.closest("#artist-modal-albums, #artist-discography-list")) {
            return !/^\s*(?:\d{4}\s*•\s*)?\d+\s+pistes?\s*$/i.test(el.textContent || "");
        }
        const inMediaList = el.closest("#library-content, #import-history-list, #library-container, #library-list, #history-list, #modal-album-tracks-list, #ytdlp-direct-results, #provider-results-list > div:not(.py-4), #artist-results-list > div[data-artist-idx]");
        if (inMediaList && !el.closest("button, label, th, h2, h3, h4, summary")) {
            return true;
        }
        return false;
    }

    function reportMissingIfFrench(raw, el = null, context = "DOM") {
        if (CURRENT_LANG !== "en" || !raw || typeof raw !== "string") return;
        const core = raw.trim();
        if (core.length < 2 || RX_NON_UI_VALUE.test(core)) return;
        if (el && isMediaDataNode(el)) return;
        if (!(RX_FR_ACCENTS.test(core) || RX_FR_UI_WORDS.test(core) || RX_FR_GRAMMAR.test(core))) return;
        if (_reportedMissing.has(core)) return;
        _reportedMissing.set(core, { context, sample: core });
        console.error(`[i18n manquant] (${context}) :`, core, el || "");
    }

    function translateText(raw) {
        if (!raw || typeof raw !== "string") return raw;
        if (CURRENT_LANG === "fr") return raw;
        const leading = raw.match(/^\s*/)[0];
        const trailing = raw.match(/\s*$/)[0];
        const core = raw.trim();
        if (!core) return raw;
        if (Object.prototype.hasOwnProperty.call(FR_TO_EN, core)) {
            const out = FR_TO_EN[core];
            checkInvalidTranslation(core, out);
            return leading + out + trailing;
        }
        for (const [rx, fn] of REGEX_RULES) {
            const m = core.match(rx);
            if (m) {
                const out = fn(...m);
                checkInvalidTranslation(core, out);
                return leading + out + trailing;
            }
        }
        return raw;
    }

    function t(key, vars = null) {
        let out = translateText(key);
        if (CURRENT_LANG === "en" && out === key) {
            reportMissingIfFrench(key, null, "t()");
        }
        if (vars && typeof vars === "object") {
            for (const [k, v] of Object.entries(vars)) {
                out = out.replaceAll(`{${k}}`, String(v ?? ""));
            }
        }
        return out;
    }

    const ATTRS_TO_TRANSLATE = ["placeholder", "title", "aria-label"];
    const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TEXTAREA", "CODE", "PRE", "SVG", "PATH", "LINE", "CIRCLE", "RECT", "POLYLINE", "POLYGON", "G", "DEFS", "CLIPPATH"]);
    const _trackedTextNodes = new Set();
    const _trackedElements = new Set();

    function processElement(el) {
        if (!el || el.nodeType !== 1) return;
        if (el.tagName !== "TEXTAREA" && (SKIP_TAGS.has(el.tagName) && el.tagName !== "TEXTAREA")) return;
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
            if (CURRENT_LANG === "en" && nextVal === el[origKey]) {
                reportMissingIfFrench(el[origKey], el, `attr:${attr}`);
            }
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
            if (CURRENT_LANG === "en" && isMediaDataNode(parent)) return;
            // Ne mémoriser et traduire que si une traduction existe réellement
            const tr = translateText(cur);
            if (tr === cur && CURRENT_LANG === "en") {
                reportMissingIfFrench(cur, parent, "text");
                return;
            }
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
            if ((SKIP_TAGS.has(root.tagName) && root.tagName !== "TEXTAREA")) return;
            if (root.id === "library-content" || root.id === "import-history-list") {
                root.querySelectorAll("th, button, label, p, .italic, [data-i18n-ui], [title], [placeholder], [aria-label]").forEach((el) => {
                    processElement(el);
                    el.childNodes.forEach((c) => {
                        if (c.nodeType === 3) processTextNode(c);
                    });
                });
                return;
            }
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
                    if (node.nodeType === 1 && (SKIP_TAGS.has(node.tagName) && node.tagName !== "TEXTAREA")) {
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

    window.i18nReport = function () {
        const missing = Array.from(_reportedMissing.keys());
        const snippet = missing.map((k) => `        ${JSON.stringify(k)}: "",`).join("\n");
        console.log(`[i18n] ${missing.length} chaîne(s) manquante(s), ${_reportedBugs.size} bug(s).`);
        if (snippet) console.log(snippet);
        return { missing, bugs: Array.from(_reportedBugs) };
    };
    window.JELLYTAG_I18N = { getLang: () => CURRENT_LANG, setLanguage, toggleLanguage, t, applyI18nDom, report: window.i18nReport };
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
