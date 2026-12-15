const IS_HELP_EMBED = (new URLSearchParams(window.location.search).get("embed") === "1") || (window.self !== window.top);
const HELP_VERSION = "v10.5";
const HELP_PAGES = [
    { id: "index", file: "index.html", icon: "book-open", fr: "Démarrage & Vue d'ensemble", en: "Overview & Quick Start" },
    { id: "library", file: "library.html", icon: "library", fr: "Bibliothèque & Qualité", en: "Library & Quality Control" },
    { id: "editing", file: "editing.html", icon: "sliders", fr: "Édition, Pochettes & Paroles", en: "Editing, Artwork & Lyrics" },
    { id: "files", file: "files.html", icon: "folder-sync", fr: "Fichiers, Scan & YT Music", en: "Files, Scan & YT Music" },
    { id: "tools", file: "tools.html", icon: "git-compare", fr: "Outils, Jellyfin & Doublons", en: "Tools, Jellyfin & Dedup" },
    { id: "troubleshooting", file: "troubleshooting.html", icon: "wrench", fr: "Résolution des problèmes", en: "Troubleshooting" },
];

function getHelpLang() {
    const q = (new URLSearchParams(window.location.search).get("lang") || "").toLowerCase();
    if (q === "en" || q === "fr") return q;
    const saved = (localStorage.getItem("jellytag_help_lang") || localStorage.getItem("jellytag_lang") || "").toLowerCase();
    if (saved.startsWith("en")) return "en";
    if (saved.startsWith("fr")) return "fr";
    return (navigator.language || "fr").toLowerCase().startsWith("en") ? "en" : "fr";
}

let CURRENT_HELP_LANG = getHelpLang();

function buildHelpLayout(pageId) {
    const idx = Math.max(0, HELP_PAGES.findIndex(p => p.id === pageId));
    const prev = idx > 0 ? HELP_PAGES[idx - 1] : null;
    const next = idx < HELP_PAGES.length - 1 ? HELP_PAGES[idx + 1] : null;

    const headerEl = document.getElementById("help-header");
    if (headerEl && IS_HELP_EMBED) { headerEl.classList.add("hidden"); }
    else if (headerEl) {
        headerEl.innerHTML = `
        <div class="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
            <div class="flex items-center gap-3 min-w-0">
                <button type="button" onclick="document.getElementById('help-sidebar').classList.toggle('hidden')"
                    class="lg:hidden p-2 rounded-lg bg-slate-800 border border-slate-700 text-slate-200">
                    <i data-lucide="menu" class="w-4 h-4"></i>
                </button>
                <a href="/static/help/index.html" class="p-2 rounded-xl bg-blue-600/20 border border-blue-500/30 shrink-0">
                    <img src="/static/favicon.svg" alt="Jellytag" class="w-5 h-5">
                </a>
                <div class="min-w-0">
                    <h1 class="font-bold text-white text-base sm:text-lg leading-tight truncate">
                        <span data-lang="fr">Jellytag — Documentation</span>
                        <span data-lang="en">Jellytag — Documentation</span>
                    </h1>
                    <div class="text-[11px] font-mono text-sky-400">Version ${HELP_VERSION}</div>
                </div>
            </div>
            <div class="flex items-center gap-2 shrink-0 ${IS_HELP_EMBED ? "mr-12" : ""}">
                <button type="button" id="help-lang-btn" onclick="toggleHelpLang()"
                    class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-mono font-semibold text-slate-200 transition">FR</button>
                <a href="/" class="${IS_HELP_EMBED ? "hidden" : "inline-flex"} px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium items-center gap-1.5 transition">
                    <i data-lucide="arrow-left" class="w-3.5 h-3.5"></i>
                    <span data-lang="fr">Application</span>
                    <span data-lang="en">Back to App</span>
                </a>
            </div>
        </div>`;
    }

    const sidebarEl = document.getElementById("help-sidebar");
    if (sidebarEl) {
        sidebarEl.innerHTML = `<nav class="space-y-1">
            ${HELP_PAGES.map(p => {
                const active = p.id === pageId;
                const cls = active
                    ? "bg-blue-600/20 text-blue-300 border-blue-500/40 font-semibold"
                    : "text-slate-300 hover:text-white hover:bg-slate-800/70 border-transparent";
                return `<a data-help-link="${p.file}" href="/static/help/${p.file}?lang=${CURRENT_HELP_LANG}"
                    class="flex items-center gap-2.5 px-3 py-2 rounded-xl border text-xs sm:text-sm transition ${cls}">
                    <i data-lucide="${p.icon}" class="w-4 h-4 shrink-0"></i>
                    <span data-lang="fr">${p.fr}</span>
                    <span data-lang="en">${p.en}</span>
                </a>`;
            }).join("")}
        </nav>`;
    }

    const pagerEl = document.getElementById("help-pager");
    if (pagerEl) {
        pagerEl.innerHTML = `
        <div class="pt-6 mt-6 border-t border-slate-800 flex items-center justify-between gap-3">
            ${prev ? `<a data-help-link="${prev.file}" href="/static/help/${prev.file}?lang=${CURRENT_HELP_LANG}"
                class="px-3.5 py-2.5 rounded-xl bg-[#111827] hover:border-blue-500/50 border border-slate-800 text-xs text-slate-200 inline-flex items-center gap-2 transition">
                <i data-lucide="arrow-left" class="w-3.5 h-3.5 text-blue-400"></i>
                <div>
                    <div class="text-[10px] text-slate-400"><span data-lang="fr">Précédent</span><span data-lang="en">Previous</span></div>
                    <div class="font-semibold"><span data-lang="fr">${prev.fr}</span><span data-lang="en">${prev.en}</span></div>
                </div>
            </a>` : `<div></div>`}
            ${next ? `<a data-help-link="${next.file}" href="/static/help/${next.file}?lang=${CURRENT_HELP_LANG}"
                class="px-3.5 py-2.5 rounded-xl bg-[#111827] hover:border-blue-500/50 border border-slate-800 text-xs text-slate-200 inline-flex items-center gap-2 text-right transition">
                <div>
                    <div class="text-[10px] text-slate-400"><span data-lang="fr">Suivant</span><span data-lang="en">Next</span></div>
                    <div class="font-semibold"><span data-lang="fr">${next.fr}</span><span data-lang="en">${next.en}</span></div>
                </div>
                <i data-lucide="arrow-right" class="w-3.5 h-3.5 text-blue-400"></i>
            </a>` : `<div></div>`}
        </div>`;
    }

    applyHelpLang(CURRENT_HELP_LANG);
    if (IS_HELP_EMBED && window.parent && typeof window.parent.onHelpPageChange === "function") {
        window.parent.onHelpPageChange(pageId);
    }
    if (typeof lucide !== "undefined") lucide.createIcons();
}

function applyHelpLang(lang) {
    CURRENT_HELP_LANG = lang === "en" ? "en" : "fr";
    localStorage.setItem("jellytag_help_lang", CURRENT_HELP_LANG);
    document.documentElement.lang = CURRENT_HELP_LANG;
    document.querySelectorAll("[data-lang]").forEach(el => {
        el.classList.toggle("hidden", el.getAttribute("data-lang") !== CURRENT_HELP_LANG);
    });
    document.querySelectorAll("[data-help-link]").forEach(a => {
        a.href = `/static/help/${a.getAttribute("data-help-link")}?lang=${CURRENT_HELP_LANG}${IS_HELP_EMBED ? "&embed=1" : ""}`;
    });
    const btn = document.getElementById("help-lang-btn");
    if (btn) btn.textContent = CURRENT_HELP_LANG.toUpperCase();
    const pBtn = IS_HELP_EMBED ? window.parent?.document?.getElementById("help-modal-lang-btn") : null;
    if (pBtn) pBtn.textContent = CURRENT_HELP_LANG.toUpperCase();
}

function toggleHelpLang() {
    applyHelpLang(CURRENT_HELP_LANG === "fr" ? "en" : "fr");
}

document.addEventListener("keydown", (e) => { if (e.key === "Escape" && IS_HELP_EMBED && window.parent?.closeHelpModal) window.parent.closeHelpModal(); });
