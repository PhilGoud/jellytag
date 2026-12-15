// --- CLIENT API, AUTHENTIFICATION & NAVIGATION ---
let TOKEN = localStorage.getItem("jellytag_token") || "";
const SPINNER_SVG = `<svg class="w-4 h-4 animate-spin inline-block shrink-0" viewBox="0 0 24 24" fill="none"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path></svg>`;

function setButtonLoading(btnOrId, isLoading, text = null) {
    const btn = typeof btnOrId === "string" ? document.getElementById(btnOrId) : btnOrId;
    if (!btn) return;
    if (isLoading) {
        if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
        btn.disabled = true;
        btn.classList.add("opacity-70", "cursor-not-allowed");
        btn.innerHTML = text ? `${SPINNER_SVG} <span>${text}</span>` : SPINNER_SVG;
    } else {
        btn.disabled = false;
        btn.classList.remove("opacity-70", "cursor-not-allowed");
        if (btn.dataset.origHtml) {
            btn.innerHTML = btn.dataset.origHtml;
            delete btn.dataset.origHtml;
        }
        renderIcons(btn);
    }
}

function authHeaders(extra = {}) {
    return { "Authorization": `Bearer ${TOKEN}`, ...extra };
}

async function apiFetch(url, options = {}) {
    options.headers = authHeaders(options.headers || {});
    const res = await fetch(url, options);
    if (res.status === 401) {
        logout();
        throw new Error("Session expirée");
    }
    return res;
}

// --- AUTHENTIFICATION ---

document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = document.getElementById("login-user").value;
    const password = document.getElementById("login-pass").value;
    const errEl = document.getElementById("login-error");
    errEl.classList.add("hidden");

    setButtonLoading("login-submit-btn", true, "Connexion...");
    let res;
    try {
        res = await fetch("/api/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username, password }),
        });
    } finally {
        setButtonLoading("login-submit-btn", false);
    }
    if (!res.ok) {
        errEl.classList.remove("hidden");
        return;
    }
    const data = await res.json();
    TOKEN = data.token;
    localStorage.setItem("jellytag_token", TOKEN);
    initApp();
});

function logout() {
    TOKEN = "";
    localStorage.removeItem("jellytag_token");
    if (typeof STATUS_INTERVAL !== "undefined" && STATUS_INTERVAL) {
        clearInterval(STATUS_INTERVAL);
        STATUS_INTERVAL = null;
    }
    document.getElementById("app-shell").classList.add("hidden");
    document.getElementById("login-view").classList.remove("hidden");
    lucide.createIcons();
}

let ACTIVE_TAB = "library";
let IS_RESTORING_URL = false;

function syncUrlState(push = false) {
    if (IS_RESTORING_URL || !window.history) return;
    const params = new URLSearchParams();
    if (ACTIVE_TAB && ACTIVE_TAB !== "library") {
        params.set("tab", ACTIVE_TAB);
    }
    if (ACTIVE_TAB === "library") {
        if (CURRENT_VIEW && CURRENT_VIEW !== "tracks") {
            params.set("view", CURRENT_VIEW);
        }
        if (MISSING_FILTER && MISSING_FILTER !== "all") {
            params.set("filter", MISSING_FILTER);
        }
        const searchVal = (document.getElementById("library-search")?.value || "").trim();
        if (searchVal) {
            params.set("q", searchVal);
        }
        if (ACTIVE_ENTITY_SCOPE_TEXT) {
            params.set("scope", ACTIVE_ENTITY_SCOPE_TEXT);
        }
        if (ALBUM_FILTER_TRACK_IDS && ALBUM_FILTER_TRACK_IDS.size > 0 && ALBUM_FILTER_TRACK_IDS.size <= 500) {
            params.set("tids", [...ALBUM_FILTER_TRACK_IDS].join(","));
        }
        if (CURRENT_VIEW === "tracks") {
            if (TRACK_SORT_FIELD !== "last_modified" || TRACK_SORT_DIR !== "desc") {
                params.set("sort", TRACK_SORT_FIELD);
                params.set("dir", TRACK_SORT_DIR);
            }
            if (TRACKS_DISPLAY_LIMIT > 200) {
                params.set("limit", String(TRACKS_DISPLAY_LIMIT));
            }
        } else if (CURRENT_VIEW === "albums") {
            if (ALBUM_SORT_MODE && ALBUM_SORT_MODE !== "alpha") {
                params.set("asort", ALBUM_SORT_MODE);
            }
            if (ALBUM_MULTI_COVER_ONLY) params.set("mc", "1");
            if (ALBUM_MULTI_TRACK_ONLY) params.set("mt", "1");
            if (ALBUM_MULTI_ALBUM_ARTIST_ONLY) params.set("maa", "1");
            if (CARDS_DISPLAY_LIMIT > 240) {
                params.set("limit", String(CARDS_DISPLAY_LIMIT));
            }
        } else if (CURRENT_VIEW === "artists") {
            if (ARTIST_NO_PHOTO_ONLY) params.set("nophoto", "1");
            if (CARDS_DISPLAY_LIMIT > 240) {
                params.set("limit", String(CARDS_DISPLAY_LIMIT));
            }
        }
    } else if (ACTIVE_TAB === "scan") {
        if (typeof IMPORT_HISTORY_SOURCE_FILTER !== "undefined" && IMPORT_HISTORY_SOURCE_FILTER !== "all") {
            params.set("hfilter", IMPORT_HISTORY_SOURCE_FILTER);
        }
        const histQuery = (document.getElementById("history-search")?.value || "").trim();
        if (histQuery) {
            params.set("hq", histQuery);
        }
    } else if (ACTIVE_TAB === "tools") {
        const dedupMode = document.getElementById("dedup-mode")?.value || DUPLICATE_MODE;
        if (dedupMode && dedupMode !== "tracks") {
            params.set("dedup", dedupMode);
        }
    }
    if (typeof SELECTED_LIBRARY_ID !== "undefined" && String(SELECTED_LIBRARY_ID || "").trim()) {
        params.set("library", String(SELECTED_LIBRARY_ID).trim());
    }
    if (typeof window.ACTIVE_HELP_PAGE === "string" && window.ACTIVE_HELP_PAGE.trim()) {
        params.set("help", window.ACTIVE_HELP_PAGE.trim());
    }
    const qs = params.toString();
    const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    if (`${window.location.pathname}${window.location.search}` === newUrl) return;
    if (push) {
        window.history.pushState(null, "", newUrl);
    } else {
        window.history.replaceState(null, "", newUrl);
    }
}

function extractSharedYouTubeUrl(params) {
    const candidates = [
        params.get("share_url") || "",
        params.get("share_text") || "",
        params.get("share_title") || "",
    ];
    for (const raw of candidates) {
        const txt = String(raw || "").trim();
        if (!txt) continue;
        const urlMatch = txt.match(/https?:\/\/[^\s<>"']+/i);
        if (urlMatch) {
            return urlMatch[0].replace(/[.,;!?)]+$/, "");
        }
        if (looksLikeYouTubeUrl(txt)) {
            return txt;
        }
    }
    return "";
}

async function applyUrlState(scrollTop = false) {
    IS_RESTORING_URL = true;
    try {
        const params = new URLSearchParams(window.location.search);
        const sharedUrl = extractSharedYouTubeUrl(params);
        const sharedRawQuery = !sharedUrl
            ? [params.get("share_text"), params.get("share_title"), params.get("share_url")]
                .map(v => String(v || "").trim())
                .find(Boolean) || ""
            : "";
        const hasSharedPayload = Boolean(sharedUrl || sharedRawQuery);
        const tabParam = params.get("tab");
        const targetTab = hasSharedPayload
            ? "scan"
            : (["library", "scan", "tools"].includes(tabParam) ? tabParam : "library");
        const viewParam = params.get("view");
        const targetView = ["tracks", "albums", "artists"].includes(viewParam) ? viewParam : "tracks";
        const filterParam = params.get("filter");
        const validFilters = [
            "all", "missing_title", "missing_artist", "missing_album", "missing_year",
            "missing_genre", "missing_cover", "low_cover", "low_quality", "missing_lrc",
        ];
        const targetFilter = validFilters.includes(filterParam) ? filterParam : "all";
        const targetQuery = params.get("q") || "";
        const dedupParam = params.get("dedup");

        resetLocalTabParameters();

        if (dedupParam && ["tracks", "fingerprint", "albums", "artists"].includes(dedupParam)) {
            const dedupSelect = document.getElementById("dedup-mode");
            if (dedupSelect && dedupSelect.value !== dedupParam) {
                dedupSelect.value = dedupParam;
                onDedupModeChange();
            }
        }

        const hFilterParam = params.get("hfilter");
        const hQueryParam = params.get("hq") || "";
        const histInput = document.getElementById("history-search");
        if (histInput) {
            histInput.value = hQueryParam;
            document.getElementById("clear-history-search-btn")?.classList.toggle("hidden", !hQueryParam);
        }
        if (typeof setImportHistoryFilter === "function") {
            const validHFilters = ["all", "import", "scan", "direct", "error"];
            setImportHistoryFilter(validHFilters.includes(hFilterParam) ? hFilterParam : "all");
        }

        const searchInput = document.getElementById("library-search");
        if (searchInput) {
            searchInput.value = targetQuery;
            document.getElementById("clear-search-btn")?.classList.toggle("hidden", !targetQuery);
        }

        const scopeParam = params.get("scope") || "";
        const tidsParam = params.get("tids") || "";
        if (tidsParam) {
            const parsedIds = tidsParam
                .split(",")
                .map(s => Number(s.trim()))
                .filter(n => Number.isFinite(n) && n > 0);
            if (parsedIds.length > 0) {
                ALBUM_FILTER_TRACK_IDS = new Set(parsedIds);
            }
        }
        if (scopeParam) {
            ACTIVE_ENTITY_SCOPE_TEXT = scopeParam;
            updateEntityScopeBadge();
        }

        const validSortFields = [
            "last_modified", "cover", "track_number", "title", "artist",
            "album", "year", "duration", "lyrics", "cover_dim", "bitrate",
        ];
        const sortParam = params.get("sort");
        const dirParam = params.get("dir");
        if (validSortFields.includes(sortParam)) {
            TRACK_SORT_FIELD = sortParam;
            TRACK_SORT_DIR = dirParam === "asc" ? "asc" : (dirParam === "desc" ? "desc" : "asc");
            const mobSel = document.getElementById("track-sort-select");
            if (mobSel) {
                const optVal = `${TRACK_SORT_FIELD}:${TRACK_SORT_DIR}`;
                if ([...mobSel.options].some(o => o.value === optVal)) {
                    mobSel.value = optVal;
                }
            }
        }

        const asortParam = params.get("asort");
        if (["alpha", "tracks_desc", "tracks_asc"].includes(asortParam)) {
            ALBUM_SORT_MODE = asortParam;
            const albSortSel = document.getElementById("album-sort-select");
            if (albSortSel) albSortSel.value = asortParam;
        }

        if (params.get("mc") === "1") {
            ALBUM_MULTI_COVER_ONLY = true;
            setFilterBtnActiveVisual("btn-album-multi-cover", true, ["bg-amber-500/20", "text-amber-300", "border-amber-500/40"]);
        }
        if (params.get("mt") === "1") {
            ALBUM_MULTI_TRACK_ONLY = true;
            setFilterBtnActiveVisual("btn-album-multi-track", true, ["bg-blue-500/20", "text-blue-300", "border-blue-500/40"]);
        }
        if (params.get("maa") === "1") {
            ALBUM_MULTI_ALBUM_ARTIST_ONLY = true;
            setFilterBtnActiveVisual("btn-album-multi-album-artist", true, ["bg-purple-500/20", "text-purple-300", "border-purple-500/40"]);
        }
        if (params.get("nophoto") === "1") {
            ARTIST_NO_PHOTO_ONLY = true;
            setFilterBtnActiveVisual("btn-artist-no-photo", true, ["bg-amber-500/20", "text-amber-300", "border-amber-500/40"]);
        }

        const limitParam = parseInt(params.get("limit") || "0", 10);
        if (Number.isFinite(limitParam) && limitParam > 0) {
            if (targetView === "tracks" && limitParam > 200) {
                TRACKS_DISPLAY_LIMIT = Math.min(1000, limitParam);
            } else if ((targetView === "albums" || targetView === "artists") && limitParam > 240) {
                CARDS_DISPLAY_LIMIT = Math.min(1000, limitParam);
            }
        }

        MISSING_FILTER = targetFilter;
        validFilters.forEach(k => {
            document.getElementById(`kpi-${k}`)?.classList.toggle("kpi-active", k === targetFilter);
        });

        const urlLib = params.get("library");
        if (urlLib !== null && typeof SELECTED_LIBRARY_ID !== "undefined") {
            SELECTED_LIBRARY_ID = String(urlLib || "").trim();
            if (typeof _writeLibraryIdToUrl === "function") _writeLibraryIdToUrl(SELECTED_LIBRARY_ID);
            try {
                if (typeof localStorage !== "undefined" && typeof LIBRARY_STORAGE_KEY !== "undefined") {
                    if (SELECTED_LIBRARY_ID) localStorage.setItem(LIBRARY_STORAGE_KEY, SELECTED_LIBRARY_ID);
                    else localStorage.removeItem(LIBRARY_STORAGE_KEY);
                }
            } catch (_) {}
            const libSel = document.getElementById("library-filter-select");
            if (libSel) libSel.value = SELECTED_LIBRARY_ID;
        }
        await setLibraryView(targetView, { preserveLocalFilters: true });
        switchTab(targetTab, { pushHistory: false, scrollTop });

        const helpParam = (params.get("help") || "").trim().toLowerCase();
        if (helpParam && typeof openHelpModal === "function") {
            openHelpModal(helpParam, false);
        } else if (typeof closeHelpModal === "function") {
            closeHelpModal(false);
        }

        if (hasSharedPayload) {
            const inputVal = sharedUrl || sharedRawQuery;
            const directInput = document.getElementById("direct-yt-input");
            if (directInput) {
                directInput.value = inputVal;
                onDirectInputChange();
            }
            window.history.replaceState(null, "", `${window.location.pathname}?tab=scan`);
            if (typeof setFilesTabShareLoader === "function") {
                setFilesTabShareLoader(true, "Ouverture du lien partagé...");
            }
            const btnSub = document.getElementById("btn-direct-submit");
            if (sharedUrl) {
                if (isValidYouTubePlaylistUrl(sharedUrl)) {
                    openPlaylistAsAlbumModal(sharedUrl, btnSub).finally(() => {
                        if (typeof setFilesTabShareLoader === "function") setFilesTabShareLoader(false);
                    });
                } else {
                    downloadDirectUrl(sharedUrl, null, btnSub);
                }
            } else if (sharedRawQuery) {
                searchDirectQuery(sharedRawQuery).finally(() => {
                    if (typeof setFilesTabShareLoader === "function") setFilesTabShareLoader(false);
                });
            }
        }
    } finally {
        IS_RESTORING_URL = false;
    }
}

window.addEventListener("popstate", () => {
    if (TOKEN) {
        applyUrlState(false);
    }
});

let BOOT_CHECK_COMPLETED = false;

function _formatBootConsoleLine(entry) {
    const raw = escapeHtml(entry.text || "");
    const tsHtml = `<span class="text-slate-600 select-none mr-2">${escapeHtml(entry.ts || "")}</span>`;
    let colored = raw.replace(/^(\[[^\]]+\])/, '<span class="text-sky-400 font-semibold">$1</span>');
    if (entry.level === "error") {
        colored = `<span class="text-rose-400">${raw}</span>`;
    } else if (entry.level === "warn") {
        colored = `<span class="text-amber-300">${raw}</span>`;
    } else if (entry.level === "ok") {
        colored = `<span class="text-emerald-400 font-medium">${colored}</span>`;
    } else {
        colored = `<span class="text-slate-200">${colored}</span>`;
    }
    return `<div class="break-words">${tsHtml}${colored}</div>`;
}

async function waitForServerBootIfNeeded() {
    if (BOOT_CHECK_COMPLETED) return;
    const bootView = document.getElementById("boot-view");
    if (!bootView) {
        BOOT_CHECK_COMPLETED = true;
        return;
    }

    let sinceSeq = 0;
    let totalLines = 0;
    let shownOverlay = false;
    const consoleOut = document.getElementById("boot-console-output");
    const phaseEl = document.getElementById("boot-phase-title");
    const detailEl = document.getElementById("boot-phase-detail");
    const pctEl = document.getElementById("boot-percent-label");
    const barEl = document.getElementById("boot-progress-bar");
    const elapsedEl = document.getElementById("boot-elapsed-pill");
    const countEl = document.getElementById("boot-log-count");

    while (true) {
        try {
            const res = await fetch(`/api/boot-status?since_seq=${sinceSeq}`, { cache: "no-store" });
            if (res.ok) {
                const st = await res.json();
                if (st.ready && !shownOverlay) {
                    // Serveur déjà chaud : aucune latence ajoutée, passage direct à l'application
                    BOOT_CHECK_COMPLETED = true;
                    return;
                }

                if (!shownOverlay) {
                    shownOverlay = true;
                    document.getElementById("login-view")?.classList.add("hidden");
                    document.getElementById("app-shell")?.classList.add("hidden");
                    bootView.classList.remove("hidden", "boot-fade-out");
                    if (consoleOut) consoleOut.innerHTML = "";
                }

                const pct = Math.max(2, Math.min(100, Number(st.percent) || 0));
                if (phaseEl && st.phase) phaseEl.textContent = st.phase;
                if (detailEl && st.detail) detailEl.textContent = st.detail;
                if (pctEl) pctEl.textContent = `${pct}%`;
                if (barEl) barEl.style.width = `${pct}%`;
                if (elapsedEl && typeof st.elapsed_sec === "number") {
                    elapsedEl.textContent = `${st.elapsed_sec.toFixed(1)}s`;
                }

                if (Array.isArray(st.logs) && st.logs.length > 0 && consoleOut) {
                    const wasNearBottom = (consoleOut.scrollHeight - consoleOut.scrollTop - consoleOut.clientHeight) < 48;
                    consoleOut.querySelector("[data-boot-cursor-row]")?.remove();
                    const fragHtml = st.logs.map(_formatBootConsoleLine).join("")
                        + `<div data-boot-cursor-row class="pt-0.5"><span class="text-sky-500/80 select-none">› </span><span class="boot-cursor"></span></div>`;
                    consoleOut.insertAdjacentHTML("beforeend", fragHtml);
                    totalLines += st.logs.length;
                    if (countEl) countEl.textContent = `${totalLines} ligne${totalLines > 1 ? "s" : ""}`;
                    if (wasNearBottom) {
                        consoleOut.scrollTop = consoleOut.scrollHeight;
                    }
                }
                if (typeof st.latest_seq === "number") {
                    sinceSeq = st.latest_seq;
                }

                if (st.ready) {
                    BOOT_CHECK_COMPLETED = true;
                    await new Promise(r => setTimeout(r, 420));
                    bootView.classList.add("boot-fade-out");
                    setTimeout(() => bootView.classList.add("hidden"), 270);
                    return;
                }
            }
        } catch (_) {
            // Si Uvicorn redémarre encore pendant 1-2s, affiche immédiatement l'écran d'attente au lieu d'une erreur
            if (!shownOverlay) {
                shownOverlay = true;
                document.getElementById("login-view")?.classList.add("hidden");
                document.getElementById("app-shell")?.classList.add("hidden");
                bootView.classList.remove("hidden", "boot-fade-out");
            }
            if (phaseEl) phaseEl.textContent = "Démarrage du conteneur jellytag_web...";
            if (detailEl) detailEl.textContent = "Attente de l'ouverture du port HTTP...";
        }
        await new Promise(r => setTimeout(r, 450));
    }
}

async function initApp() {
    await waitForServerBootIfNeeded();
    if (!TOKEN) {
        logout();
        return;
    }
    document.getElementById("login-view").classList.add("hidden");
    document.getElementById("app-shell").classList.remove("hidden");
    const container = document.getElementById("library-content");
    if (LIBRARY_TOTAL_MATCHED === 0 && ALL_TRACKS.length === 0 && container) {
        container.innerHTML = `<div data-initial-loader="1" class="py-12 flex items-center justify-center gap-2.5 text-sm text-blue-400">${SPINNER_SVG} <span>Chargement de la bibliothèque...</span></div>`;
    }
    await loadAtlasManifest();
    await applyUrlState(false);
    await updateMissingCounters();
    await loadImportSources();
    loadImportHistory();
    loadIgnoredDuplicatesCounts();
    loadAcoustIdSettings();
    if (ACTIVE_TAB !== "tools") {
        loadYtdlpCookiesStatus();
    }
    await pollStatusOnce();
    startStatusPolling();
    lucide.createIcons();
}

// --- NAVIGATION ---

function switchTab(tabName, options = {}) {
    const { pushHistory = true, scrollTop = true } = options;
    ACTIVE_TAB = tabName;
    ["library", "scan", "tools"].forEach(t => {
        document.getElementById(`tab-${t}`).classList.toggle("hidden", t !== tabName);
        const isActive = t === tabName;

        const navBtn = document.getElementById(`nav-${t}`);
        if (navBtn) {
            navBtn.classList.toggle("text-blue-400", isActive);
            navBtn.classList.toggle("text-slate-400", !isActive);
        }

        const mNavBtn = document.getElementById(`m-nav-${t}`);
        if (mNavBtn) {
            mNavBtn.classList.toggle("text-blue-400", isActive);
            mNavBtn.classList.toggle("text-slate-400", !isActive);
        }
    });
    syncUrlState(pushHistory);
    if (tabName === "scan") {
        if (!ALL_TRACKS.length) {
            loadTracks().then(() => loadImportHistory());
        } else {
            loadImportHistory();
        }
    } else if (tabName === "tools") {
        loadYtdlpCookiesStatus(true);
        loadAcoustIdSettings();
    }
    if (scrollTop) {
        window.scrollTo({ top: 0, behavior: "smooth" });
    }
    lucide.createIcons();
}

document.addEventListener("visibilitychange", () => {
    if (!TOKEN) return;
    if (document.hidden) {
        if (typeof STATUS_INTERVAL !== "undefined" && STATUS_INTERVAL) {
            clearInterval(STATUS_INTERVAL);
            STATUS_INTERVAL = null;
        }
    } else if (typeof pollStatusOnce === "function") {
        pollStatusOnce();
        startStatusPolling();
    }
});