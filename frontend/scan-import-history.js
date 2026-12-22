// --- SCAN, IMPORT, HISTORIQUE & POLLING STATUT SERVEUR ---

let LAST_DOWNLOAD_EVENT_SEQ = 0;
let DOWNLOAD_SEQ_INITIALIZED = false;
let ACTIVE_SERVER_DOWNLOAD_JOBS = [];
let STATUS_INTERVAL = null;
let IS_POLLING_STATUS = false;
let WAS_TASK_RUNNING = false;
let WAS_SCAN_RUNNING = false;
let WAS_IMPORT_RUNNING = false;
let LAST_SCAN_LIVE_REFRESH_COUNT = 0;
let CLIENT_HISTORY_VERSION = 0;
let IMPORT_HISTORY_ITEMS = [];
let IMPORT_HISTORY_SOURCE_FILTER = "all"; // "all" | "import" | "scan" | "direct" | "error"
let IS_PURGING_UNAVAILABLE_HISTORY = false;
let HISTORY_REPAIR_CONTEXT = null; // { historyId, title, artist, album_artist, album, track_number, year, genre, inherit_cover_track_id, cover_url }
let QUEUE_BATCH_PEAK = 0;

async function confirmScanLibraries(targetLibs, force = false) {
    const libs = Array.isArray(targetLibs) ? targetLibs : [];
    const tr = (txt, vars = null) => {
        if (typeof t === "function") return t(txt, vars);
        if (!vars) return txt;
        let out = txt;
        for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v ?? ""));
        return out;
    };
    const trDefaultLibName = (n) => (n === "Bibliothèque principale" ? tr("Bibliothèque principale") : n);
    const hasReadonly = libs.some(l => Boolean(l?.readonly));
    const hasFixed = libs.some(l => !l?.readonly && Boolean(l?.is_fixed));
    const hasDefault = libs.some(l => !l?.readonly && !l?.is_fixed);

    const libsHtml = libs.map(l => {
        const isRo = Boolean(l?.readonly);
        const isFx = !isRo && Boolean(l?.is_fixed);
        const badge = isRo
            ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/30 shrink-0">ReadOnly</span>`
            : (isFx
                ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">${escapeHtml(tr("Fixe"))}</span>`
                : `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">${escapeHtml(tr("Par défaut"))}</span>`);
        return `<div class="flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl bg-[#090e1a] border border-slate-800/90">
            <div class="min-w-0 flex-1">
                <div class="text-xs font-semibold text-white truncate">${escapeHtml(trDefaultLibName(l?.name || "Musique"))}</div>
                ${l?.path ? `<div class="text-[11px] font-mono text-slate-400 truncate">${escapeHtml(l.path)}</div>` : ""}
            </div>${badge}</div>`;
    }).join("");

    const sections = [];
    if (force) {
        sections.push(`<div class="rounded-xl bg-purple-500/10 border border-purple-500/30 p-3 space-y-1">
            <div class="text-[11px] font-semibold text-purple-300 flex items-center gap-1.5"><i data-lucide="rotate-ccw" class="w-3.5 h-3.5 shrink-0"></i><span>${escapeHtml(tr("Rebuild complet activé"))}</span></div>
            <p class="text-[11px] text-slate-300 leading-relaxed">${escapeHtml(tr("La base des pistes sera entièrement réindexée et toutes les planches de l'atlas seront régénérées."))}</p>
        </div>`);
    }
    if (hasDefault) {
        sections.push(`<div class="rounded-xl bg-emerald-500/10 border border-emerald-500/25 p-3 space-y-1.5">
            <div class="text-[11px] font-semibold text-emerald-300 flex items-center gap-1.5"><i data-lucide="folder-sync" class="w-3.5 h-3.5 shrink-0"></i><span>${escapeHtml(tr("Bibliothèques Par défaut"))}</span></div>
            <ul class="text-[11px] text-slate-300 space-y-1 list-disc list-inside leading-relaxed">
                <li>${escapeHtml(tr("Normalisation des tags et noms de fichiers (Title Case, classement Artiste/Album/01 - Titre.ext), ReplayGain EBU R128 et faststart M4A."))}</li>
                <li>${escapeHtml(tr("Synchronisation bidirectionnelle de .lrc, cover.jpg et album.nfo / artist.nfo (le fichier le plus volumineux est conservé en cas de doublon)."))}</li>
            </ul>
        </div>`);
    }
    if (hasFixed) {
        sections.push(`<div class="rounded-xl bg-amber-500/10 border border-amber-500/25 p-3 space-y-1.5">
            <div class="text-[11px] font-semibold text-amber-300 flex items-center gap-1.5"><i data-lucide="lock" class="w-3.5 h-3.5 shrink-0"></i><span>${escapeHtml(tr("Bibliothèques Fixes (cadenas fermé)"))}</span></div>
            <ul class="text-[11px] text-slate-300 space-y-1 list-disc list-inside leading-relaxed">
                <li>${escapeHtml(tr("Scan 100 % passif : indexation, durée réelle et empreintes acoustiques uniquement."))}</li>
                <li>${escapeHtml(tr("Aucun déplacement, renommage ni écriture sur disque (ni tags, ni cover.jpg, folder.jpg, album.nfo, artist.nfo ou .lrc)."))}</li>
            </ul>
        </div>`);
    }
    if (hasReadonly) {
        sections.push(`<div class="rounded-xl bg-sky-500/10 border border-sky-500/25 p-3 space-y-1.5">
            <div class="text-[11px] font-semibold text-sky-300 flex items-center gap-1.5"><i data-lucide="eye" class="w-3.5 h-3.5 shrink-0"></i><span>${escapeHtml(tr("Bibliothèques ReadOnly (:ro)"))}</span></div>
            <p class="text-[11px] text-slate-300 leading-relaxed">${escapeHtml(tr("Indexation et empreintes acoustiques en lecture seule : toute écriture ou suppression est bloquée."))}</p>
        </div>`);
    }

    const htmlBody = `
        <div class="space-y-1.5">
            <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-400">${escapeHtml(tr("Bibliothèques synchronisées"))} (${libs.length})</div>
            <div class="space-y-1.5 max-h-40 overflow-y-auto pr-0.5">${libsHtml}</div>
        </div>
        <div class="space-y-2">${sections.join("")}</div>
        <div class="text-[11px] text-slate-400 flex items-center gap-1.5 pt-0.5">
            <i data-lucide="server" class="w-3.5 h-3.5 text-purple-400 shrink-0"></i>
            <span>${escapeHtml(tr("Jellyfin sera notifié à la fin du scan si le serveur est lié."))}</span>
        </div>`;

    return showConfirmModal({
        title: libs.length === 1 ? tr("Scanner la bibliothèque « {name} »", { name: trDefaultLibName(libs[0]?.name || "Musique") }) : tr("Lancer la synchronisation des bibliothèques"),
        rawMessage: true, message: "", htmlBody,
        confirmText: tr("Lancer le scan"),
        variant: force ? "warning" : "primary",
        icon: force ? "rotate-ccw" : "play",
        wide: true,
    });
}

async function startScan() {
    const force = Boolean(document.getElementById("scan-force")?.checked);
    if (typeof ensureMusicLibrariesLoaded === "function") await ensureMusicLibrariesLoaded();
    const cached = Array.isArray(window.MUSIC_LIBRARIES_CACHE) ? window.MUSIC_LIBRARIES_CACHE : [];
    const targetLibs = cached.length > 0 ? cached : [{ id: 0, name: "Musique", path: (document.getElementById("music-dir-input")?.value || "/music").trim(), is_fixed: false, readonly: false }];
    if (!(await confirmScanLibraries(targetLibs, force))) return;
    setButtonLoading("btn-start-scan", true, "Démarrage...");
    try {
        await apiFetch(`/api/scan?force=${force}&organize=true`, { method: "POST" });
        await pollStatusOnce();
    } finally {
        setButtonLoading("btn-start-scan", false);
    }
}

async function loadImportSources() {
    if (typeof ensureMusicLibrariesLoaded === "function") await ensureMusicLibrariesLoaded();
    const libs = Array.isArray(MUSIC_LIBRARIES_CACHE) ? MUSIC_LIBRARIES_CACHE : [];
    const res = await apiFetch("/api/import-sources");
    const sources = await res.json();
    const list = document.getElementById("import-sources-list");
    list.innerHTML = sources.map(s => {
        const mappedLib = libs.find(l => Number(l.id) === Number(s.target_library_id)) || libs[0];
        const libBadge = mappedLib ? `<span class="px-2 py-0.5 rounded text-[10px] bg-blue-500/15 text-blue-300 border border-blue-500/30 truncate max-w-[120px]" title="${escapeHtml(mappedLib.path)}">→ ${escapeHtml(mappedLib.name)}</span>` : "";
        return `
        <div class="flex items-center justify-between gap-2 bg-[#111827] px-3 py-2 rounded-xl border border-slate-800">
            <span class="truncate text-slate-300 font-mono text-[11px] min-w-0 flex-1">${escapeHtml(s.path)}</span>
            <div class="flex items-center gap-1.5 shrink-0">
                ${libBadge}
                ${s.delete_after_import ? `<span title="Suppression après vérification SHA-256" class="px-2 py-0.5 rounded text-[10px] bg-amber-500/15 text-amber-300 border border-amber-500/30">Suppr. source</span>` : ""}
                <span class="px-2 py-0.5 rounded text-[10px] ${s.auto_import ? 'bg-emerald-500/20 text-emerald-400' : 'bg-slate-800 text-slate-400'}">
                    ${s.auto_import ? 'Auto' : 'Manuel'}
                </span>
                <button onclick="deleteImportSource(${s.id})" class="p-1 text-red-400 hover:text-red-300">✕</button>
            </div>
        </div>`;
    }).join("") || `<span class="text-slate-500">Aucun dossier source configuré.</span>`;
}

async function addImportSource() {
    const path = document.getElementById("new-source-path").value.trim();
    const rawLib = (document.getElementById("new-source-library")?.value || "").trim();
    const target_library_id = rawLib ? Number(rawLib) : null;
    const auto_import = document.getElementById("new-source-auto").checked;
    const delete_after_import = Boolean(document.getElementById("new-source-delete")?.checked);
    if (!path) return;
    await apiFetch("/api/import-sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path, target_library_id, auto_import, delete_after_import }),
    });
    document.getElementById("new-source-path").value = "";
    const delCb = document.getElementById("new-source-delete");
    if (delCb) delCb.checked = false;
    loadImportSources();
}

async function deleteImportSource(id) {
    await apiFetch(`/api/import-sources/${id}`, { method: "DELETE" });
    loadImportSources();
}

async function startImport() {
    setButtonLoading("btn-start-import", true, "Lancement...");
    try {
        await apiFetch("/api/import/run", { method: "POST" });
        await pollStatusOnce();
    } finally {
        setButtonLoading("btn-start-import", false);
    }
}

function formatHistoryDate(isoStr) {
    if (!isoStr) return "";
    const dt = new Date(isoStr);
    if (Number.isNaN(dt.getTime())) return "";
    const now = new Date();
    const timePart = dt.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    if (dt.toDateString() === now.toDateString()) {
        return `Aujourd'hui à ${timePart}`;
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (dt.toDateString() === yesterday.toDateString()) {
        return `Hier à ${timePart}`;
    }
    const datePart = dt.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
    return `${datePart} ${timePart}`;
}

async function loadImportHistory(withSpinner = false) {
    if (withSpinner) {
        setButtonLoading("btn-refresh-history", true, "Actualisation...");
    }
    try {
        const res = await apiFetch("/api/import-history?limit=1000");
        if (res.ok) {
            const hVer = Number(res.headers.get("X-History-Version") || 0);
            if (hVer) CLIENT_HISTORY_VERSION = hVer;
            IMPORT_HISTORY_ITEMS = await res.json();
            renderImportHistory();
        }
    } catch (_) {
    } finally {
        if (withSpinner) {
            setButtonLoading("btn-refresh-history", false);
        }
    }
}

function setImportHistoryFilter(sourceType) {
    IMPORT_HISTORY_SOURCE_FILTER = sourceType || "all";
    const styles = {
        all: {
            active: "px-3 py-1.5 rounded-xl bg-blue-600 text-white border border-blue-500 text-xs font-medium flex items-center gap-1.5 transition",
            inactive: "px-3 py-1.5 rounded-xl bg-[#0b1120] hover:border-blue-500/40 border border-slate-700 text-slate-300 text-xs font-medium flex items-center gap-1.5 transition",
        },
        import: {
            active: "px-3 py-1.5 rounded-xl bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-xs font-medium flex items-center gap-1.5 transition",
            inactive: "px-3 py-1.5 rounded-xl bg-[#0b1120] hover:border-emerald-500/40 border border-slate-700 text-slate-300 text-xs font-medium flex items-center gap-1.5 transition",
        },
        scan: {
            active: "px-3 py-1.5 rounded-xl bg-blue-500/20 text-blue-300 border border-blue-500/40 text-xs font-medium flex items-center gap-1.5 transition",
            inactive: "px-3 py-1.5 rounded-xl bg-[#0b1120] hover:border-blue-500/40 border border-slate-700 text-slate-300 text-xs font-medium flex items-center gap-1.5 transition",
        },
        direct: {
            active: "px-3 py-1.5 rounded-xl bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 text-xs font-medium flex items-center gap-1.5 transition",
            inactive: "px-3 py-1.5 rounded-xl bg-[#0b1120] hover:border-cyan-500/40 border border-slate-700 text-slate-300 text-xs font-medium flex items-center gap-1.5 transition",
        },
        upload: {
            active: "px-3 py-1.5 rounded-xl bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-xs font-medium flex items-center gap-1.5 transition",
            inactive: "px-3 py-1.5 rounded-xl bg-[#0b1120] hover:border-emerald-500/40 border border-slate-700 text-slate-300 text-xs font-medium flex items-center gap-1.5 transition",
        },
        error: {
            active: "px-3 py-1.5 rounded-xl bg-rose-500/25 text-rose-200 border border-rose-500/50 text-xs font-medium flex items-center gap-1.5 transition",
            inactive: "px-3 py-1.5 rounded-xl bg-[#0b1120] hover:border-rose-500/40 border border-rose-500/30 text-rose-300 text-xs font-medium flex items-center gap-1.5 transition",
        },
    };
    ["all", "import", "scan", "direct", "upload", "error"].forEach(key => {
        const btn = document.getElementById(`hist-filter-${key}`);
        if (!btn) return;
        const wasHidden = key === "error" && btn.classList.contains("hidden");
        btn.className = (key === IMPORT_HISTORY_SOURCE_FILTER ? styles[key].active : styles[key].inactive) + (wasHidden ? " hidden" : "");
    });
    if (typeof syncUrlState === "function") syncUrlState(false);
    renderImportHistory();
}

async function dismissHistoryEntry(historyId) {
    if (!historyId) return;
    IMPORT_HISTORY_ITEMS = IMPORT_HISTORY_ITEMS.filter(x => x.id !== historyId);
    renderImportHistory();
    try {
        await apiFetch(`/api/import-history/${historyId}`, { method: "DELETE" });
    } catch (_) {}
}

async function repairFailedHistoryItem(historyId) {
    const item = IMPORT_HISTORY_ITEMS.find(x => x.id === historyId);
    if (!item) return;

    if (item.import_mode === "stage_replace" && item.track_id) {
        const existing = ALL_TRACKS.find(t => t.id === Number(item.track_id));
        if (existing) {
            openTagModal(existing.id);
            setTimeout(() => searchYtdlpSources(), 120);
            return;
        }
    }

    let parsedCtx = null;
    if (item.import_mode === "album_missing" && item.source_path && item.source_path.startsWith("{")) {
        try {
            parsedCtx = JSON.parse(item.source_path);
        } catch (_) {
            parsedCtx = null;
        }
    }

    HISTORY_REPAIR_CONTEXT = {
        historyId: item.id,
        title: parsedCtx?.title || item.title || "",
        artist: parsedCtx?.artist || item.artist || "",
        album_artist: parsedCtx?.album_artist || item.artist || "",
        album: parsedCtx?.album || item.album || "",
        track_number: parsedCtx?.track_number || "",
        year: parsedCtx?.year || "",
        genre: parsedCtx?.genre || "",
        inherit_cover_track_id: parsedCtx?.inherit_cover_track_id || null,
        cover_url: parsedCtx?.cover_url || null,
    };

    const searchQuery = (item.import_mode === "direct" && item.source_path && isValidYouTubeMusicUrl(item.source_path))
        ? item.source_path
        : [HISTORY_REPAIR_CONTEXT.artist, HISTORY_REPAIR_CONTEXT.title].filter(Boolean).join(" ").trim();

    if (ACTIVE_TAB !== "scan") {
        switchTab("scan", { scrollTop: false });
    }
    const directInput = document.getElementById("direct-yt-input");
    if (directInput) {
        directInput.value = searchQuery;
        onDirectInputChange();
        directInput.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    const albumHint = HISTORY_REPAIR_CONTEXT.album ? ` (sera rangé dans « ${HISTORY_REPAIR_CONTEXT.album} »)` : "";
    showInfoToast("Correction manuelle", `Choisis la bonne source pour « ${HISTORY_REPAIR_CONTEXT.title || searchQuery} »${albumHint}.`);

    if (searchQuery && !isValidYouTubeMusicUrl(searchQuery)) {
        await searchDirectQuery(searchQuery);
    }
}

function onHistorySearchInput() {
    const val = document.getElementById("history-search")?.value || "";
    const clearBtn = document.getElementById("clear-history-search-btn");
    if (clearBtn) clearBtn.classList.toggle("hidden", !val);
    if (typeof syncUrlState === "function") syncUrlState(false);
    renderImportHistory();
}

function clearHistorySearch() {
    const input = document.getElementById("history-search");
    if (input) input.value = "";
    const clearBtn = document.getElementById("clear-history-search-btn");
    if (clearBtn) clearBtn.classList.add("hidden");
    if (typeof syncUrlState === "function") syncUrlState(false);
    renderImportHistory();
}

async function purgeImportHistory() {
    const scopeLabels = {
        all: "tout l'historique (ajouts, téléchargements et échecs)",
        import: "l'historique des ajouts via Import",
        scan: "l'historique des ajouts via Scan",
        direct: "l'historique des téléchargements YouTube Music",
        upload: "l'historique des fichiers envoyés (Upload)",
        error: "l'historique des échecs",
    };
    const scopeLabel = scopeLabels[IMPORT_HISTORY_SOURCE_FILTER] || `l'historique filtré (${IMPORT_HISTORY_SOURCE_FILTER})`;
    const trP = typeof t === "function" ? t : (x) => x;
    if (!(await showConfirmModal({ title: trP("Purger l'historique"), message: `${trP("Purger définitivement")} ${trP(scopeLabel)} ?`, rawMessage: true, confirmText: trP("Purger"), variant: "danger" }))) return;

    setButtonLoading("btn-purge-history", true, "Purge...");
    try {
        const res = await apiFetch(
            `/api/import-history?source_type=${encodeURIComponent(IMPORT_HISTORY_SOURCE_FILTER)}`,
            { method: "DELETE" }
        );
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            showErrorToast("Échec de la purge", err.detail || res.statusText);
            return;
        }
        const data = await res.json().catch(() => ({}));
        await loadImportHistory(false);
        showInfoToast("Historique purgé", `${(data.deleted_count ?? 0)} ${(data.deleted_count ?? 0) > 1 ? "entrées supprimées" : "entrée supprimée"}.`);
    } finally {
        setButtonLoading("btn-purge-history", false);
    }
}

function renderImportHistory() {
    const listEl = document.getElementById("import-history-list");
    if (!listEl) return;

    if (ALL_TRACKS.length > 0 && !WAS_SCAN_RUNNING && !WAS_IMPORT_RUNNING && !IS_PURGING_UNAVAILABLE_HISTORY) {
        const hasPotentiallyUnavailable = IMPORT_HISTORY_ITEMS.some(
            item => item.status !== "error" && !findTrackForDirectItem(item)
        );
        if (hasPotentiallyUnavailable) {
            IS_PURGING_UNAVAILABLE_HISTORY = true;
            apiFetch("/api/import-history/unavailable", { method: "DELETE" })
                .then(r => (r.ok ? r.json() : null))
                .then(data => {
                    if (data && Array.isArray(data.deleted_ids) && data.deleted_ids.length > 0) {
                        const dropSet = new Set(data.deleted_ids);
                        IMPORT_HISTORY_ITEMS = IMPORT_HISTORY_ITEMS.filter(x => !dropSet.has(x.id));
                        renderImportHistory();
                    }
                })
                .catch(() => {})
                .finally(() => {
                    IS_PURGING_UNAVAILABLE_HISTORY = false;
                });
        }
    }

    const totalAll = IMPORT_HISTORY_ITEMS.length;
    const totalImport = IMPORT_HISTORY_ITEMS.filter(x => x.source_type === "import").length;
    const totalScan = IMPORT_HISTORY_ITEMS.filter(x => x.source_type === "scan" || !x.source_type).length;
    const totalDirect = IMPORT_HISTORY_ITEMS.filter(x => x.source_type === "direct").length;
    const totalUpload = IMPORT_HISTORY_ITEMS.filter(x => x.source_type === "upload").length;
    const totalError = IMPORT_HISTORY_ITEMS.filter(x => x.status === "error").length;

    const cAll = document.getElementById("history-count-all");
    const cImp = document.getElementById("history-count-import");
    const cScn = document.getElementById("history-count-scan");
    const cDir = document.getElementById("history-count-direct");
    const cUpl = document.getElementById("history-count-upload");
    const cErr = document.getElementById("history-count-error");
    const btnErr = document.getElementById("hist-filter-error");
    if (cAll) cAll.textContent = totalAll;
    if (cImp) cImp.textContent = totalImport;
    if (cScn) cScn.textContent = totalScan;
    if (cDir) cDir.textContent = totalDirect;
    if (cUpl) cUpl.textContent = totalUpload;
    if (cErr) cErr.textContent = totalError;
    if (btnErr) {
        btnErr.classList.toggle("hidden", totalError === 0 && IMPORT_HISTORY_SOURCE_FILTER !== "error");
        if (totalError === 0 && IMPORT_HISTORY_SOURCE_FILTER === "error") {
            setImportHistoryFilter("all");
            return;
        }
    }

    const normQuery = normalizeSearchText(document.getElementById("history-search")?.value || "");

    const filtered = IMPORT_HISTORY_ITEMS.filter(item => {
        const srcType = item.source_type || "scan";
        const isErr = item.status === "error";
        if (IMPORT_HISTORY_SOURCE_FILTER === "error" && !isErr) return false;
        if (IMPORT_HISTORY_SOURCE_FILTER === "import" && srcType !== "import") return false;
        if (IMPORT_HISTORY_SOURCE_FILTER === "scan" && srcType !== "scan") return false;
        if (IMPORT_HISTORY_SOURCE_FILTER === "direct" && srcType !== "direct") return false;
        if (IMPORT_HISTORY_SOURCE_FILTER === "upload" && srcType !== "upload") return false;
        if (!normQuery) return true;
        const linked = !isErr ? findTrackForDirectItem(item) : null;
        const hay = normalizeSearchText(
            `${linked?.title || item.title || ""} ${linked?.artist || item.artist || ""} ${linked?.album || item.album || ""} ${linked?.filename || item.filename || ""} ${linked?.filepath || item.filepath || ""} ${item.error_message || ""}`
        );
        return hay.includes(normQuery);
    });

    const totalBadge = document.getElementById("history-total-badge");
    if (totalBadge) {
        totalBadge.textContent = filtered.length === totalAll ? `${totalAll}` : `${filtered.length} / ${totalAll}`;
    }

    if (!filtered.length) {
        listEl.innerHTML = `<p data-i18n-ui class="text-xs text-slate-400 py-6 text-center">Aucun élément enregistré sur les 30 derniers jours pour ce filtre.</p>`;
        return;
    }

    listEl.innerHTML = filtered.map(item => {
        const isError = item.status === "error";
        const isImport = item.source_type === "import";
        const isDirect = item.source_type === "direct";
        const isUpload = item.source_type === "upload";

        if (isError) {
            const errKindLabel = item.import_mode === "album_missing"
                ? "Échec • Piste d'album"
                : (item.import_mode === "stage_replace"
                    ? "Échec • Remplacement"
                    : (isUpload ? "Échec • Upload" : (isImport ? "Échec • Import" : "Échec • YouTube Music")));

            const displayTitle = item.title || item.filename || "Téléchargement échoué";
            const metaParts = [];
            if (item.artist) metaParts.push(item.artist);
            if (item.album) metaParts.push(item.album);

            const canRepair = isDirect || Boolean(item.track_id);
            const repairBtnHtml = canRepair
                ? `<button type="button" onclick="repairFailedHistoryItem(${item.id})" title="Rechercher et sélectionner manuellement la bonne version"
                     class="px-2.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500 text-amber-200 hover:text-slate-950 border border-amber-500/40 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition">
                     <i data-lucide="wrench" class="w-3.5 h-3.5"></i>
                     <span>Corriger</span>
                   </button>`
                : "";

            return `
            <div class="card-sub rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-rose-500/35 bg-rose-950/15 hover:border-rose-500/55 transition">
                <div class="min-w-0 flex-1 space-y-1">
                    <div class="flex flex-wrap items-center gap-2">
                        <span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/35 inline-flex items-center gap-1 shrink-0">
                            <i data-lucide="alert-triangle" class="w-3 h-3"></i>
                            <span>${escapeHtml(errKindLabel)}</span>
                        </span>
                        <span class="text-xs font-semibold text-white truncate">${escapeHtml(displayTitle)}</span>
                        ${metaParts.length ? `<span class="text-[11px] text-slate-300 truncate">— ${escapeHtml(metaParts.join(" • "))}</span>` : ""}
                    </div>
                    <div class="text-[11px] text-rose-300/95 break-words">
                        ${escapeHtml(item.error_message || "Échec ou source jugée peu fiable.")}
                    </div>
                    ${isImport && item.source_path ? `
                    <div class="text-[10px] font-mono text-slate-400 truncate" title="${escapeHtml(item.source_path)}">
                        ${escapeHtml(item.source_path)}
                    </div>` : ""}
                </div>
                <div class="flex items-center justify-end gap-2 shrink-0">
                    <span class="text-[11px] text-slate-400 whitespace-nowrap">${escapeHtml(formatHistoryDate(item.created_at))}</span>
                    ${repairBtnHtml}
                    <button type="button" onclick="dismissHistoryEntry(${item.id})" title="Retirer cet échec de l'historique"
                        class="p-1.5 rounded-lg bg-slate-800/80 hover:bg-red-600/30 text-slate-400 hover:text-red-300 border border-slate-700 transition shrink-0">
                        <i data-lucide="x" class="w-3.5 h-3.5"></i>
                    </button>
                </div>
            </div>`;
        }

        const modeSuffix = isImport && item.import_mode
            ? (item.import_mode === "auto" ? " • Auto" : " • Manuel")
            : "";
        const sourceBadge = isImport
            ? `<span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 inline-flex items-center gap-1 shrink-0">
                 <i data-lucide="folder-input" class="w-3 h-3"></i>
                 <span>Import${modeSuffix}</span>
               </span>`
            : (isUpload
                ? `<span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 inline-flex items-center gap-1 shrink-0">
                     <i data-lucide="upload" class="w-3 h-3"></i>
                     <span>Upload</span>
                   </span>`
            : (isDirect
                ? `<span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 inline-flex items-center gap-1 shrink-0">
                     <i data-lucide="download-cloud" class="w-3 h-3"></i>
                     <span>YouTube Music</span>
                   </span>`
                : `<span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-blue-500/15 text-blue-300 border border-blue-500/30 inline-flex items-center gap-1 shrink-0">
                     <i data-lucide="scan" class="w-3 h-3"></i>
                     <span>Scan</span>
                   </span>`));

        const existingTrack = findTrackForDirectItem(item);
        const targetTid = existingTrack?.id ?? item.track_id ?? 0;
        const targetFp = existingTrack?.filepath || item.filepath || "";
        const targetFpAttr = JSON.stringify(targetFp).replace(/"/g, "&quot;");

        const editBtnHtml = (existingTrack || targetTid || targetFp)
            ? `<button type="button" onclick="openDirectDownloadedTrack(${Number(targetTid) || 0}, ${targetFpAttr}, this)" title="Éditer cette piste"
                 class="py-1.5 px-2.5 rounded-lg bg-blue-600/20 hover:bg-blue-600 text-blue-300 hover:text-white border border-blue-500/30 text-xs font-medium inline-flex items-center gap-1.5 shrink-0 transition">
                 <i data-lucide="sliders" class="w-3.5 h-3.5"></i>
                 <span class="hidden sm:inline">Éditer</span>
               </button>`
            : "";

        const displayTitle = existingTrack?.title || item.title || item.filename || "Piste sans titre";
        const artistTxt = existingTrack?.artist || item.artist || "";
        const albumTxt = existingTrack?.album || item.album || "";
        const metaParts = [artistTxt, albumTxt].filter(Boolean);

        return `
        <div class="card-sub rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:border-slate-700 transition">
            <div class="min-w-0 flex-1 space-y-1">
                <div class="flex flex-wrap items-center gap-2">
                    ${sourceBadge}
                    <span class="text-xs font-semibold text-white truncate">${escapeHtml(displayTitle)}</span>
                    ${metaParts.length ? `<span class="text-[11px] text-slate-400 truncate">— ${escapeHtml(metaParts.join(" • "))}</span>` : ""}
                </div>
                <div class="text-[10px] font-mono text-slate-500 truncate" title="${escapeHtml(targetFp)}">
                    ${escapeHtml(targetFp)}
                </div>
                ${isImport && item.source_path ? `
                <div class="text-[10px] font-mono text-emerald-400/75 truncate" title="Source : ${escapeHtml(item.source_path)}">
                    ← ${escapeHtml(item.source_path)}
                </div>` : ""}
            </div>
            <div class="flex items-center justify-end gap-2 shrink-0">
                <span class="text-[11px] text-slate-400 whitespace-nowrap">${escapeHtml(formatHistoryDate(item.created_at))}</span>
                ${editBtnHtml}
                <button type="button" onclick="dismissHistoryEntry(${item.id})" title="Retirer cette entrée de l'historique"
                    class="p-1.5 rounded-lg bg-slate-800/70 hover:bg-red-600/30 text-slate-400 hover:text-red-300 border border-slate-700/80 transition shrink-0">
                    <i data-lucide="x" class="w-3.5 h-3.5"></i>
                </button>
            </div>
        </div>`;
    }).join("");
    renderIcons(listEl);
}

let STATUS_POLL_MS = 2000;

function startStatusPolling(intervalMs = 2000) {
    STATUS_POLL_MS = intervalMs;
    if (STATUS_INTERVAL) clearInterval(STATUS_INTERVAL);
    STATUS_INTERVAL = setInterval(() => {
        if (!document.hidden) pollStatusOnce();
    }, STATUS_POLL_MS);
}

async function handleServerDownloadQueueEvents(dq) {
    if (!dq) return;
    const prevJobsSig = JSON.stringify(
        (ACTIVE_SERVER_DOWNLOAD_JOBS || []).map(j => `${j.id}:${j.status}`)
    );
    ACTIVE_SERVER_DOWNLOAD_JOBS = (dq.active_jobs || []).filter(
        j => ["queued", "running"].includes(j.status)
    );
    syncAlbumInflightKeysWithServerJobs();
    const nextJobsSig = JSON.stringify(
        ACTIVE_SERVER_DOWNLOAD_JOBS.map(j => `${j.id}:${j.status}`)
    );
    const events = Array.isArray(dq.events) ? dq.events : [];

    const refreshAlbumTracklistIfOpen = () => {
        if (
            MODAL_MODE === "album" &&
            ALBUM_EDITING_CELL === null &&
            !document.getElementById("tag-modal")?.classList.contains("hidden")
        ) {
            renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
        }
    };

    if (!events.length) {
        if (prevJobsSig !== nextJobsSig) {
            refreshAlbumTracklistIfOpen();
        }
        return;
    }

    let needLibraryRefresh = false;
    let needHistoryRefresh = false;

    for (const ev of events) {
        if (ev.seq > LAST_DOWNLOAD_EVENT_SEQ) {
            LAST_DOWNLOAD_EVENT_SEQ = ev.seq;
        }

        if (ev.kind === "album_missing") {
            if (ev.item_key && (!ev.album_group_id || ev.album_group_id === CURRENT_ALBUM_GROUP_ID)) {
                ALBUM_INFLIGHT_MISSING_KEYS.delete(ev.item_key);
            }
            if (ev.type === "error") {
                needHistoryRefresh = true;
                showErrorToast(`Échec piste d'album (${ev.label})`, ev.error || "Erreur serveur");
            } else if (ev.type === "done") {
                if (ev.item_key) ALBUM_DOWNLOADED_MISSING_KEYS.add(ev.item_key);
                if (ev.track) {
                    applyTrackUpdatesFromApi({ track: ev.track });
                    needLibraryRefresh = true;
                    needHistoryRefresh = true;

                    const modalAlbumNorm = normalizeSearchText(document.getElementById("modal-album")?.value || "");
                    const evAlbumNorm = normalizeSearchText(ev.track?.album || "");
                    const isSameAlbumOpen =
                        MODAL_MODE === "album" &&
                        !document.getElementById("tag-modal")?.classList.contains("hidden") &&
                        (ev.album_group_id === CURRENT_ALBUM_GROUP_ID || (modalAlbumNorm && modalAlbumNorm === evAlbumNorm));

                    if (isSameAlbumOpen && !ALBUM_DRAFT_TRACKS.some(dt => dt.id === ev.track.id)) {
                        if (!ALBUM_MODAL_TRACK_IDS.includes(ev.track.id)) {
                            ALBUM_MODAL_TRACK_IDS.push(ev.track.id);
                        }
                        ALBUM_DRAFT_TRACKS.push({
                            id: ev.track.id,
                            track_number: ev.track.track_number && ev.track.track_number !== "0" ? String(ev.track.track_number) : "",
                            api_track_number: ev.track.track_number || "",
                            api_title: ev.track.title || "",
                            api_info_line: "",
                            resolvable_api_number: "",
                            match_status: "matched",
                            title: ev.track.title || "",
                            artist: ev.track.artist || "",
                            duration: ev.track.duration || 0,
                            bitrate: ev.track.bitrate || 0,
                            codec: ev.track.codec || "",
                            quality_tier: ev.track.quality_tier || "",
                            filepath: ev.track.filepath || "",
                            filename: ev.track.filename || "",
                        });
                        await reconcileDraftTracksWithSelectedApi();
                    }
                    showInfoToast(
                        isSameAlbumOpen ? "Piste manquante ajoutée" : "Piste d'album téléchargée en arrière-plan",
                        ev.label || ev.track.filename || ""
                    );
                }
            }
            syncAlbumInflightKeysWithServerJobs();
            refreshAlbumTracklistIfOpen();
        } else if (ev.kind === "album_upgrade") {
            const targetOldId = Number(ev.old_track_id || ev.track_id || 0);
            if (targetOldId) ALBUM_INFLIGHT_UPGRADE_IDS.delete(targetOldId);
            if (ev.track?.id) ALBUM_INFLIGHT_UPGRADE_IDS.delete(Number(ev.track.id));

            if (ev.type === "error") {
                needHistoryRefresh = true;
                if (ev.tags_saved && ev.track) {
                    COVER_CACHE_TS = Date.now();
                    applyTrackUpdatesFromApi({
                        track: ev.track,
                        updated_tracks: ev.updated_tracks || [ev.track],
                        deleted_track_ids: ev.deleted_track_ids || [],
                    });
                    needLibraryRefresh = true;
                    const draftRow = ALBUM_DRAFT_TRACKS.find(
                        dt => Number(dt.id) === targetOldId || Number(dt.id) === Number(ev.track.id)
                    );
                    if (draftRow) {
                        const prevId = draftRow.id;
                        draftRow.id = ev.track.id;
                        draftRow.title = ev.track.title || draftRow.title;
                        draftRow.artist = ev.track.artist || draftRow.artist;
                        draftRow.track_number = ev.track.track_number && ev.track.track_number !== "0" ? String(ev.track.track_number) : draftRow.track_number;
                        draftRow.filepath = ev.track.filepath || draftRow.filepath;
                        draftRow.filename = ev.track.filename || draftRow.filename;
                        const modalIdx = ALBUM_MODAL_TRACK_IDS.indexOf(prevId);
                        if (modalIdx !== -1) ALBUM_MODAL_TRACK_IDS[modalIdx] = ev.track.id;
                    }
                    showErrorToast(
                        `Upgrade impossible — Tags sauvegardés (${ev.label})`,
                        ev.error || "Aucune source supérieure fiable, mais vos tags ont été enregistrés."
                    );
                } else {
                    showErrorToast(`Upgrade impossible (${ev.label})`, ev.error || "Aucune source supérieure fiable");
                }
            } else if (ev.type === "done" && ev.track) {
                applyTrackUpdatesFromApi({ track: ev.track });
                needLibraryRefresh = true;
                needHistoryRefresh = true;

                const draftRow = ALBUM_DRAFT_TRACKS.find(
                    dt => Number(dt.id) === targetOldId || Number(dt.id) === Number(ev.track.id)
                );
                if (draftRow) {
                    const prevId = draftRow.id;
                    draftRow.id = ev.track.id;
                    draftRow.title = ev.track.title || draftRow.title;
                    draftRow.artist = ev.track.artist || draftRow.artist;
                    draftRow.track_number = ev.track.track_number && ev.track.track_number !== "0" ? String(ev.track.track_number) : draftRow.track_number;
                    draftRow.bitrate = ev.track.bitrate || draftRow.bitrate;
                    draftRow.codec = ev.track.codec || draftRow.codec;
                    draftRow.quality_tier = ev.track.quality_tier || "";
                    draftRow.duration = ev.track.duration || draftRow.duration;
                    draftRow.filepath = ev.track.filepath || draftRow.filepath;
                    draftRow.filename = ev.track.filename || draftRow.filename;
                    const modalIdx = ALBUM_MODAL_TRACK_IDS.indexOf(prevId);
                    if (modalIdx !== -1) {
                        ALBUM_MODAL_TRACK_IDS[modalIdx] = ev.track.id;
                    }
                }

                const oldInfo = ev.old_bitrate ? `${ev.old_bitrate}k${ev.old_codec ? " " + ev.old_codec : ""} → ` : "";
                showInfoToast(
                    `Piste upgradée — ${ev.track.title || ev.label}`,
                    `${oldInfo}${ev.track.bitrate || 0}k ${ev.track.codec || ""}`
                );
            }
            syncAlbumInflightKeysWithServerJobs();
            refreshAlbumTracklistIfOpen();
        } else if (ev.kind === "stage_replace") {
            const isSupersededOnSameTrack = Boolean(
                ACTIVE_STAGE_JOB_ID &&
                Number(ACTIVE_STAGE_JOB_ID.trackId) === Number(ev.track_id) &&
                ACTIVE_STAGE_JOB_ID.jobId !== ev.job_id
            );
            if (ACTIVE_STAGE_JOB_ID && ACTIVE_STAGE_JOB_ID.jobId === ev.job_id) {
                if (ACTIVE_STAGE_JOB_ID.btnEl?.isConnected) {
                    setButtonLoading(ACTIVE_STAGE_JOB_ID.btnEl, false);
                }
                ACTIVE_STAGE_JOB_ID = null;
                const localTr = typeof findLocalTrackById === "function"
                    ? findLocalTrackById(ev.track_id)
                    : ALL_TRACKS.find(x => x.id === Number(ev.track_id));
                if (MODAL_MODE === "track" && typeof isModalSearchViewActive === "function" && isModalSearchViewActive("ytdlp") && YTDLP_RESULTS.length > 0) {
                    renderYtdlpResults(YTDLP_RESULTS, localTr);
                }
            }
            if (isSupersededOnSameTrack && !ev.committed_in_bg && !ev.tags_saved) {
                if (ev.staged?.staged_id) {
                    apiFetch(`/api/ytdlp/stage/${encodeURIComponent(ev.staged.staged_id)}`, { method: "DELETE" }).catch(() => {});
                }
                continue;
            }
            if (ev.type === "error") {
                needHistoryRefresh = true;
                if (ev.tags_saved && ev.track) {
                    COVER_CACHE_TS = Date.now();
                    applyTrackUpdatesFromApi({
                        track: ev.track,
                        updated_tracks: ev.updated_tracks || [ev.track],
                        deleted_track_ids: ev.deleted_track_ids || [],
                    });
                    needLibraryRefresh = true;
                    showErrorToast(
                        "Échec audio — Tags sauvegardés sur l'original",
                        `${ev.track.filename || ev.label} : tags enregistrés malgré l'erreur (${ev.error || "échec téléchargement"})`
                    );
                } else {
                    showErrorToast("Échec du téléchargement audio", ev.error || ev.label);
                }
            } else if (ev.type === "done") {
                if (ev.committed_in_bg && ev.track) {
                    applyTrackUpdatesFromApi({ track: ev.track });
                    needLibraryRefresh = true;
                    showInfoToast(
                        "Audio remplacé & enregistré en arrière-plan",
                        `${ev.track.filename} (${ev.track.bitrate || 0} kbps)`
                    );
                } else if (ev.staged) {
                    const isModalOpen = !document.getElementById("tag-modal")?.classList.contains("hidden");
                    const curModalTid = Number(document.getElementById("modal-track-id")?.value || 0);
                    if (isModalOpen && MODAL_MODE === "track" && curModalTid === Number(ev.track_id)) {
                        STAGED_YTDLP_AUDIO = ev.staged;
                        initDualAudioPlayersSync();
                        document.getElementById("modal-orig-audio-badge")?.classList.remove("hidden");
                        document.getElementById("modal-staged-audio-row")?.classList.remove("hidden");
                        const stagedPlayer = document.getElementById("modal-staged-audio-player");
                        if (stagedPlayer) {
                            stagedPlayer.src = `/api/ytdlp/stage/${encodeURIComponent(ev.staged.staged_id)}/stream?token=${encodeURIComponent(TOKEN)}&ts=${Date.now()}`;
                            stagedPlayer.load();
                        }
                        const stagedMeta = document.getElementById("modal-staged-audio-meta");
                        if (stagedMeta) {
                            stagedMeta.innerHTML = `<span class="inline-flex items-center gap-1.5"><span>${formatDuration(ev.staged.duration)}</span>${renderBitratePill(ev.staged.bitrate, true, ev.staged.codec)}</span>`;
                        }
                        if (typeof isModalSearchViewActive === "function" && isModalSearchViewActive("ytdlp")) {
                            const localTrack = typeof findLocalTrackById === "function"
                                ? findLocalTrackById(curModalTid)
                                : ALL_TRACKS.find(x => x.id === curModalTid);
                            renderYtdlpResults(YTDLP_RESULTS, localTrack);
                        }
                        showInfoToast("Nouvel audio prêt à comparer", "Écoute les 2 lecteurs puis clique sur « Enregistrer ».");
                    } else {
                        apiFetch(`/api/ytdlp/stage/${encodeURIComponent(ev.staged.staged_id)}`, { method: "DELETE" }).catch(() => {});
                    }
                }
            }
        } else if (ev.kind === "direct") {
            if (ev.type === "error") {
                needHistoryRefresh = true;
                if (PENDING_DIRECT_DOWNLOAD && String(PENDING_DIRECT_DOWNLOAD.jobId) === ev.job_id) {
                    PENDING_DIRECT_DOWNLOAD = null;
                }
                if (DIRECT_ACTIVE_JOB && String(DIRECT_ACTIVE_JOB.id) === String(ev.job_id)) {
                    setDirectActiveJob(null);
                }
                showErrorToast("Échec du téléchargement direct", ev.error || ev.label);
            } else if (ev.type === "done" && ev.track) {
                if (ev.video_id) DIRECT_COMPLETED_VIDEO_IDS.add(ev.video_id);
                applyTrackUpdatesFromApi({ track: ev.track });
                needLibraryRefresh = true;
                needHistoryRefresh = true;
                if (DIRECT_SEARCH_RESULTS.length > 0) renderDirectSearchResults();

                const doneLabel = `${ev.track.artist ? ev.track.artist + " — " : ""}${ev.track.title || ev.track.filename}`;
                if (DIRECT_ACTIVE_JOB && String(DIRECT_ACTIVE_JOB.id) === String(ev.job_id)) {
                    setDirectActiveJob(null);
                }

                const modalOpen = !document.getElementById("tag-modal")?.classList.contains("hidden");
                if (modalOpen && MODAL_IS_DIRECT_DOWNLOAD && PENDING_DIRECT_DOWNLOAD && String(PENDING_DIRECT_DOWNLOAD.jobId) === ev.job_id && !ev.committed_in_bg) {
                    PENDING_DIRECT_DOWNLOAD.completed = true;
                    MODAL_IS_DIRECT_DOWNLOAD = false;
                    document.getElementById("modal-track-id").value = ev.track.id;
                    const fpEl = document.getElementById("modal-filepath");
                    if (fpEl) {
                        fpEl.textContent = ev.track.filepath || "";
                        // cadenas géré avec isTrackInFixedLibrary
                        fpEl.title = ev.track.filepath || "";
                    }
                    const audioEl = document.getElementById("modal-audio-player");
                    if (audioEl) {
                        audioEl.src = `/api/tracks/${ev.track.id}/stream?token=${encodeURIComponent(TOKEN)}&ts=${Date.now()}`;
                        audioEl.load();
                    }
                    const metaEl = document.getElementById("modal-audio-meta");
                    if (metaEl) {
                        const mins = Math.floor((ev.track.duration || 0) / 60);
                        const secs = String(Math.floor((ev.track.duration || 0) % 60)).padStart(2, "0");
                        const fmtOnly = extractAudioFormat(ev.track);
                        const pillHtml = (Number(ev.track.bitrate) > 0 || !fmtOnly)
                            ? renderBitratePill(ev.track)
                            : `<span class="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium border bg-slate-800 text-slate-300 border-slate-700 inline-flex items-center justify-center whitespace-nowrap shrink-0">${escapeHtml(fmtOnly)}</span>`;
                        metaEl.innerHTML = `<span class="inline-flex items-center gap-1.5"><span>${mins}:${secs}</span>${pillHtml}</span>`;
                    }
                    if (!document.getElementById("modal-title")?.value?.trim() && ev.track.title) {
                        document.getElementById("modal-title").value = ev.track.title;
                    }
                    if (!document.getElementById("modal-artist")?.value?.trim() && ev.track.artist) {
                        document.getElementById("modal-artist").value = ev.track.artist;
                    }
                    if (!document.getElementById("modal-album-artist")?.value?.trim() && (ev.track.album_artist || ev.track.artist)) {
                        document.getElementById("modal-album-artist").value = ev.track.album_artist || ev.track.artist;
                    }
                    if (!document.getElementById("modal-album")?.value?.trim() && ev.track.album) {
                        document.getElementById("modal-album").value = ev.track.album;
                    }
                    if (!document.getElementById("modal-track-num")?.value?.trim() && ev.track.track_number && ev.track.track_number !== "0") {
                        document.getElementById("modal-track-num").value = ev.track.track_number;
                    }
                    if (!document.getElementById("modal-year")?.value?.trim() && ev.track.year && ev.track.year !== "0000") {
                        document.getElementById("modal-year").value = ev.track.year;
                    }
                    if (!document.getElementById("modal-genre")?.value?.trim() && ev.track.genre) {
                        document.getElementById("modal-genre").value = ev.track.genre;
                    }
                    const hasDraftCoverChange = Boolean(
                        (typeof TRACK_PENDING_COVER_FILE !== "undefined" && TRACK_PENDING_COVER_FILE) ||
                        (document.getElementById("modal-cover-url")?.value || "").trim() ||
                        (document.getElementById("modal-inherit-cover-track-id")?.value || "").trim() ||
                        document.getElementById("modal-remove-cover")?.value === "1"
                    );
                    if (!hasDraftCoverChange && ev.track.has_cover) {
                        setModalCoverImageState({
                            imgSrc: `/api/tracks/${ev.track.id}/cover?ts=${COVER_CACHE_TS}`,
                            badgeText: formatDimensions(ev.track.cover_dimensions),
                            badgeColor: "text-blue-300",
                            onClickAttr: `onclick="event.stopPropagation(); openCoverLightbox(${ev.track.id})"`,
                        });
                    }
                    setDirectDownloadModalActionStates(false);
                    PENDING_DIRECT_DOWNLOAD = null;
                    showInfoToast("Audio prêt — vérifie et clique sur Enregistrer", `${ev.track.title || ev.track.filename}`);
                } else {
                    PENDING_DIRECT_DOWNLOAD = null;
                    showInfoToast(
                        ev.committed_in_bg ? "Téléchargement & tags enregistrés" : "Téléchargement direct terminé",
                        doneLabel
                    );
                }
            }
        }
    }

    if (needLibraryRefresh) {
        const isModalClosed = document.getElementById("tag-modal")?.classList.contains("hidden");
        if (isModalClosed) {
            loadAtlasManifest().then(() => {
                updateMissingCounters();
                if (EDITING_TRACK_ID === null) renderLibrary();
            });
        }
    }
    if (needHistoryRefresh) {
        loadImportHistory();
    }
}

async function pollStatusOnce() {
    if (IS_POLLING_STATUS) return;
    IS_POLLING_STATUS = true;
    try {
        const res = await apiFetch(`/api/status?since_seq=${LAST_DOWNLOAD_EVENT_SEQ}`);
        const st = await res.json();

        if (st.download_queue) {
            const latestSeq = Number(st.download_queue.latest_seq || 0);
            if (latestSeq < LAST_DOWNLOAD_EVENT_SEQ) {
                LAST_DOWNLOAD_EVENT_SEQ = 0;
            }
            const hasLocalPending = Boolean(ACTIVE_STAGE_JOB_ID || PENDING_DIRECT_DOWNLOAD);
            if (!DOWNLOAD_SEQ_INITIALIZED) {
                DOWNLOAD_SEQ_INITIALIZED = true;
                if (latestSeq > 0 && !(st.download_queue.active_jobs || []).length && !hasLocalPending) {
                    LAST_DOWNLOAD_EVENT_SEQ = latestSeq;
                } else {
                    await handleServerDownloadQueueEvents(st.download_queue);
                }
            } else {
                await handleServerDownloadQueueEvents(st.download_queue);
            }
        }

        const prevCkInvalid = Boolean(window.YTDLP_COOKIES_INVALID);
        if (typeof st.ytdlp_cookies_invalid === "boolean") {
            window.YTDLP_COOKIES_INVALID = st.ytdlp_cookies_invalid;
            window.YTDLP_COOKIES_REASON = st.ytdlp_cookies_reason || "";
        }
        if (typeof st.ytdlp_has_cookies === "boolean") {
            YTDLP_HAS_COOKIES = st.ytdlp_has_cookies;
        }
        updateYtdlpCookiesBadge();
        if (Boolean(window.YTDLP_COOKIES_INVALID) !== prevCkInvalid && ACTIVE_TAB === "tools" && typeof loadYtdlpCookiesStatus === "function") {
            loadYtdlpCookiesStatus(false);
        }
        if (typeof st.acoustid_enabled === "boolean") {
            ACOUSTID_ENABLED = st.acoustid_enabled;
            updateAcoustIdModalButton();
        }
        if (typeof renderPrecisionToolsStatus === "function") {
            renderPrecisionToolsStatus(st.auto_tag, st.auto_lrc);
        }
        const pill = document.getElementById("global-status-pill");
        const container = document.getElementById("tasks-progress-list");
        const bars = [];

        if (st.scan.running) {
            WAS_SCAN_RUNNING = true;
            const pct = typeof st.scan.percent === "number"
                ? Math.min(99, Math.max(1, Math.round(st.scan.percent)))
                : (st.scan.total ? Math.min(99, Math.round((st.scan.progress / st.scan.total) * 100)) : 0);
            const counterTxt = st.scan.counter_label || `${st.scan.progress}/${st.scan.total}`;
            bars.push(renderProgressBar("Scan Jellyfin", st.scan.current_file, pct, counterTxt));

            const curProgress = Number(st.scan.progress || 0);
            const isModalClosed = document.getElementById("tag-modal")?.classList.contains("hidden");
            if (curProgress >= LAST_SCAN_LIVE_REFRESH_COUNT + 100) {
                LAST_SCAN_LIVE_REFRESH_COUNT = Math.floor(curProgress / 100) * 100;
                if (EDITING_TRACK_ID === null && isModalClosed) {
                    loadTracks();
                }
            }
        }
        if (st.import.running) {
            WAS_IMPORT_RUNNING = true;
            const pct = st.import.total ? Math.round((st.import.progress / st.import.total) * 100) : 0;
            bars.push(renderProgressBar("Importation", st.import.current_file, pct, `${st.import.progress}/${st.import.total}`));
        } else if (WAS_IMPORT_RUNNING && Array.isArray(st.import.errors) && st.import.errors.length > 0) {
            st.import.errors.forEach(errTxt => showErrorToast("Erreur d'importation", errTxt));
        }

        const qJobs = st.download_queue?.active_jobs || [];
        if (qJobs.length > 0) {
            if (qJobs.length > QUEUE_BATCH_PEAK) {
                QUEUE_BATCH_PEAK = qJobs.length;
            }
            bars.push(renderDownloadQueueProgress(qJobs));
        } else {
            QUEUE_BATCH_PEAK = 0;
        }

        const historyChanged = Boolean(
            st.history_version &&
            Number(st.history_version) > CLIENT_HISTORY_VERSION
        );

        const isPrecisionToolRunning = Boolean(st.auto_tag?.running || st.auto_lrc?.running);
        const isScanOrImportRunning = st.scan.running || st.import.running || isPrecisionToolRunning;
        const desiredPollMs = (bars.length > 0 || isPrecisionToolRunning || ACTIVE_STAGE_JOB_ID || PENDING_DIRECT_DOWNLOAD) ? 2000 : 12000;
        if (STATUS_INTERVAL && STATUS_POLL_MS !== desiredPollMs) {
            startStatusPolling(desiredPollMs);
        }
        if (bars.length > 0) {
            if (isScanOrImportRunning) WAS_TASK_RUNNING = true;
            if (pill && pill.dataset.state !== "busy") {
                pill.dataset.state = "busy";
                pill.innerHTML = `<span class="w-2 h-2 rounded-full bg-blue-500"></span> Traitement en cours`;
            }
            if (ACTIVE_TAB === "scan" && container) {
                const nextBarsHtml = bars.join("");
                if (container.dataset.lastHtml !== nextBarsHtml) {
                    const prevQList = document.getElementById("ytdlp-queue-items-list");
                    const stickToBottom = !prevQList || (prevQList.scrollHeight - prevQList.scrollTop - prevQList.clientHeight <= 24);
                    const prevScrollTop = prevQList ? prevQList.scrollTop : null;

                    container.dataset.lastHtml = nextBarsHtml;
                    container.innerHTML = nextBarsHtml;

                    const nextQList = document.getElementById("ytdlp-queue-items-list");
                    if (nextQList) {
                        nextQList.scrollTop = stickToBottom
                            ? nextQList.scrollHeight
                            : (prevScrollTop ?? nextQList.scrollHeight);
                    }
                }
            }
            if (historyChanged && ACTIVE_TAB === "scan") {
                CLIENT_HISTORY_VERSION = Number(st.history_version);
                loadImportHistory();
            }
        } else {
            if (pill && pill.dataset.state !== "ready") {
                pill.dataset.state = "ready";
                pill.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span> Prêt`;
            }
            const idleHtml = `<span class="text-slate-500">Aucun traitement actif.</span>`;
            if (container && container.dataset.lastHtml !== idleHtml) {
                container.dataset.lastHtml = idleHtml;
                container.innerHTML = idleHtml;
            }
            const isModalClosed = document.getElementById("tag-modal")?.classList.contains("hidden");
            const scanRunning = Boolean(st.scan && st.scan.running);
            if (st.library_version && scanRunning) {
                CLIENT_LIBRARY_VERSION = Number(st.library_version) || CLIENT_LIBRARY_VERSION;
            }
            const versionChanged = !scanRunning && st.library_version && CLIENT_LIBRARY_VERSION && Number(st.library_version) > CLIENT_LIBRARY_VERSION;
            if (WAS_TASK_RUNNING || (versionChanged && EDITING_TRACK_ID === null && isModalClosed)) {
                const finishedImport = WAS_IMPORT_RUNNING;
                const finishedScan = WAS_SCAN_RUNNING;
                WAS_TASK_RUNNING = false;
                WAS_SCAN_RUNNING = false;
                WAS_IMPORT_RUNNING = false;
                LAST_SCAN_LIVE_REFRESH_COUNT = 0;
                await loadTracks();
                await loadImportHistory();
                if (finishedImport) {
                    showInfoToast("Importation terminée", `${st.import?.total || 0} ${(st.import?.total || 0) > 1 ? "fichiers traités" : "fichier traité"} en arrière-plan.`);
                } else if (finishedScan) {
                    showInfoToast("Scan Jellyfin terminé", `${st.scan?.track_total || st.scan?.total || ALL_TRACKS.length} ${(st.scan?.track_total || st.scan?.total || ALL_TRACKS.length) > 1 ? "pistes analysées" : "piste analysée"}.`);
                }
            } else if (historyChanged) {
                CLIENT_HISTORY_VERSION = Number(st.history_version);
                await loadImportHistory();
            }
        }
    } catch (_) {
    } finally {
        IS_POLLING_STATUS = false;
    }
}

function renderDownloadQueueProgress(qJobs) {
    const runningJobs = qJobs.filter(j => j.status === "running");
    const queuedJobs = qJobs.filter(j => j.status !== "running");
    const ordered = [...runningJobs, ...queuedJobs];
    const runningJob = ordered[0];

    const displayRows = ordered
        .map((job, idx) => ({ job, pos: idx + 1 }))
        .reverse();

    const doneCount = Math.max(0, QUEUE_BATCH_PEAK - qJobs.length);
    const pct = QUEUE_BATCH_PEAK > 0
        ? Math.min(98, Math.max(8, Math.round(((doneCount + 0.35) / QUEUE_BATCH_PEAK) * 100)))
        : 100;

    const queueRowsHtml = displayRows.map(({ job, pos }) => {
        const isCurrent = pos === 1 && job.status === "running";
        const isLastLine = pos === 1;
        const titleLabel = job.label || job.title || job.url_or_id || "Piste";
        const albumSuffix = job.album ? ` • ${job.album}` : "";
        const rowClasses = isLastLine
            ? "bg-blue-500/10 border-blue-500/20 text-white font-bold"
            : "bg-[#090e1a] border-slate-800/80 text-slate-400 font-normal";
        const numClasses = isLastLine ? "text-blue-400 font-bold" : "text-slate-500";

        const editDirectBtnHtml = job.kind === "direct"
            ? `<button type="button" onclick="reopenDirectJobModal('${escapeHtml(String(job.id))}')" title="Pré-remplir les tags pendant le téléchargement"
                 class="px-2 py-0.5 rounded bg-blue-600/30 hover:bg-blue-600 text-blue-200 hover:text-white border border-blue-500/40 text-[10px] font-semibold shrink-0 transition">
                 Éditer
               </button>`
            : "";

        return `
        <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs ${rowClasses}">
            <div class="flex items-center gap-2 min-w-0 flex-1">
                <span class="w-6 font-mono text-[11px] shrink-0 ${numClasses}">${pos}.</span>
                <span class="truncate">${escapeHtml(titleLabel)}${albumSuffix ? `<span class="${isLastLine ? 'text-slate-300 font-normal' : 'text-slate-500'}">${escapeHtml(albumSuffix)}</span>` : ""}</span>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
                ${editDirectBtnHtml}
                ${isCurrent
                    ? `<span class="px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 text-[10px] font-semibold shrink-0">En cours</span>`
                    : `<span class="text-[10px] text-slate-500 shrink-0">En file</span>`}
            </div>
        </div>`;
    }).join("");

    const stepText = runningJob?.step || runningJob?.label || "En attente...";

    return `
    <div class="card-sub rounded-xl p-3 space-y-2.5">
        <div id="ytdlp-queue-items-list" class="space-y-1 max-h-48 overflow-y-auto pr-0.5">
            ${queueRowsHtml}
        </div>
        <div class="space-y-2 pt-2 border-t border-slate-800/80">
            <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="px-2 py-0.5 rounded bg-blue-500/20 text-blue-400 font-bold text-[10px] shrink-0">File YouTube</span>
                    <span class="text-white truncate">${escapeHtml(stepText)}</span>
                </div>
                <span class="text-slate-400 font-mono shrink-0">${qJobs.length} en file (${pct}%)</span>
            </div>
            <div class="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
                <div class="bg-blue-500 h-full transition-all" style="width: ${pct}%"></div>
            </div>
        </div>
    </div>`;
}

function renderProgressBar(label, filename, pct, counter) {
    return `
    <div class="card-sub rounded-xl p-3 space-y-2">
        <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0 flex-1">
                <span class="px-2 py-0.5 rounded bg-blue-500/20 text-blue-400 font-bold text-[10px] shrink-0">${label}</span>
                <span class="text-white truncate">${escapeHtml(filename)}</span>
            </div>
            <span class="text-slate-400 font-mono shrink-0">${counter} (${pct}%)</span>
        </div>
        <div class="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
            <div class="bg-blue-500 h-full transition-all" style="width: ${pct}%"></div>
        </div>
    </div>`;
}

async function loadMusicDirSetting() {
    const input = document.getElementById("scan-music-dir-input");
    if (!input) return;
    try {
        const res = await apiFetch("/api/settings/music-dir");
        if (!res.ok) return;
        const data = await res.json();
        if (data.music_dir && document.activeElement !== input) {
            input.value = data.music_dir;
        }
    } catch (_) {}
}

async function saveMusicDirSetting() {
    const input = document.getElementById("scan-music-dir-input");
    if (!input) return;
    const targetPath = (input.value || "").trim();
    if (!targetPath) {
        showErrorToast("Chemin requis", "Saisis un chemin de dossier valide (ex: /music ou /medias/Musique).");
        return;
    }
    setButtonLoading("btn-save-music-dir", true);
    try {
        const res = await apiFetch("/api/settings/music-dir", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: targetPath }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast("Route refusée", data.detail || res.statusText);
            return;
        }
        input.value = data.music_dir || targetPath;
        showInfoToast("Route mise à jour", `Dossier actif : ${input.value}`);
        await Promise.all([updateMissingCounters(), renderLibrary()]);
    } finally {
        setButtonLoading("btn-save-music-dir", false);
    }
}

document.addEventListener("DOMContentLoaded", () => {
    setTimeout(loadMusicDirSetting, 300);
});

async function loadMusicLibrariesUi() {
    const listEl = document.getElementById("music-libraries-list");
    const directSel = document.getElementById("direct-target-library");
    try {
        const res = await apiFetch("/api/libraries");
        if (!res.ok) return;
        const libs = await res.json();
        if (typeof MUSIC_LIBRARIES_CACHE !== "undefined") MUSIC_LIBRARIES_CACHE = libs;
        window.MUSIC_LIBRARIES_CACHE = libs;
        if (typeof window.syncDedupCrossLibVisibility === "function") window.syncDedupCrossLibVisibility(libs.length);
        const optsHtml = libs.map(l => `<option value="${l.id}" >${escapeHtml(l.name)}${l.readonly ? " [ReadOnly]" : ""}</option>`).join("") || `<option value="">Bibliothèque par défaut</option>`;
        if (directSel) directSel.innerHTML = optsHtml;
        const srcSel = document.getElementById("new-source-library");
        if (srcSel) srcSel.innerHTML = optsHtml;
        const uploadSel = document.getElementById("upload-target-library");
        if (uploadSel) uploadSel.innerHTML = optsHtml;
        if (!listEl) return;
        listEl.className = "space-y-2 w-full";
        listEl.innerHTML = libs.map(l => `<div class="w-full flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-3 py-2 rounded-lg bg-[#111827] border ${l.exists ? "border-slate-800" : "border-red-500/40"}"><div class="min-w-0 flex-1 flex items-center gap-3">${(() => { if (!l.in_jellyfin) { return `<span class="inline-flex items-center justify-center shrink-0 opacity-45" title="Bibliothèque locale (non liée à Jellyfin)"><svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" class="w-7 h-7 shrink-0" aria-label="Local library"><path fill="#64748b" d="M30 18 L84 10 L84 66 L76 66 L76 28 L38 34 L38 74 L30 74 Z"/><ellipse fill="#64748b" cx="25" cy="74" rx="13" ry="9.5" transform="rotate(-20 25 74)"/><ellipse fill="#64748b" cx="71" cy="66" rx="13" ry="9.5" transform="rotate(-20 71 66)"/></svg></span>`; } const samePath = Boolean(l.jellyfin_path_match); const jfLabel = l.jellyfin_name ? ` (${escapeHtml(l.jellyfin_name)})` : ""; const pathDiff = !samePath ? ` — chemins non identiques (${escapeHtml(l.path)}${l.jellyfin_path ? ` ≠ ${escapeHtml(l.jellyfin_path)}` : ""})` : ""; const tip = `Présent sur Jellyfin${jfLabel}${pathDiff}`; const fillAttr = samePath ? `url(#jf-grad-${l.id})` : "#64748b"; const gradDef = samePath ? `<defs><linearGradient id="jf-grad-${l.id}" x1="110.25" y1="213.3" x2="496.14" y2="436.09" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#AA5CC3"/><stop offset="100%" stop-color="#00A4DC"/></linearGradient></defs>` : ""; return `<span class="inline-flex items-center justify-center shrink-0${samePath ? "" : " opacity-60"}" title="${tip}"><svg viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg" class="w-7 h-7 shrink-0" aria-label="Jellyfin">${gradDef}<path fill="${fillAttr}" d="M256 201.6c-20.4 0-86.2 119.3-76.2 139.4 10 20 142.5 19.8 152.4 0 10-19.9-55.8-139.4-76.2-139.4zm0-179.4c-61.6 0-259.8 359.4-229.6 419.8 30.2 60.4 429.3 59.7 459.2 0 30-59.7-168-419.8-229.6-419.8zm150.5 367.5c-19.6 39.1-281.1 39.6-300.9 0-19.8-39.6 110.3-275.3 150.5-275.3 40.2 0 170 236.2 150.4 275.3z"/></svg></span>`; })()}<div class="min-w-0 flex-1"><div class="flex flex-wrap sm:flex-nowrap items-center gap-x-1.5 gap-y-1 min-w-0"><button type="button" onclick="event.stopPropagation(); startRenameMusicLibrary(${l.id}, this)" title="Cliquer pour renommer la bibliothèque" class="font-semibold text-white hover:text-blue-300 truncate text-left transition cursor-pointer min-w-0">${escapeHtml(l.name)}</button>${(l.is_fixed || l.readonly) ? `<div class="w-full sm:w-auto order-3 sm:order-none flex flex-wrap items-center gap-1.5">${l.is_fixed ? `<span class="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/30 shrink-0 whitespace-nowrap">${typeof t === "function" ? t("Fixe") : "Fixe"}</span>` : ""}${l.readonly ? `<span class="px-1.5 py-0.5 rounded text-[10px] bg-sky-500/20 text-sky-300 border border-sky-500/30 shrink-0 whitespace-nowrap" title="Lecture seule (:ro) : modifications et suppression interdites">ReadOnly</span>` : ""}</div>` : ""}<span class="w-full sm:w-auto order-2 sm:order-last text-[10px] font-mono text-slate-400 shrink-0 whitespace-nowrap sm:ml-auto">${l.track_count} ${l.track_count > 1 ? "pistes" : "piste"}</span></div><div class="flex items-center gap-1 text-[11px] font-mono ${l.exists ? "text-sky-300" : "text-red-400"} truncate mt-1 sm:mt-0.5">${l.is_fixed ? `<i data-lucide="lock" class="w-3 h-3 text-amber-400 shrink-0" title="Chemin et nom de fichier verrouillés (bibliothèque fixe)"></i>` : ""}<span class="truncate">${escapeHtml(l.path)}</span></div></div></div><div class="w-full sm:w-auto flex items-center gap-1.5 pt-1.5 sm:pt-0 border-t border-slate-800/70 sm:border-t-0 shrink-0"><button type="button" onclick="scanSingleLibrary(${l.id}, '${escapeHtml(l.name).replace(/'/g, "\'")}')" title="Scanner uniquement cette bibliothèque" class="flex-1 sm:flex-initial justify-center px-2.5 py-1.5 sm:py-1 rounded bg-blue-600/20 hover:bg-blue-600 text-blue-300 hover:text-white border border-blue-500/30 text-[10px] font-medium inline-flex items-center gap-1 transition whitespace-nowrap"><i data-lucide="scan" class="w-3 h-3"></i><span>Scanner</span></button><button type="button" onclick="toggleFixedMusicLibrary(${l.id}, ${!l.is_fixed})" title="Basculer le mode Fixe (sans déplacer ni renommer les fichiers)" aria-label="${l.is_fixed ? "Bibliothèque fixe (cliquer pour déverrouiller)" : "Verrouiller en mode fixe"}" class="px-2.5 py-1.5 sm:px-2 sm:py-1 rounded ${l.is_fixed ? "bg-amber-500/20 text-amber-200 border border-amber-500/40" : "bg-slate-800 hover:bg-slate-700 text-slate-300"} inline-flex items-center justify-center shrink-0 transition">${l.is_fixed ? `<i data-lucide="lock" class="w-3.5 h-3.5"></i>` : `<i data-lucide="lock-open" class="w-3.5 h-3.5"></i>`}</button>${libs.length > 1 ? `<button type="button" onclick="deleteMusicLibrary(${l.id}, '${escapeHtml(l.name).replace(/'/g, "\'")}')" title="Supprimer la bibliothèque" class="px-2 py-1.5 sm:p-1 rounded bg-red-600/15 hover:bg-red-600/30 text-red-400 inline-flex items-center justify-center shrink-0"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>` : ""}</div></div>`).join("");
        renderIcons(listEl);
    } catch (_) {}
}
async function addMusicLibrary() {
    const nameEl = document.getElementById("new-library-name");
    const pathEl = document.getElementById("new-library-path");
    const fixedEl = document.getElementById("new-library-fixed");
    const name = (nameEl?.value || "").trim();
    const path = (pathEl?.value || "").trim();
    const is_fixed = Boolean(fixedEl?.checked);
    if (!name || !path) return showErrorToast("Champs requis", "Renseigne un nom et un chemin.");

    const res = await apiFetch("/api/libraries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, path, is_default: false, is_fixed })
    });
    if (res.ok) {
        if (nameEl) nameEl.value = "";
        if (pathEl) pathEl.value = "";
        if (fixedEl) fixedEl.checked = false;
        await loadMusicLibrariesUi();
        if (typeof loadLibraryFilterOptions === "function") await loadLibraryFilterOptions();
        if (typeof pollStatusOnce === "function") await pollStatusOnce();
        const trAdd = typeof window.t === "function" ? window.t : (x) => x;
        showInfoToast(
            "Bibliothèque ajoutée",
            `${name} (${path}) — ${trAdd("prête à être scannée")}`
        );
    } else {
        const e = await res.json().catch(() => ({}));
        showErrorToast("Ajout impossible", e.detail || res.statusText);
    }
}
async function toggleFixedMusicLibrary(id, is_fixed) {
    const res = await apiFetch(`/api/libraries/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ is_fixed }) });
    if (res.ok) { await loadMusicLibrariesUi(); showInfoToast("Mode bibliothèque mis à jour", is_fixed ? "Bibliothèque marquée Fixe" : "Mode Fixe désactivé"); }
}
async function deleteMusicLibrary(id, name) {
    const libObj = (window.MUSIC_LIBRARIES_CACHE || []).find(x => Number(x.id) === Number(id));
    if (libObj && libObj.readonly) {
        return showErrorToast("Suppression interdite", `« ${name} » est montée en lecture seule (:ro).`);
    }
    const trL = typeof t === "function" ? t : (x) => x;
    if (!(await showConfirmModal({ title: trL("Retirer la bibliothèque"), message: `${trL("Retirer la bibliothèque")} « ${name} » ?`, rawMessage: true, detail: trL("Vos fichiers audio et dossiers sur le disque seront conservés intacts ; seules les données associées dans Jellytag (pistes en base, historique d'import/scan) seront supprimées."), rawDetail: true, confirmText: trL("Retirer"), variant: "danger" }))) return;
    const res = await apiFetch(`/api/libraries/${id}`, { method: "DELETE" });
    if (res.ok) {
        await loadMusicLibrariesUi();
        await loadTracks();
        if (typeof loadImportHistory === "function") await loadImportHistory(true);
        showInfoToast("Bibliothèque retirée", `${name} — fichiers conservés sur le disque`);
    } else {
        const e = await res.json().catch(() => ({}));
        showErrorToast("Suppression impossible", e.detail || res.statusText);
    }
}
document.addEventListener("DOMContentLoaded", () => setTimeout(loadMusicLibrariesUi, 400));


async function scanSingleLibrary(libId, libName) {
    const force = Boolean(document.getElementById("scan-force")?.checked);
    if (typeof ensureMusicLibrariesLoaded === "function") await ensureMusicLibrariesLoaded();
    const cached = Array.isArray(window.MUSIC_LIBRARIES_CACHE) ? window.MUSIC_LIBRARIES_CACHE : [];
    const found = cached.find(x => Number(x.id) === Number(libId)) || { id: Number(libId), name: libName, path: "", is_fixed: false, readonly: false };
    if (!(await confirmScanLibraries([found], force))) return;
    await apiFetch(`/api/scan?force=${force}&organize=true&library_id=${Number(libId)}`, { method: "POST" });
    showInfoToast("Scan lancé", `Bibliothèque « ${libName} »`);
    await pollStatusOnce();
}


// --- UPLOAD DIRECT FICHIERS AUDIO / ZIP ---
let _selectedUploadFiles = [];

function onDirectUploadFilesSelected(fileList) {
    _selectedUploadFiles = Array.from(fileList || []);
    const lbl = document.getElementById("upload-files-label");
    const badge = document.getElementById("upload-files-badge");
    if (!lbl || !badge) return;
    if (_selectedUploadFiles.length === 0) {
        lbl.textContent = typeof t === "function" ? t("Cliquer ou déposer des fichiers audio / .zip...") : "Cliquer ou déposer des fichiers audio / .zip...";
        badge.classList.add("hidden");
        return;
    }
    const totalBytes = _selectedUploadFiles.reduce((acc, f) => acc + (f.size || 0), 0);
    const mb = (totalBytes / (1024 * 1024)).toFixed(1);
    lbl.textContent = _selectedUploadFiles.length === 1
        ? _selectedUploadFiles[0].name
        : `${_selectedUploadFiles.length} fichiers sélectionnés`;
    badge.textContent = `${mb} Mo`;
    badge.classList.remove("hidden");
}

function handleDirectUploadDrop(ev) {
    ev.preventDefault();
    ev.currentTarget.classList.remove("border-emerald-500", "bg-emerald-500/5");
    const dtFiles = ev.dataTransfer?.files;
    if (dtFiles && dtFiles.length > 0) {
        onDirectUploadFilesSelected(dtFiles);
    }
}

async function submitDirectUpload() {
    const _upLibId = (document.getElementById("upload-target-library")?.value || "").trim();
    if (_upLibId && typeof MUSIC_LIBRARIES_CACHE !== "undefined") {
        const _upLib = (MUSIC_LIBRARIES_CACHE || []).find(l => String(l.id) === String(_upLibId));
        if (_upLib && _upLib.readonly) {
            showErrorToast("Bibliothèque en lecture seule", "Impossible d'importer vers une bibliothèque :ro.");
            return;
        }
    }
    if (!_selectedUploadFiles.length) {
        showToast("Sélectionne au moins un fichier audio ou .zip.", "warning");
        return;
    }
    const btn = document.getElementById("btn-direct-upload");
    const wrap = document.getElementById("direct-upload-progress-wrap");
    const bar = document.getElementById("direct-upload-bar");
    const pctEl = document.getElementById("direct-upload-pct");
    const statusEl = document.getElementById("direct-upload-status");
    const libId = (document.getElementById("upload-target-library")?.value || "").trim();

    const fd = new FormData();
    for (const file of _selectedUploadFiles) {
        fd.append("files", file, file.name);
    }
    if (libId) fd.append("target_library_id", libId);

    if (btn) btn.disabled = true;
    if (wrap) wrap.classList.remove("hidden");
    if (bar) bar.style.width = "0%";
    if (pctEl) pctEl.textContent = "0%";
    if (statusEl) statusEl.textContent = typeof t === "function" ? t("Envoi en cours...") : "Envoi en cours...";

    try {
        await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open("POST", "/api/import/upload", true);
            const tok = localStorage.getItem("jellytag_token") || "";
            if (tok) xhr.setRequestHeader("Authorization", `Bearer ${tok}`);

            xhr.upload.onprogress = (e) => {
                if (e.lengthComputable && e.total > 0) {
                    const pct = Math.min(100, Math.round((e.loaded / e.total) * 100));
                    if (bar) bar.style.width = `${pct}%`;
                    if (pctEl) pctEl.textContent = `${pct}%`;
                    if (pct === 100 && statusEl) {
                        statusEl.textContent = typeof t === "function" ? t("Extraction & traitement serveur...") : "Extraction & traitement serveur...";
                    }
                }
            };
            xhr.onload = () => {
                let data = {};
                try { data = JSON.parse(xhr.responseText || "{}"); } catch (_) {}
                if (xhr.status >= 200 && xhr.status < 300) resolve(data);
                else reject(new Error(data.detail || `Erreur HTTP ${xhr.status}`));
            };
            xhr.onerror = () => reject(new Error("Erreur réseau pendant l'envoi."));
            xhr.send(fd);
        });

        showToast("Fichiers envoyés — importation lancée", "success");
        _selectedUploadFiles = [];
        const inputEl = document.getElementById("direct-upload-input");
        if (inputEl) inputEl.value = "";
        onDirectUploadFilesSelected([]);
        if (typeof pollTasks === "function") pollTasks();
        if (typeof loadImportHistory === "function") loadImportHistory(true);
    } catch (err) {
        showToast(err.message || "Échec de l'envoi", "error");
    } finally {
        if (btn) btn.disabled = false;
        setTimeout(() => { if (wrap) wrap.classList.add("hidden"); }, 1200);
    }
}


async function startRenameMusicLibrary(id, btnEl) {
    if (!btnEl || btnEl.dataset.renaming === "1") return;
    btnEl.dataset.renaming = "1";
    const oldName = (btnEl.textContent || "").trim();
    const input = document.createElement("input");
    input.type = "text";
    input.value = oldName;
    input.className = "px-1.5 py-0.5 text-xs font-semibold rounded bg-[#0b1120] border border-blue-500/60 text-white focus:outline-none min-w-0 w-36";
    let finished = false;
    const restore = (label) => {
        if (finished) return;
        finished = true;
        btnEl.dataset.renaming = "0";
        btnEl.textContent = label;
        input.replaceWith(btnEl);
    };
    const commit = async () => {
        if (finished) return;
        const nextName = (input.value || "").trim();
        if (!nextName || nextName === oldName) {
            restore(oldName);
            return;
        }
        finished = true;
        try {
            const res = await apiFetch(`/api/libraries/${id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: nextName })
            });
            if (res.ok) {
                btnEl.dataset.renaming = "0";
                btnEl.textContent = nextName;
                input.replaceWith(btnEl);
                if (typeof loadMusicLibrariesUi === "function") await loadMusicLibrariesUi();
                if (typeof showInfoToast === "function") showInfoToast("Bibliothèque renommée", nextName);
            } else {
                const errData = await res.json().catch(() => ({}));
                restore(oldName);
                if (typeof showErrorToast === "function") showErrorToast("Renommage impossible", errData.detail || res.statusText);
            }
        } catch (err) {
            restore(oldName);
            if (typeof showErrorToast === "function") showErrorToast("Erreur réseau", err.message);
        }
    };
    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); commit(); }
        else if (e.key === "Escape") { e.preventDefault(); restore(oldName); }
    });
    input.addEventListener("blur", commit);
    btnEl.replaceWith(input);
    input.focus();
    input.select();
}
