#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

RUN_PERF=1
RUN_I18N=1
SAVE_BASELINE=0
STRICT=0
CONTAINER="${JELLYTAG_CONTAINER:-jellytag_web}"
BASE_URL="${JELLYTAG_URL:-http://127.0.0.1:1233}"
BASELINE_FILE="$ROOT_DIR/.benchmark-baseline.json"

for arg in "$@"; do
    case "$arg" in
        --perf-only) RUN_I18N=0 ;;
        --i18n-only) RUN_PERF=0 ;;
        --save-baseline) SAVE_BASELINE=1 ;;
        --strict) STRICT=1 ;;
        -h|--help)
            echo "Usage: ./benchmark.sh [--perf-only] [--i18n-only] [--save-baseline] [--strict]"
            exit 0
            ;;
        *)
            echo "Option inconnue: $arg" >&2
            exit 2
            ;;
    esac
done

DOCKER_CMD="docker"
if ! docker ps >/dev/null 2>&1; then
    DOCKER_CMD="sudo docker"
fi

EXIT_CODE=0

# ============================================================================
# 1. BENCHMARK PERFORMANCES
# ============================================================================
if [ "$RUN_PERF" -eq 1 ]; then
    echo "============================================================"
    echo " 1. BENCHMARK PERFORMANCES ($CONTAINER)"
    echo "============================================================"

    PERF_JSON=$($DOCKER_CMD exec -i "$CONTAINER" python3 - << 'PYEOF'
import json, time, urllib.request
from sqlalchemy import text
from backend import database
from backend.routers import duplicates

results = {}

def bench(name, fn):
    t0 = time.perf_counter()
    meta = fn()
    dt = round((time.perf_counter() - t0) * 1000.0, 1)
    results[name] = {"ms": dt, "meta": meta}

# HTTP local (dans le conteneur)
for label, path in [("http:index", "/"), ("http:boot_status", "/api/boot-status")]:
    def _req(p=path):
        with urllib.request.urlopen(f"http://127.0.0.1:1233{p}", timeout=10) as r:
            body = r.read()
            return f"HTTP {r.status} ({len(body)} B)"
    try:
        bench(label, _req)
    except Exception as e:
        results[label] = {"ms": -1, "meta": f"ERR: {e}"}

db = database.SessionLocal()
try:
    bench("db:tracks_count", lambda: f"{db.execute(text('SELECT count(*) FROM tracks')).scalar()} pistes")
    bench("db:fp_count", lambda: f"{db.execute(text('SELECT count(*) FROM track_fingerprints WHERE fp_bytes IS NOT NULL')).scalar()} empreintes")

    for mode in ("tracks", "albums", "artists", "fingerprint"):
        def _run_dup(m=mode):
            res = duplicates.detect_duplicates(
                mode=m, threshold=90, allow_cross_library=False,
                library_id=None, q="", user="admin", db=db
            )
            return f"{len(res)} paires"
        bench(f"dedup:{mode}", _run_dup)
finally:
    db.close()

print(json.dumps(results))
PYEOF
    )

    python3 - "$PERF_JSON" "$BASELINE_FILE" "$SAVE_BASELINE" "$STRICT" << 'PYEOF' || EXIT_CODE=1
import json, os, sys

cur = json.loads(sys.argv[1])
baseline_path = sys.argv[2]
save_baseline = sys.argv[3] == "1"
strict = sys.argv[4] == "1"

# Seuils absolus par défaut (ms) si pas de baseline
DEFAULT_BUDGET_MS = {
    "http:index": 250,
    "http:boot_status": 150,
    "db:tracks_count": 100,
    "db:fp_count": 100,
    "dedup:tracks": 800,
    "dedup:albums": 600,
    "dedup:artists": 500,
    "dedup:fingerprint": 2500,
}

base = {}
if os.path.isfile(baseline_path):
    try:
        base = json.load(open(baseline_path, encoding="utf-8"))
    except Exception:
        base = {}

print(f"{'Test':20s} {'Actuel':>10s} {'Baseline':>10s} {'Delta':>10s}  {'Statut':10s} Détail")
print("-" * 78)

has_regression = False
for k, v in cur.items():
    ms = v["ms"]
    meta = v["meta"]
    b_ms = base.get(k, {}).get("ms") if isinstance(base.get(k), dict) else None

    if ms < 0:
        status = "ERREUR"
        delta_s = "-"
        has_regression = True
    elif b_ms is not None and b_ms > 0:
        diff = ms - b_ms
        pct = (diff / b_ms) * 100.0
        delta_s = f"{pct:+.0f}%"
        if pct > 30.0 and diff > 50.0:
            status = "REGRESSION"
            has_regression = True
        elif pct > 15.0 and diff > 25.0:
            status = "WARN"
        else:
            status = "OK"
    else:
        budget = DEFAULT_BUDGET_MS.get(k, 1000)
        delta_s = "-"
        if ms > budget:
            status = f">{budget}ms"
            has_regression = True
        else:
            status = "OK"

    b_str = f"{b_ms:7.1f} ms" if b_ms is not None else "       -"
    ms_str = f"{ms:7.1f} ms" if ms >= 0 else "     ERR"
    print(f"{k:20s} {ms_str:>10s} {b_str:>10s} {delta_s:>10s}  {status:10s} {meta}")

if save_baseline:
    with open(baseline_path, "w", encoding="utf-8") as f:
        json.dump(cur, f, indent=2)
    print(f"\n[OK] Baseline enregistrée dans {baseline_path}")
elif not os.path.isfile(baseline_path):
    print(f"\n[Info] Lance './benchmark.sh --save-baseline' pour figer cette référence.")

if strict and has_regression:
    sys.exit(1)
PYEOF
fi

# ============================================================================
# 2. AUDIT I18N (CHAÎNES NON TRADUITES)
# ============================================================================
if [ "$RUN_I18N" -eq 1 ]; then
    echo ""
    echo "============================================================"
    echo " 2. AUDIT I18N (frontend/index.html & frontend/*.js)"
    echo "============================================================"

    python3 - "$ROOT_DIR" "$STRICT" << 'PYEOF' || EXIT_CODE=1
import glob, os, re, sys
from html.parser import HTMLParser

root = sys.argv[1]
strict = sys.argv[2] == "1"

i18n_path = os.path.join(root, "frontend", "i18n.js")
i18n_src = open(i18n_path, encoding="utf-8").read()

# Extraire les clés de FR_TO_EN
fr_keys = set()
m_block = re.search(r"const\s+FR_TO_EN\s*=\s*\{(.*?)\n    \};", i18n_src, re.S)
if m_block:
    for km in re.finditer(r'^\s*"((?:[^"\\]|\\.)*)"\s*:', m_block.group(1), re.M):
        import json as _json; key = _json.loads('"' + km.group(1) + '"')
        fr_keys.add(key.strip())

# Mots/indices typiquement français pour filtrer le bruit technique (URLs, CSS, identifiants)
FR_ACCENT_RX = re.compile(r"[àâäçéèêëîïôöùûüÿœæÀÂÄÇÉÈÊËÎÏÔÖÙÛÜŸŒÆ«»]")
FR_WORDS_RX = re.compile(
    r"\b(les|des|une|dans|pour|avec|sans|sur|par|pistes?|biblioth[eè]ques?|doublons?|"
    r"rechercher|supprimer|enregistrer|annuler|fermer|ouvrir|appliquer|tout|aucun[e]?|"
    r"erreur|chargement|analyse|filtre|trier|cible|importer|exporter|param[eè]tres?)\b",
    re.I,
)

def looks_like_untranslated_fr(txt: str) -> bool:
    t = re.sub(r"\s+", " ", (txt or "")).strip()
    if len(t) < 2:
        return False
    if t in fr_keys:
        return False
    # Ignore variables, chemins, URLs, codes purs
    if re.fullmatch(r"[\d\s.,:%/()+\-–—→←↓↑•|]+", t):
        return False
    if t.startswith(("http://", "https://", "/", "./", "#")):
        return False
    if "${" in t or "{{" in t:
        return False
    return bool(FR_ACCENT_RX.search(t) or FR_WORDS_RX.search(t))

missing = {}  # text -> list of "file:line"

# --- A. Scan frontend/index.html ---
class HtmlTextScanner(HTMLParser):
    def __init__(self):
        super().__init__()
        self.skip_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "code", "pre"):
            self.skip_depth += 1
        line = self.getpos()[0]
        for k, v in attrs:
            if k in ("title", "placeholder", "aria-label") and v:
                val = re.sub(r"\s+", " ", v).strip()
                if looks_like_untranslated_fr(val):
                    missing.setdefault(val, []).append(f"frontend/index.html:{line} [{k}]")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "code", "pre") and self.skip_depth > 0:
            self.skip_depth -= 1

    def handle_data(self, data):
        if self.skip_depth > 0:
            return
        val = re.sub(r"\s+", " ", data).strip()
        if looks_like_untranslated_fr(val):
            line = self.getpos()[0]
            missing.setdefault(val, []).append(f"frontend/index.html:{line}")

html_path = os.path.join(root, "frontend", "index.html")
HtmlTextScanner().feed(open(html_path, encoding="utf-8").read())

# --- B. Scan frontend/*.js (hors i18n.js, sw.js, *.min.js) ---
UI_CALL_RX = re.compile(
    r'(?:showErrorToast|showSuccessToast|showInfoToast|showWarningToast|setButtonLoading|confirm|alert)\s*\(([^;\n]{1,300})'
)
STR_LIT_RX = re.compile(r'"((?:[^"\\]|\\.){2,160})"|\'((?:[^\'\\]|\\.){2,160})\'')

for p in sorted(glob.glob(os.path.join(root, "frontend", "*.js"))):
    bn = os.path.basename(p)
    if bn in ("i18n.js", "sw.js") or ".min." in bn:
        continue
    for lineno, line in enumerate(open(p, encoding="utf-8"), 1):
        stripped = line.strip()
        if stripped.startswith("//") or stripped.startswith("*"):
            continue
        for call_m in UI_CALL_RX.finditer(line):
            for sm in STR_LIT_RX.finditer(call_m.group(1)):
                raw = sm.group(1) if sm.group(1) is not None else sm.group(2)
                val = re.sub(r"\s+", " ", raw).strip()
                if looks_like_untranslated_fr(val):
                    missing.setdefault(val, []).append(f"frontend/{bn}:{lineno}")

print(f"Clés FR_TO_EN chargées : {len(fr_keys)}")
print(f"Chaînes suspectes non traduites : {len(missing)}\n")

if missing:
    for txt, locs in sorted(missing.items(), key=lambda x: x[1][0]):
        loc_str = ", ".join(locs[:3]) + (f" (+{len(locs)-3})" if len(locs) > 3 else "")
        print(f"  - {loc_str}")
        print(f"      {txt!r}")

    print("\n--- Snippet prêt à coller dans frontend/i18n.js (FR_TO_EN) ---")
    for txt in sorted(missing.keys()):
        print(f'        "{txt}": "",')

    if strict:
        sys.exit(1)
else:
    print("[OK] Aucune chaîne française non traduite détectée.")
PYEOF
fi

exit "$EXIT_CODE"
