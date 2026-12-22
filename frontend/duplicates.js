// ============================================================================
// DÉDUPLICATION SÉCURISÉE (VERROUILLAGE PAR SIGNATURE STRICTE & MODALE PLEIN ÉCRAN)
// ============================================================================

let DUPLICATE_ALL_MATCHES = [];
let DUPLICATE_MATCHES = [];
let DUPLICATE_HAS_SEARCHED = false;
let DUPLICATE_MODE = "tracks";
let IGNORED_COUNTS_BY_MODE = { tracks: 0, fingerprint: 0, albums: 0, artists: 0 };
let ACTIVE_DUP_INDEX = 0;

let RENDERED_MODAL_PAIR_SIG = "";
let DEDUP_ACTION_LOCK_UNTIL = 0;
let DEDUP_SLIDE_DIRECTION = "";

let DUP_AUDIO_PLAYER = new Audio();
let DUP_PLAYING_ID = null;
let DEDUP_QUEUE = [];
let DEDUP_ACTIVE_TASK = null;
let DEDUP_TASK_SEQ = 0;
let DEDUP_BANNER_SHOWN = false;
let DEDUP_UNDO_STACK = [];

const CHECK_CIRCLE_SVG = `<svg class="w-4 h-4 text-emerald-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="m9 12 2 2 4-4"></path></svg>`;

async function ensureDedupLibrariesLoaded() {
    const libs = Array.isArray(window.MUSIC_LIBRARIES_CACHE)
        ? window.MUSIC_LIBRARIES_CACHE
        : (typeof MUSIC_LIBRARIES_CACHE !== "undefined" && Array.isArray(MUSIC_LIBRARIES_CACHE) ? MUSIC_LIBRARIES_CACHE : []);
    if (libs.length > 0) return libs;
    if (typeof ensureMusicLibrariesLoaded === "function") {
        try { await ensureMusicLibrariesLoaded(); } catch (_) {}
    }
    return Array.isArray(window.MUSIC_LIBRARIES_CACHE)
        ? window.MUSIC_LIBRARIES_CACHE
        : (typeof MUSIC_LIBRARIES_CACHE !== "undefined" && Array.isArray(MUSIC_LIBRARIES_CACHE) ? MUSIC_LIBRARIES_CACHE : []);
}

function isDuplicateSideReadonly(item) {
    if (!item || typeof item !== "object") return false;
    if (item.readonly === true || item.is_readonly === true || item.ro === true) return true;
    if (typeof isTrackRoRow === "function") {
        if (item.id && isTrackRoRow(item)) return true;
        if (Array.isArray(item.tracks) && item.tracks.some(tr => isTrackRoRow(tr))) return true;
    }
    const libs = Array.isArray(window.MUSIC_LIBRARIES_CACHE)
        ? window.MUSIC_LIBRARIES_CACHE
        : (typeof MUSIC_LIBRARIES_CACHE !== "undefined" && Array.isArray(MUSIC_LIBRARIES_CACHE) ? MUSIC_LIBRARIES_CACHE : []);

    const checkTrackObj = (t) => {
        if (!t || typeof t !== "object") return false;
        if (t.readonly === true || t.is_readonly === true || t.ro === true) return true;
        if (t.library_id !== undefined && t.library_id !== null) {
            const found = libs.find(l => Number(l.id) === Number(t.library_id));
            if (found && (found.readonly || found.is_readonly)) return true;
        }
        const fp = String(t.filepath || t.path || "").replace(/\\/g, "/");
        if (fp) {
            for (const l of libs) {
                const lp = String(l.path || "").replace(/\\/g, "/").replace(/\/+$/, "");
                if (lp && (fp === lp || fp.startsWith(lp + "/")) && (l.readonly || l.is_readonly)) {
                    return true;
                }
            }
        }
        return false;
    };

    if (checkTrackObj(item)) return true;
    if (Array.isArray(item.tracks) && item.tracks.some(checkTrackObj)) return true;
    if (Array.isArray(item.folder_paths)) {
        for (const rawFp of item.folder_paths) {
            const fp = String(rawFp || "").replace(/\\/g, "/");
            for (const l of libs) {
                const lp = String(l.path || "").replace(/\\/g, "/").replace(/\/+$/, "");
                if (lp && (fp === lp || fp.startsWith(lp + "/")) && (l.readonly || l.is_readonly)) {
                    return true;
                }
            }
        }
    }
    return false;
}

function isActionBlockedByReadonly(pair, action, mode = DUPLICATE_MODE) {
    if (!pair) return false;
    if (mode === "albums" || mode === "artists") {
        return isDuplicateSideReadonly(pair.item_a) || isDuplicateSideReadonly(pair.item_b);
    }
    const targetToDelete = action === "keep_a" ? pair.item_b : (action === "keep_b" ? pair.item_a : null);
    return isDuplicateSideReadonly(targetToDelete);
}
window.isDuplicateSideReadonly = isDuplicateSideReadonly;
window.isActionBlockedByReadonly = isActionBlockedByReadonly;
function renderDuplicateLibraryBadge(item) {
    if (!item || typeof item !== "object") return "";
    const libs = Array.isArray(window.MUSIC_LIBRARIES_CACHE)
        ? window.MUSIC_LIBRARIES_CACHE
        : (typeof MUSIC_LIBRARIES_CACHE !== "undefined" && Array.isArray(MUSIC_LIBRARIES_CACHE) ? MUSIC_LIBRARIES_CACHE : []);

    const isRo = isDuplicateSideReadonly(item);
    if (libs.length <= 1) {
        return "";
    }

    const findLibForPath = (rawFp) => {
        const fp = String(rawFp || "").replace(/\\/g, "/");
        if (!fp) return null;
        const sorted = [...libs].filter(l => l && l.path).sort((a, b) => String(b.path).length - String(a.path).length);
        for (const l of sorted) {
            const lp = String(l.path).replace(/\\/g, "/").replace(/\/+$/, "");
            if (lp && (fp === lp || fp.startsWith(lp + "/"))) return l;
        }
        return null;
    };

    const matchedLibs = new Map();
    const registerObj = (obj) => {
        if (!obj || typeof obj !== "object") return;
        if (obj.library_id !== undefined && obj.library_id !== null) {
            const byId = libs.find(l => Number(l.id) === Number(obj.library_id));
            if (byId) {
                matchedLibs.set(byId.id, byId);
                return;
            }
        }
        const byPath = findLibForPath(obj.filepath || obj.path);
        if (byPath) matchedLibs.set(byPath.id, byPath);
    };

    registerObj(item);
    if (Array.isArray(item.tracks)) item.tracks.forEach(registerObj);
    if (Array.isArray(item.folder_paths)) {
        item.folder_paths.forEach(fp => {
            const byFp = findLibForPath(fp);
            if (byFp) matchedLibs.set(byFp.id, byFp);
        });
    }

    const foundList = [...matchedLibs.values()];
    let libName = foundList.length === 1
        ? (foundList[0].name || foundList[0].path || "Bibliothèque")
        : (foundList.length > 1 ? foundList.map(l => l.name || l.path).join(" + ") : "");

    if (!libName) {
        return isRo
            ? `<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40" title="Bibliothèque en lecture seule (:ro)">ReadOnly</span>`
            : "";
    }

    const label = isRo ? `${libName} (ReadOnly)` : libName;
    const colorClasses = isRo
        ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
        : "bg-slate-800/90 text-slate-200 border border-slate-600/80";
    const titleText = isRo
        ? `Bibliothèque « ${libName} » en lecture seule (:ro)`
        : `Bibliothèque « ${libName} »`;

    return `<span class="px-2 py-0.5 rounded text-[10px] font-semibold tracking-wide ${colorClasses} truncate max-w-[200px]" title="${escapeHtml(titleText)}">${escapeHtml(label)}</span>`;
}
window.renderDuplicateLibraryBadge = renderDuplicateLibraryBadge;

function getStrictPairSignature(match, mode = DUPLICATE_MODE) {
    if (!match || typeof match !== "object") return "";
    const pk = match.pair_key ? String(match.pair_key) : "";
    const a = match.item_a || {};
    const b = match.item_b || {};
    const idA = a.id ?? a.group_key ?? a.label ?? a.filepath ?? "";
    const idB = b.id ?? b.group_key ?? b.label ?? b.filepath ?? "";
    return `${mode}::${pk}::${idA}::${idB}`;
}

function resolveVerifiedMatchForAction(expectedSig) {
    const now = Date.now();
    if (now < DEDUP_ACTION_LOCK_UNTIL) return null;
    if (!expectedSig || !Array.isArray(DUPLICATE_MATCHES) || DUPLICATE_MATCHES.length === 0) return null;

    const modal = document.getElementById("dedup-fullscreen-modal");
    const isModalOpen = Boolean(modal && !modal.classList.contains("hidden"));
    if (isModalOpen && RENDERED_MODAL_PAIR_SIG && RENDERED_MODAL_PAIR_SIG !== expectedSig) {
        dedupSingleToast(
            showErrorToast,
            "Sécurité anti-désynchronisation",
            "L'affichage vient d'être resynchronisé : aucune modification n'a été appliquée."
        );
        renderDuplicates();
        return null;
    }
    const idx = DUPLICATE_MATCHES.findIndex(m => getStrictPairSignature(m) === expectedSig);
    if (idx === -1) {
        renderDuplicates();
        return null;
    }
    DEDUP_ACTION_LOCK_UNTIL = now + 140;
    return { match: DUPLICATE_MATCHES[idx], idx };
}

function matchesLibraryStyleQuery(haystackRaw, queryRaw) {
    const q = String(queryRaw || "").trim();
    if (!q) return true;
    const rawHay = String(haystackRaw || "");
    const normHay = typeof normalizeSearchText === "function" ? normalizeSearchText(rawHay) : rawHay.toLowerCase();

    const regexMatch = q.match(/^\/(.+)\/([a-z]*)$/i);
    if (regexMatch) {
        try {
            const rx = new RegExp(regexMatch[1], regexMatch[2] || "i");
            return rx.test(rawHay);
        } catch (_) {
            return normHay.includes(q.toLowerCase());
        }
    }

    const tokenRegex = /"([^"]+)"|(\S+)/g;
    let match;
    while ((match = tokenRegex.exec(q)) !== null) {
        if (match[1] !== undefined) {
            if (!rawHay.includes(match[1])) return false;
        } else if (match[2] !== undefined) {
            const tokNorm = typeof normalizeSearchText === "function" ? normalizeSearchText(match[2]) : match[2].toLowerCase();
            if (tokNorm && !normHay.includes(tokNorm)) return false;
        }
    }
    return true;
}

function matchesDedupQuery(match, rawQuery) {
    const q = String(rawQuery || "").trim();
    if (!q) return true;
    const parts = [];
    for (const side of [match?.item_a, match?.item_b]) {
        if (!side || typeof side !== "object") continue;
        for (const k of ["title", "artist", "album", "label", "filename", "filepath"]) {
            if (side[k]) parts.push(String(side[k]));
        }
    }
    return matchesLibraryStyleQuery(parts.join(" • "), q);
}

function onDedupSearchInput() {
    if (!DUPLICATE_HAS_SEARCHED) return;
    ACTIVE_DUP_INDEX = 0;
    applyDuplicateFilter();
    renderDuplicates();
}
window.onDedupSearchInput = onDedupSearchInput;

function getDuplicateSortKeyName(m) {
    const a = m?.item_a || {};
    const b = m?.item_b || {};
    return String(a.title || a.album || a.label || a.filename || b.title || b.album || b.label || b.filename || "").toLowerCase();
}

function getDuplicateSortMetric(m) {
    const a = m?.item_a || {};
    const b = m?.item_b || {};
    const sa = Number(a.filesize || a.file_size || a.bitrate || a.track_count || 0);
    const sb = Number(b.filesize || b.file_size || b.bitrate || b.track_count || 0);
    return Math.max(sa, sb);
}

function sortDuplicateMatches(list) {
    const sortBy = document.getElementById("dedup-sort")?.value || "sim_desc";
    const arr = [...list];
    if (sortBy === "sim_asc") {
        arr.sort((x, y) => Number(x.similarity || 0) - Number(y.similarity || 0));
    } else if (sortBy === "name_asc") {
        arr.sort((x, y) => getDuplicateSortKeyName(x).localeCompare(getDuplicateSortKeyName(y), "fr", { numeric: true, sensitivity: "base" }));
    } else if (sortBy === "size_desc") {
        arr.sort((x, y) => getDuplicateSortMetric(y) - getDuplicateSortMetric(x));
    } else {
        arr.sort((x, y) => Number(y.similarity || 0) - Number(x.similarity || 0));
    }
    return arr;
}

function onDedupSortChange() {
    if (!DUPLICATE_HAS_SEARCHED) return;
    ACTIVE_DUP_INDEX = 0;
    applyDuplicateFilter();
    renderDuplicates();
}
window.onDedupSortChange = onDedupSortChange;

function applyDuplicateFilter() {
    const showIgnored = Boolean(document.getElementById("dedup-show-ignored")?.checked);
    const qVal = (document.getElementById("dedup-search")?.value || "").trim();
    const baseList = (showIgnored
        ? [...DUPLICATE_ALL_MATCHES]
        : DUPLICATE_ALL_MATCHES.filter(m => !m.ignored)
    ).filter(m => matchesDedupQuery(m, qVal));
    DUPLICATE_MATCHES = sortDuplicateMatches(baseList);
    if (ACTIVE_DUP_INDEX >= DUPLICATE_MATCHES.length) {
        ACTIVE_DUP_INDEX = Math.max(0, DUPLICATE_MATCHES.length - 1);
    }
    if (ACTIVE_DUP_INDEX < 0) ACTIVE_DUP_INDEX = 0;
    updateDedupIgnoredCounter();
}

function lockBackgroundForDedupModal() {
    if (document.body.dataset.dedupScrollLocked === "1") return;
    document.body.dataset.dedupScrollLocked = "1";
    document.body.dataset.prevOverflow = document.body.style.overflow || "";
    document.documentElement.dataset.prevOverflow = document.documentElement.style.overflow || "";
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
}

function unlockBackgroundForDedupModal() {
    if (document.body.dataset.dedupScrollLocked !== "1") return;
    delete document.body.dataset.dedupScrollLocked;
    document.body.style.overflow = document.body.dataset.prevOverflow || "";
    document.documentElement.style.overflow = document.documentElement.dataset.prevOverflow || "";
}

function isDedupFullscreenModalOpen() {
    const modal = document.getElementById("dedup-fullscreen-modal");
    return Boolean(modal && !modal.classList.contains("hidden"));
}

function openDedupFullscreenModal() {
    const modal = document.getElementById("dedup-fullscreen-modal");
    if (!modal) return;
    if (document.activeElement && typeof document.activeElement.blur === "function") document.activeElement.blur();
    modal.classList.remove("hidden");
    modal.classList.add("flex");
    lockBackgroundForDedupModal();
    syncDedupFullscreenModal();
}
window.openDedupFullscreenModal = openDedupFullscreenModal;

function closeDedupFullscreenModal() {
    const modal = document.getElementById("dedup-fullscreen-modal");
    if (!modal) return;
    stopDupAudio();
    modal.classList.add("hidden");
    modal.classList.remove("flex");
    RENDERED_MODAL_PAIR_SIG = "";
    unlockBackgroundForDedupModal();
    renderDuplicatesSummaryBox();
}
window.closeDedupFullscreenModal = closeDedupFullscreenModal;

function getActiveDedupCriteriaBadges() {
    const badges = [];
    const modeEl = document.getElementById("dedup-mode");
    const modeLabel = modeEl?.selectedOptions?.[0]?.textContent?.trim();
    if (modeLabel) badges.push(`Cible : ${modeLabel}`);
    const libEl = document.getElementById("dedup-library-select");
    if (libEl && libEl.value) {
        const libLabel = libEl.selectedOptions?.[0]?.textContent?.trim();
        if (libLabel) badges.push(`Bibliothèque : ${libLabel}`);
    }
    const thresh = document.getElementById("dedup-threshold")?.value;
    if (thresh !== undefined && thresh !== "") badges.push(`Similarité ≥ ${thresh}%`);
    const q = (document.getElementById("dedup-search")?.value || "").trim();
    if (q) badges.push(`Filtre : ${q}`);
    const sortEl = document.getElementById("dedup-sort");
    const sortVal = sortEl?.value || "sim_desc";
    if (sortVal !== "sim_desc") {
        const sLabel = sortEl?.selectedOptions?.[0]?.textContent?.trim();
        if (sLabel) badges.push(`Tri : ${sLabel}`);
    }
    const crossCb = document.getElementById("dedup-allow-cross-lib");
    if (crossCb && !crossCb.disabled && crossCb.checked) badges.push("Entre 2 bibliothèques");
    if (document.getElementById("dedup-show-ignored")?.checked) badges.push("Inclut les ignorés");
    return badges;
}

function renderDedupModalCriteria() {
    const wrap = document.getElementById("dedup-modal-criteria-wrap");
    const box = document.getElementById("dedup-modal-criteria");
    if (!box) return;
    const badges = getActiveDedupCriteriaBadges();
    if (!badges.length) {
        box.innerHTML = "";
        if (wrap) wrap.classList.add("hidden");
        return;
    }
    if (wrap) wrap.classList.remove("hidden");
    box.innerHTML = badges.map(b =>
        `<span class="px-2.5 py-1 rounded-lg text-xs bg-slate-800/90 text-slate-300 border border-slate-700/80">${escapeHtml(b)}</span>`
    ).join("");
}

function showDedupModalLoading() {
    const modal = document.getElementById("dedup-fullscreen-modal");
    const body = document.getElementById("dedup-fullscreen-body");
    const counter = document.getElementById("dedup-modal-counter");
    if (!modal) return;
    if (document.activeElement && typeof document.activeElement.blur === "function") document.activeElement.blur();
    modal.classList.remove("hidden");
    modal.classList.add("flex");
    lockBackgroundForDedupModal();
    RENDERED_MODAL_PAIR_SIG = "";
    if (counter) counter.textContent = "...";
    renderDedupModalCriteria();
    if (body) {
        body.innerHTML = `
            <div class="m-auto py-16 flex flex-col items-center justify-center gap-3 text-sm text-blue-300">
                ${typeof SPINNER_SVG !== "undefined" ? SPINNER_SVG : ""}
                <span>Recherche des doublons en cours...</span>
            </div>`;
    }
    if (typeof lucide !== "undefined") lucide.createIcons();
}
window.showDedupModalLoading = showDedupModalLoading;

window.addEventListener("beforeunload", (e) => {
    if (DEDUP_QUEUE.length > 0 || DEDUP_ACTIVE_TASK !== null) {
        e.preventDefault();
        e.returnValue = "";
    }
});

DUP_AUDIO_PLAYER.addEventListener("ended", () => {
    DUP_PLAYING_ID = null;
    updateDupPlayButtons();
});

function stopDupAudio() {
    DUP_AUDIO_PLAYER.pause();
    DUP_AUDIO_PLAYER.removeAttribute("src");
    DUP_PLAYING_ID = null;
    updateDupPlayButtons();
}

function toggleDupAudio(trackId) {
    if (DUP_PLAYING_ID === trackId) {
        stopDupAudio();
        return;
    }
    DUP_PLAYING_ID = trackId;
    DUP_AUDIO_PLAYER.src = `/api/tracks/${trackId}/stream?token=${encodeURIComponent(TOKEN)}`;
    DUP_AUDIO_PLAYER.play().catch(() => {
        DUP_PLAYING_ID = null;
        updateDupPlayButtons();
    });
    updateDupPlayButtons();
}
window.toggleDupAudio = toggleDupAudio;

function updateDupPlayButtons() {
    document.querySelectorAll("[data-dup-play-id]").forEach(btn => {
        const id = Number(btn.dataset.dupPlayId);
        const isPlaying = id === DUP_PLAYING_ID;
        btn.innerHTML = isPlaying
            ? `<i data-lucide="square" class="w-3.5 h-3.5"></i> <span>Stop</span>`
            : `<i data-lucide="play" class="w-3.5 h-3.5"></i> <span>Écouter</span>`;
        btn.classList.toggle("bg-blue-600", isPlaying);
        btn.classList.toggle("text-white", isPlaying);
        btn.classList.toggle("bg-slate-800", !isPlaying);
        btn.classList.toggle("text-slate-300", !isPlaying);
    });
    if (typeof lucide !== "undefined") lucide.createIcons();
}

function clearAllActiveToasts() {
    document.querySelectorAll("[data-undo-toast='1'], .toast, .jelly-toast").forEach(el => {
        try { el.remove(); } catch (_) {}
    });
    const container = document.getElementById("toast-container") || document.getElementById("toasts");
    if (container) container.innerHTML = "";
}

function dedupSingleToast(fn, ...args) {
    clearAllActiveToasts();
    if (typeof fn === "function") return fn(...args);
}

function _syncDedupCrossLibControlState(libCount) {
    const wrap = document.getElementById("dedup-cross-lib-wrap");
    const cb = document.getElementById("dedup-allow-cross-lib");
    const sel = document.getElementById("dedup-library-select");
    const libs = Array.isArray(window.MUSIC_LIBRARIES_CACHE) ? window.MUSIC_LIBRARIES_CACHE : [];
    const count = typeof libCount === "number" ? libCount : libs.length;
    if (!wrap) return;
    if (count > 1) {
        wrap.classList.remove("hidden");
        wrap.classList.add("flex");
    } else {
        wrap.classList.add("hidden");
        wrap.classList.remove("flex");
    }
    const lockedByLib = Boolean(sel && sel.value);
    if (cb) {
        cb.disabled = lockedByLib || count <= 1;
        if (lockedByLib || count <= 1) cb.checked = false;
    }
    wrap.classList.toggle("opacity-50", lockedByLib);
    wrap.classList.toggle("cursor-not-allowed", lockedByLib);
    wrap.classList.toggle("cursor-pointer", !lockedByLib);
    wrap.title = lockedByLib ? "Désactivé lorsqu'une bibliothèque spécifique est sélectionnée" : "";
}

function syncDedupLibrarySelectOptions(libs) {
    const wrap = document.getElementById("dedup-library-wrap");
    const searchWrap = document.getElementById("dedup-search-wrap");
    const sel = document.getElementById("dedup-library-select");
    if (!wrap || !sel) return;
    const list = Array.isArray(libs)
        ? libs
        : (Array.isArray(window.MUSIC_LIBRARIES_CACHE) ? window.MUSIC_LIBRARIES_CACHE : []);
    const prevVal = sel.value;
    if (list.length <= 1) {
        wrap.classList.add("hidden");
        sel.value = "";
        if (searchWrap) {
            searchWrap.classList.remove("sm:col-span-7");
            searchWrap.classList.add("sm:col-span-12");
        }
        return;
    }
    wrap.classList.remove("hidden");
    if (searchWrap) {
        searchWrap.classList.remove("sm:col-span-12");
        searchWrap.classList.add("sm:col-span-7");
    }
    const opts = [`<option value="">Toutes les bibliothèques</option>`];
    for (const l of list) {
        if (!l || l.id === undefined || l.id === null) continue;
        const suffix = (l.readonly || l.is_readonly) ? " (ReadOnly)" : (l.is_fixed ? " (Fixe)" : "");
        opts.push(`<option value="${escapeHtml(String(l.id))}">${escapeHtml(String(l.name || l.path || l.id))}${escapeHtml(suffix)}</option>`);
    }
    sel.innerHTML = opts.join("");
    if (prevVal && [...sel.options].some(o => o.value === prevVal)) {
        sel.value = prevVal;
    }
}
window.syncDedupLibrarySelectOptions = syncDedupLibrarySelectOptions;

function onDedupLibraryChange() {
    _syncDedupCrossLibControlState();
    onDedupModeChange();
}
window.onDedupLibraryChange = onDedupLibraryChange;

function syncDedupCrossLibVisibility(libCount) {
    const libs = Array.isArray(window.MUSIC_LIBRARIES_CACHE) ? window.MUSIC_LIBRARIES_CACHE : [];
    const count = typeof libCount === "number" ? libCount : libs.length;
    syncDedupLibrarySelectOptions(libs);
    _syncDedupCrossLibControlState(count);
}
window.syncDedupCrossLibVisibility = syncDedupCrossLibVisibility;

async function loadIgnoredDuplicatesCounts() {
    try {
        const res = await apiFetch("/api/duplicates/ignored-counts");
        if (res.ok) {
            IGNORED_COUNTS_BY_MODE = await res.json();
            updateDedupIgnoredCounter();
        }
    } catch (_) {}
}

function updateDedupIgnoredCounter() {
    const countEl = document.getElementById("dedup-ignored-count");
    if (!countEl) return;
    const selectedMode = document.getElementById("dedup-mode")?.value || DUPLICATE_MODE;
    if (DUPLICATE_HAS_SEARCHED && DUPLICATE_MODE === selectedMode) {
        const cnt = DUPLICATE_ALL_MATCHES.filter(m => m.ignored).length;
        IGNORED_COUNTS_BY_MODE[selectedMode] = cnt;
        countEl.textContent = cnt;
    } else {
        countEl.textContent = IGNORED_COUNTS_BY_MODE[selectedMode] || 0;
    }
}

function onDedupModeChange() {
    stopDupAudio();
    if (typeof syncUrlState === "function") syncUrlState(false);
    DUPLICATE_HAS_SEARCHED = false;
    DUPLICATE_ALL_MATCHES = [];
    DUPLICATE_MATCHES = [];
    DEDUP_UNDO_STACK = [];
    RENDERED_MODAL_PAIR_SIG = "";
    if (getDedupPendingCount() === 0) DEDUP_BANNER_SHOWN = false;
    updateDedupIgnoredCounter();
    renderDuplicatesSummaryBox();
}

function onToggleDedupShowIgnored() {
    if (!DUPLICATE_HAS_SEARCHED) return;
    ACTIVE_DUP_INDEX = 0;
    applyDuplicateFilter();
    renderDuplicates();
}

async function runDeduplication() {
    await ensureDedupLibrariesLoaded();
    showDedupModalLoading();
    stopDupAudio();
    const mode = document.getElementById("dedup-mode").value;
    const threshold = document.getElementById("dedup-threshold").value;
    const q = (document.getElementById("dedup-search")?.value || "").trim();
    const libId = (document.getElementById("dedup-library-select")?.value || "").trim();
    const allowCross = !libId && Boolean(document.getElementById("dedup-allow-cross-lib")?.checked);

    setButtonLoading("btn-run-dedup", true, "Analyse...");
    try {
        const libParam = libId ? `&library_id=${encodeURIComponent(libId)}` : "";
        const res = await apiFetch(`/api/duplicates?mode=${encodeURIComponent(mode)}&threshold=${encodeURIComponent(threshold)}&q=${encodeURIComponent(q)}&allow_cross_library=${allowCross}${libParam}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        DUPLICATE_ALL_MATCHES = await res.json();
        DUPLICATE_MODE = mode;
        DUPLICATE_HAS_SEARCHED = true;
        ACTIVE_DUP_INDEX = 0;
        DEDUP_UNDO_STACK = [];
        if (getDedupPendingCount() === 0) DEDUP_BANNER_SHOWN = false;
        applyDuplicateFilter();
    } catch (err) {
        dedupSingleToast(showErrorToast, "Erreur lors de la recherche", err?.message || "Impossible de récupérer les doublons.");
        DUPLICATE_ALL_MATCHES = [];
        DUPLICATE_MATCHES = [];
    } finally {
        setButtonLoading("btn-run-dedup", false);
    }
    renderDuplicates();
}
window.runDeduplication = runDeduplication;

// --- FILE DE TRAITEMENT ASYNCHRONE & PILE UNDO ---

const DEDUP_GRACE_PERIOD_MS = 20000;
let DEDUP_GRACE_TIMER = null;

function pruneExpiredDedupUndo() {
    if (!Array.isArray(DEDUP_UNDO_STACK) || DEDUP_UNDO_STACK.length === 0) return false;
    const now = Date.now();
    let barrierIdx = -1;
    for (let i = 0; i < DEDUP_UNDO_STACK.length; i++) {
        const entry = DEDUP_UNDO_STACK[i];
        if (entry && entry.type === "delete" && typeof entry.expiresAt === "number" && now >= entry.expiresAt) {
            barrierIdx = i;
        }
    }
    if (barrierIdx >= 0) {
        // Tout jusqu'à l'élément définitivement supprimé devient non modifiable
        DEDUP_UNDO_STACK.splice(0, barrierIdx + 1);
        return true;
    }
    return false;
}

function scheduleDedupGraceRefresh() {
    if (DEDUP_GRACE_TIMER) {
        clearTimeout(DEDUP_GRACE_TIMER);
        DEDUP_GRACE_TIMER = null;
    }
    const now = Date.now();
    let nextExpiry = Infinity;
    for (const entry of DEDUP_UNDO_STACK) {
        if (entry && entry.type === "delete" && typeof entry.expiresAt === "number" && entry.expiresAt > now) {
            if (entry.expiresAt < nextExpiry) nextExpiry = entry.expiresAt;
        }
    }
    if (nextExpiry < Infinity) {
        DEDUP_GRACE_TIMER = setTimeout(() => {
            DEDUP_GRACE_TIMER = null;
            if (pruneExpiredDedupUndo()) {
                refreshDedupModalTopSlotOnly();
            }
            scheduleDedupGraceRefresh();
        }, Math.max(50, nextExpiry - now + 40));
    }
}

function buildDedupTopSlotHtml(idx) {
    pruneExpiredDedupUndo();
    const lastUndo = (Array.isArray(DEDUP_UNDO_STACK) && DEDUP_UNDO_STACK.length > 0)
        ? DEDUP_UNDO_STACK[DEDUP_UNDO_STACK.length - 1]
        : null;
    const prevMatchInList = idx > 0 ? DUPLICATE_MATCHES[idx - 1] : null;

    if (lastUndo) {
        const actionTag = lastUndo.type === "delete" ? "Supprimé" : (lastUndo.type === "skip" ? "Précédent" : "Ignoré");
        return `
            <button type="button" onclick="prevDuplicate()"
                class="max-w-full px-3.5 py-1.5 rounded-xl bg-slate-800/70 hover:bg-slate-800 border border-slate-700/80 text-xs text-slate-300 hover:text-white inline-flex items-center gap-2 opacity-75 hover:opacity-100 transition">
                <i data-lucide="undo-2" class="w-3.5 h-3.5 text-blue-400 shrink-0"></i>
                <span class="truncate">Annuler (${actionTag} : ${escapeHtml(lastUndo.label || "action précédente")})</span>
                <kbd class="px-1.5 py-0.5 text-[10px] font-mono rounded bg-black/30 border border-white/10 shrink-0">↑</kbd>
            </button>`;
    }
    if (prevMatchInList) {
        return `
            <button type="button" onclick="prevDuplicate()"
                class="max-w-full px-3.5 py-1.5 rounded-xl bg-slate-800/60 hover:bg-slate-800 border border-slate-700/70 text-xs text-slate-300 hover:text-white inline-flex items-center gap-2 opacity-70 hover:opacity-100 transition">
                <i data-lucide="chevron-up" class="w-3.5 h-3.5 text-slate-400 shrink-0"></i>
                <span class="truncate">Précédent : ${escapeHtml(getDuplicatePairLabel(prevMatchInList))}</span>
                <kbd class="px-1.5 py-0.5 text-[10px] font-mono rounded bg-black/30 border border-white/10 shrink-0">↑</kbd>
            </button>`;
    }
    return "";
}

function refreshDedupModalTopSlotOnly() {
    const topSlotEl = document.getElementById("dedup-modal-top-slot");
    if (!topSlotEl) return;
    topSlotEl.innerHTML = buildDedupTopSlotHtml(Number(ACTIVE_DUP_INDEX || 0));
    if (typeof lucide !== "undefined") lucide.createIcons();
}

function pushDedupUndo(entry) {
    if (!entry) return;
    if (entry.type === "delete" && typeof entry.expiresAt !== "number") {
        entry.expiresAt = Date.now() + DEDUP_GRACE_PERIOD_MS;
    }
    DEDUP_UNDO_STACK.push(entry);
    if (DEDUP_UNDO_STACK.length > 50) DEDUP_UNDO_STACK.shift();
    scheduleDedupGraceRefresh();
}

function getDedupPendingCount() {
    return DEDUP_QUEUE.length + (DEDUP_ACTIVE_TASK ? 1 : 0);
}

function updateDedupQueueBanner() {
    const pending = getDedupPendingCount();
    if (pending > 0) DEDUP_BANNER_SHOWN = true;

    const modalPill = document.getElementById("dedup-modal-queue-pill");
    if (modalPill) {
        if (pending > 0) {
            modalPill.classList.remove("hidden");
            modalPill.classList.add("inline-flex");
            modalPill.innerHTML = `${SPINNER_SVG} <span>${pending} en cours</span>`;
        } else {
            modalPill.classList.add("hidden");
            modalPill.classList.remove("inline-flex");
            modalPill.innerHTML = "";
        }
    }

    const banner = document.getElementById("dedup-queue-banner");
    if (!banner) return;
    if (!DEDUP_BANNER_SHOWN) {
        banner.classList.add("hidden");
        banner.innerHTML = "";
        return;
    }
    banner.classList.remove("hidden");
    if (pending > 0) {
        const currentLabel = DEDUP_ACTIVE_TASK ? DEDUP_ACTIVE_TASK.label : (DEDUP_QUEUE[0]?.label || "");
        banner.className = "flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-blue-950/35 border border-blue-500/40 text-xs transition-colors";
        banner.innerHTML = `
            <div class="flex items-center gap-2 min-w-0">
                ${SPINNER_SVG}
                <span class="font-semibold text-blue-300 shrink-0">File de traitement (${pending}) :</span>
                <span class="text-slate-300 truncate">${escapeHtml(currentLabel)}</span>
            </div>
            <span class="text-[11px] text-slate-400 shrink-0">Opération en file d'attente</span>`;
    } else {
        banner.className = "flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-950/25 border border-emerald-500/35 text-xs transition-colors";
        banner.innerHTML = `
            <div class="flex items-center gap-2 min-w-0">
                ${CHECK_CIRCLE_SVG}
                <span class="font-semibold text-emerald-300">Tous les traitements sont appliqués</span>
            </div>`;
    }
}

function enqueueDedupTask(task) {
    DEDUP_BANNER_SHOWN = true;
    DEDUP_QUEUE.push({ id: ++DEDUP_TASK_SEQ, ...task });
    updateDedupQueueBanner();
    processDedupQueue();
}

async function processDedupQueue() {
    if (DEDUP_ACTIVE_TASK || DEDUP_QUEUE.length === 0) return;
    const task = DEDUP_QUEUE.shift();
    DEDUP_ACTIVE_TASK = task;
    updateDedupQueueBanner();
    try {
        await task.execute();
    } catch (err) {
        console.error("Erreur file de traitement doublons:", err);
        if (typeof task.rollback === "function") task.rollback();
        dedupSingleToast(showErrorToast, task.errorTitle || "Échec du traitement", err?.message || task.errorSubtitle || "L'opération n'a pas pu aboutir.");
    } finally {
        DEDUP_ACTIVE_TASK = null;
        updateDedupQueueBanner();
        if (DEDUP_QUEUE.length > 0) processDedupQueue();
    }
}

function getDuplicatePairLabel(match, mode = DUPLICATE_MODE) {
    if (!match) return "";
    if (mode === "albums") return `${match.item_a?.album || "Album A"} ↔ ${match.item_b?.album || "Album B"}`;
    if (mode === "artists") return `${match.item_a?.label || "Artiste A"} ↔ ${match.item_b?.label || "Artiste B"}`;
    return `${match.item_a?.title || match.item_a?.filename || "Piste A"} ↔ ${match.item_b?.title || match.item_b?.filename || "Piste B"}`;
}

async function prevDuplicate() {
    const now = Date.now();
    if (now < DEDUP_ACTION_LOCK_UNTIL) return;
    DEDUP_ACTION_LOCK_UNTIL = now + 160;

    if (pruneExpiredDedupUndo()) refreshDedupModalTopSlotOnly();

    if (Array.isArray(DEDUP_UNDO_STACK) && DEDUP_UNDO_STACK.length > 0) {
        const last = DEDUP_UNDO_STACK.pop();
        stopDupAudio();
        DEDUP_SLIDE_DIRECTION = "prev";

        if (last.type === "skip") {
            ACTIVE_DUP_INDEX = Math.max(0, Math.min(typeof last.prevIndex === "number" ? last.prevIndex : ACTIVE_DUP_INDEX - 1, Math.max(0, DUPLICATE_MATCHES.length - 1)));
            renderDuplicates();
            return;
        }

        if (last.type === "ignore") {
            const target = DUPLICATE_ALL_MATCHES.find(x => (last.pairKey && x.pair_key === last.pairKey) || (getStrictPairSignature(x, last.mode) === last.sig));
            if (target) target.ignored = false;
            else if (last.matchSnapshot) DUPLICATE_ALL_MATCHES.unshift({ ...last.matchSnapshot, ignored: false });
            applyDuplicateFilter();
            const restoredIdx = DUPLICATE_MATCHES.findIndex(x => (last.pairKey && x.pair_key === last.pairKey) || (getStrictPairSignature(x, last.mode) === last.sig));
            if (restoredIdx >= 0) ACTIVE_DUP_INDEX = restoredIdx;
            else if (typeof last.prevIndex === "number") ACTIVE_DUP_INDEX = Math.max(0, Math.min(last.prevIndex, Math.max(0, DUPLICATE_MATCHES.length - 1)));
            else ACTIVE_DUP_INDEX = Math.max(0, ACTIVE_DUP_INDEX - 1);
            renderDuplicates();

            if (last.pairKey) {
                try {
                    await apiFetch("/api/duplicates/unignore", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ mode: last.mode || DUPLICATE_MODE, pair_key: last.pairKey }),
                    });
                    await loadIgnoredDuplicatesCounts();
                    dedupSingleToast(showInfoToast, "Ignorance annulée", last.label || "");
                } catch (_) {}
            }
            return;
        }

        if (last.type === "delete" && last.payload) {
            if (typeof last.expiresAt === "number" && Date.now() >= last.expiresAt) {
                refreshDedupModalTopSlotOnly();
                return;
            }
            const { trashId, deletedTrack, removedPairs, targetPairKey } = last.payload;
            if (trashId) {
                try {
                    const res = await apiFetch(`/api/tracks/restore/${trashId}`, { method: "POST" });
                    if (res && res.ok) {
                        const restoredTrack = await res.json();
                        if (Array.isArray(ALL_TRACKS)) ALL_TRACKS.push(restoredTrack);
                        if (typeof updateMissingCounters === "function") updateMissingCounters();
                        if (typeof renderLibrary === "function") renderLibrary({ silent: true });
                        if (Array.isArray(removedPairs)) {
                            removedPairs.forEach(({ index, match }) => {
                                const updatedMatch = { ...match };
                                if (updatedMatch.item_a?.filepath === restoredTrack.filepath || updatedMatch.item_a?.id === deletedTrack?.id) updatedMatch.item_a = { ...updatedMatch.item_a, id: restoredTrack.id };
                                if (updatedMatch.item_b?.filepath === restoredTrack.filepath || updatedMatch.item_b?.id === deletedTrack?.id) updatedMatch.item_b = { ...updatedMatch.item_b, id: restoredTrack.id };
                                if (!DUPLICATE_ALL_MATCHES.some(x => x.pair_key && updatedMatch.pair_key && x.pair_key === updatedMatch.pair_key)) {
                                    DUPLICATE_ALL_MATCHES.splice(Math.min(index, DUPLICATE_ALL_MATCHES.length), 0, updatedMatch);
                                }
                            });
                        }
                        applyDuplicateFilter();
                        const restoredIdx = targetPairKey ? DUPLICATE_MATCHES.findIndex(x => x.pair_key === targetPairKey) : -1;
                        if (restoredIdx >= 0) ACTIVE_DUP_INDEX = restoredIdx;
                        else if (typeof last.payload?.prevIndex === "number") ACTIVE_DUP_INDEX = Math.max(0, Math.min(last.payload.prevIndex, Math.max(0, DUPLICATE_MATCHES.length - 1)));
                        else ACTIVE_DUP_INDEX = Math.max(0, ACTIVE_DUP_INDEX - 1);
                        renderDuplicates();
                        dedupSingleToast(showInfoToast, "Suppression annulée", deletedTrack?.title || deletedTrack?.filename || "");
                    } else {
                        dedupSingleToast(showErrorToast, "Annulation expirée", "Le délai de restauration de la corbeille est dépassé.");
                        renderDuplicates();
                    }
                } catch (_) { renderDuplicates(); }
            }
            return;
        }
    }

    if (Array.isArray(DUPLICATE_MATCHES) && DUPLICATE_MATCHES.length > 0 && ACTIVE_DUP_INDEX > 0) {
        stopDupAudio();
        DEDUP_SLIDE_DIRECTION = "prev";
        ACTIVE_DUP_INDEX = Math.max(0, ACTIVE_DUP_INDEX - 1);
        renderDuplicates();
    }
}
window.prevDuplicate = prevDuplicate;

function ignoreDuplicateBySig(expectedSig) {
    const verified = resolveVerifiedMatchForAction(expectedSig);
    if (!verified) return;
    const { match: m, idx } = verified;
    if (m.ignored) {
        if (DUP_PLAYING_ID && (DUP_PLAYING_ID === m.item_a?.id || DUP_PLAYING_ID === m.item_b?.id)) stopDupAudio();
        if (idx < DUPLICATE_MATCHES.length - 1) {
            pushDedupUndo({ type: "skip", prevIndex: idx, label: getDuplicatePairLabel(m, DUPLICATE_MODE) });
            DEDUP_SLIDE_DIRECTION = "next";
            ACTIVE_DUP_INDEX = idx + 1;
            renderDuplicates();
        }
        return;
    }

    if (DUP_PLAYING_ID && (DUP_PLAYING_ID === m.item_a?.id || DUP_PLAYING_ID === m.item_b?.id)) stopDupAudio();
    const modeSnapshot = DUPLICATE_MODE;
    const pairLabel = getDuplicatePairLabel(m, modeSnapshot);
    const showIgnored = Boolean(document.getElementById("dedup-show-ignored")?.checked);

    DEDUP_SLIDE_DIRECTION = "next";
    m.ignored = true;
    pushDedupUndo({ type: "ignore", pairKey: m.pair_key, sig: expectedSig, prevIndex: idx, mode: modeSnapshot, label: pairLabel, matchSnapshot: { ...m } });
    applyDuplicateFilter();
    ACTIVE_DUP_INDEX = DUPLICATE_MATCHES.length === 0 ? 0 : Math.min(showIgnored ? idx + 1 : idx, DUPLICATE_MATCHES.length - 1);
    renderDuplicates();

    if (m.pair_key) {
        enqueueDedupTask({
            label: `Ignorer : ${pairLabel}`,
            errorTitle: "Erreur lors de l'ignorance",
            execute: async () => {
                const res = await apiFetch("/api/duplicates/ignore", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ mode: modeSnapshot, pair_key: m.pair_key }),
                });
                if (!res.ok) throw new Error("Impossible d'enregistrer la paire ignorée.");
                dedupSingleToast(showInfoToast, "Doublon ignoré", pairLabel);
            },
            rollback: () => { m.ignored = false; applyDuplicateFilter(); renderDuplicates(); },
        });
    }
}
window.ignoreDuplicateBySig = ignoreDuplicateBySig;

function unignoreDuplicateBySig(expectedSig) {
    const verified = resolveVerifiedMatchForAction(expectedSig);
    if (!verified) return;
    const { match: m, idx } = verified;
    if (!m.ignored) return;
    const modeSnapshot = DUPLICATE_MODE;
    const pairLabel = getDuplicatePairLabel(m, modeSnapshot);

    DEDUP_SLIDE_DIRECTION = "next";
    m.ignored = false;
    applyDuplicateFilter();
    ACTIVE_DUP_INDEX = Math.min(idx + 1, Math.max(0, DUPLICATE_MATCHES.length - 1));
    renderDuplicates();

    if (m.pair_key) {
        enqueueDedupTask({
            label: `Restaurer : ${pairLabel}`,
            errorTitle: "Erreur lors de la restauration",
            execute: async () => {
                const res = await apiFetch("/api/duplicates/unignore", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ mode: modeSnapshot, pair_key: m.pair_key }),
                });
                if (!res.ok) throw new Error("Impossible de retirer la paire des ignorés.");
                dedupSingleToast(showInfoToast, "Doublon restauré", pairLabel);
            },
            rollback: () => { m.ignored = true; applyDuplicateFilter(); renderDuplicates(); },
        });
    }
}
window.unignoreDuplicateBySig = unignoreDuplicateBySig;

function resolveDuplicateBySig(expectedSig, action) {
    const verified = resolveVerifiedMatchForAction(expectedSig);
    if (!verified) return;
    const { match, idx } = verified;
    if (isActionBlockedByReadonly(match, action, "tracks")) {
        dedupSingleToast(showErrorToast, "Action bloquée (:ro)", "Impossible de supprimer une piste située dans une bibliothèque en lecture seule.");
        return;
    }
    const trackToDelete = action === "keep_a" ? match.item_b : match.item_a;
    const trackToKeep = action === "keep_a" ? match.item_a : match.item_b;
    if (!trackToDelete || !trackToKeep) return;
    if (DUP_PLAYING_ID === trackToDelete.id) stopDupAudio();

    DEDUP_SLIDE_DIRECTION = "next";
    const removedPairs = [];
    const remaining = [];
    DUPLICATE_ALL_MATCHES.forEach((m, i) => {
        if (m.item_a?.id === trackToDelete.id || m.item_b?.id === trackToDelete.id) removedPairs.push({ index: i, match: m });
        else remaining.push(m);
    });
    DUPLICATE_ALL_MATCHES = remaining;
    applyDuplicateFilter();
    ACTIVE_DUP_INDEX = DUPLICATE_MATCHES.length > 0 ? Math.min(idx, DUPLICATE_MATCHES.length - 1) : 0;
    renderDuplicates();

    const delLabel = trackToDelete.title || trackToDelete.filename || `#${trackToDelete.id}`;
    const targetPairKey = match.pair_key;

    enqueueDedupTask({
        label: `Suppression doublon : ${delLabel}`,
        errorTitle: `Échec suppression "${delLabel}"`,
        execute: async () => {
            const res = await apiFetch(`/api/tracks/${trackToDelete.id}/soft-delete`, { method: "POST" });
            if (!res.ok) throw new Error("Erreur serveur lors de la suppression du doublon.");
            const data = await res.json();
            if (Array.isArray(ALL_TRACKS)) ALL_TRACKS = ALL_TRACKS.filter(x => x.id !== trackToDelete.id);
            if (typeof updateMissingCounters === "function") updateMissingCounters();
            if (typeof renderLibrary === "function") renderLibrary({ silent: true });

            const undoPayload = { trashId: data.trash_id, deletedTrack: trackToDelete, keptTrack: trackToKeep, removedPairs, targetPairKey, prevIndex: idx };
            pushDedupUndo({ type: "delete", label: delLabel, expiresAt: Date.now() + DEDUP_GRACE_PERIOD_MS, payload: undoPayload });
            renderDuplicates();
            showUndoToast(undoPayload);
        },
        rollback: () => {
            removedPairs.forEach(rp => DUPLICATE_ALL_MATCHES.splice(Math.min(rp.index, DUPLICATE_ALL_MATCHES.length), 0, rp.match));
            applyDuplicateFilter();
            renderDuplicates();
        },
    });
}
window.resolveDuplicateBySig = resolveDuplicateBySig;

function mergeAlbumDuplicateBySig(expectedSig, action) {
    const verified = resolveVerifiedMatchForAction(expectedSig);
    if (!verified) return;
    const { match, idx } = verified;
    if (isActionBlockedByReadonly(match, action, "albums")) {
        dedupSingleToast(showErrorToast, "Fusion bloquée (:ro)", "Impossible de fusionner un album impliquant une bibliothèque en lecture seule.");
        return;
    }
    const target = action === "to_a" ? match.item_a : match.item_b;
    const source = action === "to_a" ? match.item_b : match.item_a;
    if (DUP_PLAYING_ID && new Set([...(target.tracks || []), ...(source.tracks || [])].map(t => t.id)).has(DUP_PLAYING_ID)) stopDupAudio();

    DEDUP_UNDO_STACK = [];
    DEDUP_SLIDE_DIRECTION = "next";
    const removedPairs = [];
    const remaining = [];
    DUPLICATE_ALL_MATCHES.forEach((m, i) => {
        if (m.pair_key === match.pair_key || m.item_a?.group_key === source.group_key || m.item_b?.group_key === source.group_key) removedPairs.push({ index: i, match: m });
        else remaining.push(m);
    });
    DUPLICATE_ALL_MATCHES = remaining;
    applyDuplicateFilter();
    ACTIVE_DUP_INDEX = DUPLICATE_MATCHES.length > 0 ? Math.min(idx, DUPLICATE_MATCHES.length - 1) : 0;
    renderDuplicates();

    const payload = {
        target_track_ids: (target.tracks || []).map(t => t.id),
        source_track_ids: (source.tracks || []).map(t => t.id),
        target_artist: target.artist,
        target_album: target.album,
        sample_cover_track_id: target.has_cover ? target.sample_track_id : null,
    };

    enqueueDedupTask({
        label: `Fusion album "${source.album}" → "${target.album}"`,
        errorTitle: `Échec de fusion vers "${target.album}"`,
        execute: async () => {
            const res = await apiFetch("/api/albums/merge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
            if (!res.ok) throw new Error("Erreur serveur lors de la fusion des albums.");
            const data = await res.json();
            COVER_CACHE_TS = Date.now();
            const updatedList = data.updated_tracks || [];
            const deletedIds = new Set(data.deleted_track_ids || []);
            const updatedIds = new Set(updatedList.map(ut => ut.id));
            const updatedPaths = new Set(updatedList.map(ut => ut.filepath).filter(Boolean));
            if (Array.isArray(ALL_TRACKS)) {
                ALL_TRACKS = ALL_TRACKS.filter(t => !deletedIds.has(t.id) && (updatedIds.has(t.id) || !updatedPaths.has(t.filepath)));
                updatedList.forEach(ut => { const fIdx = ALL_TRACKS.findIndex(x => x.id === ut.id); if (fIdx !== -1) ALL_TRACKS[fIdx] = ut; else ALL_TRACKS.push(ut); });
            }
            if (typeof loadAtlasManifest === "function") await loadAtlasManifest();
            if (typeof updateMissingCounters === "function") updateMissingCounters();
            if (typeof renderLibrary === "function") renderLibrary({ silent: true });
            dedupSingleToast(showInfoToast, `Album fusionné vers "${target.album}"`, `${data.merged_count} ${data.merged_count > 1 ? "pistes renommées" : "piste renommée"}.`);
        },
        rollback: () => { removedPairs.forEach(rp => DUPLICATE_ALL_MATCHES.splice(Math.min(rp.index, DUPLICATE_ALL_MATCHES.length), 0, rp.match)); applyDuplicateFilter(); renderDuplicates(); },
    });
}
window.mergeAlbumDuplicateBySig = mergeAlbumDuplicateBySig;

function mergeArtistDuplicateBySig(expectedSig, action) {
    const verified = resolveVerifiedMatchForAction(expectedSig);
    if (!verified) return;
    const { match, idx } = verified;
    if (isActionBlockedByReadonly(match, action, "artists")) {
        dedupSingleToast(showErrorToast, "Fusion bloquée (:ro)", "Impossible de fusionner un artiste impliquant une bibliothèque en lecture seule.");
        return;
    }
    const target = action === "to_a" ? match.item_a : match.item_b;
    const source = action === "to_a" ? match.item_b : match.item_a;
    const srcExact = (source.label || "").trim();
    if (DUP_PLAYING_ID && new Set([...(target.tracks || []), ...(source.tracks || [])].map(t => t.id)).has(DUP_PLAYING_ID)) stopDupAudio();

    DEDUP_UNDO_STACK = [];
    DEDUP_SLIDE_DIRECTION = "next";
    const removedPairs = [];
    const remaining = [];
    DUPLICATE_ALL_MATCHES.forEach((m, i) => {
        if (m.pair_key === match.pair_key || (m.item_a?.label || "").trim() === srcExact || (m.item_b?.label || "").trim() === srcExact) removedPairs.push({ index: i, match: m });
        else remaining.push(m);
    });
    DUPLICATE_ALL_MATCHES = remaining;
    applyDuplicateFilter();
    ACTIVE_DUP_INDEX = DUPLICATE_MATCHES.length > 0 ? Math.min(idx, DUPLICATE_MATCHES.length - 1) : 0;
    renderDuplicates();

    enqueueDedupTask({
        label: `Fusion artiste "${source.label}" → "${target.label}"`,
        errorTitle: `Échec de fusion vers "${target.label}"`,
        execute: async () => {
            const res = await apiFetch("/api/artists/merge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target_artist: target.label, source_artist: source.label }) });
            if (!res.ok) throw new Error("Erreur serveur lors de la fusion des artistes.");
            const data = await res.json();
            COVER_CACHE_TS = Date.now();
            const updatedList = data.updated_tracks || [];
            const deletedIds = new Set(data.deleted_track_ids || []);
            const updatedIds = new Set(updatedList.map(ut => ut.id));
            const updatedPaths = new Set(updatedList.map(ut => ut.filepath).filter(Boolean));
            if (Array.isArray(ALL_TRACKS)) {
                ALL_TRACKS = ALL_TRACKS.filter(t => !deletedIds.has(t.id) && (updatedIds.has(t.id) || !updatedPaths.has(t.filepath)));
                updatedList.forEach(ut => { const fIdx = ALL_TRACKS.findIndex(x => x.id === ut.id); if (fIdx !== -1) ALL_TRACKS[fIdx] = ut; else ALL_TRACKS.push(ut); });
            }
            if (typeof loadArtistPhotosMap === "function") await loadArtistPhotosMap();
            if (typeof updateMissingCounters === "function") updateMissingCounters();
            if (typeof renderLibrary === "function") renderLibrary({ silent: true });
            dedupSingleToast(showInfoToast, `Artiste fusionné vers "${target.label}"`, `${data.merged_count} ${data.merged_count > 1 ? "pistes mises à jour" : "piste mise à jour"}.`);
        },
        rollback: () => { removedPairs.forEach(rp => DUPLICATE_ALL_MATCHES.splice(Math.min(rp.index, DUPLICATE_ALL_MATCHES.length), 0, rp.match)); applyDuplicateFilter(); renderDuplicates(); },
    });
}
window.mergeArtistDuplicateBySig = mergeArtistDuplicateBySig;

function _encodeJsArg(str) {
    return JSON.stringify(String(str || "")).replace(/'/g, "&#39;").replace(/"/g, "&quot;");
}

function renderDuplicateTrackSide(item, side, pair, pairSig, isInteractive) {
    const isA = side === "a";
    const keyHint = isA ? "←" : "→";
    const actionType = isA ? "keep_a" : "keep_b";
    const badgeLabel = isA ? "CARTE A" : "CARTE B";
    const blocked = isActionBlockedByReadonly(pair, actionType, "tracks");
    const btnLabel = isA ? "Garder A (supprimer B)" : "Garder B (supprimer A)";
    const dimLabel = formatDimensions(item.cover_dimensions);
    const metaPayload = JSON.stringify({ title: item.title, artist: item.artist, album: item.album, filename: item.filename, has_cover: item.has_cover, cover_dimensions: item.cover_dimensions }).replace(/'/g, "&#39;");
    const coverHtml = item.has_cover
        ? `<div ${isInteractive ? `onclick='event.stopPropagation(); openCoverLightbox(${item.id}, ${metaPayload})'` : ""} title="Agrandir la pochette" class="dedup-cover-box w-11 h-11 sm:w-20 sm:h-20 rounded-lg sm:rounded-xl overflow-hidden border border-slate-700 hover:border-blue-400 bg-slate-900 shrink-0 cursor-zoom-in transition"><img decoding="sync" src="/api/tracks/${item.id}/cover?thumb=1&ts=${COVER_CACHE_TS}" class="w-full h-full object-cover" alt="Cover"></div>`
        : `<div title="Aucune pochette" class="dedup-cover-box w-11 h-11 sm:w-20 sm:h-20 rounded-lg sm:rounded-xl border border-dashed border-red-500/40 bg-red-500/10 text-red-400 flex flex-col items-center justify-center shrink-0"><i data-lucide="image-off" class="w-5 h-5"></i><span class="text-[9px] mt-1">No cover</span></div>`;
    const isPlaying = DUP_PLAYING_ID === item.id;
    const sizeStr = formatFileSize(item.filesize);
    const durStr = formatDuration(item.duration);
    const sigJs = _encodeJsArg(pairSig);

    return `
    <div class="dedup-side-card p-2 sm:p-3.5 rounded-xl bg-[#111827] border ${isInteractive ? 'border-slate-700' : 'border-slate-800/90'} flex flex-col justify-between gap-1.5 sm:gap-3">
        <div class="dedup-side-body space-y-1.5 sm:space-y-2.5">
            <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5">
                    <span class="px-2 py-0.5 rounded text-[10px] font-bold tracking-wider ${isA ? 'bg-blue-500/20 text-blue-300' : 'bg-purple-500/20 text-purple-300'}">${badgeLabel}</span>
                    ${renderDuplicateLibraryBadge(item)}
                </div>
                <div class="flex items-center gap-1.5">
                    ${item.ext ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-800 text-slate-300">${escapeHtml(item.ext)}</span>` : ""}
                    ${item.has_nfo ? `<span class="px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">.nfo</span>` : ""}
                </div>
            </div>
            <div class="flex items-center sm:items-start gap-2 sm:gap-3">
                ${coverHtml}
                <div class="min-w-0 flex-1 space-y-0.5 sm:space-y-1">
                    <div class="text-xs sm:text-sm font-bold text-white leading-tight sm:leading-snug truncate sm:line-clamp-2">${item.track_number && item.track_number !== "0" ? `<span class="text-slate-400 font-mono text-xs mr-1">#${escapeHtml(item.track_number)}</span>` : ""}${escapeHtml(item.title || item.filename || "Titre inconnu")}${(item.subtitle || "").trim() ? `<span class="ml-1.5 inline-block align-middle px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 text-[10px] font-medium leading-none">${escapeHtml(item.subtitle)}</span>` : ""}</div>
                    <div class="text-[11px] sm:text-xs text-slate-300 leading-tight truncate"><i data-lucide="mic-2" class="w-3 h-3 inline mr-1 text-slate-500"></i>${escapeHtml(item.artist || "Artiste inconnu")}</div>
                    <div class="text-[11px] sm:text-xs text-slate-400 leading-tight truncate"><i data-lucide="disc" class="w-3 h-3 inline mr-1 text-slate-500"></i>${escapeHtml(item.album || "Album inconnu")}${item.year ? ` (${escapeHtml(item.year)})` : ""}</div>
                </div>
            </div>
            <div class="flex flex-wrap items-center gap-1 sm:gap-1.5 text-[10px] sm:text-[11px] font-mono text-slate-300">
                ${renderBitratePill(item)}
                <span class="px-1.5 sm:px-2 py-0.5 rounded bg-[#0b1120] border border-slate-800">${durStr}</span>
                ${sizeStr ? `<span class="px-1.5 sm:px-2 py-0.5 rounded bg-[#0b1120] border border-slate-800">${sizeStr}</span>` : ""}
                ${dimLabel ? `<span class="px-1.5 sm:px-2 py-0.5 rounded bg-[#0b1120] border border-blue-500/30 text-blue-300">${escapeHtml(dimLabel)}</span>` : ""}
            </div>
            <div class="dedup-filepath-box px-2 sm:px-2.5 py-0.5 sm:py-1.5 rounded-md sm:rounded-lg bg-[#0b1120] border border-slate-800/80 text-[10px] sm:text-[11px] font-mono text-slate-400 truncate sm:whitespace-normal sm:break-all select-text" title="${escapeHtml(item.filepath)}">${escapeHtml(item.filepath)}</div>
        </div>
        <div class="dedup-actions-row flex items-center gap-1.5 sm:gap-2 pt-1.5 sm:pt-2 border-t border-slate-800/80">
            <button type="button" data-dup-play-id="${item.id}" ${isInteractive ? `onclick="event.stopPropagation(); toggleDupAudio(${item.id})"` : "tabindex='-1'"} class="py-1.5 sm:py-2 px-2.5 sm:px-3 rounded-lg sm:rounded-xl text-[11px] sm:text-xs font-medium flex items-center gap-1 sm:gap-1.5 shrink-0 transition ${isPlaying ? 'bg-blue-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-300'}"><i data-lucide="${isPlaying ? 'square' : 'play'}" class="w-3 h-3 sm:w-3.5 sm:h-3.5"></i><span>${isPlaying ? 'Stop' : 'Écouter'}</span></button>
            <button type="button" ${blocked || !isInteractive ? 'disabled' : ''} title="${blocked ? 'Suppression impossible : la piste opposée est en lecture seule (:ro)' : ''}" ${!blocked && isInteractive ? `onclick="event.stopPropagation(); resolveDuplicateBySig(${sigJs}, '${actionType}')"` : ""} class="${blocked ? 'flex-1 py-1.5 sm:py-2 px-2.5 sm:px-3 rounded-lg sm:rounded-xl bg-slate-800/70 text-slate-500 border border-slate-700/60 text-[11px] sm:text-xs font-semibold flex items-center justify-center gap-1.5 sm:gap-2 opacity-50 cursor-not-allowed' : 'flex-1 py-1.5 sm:py-2 px-2.5 sm:px-3 rounded-lg sm:rounded-xl bg-emerald-600/20 hover:bg-emerald-600 active:bg-emerald-700 text-emerald-300 hover:text-white border border-emerald-500/30 text-[11px] sm:text-xs font-semibold flex items-center justify-center gap-1.5 sm:gap-2 transition'}"><span>${btnLabel}</span><kbd class="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono rounded bg-black/30 border border-white/15">${keyHint}</kbd></button>
        </div>
    </div>`;
}

function renderDuplicateAlbumSide(item, side, pair, pairSig, isInteractive) {
    const isA = side === "a";
    const keyHint = isA ? "←" : "→";
    const actionType = isA ? "to_a" : "to_b";
    const badgeLabel = isA ? "ALBUM A" : "ALBUM B";
    const blocked = isActionBlockedByReadonly(pair, actionType, "albums");
    const btnLabel = isA ? "Fusionner vers A" : "Fusionner vers B";
    const dimLabel = formatDimensions(item.cover_dimensions);
    const sigJs = _encodeJsArg(pairSig);
    const metaPayload = JSON.stringify({ title: item.album, artist: item.artist, album: `${item.track_count} ${item.track_count > 1 ? "pistes" : "piste"}`, filename: item.album, has_cover: item.has_cover, cover_dimensions: item.cover_dimensions }).replace(/'/g, "&#39;");
    const coverHtml = item.has_cover
        ? `<div ${isInteractive ? `onclick='event.stopPropagation(); openCoverLightbox(${item.sample_track_id}, ${metaPayload})'` : ""} title="Agrandir la pochette" class="w-20 h-20 rounded-xl overflow-hidden border border-slate-700 hover:border-blue-400 bg-slate-900 shrink-0 cursor-zoom-in transition"><img decoding="sync" src="/api/tracks/${item.sample_track_id}/cover?thumb=1&ts=${COVER_CACHE_TS}" class="w-full h-full object-cover" alt="Cover"></div>`
        : `<div title="Aucune pochette" class="w-20 h-20 rounded-xl border border-dashed border-red-500/40 bg-red-500/10 text-red-400 flex flex-col items-center justify-center shrink-0"><i data-lucide="image-off" class="w-5 h-5"></i><span class="text-[9px] mt-1">Sans cover</span></div>`;
    const folderPathsHtml = (item.folder_paths || []).length ? `<div class="px-2.5 py-1.5 rounded-lg bg-[#0b1120] border border-slate-800/80 text-[11px] font-mono text-slate-400 space-y-0.5 select-text">${(item.folder_paths || []).map(fp => `<div class="flex items-start gap-1.5 break-all"><i data-lucide="folder" class="w-3.5 h-3.5 text-blue-400/80 shrink-0 mt-0.5"></i><span>${escapeHtml(fp)}</span></div>`).join("")}</div>` : "";
    const tracksListHtml = isInteractive ? `<div class="space-y-1 max-h-36 overflow-y-auto pr-0.5">${(item.tracks || []).map(tr => `<div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0b1120] border border-slate-800/80 text-[11px]"><div class="flex items-center gap-2 min-w-0 flex-1"><button type="button" data-dup-play-id="${tr.id}" onclick="event.stopPropagation(); toggleDupAudio(${tr.id})" class="w-6 h-6 rounded-md flex items-center justify-center shrink-0 transition ${DUP_PLAYING_ID === tr.id ? 'bg-blue-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-300'}"><i data-lucide="${DUP_PLAYING_ID === tr.id ? 'square' : 'play'}" class="w-3 h-3"></i></button><span class="text-slate-500 font-mono shrink-0">${tr.track_number && tr.track_number !== "0" ? `#${escapeHtml(tr.track_number)}` : "—"}</span><div class="min-w-0 flex-1 text-slate-200 truncate">${escapeHtml(tr.title)}</div></div><div class="flex items-center gap-1.5 text-[10px] font-mono text-slate-400 shrink-0">${renderBitratePill(tr, true)}<span>${formatDuration(tr.duration)}</span></div></div>`).join("")}</div>` : "";

    return `
    <div class="p-3.5 rounded-xl bg-[#111827] border ${isInteractive ? 'border-slate-700' : 'border-slate-800/90'} flex flex-col justify-between gap-3">
        <div class="space-y-2.5">
            <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5">
                    <span class="px-2 py-0.5 rounded text-[10px] font-bold tracking-wider ${isA ? 'bg-blue-500/20 text-blue-300' : 'bg-purple-500/20 text-purple-300'}">${badgeLabel}</span>
                    ${renderDuplicateLibraryBadge(item)}
                </div>
                <div class="flex items-center gap-1.5">${renderGroupBitratePill(item.tracks || [], true)}${dimLabel ? `<span class="px-2 py-0.5 rounded text-[10px] font-mono bg-blue-500/15 text-blue-300 border border-blue-500/30">${escapeHtml(dimLabel)}</span>` : ""}<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-800 text-slate-200">${item.track_count} ${item.track_count > 1 ? "pistes" : "piste"}</span></div>
            </div>
            <div class="flex items-start gap-3">${coverHtml}<div class="min-w-0 flex-1 space-y-1"><div class="text-sm font-bold text-white leading-snug line-clamp-2">${escapeHtml(item.album)}</div><div class="text-xs text-slate-300 truncate"><i data-lucide="users" class="w-3 h-3 inline mr-1 text-slate-500"></i>${escapeHtml(item.artist)}</div><div class="text-[11px] text-slate-400 flex flex-wrap items-center gap-2">${item.year ? `<span>Année : ${escapeHtml(item.year)}</span>` : ""}<span class="${item.has_cover ? 'text-emerald-400' : 'text-red-400'}">${item.has_cover ? `• Pochette ${dimLabel || 'présente'}` : '• Sans pochette'}</span></div></div></div>
            ${folderPathsHtml}${tracksListHtml}
        </div>
        <button type="button" ${blocked || !isInteractive ? 'disabled' : ''} ${!blocked && isInteractive ? `onclick="event.stopPropagation(); mergeAlbumDuplicateBySig(${sigJs}, '${actionType}')"` : ""} class="${blocked ? 'w-full py-2.5 px-3 rounded-xl bg-slate-800/70 text-slate-500 border border-slate-700/60 text-xs font-semibold flex items-center justify-center gap-2 opacity-50 cursor-not-allowed' : 'w-full py-2.5 px-3 rounded-xl bg-emerald-600/20 hover:bg-emerald-600 active:bg-emerald-700 text-emerald-300 hover:text-white border border-emerald-500/30 text-xs font-semibold flex items-center justify-center gap-2 transition'}"><i data-lucide="git-merge" class="w-4 h-4"></i><span>${btnLabel}</span><kbd class="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono rounded bg-black/30 border border-white/15">${keyHint}</kbd></button>
    </div>`;
}

function renderDuplicateArtistSide(item, side, pair, pairSig, isInteractive) {
    const isA = side === "a";
    const keyHint = isA ? "←" : "→";
    const actionType = isA ? "to_a" : "to_b";
    const badgeLabel = isA ? "ARTISTE A" : "ARTISTE B";
    const blocked = isActionBlockedByReadonly(pair, actionType, "artists");
    const btnLabel = isA ? "Fusionner vers A" : "Fusionner vers B";
    const albums = Array.isArray(item.albums) ? item.albums : [];
    const tracks = Array.isArray(item.tracks) ? item.tracks : [];
    const sigJs = _encodeJsArg(pairSig);
    const tracksListHtml = (isInteractive && tracks.length) ? `<div class="space-y-1 max-h-36 overflow-y-auto pr-0.5">${tracks.map(tr => `<div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0b1120] border border-slate-800/80 text-[11px]"><div class="flex items-center gap-2 min-w-0 flex-1"><button type="button" data-dup-play-id="${tr.id}" onclick="event.stopPropagation(); toggleDupAudio(${tr.id})" class="w-6 h-6 rounded-md flex items-center justify-center shrink-0 transition ${DUP_PLAYING_ID === tr.id ? 'bg-blue-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-300'}"><i data-lucide="${DUP_PLAYING_ID === tr.id ? 'square' : 'play'}" class="w-3 h-3"></i></button><div class="min-w-0 flex-1 text-slate-200 truncate">${escapeHtml(tr.title)}</div></div><span class="text-[10px] font-mono text-slate-400 shrink-0">${formatDuration(tr.duration)}</span></div>`).join("")}</div>` : "";

    return `
    <div class="p-3.5 rounded-xl bg-[#111827] border ${isInteractive ? 'border-slate-700' : 'border-slate-800/90'} flex flex-col justify-between gap-3">
        <div class="space-y-2.5">
            <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5">
                    <span class="px-2 py-0.5 rounded text-[10px] font-bold tracking-wider ${isA ? 'bg-blue-500/20 text-blue-300' : 'bg-purple-500/20 text-purple-300'}">${badgeLabel}</span>
                    ${renderDuplicateLibraryBadge(item)}
                </div>
                <div class="flex items-center gap-1.5">${renderGroupBitratePill(tracks, true)}<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-800 text-slate-200">${albums.length} ${albums.length > 1 ? "albums" : "album"}</span></div>
            </div>
            <div><div class="font-bold text-white text-sm">${escapeHtml(item.label)}</div><div class="text-slate-400 text-xs mt-0.5">${escapeHtml(item.sublabel || `${tracks.length} ${tracks.length > 1 ? "pistes" : "piste"}`)}</div></div>
            ${tracksListHtml}
        </div>
        <button type="button" ${blocked || !isInteractive ? 'disabled' : ''} ${!blocked && isInteractive ? `onclick="event.stopPropagation(); mergeArtistDuplicateBySig(${sigJs}, '${actionType}')"` : ""} class="${blocked ? 'w-full py-2 px-3 rounded-xl bg-slate-800/70 text-slate-500 border border-slate-700/60 text-xs font-semibold flex items-center justify-center gap-2 opacity-50 cursor-not-allowed' : 'w-full py-2 px-3 rounded-xl bg-emerald-600/20 hover:bg-emerald-600 active:bg-emerald-700 text-emerald-300 hover:text-white border border-emerald-500/30 text-xs font-semibold flex items-center justify-center gap-2 transition'}"><i data-lucide="git-merge" class="w-3.5 h-3.5"></i><span>${btnLabel}</span><kbd class="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono rounded bg-black/30 border border-white/15">${keyHint}</kbd></button>
    </div>`;
}

function buildDuplicatePairCardHtml(m, idx, total, isInteractive) {
    const pairSig = getStrictPairSignature(m);
    const sigJs = _encodeJsArg(pairSig);
    const isTrackMode = DUPLICATE_MODE === "tracks" || DUPLICATE_MODE === "fingerprint";
    const isAlbumMode = DUPLICATE_MODE === "albums";
    const sameNameDiffCover = isAlbumMode && m.similarity === 100 && m.item_a?.cover_hash !== m.item_b?.cover_hash;
    const cardClasses = isInteractive ? "border-blue-500 ring-1 ring-blue-500/40 bg-[#0d1528] shadow-2xl" : "border-slate-800 bg-[#0b1120]";

    const ignoreActionBtn = !isInteractive
        ? `<span class="px-2.5 py-1 rounded-lg bg-slate-800/60 text-xs text-slate-400">Ignorer ↓</span>`
        : (m.ignored
            ? `<div class="flex items-center gap-1.5"><button type="button" onclick="event.stopPropagation(); unignoreDuplicateBySig(${sigJs})" class="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-xs text-amber-300 border border-amber-500/30 flex items-center gap-1.5 transition"><span>Ne plus ignorer</span></button><button type="button" onclick="event.stopPropagation(); ignoreDuplicateBySig(${sigJs})" title="Conserver comme ignoré et passer au suivant (Flèche Bas)" class="px-2.5 py-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-xs text-slate-300 hover:text-white border border-slate-700/80 flex items-center gap-1.5 transition"><span>Passer</span><kbd class="hidden sm:inline-block px-1 py-0.2 text-[10px] font-mono rounded bg-black/30 border border-white/10">↓</kbd></button></div>`
            : `<button type="button" onclick="event.stopPropagation(); ignoreDuplicateBySig(${sigJs})" title="Ignorer cette paire (Flèche Bas)" class="px-2.5 py-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-xs text-slate-300 hover:text-white border border-slate-700/80 flex items-center gap-1.5 transition"><span>Ignorer</span><kbd class="hidden sm:inline-block px-1 py-0.2 text-[10px] font-mono rounded bg-black/30 border border-white/10">↓</kbd></button>`);

    const ignoredBadge = m.ignored ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-800 text-slate-300 border border-slate-700">Ignoré</span>` : "";
    let sidesHtml = "";
    if (!isTrackMode && !isAlbumMode) sidesHtml = `<div class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">${renderDuplicateArtistSide(m.item_a, "a", m, pairSig, isInteractive)}${renderDuplicateArtistSide(m.item_b, "b", m, pairSig, isInteractive)}</div>`;
    else if (isAlbumMode) sidesHtml = `<div class="dedup-sides-grid grid grid-cols-1 lg:grid-cols-2 gap-1.5 sm:gap-3">${renderDuplicateAlbumSide(m.item_a, "a", m, pairSig, isInteractive)}${renderDuplicateAlbumSide(m.item_b, "b", m, pairSig, isInteractive)}</div>`;
    else sidesHtml = `<div class="dedup-sides-grid grid grid-cols-1 lg:grid-cols-2 gap-1.5 sm:gap-3">${renderDuplicateTrackSide(m.item_a, "a", m, pairSig, isInteractive)}${renderDuplicateTrackSide(m.item_b, "b", m, pairSig, isInteractive)}</div>`;

    return `
    <div class="dedup-pair-card rounded-2xl border ${cardClasses} p-2 sm:p-4 space-y-1.5 sm:space-y-3" data-rendered-pair-sig="${escapeHtml(pairSig)}">
        <div class="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
            <div class="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <span class="px-2 sm:px-2.5 py-0.5 rounded-full text-[11px] sm:text-xs font-bold bg-amber-500/20 text-amber-400">${m.similarity}% similaire</span>
                ${ignoredBadge}
                ${sameNameDiffCover ? `<span class="px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-medium bg-pink-500/20 text-pink-300 border border-pink-500/30">Pochettes différentes</span>` : ""}
                <span class="text-[11px] text-slate-400 font-mono">#${idx + 1}/${total}</span>
                ${isInteractive ? `<span class="hidden sm:inline-block px-2 py-0.5 rounded text-[10px] font-medium bg-blue-500/20 text-blue-300 border border-blue-500/30">Paire active</span>` : ""}
            </div>
            ${ignoreActionBtn}
        </div>
        ${sidesHtml}
    </div>`;
}

function renderDuplicatesSummaryBox() {
    const box = document.getElementById("duplicates-results");
    if (!box) return;
    const showBanner = DEDUP_BANNER_SHOWN || getDedupPendingCount() > 0;
    const queueBannerHtml = `<div id="dedup-queue-banner" class="${showBanner ? "" : "hidden "}flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-blue-950/35 border border-blue-500/40 text-xs"></div>`;

    if (!DUPLICATE_HAS_SEARCHED) {
        box.innerHTML = showBanner ? queueBannerHtml : "";
        if (showBanner) updateDedupQueueBanner();
        return;
    }
    if (!DUPLICATE_MATCHES.length) {
        box.innerHTML = `${queueBannerHtml}<p class="text-xs text-emerald-400 py-3 text-center">Aucun doublon restant pour ces critères.</p>`;
        updateDedupQueueBanner();
        return;
    }

    box.innerHTML = `
        ${queueBannerHtml}
        <div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#0b1120] border border-slate-800 text-xs">
            <div class="flex items-center gap-2 text-slate-200">
                <i data-lucide="copy-check" class="w-4 h-4 text-blue-400 shrink-0"></i>
                <span><strong class="text-white font-mono">${DUPLICATE_MATCHES.length}</strong> ${DUPLICATE_MATCHES.length > 1 ? "paires restantes à traiter" : "paire restante à traiter"}</span>
            </div>
            <button type="button" onclick="openDedupFullscreenModal()" class="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-medium inline-flex items-center gap-1.5 transition">
                <i data-lucide="maximize-2" class="w-3.5 h-3.5"></i>
                <span>Reprendre</span>
            </button>
        </div>`;
    updateDedupQueueBanner();
    if (typeof lucide !== "undefined") lucide.createIcons();
}

function syncDedupFullscreenModal() {
    const modal = document.getElementById("dedup-fullscreen-modal");
    const body = document.getElementById("dedup-fullscreen-body");
    const counter = document.getElementById("dedup-modal-counter");
    if (!modal || modal.classList.contains("hidden") || !body) return;

    renderDedupModalCriteria();
    const total = Array.isArray(DUPLICATE_MATCHES) ? DUPLICATE_MATCHES.length : 0;
    if (total === 0) {
        RENDERED_MODAL_PAIR_SIG = "";
        if (counter) counter.textContent = "0 / 0";
        pruneExpiredDedupUndo();
        const hasUndo = Array.isArray(DEDUP_UNDO_STACK) && DEDUP_UNDO_STACK.length > 0;
        body.innerHTML = `
            <div class="m-auto py-14 flex flex-col items-center justify-center gap-3 text-center">
                <div class="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center"><i data-lucide="check-circle-2" class="w-6 h-6"></i></div>
                <div class="text-sm font-semibold text-white">Aucun doublon restant à traiter</div>
                <div class="flex items-center gap-2 pt-1">
                    ${hasUndo ? `<button type="button" onclick="prevDuplicate()" class="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 inline-flex items-center gap-1.5 transition"><i data-lucide="undo-2" class="w-3.5 h-3.5"></i><span>Annuler la dernière action (↑)</span></button>` : ""}
                    <button type="button" onclick="closeDedupFullscreenModal()" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition">Fermer</button>
                </div>
            </div>`;
        if (typeof lucide !== "undefined") lucide.createIcons();
        return;
    }

    const idx = Math.max(0, Math.min(Number(ACTIVE_DUP_INDEX || 0), total - 1));
    ACTIVE_DUP_INDEX = idx;
    const activeMatch = DUPLICATE_MATCHES[idx];
    RENDERED_MODAL_PAIR_SIG = getStrictPairSignature(activeMatch);
    if (counter) counter.textContent = `${idx + 1} / ${total}`;

    const topSlotInnerHtml = buildDedupTopSlotHtml(idx);
    const activeCardHtml = buildDuplicatePairCardHtml(activeMatch, idx, total, true);
    const previewAlphas = [0.42, 0.25, 0.13, 0.05];
    const ghostsHtml = [];
    for (let step = 1; step <= 4; step++) {
        const nextIdx = idx + step;
        if (nextIdx >= total) break;
        const nextMatch = DUPLICATE_MATCHES[nextIdx];
        if (!nextMatch) break;
        ghostsHtml.push(`
            <div class="grayscale contrast-75 max-h-[80px] overflow-hidden rounded-2xl pointer-events-none select-none shrink-0"
                 style="opacity:${previewAlphas[step - 1] ?? 0.05}; transform:scale(${(1 - step * 0.016).toFixed(3)}); transform-origin:top center;">
                ${buildDuplicatePairCardHtml(nextMatch, nextIdx, total, false)}
            </div>`);
    }

    const slideDir = DEDUP_SLIDE_DIRECTION;
    DEDUP_SLIDE_DIRECTION = "";

    for (let step = 0; step <= 4; step++) {
        const mPre = DUPLICATE_MATCHES[idx + step];
        if (!mPre) break;
        for (const side of [mPre.item_a, mPre.item_b]) {
            const covId = side?.has_cover ? (side.id || side.sample_track_id) : null;
            if (covId) { const preImg = new Image(); preImg.src = `/api/tracks/${covId}/cover?thumb=1&ts=${COVER_CACHE_TS}`; }
        }
    }

    let topSlotEl = document.getElementById("dedup-modal-top-slot");
    let stageEl = document.getElementById("dedup-modal-stage");
    if (!topSlotEl || !stageEl) {
        body.innerHTML = `
            <div id="dedup-modal-top-slot" class="hidden"></div>
            <div id="dedup-modal-stage" class="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden flex flex-col gap-2 sm:gap-2.5 will-change-transform"></div>`;
        topSlotEl = document.getElementById("dedup-modal-top-slot");
        stageEl = document.getElementById("dedup-modal-stage");
    }

    const hasTopSlot = Boolean(topSlotInnerHtml && topSlotInnerHtml.trim());
    topSlotEl.className = hasTopSlot ? "min-h-9 sm:h-11 shrink-0 flex items-center justify-center mb-1.5 sm:mb-2" : "hidden";
    topSlotEl.innerHTML = hasTopSlot ? topSlotInnerHtml : "";
    stageEl.innerHTML = `<div class="shrink-0">${activeCardHtml}</div><div id="dedup-modal-ghosts" class="hidden lg:flex flex-1 min-h-0 overflow-hidden flex-col gap-2 pt-1">${ghostsHtml.join("")}</div>`;

    if (slideDir && stageEl) {
        stageEl.animate(
            [{ transform: slideDir === "next" ? "translate3d(0, 18px, 0)" : "translate3d(0, -18px, 0)" }, { transform: "translate3d(0, 0, 0)" }],
            { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
        );
    }
    if (typeof lucide !== "undefined") lucide.createIcons();
}

function renderDuplicates() {
    renderDuplicatesSummaryBox();
    syncDedupFullscreenModal();
}
window.renderDuplicates = renderDuplicates;

function showUndoToast({ trashId, deletedTrack, keptTrack, removedPairs, targetPairKey }) {
    clearAllActiveToasts();
    const container = document.getElementById("toast-container");
    if (!container) return;
    const toastId = `toast-${trashId}`;
    const titleLabel = `${deletedTrack.artist || "Inconnu"} — ${deletedTrack.title || deletedTrack.filename}`;

    const toastEl = document.createElement("div");
    toastEl.id = toastId;
    toastEl.dataset.undoToast = "1";
    toastEl.className = "pointer-events-auto rounded-xl bg-[#111827]/95 border border-slate-700 shadow-2xl p-3.5 space-y-2.5 backdrop-blur transition-all";
    toastEl.innerHTML = `
        <div class="flex items-start justify-between gap-2.5">
            <div class="min-w-0 flex-1 space-y-0.5">
                <div class="flex items-center gap-1.5 text-xs font-semibold text-red-400">
                    <i data-lucide="trash-2" class="w-3.5 h-3.5 shrink-0"></i>
                    <span>Doublon supprimé</span>
                    <span id="${toastId}-timer" class="ml-auto font-mono text-[11px] text-slate-400">20s</span>
                </div>
                <div class="text-xs font-medium text-white truncate" title="${escapeHtml(titleLabel)}">${escapeHtml(titleLabel)}</div>
                <div class="text-[10px] font-mono text-slate-400 truncate" title="${escapeHtml(deletedTrack.filepath)}">${escapeHtml(deletedTrack.filepath)}</div>
                <div class="text-[10px] text-emerald-400/90 truncate">Conservé : ${escapeHtml(keptTrack.filename || keptTrack.title)}</div>
            </div>
            <button type="button" id="${toastId}-undo-btn"
                class="px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white text-xs font-semibold shrink-0 transition">
                Annuler
            </button>
        </div>
        <div class="w-full h-1 rounded-full bg-slate-800 overflow-hidden">
            <div id="${toastId}-bar" class="h-full bg-blue-500 transition-all duration-200 ease-linear" style="width: 100%"></div>
        </div>
    `;

    container.prepend(toastEl);
    if (typeof lucide !== "undefined") lucide.createIcons();

    const DURATION_MS = 20000;
    const startTime = Date.now();
    let undone = false;

    const interval = setInterval(() => {
        if (undone) return;
        const elapsed = Date.now() - startTime;
        const remainingMs = Math.max(0, DURATION_MS - elapsed);
        const bar = document.getElementById(`${toastId}-bar`);
        const timerText = document.getElementById(`${toastId}-timer`);
        if (bar) bar.style.width = `${(remainingMs / DURATION_MS) * 100}%`;
        if (timerText) timerText.textContent = `${Math.ceil(remainingMs / 1000)}s`;
        if (remainingMs <= 0) {
            clearInterval(interval);
            toastEl.remove();
        }
    }, 200);

    document.getElementById(`${toastId}-undo-btn`)?.addEventListener("click", async () => {
        if (undone) return;
        undone = true;
        clearInterval(interval);
        const btn = document.getElementById(`${toastId}-undo-btn`);
        setButtonLoading(btn, true, "...");

        const stackIdx = DEDUP_UNDO_STACK.findIndex(u => u.type === "delete" && u.payload?.trashId === trashId);
        if (stackIdx !== -1) DEDUP_UNDO_STACK.splice(stackIdx, 1);

        try {
            const res = await apiFetch(`/api/tracks/restore/${trashId}`, { method: "POST" });
            if (res.ok) {
                const restoredTrack = await res.json();
                if (Array.isArray(ALL_TRACKS)) ALL_TRACKS.push(restoredTrack);
                if (typeof updateMissingCounters === "function") updateMissingCounters();
                if (typeof renderLibrary === "function") renderLibrary({ silent: true });

                removedPairs.forEach(({ index, match }) => {
                    const updatedMatch = { ...match };
                    if (updatedMatch.item_a?.filepath === restoredTrack.filepath || updatedMatch.item_a?.id === deletedTrack?.id) {
                        updatedMatch.item_a = { ...updatedMatch.item_a, id: restoredTrack.id };
                    }
                    if (updatedMatch.item_b?.filepath === restoredTrack.filepath || updatedMatch.item_b?.id === deletedTrack?.id) {
                        updatedMatch.item_b = { ...updatedMatch.item_b, id: restoredTrack.id };
                    }
                    const exists = DUPLICATE_ALL_MATCHES.some(x => x.pair_key && updatedMatch.pair_key && x.pair_key === updatedMatch.pair_key);
                    if (!exists) DUPLICATE_ALL_MATCHES.splice(Math.min(index, DUPLICATE_ALL_MATCHES.length), 0, updatedMatch);
                });
                applyDuplicateFilter();
                const restoredIdx = targetPairKey ? DUPLICATE_MATCHES.findIndex(x => x.pair_key === targetPairKey) : 0;
                ACTIVE_DUP_INDEX = restoredIdx >= 0 ? restoredIdx : 0;
                DEDUP_SLIDE_DIRECTION = "prev";
                renderDuplicates();
            } else {
                dedupSingleToast(showErrorToast, "Annulation impossible", "Le délai de 20 secondes est dépassé.");
            }
        } finally {
            toastEl.remove();
        }
    });
}

// --- OUTILS DE PRÉCISION (AUTO-TAG & AUTO-LRC) & GESTIONNAIRE CLAVIER MAÎTRE ---

let PRECISION_TOOL_RUNNING = { auto_tag: false, auto_lrc: false };

async function stopPrecisionTool(toolKey) {
    const endpoint = toolKey === "auto_tag" ? "/api/tools/auto-tag-fingerprint/stop" : "/api/tools/auto-lrc/stop";
    try {
        await apiFetch(endpoint, { method: "POST" });
        await pollStatusOnce();
    } catch (_) {}
}

function _syncPrecisionButtonsState(toolKey, stateObj) {
    const isTag = toolKey === "auto_tag";
    const dryBtn = document.getElementById(isTag ? "btn-auto-tag-dry" : "btn-auto-lrc-dry");
    const applyBtn = document.getElementById(isTag ? "btn-auto-tag-apply" : "btn-auto-lrc-apply");
    if (!dryBtn || !applyBtn) return;

    if (!dryBtn.dataset.baseClass) dryBtn.dataset.baseClass = dryBtn.className;
    if (!dryBtn.dataset.baseHtml) dryBtn.dataset.baseHtml = dryBtn.innerHTML;
    if (!applyBtn.dataset.baseClass) applyBtn.dataset.baseClass = applyBtn.className;
    if (!applyBtn.dataset.baseHtml) applyBtn.dataset.baseHtml = applyBtn.innerHTML;

    const running = Boolean(stateObj?.running);
    PRECISION_TOOL_RUNNING[toolKey] = running;

    const stopClasses = "flex-1 py-2 px-3 rounded-xl bg-red-600/20 hover:bg-red-600 text-red-300 hover:text-white border border-red-500/40 text-xs font-semibold flex items-center justify-center gap-1.5 transition";
    const stoppingLabel = stateObj?.cancel_requested
        ? `${SPINNER_SVG} <span>Arrêt en cours...</span>`
        : `<i data-lucide="square" class="w-3.5 h-3.5"></i> <span>Stopper</span>`;

    if (running) {
        const activeIsDry = Boolean(stateObj?.dry_run);
        const activeBtn = activeIsDry ? dryBtn : applyBtn;
        const idleBtn = activeIsDry ? applyBtn : dryBtn;

        if (activeBtn.dataset.uiMode !== (stateObj?.cancel_requested ? "stopping" : "stop")) {
            activeBtn.dataset.uiMode = stateObj?.cancel_requested ? "stopping" : "stop";
            activeBtn.disabled = Boolean(stateObj?.cancel_requested);
            activeBtn.className = stopClasses;
            activeBtn.innerHTML = stoppingLabel;
            renderIcons(activeBtn);
        }
        if (idleBtn.dataset.uiMode !== "disabled_peer") {
            idleBtn.dataset.uiMode = "disabled_peer";
            idleBtn.className = `${idleBtn.dataset.baseClass} opacity-40 cursor-not-allowed pointer-events-none`;
            idleBtn.innerHTML = idleBtn.dataset.baseHtml;
            idleBtn.disabled = true;
            renderIcons(idleBtn);
        }
    } else {
        for (const btn of [dryBtn, applyBtn]) {
            if (btn.dataset.uiMode && btn.dataset.uiMode !== "normal") {
                btn.dataset.uiMode = "normal";
                btn.disabled = false;
                btn.className = btn.dataset.baseClass;
                btn.innerHTML = btn.dataset.baseHtml;
                renderIcons(btn);
            }
        }
    }
}

async function runPrecisionAutoTag(dryRun = true) {
    if (PRECISION_TOOL_RUNNING.auto_tag) {
        await stopPrecisionTool("auto_tag");
        return;
    }
    const minFp = Number(document.getElementById("auto-tag-fp-min")?.value || 92);
    const minText = Number(document.getElementById("auto-tag-text-min")?.value || 88);
    const limit = Number(document.getElementById("auto-tag-limit")?.value || 150);
    const onlyMissing = Boolean(document.getElementById("auto-tag-only-missing")?.checked);

    if (!dryRun && !(await showConfirmModal({ title: "Appliquer l'Auto-Tag", message: `Appliquer réellement les tags & UUID MusicBrainz sur un lot max de ${limit} pistes (empreinte ≥ ${minFp}% ET texte ≥ ${minText}%) ?`, rawMessage: true, confirmText: "Appliquer", variant: "primary", icon: "sparkles" }))) return;

    const res = await apiFetch("/api/tools/auto-tag-fingerprint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ min_fp_score: minFp, min_text_score: minText, only_missing_fields: onlyMissing, dry_run: dryRun, limit }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        dedupSingleToast(showErrorToast, "Auto-Tag impossible", data.detail || res.statusText);
        return;
    }
    _syncPrecisionButtonsState("auto_tag", { running: true, dry_run: dryRun, cancel_requested: false });
    startStatusPolling(1500);
    await pollStatusOnce();
}

async function runPrecisionAutoLrc(dryRun = true) {
    if (PRECISION_TOOL_RUNNING.auto_lrc) {
        await stopPrecisionTool("auto_lrc");
        return;
    }
    const minScore = Number(document.getElementById("auto-lrc-min-score")?.value || 92);
    const limit = Number(document.getElementById("auto-lrc-limit")?.value || 200);
    const syncedOnly = Boolean(document.getElementById("auto-lrc-synced-only")?.checked);

    if (!dryRun && !(await showConfirmModal({ title: "Télécharger les paroles", message: `Télécharger et écrire les paroles uniquement sur un lot max de ${limit} pistes sans aucune parole (score ≥ ${minScore}%, durée ±3s) ?`, rawMessage: true, confirmText: "Lancer", variant: "primary", icon: "file-text" }))) return;

    const res = await apiFetch("/api/tools/auto-lrc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ min_score: minScore, synced_only: syncedOnly, dry_run: dryRun, limit }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        dedupSingleToast(showErrorToast, "Auto-LRC impossible", data.detail || res.statusText);
        return;
    }
    _syncPrecisionButtonsState("auto_lrc", { running: true, dry_run: dryRun, cancel_requested: false });
    startStatusPolling(1500);
    await pollStatusOnce();
}

function _renderSinglePrecisionBox(boxId, stateObj, accent) {
    const box = document.getElementById(boxId);
    if (!box || !stateObj) return;
    const hasActivity = stateObj.running || stateObj.total > 0 || (stateObj.results || []).length > 0;
    box.classList.toggle("hidden", !hasActivity);
    if (!hasActivity) return;

    const pct = stateObj.total > 0 ? Math.round((stateObj.progress / stateObj.total) * 100) : 0;
    const stoppedSuffix = stateObj.stopped ? " • Interrompu" : "";
    const modeBadge = stateObj.dry_run
        ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">Simulation${stoppedSuffix} (aucun fichier modifié)</span>`
        : `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Modifications écrites${stoppedSuffix}</span>`;
    const barColor = accent === "purple" ? "bg-purple-500" : "bg-cyan-500";

    const rows = (stateObj.results || []).slice(0, 80).map(r => {
        const clickAttr = r.track_id ? `onclick="openTagModal(${Number(r.track_id)})" title="Cliquer pour inspecter la piste"` : "";
        const cursorCls = r.track_id ? "cursor-pointer hover:border-slate-600" : "";

        if (accent === "purple") {
            const titleLine = r.track_label || r.summary || r.filename || "Piste";
            const albumPart = r.album ? ` <span class="text-slate-400 font-normal">• ${escapeHtml(r.album)}</span>` : "";
            const diffs = Array.isArray(r.tag_diffs) ? r.tag_diffs : [];
            const uuids = Array.isArray(r.uuid_added) ? r.uuid_added : [];
            const diffPillsHtml = diffs.map(d => `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-[10px]"><span class="text-slate-400">${escapeHtml(d.label)} :</span><span class="text-slate-400 line-through">${escapeHtml(d.before)}</span><span class="text-slate-500">→</span><span class="text-emerald-300 font-semibold">${escapeHtml(d.after)}</span></span>`).join("");
            const uuidPillHtml = uuids.length ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-purple-500/10 border border-purple-500/25 text-[10px] text-purple-200"><span>+ UUID MusicBrainz : ${escapeHtml(uuids.join(", "))}</span></span>` : "";
            return `<div ${clickAttr} class="p-2.5 rounded-xl bg-[#0b1120] border border-slate-800 space-y-1.5 transition ${cursorCls}"><div class="flex items-start justify-between gap-2 min-w-0"><div class="text-xs font-semibold text-white min-w-0 flex-1 break-words leading-snug">${escapeHtml(titleLine)}${albumPart}</div><div class="flex items-center gap-1 shrink-0 font-mono text-[10px]"><span class="px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30">Audio ${r.fp_score}%</span><span class="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30">Texte ${r.text_score}%</span></div></div><div class="flex flex-wrap items-center gap-1.5">${diffPillsHtml}${uuidPillHtml}</div></div>`;
        }

        const deltaStr = (r.duration_diff !== null && r.duration_diff !== undefined) ? ` • écart ${Number(r.duration_diff) >= 0 ? "+" : ""}${r.duration_diff}s` : "";
        const syncLbl = r.synced ? "Synchronisées (.lrc)" : "Texte brut";
        return `<div ${clickAttr} class="p-2.5 rounded-xl bg-[#0b1120] border border-slate-800 space-y-1 transition ${cursorCls}"><div class="flex items-start justify-between gap-2 min-w-0"><div class="text-xs font-semibold text-white min-w-0 flex-1 break-words leading-snug">${escapeHtml(r.artist)} — ${escapeHtml(r.title)}${r.album ? ` <span class="text-slate-400 font-normal">• ${escapeHtml(r.album)}</span>` : ""}</div><span class="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-mono text-[10px] shrink-0">${escapeHtml(r.provider)} • ${r.score}%</span></div><div class="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400"><span class="text-cyan-300/90 font-medium">${syncLbl}${r.line_count ? ` (${r.line_count} lignes)` : ""}${escapeHtml(deltaStr)}</span>${r.preview_line ? `<span class="italic text-slate-400 truncate max-w-[260px]">« ${escapeHtml(r.preview_line)} »</span>` : ""}</div></div>`;
    }).join("");

    const nextHtml = `
        <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div class="flex items-center gap-2 min-w-0">${stateObj.running ? `<span class="inline-flex items-center gap-1.5 font-medium text-slate-200 truncate">${SPINNER_SVG} <span>${escapeHtml(stateObj.current_file)}</span></span>` : modeBadge}</div>
            <span class="font-mono text-slate-300 shrink-0">${stateObj.matched} ${stateObj.matched > 1 ? "retenues" : "retenue"} • ${stateObj.skipped} ${stateObj.skipped > 1 ? "ignorées" : "ignorée"} sur ${stateObj.progress}/${stateObj.total}</span>
        </div>
        ${stateObj.running ? `<div class="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden"><div class="${barColor} h-full transition-all" style="width:${pct}%"></div></div>` : ""}
        ${rows ? `<div data-precision-scroll class="max-h-64 overflow-y-auto overflow-x-hidden space-y-1.5 pr-1">${rows}</div>` : (!stateObj.running ? `<p class="text-[11px] text-slate-400 py-1">Aucune piste du lot n'a franchi le double seuil demandé.</p>` : "")}
    `;

    if (box.dataset.lastHtml === nextHtml) return;
    const prevScroller = box.querySelector("[data-precision-scroll]");
    const prevScrollTop = prevScroller ? prevScroller.scrollTop : 0;
    box.dataset.lastHtml = nextHtml;
    box.innerHTML = nextHtml;
    if (prevScrollTop > 0) {
        const nextScroller = box.querySelector("[data-precision-scroll]");
        if (nextScroller) nextScroller.scrollTop = prevScrollTop;
    }
}

function renderPrecisionToolsStatus(autoTagState, autoLrcState) {
    _syncPrecisionButtonsState("auto_tag", autoTagState);
    _syncPrecisionButtonsState("auto_lrc", autoLrcState);
    _renderSinglePrecisionBox("auto-tag-status-box", autoTagState, "purple");
    _renderSinglePrecisionBox("auto-lrc-status-box", autoLrcState, "cyan");
}

document.addEventListener("keydown", (e) => {
    if (!isDedupFullscreenModalOpen()) return;
    const lb = document.getElementById("cover-lightbox");
    if (lb && !lb.classList.contains("hidden")) return;

    if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeDedupFullscreenModal();
        return;
    }

    const keysHandled = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", " "];
    if (!keysHandled.includes(e.key)) return;

    const tag = (e.target?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || e.target?.isContentEditable) return;

    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;

    if (e.key === "ArrowUp") {
        prevDuplicate();
        return;
    }

    if (!RENDERED_MODAL_PAIR_SIG || !Array.isArray(DUPLICATE_MATCHES) || DUPLICATE_MATCHES.length === 0) return;

    const isTrackMode = DUPLICATE_MODE === "tracks" || DUPLICATE_MODE === "fingerprint";
    const isAlbumMode = DUPLICATE_MODE === "albums";
    const isArtistMode = DUPLICATE_MODE === "artists";

    if (e.key === "ArrowDown") {
        ignoreDuplicateBySig(RENDERED_MODAL_PAIR_SIG);
    } else if (e.key === "ArrowLeft") {
        if (isAlbumMode) mergeAlbumDuplicateBySig(RENDERED_MODAL_PAIR_SIG, "to_a");
        else if (isArtistMode) mergeArtistDuplicateBySig(RENDERED_MODAL_PAIR_SIG, "to_a");
        else if (isTrackMode) resolveDuplicateBySig(RENDERED_MODAL_PAIR_SIG, "keep_a");
    } else if (e.key === "ArrowRight") {
        if (isAlbumMode) mergeAlbumDuplicateBySig(RENDERED_MODAL_PAIR_SIG, "to_b");
        else if (isArtistMode) mergeArtistDuplicateBySig(RENDERED_MODAL_PAIR_SIG, "to_b");
        else if (isTrackMode) resolveDuplicateBySig(RENDERED_MODAL_PAIR_SIG, "keep_b");
    }
}, true);

document.addEventListener("wheel", (e) => {
    if (!isDedupFullscreenModalOpen()) return;
    const innerScrollable = e.target?.closest?.(".overflow-y-auto");
    if (innerScrollable && document.getElementById("dedup-fullscreen-modal")?.contains(innerScrollable)) return;
    e.preventDefault();
}, { passive: false });

document.addEventListener("touchmove", (e) => {
    if (!isDedupFullscreenModalOpen()) return;
    const innerScrollable = e.target?.closest?.(".overflow-y-auto");
    if (innerScrollable && document.getElementById("dedup-fullscreen-modal")?.contains(innerScrollable)) return;
    e.preventDefault();
}, { passive: false });
