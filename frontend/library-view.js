function isTrackRoRow(trackObj) {
    if (typeof isTrackReadonly === "function") return Boolean(isTrackReadonly(trackObj));
    if (!trackObj || typeof trackObj !== "object") return false;
    const libs = (typeof MUSIC_LIBRARIES_CACHE !== "undefined" && Array.isArray(MUSIC_LIBRARIES_CACHE)) ? MUSIC_LIBRARIES_CACHE : [];
    const roLibs = libs.filter(l => Boolean(l && l.readonly));
    if (trackObj.library_id !== null && trackObj.library_id !== undefined) {
        const hit = libs.find(l => Number(l.id) === Number(trackObj.library_id));
        if (hit) return Boolean(hit.readonly);
    }
    const fp = String(trackObj.filepath || trackObj.path || "");
    if (fp && roLibs.length) {
        return roLibs.some(l => {
            const base = String(l.path || "").replace(/\/+$/, "");
            return base && (fp === base || fp.startsWith(base + "/"));
        });
    }
    return false;
}

function _isFixedTrackInline(t) {
    if (typeof isTrackInFixedLibrary === "function") return isTrackInFixedLibrary(t);
    const libs = (typeof MUSIC_LIBRARIES_CACHE !== "undefined" && Array.isArray(MUSIC_LIBRARIES_CACHE)) ? MUSIC_LIBRARIES_CACHE : [];
    const fp = (t && t.filepath) || "";
    const libId = t && t.library_id;
    if (libId != null && libs.some(l => Number(l.id) === Number(libId) && l.is_fixed)) return true;
    if (!fp) return false;
    const normFp = String(fp).replace(/\\/g, "/");
    return libs.some(l => l.is_fixed && l.path && (normFp === String(l.path).replace(/\\/g, "/") || normFp.startsWith(String(l.path).replace(/\\/g, "/").replace(/\/+$/, "") + "/")));
}
function _resolveTrackLibrary(trackObj) {
    if (!trackObj || typeof trackObj !== "object") return null;
    const libs = (typeof MUSIC_LIBRARIES_CACHE !== "undefined" && Array.isArray(MUSIC_LIBRARIES_CACHE)) ? MUSIC_LIBRARIES_CACHE : [];
    if (!libs.length) return null;
    if (trackObj.library_id !== null && trackObj.library_id !== undefined) {
        const byId = libs.find(l => Number(l.id) === Number(trackObj.library_id));
        if (byId) return byId;
    }
    const fp = String(trackObj.filepath || trackObj.path || "").replace(/\\/g, "/");
    if (!fp) return null;
    const sorted = [...libs].filter(l => l && l.path).sort((a, b) => String(b.path).length - String(a.path).length);
    for (const l of sorted) {
        const base = String(l.path).replace(/\\/g, "/").replace(/\/+$/, "");
        if (base && (fp === base || fp.startsWith(base + "/"))) return l;
    }
    if (SELECTED_LIBRARY_ID) {
        const selected = libs.find(l => String(l.id) === String(SELECTED_LIBRARY_ID));
        if (selected) return selected;
    }
    return null;
}

function _pathLibraryBadgeHtml(trackObj) {
    const lib = _resolveTrackLibrary(trackObj);
    if (!lib) return "";
    const ro = Boolean(lib.readonly) || (typeof isTrackRoRow === "function" && isTrackRoRow(trackObj));
    const libName = escapeHtml(lib.name || lib.path || "");
    const roBadge = ro
        ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold bg-sky-500/20 text-sky-300 border border-sky-500/30 shrink-0">RO</span>`
        : "";
    return `<span class="inline-flex items-center gap-1 shrink-0 mr-1.5"><span class="px-1.5 py-0.5 rounded text-[10px] font-sans bg-slate-800 text-slate-300 border border-slate-700/80">${libName}</span>${roBadge}</span>`;
}

function _inlinePathHtml(t, extraClass = "") {
    const fp = (t && t.filepath) || "";
    const safe = escapeHtml(fp);
    const libPrefix = _pathLibraryBadgeHtml(t);
    const lockHtml = _isFixedTrackInline(t)
        ? `<i data-lucide="lock" class="w-3 h-3 text-amber-400 shrink-0" title="Bibliothèque fixe : écrasement sur place si existant"></i>`
        : "";
    return `<span class="inline-flex items-center gap-1 min-w-0 ${extraClass}" title="${safe}">${libPrefix}${lockHtml}<span class="truncate">${safe}</span></span>`;
}

// --- BIBLIOTHÈQUE, VUES (PISTES / ALBUMS / ARTISTES), KPI, RECHERCHE & ATLAS ---

let ALL_TRACKS = [];
let CURRENT_VIEW = "tracks";      // tracks | albums | artists
let MISSING_FILTER = "all";       // all | missing_title | missing_artist | missing_album | missing_year | missing_genre | missing_cover | low_cover | low_quality
const LIBRARY_STORAGE_KEY = "jellytag_selected_library_id";
function _readLibraryIdFromUrl() {
    try {
        if (typeof window === "undefined" || !window.location) return null;
        const params = new URLSearchParams(window.location.search || "");
        if (!params.has("library")) return null;
        return String(params.get("library") || "").trim();
    } catch (_) {
        return null;
    }
}
function _writeLibraryIdToUrl(val) {
    try {
        if (typeof window === "undefined" || !window.location || !window.history || !window.history.replaceState) return;
        const url = new URL(window.location.href);
        const clean = String(val || "").trim();
        if (clean) {
            url.searchParams.set("library", clean);
        } else {
            url.searchParams.delete("library");
        }
        window.history.replaceState(window.history.state, "", url.toString());
    } catch (_) {}
}
const _urlLibInit = _readLibraryIdFromUrl();
let SELECTED_LIBRARY_ID = (_urlLibInit !== null)
    ? _urlLibInit
    : ((typeof localStorage !== "undefined" && localStorage.getItem(LIBRARY_STORAGE_KEY)) || "");

let SEARCH_DEBOUNCE_TIMER = null;
let LIBRARY_FETCH_CONTROLLER = null;
let LIBRARY_REQ_SEQ = 0;
let CLIENT_LIBRARY_VERSION = 0;
let EDITING_TRACK_ID = null;
let COVER_CACHE_TS = Date.now();

let ATLAS_MANIFEST = { tile_size: 80, cols: 20, rows: 20, page_versions: {}, ready_pages: [], map: {} };
let ATLAS_MANIFEST_ETAG = "";
let LIBRARY_VIEW_CACHE = new Map(); // queryString -> { etag, data }
let KPI_STATS_ETAG = "";
let KPI_STATS_CACHE = null;
let ATLAS_POLL_TIMER = null;
let ATLAS_POLL_ATTEMPTS = 0;
const ATLAS_MAX_POLL_ATTEMPTS = 8;
let TRACKS_DISPLAY_LIMIT = 200;
let CARDS_DISPLAY_LIMIT = 240;

let TRACKS_VIEW_LIST = [];
let ALBUMS_VIEW_LIST = [];
let ALBUM_FILTER_TRACK_IDS = null;
let ALBUM_MULTI_COVER_ONLY = false;
let ALBUM_MULTI_TRACK_ONLY = false;
let ALBUM_MULTI_ALBUM_ARTIST_ONLY = false;
let ALBUM_SORT_MODE = "alpha"; // "alpha" | "tracks_desc" | "tracks_asc"
let ARTISTS_VIEW_LIST = [];
let ARTIST_NO_PHOTO_ONLY = false;

let ACTIVE_ENTITY_SCOPE_TEXT = "";
let LIBRARY_TAB_BASE_COUNTS = { tracks: 0, albums: 0, artists: 0 };
let LIBRARY_TOTAL_MATCHED = 0;
let LIBRARY_LOADING = false;
let TRACK_SORT_FIELD = "last_modified"; // last_modified | cover | track_number | title | artist | album | year | duration | lyrics | cover_dim | bitrate
let TRACK_SORT_DIR = "desc";            // asc | desc

const IGNORED_ALBUM_NAMES_SET = new Set(["album inconnu", "inconnu", "unknown", "<unknown>", "<non defini>", "tout", "ytm-likes", "musictube"]);

function setLibrarySearchLoading(isLoading) {
    const icon = document.getElementById("library-search-icon");
    const spinner = document.getElementById("library-search-spinner");
    const content = document.getElementById("library-content");
    if (icon) icon.classList.toggle("hidden", isLoading);
    if (spinner) spinner.classList.toggle("hidden", !isLoading);
    if (content) {
        const isInitialLoader = Boolean(content.querySelector("[data-initial-loader]"));
        content.classList.toggle("library-loading", isLoading && !isInitialLoader);
    }
}

function invalidateAlbumsCatalogCache() {
    // Le catalogue est désormais calculé côté serveur via GET /api/library/view
}

function _syncLocalTrackCache(updatedList, deletedIds) {
    const delSet = new Set(deletedIds || []);
    if (delSet.size > 0 && ALL_TRACKS.length) {
        ALL_TRACKS = ALL_TRACKS.filter(t => !delSet.has(t.id));
    }
    if (!Array.isArray(updatedList) || !updatedList.length) return;
    const updatedIds = new Set(updatedList.map(ut => ut.id));
    const updatedPaths = new Set(updatedList.map(ut => ut.filepath).filter(Boolean));
    ALL_TRACKS = ALL_TRACKS.filter(
        t => !delSet.has(t.id) && (updatedIds.has(t.id) || !updatedPaths.has(t.filepath))
    );
    updatedList.forEach(ut => {
        const idx = ALL_TRACKS.findIndex(x => x.id === ut.id);
        if (idx !== -1) ALL_TRACKS[idx] = ut;
        else ALL_TRACKS.push(ut);
    });
}

function applyTrackUpdatesFromApi(payload) {
    if (!payload) return false;
    if (payload.library_version) {
        CLIENT_LIBRARY_VERSION = Number(payload.library_version) || CLIENT_LIBRARY_VERSION;
    }
    const updatedList = Array.isArray(payload.updated_tracks)
        ? payload.updated_tracks
        : (payload.track ? [payload.track] : (payload.id ? [payload] : []));
    const deletedIds = payload.deleted_track_ids || [];
    if (!updatedList.length && !deletedIds.length) return false;
    _syncLocalTrackCache(updatedList, deletedIds);
    return true;
}

function showMoreCards() {
    CARDS_DISPLAY_LIMIT += 240;
    syncUrlState(false);
    renderLibrary();
}

async function loadAtlasManifest(isBackgroundRetry = false) {
    if (!isBackgroundRetry) {
        ATLAS_POLL_ATTEMPTS = 0;
    }
    try {
        const extraHeaders = ATLAS_MANIFEST_ETAG ? { "If-None-Match": ATLAS_MANIFEST_ETAG } : {};
        const res = await apiFetch("/api/covers/atlas-manifest", { headers: extraHeaders });
        if (res.status === 304) {
            return;
        }
        if (res.ok) {
            const newEtag = res.headers.get("ETag");
            if (newEtag) ATLAS_MANIFEST_ETAG = newEtag;
            const prevReadyCount = (ATLAS_MANIFEST.ready_pages || []).length;
            ATLAS_MANIFEST = await res.json();
            const totalPages = ATLAS_MANIFEST.pages || 0;
            const readyCount = (ATLAS_MANIFEST.ready_pages || []).length;
            if (isBackgroundRetry && readyCount > prevReadyCount) {
                await renderLibrary({ silent: true });
            }
            if (totalPages > 0 && readyCount < totalPages && !ATLAS_POLL_TIMER && ATLAS_POLL_ATTEMPTS < ATLAS_MAX_POLL_ATTEMPTS) {
                ATLAS_POLL_ATTEMPTS++;
                const delayMs = Math.min(10000, 1500 * ATLAS_POLL_ATTEMPTS);
                ATLAS_POLL_TIMER = setTimeout(async () => {
                    ATLAS_POLL_TIMER = null;
                    await loadAtlasManifest(true);
                }, delayMs);
            }
        }
    } catch (_) {}
}

function renderCoverThumb(trackId, coverHash, sizeClasses, onClickAttr = "", titleAttr = "Agrandir la pochette") {
    const entry = coverHash && ATLAS_MANIFEST.map ? ATLAS_MANIFEST.map[coverHash] : null;
    if (entry && ATLAS_MANIFEST.page_versions) {
        const [page, col, row] = entry;
        const pageVer = ATLAS_MANIFEST.page_versions[String(page)];
        const isReady = Array.isArray(ATLAS_MANIFEST.ready_pages) && ATLAS_MANIFEST.ready_pages.includes(page);
        if (pageVer && isReady) {
            const cols = ATLAS_MANIFEST.cols || 20;
            const rows = ATLAS_MANIFEST.rows || 20;
            const posX = cols > 1 ? ((col / (cols - 1)) * 100).toFixed(4) : "0";
            const posY = rows > 1 ? ((row / (rows - 1)) * 100).toFixed(4) : "0";
            const atlasUrl = `/api/covers/atlas/${page}?v=${encodeURIComponent(pageVer)}`;
            return `<div ${onClickAttr} title="${escapeHtml(titleAttr)}"
                 style="background-image:url('${atlasUrl}'); background-size:${cols * 100}% ${rows * 100}%; background-position:${posX}% ${posY}%;"
                 class="${sizeClasses} bg-no-repeat bg-slate-900 shrink-0"></div>`;
        }
        return `<div ${onClickAttr} title="Génération de l'atlas en cours..."
             class="${sizeClasses} bg-slate-900/90 flex items-center justify-center text-slate-600 shrink-0">
             <i data-lucide="disc" class="w-4 h-4 animate-pulse"></i>
           </div>`;
    }
    return `<div ${onClickAttr} title="${escapeHtml(titleAttr)}"
         class="${sizeClasses} overflow-hidden bg-slate-900 shrink-0">
         <img loading="lazy" decoding="async" src="/api/tracks/${trackId}/cover?thumb=1&ts=${COVER_CACHE_TS}" class="w-full h-full object-cover" alt="Cover">
       </div>`;
}

async function loadTracks() {
    const container = document.getElementById("library-content");
    if (LIBRARY_TOTAL_MATCHED === 0 && ALL_TRACKS.length === 0 && container) {
        container.innerHTML = `<div data-initial-loader="1" class="py-12 flex items-center justify-center gap-2.5 text-sm text-blue-400">${SPINNER_SVG} <span>Chargement de la bibliothèque...</span></div>`;
    }
    ALL_TRACKS = [];
    await Promise.all([
        loadAtlasManifest(),
        updateMissingCounters(),
        renderLibrary(),
    ]);
    if (CURRENT_VIEW === "artists") {
        await loadArtistPhotosMap();
        renderLibrary();
    }
}

function showMoreTracks() {
    TRACKS_DISPLAY_LIMIT += 250;
    syncUrlState(false);
    renderLibrary();
}

function applyKpiStats(stats) {
    if (!stats) return;
    document.getElementById("stat-total").textContent = stats.total ?? 0;

    const kpiItems = [
        { key: "missing_title", statId: "stat-missing-title", val: Number(stats.missing_title) || 0 },
        { key: "missing_artist", statId: "stat-missing-artist", val: Number(stats.missing_artist) || 0 },
        { key: "missing_album", statId: "stat-missing-album", val: Number(stats.missing_album) || 0 },
        { key: "missing_year", statId: "stat-missing-year", val: Number(stats.missing_year) || 0 },
        { key: "missing_genre", statId: "stat-missing-genre", val: Number(stats.missing_genre) || 0 },
        { key: "missing_cover", statId: "stat-missing-cover", val: Number(stats.missing_cover) || 0 },
        { key: "low_cover", statId: "stat-low-cover", val: Number(stats.low_cover) || 0 },
        { key: "low_quality", statId: "stat-low-quality", val: Number(stats.low_quality) || 0 },
        { key: "missing_lrc", statId: "stat-missing-lrc", val: Number(stats.missing_lrc) || 0 },
    ];

    let activeBecameEmpty = false;
    for (const item of kpiItems) {
        const statEl = document.getElementById(item.statId);
        if (statEl) statEl.textContent = item.val;
        const cardEl = document.getElementById(`kpi-${item.key}`);
        if (cardEl) cardEl.classList.toggle("hidden", item.val === 0);
        if (MISSING_FILTER === item.key && item.val === 0) {
            activeBecameEmpty = true;
        }
    }

    if (activeBecameEmpty) {
        setMissingFilter("all");
    }
}


function syncLibraryFilterDropdown() {
    const sel = document.getElementById("library-filter-select");
    if (!sel || typeof MUSIC_LIBRARIES_CACHE === "undefined" || !Array.isArray(MUSIC_LIBRARIES_CACHE)) return;
    const prev = String(SELECTED_LIBRARY_ID || "");
    const opts = [`<option value="">Toutes les bibliothèques</option>`];
    for (const l of MUSIC_LIBRARIES_CACHE) {
        opts.push(`<option value="${l.id}">${escapeHtml(l.name)} (${Number(l.track_count || 0)})</option>`);
    }
    sel.innerHTML = opts.join("");
    if (prev && MUSIC_LIBRARIES_CACHE.some(l => String(l.id) === prev)) {
        sel.value = prev;
    } else {
        SELECTED_LIBRARY_ID = "";
        sel.value = "";
    }
}

async function setSelectedLibraryFilter(val) {
    SELECTED_LIBRARY_ID = String(val || "").trim();
    _writeLibraryIdToUrl(SELECTED_LIBRARY_ID);
    try {
        if (typeof localStorage !== "undefined") {
            if (SELECTED_LIBRARY_ID) localStorage.setItem(LIBRARY_STORAGE_KEY, SELECTED_LIBRARY_ID);
            else localStorage.removeItem(LIBRARY_STORAGE_KEY);
        }
    } catch (_) {}
    EDITING_TRACK_ID = null;
    TRACKS_DISPLAY_LIMIT = 200;
    CARDS_DISPLAY_LIMIT = 240;
    KPI_STATS_ETAG = "";
    KPI_STATS_CACHE = null;
    await Promise.all([updateMissingCounters(), renderLibrary()]);
}

async function updateMissingCounters() {
    try {
        const extraHeaders = KPI_STATS_ETAG ? { "If-None-Match": KPI_STATS_ETAG } : {};
        const statsUrl = SELECTED_LIBRARY_ID ? `/api/tracks/stats?library_id=${encodeURIComponent(SELECTED_LIBRARY_ID)}` : "/api/tracks/stats";
        const res = await apiFetch(statsUrl, { headers: extraHeaders });
        if (res.status === 304 && KPI_STATS_CACHE) {
            applyKpiStats(KPI_STATS_CACHE);
            return;
        }
        if (res.ok) {
            const newEtag = res.headers.get("ETag");
            if (newEtag) KPI_STATS_ETAG = newEtag;
            KPI_STATS_CACHE = await res.json();
            applyKpiStats(KPI_STATS_CACHE);
        }
    } catch (_) {}
}

function toggleTrackSort(field) {
    if (TRACK_SORT_FIELD === field) {
        TRACK_SORT_DIR = TRACK_SORT_DIR === "asc" ? "desc" : "asc";
    } else {
        TRACK_SORT_FIELD = field;
        TRACK_SORT_DIR = ["last_modified", "year", "duration", "cover_dim", "bitrate", "cover", "lyrics"].includes(field) ? "desc" : "asc";
    }
    TRACKS_DISPLAY_LIMIT = 200;
    const mobSel = document.getElementById("track-sort-select");
    if (mobSel) {
        const optVal = `${TRACK_SORT_FIELD}:${TRACK_SORT_DIR}`;
        if ([...mobSel.options].some(o => o.value === optVal)) {
            mobSel.value = optVal;
        }
    }
    syncUrlState(false);
    renderLibrary();
}

function onMobileTrackSortChange(val) {
    const [field, dir] = String(val || "artist:asc").split(":");
    TRACK_SORT_FIELD = field || "artist";
    TRACK_SORT_DIR = dir === "desc" ? "desc" : "asc";
    TRACKS_DISPLAY_LIMIT = 200;
    syncUrlState(false);
    renderLibrary();
}

function renderSortableTrackTh(field, label, widthAndAlignCls, iconName = null) {
    const isActive = TRACK_SORT_FIELD === field;
    const isCenter = widthAndAlignCls.includes("text-center");
    const justifyCls = isCenter ? "justify-center" : "justify-start";
    const activeTextCls = isActive ? "text-blue-400" : "text-slate-400 hover:text-slate-200";
    const sortIconHtml = isActive
        ? `<i data-lucide="${TRACK_SORT_DIR === 'asc' ? 'arrow-up' : 'arrow-down'}" class="w-3 h-3 text-blue-400 shrink-0"></i>`
        : `<i data-lucide="arrow-up-down" class="w-3 h-3 text-slate-600 ${iconName ? 'hidden group-hover/th:inline-block' : 'opacity-0 group-hover/th:opacity-100'} transition shrink-0"></i>`;
    const contentHtml = iconName
        ? `<i data-lucide="${escapeHtml(iconName)}" class="w-3.5 h-3.5 shrink-0"></i>`
        : `<span class="truncate">${escapeHtml(label)}</span>`;

    return `
    <th onclick="toggleTrackSort('${field}')" title="Trier par ${escapeHtml(label)}"
        class="py-3 px-2 ${widthAndAlignCls} cursor-pointer select-none group/th transition hover:bg-slate-800/40 ${activeTextCls}">
        <div class="inline-flex items-center ${justifyCls} gap-1 w-full">
            ${contentHtml}
            ${sortIconHtml}
        </div>
    </th>`;
}

function isKnownAlbumName(val) {
    const raw = (val || "").trim();
    if (!raw) return false;
    return !IGNORED_ALBUM_NAMES_SET.has(normalizeSearchText(raw));
}

function isKnownArtistName(val) {
    const raw = (val || "").trim();
    if (!raw) return false;
    const norm = normalizeSearchText(raw);
    return Boolean(norm && !["artiste inconnu", "inconnu", "unknown", "unknown artist", "various artists", "multi artistes"].includes(norm));
}

function updateEntityScopeBadge() {
    const pill = document.getElementById("active-entity-scope-pill");
    const label = document.getElementById("active-entity-scope-label");
    if (!pill || !label) return;
    if (ACTIVE_ENTITY_SCOPE_TEXT) {
        label.textContent = ACTIVE_ENTITY_SCOPE_TEXT;
        pill.classList.remove("hidden");
    } else {
        label.textContent = "";
        pill.classList.add("hidden");
    }
}

function clearEntityScopeFilter() {
    ALBUM_FILTER_TRACK_IDS = null;
    ACTIVE_ENTITY_SCOPE_TEXT = "";
    updateEntityScopeBadge();
    const input = document.getElementById("library-search");
    if (input) input.value = "";
    document.getElementById("clear-search-btn")?.classList.add("hidden");
    syncUrlState(false);
    renderLibrary();
}

function setFilterBtnActiveVisual(btnId, active, activeClasses) {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    const baseInactive = ["bg-[#111827]", "text-slate-300", "border-slate-800"];
    if (active) {
        btn.classList.remove(...baseInactive);
        btn.classList.add(...activeClasses);
    } else {
        btn.classList.remove(...activeClasses);
        btn.classList.add(...baseInactive);
    }
}

function resetLocalTabParameters() {
    EDITING_TRACK_ID = null;
    TRACKS_DISPLAY_LIMIT = 200;
    CARDS_DISPLAY_LIMIT = 240;
    ALBUM_FILTER_TRACK_IDS = null;
    ACTIVE_ENTITY_SCOPE_TEXT = "";
    updateEntityScopeBadge();

    const searchInput = document.getElementById("library-search");
    if (searchInput) searchInput.value = "";
    document.getElementById("clear-search-btn")?.classList.add("hidden");

    ALBUM_MULTI_COVER_ONLY = false;
    ALBUM_MULTI_TRACK_ONLY = false;
    ALBUM_MULTI_ALBUM_ARTIST_ONLY = false;
    setFilterBtnActiveVisual("btn-album-multi-cover", false, ["bg-amber-500/20", "text-amber-300", "border-amber-500/40"]);
    setFilterBtnActiveVisual("btn-album-multi-track", false, ["bg-blue-500/20", "text-blue-300", "border-blue-500/40"]);
    setFilterBtnActiveVisual("btn-album-multi-album-artist", false, ["bg-purple-500/20", "text-purple-300", "border-purple-500/40"]);

    TRACK_SORT_FIELD = "last_modified";
    TRACK_SORT_DIR = "desc";
    const trackSortSel = document.getElementById("track-sort-select");
    if (trackSortSel) trackSortSel.value = "last_modified:desc";

    ALBUM_SORT_MODE = "alpha";
    const sortSel = document.getElementById("album-sort-select");
    if (sortSel) sortSel.value = "alpha";

    ARTIST_NO_PHOTO_ONLY = false;
    setFilterBtnActiveVisual("btn-artist-no-photo", false, ["bg-amber-500/20", "text-amber-300", "border-amber-500/40"]);
}

function updateLibraryToolbarVisibility(view) {
    document.getElementById("btn-edit-filtered-tracks")?.classList.toggle("hidden", view !== "tracks");
    document.getElementById("tracks-sort-mobile-wrapper")?.classList.toggle("hidden", view !== "tracks");
    document.getElementById("btn-edit-filtered-albums")?.classList.toggle("hidden", view !== "albums");
    document.getElementById("albums-controls-bar")?.classList.toggle("hidden", view !== "albums");
    document.getElementById("albums-sort-wrapper")?.classList.toggle("hidden", view !== "albums");
    document.getElementById("artists-controls-bar")?.classList.toggle("hidden", view !== "artists");
}

function updateEditMassButtonStyle(btnId, hasLocalRefinement) {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    if (hasLocalRefinement) {
        btn.className = "px-3 py-2 sm:py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 active:bg-blue-700 border border-blue-500 disabled:opacity-40 disabled:pointer-events-none text-white text-xs font-medium flex items-center justify-center gap-1.5 shrink-0 transition";
    } else {
        btn.className = "px-3 py-2 sm:py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-40 disabled:pointer-events-none text-slate-200 text-xs font-medium flex items-center justify-center gap-1.5 shrink-0 transition";
    }
}

function updateLibraryTabVisuals(filteredCurrentCount = null) {
    const views = ["tracks", "albums", "artists"];
    const hasAnyLibraryTrack = Number(document.getElementById("stat-total")?.textContent || 0) > 0 || ALL_TRACKS.length > 0;
    views.forEach(v => {
        const btn = document.getElementById(`view-${v}`);
        const pill = document.getElementById(`tab-pill-${v}`);
        if (!btn || !pill) return;

        const baseCount = LIBRARY_TAB_BASE_COUNTS[v] ?? 0;
        const isDisabled = baseCount === 0 && hasAnyLibraryTrack;
        const isActive = v === CURRENT_VIEW;

        btn.disabled = isDisabled;
        if (isDisabled) {
            btn.className = "px-3 sm:px-4 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold flex items-center justify-between gap-2 transition bg-[#0d1322] border-slate-800/60 text-slate-600 opacity-55 cursor-not-allowed";
            pill.className = "px-2 py-0.5 rounded-full text-[11px] font-mono bg-slate-900 text-slate-600 shrink-0";
            pill.textContent = "0";
        } else if (isActive) {
            btn.className = "px-3 sm:px-4 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold flex items-center justify-between gap-2 transition bg-blue-600/15 border-blue-500 text-white shadow-sm";
            pill.className = "px-2 py-0.5 rounded-full text-[11px] font-mono bg-blue-500/25 text-blue-200 shrink-0";
            pill.textContent = (filteredCurrentCount !== null && filteredCurrentCount !== baseCount)
                ? `${filteredCurrentCount} / ${baseCount}`
                : String(baseCount);
        } else {
            btn.className = "px-3 sm:px-4 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold flex items-center justify-between gap-2 transition bg-[#111827] border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white cursor-pointer";
            pill.className = "px-2 py-0.5 rounded-full text-[11px] font-mono bg-slate-800 text-slate-300 shrink-0";
            pill.textContent = String(baseCount);
        }
    });
}

function setMissingFilter(filterKey) {
    MISSING_FILTER = filterKey;
    resetLocalTabParameters();
    ["all", "missing_title", "missing_artist", "missing_album", "missing_year", "missing_genre", "missing_cover", "low_cover", "low_quality", "missing_lrc"].forEach(k => {
        const card = document.getElementById(`kpi-${k}`);
        if (card) card.classList.toggle("kpi-active", k === filterKey);
    });
    syncUrlState(true);
    renderLibrary();
}

async function setLibraryView(view, options = {}) {
    const { preserveLocalFilters = false } = options;
    const hasAnyLibraryTrack = Number(document.getElementById("stat-total")?.textContent || 0) > 0 || ALL_TRACKS.length > 0;
    if (!preserveLocalFilters && hasAnyLibraryTrack && LIBRARY_TAB_BASE_COUNTS[view] === 0 && (LIBRARY_TAB_BASE_COUNTS.tracks + LIBRARY_TAB_BASE_COUNTS.albums + LIBRARY_TAB_BASE_COUNTS.artists) > 0) {
        return;
    }
    if (!preserveLocalFilters) {
        resetLocalTabParameters();
    }
    CURRENT_VIEW = view;
    updateLibraryToolbarVisibility(view);
    setLibrarySearchLoading(true);
    if (view === "artists" && Object.keys(ARTIST_PHOTOS_MAP).length === 0) {
        loadArtistPhotosMap();
    }
    syncUrlState(true);
    await renderLibrary();
}

function toggleAlbumMultiCoverFilter() {
    ALBUM_MULTI_COVER_ONLY = !ALBUM_MULTI_COVER_ONLY;
    setFilterBtnActiveVisual("btn-album-multi-cover", ALBUM_MULTI_COVER_ONLY, ["bg-amber-500/20", "text-amber-300", "border-amber-500/40"]);
    syncUrlState(false);
    renderLibrary();
}

function toggleAlbumMultiTrackFilter() {
    ALBUM_MULTI_TRACK_ONLY = !ALBUM_MULTI_TRACK_ONLY;
    setFilterBtnActiveVisual("btn-album-multi-track", ALBUM_MULTI_TRACK_ONLY, ["bg-blue-500/20", "text-blue-300", "border-blue-500/40"]);
    syncUrlState(false);
    renderLibrary();
}

function toggleAlbumMultiAlbumArtistFilter() {
    ALBUM_MULTI_ALBUM_ARTIST_ONLY = !ALBUM_MULTI_ALBUM_ARTIST_ONLY;
    setFilterBtnActiveVisual("btn-album-multi-album-artist", ALBUM_MULTI_ALBUM_ARTIST_ONLY, ["bg-purple-500/20", "text-purple-300", "border-purple-500/40"]);
    syncUrlState(false);
    renderLibrary();
}

function setAlbumSort(mode) {
    ALBUM_SORT_MODE = mode || "alpha";
    syncUrlState(false);
    renderLibrary();
}

function toggleArtistNoPhotoFilter() {
    ARTIST_NO_PHOTO_ONLY = !ARTIST_NO_PHOTO_ONLY;
    setFilterBtnActiveVisual("btn-artist-no-photo", ARTIST_NO_PHOTO_ONLY, ["bg-amber-500/20", "text-amber-300", "border-amber-500/40"]);
    syncUrlState(false);
    renderLibrary();
}

function onSearchInput() {
    ALBUM_FILTER_TRACK_IDS = null;
    ACTIVE_ENTITY_SCOPE_TEXT = "";
    updateEntityScopeBadge();
    TRACKS_DISPLAY_LIMIT = 200;
    const val = document.getElementById("library-search").value;
    document.getElementById("clear-search-btn").classList.toggle("hidden", !val);
    setLibrarySearchLoading(true);
    syncUrlState(false);
    if (SEARCH_DEBOUNCE_TIMER) clearTimeout(SEARCH_DEBOUNCE_TIMER);
    SEARCH_DEBOUNCE_TIMER = setTimeout(() => {
        SEARCH_DEBOUNCE_TIMER = null;
        renderLibrary();
    }, 150);
}

function clearSearch() {
    if (SEARCH_DEBOUNCE_TIMER) {
        clearTimeout(SEARCH_DEBOUNCE_TIMER);
        SEARCH_DEBOUNCE_TIMER = null;
    }
    ALBUM_FILTER_TRACK_IDS = null;
    ACTIVE_ENTITY_SCOPE_TEXT = "";
    updateEntityScopeBadge();
    TRACKS_DISPLAY_LIMIT = 200;
    const input = document.getElementById("library-search");
    input.value = "";
    document.getElementById("clear-search-btn").classList.add("hidden");
    setLibrarySearchLoading(true);
    syncUrlState(false);
    renderLibrary();
}

function filterByValue(value) {
    resetLocalTabParameters();
    ACTIVE_ENTITY_SCOPE_TEXT = value ? `Artiste : ${value}` : "";
    updateEntityScopeBadge();
    const input = document.getElementById("library-search");
    if (input) input.value = value ? `/"${value}"/` : "";
    document.getElementById("clear-search-btn")?.classList.toggle("hidden", !value);
    setLibraryView("tracks", { preserveLocalFilters: true });
}

function filterByAlbum(albumIdx) {
    const albumObj = ALBUMS_VIEW_LIST[albumIdx];
    if (!albumObj) return;
    resetLocalTabParameters();
    TRACK_SORT_FIELD = "track_number";
    TRACK_SORT_DIR = "asc";
    const trackSortSel = document.getElementById("track-sort-select");
    if (trackSortSel) trackSortSel.value = "track_number:asc";
    ALBUM_FILTER_TRACK_IDS = new Set(albumObj.trackIds || []);
    ACTIVE_ENTITY_SCOPE_TEXT = `Album : ${albumObj.album}`;
    updateEntityScopeBadge();
    setLibraryView("tracks", { preserveLocalFilters: true });
}

async function openAlbumModalForTrack(trackId) {
    let sample = TRACKS_VIEW_LIST.find(t => t.id === Number(trackId))
        || ALL_TRACKS.find(t => t.id === Number(trackId));
    if (!sample) {
        const res = await apiFetch("/api/tracks/by-ids", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids: [Number(trackId)] }),
        });
        if (res.ok) {
            const rows = await res.json();
            sample = rows[0] || null;
        }
    }
    if (!sample || !isKnownAlbumName(sample.album)) return;

    let albumTracks = [];
    try {
        const params = new URLSearchParams({
            view: "albums",
            missing_filter: "all",
            q: `/"${sample.album.trim()}"/`,
            offset: "0",
            limit: "50",
        });
        const albRes = await apiFetch(`/api/library/view?${params.toString()}`);
        if (albRes.ok) {
            const albData = await albRes.json();
            const matchedAlbum = (albData.items || []).find(
                a => Array.isArray(a.trackIds) && a.trackIds.includes(Number(sample.id))
            ) || (albData.items || [])[0];

            if (matchedAlbum && Array.isArray(matchedAlbum.trackIds) && matchedAlbum.trackIds.length > 0) {
                const trRes = await apiFetch("/api/tracks/by-ids", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ ids: matchedAlbum.trackIds }),
                });
                if (trRes.ok) {
                    albumTracks = await trRes.json();
                }
            }
        }
    } catch (_) {}

    if (!albumTracks.length) {
        albumTracks = [sample];
    }
    openBatchTracksModal(albumTracks, {
        source: "albums",
        albumsCount: 1,
        fallbackLabel: sample.album || "",
        expandedFullAlbum: true,
    });
}

function bindInlineRowAutocomplete(trackId, prefix = "d") {
    [
        { field: "title", type: "title" },
        { field: "artist", type: "artist" },
        { field: "album", type: "album" },
    ].forEach(({ field, type }) => {
        const el = document.getElementById(`${prefix}-inline-${field}-${trackId}`);
        if (el) {
            el.dataset.inlineTrackId = String(trackId);
            el.dataset.inlinePrefix = prefix;
            bindTagAutocompleteInput(el, type);
        }
    });
}

function applyInlineReadonlyState(trackId, prefix = "d") {
    const tr = (typeof ALL_TRACKS !== "undefined" && Array.isArray(ALL_TRACKS))
        ? ALL_TRACKS.find(x => String(x.id) === String(trackId))
        : null;
    const ro = isTrackRoRow(tr);
    for (const field of ["track", "title", "artist", "album", "year"]) {
        const el = document.getElementById(`${prefix}-inline-${field}-${trackId}`);
        if (!el) continue;
        el.readOnly = ro;
        el.disabled = ro;
        el.setAttribute("aria-readonly", ro ? "true" : "false");
        el.setAttribute("aria-disabled", ro ? "true" : "false");
        el.classList.toggle("opacity-60", ro);
        el.classList.toggle("cursor-not-allowed", ro);
        el.classList.toggle("bg-slate-900/60", ro);
    }
    const saveBtn = document.getElementById(`${prefix}-inline-save-btn-${trackId}`);
    if (saveBtn) {
        const roTitle = (typeof window.t === "function") ? window.t("Lecture seule") : "Lecture seule";
        saveBtn.disabled = ro;
        saveBtn.setAttribute("aria-disabled", ro ? "true" : "false");
        saveBtn.classList.toggle("opacity-50", ro);
        saveBtn.classList.toggle("cursor-not-allowed", ro);
        saveBtn.classList.toggle("pointer-events-none", ro);
        if (ro) saveBtn.title = roTitle;
    }
    return ro;
}

function startInlineEdit(trackId, focusField = "title", prefix = "d") {
    if (EDITING_TRACK_ID === trackId) return;
    closeTagAutocomplete();
    EDITING_TRACK_ID = trackId;
    renderLibrary();
    setTimeout(() => {
        const isRo = applyInlineReadonlyState(trackId, prefix);
        if (isRo) return;
        bindInlineRowAutocomplete(trackId, prefix);
        const input = document.getElementById(`${prefix}-inline-${focusField}-${trackId}`);
        if (input) {
            input.focus();
            input.select();
        }
    }, 15);
}

function cancelInlineEdit() {
    closeTagAutocomplete();
    EDITING_TRACK_ID = null;
    renderLibrary();
}

function handleInlineKey(event, trackId, prefix = "d") {
    const isMenuOpen = AC_ACTIVE_INPUT === event.target && AC_ITEMS.length > 0;
    if (event.key === "Enter") {
        event.preventDefault();
        if (isMenuOpen) {
            applyTagAutocomplete(AC_ACTIVE_INDEX);
        } else {
            saveInlineTrack(trackId, prefix);
        }
    } else if (event.key === "Escape") {
        event.preventDefault();
        if (isMenuOpen) {
            event.stopPropagation();
            closeTagAutocomplete();
        } else {
            cancelInlineEdit();
        }
    }
}

function openCoverLightbox(trackId, fallbackMeta = null) {
    const t = ALL_TRACKS.find(x => x.id === trackId) || TRACKS_VIEW_LIST.find(x => x.id === trackId) || fallbackMeta;
    if (!t || !t.has_cover) return;
    const dimLabel = formatDimensions(t.cover_dimensions || fallbackMeta?.cover_dimensions || "");
    document.getElementById("lightbox-img").src = `/api/tracks/${trackId}/cover?ts=${COVER_CACHE_TS}`;
    document.getElementById("lightbox-title").textContent = t.title || t.filename || "";
    document.getElementById("lightbox-subtitle").textContent = `${t.artist || "Artiste inconnu"}${t.album ? ` — ${t.album}` : ""}${dimLabel ? ` • ${dimLabel}` : ""}`;
    document.getElementById("cover-lightbox").classList.remove("hidden");
    lucide.createIcons();
}

function closeCoverLightbox() {
    document.getElementById("cover-lightbox").classList.add("hidden");
    const imgEl = document.getElementById("lightbox-img");
    if (imgEl) imgEl.removeAttribute("src");
    const titleEl = document.getElementById("lightbox-title");
    if (titleEl) titleEl.textContent = "";
    const subEl = document.getElementById("lightbox-subtitle");
    if (subEl) subEl.textContent = "";
}

document.addEventListener("keydown", (e) => {
    const lb = document.getElementById("cover-lightbox");
    const modal = document.getElementById("tag-modal");
    const artistModal = document.getElementById("artist-modal");

    if (e.key === "Escape") {
        if (lb && !lb.classList.contains("hidden")) {
            closeCoverLightbox();
            return;
        }
        if (artistModal && !artistModal.classList.contains("hidden")) {
            closeArtistModal();
            return;
        }
        if (modal && !modal.classList.contains("hidden")) {
            closeTagModal();
            return;
        }
        if (EDITING_TRACK_ID !== null) {
            cancelInlineEdit();
        }
        return;
    }

    const toolsTab = document.getElementById("tab-tools");
    const isInputFocused = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
    if (
        toolsTab && !toolsTab.classList.contains("hidden") &&
        (!lb || lb.classList.contains("hidden")) &&
        (!modal || modal.classList.contains("hidden")) &&
        (!artistModal || artistModal.classList.contains("hidden")) &&
        !isInputFocused &&
        DUPLICATE_MATCHES.length > 0
    ) {
        const isTrackMode = DUPLICATE_MODE === "tracks" || DUPLICATE_MODE === "fingerprint";
        const isAlbumMode = DUPLICATE_MODE === "albums";
        const isArtistMode = DUPLICATE_MODE === "artists";
        if (e.key === "ArrowLeft") {
            e.preventDefault();
            if (isAlbumMode) mergeAlbumDuplicate(ACTIVE_DUP_INDEX, "to_a");
            else if (isArtistMode) mergeArtistDuplicate(ACTIVE_DUP_INDEX, "to_a");
            else if (isTrackMode) resolveDuplicate(ACTIVE_DUP_INDEX, "keep_a");
        } else if (e.key === "ArrowRight") {
            e.preventDefault();
            if (isAlbumMode) mergeAlbumDuplicate(ACTIVE_DUP_INDEX, "to_b");
            else if (isArtistMode) mergeArtistDuplicate(ACTIVE_DUP_INDEX, "to_b");
            else if (isTrackMode) resolveDuplicate(ACTIVE_DUP_INDEX, "keep_b");
        } else if (e.key === "ArrowDown") {
            e.preventDefault();
            ignoreDuplicate(ACTIVE_DUP_INDEX);
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveDuplicate(Math.max(0, ACTIVE_DUP_INDEX - 1), true);
        }
    }
});

function _renderGroupSummaryPill(summary) {
    if (!summary || !summary.label) return "";
    let colorClasses = "bg-emerald-500/10 text-emerald-300 border-emerald-500/25";
    if (summary.tier === "low") {
        colorClasses = "bg-rose-500/15 text-rose-300 border-rose-500/30";
    } else if (summary.tier === "medium") {
        colorClasses = "bg-amber-500/15 text-amber-300 border-amber-500/30";
    }
    return `<span title="${escapeHtml(summary.title || "")}" class="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium border ${colorClasses} inline-flex items-center justify-center whitespace-nowrap shrink-0">${escapeHtml(summary.label)}</span>`;
}

async function renderLibrary(options = {}) {
    const { silent = false } = options;
    const container = document.getElementById("library-content");
    if (!container) return;

    const reqSeq = ++LIBRARY_REQ_SEQ;
    if (LIBRARY_FETCH_CONTROLLER) {
        LIBRARY_FETCH_CONTROLLER.abort();
    }
    const controller = new AbortController();
    LIBRARY_FETCH_CONTROLLER = controller;
    let timedOut = false;
    const fetchTimeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, 12000);

    const rawSearch = (document.getElementById("library-search")?.value || "").trim();
    const isCardsView = CURRENT_VIEW === "albums" || CURRENT_VIEW === "artists";
    const effectiveLimit = isCardsView ? CARDS_DISPLAY_LIMIT : TRACKS_DISPLAY_LIMIT;

    const params = new URLSearchParams({
        view: CURRENT_VIEW,
        missing_filter: MISSING_FILTER || "all",
        q: rawSearch,
        offset: "0",
        limit: String(effectiveLimit),
        include_ids: CURRENT_VIEW === "tracks" ? "1" : "0",
    });

    if (ALBUM_FILTER_TRACK_IDS && ALBUM_FILTER_TRACK_IDS.size > 0) {
        params.set("track_ids", [...ALBUM_FILTER_TRACK_IDS].join(","));
    }
    if (typeof MUSIC_LIBRARIES_CACHE !== "undefined" && Array.isArray(MUSIC_LIBRARIES_CACHE) && MUSIC_LIBRARIES_CACHE.length > 0) {
        if (typeof syncLibraryFilterDropdown === "function") syncLibraryFilterDropdown();
    } else if (typeof ensureMusicLibrariesLoaded === "function") {
        await ensureMusicLibrariesLoaded();
        if (typeof syncLibraryFilterDropdown === "function") syncLibraryFilterDropdown();
    }
    if (SELECTED_LIBRARY_ID) params.set("library_id", SELECTED_LIBRARY_ID);
    if (CURRENT_VIEW === "tracks") {
        params.set("sort_field", TRACK_SORT_FIELD);
        params.set("sort_dir", TRACK_SORT_DIR);
    } else if (CURRENT_VIEW === "albums") {
        params.set("album_sort", ALBUM_SORT_MODE);
        if (ALBUM_MULTI_COVER_ONLY) params.set("multi_cover", "1");
        if (ALBUM_MULTI_TRACK_ONLY) params.set("multi_track", "1");
        if (ALBUM_MULTI_ALBUM_ARTIST_ONLY) params.set("multi_album_artist", "1");
    } else if (CURRENT_VIEW === "artists") {
        if (ARTIST_NO_PHOTO_ONLY) params.set("no_photo", "1");
    }

    LIBRARY_LOADING = true;
    if (!silent) {
        setLibrarySearchLoading(true);
    }
    try {
        const queryKey = params.toString();
        const cachedEntry = LIBRARY_VIEW_CACHE.get(queryKey);
        const reqHeaders = cachedEntry?.etag ? { "If-None-Match": cachedEntry.etag } : {};
        const res = await apiFetch(`/api/library/view?${queryKey}`, {
            signal: controller.signal,
            headers: reqHeaders,
        });
        let data;
        if (res.status === 304 && cachedEntry?.data) {
            data = cachedEntry.data;
        } else if (!res.ok) {
            if (reqSeq === LIBRARY_REQ_SEQ && !silent) {
                showErrorToast("Erreur chargement bibliothèque", `HTTP ${res.status} — clique sur Réessayer.`);
                if (!container.innerHTML.trim() || container.querySelector("[data-initial-loader]")) {
                    container.innerHTML = `<div class="py-10 text-center space-y-3"><p class="text-sm text-rose-400">Impossible de charger la vue (HTTP ${res.status}).</p><button type="button" onclick="renderLibrary()" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold">Réessayer</button></div>`;
                }
            }
            return;
        } else {
            data = await res.json();
            const respEtag = res.headers.get("ETag");
            if (respEtag) {
                if (LIBRARY_VIEW_CACHE.size >= 40) {
                    const oldestKey = LIBRARY_VIEW_CACHE.keys().next().value;
                    LIBRARY_VIEW_CACHE.delete(oldestKey);
                }
                LIBRARY_VIEW_CACHE.set(queryKey, { etag: respEtag, data });
            }
        }
        if (reqSeq !== LIBRARY_REQ_SEQ) return;

        if (data.library_version) {
            CLIENT_LIBRARY_VERSION = Number(data.library_version) || CLIENT_LIBRARY_VERSION;
        }
        if (data.tab_counts) {
            LIBRARY_TAB_BASE_COUNTS = {
                tracks: Number(data.tab_counts.tracks) || 0,
                albums: Number(data.tab_counts.albums) || 0,
                artists: Number(data.tab_counts.artists) || 0,
            };
        }
        LIBRARY_TOTAL_MATCHED = Number(data.total) || 0;
        updateLibraryToolbarVisibility(CURRENT_VIEW);

        // ==================== ONGLET PISTES ====================
        if (CURRENT_VIEW === "tracks") {
            const slice = Array.isArray(data.items) ? data.items : [];
            TRACKS_VIEW_LIST = slice;
            _syncLocalTrackCache(slice, []);
            const totalMatched = LIBRARY_TOTAL_MATCHED;
            updateLibraryTabVisuals(totalMatched);

            const hasLocalRefinement = Boolean(rawSearch || ALBUM_FILTER_TRACK_IDS);
            updateEditMassButtonStyle("btn-edit-filtered-tracks", hasLocalRefinement);

            const editAllTracksBtn = document.getElementById("btn-edit-filtered-tracks");
            const editAllTracksLabel = document.getElementById("btn-edit-filtered-tracks-label");
            if (editAllTracksBtn && editAllTracksLabel) {
                editAllTracksBtn.disabled = totalMatched === 0;
                editAllTracksLabel.textContent = totalMatched === 1
                    ? "Éditer la piste (1)"
                    : `Éditer (${totalMatched})`;
            }

            if (totalMatched === 0) {
                container.innerHTML = `<p class="text-sm text-slate-400 py-10 text-center">Aucune piste ne correspond à cette recherche.</p>`;
                return;
            }

            const isMobile = window.innerWidth < 768;
            let mobileHtml = "";
            if (isMobile) {
                mobileHtml = `<div class="space-y-2.5">`;
                for (const t of slice) {
                    const isEditing = EDITING_TRACK_ID === t.id;
                    const canOpenArtist = isKnownArtistName(t.artist || t.album_artist);
                    const artistTargetPayload = canOpenArtist
                        ? JSON.stringify((t.artist || t.album_artist).trim()).replace(/'/g, "&#39;")
                        : "";
                    const canOpenAlbum = isKnownAlbumName(t.album);

                    const mCover = t.has_cover
                        ? renderCoverThumb(
                            t.id,
                            t.cover_hash,
                            "w-14 h-14 rounded-xl border border-slate-700 cursor-zoom-in",
                            `onclick="event.stopPropagation(); openCoverLightbox(${t.id})"`
                        )
                        : `<div class="w-14 h-14 rounded-xl border border-dashed border-red-500/40 bg-red-500/10 text-red-400 flex flex-col items-center justify-center shrink-0">
                             <i data-lucide="image-off" class="w-4 h-4"></i>
                             <span class="text-[9px] mt-0.5">No cover</span>
                           </div>`;

                    if (isEditing) {
                        mobileHtml += `
                        <div class="card-panel rounded-xl p-3.5 border-blue-500/50 bg-blue-950/20 space-y-3" id="m-row-${t.id}">
                            <div class="flex items-center gap-3">
                                ${mCover}
                                <div class="min-w-0 flex-1">
                                    <div class="text-xs font-semibold text-blue-300">Édition rapide</div>
                                    <div class="text-[11px] text-slate-400 font-mono truncate mt-0.5">${_inlinePathHtml(t)}</div>
                                </div>
                            </div>
                            <div class="space-y-2.5">
                                <div>
                                    <label class="block text-[11px] text-slate-400 mb-1">Titre</label>
                                    <input type="text" id="m-inline-title-${t.id}" value="${escapeHtml(t.title)}" placeholder="Titre..."
                                        onkeydown="handleInlineKey(event, ${t.id}, 'm')"
                                        class="w-full px-3 py-2 text-base rounded-xl bg-[#090e1a] border border-blue-500/60 text-white focus:outline-none">
                                </div>
                                <div class="grid grid-cols-1 gap-2.5">
                                    <div>
                                        <label class="block text-[11px] text-slate-400 mb-1">Artiste</label>
                                        <input type="text" id="m-inline-artist-${t.id}" value="${escapeHtml(t.artist)}" placeholder="Artiste..."
                                            onkeydown="handleInlineKey(event, ${t.id}, 'm')"
                                            class="w-full px-3 py-2 text-base rounded-xl bg-[#090e1a] border border-slate-700 text-white focus:border-blue-500 focus:outline-none">
                                    </div>
                                    <div>
                                        <label class="block text-[11px] text-slate-400 mb-1">Album</label>
                                        <input type="text" id="m-inline-album-${t.id}" value="${escapeHtml(t.album)}" placeholder="Album..."
                                            onkeydown="handleInlineKey(event, ${t.id}, 'm')"
                                            class="w-full px-3 py-2 text-base rounded-xl bg-[#090e1a] border border-slate-700 text-white focus:border-blue-500 focus:outline-none">
                                    </div>
                                    <div class="grid grid-cols-2 gap-2">
                                        <div>
                                            <label class="block text-[11px] text-slate-400 mb-1">Piste</label>
                                            <input type="text" id="m-inline-track-${t.id}" value="${escapeHtml(t.track_number)}" placeholder="#"
                                                onkeydown="handleInlineKey(event, ${t.id}, 'm')"
                                                class="w-full px-2 py-2 text-base text-center rounded-xl bg-[#090e1a] border border-slate-700 text-white focus:border-blue-500 focus:outline-none">
                                        </div>
                                        <div>
                                            <label class="block text-[11px] text-slate-400 mb-1">Année</label>
                                            <input type="text" id="m-inline-year-${t.id}" value="${escapeHtml(t.year && t.year !== '0000' ? t.year : '')}" placeholder="AAAA" maxlength="4"
                                                onkeydown="handleInlineKey(event, ${t.id}, 'm')"
                                                class="w-full px-2 py-2 text-base text-center font-mono rounded-xl bg-[#090e1a] border border-slate-700 text-white focus:border-blue-500 focus:outline-none">
                                        </div>
                                    </div>
                                </div>
                            </div>
                            <div class="grid grid-cols-2 gap-2 pt-1">
                                <button onclick="cancelInlineEdit()"
                                    class="py-2.5 px-3 rounded-xl bg-slate-800 text-slate-200 text-xs font-medium flex items-center justify-center gap-1.5">
                                    <i data-lucide="x" class="w-4 h-4"></i> Annuler
                                </button>
                                <button id="m-inline-save-btn-${t.id}" onclick="saveInlineTrack(${t.id}, 'm')"
                                    class="py-2.5 px-3 rounded-xl bg-emerald-600 text-white text-xs font-medium flex items-center justify-center gap-1.5">
                                    <i data-lucide="check" class="w-4 h-4"></i> Valider
                                </button>
                            </div>
                        </div>`;
                    } else {
                        const trackNumPill = t.track_number && t.track_number !== "0"
                            ? `<span class="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px] shrink-0">#${escapeHtml(t.track_number)}</span>`
                            : ``;

                        const titleHtml = t.title
                            ? `<span class="text-white font-semibold text-sm truncate">${escapeHtml(t.title)}</span>`
                            : `<span class="text-orange-400 italic text-sm">Titre manquant</span>`;

                        const artistHtml = t.artist
                            ? `<span class="text-slate-300">${escapeHtml(t.artist)}</span>`
                            : `<span class="text-amber-400/90 italic">Artiste manquant</span>`;

                        const albumHtml = t.album
                            ? `<span class="text-slate-400">${escapeHtml(t.album)}</span>`
                            : `<span class="text-purple-400/90 italic">Album manquant</span>`;

                        mobileHtml += `
                        <div class="card-panel rounded-xl p-3 space-y-2.5 transition" id="m-row-${t.id}">
                            <div class="flex items-start gap-3" onclick="openTagModal(${t.id})">
                                ${mCover}
                                <div class="min-w-0 flex-1 space-y-1">
                                    <div class="flex items-center gap-1.5 min-w-0">
                                        ${trackNumPill}
                                        ${titleHtml}
                                    </div>
                                    <div class="text-xs truncate">
                                        ${artistHtml} <span class="text-slate-600 mx-1">•</span> ${albumHtml}${t.year && t.year.trim() && t.year.trim() !== "0000" ? ` <span class="text-slate-500 font-mono">(${escapeHtml(t.year.trim())})</span>` : ""}
                                    </div>
                                    <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
                                        ${t.has_cover && t.cover_dimensions ? renderCoverDimPill(t) : ""}
                                        ${renderBitratePill(t, true)}
                                        ${t.has_lrc
                                            ? (t.has_synced_lrc
                                                ? `<span title="Paroles synchronisées (.lrc)" class="px-1.5 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">LRC</span>`
                                                : `<span title="Paroles texte brut (non synchronisées)" class="px-1.5 py-0.5 rounded-full text-[10px] font-mono bg-slate-800 text-slate-400 border border-slate-700 shrink-0">TXT</span>`)
                                            : ""}
                                    </div>
                                </div>
                            </div>
                            <div class="flex items-center gap-1.5 pt-2 border-t border-slate-800/80">
                                <button onclick="startInlineEdit(${t.id}, 'title', 'm')"
                                    class="flex-1 py-2 px-2 rounded-lg bg-slate-800/90 active:bg-slate-700 text-slate-200 text-xs font-medium flex items-center justify-center gap-1">
                                    <i data-lucide="pencil" class="w-3.5 h-3.5"></i> Éditer
                                </button>
                                <button onclick="openTagModal(${t.id})"
                                    class="flex-1 py-2 px-2 rounded-lg bg-blue-600/20 active:bg-blue-600 text-blue-300 border border-blue-500/30 text-xs font-medium flex items-center justify-center gap-1">
                                    <i data-lucide="sliders" class="w-3.5 h-3.5"></i> Piste
                                </button>
                                ${canOpenAlbum ? `<button onclick="openAlbumModalForTrack(${t.id})" title="Ouvrir la modale de l'album"
                                    class="py-2 px-2.5 rounded-lg bg-slate-800/90 text-slate-300 border border-slate-700/80 flex items-center justify-center">
                                    <i data-lucide="disc" class="w-3.5 h-3.5"></i>
                                </button>` : ""}
                                ${canOpenArtist ? `<button onclick='openArtistModalByName(${artistTargetPayload})' title="Ouvrir la modale de l'artiste"
                                    class="py-2 px-2.5 rounded-lg bg-slate-800/90 text-slate-300 border border-slate-700/80 flex items-center justify-center">
                                    <i data-lucide="mic-2" class="w-3.5 h-3.5"></i>
                                </button>` : ""}
                                ${isTrackRoRow(t) ? `<button type="button" disabled aria-disabled="true" title="${typeof t === "function" ? "" : (typeof window.t === "function" ? window.t("Lecture seule") : "Lecture seule")}"
                                    class="py-2 px-2.5 rounded-lg bg-slate-800/70 text-slate-500 border border-slate-700/60 opacity-50 cursor-not-allowed pointer-events-none flex items-center justify-center">
                                    <i data-lucide="lock" class="w-3.5 h-3.5"></i>
                                </button>` : `<button onclick="deleteTrackFromLibrary(${t.id}, false, this)" title="Supprimer"
                                    class="py-2 px-2.5 rounded-lg bg-red-600/20 active:bg-red-600 text-red-400 border border-red-500/30 flex items-center justify-center">
                                    <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                                </button>`}
                            </div>
                        </div>`;
                    }
                }
                mobileHtml += `</div>`;
            }

            let desktopHtml = "";
            if (!isMobile) {
                desktopHtml = `
                <div class="card-panel rounded-2xl overflow-hidden shadow-lg">
                <div class="overflow-x-auto">
                <table class="w-full table-fixed text-left border-collapse text-sm">
                    <thead>
                        <tr class="border-b border-slate-800 bg-[#0d1424] text-[11px] uppercase tracking-wider text-slate-400">
                            ${renderSortableTrackTh("cover", "Pochette", "px-2.5 w-16 text-center", "image")}
                            ${renderSortableTrackTh("track_number", "N° de piste", "w-11 text-center")}
                            ${renderSortableTrackTh("title", "Titre", "px-3 w-[22%]")}
                            ${renderSortableTrackTh("artist", "Artiste", "px-3 w-[18%]")}
                            ${renderSortableTrackTh("album", "Album", "px-3 w-[18%]")}
                            ${renderSortableTrackTh("year", "Année", "w-14 text-center", "calendar")}
                            ${renderSortableTrackTh("duration", "Durée", "w-14 text-center", "clock")}
                            ${renderSortableTrackTh("lyrics", "Paroles (.lrc)", "w-12 text-center", "file-text")}
                            ${renderSortableTrackTh("cover_dim", "Dimensions pochette", "w-20 text-center", "crop")}
                            ${renderSortableTrackTh("bitrate", "Bitrate", "w-24 text-center")}
                            <th class="py-3 px-2.5 w-24 text-right">Actions</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-800/60">`;

                for (const t of slice) {
                    const isEditing = EDITING_TRACK_ID === t.id;
                    const canOpenArtist = isKnownArtistName(t.artist || t.album_artist);
                    const artistTargetPayload = canOpenArtist
                        ? JSON.stringify((t.artist || t.album_artist).trim()).replace(/'/g, "&#39;")
                        : "";
                    const canOpenAlbum = isKnownAlbumName(t.album);

                    const coverCell = t.has_cover
                        ? renderCoverThumb(
                            t.id,
                            t.cover_hash,
                            "w-11 h-11 rounded-lg border border-slate-700 hover:border-blue-400 cursor-zoom-in transition",
                            `onclick="event.stopPropagation(); openCoverLightbox(${t.id})"`
                        )
                        : `<div title="Aucune pochette"
                             class="w-11 h-11 rounded-lg border border-dashed border-red-500/40 bg-red-500/10 text-red-400 flex items-center justify-center shrink-0">
                             <i data-lucide="image-off" class="w-4 h-4"></i>
                           </div>`;

                    const durationDisplay = t.duration && t.duration > 0
                        ? `<span class="text-slate-300 font-mono text-xs">${escapeHtml(formatDuration(t.duration))}</span>`
                        : `<span class="text-slate-600 text-xs">—</span>`;
                    const lrcCell = t.has_lrc
                        ? (t.has_synced_lrc
                            ? `<button type="button" onclick="event.stopPropagation(); openTagModal(${t.id}, { openLyrics: true })" title="Paroles synchronisées (.lrc) — cliquer pour voir / éditer"
                                 class="p-1 rounded-md text-emerald-400 hover:text-emerald-200 hover:bg-emerald-500/15 transition inline-flex items-center justify-center">
                                 <i data-lucide="file-clock" class="w-3.5 h-3.5"></i>
                               </button>`
                            : `<button type="button" onclick="event.stopPropagation(); openTagModal(${t.id}, { openLyrics: true })" title="Paroles texte brut (non synchronisées) — cliquer pour voir / éditer"
                                 class="p-1 rounded-md text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition inline-flex items-center justify-center">
                                 <i data-lucide="file-text" class="w-3.5 h-3.5"></i>
                               </button>`)
                        : `<button type="button" onclick="event.stopPropagation(); openTagModal(${t.id}, { openLyrics: true })" title="Aucune parole — cliquer pour en ajouter"
                             class="p-1 rounded-md text-slate-600 hover:text-emerald-400 hover:bg-slate-800 transition inline-flex items-center justify-center">
                             <span class="font-mono text-xs">—</span>
                           </button>`;
                    const coverDimCell = renderCoverDimPill(t);
                    const bitrateCell = renderBitratePill(t);

                    if (isEditing) {
                        desktopHtml += `
                        <tr class="bg-blue-950/25 transition align-middle" id="d-row-${t.id}">
                            <td class="py-2.5 px-2.5 align-middle">${coverCell}</td>
                            <td class="py-2.5 px-2 align-middle">
                                <input type="text" id="d-inline-track-${t.id}" value="${escapeHtml(t.track_number)}" placeholder="#"
                                    onkeydown="handleInlineKey(event, ${t.id}, 'd')"
                                    class="w-full px-1.5 py-1.5 text-xs text-center rounded-lg bg-[#0b1120] border border-blue-500/60 text-white focus:outline-none">
                            </td>
                            <td class="py-2.5 px-3 align-middle">
                                <input type="text" id="d-inline-title-${t.id}" value="${escapeHtml(t.title)}" placeholder="Titre..."
                                    onkeydown="handleInlineKey(event, ${t.id}, 'd')"
                                    class="w-full px-2.5 py-1.5 text-xs rounded-lg bg-[#0b1120] border border-blue-500/60 text-white focus:outline-none">
                            </td>
                            <td class="py-2.5 px-3 align-middle">
                                <input type="text" id="d-inline-artist-${t.id}" value="${escapeHtml(t.artist)}" placeholder="Artiste..."
                                    onkeydown="handleInlineKey(event, ${t.id}, 'd')"
                                    class="w-full px-2.5 py-1.5 text-xs rounded-lg bg-[#0b1120] border border-blue-500/60 text-white focus:outline-none">
                            </td>
                            <td class="py-2.5 px-3 align-middle">
                                <input type="text" id="d-inline-album-${t.id}" value="${escapeHtml(t.album)}" placeholder="Album..."
                                    onkeydown="handleInlineKey(event, ${t.id}, 'd')"
                                    class="w-full px-2.5 py-1.5 text-xs rounded-lg bg-[#0b1120] border border-blue-500/60 text-white focus:outline-none">
                            </td>
                            <td class="py-2.5 px-2 align-middle">
                                <input type="text" id="d-inline-year-${t.id}" value="${escapeHtml(t.year && t.year !== '0000' ? t.year : '')}" placeholder="AAAA" maxlength="4"
                                    onkeydown="handleInlineKey(event, ${t.id}, 'd')"
                                    class="w-full px-1.5 py-1.5 text-xs text-center font-mono rounded-lg bg-[#0b1120] border border-blue-500/60 text-white focus:outline-none">
                            </td>
                            <td class="py-2.5 px-2 text-center align-middle">${durationDisplay}</td>
                            <td class="py-2.5 px-2 text-center align-middle">${lrcCell}</td>
                            <td class="py-2.5 px-2 text-center align-middle">${coverDimCell}</td>
                            <td class="py-2.5 px-2 text-center align-middle">${bitrateCell}</td>
                            <td class="py-2.5 px-2.5 text-right align-middle whitespace-nowrap space-x-1">
                                <button id="d-inline-save-btn-${t.id}" onclick="saveInlineTrack(${t.id}, 'd')" title="Valider (Entrée)"
                                    class="p-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white transition inline-flex items-center">
                                    <i data-lucide="check" class="w-4 h-4"></i>
                                </button>
                                <button onclick="cancelInlineEdit()" title="Annuler (Échap)"
                                    class="p-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-200 transition inline-flex items-center">
                                    <i data-lucide="x" class="w-4 h-4"></i>
                                </button>
                            </td>
                        </tr>
                        <tr class="bg-[#0b1120]/90 border-t-0 text-[11px] text-slate-400" id="d-row-path-${t.id}" onclick="event.stopPropagation()">
                            <td colspan="11" class="py-1.5 px-3">
                                <div class="flex items-center gap-2 font-mono min-w-0">
                                    <i data-lucide="folder-open" class="w-3.5 h-3.5 text-slate-500 shrink-0"></i>
                                    <span class="inline-flex items-center gap-1 min-w-0 select-all text-slate-400" title="${escapeHtml(t.filepath || '')}">${_pathLibraryBadgeHtml(t)}${_isFixedTrackInline(t) ? `<i data-lucide="lock" class="w-3 h-3 text-amber-400 shrink-0" title="Bibliothèque fixe"></i>` : ``}<span class="truncate">${escapeHtml(t.filepath || '')}</span></span>
                                </div>
                            </td>
                        </tr>`;
                    } else {
                        const trackDisplay = t.track_number && t.track_number !== "0"
                            ? `<span class="text-slate-400 font-mono text-xs">${escapeHtml(t.track_number)}</span>`
                            : `<span class="text-slate-600 font-mono text-xs">—</span>`;

                        const titleDisplay = t.title
                            ? `<span class="text-white font-medium text-xs block truncate" title="${escapeHtml(t.title)}">${escapeHtml(t.title)}</span>`
                            : `<span class="text-orange-400/80 italic text-xs block">Titre manquant</span>`;

                        const artistBtnIcon = canOpenArtist
                            ? `<button type="button" onclick='event.stopPropagation(); openArtistModalByName(${artistTargetPayload})' title="Ouvrir la fiche de l'artiste"
                                 class="p-1 rounded-md text-slate-500 hover:text-blue-300 hover:bg-slate-800 opacity-70 group-hover:opacity-100 transition shrink-0">
                                 <i data-lucide="mic-2" class="w-3.5 h-3.5"></i>
                               </button>`
                            : "";
                        const artistDisplay = t.artist
                            ? `<div class="flex items-center justify-between gap-1.5 min-w-0">
                                 <span class="text-slate-200 text-xs truncate" title="${escapeHtml(t.artist)}">${escapeHtml(t.artist)}</span>
                                 ${artistBtnIcon}
                               </div>`
                            : `<span class="text-amber-400/80 italic text-xs block">Artiste manquant</span>`;

                        const albumBtnIcon = canOpenAlbum
                            ? `<button type="button" onclick="event.stopPropagation(); openAlbumModalForTrack(${t.id})" title="Ouvrir la modale de l'album"
                                 class="p-1 rounded-md text-slate-500 hover:text-blue-300 hover:bg-slate-800 opacity-70 group-hover:opacity-100 transition shrink-0">
                                 <i data-lucide="disc" class="w-3.5 h-3.5"></i>
                               </button>`
                            : "";
                        const albumDisplay = t.album
                            ? `<div class="flex items-center justify-between gap-1.5 min-w-0">
                                 <span class="text-slate-300 text-xs truncate" title="${escapeHtml(t.album)}">${escapeHtml(t.album)}</span>
                                 ${albumBtnIcon}
                               </div>`
                            : `<span class="text-purple-400/80 italic text-xs block">Album manquant</span>`;

                        const yearDisplay = t.year && t.year.trim() && t.year.trim() !== "0000"
                            ? `<span class="text-slate-300 font-mono text-xs">${escapeHtml(t.year.trim())}</span>`
                            : `<span class="text-sky-400/70 font-mono text-xs">—</span>`;

                        desktopHtml += `
                        <tr class="hover:bg-slate-800/40 transition group align-middle cursor-pointer" id="d-row-${t.id}" onclick="startInlineEdit(${t.id}, 'title', 'd')">
                            <td class="py-2.5 px-2.5 align-middle">${coverCell}</td>
                            <td class="py-2.5 px-2 text-center align-middle" onclick="event.stopPropagation(); startInlineEdit(${t.id}, 'track', 'd')">
                                ${trackDisplay}
                            </td>
                            <td class="py-2.5 px-3 align-middle">
                                ${titleDisplay}
                            </td>
                            <td class="py-2.5 px-3 align-middle" onclick="event.stopPropagation(); startInlineEdit(${t.id}, 'artist', 'd')">
                                ${artistDisplay}
                            </td>
                            <td class="py-2.5 px-3 align-middle" onclick="event.stopPropagation(); startInlineEdit(${t.id}, 'album', 'd')">
                                ${albumDisplay}
                            </td>
                            <td class="py-2.5 px-2 text-center align-middle" onclick="event.stopPropagation(); startInlineEdit(${t.id}, 'year', 'd')">
                                ${yearDisplay}
                            </td>
                            <td class="py-2.5 px-2 text-center align-middle">${durationDisplay}</td>
                            <td class="py-2.5 px-2 text-center align-middle">${lrcCell}</td>
                            <td class="py-2.5 px-2 text-center align-middle">${coverDimCell}</td>
                            <td class="py-2.5 px-2 text-center align-middle">${bitrateCell}</td>
                            <td class="py-2.5 px-2.5 text-right align-middle whitespace-nowrap space-x-1" onclick="event.stopPropagation()">
                                <button onclick="openTagModal(${t.id})" title="Tous les tags, pochette & providers"
                                    class="p-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600 text-blue-400 hover:text-white border border-blue-500/30 transition inline-flex items-center">
                                    <i data-lucide="sliders" class="w-3.5 h-3.5"></i>
                                </button>
                                ${isTrackRoRow(t) ? `<button type="button" disabled aria-disabled="true" title="${typeof window.t === "function" ? window.t("Lecture seule") : "Lecture seule"}"
                                    class="p-1.5 rounded-lg bg-slate-800/70 text-slate-500 border border-slate-700/60 opacity-50 cursor-not-allowed pointer-events-none transition inline-flex items-center">
                                    <i data-lucide="lock" class="w-3.5 h-3.5"></i>
                                </button>` : `<button onclick="deleteTrackFromLibrary(${t.id}, false, this)" title="Supprimer définitivement le fichier"
                                    class="p-1.5 rounded-lg bg-red-600/20 hover:bg-red-600 text-red-400 hover:text-white border border-red-500/30 transition inline-flex items-center">
                                    <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                                </button>`}
                            </td>
                        </tr>`;
                    }
                }
                desktopHtml += `</tbody></table></div></div>`;
            }

            const remaining = totalMatched - slice.length;
            const loadMoreHtml = remaining > 0
                ? `<div class="pt-4 flex justify-center">
                    <button type="button" onclick="showMoreTracks()"
                        class="px-5 py-2.5 rounded-xl bg-[#111827] hover:bg-slate-800 border border-slate-800 text-xs font-medium text-blue-300 transition">
                        Afficher plus (${remaining} piste(s) restante(s))
                    </button>
                   </div>`
                : "";

            container.innerHTML = mobileHtml + desktopHtml + loadMoreHtml;
            renderIcons(container);

        // ==================== ONGLET ALBUMS ====================
        } else if (CURRENT_VIEW === "albums") {
            const counts = data.album_counts || {};
            const multiCoverTotal = Number(counts.multi_cover) || 0;
            const multiTrackTotal = Number(counts.multi_track) || 0;
            const multiAlbumArtistTotal = Number(counts.multi_album_artist) || 0;

            const mcBtn = document.getElementById("btn-album-multi-cover");
            const mtBtn = document.getElementById("btn-album-multi-track");
            const maBtn = document.getElementById("btn-album-multi-album-artist");
            if (mcBtn) mcBtn.disabled = multiCoverTotal === 0 && !ALBUM_MULTI_COVER_ONLY;
            if (mtBtn) mtBtn.disabled = multiTrackTotal === 0 && !ALBUM_MULTI_TRACK_ONLY;
            if (maBtn) maBtn.disabled = multiAlbumArtistTotal === 0 && !ALBUM_MULTI_ALBUM_ARTIST_ONLY;

            const multiCountEl = document.getElementById("album-multi-cover-count");
            if (multiCountEl) multiCountEl.textContent = multiCoverTotal;
            const multiTrackEl = document.getElementById("album-multi-track-count");
            if (multiTrackEl) multiTrackEl.textContent = multiTrackTotal;
            const multiAlbumArtistEl = document.getElementById("album-multi-album-artist-count");
            if (multiAlbumArtistEl) multiAlbumArtistEl.textContent = multiAlbumArtistTotal;

            const shownAlbums = Array.isArray(data.items) ? data.items : [];
            ALBUMS_VIEW_LIST = shownAlbums;
            const totalMatched = LIBRARY_TOTAL_MATCHED;

            updateLibraryTabVisuals(totalMatched);
            const hasLocalAlbumFilter = Boolean(rawSearch || ALBUM_MULTI_COVER_ONLY || ALBUM_MULTI_TRACK_ONLY || ALBUM_MULTI_ALBUM_ARTIST_ONLY);
            updateEditMassButtonStyle("btn-edit-filtered-albums", hasLocalAlbumFilter);

            const editAllAlbumsBtn = document.getElementById("btn-edit-filtered-albums");
            const editAllAlbumsLabel = document.getElementById("btn-edit-filtered-albums-label");
            if (editAllAlbumsBtn && editAllAlbumsLabel) {
                editAllAlbumsBtn.disabled = totalMatched === 0;
                editAllAlbumsLabel.textContent = totalMatched === 1
                    ? "Éditer l'album (1)"
                    : `Éditer (${totalMatched})`;
            }

            if (totalMatched === 0) {
                container.innerHTML = `<p class="text-sm text-slate-400 py-10 text-center">Aucun album ne correspond à ces critères.</p>`;
                return;
            }

            const cards = shownAlbums.map((a, idx) => {
                const multiCoverBadge = a.coverCount > 1
                    ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30">${a.coverCount} pochettes</span>`
                    : "";
                const multiAlbumArtistBadge = a.albumArtistCount > 1
                    ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-500/15 text-purple-300 border border-purple-500/30">${a.albumArtistCount} artistes</span>`
                    : "";
                const canEditArtist = isKnownArtistName(a.artist);
                const artistPayload = canEditArtist ? JSON.stringify(a.artist).replace(/'/g, "&#39;") : "";

                return `
                <div onclick="openAlbumModal(${idx})"
                    class="card-panel rounded-xl p-3 flex items-center gap-3 cursor-pointer hover:border-blue-500/45 active:bg-slate-800/40 transition">
                    ${a.hasCover
                        ? renderCoverThumb(
                            a.sampleId,
                            a.sampleCoverHash,
                            "w-14 h-14 rounded-lg border border-slate-700 hover:border-blue-400 cursor-zoom-in transition",
                            `onclick="event.stopPropagation(); openCoverLightbox(${a.sampleId})"`
                        )
                        : `<div class="w-14 h-14 rounded-lg bg-red-500/10 border border-dashed border-red-500/30 text-red-400 flex items-center justify-center shrink-0"><i data-lucide="image-off" class="w-5 h-5"></i></div>`}
                    <div class="min-w-0 flex-1">
                        <div class="font-semibold text-white text-sm truncate">${escapeHtml(a.album)}</div>
                        <div class="text-xs text-slate-400 truncate">${escapeHtml(a.artist)}</div>
                        <div class="flex flex-wrap items-center gap-1.5 mt-1">
                            <span class="text-[11px] text-blue-400">${a.trackCount} piste(s)</span>
                            ${_renderGroupSummaryPill(a.bitrateSummary)}
                            ${multiCoverBadge}
                            ${multiAlbumArtistBadge}
                        </div>
                    </div>
                    <div class="flex items-center gap-1 shrink-0">
                        ${canEditArtist ? `<button type="button" onclick='event.stopPropagation(); openArtistModalByName(${artistPayload})' title="Éditer la fiche de l'artiste (${escapeHtml(a.artist)})"
                            class="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/80 transition">
                            <i data-lucide="mic-2" class="w-3.5 h-3.5"></i>
                        </button>` : ""}
                        <button type="button" onclick="event.stopPropagation(); filterByAlbum(${idx})" title="Afficher les pistes de cet album"
                            class="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/80 transition">
                            <i data-lucide="list-filter" class="w-3.5 h-3.5"></i>
                        </button>
                    </div>
                </div>`;
            }).join("");

            const remainingAlbums = totalMatched - shownAlbums.length;
            const moreAlbumsHtml = remainingAlbums > 0
                ? `<div class="pt-4 flex justify-center">
                    <button type="button" onclick="showMoreCards()"
                        class="px-5 py-2.5 rounded-xl bg-[#111827] hover:bg-slate-800 border border-slate-800 text-xs font-medium text-blue-300 transition">
                        Afficher plus (${remainingAlbums} album(s) restant(s))
                    </button>
                   </div>`
                : "";
            container.innerHTML = `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-3.5">${cards}</div>${moreAlbumsHtml}`;
            renderIcons(container);

        // ==================== ONGLET ARTISTES ====================
        } else if (CURRENT_VIEW === "artists") {
            const artistCounts = data.artist_counts || {};
            const noPhotoTotal = Number(artistCounts.no_photo) || 0;
            const noPhotoCountEl = document.getElementById("artist-no-photo-count");
            if (noPhotoCountEl) noPhotoCountEl.textContent = noPhotoTotal;
            const noPhotoBtn = document.getElementById("btn-artist-no-photo");
            if (noPhotoBtn) noPhotoBtn.disabled = noPhotoTotal === 0 && !ARTIST_NO_PHOTO_ONLY;

            const shownArtists = Array.isArray(data.items) ? data.items : [];
            ARTISTS_VIEW_LIST = shownArtists;
            const totalMatched = LIBRARY_TOTAL_MATCHED;

            updateLibraryTabVisuals(totalMatched);

            if (totalMatched === 0) {
                container.innerHTML = `<p class="text-sm text-slate-400 py-10 text-center">Aucun artiste ne correspond à ces critères.</p>`;
                return;
            }

            const cards = shownArtists.map((item, idx) => {
                const photoInfo = ARTIST_PHOTOS_MAP[item.name];
                const hasPhoto = Boolean(item.hasPhoto || (photoInfo && photoInfo.has_photo));
                const avatarHtml = hasPhoto
                    ? `<img loading="lazy" decoding="async" onclick='event.stopPropagation(); openArtistLightbox(${JSON.stringify(item.name).replace(/'/g, "&#39;")})'
                         src="/api/artists/photo?artist=${encodeURIComponent(item.name)}&thumb=1&ts=${COVER_CACHE_TS}"
                         title="Agrandir la photo"
                         class="w-12 h-12 rounded-full object-cover border border-slate-700 hover:border-blue-400 cursor-zoom-in transition shrink-0">`
                    : `<div class="w-12 h-12 rounded-full bg-blue-500/10 border border-dashed border-blue-500/30 text-blue-400 flex items-center justify-center shrink-0">
                         <i data-lucide="mic-2" class="w-5 h-5"></i>
                       </div>`;

                const filterBtnPayload = JSON.stringify(item.name).replace(/'/g, "&#39;");
                return `
                <div onclick="openArtistModal(${idx})"
                    class="card-panel rounded-xl p-3 sm:p-3.5 flex items-center justify-between gap-3 cursor-pointer hover:border-blue-500/45 active:bg-slate-800/40 transition">
                    <div class="flex items-center gap-3 min-w-0 flex-1">
                        ${avatarHtml}
                        <div class="min-w-0 flex-1">
                            <div class="font-semibold text-white text-sm truncate">${escapeHtml(item.name)}</div>
                            <div class="text-[11px] text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                                <span>${item.count} piste(s)</span>
                                ${item.albumCount ? `<span>• ${item.albumCount} album(s)</span>` : ""}
                                ${_renderGroupSummaryPill(item.bitrateSummary)}
                            </div>
                        </div>
                    </div>
                    <div class="flex items-center gap-1 shrink-0">
                        <button type="button" onclick='event.stopPropagation(); filterByValue(${filterBtnPayload})' title="Afficher les pistes de cet artiste"
                            class="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/80 transition">
                            <i data-lucide="list-filter" class="w-3.5 h-3.5"></i>
                        </button>
                    </div>
                </div>`;
            }).join("");

            const remainingArtists = totalMatched - shownArtists.length;
            const moreArtistsHtml = remainingArtists > 0
                ? `<div class="pt-4 flex justify-center">
                    <button type="button" onclick="showMoreCards()"
                        class="px-5 py-2.5 rounded-xl bg-[#111827] hover:bg-slate-800 border border-slate-800 text-xs font-medium text-blue-300 transition">
                        Afficher plus (${remainingArtists} artiste(s) restant(s))
                    </button>
                   </div>`
                : "";
            container.innerHTML = `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-3.5">${cards}</div>${moreArtistsHtml}`;
            renderIcons(container);
        }
    } catch (err) {
        const isVoluntaryAbort = !timedOut && (
            controller.signal.aborted ||
            err?.name === "AbortError" ||
            String(err?.message || "").toLowerCase().includes("aborted")
        );
        if (isVoluntaryAbort) return;
        console.error("Erreur renderLibrary:", err);
        if (reqSeq === LIBRARY_REQ_SEQ && !silent) {
            showErrorToast(
                timedOut ? "Délai dépassé (12s)" : "Erreur réseau bibliothèque",
                "La connexion au serveur a expiré. Clique sur Réessayer."
            );
            if (!container.innerHTML.trim() || container.querySelector("[data-initial-loader]")) {
                container.innerHTML = `<div class="py-10 text-center space-y-3"><p class="text-sm text-amber-300">Le serveur met trop de temps à répondre.</p><button type="button" onclick="renderLibrary()" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold">Réessayer</button></div>`;
            }
        }
    } finally {
        clearTimeout(fetchTimeoutId);
        if (reqSeq === LIBRARY_REQ_SEQ) {
            LIBRARY_LOADING = false;
            setLibrarySearchLoading(false);
        }
    }
}

async function saveInlineTrack(trackId, prefix = "d") {
    if (applyInlineReadonlyState(trackId, prefix)) return;

    if (!trackId) return;
    const existingTrack = ALL_TRACKS.find(x => x.id === Number(trackId)) || TRACKS_VIEW_LIST.find(x => x.id === Number(trackId));
    const track_number = document.getElementById(`${prefix}-inline-track-${trackId}`).value;
    const title = document.getElementById(`${prefix}-inline-title-${trackId}`).value;
    const artist = document.getElementById(`${prefix}-inline-artist-${trackId}`).value;
    const album = document.getElementById(`${prefix}-inline-album-${trackId}`).value;
    const yearEl = document.getElementById(`${prefix}-inline-year-${trackId}`);
    const year = yearEl ? yearEl.value : (existingTrack?.year || "");

    setButtonLoading(`${prefix}-inline-save-btn-${trackId}`, true);
    let res;
    try {
        res = await apiFetch(`/api/tracks/${trackId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                track_number,
                title,
                artist,
                album,
                year,
                filepath: existingTrack?.filepath || null,
            }),
        });
    } finally {
        setButtonLoading(`${prefix}-inline-save-btn-${trackId}`, false);
    }
    if (res.ok) {
        closeTagAutocomplete();
        const updated = await res.json();
        EDITING_TRACK_ID = null;
        const effectiveId = updated?.track?.id || Number(trackId);
        applyTrackUpdatesFromApi(updated);
        await Promise.all([updateMissingCounters(), renderLibrary()]);
        const row = document.getElementById(`${prefix}-row-${effectiveId}`);
        if (row) {
            row.classList.add("bg-emerald-950/40");
            setTimeout(() => row.classList.remove("bg-emerald-950/40"), 900);
        }
    } else {
        const err = await res.json().catch(() => ({}));
        showErrorToast("Échec de la modification", err.detail || res.statusText || "Élément introuvable");
        if (res.status === 404) {
            EDITING_TRACK_ID = null;
            await loadTracks();
        }
    }
}