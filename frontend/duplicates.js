// --- DÉDUPLICATION (PISTES, ALBUMS, ARTISTES, FILE D'ATTENTE & UNDO 20s) ---

let DUPLICATE_ALL_MATCHES = [];
let DUPLICATE_MATCHES = [];
let DUPLICATE_HAS_SEARCHED = false;
let DUPLICATE_MODE = "tracks";
let IGNORED_COUNTS_BY_MODE = { tracks: 0, fingerprint: 0, albums: 0, artists: 0 };
let ACTIVE_DUP_INDEX = 0;
let DUP_AUDIO_PLAYER = new Audio();
let DUP_PLAYING_ID = null;
let DEDUP_QUEUE = [];
let DEDUP_ACTIVE_TASK = null;
let DEDUP_TASK_SEQ = 0;
let DEDUP_BANNER_SHOWN = false;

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
    lucide.createIcons();
}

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

function applyDuplicateFilter() {
    const showIgnored = Boolean(document.getElementById("dedup-show-ignored")?.checked);
    DUPLICATE_MATCHES = showIgnored
        ? [...DUPLICATE_ALL_MATCHES]
        : DUPLICATE_ALL_MATCHES.filter(m => !m.ignored);
    if (ACTIVE_DUP_INDEX >= DUPLICATE_MATCHES.length) {
        ACTIVE_DUP_INDEX = Math.max(0, DUPLICATE_MATCHES.length - 1);
    }
    updateDedupIgnoredCounter();
}

function onDedupModeChange() {
    stopDupAudio();
    syncUrlState(false);
    DUPLICATE_HAS_SEARCHED = false;
    DUPLICATE_ALL_MATCHES = [];
    DUPLICATE_MATCHES = [];
    if (getDedupPendingCount() === 0) {
        DEDUP_BANNER_SHOWN = false;
    }
    updateDedupIgnoredCounter();
    const box = document.getElementById("duplicates-results");
    if (box) {
        box.innerHTML = `<p class="text-xs text-slate-400">Lance une recherche pour détecter les doublons par similarité ou empreinte audio.</p>`;
    }
}

function onToggleDedupShowIgnored() {
    if (!DUPLICATE_HAS_SEARCHED) {
        runDeduplication();
        return;
    }
    applyDuplicateFilter();
    renderDuplicates();
}

async function runDeduplication() {
    stopDupAudio();
    const mode = document.getElementById("dedup-mode").value;
    const threshold = document.getElementById("dedup-threshold").value;
    const box = document.getElementById("duplicates-results");
    box.innerHTML = `<div class="py-6 flex items-center justify-center gap-2 text-xs text-blue-400">${SPINNER_SVG} <span>Analyse des correspondances en cours...</span></div>`;
    setButtonLoading("btn-run-dedup", true, "Analyse...");

    try {
        const res = await apiFetch(`/api/duplicates?mode=${mode}&threshold=${threshold}`);
        DUPLICATE_ALL_MATCHES = await res.json();
        DUPLICATE_MODE = mode;
        DUPLICATE_HAS_SEARCHED = true;
        ACTIVE_DUP_INDEX = 0;
        if (getDedupPendingCount() === 0) {
            DEDUP_BANNER_SHOWN = false;
        }
        applyDuplicateFilter();
    } finally {
        setButtonLoading("btn-run-dedup", false);
    }

    renderDuplicates();
}

function setActiveDuplicate(idx, scroll = false) {
    if (idx < 0 || idx >= DUPLICATE_MATCHES.length) return;
    ACTIVE_DUP_INDEX = idx;
    renderDuplicates();
    if (scroll) {
        const el = document.getElementById(`dup-card-${idx}`);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
}

function getDedupPendingCount() {
    return DEDUP_QUEUE.length + (DEDUP_ACTIVE_TASK ? 1 : 0);
}

const CHECK_CIRCLE_SVG = `<svg class="w-4 h-4 text-emerald-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="m9 12 2 2 4-4"></path></svg>`;

function updateDedupQueueBanner() {
    const banner = document.getElementById("dedup-queue-banner");
    if (!banner) return;
    const pending = getDedupPendingCount();
    if (pending > 0) {
        DEDUP_BANNER_SHOWN = true;
    }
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
            <span class="text-[11px] text-slate-400 shrink-0">Instruction enregistrée — vous pouvez continuer</span>
        `;
    } else {
        banner.className = "flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-950/25 border border-emerald-500/35 text-xs transition-colors";
        banner.innerHTML = `
            <div class="flex items-center gap-2 min-w-0">
                ${CHECK_CIRCLE_SVG}
                <span class="font-semibold text-emerald-300">Tous les traitements sont appliqués</span>
            </div>
            <span class="text-[11px] text-slate-400 shrink-0">Toutes les modifications sont enregistrées</span>
        `;
    }
}

function enqueueDedupTask(task) {
    DEDUP_BANNER_SHOWN = true;
    DEDUP_QUEUE.push({
        id: ++DEDUP_TASK_SEQ,
        ...task,
    });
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
        if (typeof task.rollback === "function") {
            task.rollback();
        }
        showErrorToast(
            task.errorTitle || "Échec du traitement",
            err?.message || task.errorSubtitle || "L'opération n'a pas pu aboutir."
        );
    } finally {
        DEDUP_ACTIVE_TASK = null;
        updateDedupQueueBanner();
        if (DEDUP_QUEUE.length > 0) {
            processDedupQueue();
        }
    }
}

function scrollToActiveDuplicate() {
    const el = document.getElementById(`dup-card-${ACTIVE_DUP_INDEX}`);
    if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
}

function getDuplicatePairLabel(match, mode) {
    if (!match) return "";
    if (mode === "albums") {
        return `${match.item_a.album} ↔ ${match.item_b.album}`;
    }
    if (mode === "artists") {
        return `${match.item_a.label} ↔ ${match.item_b.label}`;
    }
    const a = match.item_a.title || match.item_a.filename || "Piste A";
    const b = match.item_b.title || match.item_b.filename || "Piste B";
    return `${a} ↔ ${b}`;
}

function ignoreDuplicate(idx) {
    if (idx < 0 || idx >= DUPLICATE_MATCHES.length) return;
    const m = DUPLICATE_MATCHES[idx];
    if (m.ignored) return;
    if (DUP_PLAYING_ID && (DUP_PLAYING_ID === m.item_a.id || DUP_PLAYING_ID === m.item_b.id)) {
        stopDupAudio();
    }

    const modeSnapshot = DUPLICATE_MODE;
    const pairLabel = getDuplicatePairLabel(m, modeSnapshot);
    const showIgnored = Boolean(document.getElementById("dedup-show-ignored")?.checked);

    m.ignored = true;
    applyDuplicateFilter();
    if (showIgnored) {
        ACTIVE_DUP_INDEX = Math.min(idx + 1, Math.max(0, DUPLICATE_MATCHES.length - 1));
    }
    renderDuplicates();
    scrollToActiveDuplicate();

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
                showInfoToast("Doublon ignoré", pairLabel);
            },
            rollback: () => {
                m.ignored = false;
                applyDuplicateFilter();
                renderDuplicates();
            },
        });
    }
}

function unignoreDuplicate(idx) {
    if (idx < 0 || idx >= DUPLICATE_MATCHES.length) return;
    const m = DUPLICATE_MATCHES[idx];
    if (!m.ignored) return;

    const modeSnapshot = DUPLICATE_MODE;
    const pairLabel = getDuplicatePairLabel(m, modeSnapshot);

    m.ignored = false;
    applyDuplicateFilter();
    ACTIVE_DUP_INDEX = Math.min(idx + 1, Math.max(0, DUPLICATE_MATCHES.length - 1));
    renderDuplicates();
    scrollToActiveDuplicate();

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
                showInfoToast("Doublon restauré", pairLabel);
            },
            rollback: () => {
                m.ignored = true;
                applyDuplicateFilter();
                renderDuplicates();
            },
        });
    }
}

function renderDuplicateTrackSide(item, side, pairIdx, isActivePair) {
    const isA = side === "a";
    const keyHint = isA ? "←" : "→";
    const actionType = isA ? "keep_a" : "keep_b";
    const badgeLabel = isA ? "CARTE A" : "CARTE B";
    const btnLabel = isA ? "Garder A (supprimer B)" : "Garder B (supprimer A)";
    const dimLabel = formatDimensions(item.cover_dimensions);
    const metaPayload = JSON.stringify({
        title: item.title,
        artist: item.artist,
        album: item.album,
        filename: item.filename,
        has_cover: item.has_cover,
        cover_dimensions: item.cover_dimensions,
    }).replace(/'/g, "&#39;");

    const coverHtml = item.has_cover
        ? `<div onclick='event.stopPropagation(); openCoverLightbox(${item.id}, ${metaPayload})' title="Agrandir la pochette"
             class="w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden border border-slate-700 hover:border-blue-400 bg-slate-900 shrink-0 cursor-zoom-in transition">
             <img loading="lazy" decoding="async" src="/api/tracks/${item.id}/cover?thumb=1&ts=${COVER_CACHE_TS}" class="w-full h-full object-cover" alt="Cover">
           </div>`
        : `<div title="Aucune pochette"
             class="w-16 h-16 sm:w-20 sm:h-20 rounded-xl border border-dashed border-red-500/40 bg-red-500/10 text-red-400 flex flex-col items-center justify-center shrink-0">
             <i data-lucide="image-off" class="w-5 h-5"></i>
             <span class="text-[9px] mt-1">No cover</span>
           </div>`;

    const isPlaying = DUP_PLAYING_ID === item.id;
    const sizeStr = formatFileSize(item.filesize);
    const durStr = formatDuration(item.duration);

    return `
    <div class="p-3.5 rounded-xl bg-[#111827] border ${isActivePair ? 'border-slate-700' : 'border-slate-800/90'} flex flex-col justify-between gap-3">
        <div class="space-y-2.5">
            <div class="flex items-center justify-between gap-2">
                <span class="px-2 py-0.5 rounded text-[10px] font-bold tracking-wider ${isA ? 'bg-blue-500/20 text-blue-300' : 'bg-purple-500/20 text-purple-300'}">
                    ${badgeLabel}
                </span>
                <div class="flex items-center gap-1.5">
                    ${item.ext ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-800 text-slate-300">${escapeHtml(item.ext)}</span>` : ""}
                    ${item.has_nfo ? `<span class="px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">.nfo</span>` : ""}
                </div>
            </div>

            <div class="flex items-start gap-3">
                ${coverHtml}
                <div class="min-w-0 flex-1 space-y-1">
                    <div class="text-sm font-bold text-white leading-snug line-clamp-2">
                        ${item.track_number && item.track_number !== "0" ? `<span class="text-slate-400 font-mono text-xs mr-1">#${escapeHtml(item.track_number)}</span>` : ""}
                        ${escapeHtml(item.title || item.filename || "Titre inconnu")}
                    </div>
                    <div class="text-xs text-slate-300 truncate">
                        <i data-lucide="mic-2" class="w-3 h-3 inline mr-1 text-slate-500"></i>${escapeHtml(item.artist || "Artiste inconnu")}
                    </div>
                    <div class="text-xs text-slate-400 truncate">
                        <i data-lucide="disc" class="w-3 h-3 inline mr-1 text-slate-500"></i>${escapeHtml(item.album || "Album inconnu")}${item.year ? ` (${escapeHtml(item.year)})` : ""}
                    </div>
                </div>
            </div>

            <div class="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-slate-300">
                ${renderBitratePill(item)}
                <span class="px-2 py-0.5 rounded bg-[#0b1120] border border-slate-800">${durStr}</span>
                ${sizeStr ? `<span class="px-2 py-0.5 rounded bg-[#0b1120] border border-slate-800">${sizeStr}</span>` : ""}
                ${dimLabel ? `<span class="px-2 py-0.5 rounded bg-[#0b1120] border border-blue-500/30 text-blue-300" title="Définition de la pochette">${escapeHtml(dimLabel)}</span>` : ""}
            </div>

            <div class="px-2.5 py-1.5 rounded-lg bg-[#0b1120] border border-slate-800/80 text-[11px] font-mono text-slate-400 break-all select-all" title="${escapeHtml(item.filepath)}">
                ${escapeHtml(item.filepath)}
            </div>
        </div>

        <div class="flex items-center gap-2 pt-2 border-t border-slate-800/80">
            <button data-dup-play-id="${item.id}" onclick="event.stopPropagation(); toggleDupAudio(${item.id})"
                class="py-2 px-3 rounded-xl text-xs font-medium flex items-center gap-1.5 shrink-0 transition ${isPlaying ? 'bg-blue-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-300'}">
                <i data-lucide="${isPlaying ? 'square' : 'play'}" class="w-3.5 h-3.5"></i>
                <span>${isPlaying ? 'Stop' : 'Écouter'}</span>
            </button>
            <button onclick="event.stopPropagation(); resolveDuplicate(${pairIdx}, '${actionType}')"
                class="flex-1 py-2 px-3 rounded-xl bg-emerald-600/20 hover:bg-emerald-600 active:bg-emerald-700 text-emerald-300 hover:text-white border border-emerald-500/30 text-xs font-semibold flex items-center justify-center gap-2 transition">
                <span>${btnLabel}</span>
                <kbd class="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono rounded bg-black/30 border border-white/15">${keyHint}</kbd>
            </button>
        </div>
    </div>`;
}

function renderDuplicateAlbumSide(item, side, pairIdx, isActivePair) {
    const isA = side === "a";
    const keyHint = isA ? "←" : "→";
    const actionType = isA ? "to_a" : "to_b";
    const badgeLabel = isA ? "ALBUM A" : "ALBUM B";
    const btnLabel = isA ? "Fusionner vers A" : "Fusionner vers B";
    const dimLabel = formatDimensions(item.cover_dimensions);
    const metaPayload = JSON.stringify({
        title: item.album,
        artist: item.artist,
        album: `${item.track_count} piste(s)`,
        filename: item.album,
        has_cover: item.has_cover,
        cover_dimensions: item.cover_dimensions,
    }).replace(/'/g, "&#39;");

    const coverHtml = item.has_cover
        ? `<div onclick='event.stopPropagation(); openCoverLightbox(${item.sample_track_id}, ${metaPayload})' title="Agrandir la pochette"
             class="w-20 h-20 rounded-xl overflow-hidden border border-slate-700 hover:border-blue-400 bg-slate-900 shrink-0 cursor-zoom-in transition">
             <img loading="lazy" decoding="async" src="/api/tracks/${item.sample_track_id}/cover?thumb=1&ts=${COVER_CACHE_TS}" class="w-full h-full object-cover" alt="Cover">
           </div>`
        : `<div title="Aucune pochette"
             class="w-20 h-20 rounded-xl border border-dashed border-red-500/40 bg-red-500/10 text-red-400 flex flex-col items-center justify-center shrink-0">
             <i data-lucide="image-off" class="w-5 h-5"></i>
             <span class="text-[9px] mt-1">Sans cover</span>
           </div>`;

    const folderPathsHtml = (item.folder_paths || []).length
        ? `<div class="px-2.5 py-1.5 rounded-lg bg-[#0b1120] border border-slate-800/80 text-[11px] font-mono text-slate-400 space-y-0.5 select-all">
            ${(item.folder_paths || []).map(fp => `
                <div class="flex items-start gap-1.5 break-all">
                    <i data-lucide="folder" class="w-3.5 h-3.5 text-blue-400/80 shrink-0 mt-0.5"></i>
                    <span>${escapeHtml(fp)}</span>
                </div>
            `).join("")}
           </div>`
        : "";

    const tracksListHtml = (item.tracks || []).map(tr => {
        const isPlaying = DUP_PLAYING_ID === tr.id;
        return `
        <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0b1120] border border-slate-800/80 text-[11px]">
            <div class="flex items-center gap-2 min-w-0 flex-1">
                <button data-dup-play-id="${tr.id}" onclick="event.stopPropagation(); toggleDupAudio(${tr.id})" title="Écouter"
                    class="w-6 h-6 rounded-md flex items-center justify-center shrink-0 transition ${isPlaying ? 'bg-blue-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-300'}">
                    <i data-lucide="${isPlaying ? 'square' : 'play'}" class="w-3 h-3"></i>
                </button>
                <span class="text-slate-500 font-mono shrink-0">${tr.track_number && tr.track_number !== "0" ? `#${escapeHtml(tr.track_number)}` : "—"}</span>
                <div class="min-w-0 flex-1">
                    <div class="text-slate-200 truncate" title="${escapeHtml(tr.title)}">${escapeHtml(tr.title)}</div>
                    <div class="text-[10px] font-mono text-slate-500 truncate" title="${escapeHtml(tr.filepath || "")}">${escapeHtml(tr.filepath || "")}</div>
                </div>
            </div>
            <div class="flex items-center gap-1.5 text-[10px] font-mono text-slate-400 shrink-0">
                ${renderBitratePill(tr, true)}
                <span>${formatDuration(tr.duration)}</span>
                ${tr.ext ? `<span class="px-1 rounded bg-slate-800 text-slate-300">${escapeHtml(tr.ext)}</span>` : ""}
            </div>
        </div>`;
    }).join("");

    return `
    <div class="p-3.5 rounded-xl bg-[#111827] border ${isActivePair ? 'border-slate-700' : 'border-slate-800/90'} flex flex-col justify-between gap-3">
        <div class="space-y-3">
            <div class="flex items-center justify-between gap-2">
                <span class="px-2 py-0.5 rounded text-[10px] font-bold tracking-wider ${isA ? 'bg-blue-500/20 text-blue-300' : 'bg-purple-500/20 text-purple-300'}">
                    ${badgeLabel}
                </span>
                <div class="flex items-center gap-1.5">
                    ${renderGroupBitratePill(item.tracks || [], true)}
                    ${dimLabel ? `<span class="px-2 py-0.5 rounded text-[10px] font-mono bg-blue-500/15 text-blue-300 border border-blue-500/30" title="Définition de la pochette">${escapeHtml(dimLabel)}</span>` : ""}
                    <span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-800 text-slate-200">${item.track_count} piste(s)</span>
                    ${item.has_nfo ? `<span class="px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">.nfo</span>` : ""}
                </div>
            </div>

            <div class="flex items-start gap-3">
                ${coverHtml}
                <div class="min-w-0 flex-1 space-y-1">
                    <div class="text-sm font-bold text-white leading-snug line-clamp-2">
                        ${escapeHtml(item.album)}
                    </div>
                    <div class="text-xs text-slate-300 truncate" title="Artiste de l'album">
                        <i data-lucide="users" class="w-3 h-3 inline mr-1 text-slate-500"></i>${escapeHtml(item.artist)}
                    </div>
                    <div class="text-[11px] text-slate-400 flex flex-wrap items-center gap-2">
                        ${item.year ? `<span>Année : ${escapeHtml(item.year)}</span>` : ""}
                        <span class="${item.has_cover ? 'text-emerald-400' : 'text-red-400'}">
                            ${item.has_cover ? `• Pochette ${dimLabel || 'présente'}` : '• Sans pochette'}
                        </span>
                    </div>
                </div>
            </div>

            ${folderPathsHtml}

            <div class="space-y-1 max-h-48 overflow-y-auto pr-0.5">
                ${tracksListHtml}
            </div>
        </div>

        <button id="dup-merge-btn-${pairIdx}-${side}" onclick="event.stopPropagation(); mergeAlbumDuplicate(${pairIdx}, '${actionType}')"
            class="w-full py-2.5 px-3 rounded-xl bg-emerald-600/20 hover:bg-emerald-600 active:bg-emerald-700 text-emerald-300 hover:text-white border border-emerald-500/30 text-xs font-semibold flex items-center justify-center gap-2 transition">
            <i data-lucide="git-merge" class="w-4 h-4"></i>
            <span>${btnLabel}</span>
            <kbd class="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono rounded bg-black/30 border border-white/15">${keyHint}</kbd>
        </button>
    </div>`;
}

function renderDuplicateArtistSide(item, side, pairIdx, isActivePair) {
    const isA = side === "a";
    const keyHint = isA ? "←" : "→";
    const actionType = isA ? "to_a" : "to_b";
    const badgeLabel = isA ? "ARTISTE A" : "ARTISTE B";
    const btnLabel = isA ? "Fusionner vers A" : "Fusionner vers B";
    const albums = Array.isArray(item.albums) ? item.albums : [];
    const tracks = Array.isArray(item.tracks) ? item.tracks : [];

    const albumsListHtml = albums.length
        ? `<div class="space-y-1.5">
            <div class="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Albums (${albums.length})</div>
            <div class="space-y-1.5 max-h-40 overflow-y-auto pr-0.5">
                ${albums.map(alb => {
                    const metaPayload = JSON.stringify({
                        title: alb.album,
                        artist: item.label,
                        album: `${alb.track_count} piste(s)`,
                        filename: alb.album,
                        has_cover: alb.has_cover,
                        cover_dimensions: alb.cover_dimensions,
                    }).replace(/'/g, "&#39;");
                    const thumbHtml = alb.has_cover
                        ? renderCoverThumb(
                            alb.sample_track_id,
                            alb.cover_hash,
                            "w-10 h-10 rounded-lg border border-slate-700 hover:border-blue-400 cursor-zoom-in transition",
                            `onclick='event.stopPropagation(); openCoverLightbox(${alb.sample_track_id}, ${metaPayload})'`
                          )
                        : `<div title="Aucune pochette"
                             class="w-10 h-10 rounded-lg border border-dashed border-red-500/40 bg-red-500/10 text-red-400 flex items-center justify-center shrink-0">
                             <i data-lucide="image-off" class="w-4 h-4"></i>
                           </div>`;
                    return `
                    <div class="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg bg-[#0b1120] border border-slate-800/80">
                        ${thumbHtml}
                        <div class="min-w-0 flex-1">
                            <div class="text-xs font-medium text-slate-200 truncate" title="${escapeHtml(alb.album)}">${escapeHtml(alb.album)}</div>
                            <div class="text-[11px] text-slate-400">${alb.track_count} piste(s)</div>
                        </div>
                    </div>`;
                }).join("")}
            </div>
           </div>`
        : `<p class="text-[11px] text-slate-500 italic">Aucun album renseigné</p>`;

    const tracksListHtml = tracks.length
        ? `<div class="space-y-1.5">
            <div class="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Pistes (${tracks.length})</div>
            <div class="space-y-1 max-h-48 overflow-y-auto pr-0.5">
                ${tracks.map(tr => {
                    const isPlaying = DUP_PLAYING_ID === tr.id;
                    const subtitleParts = [];
                    if (tr.album) subtitleParts.push(tr.album);
                    if (tr.filepath) subtitleParts.push(tr.filepath);
                    return `
                    <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0b1120] border border-slate-800/80 text-[11px]">
                        <div class="flex items-center gap-2 min-w-0 flex-1">
                            <button data-dup-play-id="${tr.id}" onclick="event.stopPropagation(); toggleDupAudio(${tr.id})" title="Écouter"
                                class="w-6 h-6 rounded-md flex items-center justify-center shrink-0 transition ${isPlaying ? 'bg-blue-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-300'}">
                                <i data-lucide="${isPlaying ? 'square' : 'play'}" class="w-3 h-3"></i>
                            </button>
                            <span class="text-slate-500 font-mono shrink-0">${tr.track_number && tr.track_number !== "0" ? `#${escapeHtml(tr.track_number)}` : "—"}</span>
                            <div class="min-w-0 flex-1">
                                <div class="text-slate-200 truncate" title="${escapeHtml(tr.title)}">${escapeHtml(tr.title)}</div>
                                <div class="text-[10px] text-slate-500 truncate" title="${escapeHtml(subtitleParts.join(" • "))}">${escapeHtml(subtitleParts.join(" • "))}</div>
                            </div>
                        </div>
                        <div class="flex items-center gap-1.5 text-[10px] font-mono text-slate-400 shrink-0">
                            ${renderBitratePill(tr.bitrate, true)}
                            <span>${formatDuration(tr.duration)}</span>
                            ${tr.ext ? `<span class="px-1 rounded bg-slate-800 text-slate-300">${escapeHtml(tr.ext)}</span>` : ""}
                        </div>
                    </div>`;
                }).join("")}
            </div>
           </div>`
        : "";

    return `
    <div class="p-3.5 rounded-xl bg-[#111827] border ${isActivePair ? 'border-slate-700' : 'border-slate-800/90'} flex flex-col justify-between gap-3">
        <div class="space-y-3">
            <div class="flex items-center justify-between gap-2">
                <span class="px-2 py-0.5 rounded text-[10px] font-bold tracking-wider ${isA ? 'bg-blue-500/20 text-blue-300' : 'bg-purple-500/20 text-purple-300'}">
                    ${badgeLabel}
                </span>
                <div class="flex items-center gap-1.5">
                    ${renderGroupBitratePill(tracks, true)}
                    <span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-800 text-slate-200">${albums.length} album(s)</span>
                </div>
            </div>
            <div>
                <div class="font-bold text-white text-sm">${escapeHtml(item.label)}</div>
                <div class="text-slate-400 text-xs mt-0.5">${escapeHtml(item.sublabel)}</div>
            </div>
            ${albumsListHtml}
            ${tracksListHtml}
        </div>
        <button onclick="event.stopPropagation(); mergeArtistDuplicate(${pairIdx}, '${actionType}')"
            class="w-full py-2 px-3 rounded-xl bg-emerald-600/20 hover:bg-emerald-600 active:bg-emerald-700 text-emerald-300 hover:text-white border border-emerald-500/30 text-xs font-semibold flex items-center justify-center gap-2 transition">
            <i data-lucide="git-merge" class="w-3.5 h-3.5"></i>
            <span>${btnLabel}</span>
            <kbd class="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono rounded bg-black/30 border border-white/15">${keyHint}</kbd>
        </button>
    </div>`;
}

function renderDuplicates() {
    const box = document.getElementById("duplicates-results");
    const showBanner = DEDUP_BANNER_SHOWN || getDedupPendingCount() > 0;
    const queueBannerHtml = `<div id="dedup-queue-banner" class="${showBanner ? "" : "hidden "}flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-blue-950/35 border border-blue-500/40 text-xs"></div>`;

    if (!DUPLICATE_MATCHES.length) {
        box.innerHTML = `${queueBannerHtml}<p class="text-xs text-emerald-400 py-4 text-center">Aucun doublon restant.</p>`;
        updateDedupQueueBanner();
        return;
    }

    const isTrackMode = DUPLICATE_MODE === "tracks" || DUPLICATE_MODE === "fingerprint";
    const isAlbumMode = DUPLICATE_MODE === "albums";

    const isArtistMode = DUPLICATE_MODE === "artists";
    const leftActionText = (isAlbumMode || isArtistMode) ? "Fusionner vers A" : "Garder A";
    const rightActionText = (isAlbumMode || isArtistMode) ? "Fusionner vers B" : "Garder B";

    const shortcutBar = `
    <div class="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#0b1120] border border-slate-800 text-xs">
        <span class="font-semibold text-white">${DUPLICATE_MATCHES.length} paire(s) à traiter</span>
        <div class="hidden sm:flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
            <span><kbd class="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200 font-mono">←</kbd> ${leftActionText}</span>
            <span><kbd class="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200 font-mono">→</kbd> ${rightActionText}</span>
            <span><kbd class="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200 font-mono">↓</kbd> Ignorer</span>
            <span><kbd class="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200 font-mono">↑</kbd> Précédent</span>
        </div>
    </div>`;

    const cardsHtml = DUPLICATE_MATCHES.map((m, idx) => {
        const isActive = idx === ACTIVE_DUP_INDEX;
        const activeClasses = isActive
            ? "border-blue-500 ring-1 ring-blue-500/40 bg-[#0d1528]"
            : "border-slate-800 bg-[#0b1120] opacity-85 hover:opacity-100";

        const ignoreActionBtn = m.ignored
            ? `<button onclick="event.stopPropagation(); unignoreDuplicate(${idx})" title="Retirer de la liste des ignorés"
                class="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-xs text-amber-300 border border-amber-500/30 flex items-center gap-1.5 transition">
                <span>Ne plus ignorer</span>
               </button>`
            : `<button onclick="event.stopPropagation(); ignoreDuplicate(${idx})" title="Ignorer cette paire (Flèche Bas)"
                class="px-2.5 py-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-xs text-slate-300 hover:text-white flex items-center gap-1.5 transition">
                <span>Ignorer</span>
                <kbd class="hidden sm:inline-block px-1 py-0.2 text-[10px] font-mono rounded bg-black/30 border border-white/10">↓</kbd>
               </button>`;

        const ignoredBadge = m.ignored
            ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-800 text-slate-300 border border-slate-700">Ignoré</span>`
            : "";

        if (!isTrackMode && !isAlbumMode) {
            return `
            <div onclick="setActiveDuplicate(${idx})" class="rounded-xl border ${activeClasses} p-3.5 sm:p-4 space-y-3 transition cursor-pointer" id="dup-card-${idx}">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-2">
                        <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-500/20 text-amber-400">
                            ${m.similarity}% similaire
                        </span>
                        ${ignoredBadge}
                        <span class="text-[11px] text-slate-400 font-mono">#${idx + 1}/${DUPLICATE_MATCHES.length}</span>
                        ${isActive ? `<span class="px-2 py-0.5 rounded text-[10px] font-medium bg-blue-500/20 text-blue-300 border border-blue-500/30">Paire active</span>` : ""}
                    </div>
                    ${ignoreActionBtn}
                </div>
                <div class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    ${renderDuplicateArtistSide(m.item_a, "a", idx, isActive)}
                    ${renderDuplicateArtistSide(m.item_b, "b", idx, isActive)}
                </div>
            </div>`;
        }

        const sameNameDiffCover = isAlbumMode && m.similarity === 100 && m.item_a.cover_hash !== m.item_b.cover_hash;

        return `
        <div onclick="setActiveDuplicate(${idx})" class="rounded-2xl border ${activeClasses} p-3.5 sm:p-4 space-y-3 transition cursor-pointer" id="dup-card-${idx}">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-2">
                    <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-500/20 text-amber-400">
                        ${m.similarity}% similaire
                    </span>
                    ${ignoredBadge}
                    ${sameNameDiffCover ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-pink-500/20 text-pink-300 border border-pink-500/30">Pochettes différentes</span>` : ""}
                    <span class="text-[11px] text-slate-400 font-mono">#${idx + 1}/${DUPLICATE_MATCHES.length}</span>
                    ${isActive ? `<span class="px-2 py-0.5 rounded text-[10px] font-medium bg-blue-500/20 text-blue-300 border border-blue-500/30">Paire active</span>` : ""}
                </div>
                ${ignoreActionBtn}
            </div>
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
                ${isAlbumMode ? renderDuplicateAlbumSide(m.item_a, "a", idx, isActive) : renderDuplicateTrackSide(m.item_a, "a", idx, isActive)}
                ${isAlbumMode ? renderDuplicateAlbumSide(m.item_b, "b", idx, isActive) : renderDuplicateTrackSide(m.item_b, "b", idx, isActive)}
            </div>
        </div>`;
    }).join("");

    box.innerHTML = queueBannerHtml + shortcutBar + cardsHtml;
    updateDedupQueueBanner();
    lucide.createIcons();
}

function _isDupSideRo(sideObj) {
    if (!sideObj || typeof isTrackRoRow !== "function") return false;
    if (sideObj.id && isTrackRoRow(sideObj)) return true;
    if (Array.isArray(sideObj.tracks) && sideObj.tracks.some(tr => isTrackRoRow(tr))) return true;
    if (sideObj.label) {
        const needle = String(sideObj.label).trim().toLowerCase();
        const tracks = Array.isArray(ALL_TRACKS) ? ALL_TRACKS : [];
        if (tracks.some(tr => {
            const a = String(tr.album_artist || tr.artist || "").trim().toLowerCase();
            const art = String(tr.artist || "").trim().toLowerCase();
            return (a === needle || art === needle) && isTrackRoRow(tr);
        })) return true;
    }
    return false;
}

function mergeAlbumDuplicate(pairIdx, action) {
    if (pairIdx < 0 || pairIdx >= DUPLICATE_MATCHES.length) return;
    const _mAlb = DUPLICATE_MATCHES[pairIdx];
    if (_isDupSideRo(_mAlb?.item_a) || _isDupSideRo(_mAlb?.item_b)) return;
    const match = DUPLICATE_MATCHES[pairIdx];
    const target = action === "to_a" ? match.item_a : match.item_b;
    const source = action === "to_a" ? match.item_b : match.item_a;

    if (DUP_PLAYING_ID) {
        const allIds = new Set([...(target.tracks || []), ...(source.tracks || [])].map(t => t.id));
        if (allIds.has(DUP_PLAYING_ID)) stopDupAudio();
    }

    const removedPairs = [];
    const remaining = [];
    DUPLICATE_ALL_MATCHES.forEach((m, i) => {
        if (
            m.pair_key === match.pair_key ||
            m.item_a.group_key === source.group_key ||
            m.item_b.group_key === source.group_key
        ) {
            removedPairs.push({ index: i, match: m });
        } else {
            remaining.push(m);
        }
    });
    DUPLICATE_ALL_MATCHES = remaining;
    applyDuplicateFilter();
    renderDuplicates();
    scrollToActiveDuplicate();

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
            const res = await apiFetch("/api/albums/merge", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            if (!res.ok) {
                throw new Error("Erreur serveur lors de la fusion des albums.");
            }
            const data = await res.json();
            COVER_CACHE_TS = Date.now();
            const updatedList = data.updated_tracks || [];
            const deletedIds = new Set(data.deleted_track_ids || []);
            const updatedIds = new Set(updatedList.map(ut => ut.id));
            const updatedPaths = new Set(updatedList.map(ut => ut.filepath).filter(Boolean));
            ALL_TRACKS = ALL_TRACKS.filter(t => !deletedIds.has(t.id) && (updatedIds.has(t.id) || !updatedPaths.has(t.filepath)));
            updatedList.forEach(ut => {
                const idx = ALL_TRACKS.findIndex(x => x.id === ut.id);
                if (idx !== -1) ALL_TRACKS[idx] = ut;
                else ALL_TRACKS.push(ut);
            });
            await loadAtlasManifest();
            updateMissingCounters();
            renderLibrary();
            const yearInfo = data.harmonized_year ? ` • Année : ${data.harmonized_year}` : "";
            showInfoToast(
                `Album fusionné vers "${target.album}"`,
                `${data.merged_count} piste(s) renommée(s), pochette harmonisée${yearInfo}.`
            );
        },
        rollback: () => {
            removedPairs.forEach(rp => DUPLICATE_ALL_MATCHES.splice(Math.min(rp.index, DUPLICATE_ALL_MATCHES.length), 0, rp.match));
            applyDuplicateFilter();
            renderDuplicates();
        },
    });
}

function mergeArtistDuplicate(pairIdx, action) {
    if (pairIdx < 0 || pairIdx >= DUPLICATE_MATCHES.length) return;
    const _mArt = DUPLICATE_MATCHES[pairIdx];
    if (_isDupSideRo(_mArt?.item_a) || _isDupSideRo(_mArt?.item_b)) return;
    const match = DUPLICATE_MATCHES[pairIdx];
    const target = action === "to_a" ? match.item_a : match.item_b;
    const source = action === "to_a" ? match.item_b : match.item_a;
    const srcExact = (source.label || "").trim();

    if (DUP_PLAYING_ID) {
        const allIds = new Set([...(target.tracks || []), ...(source.tracks || [])].map(t => t.id));
        if (allIds.has(DUP_PLAYING_ID)) stopDupAudio();
    }

    const removedPairs = [];
    const remaining = [];
    DUPLICATE_ALL_MATCHES.forEach((m, i) => {
        if (
            m.pair_key === match.pair_key ||
            (m.item_a.label || "").trim() === srcExact ||
            (m.item_b.label || "").trim() === srcExact
        ) {
            removedPairs.push({ index: i, match: m });
        } else {
            remaining.push(m);
        }
    });
    DUPLICATE_ALL_MATCHES = remaining;
    applyDuplicateFilter();
    renderDuplicates();
    scrollToActiveDuplicate();

    enqueueDedupTask({
        label: `Fusion artiste "${source.label}" → "${target.label}"`,
        errorTitle: `Échec de fusion vers "${target.label}"`,
        execute: async () => {
            const res = await apiFetch("/api/artists/merge", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    target_artist: target.label,
                    source_artist: source.label,
                }),
            });
            if (!res.ok) {
                throw new Error("Erreur serveur lors de la fusion des artistes.");
            }
            const data = await res.json();
            COVER_CACHE_TS = Date.now();
            const updatedList = data.updated_tracks || [];
            const deletedIds = new Set(data.deleted_track_ids || []);
            const updatedIds = new Set(updatedList.map(ut => ut.id));
            const updatedPaths = new Set(updatedList.map(ut => ut.filepath).filter(Boolean));
            ALL_TRACKS = ALL_TRACKS.filter(t => !deletedIds.has(t.id) && (updatedIds.has(t.id) || !updatedPaths.has(t.filepath)));
            updatedList.forEach(ut => {
                const idx = ALL_TRACKS.findIndex(x => x.id === ut.id);
                if (idx !== -1) ALL_TRACKS[idx] = ut;
                else ALL_TRACKS.push(ut);
            });
            await loadArtistPhotosMap();
            updateMissingCounters();
            renderLibrary();
            showInfoToast(
                `Artiste fusionné vers "${target.label}"`,
                `${data.merged_count} piste(s) déplacée(s) et mise(s) à jour.`
            );
        },
        rollback: () => {
            removedPairs.forEach(rp => DUPLICATE_ALL_MATCHES.splice(Math.min(rp.index, DUPLICATE_ALL_MATCHES.length), 0, rp.match));
            applyDuplicateFilter();
            renderDuplicates();
        },
    });
}

function resolveDuplicate(pairIdx, action) {
    if (pairIdx < 0 || pairIdx >= DUPLICATE_MATCHES.length) return;
    const _mTrk = DUPLICATE_MATCHES[pairIdx];
    if (_isDupSideRo(_mTrk?.item_a) || _isDupSideRo(_mTrk?.item_b)) return;
    const match = DUPLICATE_MATCHES[pairIdx];
    const trackToDelete = action === "keep_a" ? match.item_b : match.item_a;
    const trackToKeep = action === "keep_a" ? match.item_a : match.item_b;

    if (DUP_PLAYING_ID === trackToDelete.id) {
        stopDupAudio();
    }

    const removedPairs = [];
    const remaining = [];
    DUPLICATE_ALL_MATCHES.forEach((m, i) => {
        if (m.item_a.id === trackToDelete.id || m.item_b.id === trackToDelete.id) {
            removedPairs.push({ index: i, match: m });
        } else {
            remaining.push(m);
        }
    });
    DUPLICATE_ALL_MATCHES = remaining;
    applyDuplicateFilter();
    renderDuplicates();
    scrollToActiveDuplicate();

    const delLabel = trackToDelete.title || trackToDelete.filename || `#${trackToDelete.id}`;

    enqueueDedupTask({
        label: `Suppression doublon : ${delLabel}`,
        errorTitle: `Échec suppression "${delLabel}"`,
        execute: async () => {
            const res = await apiFetch(`/api/tracks/${trackToDelete.id}/soft-delete`, { method: "POST" });
            if (!res.ok) {
                throw new Error("Erreur serveur lors de la suppression du doublon.");
            }
            const data = await res.json();
            ALL_TRACKS = ALL_TRACKS.filter(x => x.id !== trackToDelete.id);
            updateMissingCounters();
            renderLibrary();

            showUndoToast({
                trashId: data.trash_id,
                deletedTrack: trackToDelete,
                keptTrack: trackToKeep,
                removedPairs,
            });
        },
        rollback: () => {
            removedPairs.forEach(rp => DUPLICATE_ALL_MATCHES.splice(Math.min(rp.index, DUPLICATE_ALL_MATCHES.length), 0, rp.match));
            applyDuplicateFilter();
            renderDuplicates();
        },
    });
}

function showUndoToast({ trashId, deletedTrack, keptTrack, removedPairs }) {
    const container = document.getElementById("toast-container");
    const toastId = `toast-${trashId}`;
    const titleLabel = `${deletedTrack.artist || "Inconnu"} — ${deletedTrack.title || deletedTrack.filename}`;

    const toastEl = document.createElement("div");
    toastEl.id = toastId;
    toastEl.className = "pointer-events-auto rounded-xl bg-[#111827]/95 border border-slate-700 shadow-2xl p-3.5 space-y-2.5 backdrop-blur transition-all";
    toastEl.innerHTML = `
        <div class="flex items-start justify-between gap-2.5">
            <div class="min-w-0 flex-1 space-y-0.5">
                <div class="flex items-center gap-1.5 text-xs font-semibold text-red-400">
                    <i data-lucide="trash-2" class="w-3.5 h-3.5 shrink-0"></i>
                    <span>Doublon supprimé</span>
                    <span id="${toastId}-timer" class="ml-auto font-mono text-[11px] text-slate-400">20s</span>
                </div>
                <div class="text-xs font-medium text-white truncate" title="${escapeHtml(titleLabel)}">
                    ${escapeHtml(titleLabel)}
                </div>
                <div class="text-[10px] font-mono text-slate-400 truncate" title="${escapeHtml(deletedTrack.filepath)}">
                    ${escapeHtml(deletedTrack.filepath)}
                </div>
                <div class="text-[10px] text-emerald-400/90 truncate">
                    Conservé : ${escapeHtml(keptTrack.filename || keptTrack.title)}
                </div>
            </div>
            <button id="${toastId}-undo-btn"
                class="px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white text-xs font-semibold shrink-0 transition">
                Annuler
            </button>
        </div>
        <div class="w-full h-1 rounded-full bg-slate-800 overflow-hidden">
            <div id="${toastId}-bar" class="h-full bg-blue-500 transition-all duration-200 ease-linear" style="width: 100%"></div>
        </div>
    `;

    container.prepend(toastEl);
    lucide.createIcons();

    const DURATION_MS = 20000;
    const startTime = Date.now();
    let undone = false;

    const interval = setInterval(() => {
        if (undone) return;
        const elapsed = Date.now() - startTime;
        const remainingMs = Math.max(0, DURATION_MS - elapsed);
        const pct = (remainingMs / DURATION_MS) * 100;
        const bar = document.getElementById(`${toastId}-bar`);
        const timerText = document.getElementById(`${toastId}-timer`);
        if (bar) bar.style.width = `${pct}%`;
        if (timerText) timerText.textContent = `${Math.ceil(remainingMs / 1000)}s`;

        if (remainingMs <= 0) {
            clearInterval(interval);
            toastEl.remove();
        }
    }, 200);

    document.getElementById(`${toastId}-undo-btn`).addEventListener("click", async () => {
        if (undone) return;
        undone = true;
        clearInterval(interval);
        const btn = document.getElementById(`${toastId}-undo-btn`);
        setButtonLoading(btn, true, "...");

        try {
            const res = await apiFetch(`/api/tracks/restore/${trashId}`, { method: "POST" });
            if (res.ok) {
                const restoredTrack = await res.json();
                ALL_TRACKS.push(restoredTrack);
                updateMissingCounters();
                renderLibrary();

                removedPairs.forEach(({ index, match }) => {
                    const updatedMatch = { ...match };
                    if (updatedMatch.item_a.filepath === restoredTrack.filepath) {
                        updatedMatch.item_a = { ...updatedMatch.item_a, id: restoredTrack.id };
                    }
                    if (updatedMatch.item_b.filepath === restoredTrack.filepath) {
                        updatedMatch.item_b = { ...updatedMatch.item_b, id: restoredTrack.id };
                    }
                    DUPLICATE_ALL_MATCHES.splice(Math.min(index, DUPLICATE_ALL_MATCHES.length), 0, updatedMatch);
                });
                applyDuplicateFilter();
                renderDuplicates();
            } else {
                alert("Impossible d'annuler : le délai de 20 secondes est dépassé.");
            }
        } finally {
            toastEl.remove();
        }
    });
}

// --- OUTILS DE PRÉCISION MANUELS : AUTO-TAG (EMPREINTE + TEXTE) & AUTO-LRC ---

let PRECISION_TOOL_RUNNING = { auto_tag: false, auto_lrc: false };

async function stopPrecisionTool(toolKey) {
    const endpoint = toolKey === "auto_tag"
        ? "/api/tools/auto-tag-fingerprint/stop"
        : "/api/tools/auto-lrc/stop";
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

    if (!dryRun && !confirm(`Appliquer réellement les tags & UUID MusicBrainz sur un lot max de ${limit} pistes (empreinte ≥ ${minFp}% ET texte ≥ ${minText}%) ?`)) {
        return;
    }

    const res = await apiFetch("/api/tools/auto-tag-fingerprint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            min_fp_score: minFp,
            min_text_score: minText,
            only_missing_fields: onlyMissing,
            dry_run: dryRun,
            limit,
        }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        showErrorToast("Auto-Tag impossible", data.detail || res.statusText);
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

    if (!dryRun && !confirm(`Télécharger et écrire les paroles .lrc uniquement sur un lot max de ${limit} pistes sans aucune parole (score ≥ ${minScore}%, durée ±3s) ?`)) {
        return;
    }

    const res = await apiFetch("/api/tools/auto-lrc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            min_score: minScore,
            synced_only: syncedOnly,
            dry_run: dryRun,
            limit,
        }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        showErrorToast("Auto-LRC impossible", data.detail || res.statusText);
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

            const diffPillsHtml = diffs.map(d => `
                <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-[10px]">
                    <span class="text-slate-400">${escapeHtml(d.label)} :</span>
                    <span class="text-slate-400 line-through">${escapeHtml(d.before)}</span>
                    <span class="text-slate-500">→</span>
                    <span class="text-emerald-300 font-semibold">${escapeHtml(d.after)}</span>
                </span>
            `).join("");

            const uuidPillHtml = uuids.length
                ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-purple-500/10 border border-purple-500/25 text-[10px] text-purple-200">
                     <span>+ UUID MusicBrainz : ${escapeHtml(uuids.join(", "))}</span>
                   </span>`
                : "";

            return `
            <div ${clickAttr} class="p-2.5 rounded-xl bg-[#0b1120] border border-slate-800 space-y-1.5 transition ${cursorCls}">
                <div class="flex items-start justify-between gap-2 min-w-0">
                    <div class="text-xs font-semibold text-white min-w-0 flex-1 break-words leading-snug">
                        ${escapeHtml(titleLine)}${albumPart}
                    </div>
                    <div class="flex items-center gap-1 shrink-0 font-mono text-[10px]">
                        <span class="px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30" title="Score d'empreinte acoustique AcoustID">Audio ${r.fp_score}%</span>
                        <span class="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30" title="Correspondance avec le texte existant">Texte ${r.text_score}%</span>
                    </div>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                    ${diffPillsHtml}
                    ${uuidPillHtml}
                </div>
            </div>`;
        }

        const deltaStr = (r.duration_diff !== null && r.duration_diff !== undefined)
            ? ` • écart ${Number(r.duration_diff) >= 0 ? "+" : ""}${r.duration_diff}s`
            : "";
        const syncLbl = r.synced ? "Synchronisées (.lrc)" : "Texte brut";
        return `
        <div ${clickAttr} class="p-2.5 rounded-xl bg-[#0b1120] border border-slate-800 space-y-1 transition ${cursorCls}">
            <div class="flex items-start justify-between gap-2 min-w-0">
                <div class="text-xs font-semibold text-white min-w-0 flex-1 break-words leading-snug">
                    ${escapeHtml(r.artist)} — ${escapeHtml(r.title)}${r.album ? ` <span class="text-slate-400 font-normal">• ${escapeHtml(r.album)}</span>` : ""}
                </div>
                <span class="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-mono text-[10px] shrink-0">${escapeHtml(r.provider)} • ${r.score}%</span>
            </div>
            <div class="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
                <span class="text-cyan-300/90 font-medium">${syncLbl}${r.line_count ? ` (${r.line_count} lignes)` : ""}${escapeHtml(deltaStr)}</span>
                ${r.preview_line ? `<span class="italic text-slate-400 truncate max-w-[260px]">« ${escapeHtml(r.preview_line)} »</span>` : ""}
            </div>
        </div>`;
    }).join("");

    const nextHtml = `
        <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div class="flex items-center gap-2 min-w-0">
                ${stateObj.running
                    ? `<span class="inline-flex items-center gap-1.5 font-medium text-slate-200 truncate">${SPINNER_SVG} <span>${escapeHtml(stateObj.current_file)}</span></span>`
                    : modeBadge}
            </div>
            <span class="font-mono text-slate-300 shrink-0">${stateObj.matched} retenue(s) • ${stateObj.skipped} ignorée(s) sur ${stateObj.progress}/${stateObj.total}</span>
        </div>
        ${stateObj.running ? `<div class="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden"><div class="${barColor} h-full transition-all" style="width:${pct}%"></div></div>` : ""}
        ${rows
            ? `<div data-precision-scroll class="max-h-64 overflow-y-auto overflow-x-hidden space-y-1.5 pr-1">${rows}</div>`
            : (!stateObj.running ? `<p class="text-[11px] text-slate-400 py-1">Aucune piste du lot n'a franchi le double seuil demandé.</p>` : "")}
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