// --- YOUTUBE MUSIC (COOKIES, APERÇU, DIRECT, PLAYLISTS) & ACOUSTID ---

let YTDLP_RESULTS = [];
let YTDLP_HAS_COOKIES = false;
let ACOUSTID_ENABLED = false;
let YTDLP_PREVIEW_PLAYER = new Audio();
let YTDLP_PREVIEW_ID = null;
let STAGED_YTDLP_AUDIO = null; // { staged_id, video_id, duration, bitrate, codec, filesize, title }

let DIRECT_SEARCH_RESULTS = [];
let DIRECT_ACTIVE_JOB = null; // { id, label, urlOrId, status, stepText, errorText, trackId, filepath }
let PENDING_DIRECT_DOWNLOAD = null; // { jobId, videoId, completed, savedEarly, overrides }
const DIRECT_COMPLETED_VIDEO_IDS = new Set();

function setDirectDownloadModalActionStates(locked) {
    const fpBtn = document.getElementById("btn-search-fingerprint");
    const dlBtn = document.getElementById("btn-search-ytdlp");
    const delBtn = document.getElementById("btn-modal-delete");
    const bpmBtn = document.getElementById("btn-compute-bpm");

    if (bpmBtn) {
        bpmBtn.disabled = Boolean(locked);
        bpmBtn.classList.toggle("opacity-45", Boolean(locked));
        bpmBtn.classList.toggle("pointer-events-none", Boolean(locked));
        bpmBtn.title = locked
            ? "Indisponible pendant le téléchargement audio"
            : "Calculer / recalculer le BPM depuis l'audio";
    }

    if (fpBtn) {
        if (locked) {
            fpBtn.disabled = true;
            fpBtn.classList.add("opacity-45", "cursor-not-allowed", "pointer-events-none");
            fpBtn.title = "Indisponible pendant le téléchargement audio";
        } else {
            fpBtn.classList.remove("pointer-events-none");
            updateAcoustIdModalButton();
        }
    }

    if (dlBtn) {
        dlBtn.classList.toggle("hidden", Boolean(locked));
        dlBtn.disabled = Boolean(locked);
    }

    if (delBtn) {
        delBtn.disabled = Boolean(locked);
        delBtn.classList.toggle("opacity-45", Boolean(locked));
        delBtn.classList.toggle("cursor-not-allowed", Boolean(locked));
        delBtn.classList.toggle("pointer-events-none", Boolean(locked));
        delBtn.title = locked ? "Indisponible pendant le téléchargement audio" : "";
    }
}

function updateAcoustIdModalButton() {
    const btn = document.getElementById("btn-search-fingerprint");
    if (!btn) return;
    const modalTrackId = document.getElementById("modal-track-id")?.value;
    if (!modalTrackId && PENDING_DIRECT_DOWNLOAD && !PENDING_DIRECT_DOWNLOAD.completed) {
        btn.disabled = true;
        btn.classList.add("opacity-45", "cursor-not-allowed", "pointer-events-none");
        btn.title = "Indisponible pendant le téléchargement audio";
        return;
    }
    btn.classList.remove("pointer-events-none");
    btn.disabled = !ACOUSTID_ENABLED;
    btn.classList.toggle("opacity-45", !ACOUSTID_ENABLED);
    btn.classList.toggle("cursor-not-allowed", !ACOUSTID_ENABLED);
    btn.title = ACOUSTID_ENABLED
        ? "Identifier via l'empreinte audio AcoustID"
        : "Clé API AcoustID manquante ou désactivée (Outils & Doublons)";
}

function initDualAudioPlayersSync() {
    const origPlayer = document.getElementById("modal-audio-player");
    const stagedPlayer = document.getElementById("modal-staged-audio-player");
    if (origPlayer && !origPlayer.dataset.syncBound) {
        origPlayer.dataset.syncBound = "1";
        origPlayer.addEventListener("play", () => {
            if (stagedPlayer && !stagedPlayer.paused) stagedPlayer.pause();
            stopYtdlpPreview();
        });
    }
    if (stagedPlayer && !stagedPlayer.dataset.syncBound) {
        stagedPlayer.dataset.syncBound = "1";
        stagedPlayer.addEventListener("play", () => {
            if (origPlayer && !origPlayer.paused) origPlayer.pause();
            stopYtdlpPreview();
        });
    }
}

async function clearStagedAudio(deleteRemote = true) {
    const prev = STAGED_YTDLP_AUDIO;
    STAGED_YTDLP_AUDIO = null;

    const prevActiveJob = ACTIVE_STAGE_JOB_ID;
    if (deleteRemote && prevActiveJob?.jobId) {
        ACTIVE_STAGE_JOB_ID = null;
        if (prevActiveJob.btnEl?.isConnected) {
            setButtonLoading(prevActiveJob.btnEl, false);
        }
        apiFetch(`/api/ytdlp/queue/stage/${encodeURIComponent(prevActiveJob.jobId)}`, {
            method: "DELETE",
            keepalive: true,
        }).catch(() => {});
    }

    const stagedPlayer = document.getElementById("modal-staged-audio-player");
    if (stagedPlayer) {
        stagedPlayer.pause();
        stagedPlayer.removeAttribute("src");
        stagedPlayer.load();
    }
    const stagedMetaEl = document.getElementById("modal-staged-audio-meta");
    if (stagedMetaEl) stagedMetaEl.innerHTML = "";
    document.getElementById("modal-staged-audio-row")?.classList.add("hidden");
    document.getElementById("modal-orig-audio-badge")?.classList.add("hidden");

    const curTrackId = Number(document.getElementById("modal-track-id")?.value || 0);
    if (MODAL_MODE === "track" && curTrackId > 0 && YTDLP_RESULTS.length > 0 && typeof isModalSearchViewActive === "function" && isModalSearchViewActive("ytdlp")) {
        const localTrack = typeof findLocalTrackById === "function"
            ? findLocalTrackById(curTrackId)
            : ALL_TRACKS.find(x => x.id === curTrackId);
        renderYtdlpResults(YTDLP_RESULTS, localTrack);
    }

    if (deleteRemote && prev?.staged_id) {
        try {
            await apiFetch(`/api/ytdlp/stage/${encodeURIComponent(prev.staged_id)}`, {
                method: "DELETE",
                keepalive: true,
            });
        } catch (_) {}
    }
}

window.addEventListener("pagehide", () => {
    if (STAGED_YTDLP_AUDIO?.staged_id && TOKEN) {
        fetch(`/api/ytdlp/stage/${encodeURIComponent(STAGED_YTDLP_AUDIO.staged_id)}`, {
            method: "DELETE",
            headers: { "Authorization": `Bearer ${TOKEN}` },
            keepalive: true,
        }).catch(() => {});
    }
});

function updateYtdlpCookiesBadge() {
    const isInvalid = Boolean(window.YTDLP_COOKIES_INVALID);
    const reason = window.YTDLP_COOKIES_REASON || "Cookies YouTube Music expirés ou invalides";
    const starEl = document.getElementById("ytdlp-cookies-star");
    const btnEl = document.getElementById("btn-search-ytdlp");
    if (starEl) {
        starEl.classList.toggle("hidden", !YTDLP_HAS_COOKIES);
    }
    if (btnEl) {
        btnEl.title = isInvalid
            ? "Attention : cookies.txt expiré ou invalide (mode anonyme actif)"
            : (YTDLP_HAS_COOKIES ? "Fichier cookies.txt détecté" : "");
    }
    for (const dotId of ["nav-tools-alert-dot", "m-nav-tools-alert-dot"]) {
        const dotEl = document.getElementById(dotId);
        if (dotEl) {
            dotEl.classList.toggle("hidden", !isInvalid);
            dotEl.title = isInvalid ? reason : "";
        }
    }
    const cardEl = document.getElementById("ytdlp-cookies-card");
    if (cardEl) {
        cardEl.classList.toggle("cookies-card-invalid", isInvalid);
    }
}

YTDLP_PREVIEW_PLAYER.addEventListener("ended", () => {
    YTDLP_PREVIEW_ID = null;
    updateYtdlpPreviewButtons();
});

function stopYtdlpPreview() {
    YTDLP_PREVIEW_PLAYER.pause();
    YTDLP_PREVIEW_PLAYER.removeAttribute("src");
    YTDLP_PREVIEW_ID = null;
    updateYtdlpPreviewButtons();
}

function updateYtdlpPreviewButtons() {
    document.querySelectorAll("[data-ytdlp-play-id]").forEach(btn => {
        const vid = btn.dataset.ytdlpPlayId;
        const isPlaying = vid === YTDLP_PREVIEW_ID;
        btn.innerHTML = isPlaying
            ? `<i data-lucide="square" class="w-3.5 h-3.5"></i> <span>Stop</span>`
            : `<i data-lucide="play" class="w-3.5 h-3.5"></i> <span>Écouter</span>`;
        btn.classList.toggle("bg-emerald-600", isPlaying);
        btn.classList.toggle("text-white", isPlaying);
        btn.classList.toggle("bg-slate-800", !isPlaying);
        btn.classList.toggle("text-slate-300", !isPlaying);
    });
    lucide.createIcons();
}

function toggleYtdlpPreview(videoId) {
    if (!videoId) return;
    if (YTDLP_PREVIEW_ID === videoId) {
        stopYtdlpPreview();
        return;
    }
    const localAudio = document.getElementById("modal-audio-player");
    if (localAudio) localAudio.pause();
    const stagedAudio = document.getElementById("modal-staged-audio-player");
    if (stagedAudio) stagedAudio.pause();
    stopDupAudio();

    YTDLP_PREVIEW_ID = videoId;
    YTDLP_PREVIEW_PLAYER.src = `/api/ytdlp/stream/${encodeURIComponent(videoId)}?token=${encodeURIComponent(TOKEN)}`;
    YTDLP_PREVIEW_PLAYER.play().catch(() => {
        YTDLP_PREVIEW_ID = null;
        updateYtdlpPreviewButtons();
    });
    updateYtdlpPreviewButtons();
}

function toggleCookiesHelp() {
    const box = document.getElementById("ytdlp-cookies-help");
    if (!box) return;
    box.classList.toggle("hidden");
    lucide.createIcons();
}

async function copyHelperUrl(text, btnEl) {
    let copied = false;
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            copied = true;
        }
    } catch (_) {}

    if (!copied) {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        try {
            copied = document.execCommand("copy");
        } catch (_) {}
        document.body.removeChild(ta);
    }

    if (btnEl && copied) {
        const origHtml = btnEl.innerHTML;
        btnEl.innerHTML = `<i data-lucide="check" class="w-3.5 h-3.5 text-emerald-400"></i> <span class="text-emerald-300">Copié !</span>`;
        lucide.createIcons();
        setTimeout(() => {
            btnEl.innerHTML = origHtml;
            lucide.createIcons();
        }, 1600);
    } else if (copied) {
        showInfoToast("Adresse copiée", text);
    }
}

function renderYtdlpCookiesStatus(info) {
    const badgeEl = document.getElementById("ytdlp-cookies-status-badge");
    const detailEl = document.getElementById("ytdlp-cookies-status-detail");
    const delBtn = document.getElementById("btn-delete-ytdlp-cookies");
    const retryBtn = document.getElementById("btn-retry-ytdlp-cookies");
    const isValid = Boolean(info && info.valid);
    const hasFile = Boolean(info && info.path);

    YTDLP_HAS_COOKIES = isValid;
    window.YTDLP_COOKIES_INVALID = Boolean(hasFile && !isValid);
    window.YTDLP_COOKIES_REASON = (hasFile && !isValid) ? (info.reason || "Fichier cookies.txt invalide ou expiré.") : "";
    updateYtdlpCookiesBadge();

    if (!badgeEl || !detailEl) return;

    if (retryBtn) {
        retryBtn.classList.toggle("hidden", !hasFile);
    }

    if (isValid) {
        const isPremium = Boolean(info.is_premium);
        const maxBr = Number(info.max_bitrate) || 0;
        if (info.session_verified) {
            if (isPremium) {
                badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30";
                badgeEl.textContent = `Premium (${maxBr || 256}k)`;
                detailEl.textContent = `Compte YouTube Music Premium vérifié • Débit max : ${maxBr || 256} kbps AAC`;
                detailEl.className = "text-[11px] text-emerald-400/90 whitespace-normal break-words leading-relaxed mt-0.5";
            } else {
                badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30";
                badgeEl.textContent = `Compte gratuit (${maxBr || 128}k)`;
                detailEl.textContent = `Session valide mais compte sans abonnement Premium (plafonné à ${maxBr || 128} kbps)`;
                detailEl.className = "text-[11px] text-amber-300/90 whitespace-normal break-words leading-relaxed mt-0.5";
            }
        } else {
            badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30";
            badgeEl.textContent = "Valide";
            detailEl.textContent = info.valid_count ? `${info.valid_count} ${info.valid_count > 1 ? "cookies actifs" : "cookie actif"}` : "Session YouTube Music active";
            detailEl.className = "text-[11px] text-emerald-400/90 whitespace-normal break-words leading-relaxed mt-0.5";
        }
        if (delBtn) delBtn.classList.remove("hidden");
    } else if (hasFile) {
        const rLow = String(info.reason || "").toLowerCase();
        const isRevokedOrExpired = rLow.includes("expir") || rLow.includes("révoqu") || rLow.includes("revoqu") || rLow.includes("rejet");
        badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40";
        badgeEl.textContent = isRevokedOrExpired ? "Expiré / Révoqué" : "Invalide";
        detailEl.textContent = info.reason || "Fichier cookies.txt invalide ou expiré.";
        detailEl.title = detailEl.textContent;
        detailEl.className = "text-[11px] text-rose-300/90 whitespace-normal break-words leading-relaxed mt-0.5";
        if (delBtn) delBtn.classList.remove("hidden");
    } else {
        badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-800 text-slate-400 border border-slate-700";
        badgeEl.textContent = "Absent";
        detailEl.textContent = "Aucun fichier cookies.txt configuré (mode anonyme actif).";
        detailEl.title = "";
        detailEl.className = "text-[11px] text-slate-400 whitespace-normal break-words leading-relaxed mt-0.5";
        if (delBtn) delBtn.classList.add("hidden");
    }
}

async function retryYtdlpCookiesTest() {
    const badgeEl = document.getElementById("ytdlp-cookies-status-badge");
    if (badgeEl) {
        badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-medium bg-blue-500/15 text-blue-300 border border-blue-500/30";
        badgeEl.textContent = "Test session YTM...";
    }
    setButtonLoading("btn-retry-ytdlp-cookies", true, "Test...");
    try {
        const res = await apiFetch("/api/ytdlp/cookies/test", { method: "POST" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast("Échec du test cookies.txt", data.detail || res.statusText);
            return;
        }
        renderYtdlpCookiesStatus(data);
        if (data.valid) {
            const tierTxt = data.is_premium
                ? `Compte Premium actif (${data.max_bitrate || 256} kbps AAC débloqué).`
                : `Compte gratuit détecté (plafonné à ${data.max_bitrate || 128} kbps).`;
            showInfoToast("Session YouTube Music valide", tierTxt);
        } else {
            showErrorToast("Échec session YouTube Music", data.reason || "Vérifie le fichier ou réessaie.");
        }
    } catch (e) {
        showErrorToast("Erreur réseau", e.message || "Impossible de tester la session YTM.");
    } finally {
        setButtonLoading("btn-retry-ytdlp-cookies", false);
    }
}

async function loadYtdlpCookiesStatus(liveTest = false) {
    try {
        const res = await apiFetch(`/api/ytdlp/cookies${liveTest ? "?live=true" : ""}`);
        if (res.ok) {
            const info = await res.json();
            renderYtdlpCookiesStatus(info);
        } else {
            renderYtdlpCookiesStatus({ valid: false, path: "", reason: `Erreur HTTP ${res.status}` });
        }
    } catch (_) {
        renderYtdlpCookiesStatus({ valid: false, path: "", reason: "Impossible de vérifier le statut" });
    }
}

async function uploadYtdlpCookiesFile() {
    const input = document.getElementById("ytdlp-cookies-file-input");
    if (!input || !input.files.length) return;
    const file = input.files[0];
    input.value = "";

    const badgeEl = document.getElementById("ytdlp-cookies-status-badge");
    if (badgeEl) {
        badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-medium bg-blue-500/15 text-blue-300 border border-blue-500/30";
        badgeEl.textContent = "Analyse...";
    }

    const formData = new FormData();
    formData.append("file", file, "cookies.txt");

    try {
        const res = await apiFetch("/api/ytdlp/cookies", {
            method: "POST",
            body: formData,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast("Échec de l'import cookies.txt", data.detail || res.statusText);
            await loadYtdlpCookiesStatus();
            return;
        }
        renderYtdlpCookiesStatus(data);
        if (data.valid) {
            const tierTxt = data.is_premium
                ? `Compte Premium actif (${data.max_bitrate || 256} kbps AAC débloqué).`
                : `Compte gratuit détecté (plafonné à ${data.max_bitrate || 128} kbps).`;
            showInfoToast("cookies.txt importé et valide", tierTxt);
        } else {
            showErrorToast("cookies.txt importé mais invalide", data.reason || "Vérifie le contenu du fichier.");
        }
    } catch (e) {
        showErrorToast("Erreur réseau", e.message || "Impossible d'envoyer le fichier.");
        await loadYtdlpCookiesStatus();
    }
}

async function deleteYtdlpCookiesFile() {
    if (!(await showConfirmModal({ title: "Supprimer cookies.txt", message: "Supprimer le fichier cookies.txt enregistré ?", confirmText: "Supprimer", variant: "danger" }))) return;
    try {
        const res = await apiFetch("/api/ytdlp/cookies", { method: "DELETE" });
        if (res.ok) {
            const info = await res.json();
            renderYtdlpCookiesStatus(info);
            showInfoToast("cookies.txt supprimé", "Retour au mode sans cookies.");
        }
    } catch (_) {}
}

function renderAcoustIdSettings(info) {
    const badgeEl = document.getElementById("acoustid-status-badge");
    const inputEl = document.getElementById("acoustid-api-key-input");
    const toggleEl = document.getElementById("acoustid-enabled-toggle");
    const delBtn = document.getElementById("btn-delete-acoustid");

    const hasKey = Boolean(info && info.has_key);
    const enabled = Boolean(info && info.enabled);
    ACOUSTID_ENABLED = enabled;
    updateAcoustIdModalButton();

    if (inputEl && typeof info?.api_key === "string") {
        inputEl.value = info.api_key;
    }
    if (toggleEl) {
        toggleEl.checked = enabled;
        toggleEl.disabled = !hasKey;
    }
    if (delBtn) {
        delBtn.classList.toggle("hidden", !hasKey || info?.source === "env");
    }
    if (!badgeEl) return;

    if (enabled) {
        badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30";
        badgeEl.textContent = info.source === "env" ? "Actif (env)" : "Activé";
    } else if (hasKey) {
        badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30";
        badgeEl.textContent = "Désactivé";
    } else {
        badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-800 text-slate-400 border border-slate-700";
        badgeEl.textContent = "Non configuré";
        document.getElementById("jellyfin-library-check-box")?.classList.add("hidden");
    }
}

function toggleAcoustIdKeyVisibility() {
    const inputEl = document.getElementById("acoustid-api-key-input");
    const eyeEl = document.getElementById("acoustid-eye-icon");
    if (!inputEl) return;
    const wasMasked = inputEl.classList.contains("masked-secret");
    inputEl.classList.toggle("masked-secret", !wasMasked);
    if (eyeEl) {
        eyeEl.setAttribute("data-lucide", wasMasked ? "eye-off" : "eye");
        renderIcons(eyeEl.parentElement);
    }
}

async function loadAcoustIdSettings() {
    loadJellyfinSettings();
    try {
        const res = await apiFetch("/api/settings/acoustid");
        if (res.ok) {
            renderAcoustIdSettings(await res.json());
        }
    } catch (_) {}
}

async function testAcoustIdSettings() {
    const apiKey = (document.getElementById("acoustid-api-key-input")?.value || "").trim();
    if (!apiKey) {
        showErrorToast("Clé AcoustID manquante", "Saisis une clé API avant de lancer le test.");
        return;
    }
    const badgeEl = document.getElementById("acoustid-status-badge");
    if (badgeEl) {
        badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-medium bg-blue-500/15 text-blue-300 border border-blue-500/30";
        badgeEl.textContent = "Vérification...";
    }
    setButtonLoading("btn-test-acoustid", true, "Test...");
    try {
        const res = await apiFetch("/api/settings/acoustid", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ api_key: apiKey, enabled: true, check_key: true }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast("Clé AcoustID invalide", data.detail || res.statusText);
            await loadAcoustIdSettings();
            return;
        }
        renderAcoustIdSettings(data);
        showInfoToast("Clé AcoustID valide", "Clé vérifiée auprès d'api.acoustid.org et activée.");
    } finally {
        setButtonLoading("btn-test-acoustid", false);
    }
}

async function saveAcoustIdSettings() {
    const apiKey = (document.getElementById("acoustid-api-key-input")?.value || "").trim();
    const toggleEl = document.getElementById("acoustid-enabled-toggle");
    const enabled = apiKey ? (toggleEl?.disabled ? true : Boolean(toggleEl?.checked)) : false;

    setButtonLoading("btn-save-acoustid", true, "Vérif...");
    try {
        const res = await apiFetch("/api/settings/acoustid", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ api_key: apiKey, enabled, check_key: Boolean(apiKey) }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast("Clé AcoustID refusée", data.detail || res.statusText);
            return;
        }
        renderAcoustIdSettings(data);
        showInfoToast(
            data.enabled ? "Clé AcoustID valide et activée" : "Configuration AcoustID enregistrée",
            data.has_key ? "Clé vérifiée et sauvegardée en base." : "Aucune clé active."
        );
    } finally {
        setButtonLoading("btn-save-acoustid", false);
    }
}

async function toggleAcoustIdEnabled(checked) {
    const apiKey = (document.getElementById("acoustid-api-key-input")?.value || "").trim();
    const toggleEl = document.getElementById("acoustid-enabled-toggle");
    if (!apiKey) return;
    try {
        const res = await apiFetch("/api/settings/acoustid", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ api_key: apiKey, enabled: Boolean(checked), check_key: Boolean(checked) }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            if (toggleEl) toggleEl.checked = false;
            showErrorToast("Activation refusée", data.detail || res.statusText);
            return;
        }
        renderAcoustIdSettings(data);
        showInfoToast(
            data.enabled ? "AcoustID activé" : "AcoustID désactivé",
            data.enabled ? "Clé validée : la recherche par empreinte audio est disponible." : "Le bouton Empreinte audio est désactivé."
        );
    } catch (_) {}
}

async function clearAcoustIdSettings() {
    if (!(await showConfirmModal({ title: "Supprimer la clé AcoustID", message: "Supprimer la clé API AcoustID enregistrée en base ?", confirmText: "Supprimer", variant: "danger" }))) return;
    try {
        const res = await apiFetch("/api/settings/acoustid", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ api_key: "", enabled: false }),
        });
        if (res.ok) {
            renderAcoustIdSettings(await res.json());
            showInfoToast("Clé AcoustID supprimée", "L'identification AcoustID est désactivée.");
        }
    } catch (_) {}
}

function renderJellyfinSettings(info, preserveInputs = false) {
    const badgeEl = document.getElementById("jellyfin-status-badge");
    const detailEl = document.getElementById("jellyfin-status-detail");
    const urlEl = document.getElementById("jellyfin-url-input");
    const keyEl = document.getElementById("jellyfin-api-key-input");
    const toggleEl = document.getElementById("jellyfin-enabled-toggle");
    const refreshBtn = document.getElementById("btn-refresh-jellyfin");
    const delBtn = document.getElementById("btn-delete-jellyfin");

    const hasConfig = Boolean(info && info.has_config);
    const enabled = Boolean(info && info.enabled);

    if (!preserveInputs) {
        if (urlEl && typeof info?.url === "string") urlEl.value = info.url;
        if (keyEl && typeof info?.api_key === "string") keyEl.value = info.api_key;
    }
    if (toggleEl) {
        toggleEl.checked = enabled;
        toggleEl.disabled = !hasConfig;
    }
    if (refreshBtn) refreshBtn.classList.toggle("hidden", !enabled);
    if (delBtn) delBtn.classList.toggle("hidden", !hasConfig || info?.source === "env");
    if (!badgeEl) return;

    if (enabled) {
        badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30";
        badgeEl.textContent = info.source === "env" ? "Actif (env)" : "Activé";
        if (detailEl && info.server_name) {
            detailEl.textContent = `Connecté à ${info.server_name} • Rafraîchissement automatique après scan / import.`;
        } else if (detailEl) {
            detailEl.textContent = "Synchronisation et réglages";
        }
    checkJellyfinLibraryConflicts(true);
    } else if (hasConfig) {
        badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30";
        badgeEl.textContent = "Désactivé";
        document.getElementById("jellyfin-library-check-box")?.classList.add("hidden");
    } else {
        badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-800 text-slate-400 border border-slate-700";
        badgeEl.textContent = "Non configuré";
        document.getElementById("jellyfin-library-check-box")?.classList.add("hidden");
    }
}

function toggleJellyfinKeyVisibility() {
    const inputEl = document.getElementById("jellyfin-api-key-input");
    const eyeEl = document.getElementById("jellyfin-eye-icon");
    if (!inputEl) return;
    const wasMasked = inputEl.classList.contains("masked-secret");
    inputEl.classList.toggle("masked-secret", !wasMasked);
    if (eyeEl) {
        eyeEl.setAttribute("data-lucide", wasMasked ? "eye-off" : "eye");
        renderIcons(eyeEl.parentElement);
    }
}

async function loadJellyfinSettings(preserveInputs = false) {
    try {
        const res = await apiFetch("/api/settings/jellyfin");
        if (res.ok) {
            renderJellyfinSettings(await res.json(), preserveInputs);
        }
    } catch (_) {}
}

async function testJellyfinSettings() {
    const url = (document.getElementById("jellyfin-url-input")?.value || "").trim();
    const apiKey = (document.getElementById("jellyfin-api-key-input")?.value || "").trim();
    if (!url || !apiKey) {
        showErrorToast("Paramètres Jellyfin incomplets", "Renseigne l'URL du serveur et la clé API Jellyfin.");
        return;
    }
    const badgeEl = document.getElementById("jellyfin-status-badge");
    if (badgeEl) {
        badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-medium bg-blue-500/15 text-blue-300 border border-blue-500/30";
        badgeEl.textContent = "Vérification...";
    }
    setButtonLoading("btn-test-jellyfin", true, "Test...");
    try {
        const res = await apiFetch("/api/settings/jellyfin", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url, api_key: apiKey, enabled: true, check_connection: true }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast("Connexion Jellyfin échouée", data.detail || res.statusText);
            await loadJellyfinSettings(true);
            return;
        }
        renderJellyfinSettings(data);
        showInfoToast("Connexion Jellyfin valide", data.server_name ? `Serveur ${data.server_name} joint et activé.` : "Serveur joint et activé.");
    } catch (e) {
        showErrorToast("Erreur réseau", e?.message || "Impossible de tester la connexion Jellyfin.");
        await loadJellyfinSettings(true);
    } finally {
        setButtonLoading("btn-test-jellyfin", false);
    }
}

async function saveJellyfinSettings() {
    const url = (document.getElementById("jellyfin-url-input")?.value || "").trim();
    const apiKey = (document.getElementById("jellyfin-api-key-input")?.value || "").trim();
    const toggleEl = document.getElementById("jellyfin-enabled-toggle");
    const hasBoth = Boolean(url && apiKey);
    const enabled = hasBoth ? (toggleEl?.disabled ? true : Boolean(toggleEl?.checked)) : false;

    setButtonLoading("btn-save-jellyfin", true, "Vérif...");
    try {
        const res = await apiFetch("/api/settings/jellyfin", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url, api_key: apiKey, enabled, check_connection: hasBoth }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast("Configuration Jellyfin refusée", data.detail || res.statusText);
            return;
        }
        renderJellyfinSettings(data);
        showInfoToast(
            data.enabled ? "Serveur Jellyfin connecté" : "Configuration Jellyfin enregistrée",
            data.server_name ? `Synchronisation automatique active avec ${data.server_name}.` : "Paramètres sauvegardés."
        );
    } finally {
        setButtonLoading("btn-save-jellyfin", false);
    }
}

async function toggleJellyfinEnabled(checked) {
    const url = (document.getElementById("jellyfin-url-input")?.value || "").trim();
    const apiKey = (document.getElementById("jellyfin-api-key-input")?.value || "").trim();
    const toggleEl = document.getElementById("jellyfin-enabled-toggle");
    if (!url || !apiKey) return;
    try {
        const res = await apiFetch("/api/settings/jellyfin", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url, api_key: apiKey, enabled: Boolean(checked), check_connection: Boolean(checked) }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            if (toggleEl) toggleEl.checked = false;
            showErrorToast("Activation Jellyfin refusée", data.detail || res.statusText);
            return;
        }
        renderJellyfinSettings(data);
    } catch (_) {}
}

async function manualRefreshJellyfin() {
    setButtonLoading("btn-refresh-jellyfin", true, "Envoi...");
    try {
        const res = await apiFetch("/api/settings/jellyfin/refresh", { method: "POST" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast("Échec du rafraîchissement Jellyfin", data.detail || res.statusText);
            return;
        }
        showInfoToast("Jellyfin notifié", data.message || "Rafraîchissement de la médiathèque lancé.");
    } finally {
        setButtonLoading("btn-refresh-jellyfin", false);
    }
}

function renderJellyfinLibraryCheck(data) {
    const box = document.getElementById("jellyfin-library-check-box");
    const summaryEl = document.getElementById("jellyfin-library-check-summary");
    const resolveBtn = document.getElementById("btn-resolve-jellyfin-library");
    const listEl = document.getElementById("jellyfin-library-conflicts-list");
    if (!box || !summaryEl || !listEl) return;

    box.classList.remove("hidden");
    const conflicts = Array.isArray(data?.conflicts) ? data.conflicts : [];
    const tips = Array.isArray(data?.tips) ? data.tips : [];
    const hasFixable = conflicts.some(c => c.fixable !== false);

    if (resolveBtn) {
        resolveBtn.classList.toggle("hidden", !hasFixable);
    }

    const nowTime = new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    summaryEl.textContent = `${data?.message || "Contrôle de la bibliothèque musicale Jellyfin"} (${nowTime})`;

    const tipsHtml = tips.map(t => `
        <div class="px-3 py-2 rounded-xl bg-sky-500/10 border border-sky-500/30 space-y-1">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="font-semibold text-sky-200 text-[11px] inline-flex items-center gap-1.5">
                    <i data-lucide="zap" class="w-3.5 h-3.5 text-sky-400 shrink-0"></i>
                    <span>${escapeHtml(t.label)} <span class="text-slate-400 font-normal">(${escapeHtml(t.library)})</span></span>
                </span>
                ${t.recommended ? `<span class="px-2 py-0.5 rounded bg-[#0b1120] border border-sky-500/30 font-mono text-[10px] text-sky-300">${escapeHtml(t.current || "")} → ${escapeHtml(t.recommended)}</span>` : ""}
            </div>
            <p class="text-[11px] text-slate-300/90">${escapeHtml(t.reason)}</p>
        </div>
    `).join("");

    if (!conflicts.length) {
        const hasPathTip = tips.some(t => String(t.id || "").includes("MountPath"));
        const activeMusicDir = (document.getElementById("scan-music-dir-input")?.value || "/music").trim();
        const alignedHeadline = hasPathTip
            ? "Les réglages de la bibliothèque musicale sont alignés avec Jellytag."
            : `Les réglages et les chemins (${activeMusicDir}) de la bibliothèque musicale sont alignés avec Jellytag.`;
        const pathStatusTxt = hasPathTip ? "Chemins traduits auto" : `Chemin aligné (${activeMusicDir})`;

        const libs = Array.isArray(data?.checked_settings) ? data.checked_settings : [];
        const detailsHtml = libs.length
            ? libs.map(s => {
                const nfoTxt = s.save_local_metadata === false ? "NFO désactivé" : "NFO local OK";
                const dlCount = Array.isArray(s.metadata_downloaders) ? s.metadata_downloaders.length : 0;
                const imgCount = Array.isArray(s.image_fetchers) ? s.image_fetchers.length : 0;
                const lrcTxt = s.save_lyrics_into_media_folder === false ? ".lrc désactivé" : ".lrc local OK";
                return `<div class="text-[10px] font-mono text-emerald-200/80 whitespace-normal break-words leading-relaxed">Médiathèque "${escapeHtml(s.library)}" : ${escapeHtml(pathStatusTxt)} • ${escapeHtml(nfoTxt)} • ${dlCount} ${dlCount > 1 ? "scrapers" : "scraper"} tags • ${imgCount} ${imgCount > 1 ? "scrapers" : "scraper"} images • ${escapeHtml(lrcTxt)}</div>`;
            }).join("")
            : "";

        listEl.innerHTML = `
            <div class="px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-[11px] space-y-1">
                <div class="flex items-center gap-2">
                    <i data-lucide="check-circle-2" class="w-3.5 h-3.5 shrink-0"></i>
                    <span>${escapeHtml(alignedHeadline)}</span>
                </div>
                ${detailsHtml}
            </div>
            ${tipsHtml}`;
        renderIcons(box);
        return;
    }

    const conflictsHtml = conflicts.map(c => `
        <div class="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-1">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="font-semibold text-amber-200 text-[11px]">${escapeHtml(c.label)} <span class="text-slate-400 font-normal">(${escapeHtml(c.library)})</span></span>
                <span class="px-2 py-0.5 rounded bg-[#0b1120] border border-amber-500/30 font-mono text-[10px] text-amber-300">Actuel : ${escapeHtml(c.current)} → ${escapeHtml(c.recommended)}</span>
            </div>
            <p class="text-[11px] text-slate-300/90">${escapeHtml(c.reason)}</p>
        </div>
    `).join("");

    listEl.innerHTML = conflictsHtml + tipsHtml;
    renderIcons(box);
}

async function checkJellyfinLibraryConflicts(silentIfUnconfigured = false) {
    if (!silentIfUnconfigured) {
        setButtonLoading("btn-check-jellyfin-library", true, "Vérification...");
    }
    try {
        const res = await apiFetch("/api/settings/jellyfin/library-check");
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            if (!silentIfUnconfigured) {
                showErrorToast("Vérification impossible", data.detail || res.statusText);
            }
            return;
        }
        renderJellyfinLibraryCheck(data);
        if (!silentIfUnconfigured) {
            const cLen = Array.isArray(data?.conflicts) ? data.conflicts.length : 0;
            showInfoToast("Vérification Jellyfin terminée", data.message || `${cLen} ${cLen > 1 ? "conflits détectés" : "conflit détecté"}.`);
        }
    } catch (e) {
        if (!silentIfUnconfigured) {
            showErrorToast("Erreur réseau", e?.message || "Impossible de vérifier la bibliothèque Jellyfin.");
        }
    } finally {
        if (!silentIfUnconfigured) {
            setButtonLoading("btn-check-jellyfin-library", false);
        }
    }
}

async function resolveJellyfinLibraryConflicts() {
    if (!(await showConfirmModal({ title: "Configurer Jellyfin", message: "Appliquer les réglages recommandés sur la bibliothèque musicale Jellyfin (métadonnées locales activées, téléchargeurs distants désactivés) ?", confirmText: "Appliquer", variant: "primary", icon: "server" }))) {
        return;
    }
    setButtonLoading("btn-resolve-jellyfin-library", true, "Résolution...");
    try {
        const res = await apiFetch("/api/settings/jellyfin/library-resolve", { method: "POST" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast("Échec de la résolution", data.detail || res.statusText);
            return;
        }
        renderJellyfinLibraryCheck(data);
        const remaining = Array.isArray(data?.conflicts) ? data.conflicts.length : 0;
        if (remaining === 0) {
            showInfoToast("Conflits résolus", "Les réglages de la bibliothèque musicale Jellyfin ont été mis à jour.");
        } else {
            showInfoToast("Mise à jour partielle", `${remaining} ${remaining > 1 ? "points nécessitent" : "point nécessite"} encore une attention.`);
        }
    } catch (e) {
        showErrorToast("Erreur réseau", e?.message || "Impossible de mettre à jour Jellyfin.");
    } finally {
        setButtonLoading("btn-resolve-jellyfin-library", false);
    }
}

async function clearJellyfinSettings() {
    if (!(await showConfirmModal({ title: "Supprimer la configuration Jellyfin", message: "Supprimer la configuration Jellyfin enregistrée en base ?", confirmText: "Supprimer", variant: "danger" }))) return;
    try {
        const res = await apiFetch("/api/settings/jellyfin", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: "", api_key: "", enabled: false }),
        });
        if (res.ok) {
            renderJellyfinSettings(await res.json());
            document.getElementById("jellyfin-library-check-box")?.classList.add("hidden");
            showInfoToast("Configuration Jellyfin supprimée", "Le rafraîchissement automatique est désactivé.");
        }
    } catch (_) {}
}

function setDirectActiveJob(job) {
    DIRECT_ACTIVE_JOB = job;
}

function findTrackForDirectItem(item) {
    if (!item || !Array.isArray(ALL_TRACKS) || ALL_TRACKS.length === 0) return null;

    if (item.track_id !== null && item.track_id !== undefined && item.track_id !== "") {
        const byId = ALL_TRACKS.find(t => Number(t.id) === Number(item.track_id));
        if (byId) return byId;
    }

    if (item.filepath) {
        const targetPath = String(item.filepath).trim();
        const targetLower = targetPath.toLowerCase();
        const targetBaseLower = targetLower.split("/").pop() || "";
        const byPath = ALL_TRACKS.find(t => {
            const tp = String(t.filepath || "").trim();
            if (!tp) return false;
            const tpLower = tp.toLowerCase();
            if (tp === targetPath || tpLower === targetLower) return true;
            const tpBaseLower = tpLower.split("/").pop() || "";
            return Boolean(targetBaseLower && tpBaseLower === targetBaseLower);
        });
        if (byPath) return byPath;
    }

    const itemTitle = normalizeSearchText(item.title || "");
    const itemArtist = normalizeSearchText(item.artist || "");
    if (itemTitle) {
        const byMeta = ALL_TRACKS.find(t => {
            const trackTitle = normalizeSearchText(t.title || "");
            const trackArtist = normalizeSearchText(t.artist || "");
            const sameTitle = trackTitle === itemTitle || trackTitle.includes(itemTitle) || itemTitle.includes(trackTitle);
            if (!sameTitle) return false;
            if (!itemArtist) return true;
            return trackArtist.includes(itemArtist) || itemArtist.includes(trackArtist);
        });
        if (byMeta) return byMeta;
    }

    return null;
}

async function openDirectDownloadedTrack(trackId, filepath = "", btnEl = null) {
    const numId = Number(trackId);
    const fpClean = String(filepath || "").trim();
    const fpLower = fpClean.toLowerCase();
    const baseLower = fpLower ? fpLower.split(/[\\/]/).pop() : "";

    const matchInCache = () => {
        if (Number.isFinite(numId) && numId > 0) {
            const byId = ALL_TRACKS.find(t => Number(t.id) === numId)
                || TRACKS_VIEW_LIST.find(t => Number(t.id) === numId);
            if (byId) return byId;
        }
        if (fpLower) {
            const byPath = ALL_TRACKS.find(t => String(t.filepath || "").trim().toLowerCase() === fpLower)
                || TRACKS_VIEW_LIST.find(t => String(t.filepath || "").trim().toLowerCase() === fpLower);
            if (byPath) return byPath;
        }
        if (baseLower) {
            return ALL_TRACKS.find(t => String(t.filename || "").trim().toLowerCase() === baseLower)
                || TRACKS_VIEW_LIST.find(t => String(t.filename || "").trim().toLowerCase() === baseLower)
                || null;
        }
        return null;
    };

    let found = matchInCache();

    if (!found) {
        if (btnEl) setButtonLoading(btnEl, true, "Chargement...");
        try {
            if (Number.isFinite(numId) && numId > 0) {
                const res = await apiFetch("/api/tracks/by-ids", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ ids: [numId] }),
                });
                if (res.ok) {
                    const rows = await res.json();
                    if (Array.isArray(rows) && rows[0]) {
                        found = rows[0];
                        const idx = ALL_TRACKS.findIndex(x => Number(x.id) === Number(found.id));
                        if (idx !== -1) ALL_TRACKS[idx] = found;
                        else ALL_TRACKS.push(found);
                    }
                }
            }
            if (!found) {
                await loadTracks();
                found = matchInCache();
            }
        } finally {
            if (btnEl) setButtonLoading(btnEl, false);
        }
    }

    if (!found) {
        showErrorToast("Piste introuvable", "Recharge la page ou lance un scan pour retrouver le fichier.");
        return;
    }

    openTagModal(found.id);
}

function reopenDirectJobModal(jobId = null) {
    const targetId = jobId || DIRECT_ACTIVE_JOB?.id;
    if (!targetId) return;
    const srvJob = (ACTIVE_SERVER_DOWNLOAD_JOBS || []).find(j => String(j.id) === String(targetId));
    const urlOrId = srvJob?.url_or_id || DIRECT_ACTIVE_JOB?.urlOrId || "";
    let seedMeta = null;
    if (PENDING_DIRECT_DOWNLOAD && String(PENDING_DIRECT_DOWNLOAD.jobId) === String(targetId) && PENDING_DIRECT_DOWNLOAD.overrides) {
        seedMeta = PENDING_DIRECT_DOWNLOAD.overrides;
    } else if (srvJob) {
        seedMeta = {
            title: srvJob.title || "",
            artist: srvJob.artist || "",
            album_artist: srvJob.album_artist || "",
            album: srvJob.album || "",
            track_number: srvJob.track_number || "",
        };
    }
    openDirectModalWhileDownloading(targetId, urlOrId, seedMeta);
}

function isValidYouTubePlaylistUrl(val) {
    const s = (val || "").trim();
    if (!s) return false;
    try {
        const u = new URL(s);
        if (!["http:", "https:"].includes(u.protocol)) return false;
        const host = u.hostname.toLowerCase().replace(/^www\./, "");
        if (!["youtube.com", "music.youtube.com", "m.youtube.com"].includes(host)) return false;

        const listParam = (u.searchParams.get("list") || "").trim();
        const vParam = (u.searchParams.get("v") || "").trim();
        const cleanPath = u.pathname.replace(/\/+$/, "");

        if (cleanPath === "/playlist" && /^[A-Za-z0-9_-]{10,}$/.test(listParam)) {
            return true;
        }
        if (/^[A-Za-z0-9_-]{10,}$/.test(listParam) && !vParam) {
            return true;
        }
        const parts = u.pathname.split("/").filter(Boolean);
        if (parts.length >= 2 && parts[0] === "browse" && /^(?:VL)?[A-Za-z0-9_-]{10,}$/.test(parts[1])) {
            return true;
        }
        return false;
    } catch (_) {
        return false;
    }
}

function isValidYouTubeMusicUrl(val) {
    const s = (val || "").trim();
    if (!s) return false;
    if (isValidYouTubePlaylistUrl(s)) return false;
    if (/^[A-Za-z0-9_-]{11}$/.test(s)) return true;
    try {
        const u = new URL(s);
        if (!["http:", "https:"].includes(u.protocol)) return false;
        const host = u.hostname.toLowerCase().replace(/^www\./, "");
        if (host === "youtu.be") {
            const vid = u.pathname.replace(/^\/+/, "").split("/")[0] || "";
            return /^[A-Za-z0-9_-]{11}$/.test(vid);
        }
        if (host === "youtube.com" || host === "music.youtube.com" || host === "m.youtube.com") {
            const vParam = u.searchParams.get("v") || "";
            if (/^[A-Za-z0-9_-]{11}$/.test(vParam)) return true;
            const parts = u.pathname.split("/").filter(Boolean);
            if (parts.length >= 2 && ["shorts", "live", "embed", "v"].includes(parts[0])) {
                return /^[A-Za-z0-9_-]{11}$/.test(parts[1]);
            }
        }
        return false;
    } catch (_) {
        return false;
    }
}

function looksLikeYouTubeUrl(val) {
    return isValidYouTubeMusicUrl(val) || isValidYouTubePlaylistUrl(val);
}

function getDirectInputMode(val) {
    const s = (val || "").trim();
    if (!s) return "keywords";
    if (/^https?:\/\//i.test(s)) {
        if (isValidYouTubePlaylistUrl(s)) return "playlist_url";
        return isValidYouTubeMusicUrl(s) ? "valid_url" : "invalid_url";
    }
    return "keywords";
}

function applyLucideIconName(el, iconName, extraClasses = "w-4 h-4") {
    if (!el) return;
    const current = el.getAttribute("data-lucide");
    if (current === iconName && el.tagName === "I") return;
    const idAttr = el.id ? ` id="${escapeHtml(el.id)}"` : "";
    const freshHtml = `<i${idAttr} data-lucide="${escapeHtml(iconName)}" class="${escapeHtml(extraClasses)}"></i>`;
    el.outerHTML = freshHtml;
    lucide.createIcons();
}

function onDirectInputChange() {
    const inputEl = document.getElementById("direct-yt-input");
    const val = (inputEl?.value || "").trim();
    const mode = getDirectInputMode(val);
    document.getElementById("clear-direct-input-btn")?.classList.toggle("hidden", !val);

    const inputIconEl = document.getElementById("direct-yt-input-icon");
    const btnEl = document.getElementById("btn-direct-submit");
    const labelEl = document.getElementById("btn-direct-submit-label");

    if (inputEl) {
        inputEl.classList.toggle("border-red-500/70", mode === "invalid_url");
        inputEl.classList.toggle("focus:border-red-500", mode === "invalid_url");
        inputEl.classList.toggle("border-slate-700", mode !== "invalid_url");
        inputEl.classList.toggle("focus:border-cyan-500", mode !== "invalid_url");
    }

    if (mode === "invalid_url") {
        applyLucideIconName(inputIconEl, "x", "w-4 h-4 text-red-400 absolute left-3 top-3 sm:top-2.5");
        applyLucideIconName(document.getElementById("btn-direct-submit-icon"), "x", "w-4 h-4");
        if (labelEl) labelEl.textContent = "Lien invalide";
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.classList.add("opacity-60", "cursor-not-allowed");
        }
    } else if (mode === "playlist_url") {
        applyLucideIconName(inputIconEl, "list-music", "w-4 h-4 text-emerald-400 absolute left-3 top-3 sm:top-2.5");
        applyLucideIconName(document.getElementById("btn-direct-submit-icon"), "disc", "w-4 h-4");
        if (labelEl) labelEl.textContent = "Ouvrir la playlist";
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.classList.remove("opacity-60", "cursor-not-allowed");
        }
    } else if (mode === "valid_url") {
        applyLucideIconName(inputIconEl, "link-2", "w-4 h-4 text-cyan-400 absolute left-3 top-3 sm:top-2.5");
        applyLucideIconName(document.getElementById("btn-direct-submit-icon"), "download", "w-4 h-4");
        if (labelEl) labelEl.textContent = "Télécharger";
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.classList.remove("opacity-60", "cursor-not-allowed");
        }
    } else {
        applyLucideIconName(inputIconEl, "search", "w-4 h-4 text-slate-500 absolute left-3 top-3 sm:top-2.5");
        applyLucideIconName(document.getElementById("btn-direct-submit-icon"), "search", "w-4 h-4");
        if (labelEl) labelEl.textContent = "Rechercher";
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.classList.remove("opacity-60", "cursor-not-allowed");
        }
    }
}

function clearDirectInput() {
    const input = document.getElementById("direct-yt-input");
    if (input) input.value = "";
    document.getElementById("clear-direct-input-btn")?.classList.add("hidden");
    onDirectInputChange();
}

function closeDirectResultsBox() {
    stopYtdlpPreview();
    const box = document.getElementById("direct-results-box");
    if (box) box.classList.add("hidden");
}

async function submitDirectInput() {
    const inputEl = document.getElementById("direct-yt-input");
    const rawVal = (inputEl?.value || "").trim();
    if (!rawVal) {
        showErrorToast("Champ vide", "Saisis une recherche ou colle un lien YouTube / YouTube Music.");
        return;
    }
    const mode = getDirectInputMode(rawVal);
    if (mode === "invalid_url") {
        onDirectInputChange();
        showErrorToast("Lien invalide", "Seuls les liens YouTube ou YouTube Music sont acceptés.");
        return;
    }
    if (mode === "playlist_url") {
        await openPlaylistAsAlbumModal(rawVal, document.getElementById("btn-direct-submit"));
    } else if (mode === "valid_url") {
        await downloadDirectUrl(rawVal, null, document.getElementById("btn-direct-submit"));
    } else {
        await searchDirectQuery(rawVal);
    }
}

function buildTrackCoverUrl(trackId, coverHash = "", thumb = false) {
    const params = new URLSearchParams();
    if (thumb) params.set("thumb", "1");
    if (coverHash && coverHash !== "none") params.set("h", coverHash);
    params.set("ts", String(COVER_CACHE_TS));
    return `/api/tracks/${trackId}/cover?${params.toString()}`;
}

async function openPlaylistAsAlbumModal(playlistUrl, btnEl = null) {
    stopYtdlpPreview();
    if (btnEl) setButtonLoading(btnEl, true, "Lecture playlist...");
    try {
        const res = await apiFetch(`/api/ytdlp/playlist-meta?url_or_id=${encodeURIComponent(playlistUrl)}`);
        const plData = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast("Impossible de lire la playlist", plData.detail || res.statusText);
            return;
        }

        const plTracks = Array.isArray(plData.tracks) ? plData.tracks : [];
        if (!plTracks.length) {
            showErrorToast("Playlist vide", "Aucune piste exploitable trouvée dans cette playlist.");
            return;
        }

        const normPlAlb = normalizeSearchText(plData.album || "");
        const normPlArt = normalizeSearchText(plData.album_artist || plData.artist || "");
        const existingLocalTracks = normPlAlb
            ? ALL_TRACKS.filter(t => {
                if (normalizeSearchText(t.album || "") !== normPlAlb) return false;
                if (!normPlArt || normPlArt === "various artists") return true;
                const candArt = normalizeSearchText(`${t.album_artist || ""} ${t.artist || ""}`);
                return candArt.includes(normPlArt) || normPlArt.includes(candArt);
            })
            : [];

        if (typeof TAG_MODAL_OPEN_SEQ !== "undefined") TAG_MODAL_OPEN_SEQ++;
        if (typeof resetTagModalFullState === "function") resetTagModalFullState(true);
        setModalMode("album");

        const headerTitle = document.getElementById("modal-header-title");
        if (headerTitle) {
            headerTitle.textContent = `Import de playlist (${plTracks.length} pistes)`;
        }
        document.getElementById("modal-header-filter-badge")?.classList.add("hidden");

        ALBUM_MODAL_TRACK_IDS = existingLocalTracks.map(t => t.id);
        CURRENT_ALBUM_GROUP_ID = `pl_${plData.playlist_id || Date.now()}`;
        ALBUM_SELECTED_COVER_TRACK_ID = null;
        ALBUM_UPLOADED_COVER_FILE = null;
        ALBUM_COVER_VARIANTS = [];

        if (existingLocalTracks.length > 0) {
            initAlbumDraftTracks(existingLocalTracks);
        } else {
            ALBUM_DRAFT_TRACKS = [];
        }

        const syntheticCand = {
            id: `ytpl_${plData.playlist_id || Date.now()}`,
            provider: "YouTube Music",
            score: 100,
            album: plData.album || "Playlist YouTube",
            artist: plData.artist || plData.album_artist || "",
            album_artist: plData.album_artist || plData.artist || "",
            year: plData.year || "",
            genre: "",
            cover_url: plData.cover_url || "",
            track_count: plTracks.length,
            tracks: plTracks,
        };
        ALBUM_TRACKLIST_CANDIDATES = [syntheticCand];
        ALBUM_SELECTED_TRACKLIST = syntheticCand;
        ALBUM_CANDIDATES_EXPANDED = false;

        document.getElementById("modal-track-id").value = existingLocalTracks[0]?.id || "";
        document.getElementById("modal-inherit-cover-track-id").value = "";
        document.getElementById("modal-remove-cover").value = "0";

        const fpEl = document.getElementById("modal-filepath");
        if (fpEl) {
            fpEl.textContent = `Playlist YouTube (${plTracks.length} pistes) — modifie les tags si besoin puis clique sur « Tout télécharger »`;
            fpEl.title = playlistUrl;
        }

        const titleEl = document.getElementById("modal-title");
        const artistEl = document.getElementById("modal-artist");
        const albumArtistEl = document.getElementById("modal-album-artist");
        const albumEl = document.getElementById("modal-album");
        const trackNumEl = document.getElementById("modal-track-num");
        const yearEl = document.getElementById("modal-year");
        const genreEl = document.getElementById("modal-genre");

        titleEl.value = "";
        titleEl.placeholder = "Automatique depuis la playlist";
        trackNumEl.value = "";
        trackNumEl.placeholder = "1…" + plTracks.length;

        const distinctPlArtists = [...new Set(plTracks.map(t => (t.artist || "").trim()).filter(Boolean))];
        if (distinctPlArtists.length > 1) {
            setMultiArtistPill("artist", true);
            ALBUM_MODAL_INITIAL_ARTIST = "";
        } else {
            setMultiArtistPill("artist", false);
            artistEl.value = plData.artist || distinctPlArtists[0] || "";
            ALBUM_MODAL_INITIAL_ARTIST = artistEl.value;
        }

        setMultiArtistPill("album_artist", false);
        albumArtistEl.value = plData.album_artist || plData.artist || distinctPlArtists[0] || "";
        ALBUM_MODAL_INITIAL_ALBUM_ARTIST = albumArtistEl.value;

        albumEl.value = plData.album || "";
        ALBUM_MODAL_INITIAL_ALBUM = albumEl.value;

        yearEl.value = plData.year || "";
        ALBUM_MODAL_INITIAL_YEAR = yearEl.value;

        genreEl.value = "";
        ALBUM_MODAL_INITIAL_GENRE = "";

        const localWithCover = existingLocalTracks.find(t => t.has_cover);
        if (localWithCover) {
            ALBUM_COVER_VARIANTS = [{
                key: localWithCover.cover_hash || `id_${localWithCover.id}`,
                sampleTrackId: localWithCover.id,
                dimensions: localWithCover.cover_dimensions || "",
                area: parseDimArea(localWithCover.cover_dimensions || ""),
                count: existingLocalTracks.filter(t => t.has_cover).length,
            }];
            document.getElementById("modal-cover-url").value = "";
            setModalCoverImageState({
                imgSrc: buildTrackCoverUrl(localWithCover.id, localWithCover.cover_hash || ""),
                badgeText: formatDimensions(localWithCover.cover_dimensions),
                badgeColor: "text-blue-300",
                onClickAttr: `onclick="event.stopPropagation(); openCoverLightbox(${localWithCover.id})"`,
            });
        } else if (plData.cover_url) {
            document.getElementById("modal-cover-url").value = plData.cover_url;
            setModalCoverImageState({
                imgSrc: plData.cover_url,
                badgeText: "Playlist YT",
                badgeColor: "text-emerald-300",
                titleAttr: "Pochette de la playlist (tu peux cliquer sur Rechercher pour récupérer une pochette HD carrée)",
            });
            const probe = new Image();
            probe.onload = () => {
                if (
                    MODAL_MODE === "album" &&
                    document.getElementById("modal-cover-url")?.value === plData.cover_url &&
                    probe.naturalWidth > 0
                ) {
                    setModalCoverImageState({
                        imgSrc: plData.cover_url,
                        badgeText: `${probe.naturalWidth}×${probe.naturalHeight}`,
                        badgeColor: "text-emerald-300",
                        titleAttr: "Pochette de la playlist",
                    });
                }
            };
            probe.src = plData.cover_url;
        } else {
            document.getElementById("modal-cover-url").value = "";
            setModalCoverEmptyState();
        }

        await reconcileDraftTracksWithSelectedApi();
        renderAlbumModalTracksList(ALBUM_DRAFT_TRACKS, 1, "Pistes de la playlist");
        closeDirectResultsBox();

        document.getElementById("tag-modal").classList.remove("hidden");
        lucide.createIcons();
    } catch (e) {
        showErrorToast("Erreur réseau", e?.message || "Impossible de récupérer la playlist.");
    } finally {
        if (btnEl) setButtonLoading(btnEl, false);
        onDirectInputChange();
    }
}

async function searchDirectQuery(query) {
    const box = document.getElementById("direct-results-box");
    const list = document.getElementById("direct-results-list");
    const titleEl = document.getElementById("direct-results-title");
    const countEl = document.getElementById("direct-results-count");
    if (!box || !list) return;

    box.classList.remove("hidden");
    if (titleEl) titleEl.textContent = `Résultats pour « ${query} »`;
    if (countEl) countEl.textContent = "";
    list.innerHTML = `
        <div class="py-4 px-1 space-y-2">
            <div class="flex items-center gap-2 text-xs text-cyan-300">
                ${SPINNER_SVG}
                <span id="direct-search-step-msg" class="truncate">Initialisation de la recherche YouTube Music...</span>
            </div>
            <div class="w-full h-1 rounded-full bg-slate-800 overflow-hidden">
                <div id="direct-search-step-bar" class="h-full bg-cyan-500 transition-all duration-300" style="width: 10%"></div>
            </div>
        </div>`;
    setButtonLoading("btn-direct-submit", true, "Recherche...");

    const updateStepUi = (msg, step, total) => {
        const msgEl = document.getElementById("direct-search-step-msg");
        const barEl = document.getElementById("direct-search-step-bar");
        if (msgEl && msg) msgEl.textContent = msg;
        if (barEl && total > 0) {
            const pct = Math.min(95, Math.max(12, Math.round((step / total) * 100)));
            barEl.style.width = `${pct}%`;
        }
    };

    try {
        const res = await apiFetch(`/api/ytdlp/direct-search-stream?q=${encodeURIComponent(query)}&limit=6`);
        if (!res.ok || !res.body) {
            const err = await res.json().catch(() => ({}));
            list.innerHTML = `<p class="text-xs text-red-400">${escapeHtml(err.detail || "Erreur lors de la recherche.")}</p>`;
            return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let finalResults = null;

        while (true) {
            const { value, done } = await reader.read();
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
                    updateStepUi(evt.message, evt.step || 1, evt.total || 7);
                } else if (evt.type === "error") {
                    list.innerHTML = `<p class="text-xs text-red-400">${escapeHtml(evt.detail || "Erreur lors de la recherche.")}</p>`;
                    return;
                } else if (evt.type === "done") {
                    finalResults = evt.results || [];
                }
            }
        }

        if (buffer.trim() && finalResults === null) {
            try {
                const evt = JSON.parse(buffer.trim());
                if (evt.type === "done") finalResults = evt.results || [];
                else if (evt.type === "error") {
                    list.innerHTML = `<p class="text-xs text-red-400">${escapeHtml(evt.detail)}</p>`;
                    return;
                }
            } catch (_) {}
        }

        DIRECT_SEARCH_RESULTS = finalResults || [];
        renderDirectSearchResults();
    } catch (e) {
        list.innerHTML = `<p class="text-xs text-red-400">Connexion interrompue avec le serveur (${escapeHtml(e?.message || "Failed to fetch")}).</p>`;
    } finally {
        setButtonLoading("btn-direct-submit", false);
        onDirectInputChange();
    }
}

function renderDirectSearchResults() {
    const list = document.getElementById("direct-results-list");
    const countEl = document.getElementById("direct-results-count");
    if (!list) return;

    if (countEl) {
        countEl.textContent = `${DIRECT_SEARCH_RESULTS.length} ${DIRECT_SEARCH_RESULTS.length > 1 ? "résultats" : "résultat"}`;
    }
    if (!DIRECT_SEARCH_RESULTS.length) {
        list.innerHTML = `<p class="text-xs text-slate-400 py-3">Aucun résultat trouvé.</p>`;
        return;
    }

    const anyUsedCookies = DIRECT_SEARCH_RESULTS.some(r => r.used_cookies);
    const cookieWarningMsg = !anyUsedCookies
        ? (DIRECT_SEARCH_RESULTS.find(r => r.cookie_warning)?.cookie_warning || "")
        : "";
    const cookieBannerHtml = (YTDLP_HAS_COOKIES && !anyUsedCookies)
        ? `<div class="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300 flex items-center gap-2">
             <i data-lucide="alert-triangle" class="w-4 h-4 shrink-0 text-amber-400"></i>
             <span><strong>Cookies non exploités</strong> (bascule en mode anonyme)${cookieWarningMsg ? ` : ${escapeHtml(cookieWarningMsg)}` : ""}</span>
           </div>`
        : "";

    list.innerHTML = cookieBannerHtml + DIRECT_SEARCH_RESULTS.map((r, idx) => {
        const isPlaying = YTDLP_PREVIEW_ID === r.video_id;
        const sizeStr = formatFileSize(r.filesize);
        const durStr = formatDuration(r.duration);
        const deltaPill = formatDurationDeltaPill(r.duration_diff);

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

        return `
        <div class="card-sub rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div class="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                ${r.thumbnail
                    ? `<img src="${escapeHtml(r.thumbnail)}" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='https://i.ytimg.com/vi/${escapeHtml(r.video_id)}/hqdefault.jpg';}else{this.style.display='none';}" class="w-12 h-12 rounded-lg object-cover border border-slate-700 shrink-0" alt="Miniature">`
                    : `<div class="w-12 h-12 rounded-lg bg-slate-800 flex items-center justify-center text-slate-500 shrink-0"><i data-lucide="music" class="w-4 h-4"></i></div>`}
                <div class="min-w-0 flex-1 space-y-1">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <span class="px-2 py-0.5 rounded text-[10px] font-bold ${r.score >= 85 ? 'bg-emerald-500/20 text-emerald-400' : 'bg-amber-500/20 text-amber-400'}">
                            ${r.score}% match
                        </span>
                        ${codecBadge}
                        ${topicBadge}
                        ${cookieSourceBadge}
                    </div>
                    <div class="text-xs font-semibold text-white truncate" title="${escapeHtml(r.raw_title || r.title)}">
                        ${escapeHtml(r.title || r.raw_title)}
                    </div>
                    <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                        <span class="truncate max-w-[200px]" title="${escapeHtml(r.channel || r.artist || "")}">${escapeHtml(r.artist || r.channel || "")}</span>
                        ${r.album ? `<span>• <span class="text-slate-300">${escapeHtml(r.album)}</span></span>` : ""}
                        <span>• <span class="font-mono text-slate-300">${durStr}</span></span>
                        ${deltaPill}
                        ${sizeStr ? `<span class="font-mono text-slate-500">• ${sizeStr}</span>` : ""}
                    </div>
                </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0 justify-end">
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
                ${DIRECT_COMPLETED_VIDEO_IDS.has(r.video_id)
                    ? `<button type="button" onclick="downloadDirectFromResult(${idx}, this)"
                        class="py-2 sm:py-1.5 px-3 bg-emerald-500/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/40 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition">
                        <i data-lucide="check" class="w-3.5 h-3.5"></i>
                        <span>Téléchargé</span>
                       </button>`
                    : `<button type="button" onclick="downloadDirectFromResult(${idx}, this)"
                        class="py-2 sm:py-1.5 px-3 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 transition">
                        <i data-lucide="download" class="w-3.5 h-3.5"></i>
                        <span>Télécharger</span>
                       </button>`}
            </div>
        </div>`;
    }).join("");
    lucide.createIcons();
}

async function downloadDirectFromResult(idx, btnEl) {
    const r = DIRECT_SEARCH_RESULTS[idx];
    if (!r) return;
    let mergedMeta = r;
    const repairCtx = HISTORY_REPAIR_CONTEXT;
    if (repairCtx) {
        mergedMeta = {
            ...r,
            title: repairCtx.title || r.title,
            artist: repairCtx.artist || r.artist,
            album_artist: repairCtx.album_artist || repairCtx.artist || r.artist,
            album: repairCtx.album || r.album,
            track_number: repairCtx.track_number || "",
            year: repairCtx.year || r.year,
            genre: repairCtx.genre || r.genre,
            inherit_cover_track_id: repairCtx.inherit_cover_track_id || null,
            cover_url: repairCtx.cover_url || r.cover_url,
            _repairedHistoryId: repairCtx.historyId || null,
        };
        HISTORY_REPAIR_CONTEXT = null;
    }
    await downloadDirectUrl(r.music_url || r.youtube_url || r.video_id, mergedMeta, btnEl);
}

function openDirectModalWhileDownloading(jobId, urlOrId, seedMeta = null) {
    if (typeof TAG_MODAL_OPEN_SEQ !== "undefined") TAG_MODAL_OPEN_SEQ++;
    if (typeof resetTagModalFullState === "function") resetTagModalFullState(true);
    setModalMode("track");
    MODAL_IS_DIRECT_DOWNLOAD = true;

    PENDING_DIRECT_DOWNLOAD = {
        jobId,
        urlOrId,
        completed: false,
        savedEarly: false,
        trackId: null,
        overrides: null,
    };

    document.getElementById("modal-track-id").value = "";
    document.getElementById("modal-cover-url").value = seedMeta?.cover_url || "";
    document.getElementById("modal-inherit-cover-track-id").value = seedMeta?.inherit_cover_track_id ? String(seedMeta.inherit_cover_track_id) : "";
    document.getElementById("modal-remove-cover").value = "0";

    const fpEl = document.getElementById("modal-filepath");
    if (fpEl) {
        fpEl.textContent = "Téléchargement audio en cours... (vous pouvez déjà remplir et enregistrer les tags)";
        fpEl.title = urlOrId;
    }

    const audioEl = document.getElementById("modal-audio-player");
    if (audioEl) {
        audioEl.removeAttribute("src");
        audioEl.load();
    }
    const metaEl = document.getElementById("modal-audio-meta");
    if (metaEl) {
        metaEl.innerHTML = `<span class="inline-flex items-center gap-1.5 text-cyan-300">${SPINNER_SVG} <span>Téléchargement audio...</span></span>`;
    }

    const titleEl = document.getElementById("modal-title");
    const artistEl = document.getElementById("modal-artist");
    const albumArtistEl = document.getElementById("modal-album-artist");
    const albumEl = document.getElementById("modal-album");
    const trackNumEl = document.getElementById("modal-track-num");
    const yearEl = document.getElementById("modal-year");
    const genreEl = document.getElementById("modal-genre");

    titleEl.value = seedMeta?.title || seedMeta?.raw_title || "";
    const art = seedMeta?.artist || seedMeta?.channel || "";
    artistEl.value = art;
    albumArtistEl.value = seedMeta?.album_artist || art;
    albumEl.value = seedMeta?.album || "";
    const cleanSeedTrk = String(seedMeta?.track_number || "").trim();
    trackNumEl.value = (cleanSeedTrk && cleanSeedTrk !== "0") ? cleanSeedTrk : "";
    const cleanSeedYr = String(seedMeta?.year || "").trim();
    yearEl.value = (cleanSeedYr && cleanSeedYr !== "0000") ? cleanSeedYr : "";
    genreEl.value = seedMeta?.genre || "";

    if (seedMeta?.inherit_cover_track_id) {
        setModalCoverImageState({
            imgSrc: `/api/tracks/${seedMeta.inherit_cover_track_id}/cover?ts=${COVER_CACHE_TS}`,
            badgeText: "Album",
            badgeColor: "text-amber-300",
            titleAttr: "Pochette reprise depuis l'album",
        });
    } else if (seedMeta?.cover_url) {
        setModalCoverImageState({
            imgSrc: seedMeta.cover_url,
            badgeText: "YouTube",
            badgeColor: "text-cyan-300",
            titleAttr: "Pochette récupérée depuis YouTube",
        });
    } else {
        setModalCoverEmptyState();
    }

    if (typeof resetModalLyricsState === "function") resetModalLyricsState();
    closeTagAutocomplete();
    updateYtdlpCookiesBadge();
    setDirectDownloadModalActionStates(true);
    document.getElementById("tag-modal").classList.remove("hidden");
    lucide.createIcons();
}

function _seedQuickDirectMetaFromUrl(urlOrId) {
    const raw = String(urlOrId || "").trim();
    if (!raw || /^https?:\/\//i.test(raw)) return null;
    const cleaned = raw.replace(/^\d+\s*[-–—.)]\s*/, "").trim();
    if (!cleaned) return null;
    const parts = cleaned.split(/\s+[-–—]\s+/);
    if (parts.length >= 2) {
        return {
            artist: parts[0].trim(),
            album_artist: parts[0].trim(),
            title: parts.slice(1).join(" - ").trim(),
        };
    }
    return { title: cleaned };
}

function setFilesTabShareLoader(active, label = "Traitement du lien partagé...") {
    const progressList = document.getElementById("tasks-progress-list");
    const pill = document.getElementById("global-status-pill");
    if (active) {
        if (pill) {
            pill.dataset.state = "busy";
            pill.innerHTML = `<span class="w-2 h-2 rounded-full bg-cyan-400 animate-pulse"></span> ${escapeHtml(label)}`;
        }
        if (progressList) {
            const loaderHtml = `<div id="share-action-loader" class="card-sub rounded-xl p-3 flex items-center gap-2.5 text-xs text-cyan-300 border-cyan-500/30">${SPINNER_SVG} <span>${escapeHtml(label)}</span></div>`;
            if (!progressList.innerHTML.includes("share-action-loader")) {
                progressList.innerHTML = loaderHtml + (progressList.textContent.includes("Aucun traitement actif") ? "" : progressList.innerHTML);
            }
        }
    } else {
        document.getElementById("share-action-loader")?.remove();
    }
}

async function downloadDirectUrl(urlOrId, meta = null, btnEl = null) {
    stopYtdlpPreview();
    let activeMeta = meta ? { ...meta } : _seedQuickDirectMetaFromUrl(urlOrId);
    if (btnEl) setButtonLoading(btnEl, true, "Envoi...");
    setFilesTabShareLoader(true, "Récupération des infos & mise en file...");

    try {
        if (!activeMeta || (!activeMeta.title && !activeMeta.artist)) {
            try {
                const mRes = await apiFetch(`/api/ytdlp/direct-meta?url_or_id=${encodeURIComponent(urlOrId)}`);
                if (mRes.ok) {
                    const fetchedMeta = await mRes.json();
                    activeMeta = { ...(activeMeta || {}), ...fetchedMeta };
                }
            } catch (_) {}
        }
        if (HISTORY_REPAIR_CONTEXT) {
            const repairCtx = HISTORY_REPAIR_CONTEXT;
            HISTORY_REPAIR_CONTEXT = null;
            activeMeta = {
                ...(activeMeta || {}),
                title: repairCtx.title || activeMeta?.title || "",
                artist: repairCtx.artist || activeMeta?.artist || activeMeta?.channel || "",
                album_artist: repairCtx.album_artist || repairCtx.artist || activeMeta?.album_artist || activeMeta?.artist || "",
                album: repairCtx.album || activeMeta?.album || "",
                track_number: repairCtx.track_number || activeMeta?.track_number || "",
                year: repairCtx.year || activeMeta?.year || "",
                genre: repairCtx.genre || activeMeta?.genre || "",
                inherit_cover_track_id: repairCtx.inherit_cover_track_id || activeMeta?.inherit_cover_track_id || null,
                cover_url: repairCtx.cover_url || activeMeta?.cover_url || null,
                _repairedHistoryId: repairCtx.historyId || activeMeta?._repairedHistoryId || null,
            };
        }

        const qRes = await apiFetch("/api/ytdlp/queue/direct", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                url_or_id: urlOrId,
                title: activeMeta?.title || null,
                artist: activeMeta?.artist || activeMeta?.channel || null,
                album_artist: activeMeta?.album_artist || null,
                album: activeMeta?.album || null,
                track_number: activeMeta?.track_number || null,
                year: activeMeta?.year || null,
                genre: activeMeta?.genre || null,
                inherit_cover_track_id: activeMeta?.inherit_cover_track_id || null,
                cover_url: activeMeta?.cover_url || null,
            }),
        });
        if (qRes.ok && activeMeta?._repairedHistoryId) {
            dismissHistoryEntry(activeMeta._repairedHistoryId);
        }
        const qData = await qRes.json().catch(() => ({}));
        if (!qRes.ok) {
            showErrorToast("Échec du téléchargement direct", qData.detail || qRes.statusText);
            return;
        }

        const jobId = qData.job_id;
        const enrichedLabel = activeMeta
            ? `${activeMeta.artist || activeMeta.channel ? (activeMeta.artist || activeMeta.channel) + " — " : ""}${activeMeta.title || activeMeta.raw_title || urlOrId}`
            : urlOrId;

        setDirectActiveJob({
            id: jobId,
            label: enrichedLabel,
            urlOrId,
            status: "running",
            stepText: "Téléchargement pris en charge par la file serveur...",
            errorText: "",
            trackId: null,
            filepath: "",
        });

        setFilesTabShareLoader(false);
        openDirectModalWhileDownloading(jobId, urlOrId, activeMeta);
        closeDirectResultsBox();
        pollStatusOnce();
    } catch (e) {
        setFilesTabShareLoader(false);
        showErrorToast("Erreur réseau", e?.message || "Impossible de mettre en file le téléchargement.");
    } finally {
        if (btnEl) setButtonLoading(btnEl, false);
        onDirectInputChange();
    }
}