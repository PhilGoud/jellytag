/*
================================================================================
JELLYTAG — CARTE DU PROJET (FRONTEND) & CONSIGNES AGENT
================================================================================

CONSIGNES DE COLLABORATION :
- Langue : Français uniquement.
- Format des modifications : Toujours fournir des blocs "Rechercher / Remplacer"
  précis et ciblés par fichier.
- Fichiers manquants : Ne jamais deviner le contenu d'un fichier non fourni.
  Demander explicitement les fichiers nécessaires listés ci-dessous avant de coder.
- Style : Réponses directes, concises, sans phrases d'introduction inutiles.
- CSS : Tailwind précompilé dans `styles.css` (attention : si une classe Tailwind
  n'existe pas déjà dans le bundle, ajouter une règle CSS dédiée dans `index.html`
  ou utiliser des classes déjà présentes).
- UX : Retour visuel immédiat sur les actions (spinners boutons sans "..." sur les
  boutons icône seule, flou `#library-content.library-loading` pendant les requêtes,
  `object-contain` dans les modales pour voir le vrai ratio des pochettes).

ARCHITECTURE FRONTEND :
- frontend/index.html                    : Structure SPA complète (onglets Bibliothèque,
                                           Fichiers, Outils), modales (tag-modal,
                                           artist-modal), lightbox, toasts et CSS inline.
- frontend/static/app.js                 : Point d'entrée et initialisation globale.
- frontend/static/auth-navigation.js     : Login/logout, token, navigation onglets,
                                           URL state, `apiFetch`, `setButtonLoading`, toasts.
- frontend/static/library-view.js        : Vues Pistes / Albums / Artistes, KPI, filtres,
                                           tri, recherche, édition inline, atlas pochettes,
                                           état de chargement flouté.
- frontend/static/tag-modal.js           : Modale d'édition Piste & Album, gestion brouillon
                                           pochette (import, dropzone, rogner/étirer,
                                           rollback), tracklists API, upgrade/DL manquants.
- frontend/static/modal-providers.js     : Recherche providers (texte, pochette, année, genre,
                                           #piste, AcoustID, yt-dlp), fallback proxy image
                                           anti-CORS, staging audio comparatif.
- frontend/static/artist-modal.js        : Modale photo d'artiste (`folder.jpg`), recherche
                                           en ligne (Deezer/Wikimedia/Wikipedia), dropzone.
- frontend/static/media-badges.js        : Pilules visuelles (dimensions pochette avec
                                           préfixe `R-` si non carré, bitrate/qualité, durées).
- frontend/static/autocomplete-rename.js : Autocomplétion des champs de tags et outil de
                                           renommage de champs en masse.
- frontend/static/scan-import-history.js : Scan `/music`, sources d'import, polling des
                                           tâches actives et historique (30 jours).
- frontend/static/ytdlp-direct.js        : Recherche & téléchargement direct YT/YT Music,
                                           gestion `cookies.txt` et lecteur preview.
- frontend/static/duplicates.js          : Détection/fusion des doublons (pistes, albums,
                                           artistes, empreintes) et raccourcis clavier.
================================================================================
*/

// --- UTILITAIRES PARTAGÉS, NOTIFICATIONS TOAST & INITIALISATION GLOBALE ---

function escapeHtml(str) {
    if (!str) return "";
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function normalizeSearchText(str) {
    return (str || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();
}

function parseDimArea(dimStr) {
    if (!dimStr || !dimStr.includes("x")) return 0;
    const [w, h] = dimStr.toLowerCase().split("x").map(Number);
    return (w > 0 && h > 0) ? w * h : 0;
}

function showInfoToast(title, subtitle) {
    const container = document.getElementById("toast-container");
    const el = document.createElement("div");
    el.className = "pointer-events-auto rounded-xl bg-[#111827] border border-emerald-500/40 shadow-2xl p-3.5 transition-all";
    el.innerHTML = `
        <div class="flex items-start gap-2.5">
            <i data-lucide="check-circle-2" class="w-4 h-4 text-emerald-400 shrink-0 mt-0.5"></i>
            <div class="min-w-0 flex-1">
                <div class="text-xs font-semibold text-white truncate">${escapeHtml(title)}</div>
                <div class="text-[11px] text-slate-400 mt-0.5 truncate">${escapeHtml(subtitle)}</div>
            </div>
        </div>
    `;
    container.prepend(el);
    renderIcons(el);
    setTimeout(() => el.remove(), 4500);
}

function showErrorToast(title, subtitle) {
    const container = document.getElementById("toast-container");
    const el = document.createElement("div");
    el.className = "pointer-events-auto rounded-xl bg-[#111827] border border-red-500/50 shadow-2xl p-3.5 transition-all";
    el.innerHTML = `
        <div class="flex items-start gap-2.5">
            <i data-lucide="alert-circle" class="w-4 h-4 text-red-400 shrink-0 mt-0.5"></i>
            <div class="min-w-0 flex-1">
                <div class="text-xs font-semibold text-red-300 truncate">${escapeHtml(title)}</div>
                <div class="text-[11px] text-slate-400 mt-0.5">${escapeHtml(subtitle)}</div>
            </div>
        </div>
    `;
    container.prepend(el);
    renderIcons(el);
    setTimeout(() => el.remove(), 7000);
}

function initPwa() {
    if ("serviceWorker" in navigator) {
        navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
    }
}

function initPasswordManagerShield() {
    const shieldRoot = document.getElementById("app-shell");
    const tagModal = document.getElementById("tag-modal");
    const artistModal = document.getElementById("artist-modal");

    const markInput = (el) => {
        if (!el || el.dataset.bwShielded === "1") return;
        if (el.closest("#login-form")) return;
        el.dataset.bwShielded = "1";
        el.setAttribute("autocomplete", "off");
        el.setAttribute("data-bwignore", "true");
        el.setAttribute("data-1p-ignore", "true");
        el.setAttribute("data-lpignore", "true");
        el.setAttribute("data-form-type", "other");
    };

    const scanContainer = (root) => {
        if (!root) return;
        if (root.matches?.("input, textarea")) markInput(root);
        root.querySelectorAll?.("input:not([type='checkbox']):not([type='file']):not([type='hidden']), textarea").forEach(markInput);
    };

    [shieldRoot, tagModal, artistModal].forEach(scanContainer);

    let shieldTimer = null;
    const queuedRoots = new Set();
    const flushShield = () => {
        shieldTimer = null;
        queuedRoots.forEach(r => scanContainer(r));
        queuedRoots.clear();
    };
    const obs = new MutationObserver((mutations) => {
        for (const m of mutations) {
            for (const node of m.addedNodes) {
                if (node.nodeType === 1) queuedRoots.add(node);
            }
        }
        if (queuedRoots.size > 0 && !shieldTimer) {
            shieldTimer = requestAnimationFrame(flushShield);
        }
    });
    [shieldRoot, tagModal, artistModal].filter(Boolean).forEach(target => {
        obs.observe(target, { childList: true, subtree: true });
    });
}

initPwa();
initPasswordManagerShield();
initTagAutocomplete();
initCoverDropzone();
initArtistDropzone();
initApp();