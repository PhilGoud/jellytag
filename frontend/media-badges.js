// --- UTILITAIRES MÉDIA, QUALITÉ AUDIO & PASTILLES UI ---

function renderIcons(rootEl = null) {
    if (!window.lucide) return;
    if (rootEl && rootEl instanceof Element) {
        lucide.createIcons({ nameAttr: "data-lucide", attrs: {}, root: rootEl });
    } else {
        lucide.createIcons();
    }
}

const LOSSLESS_FORMATS = new Set(["FLAC", "WAV", "ALAC"]);
const MODERN_LOSSY_FORMATS = new Set(["AAC", "OPUS", "OGG"]);

function extractAudioFormat(source) {
    if (!source) return "";
    if (typeof source === "object" && source.codec) {
        return String(source.codec).toUpperCase();
    }
    let raw = typeof source === "string"
        ? source
        : (source.ext || source.filename || source.filepath || "");
    raw = String(raw).trim();
    if (!raw) return "";
    if (raw.includes(".") || raw.includes("/")) {
        const base = raw.split("/").pop();
        if (base && base.includes(".")) {
            raw = base.split(".").pop();
        }
    }
    const low = raw.toLowerCase();
    if (low === "m4a" || low === "mp4" || low === "aac" || low.includes("mp4a")) return "AAC";
    if (low === "opus") return "OPUS";
    if (low === "ogg" || low === "vorbis") return "OGG";
    if (low === "mp3") return "MP3";
    if (low === "flac") return "FLAC";
    if (low === "wav") return "WAV";
    if (low === "wma") return "WMA";
    return raw.toUpperCase();
}

function getAudioQualityTier(bitrate, formatHint = null) {
    const rawBr = Number(bitrate);
    const fmt = extractAudioFormat(formatHint);
    const isVbr = Boolean(
        (formatHint && typeof formatHint === "object" && formatHint.is_vbr)
    );
    if (LOSSLESS_FORMATS.has(fmt)) {
        return "high";
    }
    if (!Number.isFinite(rawBr) || rawBr <= 0) {
        return "low";
    }
    // Un encodage VBR répartit mieux les bits : légère tolérance (~15 %) sur les seuils
    const br = isVbr ? Math.round(rawBr * 1.15) : rawBr;
    if (MODERN_LOSSY_FORMATS.has(fmt)) {
        if (br < 96) return "low";
        if (br < 192) return "medium";
        return "high";
    }
    if (br <= 128) return "low";
    if (br < 256) return "medium";
    return "high";
}

function isLowQualityBitrate(bitrate, formatHint = null) {
    return getAudioQualityTier(bitrate, formatHint) === "low";
}

function renderBitratePill(trackOrBitrate, compact = true, formatHint = null) {
    const isObj = trackOrBitrate !== null && typeof trackOrBitrate === "object";
    const rawBr = isObj ? trackOrBitrate.bitrate : trackOrBitrate;
    const isVbr = Boolean(isObj && trackOrBitrate.is_vbr);
    const fmt = extractAudioFormat(formatHint || (isObj ? trackOrBitrate : null));
    const br = Math.max(0, Math.round(Number(rawBr) || 0));
    const tier = getAudioQualityTier(br, isObj ? { ...trackOrBitrate, format: fmt } : fmt);

    let colorClasses = "bg-emerald-500/10 text-emerald-300 border-emerald-500/25";
    let tierLabel = "Haute qualité";
    if (tier === "low") {
        colorClasses = "bg-rose-500/15 text-rose-300 border-rose-500/30";
        tierLabel = "Faible qualité";
    } else if (tier === "medium") {
        colorClasses = "bg-amber-500/15 text-amber-300 border-amber-500/30";
        tierLabel = "Qualité correcte";
    }

    const vbrPrefix = isVbr ? "v" : "";
    const fmtSuffix = fmt ? ` ${fmt}` : "";
    const label = `${vbrPrefix}${br}k${fmtSuffix}`;
    const modeSuffix = isVbr ? " VBR" : "";
    const title = `${tierLabel} : ${vbrPrefix}${br} kbps${modeSuffix}${fmt ? ` (${fmt})` : ""}`;
    return `<span title="${escapeHtml(title)}" class="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium border ${colorClasses} inline-flex items-center justify-center whitespace-nowrap shrink-0">${escapeHtml(label)}</span>`;
}

function renderGroupBitratePill(tracks, compact = true) {
    if (!Array.isArray(tracks) || tracks.length === 0) return "";
    const rates = tracks.map(t => Math.max(0, Math.round(Number(t.bitrate) || 0)));
    const tiers = tracks.map(t => getAudioQualityTier(t.bitrate, t));
    const hasVbr = tracks.some(t => Boolean(t && t.is_vbr));
    const formats = [...new Set(tracks.map(t => extractAudioFormat(t)).filter(Boolean))];
    const minBr = Math.min(...rates);
    const maxBr = Math.max(...rates);
    const avgBr = Math.round(rates.reduce((a, b) => a + b, 0) / rates.length);

    let colorClasses = "bg-emerald-500/10 text-emerald-300 border-emerald-500/25";
    if (tiers.includes("low")) {
        colorClasses = "bg-rose-500/15 text-rose-300 border-rose-500/30";
    } else if (tiers.includes("medium")) {
        colorClasses = "bg-amber-500/15 text-amber-300 border-amber-500/30";
    }

    const fmtSuffix = formats.length === 1 ? ` ${formats[0]}` : "";
    const fmtTitle = formats.length ? ` (${formats.join(", ")})` : "";
    const label = minBr === maxBr
        ? `${avgBr}k${fmtSuffix}`
        : `${minBr}–${maxBr}k${fmtSuffix}`;
    const vbrNote = hasVbr ? " • VBR" : "";
    const title = minBr === maxBr
        ? `Débit audio : ${avgBr} kbps${fmtTitle}${vbrNote}`
        : `Débit audio : min ${minBr} kbps / moy ${avgBr} kbps / max ${maxBr} kbps${fmtTitle}${vbrNote}`;
    return `<span title="${escapeHtml(title)}" class="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium border ${colorClasses} inline-flex items-center justify-center whitespace-nowrap shrink-0">${escapeHtml(label)}</span>`;
}

function formatDimensions(dim) {
    if (!dim) return "";
    return dim.replace("x", "×");
}

function parseCoverDimensions(track) {
    if (!track || !track.has_cover || !track.cover_dimensions) return null;
    const parts = String(track.cover_dimensions)
        .toLowerCase()
        .split(/[x×]/)
        .map(Number)
        .filter(n => Number.isFinite(n) && n > 0);
    if (parts.length < 2) return null;
    const w = parts[0];
    const h = parts[1];
    const minDim = Math.min(w, h);
    const maxDim = Math.max(w, h);
    const aspectRatio = minDim > 0 ? (maxDim / minDim) : 1;
    const isNonSquare = aspectRatio > 1.10;
    return { w, h, minDim, maxDim, aspectRatio, isNonSquare };
}

function isLowQualityCover(track) {
    if (!track || !track.has_cover) return false;
    if (typeof track.is_low_cover === "boolean") {
        return track.is_low_cover;
    }
    const dims = parseCoverDimensions(track);
    if (!dims) return false;
    return dims.minDim < 400 || dims.isNonSquare;
}

function renderCoverDimPill(track) {
    if (!track || !track.has_cover || !track.cover_dimensions) {
        return `<span class="text-slate-600 font-mono text-xs">—</span>`;
    }
    const dims = parseCoverDimensions(track);
    const minDim = Number(track.cover_min_dim) > 0
        ? Number(track.cover_min_dim)
        : (dims?.minDim || 0);
    if (!minDim) {
        return `<span class="text-slate-600 font-mono text-xs">—</span>`;
    }
    const isNonSquare = Boolean(dims?.isNonSquare);
    const fullDim = formatDimensions(track.cover_dimensions);
    const lowCover = isLowQualityCover(track);
    let colorClasses = "bg-emerald-500/10 text-emerald-300 border-emerald-500/25";
    let reasonSuffix = "";
    if (lowCover) {
        colorClasses = "bg-rose-500/15 text-rose-300 border-rose-500/30";
        reasonSuffix = minDim < 400 ? " — faible résolution (< 400 px)" : " — format non carré";
    } else if (minDim < 500) {
        colorClasses = "bg-amber-500/15 text-amber-300 border-amber-500/30";
    }
    const label = isNonSquare ? `R-${minDim}px` : `${minDim}px`;
    return `<span title="Définition de la pochette : ${escapeHtml(fullDim)} px${reasonSuffix}" class="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium border ${colorClasses} inline-flex items-center justify-center whitespace-nowrap shrink-0">${label}</span>`;
}

function formatDuration(sec) {
    if (!sec || sec <= 0) return "0:00";
    const m = Math.floor(sec / 60);
    const s = String(Math.floor(sec % 60)).padStart(2, "0");
    return `${m}:${s}`;
}

function formatFileSize(bytes) {
    if (!bytes || bytes <= 0) return "";
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
    return `${Math.round(bytes / 1024)} Ko`;
}

function formatDurationDeltaPill(diffSec) {
    if (diffSec === null || diffSec === undefined || Number.isNaN(Number(diffSec))) return "";
    const d = Number(diffSec);
    const absD = Math.abs(d);
    const sign = d > 0 ? "+" : (d < 0 ? "−" : "±");
    let cls = "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
    if (absD > 12) {
        cls = "bg-rose-500/15 text-rose-300 border-rose-500/30";
    } else if (absD > 3) {
        cls = "bg-amber-500/15 text-amber-300 border-amber-500/30";
    }
    const label = absD < 1 ? "0s" : `${sign}${Math.round(absD)}s`;
    return `<span title="Écart de durée par rapport au fichier local (${sign}${absD.toFixed(1)}s)" class="px-1.5 py-0.5 rounded text-[10px] font-mono border ${cls}">${label}</span>`;
}