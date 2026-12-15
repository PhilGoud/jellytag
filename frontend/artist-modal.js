// --- MODALE PHOTO D'ARTISTE (EXISTANT JELLYFIN, RECHERCHE & DROPZONE) ---

let ARTIST_PHOTOS_MAP = {};
let ARTIST_MODAL_NAME = "";
let ARTIST_MODAL_REQ_SEQ = 0;
let ARTIST_SEARCH_RESULTS = [];
let ARTIST_DISCOGRAPHY_RESULTS = [];
let ARTIST_LOCAL_ALBUMS = [];
let ARTIST_SELECTED_URL = "";
let ARTIST_UPLOADED_FILE = null;
let ARTIST_REMOVE_PHOTO = false;

function resetArtistModalState() {
    ARTIST_MODAL_REQ_SEQ++;
    ARTIST_SEARCH_RESULTS = [];
    ARTIST_DISCOGRAPHY_RESULTS = [];
    ARTIST_LOCAL_ALBUMS = [];
    ARTIST_SELECTED_URL = "";
    ARTIST_UPLOADED_FILE = null;
    ARTIST_REMOVE_PHOTO = false;

    const fileInput = document.getElementById("artist-modal-file");
    if (fileInput) fileInput.value = "";
    const queryInput = document.getElementById("artist-modal-query");
    if (queryInput) queryInput.value = "";
    const folderEl = document.getElementById("artist-modal-folder");
    if (folderEl) {
        folderEl.textContent = "";
        folderEl.title = "";
    }
    const albumsBox = document.getElementById("artist-modal-albums");
    if (albumsBox) albumsBox.innerHTML = "";
    const discoBox = document.getElementById("artist-discography-box");
    if (discoBox) discoBox.classList.add("hidden");
    const discoList = document.getElementById("artist-discography-list");
    if (discoList) discoList.innerHTML = "";
    const resBox = document.getElementById("artist-results-box");
    if (resBox) resBox.classList.add("hidden");
    const resList = document.getElementById("artist-results-list");
    if (resList) resList.innerHTML = "";

    setButtonLoading("btn-search-artist-images", false);
    setButtonLoading("btn-search-artist-discography", false);
    setArtistModalEmptyPreview();
}

async function loadArtistPhotosMap() {
    try {
        const res = await apiFetch("/api/artists/photos");
        if (res.ok) {
            ARTIST_PHOTOS_MAP = await res.json();
        }
    } catch (_) {}
}

async function openArtistModalByName(artistName) {
    const clean = (artistName || "").trim();
    if (!isKnownArtistName(clean)) return;
    if (Object.keys(ARTIST_PHOTOS_MAP).length === 0) {
        await loadArtistPhotosMap();
    }

    let artistObj = null;
    try {
        const params = new URLSearchParams({
            view: "artists",
            missing_filter: "all",
            q: `/"${clean}"/`,
            offset: "0",
            limit: "20",
        });
        const res = await apiFetch(`/api/library/view?${params.toString()}`);
        if (res.ok) {
            const data = await res.json();
            const normTarget = normalizeSearchText(clean);
            artistObj = (data.items || []).find(a => normalizeSearchText(a.name) === normTarget)
                || (data.items || [])[0]
                || null;
        }
    } catch (_) {}

    const prevList = ARTISTS_VIEW_LIST;
    ARTISTS_VIEW_LIST = [artistObj || {
        name: clean,
        count: 0,
        albums: [],
    }];
    openArtistModal(0);
    ARTISTS_VIEW_LIST = prevList;
}

function openArtistLightbox(artistName) {
    const info = ARTIST_PHOTOS_MAP[artistName];
    if (!info || !info.has_photo) return;
    const dimLabel = formatDimensions(info.dimensions || "");
    document.getElementById("lightbox-img").src = `/api/artists/photo?artist=${encodeURIComponent(artistName)}&ts=${COVER_CACHE_TS}`;
    document.getElementById("lightbox-title").textContent = artistName;
    document.getElementById("lightbox-subtitle").textContent = `${info.filename || "folder.jpg"}${dimLabel ? ` • ${dimLabel}` : ""}`;
    document.getElementById("cover-lightbox").classList.remove("hidden");
    lucide.createIcons();
}

function setArtistModalEmptyPreview() {
    const preview = document.getElementById("artist-modal-preview");
    const removeBtn = document.getElementById("btn-remove-artist-photo");
    if (!preview) return;
    preview.dataset.hasImage = "0";
    preview.title = "Cliquer ou déposer une image pour ajouter folder.jpg";
    preview.classList.add("cursor-pointer", "border-dashed", "hover:border-blue-500/60", "hover:bg-blue-950/20");
    preview.innerHTML = `
        <i data-lucide="user-plus" class="w-7 h-7 md:w-9 md:h-9 mb-1 text-slate-400"></i>
        <span class="text-[10px] md:text-xs text-slate-300 font-medium text-center px-1">Aucune photo</span>
        <span class="hidden md:block text-[10px] text-slate-500 text-center px-2 mt-0.5">Cliquer ou déposer</span>
    `;
    if (removeBtn) removeBtn.classList.add("hidden");
    lucide.createIcons();
}

function setArtistModalImagePreview({ imgSrc, badgeText = "", badgeColor = "text-blue-300", clickable = false }) {
    const preview = document.getElementById("artist-modal-preview");
    const removeBtn = document.getElementById("btn-remove-artist-photo");
    if (!preview) return;
    preview.dataset.hasImage = "1";
    preview.title = "";
    preview.classList.remove("cursor-pointer", "border-dashed", "hover:border-blue-500/60", "hover:bg-blue-950/20");
    const badgeHtml = badgeText
        ? `<span class="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/75 border border-white/15 text-[10px] font-mono ${badgeColor} pointer-events-none">${escapeHtml(badgeText)}</span>`
        : "";
    const clickAttr = clickable
        ? `onclick='event.stopPropagation(); openArtistLightbox(${JSON.stringify(ARTIST_MODAL_NAME).replace(/'/g, "&#39;")})'`
        : "";
    preview.innerHTML = `
        <div class="relative w-full h-full">
            <img draggable="false" ${clickAttr} src="${escapeHtml(imgSrc)}" class="w-full h-full object-contain ${clickable ? "cursor-zoom-in" : ""}">
            ${badgeHtml}
        </div>`;
    if (removeBtn) removeBtn.classList.remove("hidden");
    lucide.createIcons();
}

function openArtistModal(artistIdx) {
    const artistObj = ARTISTS_VIEW_LIST[artistIdx];
    if (!artistObj) return;

    resetArtistModalState();
    ARTIST_MODAL_NAME = artistObj.name;

    document.getElementById("artist-modal-title").textContent = `Photo de l'artiste — ${artistObj.name}`;
    document.getElementById("artist-modal-query").value = artistObj.name;

    const info = ARTIST_PHOTOS_MAP[artistObj.name] || { has_photo: false, dimensions: "", filename: "", folder_path: "" };
    const folderEl = document.getElementById("artist-modal-folder");
    if (folderEl) {
        folderEl.textContent = info.folder_path || `/music/${artistObj.name}`;
        folderEl.title = info.folder_path || `/music/${artistObj.name}`;
    }

    const jfBadge = document.getElementById("artist-modal-jellyfin-badge");
    if (jfBadge) {
        if (info.has_photo) {
            jfBadge.className = "px-2 py-0.5 rounded-md text-[10px] font-sans font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0";
            jfBadge.textContent = `Existant (${info.filename || "folder.jpg"})`;
        } else {
            jfBadge.className = "px-2 py-0.5 rounded-md text-[10px] font-sans font-medium bg-slate-800 text-slate-400 border border-slate-700 shrink-0";
            jfBadge.textContent = "Aucun fichier local";
        }
    }

    if (info.has_photo) {
        setArtistModalImagePreview({
            imgSrc: `/api/artists/photo?artist=${encodeURIComponent(artistObj.name)}&ts=${COVER_CACHE_TS}`,
            badgeText: formatDimensions(info.dimensions),
            badgeColor: "text-blue-300",
            clickable: true,
        });
    } else {
        setArtistModalEmptyPreview();
    }

    ARTIST_DISCOGRAPHY_RESULTS = [];
    document.getElementById("artist-discography-box")?.classList.add("hidden");
    const discoList = document.getElementById("artist-discography-list");
    if (discoList) discoList.innerHTML = "";

    ARTIST_LOCAL_ALBUMS = [];
    const albumsBox = document.getElementById("artist-modal-albums");
    if (albumsBox) {
        albumsBox.innerHTML = `<div class="col-span-full py-2 flex items-center gap-2 text-xs text-slate-400">${SPINNER_SVG} <span>Chargement des albums...</span></div>`;
    }

    document.getElementById("artist-results-box").classList.add("hidden");
    document.getElementById("artist-results-list").innerHTML = "";
    syncArtistReadonlySaveButton(isArtistReadonly(ARTIST_MODAL_NAME));
    lockArtistReadonlyControls(isArtistReadonly(ARTIST_MODAL_NAME));
    document.getElementById("artist-modal").classList.remove("hidden");
    lucide.createIcons();

    loadArtistLocalAlbums(artistObj.name);
    searchArtistImages();
}

function closeArtistModal() {
    ARTIST_MODAL_NAME = "";
    resetArtistModalState();
    document.getElementById("artist-modal").classList.add("hidden");
}

function filterTracksFromArtistModal() {
    const name = ARTIST_MODAL_NAME;
    closeArtistModal();
    if (name) filterByValue(name);
}

function removeArtistModalPhoto() {
    if (typeof isArtistReadonly === "function" && isArtistReadonly(ARTIST_MODAL_NAME)) { syncFullArtistModalReadonly(true); return; }

    ARTIST_SELECTED_URL = "";
    ARTIST_UPLOADED_FILE = null;
    ARTIST_REMOVE_PHOTO = true;
    setArtistModalEmptyPreview();
    renderArtistSearchResults();
}

function handleArtistDroppedOrPickedFile(file) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
        showAlertModal({ title: "Format non pris en charge", message: "Veuillez sélectionner ou déposer un fichier image (JPG, PNG, WEBP).", variant: "warning" });
        return;
    }
    ARTIST_UPLOADED_FILE = file;
    ARTIST_SELECTED_URL = "";
    ARTIST_REMOVE_PHOTO = false;
    const objectUrl = URL.createObjectURL(file);
    const probe = new Image();
    probe.onload = () => {
        setArtistModalImagePreview({
            imgSrc: objectUrl,
            badgeText: `${probe.naturalWidth}×${probe.naturalHeight}`,
            badgeColor: "text-emerald-300",
        });
        renderArtistSearchResults();
    };
    probe.onerror = () => {
        setArtistModalImagePreview({ imgSrc: objectUrl });
        renderArtistSearchResults();
    };
    probe.src = objectUrl;
}

function onArtistFileSelected() {
    const input = document.getElementById("artist-modal-file");
    if (!input || !input.files.length) return;
    const f = input.files[0];
    input.value = "";
    handleArtistDroppedOrPickedFile(f);
}

async function searchArtistImages() {
    const query = (document.getElementById("artist-modal-query").value || "").trim();
    if (!query) return;

    const reqSeq = ++ARTIST_MODAL_REQ_SEQ;
    const box = document.getElementById("artist-results-box");
    const list = document.getElementById("artist-results-list");
    box.classList.remove("hidden");
    list.innerHTML = `<div class="col-span-full py-6 flex items-center justify-center gap-2 text-xs text-blue-400">${SPINNER_SVG} <span>Recherche de photos sur Deezer, Wikimedia et Wikipedia...</span></div>`;
    setButtonLoading("btn-search-artist-images", true, "Recherche...");

    try {
        const params = new URLSearchParams({ artist: query });
        const res = await apiFetch(`/api/providers/artist-search?${params.toString()}`);
        if (reqSeq !== ARTIST_MODAL_REQ_SEQ) return;
        ARTIST_SEARCH_RESULTS = res.ok ? await res.json() : [];
        renderArtistSearchResults();
    } finally {
        if (reqSeq === ARTIST_MODAL_REQ_SEQ) setButtonLoading("btn-search-artist-images", false);
    }
}

function reorderArtistResultsByScoreAndSize() {
    const list = document.getElementById("artist-results-list");
    if (!list) return;
    const cards = [...list.querySelectorAll("[data-artist-idx]")];
    if (cards.length < 2) return;

    cards.sort((a, b) => {
        const idxA = Number(a.dataset.artistIdx);
        const idxB = Number(b.dataset.artistIdx);
        const itemA = ARTIST_SEARCH_RESULTS[idxA] || {};
        const itemB = ARTIST_SEARCH_RESULTS[idxB] || {};
        const scoreDiff = (Number(itemB.score) || 0) - (Number(itemA.score) || 0);
        if (scoreDiff !== 0) return scoreDiff;

        const areaA = Number(itemA._imageArea) || 0;
        const areaB = Number(itemB._imageArea) || 0;
        if (areaB !== areaA) return areaB - areaA;

        return idxA - idxB;
    });

    cards.forEach(card => list.appendChild(card));
}

function onArtistResultThumbLoad(imgEl, idx) {
    const w = imgEl.naturalWidth || 0;
    const h = imgEl.naturalHeight || 0;
    if (ARTIST_SEARCH_RESULTS[idx] && w > 0 && h > 0) {
        ARTIST_SEARCH_RESULTS[idx]._imageArea = w * h;
    }
    const badge = imgEl.parentElement?.querySelector("[data-dim-badge]");
    if (badge && w > 0 && h > 0) {
        badge.textContent = `${w}×${h}`;
        badge.classList.remove("hidden");
    }
    reorderArtistResultsByScoreAndSize();
}

function onArtistResultThumbError(cardEl, idx) {
    if (ARTIST_SEARCH_RESULTS[idx]) {
        ARTIST_SEARCH_RESULTS[idx].image_url = "";
        ARTIST_SEARCH_RESULTS[idx]._imageArea = 0;
    }
    if (cardEl) cardEl.remove();
}

function renderArtistSearchResults() {
    const list = document.getElementById("artist-results-list");
    if (!list) return;

    const valid = ARTIST_SEARCH_RESULTS.filter(r => r.image_url);
    if (!valid.length) {
        list.innerHTML = `<p class="col-span-full text-xs text-slate-400 py-4 text-center">Aucune photo trouvée pour cette recherche.</p>`;
        return;
    }

    list.innerHTML = ARTIST_SEARCH_RESULTS.map((r, idx) => {
        if (!r.image_url) return "";
        const isSelected = ARTIST_SELECTED_URL === r.image_url && !ARTIST_UPLOADED_FILE && !ARTIST_REMOVE_PHOTO;
        return `
        <div data-artist-idx="${idx}" onclick="selectArtistImageResult(${idx})"
            class="card-sub rounded-xl p-2 cursor-pointer transition space-y-1.5 flex flex-col justify-between ${isSelected ? 'border-blue-500 ring-2 ring-blue-500/40 bg-blue-950/20' : 'hover:border-slate-600'}">
            <div class="relative aspect-square w-full rounded-lg overflow-hidden bg-slate-900 border border-slate-800">
                <img loading="lazy" src="${escapeHtml(r.image_url)}"
                    onerror="onArtistResultThumbError(this.closest('.card-sub'), ${idx})"
                    onload="onArtistResultThumbLoad(this, ${idx})"
                    class="w-full h-full object-contain" alt="${escapeHtml(r.name)}">
                <span class="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-bold ${r.score >= 85 ? 'text-emerald-400' : 'text-amber-400'}">
                    ${r.score}%
                </span>
                <span data-dim-badge class="hidden absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/80 border border-white/15 text-[10px] font-mono text-blue-300"></span>
                ${isSelected ? `<span class="absolute top-1 right-1 px-1.5 py-0.5 rounded bg-blue-600 text-white text-[10px] font-semibold flex items-center gap-0.5"><i data-lucide="check" class="w-3 h-3"></i></span>` : ""}
            </div>
            <div class="min-w-0 px-0.5">
                <div class="text-xs font-semibold text-white truncate">${escapeHtml(r.name)}</div>
                <div class="text-[10px] text-slate-400 truncate">${escapeHtml(r.provider)}${r.subtitle ? ` • ${escapeHtml(r.subtitle)}` : ""}</div>
            </div>
        </div>`;
    }).join("");
    lucide.createIcons();
}

function selectArtistImageResult(idx) {
    if (typeof isArtistReadonly === "function" && isArtistReadonly(ARTIST_MODAL_NAME)) return;

    const r = ARTIST_SEARCH_RESULTS[idx];
    if (!r || !r.image_url) return;

    ARTIST_SELECTED_URL = r.image_url;
    ARTIST_UPLOADED_FILE = null;
    ARTIST_REMOVE_PHOTO = false;

    const candidateUrl = r.image_url;
    const probe = new Image();
    probe.onload = () => {
        if (ARTIST_SELECTED_URL === candidateUrl) {
            setArtistModalImagePreview({
                imgSrc: candidateUrl,
                badgeText: probe.naturalWidth ? `${probe.naturalWidth}×${probe.naturalHeight}` : "",
                badgeColor: "text-emerald-300",
            });
        }
    };
    probe.onerror = () => {
        setArtistModalImagePreview({ imgSrc: candidateUrl });
    };
    probe.src = candidateUrl;
    renderArtistSearchResults();
}

function isArtistReadonly(artistName) {
    if (!artistName || typeof isTrackReadonly !== "function") return false;
    const tracks = Array.isArray(ALL_TRACKS) ? ALL_TRACKS : [];
    const needle = String(artistName).trim().toLowerCase();
    const matched = tracks.filter(tr => {
        const a = String(tr.album_artist || tr.artist || "").trim().toLowerCase();
        const art = String(tr.artist || "").trim().toLowerCase();
        return a === needle || art === needle;
    });
    return matched.length > 0 && matched.every(tr => isTrackReadonly(tr));
}

function syncArtistReadonlySaveButton(isReadonly) {
    const btn = document.getElementById("btn-save-artist-photo");
    if (!btn) return;
    const labelText = isReadonly
        ? (typeof t === "function" ? t("Lecture seule") : "Lecture seule")
        : (typeof t === "function" ? t("Enregistrer folder.jpg") : "Enregistrer folder.jpg");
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

function syncArtistDestructiveReadonlyButton(isReadonly) {
    const btn = document.getElementById("btn-remove-artist-photo");
    if (!btn) return;
    const roText = typeof t === "function" ? t("Lecture seule") : "Lecture seule";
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
        const _am = document.getElementById("artist-modal"); if (typeof renderIcons === "function") renderIcons(_am); else if (typeof lucide !== "undefined" && lucide.createIcons) lucide.createIcons();
    }
}
function syncFullArtistModalReadonly(isReadonly) {
    const ro = Boolean(isReadonly);
    const roText = typeof t === "function" ? t("Lecture seule") : "Lecture seule";
    const modal = document.getElementById("artist-modal");
    if (modal) {
        modal.querySelectorAll("input, textarea, select").forEach(el => {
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
    const remBtn = document.getElementById("btn-remove-artist-photo");
    if (remBtn) {
        if (!remBtn.dataset.origHtml) remBtn.dataset.origHtml = remBtn.innerHTML;
        remBtn.disabled = ro;
        remBtn.setAttribute("aria-disabled", ro ? "true" : "false");
        remBtn.classList.toggle("opacity-50", ro);
        remBtn.classList.toggle("cursor-not-allowed", ro);
        remBtn.classList.toggle("pointer-events-none", ro);
        if (ro) {
            remBtn.title = roText;
            const span = remBtn.querySelector("span");
            if (span) span.textContent = roText;
        } else {
            remBtn.removeAttribute("title");
            if (remBtn.dataset.origHtml) remBtn.innerHTML = remBtn.dataset.origHtml;
            const _am = document.getElementById("artist-modal"); if (typeof renderIcons === "function") renderIcons(_am); else if (typeof lucide !== "undefined" && lucide.createIcons) lucide.createIcons();
        }
    }
}

function lockArtistReadonlyControls(ro) {
    const roText = typeof t === "function" ? t("Lecture seule") : "Lecture seule";
    const modal = document.getElementById("artist-modal");
    if (!modal) return;

    modal.querySelectorAll("input, textarea, select").forEach(el => {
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

    modal.querySelectorAll("button").forEach(btn => {
        const onclickAttr = btn.getAttribute("onclick") || "";
        if (btn.id === "btn-close-artist-modal" || btn.id === "btn-cancel-artist-modal" || onclickAttr.includes("closeArtistModal") || onclickAttr.includes("filterTracksFromArtistModal")) {
            btn.disabled = false;
            btn.removeAttribute("aria-disabled");
            btn.classList.remove("opacity-50", "cursor-not-allowed", "pointer-events-none");
            return;
        }
        const h = onclickAttr + " " + (btn.id || "");
        if (h.includes("searchArtistImages") || h.includes("searchArtistDiscography")) return;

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
            const _am = document.getElementById("artist-modal"); if (typeof renderIcons === "function") renderIcons(_am); else if (typeof lucide !== "undefined" && lucide.createIcons) lucide.createIcons();
        }
    });

    modal.querySelectorAll('[id*="results"], [id*="candidates"], [id*="images"]').forEach(box => {
        if (box.id && !box.id.startsWith("btn-") && box.id !== "artist-modal-albums") {
            box.classList.toggle("opacity-45", ro);
            box.classList.toggle("pointer-events-none", ro);
            box.setAttribute("aria-disabled", ro ? "true" : "false");
        }
    });
}

async function saveArtistModalPhoto() {
    if (!ARTIST_MODAL_NAME) return;
    if (isArtistReadonly(ARTIST_MODAL_NAME)) {
        syncArtistReadonlySaveButton(true);
        return;
    }

    if (!ARTIST_REMOVE_PHOTO && !ARTIST_UPLOADED_FILE && !ARTIST_SELECTED_URL) {
        closeArtistModal();
        return;
    }

    const formData = new FormData();
    formData.append("artist", ARTIST_MODAL_NAME);
    if (ARTIST_REMOVE_PHOTO) {
        formData.append("remove_photo", "true");
    } else if (ARTIST_UPLOADED_FILE) {
        formData.append("photo_file", ARTIST_UPLOADED_FILE);
    } else if (ARTIST_SELECTED_URL) {
        formData.append("photo_url", ARTIST_SELECTED_URL);
    }

    setButtonLoading("btn-save-artist-photo", true, "Enregistrement...");
    let res;
    try {
        res = await apiFetch("/api/artists/photo", {
            method: "POST",
            body: formData,
        });
    } finally {
        setButtonLoading("btn-save-artist-photo", false);
    }

    if (res.ok) {
        const info = await res.json();
        COVER_CACHE_TS = Date.now();
        ARTIST_PHOTOS_MAP[ARTIST_MODAL_NAME] = info;
        closeArtistModal();
        renderLibrary();
        if (info.has_photo) {
            showInfoToast(`Photo enregistrée pour ${ARTIST_MODAL_NAME}`, `Fichier ${info.filename} prêt pour Jellyfin.`);
        } else {
            showInfoToast(`Photo supprimée pour ${ARTIST_MODAL_NAME}`, "Fichier folder.jpg retiré du dossier artiste.");
        }
    } else {
        const err = await res.json().catch(() => ({}));
        await showAlertModal({ title: "Erreur d'enregistrement", message: `Erreur lors de l'enregistrement de la photo : ${err.detail || res.statusText}`, rawMessage: true, variant: "danger" });
    }
}

async function loadArtistLocalAlbums(artistName) {
    const albumsBox = document.getElementById("artist-modal-albums");
    if (!albumsBox || !artistName) return;
    try {
        const res = await apiFetch(`/api/artists/albums?artist=${encodeURIComponent(artistName)}`);
        if (!res.ok || ARTIST_MODAL_NAME !== artistName) return;
        ARTIST_LOCAL_ALBUMS = await res.json();
        albumsBox.innerHTML = ARTIST_LOCAL_ALBUMS.length
            ? ARTIST_LOCAL_ALBUMS.map((item, idx) => {
                const covHtml = item.cover_track_id
                    ? `<img loading="lazy" src="${escapeHtml(buildTrackCoverUrl(item.cover_track_id, item.cover_hash || "", true))}" class="w-11 h-11 rounded-lg object-cover border border-slate-700 shrink-0" alt="">`
                    : `<div class="w-11 h-11 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center text-slate-600 shrink-0"><i data-lucide="disc" class="w-4 h-4"></i></div>`;
                const sub = [item.year, item.track_count ? `${item.track_count} piste${item.track_count > 1 ? "s" : ""}` : ""].filter(Boolean).join(" • ");
                return `
                <button type="button" onclick="openAlbumFromArtistModal({ album: ARTIST_LOCAL_ALBUMS[${idx}].album, artist: ARTIST_MODAL_NAME })"
                    class="flex items-center gap-2.5 p-1.5 rounded-xl bg-[#0b1120] hover:bg-slate-800/80 border border-slate-800 hover:border-blue-500/40 text-left transition min-w-0">
                    ${covHtml}
                    <div class="min-w-0 flex-1">
                        <div class="text-xs font-medium text-slate-200 truncate" title="${escapeHtml(item.album)}">${escapeHtml(item.album)}</div>
                        ${sub ? `<div class="text-[10px] text-slate-400 truncate">${escapeHtml(sub)}</div>` : ""}
                    </div>
                </button>`;
            }).join("")
            : `<span class="col-span-full text-xs text-slate-500 italic">Aucun album renseigné</span>`;
        renderIcons(albumsBox);
    } catch (_) {
        albumsBox.innerHTML = `<span class="col-span-full text-xs text-slate-500 italic">Impossible de charger les albums</span>`;
    }
}

async function searchArtistDiscography() {
    const query = (document.getElementById("artist-modal-query")?.value || ARTIST_MODAL_NAME || "").trim();
    if (!query) return;

    const box = document.getElementById("artist-discography-box");
    const list = document.getElementById("artist-discography-list");
    const countEl = document.getElementById("artist-discography-count");
    if (!box || !list) return;

    const targetArtist = ARTIST_MODAL_NAME;
    box.classList.remove("hidden");
    list.innerHTML = `<div class="col-span-full py-6 flex items-center justify-center gap-2 text-xs text-emerald-400">${SPINNER_SVG} <span>Recherche des albums et singles sur Deezer & iTunes...</span></div>`;
    setButtonLoading("btn-search-artist-discography", true, "Recherche...");

    try {
        const res = await apiFetch(`/api/artists/discography?artist=${encodeURIComponent(query)}`);
        if (ARTIST_MODAL_NAME !== targetArtist || document.getElementById("artist-modal")?.classList.contains("hidden")) return;
        ARTIST_DISCOGRAPHY_RESULTS = res.ok ? await res.json() : [];
        if (countEl) countEl.textContent = `${ARTIST_DISCOGRAPHY_RESULTS.length} ${ARTIST_DISCOGRAPHY_RESULTS.length > 1 ? "sorties" : "sortie"} — Cliquer pour ouvrir`;
        renderArtistDiscographyResults();
    } finally {
        if (ARTIST_MODAL_NAME === targetArtist) setButtonLoading("btn-search-artist-discography", false);
    }
}

function renderArtistDiscographyResults() {
    const list = document.getElementById("artist-discography-list");
    if (!list) return;

    if (!ARTIST_DISCOGRAPHY_RESULTS.length) {
        list.innerHTML = `<p class="col-span-full text-xs text-slate-400 py-4 text-center">Aucun album ou single trouvé pour cet artiste.</p>`;
        return;
    }

    const localAlbumKeys = new Set(ARTIST_LOCAL_ALBUMS.map(a => normalizeSearchText(a.album)));
    const typeLabels = { album: "Album", ep: "EP", single: "Single", compile: "Compil" };

    list.innerHTML = ARTIST_DISCOGRAPHY_RESULTS.map((r, idx) => {
        const isOwned = localAlbumKeys.has(normalizeSearchText(r.album));
        const typeLbl = typeLabels[r.record_type] || "Album";
        const statusBadge = isOwned
            ? `<span class="absolute top-1 right-1 px-1.5 py-0.5 rounded bg-emerald-600/90 text-white text-[10px] font-semibold">Présent</span>`
            : `<span class="absolute top-1 right-1 px-1.5 py-0.5 rounded bg-slate-900/85 border border-cyan-500/40 text-cyan-300 text-[10px] font-semibold">Ajouter</span>`;
        const metaParts = [r.year, r.track_count ? `${r.track_count} pistes` : "", r.provider].filter(Boolean).join(" • ");

        return `
        <div onclick="openDiscographyRelease(${idx})"
            class="card-sub rounded-xl p-2 cursor-pointer transition space-y-1.5 flex flex-col justify-between ${isOwned ? 'border-emerald-500/35 hover:border-emerald-400' : 'hover:border-cyan-500/50'}">
            <div class="relative aspect-square w-full rounded-lg overflow-hidden bg-slate-900 border border-slate-800 flex items-center justify-center">
                ${r.cover_url
                    ? `<img loading="lazy" src="${escapeHtml(r.cover_url)}" class="w-full h-full object-cover" alt="${escapeHtml(r.album)}">`
                    : `<i data-lucide="disc" class="w-8 h-8 text-slate-600"></i>`}
                <span class="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-semibold text-slate-200">${typeLbl}</span>
                ${statusBadge}
            </div>
            <div class="min-w-0 px-0.5">
                <div class="text-xs font-semibold text-white truncate" title="${escapeHtml(r.album)}">${escapeHtml(r.album)}</div>
                <div class="text-[10px] text-slate-400 truncate">${escapeHtml(metaParts)}</div>
            </div>
        </div>`;
    }).join("");
    renderIcons(list);
}

function openDiscographyRelease(idx) {
    if (typeof isArtistReadonly === "function" && isArtistReadonly(ARTIST_MODAL_NAME)) return;

    const r = ARTIST_DISCOGRAPHY_RESULTS[idx];
    if (!r) return;
    openAlbumFromArtistModal(r);
}

async function openAlbumFromArtistModal(release) {
    if (typeof isArtistReadonly === "function" && isArtistReadonly(ARTIST_MODAL_NAME)) return;

    const albumName = (release?.album || "").trim();
    const artistName = (ARTIST_MODAL_NAME || release?.album_artist || release?.artist || "").trim();
    if (!albumName) return;

    const normAlb = normalizeSearchText(albumName);
    const normArt = normalizeSearchText(artistName);
    const matchedLocalAlbum = ARTIST_LOCAL_ALBUMS.find(a => normalizeSearchText(a.album) === normAlb);
    const rawLocalTracks = (matchedLocalAlbum && Array.isArray(matchedLocalAlbum.tracks) && matchedLocalAlbum.tracks.length)
        ? matchedLocalAlbum.tracks
        : (ALL_TRACKS || []).filter(t => {
            if (normalizeSearchText(t.album || "") !== normAlb) return false;
            if (!normArt) return true;
            return (
                normalizeSearchText(t.album_artist || "") === normArt ||
                normalizeSearchText(t.artist || "") === normArt
            );
        });
    const localTracks = [...rawLocalTracks].sort((a, b) => {
        const na = parseTrackNumInt(a.track_number) ?? 9999;
        const nb = parseTrackNumInt(b.track_number) ?? 9999;
        if (na !== nb) return na - nb;
        return (a.filename || "").localeCompare(b.filename || "", "fr", { numeric: true, sensitivity: "base" });
    });

    closeArtistModal();
    if (typeof TAG_MODAL_OPEN_SEQ !== "undefined") TAG_MODAL_OPEN_SEQ++;
    if (typeof resetTagModalFullState === "function") resetTagModalFullState(true);
    setModalMode("album");

    const headerTitle = document.getElementById("modal-header-title");
    if (headerTitle) {
        headerTitle.textContent = localTracks.length
            ? `Édition d'album (${localTracks.length} piste${localTracks.length > 1 ? "s" : ""})`
            : `Nouvel album — ${albumName}`;
    }
    document.getElementById("modal-header-filter-badge")?.classList.add("hidden");

    ALBUM_MODAL_TRACK_IDS = localTracks.map(t => t.id);
    CURRENT_ALBUM_GROUP_ID = `alb_${Date.now()}`;
    ALBUM_SELECTED_COVER_TRACK_ID = null;
    ALBUM_UPLOADED_COVER_FILE = null;
    ALBUM_COVER_VARIANTS = [];

    if (localTracks.length > 0) {
        initAlbumDraftTracks(localTracks);
    } else {
        ALBUM_DRAFT_TRACKS = [];
    }

    document.getElementById("modal-track-id").value = localTracks[0]?.id || "";
    document.getElementById("modal-inherit-cover-track-id").value = "";
    document.getElementById("modal-remove-cover").value = "0";

    const fpEl = document.getElementById("modal-filepath");
    if (fpEl) {
        fpEl.textContent = localTracks.length
            ? (localTracks[0].filepath ? localTracks[0].filepath.split("/").slice(0, -1).join("/") : `${artistName} / ${albumName}`)
            : `Album non présent — choisis une tracklist puis télécharge les pistes`;
        fpEl.title = fpEl.textContent;
    }

    const titleEl = document.getElementById("modal-title");
    const artistEl = document.getElementById("modal-artist");
    const albumArtistEl = document.getElementById("modal-album-artist");
    const albumEl = document.getElementById("modal-album");
    const trackNumEl = document.getElementById("modal-track-num");
    const yearEl = document.getElementById("modal-year");
    const genreEl = document.getElementById("modal-genre");

    titleEl.value = "";
    trackNumEl.value = "";

    const distinctArtists = [...new Set(localTracks.map(t => (t.artist || "").trim()).filter(Boolean))];
    if (distinctArtists.length > 1) {
        setMultiArtistPill("artist", true);
        ALBUM_MODAL_INITIAL_ARTIST = "";
    } else {
        setMultiArtistPill("artist", false);
        artistEl.value = distinctArtists[0] || artistName;
        ALBUM_MODAL_INITIAL_ARTIST = artistEl.value;
    }

    setMultiArtistPill("album_artist", false);
    albumArtistEl.value = localTracks.find(t => t.album_artist)?.album_artist || artistName;
    ALBUM_MODAL_INITIAL_ALBUM_ARTIST = albumArtistEl.value;

    albumEl.value = albumName;
    ALBUM_MODAL_INITIAL_ALBUM = albumName;

    const firstYear = localTracks.find(t => t.year && t.year !== "0000")?.year || release?.year || "";
    yearEl.value = firstYear;
    ALBUM_MODAL_INITIAL_YEAR = firstYear;

    const firstGenre = localTracks.find(t => t.genre)?.genre || release?.genre || "";
    genreEl.value = firstGenre;
    ALBUM_MODAL_INITIAL_GENRE = firstGenre;

    const localWithCover = localTracks.find(t => t.has_cover);
    if (localWithCover) {
        ALBUM_COVER_VARIANTS = [{
            key: localWithCover.cover_hash || `id_${localWithCover.id}`,
            sampleTrackId: localWithCover.id,
            dimensions: localWithCover.cover_dimensions || "",
            area: parseDimArea(localWithCover.cover_dimensions || ""),
            count: localTracks.filter(t => t.has_cover).length,
        }];
        document.getElementById("modal-cover-url").value = "";
        setModalCoverImageState({
            imgSrc: buildTrackCoverUrl(localWithCover.id, localWithCover.cover_hash || ""),
            badgeText: formatDimensions(localWithCover.cover_dimensions),
            badgeColor: "text-blue-300",
            onClickAttr: `onclick="event.stopPropagation(); openCoverLightbox(${localWithCover.id})"`,
        });
    } else if (release?.cover_url) {
        document.getElementById("modal-cover-url").value = release.cover_url;
        setModalCoverImageState({
            imgSrc: release.cover_url,
            badgeText: release.provider || "En ligne",
            badgeColor: "text-emerald-300",
            titleAttr: "Pochette proposée depuis la discographie",
        });
    } else {
        document.getElementById("modal-cover-url").value = "";
        setModalCoverEmptyState();
    }

    renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS);
    document.getElementById("tag-modal").classList.remove("hidden");
    lucide.createIcons();

    if (localTracks.length === 0 && typeof searchAlbumTracklistProviders === "function") {
        await searchAlbumTracklistProviders();
    }
}

function initArtistDropzone() {
    const preview = document.getElementById("artist-modal-preview");
    const modal = document.getElementById("artist-modal");
    if (!preview) return;

    let dragDepth = 0;

    if (modal) {
        modal.addEventListener("dragover", (e) => e.preventDefault());
        modal.addEventListener("drop", (e) => e.preventDefault());
    }

    preview.addEventListener("click", () => {
        if (preview.dataset.hasImage !== "1") {
            document.getElementById("artist-modal-file")?.click();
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

    preview.addEventListener("drop", (e) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepth = 0;
        preview.classList.remove("ring-2", "ring-blue-500", "border-blue-400", "bg-blue-950/30");
        const file = e.dataTransfer?.files?.[0];
        if (file) {
            handleArtistDroppedOrPickedFile(file);
        }
    });
}