// --- RECHERCHE PROVIDERS MULTI-VUES INDÉPENDANTES & STAGING AUDIO YT-DLP ---

let ACTIVE_STAGE_JOB_ID = null;
let PROVIDER_RESULTS = [];
let PROVIDER_RESULTS_GENRE_SCOPE_LABEL = "";
let PROVIDER_SEARCH_CONTEXT = "track"; // vue active : "track" | "fingerprint" | "ytdlp" | "album" | "track_cover" | "year" | "genre" | "track_num" | "lyrics"
let LYRICS_RESULTS = [];
let STAGE_REQ_SEQ = 0;
let MODAL_SEARCH_SESSION_EPOCH = 0;

const MODAL_SEARCH_VIEW_BUTTONS = {
    track: "btn-search-providers",
    fingerprint: "btn-search-fingerprint",
    ytdlp: "btn-search-ytdlp",
    track_cover: "btn-search-track-cover",
    album: "btn-search-album-providers",
    year: "btn-search-year",
    genre: "btn-search-genre",
    track_num: "btn-search-track-num",
    lyrics: "btn-search-lyrics-providers",
};

function setSearchTriggerBusy(btnId, busy) {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    if (busy) {
        if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
        if (!btn.querySelector("svg.animate-spin")) {
            btn.insertAdjacentHTML("afterbegin", `${SPINNER_SVG} `);
        }
    } else if (btn.dataset.origHtml) {
        btn.innerHTML = btn.dataset.origHtml;
        delete btn.dataset.origHtml;
        renderIcons(btn);
        if (btnId === "btn-search-ytdlp" && typeof updateYtdlpCookiesBadge === "function") {
            updateYtdlpCookiesBadge();
        }
    }
}

const MODAL_SEARCH_ORDER = [
    "track",
    "fingerprint",
    "ytdlp",
    "track_cover",
    "album",
    "year",
    "genre",
    "track_num",
    "lyrics",
];

let MODAL_SEARCH_PANES = {};

function _createEmptySearchPanes() {
    const panes = {};
    for (const key of MODAL_SEARCH_ORDER) {
        panes[key] = {
            loaded: false,
            loading: false,
            seq: 0,
            results: [],
            errorHtml: "",
            scopeLabel: "",
            progressMsg: "",
            progressStep: 0,
            progressTotal: 0,
        };
    }
    return panes;
}

MODAL_SEARCH_PANES = _createEmptySearchPanes();

function _getPane(key) {
    if (!MODAL_SEARCH_PANES[key]) {
        MODAL_SEARCH_PANES = _createEmptySearchPanes();
    }
    return MODAL_SEARCH_PANES[key];
}

function isModalSearchViewActive(viewKey) {
    return (
        PROVIDER_SEARCH_CONTEXT === viewKey &&
        !document.getElementById("provider-results-box")?.classList.contains("hidden")
    );
}

function resetProviderResultsState() {
    MODAL_SEARCH_SESSION_EPOCH++;
    STAGE_REQ_SEQ++;
    MODAL_SEARCH_PANES = _createEmptySearchPanes();
    PROVIDER_RESULTS = [];
    LYRICS_RESULTS = [];
    YTDLP_RESULTS = [];
    PROVIDER_RESULTS_GENRE_SCOPE_LABEL = "";
    PROVIDER_SEARCH_CONTEXT = "track";

    const box = document.getElementById("provider-results-box");
    const titleEl = document.getElementById("provider-results-title");
    const hintEl = document.getElementById("provider-results-hint");
    const listEl = document.getElementById("provider-results-list");
    if (box) box.classList.add("hidden");
    if (titleEl) titleEl.textContent = "Correspondances trouvées";
    if (hintEl) {
        hintEl.textContent = "";
        hintEl.classList.add("hidden");
    }
    if (listEl) listEl.innerHTML = "";

    Object.values(MODAL_SEARCH_VIEW_BUTTONS).forEach(btnId => {
        setSearchTriggerBusy(btnId, false);
        setButtonLoading(btnId, false);
        document.getElementById(btnId)?.classList.remove("ring-2", "ring-blue-400/60");
    });
    setButtonLoading("btn-search-album-tracklist", false);
    setButtonLoading("btn-refresh-provider-view", false);
}

function prepareProviderResultsHeader(titleText, hintText = "") {
    const titleEl = document.getElementById("provider-results-title");
    const hintEl = document.getElementById("provider-results-hint");
    if (titleEl) titleEl.textContent = titleText || "Correspondances trouvées";
    if (hintEl) {
        hintEl.textContent = hintText || "";
        hintEl.classList.toggle("hidden", !hintText);
    }
}

function renderModalSearchTabs() {
    const refreshBtn = document.getElementById("btn-refresh-provider-view");
    const boxVisible = !document.getElementById("provider-results-box")?.classList.contains("hidden");
    const activePane = _getPane(PROVIDER_SEARCH_CONTEXT);

    if (refreshBtn) {
        refreshBtn.disabled = Boolean(activePane?.loading);
        refreshBtn.classList.toggle("opacity-55", Boolean(activePane?.loading));
        refreshBtn.classList.toggle("cursor-wait", Boolean(activePane?.loading));
    }

    for (const [viewKey, btnId] of Object.entries(MODAL_SEARCH_VIEW_BUTTONS)) {
        const btn = document.getElementById(btnId);
        if (!btn) continue;
        const isCurrent = boxVisible && PROVIDER_SEARCH_CONTEXT === viewKey;
        btn.classList.toggle("ring-2", isCurrent);
        btn.classList.toggle("ring-blue-400/60", isCurrent);
    }
}

function switchModalSearchView(viewKey) {
    const pane = _getPane(viewKey);
    if (!pane) return;
    PROVIDER_SEARCH_CONTEXT = viewKey;
    document.getElementById("provider-results-box")?.classList.remove("hidden");
    renderActiveModalSearchPane();
}

function refreshActiveModalSearchView() {
    switch (PROVIDER_SEARCH_CONTEXT) {
        case "track":
            return searchProviders(true);
        case "fingerprint":
            return searchByFingerprint(true);
        case "ytdlp":
            return searchYtdlpSources(true);
        case "album":
            return searchAlbumProviders(true);
        case "track_cover":
            return searchTrackCoverProviders(true);
        case "year":
            return searchYearProviders(true);
        case "genre":
            return searchGenreProviders(true);
        case "track_num":
            return searchTrackNumberProviders(true);
        case "lyrics":
            return searchLyricsProviders(true);
        default:
            return;
    }
}

function _computeHeaderForContext(viewKey) {
    const pane = _getPane(viewKey);
    const trackId = Number(document.getElementById("modal-track-id")?.value || 0);
    const localTrack = findLocalTrackById(trackId);

    if (viewKey === "ytdlp") {
        const hint = localTrack
            ? `Actuel : ${Math.max(0, Math.round(Number(localTrack.bitrate) || 0))} kbps${extractAudioFormat(localTrack) ? " " + extractAudioFormat(localTrack) : ""} • ${formatDuration(localTrack.duration || 0)}`
            : "";
        return { title: "Sources audio disponibles", hint };
    }
    if (viewKey === "lyrics") {
        const cnt = (pane.results || []).length;
        return {
            title: "Paroles trouvées (LRCLIB, NetEase, Lyrics.ovh)",
            hint: (!pane.loading && cnt > 0) ? `${cnt} ${cnt > 1 ? "sources" : "source"}` : "",
        };
    }
    if (viewKey === "year") {
        const curYear = (document.getElementById("modal-year")?.value || "").trim();
        return {
            title: "Dates de sortie (du plus ancien au plus récent)",
            hint: curYear && curYear !== "0000" ? `Année actuelle : ${curYear}` : "Année actuelle : aucune",
        };
    }
    if (viewKey === "genre") {
        const curGenre = (document.getElementById("modal-genre")?.value || "").trim();
        return {
            title: pane.scopeLabel || "Genres trouvés",
            hint: curGenre ? `Genre actuel : ${curGenre}` : "Genre actuel : aucun",
        };
    }
    if (viewKey === "track_num") {
        const curNum = (document.getElementById("modal-track-num")?.value || "").trim();
        return {
            title: "Numéros de piste proposés (par album)",
            hint: curNum && curNum !== "0" ? `Piste actuelle : #${curNum}` : "Piste actuelle : aucune",
        };
    }
    if (viewKey === "album" || viewKey === "track_cover") {
        let curDim = "";
        if (MODAL_MODE === "album") {
            curDim = ALBUM_COVER_VARIANTS.length > 0 ? formatDimensions(ALBUM_COVER_VARIANTS[0].dimensions) : "";
        } else {
            const isRemoved = document.getElementById("modal-remove-cover")?.value === "1";
            curDim = (localTrack && localTrack.has_cover && !isRemoved) ? formatDimensions(localTrack.cover_dimensions) : "";
        }
        return {
            title: "Pochettes trouvées",
            hint: curDim ? `Pochette actuelle : ${curDim}` : "Pochette actuelle : aucune",
        };
    }
    if (viewKey === "fingerprint") {
        return { title: "Correspondances AcoustID (empreinte audio)", hint: "" };
    }
    return { title: "Correspondances trouvées", hint: "" };
}

function renderActiveModalSearchPane() {
    const viewKey = PROVIDER_SEARCH_CONTEXT;
    const pane = _getPane(viewKey);
    const box = document.getElementById("provider-results-box");
    const list = document.getElementById("provider-results-list");
    if (!box || !list) return;

    box.classList.remove("hidden");
    renderModalSearchTabs();

    const { title, hint } = _computeHeaderForContext(viewKey);
    prepareProviderResultsHeader(title, hint);

    if (pane.loading) {
        if (viewKey === "ytdlp") {
            const pct = pane.progressTotal > 0
                ? Math.min(95, Math.max(12, Math.round(((pane.progressStep || 1) / pane.progressTotal) * 100)))
                : 12;
            const msg = pane.progressMsg || "Initialisation de la recherche YouTube Music...";
            list.innerHTML = `
                <div class="py-4 px-1 space-y-2">
                    <div class="flex items-center gap-2 text-xs text-emerald-300">
                        ${SPINNER_SVG}
                        <span id="ytdlp-search-step-msg" class="truncate">${escapeHtml(msg)}</span>
                    </div>
                    <div class="w-full h-1 rounded-full bg-slate-800 overflow-hidden">
                        <div id="ytdlp-search-step-bar" class="h-full bg-emerald-500 transition-all duration-300" style="width: ${pct}%"></div>
                    </div>
                </div>`;
        } else {
            const colorMap = {
                fingerprint: "text-purple-300",
                year: "text-sky-300",
                genre: "text-violet-300",
                track_num: "text-emerald-300",
                lyrics: "text-cyan-300",
            };
            const colorCls = colorMap[viewKey] || "text-blue-400";
            list.innerHTML = `<div class="py-4 flex items-center gap-2 text-xs ${colorCls}">${SPINNER_SVG} <span>${escapeHtml(pane.progressMsg || "Recherche en cours...")}</span></div>`;
        }
        return;
    }

    if (pane.errorHtml) {
        list.innerHTML = pane.errorHtml;
        renderIcons(list);
        return;
    }

    if (viewKey === "ytdlp") {
        const trackId = Number(document.getElementById("modal-track-id")?.value || 0);
        const localTrack = findLocalTrackById(trackId);
        renderYtdlpResults(pane.results || [], localTrack);
        return;
    }

    if (viewKey === "lyrics") {
        renderLyricsProviderResults(pane.results || []);
        return;
    }

    PROVIDER_RESULTS_GENRE_SCOPE_LABEL = pane.scopeLabel || "";
    renderProviderResults(pane.results || [], true);
}

function findLocalTrackById(trackId) {
    const id = Number(trackId || 0);
    if (!id) return null;
    return TRACKS_VIEW_LIST.find(x => x.id === id)
        || ALL_TRACKS.find(x => x.id === id)
        || null;
}

function getProxiedProviderImageUrl(url) {
    return `/api/tracks/proxy-image?url=${encodeURIComponent(url)}&token=${encodeURIComponent(TOKEN)}`;
}

function onProviderThumbError(imgEl, idx) {
    const rawUrl = PROVIDER_RESULTS[idx]?.cover_url || "";
    if (!imgEl.dataset.proxied && /^https?:\/\//i.test(rawUrl)) {
        imgEl.dataset.proxied = "1";
        imgEl.src = getProxiedProviderImageUrl(rawUrl);
        return;
    }
    if (PROVIDER_RESULTS[idx]) {
        PROVIDER_RESULTS[idx].cover_url = "";
        PROVIDER_RESULTS[idx].cover_dimensions = "";
        PROVIDER_RESULTS[idx]._coverArea = 0;
    }
    const card = imgEl.closest(".card-sub");
    const isCoverOnlySearch = PROVIDER_SEARCH_CONTEXT === "track_cover" || PROVIDER_SEARCH_CONTEXT === "album";

    if (isCoverOnlySearch) {
        if (card) card.remove();
        const activePane = _getPane(PROVIDER_SEARCH_CONTEXT);
        activePane.results = PROVIDER_RESULTS.filter(r => r && r.cover_url);
        renderModalSearchTabs();
        const list = document.getElementById("provider-results-list");
        if (list && !list.querySelector("[data-provider-idx]")) {
            list.innerHTML = `<p class="text-xs text-slate-400">Aucune pochette valide trouvée.</p>`;
        }
        return;
    }

    const badge = card ? card.querySelector("[data-provider-dim-badge]") : null;
    if (badge) badge.classList.add("hidden");

    const placeholder = document.createElement("div");
    placeholder.className = "w-12 h-12 rounded-lg bg-slate-800 flex items-center justify-center text-slate-600 shrink-0";
    placeholder.innerHTML = `<i data-lucide="image-off" class="w-4 h-4"></i>`;
    imgEl.replaceWith(placeholder);
    lucide.createIcons();
    reorderProviderResultsByScoreAndSize();
}

function reorderProviderResultsByScoreAndSize() {
    if (PROVIDER_SEARCH_CONTEXT === "year" || PROVIDER_SEARCH_CONTEXT === "genre" || PROVIDER_SEARCH_CONTEXT === "track_num") return;
    const list = document.getElementById("provider-results-list");
    if (!list) return;
    const cards = [...list.querySelectorAll("[data-provider-idx]")];
    if (cards.length < 2) return;

    cards.sort((a, b) => {
        const idxA = Number(a.dataset.providerIdx);
        const idxB = Number(b.dataset.providerIdx);
        const itemA = PROVIDER_RESULTS[idxA] || {};
        const itemB = PROVIDER_RESULTS[idxB] || {};
        const scoreDiff = (Number(itemB.score) || 0) - (Number(itemA.score) || 0);
        if (scoreDiff !== 0) return scoreDiff;

        const areaA = Number(itemA._coverArea) || (itemA.cover_url ? 1 : 0);
        const areaB = Number(itemB._coverArea) || (itemB.cover_url ? 1 : 0);
        if (areaB !== areaA) return areaB - areaA;

        return idxA - idxB;
    });

    cards.forEach(card => list.appendChild(card));
}

function onProviderThumbLoad(imgEl, idx) {
    const w = imgEl.naturalWidth || 0;
    const h = imgEl.naturalHeight || 0;
    if (w < 50 || h < 50) {
        onProviderThumbError(imgEl, idx);
        return;
    }
    const dimStr = `${w}×${h}`;
    if (PROVIDER_RESULTS[idx]) {
        PROVIDER_RESULTS[idx].cover_dimensions = dimStr;
        PROVIDER_RESULTS[idx]._coverArea = w * h;
    }
    const card = imgEl.closest(".card-sub");
    const badge = card ? card.querySelector("[data-provider-dim-badge]") : null;
    if (badge) {
        const minSide = Math.min(w, h);
        const colorClasses = minSide >= 800
            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
            : (minSide >= 500
                ? "bg-blue-500/15 text-blue-300 border-blue-500/30"
                : "bg-amber-500/15 text-amber-300 border-amber-500/30");
        badge.textContent = dimStr;
        badge.title = `Définition de la pochette : ${dimStr} px`;
        badge.className = `px-1.5 py-0.5 rounded text-[10px] font-mono border ${colorClasses}`;
    }
    reorderProviderResultsByScoreAndSize();
}

function _filterAndSortProviderResultsForContext(viewKey, results) {
    let filteredResults = Array.isArray(results) ? [...results] : [];
    if (viewKey === "year") {
        filteredResults = filteredResults.filter(
            r => r && r.year && /^\d{4}$/.test(String(r.year).trim()) && String(r.year).trim() !== "0000"
        );
        const relevantYearResults = filteredResults.filter(r => {
            const rawScore = r.is_compilation ? (Number(r.score) || 0) * 2.5 : (Number(r.score) || 0);
            return rawScore >= 50;
        });
        if (relevantYearResults.length > 0) {
            filteredResults = relevantYearResults;
        }
        return filteredResults.sort((a, b) => {
            const yearDiff = Number(a.year) - Number(b.year);
            if (yearDiff !== 0) return yearDiff;
            const compDiff = (a.is_compilation ? 1 : 0) - (b.is_compilation ? 1 : 0);
            if (compDiff !== 0) return compDiff;
            return (Number(b.score) || 0) - (Number(a.score) || 0);
        });
    }
    if (viewKey === "genre") {
        filteredResults = filteredResults.filter(r => {
            const g = String(r?.genre || "").trim();
            return g && !["unknown", "inconnu", "genre inconnu", "n/a"].includes(g.toLowerCase());
        });
        return filteredResults.sort((a, b) => {
            const compDiff = (a.is_compilation ? 1 : 0) - (b.is_compilation ? 1 : 0);
            if (compDiff !== 0) return compDiff;
            return (Number(b.score) || 0) - (Number(a.score) || 0);
        });
    }
    if (viewKey === "track_num") {
        filteredResults = filteredResults.filter(r => parseTrackNumInt(r?.track_number) !== null);
        return filteredResults.sort((a, b) => {
            const compDiff = (a.is_compilation ? 1 : 0) - (b.is_compilation ? 1 : 0);
            if (compDiff !== 0) return compDiff;
            return (Number(b.score) || 0) - (Number(a.score) || 0);
        });
    }
    if (viewKey === "track_cover" || viewKey === "album") {
        filteredResults = filteredResults.filter(r => r && r.cover_url && String(r.cover_url).trim() !== "");
    }
    return filteredResults.sort((a, b) => {
        const scoreDiff = (Number(b.score) || 0) - (Number(a.score) || 0);
        if (scoreDiff !== 0) return scoreDiff;
        const areaA = parseDimArea(a.cover_dimensions || "") || (a.cover_url ? 1 : 0);
        const areaB = parseDimArea(b.cover_dimensions || "") || (b.cover_url ? 1 : 0);
        return areaB - areaA;
    });
}

function renderProviderResults(results, alreadySorted = false) {
    const isYearOnlySearch = PROVIDER_SEARCH_CONTEXT === "year";
    const isGenreOnlySearch = PROVIDER_SEARCH_CONTEXT === "genre";
    const isTrackNumOnlySearch = PROVIDER_SEARCH_CONTEXT === "track_num";
    const isCoverOnlySearch = PROVIDER_SEARCH_CONTEXT === "track_cover" || PROVIDER_SEARCH_CONTEXT === "album";

    const { title, hint } = _computeHeaderForContext(PROVIDER_SEARCH_CONTEXT);
    prepareProviderResultsHeader(title, hint);
    renderModalSearchTabs();

    PROVIDER_RESULTS = alreadySorted
        ? (results || [])
        : _filterAndSortProviderResultsForContext(PROVIDER_SEARCH_CONTEXT, results);

    const list = document.getElementById("provider-results-list");
    if (!list) return;
    if (!PROVIDER_RESULTS.length) {
        const emptyMsg = isYearOnlySearch
            ? "Aucune année de sortie trouvée."
            : (isTrackNumOnlySearch
                ? "Aucun numéro de piste correspondant trouvé dans les albums."
                : (isCoverOnlySearch ? "Aucune pochette valide trouvée." : "Aucune correspondance trouvée."));
        list.innerHTML = `<p class="text-xs text-slate-400">${emptyMsg}</p>`;
        return;
    }

    const showPartialTagBtn =
        PROVIDER_SEARCH_CONTEXT === "year" ||
        PROVIDER_SEARCH_CONTEXT === "genre" ||
        PROVIDER_SEARCH_CONTEXT === "track_num" ||
        PROVIDER_SEARCH_CONTEXT === "track_cover";

    list.innerHTML = PROVIDER_RESULTS.map((r, idx) => {
        const yearBadgeHtml = isYearOnlySearch && r.year
            ? `<span class="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-sky-500/20 text-sky-300 border border-sky-500/30">${escapeHtml(r.year)}</span>`
            : "";
        const genreBadgeHtml = isGenreOnlySearch && r.genre
            ? `<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-violet-500/20 text-violet-300 border border-violet-500/30">${escapeHtml(r.genre)}</span>`
            : "";
        const trackNumBadgeHtml = (isTrackNumOnlySearch && r.track_number)
            ? `<span class="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/35">#${escapeHtml(r.track_number)}${r.track_count ? `/${escapeHtml(String(r.track_count))}` : ""}</span>`
            : (((PROVIDER_SEARCH_CONTEXT === "track" || PROVIDER_SEARCH_CONTEXT === "fingerprint") && MODAL_MODE !== "album" && r.track_number)
                ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/30" title="${escapeHtml((typeof window.t === "function" ? window.t : (x) => x)("Numéro de piste"))}">#${escapeHtml(r.track_number)}</span>`
                : "");

        const tagSummaryParts = [
            r.artist,
            r._isAlbumResult ? "" : r.title,
            r.album,
            r.track_number ? `#${r.track_number}` : "",
            r.year,
            r.genre,
        ].filter(Boolean);
        const tagBtnHtml = (showPartialTagBtn && tagSummaryParts.length > 0)
            ? `<button type="button" onclick="applyProviderTagsOnly(${idx}, this)"
                title="Récupérer les tags (${escapeHtml(tagSummaryParts.join(" • "))})"
                class="p-2 sm:py-1.5 sm:px-2.5 rounded-lg bg-blue-600/20 hover:bg-blue-600 text-blue-300 hover:text-white border border-blue-500/30 transition inline-flex items-center justify-center shrink-0">
                <i data-lucide="tag" class="w-3.5 h-3.5"></i>
               </button>`
            : "";

        let mainBtnInner = `<span>Appliquer</span>`;
        if (PROVIDER_SEARCH_CONTEXT === "year") {
            mainBtnInner = `<i data-lucide="calendar" class="w-3.5 h-3.5"></i> <span>Dater</span>`;
        } else if (PROVIDER_SEARCH_CONTEXT === "genre") {
            mainBtnInner = `<i data-lucide="tag" class="w-3.5 h-3.5"></i> <span>Genre</span>`;
        } else if (PROVIDER_SEARCH_CONTEXT === "track_num") {
            mainBtnInner = `<i data-lucide="list-ordered" class="w-3.5 h-3.5"></i> <span>Numéroter</span>`;
        } else if (PROVIDER_SEARCH_CONTEXT === "track_cover") {
            mainBtnInner = `<i data-lucide="image" class="w-3.5 h-3.5"></i> <span>Illustrer</span>`;
        }

        const isAlbumRow = Boolean(
            !isTrackNumOnlySearch && (
                r._isAlbumResult ||
                MODAL_MODE === "album" ||
                (r.album && (!r.title || r.title.trim().toLowerCase() === r.album.trim().toLowerCase()))
            )
        );
        const validYear = (r.year && r.year !== "0000") ? r.year : "";
        const primaryLine = isAlbumRow
            ? (r.album || r.title || "")
            : [r.title, r.artist].filter(Boolean).join(" — ");
        const trackCountHint = (isTrackNumOnlySearch && r.track_count) ? ` • ${r.track_count} pistes` : "";
        const secondaryLine = isAlbumRow
            ? `${r.artist || ""}${validYear ? `${r.artist ? " " : ""}(${validYear})` : ""}${r.genre ? ` • ${r.genre}` : ""}`
            : `${r.album || ""}${validYear ? `${r.album ? " " : ""}(${validYear})` : ""}${trackCountHint}${r.genre ? ` • ${r.genre}` : ""}`;

        const acoustIdDurBadge = (() => {
            if ((r.provider !== "AcoustID" && PROVIDER_SEARCH_CONTEXT !== "fingerprint" && PROVIDER_SEARCH_CONTEXT !== "track") || MODAL_MODE === "album") return "";
            const dSec = Number(r.duration || 0);
            if (!(dSec > 0)) return "";
            const trFn = typeof window.t === "function" ? window.t : (x) => x;
            const tipKey = r.provider === "AcoustID" ? "Durée AcoustID" : "Durée";
            const durText = `<span class="text-[10px] font-mono text-slate-300" title="${escapeHtml(trFn(tipKey))}">${escapeHtml(formatDuration(dSec))}</span>`;
            const deltaPill = formatDurationDeltaPill(r.duration_diff);
            return `<span class="inline-flex items-center gap-1 shrink-0">${durText}${deltaPill}</span>`;
        })();

        const cachedDimBadge = r.cover_dimensions
            ? (() => {
                const m = String(r.cover_dimensions).match(/(\d+)\s*[x×]\s*(\d+)/i);
                const minSide = m ? Math.min(Number(m[1]), Number(m[2])) : 0;
                const cls = minSide >= 800
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                    : (minSide >= 500
                        ? "bg-blue-500/15 text-blue-300 border-blue-500/30"
                        : "bg-amber-500/15 text-amber-300 border-amber-500/30");
                return `<span data-provider-dim-badge class="px-1.5 py-0.5 rounded text-[10px] font-mono border ${cls}" title="Définition de la pochette : ${escapeHtml(r.cover_dimensions)} px">${escapeHtml(r.cover_dimensions)}</span>`;
            })()
            : `<span data-provider-dim-badge class="hidden"></span>`;

        return `
        <div data-provider-idx="${idx}" class="card-sub rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div class="flex items-center gap-3 min-w-0">
                ${r.cover_url
                    ? `<img src="${escapeHtml(r.cover_url)}" referrerpolicy="no-referrer" onload="onProviderThumbLoad(this, ${idx})" onerror="onProviderThumbError(this, ${idx})" class="w-12 h-12 rounded-lg object-contain bg-slate-900 border border-slate-700 shrink-0">`
                    : `<div class="w-12 h-12 rounded-lg bg-slate-800 flex items-center justify-center text-slate-600 shrink-0"><i data-lucide="image-off" class="w-4 h-4"></i></div>`}
                <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-1.5">
                        ${trackNumBadgeHtml}${yearBadgeHtml}${genreBadgeHtml}
                        <span class="px-2 py-0.5 rounded text-[10px] font-bold ${r.score >= 85 ? 'bg-emerald-500/20 text-emerald-400' : 'bg-amber-500/20 text-amber-400'}">
                            ${r.score}% match
                        </span>
                        <span class="text-[10px] ${r.provider === 'AcoustID' ? 'text-purple-400 font-semibold' : (r.provider === 'YouTube Music' ? 'text-rose-400 font-semibold' : (r.provider === 'Deezer' ? 'text-fuchsia-400 font-semibold' : 'text-slate-400'))}">${r.provider}</span>
                        ${acoustIdDurBadge}
                        ${cachedDimBadge}
                        ${r.is_compilation ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-800 text-slate-400 border border-slate-700">Compilation</span>` : ""}
                    </div>
                    <div class="text-xs font-semibold text-white truncate mt-1">${escapeHtml(primaryLine)}</div>
                    ${secondaryLine ? `<div class="text-[11px] text-slate-400 truncate">${escapeHtml(secondaryLine)}</div>` : ""}
                </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0 justify-end">
                ${tagBtnHtml}
                <button type="button" onclick="applyProviderResult(${idx})"
                    class="flex-1 sm:flex-initial py-2 sm:py-1.5 px-3 bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white text-xs font-medium rounded-lg shrink-0 inline-flex items-center justify-center gap-1.5 transition">
                    ${mainBtnInner}
                </button>
            </div>
        </div>
        `;
    }).join("");
    lucide.createIcons();
}

async function searchProviders(forceRefresh = false) {
    const pane = _getPane("track");
    PROVIDER_SEARCH_CONTEXT = "track";
    if (!forceRefresh && (pane.loaded || pane.loading)) {
        renderActiveModalSearchPane();
        return;
    }

    const epoch = MODAL_SEARCH_SESSION_EPOCH;
    const reqSeq = ++pane.seq;
    pane.loading = true;
    pane.errorHtml = "";
    pane.progressMsg = "Recherche sur iTunes, Deezer et MusicBrainz...";

    const trackId = Number(document.getElementById("modal-track-id")?.value || 0);
    const localTrack = typeof findLocalTrackById === "function" ? findLocalTrackById(trackId) : null;
    const localDur = MODAL_MODE !== "album" ? (Number(localTrack?.duration) || 0) : 0;

    const artist = document.getElementById("modal-artist").value;
    const album = document.getElementById("modal-album").value;
    const title = document.getElementById("modal-title").value;

    setSearchTriggerBusy("btn-search-providers", true);
    renderActiveModalSearchPane();

    try {
        const params = new URLSearchParams({ artist, album, title });
        if (localDur > 0) params.set("local_duration", String(localDur));
        const res = await apiFetch(`/api/providers/search?${params.toString()}`);
        const raw = res.ok ? await res.json() : [];
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.results = _filterAndSortProviderResultsForContext("track", raw);
        pane.loaded = true;
    } catch (e) {
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.errorHtml = `<p class="text-xs text-red-400">Erreur lors de la recherche : ${escapeHtml(e?.message || "échec réseau")}</p>`;
    } finally {
        if (epoch === MODAL_SEARCH_SESSION_EPOCH && reqSeq === pane.seq) {
            pane.loading = false;
            setSearchTriggerBusy("btn-search-providers", false);
            if (isModalSearchViewActive("track")) renderActiveModalSearchPane();
            else renderModalSearchTabs();
        }
    }
}

async function searchByFingerprint(forceRefresh = false) {
    const pane = _getPane("fingerprint");
    PROVIDER_SEARCH_CONTEXT = "fingerprint";
    if (!forceRefresh && (pane.loaded || pane.loading)) {
        renderActiveModalSearchPane();
        return;
    }

    const epoch = MODAL_SEARCH_SESSION_EPOCH;
    const reqSeq = ++pane.seq;
    pane.loading = true;
    pane.errorHtml = "";
    pane.progressMsg = "Analyse acoustique et interrogation AcoustID...";

    const trackId = document.getElementById("modal-track-id").value;
    setSearchTriggerBusy("btn-search-fingerprint", true);
    renderActiveModalSearchPane();

    try {
        const res = await apiFetch(`/api/tracks/${trackId}/fingerprint-search`);
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
            pane.errorHtml = `
                <div class="space-y-2 py-2">
                    <p class="text-xs text-red-400">${escapeHtml(err.detail || "Erreur lors de l'analyse acoustique.")}</p>
                    <p class="text-[11px] text-slate-400">Tu peux quand même cliquer sur <strong>Télécharger</strong> pour récupérer une nouvelle version audio, ou sur <strong>Supprimer</strong> en bas de la modale.</p>
                </div>`;
            return;
        }
        const raw = await res.json();
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.results = _filterAndSortProviderResultsForContext("fingerprint", raw);
        pane.loaded = true;
    } catch (e) {
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.errorHtml = `<p class="text-xs text-red-400">Erreur lors de l'analyse acoustique : ${escapeHtml(e?.message || "échec réseau")}</p>`;
    } finally {
        if (epoch === MODAL_SEARCH_SESSION_EPOCH && reqSeq === pane.seq) {
            pane.loading = false;
            setSearchTriggerBusy("btn-search-fingerprint", false);
            if (isModalSearchViewActive("fingerprint")) renderActiveModalSearchPane();
            else renderModalSearchTabs();
        }
    }
}

async function searchAlbumProviders(forceRefresh = false) {
    const pane = _getPane("album");
    PROVIDER_SEARCH_CONTEXT = "album";
    if (!forceRefresh && (pane.loaded || pane.loading)) {
        renderActiveModalSearchPane();
        return;
    }

    const epoch = MODAL_SEARCH_SESSION_EPOCH;
    const reqSeq = ++pane.seq;
    pane.loading = true;
    pane.errorHtml = "";
    pane.progressMsg = "Recherche d'album sur iTunes, Deezer et MusicBrainz...";

    const album = document.getElementById("modal-album").value;
    const rawArtist = ALBUM_ARTIST_MULTI_ACTIVE ? "" : document.getElementById("modal-artist").value;
    const rawAlbumArtist = ALBUM_ALBUM_ARTIST_MULTI_ACTIVE ? "" : document.getElementById("modal-album-artist").value;
    const artist = rawAlbumArtist || rawArtist;

    setSearchTriggerBusy("btn-search-album-providers", true);
    renderActiveModalSearchPane();

    try {
        const params = new URLSearchParams({ artist, album });
        const res = await apiFetch(`/api/providers/album-search?${params.toString()}`);
        const results = res.ok ? await res.json() : [];
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.results = _filterAndSortProviderResultsForContext(
            "album",
            (results || []).map(r => ({ ...r, _isAlbumResult: true }))
        );
        pane.loaded = true;
    } catch (e) {
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.errorHtml = `<p class="text-xs text-red-400">Erreur lors de la recherche d'album : ${escapeHtml(e?.message || "échec réseau")}</p>`;
    } finally {
        if (epoch === MODAL_SEARCH_SESSION_EPOCH && reqSeq === pane.seq) {
            pane.loading = false;
            setSearchTriggerBusy("btn-search-album-providers", false);
            if (isModalSearchViewActive("album")) renderActiveModalSearchPane();
            else renderModalSearchTabs();
        }
    }
}

async function searchTrackCoverProviders(forceRefresh = false) {
    const pane = _getPane("track_cover");
    PROVIDER_SEARCH_CONTEXT = "track_cover";
    if (!forceRefresh && (pane.loaded || pane.loading)) {
        renderActiveModalSearchPane();
        return;
    }

    const epoch = MODAL_SEARCH_SESSION_EPOCH;
    const reqSeq = ++pane.seq;
    pane.loading = true;
    pane.errorHtml = "";
    pane.progressMsg = "Recherche de pochettes sur iTunes, Deezer et MusicBrainz...";

    const rawArtist = (MODAL_MODE === "album" && ALBUM_ARTIST_MULTI_ACTIVE) ? "" : document.getElementById("modal-artist").value.trim();
    const rawAlbumArtist = (MODAL_MODE === "album" && ALBUM_ALBUM_ARTIST_MULTI_ACTIVE) ? "" : document.getElementById("modal-album-artist").value.trim();
    const artist = rawAlbumArtist || rawArtist;
    const album = document.getElementById("modal-album").value.trim();
    const title = document.getElementById("modal-title").value.trim();

    setSearchTriggerBusy("btn-search-track-cover", true);
    renderActiveModalSearchPane();

    try {
        let formatted = [];
        if (MODAL_MODE === "track" && !album && title) {
            const params = new URLSearchParams({ artist, album: "", title });
            const res = await apiFetch(`/api/providers/search?${params.toString()}`);
            formatted = res.ok ? await res.json() : [];
        } else {
            const params = new URLSearchParams({ artist, album: album || title });
            const res = await apiFetch(`/api/providers/album-search?${params.toString()}`);
            const results = res.ok ? await res.json() : [];
            formatted = (results || []).map(r => ({ ...r, _isAlbumResult: true }));
        }
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.results = _filterAndSortProviderResultsForContext("track_cover", formatted);
        pane.loaded = true;
    } catch (e) {
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.errorHtml = `<p class="text-xs text-red-400">Erreur lors de la recherche de pochettes : ${escapeHtml(e?.message || "échec réseau")}</p>`;
    } finally {
        if (epoch === MODAL_SEARCH_SESSION_EPOCH && reqSeq === pane.seq) {
            pane.loading = false;
            setSearchTriggerBusy("btn-search-track-cover", false);
            if (isModalSearchViewActive("track_cover")) renderActiveModalSearchPane();
            else renderModalSearchTabs();
        }
    }
}

async function searchYearProviders(forceRefresh = false) {
    const pane = _getPane("year");
    if (!forceRefresh && (pane.loaded || pane.loading)) {
        PROVIDER_SEARCH_CONTEXT = "year";
        renderActiveModalSearchPane();
        return;
    }

    const trackId = Number(document.getElementById("modal-track-id").value || 0);
    const localTrack = findLocalTrackById(trackId);

    const rawArtist = (MODAL_MODE === "album" && ALBUM_ARTIST_MULTI_ACTIVE) ? "" : document.getElementById("modal-artist").value.trim();
    const rawAlbumArtist = (MODAL_MODE === "album" && ALBUM_ALBUM_ARTIST_MULTI_ACTIVE) ? "" : document.getElementById("modal-album-artist").value.trim();
    const artist = MODAL_MODE === "album" ? (rawAlbumArtist || rawArtist) : (rawArtist || rawAlbumArtist);
    const album = document.getElementById("modal-album").value.trim();
    let title = MODAL_MODE === "album" ? "" : document.getElementById("modal-title").value.trim();
    if (MODAL_MODE === "track" && !title && localTrack?.filename) {
        title = localTrack.filename.replace(/\.[^.]+$/, "").replace(/^\d+\s*-\s*/, "").trim();
    }

    if (!artist && !title && !album) {
        showErrorToast("Champs vides", "Renseigne au moins un titre, un artiste ou un album pour chercher l'année.");
        return;
    }

    PROVIDER_SEARCH_CONTEXT = "year";
    const epoch = MODAL_SEARCH_SESSION_EPOCH;
    const reqSeq = ++pane.seq;
    pane.loading = true;
    pane.errorHtml = "";
    pane.progressMsg = "Recherche des dates de sortie (de la plus ancienne à la plus récente)...";

    setSearchTriggerBusy("btn-search-year", true);
    renderActiveModalSearchPane();

    try {
        let formatted = [];
        if (MODAL_MODE === "album" || (!title && album)) {
            const params = new URLSearchParams({ artist, album });
            const res = await apiFetch(`/api/providers/album-search?${params.toString()}`);
            const results = res.ok ? await res.json() : [];
            formatted = (results || []).map(r => ({ ...r, _isAlbumResult: true }));
        } else {
            const albumHint = !artist && album ? album : "";
            const params = new URLSearchParams({ artist, album: albumHint, title });
            const res = await apiFetch(`/api/providers/search?${params.toString()}`);
            formatted = res.ok ? await res.json() : [];
        }
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.results = _filterAndSortProviderResultsForContext("year", formatted);
        pane.loaded = true;
    } catch (e) {
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.errorHtml = `<p class="text-xs text-red-400">Erreur lors de la recherche d'année : ${escapeHtml(e?.message || "échec réseau")}</p>`;
    } finally {
        if (epoch === MODAL_SEARCH_SESSION_EPOCH && reqSeq === pane.seq) {
            pane.loading = false;
            setSearchTriggerBusy("btn-search-year", false);
            if (isModalSearchViewActive("year")) renderActiveModalSearchPane();
            else renderModalSearchTabs();
        }
    }
}

async function searchGenreProviders(forceRefresh = false) {
    const pane = _getPane("genre");
    if (!forceRefresh && (pane.loaded || pane.loading)) {
        PROVIDER_SEARCH_CONTEXT = "genre";
        renderActiveModalSearchPane();
        return;
    }

    const trackId = Number(document.getElementById("modal-track-id").value || 0);
    const localTrack = findLocalTrackById(trackId);

    const rawArtist = (MODAL_MODE === "album" && ALBUM_ARTIST_MULTI_ACTIVE) ? "" : document.getElementById("modal-artist").value.trim();
    const rawAlbumArtist = (MODAL_MODE === "album" && ALBUM_ALBUM_ARTIST_MULTI_ACTIVE) ? "" : document.getElementById("modal-album-artist").value.trim();
    const artist = MODAL_MODE === "album" ? (rawAlbumArtist || rawArtist) : (rawArtist || rawAlbumArtist);
    const album = document.getElementById("modal-album").value.trim();
    let title = MODAL_MODE === "album" ? "" : document.getElementById("modal-title").value.trim();
    if (MODAL_MODE === "track" && !title && localTrack?.filename) {
        title = localTrack.filename.replace(/\.[^.]+$/, "").replace(/^\d+\s*-\s*/, "").trim();
    }

    if (!artist && !title && !album) {
        showErrorToast("Champs vides", "Renseigne au moins un titre, un artiste ou un album pour chercher le genre.");
        return;
    }

    PROVIDER_SEARCH_CONTEXT = "genre";
    const epoch = MODAL_SEARCH_SESSION_EPOCH;
    const reqSeq = ++pane.seq;
    pane.loading = true;
    pane.errorHtml = "";
    pane.scopeLabel = "Genres trouvés";
    pane.progressMsg = "Recherche du genre musical...";

    setSearchTriggerBusy("btn-search-genre", true);
    renderActiveModalSearchPane();

    const hasValidGenre = (items) => (items || []).some(r => {
        const g = String(r?.genre || "").trim().toLowerCase();
        return g && !["unknown", "inconnu", "genre inconnu", "n/a"].includes(g);
    });

    try {
        let results = [];
        let scopeLbl = "Genres trouvés";
        if (MODAL_MODE === "track" && title) {
            const pTrack = new URLSearchParams({ artist, album, title });
            const resTrack = await apiFetch(`/api/providers/search?${pTrack.toString()}`);
            if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
            if (resTrack.ok) {
                results = await resTrack.json();
                if (hasValidGenre(results)) {
                    scopeLbl = "Genres trouvés (piste)";
                }
            }
        }
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        if (!hasValidGenre(results) && (album || artist)) {
            const pAlbum = new URLSearchParams({ artist, album });
            const resAlbum = await apiFetch(`/api/providers/album-search?${pAlbum.toString()}`);
            if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
            if (resAlbum.ok) {
                const albResults = (await resAlbum.json() || []).map(r => ({ ...r, _isAlbumResult: true }));
                if (hasValidGenre(albResults) || !results.length) {
                    results = albResults;
                    scopeLbl = album ? "Genres trouvés (album)" : "Genres trouvés (artiste)";
                }
            }
        }
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.scopeLabel = scopeLbl;
        pane.results = _filterAndSortProviderResultsForContext("genre", results);
        pane.loaded = true;
    } catch (e) {
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.errorHtml = `<p class="text-xs text-red-400">Erreur lors de la recherche de genre : ${escapeHtml(e?.message || "échec réseau")}</p>`;
    } finally {
        if (epoch === MODAL_SEARCH_SESSION_EPOCH && reqSeq === pane.seq) {
            pane.loading = false;
            setSearchTriggerBusy("btn-search-genre", false);
            if (isModalSearchViewActive("genre")) renderActiveModalSearchPane();
            else renderModalSearchTabs();
        }
    }
}

async function searchTrackNumberProviders(forceRefresh = false) {
    if (MODAL_MODE === "album") return;
    const pane = _getPane("track_num");
    if (!forceRefresh && (pane.loaded || pane.loading)) {
        PROVIDER_SEARCH_CONTEXT = "track_num";
        renderActiveModalSearchPane();
        return;
    }

    const trackId = Number(document.getElementById("modal-track-id").value || 0);
    const localTrack = findLocalTrackById(trackId);
    const localDur = Number(localTrack?.duration) || 0;

    const rawArtist = document.getElementById("modal-artist").value.trim();
    const rawAlbumArtist = document.getElementById("modal-album-artist").value.trim();
    const artist = rawAlbumArtist || rawArtist;
    const album = document.getElementById("modal-album").value.trim();
    let title = document.getElementById("modal-title").value.trim();
    if (!title && localTrack?.filename) {
        title = localTrack.filename.replace(/\.[^.]+$/, "").replace(/^\d+\s*-\s*/, "").trim();
    }

    if (!title) {
        showErrorToast("Titre manquant", "Renseigne d'abord le titre de la piste pour trouver son numéro.");
        return;
    }
    if (!album && !artist) {
        showErrorToast("Critères insuffisants", "Renseigne au moins l'album ou l'artiste en plus du titre.");
        return;
    }

    PROVIDER_SEARCH_CONTEXT = "track_num";
    const epoch = MODAL_SEARCH_SESSION_EPOCH;
    const reqSeq = ++pane.seq;
    pane.loading = true;
    pane.errorHtml = "";
    pane.progressMsg = "Recherche du numéro de piste dans les albums correspondants...";

    setSearchTriggerBusy("btn-search-track-num", true);
    renderActiveModalSearchPane();

    try {
        const params = new URLSearchParams({
            title,
            artist: rawArtist || artist,
            album,
            album_artist: rawAlbumArtist || artist,
            local_duration: String(localDur),
        });
        const res = await apiFetch(`/api/providers/track-number?${params.toString()}`);
        const candidates = res.ok ? await res.json() : [];
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.results = _filterAndSortProviderResultsForContext("track_num", candidates);
        pane.loaded = true;
    } catch (e) {
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.errorHtml = `<p class="text-xs text-red-400">Erreur lors de la recherche du numéro de piste : ${escapeHtml(e?.message || "échec réseau")}</p>`;
    } finally {
        if (epoch === MODAL_SEARCH_SESSION_EPOCH && reqSeq === pane.seq) {
            pane.loading = false;
            setSearchTriggerBusy("btn-search-track-num", false);
            if (isModalSearchViewActive("track_num")) renderActiveModalSearchPane();
            else renderModalSearchTabs();
        }
    }
}

function renderLyricsProviderResults(results) {
    LYRICS_RESULTS = Array.isArray(results) ? results : [];
    const { title, hint } = _computeHeaderForContext("lyrics");
    prepareProviderResultsHeader(title, hint);
    renderModalSearchTabs();

    const list = document.getElementById("provider-results-list");
    if (!list) return;
    if (!LYRICS_RESULTS.length) {
        list.innerHTML = `<p class="text-xs text-slate-400">Aucune parole trouvée pour cette piste.</p>`;
        return;
    }

    list.innerHTML = LYRICS_RESULTS.map((r, idx) => {
        const syncBadge = r.synced
            ? `<span data-i18n-ui class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-cyan-500/20 text-cyan-300 border border-cyan-500/35">Synchronisées (.lrc)</span>`
            : `<span data-i18n-ui class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-800 text-slate-300 border border-slate-700">Texte brut</span>`;
        const durPill = r.duration > 0 ? `<span class="text-[10px] font-mono text-slate-300">${escapeHtml(formatDuration(r.duration))}</span>` : "";
        const deltaPill = formatDurationDeltaPill(r.duration_diff);
        const linesPill = r.line_count ? `<span data-i18n-ui class="text-[10px] font-mono text-slate-500">${r.line_count} ligne${r.line_count > 1 ? "s" : ""}</span>` : "";
        const previewLines = String(r.preview || "")
            .split(/\n|(?: \/ )/)
            .map(s => s.trim())
            .filter(Boolean)
            .slice(0, 3);
        const previewHtml = previewLines.length
            ? `<div class="text-[11px] text-slate-400 italic leading-snug space-y-0.5 pt-0.5 border-l-2 border-slate-700/80 pl-2">
                 ${previewLines.map(ln => `<div class="truncate">${escapeHtml(ln)}</div>`).join("")}
               </div>`
            : "";

        return `
        <div class="card-sub rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div class="min-w-0 flex-1 space-y-1">
                <div class="flex flex-wrap items-center gap-1.5">
                    <span class="px-2 py-0.5 rounded text-[10px] font-bold ${r.score >= 85 ? 'bg-emerald-500/20 text-emerald-400' : 'bg-amber-500/20 text-amber-400'}">
                        ${r.score}% match
                    </span>
                    ${syncBadge}
                    <span class="text-[10px] text-slate-400 font-semibold">${escapeHtml(r.provider)}</span>
                    ${durPill}
                    ${deltaPill}
                    ${linesPill}
                </div>
                <div class="text-xs font-semibold text-white truncate">
                    ${escapeHtml([r.title, r.artist].filter(Boolean).join(" — "))}${r.album ? ` <span class="text-slate-400 font-normal">• ${escapeHtml(r.album)}</span>` : ""}
                </div>
                ${previewHtml}
            </div>
            <div class="flex items-center gap-1.5 shrink-0 justify-end">
                ${r.synced ? `<button type="button" onclick="applyLyricsProviderResult(${idx}, true)" title="Charger ces paroles en texte brut (sans horodatages)"
                    class="py-2 sm:py-1.5 px-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 text-xs font-medium rounded-lg shrink-0 inline-flex items-center justify-center gap-1.5 transition">
                    <i data-lucide="align-left" class="w-3.5 h-3.5"></i>
                    <span>Sans timing</span>
                </button>` : ""}
                <button type="button" onclick="applyLyricsProviderResult(${idx}, false)"
                    class="flex-1 sm:flex-initial py-2 sm:py-1.5 px-3 bg-cyan-600 hover:bg-cyan-500 active:bg-cyan-700 text-white text-xs font-medium rounded-lg shrink-0 inline-flex items-center justify-center gap-1.5 transition">
                    <i data-lucide="${r.synced ? 'file-clock' : 'file-text'}" class="w-3.5 h-3.5"></i>
                    <span>Utiliser</span>
                </button>
            </div>
        </div>`;
    }).join("");
    lucide.createIcons();
}

async function searchLyricsProviders(forceRefresh = false) {
    if (MODAL_MODE === "album") return;
    const pane = _getPane("lyrics");
    document.getElementById("modal-lyrics-box")?.classList.remove("hidden");

    if (!forceRefresh && (pane.loaded || pane.loading)) {
        PROVIDER_SEARCH_CONTEXT = "lyrics";
        renderActiveModalSearchPane();
        document.getElementById("provider-results-box")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        return;
    }

    const trackId = Number(document.getElementById("modal-track-id").value || 0);
    const localTrack = findLocalTrackById(trackId);
    const duration = Number(localTrack?.duration) || 0;
    const artist = (document.getElementById("modal-artist").value || document.getElementById("modal-album-artist").value || "").trim();
    const album = (document.getElementById("modal-album").value || "").trim();
    let title = (document.getElementById("modal-title").value || "").trim();
    if (!title && localTrack?.filename) {
        title = localTrack.filename.replace(/\.[^.]+$/, "").replace(/^\d+\s*-\s*/, "").trim();
    }

    if (!title && !artist) {
        showErrorToast("Champs vides", "Renseigne au moins le titre ou l'artiste pour chercher les paroles.");
        return;
    }

    PROVIDER_SEARCH_CONTEXT = "lyrics";
    const epoch = MODAL_SEARCH_SESSION_EPOCH;
    const reqSeq = ++pane.seq;
    pane.loading = true;
    pane.errorHtml = "";
    pane.progressMsg = "Recherche des paroles sur LRCLIB, NetEase et Lyrics.ovh...";

    setSearchTriggerBusy("btn-search-lyrics-providers", true);
    renderActiveModalSearchPane();
    document.getElementById("provider-results-box")?.scrollIntoView({ behavior: "smooth", block: "nearest" });

    try {
        const params = new URLSearchParams({ artist, title, album, duration: String(duration) });
        const res = await apiFetch(`/api/providers/lyrics?${params.toString()}`);
        const candidates = res.ok ? await res.json() : [];
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.results = Array.isArray(candidates) ? candidates : [];
        LYRICS_RESULTS = pane.results;
        pane.loaded = true;
    } catch (e) {
        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        pane.errorHtml = `<p class="text-xs text-red-400">Erreur lors de la recherche des paroles : ${escapeHtml(e?.message || "échec réseau")}</p>`;
    } finally {
        if (epoch === MODAL_SEARCH_SESSION_EPOCH && reqSeq === pane.seq) {
            pane.loading = false;
            setSearchTriggerBusy("btn-search-lyrics-providers", false);
            if (isModalSearchViewActive("lyrics")) renderActiveModalSearchPane();
            else renderModalSearchTabs();
        }
    }
}

function stripLrcTimestamps(text) {
    return String(text || "")
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map(line => {
            const trimmed = line.trim();
            if (/^\[(?:ti|ar|al|au|by|offset|re|ve|length):[^\]]*\]$/i.test(trimmed)) {
                return null;
            }
            return trimmed.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, "").trim();
        })
        .filter(line => line !== null)
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function applyLyricsProviderResult(idx, stripTimestamps = false) {
    if (typeof isModalRoActive === "function" && isModalRoActive()) return;

    const r = LYRICS_RESULTS[idx];
    if (!r || !r.lyrics) return;
    const finalLyrics = stripTimestamps ? stripLrcTimestamps(r.lyrics) : r.lyrics;
    setModalDraftLyrics(finalLyrics);
    document.getElementById("modal-lyrics-box")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function renderYtdlpResults(results, localTrack) {
    YTDLP_RESULTS = results || [];
    const { title, hint } = _computeHeaderForContext("ytdlp");
    prepareProviderResultsHeader(title, hint);
    renderModalSearchTabs();

    const list = document.getElementById("provider-results-list");
    if (!list) return;
    if (!YTDLP_RESULTS.length) {
        list.innerHTML = `<p class="text-xs text-slate-400">Aucune source audio trouvée.</p>`;
        return;
    }

    const anyUsedCookies = YTDLP_RESULTS.some(r => r.used_cookies);
    const cookieWarningMsg = !anyUsedCookies
        ? (YTDLP_RESULTS.find(r => r.cookie_warning)?.cookie_warning || "")
        : "";
    const cookieBannerHtml = (YTDLP_HAS_COOKIES && !anyUsedCookies)
        ? `<div class="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300 flex items-center gap-2">
             <i data-lucide="alert-triangle" class="w-4 h-4 shrink-0 text-amber-400"></i>
             <span><strong>Cookies non exploités</strong> (bascule en mode anonyme 128k max)${cookieWarningMsg ? ` : ${escapeHtml(cookieWarningMsg)}` : ""}</span>
           </div>`
        : "";

    list.innerHTML = cookieBannerHtml + YTDLP_RESULTS.map((r, idx) => {
        const isPlaying = YTDLP_PREVIEW_ID === r.video_id;
        const sizeStr = formatFileSize(r.filesize);
        const durStr = formatDuration(r.duration);
        const deltaPill = formatDurationDeltaPill(r.duration_diff);
        const brPill = "";

        const codecBadge = r.codec
            ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-800 text-slate-300 border border-slate-700">${escapeHtml(r.codec)}</span>`
            : "";

        const topicBadge = r.artist_channel_match
            ? `<span title="Le nom de la chaîne correspond à l'artiste" class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">Chaîne artiste</span>`
            : (r.is_topic
                ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-500/15 text-blue-300 border border-blue-500/30">Officiel</span>`
                : "");

        const cookieSourceBadge = r.used_cookies
            ? `<span title="Flux extrait avec ta session cookies.txt" aria-label="Cookies YTM" class="p-1 rounded text-[10px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 inline-flex items-center justify-center"><i data-lucide="cookie" class="w-3 h-3"></i></span>`
            : (YTDLP_HAS_COOKIES
                ? `<span title="Cookies non utilisés pour cette piste (mode sans cookies)" class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30">Sans cookies</span>`
                : "");

        const hasCompleteTags = r.has_complete_tags !== undefined
            ? Boolean(r.has_complete_tags)
            : Boolean(r.title && r.artist && r.album);

        const tagBtnHtml = hasCompleteTags
            ? `<button type="button" onclick="applyYtdlpTags(${idx}, this)"
                title="Récupérer les tags (${escapeHtml(r.artist)} — ${escapeHtml(r.title)} • ${escapeHtml(r.album)})"
                class="p-2 sm:py-1.5 sm:px-2.5 rounded-lg bg-blue-600/20 hover:bg-blue-600 text-blue-300 hover:text-white border border-blue-500/30 transition inline-flex items-center justify-center">
                <i data-lucide="tag" class="w-3.5 h-3.5"></i>
               </button>`
            : "";

        return `
        <div class="card-sub rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div class="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                ${r.thumbnail
                    ? `<img src="${escapeHtml(r.thumbnail)}" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='https://i.ytimg.com/vi/${escapeHtml(r.video_id)}/hqdefault.jpg';}else{this.style.display='none';}" class="w-12 h-12 rounded-lg object-contain bg-slate-900 border border-slate-700 shrink-0" alt="Miniature">`
                    : `<div class="w-12 h-12 rounded-lg bg-slate-800 flex items-center justify-center text-slate-500 shrink-0"><i data-lucide="music" class="w-4 h-4"></i></div>`}
                <div class="min-w-0 flex-1 space-y-1">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <span class="px-2 py-0.5 rounded text-[10px] font-bold ${r.score >= 85 ? 'bg-emerald-500/20 text-emerald-400' : 'bg-amber-500/20 text-amber-400'}">
                            ${r.score}% match
                        </span>
                        ${brPill}
                        ${codecBadge}
                        ${topicBadge}
                        ${cookieSourceBadge}
                    </div>
                    <div class="text-xs font-semibold text-white truncate" title="${escapeHtml(r.raw_title || r.title)}">
                        ${escapeHtml(r.title)}
                    </div>
                    <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                        <span class="truncate max-w-[200px]" title="${escapeHtml(r.channel || r.artist)}">${escapeHtml(r.artist || r.channel)}</span>
                        ${r.album ? `<span>• <span class="text-slate-300">${escapeHtml(r.album)}</span></span>` : ""}
                        <span>• <span class="font-mono text-slate-300">${durStr}</span></span>
                        ${deltaPill}
                        ${sizeStr ? `<span class="font-mono text-slate-500">• ${sizeStr}</span>` : ""}
                    </div>
                </div>
            </div>

            <div class="flex items-center gap-1.5 shrink-0 justify-end">
                ${tagBtnHtml}
                <a href="${escapeHtml(r.music_url || r.youtube_url)}" target="_blank" rel="noopener noreferrer"
                    title="Ouvrir dans un nouvel onglet pour vérifier"
                    class="p-2 sm:py-1.5 sm:px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition inline-flex items-center justify-center">
                    <i data-lucide="external-link" class="w-3.5 h-3.5"></i>
                </a>
                <button type="button" data-ytdlp-play-id="${escapeHtml(r.video_id)}" onclick="toggleYtdlpPreview('${escapeHtml(r.video_id)}')"
                    class="py-2 sm:py-1.5 px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition ${isPlaying ? 'bg-emerald-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-300'}">
                    <i data-lucide="${isPlaying ? 'square' : 'play'}" class="w-3.5 h-3.5"></i>
                    <span>${isPlaying ? 'Stop' : 'Écouter'}</span>
                </button>
                ${STAGED_YTDLP_AUDIO && STAGED_YTDLP_AUDIO.video_id === r.video_id
                    ? `<button type="button" onclick="clearStagedAudio(true)" title="Cliquer pour retirer ce remplacement en attente"
                        class="py-2 sm:py-1.5 px-3 bg-emerald-500/20 hover:bg-red-500/20 text-emerald-300 hover:text-red-300 border border-emerald-500/40 hover:border-red-500/40 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition">
                        <i data-lucide="check" class="w-3.5 h-3.5"></i>
                        <span>Prêt</span>
                       </button>`
                    : (ACTIVE_STAGE_JOB_ID && ACTIVE_STAGE_JOB_ID.videoId === r.video_id && ACTIVE_STAGE_JOB_ID.trackId === Number(localTrack?.id || 0)
                        ? `<button type="button" onclick="clearStagedAudio(true)" title="Cliquer pour annuler ce téléchargement"
                            class="py-2 sm:py-1.5 px-3 bg-cyan-600/25 hover:bg-red-500/25 text-cyan-200 hover:text-red-300 border border-cyan-500/40 hover:border-red-500/40 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition">
                            ${SPINNER_SVG}
                            <span>En cours...</span>
                           </button>`
                        : `<button type="button" onclick="stageTrackWithYtdlp(${idx}, this)"
                            class="py-2 sm:py-1.5 px-3 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 transition">
                            <i data-lucide="download" class="w-3.5 h-3.5"></i>
                            <span>Télécharger</span>
                           </button>`)}
            </div>
        </div>
        `;
    }).join("");
    lucide.createIcons();
}

function applyYtdlpTags(idx, btnEl = null) {
    if (typeof isModalRoActive === "function" && isModalRoActive()) return;

    const r = YTDLP_RESULTS[idx];
    if (!r || !r.title || !r.artist || !r.album) return;

    document.getElementById("modal-title").value = r.title;
    document.getElementById("modal-artist").value = r.artist;
    document.getElementById("modal-album-artist").value = r.album_artist || r.artist;
    document.getElementById("modal-album").value = r.album;
    if (r.track_number) document.getElementById("modal-track-num").value = r.track_number;
    if (r.year) document.getElementById("modal-year").value = r.year;
    if (r.genre) document.getElementById("modal-genre").value = r.genre;

    syncAlbumCoverSuggestion();

    if (btnEl) {
        const origHtml = btnEl.innerHTML;
        btnEl.innerHTML = `<i data-lucide="check" class="w-3.5 h-3.5 text-emerald-400"></i>`;
        lucide.createIcons();
        setTimeout(() => {
            btnEl.innerHTML = origHtml;
            lucide.createIcons();
        }, 1500);
    }
    showInfoToast("Tags récupérés", `${r.artist} — ${r.title} (${r.album})`);
}

async function searchYtdlpSources(forceRefresh = false) {
    const pane = _getPane("ytdlp");
    PROVIDER_SEARCH_CONTEXT = "ytdlp";
    if (!forceRefresh && (pane.loaded || pane.loading)) {
        renderActiveModalSearchPane();
        return;
    }

    stopYtdlpPreview();
    const epoch = MODAL_SEARCH_SESSION_EPOCH;
    const reqSeq = ++pane.seq;
    pane.loading = true;
    pane.errorHtml = "";
    pane.progressMsg = "Initialisation de la recherche YouTube Music...";
    pane.progressStep = 1;
    pane.progressTotal = 5;

    const trackId = Number(document.getElementById("modal-track-id").value || 0);
    const localTrack = findLocalTrackById(trackId);
    const artist = document.getElementById("modal-artist").value;
    let title = document.getElementById("modal-title").value.trim();
    if (!title && localTrack?.filename) {
        title = localTrack.filename.replace(/\.[^.]+$/, "").replace(/^\d+\s*-\s*/, "");
    }
    const album = document.getElementById("modal-album").value;
    const duration = localTrack?.duration || 0;

    setSearchTriggerBusy("btn-search-ytdlp", true);
    renderActiveModalSearchPane();

    const updateStepUi = (msg, step, total) => {
        pane.progressMsg = msg || pane.progressMsg;
        pane.progressStep = step || 1;
        pane.progressTotal = total || 5;
        if (!isModalSearchViewActive("ytdlp")) return;
        const msgEl = document.getElementById("ytdlp-search-step-msg");
        const barEl = document.getElementById("ytdlp-search-step-bar");
        if (msgEl && msg) msgEl.textContent = msg;
        if (barEl && total > 0) {
            const pct = Math.min(95, Math.max(12, Math.round((step / total) * 100)));
            barEl.style.width = `${pct}%`;
        }
    };

    try {
        const params = new URLSearchParams({
            artist,
            title,
            album,
            duration: String(duration),
        });
        const res = await apiFetch(`/api/ytdlp/search-stream?${params.toString()}`);
        if (!res.ok || !res.body) {
            const err = await res.json().catch(() => ({}));
            if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
            pane.errorHtml = `<p class="text-xs text-red-400">${escapeHtml(err.detail || "Erreur lors de la recherche yt-dlp.")}</p>`;
            return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let finalResults = null;

        while (true) {
            const { value, done } = await reader.read();
            if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) {
                reader.cancel().catch(() => {});
                return;
            }
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                let evt;
                try {
                    evt = JSON.parse(trimmed);
                } catch (_) {
                    continue;
                }
                if (evt.type === "progress") {
                    updateStepUi(evt.message, evt.step || 1, evt.total || 5);
                } else if (evt.type === "error") {
                    pane.errorHtml = `<p class="text-xs text-red-400">${escapeHtml(evt.detail || "Erreur lors de la recherche yt-dlp.")}</p>`;
                    return;
                } else if (evt.type === "done") {
                    finalResults = evt.results || [];
                }
            }
        }

        if (epoch !== MODAL_SEARCH_SESSION_EPOCH || reqSeq !== pane.seq) return;
        if (buffer.trim() && finalResults === null) {
            try {
                const evt = JSON.parse(buffer.trim());
                if (evt.type === "done") finalResults = evt.results || [];
                else if (evt.type === "error") {
                    pane.errorHtml = `<p class="text-xs text-red-400">${escapeHtml(evt.detail)}</p>`;
                    return;
                }
            } catch (_) {}
        }

        pane.results = finalResults || [];
        YTDLP_RESULTS = pane.results;
        pane.loaded = true;
    } catch (e) {
        if (epoch === MODAL_SEARCH_SESSION_EPOCH && reqSeq === pane.seq) {
            pane.errorHtml = `<p class="text-xs text-red-400">Connexion interrompue avec le serveur (${escapeHtml(e?.message || "Failed to fetch")}). Réessaie dans quelques secondes.</p>`;
        }
    } finally {
        if (epoch === MODAL_SEARCH_SESSION_EPOCH && reqSeq === pane.seq) {
            pane.loading = false;
            setSearchTriggerBusy("btn-search-ytdlp", false);
            updateYtdlpCookiesBadge();
            if (isModalSearchViewActive("ytdlp")) renderActiveModalSearchPane();
            else renderModalSearchTabs();
        }
    }
}

async function stageTrackWithYtdlp(idx, btnEl) {
    if (typeof isModalRoActive === "function" && isModalRoActive()) return;

    const r = YTDLP_RESULTS[idx];
    if (!r) return;

    const numTrackId = Number(document.getElementById("modal-track-id").value || 0);
    if (!numTrackId) return;

    if (ACTIVE_STAGE_JOB_ID && ACTIVE_STAGE_JOB_ID.trackId === numTrackId && ACTIVE_STAGE_JOB_ID.videoId === r.video_id) {
        return;
    }

    stopYtdlpPreview();
    const reqSeq = ++STAGE_REQ_SEQ;

    const prevJob = ACTIVE_STAGE_JOB_ID;
    const prevStagedId = STAGED_YTDLP_AUDIO?.staged_id || null;
    if (prevJob?.jobId) {
        apiFetch(`/api/ytdlp/queue/stage/${encodeURIComponent(prevJob.jobId)}`, { method: "DELETE" }).catch(() => {});
    }
    if (STAGED_YTDLP_AUDIO) {
        STAGED_YTDLP_AUDIO = null;
        const stagedPlayer = document.getElementById("modal-staged-audio-player");
        if (stagedPlayer) {
            stagedPlayer.pause();
            stagedPlayer.removeAttribute("src");
            stagedPlayer.load();
        }
        document.getElementById("modal-staged-audio-row")?.classList.add("hidden");
        document.getElementById("modal-orig-audio-badge")?.classList.add("hidden");
    }

    ACTIVE_STAGE_JOB_ID = {
        jobId: `pending_${reqSeq}`,
        trackId: numTrackId,
        videoId: r.video_id,
        btnEl: null,
    };
    const localTrack = findLocalTrackById(numTrackId);
    if (isModalSearchViewActive("ytdlp")) {
        renderYtdlpResults(YTDLP_RESULTS, localTrack);
    }

    try {
        const res = await apiFetch("/api/ytdlp/queue/stage", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                track_id: numTrackId,
                video_id: r.video_id,
                previous_staged_id: prevStagedId,
                title: r.title || "",
            }),
        });
        if (reqSeq !== STAGE_REQ_SEQ) return;

        if (!res.ok) {
            ACTIVE_STAGE_JOB_ID = null;
            if (isModalSearchViewActive("ytdlp")) renderYtdlpResults(YTDLP_RESULTS, localTrack);
            const err = await res.json().catch(() => ({}));
            showErrorToast("Échec de mise en file", err.detail || res.statusText);
            return;
        }
        const qData = await res.json();
        if (reqSeq !== STAGE_REQ_SEQ) {
            apiFetch(`/api/ytdlp/queue/stage/${encodeURIComponent(qData.job_id)}`, { method: "DELETE" }).catch(() => {});
            return;
        }
        ACTIVE_STAGE_JOB_ID = {
            jobId: qData.job_id,
            trackId: numTrackId,
            videoId: r.video_id,
            btnEl: null,
        };
        if (isModalSearchViewActive("ytdlp")) renderYtdlpResults(YTDLP_RESULTS, localTrack);
        pollStatusOnce();
    } catch (e) {
        if (reqSeq === STAGE_REQ_SEQ) {
            ACTIVE_STAGE_JOB_ID = null;
            if (isModalSearchViewActive("ytdlp")) renderYtdlpResults(YTDLP_RESULTS, localTrack);
        }
        showErrorToast("Erreur réseau", e?.message || "Impossible de lancer le téléchargement.");
    }
}

function applyProviderTagsOnly(idx, btnEl = null) {
    if (typeof isModalRoActive === "function" && isModalRoActive()) return;

    const r = PROVIDER_RESULTS[idx];
    if (!r) return;

    if (MODAL_MODE === "album") {
        if (r.album) document.getElementById("modal-album").value = r.album;
        if (r.year && r.year !== "0000") document.getElementById("modal-year").value = r.year;
        if (r.genre) document.getElementById("modal-genre").value = r.genre;
        if (!ALBUM_ALBUM_ARTIST_MULTI_ACTIVE && (r.album_artist || r.artist)) {
            document.getElementById("modal-album-artist").value = r.album_artist || r.artist;
        }
        if (!ALBUM_ARTIST_MULTI_ACTIVE && r.artist) {
            document.getElementById("modal-artist").value = r.artist;
        }
    } else {
        if (!r._isAlbumResult && r.title) {
            document.getElementById("modal-title").value = r.title;
        }
        if (r.artist) document.getElementById("modal-artist").value = r.artist;
        if (r.album_artist || r.artist) {
            document.getElementById("modal-album-artist").value = r.album_artist || r.artist;
        }
        if (r.album) document.getElementById("modal-album").value = r.album;
        if (!r._isAlbumResult && r.track_number) {
            document.getElementById("modal-track-num").value = r.track_number;
        }
        if (r.year && r.year !== "0000") {
            document.getElementById("modal-year").value = r.year;
        }
        if (r.genre) document.getElementById("modal-genre").value = r.genre;
        syncAlbumCoverSuggestion();
    }

    if (PROVIDER_SEARCH_CONTEXT === "year" && r.year && r.year !== "0000") {
        const hintEl = document.getElementById("provider-results-hint");
        if (hintEl) {
            hintEl.textContent = `Année actuelle : ${r.year}`;
            hintEl.classList.remove("hidden");
        }
    } else if (PROVIDER_SEARCH_CONTEXT === "track_num" && r.track_number) {
        const hintEl = document.getElementById("provider-results-hint");
        if (hintEl) {
            hintEl.textContent = `Piste actuelle : #${r.track_number}`;
            hintEl.classList.remove("hidden");
        }
    }

    if (btnEl) {
        const origHtml = btnEl.innerHTML;
        btnEl.innerHTML = `<i data-lucide="check" class="w-3.5 h-3.5 text-emerald-400"></i>`;
        lucide.createIcons();
        setTimeout(() => {
            btnEl.innerHTML = origHtml;
            lucide.createIcons();
        }, 1500);
    }

    if (r.mb_track_id) document.getElementById("modal-mb-track-id").value = r.mb_track_id;
    if (r.mb_album_id) document.getElementById("modal-mb-album-id").value = r.mb_album_id;
    if (r.mb_release_group_id) document.getElementById("modal-mb-release-group-id").value = r.mb_release_group_id;
    if (r.mb_artist_id) document.getElementById("modal-mb-artist-id").value = r.mb_artist_id;
    if (r.mb_album_artist_id) document.getElementById("modal-mb-album-artist-id").value = r.mb_album_artist_id;
    if (typeof updateModalMbBadge === "function") updateModalMbBadge();

    const summary = [r.artist, r._isAlbumResult ? "" : r.title, r.album, r.year].filter(Boolean).join(" • ");
    showInfoToast("Tags récupérés", summary || r.provider);
}

function applyProviderResult(idx) {
    if (typeof isModalRoActive === "function" && isModalRoActive()) return;

    const r = PROVIDER_RESULTS[idx];
    if (!r) return;

    const currentTrackId = document.getElementById("modal-track-id").value;

    if (PROVIDER_SEARCH_CONTEXT === "year") {
        const cleanYear = String(r.year || "").trim();
        if (!/^\d{4}$/.test(cleanYear) || cleanYear === "0000") return;

        const yearInput = document.getElementById("modal-year");
        if (yearInput) {
            yearInput.value = cleanYear;
            yearInput.classList.add("ring-2", "ring-sky-500/60", "border-sky-400");
            setTimeout(() => {
                yearInput.classList.remove("ring-2", "ring-sky-500/60", "border-sky-400");
            }, 900);
        }
        const hintEl = document.getElementById("provider-results-hint");
        if (hintEl) {
            hintEl.textContent = `Année actuelle : ${cleanYear}`;
            hintEl.classList.remove("hidden");
        }
        showInfoToast("Année appliquée", `${cleanYear}${r.album ? ` — ${r.album}` : ""}`);
        return;
    }

    if (PROVIDER_SEARCH_CONTEXT === "genre") {
        const cleanGenre = String(r.genre || "").trim();
        if (!cleanGenre) return;

        const genreInput = document.getElementById("modal-genre");
        if (genreInput) {
            genreInput.value = cleanGenre;
            genreInput.classList.add("ring-2", "ring-violet-500/60", "border-violet-400");
            setTimeout(() => {
                genreInput.classList.remove("ring-2", "ring-violet-500/60", "border-violet-400");
            }, 900);
        }
        const hintEl = document.getElementById("provider-results-hint");
        if (hintEl) {
            hintEl.textContent = `Genre actuel : ${cleanGenre}`;
            hintEl.classList.remove("hidden");
        }
        showInfoToast("Genre appliqué", cleanGenre);
        return;
    }

    if (PROVIDER_SEARCH_CONTEXT === "track_num") {
        const numInt = parseTrackNumInt(r.track_number);
        if (numInt === null) return;
        const cleanNum = String(numInt);

        const trackInput = document.getElementById("modal-track-num");
        if (trackInput) {
            trackInput.value = cleanNum;
            trackInput.classList.add("ring-2", "ring-emerald-500/60", "border-emerald-400");
            setTimeout(() => {
                trackInput.classList.remove("ring-2", "ring-emerald-500/60", "border-emerald-400");
            }, 900);
        }
        const hintEl = document.getElementById("provider-results-hint");
        if (hintEl) {
            hintEl.textContent = `Piste actuelle : #${cleanNum}`;
            hintEl.classList.remove("hidden");
        }
        showInfoToast("Numéro de piste appliqué", `#${cleanNum}${r.album ? ` — ${r.album}` : ""}`);
        return;
    }

    const loadProviderPreviewImage = (candidateUrl, onLoaded) => {
        const probe = new Image();
        probe.referrerPolicy = "no-referrer";
        let usedProxy = false;
        probe.onload = () => {
            if (probe.naturalWidth >= 50 && probe.naturalHeight >= 50) {
                onLoaded(probe.src, probe.naturalWidth, probe.naturalHeight);
            }
        };
        probe.onerror = () => {
            if (!usedProxy && /^https?:\/\//i.test(candidateUrl)) {
                usedProxy = true;
                probe.src = getProxiedProviderImageUrl(candidateUrl);
            } else {
                r.cover_url = "";
            }
        };
        probe.src = candidateUrl;
    };

    if (PROVIDER_SEARCH_CONTEXT === "track_cover") {
        if (!r.cover_url) return;
        const candidateUrl = r.cover_url;

        if (MODAL_MODE === "album") {
            loadProviderPreviewImage(candidateUrl, (displaySrc, w, h) => {
                if (MODAL_MODE !== "album") return;
                ALBUM_UPLOADED_COVER_FILE = null;
                ALBUM_SELECTED_COVER_TRACK_ID = null;
                document.getElementById("modal-cover-url").value = candidateUrl;
                document.getElementById("modal-remove-cover").value = "0";
                setModalCoverImageState({
                    imgSrc: displaySrc,
                    badgeText: `${w}×${h}`,
                    badgeColor: "text-emerald-300",
                    titleAttr: "Nouvelle pochette d'album sélectionnée",
                });
                renderAlbumCoverVariants();
            });
        } else {
            document.getElementById("modal-cover-url").value = "";
            document.getElementById("modal-inherit-cover-track-id").value = "";
            renderModalOriginalCover(currentTrackId);

            loadProviderPreviewImage(candidateUrl, (displaySrc, w, h) => {
                if (document.getElementById("modal-track-id").value !== currentTrackId) return;
                document.getElementById("modal-cover-url").value = candidateUrl;
                document.getElementById("modal-inherit-cover-track-id").value = "";
                document.getElementById("modal-remove-cover").value = "0";
                setModalCoverImageState({
                    imgSrc: displaySrc,
                    badgeText: `${w}×${h}`,
                    badgeColor: "text-emerald-300",
                    titleAttr: "Nouvelle pochette sélectionnée",
                });
            });
        }
        return;
    }

    if (MODAL_MODE === "album") {
        if (r.album) document.getElementById("modal-album").value = r.album;
        if (r.year) document.getElementById("modal-year").value = r.year;
        if (r.genre) document.getElementById("modal-genre").value = r.genre;
        if (r.mb_album_id) document.getElementById("modal-mb-album-id").value = r.mb_album_id;
        if (r.mb_release_group_id) document.getElementById("modal-mb-release-group-id").value = r.mb_release_group_id;
        if (r.mb_album_artist_id) document.getElementById("modal-mb-album-artist-id").value = r.mb_album_artist_id;
        if (typeof updateModalMbBadge === "function") updateModalMbBadge();
        if (!ALBUM_ALBUM_ARTIST_MULTI_ACTIVE && !document.getElementById("modal-album-artist").value.trim() && r.album_artist) {
            document.getElementById("modal-album-artist").value = r.album_artist;
        }
        document.getElementById("modal-cover-url").value = "";

        if (r.cover_url) {
            const candidateUrl = r.cover_url;
            loadProviderPreviewImage(candidateUrl, (displaySrc, w, h) => {
                if (MODAL_MODE !== "album") return;
                ALBUM_UPLOADED_COVER_FILE = null;
                ALBUM_SELECTED_COVER_TRACK_ID = null;
                document.getElementById("modal-cover-url").value = candidateUrl;
                document.getElementById("modal-remove-cover").value = "0";
                setModalCoverImageState({
                    imgSrc: displaySrc,
                    badgeText: `${w}×${h}`,
                    badgeColor: "text-emerald-300",
                    titleAttr: "Nouvelle pochette d'album sélectionnée",
                });
                renderAlbumCoverVariants();
            });
        }
        return;
    }

    document.getElementById("modal-title").value = r.title || "";
    document.getElementById("modal-artist").value = r.artist || "";
    document.getElementById("modal-album-artist").value = r.album_artist || r.artist || "";
    document.getElementById("modal-album").value = r.album || "";
    if (r.track_number) document.getElementById("modal-track-num").value = r.track_number;
    if (r.year) document.getElementById("modal-year").value = r.year;
    if (r.genre) document.getElementById("modal-genre").value = r.genre;
    document.getElementById("modal-mb-track-id").value = r.mb_track_id || "";
    document.getElementById("modal-mb-album-id").value = r.mb_album_id || "";
    document.getElementById("modal-mb-release-group-id").value = r.mb_release_group_id || "";
    document.getElementById("modal-mb-artist-id").value = r.mb_artist_id || "";
    document.getElementById("modal-mb-album-artist-id").value = r.mb_album_artist_id || "";

    document.getElementById("modal-cover-url").value = "";
    document.getElementById("modal-inherit-cover-track-id").value = "";
    renderModalOriginalCover(currentTrackId);
    syncAlbumCoverSuggestion();

    if (r.cover_url) {
        const candidateUrl = r.cover_url;
        loadProviderPreviewImage(candidateUrl, (displaySrc, w, h) => {
            if (document.getElementById("modal-track-id").value !== currentTrackId) return;
            document.getElementById("modal-cover-url").value = candidateUrl;
            document.getElementById("modal-inherit-cover-track-id").value = "";
            document.getElementById("modal-remove-cover").value = "0";
            setModalCoverImageState({
                imgSrc: displaySrc,
                badgeText: `${w}×${h}`,
                badgeColor: "text-emerald-300",
                titleAttr: "Nouvelle pochette sélectionnée",
            });
        });
    }
}