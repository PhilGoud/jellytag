function isTrackInFixedLibrary(trackOrPath) {
    const libs = (typeof MUSIC_LIBRARIES_CACHE !== "undefined" && Array.isArray(MUSIC_LIBRARIES_CACHE)) ? MUSIC_LIBRARIES_CACHE : [];
    const fp = typeof trackOrPath === "string" ? trackOrPath : (trackOrPath && trackOrPath.filepath) || "";
    const libId = (trackOrPath && typeof trackOrPath === "object") ? trackOrPath.library_id : null;
    if (libId != null) {
        const byId = libs.find(l => Number(l.id) === Number(libId));
        if (byId && byId.is_fixed) return true;
    }
    if (!fp) return false;
    const normFp = String(fp).replace(/\\/g, "/");
    return libs.some(l => l.is_fixed && l.path && (normFp === String(l.path).replace(/\\/g, "/") || normFp.startsWith(String(l.path).replace(/\\/g, "/").replace(/\/+$/, "") + "/")));
}
function renderLockedPathHtml(fp, isFixed) {
    const safeFp = escapeHtml(fp || "");
    if (!isFixed) return `<span class="truncate select-all min-w-0" title="${safeFp}">${safeFp}</span>`;
    return `<span class="inline-flex items-center gap-1 min-w-0" title="${safeFp} (Bibliothèque fixe : écrasement sur place si existant)"><i data-lucide="lock" class="w-3 h-3 text-amber-400 shrink-0"></i><span class="truncate select-all">${safeFp}</span></span>`;
}

// --- MODALE D'ÉDITION PISTE / ALBUM, TRACKLISTS API & DROPZONE POCHETTE ---

let MUSIC_LIBRARIES_CACHE = [];
async function ensureMusicLibrariesLoaded(force = false) {
    if (!force && Array.isArray(MUSIC_LIBRARIES_CACHE) && MUSIC_LIBRARIES_CACHE.length > 0) return MUSIC_LIBRARIES_CACHE;
    try { const r = await apiFetch("/api/libraries"); if (r.ok) MUSIC_LIBRARIES_CACHE = await r.json(); } catch (_) {}
    return MUSIC_LIBRARIES_CACHE || [];
}
function isTrackReadonly(trackObj) {
    if (!trackObj || typeof trackObj !== "object") return false;
    const libs = Array.isArray(MUSIC_LIBRARIES_CACHE) ? MUSIC_LIBRARIES_CACHE : [];
    const roLibs = libs.filter(l => Boolean(l && l.readonly));
    if (trackObj.library_id !== null && trackObj.library_id !== undefined) {
        const matched = libs.find(l => Number(l.id) === Number(trackObj.library_id));
        if (matched) return Boolean(matched.readonly);
    }
    const fpath = String(trackObj.filepath || trackObj.path || "");
    if (fpath && roLibs.length) {
        return roLibs.some(l => {
            const base = String(l.path || "").replace(/\/+$/, "");
            return base && (fpath === base || fpath.startsWith(base + "/"));
        });
    }
    return false;
}

function isModalRoActive() {
    if (typeof isCurrentModalTargetReadonly === "function" && isCurrentModalTargetReadonly()) return true;
    if (MODAL_MODE === "album") {
        const ids = Array.isArray(ALBUM_MODAL_TRACK_IDS) ? ALBUM_MODAL_TRACK_IDS : [];
        if (ids.length > 0) {
            const tracks = ids.map(id => ALL_TRACKS.find(x => Number(x.id) === Number(id))).filter(Boolean);
            if (tracks.length > 0 && tracks.every(tr => isTrackReadonly(tr))) return true;
        }
        if (Array.isArray(ALBUM_DRAFT_TRACKS) && ALBUM_DRAFT_TRACKS.length > 0 && ALBUM_DRAFT_TRACKS.every(tr => isTrackReadonly(tr))) {
            return true;
        }
        return false;
    }
    const tid = Number(document.getElementById("modal-track-id")?.value || 0);
    if (!tid) return false;
    const tr = ALL_TRACKS.find(x => Number(x.id) === tid) || TRACKS_VIEW_LIST.find(x => Number(x.id) === tid) || null;
    return isTrackReadonly(tr);
}

function lockReadonlyModificationControls(ro) {
    const roText = typeof t === "function" ? t("Lecture seule") : "Lecture seule";
    const modal = document.getElementById("tag-modal");
    if (!modal) return;

    modal.querySelectorAll("input, textarea, select").forEach(el => {
        if (el.id && el.id.startsWith("modal-search-")) return;
        if (el.type === "hidden") return;
        if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
            el.readOnly = ro;
            el.disabled = ro;
            el.setAttribute("aria-readonly", ro ? "true" : "false");
            el.setAttribute("aria-disabled", ro ? "true" : "false");
        } else if (el.tagName === "SELECT") {
            el.disabled = ro;
            el.setAttribute("aria-disabled", ro ? "true" : "false");
        }
        el.classList.toggle("opacity-50", ro);
        el.classList.toggle("cursor-not-allowed", ro);
    });

    const keepIds = new Set([
        "btn-close-tag-modal",
        "btn-cancel-tag-modal",
        "btn-refresh-provider-view",
        "btn-toggle-tracklist-candidates",
    ]);
    modal.querySelectorAll("button").forEach(btn => {
        if (keepIds.has(btn.id)) return;
        const onclickAttr = btn.getAttribute("onclick") || "";
        // Jamais verrouiller les boutons de fermeture ou d'écoute audio
        if (onclickAttr.includes("closeTagModal") || onclickAttr.includes("toggleDupAudio") || onclickAttr.includes("openCoverLightbox")) {
            btn.disabled = false;
            btn.removeAttribute("aria-disabled");
            btn.classList.remove("opacity-50", "cursor-not-allowed", "pointer-events-none");
            return;
        }
        const handlerStr = onclickAttr + " " + (btn.id || "");
        const isSearchOnly = handlerStr.includes("searchProviders")
            || handlerStr.includes("searchByFingerprint")
            || handlerStr.includes("searchYtdlpSources")
            || handlerStr.includes("searchAlbumTracklistProviders")
            || handlerStr.includes("searchAlbumProviders")
            || handlerStr.includes("searchAlbumEditorial")
            || handlerStr.includes("searchTrackCoverProviders")
            || handlerStr.includes("searchLyricsProviders");
        if (isSearchOnly) return;

        if (btn.dataset.roAppliedState === (ro ? "1" : "0")) return;
        btn.dataset.roAppliedState = ro ? "1" : "0";
        if (!btn.dataset.roOrigHtml) btn.dataset.roOrigHtml = btn.innerHTML;
        btn.disabled = ro;
        btn.setAttribute("aria-disabled", ro ? "true" : "false");
        btn.classList.toggle("opacity-50", ro);
        btn.classList.toggle("cursor-not-allowed", ro);
        btn.classList.toggle("pointer-events-none", ro);
        if (ro) {
            btn.title = roText;
            const span = btn.querySelector("span");
            if (span) span.textContent = roText;
        } else {
            btn.removeAttribute("title");
            if (btn.dataset.roOrigHtml) btn.innerHTML = btn.dataset.roOrigHtml;
            const _tm = document.getElementById("tag-modal"); if (typeof renderIcons === "function") renderIcons(_tm); else if (typeof lucide !== "undefined" && lucide.createIcons) lucide.createIcons();
        }
    });

    for (const boxId of ["provider-results-list", "album-tracklist-candidates-box", "modal-cover-actions-grid", "album-covers-list"]) {
        const box = document.getElementById(boxId);
        if (!box) continue;
        box.classList.toggle("opacity-45", ro);
        box.classList.toggle("pointer-events-none", ro);
        box.setAttribute("aria-disabled", ro ? "true" : "false");
    }
}

function syncFullModalReadonly(isReadonly) {
    const ro = Boolean(isReadonly);
    const roText = typeof t === "function" ? t("Lecture seule") : "Lecture seule";
    const modal = document.getElementById("tag-modal");
    if (modal) {
        const fields = modal.querySelectorAll("input, textarea, select");
        fields.forEach(el => {
            if (el.id && el.id.startsWith("modal-search-")) return;
            if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
                el.readOnly = ro;
                el.setAttribute("aria-readonly", ro ? "true" : "false");
            }
            if (el.tagName === "SELECT") {
                el.disabled = ro;
                el.setAttribute("aria-disabled", ro ? "true" : "false");
            }
            el.classList.toggle("opacity-60", ro);
            el.classList.toggle("cursor-not-allowed", ro);
        });
    }
    for (const id of ["btn-remove-cover", "btn-clear-lyrics", "btn-modal-delete"]) {
        const btn = document.getElementById(id);
        if (!btn) continue;
        if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
        btn.disabled = ro;
        btn.setAttribute("aria-disabled", ro ? "true" : "false");
        btn.classList.toggle("opacity-50", ro);
        btn.classList.toggle("cursor-not-allowed", ro);
        btn.classList.toggle("pointer-events-none", ro);
        if (ro) {
            btn.title = roText;
            const span = btn.querySelector("span");
            if (span) span.textContent = roText;
        } else {
            btn.removeAttribute("title");
            if (btn.dataset.origHtml) btn.innerHTML = btn.dataset.origHtml;
            const _tm = document.getElementById("tag-modal"); if (typeof renderIcons === "function") renderIcons(_tm); else if (typeof lucide !== "undefined" && lucide.createIcons) lucide.createIcons();
        }
    }
}

function syncDestructiveReadonlyButtons(isReadonly) {
    const roText = typeof t === "function" ? t("Lecture seule") : "Lecture seule";
    for (const id of ["btn-remove-cover", "btn-clear-lyrics", "btn-modal-delete"]) {
        const btn = document.getElementById(id);
        if (!btn) continue;
        if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
        btn.disabled = Boolean(isReadonly);
        btn.setAttribute("aria-disabled", isReadonly ? "true" : "false");
        btn.classList.toggle("opacity-50", Boolean(isReadonly));
        btn.classList.toggle("cursor-not-allowed", Boolean(isReadonly));
        btn.classList.toggle("pointer-events-none", Boolean(isReadonly));
        const span = btn.querySelector("span");
        if (isReadonly) {
            btn.title = roText;
            if (span) span.textContent = roText;
        } else {
            btn.removeAttribute("title");
            if (btn.dataset.origHtml) btn.innerHTML = btn.dataset.origHtml;
            const _tm = document.getElementById("tag-modal"); if (typeof renderIcons === "function") renderIcons(_tm); else if (typeof lucide !== "undefined" && lucide.createIcons) lucide.createIcons();
        }
    }
}
function syncModalReadonlySaveButton(isReadonly) {
    lockReadonlyModificationControls(Boolean(isReadonly));
    syncFullModalReadonly(Boolean(isReadonly));
    syncDestructiveReadonlyButtons(Boolean(isReadonly));
    const btn = document.getElementById("btn-modal-save");
    if (!btn) return;
    const labelText = isReadonly
        ? (typeof t === "function" ? t("Lecture seule") : "Lecture seule")
        : (typeof t === "function" ? t("Enregistrer") : "Enregistrer");
    const span = btn.querySelector("span");
    if (span) {
        span.textContent = labelText;
    } else {
        btn.textContent = labelText;
    }
    btn.disabled = Boolean(isReadonly);
    btn.setAttribute("aria-disabled", isReadonly ? "true" : "false");
    if (isReadonly) {
        btn.classList.add("opacity-50", "cursor-not-allowed", "pointer-events-none");
        btn.classList.remove("hover:bg-blue-500", "active:bg-blue-700");
        btn.title = labelText;
    } else {
        btn.classList.remove("opacity-50", "cursor-not-allowed", "pointer-events-none");
        btn.classList.add("hover:bg-blue-500", "active:bg-blue-700");
        btn.removeAttribute("title");
    }
}

function populateModalLibrarySelect(selId = null, allowMixed = false) {
    const sel = document.getElementById("modal-target-library");
    if (!sel) return;
    const libs = Array.isArray(MUSIC_LIBRARIES_CACHE) ? MUSIC_LIBRARIES_CACHE : [];
    const opts = allowMixed ? [`<option value="">— Bibliothèques multiples (conserver) —</option>`] : [];
    if (!libs.length) opts.push(`<option value="">Bibliothèque principale</option>`);
    else for (const l of libs) opts.push(`<option value="${l.id}">${escapeHtml(l.name)}${l.is_default ? " ★" : ""} (${escapeHtml(l.path)})</option>`);
    sel.innerHTML = opts.join("");
    if (window.JELLYTAG_I18N?.getLang?.() === "en" && typeof window.applyI18nDom === "function") window.applyI18nDom(sel);
    if (allowMixed) sel.value = "";
    else if (selId !== null && libs.some(l => Number(l.id) === Number(selId))) sel.value = String(selId);
    else { const d = libs.find(l => l.is_default) || libs[0]; if (d) sel.value = String(d.id); }
}
let CURRENT_ALBUM_GROUP_ID = "";
const ALBUM_INFLIGHT_MISSING_KEYS = new Set(); // clés en cours dans la file serveur pour l'album courant
const ALBUM_INFLIGHT_UPGRADE_IDS = new Set(); // track_id en cours d'upgrade dans la file serveur

let MODAL_MODE = "track"; // "track" | "album"
let ALBUM_MODAL_TRACK_IDS = [];
let ALBUM_MODAL_INITIAL_ARTIST = "";
let ALBUM_MODAL_INITIAL_ALBUM_ARTIST = "";
let ALBUM_MODAL_INITIAL_ALBUM = "";
let ALBUM_MODAL_INITIAL_YEAR = "";
let ALBUM_MODAL_INITIAL_GENRE = "";
let ALBUM_MODAL_INITIAL_RATING = "";
let ALBUM_MODAL_INITIAL_REVIEW = "";
let ALBUM_EDITORIAL_CANDIDATES = [];
let ALBUM_ARTIST_MULTI_ACTIVE = false;
let ALBUM_ALBUM_ARTIST_MULTI_ACTIVE = false;
let ALBUM_COVER_VARIANTS = [];
let ALBUM_SELECTED_COVER_TRACK_ID = null;
let ALBUM_UPLOADED_COVER_FILE = null;
let TRACK_PENDING_COVER_FILE = null;
let TRACK_LYRICS_INITIAL = "";
let TRACK_LYRICS_SOURCE = "";
let TRACK_LYRICS_DIRTY = false;
let TRACK_LYRICS_REQ_SEQ = 0;
let ALBUM_DRAFT_TRACKS = [];
let ALBUM_TRACKLIST_CANDIDATES = [];
let ALBUM_SELECTED_TRACKLIST = null;
let ALBUM_TRACKLIST_REQ_SEQ = 0;
let ALBUM_RECONCILE_SEQ = 0;
let ALBUM_UNIFIED_ROWS = [];
let ALBUM_DELETED_DRAFT_IDS = new Set();
let ALBUM_EDITING_CELL = null; // { idx: number, field: "track_number" | "title" | "artist" } | null
let ALBUM_CANDIDATES_EXPANDED = true;
const ALBUM_DOWNLOADED_MISSING_KEYS = new Set();
let ALBUM_MISSING_TRACK_PAYLOADS = [];

function setMultiArtistPill(fieldKey, active) {
    const isArtist = fieldKey === "artist";
    const input = document.getElementById(isArtist ? "modal-artist" : "modal-album-artist");
    const pill = document.getElementById(isArtist ? "modal-artist-multi-pill" : "modal-album-artist-multi-pill");
    if (isArtist) {
        ALBUM_ARTIST_MULTI_ACTIVE = active;
    } else {
        ALBUM_ALBUM_ARTIST_MULTI_ACTIVE = active;
    }
    if (pill) pill.classList.toggle("hidden", !active);
    if (input) {
        input.classList.toggle("pl-24", active);
        if (active) input.value = "";
    }
}

function clearMultiArtistPill(fieldKey, focusInput = true) {
    setMultiArtistPill(fieldKey, false);
    const input = document.getElementById(fieldKey === "artist" ? "modal-artist" : "modal-album-artist");
    if (input && focusInput) input.focus();
}

function setModalMode(mode) {
    MODAL_MODE = mode;
    const isAlbum = mode === "album";

    const headerTitle = document.getElementById("modal-header-title");
    if (headerTitle) {
        headerTitle.textContent = isAlbum ? "Édition de l'album" : "Édition de la piste";
    }

    const audioRow = document.getElementById("modal-audio-row");
    if (audioRow) audioRow.classList.toggle("hidden", isAlbum);
    if (isAlbum) {
        clearStagedAudio(true);
    }

    const albumTracksBox = document.getElementById("modal-album-tracks-box");
    if (albumTracksBox) albumTracksBox.classList.toggle("hidden", !isAlbum);
    const albumEditorialBox = document.getElementById("modal-album-editorial-box");
    if (albumEditorialBox) albumEditorialBox.classList.toggle("hidden", !isAlbum);
    if (!isAlbum) {
        resetAlbumTracklistState();
    }

    const searchActions = document.getElementById("modal-search-actions");
    if (searchActions) searchActions.classList.toggle("hidden", isAlbum);

    const albumSearchActions = document.getElementById("modal-album-search-actions");
    if (albumSearchActions) albumSearchActions.classList.toggle("hidden", !isAlbum);

    const deleteBtn = document.getElementById("btn-modal-delete");
    if (deleteBtn) deleteBtn.classList.toggle("hidden", isAlbum);

    const searchTrackCoverBtn = document.getElementById("btn-search-track-cover");
    if (searchTrackCoverBtn) {
        searchTrackCoverBtn.classList.remove("hidden");
    }

    ["modal-title", "modal-subtitle", "modal-track-num", "modal-bpm"].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.disabled = isAlbum;
    });
    const searchTrackNumBtn = document.getElementById("btn-search-track-num");
    if (searchTrackNumBtn) {
        searchTrackNumBtn.classList.toggle("hidden", isAlbum);
    }
    const computeBpmBtn = document.getElementById("btn-compute-bpm");
    if (computeBpmBtn) {
        computeBpmBtn.classList.toggle("hidden", isAlbum);
    }
    ["modal-artist", "modal-album-artist", "modal-album", "modal-year", "modal-genre"].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.disabled = false;
    });

    if (!isAlbum) {
        setMultiArtistPill("artist", false);
        setMultiArtistPill("album_artist", false);
        document.getElementById("modal-header-filter-badge")?.classList.add("hidden");
    }

    document.getElementById("provider-results-box").classList.add("hidden");
    document.getElementById("modal-lyrics-box")?.classList.toggle("hidden", isAlbum);
    const albumCoversBox = document.getElementById("album-covers-box");
    if (albumCoversBox) albumCoversBox.classList.add("hidden");
}

function updateModalLyricsUiState() {
    const textarea = document.getElementById("modal-lyrics-textarea");
    const badge = document.getElementById("modal-lyrics-status-badge");
    const clearBtn = document.getElementById("btn-clear-lyrics");
    const toggleLbl = document.getElementById("btn-toggle-lyrics-label");
    if (!textarea || !badge) return;

    const text = (textarea.value || "").trim();
    const hasText = text.length > 0;
    const isSynced = /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/.test(text);
    const lineCount = hasText ? text.split(/\r?\n/).filter(l => l.trim()).length : 0;

    if (clearBtn) clearBtn.classList.toggle("hidden", !hasText);

    if (TRACK_LYRICS_DIRTY) {
        if (!hasText) {
            badge.textContent = "Suppression en attente";
            badge.className = "px-2 py-0.5 rounded-full text-[10px] font-mono bg-red-500/15 text-red-300 border border-red-500/30";
        } else {
            badge.textContent = `${isSynced ? "Synchronisées (.lrc)" : "Texte"} • ${lineCount} lignes (brouillon)`;
            badge.className = "px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/35";
        }
    } else if (hasText) {
        const srcLbl = TRACK_LYRICS_SOURCE === "lrc" ? "Fichier .lrc" : (TRACK_LYRICS_SOURCE === "tags" ? "Tags audio" : "Présentes");
        badge.textContent = `${srcLbl}${isSynced ? " • sync" : ""} • ${lineCount} lignes`;
        badge.className = "px-2 py-0.5 rounded-full text-[10px] font-mono bg-cyan-500/15 text-cyan-300 border border-cyan-500/30";
    } else {
        badge.textContent = "Aucune parole";
        badge.className = "px-2 py-0.5 rounded-full text-[10px] font-mono bg-slate-800 text-slate-400 border border-slate-700";
    }

    if (toggleLbl) {
        toggleLbl.textContent = hasText ? "Paroles ✓" : "Paroles";
    }
}

function toggleModalLyricsSection(autoSearchIfEmpty = false) {
    if (MODAL_MODE === "album") return;
    const box = document.getElementById("modal-lyrics-box");
    if (!box) return;
    const willOpen = box.classList.contains("hidden");
    box.classList.toggle("hidden", !willOpen);
    if (willOpen) {
        const textarea = document.getElementById("modal-lyrics-textarea");
        if (autoSearchIfEmpty && textarea && !textarea.value.trim()) {
            searchLyricsProviders();
        }
        box.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
}

function onModalLyricsInput() {
    const textarea = document.getElementById("modal-lyrics-textarea");
    if (!textarea) return;
    const curNorm = (textarea.value || "").replace(/\r\n/g, "\n").trim();
    const initNorm = (TRACK_LYRICS_INITIAL || "").replace(/\r\n/g, "\n").trim();
    TRACK_LYRICS_DIRTY = curNorm !== initNorm;
    updateModalLyricsUiState();
}

function setModalDraftLyrics(lyricsText) {
    const textarea = document.getElementById("modal-lyrics-textarea");
    const box = document.getElementById("modal-lyrics-box");
    if (!textarea) return;
    if (box) box.classList.remove("hidden");
    textarea.value = (lyricsText || "").replace(/\r\n/g, "\n").trim();
    onModalLyricsInput();
}

function resetModalLyricsState() {
    TRACK_LYRICS_REQ_SEQ++;
    TRACK_LYRICS_INITIAL = "";
    TRACK_LYRICS_SOURCE = "";
    TRACK_LYRICS_DIRTY = false;
    const textarea = document.getElementById("modal-lyrics-textarea");
    if (textarea) textarea.value = "";
    updateModalLyricsUiState();
}

function clearModalLyrics() {
    if (typeof isCurrentModalTargetReadonly === "function" && isCurrentModalTargetReadonly()) { syncFullModalReadonly(true); return; }

    const textarea = document.getElementById("modal-lyrics-textarea");
    if (!textarea) return;
    textarea.value = "";
    onModalLyricsInput();
}

async function uploadModalLyricsFile() {
    const input = document.getElementById("modal-lyrics-file");
    if (!input || !input.files || !input.files.length) return;
    const file = input.files[0];
    input.value = "";
    const text = await file.text();
    setModalDraftLyrics(text);
}

async function loadTrackLyricsIntoModal(trackId, scrollToBox = false) {
    const reqSeq = ++TRACK_LYRICS_REQ_SEQ;
    TRACK_LYRICS_INITIAL = "";
    TRACK_LYRICS_SOURCE = "";
    TRACK_LYRICS_DIRTY = false;

    const box = document.getElementById("modal-lyrics-box");
    const textarea = document.getElementById("modal-lyrics-textarea");
    if (textarea) textarea.value = "";
    if (box && MODAL_MODE === "track") box.classList.remove("hidden");
    updateModalLyricsUiState();

    if (scrollToBox && box) {
        setTimeout(() => box.scrollIntoView({ behavior: "smooth", block: "nearest" }), 60);
    }

    if (!trackId) return;
    try {
        const res = await apiFetch(`/api/tracks/${trackId}/lyrics`);
        if (!res.ok || reqSeq !== TRACK_LYRICS_REQ_SEQ) return;
        const data = await res.json();
        if (reqSeq !== TRACK_LYRICS_REQ_SEQ || Number(document.getElementById("modal-track-id")?.value || 0) !== Number(trackId)) return;

        TRACK_LYRICS_INITIAL = (data.lyrics || "").replace(/\r\n/g, "\n").trim();
        TRACK_LYRICS_SOURCE = data.source || "";
        if (!TRACK_LYRICS_DIRTY && textarea) {
            textarea.value = TRACK_LYRICS_INITIAL;
        }
        updateModalLyricsUiState();
    } catch (_) {}
}

function normalizeTrackCompareTitle(raw) {
    return String(raw || "")
        .toLowerCase()
        .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
        .replace(/\b(remaster(ed)?|live|deluxe|edition|version|edit|mix|acoustic|demo|bonus|explicit|clean|feat\.?|ft\.?)\b/gi, " ")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

function titleSimilarityScore(a, b) {
    const na = normalizeTrackCompareTitle(a);
    const nb = normalizeTrackCompareTitle(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1.0;
    const wordsA = new Set(na.split(/\s+/).filter(Boolean));
    const wordsB = new Set(nb.split(/\s+/).filter(Boolean));
    const inter = [...wordsA].filter(w => wordsB.has(w)).length;
    const union = new Set([...wordsA, ...wordsB]).size || 1;
    const jaccard = inter / union;

    const longer = na.length >= nb.length ? na : nb;
    const shorter = na.length >= nb.length ? nb : na;
    let lcs = 0;
    for (let i = 0; i < shorter.length; i++) {
        for (let j = i + 2; j <= shorter.length; j++) {
            const sub = shorter.slice(i, j);
            if (longer.includes(sub) && sub.length > lcs) {
                lcs = sub.length;
            }
        }
    }
    const subRatio = lcs / Math.max(1, longer.length);
    return Math.max(jaccard, subRatio);
}

function parseTrackNumInt(v) {
    const digits = String(v || "").replace(/\D+/g, "");
    if (!digits) return null;
    const n = parseInt(digits, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
}

function initAlbumDraftTracks(albumTracks) {
    ALBUM_DELETED_DRAFT_IDS = new Set();
    ALBUM_EDITING_CELL = null;
    const sorted = [...albumTracks].sort((a, b) => {
        const na = parseTrackNumInt(a.track_number) ?? 9999;
        const nb = parseTrackNumInt(b.track_number) ?? 9999;
        if (na !== nb) return na - nb;
        return (a.filename || "").localeCompare(b.filename || "", "fr", { sensitivity: "base" });
    });

    ALBUM_DRAFT_TRACKS = sorted.map(tr => ({
        id: tr.id,
        track_number: tr.track_number && tr.track_number !== "0" ? String(tr.track_number) : "",
        api_track_number: "",
        api_title: "",
        api_info_line: "",
        resolvable_api_number: "",
        match_status: "none",
        title: tr.title || "",
        artist: tr.artist || "",
        duration: tr.duration || 0,
        bitrate: tr.bitrate || 0,
        codec: tr.codec || "",
        quality_tier: tr.quality_tier || "",
        filepath: tr.filepath || "",
        filename: tr.filename || "",
    }));
    ALBUM_SELECTED_TRACKLIST = null;
    ALBUM_UNIFIED_ROWS = ALBUM_DRAFT_TRACKS.map((_, i) => ({
        kind: "db",
        draftIndex: i,
        sortNum: parseTrackNumInt(ALBUM_DRAFT_TRACKS[i].track_number) ?? 9999,
        sortSub: 0,
    }));
}

async function removeDraftAlbumTrack(idx) {
    const item = ALBUM_DRAFT_TRACKS[idx];
    if (!item) return;
    if (typeof isTrackReadonly === "function" && isTrackReadonly(item)) return;
    if (DUP_PLAYING_ID === item.id) {
        stopDupAudio();
    }
    if (item.id) {
        ALBUM_DELETED_DRAFT_IDS.add(Number(item.id));
    }
    ALBUM_DRAFT_TRACKS.splice(idx, 1);
    ALBUM_MODAL_TRACK_IDS = ALBUM_DRAFT_TRACKS.map(t => t.id);

    await reconcileDraftTracksWithSelectedApi();
    renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
}

function rebuildUnifiedAlbumRows(apiTracks = [], usedApiIndices = new Set()) {
    const rows = [];
    ALBUM_DRAFT_TRACKS.forEach((dt, idx) => {
        const num = parseTrackNumInt(dt.track_number) ?? (parseTrackNumInt(dt.api_track_number) ?? 9999);
        rows.push({
            kind: "db",
            draftIndex: idx,
            sortNum: num,
            sortSub: 0,
        });
    });

    apiTracks.forEach((mt, mIdx) => {
        if (usedApiIndices.has(mIdx)) return;
        const num = parseTrackNumInt(mt.track_number) ?? 9999;
        rows.push({
            kind: "api",
            apiIndex: mIdx,
            apiTrack: mt,
            sortNum: num,
            sortSub: 1,
        });
    });

    rows.sort((a, b) => (a.sortNum - b.sortNum) || (a.sortSub - b.sortSub));
    ALBUM_UNIFIED_ROWS = rows;
}

function buildAlbumMissingKey(mt, fallbackIdx = "") {
    const rawNum = String(mt?.track_number ?? fallbackIdx ?? "").trim();
    const normTitle = normalizeTrackCompareTitle(mt?.title || "") || String(mt?.title || "").trim().toLowerCase();
    return `${rawNum}|||${normTitle}`;
}

function syncAlbumInflightKeysWithServerJobs() {
    const serverAlbumJobs = (ACTIVE_SERVER_DOWNLOAD_JOBS || []).filter(
        j => j.kind === "album_missing" && ["queued", "running"].includes(j.status)
    );
    if (!serverAlbumJobs.length) {
        ALBUM_INFLIGHT_MISSING_KEYS.clear();
    } else {
        const activeKeys = new Set();
        for (const j of serverAlbumJobs) {
            if (j.item_key) activeKeys.add(j.item_key);
            const normT = normalizeTrackCompareTitle(j.title || "") || String(j.title || "").trim().toLowerCase();
            if (normT) {
                activeKeys.add(`${String(j.track_number || "").trim()}|||${normT}`);
            }
        }
        for (const existingKey of [...ALBUM_INFLIGHT_MISSING_KEYS]) {
            if (!activeKeys.has(existingKey)) {
                ALBUM_INFLIGHT_MISSING_KEYS.delete(existingKey);
            }
        }
    }

    const serverUpgradeIds = new Set(
        (ACTIVE_SERVER_DOWNLOAD_JOBS || [])
            .filter(j => j.kind === "album_upgrade" && ["queued", "running"].includes(j.status) && j.track_id)
            .map(j => Number(j.track_id))
    );
    for (const existingTid of [...ALBUM_INFLIGHT_UPGRADE_IDS]) {
        if (!serverUpgradeIds.has(existingTid)) {
            ALBUM_INFLIGHT_UPGRADE_IDS.delete(existingTid);
        }
    }
}

function findMatchingServerUpgradeJob(trackId) {
    const numId = Number(trackId);
    if (!numId || !Array.isArray(ACTIVE_SERVER_DOWNLOAD_JOBS)) return null;
    return ACTIVE_SERVER_DOWNLOAD_JOBS.find(
        j => j.kind === "album_upgrade" && ["queued", "running"].includes(j.status) && Number(j.track_id) === numId
    ) || null;
}

function findMatchingServerAlbumJob(mt, albumName, artistName, itemKey) {
    if (!Array.isArray(ACTIVE_SERVER_DOWNLOAD_JOBS) || !ACTIVE_SERVER_DOWNLOAD_JOBS.length) return null;
    const candTitle = normalizeTrackCompareTitle(mt?.title || "");
    const candAlbum = normalizeSearchText(albumName || "");
    const candNum = parseTrackNumInt(mt?.track_number);

    for (const j of ACTIVE_SERVER_DOWNLOAD_JOBS) {
        if (j.kind !== "album_missing" || !["queued", "running"].includes(j.status)) continue;
        const sameGroup = Boolean(CURRENT_ALBUM_GROUP_ID && j.album_group_id === CURRENT_ALBUM_GROUP_ID);
        if (sameGroup && itemKey && j.item_key === itemKey) {
            return j;
        }

        const jobAlbum = normalizeSearchText(j.album || "");
        if (candAlbum && jobAlbum && candAlbum !== jobAlbum) continue;

        const jobTitle = normalizeTrackCompareTitle(j.title || "");
        if (!candTitle || !jobTitle) continue;

        const sim = titleSimilarityScore(candTitle, jobTitle);
        if (sim >= 0.90) {
            return j;
        }
        const jobNum = parseTrackNumInt(j.track_number);
        if (candNum !== null && jobNum !== null && candNum === jobNum && sim >= 0.65) {
            return j;
        }
    }
    return null;
}

function renderAlbumModalTracksList(albumTracks, albumsCount = 1, customHeaderPrefix = null) {
    const headerEl = document.getElementById("modal-album-tracks-header");
    const summaryEl = document.getElementById("modal-album-tracks-summary");
    const listEl = document.getElementById("modal-album-tracks-list");
    if (!listEl) return;

    if (!ALBUM_DRAFT_TRACKS.length && ALBUM_DELETED_DRAFT_IDS.size === 0 && Array.isArray(albumTracks) && albumTracks.length > 0) {
        initAlbumDraftTracks(albumTracks);
    }
    if (!ALBUM_UNIFIED_ROWS.length && ALBUM_DRAFT_TRACKS.length > 0) {
        rebuildUnifiedAlbumRows([], new Set());
    }

    const totalSec = ALBUM_DRAFT_TRACKS.reduce((acc, t) => acc + (t.duration || 0), 0)
        + ALBUM_UNIFIED_ROWS
            .filter(r => r.kind === "api")
            .reduce((acc, r) => acc + (Number(r.apiTrack?.duration) || 0), 0);
    if (headerEl) {
        if (customHeaderPrefix) {
            headerEl.textContent = `${customHeaderPrefix} (${ALBUM_UNIFIED_ROWS.length})`;
        } else {
            headerEl.textContent = albumsCount > 1
                ? `Pistes des ${albumsCount} albums (${ALBUM_UNIFIED_ROWS.length})`
                : `Pistes de l'album (${ALBUM_UNIFIED_ROWS.length})`;
        }
    }
    if (summaryEl) summaryEl.textContent = `Durée totale : ${formatDuration(totalSec)}`;

    const hasActiveApiTracklist = Boolean(ALBUM_SELECTED_TRACKLIST);
    const resolvableCount = hasActiveApiTracklist
        ? ALBUM_DRAFT_TRACKS.filter(t => t.match_status === "conflict" && t.resolvable_api_number).length
        : 0;
    const resolveBtn = document.getElementById("btn-resolve-album-conflicts");
    const resolveBtnLabel = document.getElementById("btn-resolve-album-conflicts-label");
    if (resolveBtn) {
        resolveBtn.classList.toggle("hidden", resolvableCount === 0);
        if (resolveBtnLabel && resolvableCount > 0) {
            resolveBtnLabel.textContent = `Résoudre les conflits (${resolvableCount})`;
        }
    }

    const lowBitrateTracks = ALBUM_DRAFT_TRACKS.filter(t => isLowQualityBitrate(t.bitrate, t));
    const inFlightUpgradesCount = ALBUM_DRAFT_TRACKS.filter(
        t => ALBUM_INFLIGHT_UPGRADE_IDS.has(Number(t.id)) || Boolean(findMatchingServerUpgradeJob(t.id))
    ).length;
    const showUpgradeBtn = lowBitrateTracks.length > 0 || inFlightUpgradesCount > 0;
    const upgradeAllBtn = document.getElementById("btn-upgrade-album-tracks");
    const upgradeAllLabel = document.getElementById("btn-upgrade-album-tracks-label");
    if (upgradeAllBtn) {
        upgradeAllBtn.classList.toggle("hidden", !showUpgradeBtn);
        const allQueued = lowBitrateTracks.length > 0 && lowBitrateTracks.every(
            t => ALBUM_INFLIGHT_UPGRADE_IDS.has(Number(t.id)) || Boolean(findMatchingServerUpgradeJob(t.id))
        );
        upgradeAllBtn.disabled = allQueued;
        upgradeAllBtn.classList.toggle("opacity-60", allQueued);
        upgradeAllBtn.classList.toggle("cursor-wait", allQueued);
        if (upgradeAllLabel && showUpgradeBtn) {
            upgradeAllLabel.textContent = inFlightUpgradesCount > 0
                ? `Upgrade (${inFlightUpgradesCount}/${Math.max(inFlightUpgradesCount, lowBitrateTracks.length)})`
                : `Tout upgrader (${lowBitrateTracks.length})`;
        }
    }

    const albumName = document.getElementById("modal-album")?.value.trim()
        || ALBUM_MODAL_INITIAL_ALBUM
        || ALBUM_SELECTED_TRACKLIST?.album
        || "";
    const artistName = document.getElementById("modal-album-artist")?.value.trim()
        || document.getElementById("modal-artist")?.value.trim()
        || ALBUM_MODAL_INITIAL_ALBUM_ARTIST
        || ALBUM_MODAL_INITIAL_ARTIST
        || ALBUM_SELECTED_TRACKLIST?.artist
        || "";
    const yearVal = document.getElementById("modal-year")?.value.trim()
        || ALBUM_SELECTED_TRACKLIST?.year
        || "";
    const genreVal = document.getElementById("modal-genre")?.value.trim()
        || ALBUM_SELECTED_TRACKLIST?.genre
        || "";
    const albumArtistVal = (document.getElementById("modal-album-artist")?.value.trim())
        || (ALBUM_ALBUM_ARTIST_MULTI_ACTIVE ? "" : artistName)
        || ALBUM_SELECTED_TRACKLIST?.album_artist
        || ALBUM_SELECTED_TRACKLIST?.artist
        || "";
    const explicitModalCoverUrl = (document.getElementById("modal-cover-url")?.value || "").trim();
    const existingCoverTrackId = ALBUM_SELECTED_COVER_TRACK_ID
        || (ALBUM_COVER_VARIANTS.length > 0 ? ALBUM_COVER_VARIANTS[0].sampleTrackId : null);
    const fallbackApiCoverUrl = (!existingCoverTrackId && !explicitModalCoverUrl)
        ? (ALBUM_SELECTED_TRACKLIST?.cover_url || "").trim()
        : explicitModalCoverUrl;

    const anyRowHasUpgrade = showUpgradeBtn;
    const anyRowHasStatus = hasActiveApiTracklist && ALBUM_DRAFT_TRACKS.some(t => t.match_status === "conflict" || t.match_status === "matched");
    let rightActionsWidthCls = "sm:w-36";
    if (anyRowHasUpgrade && anyRowHasStatus) {
        rightActionsWidthCls = "sm:w-80";
    } else if (anyRowHasUpgrade) {
        rightActionsWidthCls = "sm:w-64";
    } else if (anyRowHasStatus) {
        rightActionsWidthCls = "sm:w-48";
    }

    ALBUM_MISSING_TRACK_PAYLOADS = [];

    listEl.innerHTML = ALBUM_UNIFIED_ROWS.map((row) => {
        if (row.kind === "api") {
            const mt = row.apiTrack || {};
            const mIdx = row.apiIndex;
            const key = buildAlbumMissingKey(mt, mIdx);
            const payloadIdx = ALBUM_MISSING_TRACK_PAYLOADS.length;
            ALBUM_MISSING_TRACK_PAYLOADS.push({
                video_id: mt.video_id || null,
                title: mt.title,
                artist: mt.artist || artistName || albumArtistVal,
                album_artist: albumArtistVal,
                album: albumName,
                track_number: mt.track_number ? String(mt.track_number).trim() : "",
                duration: Number(mt.duration) || 0,
                year: yearVal,
                genre: genreVal,
                inherit_cover_track_id: existingCoverTrackId || null,
                cover_url: fallbackApiCoverUrl || null,
                key,
            });
            const alreadyDl = ALBUM_DOWNLOADED_MISSING_KEYS.has(key);
            const serverJob = findMatchingServerAlbumJob(mt, albumName, artistName, key);
            const isInFlight = ALBUM_INFLIGHT_MISSING_KEYS.has(key) || Boolean(serverJob);
            const inFlightLabel = serverJob?.status === "queued" ? "En file..." : "En cours...";
            const inFlightTitle = serverJob?.step || "Téléchargement déjà pris en charge par le serveur";
            const srcBadgeLabel = mt.video_id ? "YT" : "API";
            const durPillHtml = Number(mt.duration) > 0
                ? `<span class="text-[11px] font-mono text-slate-400 shrink-0">${escapeHtml(formatDuration(mt.duration))}</span>`
                : "";

            return `
            <div class="px-2.5 py-2 text-xs bg-amber-950/15 hover:bg-amber-950/25 transition flex flex-wrap sm:flex-nowrap items-center gap-2">
                <span class="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/30 shrink-0">${srcBadgeLabel}</span>
                <div class="flex items-center gap-1 px-2 py-1 rounded-lg bg-[#090e1a] border border-slate-800 shrink-0" title="Numéro de piste">
                    <span class="text-[10px] text-slate-500 font-mono">${srcBadgeLabel}</span>
                    <span class="text-xs font-mono font-semibold text-cyan-300">${mt.track_number ? `#${escapeHtml(mt.track_number)}` : "—"}</span>
                </div>
                <div class="flex-1 min-w-[140px] truncate">
                    <span class="font-semibold text-amber-100">${escapeHtml(mt.title || "")}</span>
                    <span class="text-slate-400 ml-1.5">— ${escapeHtml(mt.artist || artistName)}</span>
                </div>
                ${durPillHtml}
                <button type="button" ${isInFlight ? `disabled title="${escapeHtml(inFlightTitle)}"` : `onclick="downloadMissingAlbumTrack(${payloadIdx}, this)"`}
                    class="py-1 px-2.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 shrink-0 transition ${isInFlight ? 'bg-cyan-600/25 text-cyan-200 border border-cyan-500/40 cursor-wait' : (alreadyDl ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'bg-emerald-600 hover:bg-emerald-500 text-white')}">
                    ${isInFlight ? `${serverJob?.status === "queued" ? `<i data-lucide="clock" class="w-3 h-3"></i>` : SPINNER_SVG} <span>${inFlightLabel}</span>` : `<i data-lucide="${alreadyDl ? 'check' : 'download'}" class="w-3 h-3"></i><span>${alreadyDl ? 'Téléchargé' : 'Télécharger'}</span>`}
                </button>
            </div>`;
        }

        const idx = row.draftIndex;
        const tr = ALBUM_DRAFT_TRACKS[idx];
        if (!tr) return "";
        const isPlaying = DUP_PLAYING_ID === tr.id;
        const apiNumDisplay = tr.api_track_number ? `#${escapeHtml(tr.api_track_number)}` : "—";
        const conflictBadge = tr.match_status === "conflict"
            ? `<span title="Conflit détecté entre le #DB et la piste API : non relié automatiquement" class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40 shrink-0">Conflit</span>`
            : (tr.match_status === "matched"
                ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">Lié</span>`
                : "");

        const bitratePillHtml = renderBitratePill(tr, true);
        const showConflictInfoLine = hasActiveApiTracklist && tr.match_status === "conflict";
        const infoLineText = showConflictInfoLine
            ? (tr.api_info_line || (tr.api_title ? `#${tr.api_track_number} - ${tr.api_title}` : ""))
            : "";
        const apiColHtml = hasActiveApiTracklist
            ? `<div class="flex items-center gap-1 px-2 py-1 rounded-lg bg-[#090e1a] border border-slate-800 shrink-0" title="Numéro de piste proposé par l'API">
                    <span class="text-[10px] text-slate-500 font-mono">API</span>
                    <span class="text-xs font-mono font-semibold ${tr.api_track_number ? 'text-cyan-300' : 'text-slate-600'}">${apiNumDisplay}</span>
               </div>`
            : "";

        return `
        <div class="px-2.5 py-2 text-xs hover:bg-slate-800/30 transition space-y-1.5 ${tr.match_status === "conflict" ? "bg-amber-950/15" : ""}">
            <div class="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <button type="button" data-dup-play-id="${tr.id}" onclick="event.stopPropagation(); toggleDupAudio(${tr.id})" title="Écouter"
                    class="px-2 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 shrink-0 transition ${isPlaying ? 'bg-blue-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-300'}">
                    <i data-lucide="${isPlaying ? 'square' : 'play'}" class="w-3 h-3"></i>
                    <span class="hidden sm:inline">${isPlaying ? 'Stop' : 'Écouter'}</span>
                </button>

                <div class="flex items-center gap-1 shrink-0" title="Numéro de piste actuel (DB) — cliquer pour modifier">
                    <span class="text-[10px] text-slate-500 font-mono">DB</span>
                    ${ALBUM_EDITING_CELL?.idx === idx && ALBUM_EDITING_CELL?.field === "track_number"
                        ? `<input type="text" id="album-draft-cell-input-${idx}-track_number" value="${escapeHtml(tr.track_number)}" placeholder="#"
                            oninput="ALBUM_DRAFT_TRACKS[${idx}].track_number = this.value"
                            onkeydown="handleAlbumDraftCellKey(event, ${idx}, 'track_number')"
                            onblur="finishAlbumDraftCellEdit(${idx}, 'track_number', this.value)"
                            class="w-11 px-1.5 py-1 text-xs text-center font-mono rounded-lg bg-[#090e1a] border border-blue-500/70 text-white focus:outline-none">`
                        : `<button type="button" onclick="event.stopPropagation(); startAlbumDraftCellEdit(${idx}, 'track_number')"
                            class="w-11 px-1.5 py-1 text-xs text-center font-mono rounded-lg bg-transparent hover:bg-slate-800/70 border border-transparent hover:border-slate-700/80 text-white transition">
                            ${tr.track_number ? escapeHtml(tr.track_number) : `<span class="text-slate-500">—</span>`}
                           </button>`}
                </div>

                ${apiColHtml}

                ${ALBUM_EDITING_CELL?.idx === idx && ALBUM_EDITING_CELL?.field === "title"
                    ? `<input type="text" id="album-draft-cell-input-${idx}-title" value="${escapeHtml(tr.title)}" placeholder="Titre de la piste..."
                        oninput="ALBUM_DRAFT_TRACKS[${idx}].title = this.value"
                        onkeydown="handleAlbumDraftCellKey(event, ${idx}, 'title')"
                        onblur="finishAlbumDraftCellEdit(${idx}, 'title', this.value)"
                        class="flex-1 min-w-[140px] px-2.5 py-1 text-xs rounded-lg bg-[#090e1a] border border-blue-500/70 text-white focus:outline-none">`
                    : `<div onclick="event.stopPropagation(); startAlbumDraftCellEdit(${idx}, 'title')" title="Cliquer pour modifier le titre"
                        class="flex-1 min-w-[140px] px-2.5 py-1 text-xs rounded-lg bg-transparent hover:bg-slate-800/70 border border-transparent hover:border-slate-700/80 text-white font-medium truncate cursor-text transition">
                        ${tr.title ? escapeHtml(tr.title) : `<span class="text-orange-400/80 italic">Titre manquant</span>`}
                       </div>`}

                ${ALBUM_EDITING_CELL?.idx === idx && ALBUM_EDITING_CELL?.field === "artist"
                    ? `<input type="text" id="album-draft-cell-input-${idx}-artist" value="${escapeHtml(tr.artist)}" placeholder="Artiste de la piste..."
                        oninput="ALBUM_DRAFT_TRACKS[${idx}].artist = this.value"
                        onkeydown="handleAlbumDraftCellKey(event, ${idx}, 'artist')"
                        onblur="finishAlbumDraftCellEdit(${idx}, 'artist', this.value)"
                        class="w-full sm:w-40 shrink-0 px-2.5 py-1 text-xs rounded-lg bg-[#090e1a] border border-blue-500/70 text-white focus:outline-none">`
                    : `<div onclick="event.stopPropagation(); startAlbumDraftCellEdit(${idx}, 'artist')" title="Cliquer pour modifier l'artiste de la piste"
                        class="w-full sm:w-40 shrink-0 px-2.5 py-1 text-xs rounded-lg bg-transparent hover:bg-slate-800/70 border border-transparent hover:border-slate-700/80 text-slate-300 truncate cursor-text transition">
                        ${tr.artist ? escapeHtml(tr.artist) : `<span class="text-amber-400/80 italic">Artiste manquant</span>`}
                       </div>`}

                <div class="flex items-center justify-end gap-2 shrink-0 ml-auto sm:ml-0 ${rightActionsWidthCls}">
                    ${conflictBadge}
                    <span class="text-[11px] font-mono text-slate-400 shrink-0" title="Durée de la piste">${tr.duration > 0 ? escapeHtml(formatDuration(tr.duration)) : "—"}</span>
                    ${bitratePillHtml}
                    ${(() => {
                        const upJob = findMatchingServerUpgradeJob(tr.id);
                        const isUpgrading = ALBUM_INFLIGHT_UPGRADE_IDS.has(Number(tr.id)) || Boolean(upJob);
                        if (isUpgrading) {
                            const upLbl = upJob?.status === "queued" ? "En file..." : "Upgrade...";
                            const upTitle = upJob?.step || "Upgrade audio pris en charge par le serveur";
                            const upIcon = upJob?.status === "queued" ? `<i data-lucide="clock" class="w-3 h-3"></i>` : SPINNER_SVG;
                            return `<button type="button" disabled title="${escapeHtml(upTitle)}"
                                class="px-2 py-1 rounded-lg bg-cyan-600/25 text-cyan-200 border border-cyan-500/40 text-[11px] font-semibold shrink-0 inline-flex items-center gap-1 cursor-wait">
                                ${upIcon} <span>${upLbl}</span>
                            </button>`;
                        }
                        if (isLowQualityBitrate(tr.bitrate, tr)) {
                            return `<button type="button" onclick="event.stopPropagation(); upgradeAlbumDraftTrack(${tr.id})" title="Rechercher et remplacer par un bitrate supérieur"
                                class="px-2 py-1 rounded-lg bg-cyan-600/20 hover:bg-cyan-600 text-cyan-300 hover:text-white border border-cyan-500/35 text-[11px] font-semibold shrink-0 inline-flex items-center gap-1 transition">
                                <i data-lucide="arrow-up-circle" class="w-3 h-3"></i>
                                <span>Upgrade</span>
                            </button>`;
                        }
                        return "";
                    })()}
                    ${(typeof isTrackReadonly === "function" && isTrackReadonly(tr)) ? `<button type="button" disabled aria-disabled="true" title="${escapeHtml(typeof t === "function" ? t("Lecture seule") : "Lecture seule")}"
                        class="p-1.5 rounded-lg bg-slate-800/70 text-slate-500 border border-slate-700/60 opacity-50 cursor-not-allowed pointer-events-none shrink-0 inline-flex items-center justify-center">
                        <i data-lucide="lock" class="w-3.5 h-3.5"></i>
                    </button>` : `<button type="button" onclick="event.stopPropagation(); removeDraftAlbumTrack(${idx})" title="Supprimer cette piste de l'album (effectif à l'enregistrement)"
                        class="p-1.5 rounded-lg bg-red-600/15 hover:bg-red-600 text-red-400 hover:text-white border border-red-500/30 transition shrink-0 inline-flex items-center justify-center">
                        <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                    </button>`}
                </div>
            </div>
            ${infoLineText ? `<div class="text-[10px] text-slate-400 pl-1 truncate">API : ${escapeHtml(infoLineText)}</div>` : ""}
        </div>`;
    }).join("");

    const dlAllBtn = document.getElementById("btn-download-all-missing-tracks");
    const dlAllLbl = document.getElementById("btn-download-all-missing-tracks-label");
    if (dlAllBtn) {
        const totalMissing = ALBUM_MISSING_TRACK_PAYLOADS.length;
        const pendingMissing = ALBUM_MISSING_TRACK_PAYLOADS.filter(p =>
            !ALBUM_DOWNLOADED_MISSING_KEYS.has(p.key) &&
            !ALBUM_INFLIGHT_MISSING_KEYS.has(p.key) &&
            !findMatchingServerAlbumJob({ title: p.title, track_number: p.track_number }, p.album, p.artist, p.key)
        );
        const inFlightMissingCount = ALBUM_MISSING_TRACK_PAYLOADS.filter(p =>
            ALBUM_INFLIGHT_MISSING_KEYS.has(p.key) ||
            Boolean(findMatchingServerAlbumJob({ title: p.title, track_number: p.track_number }, p.album, p.artist, p.key))
        ).length;
        const showDlAll = totalMissing > 0 && (pendingMissing.length > 0 || inFlightMissingCount > 0);
        dlAllBtn.classList.toggle("hidden", !showDlAll);
        const allQueuedMissing = showDlAll && pendingMissing.length === 0;
        dlAllBtn.disabled = allQueuedMissing;
        dlAllBtn.classList.toggle("opacity-60", allQueuedMissing);
        dlAllBtn.classList.toggle("cursor-wait", allQueuedMissing);
        if (dlAllLbl && showDlAll) {
            dlAllLbl.textContent = inFlightMissingCount > 0
                ? `En file (${inFlightMissingCount}/${totalMissing})`
                : `Tout télécharger (${pendingMissing.length})`;
        }
    }

    renderIcons(listEl);
}

function startAlbumDraftCellEdit(idx, field) {
    if (isModalRoActive()) return;

    if (idx < 0 || idx >= ALBUM_DRAFT_TRACKS.length) return;
    if (!["track_number", "title", "artist"].includes(field)) return;
    if (ALBUM_EDITING_CELL?.idx === idx && ALBUM_EDITING_CELL?.field === field) return;
    ALBUM_EDITING_CELL = { idx, field };
    renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
    setTimeout(() => {
        const inp = document.getElementById(`album-draft-cell-input-${idx}-${field}`);
        if (inp) {
            inp.focus();
            inp.select();
        }
    }, 10);
}

async function finishAlbumDraftCellEdit(idx, field, val) {
    const item = ALBUM_DRAFT_TRACKS[idx];
    if (item && typeof val === "string") {
        item[field] = val;
    }
    if (ALBUM_EDITING_CELL?.idx === idx && ALBUM_EDITING_CELL?.field === field) {
        ALBUM_EDITING_CELL = null;
        if (field === "track_number" || field === "title") {
            await reconcileDraftTracksWithSelectedApi();
        }
        renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
    }
}

function handleAlbumDraftCellKey(event, idx, field) {
    if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finishAlbumDraftCellEdit(idx, field, event.target.value);
    }
}

async function onDraftTrackFieldChange(idx, field, val) {
    const item = ALBUM_DRAFT_TRACKS[idx];
    if (!item) return;
    item[field] = val;
    if (field === "track_number") {
        await reconcileDraftTracksWithSelectedApi();
        renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
    }
}

async function applyApiTrackNumberToDraft(idx) {
    const item = ALBUM_DRAFT_TRACKS[idx];
    if (!item || !item.api_track_number) return;
    item.track_number = String(item.api_track_number);
    await reconcileDraftTracksWithSelectedApi();
    renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
}

function resetAlbumTracklistState() {
    ALBUM_TRACKLIST_REQ_SEQ++;
    ALBUM_RECONCILE_SEQ++;
    ALBUM_MODAL_TRACK_IDS = [];
    ALBUM_MODAL_INITIAL_ARTIST = "";
    ALBUM_MODAL_INITIAL_ALBUM_ARTIST = "";
    ALBUM_MODAL_INITIAL_ALBUM = "";
    ALBUM_MODAL_INITIAL_YEAR = "";
    ALBUM_MODAL_INITIAL_GENRE = "";
    ALBUM_DOWNLOADED_MISSING_KEYS.clear();
    ALBUM_TRACKLIST_CANDIDATES = [];
    ALBUM_SELECTED_TRACKLIST = null;
    ALBUM_DRAFT_TRACKS = [];
    ALBUM_UNIFIED_ROWS = [];
    ALBUM_MISSING_TRACK_PAYLOADS = [];
    ALBUM_DELETED_DRAFT_IDS = new Set();
    ALBUM_EDITING_CELL = null;
    ALBUM_CANDIDATES_EXPANDED = true;
    CURRENT_ALBUM_GROUP_ID = "";

    const candBox = document.getElementById("album-tracklist-candidates-box");
    if (candBox) candBox.classList.add("hidden");

    const selBanner = document.getElementById("album-tracklist-selected-banner");
    if (selBanner) {
        selBanner.classList.add("hidden");
        selBanner.innerHTML = "";
    }

    const candList = document.getElementById("album-tracklist-candidates-list");
    if (candList) candList.innerHTML = "";

    const candCount = document.getElementById("album-tracklist-candidates-count");
    if (candCount) candCount.textContent = "";

    document.getElementById("btn-toggle-tracklist-candidates")?.classList.add("hidden");
    document.getElementById("btn-resolve-album-conflicts")?.classList.add("hidden");
    document.getElementById("btn-upgrade-album-tracks")?.classList.add("hidden");
    document.getElementById("btn-download-all-missing-tracks")?.classList.add("hidden");

    const tracksList = document.getElementById("modal-album-tracks-list");
    if (tracksList) tracksList.innerHTML = "";

    const tracksHeader = document.getElementById("modal-album-tracks-header");
    if (tracksHeader) tracksHeader.textContent = "Pistes de l'album";

    const tracksSummary = document.getElementById("modal-album-tracks-summary");
    if (tracksSummary) tracksSummary.textContent = "";
}

let TAG_MODAL_OPEN_SEQ = 0;
let MODAL_IS_DIRECT_DOWNLOAD = false;

async function openTagModal(trackId, options = {}) {
    const openSeq = ++TAG_MODAL_OPEN_SEQ;
    const numId = Number(trackId);
    if (!numId) return;

    resetTagModalFullState(true);

    let t = null;
    try {
        const res = await apiFetch("/api/tracks/by-ids", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids: [numId] }),
        });
        if (openSeq !== TAG_MODAL_OPEN_SEQ) return;
        if (res.ok) {
            const rows = await res.json();
            t = rows[0] || null;
            if (!t) {
                ALL_TRACKS = ALL_TRACKS.filter(x => Number(x.id) !== numId);
                showErrorToast("Piste introuvable", "Ce fichier n'est plus présent sur le disque.");
                updateMissingCounters();
                renderLibrary();
                return;
            }
        }
    } catch (_) {
        if (openSeq !== TAG_MODAL_OPEN_SEQ) return;
        t = TRACKS_VIEW_LIST.find(x => x.id === numId)
            || ALL_TRACKS.find(x => x.id === numId)
            || null;
    }
    if (!t || openSeq !== TAG_MODAL_OPEN_SEQ) return;

    const cIdx = ALL_TRACKS.findIndex(x => x.id === t.id);
    if (cIdx !== -1) ALL_TRACKS[cIdx] = t;
    else ALL_TRACKS.push(t);
    const vIdx = TRACKS_VIEW_LIST.findIndex(x => x.id === t.id);
    if (vIdx !== -1) TRACKS_VIEW_LIST[vIdx] = t;

    initDualAudioPlayersSync();
    setModalMode("track");

    document.getElementById("modal-track-id").value = t.id;
    const fpEl = document.getElementById("modal-filepath");
    if (fpEl) {
        const fixedNow = isTrackInFixedLibrary(t);
        fpEl.innerHTML = renderLockedPathHtml(t.filepath || "", fixedNow);
        if (typeof renderIcons === "function" && fpEl.parentElement) renderIcons(fpEl.parentElement);
    }
    const audioEl = document.getElementById("modal-audio-player");
    if (audioEl) {
        if (!audioEl.dataset.errRecoveryBound) {
            audioEl.dataset.errRecoveryBound = "1";
            audioEl.addEventListener("error", () => {
                const curTid = Number(document.getElementById("modal-track-id")?.value || 0);
                if (!curTid || MODAL_MODE !== "track" || document.getElementById("tag-modal")?.classList.contains("hidden")) return;
                const now = Date.now();
                if (now - Number(audioEl.dataset.lastRecoveryTs || 0) < 4000) return;
                audioEl.dataset.lastRecoveryTs = String(now);
                const resumeTime = audioEl.currentTime || 0;
                const shouldResume = resumeTime > 0;
                audioEl.src = `/api/tracks/${curTid}/stream?token=${encodeURIComponent(TOKEN)}&ts=${now}`;
                audioEl.load();
                audioEl.addEventListener("loadedmetadata", () => {
                    if (resumeTime > 0 && Number.isFinite(audioEl.duration) && resumeTime < audioEl.duration) {
                        audioEl.currentTime = resumeTime;
                    }
                    if (shouldResume) audioEl.play().catch(() => {});
                }, { once: true });
            });
        }
        audioEl.src = `/api/tracks/${t.id}/stream?token=${encodeURIComponent(TOKEN)}&ts=${Date.now()}`;
        audioEl.load();
    }
    const metaEl = document.getElementById("modal-audio-meta");
    if (metaEl) {
        const mins = Math.floor((t.duration || 0) / 60);
        const secs = String(Math.floor((t.duration || 0) % 60)).padStart(2, "0");
        const fmtOnly = extractAudioFormat(t);
        const pillHtml = (Number(t.bitrate) > 0 || !fmtOnly)
            ? renderBitratePill(t)
            : `<span class="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium border bg-slate-800 text-slate-300 border-slate-700 inline-flex items-center justify-center whitespace-nowrap shrink-0">${escapeHtml(fmtOnly)}</span>`;
        metaEl.innerHTML = `<span class="inline-flex items-center gap-1.5"><span>${mins}:${secs}</span>${pillHtml}</span>`;
    }

    const titleEl = document.getElementById("modal-title");
    const artistEl = document.getElementById("modal-artist");
    const albumArtistEl = document.getElementById("modal-album-artist");
    const albumEl = document.getElementById("modal-album");
    const trackNumEl = document.getElementById("modal-track-num");
    const yearEl = document.getElementById("modal-year");
    const genreEl = document.getElementById("modal-genre");

    titleEl.value = t.title || "";
    const subtitleElSingle = document.getElementById("modal-subtitle");
    if (subtitleElSingle) {
        subtitleElSingle.value = t.subtitle || "";
        subtitleElSingle.placeholder = typeof window.t === "function" ? window.t("Live, Instrumental,...") : "Live, Instrumental,...";
    }
    artistEl.value = t.artist || "";
    albumArtistEl.value = t.album_artist || t.artist || "";
    albumEl.value = t.album || "";
    const cleanTrk = String(t.track_number || "").trim();
    trackNumEl.value = (cleanTrk && cleanTrk !== "0") ? cleanTrk : "";
    const cleanYr = String(t.year || "").trim();
    yearEl.value = (cleanYr && cleanYr !== "0000") ? cleanYr : "";
    genreEl.value = t.genre || "";
    const bpmEl = document.getElementById("modal-bpm");
    if (bpmEl) bpmEl.value = Number(t.bpm) > 0 ? String(t.bpm) : "";
    await ensureMusicLibrariesLoaded();
    populateModalLibrarySelect(t.library_id ?? null, false);
    syncModalReadonlySaveButton(isTrackReadonly(t));
    document.getElementById("modal-mb-track-id").value = t.mb_track_id || "";
    document.getElementById("modal-mb-album-id").value = t.mb_album_id || "";
    document.getElementById("modal-mb-release-group-id").value = t.mb_release_group_id || "";
    document.getElementById("modal-mb-artist-id").value = t.mb_artist_id || "";
    document.getElementById("modal-mb-album-artist-id").value = t.mb_album_artist_id || "";

    if (PENDING_DIRECT_DOWNLOAD && PENDING_DIRECT_DOWNLOAD.completed) {
        PENDING_DIRECT_DOWNLOAD = null;
    }
    renderModalOriginalCover(t.id, t);
    updateYtdlpCookiesBadge();
    setDirectDownloadModalActionStates(false);
    setTimeout(() => loadTrackLyricsIntoModal(t.id, Boolean(options.openLyrics)), 0);

    document.getElementById("tag-modal").classList.remove("hidden");
    lucide.createIcons();
}

async function openFilteredTracksModal() {
    if (!TRACKS_VIEW_LIST.length) return;
    if (TRACKS_VIEW_LIST.length > 500 && !(await showConfirmModal({ title: "Édition par lot", message: `Éditer les ${TRACKS_VIEW_LIST.length} pistes visibles en même temps ?`, rawMessage: true, confirmText: "Continuer", variant: "warning" }))) {
        return;
    }
    openBatchTracksModal(TRACKS_VIEW_LIST, { source: "tracks" });
}

async function openFilteredAlbumsModal() {
    if (!ALBUMS_VIEW_LIST.length) return;
    if (ALBUMS_VIEW_LIST.length > 50 && !(await showConfirmModal({ title: "Édition par lot", message: `Éditer les ${ALBUMS_VIEW_LIST.length} albums affichés en même temps ?`, rawMessage: true, confirmText: "Continuer", variant: "warning" }))) {
        return;
    }
    openAlbumsCollectionModal(ALBUMS_VIEW_LIST);
}

async function openAlbumModal(albumIdx) {
    const albumObj = ALBUMS_VIEW_LIST[albumIdx];
    if (!albumObj) return;
    const hasTracks = Array.isArray(albumObj.tracks) && albumObj.tracks.length > 0;
    const hasIds = Array.isArray(albumObj.trackIds) && albumObj.trackIds.length > 0;
    if (!hasTracks && !hasIds) return;
    await openAlbumsCollectionModal([albumObj]);
}

async function openAlbumsCollectionModal(albumObjs) {
    if (!Array.isArray(albumObjs) || !albumObjs.length) return;
    const rawTracks = [];
    const requestedIds = [];

    for (const alb of albumObjs) {
        if (Array.isArray(alb.trackIds) && alb.trackIds.length > 0) {
            for (const tid of alb.trackIds) requestedIds.push(Number(tid));
        } else if (Array.isArray(alb.tracks) && alb.tracks.length > 0) {
            for (const t of alb.tracks) {
                if (t?.id) requestedIds.push(Number(t.id));
                else rawTracks.push(t);
            }
        }
    }

    const uniqueIds = [...new Set(requestedIds.filter(id => Number.isFinite(id) && id > 0))];
    if (uniqueIds.length > 0) {
        try {
            const res = await apiFetch("/api/tracks/by-ids", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ids: uniqueIds }),
            });
            if (res.ok) {
                const fetched = await res.json();
                const liveIds = new Set((fetched || []).map(t => Number(t.id)));
                const prunedIds = uniqueIds.filter(id => !liveIds.has(id));
                if (prunedIds.length > 0) {
                    const prunedSet = new Set(prunedIds);
                    ALL_TRACKS = ALL_TRACKS.filter(x => !prunedSet.has(Number(x.id)));
                }
                for (const t of (fetched || [])) {
                    rawTracks.push(t);
                    const cIdx = ALL_TRACKS.findIndex(x => x.id === t.id);
                    if (cIdx !== -1) ALL_TRACKS[cIdx] = t;
                    else ALL_TRACKS.push(t);
                }
                if (prunedIds.length > 0) {
                    updateMissingCounters();
                    renderLibrary();
                }
            }
        } catch (_) {}
    }

    if (!rawTracks.length) {
        showErrorToast("Pistes introuvables", "Les fichiers de cet album ne sont plus présents sur le disque.");
        updateMissingCounters();
        renderLibrary();
        return;
    }
    openBatchTracksModal(rawTracks, {
        source: "albums",
        albumsCount: albumObjs.length,
        fallbackLabel: albumObjs.length > 1 ? `${albumObjs.length} albums` : (albumObjs[0].album || ""),
    });
}

const KPI_FILTER_LABELS = {
    missing_title: "Sans titre",
    missing_artist: "Sans artiste",
    missing_album: "Sans album",
    missing_year: "Sans année",
    missing_genre: "Sans genre",
    missing_cover: "Sans pochette",
    low_cover: "Dim. pochette",
    low_quality: "Bitrate faible",
    missing_lrc: "Sans paroles",
};

function findFullAlbumTracksForSample(sampleTracks) {
    if (!Array.isArray(sampleTracks) || !sampleTracks.length) return [];
    if (!Array.isArray(ALL_TRACKS) || ALL_TRACKS.length === 0) return sampleTracks;
    const targetAlbums = new Set(
        sampleTracks.map(t => normalizeSearchText(t.album || "")).filter(Boolean)
    );
    const targetDirs = new Set(
        sampleTracks.map(t => (t.filepath || "").replace(/\/[^/]+$/, "").toLowerCase()).filter(Boolean)
    );
    if (!targetAlbums.size && !targetDirs.size) return sampleTracks;

    return ALL_TRACKS.filter(t => {
        const dir = (t.filepath || "").replace(/\/[^/]+$/, "").toLowerCase();
        if (dir && targetDirs.has(dir)) return true;
        const normAlb = normalizeSearchText(t.album || "");
        if (!normAlb || !targetAlbums.has(normAlb)) return false;
        const sampleArtists = sampleTracks
            .map(s => normalizeSearchText(s.album_artist || s.artist || ""))
            .filter(Boolean);
        if (!sampleArtists.length) return true;
        const candArt = normalizeSearchText(`${t.album_artist || ""} ${t.artist || ""}`);
        return sampleArtists.some(sa => candArt.includes(sa) || sa.includes(candArt));
    });
}

function updateAlbumModalFilterBadge(albumTracks, options = {}) {
    const badgeEl = document.getElementById("modal-header-filter-badge");
    const textEl = document.getElementById("modal-header-filter-text");
    if (!badgeEl || !textEl) return;

    if (options.expandedFullAlbum) {
        badgeEl.classList.add("hidden");
        return;
    }

    const activeReasons = [];
    if (MISSING_FILTER && MISSING_FILTER !== "all") {
        activeReasons.push(KPI_FILTER_LABELS[MISSING_FILTER] || MISSING_FILTER);
    }
    const searchQuery = (document.getElementById("library-search")?.value || "").trim();
    if (searchQuery) {
        const shortQ = searchQuery.length > 18 ? `${searchQuery.slice(0, 18)}…` : searchQuery;
        activeReasons.push(`« ${shortQ} »`);
    }
    if (options.source === "albums") {
        if (ALBUM_MULTI_COVER_ONLY) activeReasons.push("Plusieurs pochettes");
        if (ALBUM_MULTI_TRACK_ONLY) activeReasons.push("Plusieurs pistes");
        if (ALBUM_MULTI_ALBUM_ARTIST_ONLY) activeReasons.push("Plusieurs artistes");
    }

    const isSingleAlbum = options.source === "albums" && (options.albumsCount || 1) === 1;
    if (isSingleAlbum) {
        badgeEl.classList.add("hidden");
        return;
    }
    const fullAlbumTracks = albumTracks;
    const hiddenCount = 0;

    if (!activeReasons.length) {
        badgeEl.classList.add("hidden");
        return;
    }

    const parts = [];
    if (activeReasons.length) parts.push(`Filtre : ${activeReasons.join(" + ")}`);
    if (hiddenCount > 0) parts.push(`${albumTracks.length}/${fullAlbumTracks.length} pistes`);

    textEl.textContent = parts.join(" • ");
    badgeEl.disabled = !(isSingleAlbum && hiddenCount > 0);
    badgeEl.classList.toggle("cursor-pointer", isSingleAlbum && hiddenCount > 0);
    badgeEl.classList.toggle("cursor-default", !(isSingleAlbum && hiddenCount > 0));
    badgeEl.title = (isSingleAlbum && hiddenCount > 0)
        ? `${hiddenCount} ${hiddenCount > 1 ? "pistes de cet album masquées" : "piste de cet album masquée"} par le filtre — cliquer pour charger tout l'album (${fullAlbumTracks.length} ${fullAlbumTracks.length > 1 ? "pistes" : "piste"})`
        : "Sélection issue d'une vue filtrée";
    badgeEl.classList.remove("hidden");
}

function expandAlbumModalToFullTracks() {
    const currentTracks = ALBUM_MODAL_TRACK_IDS
        .map(id => ALL_TRACKS.find(t => t.id === id))
        .filter(Boolean);
    if (!currentTracks.length) return;
    const fullTracks = findFullAlbumTracksForSample(currentTracks);
    if (fullTracks.length <= currentTracks.length) return;

    openBatchTracksModal(fullTracks, {
        source: "albums",
        albumsCount: 1,
        fallbackLabel: fullTracks[0]?.album || "",
        expandedFullAlbum: true,
    });
    showInfoToast("Album complet chargé", `${fullTracks.length} ${fullTracks.length > 1 ? "pistes affichées" : "piste affichée"} dans la modale.`);
}

function openBatchTracksModal(trackObjs, options = {}) {
    if (!Array.isArray(trackObjs) || !trackObjs.length) return;

    const seenTrackIds = new Set();
    const albumTracks = [];
    for (const t of trackObjs) {
        if (t && !seenTrackIds.has(t.id)) {
            seenTrackIds.add(t.id);
            albumTracks.push(t);
        }
    }
    if (!albumTracks.length) return;

    TAG_MODAL_OPEN_SEQ++;
    resetTagModalFullState(true);
    setModalMode("album");

    const isTracksBatch = options.source === "tracks";
    const albumsCount = options.albumsCount || 1;
    const isMultiAlbum = !isTracksBatch && albumsCount > 1;
    const headerTitle = document.getElementById("modal-header-title");
    if (headerTitle) {
        if (isTracksBatch) {
            headerTitle.textContent = albumTracks.length === 1
                ? "Édition de la piste (mode album)"
                : `Édition de ${albumTracks.length} pistes`;
        } else {
            headerTitle.textContent = isMultiAlbum
                ? `Édition de ${albumsCount} albums`
                : "Édition de l'album";
        }
    }

    updateAlbumModalFilterBadge(albumTracks, options);

    ALBUM_MODAL_TRACK_IDS = albumTracks.map(t => t.id);
    const allBatchRo = albumTracks.length > 0 && albumTracks.every(tr => isTrackReadonly(tr));
    syncModalReadonlySaveButton(allBatchRo);
    const seedAlb = normalizeSearchText(albumTracks[0]?.album || options.fallbackLabel || "");
    const seedArt = normalizeSearchText(albumTracks[0]?.album_artist || albumTracks[0]?.artist || "");
    CURRENT_ALBUM_GROUP_ID = seedAlb
        ? `alb_${seedArt}__${seedAlb}`.replace(/[^a-z0-9_]+/g, "_")
        : `alb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    ALBUM_SELECTED_COVER_TRACK_ID = null;
    ALBUM_UPLOADED_COVER_FILE = null;
    ALBUM_DRAFT_TRACKS = [];
    ALBUM_TRACKLIST_CANDIDATES = [];
    ALBUM_SELECTED_TRACKLIST = null;
    ALBUM_TRACKLIST_REQ_SEQ++;
    ALBUM_UNIFIED_ROWS = [];
    ALBUM_CANDIDATES_EXPANDED = true;
    document.getElementById("album-tracklist-candidates-box")?.classList.add("hidden");
    const prevSelBanner = document.getElementById("album-tracklist-selected-banner");
    if (prevSelBanner) {
        prevSelBanner.classList.add("hidden");
        prevSelBanner.innerHTML = "";
    }
    const prevCandList = document.getElementById("album-tracklist-candidates-list");
    if (prevCandList) prevCandList.innerHTML = "";
    document.getElementById("btn-toggle-tracklist-candidates")?.classList.add("hidden");
    initAlbumDraftTracks(albumTracks);

    document.getElementById("modal-track-id").value = albumTracks[0].id;
    document.getElementById("modal-cover-url").value = "";
    document.getElementById("modal-inherit-cover-track-id").value = "";
    document.getElementById("modal-remove-cover").value = "0";

    const dirs = [...new Set(albumTracks.map(t => (t.filepath || "").replace(/\/[^/]+$/, "")).filter(Boolean))];
    const fpEl = document.getElementById("modal-filepath");
    if (fpEl) {
        const fullDirText = dirs.join(" • ") || options.fallbackLabel || `${albumTracks.length} ${albumTracks.length > 1 ? "pistes" : "piste"}`;
        fpEl.textContent = dirs.length > 3
            ? `${dirs.length} dossiers • ${dirs.slice(0, 2).join(" • ")}...`
            : fullDirText;
        fpEl.title = fullDirText;
    }

    renderAlbumModalTracksList(
        albumTracks,
        albumsCount,
        isTracksBatch ? "Pistes sélectionnées" : null
    );

    const titleEl = document.getElementById("modal-title");
    const artistEl = document.getElementById("modal-artist");
    const albumArtistEl = document.getElementById("modal-album-artist");
    const albumEl = document.getElementById("modal-album");
    const trackNumEl = document.getElementById("modal-track-num");
    const yearEl = document.getElementById("modal-year");
    const genreEl = document.getElementById("modal-genre");

    titleEl.value = "";
    titleEl.placeholder = isTracksBatch ? "Non modifiable en édition groupée" : "Non modifiable en vue album";
    const subtitleElBatch = document.getElementById("modal-subtitle");
    if (subtitleElBatch) {
        subtitleElBatch.value = "";
        subtitleElBatch.placeholder = isTracksBatch ? "Non modifiable en édition groupée" : "Non modifiable en vue album";
    }
    trackNumEl.value = "";
    trackNumEl.placeholder = "—";

    const distinctAlbums = [...new Set(albumTracks.map(t => (t.album || "").trim()).filter(Boolean))];
    if (distinctAlbums.length === 1) {
        albumEl.value = distinctAlbums[0];
        albumEl.placeholder = "";
        ALBUM_MODAL_INITIAL_ALBUM = distinctAlbums[0];
    } else {
        albumEl.value = "";
        albumEl.placeholder = distinctAlbums.length > 1
            ? "Plusieurs albums"
            : (isTracksBatch ? "Nom de l'album à créer..." : "");
        ALBUM_MODAL_INITIAL_ALBUM = "";
    }

    const distinctArtists = [...new Set(albumTracks.map(t => (t.artist || "").trim()).filter(Boolean))];
    if (distinctArtists.length === 1) {
        setMultiArtistPill("artist", false);
        artistEl.value = distinctArtists[0];
        artistEl.placeholder = "";
        ALBUM_MODAL_INITIAL_ARTIST = distinctArtists[0];
    } else if (distinctArtists.length > 1) {
        setMultiArtistPill("artist", true);
        artistEl.placeholder = "";
        ALBUM_MODAL_INITIAL_ARTIST = "";
    } else {
        setMultiArtistPill("artist", false);
        artistEl.value = "";
        artistEl.placeholder = "";
        ALBUM_MODAL_INITIAL_ARTIST = "";
    }

    const distinctAlbumArtists = [...new Set(albumTracks.map(t => (t.album_artist || "").trim()).filter(Boolean))];
    if (distinctAlbumArtists.length === 1) {
        setMultiArtistPill("album_artist", false);
        albumArtistEl.value = distinctAlbumArtists[0];
        albumArtistEl.placeholder = "";
        ALBUM_MODAL_INITIAL_ALBUM_ARTIST = distinctAlbumArtists[0];
    } else if (distinctAlbumArtists.length === 0 && distinctArtists.length === 1) {
        setMultiArtistPill("album_artist", false);
        albumArtistEl.value = distinctArtists[0];
        albumArtistEl.placeholder = "";
        ALBUM_MODAL_INITIAL_ALBUM_ARTIST = distinctArtists[0];
    } else if (distinctAlbumArtists.length > 1) {
        setMultiArtistPill("album_artist", true);
        albumArtistEl.placeholder = "";
        ALBUM_MODAL_INITIAL_ALBUM_ARTIST = "";
    } else {
        setMultiArtistPill("album_artist", false);
        albumArtistEl.value = "";
        albumArtistEl.placeholder = "";
        ALBUM_MODAL_INITIAL_ALBUM_ARTIST = "";
    }

    const distinctYears = [...new Set(albumTracks.map(t => (t.year && t.year !== "0000" ? t.year.trim() : "")).filter(Boolean))];
    if (distinctYears.length === 1) {
        yearEl.value = distinctYears[0];
        yearEl.placeholder = "";
        ALBUM_MODAL_INITIAL_YEAR = distinctYears[0];
    } else {
        yearEl.value = "";
        yearEl.placeholder = distinctYears.length > 1 ? "Plusieurs années" : "AAAA";
        ALBUM_MODAL_INITIAL_YEAR = "";
    }

    const distinctGenres = [...new Set(albumTracks.map(t => (t.genre || "").trim()).filter(Boolean))];
    if (distinctGenres.length === 1) {
        genreEl.value = distinctGenres[0];
        genreEl.placeholder = "";
        ALBUM_MODAL_INITIAL_GENRE = distinctGenres[0];
    } else {
        genreEl.value = "";
        genreEl.placeholder = distinctGenres.length > 1 ? "Plusieurs genres" : "";
        ALBUM_MODAL_INITIAL_GENRE = "";
    }

    const variantsMap = new Map();
    for (const t of albumTracks) {
        if (!t.has_cover) continue;
        const key = (t.cover_hash && t.cover_hash !== "none") ? t.cover_hash : `id_${t.id}`;
        const area = parseDimArea(t.cover_dimensions || "");
        const existing = variantsMap.get(key);
        if (existing) {
            existing.count++;
            if (area > existing.area) {
                existing.area = area;
                existing.sampleTrackId = t.id;
                existing.dimensions = t.cover_dimensions || "";
            }
        } else {
            variantsMap.set(key, {
                key,
                sampleTrackId: t.id,
                dimensions: t.cover_dimensions || "",
                area,
                count: 1,
            });
        }
    }

    ALBUM_COVER_VARIANTS = [...variantsMap.values()].sort((a, b) => (b.count - a.count) || (b.area - a.area));

    if (ALBUM_COVER_VARIANTS.length > 0) {
        const primary = ALBUM_COVER_VARIANTS[0];
        document.getElementById("modal-track-id").value = primary.sampleTrackId;
        if ((!isTracksBatch && !isMultiAlbum && ALBUM_COVER_VARIANTS.length > 1) || (ALBUM_COVER_VARIANTS.length === 1 && primary.count < albumTracks.length)) {
            ALBUM_SELECTED_COVER_TRACK_ID = primary.sampleTrackId;
        }
        setModalCoverImageState({
            imgSrc: `/api/tracks/${primary.sampleTrackId}/cover?ts=${COVER_CACHE_TS}`,
            badgeText: formatDimensions(primary.dimensions),
            badgeColor: "text-blue-300",
            onClickAttr: `onclick="event.stopPropagation(); openCoverLightbox(${primary.sampleTrackId})"`,
        });
    } else {
        setModalCoverEmptyState();
    }

    const distinctMbAlb = [...new Set(albumTracks.map(t => (t.mb_album_id || "").trim()).filter(Boolean))];
    const distinctMbRg = [...new Set(albumTracks.map(t => (t.mb_release_group_id || "").trim()).filter(Boolean))];
    document.getElementById("modal-mb-album-id").value = distinctMbAlb.length === 1 ? distinctMbAlb[0] : "";
    document.getElementById("modal-mb-release-group-id").value = distinctMbRg.length === 1 ? distinctMbRg[0] : "";
    updateModalMbBadge();

    const dLibs = [...new Set(albumTracks.map(t => t.library_id).filter(v => v !== null && v !== undefined).map(Number))];
    ensureMusicLibrariesLoaded().then(() => populateModalLibrarySelect(dLibs.length === 1 ? dLibs[0] : null, dLibs.length > 1));
    setTimeout(() => loadAlbumNfoEditorial(ALBUM_MODAL_TRACK_IDS), 0);
    renderAlbumCoverVariants();
    document.getElementById("tag-modal").classList.remove("hidden");
    lucide.createIcons();
}

function updateModalMbBadge() {
    const badge = document.getElementById("modal-mb-badge");
    if (!badge) return;
    const hasMb = Boolean(
        (document.getElementById("modal-mb-album-id")?.value || "").trim() ||
        (document.getElementById("modal-mb-release-group-id")?.value || "").trim()
    );
    badge.classList.toggle("hidden", !hasMb);
}

async function loadAlbumNfoEditorial(trackIds) {
    ALBUM_MODAL_INITIAL_RATING = "";
    ALBUM_MODAL_INITIAL_REVIEW = "";
    ALBUM_EDITORIAL_CANDIDATES = [];
    const ratingEl = document.getElementById("modal-album-rating");
    const reviewEl = document.getElementById("modal-album-review");
    const candsEl = document.getElementById("modal-album-editorial-candidates");
    if (ratingEl) ratingEl.value = "";
    if (reviewEl) reviewEl.value = "";
    if (candsEl) {
        candsEl.innerHTML = "";
        candsEl.classList.add("hidden");
    }
    if (!Array.isArray(trackIds) || !trackIds.length) return;
    try {
        const res = await apiFetch("/api/albums/nfo-info", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ track_ids: trackIds.slice(0, 50) }),
        });
        if (!res.ok || MODAL_MODE !== "album") return;
        const info = await res.json();
        ALBUM_MODAL_INITIAL_RATING = info.rating || "";
        ALBUM_MODAL_INITIAL_REVIEW = info.review || "";
        if (ratingEl && !ratingEl.value) ratingEl.value = ALBUM_MODAL_INITIAL_RATING;
        if (reviewEl && !reviewEl.value) reviewEl.value = ALBUM_MODAL_INITIAL_REVIEW;
        if (info.mb_album_id && !document.getElementById("modal-mb-album-id").value) {
            document.getElementById("modal-mb-album-id").value = info.mb_album_id;
        }
        if (info.mb_release_group_id && !document.getElementById("modal-mb-release-group-id").value) {
            document.getElementById("modal-mb-release-group-id").value = info.mb_release_group_id;
        }
        updateModalMbBadge();
    } catch (_) {}
}

async function searchAlbumEditorial() {
    const album = (document.getElementById("modal-album")?.value || "").trim();
    const artist = (document.getElementById("modal-album-artist")?.value || document.getElementById("modal-artist")?.value || "").trim();
    if (!album) {
        showErrorToast("Nom d'album requis", "Renseigne le titre de l'album avant de chercher sa description.");
        return;
    }
    const candsEl = document.getElementById("modal-album-editorial-candidates");
    setButtonLoading("btn-search-album-editorial", true, "Recherche...");
    try {
        const params = new URLSearchParams({ artist, album });
        const res = await apiFetch(`/api/providers/album-editorial?${params.toString()}`);
        const list = res.ok ? await res.json() : [];
        ALBUM_EDITORIAL_CANDIDATES = Array.isArray(list) ? list : [];
        if (!ALBUM_EDITORIAL_CANDIDATES.length) {
            showErrorToast("Aucune fiche éditoriale", "Aucune critique Wikipedia ou note MusicBrainz trouvée pour cet album.");
            return;
        }
        if (ALBUM_EDITORIAL_CANDIDATES.length === 1) {
            applyAlbumEditorialCandidate(0);
            return;
        }
        if (candsEl) {
            candsEl.classList.remove("hidden");
            candsEl.innerHTML = ALBUM_EDITORIAL_CANDIDATES.map((c, i) => `
                <div class="card-sub rounded-xl p-2.5 flex items-start justify-between gap-2 text-xs">
                    <div class="min-w-0 flex-1">
                        <div class="font-semibold text-amber-200">${escapeHtml(c.provider)} — ${escapeHtml(c.title || album)}${c.rating ? ` • Note ${escapeHtml(c.rating)}/10` : ""}</div>
                        <div class="text-[11px] text-slate-400 line-clamp-2 mt-0.5">${escapeHtml(c.review || "Note uniquement")}</div>
                    </div>
                    <button type="button" onclick="applyAlbumEditorialCandidate(${i})"
                        class="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold shrink-0">
                        Utiliser
                    </button>
                </div>
            `).join("");
        }
    } finally {
        setButtonLoading("btn-search-album-editorial", false);
    }
}

function applyAlbumEditorialCandidate(idx) {
    const c = ALBUM_EDITORIAL_CANDIDATES[idx];
    if (!c) return;
    const ratingEl = document.getElementById("modal-album-rating");
    const reviewEl = document.getElementById("modal-album-review");
    if (c.rating && ratingEl && !ratingEl.value.trim()) {
        ratingEl.value = c.rating;
    }
    if (c.review && reviewEl) {
        reviewEl.value = c.review;
    }
    document.getElementById("modal-album-editorial-candidates")?.classList.add("hidden");
    showInfoToast("Description chargée en brouillon", "Vérifie le texte puis clique sur Enregistrer pour l'écrire dans album.nfo.");
}

function renderAlbumCoverVariants() {
    const box = document.getElementById("album-covers-box");
    const list = document.getElementById("album-covers-list");
    const title = document.getElementById("album-covers-title");
    if (!box || !list) return;

    if (MODAL_MODE !== "album" || ALBUM_COVER_VARIANTS.length <= 1) {
        box.classList.add("hidden");
        return;
    }

    box.classList.remove("hidden");
    if (title) {
        title.textContent = `Pochettes présentes dans l'album (${ALBUM_COVER_VARIANTS.length} variantes)`;
    }

    list.innerHTML = ALBUM_COVER_VARIANTS.map((v, idx) => {
        const isSelected = ALBUM_SELECTED_COVER_TRACK_ID === v.sampleTrackId && !ALBUM_UPLOADED_COVER_FILE && document.getElementById("modal-remove-cover").value !== "1";
        const dimLabel = formatDimensions(v.dimensions) || "Taille inconnue";
        return `
        <div onclick="selectAlbumCoverVariant(${idx})"
            class="card-sub rounded-xl p-2 cursor-pointer transition space-y-1.5 ${isSelected ? 'border-blue-500 ring-2 ring-blue-500/40 bg-blue-950/20' : 'hover:border-slate-600'}">
            <div class="relative aspect-square w-full rounded-lg overflow-hidden bg-slate-900 border border-slate-800">
                <img src="/api/tracks/${v.sampleTrackId}/cover?thumb=1&ts=${COVER_CACHE_TS}" class="w-full h-full object-contain" alt="Pochette ${idx + 1}">
                <span class="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/80 border border-white/15 text-[10px] font-mono text-blue-300">${escapeHtml(dimLabel)}</span>
                ${isSelected ? `<span class="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-blue-600 text-white text-[10px] font-semibold flex items-center gap-0.5"><i data-lucide="check" class="w-3 h-3"></i> Choisi</span>` : ""}
            </div>
            <div class="flex items-center justify-between text-[11px] px-0.5">
                <span class="text-slate-300 font-medium">${v.count} ${v.count > 1 ? "pistes" : "piste"}</span>
                <button type="button" onclick="event.stopPropagation(); openCoverLightbox(${v.sampleTrackId})" class="text-slate-400 hover:text-white" title="Agrandir">
                    <i data-lucide="maximize-2" class="w-3.5 h-3.5"></i>
                </button>
            </div>
        </div>`;
    }).join("");
    lucide.createIcons();
}

function selectAlbumCoverVariant(idx) {
    if (isModalRoActive()) return;

    const variant = ALBUM_COVER_VARIANTS[idx];
    if (!variant) return;

    ALBUM_SELECTED_COVER_TRACK_ID = variant.sampleTrackId;
    ALBUM_UPLOADED_COVER_FILE = null;
    document.getElementById("modal-cover-url").value = "";
    document.getElementById("modal-remove-cover").value = "0";
    document.getElementById("modal-track-id").value = variant.sampleTrackId;

    setModalCoverImageState({
        imgSrc: `/api/tracks/${variant.sampleTrackId}/cover?ts=${COVER_CACHE_TS}`,
        badgeText: formatDimensions(variant.dimensions),
        badgeColor: "text-emerald-300",
        onClickAttr: `onclick="event.stopPropagation(); openCoverLightbox(${variant.sampleTrackId})"`,
        titleAttr: "Pochette sélectionnée pour tout l'album",
    });
    renderAlbumCoverVariants();
}

function setModalCoverEmptyState() {
    const preview = document.getElementById("modal-cover-preview");
    const removeBtn = document.getElementById("btn-remove-cover");
    if (!preview) return;
    preview.dataset.hasImage = "0";
    preview.title = "Cliquer ou déposer une image pour ajouter une pochette";
    preview.classList.add("cursor-pointer", "border-dashed", "hover:border-blue-500/60", "hover:bg-blue-950/20");
    preview.innerHTML = `
        <i data-lucide="image-plus" class="w-7 h-7 md:w-9 md:h-9 mb-1 text-slate-400"></i>
        <span class="text-[10px] md:text-xs text-red-400 font-medium text-center px-1">Sans pochette</span>
        <span class="hidden md:block text-[10px] text-slate-500 text-center px-2 mt-0.5">Cliquer ou déposer</span>
    `;
    if (removeBtn) removeBtn.classList.add("hidden");
    updateCoverTransformButtons(false);
    lucide.createIcons();
}

function updateCoverTransformButtons(isNonSquare) {
    const cropBtn = document.getElementById("btn-crop-cover");
    const stretchBtn = document.getElementById("btn-stretch-cover");
    const show = Boolean(isNonSquare);

    if (cropBtn) {
        cropBtn.classList.toggle("hidden", !show);
        cropBtn.disabled = !show;
    }
    if (stretchBtn) {
        stretchBtn.classList.toggle("hidden", !show);
        stretchBtn.disabled = !show;
    }
}

function setModalCoverImageState({ imgSrc, badgeText = "", badgeColor = "text-blue-300", onClickAttr = "", titleAttr = "Agrandir la pochette" }) {
    const preview = document.getElementById("modal-cover-preview");
    const removeBtn = document.getElementById("btn-remove-cover");
    if (!preview) return;
    preview.dataset.hasImage = "1";
    preview.title = "";
    preview.classList.remove("cursor-pointer", "border-dashed", "hover:border-blue-500/60", "hover:bg-blue-950/20");
    const badgeHtml = badgeText
        ? `<span class="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/75 border border-white/15 text-[10px] font-mono ${badgeColor} pointer-events-none">${escapeHtml(badgeText)}</span>`
        : "";
    preview.innerHTML = `
        <div class="relative w-full h-full">
            <img draggable="false" ${onClickAttr} title="${escapeHtml(titleAttr)}" src="${escapeHtml(imgSrc)}" class="w-full h-full object-contain ${onClickAttr ? 'cursor-zoom-in' : ''}">
            ${badgeHtml}
        </div>`;
    if (removeBtn) removeBtn.classList.remove("hidden");

    const dimMatch = String(badgeText || "").match(/(\d+)\s*[x×]\s*(\d+)/i);
    const initialNonSquare = dimMatch ? Number(dimMatch[1]) !== Number(dimMatch[2]) : false;
    updateCoverTransformButtons(initialNonSquare);

    const imgEl = preview.querySelector("img");
    if (imgEl) {
        const syncFromNaturalDims = () => {
            if (imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
                updateCoverTransformButtons(imgEl.naturalWidth !== imgEl.naturalHeight);
            }
        };
        if (imgEl.complete && imgEl.naturalWidth > 0) {
            syncFromNaturalDims();
        } else {
            imgEl.addEventListener("load", syncFromNaturalDims, { once: true });
            imgEl.addEventListener("error", () => {
                if (MODAL_MODE === "album" && ALBUM_COVER_VARIANTS.length > 1) {
                    const failedTid = ALBUM_SELECTED_COVER_TRACK_ID || Number(document.getElementById("modal-track-id")?.value || 0);
                    ALBUM_COVER_VARIANTS = ALBUM_COVER_VARIANTS.filter(v => v.sampleTrackId !== failedTid);
                    renderAlbumCoverVariants();
                    if (ALBUM_COVER_VARIANTS.length > 0) {
                        selectAlbumCoverVariant(0);
                        showInfoToast("Pochette obsolète retirée", "Une variante introuvable sur le disque a été nettoyée.");
                        return;
                    }
                }
                setModalCoverEmptyState();
            }, { once: true });
        }
    }
    lucide.createIcons();
}

function removeModalCover() {
    if (typeof isCurrentModalTargetReadonly === "function" && isCurrentModalTargetReadonly()) { syncFullModalReadonly(true); return; }

    document.getElementById("modal-remove-cover").value = "1";
    document.getElementById("modal-cover-url").value = "";
    document.getElementById("modal-inherit-cover-track-id").value = "";
    ALBUM_SELECTED_COVER_TRACK_ID = null;
    ALBUM_UPLOADED_COVER_FILE = null;
    TRACK_PENDING_COVER_FILE = null;
    setModalCoverEmptyState();
    if (MODAL_MODE === "album") {
        renderAlbumCoverVariants();
    }
}

function renderModalOriginalCover(trackId, trackObj = null) {
    const t = trackObj
        || ALL_TRACKS.find(x => x.id === Number(trackId))
        || TRACKS_VIEW_LIST.find(x => x.id === Number(trackId));
    const isRemoved = document.getElementById("modal-remove-cover")?.value === "1";
    if (t && t.has_cover && !isRemoved) {
        setModalCoverImageState({
            imgSrc: `/api/tracks/${t.id}/cover?ts=${COVER_CACHE_TS}`,
            badgeText: formatDimensions(t.cover_dimensions),
            badgeColor: "text-blue-300",
            onClickAttr: `onclick="event.stopPropagation(); openCoverLightbox(${t.id})"`,
        });
    } else {
        setModalCoverEmptyState();
    }
}

function stopModalAudio() {
    const audioEl = document.getElementById("modal-audio-player");
    if (audioEl) {
        audioEl.pause();
        audioEl.removeAttribute("src");
        audioEl.load();
    }
    const metaEl = document.getElementById("modal-audio-meta");
    if (metaEl) metaEl.innerHTML = "";

    const stagedEl = document.getElementById("modal-staged-audio-player");
    if (stagedEl) {
        stagedEl.pause();
        stagedEl.removeAttribute("src");
        stagedEl.load();
    }
    const stagedMetaEl = document.getElementById("modal-staged-audio-meta");
    if (stagedMetaEl) stagedMetaEl.innerHTML = "";
    document.getElementById("modal-staged-audio-row")?.classList.add("hidden");
    document.getElementById("modal-orig-audio-badge")?.classList.add("hidden");
}

function resetTagModalFullState(discardStaged = true) {
    MODAL_IS_DIRECT_DOWNLOAD = false;
    COVER_SUGGEST_SEQ++;
    if (COVER_SUGGEST_TIMER) {
        clearTimeout(COVER_SUGGEST_TIMER);
        COVER_SUGGEST_TIMER = null;
    }

    TRACK_PENDING_COVER_FILE = null;
    ALBUM_COVER_VARIANTS = [];
    ALBUM_SELECTED_COVER_TRACK_ID = null;
    ALBUM_UPLOADED_COVER_FILE = null;

    const trackIdEl = document.getElementById("modal-track-id");
    if (trackIdEl) trackIdEl.value = "";
    const covUrlEl = document.getElementById("modal-cover-url");
    if (covUrlEl) covUrlEl.value = "";
    const inhCovEl = document.getElementById("modal-inherit-cover-track-id");
    if (inhCovEl) inhCovEl.value = "";
    const remCovEl = document.getElementById("modal-remove-cover");
    if (remCovEl) remCovEl.value = "0";
    const covFileEl = document.getElementById("modal-cover-file");
    if (covFileEl) covFileEl.value = "";
    const lyrFileEl = document.getElementById("modal-lyrics-file");
    if (lyrFileEl) lyrFileEl.value = "";

    setMultiArtistPill("artist", false);
    setMultiArtistPill("album_artist", false);

    [
        "modal-mb-track-id",
        "modal-mb-album-id",
        "modal-mb-release-group-id",
        "modal-mb-artist-id",
        "modal-mb-album-artist-id",
        "modal-album-rating",
        "modal-album-review",
    ].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = "";
    });
    document.getElementById("modal-mb-badge")?.classList.add("hidden");
    const edCands = document.getElementById("modal-album-editorial-candidates");
    if (edCands) {
        edCands.innerHTML = "";
        edCands.classList.add("hidden");
    }

    [
        "modal-title",
        "modal-subtitle",
        "modal-artist",
        "modal-album-artist",
        "modal-album",
        "modal-track-num",
        "modal-year",
        "modal-bpm",
        "modal-genre",
    ].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.value = "";
        el.placeholder = id === "modal-subtitle"
            ? (typeof window.t === "function" ? window.t("Live, Instrumental,...") : "Live, Instrumental,...")
            : "";
        el.disabled = false;
        el.classList.remove(
            "ring-2",
            "ring-sky-500/60", "border-sky-400",
            "ring-violet-500/60", "border-violet-400",
            "ring-emerald-500/60", "border-emerald-400",
            "ring-amber-500/60", "border-amber-400"
        );
    });
    setButtonLoading("btn-compute-bpm", false);

    const fpEl = document.getElementById("modal-filepath");
    if (fpEl) {
        fpEl.textContent = "";
        fpEl.title = "";
    }
    const filterBadge = document.getElementById("modal-header-filter-badge");
    if (filterBadge) filterBadge.classList.add("hidden");
    const filterText = document.getElementById("modal-header-filter-text");
    if (filterText) filterText.textContent = "";

    const albCovBox = document.getElementById("album-covers-box");
    if (albCovBox) albCovBox.classList.add("hidden");
    const albCovList = document.getElementById("album-covers-list");
    if (albCovList) albCovList.innerHTML = "";

    stopModalAudio();
    stopDupAudio();
    stopYtdlpPreview();
    clearStagedAudio(discardStaged);
    resetModalLyricsState();
    resetAlbumTracklistState();
    if (typeof resetProviderResultsState === "function") {
        resetProviderResultsState();
    }
    setModalCoverEmptyState();
    closeTagAutocomplete();
    setDirectDownloadModalActionStates(false);
}

function closeTagModal(discardStaged = true) {
    TAG_MODAL_OPEN_SEQ++;
    resetTagModalFullState(discardStaged);
    document.getElementById("tag-modal").classList.add("hidden");
}

async function uploadCoverFileObj(file) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
        await showAlertModal({ title: "Format non pris en charge", message: "Veuillez sélectionner ou déposer un fichier image (JPG, PNG, WEBP).", variant: "warning" });
        return;
    }

    if (MODAL_MODE === "album") {
        ALBUM_UPLOADED_COVER_FILE = file;
        ALBUM_SELECTED_COVER_TRACK_ID = null;
        document.getElementById("modal-cover-url").value = "";
        document.getElementById("modal-remove-cover").value = "0";
        const objectUrl = URL.createObjectURL(file);
        const probe = new Image();
        probe.onload = () => {
            setModalCoverImageState({
                imgSrc: objectUrl,
                badgeText: `${probe.naturalWidth}×${probe.naturalHeight}`,
                badgeColor: "text-emerald-300",
                titleAttr: "Nouvelle pochette à appliquer à tout l'album",
            });
            renderAlbumCoverVariants();
        };
        probe.onerror = () => {
            setModalCoverImageState({
                imgSrc: objectUrl,
                titleAttr: "Nouvelle pochette à appliquer à tout l'album",
            });
            renderAlbumCoverVariants();
        };
        probe.src = objectUrl;
        return;
    }

    TRACK_PENDING_COVER_FILE = file;
    document.getElementById("modal-cover-url").value = "";
    document.getElementById("modal-inherit-cover-track-id").value = "";
    document.getElementById("modal-remove-cover").value = "0";
    const objectUrl = URL.createObjectURL(file);
    const probe = new Image();
    probe.onload = () => {
        setModalCoverImageState({
            imgSrc: objectUrl,
            badgeText: `${probe.naturalWidth}×${probe.naturalHeight}`,
            badgeColor: "text-emerald-300",
            titleAttr: "Nouvelle pochette en attente d'enregistrement",
        });
    };
    probe.onerror = () => {
        setModalCoverImageState({
            imgSrc: objectUrl,
            titleAttr: "Nouvelle pochette en attente d'enregistrement",
        });
    };
    probe.src = objectUrl;
}

async function uploadCoverFile() {
    const fileInput = document.getElementById("modal-cover-file");
    if (!fileInput.files.length) return;
    const file = fileInput.files[0];
    fileInput.value = "";
    await uploadCoverFileObj(file);
}

async function transformModalCover(mode) {
    const preview = document.getElementById("modal-cover-preview");
    const imgEl = preview?.querySelector("img");
    if (!imgEl || !imgEl.getAttribute("src")) return;

    const btnId = mode === "crop" ? "btn-crop-cover" : "btn-stretch-cover";
    setButtonLoading(btnId, true);

    try {
        const rawSrc = imgEl.getAttribute("src");
        const isRemoteHttp = /^https?:\/\//i.test(rawSrc) && !rawSrc.startsWith(window.location.origin);
        const loadSrc = isRemoteHttp
            ? `/api/tracks/proxy-image?url=${encodeURIComponent(rawSrc)}&token=${encodeURIComponent(TOKEN)}`
            : rawSrc;

        const img = await new Promise((resolve, reject) => {
            const probe = new Image();
            probe.crossOrigin = "anonymous";
            probe.onload = () => resolve(probe);
            probe.onerror = () => reject(new Error("Impossible de charger l'image source."));
            probe.src = loadSrc;
        });

        const w = img.naturalWidth || 0;
        const h = img.naturalHeight || 0;
        if (w <= 0 || h <= 0) {
            showErrorToast("Image invalide", "Dimensions introuvables.");
            return;
        }
        if (w === h) {
            showInfoToast("Pochette déjà carrée", `${w}×${h} px`);
            return;
        }

        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");

        if (mode === "crop") {
            const size = Math.min(w, h);
            const sx = Math.floor((w - size) / 2);
            const sy = Math.floor((h - size) / 2);
            canvas.width = size;
            canvas.height = size;
            ctx.drawImage(img, sx, sy, size, size, 0, 0, size, size);
        } else {
            const size = Math.max(w, h);
            canvas.width = size;
            canvas.height = size;
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(img, 0, 0, w, h, 0, 0, size, size);
        }

        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.94));
        if (!blob) {
            showErrorToast("Échec de conversion", "Impossible de générer la nouvelle image.");
            return;
        }

        const file = new File([blob], `cover_${mode}.jpg`, { type: "image/jpeg" });
        if (MODAL_MODE === "album") {
            await uploadCoverFileObj(file);
        } else {
            TRACK_PENDING_COVER_FILE = file;
            document.getElementById("modal-cover-url").value = "";
            document.getElementById("modal-inherit-cover-track-id").value = "";
            document.getElementById("modal-remove-cover").value = "0";
            const objectUrl = URL.createObjectURL(file);
            setModalCoverImageState({
                imgSrc: objectUrl,
                badgeText: `${canvas.width}×${canvas.height}`,
                badgeColor: "text-emerald-300",
                titleAttr: "Nouvelle pochette en attente d'enregistrement",
            });
        }
        showInfoToast(
            mode === "crop" ? "Pochette rognée (brouillon)" : "Pochette étirée (brouillon)",
            `${w}×${h} → ${canvas.width}×${canvas.height} px • Clique sur Enregistrer pour appliquer`
        );
    } catch (e) {
        showErrorToast("Transformation impossible", e?.message || "Erreur lors du traitement de l'image.");
    } finally {
        setButtonLoading(btnId, false);
    }
}

function toggleTracklistCandidatesList() {
    ALBUM_CANDIDATES_EXPANDED = !ALBUM_CANDIDATES_EXPANDED;
    renderAlbumTracklistCandidates();
}

async function searchAlbumTracklistProviders() {
    stopYtdlpPreview();

    const album = document.getElementById("modal-album").value.trim();
    const rawArtist = ALBUM_ARTIST_MULTI_ACTIVE ? "" : document.getElementById("modal-artist").value.trim();
    const rawAlbumArtist = ALBUM_ALBUM_ARTIST_MULTI_ACTIVE ? "" : document.getElementById("modal-album-artist").value.trim();
    const artist = rawAlbumArtist || rawArtist;

    const box = document.getElementById("album-tracklist-candidates-box");
    const list = document.getElementById("album-tracklist-candidates-list");
    const countEl = document.getElementById("album-tracklist-candidates-count");
    const selBanner = document.getElementById("album-tracklist-selected-banner");
    const toggleBtn = document.getElementById("btn-toggle-tracklist-candidates");
    if (!box || !list) return;

    const reqSeq = ++ALBUM_TRACKLIST_REQ_SEQ;
    ALBUM_TRACKLIST_CANDIDATES = [];
    ALBUM_SELECTED_TRACKLIST = null;
    ALBUM_CANDIDATES_EXPANDED = true;

    if (selBanner) {
        selBanner.classList.add("hidden");
        selBanner.innerHTML = "";
    }
    if (toggleBtn) toggleBtn.classList.add("hidden");

    box.classList.remove("hidden");
    if (countEl) countEl.textContent = "";
    list.classList.remove("hidden");
    list.innerHTML = `<div class="py-4 flex items-center gap-2 text-xs text-emerald-300">${SPINNER_SVG} <span>Recherche des tracklists sur iTunes, Deezer et MusicBrainz...</span></div>`;
    setButtonLoading("btn-search-album-tracklist", true, "Recherche...");

    try {
        const params = new URLSearchParams({ artist, album });
        const res = await apiFetch(`/api/providers/album-tracklist?${params.toString()}`);
        const data = res.ok ? await res.json() : [];
        if (reqSeq !== ALBUM_TRACKLIST_REQ_SEQ) return;

        ALBUM_TRACKLIST_CANDIDATES = data;
        renderAlbumTracklistCandidates();
        if (ALBUM_TRACKLIST_CANDIDATES.length > 0) {
            await selectAlbumTracklistCandidate(0, true);
        } else {
            await reconcileDraftTracksWithSelectedApi();
            renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
        }
    } finally {
        if (reqSeq === ALBUM_TRACKLIST_REQ_SEQ) {
            setButtonLoading("btn-search-album-tracklist", false);
        }
    }
}

function renderAlbumTracklistCandidates() {
    const list = document.getElementById("album-tracklist-candidates-list");
    const countEl = document.getElementById("album-tracklist-candidates-count");
    const toggleBtn = document.getElementById("btn-toggle-tracklist-candidates");
    const selBanner = document.getElementById("album-tracklist-selected-banner");
    if (!list) return;

    if (countEl) {
        countEl.textContent = `${ALBUM_TRACKLIST_CANDIDATES.length} ${ALBUM_TRACKLIST_CANDIDATES.length > 1 ? "albums" : "album"}`;
    }
    if (!ALBUM_TRACKLIST_CANDIDATES.length) {
        if (toggleBtn) toggleBtn.classList.add("hidden");
        if (selBanner) selBanner.classList.add("hidden");
        list.classList.remove("hidden");
        list.innerHTML = `<p class="text-xs text-slate-400">Aucune tracklist trouvée pour cet album.</p>`;
        return;
    }

    const selectedId = ALBUM_SELECTED_TRACKLIST?.id || "";
    if (toggleBtn) {
        toggleBtn.classList.remove("hidden");
        toggleBtn.textContent = ALBUM_CANDIDATES_EXPANDED ? "Masquer la liste" : "Changer d'album";
    }

    if (selBanner && ALBUM_SELECTED_TRACKLIST) {
        selBanner.classList.remove("hidden");
        selBanner.innerHTML = `
        <div class="card-sub rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs border-emerald-500/35 bg-emerald-950/15">
            <div class="min-w-0 flex-1 truncate">
                <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/20 text-emerald-300 mr-1.5">${escapeHtml(ALBUM_SELECTED_TRACKLIST.provider)}</span>
                <span class="font-semibold text-white">${escapeHtml(ALBUM_SELECTED_TRACKLIST.album)}</span>
                <span class="text-slate-400"> — ${escapeHtml(ALBUM_SELECTED_TRACKLIST.artist)}${ALBUM_SELECTED_TRACKLIST.year ? ` (${escapeHtml(ALBUM_SELECTED_TRACKLIST.year)})` : ""} • ${ALBUM_SELECTED_TRACKLIST.track_count} ${ALBUM_SELECTED_TRACKLIST.track_count > 1 ? "pistes" : "piste"}</span>
            </div>
        </div>`;
    }

    list.classList.toggle("hidden", !ALBUM_CANDIDATES_EXPANDED);
    if (!ALBUM_CANDIDATES_EXPANDED) return;

    list.innerHTML = ALBUM_TRACKLIST_CANDIDATES.map((cand, idx) => {
        const isSel = cand.id === selectedId;
        return `
        <div onclick="selectAlbumTracklistCandidate(${idx}, true)"
            class="card-sub rounded-xl p-3 cursor-pointer transition space-y-1.5 ${isSel ? 'border-emerald-500 ring-1 ring-emerald-500/40 bg-emerald-950/15' : 'hover:border-slate-600'}">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2 min-w-0">
                    <span class="px-2 py-0.5 rounded text-[10px] font-bold ${cand.score >= 80 ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'}">${cand.score}%</span>
                    <span class="text-[10px] font-semibold text-cyan-300">${escapeHtml(cand.provider)}</span>
                    ${cand.year ? `<span class="text-[11px] font-mono text-slate-300">(${escapeHtml(cand.year)})</span>` : ""}
                    <span class="text-[11px] text-slate-400 font-mono">${cand.track_count} ${cand.track_count > 1 ? "pistes" : "piste"}</span>
                </div>
                ${isSel ? `<span class="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-semibold">Sélectionné</span>` : ""}
            </div>
            <div class="text-xs font-semibold text-white truncate">${escapeHtml(cand.album)} — <span class="text-slate-300 font-normal">${escapeHtml(cand.artist)}</span></div>
            ${cand.preview ? `<div class="text-[11px] text-slate-400 truncate">${escapeHtml(cand.preview)}</div>` : ""}
        </div>`;
    }).join("");
}

async function reconcileDraftTracksWithSelectedApi() {
    const seq = ++ALBUM_RECONCILE_SEQ;
    if (!ALBUM_SELECTED_TRACKLIST) {
        ALBUM_DRAFT_TRACKS.forEach(dt => {
            dt.api_track_number = "";
            dt.api_title = "";
            dt.api_info_line = "";
            dt.resolvable_api_number = "";
            dt.api_matched_idx = -1;
            dt.match_status = "none";
        });
        rebuildUnifiedAlbumRows([], new Set());
        return;
    }

    const apiTracks = Array.isArray(ALBUM_SELECTED_TRACKLIST.tracks) ? ALBUM_SELECTED_TRACKLIST.tracks : [];
    const curAlbumName = document.getElementById("modal-album")?.value.trim() || ALBUM_SELECTED_TRACKLIST?.album || "";
    const curArtistName = document.getElementById("modal-album-artist")?.value.trim() || document.getElementById("modal-artist")?.value.trim() || ALBUM_SELECTED_TRACKLIST?.artist || "";

    const inFlightApiIndices = [];
    apiTracks.forEach((at, aIdx) => {
        const aKey = buildAlbumMissingKey(at, aIdx);
        if (ALBUM_INFLIGHT_MISSING_KEYS.has(aKey) || findMatchingServerAlbumJob(at, curAlbumName, curArtistName, aKey)) {
            inFlightApiIndices.push(aIdx);
        }
    });

    try {
        const res = await apiFetch("/api/albums/reconcile-tracklist", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                draft_tracks: ALBUM_DRAFT_TRACKS,
                api_tracks: apiTracks,
                in_flight_api_indices: inFlightApiIndices,
            }),
        });
        if (!res.ok || seq !== ALBUM_RECONCILE_SEQ) return;
        const data = await res.json();
        if (seq !== ALBUM_RECONCILE_SEQ) return;
        if (Array.isArray(data.draft_tracks)) {
            ALBUM_DRAFT_TRACKS = data.draft_tracks;
        }
        if (Array.isArray(data.unified_rows)) {
            ALBUM_UNIFIED_ROWS = data.unified_rows;
        }
    } catch (_) {}
}

async function resolveAlbumTrackConflicts() {
    if (isModalRoActive()) return;

    if (!ALBUM_SELECTED_TRACKLIST) return;
    let resolved = 0;
    for (const dt of ALBUM_DRAFT_TRACKS) {
        if (dt.match_status === "conflict" && dt.resolvable_api_number) {
            dt.track_number = String(dt.resolvable_api_number);
            resolved++;
        }
    }
    if (resolved === 0) return;
    await reconcileDraftTracksWithSelectedApi();
    renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
    showInfoToast("Conflits résolus", `${resolved} ${resolved > 1 ? "pistes renumérotées" : "piste renumérotée"} en brouillon.`);
}

async function selectAlbumTracklistCandidate(idx, collapseAfterSelect = false) {
    const cand = ALBUM_TRACKLIST_CANDIDATES[idx];
    if (!cand) return;
    ALBUM_SELECTED_TRACKLIST = cand;
    if (cand.mb_album_id) document.getElementById("modal-mb-album-id").value = cand.mb_album_id;
    if (cand.mb_release_group_id) document.getElementById("modal-mb-release-group-id").value = cand.mb_release_group_id;
    if (cand.mb_album_artist_id) document.getElementById("modal-mb-album-artist-id").value = cand.mb_album_artist_id;
    updateModalMbBadge();
    if (collapseAfterSelect) {
        ALBUM_CANDIDATES_EXPANDED = false;
    }
    renderAlbumTracklistCandidates();
    await reconcileDraftTracksWithSelectedApi();
    renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
}

const MISSING_TRACK_MIN_SCORE = 75;
const MISSING_TRACK_MAX_DURATION_DIFF = 15;

async function flushDraftDeletedTracks() {
    if (ALBUM_DELETED_DRAFT_IDS.size === 0) return;
    const idsToDelete = [...ALBUM_DELETED_DRAFT_IDS];
    for (const delId of idsToDelete) {
        try {
            const res = await apiFetch(`/api/tracks/${delId}`, { method: "DELETE" });
            if (res.ok || res.status === 404) {
                ALBUM_DELETED_DRAFT_IDS.delete(delId);
                ALL_TRACKS = ALL_TRACKS.filter(t => t.id !== delId);
            }
        } catch (_) {}
    }
}

function buildAlbumUpgradePayloadItem(dt) {
    const albumVal = document.getElementById("modal-album")?.value.trim()
        || ALBUM_MODAL_INITIAL_ALBUM
        || ALBUM_SELECTED_TRACKLIST?.album
        || "";
    const albumArtistVal = document.getElementById("modal-album-artist")?.value.trim()
        || (ALBUM_ALBUM_ARTIST_MULTI_ACTIVE ? "" : ALBUM_MODAL_INITIAL_ALBUM_ARTIST)
        || "";
    const artistVal = (dt.artist || "").trim()
        || (!ALBUM_ARTIST_MULTI_ACTIVE ? document.getElementById("modal-artist")?.value.trim() : "")
        || albumArtistVal
        || ALBUM_MODAL_INITIAL_ARTIST
        || "";
    const yearVal = document.getElementById("modal-year")?.value.trim() || "";
    const genreVal = document.getElementById("modal-genre")?.value.trim() || "";

    return {
        track_id: Number(dt.id),
        filepath: dt.filepath || null,
        title: (dt.title || "").trim(),
        artist: artistVal,
        album_artist: albumArtistVal,
        album: albumVal,
        track_number: (dt.track_number || "").trim(),
        duration: Number(dt.duration) || 0,
        bitrate: Number(dt.bitrate) || 0,
        codec: dt.codec || extractAudioFormat(dt) || "",
        year: yearVal,
        genre: genreVal,
    };
}

async function persistAlbumDraftBeforeUpgrade(targetDraftItems) {
    if (MODAL_MODE !== "album") return;
    const artistVal = document.getElementById("modal-artist")?.value.trim() || "";
    const albumArtistVal = document.getElementById("modal-album-artist")?.value.trim() || "";
    const albumVal = document.getElementById("modal-album")?.value.trim() || "";
    const yearVal = document.getElementById("modal-year")?.value.trim() || "";
    const genreVal = document.getElementById("modal-genre")?.value.trim() || "";
    const coverUrlVal = document.getElementById("modal-cover-url")?.value.trim() || "";
    const removeCover = document.getElementById("modal-remove-cover")?.value === "1";

    const albumHeaderDirty =
        (!ALBUM_ARTIST_MULTI_ACTIVE && artistVal !== ALBUM_MODAL_INITIAL_ARTIST) ||
        (!ALBUM_ALBUM_ARTIST_MULTI_ACTIVE && albumArtistVal !== ALBUM_MODAL_INITIAL_ALBUM_ARTIST) ||
        (albumVal !== ALBUM_MODAL_INITIAL_ALBUM) ||
        (yearVal !== ALBUM_MODAL_INITIAL_YEAR) ||
        (genreVal !== ALBUM_MODAL_INITIAL_GENRE) ||
        Boolean(ALBUM_UPLOADED_COVER_FILE) ||
        Boolean(coverUrlVal) ||
        Boolean(ALBUM_SELECTED_COVER_TRACK_ID) ||
        removeCover;

    const dirtyTargetIds = [];
    for (const dt of (targetDraftItems || [])) {
        const orig = ALL_TRACKS.find(t => Number(t.id) === Number(dt.id));
        if (!orig) continue;
        const origNum = orig.track_number && orig.track_number !== "0" ? String(orig.track_number) : "";
        if (
            (dt.title || "") !== (orig.title || "") ||
            (dt.artist || "") !== (orig.artist || "") ||
            (dt.track_number || "") !== origNum
        ) {
            dirtyTargetIds.push(Number(dt.id));
        }
    }

    if (!albumHeaderDirty && dirtyTargetIds.length === 0) return;

    const idsToSave = albumHeaderDirty
        ? ALBUM_MODAL_TRACK_IDS.map(Number).filter(id => Number.isFinite(id) && id > 0 && !ALBUM_DELETED_DRAFT_IDS.has(id))
        : dirtyTargetIds;
    if (!idsToSave.length) return;

    const overridesPayload = {};
    for (const dt of ALBUM_DRAFT_TRACKS) {
        if (idsToSave.includes(Number(dt.id))) {
            overridesPayload[dt.id] = {
                title: dt.title,
                artist: dt.artist,
                track_number: dt.track_number,
            };
        }
    }

    const fd = new FormData();
    fd.append("track_ids", JSON.stringify(idsToSave));
    fd.append("track_overrides", JSON.stringify(overridesPayload));
    if (CURRENT_ALBUM_GROUP_ID) fd.append("album_group_id", CURRENT_ALBUM_GROUP_ID);
    fd.append("track_filepaths", JSON.stringify(idsToSave.map(id => ALL_TRACKS.find(x => x.id === id)?.filepath || "")));

    if (albumHeaderDirty) {
        if (!ALBUM_ARTIST_MULTI_ACTIVE && (artistVal || ALBUM_MODAL_INITIAL_ARTIST !== "")) fd.append("artist", artistVal);
        if (!ALBUM_ALBUM_ARTIST_MULTI_ACTIVE && (albumArtistVal || ALBUM_MODAL_INITIAL_ALBUM_ARTIST !== "")) fd.append("album_artist", albumArtistVal);
        if (albumVal !== ALBUM_MODAL_INITIAL_ALBUM) fd.append("album", albumVal);
        if (yearVal || ALBUM_MODAL_INITIAL_YEAR !== "") fd.append("year", yearVal);
        if (genreVal || ALBUM_MODAL_INITIAL_GENRE !== "") fd.append("genre", genreVal);
        if (removeCover) fd.append("remove_cover", "true");
        else if (ALBUM_UPLOADED_COVER_FILE) fd.append("cover_file", ALBUM_UPLOADED_COVER_FILE);
        else if (coverUrlVal) fd.append("cover_url", coverUrlVal);
        else if (ALBUM_SELECTED_COVER_TRACK_ID) fd.append("selected_cover_track_id", String(ALBUM_SELECTED_COVER_TRACK_ID));
    }

    try {
        const uRes = await apiFetch("/api/albums/update", { method: "POST", body: fd });
        if (uRes.ok) {
            const uData = await uRes.json();
            applyTrackUpdatesFromApi(uData);
            for (const ut of (uData.updated_tracks || [])) {
                const row = ALBUM_DRAFT_TRACKS.find(d => Number(d.id) === Number(ut.id) || (d.filepath && d.filepath === ut.filepath));
                if (row) {
                    const prevId = row.id;
                    row.id = ut.id;
                    row.filepath = ut.filepath || row.filepath;
                    row.filename = ut.filename || row.filename;
                    row.title = ut.title || row.title;
                    row.artist = ut.artist || row.artist;
                    row.track_number = ut.track_number && ut.track_number !== "0" ? String(ut.track_number) : "";
                    const mIdx = ALBUM_MODAL_TRACK_IDS.indexOf(prevId);
                    if (mIdx !== -1) ALBUM_MODAL_TRACK_IDS[mIdx] = ut.id;
                }
            }
            if (albumHeaderDirty) {
                if (!ALBUM_ARTIST_MULTI_ACTIVE) ALBUM_MODAL_INITIAL_ARTIST = artistVal;
                if (!ALBUM_ALBUM_ARTIST_MULTI_ACTIVE) ALBUM_MODAL_INITIAL_ALBUM_ARTIST = albumArtistVal;
                ALBUM_MODAL_INITIAL_ALBUM = albumVal;
                ALBUM_MODAL_INITIAL_YEAR = yearVal;
                ALBUM_MODAL_INITIAL_GENRE = genreVal;
                ALBUM_UPLOADED_COVER_FILE = null;
                document.getElementById("modal-cover-url").value = "";
            }
            COVER_CACHE_TS = Date.now();
            loadAtlasManifest().then(() => {
                updateMissingCounters();
                if (EDITING_TRACK_ID === null) renderLibrary();
            });
        }
    } catch (_) {}
}

async function enqueueAlbumUpgradeItems(draftItems) {
    const valid = (draftItems || []).filter(
        dt => dt && dt.id && !ALBUM_INFLIGHT_UPGRADE_IDS.has(Number(dt.id)) && !findMatchingServerUpgradeJob(dt.id)
    );
    if (!valid.length) return;

    if (!CURRENT_ALBUM_GROUP_ID) {
        CURRENT_ALBUM_GROUP_ID = `alb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    }
    for (const dt of valid) {
        if (DUP_PLAYING_ID === dt.id) stopDupAudio();
        ALBUM_INFLIGHT_UPGRADE_IDS.add(Number(dt.id));
    }
    renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);

    try {
        await flushDraftDeletedTracks();
        await persistAlbumDraftBeforeUpgrade(valid);

        const res = await apiFetch("/api/ytdlp/queue/album-upgrade", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                album_group_id: CURRENT_ALBUM_GROUP_ID,
                items: valid.map(buildAlbumUpgradePayloadItem),
            }),
        });
        if (!res.ok) {
            for (const dt of valid) ALBUM_INFLIGHT_UPGRADE_IDS.delete(Number(dt.id));
            renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
            const err = await res.json().catch(() => ({}));
            showErrorToast("Impossible de lancer l'upgrade", err.detail || res.statusText);
            return;
        }
        const qData = await res.json().catch(() => ({}));
        for (const qItem of (qData.queued || [])) {
            ACTIVE_SERVER_DOWNLOAD_JOBS.push({
                id: qItem.job_id,
                kind: "album_upgrade",
                status: "queued",
                step: "En attente d'upgrade dans la file serveur...",
                label: qItem.label || "",
                album_group_id: CURRENT_ALBUM_GROUP_ID,
                track_id: qItem.track_id,
            });
        }
        renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
        pollStatusOnce();
    } catch (e) {
        for (const dt of valid) ALBUM_INFLIGHT_UPGRADE_IDS.delete(Number(dt.id));
        renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
        showErrorToast("Erreur réseau", e?.message || "Impossible de joindre le serveur.");
    }
}

function upgradeAlbumDraftTrack(trackId) {
    if (isModalRoActive()) return;

    const dt = ALBUM_DRAFT_TRACKS.find(t => Number(t.id) === Number(trackId));
    if (!dt) return;
    enqueueAlbumUpgradeItems([dt]);
}

function upgradeAllLowBitrateAlbumTracks() {
    if (isModalRoActive()) return;

    const targets = ALBUM_DRAFT_TRACKS.filter(t => isLowQualityBitrate(t.bitrate, t));
    enqueueAlbumUpgradeItems(targets);
}

function refreshCurrentMissingPayloadsFromForm() {
    const albumName = document.getElementById("modal-album")?.value.trim() || ALBUM_SELECTED_TRACKLIST?.album || "";
    const artistName = document.getElementById("modal-album-artist")?.value.trim()
        || document.getElementById("modal-artist")?.value.trim()
        || ALBUM_SELECTED_TRACKLIST?.artist
        || "";
    const albumArtistVal = document.getElementById("modal-album-artist")?.value.trim()
        || (ALBUM_ALBUM_ARTIST_MULTI_ACTIVE ? "" : artistName)
        || ALBUM_SELECTED_TRACKLIST?.album_artist
        || "";
    const yearVal = document.getElementById("modal-year")?.value.trim() || ALBUM_SELECTED_TRACKLIST?.year || "";
    const genreVal = document.getElementById("modal-genre")?.value.trim() || ALBUM_SELECTED_TRACKLIST?.genre || "";
    const explicitModalCoverUrl = (document.getElementById("modal-cover-url")?.value || "").trim();
    const isCoverRemoved = document.getElementById("modal-remove-cover")?.value === "1";
    const existingCoverTrackId = isCoverRemoved
        ? null
        : (ALBUM_SELECTED_COVER_TRACK_ID || (ALBUM_COVER_VARIANTS.length > 0 ? ALBUM_COVER_VARIANTS[0].sampleTrackId : null));
    const fallbackApiCoverUrl = isCoverRemoved
        ? ""
        : ((!existingCoverTrackId && !explicitModalCoverUrl)
            ? (ALBUM_SELECTED_TRACKLIST?.cover_url || "").trim()
            : explicitModalCoverUrl);

    return {
        albumName,
        artistName,
        albumArtistVal,
        yearVal,
        genreVal,
        existingCoverTrackId,
        fallbackApiCoverUrl,
    };
}

async function enqueueMissingAlbumPayloads(rawPayloads) {
    const formCtx = refreshCurrentMissingPayloadsFromForm();
    const valid = [];
    for (const rawMeta of (rawPayloads || [])) {
        if (!rawMeta || !rawMeta.title) continue;
        const trackKey = rawMeta.key || buildAlbumMissingKey(rawMeta);
        if (ALBUM_INFLIGHT_MISSING_KEYS.has(trackKey)) continue;
        valid.push({ ...rawMeta, key: trackKey });
    }
    if (!valid.length) return;

    if (!CURRENT_ALBUM_GROUP_ID) {
        CURRENT_ALBUM_GROUP_ID = `alb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    }
    for (const item of valid) {
        ALBUM_INFLIGHT_MISSING_KEYS.add(item.key);
    }
    renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);

    try {
        await flushDraftDeletedTracks();

        const res = await apiFetch("/api/ytdlp/queue/album-missing", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                album_group_id: CURRENT_ALBUM_GROUP_ID,
                items: valid.map(rawMeta => ({
                    item_key: rawMeta.key,
                    video_id: rawMeta.video_id || null,
                    title: rawMeta.title,
                    artist: rawMeta.artist || formCtx.artistName || "",
                    album_artist: formCtx.albumArtistVal || rawMeta.album_artist || "",
                    album: formCtx.albumName || rawMeta.album || "",
                    track_number: rawMeta.track_number || "",
                    duration: Number(rawMeta.duration) || 0,
                    year: formCtx.yearVal || rawMeta.year || "",
                    genre: formCtx.genreVal || rawMeta.genre || "",
                    inherit_cover_track_id: formCtx.existingCoverTrackId || rawMeta.inherit_cover_track_id || null,
                    cover_url: formCtx.fallbackApiCoverUrl || rawMeta.cover_url || null,
                })),
            }),
        });
        if (!res.ok) {
            for (const item of valid) ALBUM_INFLIGHT_MISSING_KEYS.delete(item.key);
            renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
            const err = await res.json().catch(() => ({}));
            showErrorToast("Impossible d'ajouter à la file", err.detail || res.statusText);
            return;
        }
        const qData = await res.json().catch(() => ({}));
        for (const qItem of (qData.queued || [])) {
            const matchedSrc = valid.find(v => v.key === qItem.item_key) || valid[0];
            ACTIVE_SERVER_DOWNLOAD_JOBS.push({
                id: qItem.job_id,
                kind: "album_missing",
                status: "queued",
                step: "En attente dans la file serveur...",
                label: qItem.label || matchedSrc.title,
                album_group_id: CURRENT_ALBUM_GROUP_ID,
                item_key: qItem.item_key || matchedSrc.key,
                title: matchedSrc.title,
                artist: matchedSrc.artist || formCtx.artistName || "",
                album: formCtx.albumName || matchedSrc.album || "",
                track_number: matchedSrc.track_number || "",
            });
        }
        renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
        pollStatusOnce();
    } catch (e) {
        for (const item of valid) ALBUM_INFLIGHT_MISSING_KEYS.delete(item.key);
        renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
        showErrorToast("Erreur réseau", e?.message || "Impossible de joindre le serveur.");
    }
}

async function downloadMissingAlbumTrack(mIdx, btnEl) {
    if (isModalRoActive()) return;

    const rawMeta = ALBUM_MISSING_TRACK_PAYLOADS[mIdx];
    if (!rawMeta) return;
    await enqueueMissingAlbumPayloads([rawMeta]);
}

async function downloadAllMissingAlbumTracks() {
    if (isModalRoActive()) return;

    const targets = ALBUM_MISSING_TRACK_PAYLOADS.filter(p =>
        p &&
        !ALBUM_DOWNLOADED_MISSING_KEYS.has(p.key) &&
        !ALBUM_INFLIGHT_MISSING_KEYS.has(p.key) &&
        !findMatchingServerAlbumJob({ title: p.title, track_number: p.track_number }, p.album, p.artist, p.key)
    );
    await enqueueMissingAlbumPayloads(targets);
}

async function saveAlbumModal() {
    const artistVal = document.getElementById("modal-artist").value.trim();
    const albumArtistVal = document.getElementById("modal-album-artist").value.trim();
    const albumVal = document.getElementById("modal-album").value.trim();
    const yearVal = document.getElementById("modal-year").value.trim();
    const genreVal = document.getElementById("modal-genre").value.trim();
    const coverUrlVal = document.getElementById("modal-cover-url").value.trim();
    const removeCover = document.getElementById("modal-remove-cover").value === "1";

    const overridesPayload = {};
    for (const dt of ALBUM_DRAFT_TRACKS) {
        overridesPayload[dt.id] = {
            title: dt.title,
            artist: dt.artist,
            track_number: dt.track_number,
        };
    }

    const validTrackIds = ALBUM_MODAL_TRACK_IDS
        .map(id => Number(id))
        .filter(id => Number.isFinite(id) && id > 0 && !ALBUM_DELETED_DRAFT_IDS.has(id));

    const formData = new FormData();
    formData.append("track_ids", JSON.stringify(validTrackIds));
    formData.append("track_overrides", JSON.stringify(overridesPayload));
    if (CURRENT_ALBUM_GROUP_ID) {
        formData.append("album_group_id", CURRENT_ALBUM_GROUP_ID);
    }
    formData.append(
        "track_filepaths",
        JSON.stringify(validTrackIds.map(id =>
            ALBUM_DRAFT_TRACKS.find(x => Number(x.id) === id)?.filepath ||
            ALL_TRACKS.find(x => x.id === id)?.filepath ||
            ""
        ))
    );
    if (!ALBUM_ARTIST_MULTI_ACTIVE && (artistVal || ALBUM_MODAL_INITIAL_ARTIST !== "")) {
        formData.append("artist", artistVal);
    }
    if (!ALBUM_ALBUM_ARTIST_MULTI_ACTIVE && (albumArtistVal || ALBUM_MODAL_INITIAL_ALBUM_ARTIST !== "")) {
        formData.append("album_artist", albumArtistVal);
    }
    if (albumVal !== ALBUM_MODAL_INITIAL_ALBUM) {
        formData.append("album", albumVal);
    }
    if (yearVal || ALBUM_MODAL_INITIAL_YEAR !== "") {
        formData.append("year", yearVal);
    }
    if (genreVal || ALBUM_MODAL_INITIAL_GENRE !== "") {
        formData.append("genre", genreVal);
    }
    const tLibA = (document.getElementById("modal-target-library")?.value || "").trim();
    if (tLibA) formData.append("target_library_id", tLibA);
    const ratingVal = (document.getElementById("modal-album-rating")?.value || "").trim();
    const reviewVal = (document.getElementById("modal-album-review")?.value || "").trim();
    if (ratingVal !== ALBUM_MODAL_INITIAL_RATING) {
        formData.append("rating", ratingVal);
    }
    if (reviewVal !== ALBUM_MODAL_INITIAL_REVIEW) {
        formData.append("review", reviewVal);
    }
    const mbAlbVal = (document.getElementById("modal-mb-album-id")?.value || "").trim();
    const mbRgVal = (document.getElementById("modal-mb-release-group-id")?.value || "").trim();
    const mbAaVal = (document.getElementById("modal-mb-album-artist-id")?.value || "").trim();
    if (mbAlbVal) formData.append("mb_album_id", mbAlbVal);
    if (mbRgVal) formData.append("mb_release_group_id", mbRgVal);
    if (mbAaVal) formData.append("mb_album_artist_id", mbAaVal);
    if (removeCover) {
        formData.append("remove_cover", "true");
    } else if (ALBUM_UPLOADED_COVER_FILE) {
        formData.append("cover_file", ALBUM_UPLOADED_COVER_FILE);
    } else if (coverUrlVal) {
        formData.append("cover_url", coverUrlVal);
    } else if (ALBUM_SELECTED_COVER_TRACK_ID) {
        formData.append("selected_cover_track_id", String(ALBUM_SELECTED_COVER_TRACK_ID));
    }

    setButtonLoading("btn-modal-save", true, "Enregistrement...");
    let res;
    try {
        if (ALBUM_DELETED_DRAFT_IDS.size > 0) {
            for (const delId of ALBUM_DELETED_DRAFT_IDS) {
                await apiFetch(`/api/tracks/${delId}`, { method: "DELETE" });
            }
        }
        if (validTrackIds.length > 0 || (CURRENT_ALBUM_GROUP_ID && ALBUM_INFLIGHT_MISSING_KEYS.size > 0)) {
            if (CURRENT_ALBUM_GROUP_ID && validTrackIds.length === 0) {
                if (!formData.has("album") && albumVal) formData.append("album", albumVal);
                if (!formData.has("artist") && !ALBUM_ARTIST_MULTI_ACTIVE && artistVal) formData.append("artist", artistVal);
                if (!formData.has("album_artist") && !ALBUM_ALBUM_ARTIST_MULTI_ACTIVE && albumArtistVal) formData.append("album_artist", albumArtistVal);
            }
            res = await apiFetch("/api/albums/update", {
                method: "POST",
                body: formData,
            });
        } else {
            res = {
                ok: true,
                json: async () => ({
                    updated_tracks: [],
                    deleted_track_ids: [...ALBUM_DELETED_DRAFT_IDS],
                    library_version: CLIENT_LIBRARY_VERSION,
                }),
            };
        }
    } finally {
        setButtonLoading("btn-modal-save", false);
    }

    if (res.ok) {
        const data = await res.json();
        if (data.library_version) {
            CLIENT_LIBRARY_VERSION = Number(data.library_version) || CLIENT_LIBRARY_VERSION;
        }
        COVER_CACHE_TS = Date.now();
        const updatedList = data.updated_tracks || [];
        const deletedIds = new Set([...(data.deleted_track_ids || []), ...ALBUM_DELETED_DRAFT_IDS]);
        ALBUM_DELETED_DRAFT_IDS = new Set();
        const updatedIds = new Set(updatedList.map(ut => ut.id));
        const updatedPaths = new Set(updatedList.map(ut => ut.filepath).filter(Boolean));
        ALL_TRACKS = ALL_TRACKS.filter(t => !deletedIds.has(t.id) && (updatedIds.has(t.id) || !updatedPaths.has(t.filepath)));
        updatedList.forEach(ut => {
            const idx = ALL_TRACKS.findIndex(x => x.id === ut.id);
            if (idx !== -1) ALL_TRACKS[idx] = ut;
            else ALL_TRACKS.push(ut);
        });

        const pendingBgTracksCount = ALBUM_INFLIGHT_MISSING_KEYS.size + ALBUM_INFLIGHT_UPGRADE_IDS.size;
        closeTagModal();
        loadAtlasManifest().then(() => {
            updateMissingCounters();
            renderLibrary();
        });
        if (pendingBgTracksCount > 0) {
            showInfoToast(
                "Album enregistré — file serveur active",
                `${updatedList.length} ${updatedList.length > 1 ? "pistes enregistrées" : "piste enregistrée"} • ${pendingBgTracksCount} ${pendingBgTracksCount > 1 ? "pistes" : "piste"} en file sur le serveur.`
            );
        } else {
            showInfoToast("Album mis à jour", `${updatedList.length} ${updatedList.length > 1 ? "pistes synchronisées" : "piste synchronisée"}.`);
        }
    } else {
        const err = await res.json().catch(() => ({}));
        await showAlertModal({ title: "Erreur d'enregistrement", message: `Erreur lors de l'enregistrement de l'album : ${err.detail || res.statusText}`, rawMessage: true, variant: "danger" });
    }
}

async function computeModalTrackBpm() {
    if (MODAL_MODE === "album") return;
    const trackId = Number(document.getElementById("modal-track-id")?.value || 0);
    const stagedId = STAGED_YTDLP_AUDIO?.staged_id || null;
    if (!trackId && !stagedId) {
        showErrorToast("Audio indisponible", "Attends la fin du téléchargement pour analyser le BPM.");
        return;
    }
    const localTrack = typeof findLocalTrackById === "function"
        ? findLocalTrackById(trackId)
        : ALL_TRACKS.find(x => x.id === trackId);

    setButtonLoading("btn-compute-bpm", true);
    try {
        const res = await apiFetch(`/api/tracks/${trackId || 0}/compute-bpm`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                staged_audio_id: stagedId,
                filepath: localTrack?.filepath || null,
            }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast("Calcul BPM impossible", data.detail || res.statusText);
            return;
        }
        const bpmInput = document.getElementById("modal-bpm");
        if (bpmInput && data.bpm) {
            const prevVal = bpmInput.value.trim();
            bpmInput.value = String(data.bpm);
            bpmInput.classList.add("ring-2", "ring-amber-500/60", "border-amber-400");
            setTimeout(() => {
                bpmInput.classList.remove("ring-2", "ring-amber-500/60", "border-amber-400");
            }, 900);
            showInfoToast(
                "BPM calculé (brouillon)",
                prevVal && prevVal !== String(data.bpm)
                    ? `${prevVal} → ${data.bpm} BPM • Clique sur Enregistrer pour l'écrire`
                    : `${data.bpm} BPM • Clique sur Enregistrer pour l'écrire`
            );
        }
    } catch (e) {
        showErrorToast("Erreur réseau", e?.message || "Impossible de calculer le BPM.");
    } finally {
        setButtonLoading("btn-compute-bpm", false);
    }
}

async function saveModalTags() {
    const curTrack = (typeof CURRENT_MODAL_TRACK !== "undefined") ? CURRENT_MODAL_TRACK : null;
    if (isTrackReadonly(curTrack)) {
        syncModalReadonlySaveButton(true);
        return;
    }
    if (MODAL_MODE === "album") {
        await saveAlbumModal();
        return;
    }
    const trackId = document.getElementById("modal-track-id").value;
    const isDirectInProgress = Boolean(
        MODAL_IS_DIRECT_DOWNLOAD && (
            (PENDING_DIRECT_DOWNLOAD && !PENDING_DIRECT_DOWNLOAD.completed) ||
            (DIRECT_ACTIVE_JOB && DIRECT_ACTIVE_JOB.status === "running")
        )
    );
    if (!trackId && isDirectInProgress) {
        const directJobId = PENDING_DIRECT_DOWNLOAD?.jobId || DIRECT_ACTIVE_JOB?.id;
        const overrides = {
            title: document.getElementById("modal-title").value,
            subtitle: document.getElementById("modal-subtitle")?.value || "",
            artist: document.getElementById("modal-artist").value,
            album_artist: document.getElementById("modal-album-artist").value,
            album: document.getElementById("modal-album").value,
            track_number: document.getElementById("modal-track-num").value,
            year: document.getElementById("modal-year").value,
            genre: document.getElementById("modal-genre").value,
            cover_url: document.getElementById("modal-cover-url").value || null,
            remove_cover: document.getElementById("modal-remove-cover").value === "1",
            ...(TRACK_LYRICS_DIRTY ? { lyrics: document.getElementById("modal-lyrics-textarea")?.value || "" } : {}),
        };
        if (PENDING_DIRECT_DOWNLOAD) {
            PENDING_DIRECT_DOWNLOAD.savedEarly = true;
            PENDING_DIRECT_DOWNLOAD.overrides = overrides;
        }
        closeTagModal(false);
        if (directJobId) {
            apiFetch("/api/ytdlp/queue/direct/overrides", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ job_id: String(directJobId), saved_early: true, overrides }),
            }).then(async (r) => {
                if (r.ok) {
                    const d = await r.json().catch(() => ({}));
                    if (d.status === "applied_now") {
                        applyTrackUpdatesFromApi(d);
                        updateMissingCounters();
                        renderLibrary();
                    }
                }
            }).catch(() => {});
        }
        showInfoToast(
            "Tags programmés sur le serveur",
            "Ils seront appliqués automatiquement dès la fin du téléchargement."
        );
        return;
    }
    if (!trackId) {
        await showAlertModal({ title: "Aucune piste sélectionnée", message: "Erreur : aucune piste sélectionnée.", variant: "warning" });
        return;
    }
    const numTrackId = Number(trackId);
    const prevTrack = ALL_TRACKS.find(x => x.id === numTrackId);
    const inheritIdRaw = document.getElementById("modal-inherit-cover-track-id").value;
    const hadStagedAudio = Boolean(STAGED_YTDLP_AUDIO?.staged_id);
    const rawBpm = (document.getElementById("modal-bpm")?.value || "").trim();
    const mbTrk = (document.getElementById("modal-mb-track-id")?.value || "").trim();
    const mbAlb = (document.getElementById("modal-mb-album-id")?.value || "").trim();
    const mbRg = (document.getElementById("modal-mb-release-group-id")?.value || "").trim();
    const mbArt = (document.getElementById("modal-mb-artist-id")?.value || "").trim();
    const mbAa = (document.getElementById("modal-mb-album-artist-id")?.value || "").trim();
    const payload = {
        title: document.getElementById("modal-title").value,
        subtitle: document.getElementById("modal-subtitle")?.value || "",
        artist: document.getElementById("modal-artist").value,
        album_artist: document.getElementById("modal-album-artist").value,
        album: document.getElementById("modal-album").value,
        track_number: document.getElementById("modal-track-num").value,
        year: document.getElementById("modal-year").value,
        genre: document.getElementById("modal-genre").value,
        ...(rawBpm !== "" ? { bpm: Number(rawBpm) || 0 } : {}),
        ...(document.getElementById("modal-target-library")?.value ? { target_library_id: Number(document.getElementById("modal-target-library").value) } : {}),
        ...(mbTrk ? { mb_track_id: mbTrk } : {}),
        ...(mbAlb ? { mb_album_id: mbAlb } : {}),
        ...(mbRg ? { mb_release_group_id: mbRg } : {}),
        ...(mbArt ? { mb_artist_id: mbArt } : {}),
        ...(mbAa ? { mb_album_artist_id: mbAa } : {}),
        cover_url: document.getElementById("modal-cover-url").value || null,
        inherit_cover_track_id: inheritIdRaw ? Number(inheritIdRaw) : null,
        remove_cover: document.getElementById("modal-remove-cover").value === "1",
        ...(TRACK_LYRICS_DIRTY ? { lyrics: document.getElementById("modal-lyrics-textarea")?.value || "" } : {}),
        filepath: prevTrack?.filepath || null,
        staged_audio_id: STAGED_YTDLP_AUDIO?.staged_id || null,
    };

    const origAudioEl = document.getElementById("modal-audio-player");
    const stagedAudioEl = document.getElementById("modal-staged-audio-player");
    if (origAudioEl) origAudioEl.pause();
    if (stagedAudioEl) stagedAudioEl.pause();

    if (ACTIVE_STAGE_JOB_ID && ACTIVE_STAGE_JOB_ID.trackId === numTrackId && !hadStagedAudio) {
        const stageJobId = ACTIVE_STAGE_JOB_ID.jobId;
        ACTIVE_STAGE_JOB_ID = null;
        setButtonLoading("btn-modal-save", true, "Enregistrement...");
        try {
            const r = await apiFetch("/api/ytdlp/queue/stage/commit-early", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ job_id: stageJobId, track_id: numTrackId, payload }),
            });
            if (r.ok) {
                const d = await r.json().catch(() => ({}));
                closeTagModal(false);
                applyTrackUpdatesFromApi(d);
                COVER_CACHE_TS = Date.now();
                await loadAtlasManifest();
                updateMissingCounters();
                renderLibrary();
                if (d.status === "applied_now") {
                    showInfoToast("Audio remplacé & tags enregistrés", d.track?.filename || "");
                } else if (d.status === "tags_saved_and_audio_scheduled") {
                    showInfoToast(
                        "Tags enregistrés — remplacement audio en file",
                        `${d.track?.filename || ""} : vos infos sont sauvées, l'audio sera remplacé dès la fin du téléchargement.`
                    );
                } else {
                    showErrorToast(
                        "Échec audio — Tags sauvegardés sur l'original",
                        `${d.track?.filename || ""} : vos modifications ont été enregistrées sur le fichier existant.`
                    );
                }
                return;
            }
        } catch (_) {
        } finally {
            setButtonLoading("btn-modal-save", false);
        }
    }

    setButtonLoading("btn-modal-save", true, hadStagedAudio ? "Remplacement & tags..." : "Enregistrement...");
    try {
        const res = await apiFetch(`/api/tracks/${trackId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        if (res.ok) {
            let updated = await res.json();
            let savedTrack = updated?.track || updated;
            const pendingCoverFile = (!payload.remove_cover && !payload.cover_url) ? TRACK_PENDING_COVER_FILE : null;
            let coverUploadedNow = false;

            if (pendingCoverFile && savedTrack?.id) {
                const coverFd = new FormData();
                coverFd.append("file", pendingCoverFile);
                if (savedTrack.filepath) coverFd.append("filepath", savedTrack.filepath);
                const covRes = await apiFetch(`/api/tracks/${savedTrack.id}/cover`, {
                    method: "POST",
                    body: coverFd,
                });
                if (covRes.ok) {
                    const covData = await covRes.json();
                    updated = covData;
                    savedTrack = covData?.track || savedTrack;
                    coverUploadedNow = true;
                }
            }

            closeTagModal(false);
            if (updated?.audio_warning) {
                showErrorToast("Audio non remplacé — Tags sauvegardés", updated.audio_warning);
            } else if (hadStagedAudio && savedTrack) {
                showInfoToast("Audio remplacé & tags enregistrés", `${savedTrack.filename} (${savedTrack.bitrate} kbps)`);
            }
            if (applyTrackUpdatesFromApi(updated)) {
                const coverChanged = coverUploadedNow || !prevTrack || !savedTrack || prevTrack.cover_hash !== savedTrack.cover_hash || prevTrack.has_cover !== savedTrack.has_cover;
                if (coverChanged) {
                    COVER_CACHE_TS = Date.now();
                    await loadAtlasManifest();
                }
                updateMissingCounters();
                renderLibrary();
            } else {
                COVER_CACHE_TS = Date.now();
                await loadTracks();
            }
        } else {
            const err = await res.json().catch(() => ({}));
            if (res.status === 404) {
                closeTagModal();
                await loadTracks();
            }
            await showAlertModal({ title: "Erreur d'enregistrement", message: `Erreur lors de l'enregistrement : ${err.detail || res.statusText}`, rawMessage: true, variant: "danger" });
        }
    } finally {
        setButtonLoading("btn-modal-save", false);
    }
}

async function deleteTrackFromLibrary(trackId, fromModal = false, btnEl = null) {
    const trObj = (typeof ALL_TRACKS !== "undefined" && Array.isArray(ALL_TRACKS)) ? ALL_TRACKS.find(x => String(x.id) === String(trackId)) : null;
    if (typeof isTrackReadonly === "function" && isTrackReadonly(trObj)) return;
    const id = Number(trackId);
    const t = ALL_TRACKS.find(x => x.id === id);
    const label = t ? (t.title || t.filename) : `#${id}`;
    if (!(await showConfirmModal({ title: "Supprimer la piste", message: `Supprimer définitivement "${label}" du dossier ?`, rawMessage: true, confirmText: "Supprimer", variant: "danger" }))) return;

    if (fromModal) stopModalAudio();
    if (btnEl) setButtonLoading(btnEl, true, fromModal ? "Suppression..." : null);
    let res;
    try {
        res = await apiFetch(`/api/tracks/${id}`, { method: "DELETE" });
    } finally {
        if (btnEl) setButtonLoading(btnEl, false);
    }
    if (res.ok) {
        if (fromModal) closeTagModal();
        ALL_TRACKS = ALL_TRACKS.filter(x => x.id !== id);
        updateMissingCounters();
        renderLibrary();
    }
}

let COVER_SUGGEST_TIMER = null;
let COVER_SUGGEST_SEQ = 0;

function syncAlbumCoverSuggestion() {
    if (MODAL_MODE === "album") return;
    if (COVER_SUGGEST_TIMER) clearTimeout(COVER_SUGGEST_TIMER);
    COVER_SUGGEST_TIMER = setTimeout(async () => {
        COVER_SUGGEST_TIMER = null;
        if (MODAL_MODE === "album") return;

        const trackId = Number(document.getElementById("modal-track-id")?.value || 0);
        const t = ALL_TRACKS.find(x => x.id === trackId)
            || TRACKS_VIEW_LIST.find(x => x.id === trackId);
        const isRemoved = document.getElementById("modal-remove-cover")?.value === "1";
        const hasProviderCover = Boolean(document.getElementById("modal-cover-url")?.value);
        if ((t && t.has_cover && !isRemoved) || hasProviderCover || TRACK_PENDING_COVER_FILE) return;

        const albumVal = (document.getElementById("modal-album")?.value || "").trim();
        const artistVal = (document.getElementById("modal-album-artist")?.value || document.getElementById("modal-artist")?.value || "").trim();
        if (!albumVal) {
            if (document.getElementById("modal-inherit-cover-track-id")?.value) {
                document.getElementById("modal-inherit-cover-track-id").value = "";
                setModalCoverEmptyState();
            }
            return;
        }

        const seq = ++COVER_SUGGEST_SEQ;
        try {
            const params = new URLSearchParams({
                album: albumVal,
                artist: artistVal,
                exclude_track_id: String(trackId),
            });
            const res = await apiFetch(`/api/albums/suggest-cover?${params.toString()}`);
            if (!res.ok || seq !== COVER_SUGGEST_SEQ) return;
            const data = await res.json();
            if (seq !== COVER_SUGGEST_SEQ || MODAL_MODE === "album") return;

            const bestTrack = data?.found ? data.track : null;
            if (bestTrack) {
                document.getElementById("modal-inherit-cover-track-id").value = bestTrack.id;
                document.getElementById("modal-remove-cover").value = "0";
                const dimTxt = formatDimensions(bestTrack.cover_dimensions);
                setModalCoverImageState({
                    imgSrc: `/api/tracks/${bestTrack.id}/cover?ts=${COVER_CACHE_TS}`,
                    badgeText: dimTxt ? `Album • ${dimTxt}` : "Album",
                    badgeColor: "text-amber-300",
                    onClickAttr: `onclick="event.stopPropagation(); openCoverLightbox(${bestTrack.id})"`,
                    titleAttr: "Pochette reprise depuis l'album (cliquer pour agrandir)",
                });
            } else if (document.getElementById("modal-inherit-cover-track-id")?.value) {
                document.getElementById("modal-inherit-cover-track-id").value = "";
                setModalCoverEmptyState();
            }
        } catch (_) {}
    }, 180);
}

function initCoverDropzone() {
    const preview = document.getElementById("modal-cover-preview");
    const modal = document.getElementById("tag-modal");
    if (!preview) return;

    let dragDepth = 0;

    if (modal) {
        modal.addEventListener("dragover", (e) => e.preventDefault());
        modal.addEventListener("drop", (e) => e.preventDefault());
    }

    preview.addEventListener("click", () => {
        if (preview.dataset.hasImage !== "1") {
            document.getElementById("modal-cover-file")?.click();
        }
    });

    preview.addEventListener("dragenter", (e) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepth++;
        preview.classList.add("ring-2", "ring-blue-500", "border-blue-400", "bg-blue-950/30");
    });

    preview.addEventListener("dragover", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    });

    preview.addEventListener("dragleave", (e) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) {
            preview.classList.remove("ring-2", "ring-blue-500", "border-blue-400", "bg-blue-950/30");
        }
    });

    preview.addEventListener("drop", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepth = 0;
        preview.classList.remove("ring-2", "ring-blue-500", "border-blue-400", "bg-blue-950/30");
        const file = e.dataTransfer?.files?.[0];
        if (file) {
            await uploadCoverFileObj(file);
        }
    });

    ["modal-album", "modal-artist", "modal-album-artist"].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener("input", syncAlbumCoverSuggestion);
    });

    const artistInput = document.getElementById("modal-artist");
    if (artistInput) {
        artistInput.addEventListener("focus", () => {
            if (ALBUM_ARTIST_MULTI_ACTIVE) clearMultiArtistPill("artist", false);
        });
    }
    const albumArtistInput = document.getElementById("modal-album-artist");
    if (albumArtistInput) {
        albumArtistInput.addEventListener("focus", () => {
            if (ALBUM_ALBUM_ARTIST_MULTI_ACTIVE) clearMultiArtistPill("album_artist", false);
        });
    }
}