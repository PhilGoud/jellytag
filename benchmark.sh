#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

RUN_PERF=1
RUN_API=1
RUN_PROVIDERS=1
RUN_YTDLP=1
RUN_I18N=1
ONLY_MODE=0
SKIP_NETWORK=0
SKIP_STAGE=0
SAVE_BASELINE=0
STRICT=0
VERBOSE=0

CONTAINER="${JELLYTAG_CONTAINER:-jellytag_web}"
BASE_URL="${JELLYTAG_URL:-http://127.0.0.1:1233}"
BASELINE_FILE="$ROOT_DIR/.benchmark-baseline.json"
YTDLP_QUERY="${YTDLP_TEST_QUERY:-Daft Punk One More Time}"
YTDLP_VIDEO_ID="${YTDLP_TEST_VIDEO_ID:-}"
YTDLP_PLAYLIST="${YTDLP_TEST_PLAYLIST:-}"

enable_only() {
    if [ "$ONLY_MODE" -eq 0 ]; then
        RUN_PERF=0
        RUN_API=0
        RUN_PROVIDERS=0
        RUN_YTDLP=0
        RUN_I18N=0
        ONLY_MODE=1
    fi
}

for arg in "$@"; do
    case "$arg" in
        --perf-only) enable_only; RUN_PERF=1 ;;
        --api-only) enable_only; RUN_API=1 ;;
        --providers-only) enable_only; RUN_PROVIDERS=1 ;;
        --ytdlp-only) enable_only; RUN_YTDLP=1 ;;
        --i18n-only) enable_only; RUN_I18N=1 ;;
        --skip-network) SKIP_NETWORK=1 ;;
        --skip-stage) SKIP_STAGE=1 ;;
        --save-baseline) SAVE_BASELINE=1 ;;
        --strict) STRICT=1 ;;
        --verbose|-v) VERBOSE=1 ;;
        -h|--help)
            cat << 'USAGE'
Usage: ./benchmark.sh [options]
  --perf-only       Benchmarks perf DB/dedup/HTTP uniquement
  --api-only        Garde-fous auth + toutes les API internes GET du front
  --providers-only  Tests metadata providers + proxy-image + AcoustID
  --ytdlp-only      Parcours yt-dlp exact du front (avec & sans cookies)
  --i18n-only       Audit i18n frontend uniquement
  --skip-network    Ignore providers et yt-dlp (hors-ligne / rapide)
  --skip-stage      Saute le téléchargement complet POST /api/ytdlp/stage
  --save-baseline   Enregistre la référence perf dans .benchmark-baseline.json
  --strict          Exit 1 sur tout FAIL, REGRESSION ou chaîne i18n manquante
  --verbose, -v     Affiche les détails supplémentaires

Variables d'environnement optionnelles :
  JELLYTAG_CONTAINER   Nom du conteneur (défaut: jellytag_web)
  JELLYTAG_URL         URL interne HTTP (défaut: http://127.0.0.1:1233)
  YTDLP_TEST_QUERY     Requête yt-dlp (défaut: "Daft Punk One More Time")
  YTDLP_TEST_VIDEO_ID  Force un video_id précis (ex: xJxPJlzgI3w)
  YTDLP_TEST_PLAYLIST  URL/ID playlist publique pour tester playlist-meta
USAGE
            exit 0
            ;;
        *)
            echo "Option inconnue: $arg (essaie --help)" >&2
            exit 2
            ;;
    esac
done

if [ "$SKIP_NETWORK" -eq 1 ]; then
    RUN_PROVIDERS=0
    RUN_YTDLP=0
fi

NEED_DOCKER=0
if [ "$RUN_PERF" -eq 1 ] || [ "$RUN_API" -eq 1 ] || [ "$RUN_PROVIDERS" -eq 1 ] || [ "$RUN_YTDLP" -eq 1 ]; then
    NEED_DOCKER=1
fi

DOCKER_CMD="docker"
if [ "$NEED_DOCKER" -eq 1 ] && ! docker ps >/dev/null 2>&1; then
    DOCKER_CMD="sudo docker"
fi

REPORT_TMP="$(mktemp)"
I18N_TMP="$(mktemp)"
trap 'rm -f "$REPORT_TMP" "$I18N_TMP"' EXIT

# ============================================================================
# SECTIONS 1 à 4 : EXÉCUTION UNIQUE DANS LE CONTENEUR
# ============================================================================
if [ "$NEED_DOCKER" -eq 1 ]; then
    $DOCKER_CMD exec -i \
        -e BM_RUN_PERF="$RUN_PERF" \
        -e BM_RUN_API="$RUN_API" \
        -e BM_RUN_PROVIDERS="$RUN_PROVIDERS" \
        -e BM_RUN_YTDLP="$RUN_YTDLP" \
        -e BM_SKIP_STAGE="$SKIP_STAGE" \
        -e BM_BASE_URL="$BASE_URL" \
        -e BM_VERBOSE="$VERBOSE" \
        -e BM_YTDLP_QUERY="$YTDLP_QUERY" \
        -e BM_YTDLP_VIDEO_ID="$YTDLP_VIDEO_ID" \
        -e BM_YTDLP_PLAYLIST="$YTDLP_PLAYLIST" \
        "$CONTAINER" python3 - << 'PYEOF' > "$REPORT_TMP"
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from sqlalchemy import text

from backend import database
from backend import state as app_state
from backend.routers import duplicates

RUN_PERF = os.environ.get("BM_RUN_PERF") == "1"
RUN_API = os.environ.get("BM_RUN_API") == "1"
RUN_PROVIDERS = os.environ.get("BM_RUN_PROVIDERS") == "1"
RUN_YTDLP = os.environ.get("BM_RUN_YTDLP") == "1"
SKIP_STAGE = os.environ.get("BM_SKIP_STAGE") == "1"
BASE_URL = os.environ.get("BM_BASE_URL", "http://127.0.0.1:1233").rstrip("/")
VERBOSE = os.environ.get("BM_VERBOSE") == "1"
YTDLP_QUERY = os.environ.get("BM_YTDLP_QUERY", "Daft Punk One More Time")
YTDLP_VIDEO_ID = os.environ.get("BM_YTDLP_VIDEO_ID", "").strip()
YTDLP_PLAYLIST = os.environ.get("BM_YTDLP_PLAYLIST", "").strip()

report = {
    "perf": {},
    "api": [],
    "providers": [],
    "ytdlp": [],
    "ytdlp_versions": {},
    "uncovered_routes": [],
    "legacy_routes": [],
    "covered_routes": [],
    "counts": {"OK": 0, "WARN": 0, "FAIL": 0, "SKIP": 0},
}

def bump(status: str):
    report["counts"][status] = report["counts"].get(status, 0) + 1

def add_item(section: str, name: str, status: str, ms: float, detail: str):
    report[section].append({
        "name": name,
        "status": status,
        "ms": round(ms, 1),
        "detail": detail,
    })
    bump(status)

def http_req(
    path: str,
    token: str | None = None,
    method: str = "GET",
    json_body: dict | None = None,
    headers: dict | None = None,
    timeout: int = 20,
    read_limit: int = 4 * 1024 * 1024,
):
    url = f"{BASE_URL}{path}"
    hdrs = {"Accept": "*/*"}
    if token:
        hdrs["Authorization"] = f"Bearer {token}"
    data_bytes = None
    if json_body is not None:
        data_bytes = json.dumps(json_body).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, data=data_bytes, headers=hdrs, method=method)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = r.read(read_limit)
            ms = (time.perf_counter() - t0) * 1000.0
            return r.status, {k.lower(): v for k, v in r.headers.items()}, data, ms, ""
    except urllib.error.HTTPError as e:
        body = b""
        try:
            body = e.read(512)
        except Exception:
            pass
        ms = (time.perf_counter() - t0) * 1000.0
        txt = body.decode("utf-8", "ignore").replace("\n", " ").strip()[:160]
        return e.code, {k.lower(): v for k, v in (e.headers or {}).items()}, body, ms, txt
    except Exception as e:
        ms = (time.perf_counter() - t0) * 1000.0
        return 0, {}, b"", ms, str(e).replace("\n", " ")[:160]

def http_ndjson_read(path: str, token: str, timeout: int = 60):
    url = f"{BASE_URL}{path}"
    req = urllib.request.Request(
        url,
        headers={"Authorization": f"Bearer {token}", "Accept": "application/x-ndjson, text/event-stream, */*"},
        method="GET",
    )
    t0 = time.perf_counter()
    events = []
    done_evt = None
    err_evt = None
    ctype = ""
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            ctype = (r.headers.get("Content-Type") or "").lower()
            status = r.status
            for raw_line in r:
                line = raw_line.decode("utf-8", "ignore").strip()
                if not line:
                    continue
                if line.startswith("data:"):
                    line = line[5:].strip()
                try:
                    evt = json.loads(line)
                except Exception:
                    continue
                if isinstance(evt, dict):
                    events.append(evt)
                    etype = evt.get("type")
                    if etype == "done":
                        done_evt = evt
                        break
                    if etype == "error":
                        err_evt = evt
                        break
        ms = (time.perf_counter() - t0) * 1000.0
        return status, ctype, events, done_evt, err_evt, ms, ""
    except urllib.error.HTTPError as e:
        ms = (time.perf_counter() - t0) * 1000.0
        return e.code, ctype, events, done_evt, err_evt, ms, str(e)[:140]
    except Exception as e:
        ms = (time.perf_counter() - t0) * 1000.0
        return 0, ctype, events, done_evt, err_evt, ms, str(e)[:140]

def count_json_items(data: bytes) -> tuple[bool, int, str]:
    try:
        obj = json.loads(data.decode("utf-8"))
    except Exception as e:
        return False, 0, f"JSON invalide ({e})"
    if isinstance(obj, list):
        return True, len(obj), f"{len(obj)} item(s)"
    if isinstance(obj, dict):
        for k in ("results", "candidates", "items", "tracks", "albums", "artists", "photos", "matches", "lyrics", "sources", "entries", "libraries"):
            if isinstance(obj.get(k), list):
                return True, len(obj[k]), f"{k}={len(obj[k])}"
        return True, len(obj), f"dict({len(obj)} clés)"
    return True, 1, type(obj).__name__

def extract_ndjson_results(done_evt: dict | None) -> list[dict]:
    if not isinstance(done_evt, dict):
        return []
    for k in ("results", "candidates", "items"):
        val = done_evt.get(k)
        if isinstance(val, list):
            return val
    return []

def build_query_from_openapi(openapi: dict, route_path: str, overrides: dict, defaults: dict) -> str:
    op = ((openapi.get("paths") or {}).get(route_path) or {}).get("get") or {}
    params = op.get("parameters") or []
    qs = {}
    for p in params:
        if p.get("in") != "query":
            continue
        pname = p.get("name")
        if pname in overrides and overrides[pname] is not None:
            qs[pname] = str(overrides[pname])
        elif p.get("required") and pname in defaults and defaults[pname] is not None:
            qs[pname] = str(defaults[pname])
        elif pname in defaults and pname in ("q", "query", "artist", "album", "title", "mode", "threshold", "allow_cross_library", "limit", "live", "field", "url_or_id", "duration"):
            if defaults[pname] is not None and defaults[pname] != "":
                qs[pname] = str(defaults[pname])
    return f"?{urllib.parse.urlencode(qs)}" if qs else ""

def mark_covered(route: str):
    if route not in report["covered_routes"]:
        report["covered_routes"].append(route)

TOKEN = app_state.create_token("benchmark")
TOKEN_QS = urllib.parse.quote(TOKEN, safe="")

# Contexte DB lecture seule
sample_track = None
sample_cover_track = None
sample_lrc_track = None
sample_fp_track = None
sample_lib_id = None

db = database.SessionLocal()
try:
    row = db.execute(text("""
        SELECT id, artist, album, title, coalesce(duration, 0), library_id
        FROM tracks ORDER BY id ASC LIMIT 1
    """)).first()
    if row:
        sample_track = {
            "id": int(row[0]), "artist": row[1] or "Daft Punk",
            "album": row[2] or "Discovery", "title": row[3] or "One More Time",
            "duration": float(row[4] or 320), "library_id": row[5],
        }
    c_row = db.execute(text("SELECT id FROM tracks WHERE has_cover IS TRUE ORDER BY id ASC LIMIT 1")).first()
    if c_row:
        sample_cover_track = int(c_row[0])
    l_row = db.execute(text("SELECT id FROM tracks WHERE has_lrc IS TRUE ORDER BY id ASC LIMIT 1")).first()
    if l_row:
        sample_lrc_track = int(l_row[0])
    f_row = db.execute(text("""
        SELECT f.track_id FROM track_fingerprints f
        JOIN tracks t ON t.id = f.track_id
        WHERE f.fp_bytes IS NOT NULL
        ORDER BY f.track_id ASC LIMIT 1
    """)).first()
    if f_row:
        sample_fp_track = int(f_row[0])

    # ========================================================================
    # 1. PERF BENCHMARKS (avec warmup HTTP)
    # ========================================================================
    if RUN_PERF:
        def _bench(name, fn):
            t0 = time.perf_counter()
            meta = fn()
            dt = round((time.perf_counter() - t0) * 1000.0, 1)
            report["perf"][name] = {"ms": dt, "meta": meta}

        http_req("/", timeout=10)  # warmup connexion à froid
        for label, path in [("http:index", "/"), ("http:boot_status", "/api/boot-status")]:
            st, _, data, ms, err = http_req(path, timeout=10)
            if st == 200:
                report["perf"][label] = {"ms": round(ms, 1), "meta": f"HTTP {st} ({len(data)} B)"}
            else:
                report["perf"][label] = {"ms": -1, "meta": f"HTTP {st} {err}"}

        _bench("db:tracks_count", lambda: f"{db.execute(text('SELECT count(*) FROM tracks')).scalar()} pistes")
        _bench("db:fp_count", lambda: f"{db.execute(text('SELECT count(*) FROM track_fingerprints WHERE fp_bytes IS NOT NULL')).scalar()} empreintes")

        for mode in ("tracks", "albums", "artists", "fingerprint"):
            def _run_dup(m=mode):
                res = duplicates.detect_duplicates(
                    mode=m, threshold=90, allow_cross_library=False,
                    library_id=None, q="", user="benchmark", db=db
                )
                return f"{len(res)} paires"
            _bench(f"dedup:{mode}", _run_dup)
finally:
    db.close()

# Charger OpenAPI pour construire les query strings & vérifier la couverture
openapi = {}
st_oa, _, oa_data, _, _ = http_req("/openapi.json", timeout=10, read_limit=8 * 1024 * 1024)
if st_oa == 200:
    try:
        openapi = json.loads(oa_data.decode("utf-8"))
    except Exception:
        openapi = {}

all_get_routes = sorted(
    p for p, ops in (openapi.get("paths") or {}).items()
    if isinstance(ops, dict) and "get" in ops
)

st_lib, _, lib_data, _, _ = http_req("/api/libraries", token=TOKEN, timeout=10)
if st_lib == 200:
    try:
        libs = json.loads(lib_data.decode("utf-8"))
        if isinstance(libs, list) and libs:
            sample_lib_id = libs[0].get("id")
        elif isinstance(libs, dict) and isinstance(libs.get("libraries"), list) and libs["libraries"]:
            sample_lib_id = libs["libraries"][0].get("id")
    except Exception:
        pass

s_artist = sample_track["artist"] if sample_track else "Daft Punk"
s_album = sample_track["album"] if sample_track else "Discovery"
s_title = sample_track["title"] if sample_track else "One More Time"
s_dur = int(sample_track["duration"]) if sample_track else 320
s_tid = sample_track["id"] if sample_track else None

internal_defaults = {
    "q": "a",
    "query": s_title,
    "artist": s_artist,
    "album_artist": s_artist,
    "album": s_album,
    "title": s_title,
    "duration": s_dur,
    "limit": 5,
    "mode": "tracks",
    "threshold": 90,
    "allow_cross_library": "false",
    "live": "false",
    "field": "artist",
}

# ========================================================================
# 2. API INTERNES & GARDE-FOUS AUTH / 404 (routes appelées par le front)
# ========================================================================
if RUN_API:
    for guard_path in ("/api/tracks", "/api/libraries", "/api/ytdlp/cookies"):
        st, _, _, ms, err = http_req(guard_path, token=None, timeout=10)
        if st == 401:
            add_item("api", f"auth:401 {guard_path}", "OK", ms, "HTTP 401 (protégé)")
        else:
            add_item("api", f"auth:401 {guard_path}", "FAIL", ms, f"attendu 401, reçu {st} {err}")

    for pub_path in ("/", "/api/boot-status"):
        st, _, data, ms, err = http_req(pub_path, timeout=10)
        mark_covered(pub_path)
        if st == 200:
            add_item("api", f"GET {pub_path}", "OK", ms, f"HTTP 200 ({len(data)} B)")
        else:
            add_item("api", f"GET {pub_path}", "FAIL", ms, f"HTTP {st} {err}")

    jf_configured = False
    st_jf, _, jf_data, _, _ = http_req("/api/settings/jellyfin", token=TOKEN, timeout=10)
    if st_jf == 200:
        try:
            jf_obj = json.loads(jf_data.decode("utf-8"))
            jf_configured = bool(jf_obj.get("configured") or jf_obj.get("enabled") or (jf_obj.get("url") and jf_obj.get("has_api_key")))
        except Exception:
            jf_configured = False

    atlas_first_page = None
    st_am, _, am_data, _, _ = http_req("/api/covers/atlas-manifest", token=TOKEN, timeout=10)
    if st_am == 200:
        try:
            am_obj = json.loads(am_data.decode("utf-8"))
            ready = am_obj.get("ready_pages") or am_obj.get("sheets") or []
            if isinstance(ready, list) and ready:
                p0 = ready[0]
                atlas_first_page = p0.get("page", 0) if isinstance(p0, dict) else p0
            elif isinstance(am_obj.get("pages"), int) and am_obj["pages"] > 0:
                atlas_first_page = 0
        except Exception:
            atlas_first_page = None

    internal_specs = [
        ("/api/status", {}, None),
        ("/api/libraries", {}, None),
        ("/api/import-sources", {}, None),
        ("/api/import-history", {}, None),
        ("/api/settings/music-dir", {}, None),
        ("/api/settings/jellyfin", {}, None),
        ("/api/settings/jellyfin/library-check", {}, "allow_unconfigured"),
        ("/api/tracks/stats", {}, None),
        ("/api/tracks/autocomplete", {"field": "artist", "q": "a"}, None),
        ("/api/tracks", {}, "large_json"),
        ("/api/library/view", {}, None),
        ("/api/covers/atlas-manifest", {}, None),
        ("/api/covers/atlas/{page}", {}, "atlas_page"),
        ("/api/duplicates/ignored-counts", {}, None),
        ("/api/duplicates", {"mode": "tracks", "threshold": 90, "allow_cross_library": "false"}, None),
        ("/api/duplicates", {"mode": "fingerprint", "threshold": 90, "allow_cross_library": "false"}, "dup_fp"),
        ("/api/albums/suggest-cover", {"artist": s_artist, "album": s_album}, "allow_external_warn"),
        ("/api/artists/photos", {}, None),
        ("/api/artists/photo", {"artist": s_artist}, "allow_404"),
        ("/api/artists/albums", {"artist": s_artist}, None),
        ("/api/artists/discography", {"artist": s_artist}, "allow_external_warn"),
        ("/api/ytdlp/cookies", {"live": "false"}, None),
    ]
    if sample_lib_id is not None:
        internal_specs.append((
            "/api/duplicates",
            {"mode": "tracks", "threshold": 90, "allow_cross_library": "false", "library_id": sample_lib_id},
            "dup_lib",
        ))

    for route, overrides, kind in internal_specs:
        mark_covered(route)
        if kind == "allow_unconfigured" and not jf_configured:
            add_item("api", f"GET {route}", "SKIP", 0.0, "Jellyfin non configuré")
            continue
        if kind == "atlas_page":
            if atlas_first_page is None:
                add_item("api", f"GET {route}", "SKIP", 0.0, "aucune planche prête")
                continue
            call_path = route.replace("{page}", str(atlas_first_page))
            st, _, data, ms, err = http_req(call_path, token=TOKEN, timeout=15, read_limit=65536)
            if st == 200 and len(data) > 0:
                add_item("api", f"GET {call_path}", "OK", ms, f"HTTP 200 ({len(data)} B+)")
            else:
                add_item("api", f"GET {call_path}", "FAIL", ms, f"HTTP {st} {err}")
            continue

        qs = build_query_from_openapi(openapi, route, overrides, internal_defaults)
        call_path = f"{route}{qs}"
        label = f"GET {route}"
        if kind == "dup_fp":
            label += " [fingerprint]"
        elif kind == "dup_lib":
            label += f" [lib={sample_lib_id}]"

        timeout_s = 30 if route == "/api/duplicates" else 20
        rlim = 32 * 1024 * 1024 if kind == "large_json" else 4 * 1024 * 1024
        st, hdrs, data, ms, err = http_req(call_path, token=TOKEN, timeout=timeout_s, read_limit=rlim)
        ctype = hdrs.get("content-type", "")

        if st == 200:
            if "json" in ctype:
                ok_j, _, info = count_json_items(data)
                size_note = f" ({len(data)/1048576:.1f} Mo)" if len(data) >= 1048576 else ""
                add_item("api", label, "OK" if ok_j else "FAIL", ms, f"HTTP 200 | {info}{size_note}")
            else:
                add_item("api", label, "OK", ms, f"HTTP 200 ({len(data)} B)")
            if kind in ("dup_fp", "dup_lib") and RUN_PERF:
                perf_key = "api:dup_fingerprint" if kind == "dup_fp" else "api:dup_by_lib"
                report["perf"][perf_key] = {"ms": round(ms, 1), "meta": f"HTTP {st}"}
        elif kind == "allow_404" and st == 404:
            add_item("api", label, "OK", ms, "HTTP 404 (pas de photo)")
        elif kind == "allow_external_warn" and st in (429, 502, 503, 504):
            add_item("api", label, "WARN", ms, f"HTTP {st} (externe) {err}")
        elif kind == "allow_unconfigured" and st in (400, 404):
            add_item("api", label, "WARN", ms, f"HTTP {st} {err}")
        else:
            add_item("api", label, "FAIL", ms, f"HTTP {st} {err}" + (f" [{qs}]" if VERBOSE and qs else ""))

    # Flux/médias piste (meme query ?token= que les balises <img>/<audio> du front)
    for route, tid, use_qs_token, headers, rlim, allow_404 in [
        ("/api/tracks/{track_id}/cover", sample_cover_track or s_tid, True, None, 65536, True),
        ("/api/tracks/{track_id}/lyrics", sample_lrc_track or s_tid, False, None, 262144, True),
        ("/api/tracks/{track_id}/stream", s_tid, True, {"Range": "bytes=0-4095"}, 4096, False),
    ]:
        mark_covered(route)
        if tid is None:
            add_item("api", f"GET {route}", "SKIP", 0.0, "aucune piste en DB")
            continue
        call_path = route.replace("{track_id}", str(tid))
        req_path = f"{call_path}?token={TOKEN_QS}" if use_qs_token else call_path
        st, _, data, ms, err = http_req(
            req_path,
            token=None if use_qs_token else TOKEN,
            headers=headers,
            timeout=15,
            read_limit=rlim,
        )
        if st in (200, 206) and len(data) > 0:
            add_item("api", f"GET {call_path}", "OK", ms, f"HTTP {st} ({len(data)} B)")
        elif allow_404 and st == 404:
            add_item("api", f"GET {call_path}", "OK", ms, "HTTP 404 (absent)")
        else:
            add_item("api", f"GET {call_path}", "FAIL", ms, f"HTTP {st} {err}")

    st, _, _, ms, err = http_req("/api/tracks/999999999/lyrics", token=TOKEN, timeout=10)
    if st == 404:
        add_item("api", "guard:404 missing track", "OK", ms, "HTTP 404")
    elif st == 500:
        add_item("api", "guard:404 missing track", "FAIL", ms, f"HTTP 500 {err}")
    else:
        add_item("api", "guard:404 missing track", "WARN", ms, f"HTTP {st} {err}")

# ========================================================================
# 3. METADATA PROVIDERS & ACOUSTID
# ========================================================================
if RUN_PROVIDERS:
    provider_defaults = {
        "q": "Daft Punk One More Time",
        "query": "Daft Punk One More Time",
        "artist": "Daft Punk",
        "album_artist": "Daft Punk",
        "album": "Discovery",
        "title": "One More Time",
        "name": "Daft Punk",
        "duration": 320,
    }

    acoustid_configured = False
    mark_covered("/api/settings/acoustid")
    st_ac, _, ac_data, ms_ac, err_ac = http_req("/api/settings/acoustid", token=TOKEN, timeout=10)
    if st_ac == 200:
        try:
            ac_obj = json.loads(ac_data.decode("utf-8"))
            acoustid_configured = bool(
                ac_obj.get("configured")
                or ac_obj.get("has_key")
                or ac_obj.get("enabled")
                or ac_obj.get("api_key_set")
                or (isinstance(ac_obj.get("masked_key"), str) and bool(ac_obj["masked_key"]))
            )
            add_item("providers", "GET /api/settings/acoustid", "OK", ms_ac, f"HTTP 200 ({'configuré' if acoustid_configured else 'non configuré'})")
        except Exception as e:
            add_item("providers", "GET /api/settings/acoustid", "FAIL", ms_ac, f"JSON invalide: {e}")
    else:
        add_item("providers", "GET /api/settings/acoustid", "FAIL", ms_ac, f"HTTP {st_ac} {err_ac}")

    provider_routes = [
        "/api/providers/search",
        "/api/providers/album-search",
        "/api/providers/album-tracklist",
        "/api/providers/artist-search",
        "/api/providers/track-number",
        "/api/providers/lyrics",
        "/api/providers/album-editorial",
    ]
    sample_proxy_img_url = None
    for route in provider_routes:
        mark_covered(route)
        qs = build_query_from_openapi(openapi, route, {}, provider_defaults)
        st, _, data, ms, err = http_req(f"{route}{qs}", token=TOKEN, timeout=30)
        if st == 200:
            ok_j, cnt, info = count_json_items(data)
            if not ok_j:
                add_item("providers", f"GET {route}", "FAIL", ms, info)
            elif cnt == 0:
                add_item("providers", f"GET {route}", "WARN", ms, "HTTP 200 mais 0 résultat" + (f" [{qs}]" if VERBOSE else ""))
            else:
                add_item("providers", f"GET {route}", "OK", ms, f"HTTP 200 | {info}")
                if sample_proxy_img_url is None and route in ("/api/providers/album-search", "/api/providers/artist-search"):
                    try:
                        parsed = json.loads(data.decode("utf-8"))
                        items = parsed if isinstance(parsed, list) else (parsed.get("results") or parsed.get("candidates") or [])
                        for it in items:
                            if isinstance(it, dict):
                                cand_u = it.get("cover_url") or it.get("image_url") or it.get("url") or ""
                                if isinstance(cand_u, str) and cand_u.startswith(("http://", "https://")) and any(x in cand_u.lower() for x in ("jpg", "jpeg", "png", "webp", "mzstatic", "dzcdn", "coverartarchive")):
                                    sample_proxy_img_url = cand_u
                                    break
                    except Exception:
                        pass
        elif st in (429, 502, 503, 504) or (st == 0 and "timed out" in err.lower()):
            add_item("providers", f"GET {route}", "WARN", ms, f"HTTP {st} (externe/timeout) {err}")
        else:
            add_item("providers", f"GET {route}", "FAIL", ms, f"HTTP {st} {err}" + (f" [{qs}]" if VERBOSE else ""))

    mark_covered("/api/tracks/proxy-image")
    if sample_proxy_img_url:
        pqs = build_query_from_openapi(openapi, "/api/tracks/proxy-image", {"url": sample_proxy_img_url}, {})
        st_pi, hdr_pi, d_pi, ms_pi, err_pi = http_req(f"/api/tracks/proxy-image{pqs}", token=TOKEN, timeout=15, read_limit=65536)
        if st_pi == 200 and len(d_pi) > 100:
            add_item("providers", "GET /api/tracks/proxy-image", "OK", ms_pi, f"HTTP 200 ({len(d_pi)} B+, {hdr_pi.get('content-type', '')[:24]})")
        else:
            add_item("providers", "GET /api/tracks/proxy-image", "WARN" if st_pi in (429, 502, 503, 504) else "FAIL", ms_pi, f"HTTP {st_pi} {err_pi}")
    else:
        add_item("providers", "GET /api/tracks/proxy-image", "SKIP", 0.0, "aucune URL pochette provider")

    mark_covered("/api/tracks/{track_id}/fingerprint-search")
    if sample_fp_track is None:
        add_item("providers", "acoustid:fingerprint-search", "SKIP", 0.0, "aucune empreinte en DB")
    elif not acoustid_configured:
        st_fp, _, _, ms_fp, err_fp = http_req(f"/api/tracks/{sample_fp_track}/fingerprint-search", token=TOKEN, timeout=20)
        if st_fp in (200, 400, 403, 404, 422):
            add_item("providers", "acoustid:fingerprint-search", "SKIP", ms_fp, f"clé non configurée (HTTP {st_fp})")
        else:
            add_item("providers", "acoustid:fingerprint-search", "FAIL", ms_fp, f"HTTP {st_fp} {err_fp}")
    else:
        st_fp, _, fp_data, ms_fp, err_fp = http_req(f"/api/tracks/{sample_fp_track}/fingerprint-search", token=TOKEN, timeout=30)
        if st_fp == 200:
            ok_j, _, info = count_json_items(fp_data)
            add_item("providers", "acoustid:fingerprint-search", "OK" if ok_j else "FAIL", ms_fp, f"HTTP 200 | track={sample_fp_track} | {info}")
        elif st_fp in (429, 502, 503, 504):
            add_item("providers", "acoustid:fingerprint-search", "WARN", ms_fp, f"HTTP {st_fp} (AcoustID/timeout) {err_fp}")
        else:
            add_item("providers", "acoustid:fingerprint-search", "FAIL", ms_fp, f"HTTP {st_fp} {err_fp}")

# ========================================================================
# 4. YT-DLP : PARCOURS EXACT DU FRONT (AVEC COOKIES HTTP + SANS COOKIES ROUTER)
# ========================================================================
if RUN_YTDLP:
    try:
        import yt_dlp
        report["ytdlp_versions"]["yt-dlp"] = getattr(yt_dlp.version, "__version__", "?")
    except Exception as e:
        report["ytdlp_versions"]["yt-dlp"] = f"ERR ({e})"
    for cmd_label, cmd in [("deno", ["deno", "--version"]), ("ffmpeg", ["ffmpeg", "-version"])]:
        try:
            out = subprocess.check_output(cmd, stderr=subprocess.STDOUT, timeout=5).decode("utf-8", "ignore").splitlines()
            line0 = out[0] if out else "?"
            if cmd_label == "ffmpeg":
                line0 = line0.split("Copyright")[0].strip()
            report["ytdlp_versions"][cmd_label] = line0[:48]
        except Exception:
            report["ytdlp_versions"][cmd_label] = "absent"

    # --- 4A. AVEC COOKIES (strictement via HTTP sur le serveur actif) ---
    mark_covered("/api/ytdlp/cookies")
    st_ck, _, ck_data, ms_ck, err_ck = http_req("/api/ytdlp/cookies", token=TOKEN, timeout=10)
    ck_present = False
    ck_valid = False
    if st_ck == 200:
        try:
            ck_obj = json.loads(ck_data.decode("utf-8"))
            ck_valid = bool(ck_obj.get("valid"))
            ck_present = bool(ck_obj.get("exists") or ck_obj.get("path") or ck_valid)
            detail_ck = f"valid={ck_valid}"
            if ck_obj.get("reason"):
                detail_ck += f" ({str(ck_obj['reason'])[:60]})"
            add_item("ytdlp", "cookies:GET /api/ytdlp/cookies", "OK", ms_ck, detail_ck)
        except Exception as e:
            add_item("ytdlp", "cookies:GET /api/ytdlp/cookies", "FAIL", ms_ck, f"JSON invalide: {e}")
    else:
        add_item("ytdlp", "cookies:GET /api/ytdlp/cookies", "FAIL", ms_ck, f"HTTP {st_ck} {err_ck}")

    if not ck_present:
        add_item("ytdlp", "cookies:flow", "SKIP", 0.0, "aucun cookies.txt installé")
    else:
        # Exact bouton "Vérifier" du front
        st_ct, _, ct_data, ms_ct, err_ct = http_req("/api/ytdlp/cookies/test", token=TOKEN, method="POST", timeout=45)
        if st_ct == 200:
            try:
                ct_obj = json.loads(ct_data.decode("utf-8"))
                ok_ct = bool(ct_obj.get("valid"))
                info_ct = f"valid={ok_ct}"
                if "is_premium" in ct_obj:
                    info_ct += f" premium={ct_obj.get('is_premium')}"
                if ct_obj.get("max_bitrate"):
                    info_ct += f" max={ct_obj.get('max_bitrate')}k"
                if ct_obj.get("reason"):
                    info_ct += f" | {str(ct_obj['reason'])[:70]}"
                add_item("ytdlp", "cookies:POST /api/ytdlp/cookies/test", "OK" if ok_ct else "WARN", ms_ct, info_ct)
            except Exception as e:
                add_item("ytdlp", "cookies:POST /api/ytdlp/cookies/test", "FAIL", ms_ct, f"JSON invalide: {e}")
        else:
            add_item("ytdlp", "cookies:POST /api/ytdlp/cookies/test", "FAIL", ms_ct, f"HTTP {st_ct} {err_ct}")

        # 1) direct-search-stream (NDJSON — exact appel ytdlp-direct.js)
        mark_covered("/api/ytdlp/direct-search-stream")
        dqs = urllib.parse.urlencode({"q": YTDLP_QUERY, "limit": 6})
        st, ctype, evts, done_e, err_e, ms, err = http_ndjson_read(f"/api/ytdlp/direct-search-stream?{dqs}", TOKEN, timeout=60)
        direct_vid = YTDLP_VIDEO_ID
        if st == 200 and done_e and not err_e:
            res_list = extract_ndjson_results(done_e)
            if res_list:
                first = res_list[0]
                if not direct_vid:
                    direct_vid = str(first.get("video_id") or first.get("id") or "").strip()
                cw = str(first.get("cookie_warning") or done_e.get("cookie_warning") or "")
                detail = f"HTTP 200 | {len(res_list)} rés. | {len(evts)} evt | vid={direct_vid}"
                if cw:
                    detail += f" | warn={cw[:55]}"
                add_item("ytdlp", "cookies:GET direct-search-stream", "WARN" if cw else "OK", ms, detail)
            else:
                add_item("ytdlp", "cookies:GET direct-search-stream", "FAIL", ms, "NDJSON done mais 0 résultat")
        else:
            add_item("ytdlp", "cookies:GET direct-search-stream", "FAIL", ms, f"HTTP {st} {err_e or err}"[:140])

        # 2) search-stream (NDJSON — exact appel modal-providers.js)
        mark_covered("/api/ytdlp/search-stream")
        sqs = urllib.parse.urlencode({"artist": "Daft Punk", "title": "One More Time", "album": "Discovery", "duration": 320})
        st, ctype, evts, done_e, err_e, ms, err = http_ndjson_read(f"/api/ytdlp/search-stream?{sqs}", TOKEN, timeout=60)
        stage_vid = YTDLP_VIDEO_ID
        if st == 200 and done_e and not err_e:
            res_list = extract_ndjson_results(done_e)
            if res_list:
                first = res_list[0]
                if not stage_vid:
                    stage_vid = str(first.get("video_id") or first.get("id") or "").strip()
                cw = str(first.get("cookie_warning") or done_e.get("cookie_warning") or "")
                detail = f"HTTP 200 | {len(res_list)} rés. | {len(evts)} evt | vid={stage_vid}"
                if cw:
                    detail += f" | warn={cw[:55]}"
                add_item("ytdlp", "cookies:GET search-stream", "WARN" if cw else "OK", ms, detail)
            else:
                add_item("ytdlp", "cookies:GET search-stream", "FAIL", ms, "NDJSON done mais 0 résultat")
        else:
            add_item("ytdlp", "cookies:GET search-stream", "FAIL", ms, f"HTTP {st} {err_e or err}"[:140])

        if not stage_vid:
            stage_vid = direct_vid
        if not direct_vid:
            direct_vid = stage_vid

        # 3) direct-meta (exact appel ytdlp-direct.js)
        mark_covered("/api/ytdlp/direct-meta")
        if direct_vid:
            mqs = urllib.parse.urlencode({"url_or_id": direct_vid})
            st, _, data, ms, err = http_req(f"/api/ytdlp/direct-meta?{mqs}", token=TOKEN, timeout=30)
            if st == 200:
                ok_j, _, info = count_json_items(data)
                add_item("ytdlp", "cookies:GET direct-meta", "OK" if ok_j else "FAIL", ms, f"HTTP 200 | vid={direct_vid} | {info}")
            else:
                add_item("ytdlp", "cookies:GET direct-meta", "FAIL", ms, f"HTTP {st} {err}")
        else:
            add_item("ytdlp", "cookies:GET direct-meta", "SKIP", 0.0, "aucun video_id")

        # 4) playlist-meta (optionnel si YTDLP_TEST_PLAYLIST défini)
        mark_covered("/api/ytdlp/playlist-meta")
        if YTDLP_PLAYLIST:
            pqs = urllib.parse.urlencode({"url_or_id": YTDLP_PLAYLIST})
            st, _, data, ms, err = http_req(f"/api/ytdlp/playlist-meta?{pqs}", token=TOKEN, timeout=45)
            if st == 200:
                ok_j, _, info = count_json_items(data)
                add_item("ytdlp", "cookies:GET playlist-meta", "OK" if ok_j else "FAIL", ms, f"HTTP 200 | {info}")
            else:
                add_item("ytdlp", "cookies:GET playlist-meta", "FAIL", ms, f"HTTP {st} {err}")
        else:
            add_item("ytdlp", "cookies:GET playlist-meta", "SKIP", 0.0, "définis YTDLP_TEST_PLAYLIST=...")

        # 5) stream preview (?token=... exact appel <audio src="...">)
        mark_covered("/api/ytdlp/stream/{video_id}")
        if stage_vid:
            st, _, data, ms, err = http_req(
                f"/api/ytdlp/stream/{urllib.parse.quote(stage_vid)}?token={TOKEN_QS}",
                token=None,
                headers={"Range": "bytes=0-65535"},
                timeout=30,
                read_limit=65536,
            )
            if st in (200, 206) and len(data) > 0:
                add_item("ytdlp", "cookies:GET stream [0-64K]", "OK", ms, f"HTTP {st} ({len(data)} B) vid={stage_vid}")
            else:
                add_item("ytdlp", "cookies:GET stream [0-64K]", "FAIL", ms, f"HTTP {st} {err}")

            # 6) Cycle complet staging (téléchargement réel -> stream -> cleanup)
            if SKIP_STAGE:
                add_item("ytdlp", "cookies:POST /api/ytdlp/stage", "SKIP", 0.0, "--skip-stage")
            else:
                staged_id = None
                try:
                    st_s, _, d_s, ms_s, err_s = http_req(
                        "/api/ytdlp/stage",
                        token=TOKEN,
                        method="POST",
                        json_body={"video_id": stage_vid, "title": "benchmark"},
                        timeout=120,
                    )
                    if st_s == 200:
                        s_obj = json.loads(d_s.decode("utf-8"))
                        staged_id = s_obj.get("staged_id")
                        sz_mb = float(s_obj.get("filesize") or 0) / 1048576.0
                        add_item(
                            "ytdlp",
                            "cookies:POST /api/ytdlp/stage",
                            "OK" if staged_id and sz_mb > 0 else "FAIL",
                            ms_s,
                            f"{s_obj.get('codec','?')} {s_obj.get('bitrate',0)}k | {sz_mb:.2f} Mo | {float(s_obj.get('duration') or 0):.1f}s | vid={stage_vid}",
                        )
                        if staged_id:
                            st_ss, _, d_ss, ms_ss, err_ss = http_req(
                                f"/api/ytdlp/stage/{urllib.parse.quote(staged_id)}/stream?token={TOKEN_QS}",
                                token=None,
                                headers={"Range": "bytes=0-65535"},
                                timeout=20,
                                read_limit=65536,
                            )
                            if st_ss in (200, 206) and len(d_ss) > 0:
                                add_item("ytdlp", "cookies:GET stage/{id}/stream", "OK", ms_ss, f"HTTP {st_ss} ({len(d_ss)} B)")
                            else:
                                add_item("ytdlp", "cookies:GET stage/{id}/stream", "FAIL", ms_ss, f"HTTP {st_ss} {err_ss}")
                    else:
                        add_item("ytdlp", "cookies:POST /api/ytdlp/stage", "FAIL", ms_s, f"HTTP {st_s} {err_s}")
                finally:
                    if staged_id:
                        st_del, _, _, ms_del, err_del = http_req(
                            f"/api/ytdlp/stage/{urllib.parse.quote(staged_id)}",
                            token=TOKEN,
                            method="DELETE",
                            timeout=10,
                        )
                        add_item(
                            "ytdlp",
                            "cookies:DELETE stage/{id}",
                            "OK" if st_del == 200 else "FAIL",
                            ms_del,
                            f"HTTP {st_del} {err_del}".strip(),
                        )
        else:
            add_item("ytdlp", "cookies:GET stream [0-64K]", "SKIP", 0.0, "aucun video_id")

    # --- 4B. SANS COOKIES (sous-processus isolé via les MÊMES handlers backend.routers.ytdlp) ---
    ISOLATED_ROUTER_SCRIPT = r'''
import asyncio, json, os, sys, time
from fastapi import HTTPException
from starlette.requests import Request

os.environ["YTDLP_COOKIES_FILE"] = ""
from backend import ytdlp as y
y.COOKIE_CANDIDATE_PATHS = ()
y._DISABLED_COOKIE_SIG = None
y._LOGGED_INVALID_COOKIE_SIG = None
y._COOKIE_AUDIO_FALLBACK_SIG = None
y._COOKIE_VALIDATION_CACHE["key"] = None
y._COOKIE_VALIDATION_CACHE["result"] = None
y._LAST_COOKIE_FAILURE_REASON = ""

from backend.routers import ytdlp as yr

query = sys.argv[1]
forced_vid = sys.argv[2].strip()
skip_stage = sys.argv[3] == "1"
steps = []

def step(name, status, ms, detail):
    steps.append({"name": name, "status": status, "ms": round(ms, 1), "detail": detail})

async def read_ndjson(resp):
    evts = []
    done_e = None
    err_e = None
    buf = ""
    it = resp.body_iterator
    try:
        async for chunk in it:
            if isinstance(chunk, bytes):
                buf += chunk.decode("utf-8", "ignore")
            else:
                buf += str(chunk)
            while "\n" in buf:
                line, buf = buf.split("\n", 1)
                line = line.strip()
                if not line:
                    continue
                try:
                    evt = json.loads(line)
                except Exception:
                    continue
                if isinstance(evt, dict):
                    evts.append(evt)
                    if evt.get("type") == "done":
                        done_e = evt
                        return evts, done_e, err_e
                    if evt.get("type") == "error":
                        err_e = evt
                        return evts, done_e, err_e
        if buf.strip():
            try:
                evt = json.loads(buf.strip())
                if isinstance(evt, dict):
                    evts.append(evt)
                    if evt.get("type") == "done":
                        done_e = evt
                    elif evt.get("type") == "error":
                        err_e = evt
            except Exception:
                pass
    finally:
        if hasattr(it, "aclose"):
            try:
                await it.aclose()
            except Exception:
                pass
    return evts, done_e, err_e

async def read_first_bytes(resp, limit=65536):
    got = 0
    it = resp.body_iterator
    try:
        async for chunk in it:
            if isinstance(chunk, str):
                chunk = chunk.encode("utf-8")
            got += len(chunk or b"")
            if got >= limit:
                break
    finally:
        if hasattr(it, "aclose"):
            try:
                await it.aclose()
            except Exception:
                pass
    return got

def extract_res(done_e):
    if not isinstance(done_e, dict):
        return []
    for k in ("results", "candidates", "items"):
        if isinstance(done_e.get(k), list):
            return done_e[k]
    return []

# 0. Preuve d'isolation cookies (sans toucher au fichier réel)
ck_st = yr.get_ytdlp_cookies_status(live=False, user="benchmark")
step("isolation", "OK" if not ck_st.get("valid") else "FAIL", 0.0, f"valid={ck_st.get('valid')}")

# 1. direct-search-stream
direct_vid = forced_vid
t0 = time.perf_counter()
try:
    resp = yr.direct_search_ytdlp_stream(q=query, limit=6, user="benchmark")
    evts, done_e, err_e = asyncio.run(read_ndjson(resp))
    ms = (time.perf_counter() - t0) * 1000.0
    res_list = extract_res(done_e)
    if done_e and not err_e and res_list:
        if not direct_vid:
            direct_vid = str(res_list[0].get("video_id") or res_list[0].get("id") or "").strip()
        step("direct-search-stream", "OK", ms, f"{len(res_list)} rés. | {len(evts)} evt | vid={direct_vid}")
    else:
        step("direct-search-stream", "FAIL", ms, str(err_e or "0 résultat")[:140])
except Exception as e:
    step("direct-search-stream", "FAIL", (time.perf_counter() - t0) * 1000.0, str(e)[:140])

# 2. search-stream
stage_vid = forced_vid
t0 = time.perf_counter()
try:
    resp = yr.search_ytdlp_audio_sources_stream(artist="Daft Punk", title="One More Time", album="Discovery", duration=320.0, user="benchmark")
    evts, done_e, err_e = asyncio.run(read_ndjson(resp))
    ms = (time.perf_counter() - t0) * 1000.0
    res_list = extract_res(done_e)
    if done_e and not err_e and res_list:
        if not stage_vid:
            stage_vid = str(res_list[0].get("video_id") or res_list[0].get("id") or "").strip()
        step("search-stream", "OK", ms, f"{len(res_list)} rés. | {len(evts)} evt | vid={stage_vid}")
    else:
        step("search-stream", "FAIL", ms, str(err_e or "0 résultat")[:140])
except Exception as e:
    step("search-stream", "FAIL", (time.perf_counter() - t0) * 1000.0, str(e)[:140])

if not stage_vid:
    stage_vid = direct_vid
if not direct_vid:
    direct_vid = stage_vid

# 3. direct-meta
if direct_vid:
    t0 = time.perf_counter()
    try:
        meta = yr.get_ytdlp_direct_meta(url_or_id=direct_vid, user="benchmark")
        ms = (time.perf_counter() - t0) * 1000.0
        step("direct-meta", "OK" if meta and meta.get("title") else "FAIL", ms, f"vid={direct_vid} | title={str((meta or {}).get('title',''))[:35]!r}")
    except Exception as e:
        step("direct-meta", "FAIL", (time.perf_counter() - t0) * 1000.0, str(e)[:140])

# 4. stream preview [0-64K]
if stage_vid:
    t0 = time.perf_counter()
    try:
        req = Request({"type": "http", "method": "GET", "path": f"/api/ytdlp/stream/{stage_vid}", "headers": [(b"range", b"bytes=0-65535")]})
        resp = yr.stream_ytdlp_preview(stage_vid, req, user="benchmark")
        nbytes = asyncio.run(read_first_bytes(resp, 65536))
        ms = (time.perf_counter() - t0) * 1000.0
        step("stream [0-64K]", "OK" if resp.status_code in (200, 206) and nbytes > 0 else "FAIL", ms, f"HTTP {resp.status_code} ({nbytes} B) vid={stage_vid}")
    except HTTPException as he:
        step("stream [0-64K]", "FAIL", (time.perf_counter() - t0) * 1000.0, f"HTTP {he.status_code} {he.detail}"[:140])
    except Exception as e:
        step("stream [0-64K]", "FAIL", (time.perf_counter() - t0) * 1000.0, str(e)[:140])

    # 5. stage -> stage stream -> delete
    if skip_stage:
        step("stage", "SKIP", 0.0, "--skip-stage")
    else:
        staged_id = None
        t0 = time.perf_counter()
        try:
            res_s = yr.stage_ytdlp_audio(yr.YtdlpStageRequest(video_id=stage_vid, title="benchmark"), user="benchmark")
            ms = (time.perf_counter() - t0) * 1000.0
            staged_id = res_s.get("staged_id")
            sz_mb = float(res_s.get("filesize") or 0) / 1048576.0
            step("stage", "OK" if staged_id and sz_mb > 0 else "FAIL", ms, f"{res_s.get('codec','?')} {res_s.get('bitrate',0)}k | {sz_mb:.2f} Mo | {float(res_s.get('duration') or 0):.1f}s | vid={stage_vid}")
            if staged_id:
                t1 = time.perf_counter()
                fr = yr.stream_staged_ytdlp_audio(staged_id, user="benchmark")
                f_ok = os.path.isfile(fr.path) and os.path.getsize(fr.path) > 0
                step("stage/{id}/stream", "OK" if f_ok else "FAIL", (time.perf_counter() - t1) * 1000.0, f"FileResponse ({os.path.getsize(fr.path) if f_ok else 0} B)")
        except HTTPException as he:
            step("stage", "FAIL", (time.perf_counter() - t0) * 1000.0, f"HTTP {he.status_code} {he.detail}"[:140])
        except Exception as e:
            step("stage", "FAIL", (time.perf_counter() - t0) * 1000.0, str(e)[:140])
        finally:
            if staged_id:
                t2 = time.perf_counter()
                yr.discard_staged_ytdlp_audio(staged_id, user="benchmark")
                step("DELETE stage/{id}", "OK", (time.perf_counter() - t2) * 1000.0, "nettoyé")

print("__BM_JSON__:" + json.dumps({"steps": steps}))
'''

    try:
        proc = subprocess.run(
            [sys.executable, "-c", ISOLATED_ROUTER_SCRIPT, YTDLP_QUERY, YTDLP_VIDEO_ID, "1" if SKIP_STAGE else "0"],
            capture_output=True, text=True, timeout=180
        )
        json_line = None
        for ln in (proc.stdout or "").splitlines():
            if ln.startswith("__BM_JSON__:"):
                json_line = ln[len("__BM_JSON__:"):]
        if proc.returncode == 0 and json_line:
            data_iso = json.loads(json_line)
            for s in data_iso.get("steps", []):
                add_item("ytdlp", f"nocookies:{s['name']}", s["status"], s["ms"], s["detail"])
        else:
            err_tail = (proc.stderr or proc.stdout or "").strip().splitlines()
            msg = err_tail[-1][:140] if err_tail else f"exit={proc.returncode}"
            add_item("ytdlp", "nocookies:runner", "FAIL", 0.0, msg)
    except subprocess.TimeoutExpired:
        add_item("ytdlp", "nocookies:runner", "FAIL", 180000.0, "timeout (>180s)")
    except Exception as e:
        add_item("ytdlp", "nocookies:runner", "FAIL", 0.0, str(e)[:140])

    # Garde-fou 404 stage inexistant
    mark_covered("/api/ytdlp/stage/{staged_id}/stream")
    st_stg, _, _, ms_stg, err_stg = http_req(f"/api/ytdlp/stage/__benchmark_missing__/stream?token={TOKEN_QS}", token=None, timeout=10)
    if st_stg == 404:
        add_item("ytdlp", "guard:404 stage stream", "OK", ms_stg, "HTTP 404")
    elif st_stg == 500:
        add_item("ytdlp", "guard:404 stage stream", "FAIL", ms_stg, f"HTTP 500 {err_stg}")
    else:
        add_item("ytdlp", "guard:404 stage stream", "WARN", ms_stg, f"HTTP {st_stg} {err_stg}")

# Vérification couverture OpenAPI (routes GET appelées par le front)
if RUN_API and RUN_PROVIDERS and RUN_YTDLP and all_get_routes:
    ignored_meta = {"/openapi.json", "/docs", "/redoc", "/docs/oauth2-redirect"}
    legacy_non_front = {"/api/ytdlp/search", "/api/ytdlp/direct-search"}
    covered_set = set(report["covered_routes"]) | ignored_meta
    report["legacy_routes"] = [r for r in all_get_routes if r in legacy_non_front and r not in covered_set]
    report["uncovered_routes"] = [r for r in all_get_routes if r not in covered_set and r not in legacy_non_front]

print(json.dumps(report))
PYEOF
fi

# ============================================================================
# SECTION 5 : AUDIT I18N (HÔTE)
# ============================================================================
if [ "$RUN_I18N" -eq 1 ]; then
    python3 - "$ROOT_DIR" << 'PYEOF' > "$I18N_TMP"
import glob, json, os, re, sys
from html.parser import HTMLParser

root = sys.argv[1]
i18n_path = os.path.join(root, "frontend", "i18n.js")
i18n_src = open(i18n_path, encoding="utf-8").read()

fr_keys = set()
m_block = re.search(r"const\s+FR_TO_EN\s*=\s*\{(.*?)\n\s*\};", i18n_src, re.S)
if m_block:
    for km in re.finditer(r'^\s*"((?:[^"\\]|\\.)*)"\s*:', m_block.group(1), re.M):
        raw_k = km.group(1)
        try:
            key = json.loads('"' + raw_k + '"')
        except Exception:
            key = raw_k
        fr_keys.add(key.strip())

FR_ACCENT_RX = re.compile(r"[àâäçéèêëîïôöùûüÿœæÀÂÄÇÉÈÊËÎÏÔÖÙÛÜŸŒÆ«»]")
FR_WORDS_RX = re.compile(
    r"\b(les|des|une|dans|pour|avec|sans|sur|par|pistes?|biblioth[eè]ques?|doublons?|"
    r"rechercher|supprimer|enregistrer|annuler|fermer|ouvrir|appliquer|tout|aucun[e]?|"
    r"erreur|chargement|analyse|filtre|trier|cible|importer|exporter|param[eè]tres?)\b",
    re.I,
)

def looks_like_untranslated_fr(txt: str) -> bool:
    t = re.sub(r"\s+", " ", (txt or "")).strip()
    if len(t) < 2 or t in fr_keys:
        return False
    if re.fullmatch(r"[\d\s.,:%/()+\-–—→←↓↑•|]+", t):
        return False
    if t.startswith(("http://", "https://", "/", "./", "#")):
        return False
    if "${" in t or "{{" in t:
        return False
    return bool(FR_ACCENT_RX.search(t) or FR_WORDS_RX.search(t))

missing = {}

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
            missing.setdefault(val, []).append(f"frontend/index.html:{self.getpos()[0]}")

HtmlTextScanner().feed(open(os.path.join(root, "frontend", "index.html"), encoding="utf-8").read())

UI_CALL_RX = re.compile(
    r'(?:showErrorToast|showSuccessToast|showInfoToast|showWarningToast|setButtonLoading|confirm|alert)\s*\(([^;\n]{1,300})'
)
STR_LIT_RX = re.compile(r'"((?:[^"\\]|\\.){2,160})"|\'((?:[^\'\\]|\\.){2,160})\'')

for p in sorted(glob.glob(os.path.join(root, "frontend", "*.js"))):
    bn = os.path.basename(p)
    if bn in ("i18n.js", "sw.js") or ".min." in bn:
        continue
    for lineno, line in enumerate(open(p, encoding="utf-8"), 1):
        st = line.strip()
        if st.startswith("//") or st.startswith("*"):
            continue
        for call_m in UI_CALL_RX.finditer(line):
            for sm in STR_LIT_RX.finditer(call_m.group(1)):
                raw = sm.group(1) if sm.group(1) is not None else sm.group(2)
                val = re.sub(r"\s+", " ", raw).strip()
                if looks_like_untranslated_fr(val):
                    missing.setdefault(val, []).append(f"frontend/{bn}:{lineno}")

print(json.dumps({"fr_keys": len(fr_keys), "missing": missing}))
PYEOF
fi

# ============================================================================
# AFFICHAGE CONSOLIDÉ + BASELINE + CODE DE SORTIE
# ============================================================================
python3 - "$REPORT_TMP" "$I18N_TMP" "$BASELINE_FILE" "$SAVE_BASELINE" "$STRICT" "$RUN_PERF" "$RUN_API" "$RUN_PROVIDERS" "$RUN_YTDLP" "$RUN_I18N" << 'PYEOF'
import json, os, sys

rep_path, i18n_path, base_path = sys.argv[1], sys.argv[2], sys.argv[3]
save_base = sys.argv[4] == "1"
strict = sys.argv[5] == "1"
run_perf, run_api, run_prov, run_yt, run_i18n = (sys.argv[i] == "1" for i in range(6, 11))

rep = json.load(open(rep_path, encoding="utf-8")) if os.path.getsize(rep_path) > 0 else {}
i18n_rep = json.load(open(i18n_path, encoding="utf-8")) if (run_i18n and os.path.getsize(i18n_path) > 0) else {}

regressions = 0
fails = rep.get("counts", {}).get("FAIL", 0)
warns = rep.get("counts", {}).get("WARN", 0)
oks = rep.get("counts", {}).get("OK", 0)
skips = rep.get("counts", {}).get("SKIP", 0)

if run_perf and rep.get("perf"):
    print("=" * 84)
    print(" 1. BENCHMARK PERFORMANCES")
    print("=" * 84)
    DEFAULT_BUDGET_MS = {
        "http:index": 250,
        "http:boot_status": 150,
        "db:tracks_count": 100,
        "db:fp_count": 100,
        "dedup:tracks": 800,
        "dedup:albums": 600,
        "dedup:artists": 500,
        "dedup:fingerprint": 2500,
        "api:dup_fingerprint": 3000,
        "api:dup_by_lib": 1000,
    }
    base = {}
    if os.path.isfile(base_path):
        try:
            base = json.load(open(base_path, encoding="utf-8"))
        except Exception:
            base = {}

    print(f"{'Test':22s} {'Actuel':>10s} {'Baseline':>10s} {'Delta':>8s}  {'Statut':11s} Détail")
    print("-" * 84)
    for k, v in rep["perf"].items():
        ms = v["ms"]
        meta = v["meta"]
        b_ms = base.get(k, {}).get("ms") if isinstance(base.get(k), dict) else None
        if ms < 0:
            status, delta_s = "FAIL", "-"
            fails += 1
        elif b_ms is not None and b_ms > 0:
            diff = ms - b_ms
            pct = (diff / b_ms) * 100.0
            delta_s = f"{pct:+.0f}%"
            if pct > 30.0 and diff > 50.0:
                status = "REGRESSION"
                regressions += 1
            elif pct > 15.0 and diff > 25.0:
                status = "WARN"
                warns += 1
            else:
                status = "OK"
                oks += 1
        else:
            budget = DEFAULT_BUDGET_MS.get(k, 1500)
            delta_s = "-"
            if ms > budget:
                status = f">{budget}ms"
                regressions += 1
            else:
                status = "OK"
                oks += 1
        b_str = f"{b_ms:7.1f} ms" if b_ms is not None else "       -"
        m_str = f"{ms:7.1f} ms" if ms >= 0 else "     ERR"
        print(f"{k:22s} {m_str:>10s} {b_str:>10s} {delta_s:>8s}  {status:11s} {meta}")

    if save_base:
        merged = dict(base)
        merged.update(rep["perf"])
        with open(base_path, "w", encoding="utf-8") as f:
            json.dump(merged, f, indent=2)
        print(f"\n[OK] Baseline mise à jour : {base_path}")
    elif not os.path.isfile(base_path):
        print("\n[Info] Lance './benchmark.sh --save-baseline' pour figer la référence.")

def print_section(title: str, items: list):
    if not items:
        return
    print("\n" + "=" * 84)
    print(f" {title}")
    print("=" * 84)
    print(f"{'Check':42s} {'Statut':6s} {'Temps':>9s}  Détail")
    print("-" * 84)
    for it in items:
        t_s = f"{it['ms']:6.1f} ms" if it["ms"] > 0 else "      -"
        print(f"{it['name'][:42]:42s} {it['status']:6s} {t_s:>9s}  {it['detail']}")

if run_api:
    print_section("2. API INTERNES & GARDE-FOUS AUTH / 404", rep.get("api", []))
    unc = rep.get("uncovered_routes", [])
    leg = rep.get("legacy_routes", [])
    if leg:
        print(f"\n[Info] Routes GET legacy (non appelées par le front) : {', '.join(leg)}")
    if unc:
        print(f"[Info] Routes GET OpenAPI non couvertes ({len(unc)}) : {', '.join(unc)}")

if run_prov:
    print_section("3. METADATA PROVIDERS & ACOUSTID", rep.get("providers", []))

if run_yt:
    vers = rep.get("ytdlp_versions", {})
    v_str = " | ".join(f"{k}={v}" for k, v in vers.items())
    print_section(f"4. YT-DLP (PARCOURS EXACT FRONT — AVEC & SANS COOKIES) [{v_str}]", rep.get("ytdlp", []))

i18n_missing_cnt = 0
if run_i18n and i18n_rep:
    print("\n" + "=" * 84)
    print(" 5. AUDIT I18N (frontend/index.html & frontend/*.js)")
    print("=" * 84)
    missing = i18n_rep.get("missing", {})
    i18n_missing_cnt = len(missing)
    print(f"Clés FR_TO_EN chargées : {i18n_rep.get('fr_keys', 0)}")
    print(f"Chaînes suspectes non traduites : {i18n_missing_cnt}")
    if missing:
        for txt, locs in sorted(missing.items(), key=lambda x: x[1][0]):
            loc_str = ", ".join(locs[:3]) + (f" (+{len(locs)-3})" if len(locs) > 3 else "")
            print(f"  - {loc_str}: {txt!r}")
        print("\n--- Snippet FR_TO_EN ---")
        for txt in sorted(missing.keys()):
            print(f'        {json.dumps(txt, ensure_ascii=False)}: "",')
    else:
        print("[OK] Aucune chaîne française non traduite détectée.")

print("\n" + "=" * 84)
print(
    f" RÉSUMÉ : OK={oks} | WARN={warns} | SKIP={skips} | "
    f"REGRESSION={regressions} | FAIL={fails} | I18N_MANQUANTES={i18n_missing_cnt}"
)
print("=" * 84)

if strict and (fails > 0 or regressions > 0 or i18n_missing_cnt > 0):
    sys.exit(1)
if fails > 0:
    sys.exit(1)
PYEOF
