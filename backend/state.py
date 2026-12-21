import hashlib
import hmac
import base64
import os
import threading
import time
from typing import Optional
from fastapi import Header, HTTPException
import queue
from collections import deque

MUSIC_DIR = os.getenv("MUSIC_DIR", "/music")
IMPORT_DIR = "/import"
TRASH_DIR = os.path.join(MUSIC_DIR, ".jellytag_trash")
COVER_CACHE_DIR = "/tmp/jellytag_covers"
MUSIC_DIR_LOCK = threading.Lock()
MUSIC_LIBRARIES: list[dict] = []


def get_music_libraries() -> list[dict]:
    with MUSIC_DIR_LOCK:
        return list(MUSIC_LIBRARIES)


def is_path_readonly(path_str: Optional[str]) -> bool:
    if not path_str:
        return False
    cur = os.path.abspath(path_str)
    while cur and cur != "/":
        if os.path.exists(cur):
            return not os.access(cur, os.W_OK)
        cur = os.path.dirname(cur)
    return not os.access("/", os.W_OK)


def set_music_libraries(libs: list[dict]) -> str:
    global MUSIC_DIR, TRASH_DIR, MUSIC_LIBRARIES
    cleaned = []
    for item in (libs or []):
        p = os.path.abspath((item.get("path") or "").strip())
        if not p or p == "/":
            continue
        cleaned.append({
            "id": int(item["id"]),
            "name": (item.get("name") or os.path.basename(p) or "Bibliothèque").strip(),
            "path": p,
            "is_default": bool(item.get("is_default", False)),
            "is_fixed": bool(item.get("is_fixed", False)),
            "readonly": is_path_readonly(p),
            "sort_order": int(item.get("sort_order", 0)),
        })
    with MUSIC_DIR_LOCK:
        MUSIC_LIBRARIES = cleaned
        if cleaned:
            def_lib = next((x for x in cleaned if x["is_default"]), cleaned[0])
            MUSIC_DIR = def_lib["path"]
            TRASH_DIR = os.path.join(MUSIC_DIR, ".jellytag_trash")
    return MUSIC_DIR


def get_music_libraries_snapshot() -> list[dict]:
    with MUSIC_DIR_LOCK:
        if MUSIC_LIBRARIES:
            return [dict(x) for x in MUSIC_LIBRARIES]
        abs_m = os.path.abspath(MUSIC_DIR)
        return [{"id": 0, "name": "Bibliothèque principale", "path": abs_m, "is_default": True, "is_fixed": False, "readonly": is_path_readonly(abs_m), "sort_order": 0}]


def get_music_root_paths() -> list[str]:
    return [x["path"] for x in get_music_libraries_snapshot()]


def get_music_library_by_id(lib_id: Optional[int]) -> Optional[dict]:
    if not lib_id:
        return None
    for item in get_music_libraries_snapshot():
        if int(item["id"]) == int(lib_id):
            return item
    return None


def resolve_music_library_for_path(path_str: str) -> dict:
    libs = get_music_libraries_snapshot()
    if path_str:
        abs_p = os.path.abspath(path_str)
        for item in sorted(libs, key=lambda x: len(x["path"]), reverse=True):
            root = item["path"].rstrip(os.sep)
            if abs_p == root or abs_p.startswith(root + os.sep):
                return item
    return next((x for x in libs if x.get("is_default")), libs[0])


def is_fixed_library_path(path_str: Optional[str]) -> bool:
    if not path_str:
        return False
    abs_p = os.path.abspath(path_str)
    for item in get_music_libraries_snapshot():
        if bool(item.get("is_fixed")) and item.get("path"):
            root = item["path"].rstrip(os.sep)
            if abs_p == root or abs_p.startswith(root + os.sep):
                return True
    return False


def set_music_dir(new_path: str) -> str:
    global MUSIC_DIR, TRASH_DIR
    clean = os.path.abspath((new_path or "").strip())
    if not clean or clean == "/":
        raise ValueError("Chemin du dossier musical invalide.")
    with MUSIC_DIR_LOCK:
        MUSIC_DIR = clean
        TRASH_DIR = os.path.join(MUSIC_DIR, ".jellytag_trash")
    return MUSIC_DIR

SECRET_KEY = os.getenv("SECRET_KEY", "jellytag_secret_key_change_me")
DEFAULT_USER = os.getenv("ADMIN_USER", "admin")
DEFAULT_PASS = os.getenv("ADMIN_PASS", "jellytag")
ACOUSTID_API_KEY = os.getenv("ACOUSTID_API_KEY", "")

THUMB_SEMAPHORE = threading.Semaphore(3)
FPCALC_SEMAPHORE = threading.Semaphore(2)

ATLAS_TILE_SIZE = 80
ATLAS_COLS = 20
ATLAS_ROWS = 20
ATLAS_PAGE_CAPACITY = ATLAS_COLS * ATLAS_ROWS
ATLAS_BUILDING_EVENTS: dict[str, threading.Event] = {}
ATLAS_EVENTS_LOCK = threading.Lock()
ATLAS_PREBUILD_LOCK = threading.Lock()
ATLAS_PREBUILD_RUNNING = False

ARTIST_PHOTOS_CACHE: dict | None = None
ARTIST_PHOTOS_LOCK = threading.Lock()

import sys
from datetime import datetime

LIBRARY_VERSION = int(time.time() * 1000)
LIBRARY_VERSION_LOCK = threading.Lock()
HISTORY_VERSION = int(time.time() * 1000)
HISTORY_VERSION_LOCK = threading.Lock()

BOOT_LOCK = threading.Lock()
BOOT_LOGS: deque[dict] = deque(maxlen=250)
BOOT_LOG_SEQ = 0
BOOT_STATE = {
    "ready": False,
    "phase": "Initialisation du conteneur...",
    "detail": "Ouverture du serveur web",
    "percent": 2,
    "started_at": time.time(),
    "error": "",
}


def append_boot_log(line: str, stream: str = "stdout"):
    global BOOT_LOG_SEQ
    clean = (line or "").rstrip("\r\n")
    if not clean:
        return
    # Ignore les requêtes de polling du boot lui-même pour garder une console propre
    if "/api/boot-status" in clean:
        return
    ts = datetime.utcnow().strftime("%H:%M:%S")
    lvl = "info"
    low = clean.lower()
    if stream == "stderr" and any(k in low for k in ("error", "traceback", "exception", "failed", "échec")):
        lvl = "error"
    elif any(k in low for k in ("[error]", "erreur", "échec", "introuvable")):
        lvl = "warn" if "introuvable" in low else "error"
    elif any(k in low for k in ("prête(s)", "terminé", "ready", "startup complete", "[ok]")):
        lvl = "ok"
    elif clean.startswith("["):
        lvl = "tag"

    with BOOT_LOCK:
        BOOT_LOG_SEQ += 1
        BOOT_LOGS.append({
            "seq": BOOT_LOG_SEQ,
            "ts": ts,
            "level": lvl,
            "text": clean,
        })


def set_boot_progress(
    percent: Optional[int] = None,
    phase: Optional[str] = None,
    detail: Optional[str] = None,
    ready: Optional[bool] = None,
    error: Optional[str] = None,
    log_line: Optional[str] = None,
):
    with BOOT_LOCK:
        if percent is not None:
            BOOT_STATE["percent"] = max(0, min(100, int(percent)))
        if phase is not None:
            BOOT_STATE["phase"] = phase
        if detail is not None:
            BOOT_STATE["detail"] = detail
        if ready is not None:
            BOOT_STATE["ready"] = bool(ready)
        if error is not None:
            BOOT_STATE["error"] = error
    if log_line:
        print(log_line, flush=True)


def get_boot_snapshot(since_seq: int = 0) -> dict:
    with BOOT_LOCK:
        eff_since = 0 if since_seq > BOOT_LOG_SEQ else since_seq
        logs = [entry for entry in BOOT_LOGS if entry["seq"] > eff_since]
        return {
            **BOOT_STATE,
            "elapsed_sec": round(max(0.0, time.time() - BOOT_STATE["started_at"]), 1),
            "latest_seq": BOOT_LOG_SEQ,
            "logs": logs,
        }


class _ConsoleTeeStream:
    """Duplique chaque ligne écrite sur stdout/stderr du conteneur vers BOOT_LOGS."""
    def __init__(self, wrapped, stream_name: str = "stdout"):
        self._wrapped = wrapped
        self._stream_name = stream_name
        self._buf = ""
        self._lock = threading.Lock()

    def write(self, data):
        if not data:
            return 0
        res = self._wrapped.write(data)
        try:
            text_chunk = data if isinstance(data, str) else data.decode("utf-8", errors="replace")
            lines_to_emit = []
            with self._lock:
                self._buf += text_chunk
                while "\n" in self._buf:
                    ln, self._buf = self._buf.split("\n", 1)
                    if ln.strip():
                        lines_to_emit.append(ln)
            for ln in lines_to_emit:
                append_boot_log(ln, self._stream_name)
        except Exception:
            pass
        return res

    def flush(self):
        return self._wrapped.flush()

    def isatty(self):
        return getattr(self._wrapped, "isatty", lambda: False)()

    def __getattr__(self, name):
        return getattr(self._wrapped, name)


def install_console_tee():
    if not isinstance(sys.stdout, _ConsoleTeeStream):
        sys.stdout = _ConsoleTeeStream(sys.stdout, "stdout")
    if not isinstance(sys.stderr, _ConsoleTeeStream):
        sys.stderr = _ConsoleTeeStream(sys.stderr, "stderr")


def bump_library_version() -> int:
    global LIBRARY_VERSION
    with LIBRARY_VERSION_LOCK:
        LIBRARY_VERSION += 1
        return LIBRARY_VERSION


def bump_history_version() -> int:
    global HISTORY_VERSION
    with HISTORY_VERSION_LOCK:
        HISTORY_VERSION += 1
        return HISTORY_VERSION


def invalidate_artist_photos_cache():
    global ARTIST_PHOTOS_CACHE
    with ARTIST_PHOTOS_LOCK:
        ARTIST_PHOTOS_CACHE = None


def hash_password(password: str) -> str:
    return hashlib.sha256(f"{SECRET_KEY}:{password}".encode()).hexdigest()


def create_token(username: str) -> str:
    sig = hmac.new(SECRET_KEY.encode(), username.encode(), hashlib.sha256).hexdigest()
    raw = f"{username}:{sig}".encode()
    return base64.urlsafe_b64encode(raw).decode()


def verify_token(authorization: Optional[str] = Header(None), token: Optional[str] = None) -> str:
    raw_token = None
    if authorization and authorization.startswith("Bearer "):
        raw_token = authorization.split(" ", 1)[1]
    elif token:
        raw_token = token

    if not raw_token:
        raise HTTPException(status_code=401, detail="Non authentifié")
    try:
        decoded = base64.urlsafe_b64decode(raw_token.encode()).decode()
        username, sig = decoded.split(":", 1)
        expected = hmac.new(SECRET_KEY.encode(), username.encode(), hashlib.sha256).hexdigest()
        if hmac.compare_digest(sig, expected):
            return username
    except Exception:
        pass
    raise HTTPException(status_code=401, detail="Session invalide")

from . import ytdlp as _ytdlp

PENDING_DELETIONS: dict[str, dict] = {}
STAGED_AUDIO_DOWNLOADS: dict[str, dict] = {}
STAGED_AUDIO_LOCK = threading.Lock()
STAGED_AUDIO_TTL = 3600
RECENTLY_ORGANIZED_PATHS: dict[str, float] = {}
RECENTLY_ORGANIZED_LOCK = threading.Lock()


def mark_path_as_organized(path_str: str):
    if not path_str:
        return
    abs_p = os.path.abspath(path_str)
    now = time.time()
    with RECENTLY_ORGANIZED_LOCK:
        RECENTLY_ORGANIZED_PATHS[abs_p] = now
        RECENTLY_ORGANIZED_PATHS[abs_p.lower()] = now


def is_recently_organized_path(path_str: str, max_age_sec: float = 3600.0) -> bool:
    if not path_str:
        return False
    abs_p = os.path.abspath(path_str)
    now = time.time()
    with RECENTLY_ORGANIZED_LOCK:
        for k in (abs_p, abs_p.lower()):
            ts = RECENTLY_ORGANIZED_PATHS.get(k)
            if ts is not None and (now - ts) <= max_age_sec:
                return True
    return False


def cleanup_staged_audio_entry(staged_id: str):
    if not staged_id:
        return
    with STAGED_AUDIO_LOCK:
        entry = STAGED_AUDIO_DOWNLOADS.pop(staged_id, None)
    if entry and entry.get("temp_path"):
        _ytdlp.cleanup_temp_download(entry["temp_path"])


def purge_expired_staged_audio():
    now = time.time()
    expired_ids = []
    with STAGED_AUDIO_LOCK:
        for sid, info in STAGED_AUDIO_DOWNLOADS.items():
            if now - info.get("created_at", 0) > STAGED_AUDIO_TTL:
                expired_ids.append(sid)
    for sid in expired_ids:
        cleanup_staged_audio_entry(sid)

TASK_STATUS = {
    "scan": {
        "running": False,
        "progress": 0,
        "total": 0,
        "track_total": 0,
        "percent": 0,
        "counter_label": "",
        "current_file": "",
    },
    "import": {"running": False, "progress": 0, "total": 0, "current_file": ""},
    "auto_tag": {
        "running": False,
        "cancel_requested": False,
        "stopped": False,
        "dry_run": True,
        "progress": 0,
        "total": 0,
        "matched": 0,
        "skipped": 0,
        "current_file": "",
        "results": [],
    },
    "auto_lrc": {
        "running": False,
        "cancel_requested": False,
        "stopped": False,
        "dry_run": True,
        "progress": 0,
        "total": 0,
        "matched": 0,
        "skipped": 0,
        "current_file": "",
        "results": [],
    },
}

DOWNLOAD_QUEUE: queue.Queue[str] = queue.Queue()
DOWNLOAD_JOBS: dict[str, dict] = {}
DOWNLOAD_EVENTS: deque[dict] = deque(maxlen=200)
DOWNLOAD_EVENT_SEQ = 0
DOWNLOAD_QUEUE_LOCK = threading.Lock()
ALBUM_GROUP_SYNC_STATE: dict[str, dict] = {}


def push_download_event(evt_type: str, job: dict, extra: Optional[dict] = None):
    global DOWNLOAD_EVENT_SEQ
    with DOWNLOAD_QUEUE_LOCK:
        DOWNLOAD_EVENT_SEQ += 1
        payload = {
            "seq": DOWNLOAD_EVENT_SEQ,
            "type": evt_type,
            "job_id": job["id"],
            "kind": job["kind"],
            "label": job.get("label", ""),
            "status": job.get("status", ""),
            "error": job.get("error", ""),
            "track_id": job.get("track_id"),
            "album_group_id": job.get("album_group_id") or "",
            "item_key": job.get("item_key") or "",
            "staged": job.get("staged"),
            "track": job.get("result_track"),
            "created_at": time.time(),
        }
        if extra:
            payload.update(extra)
        DOWNLOAD_EVENTS.append(payload)


def queue_summary_snapshot(since_seq: int = 0) -> dict:
    now = time.time()
    with DOWNLOAD_QUEUE_LOCK:
        stale = [
            jid for jid, j in DOWNLOAD_JOBS.items()
            if j.get("status") in ("done", "error", "cancelled") and (now - j.get("updated_at", now)) > 600
        ]
        for jid in stale:
            DOWNLOAD_JOBS.pop(jid, None)

        active_jobs = [
            {
                "id": j["id"],
                "kind": j["kind"],
                "status": j["status"],
                "step": j.get("step", ""),
                "label": j.get("label", ""),
                "track_id": j.get("track_id"),
                "album_group_id": j.get("album_group_id") or "",
                "item_key": j.get("item_key") or "",
                "url_or_id": j.get("url_or_id") or "",
                "title": (j.get("payload") or {}).get("title") or "",
                "artist": (j.get("payload") or {}).get("artist") or "",
                "album_artist": (j.get("payload") or {}).get("album_artist") or "",
                "album": (j.get("payload") or {}).get("album") or "",
                "track_number": (j.get("payload") or {}).get("track_number") or "",
            }
            for j in DOWNLOAD_JOBS.values()
            if j.get("status") in ("queued", "running")
        ]
        effective_since = 0 if since_seq > DOWNLOAD_EVENT_SEQ else since_seq
        recent_events = [e for e in DOWNLOAD_EVENTS if e["seq"] > effective_since]
        latest_seq = DOWNLOAD_EVENT_SEQ

    return {
        "pending_count": len(active_jobs),
        "active_jobs": active_jobs,
        "events": recent_events,
        "latest_seq": latest_seq,
    }