// --- AUTOCOMPLÉTION DES TAGS & RENOMMAGE DE CHAMPS EN MASSE ---

let AC_ACTIVE_INPUT = null;
let AC_ITEMS = [];
let AC_ACTIVE_INDEX = 0;
let AC_INTERACTING_MENU = false;
let AC_TOUCH_START = null;
let LAST_IS_MOBILE = window.innerWidth < 768;

function getTagAutocompleteMenu() {
    let menu = document.getElementById("tag-autocomplete-menu");
    if (!menu) {
        menu = document.createElement("div");
        menu.id = "tag-autocomplete-menu";
        menu.className = "fixed z-[80] hidden rounded-xl bg-[#0d1528] border border-blue-500/40 shadow-2xl overflow-hidden backdrop-blur touch-manipulation select-none";

        const markInteracting = () => { AC_INTERACTING_MENU = true; };
        const clearInteracting = () => { setTimeout(() => { AC_INTERACTING_MENU = false; }, 120); };
        menu.addEventListener("pointerdown", markInteracting);
        menu.addEventListener("touchstart", markInteracting, { passive: true });
        menu.addEventListener("pointerup", clearInteracting);
        menu.addEventListener("touchend", clearInteracting, { passive: true });
        menu.addEventListener("pointercancel", clearInteracting);

        document.body.appendChild(menu);
    }
    return menu;
}

function closeTagAutocomplete() {
    AC_ACTIVE_INPUT = null;
    AC_ITEMS = [];
    AC_ACTIVE_INDEX = 0;
    AC_INTERACTING_MENU = false;
    AC_TOUCH_START = null;
    const menu = document.getElementById("tag-autocomplete-menu");
    if (menu) {
        menu.classList.add("hidden");
        menu.innerHTML = "";
    }
}

function applyTagAutocomplete(idx) {
    if (!AC_ACTIVE_INPUT || idx < 0 || idx >= AC_ITEMS.length) return;
    const chosen = AC_ITEMS[idx];
    const targetInput = AC_ACTIVE_INPUT;
    if (targetInput.id === "modal-genre" && targetInput.value.includes("/")) {
        const parts = targetInput.value.split("/").map(s => s.trim()).filter(Boolean);
        parts.pop();
        if (!parts.some(p => p.toLowerCase() === chosen.value.toLowerCase())) {
            parts.push(chosen.value);
        }
        targetInput.value = parts.join(" / ");
    } else {
        targetInput.value = chosen.value;
    }
    closeTagAutocomplete();
    targetInput.focus();
    if (["modal-album", "modal-artist", "modal-album-artist"].includes(targetInput.id)) {
        syncAlbumCoverSuggestion();
    }
}

function highlightTagAutocompleteItem(idx) {
    if (idx < 0 || idx >= AC_ITEMS.length) return;
    AC_ACTIVE_INDEX = idx;
    const menu = document.getElementById("tag-autocomplete-menu");
    if (!menu) return;
    menu.querySelectorAll("[data-ac-idx]").forEach(row => {
        const rowIdx = Number(row.dataset.acIdx);
        const isActive = rowIdx === AC_ACTIVE_INDEX;
        row.classList.toggle("bg-blue-600/25", isActive);
        row.classList.toggle("text-white", isActive);
        row.classList.toggle("border-l-2", isActive);
        row.classList.toggle("border-blue-400", isActive);
        row.classList.toggle("text-slate-300", !isActive);
        const kbd = row.querySelector("[data-ac-kbd]");
        if (kbd) kbd.classList.toggle("hidden", !isActive);
    });
}

function positionTagAutocompleteMenu() {
    const menu = document.getElementById("tag-autocomplete-menu");
    if (!menu || !AC_ACTIVE_INPUT || !AC_ITEMS.length) return;

    const rect = AC_ACTIVE_INPUT.getBoundingClientRect();
    const viewportH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    const desiredWidth = Math.min(Math.max(rect.width, 240), window.innerWidth - 16);
    const clampedLeft = Math.max(8, Math.min(rect.left, window.innerWidth - desiredWidth - 8));
    menu.style.left = `${clampedLeft}px`;
    menu.style.width = `${desiredWidth}px`;

    const menuHeight = menu.offsetHeight || 180;
    if (rect.bottom + menuHeight + 8 > viewportH && rect.top > menuHeight + 8) {
        menu.style.top = `${rect.top - menuHeight - 4}px`;
    } else {
        menu.style.top = `${rect.bottom + 4}px`;
    }
}

function onAcItemTouchStart(event, idx) {
    AC_INTERACTING_MENU = true;
    const touch = event.touches && event.touches[0];
    AC_TOUCH_START = touch ? { x: touch.clientX, y: touch.clientY, idx } : { x: 0, y: 0, idx };
    highlightTagAutocompleteItem(idx);
}

function onAcItemTouchEnd(event, idx) {
    const touch = event.changedTouches && event.changedTouches[0];
    const start = AC_TOUCH_START;
    AC_TOUCH_START = null;
    if (start && start.idx === idx && touch) {
        const dx = Math.abs(touch.clientX - start.x);
        const dy = Math.abs(touch.clientY - start.y);
        if (dx < 10 && dy < 10) {
            event.preventDefault();
            applyTagAutocomplete(idx);
        }
    }
}

function renderTagAutocompleteMenu() {
    const menu = getTagAutocompleteMenu();
    if (!AC_ACTIVE_INPUT || !AC_ITEMS.length) {
        menu.classList.add("hidden");
        return;
    }

    const rowsHtml = AC_ITEMS.map((item, idx) => {
        const isActive = idx === AC_ACTIVE_INDEX;
        return `
        <div data-ac-idx="${idx}"
            onmousedown="if(event.button===0){ event.preventDefault(); applyTagAutocomplete(${idx}); }"
            onclick="applyTagAutocomplete(${idx})"
            ontouchstart="onAcItemTouchStart(event, ${idx})"
            ontouchend="onAcItemTouchEnd(event, ${idx})"
            onpointerenter="if(event.pointerType==='mouse') highlightTagAutocompleteItem(${idx})"
            class="px-3 py-2.5 sm:py-2 cursor-pointer flex items-center justify-between gap-2 text-xs transition active:bg-blue-600/35 ${isActive ? 'bg-blue-600/25 text-white border-l-2 border-blue-400' : 'text-slate-300 hover:bg-slate-800/70'}">
            <div class="min-w-0 flex-1 pointer-events-none">
                <div data-i18n-ignore class="font-medium truncate">${escapeHtml(item.value)}</div>
                ${item.sub ? `<div class="text-[10px] text-slate-400 truncate">${escapeHtml(item.sub)}</div>` : ""}
            </div>
            <kbd data-ac-kbd class="${isActive ? '' : 'hidden'} hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono rounded bg-blue-500/20 border border-blue-400/30 text-blue-300 shrink-0 pointer-events-none">Tab ⇥</kbd>
            <span class="sm:hidden text-[11px] text-blue-400 shrink-0 pointer-events-none">↵</span>
        </div>`;
    }).join("");

    menu.innerHTML = `
        <div class="px-3 py-1 bg-[#090e1a]/90 border-b border-slate-800 flex items-center justify-between text-[10px] text-slate-400">
            <span>Suggestions en base</span>
            <span class="hidden sm:inline"><kbd class="px-1 py-0.2 rounded bg-slate-800 border border-slate-700 font-mono text-slate-300">Tab</kbd> ou clic</span>
            <span class="sm:hidden">Toucher pour choisir</span>
        </div>
        <div class="max-h-52 overflow-y-auto overscroll-contain divide-y divide-slate-800/50">
            ${rowsHtml}
        </div>
    `;

    menu.classList.remove("hidden");
    positionTagAutocompleteMenu();
}

function bindTagAutocompleteInput(input, type) {
    if (!input || input.dataset.acBound === "1") return;
    input.dataset.acBound = "1";
    input.setAttribute("autocomplete", "off");

    let acTimer = null;
    input.addEventListener("input", () => {
        const val = input.value;
        if (!val.trim()) {
            closeTagAutocomplete();
            return;
        }
        if (acTimer) clearTimeout(acTimer);
        acTimer = setTimeout(async () => {
            let artistHint = "";
            if (type === "album") {
                if (input.dataset?.inlineTrackId) {
                    const pfx = input.dataset.inlinePrefix || "d";
                    artistHint = document.getElementById(`${pfx}-inline-artist-${input.dataset.inlineTrackId}`)?.value || "";
                } else {
                    artistHint = document.getElementById("modal-artist")?.value || document.getElementById("modal-album-artist")?.value || "";
                }
            }
            const queryToken = (type === "genre" && input.id === "modal-genre" && val.includes("/"))
                ? (val.split("/").pop() || "").trim()
                : val.trim();
            if (!queryToken) {
                closeTagAutocomplete();
                return;
            }
            try {
                const params = new URLSearchParams({ field: type, q: queryToken, artist_hint: artistHint });
                const res = await apiFetch(`/api/tracks/autocomplete?${params.toString()}`);
                if (res.ok && document.activeElement === input) {
                    AC_ACTIVE_INPUT = input;
                    AC_ITEMS = await res.json();
                    AC_ACTIVE_INDEX = 0;
                    renderTagAutocompleteMenu();
                }
            } catch (_) {}
        }, 120);
    });

    input.addEventListener("keydown", (e) => {
        if (AC_ACTIVE_INPUT !== input || !AC_ITEMS.length) return;

        if (e.key === "Tab") {
            e.preventDefault();
            applyTagAutocomplete(AC_ACTIVE_INDEX);
        } else if (e.key === "ArrowDown") {
            e.preventDefault();
            highlightTagAutocompleteItem((AC_ACTIVE_INDEX + 1) % AC_ITEMS.length);
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            highlightTagAutocompleteItem((AC_ACTIVE_INDEX - 1 + AC_ITEMS.length) % AC_ITEMS.length);
        } else if (e.key === "Enter") {
            e.preventDefault();
            applyTagAutocomplete(AC_ACTIVE_INDEX);
        } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            closeTagAutocomplete();
        }
    });

    input.addEventListener("blur", () => {
        setTimeout(() => {
            if (!AC_INTERACTING_MENU && AC_ACTIVE_INPUT === input) {
                closeTagAutocomplete();
            }
        }, 200);
    });
}

function rebindRenameFieldAutocomplete() {
    const fieldType = document.getElementById("rename-field-type")?.value || "genre";
    const acType = fieldType;
    ["rename-field-source", "rename-field-target"].forEach(id => {
        const input = document.getElementById(id);
        if (!input) return;
        delete input.dataset.acBound;
        bindTagAutocompleteInput(input, acType);
    });
}

function onRenameFieldTypeChange() {
    closeTagAutocomplete();
    rebindRenameFieldAutocomplete();
}

async function applyFieldRename() {
    if (typeof SELECTED_LIBRARY_ID !== "undefined" && SELECTED_LIBRARY_ID && typeof MUSIC_LIBRARIES_CACHE !== "undefined") {
        const selLib = (MUSIC_LIBRARIES_CACHE || []).find(l => String(l.id) === String(SELECTED_LIBRARY_ID));
        if (selLib && selLib.readonly) {
            showErrorToast("Bibliothèque en lecture seule", "Aucune modification possible sur une bibliothèque :ro.");
            return;
        }
    }
    const field = document.getElementById("rename-field-type")?.value || "genre";
    const sourceVal = (document.getElementById("rename-field-source")?.value || "").trim();
    const targetVal = (document.getElementById("rename-field-target")?.value || "").trim();
    const caseSensitive = Boolean(document.getElementById("rename-field-case-sensitive")?.checked);

    if (!sourceVal) {
        showErrorToast("Valeur source manquante", "Saisis ou sélectionne la valeur à renommer.");
        return;
    }

    setButtonLoading("btn-apply-field-rename", true, "Renommage...");
    try {
        const res = await apiFetch("/api/tracks/rename-field", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                field,
                source_value: sourceVal,
                target_value: targetVal,
                case_sensitive: caseSensitive,
            }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast("Échec du renommage", data.detail || res.statusText);
            return;
        }

        if (applyTrackUpdatesFromApi(data)) {
            COVER_CACHE_TS = Date.now();
            await loadAtlasManifest();
            updateMissingCounters();
            renderLibrary();
        } else {
            await loadTracks();
        }

        const updatedCount = Number(data.updated_count || (data.updated_tracks || []).length || 0);
        showInfoToast(
            "Champ renommé",
            `${updatedCount} ${updatedCount > 1 ? "pistes mises à jour" : "piste mise à jour"} (${sourceVal} → ${targetVal || "vide"}).`
        );
    } finally {
        setButtonLoading("btn-apply-field-rename", false);
    }
}

function initTagAutocomplete() {
    const fields = [
        { id: "modal-title", type: "title" },
        { id: "modal-artist", type: "artist" },
        { id: "modal-album-artist", type: "album_artist" },
        { id: "modal-album", type: "album" },
        { id: "modal-genre", type: "genre" },
    ];

    fields.forEach(({ id, type }) => {
        const input = document.getElementById(id);
        if (input) bindTagAutocompleteInput(input, type);
    });
    rebindRenameFieldAutocomplete();

    document.addEventListener("pointerdown", (e) => {
        if (!AC_ACTIVE_INPUT) return;
        const menu = document.getElementById("tag-autocomplete-menu");
        if (e.target === AC_ACTIVE_INPUT || (menu && menu.contains(e.target))) return;
        closeTagAutocomplete();
    }, true);

    document.addEventListener("scroll", (e) => {
        if (!AC_ACTIVE_INPUT || !AC_ITEMS.length) return;
        const menu = document.getElementById("tag-autocomplete-menu");
        if (menu && menu.contains(e.target)) return;
        positionTagAutocompleteMenu();
    }, true);

    if (window.visualViewport) {
        window.visualViewport.addEventListener("resize", () => {
            if (AC_ACTIVE_INPUT && AC_ITEMS.length) positionTagAutocompleteMenu();
        });
    }

    window.addEventListener("resize", () => {
        if (AC_ACTIVE_INPUT && AC_ITEMS.length) positionTagAutocompleteMenu();
        const nowMobile = window.innerWidth < 768;
        if (nowMobile !== LAST_IS_MOBILE) {
            LAST_IS_MOBILE = nowMobile;
            if (CURRENT_VIEW === "tracks") renderLibrary();
        }
    });
}