import time
import os
from datetime import datetime, timedelta
from typing import Optional
import requests
from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from pydantic import BaseModel
from sqlalchemy.orm import Session
from .. import database, models
from .. import state as app_state
from fastapi import BackgroundTasks
from sqlalchemy import text
from .. import audio_core, ytdlp
from ..services.cover_atlas import bump_atlas_epoch, prebuild_atlas_pages_background
from ..services.media_organizer import cleanup_orphan_directories
from .duplicates import encode_fp_bytes

router = APIRouter(prefix="/api", tags=["system"])


# --- PARAMÈTRES ACOUSTID ---

def get_acoustid_config(db: Session) -> dict:
    key_row = db.query(models.AppSetting).filter_by(key="acoustid_api_key").first()
    enabled_row = db.query(models.AppSetting).filter_by(key="acoustid_enabled").first()

    if key_row is not None:
        api_key = (key_row.value or "").strip()
        source = "db" if api_key else "none"
    else:
        api_key = (app_state.ACOUSTID_API_KEY or "").strip()
        source = "env" if api_key else "none"

    if enabled_row is not None:
        enabled = (enabled_row.value or "").strip().lower() in ("1", "true", "yes", "on")
    else:
        enabled = bool(api_key)

    return {
        "api_key": api_key,
        "has_key": bool(api_key),
        "enabled": bool(enabled and api_key),
        "raw_enabled": bool(enabled),
        "source": source,
    }


def _verify_acoustid_api_key(api_key: str) -> tuple[bool, str]:
    """Vérifie la validité de la clé API auprès de api.acoustid.org."""
    clean = (api_key or "").strip()
    if not clean:
        return False, "Clé API vide."
    try:
        resp = requests.post(
            "https://api.acoustid.org/v2/lookup",
            data={
                "client": clean,
                "duration": "60",
                "fingerprint": "AQAA",
            },
            timeout=8,
        )
        data = resp.json()
    except requests.RequestException as e:
        return False, f"Impossible de joindre api.acoustid.org : {e}"
    except ValueError:
        return False, f"Réponse invalide d'AcoustID (HTTP {resp.status_code})."

    if data.get("status") == "ok":
        return True, ""

    err = data.get("error") or {}
    code = err.get("code")
    msg = err.get("message") or "Clé API AcoustID invalide."
    # Code 4 = invalid API key ; Code 3 = invalid fingerprint (signifie que la clé a bien été acceptée)
    if code == 3:
        return True, ""
    if code == 4 or "invalid api key" in msg.lower():
        return False, "Clé API AcoustID invalide (refusée par api.acoustid.org)."
    return False, f"Erreur AcoustID : {msg}"


class AcoustIdSettingsRequest(BaseModel):
    api_key: Optional[str] = None
    enabled: bool = True
    check_key: bool = False


@router.get("/settings/acoustid")
def get_acoustid_settings(
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    cfg = get_acoustid_config(db)
    raw = cfg["api_key"]
    masked = f"{raw[:4]}••••{raw[-2:]}" if len(raw) > 6 else ("••••••" if raw else "")
    return {
        "has_key": cfg["has_key"],
        "enabled": cfg["enabled"],
        "masked_key": masked,
        "api_key": raw,
        "source": cfg["source"],
    }


@router.post("/settings/acoustid")
def update_acoustid_settings(
    payload: AcoustIdSettingsRequest,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    current_cfg = get_acoustid_config(db)
    candidate_key = payload.api_key.strip() if payload.api_key is not None else current_cfg["api_key"]

    if candidate_key and (payload.check_key or payload.enabled):
        is_valid, err_reason = _verify_acoustid_api_key(candidate_key)
        if not is_valid:
            raise HTTPException(status_code=400, detail=err_reason)

    key_row = db.query(models.AppSetting).filter_by(key="acoustid_api_key").first()
    if payload.api_key is not None:
        if key_row:
            key_row.value = candidate_key
        else:
            db.add(models.AppSetting(key="acoustid_api_key", value=candidate_key))

    db.flush()
    updated_cfg = get_acoustid_config(db)
    effective_enabled = bool(payload.enabled and updated_cfg["has_key"])

    enabled_row = db.query(models.AppSetting).filter_by(key="acoustid_enabled").first()
    if enabled_row:
        enabled_row.value = "1" if effective_enabled else "0"
    else:
        db.add(models.AppSetting(key="acoustid_enabled", value="1" if effective_enabled else "0"))

    db.commit()
    res = get_acoustid_settings(user=user, db=db)
    res["verified"] = bool(candidate_key and (payload.check_key or effective_enabled))
    return res


# --- PARAMÈTRES JELLYFIN ---

def _normalize_jellyfin_url(raw_url: str) -> str:
    clean = (raw_url or "").strip()
    if "#" in clean:
        clean = clean.split("#", 1)[0]
    clean = clean.rstrip("/")
    for suffix in ("/web/index.html", "/web"):
        if clean.lower().endswith(suffix):
            clean = clean[: -len(suffix)].rstrip("/")
    if clean and not clean.lower().startswith(("http://", "https://")):
        clean = f"http://{clean}"
    return clean


def _build_jellyfin_headers(api_key: str) -> dict:
    safe_key = (api_key or "").replace('"', "").strip()
    auth_val = (
        f'MediaBrowser Client="Jellytag", Device="Jellytag", '
        f'DeviceId="jellytag-server", Version="1.0.0", Token="{safe_key}"'
    )
    return {
        "Authorization": auth_val,
        "X-Emby-Authorization": auth_val,
        "X-MediaBrowser-Token": safe_key,
        "X-Emby-Token": safe_key,
        "Accept": "application/json",
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Jellytag/1.0",
    }


def _jellyfin_request(method: str, url: str, api_key: str, timeout: int = 8, **kwargs) -> requests.Response:
    from urllib.parse import urljoin
    headers = _build_jellyfin_headers(api_key)
    resp = requests.request(method, url, headers=headers, timeout=timeout, allow_redirects=False, **kwargs)
    for _ in range(3):
        if resp.status_code not in (301, 302, 303, 307, 308):
            break
        loc = resp.headers.get("Location")
        if not loc:
            break
        next_url = urljoin(resp.url, loc)
        next_method = "GET" if (resp.status_code == 303 and method.upper() != "GET") else method
        resp = requests.request(next_method, next_url, headers=headers, timeout=timeout, allow_redirects=False, **kwargs)
    return resp


def get_jellyfin_config(db: Session) -> dict:
    url_row = db.query(models.AppSetting).filter_by(key="jellyfin_url").first()
    key_row = db.query(models.AppSetting).filter_by(key="jellyfin_api_key").first()
    enabled_row = db.query(models.AppSetting).filter_by(key="jellyfin_enabled").first()

    env_url = _normalize_jellyfin_url(os.getenv("JELLYFIN_URL", ""))
    env_key = (os.getenv("JELLYFIN_API_KEY", "") or "").strip()

    url = _normalize_jellyfin_url(url_row.value) if url_row is not None else env_url
    api_key = (key_row.value or "").strip() if key_row is not None else env_key

    if url_row is not None or key_row is not None:
        source = "db" if (url and api_key) else "none"
    else:
        source = "env" if (url and api_key) else "none"

    has_config = bool(url and api_key)
    if enabled_row is not None:
        enabled = (enabled_row.value or "").strip().lower() in ("1", "true", "yes", "on")
    else:
        enabled = has_config

    return {
        "url": url,
        "api_key": api_key,
        "has_config": has_config,
        "enabled": bool(enabled and has_config),
        "source": source,
    }


def _verify_jellyfin_connection(url: str, api_key: str) -> tuple[bool, str, str]:
    base_url = _normalize_jellyfin_url(url)
    clean_key = (api_key or "").strip()
    if not base_url or not clean_key:
        return False, "URL et clé API Jellyfin requises.", ""
    try:
        resp = _jellyfin_request("GET", f"{base_url}/System/Info", clean_key, timeout=8)
    except requests.RequestException as e:
        return False, f"Impossible de joindre le serveur Jellyfin : {e}", ""

    if resp.status_code == 401:
        return False, "Clé API Jellyfin refusée (HTTP 401 Unauthorized).", ""
    if resp.status_code == 403:
        ct = (resp.headers.get("Content-Type") or "").lower()
        if "text/html" in ct:
            return False, "Accès bloqué en amont par le reverse-proxy / WAF (HTTP 403 HTML). Utilise l'URL interne Docker (ex: http://jellyfin:8096) si possible.", ""
        return False, "Accès refusé par Jellyfin (HTTP 403 Forbidden — vérifie que la clé vient de Tableau de bord → Clés d'API).", ""
    if resp.status_code != 200:
        return False, f"Réponse inattendue de Jellyfin (HTTP {resp.status_code}).", ""
    try:
        data = resp.json() or {}
        srv_name = (data.get("ServerName") or "Jellyfin").strip()
        srv_ver = (data.get("Version") or "").strip()
        label = f"{srv_name} (v{srv_ver})" if srv_ver else srv_name
        return True, "", label
    except ValueError:
        return False, "Réponse non-JSON reçue (vérifie l'URL de base du serveur Jellyfin).", ""


import threading as _jf_threading

_JF_DEBOUNCE_LOCK = _jf_threading.Lock()
_JF_DEBOUNCE_TIMER: Optional[_jf_threading.Timer] = None
_JF_PENDING_UPDATES: dict[tuple[str, str], dict] = {}
_JF_DEBOUNCE_SECONDS = 3.0


def _flush_jellyfin_updates_now(updates: list[dict], db: Optional[Session] = None) -> tuple[bool, str]:
    global _JF_TM
    if not updates:
        return False, "Aucun chemin."
    with _JF_L:
        for it in updates:
            _JF_Q[(it["Path"], it["UpdateType"])] = it
        if _JF_TM is not None:
            _JF_TM.cancel()
        _JF_TM = _jf_t.Timer(3.0, _jf_fire)
        _JF_TM.daemon = True
        _JF_TM.start()
    return True, "Debounce 3s"

    own_db = db is None
    sess = database.SessionLocal() if own_db else db
    try:
        cfg = get_jellyfin_config(sess)
        if not cfg["enabled"] or not cfg["has_config"]:
            return False, "Synchronisation Jellyfin désactivée."

        jf_music_root = ""
        try:
            vf_r = _jellyfin_request("GET", f"{cfg['url']}/Library/VirtualFolders", cfg["api_key"], timeout=5)
            if vf_r.status_code == 200:
                music_vfs = _select_target_music_folders(vf_r.json() or [])
                for vf in music_vfs:
                    locs = [p.rstrip("/") for p in (vf.get("Locations") or []) if p]
                    if locs:
                        jf_music_root = locs[0]
                        break
        except Exception:
            jf_music_root = ""

        local_root = os.path.abspath(app_state.MUSIC_DIR).rstrip("/")
        if jf_music_root and jf_music_root != local_root:
            remapped = []
            for item in updates:
                p = item["Path"]
                if p == local_root:
                    p = jf_music_root
                elif p.startswith(local_root + "/"):
                    p = jf_music_root + p[len(local_root):]
                remapped.append({"Path": p, "UpdateType": item["UpdateType"]})
            updates = remapped

        r = _jellyfin_request(
            "POST",
            f"{cfg['url']}/Library/Media/Updated",
            cfg["api_key"],
            timeout=6,
            json={"Updates": updates},
        )
        if r.status_code in (200, 202, 204):
            return True, f"{len(updates)} {'chemin notifié' if len(updates) == 1 else 'chemins notifiés'} à Jellyfin."
        return trigger_jellyfin_library_refresh(sess)
    except Exception as e:
        return False, f"Erreur notification ciblée Jellyfin : {e}"
    finally:
        if own_db:
            sess.close()


def _on_jellyfin_debounce_fire():
    global _JF_DEBOUNCE_TIMER
    with _JF_DEBOUNCE_LOCK:
        _JF_DEBOUNCE_TIMER = None
        batch = list(_JF_PENDING_UPDATES.values())
        _JF_PENDING_UPDATES.clear()
    if batch:
        _flush_jellyfin_updates_now(batch, db=None)


import threading as _jf_t
_JF_L = _jf_t.Lock()
_JF_TM = None
_JF_Q = {}

def _jf_flush(ups, db=None):
    if not ups:
        return False, "Vide"
    if len(ups) > 30:
        return trigger_jellyfin_library_refresh(db)
    own = db is None
    s = database.SessionLocal() if own else db
    try:
        c = get_jellyfin_config(s)
        if not c["enabled"] or not c["has_config"]:
            return False, "Off"
        r = _jellyfin_request("POST", f"{c['url']}/Library/Media/Updated", c["api_key"], timeout=6, json={"Updates": ups})
        return (True, "OK") if r.status_code in (200, 202, 204) else trigger_jellyfin_library_refresh(s)
    except Exception as e:
        return False, str(e)
    finally:
        if own:
            s.close()

def _jf_fire():
    global _JF_TM
    with _JF_L:
        _JF_TM = None
        b = list(_JF_Q.values())
        _JF_Q.clear()
    if b:
        _jf_flush(b)

def notify_jellyfin_paths_updated(
    modified_paths: list[str] | set[str] | None = None,
    deleted_paths: list[str] | set[str] | None = None,
    created_paths: list[str] | set[str] | None = None,
    db: Optional[Session] = None,
    immediate: bool = False,
) -> tuple[bool, str]:
    """Regroupe les chemins modifiés sur 3 secondes (debounce) puis notifie Jellyfin via POST /Library/Media/Updated."""
    global _JF_DEBOUNCE_TIMER
    incoming: list[dict] = []
    for p_set, u_type in (
        (deleted_paths, "Deleted"),
        (created_paths, "Created"),
        (modified_paths, "Modified"),
    ):
        for raw_p in (p_set or []):
            clean_p = (raw_p or "").strip()
            if not clean_p:
                continue
            abs_p = os.path.abspath(clean_p)
            incoming.append({"Path": abs_p, "UpdateType": u_type})

    if not incoming and not immediate:
        return False, "Aucun chemin à notifier."

    with _JF_DEBOUNCE_LOCK:
        for item in incoming:
            _JF_PENDING_UPDATES[(item["Path"], item["UpdateType"])] = item
        if immediate:
            if _JF_DEBOUNCE_TIMER is not None:
                _JF_DEBOUNCE_TIMER.cancel()
                _JF_DEBOUNCE_TIMER = None
            batch = list(_JF_PENDING_UPDATES.values())
            _JF_PENDING_UPDATES.clear()
        else:
            if _JF_DEBOUNCE_TIMER is not None:
                _JF_DEBOUNCE_TIMER.cancel()
            _JF_DEBOUNCE_TIMER = _jf_threading.Timer(_JF_DEBOUNCE_SECONDS, _on_jellyfin_debounce_fire)
            _JF_DEBOUNCE_TIMER.daemon = True
            _JF_DEBOUNCE_TIMER.start()
            return True, f"{len(_JF_PENDING_UPDATES)} {'chemin mis' if len(_JF_PENDING_UPDATES) == 1 else 'chemins mis'} en file pour notification Jellyfin (debounce 3s)."

    return _flush_jellyfin_updates_now(batch, db=db)


def trigger_jellyfin_library_refresh(db: Optional[Session] = None) -> tuple[bool, str]:
    """Déclenche le rafraîchissement des médiathèques musicales sur le serveur Jellyfin configuré."""
    own_db = db is None
    sess = database.SessionLocal() if own_db else db
    try:
        cfg = get_jellyfin_config(sess)
        if not cfg["enabled"] or not cfg["has_config"]:
            return False, "Synchronisation Jellyfin désactivée ou non configurée."
        base_url = cfg["url"]
        api_key = cfg["api_key"]

        music_ids: list[str] = []
        try:
            vf_r = _jellyfin_request("GET", f"{base_url}/Library/VirtualFolders", api_key, timeout=6)
            if vf_r.status_code == 200:
                for vf in (vf_r.json() or []):
                    if (vf.get("CollectionType") or "").strip().lower() == "music" and vf.get("ItemId"):
                        music_ids.append(str(vf["ItemId"]))
        except Exception:
            music_ids = []

        if music_ids:
            for item_id in music_ids:
                r = _jellyfin_request(
                    "POST",
                    f"{base_url}/Items/{item_id}/Refresh",
                    api_key,
                    timeout=8,
                    params={"Recursive": "true", "ImageRefreshMode": "Default", "MetadataRefreshMode": "Default"},
                )
                if r.status_code not in (200, 202, 204):
                    return False, f"Erreur Jellyfin lors du rafraîchissement (HTTP {r.status_code})."
            return True, f"Rafraîchissement lancé sur {len(music_ids)} {'médiathèque musicale' if len(music_ids) == 1 else 'médiathèques musicales'}."

        r_all = _jellyfin_request("POST", f"{base_url}/Library/Refresh", api_key, timeout=8)
        if r_all.status_code in (200, 202, 204):
            return True, "Rafraîchissement global Jellyfin lancé."
        return False, f"Erreur Jellyfin (HTTP {r_all.status_code})."
    except Exception as e:
        return False, f"Erreur communication Jellyfin : {e}"
    finally:
        if own_db:
            sess.close()


class JellyfinSettingsRequest(BaseModel):
    url: Optional[str] = None
    api_key: Optional[str] = None
    enabled: bool = True
    check_connection: bool = False


@router.get("/settings/jellyfin")
def get_jellyfin_settings(
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    cfg = get_jellyfin_config(db)
    raw = cfg["api_key"]
    masked = f"{raw[:4]}••••{raw[-2:]}" if len(raw) > 6 else ("••••••" if raw else "")
    return {
        "url": cfg["url"],
        "api_key": raw,
        "masked_key": masked,
        "has_config": cfg["has_config"],
        "enabled": cfg["enabled"],
        "source": cfg["source"],
    }


@router.post("/settings/jellyfin")
def update_jellyfin_settings(
    payload: JellyfinSettingsRequest,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    current_cfg = get_jellyfin_config(db)
    cand_url = _normalize_jellyfin_url(payload.url) if payload.url is not None else current_cfg["url"]
    cand_key = payload.api_key.strip() if payload.api_key is not None else current_cfg["api_key"]

    server_label = ""
    if (cand_url or cand_key) and (payload.check_connection or payload.enabled):
        ok, err_msg, server_label = _verify_jellyfin_connection(cand_url, cand_key)
        if not ok:
            raise HTTPException(status_code=400, detail=err_msg)

    if payload.url is not None:
        url_row = db.query(models.AppSetting).filter_by(key="jellyfin_url").first()
        if url_row:
            url_row.value = cand_url
        else:
            db.add(models.AppSetting(key="jellyfin_url", value=cand_url))

    if payload.api_key is not None:
        key_row = db.query(models.AppSetting).filter_by(key="jellyfin_api_key").first()
        if key_row:
            key_row.value = cand_key
        else:
            db.add(models.AppSetting(key="jellyfin_api_key", value=cand_key))

    db.flush()
    updated_cfg = get_jellyfin_config(db)
    eff_enabled = bool(payload.enabled and updated_cfg["has_config"])

    enabled_row = db.query(models.AppSetting).filter_by(key="jellyfin_enabled").first()
    if enabled_row:
        enabled_row.value = "1" if eff_enabled else "0"
    else:
        db.add(models.AppSetting(key="jellyfin_enabled", value="1" if eff_enabled else "0"))

    db.commit()
    res = get_jellyfin_settings(user=user, db=db)
    res["server_name"] = server_label
    return res


def _select_target_music_folders(vfs: list[dict]) -> list[dict]:
    music_vfs = [
        vf for vf in (vfs or [])
        if (vf.get("CollectionType") or "").strip().lower() == "music"
    ]
    if not music_vfs:
        return []
    music_root = os.path.abspath(app_state.MUSIC_DIR).rstrip(os.sep).lower()
    matched = []
    for vf in music_vfs:
        locs = [os.path.abspath(p).rstrip(os.sep).lower() for p in (vf.get("Locations") or []) if p]
        if any(loc == music_root or loc.startswith(music_root + os.sep) or music_root.startswith(loc + os.sep) for loc in locs):
            matched.append(vf)
    return matched or music_vfs


def _inspect_jellyfin_music_library(base_url: str, api_key: str) -> dict:
    vf_r = _jellyfin_request("GET", f"{base_url}/Library/VirtualFolders", api_key, timeout=8)
    if vf_r.status_code == 401:
        raise HTTPException(status_code=400, detail="Clé API Jellyfin refusée (HTTP 401).")
    if vf_r.status_code == 403:
        raise HTTPException(status_code=400, detail="Accès refusé par Jellyfin pour lire les médiathèques (HTTP 403).")
    if vf_r.status_code != 200:
        raise HTTPException(status_code=400, detail=f"Impossible de lire les médiathèques Jellyfin (HTTP {vf_r.status_code}).")

    vfs = vf_r.json() or []
    target_vfs = _select_target_music_folders(vfs)
    if not target_vfs:
        return {
            "library_found": False,
            "libraries": [],
            "conflicts": [],
            "message": "Aucune médiathèque de type Musique trouvée sur Jellyfin.",
        }

    libraries_summary = []
    conflicts = []
    tips = []

    for vf in target_vfs:
        name = (vf.get("Name") or "Musique").strip()
        item_id = str(vf.get("ItemId") or "")
        locs = list(vf.get("Locations") or [])
        opts = dict(vf.get("LibraryOptions") or {})
        libraries_summary.append({"name": name, "item_id": item_id, "locations": locs})

        # 1. Lecteur NFO local actif (Jellyfin DOIT lire les album.nfo / artist.nfo de Jellytag)
        local_readers = opts.get("LocalMetadataReaderOrder")
        if isinstance(local_readers, list) and "Nfo" not in local_readers:
            conflicts.append({
                "id": f"{name}:LocalMetadataReaderOrder",
                "library": name,
                "setting": "LocalMetadataReaderOrder",
                "label": "Lecture des fichiers locaux .nfo",
                "current": ", ".join(str(x) for x in local_readers) or "Désactivé",
                "recommended": "Nfo activé",
                "reason": "Indispensable pour que Jellyfin lise les UUID MusicBrainz, notes, critiques et multi-genres écrits par Jellytag.",
                "fixable": True,
            })

        # 2. Réécriture des .nfo par Jellyfin (Jellyfin NE DOIT PAS réécrire dans /music lors de ses scans nocturnes)
        meta_savers = opts.get("MetadataSavers")
        save_local = opts.get("SaveLocalMetadata")
        if (isinstance(meta_savers, list) and len(meta_savers) > 0) or save_local is True:
            cur_savers = ", ".join(str(x) for x in (meta_savers or [])) or "SaveLocalMetadata=True"
            conflicts.append({
                "id": f"{name}:MetadataSavers",
                "library": name,
                "setting": "MetadataSavers",
                "label": "Écriture de fichiers .nfo / images par Jellyfin dans /music",
                "current": f"Activé ({cur_savers})",
                "recommended": "Désactivé (lecture seule côté Jellyfin, écriture par Jellytag)",
                "reason": "Empêche les scans planifiés de Jellyfin de réécrire les .nfo et de modifier les dates de fichiers la nuit.",
                "fixable": True,
            })

        # 3. Surveillance temps réel (inotify) qui entre en collision avec Jellytag & casse les IDs Symfonium
        rt_mon = opts.get("EnableRealtimeMonitor")
        if rt_mon is True:
            conflicts.append({
                "id": f"{name}:EnableRealtimeMonitor",
                "library": name,
                "setting": "EnableRealtimeMonitor",
                "label": "Surveillance temps réel du système de fichiers (inotify)",
                "current": "Activé",
                "recommended": "Désactivé (notifications API ciblées par Jellytag)",
                "reason": "Quand inotify est actif, Jellyfin scanne un dossier pendant que Jellytag déplace/tague encore les pistes, ce qui régénère les ItemId et coupe la lecture dans Symfonium.",
                "fixable": True,
            })

        # 4. Téléchargeurs de métadonnées distantes (globaux + TypeOptions par entité MusicArtist/MusicAlbum/Audio)
        active_meta_fetchers: list[str] = [str(x) for x in (opts.get("MetadataDownloaders") or []) if x]
        for to in (opts.get("TypeOptions") or []):
            if not isinstance(to, dict):
                continue
            t_name = to.get("Type") or "Media"
            for mf in (to.get("MetadataFetchers") or []):
                lbl = f"{mf} ({t_name})"
                if lbl not in active_meta_fetchers:
                    active_meta_fetchers.append(lbl)
        if active_meta_fetchers:
            conflicts.append({
                "id": f"{name}:MetadataFetchersAll",
                "library": name,
                "setting": "MetadataFetchers",
                "label": "Scrapers de métadonnées distantes (Artistes / Albums / Pistes)",
                "current": ", ".join(active_meta_fetchers),
                "recommended": "Aucun (100% tags & NFO locaux Jellytag)",
                "reason": "Les scrapers distants peuvent écraser les genres, années, titres ou regrouper différemment tes albums.",
                "fixable": True,
            })

        # 5. Fournisseurs d'images distants (globaux + TypeOptions)
        active_img_fetchers: list[str] = [str(x) for x in (opts.get("ImageFetchers") or []) if x]
        for to in (opts.get("TypeOptions") or []):
            if not isinstance(to, dict):
                continue
            t_name = to.get("Type") or "Media"
            for imf in (to.get("ImageFetchers") or []):
                lbl = f"{imf} ({t_name})"
                if lbl not in active_img_fetchers:
                    active_img_fetchers.append(lbl)
        if active_img_fetchers:
            conflicts.append({
                "id": f"{name}:ImageFetchersAll",
                "library": name,
                "setting": "ImageFetchers",
                "label": "Fournisseurs d'images distants (pochettes & photos artistes)",
                "current": ", ".join(active_img_fetchers),
                "recommended": "Aucun (cover.jpg & folder.jpg locaux)",
                "reason": "Évite que Jellyfin ne remplace les pochettes et photos d'artistes préparées par Jellytag.",
                "fixable": True,
            })

        # 6. Fournisseurs de paroles distants
        lyr_prov = opts.get("LyricProviders")
        if isinstance(lyr_prov, list) and len(lyr_prov) > 0:
            conflicts.append({
                "id": f"{name}:LyricProviders",
                "library": name,
                "setting": "LyricProviders",
                "label": "Fournisseurs de paroles distants",
                "current": ", ".join(str(x) for x in lyr_prov),
                "recommended": "Aucun (.lrc locaux Jellytag)",
                "reason": "Évite qu'un scraper de paroles distant n'écrase les .lrc synchronisés et nettoyés par Jellytag.",
                "fixable": True,
            })

        # 7. Rafraîchissement automatique périodique des métadonnées Jellyfin
        auto_refresh_days = int(opts.get("AutomaticRefreshIntervalDays") or 0)
        if auto_refresh_days > 0:
            conflicts.append({
                "id": f"{name}:AutomaticRefreshIntervalDays",
                "library": name,
                "setting": "AutomaticRefreshIntervalDays",
                "label": "Remplacement périodique automatique des métadonnées",
                "current": f"Tous les {auto_refresh_days} jours",
                "recommended": "Jamais (0)",
                "reason": "Empêche Jellyfin de relancer périodiquement un rafraîchissement complet qui perturbe la synchro Symfonium.",
                "fixable": True,
            })
        # 8. Conseil de performance : alignement direct du chemin entre Jellytag et Jellyfin (évite la traduction de préfixe)
        music_root_norm = os.path.abspath(app_state.MUSIC_DIR).rstrip("/")
        norm_locs = [os.path.abspath(p).rstrip("/") for p in locs if p]
        if norm_locs and music_root_norm not in norm_locs:
            tips.append({
                "id": f"{name}:MountPathPerformanceTip",
                "library": name,
                "label": "Conseil de performance : chemin musical direct",
                "current": f"Jellytag : {music_root_norm} • Jellyfin : {', '.join(norm_locs)}",
                "recommended": norm_locs[0],
                "reason": (
                    f"La traduction automatique des chemins est active et fonctionnelle, mais si tu montes aussi "
                    f"« {norm_locs[0]} » dans Jellytag et le renseignes dans Fichiers → Indexation, Préparation & Optimisation, "
                    f"les notifications ciblées éviteront l'appel supplémentaire /Library/VirtualFolders."
                ),
            })


    checked_settings = []
    for vf in target_vfs:
        lib_name = (vf.get("Name") or "Musique").strip()
        opts = dict(vf.get("LibraryOptions") or {})
        checked_settings.append({
            "library": lib_name,
            "enable_realtime_monitor": opts.get("EnableRealtimeMonitor"),
            "local_metadata_reader_order": opts.get("LocalMetadataReaderOrder"),
            "metadata_savers": opts.get("MetadataSavers"),
            "save_local_metadata": opts.get("SaveLocalMetadata"),
            "metadata_downloaders": opts.get("MetadataDownloaders"),
            "image_fetchers": opts.get("ImageFetchers"),
            "lyric_providers": opts.get("LyricProviders"),
            "automatic_refresh_interval_days": opts.get("AutomaticRefreshIntervalDays"),
        })

    return {
        "library_found": True,
        "libraries": libraries_summary,
        "checked_settings": checked_settings,
        "conflicts": conflicts,
        "tips": tips,
        "message": (
            f"{len(conflicts)} {'conflit détecté' if len(conflicts) == 1 else 'conflits détectés'} sur {', '.join(x['name'] for x in libraries_summary)}."
            if conflicts
            else f"Aucun conflit détecté sur {', '.join(x['name'] for x in libraries_summary)}."
        ),
    }


@router.get("/settings/jellyfin/library-check")
def check_jellyfin_music_library(
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    cfg = get_jellyfin_config(db)
    if not cfg["has_config"]:
        raise HTTPException(status_code=400, detail="URL et clé API Jellyfin non configurées.")
    return _inspect_jellyfin_music_library(cfg["url"], cfg["api_key"])


@router.post("/settings/jellyfin/library-resolve")
def resolve_jellyfin_music_library_conflicts(
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    cfg = get_jellyfin_config(db)
    if not cfg["has_config"]:
        raise HTTPException(status_code=400, detail="URL et clé API Jellyfin non configurées.")

    base_url = cfg["url"]
    api_key = cfg["api_key"]
    vf_r = _jellyfin_request("GET", f"{base_url}/Library/VirtualFolders", api_key, timeout=8)
    if vf_r.status_code != 200:
        raise HTTPException(status_code=400, detail=f"Impossible de lire les médiathèques Jellyfin (HTTP {vf_r.status_code}).")

    vfs = vf_r.json() or []
    target_vfs = _select_target_music_folders(vfs)
    if not target_vfs:
        raise HTTPException(status_code=404, detail="Aucune médiathèque musicale trouvée sur Jellyfin.")

    resolved_libs: list[str] = []
    for vf in target_vfs:
        name = (vf.get("Name") or "").strip()
        if not name:
            continue
        opts = dict(vf.get("LibraryOptions") or {})
        # Lecture des .nfo locaux active, mais zéro écriture parasite par Jellyfin dans /music
        readers = list(opts.get("LocalMetadataReaderOrder") or [])
        if "Nfo" not in readers:
            readers.insert(0, "Nfo")
        opts["LocalMetadataReaderOrder"] = readers
        opts["SaveLocalMetadata"] = False
        opts["MetadataSavers"] = []
        opts["EnableRealtimeMonitor"] = False
        opts["AutomaticRefreshIntervalDays"] = 0
        if "SaveLyricsIntoMediaFolder" in opts:
            opts["SaveLyricsIntoMediaFolder"] = False
        if "MetadataDownloaders" in opts:
            opts["MetadataDownloaders"] = []
        if "ImageFetchers" in opts:
            opts["ImageFetchers"] = []
        if "LyricProviders" in opts:
            opts["LyricProviders"] = []
        if isinstance(opts.get("TypeOptions"), list):
            cleaned_to = []
            for to in opts["TypeOptions"]:
                if isinstance(to, dict):
                    to_copy = dict(to)
                    to_copy["MetadataFetchers"] = []
                    to_copy["MetadataFetcherOrder"] = []
                    to_copy["ImageFetchers"] = []
                    cleaned_to.append(to_copy)
                else:
                    cleaned_to.append(to)
            opts["TypeOptions"] = cleaned_to

        upd_r = _jellyfin_request(
            "POST",
            f"{base_url}/Library/VirtualFolders/LibraryOptions",
            api_key,
            timeout=10,
            json={"Id": vf.get("ItemId"), "LibraryOptions": opts},
        )
        if upd_r.status_code not in (200, 204):
            # Repli sur l'endpoint /Library/VirtualFolders si la route LibraryOptions diffère selon la version Jellyfin
            upd_r = _jellyfin_request(
                "POST",
                f"{base_url}/Library/VirtualFolders",
                api_key,
                timeout=10,
                params={"name": name, "collectionType": vf.get("CollectionType") or "music", "refreshLibrary": "false"},
                json=opts,
            )
        if upd_r.status_code not in (200, 204):
            raise HTTPException(
                status_code=400,
                detail=f"Impossible de mettre à jour la bibliothèque « {name} » sur Jellyfin (HTTP {upd_r.status_code}).",
            )
        resolved_libs.append(name)

    recheck = _inspect_jellyfin_music_library(base_url, api_key)
    return {
        "status": "ok",
        "resolved_libraries": resolved_libs,
        **recheck,
    }


@router.post("/settings/jellyfin/refresh")
def manual_jellyfin_refresh(
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    ok, msg = trigger_jellyfin_library_refresh(db)
    if not ok:
        raise HTTPException(status_code=400, detail=msg)
    return {"status": "ok", "message": msg}


class MusicDirRequest(BaseModel):
    path: str


@router.get("/settings/music-dir")
def get_music_dir_setting(
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    row = db.query(models.AppSetting).filter_by(key="music_dir").first()
    configured = (row.value or "").strip() if row else ""
    return {
        "music_dir": app_state.MUSIC_DIR,
        "configured_path": configured or app_state.MUSIC_DIR,
        "exists": os.path.isdir(app_state.MUSIC_DIR),
    }


@router.post("/settings/music-dir")
def update_music_dir_setting(
    payload: MusicDirRequest,
    background_tasks: BackgroundTasks,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    if app_state.TASK_STATUS["scan"]["running"] or app_state.TASK_STATUS["import"]["running"]:
        raise HTTPException(status_code=409, detail="Attends la fin du scan ou de l'import en cours avant de changer le dossier.")

    raw_p = (payload.path or "").strip()
    if not raw_p:
        raise HTTPException(status_code=400, detail="Le chemin du dossier musical ne peut pas être vide.")
    abs_p = os.path.abspath(raw_p)
    if not os.path.isdir(abs_p):
        raise HTTPException(
            status_code=400,
            detail=f"Le dossier « {abs_p} » n'existe pas dans le conteneur (vérifie le volume monté dans docker-compose).",
        )

    try:
        active_p = app_state.set_music_dir(abs_p)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    row = db.query(models.AppSetting).filter_by(key="music_dir").first()
    if row:
        row.value = active_p
    else:
        db.add(models.AppSetting(key="music_dir", value=active_p))
    db.commit()
    app_state.invalidate_artist_photos_cache()
    from .artists import warm_artist_photos_cache
    warm_artist_photos_cache(db)
    app_state.bump_library_version()

    return {
        "status": "ok",
        "music_dir": active_p,
        "exists": True,
        "scan_started": False,
    }


class MusicLibraryCreate(BaseModel):
    name: str
    path: str
    is_default: bool = False
    is_fixed: bool = False

class MusicLibraryUpdate(BaseModel):
    name: Optional[str] = None
    path: Optional[str] = None
    is_default: Optional[bool] = None
    is_fixed: Optional[bool] = None

def _sync_libs(db: Session):
    rows = db.query(models.MusicLibrary).order_by(models.MusicLibrary.sort_order.asc(), models.MusicLibrary.id.asc()).all()
    app_state.set_music_libraries([{"id": r.id, "name": r.name, "path": r.path, "is_default": r.is_default, "is_fixed": bool(getattr(r, "is_fixed", False)), "sort_order": r.sort_order} for r in rows])
    return rows

_JF_VF_CACHE: dict = {"ts": 0.0, "key": "", "music_libs": []}


def _get_jellyfin_music_libs_cached(cfg: dict) -> list[dict]:
    if not cfg.get("has_config"):
        return []
    now = time.time()
    url = (cfg.get("url") or "").rstrip("/")
    api_key = cfg.get("api_key") or ""
    cache_key = f"{url}|{api_key}"
    if _JF_VF_CACHE["key"] == cache_key and (now - _JF_VF_CACHE["ts"]) < 30.0:
        return _JF_VF_CACHE["music_libs"]
    try:
        r = _jellyfin_request("GET", f"{url}/Library/VirtualFolders", api_key, timeout=3)
        if r.status_code == 200:
            folders = r.json() or []
            music_libs: list[dict] = []
            for vf in folders:
                ctype = (vf.get("CollectionType") or "").strip().lower()
                if ctype != "music":
                    continue
                vf_name = (vf.get("Name") or "Jellyfin").strip()
                item_id = str(vf.get("ItemId") or "").strip()
                locs = [os.path.abspath(loc).rstrip("/") for loc in (vf.get("Locations") or []) if loc]
                sample_rel_paths: list[str] = []
                if item_id and locs:
                    try:
                        ir = _jellyfin_request(
                            "GET",
                            f"{url}/Items?ParentId={item_id}&Recursive=true&IncludeItemTypes=Audio&Fields=Path&Limit=5",
                            api_key,
                            timeout=3,
                        )
                        if ir.status_code == 200:
                            for it in (ir.json() or {}).get("Items") or []:
                                ipath = (it.get("Path") or "").strip()
                                if not ipath:
                                    continue
                                for loc in locs:
                                    prefix = loc.rstrip("/") + "/"
                                    if ipath.startswith(prefix):
                                        rel = ipath[len(prefix):].lstrip("/")
                                        if rel:
                                            sample_rel_paths.append(rel)
                                        break
                    except Exception:
                        pass
                music_libs.append({
                    "name": vf_name,
                    "name_low": vf_name.lower(),
                    "locs": locs,
                    "locs_low": [p.lower() for p in locs],
                    "bases_low": [os.path.basename(p).lower() for p in locs if os.path.basename(p)],
                    "sample_rel_paths": sample_rel_paths,
                })
            _JF_VF_CACHE["ts"] = now
            _JF_VF_CACHE["key"] = cache_key
            _JF_VF_CACHE["music_libs"] = music_libs
            return music_libs
    except Exception:
        pass
    return _JF_VF_CACHE["music_libs"] if _JF_VF_CACHE["key"] == cache_key else []


@router.get("/libraries")
def list_music_libraries(user: str = Depends(app_state.verify_token), db: Session = Depends(database.get_db)):
    rows = _sync_libs(db)
    cnts = dict(db.execute(text("SELECT library_id, count(*) FROM tracks WHERE library_id IS NOT NULL GROUP BY library_id")).fetchall())
    cfg = get_jellyfin_config(db)
    jf_music_libs = _get_jellyfin_music_libs_cached(cfg)

    out = []
    for r in rows:
        lib_norm = os.path.abspath(r.path).rstrip("/").lower()
        lib_base = os.path.basename(lib_norm)
        lib_name_low = (r.name or "").strip().lower()

        matched_jf_name = ""
        matched_jf_path = ""
        same_path = False

        # Passe 1 : chemin identique (ou sous-dossier direct)
        for ent in jf_music_libs:
            for p_orig, p_low in zip(ent["locs"], ent["locs_low"]):
                if lib_norm == p_low or lib_norm.startswith(p_low + "/") or p_low.startswith(lib_norm + "/"):
                    matched_jf_name = ent["name"]
                    matched_jf_path = p_orig
                    same_path = True
                    break
            if matched_jf_name:
                break

        # Passe 2 : chemins montés différents pour la même médiathèque musicale (preuve par fichiers relatifs ou nom exact)
        if not matched_jf_name:
            for ent in jf_music_libs:
                rels = ent.get("sample_rel_paths") or []
                if rels:
                    if any(os.path.isfile(os.path.join(r.path, rel)) for rel in rels):
                        matched_jf_name = ent["name"]
                        matched_jf_path = ent["locs"][0] if ent["locs"] else ""
                        same_path = False
                        break
                elif (
                    (lib_base and lib_base in ent["bases_low"])
                    or (lib_name_low and lib_name_low == ent["name_low"])
                ):
                    matched_jf_name = ent["name"]
                    matched_jf_path = ent["locs"][0] if ent["locs"] else ""
                    same_path = False
                    break

        out.append({
            "id": r.id,
            "name": r.name,
            "path": r.path,
            "is_default": bool(r.is_default),
            "is_fixed": bool(getattr(r, "is_fixed", False)),
            "readonly": app_state.is_path_readonly(r.path),
            "exists": os.path.isdir(r.path),
            "track_count": int(cnts.get(r.id, 0)),
            "in_jellyfin": bool(matched_jf_name),
            "jellyfin_name": matched_jf_name,
            "jellyfin_path": matched_jf_path,
            "jellyfin_path_match": same_path,
        })
    return out

@router.post("/libraries")
def create_music_library(payload: MusicLibraryCreate, background_tasks: BackgroundTasks, user: str = Depends(app_state.verify_token), db: Session = Depends(database.get_db)):
    cname, raw_p = (payload.name or "").strip(), (payload.path or "").strip()
    if not cname or not raw_p:
        raise HTTPException(status_code=400, detail="Nom et chemin requis.")
    abs_p = os.path.abspath(raw_p)
    if not os.path.isdir(abs_p):
        raise HTTPException(status_code=400, detail=f"Dossier introuvable : {abs_p}")
    if db.query(models.MusicLibrary).filter_by(path=abs_p).first() or db.query(models.MusicLibrary).filter_by(name=cname).first():
        raise HTTPException(status_code=409, detail="Déjà enregistré.")
    ex_all = db.query(models.MusicLibrary).all()
    mk_def = bool(payload.is_default) or len(ex_all) == 0
    if mk_def:
        for ex in ex_all:
            ex.is_default = False
    db.add(models.MusicLibrary(name=cname, path=abs_p, is_default=mk_def, is_fixed=bool(payload.is_fixed), sort_order=len(ex_all)))
    db.commit()
    _sync_libs(db)
    app_state.invalidate_artist_photos_cache()
    app_state.bump_library_version()
    return list_music_libraries(user=user, db=db)

@router.patch("/libraries/{library_id}")
def update_music_library(library_id: int, payload: MusicLibraryUpdate, user: str = Depends(app_state.verify_token), db: Session = Depends(database.get_db)):
    lib = db.query(models.MusicLibrary).filter_by(id=library_id).first()
    if not lib:
        raise HTTPException(status_code=404, detail="Introuvable.")
    if payload.name and payload.name.strip():
        lib.name = payload.name.strip()
    if payload.path and payload.path.strip():
        abs_p = os.path.abspath(payload.path.strip())
        if not os.path.isdir(abs_p):
            raise HTTPException(status_code=400, detail="Dossier introuvable.")
        lib.path = abs_p
    if payload.is_default:
        for ex in db.query(models.MusicLibrary).all():
            ex.is_default = (ex.id == lib.id)
    if payload.is_fixed is not None:
        lib.is_fixed = bool(payload.is_fixed)
    db.commit()
    _sync_libs(db)
    app_state.bump_library_version()
    return list_music_libraries(user=user, db=db)

@router.delete("/libraries/{library_id}")
def delete_music_library(library_id: int, user: str = Depends(app_state.verify_token), db: Session = Depends(database.get_db)):
    all_l = db.query(models.MusicLibrary).order_by(models.MusicLibrary.id.asc()).all()
    if len(all_l) <= 1:
        raise HTTPException(status_code=400, detail="Dernière bibliothèque.")
    tgt = next((x for x in all_l if x.id == library_id), None)
    if not tgt:
        raise HTTPException(status_code=404, detail="Introuvable.")
    was_d = bool(tgt.is_default)
    lib_path = (tgt.path or "").rstrip("/")
    deleted_track_ids = [
        row[0]
        for row in db.query(models.TrackCache.id)
        .filter(models.TrackCache.library_id == library_id)
        .all()
    ]
    db.query(models.TrackCache).filter(models.TrackCache.library_id == library_id).delete(synchronize_session=False)
    if deleted_track_ids:
        db.query(models.ImportHistory).filter(
            models.ImportHistory.track_id.in_(deleted_track_ids)
        ).delete(synchronize_session=False)
    if lib_path:
        prefix_like = f"{lib_path}/%"
        db.query(models.ImportHistory).filter(
            (models.ImportHistory.filepath == lib_path)
            | (models.ImportHistory.filepath.like(prefix_like))
            | (models.ImportHistory.source_path == lib_path)
            | (models.ImportHistory.source_path.like(prefix_like))
        ).delete(synchronize_session=False)
    db.delete(tgt)
    db.flush()
    if was_d:
        rem = db.query(models.MusicLibrary).order_by(models.MusicLibrary.id.asc()).first()
        if rem:
            rem.is_default = True
    db.commit()
    _sync_libs(db)
    app_state.invalidate_artist_photos_cache()
    if hasattr(app_state, "bump_history_version"):
        app_state.bump_history_version()
    app_state.bump_library_version()
    return list_music_libraries(user=user, db=db)

# --- SOURCES D'IMPORT ---

class SourceCreate(BaseModel):
    path: str
    target_library_id: Optional[int] = None
    auto_import: bool = False
    delete_after_import: bool = False


@router.get("/import-sources")
def get_import_sources(
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    return db.query(models.ImportSource).all()


@router.post("/import-sources")
def add_import_source(
    src: SourceCreate,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    _assert_library_not_readonly(getattr(src, "target_library_id", None))
    existing = db.query(models.ImportSource).filter_by(path=src.path).first()
    if existing:
        existing.target_library_id = src.target_library_id
        existing.auto_import = src.auto_import
        existing.delete_after_import = src.delete_after_import
    else:
        db.add(models.ImportSource(
            path=src.path,
            target_library_id=src.target_library_id,
            auto_import=src.auto_import,
            delete_after_import=src.delete_after_import,
        ))
    db.commit()
    return db.query(models.ImportSource).all()


@router.delete("/import-sources/{source_id}")
def delete_import_source(
    source_id: int,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    src = db.query(models.ImportSource).filter_by(id=source_id).first()
    if src and src.path:
        prefix = os.path.abspath(src.path) + os.sep
        for rec in db.query(models.ImportedFile).all():
            if os.path.abspath(rec.source_path).startswith(prefix):
                db.delete(rec)
    db.query(models.ImportSource).filter_by(id=source_id).delete()
    db.commit()
    return {"status": "deleted"}


# --- HISTORIQUE D'IMPORT / SCAN / DIRECT ---

def purge_expired_import_history(db: Session):
    cutoff = datetime.utcnow() - timedelta(days=30)
    db.query(models.ImportHistory).filter(models.ImportHistory.created_at < cutoff).delete(synchronize_session=False)


@router.get("/import-history")
def get_import_history(
    response: Response,
    source_type: str = "all",
    limit: int = 500,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    response.headers["X-History-Version"] = str(app_state.HISTORY_VERSION)
    cutoff = datetime.utcnow() - timedelta(days=30)
    q = db.query(models.ImportHistory).filter(models.ImportHistory.created_at >= cutoff)
    if source_type == "error":
        q = q.filter(models.ImportHistory.status == "error")
    elif source_type in ("import", "scan", "direct", "upload"):
        q = q.filter(models.ImportHistory.source_type == source_type)
    safe_limit = max(1, min(2000, limit))
    items = q.order_by(models.ImportHistory.created_at.desc(), models.ImportHistory.id.desc()).limit(safe_limit).all()
    return [
        {
            "id": item.id,
            "track_id": item.track_id,
            "source_type": item.source_type or "scan",
            "import_mode": item.import_mode or "",
            "status": getattr(item, "status", None) or "ok",
            "error_message": getattr(item, "error_message", None) or "",
            "source_path": item.source_path or "",
            "filepath": item.filepath or "",
            "filename": item.filename or "",
            "title": item.title or "",
            "artist": item.artist or "",
            "album": item.album or "",
            "created_at": item.created_at.isoformat() + "Z" if item.created_at else "",
        }
        for item in items
    ]


@router.delete("/import-history/unavailable")
def purge_unavailable_history(
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    items = db.query(models.ImportHistory).all()
    known_track_ids = {r[0] for r in db.query(models.TrackCache.id).all() if r[0] is not None}
    known_paths_lower = {
        (r[0] or "").strip().lower()
        for r in db.query(models.TrackCache.filepath).all()
        if r[0]
    }
    deleted_ids: list[int] = []
    for item in items:
        if (getattr(item, "status", None) or "ok") == "error":
            continue
        has_valid_track = bool(item.track_id and item.track_id in known_track_ids)
        fp = (item.filepath or "").strip()
        path_matches_cache = bool(fp and fp.lower() in known_paths_lower)
        path_exists_on_disk = bool(fp and os.path.isfile(fp))
        if not has_valid_track and not path_matches_cache and not path_exists_on_disk:
            deleted_ids.append(item.id)
            db.delete(item)
    if deleted_ids:
        db.commit()
        app_state.bump_history_version()
    return {"status": "ok", "deleted_count": len(deleted_ids), "deleted_ids": deleted_ids}


@router.delete("/import-history/{history_id}")
def delete_single_import_history(
    history_id: int,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    deleted = db.query(models.ImportHistory).filter_by(id=history_id).delete(synchronize_session=False)
    if deleted:
        db.commit()
        app_state.bump_history_version()
    return {"status": "ok", "deleted": bool(deleted)}


@router.delete("/import-history")
def purge_import_history(
    source_type: str = "all",
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    q = db.query(models.ImportHistory)
    if source_type == "error":
        q = q.filter(models.ImportHistory.status == "error")
    elif source_type in ("import", "scan", "direct", "upload"):
        q = q.filter(models.ImportHistory.source_type == source_type)
    deleted_count = q.delete(synchronize_session=False)
    db.commit()
    app_state.bump_history_version()
    return {"status": "ok", "deleted_count": deleted_count}

def record_failed_history_entry(
    source_type: str,
    import_mode: str,
    error_message: str,
    title: str = "",
    artist: str = "",
    album: str = "",
    source_path: str = "",
    filepath: str = "",
    filename: str = "",
    track_id: Optional[int] = None,
):
    """Persiste un échec dans import_history (30j) pour correction manuelle depuis la vue Fichiers."""
    db_err = database.SessionLocal()
    try:
        clean_err = (error_message or "Erreur inconnue").strip()
        existing = (
            db_err.query(models.ImportHistory)
            .filter(
                models.ImportHistory.status == "error",
                models.ImportHistory.source_type == source_type,
                models.ImportHistory.title == (title or ""),
                models.ImportHistory.artist == (artist or ""),
                models.ImportHistory.album == (album or ""),
                models.ImportHistory.created_at >= datetime.utcnow() - timedelta(hours=24),
            )
            .first()
        )
        if existing:
            existing.error_message = clean_err
            existing.import_mode = import_mode
            existing.source_path = source_path or existing.source_path
            existing.filepath = filepath or existing.filepath
            existing.track_id = track_id or existing.track_id
            existing.created_at = datetime.utcnow()
        else:
            db_err.add(models.ImportHistory(
                track_id=track_id,
                source_type=source_type,
                import_mode=import_mode,
                status="error",
                error_message=clean_err,
                source_path=source_path or "",
                filepath=filepath or "",
                filename=filename or "",
                title=title or "",
                artist=artist or "",
                album=album or "",
                created_at=datetime.utcnow(),
            ))
        purge_expired_import_history(db_err)
        db_err.commit()
        app_state.bump_history_version()
    except Exception as log_err:
        db_err.rollback()
        print(f"[History] Impossible d'enregistrer l'échec : {log_err}", flush=True)
    finally:
        db_err.close()


@router.get("/status")
async def get_tasks_status(
    since_seq: int = 0,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    acoustid_cfg = get_acoustid_config(db)
    return {
        **app_state.TASK_STATUS,
        "download_queue": app_state.queue_summary_snapshot(since_seq=since_seq),
        "library_version": app_state.LIBRARY_VERSION,
        "history_version": app_state.HISTORY_VERSION,
        "ytdlp_has_cookies": ytdlp.has_cookies_file(),
        "acoustid_enabled": acoustid_cfg["enabled"],
    }


def _cleanup_empty_source_subdirs(file_dir: str, source_root: str):
    if app_state.is_path_readonly(source_root) or app_state.is_path_readonly(file_dir):
        return
    root_abs = os.path.abspath(source_root)
    cur = os.path.abspath(file_dir)
    while cur.startswith(root_abs + os.sep) and cur != root_abs:
        try:
            if not os.listdir(cur):
                os.rmdir(cur)
                cur = os.path.dirname(cur)
            else:
                break
        except OSError:
            break


def run_scan_job(force_rebuild: bool = False, organize: bool = True, imported_map: Optional[dict[str, dict]] = None, library_id: Optional[int] = None):
    if app_state.TASK_STATUS["scan"]["running"]:
        return
    st_scan = {
        "running": True,
        "progress": 0,
        "total": 0,
        "track_total": 0,
        "percent": 1,
        "counter_label": "Préparation",
        "current_file": "Comptage des fichiers...",
    }
    app_state.TASK_STATUS["scan"] = st_scan
    db = database.SessionLocal()
    db.expire_on_commit = False
    import unicodedata

    def _norm_path_key(p: str) -> str:
        if not p:
            return ""
        return unicodedata.normalize("NFC", os.path.abspath(p)).casefold()

    try:
        known_paths_before_scan = {r[0] for r in db.query(models.TrackCache.filepath).all() if r[0]}
        known_paths_lower_before_scan = {_norm_path_key(p) for p in known_paths_before_scan}
        relocated_paths_in_scan: set[str] = set()
        jellyfin_touched_dirs: set[str] = set()
        jellyfin_deleted_paths: set[str] = set()
        all_libs_snap = app_state.get_music_libraries_snapshot()
        target_libs = [li for li in all_libs_snap if int(li.get("id") or 0) == int(library_id)] if library_id else all_libs_snap
        target_roots_abs = [os.path.abspath(li["path"]).rstrip(os.sep) for li in target_libs if li.get("path")]

        if force_rebuild:
            if library_id:
                db.query(models.TrackCache).filter(models.TrackCache.library_id == int(library_id)).delete(synchronize_session=False)
            else:
                db.query(models.TrackCache).delete()
            db.commit()
            bump_atlas_epoch(db)

        is_targeted_import_scan = bool(imported_map) and not force_rebuild and library_id is None
        if not is_targeted_import_scan:
            st_scan["current_file"] = "Nettoyage des doublons de casse et des sidecars..."
            clean_stats_total = {
                "merged_dirs": 0,
                "moved_tracks": 0,
                "dropped_audio": 0,
                "sidecar_reattached": 0,
                "sidecar_dups_removed": 0,
                "lrc_rescued": 0,
                "empty_lrc_removed": 0,
                "orphans_removed": 0,
                "orphan_groups_deduped": 0,
            }
            for li in target_libs:
                li_path = li.get("path") or ""
                if not li_path or not os.path.isdir(li_path):
                    continue
                if bool(li.get("is_fixed")) or bool(li.get("readonly")) or app_state.is_path_readonly(li_path):
                    continue
                dir_stats = audio_core.merge_case_duplicate_dirs(
                    li_path,
                    db=db if not force_rebuild else None,
                    models_module=models,
                )
                if dir_stats["merged_dirs"] or dir_stats["moved_tracks"] or dir_stats["dropped_audio"]:
                    clean_stats_total["merged_dirs"] += dir_stats["merged_dirs"]
                    clean_stats_total["moved_tracks"] += dir_stats["moved_tracks"]
                    clean_stats_total["dropped_audio"] += dir_stats["dropped_audio"]
                    for old_p, new_p in dir_stats["relocated_map"].items():
                        old_k = _norm_path_key(old_p)
                        new_k = _norm_path_key(new_p)
                        if old_p in known_paths_before_scan or old_k in known_paths_lower_before_scan:
                            known_paths_before_scan.add(new_p)
                            known_paths_lower_before_scan.add(new_k)
                            relocated_paths_in_scan.add(new_p)
                            relocated_paths_in_scan.add(new_k)
                        jellyfin_deleted_paths.add(old_p)
                        jellyfin_touched_dirs.add(os.path.dirname(new_p))
                    for del_p in dir_stats["deleted_paths"]:
                        jellyfin_deleted_paths.add(del_p)
                    for td in dir_stats["touched_dirs"]:
                        jellyfin_touched_dirs.add(td)
                    scan_mutated_db = True

                sc_stats = audio_core.reconcile_library_sidecars(li_path)
                if sc_stats["reattached"] or sc_stats["dups_removed"] or sc_stats["lrc_rescued"] or sc_stats.get("empty_lrc_removed") or sc_stats.get("orphans_removed") or sc_stats["orphan_groups_deduped"]:
                    clean_stats_total["sidecar_reattached"] += sc_stats["reattached"]
                    clean_stats_total["sidecar_dups_removed"] += sc_stats["dups_removed"]
                    clean_stats_total["lrc_rescued"] += sc_stats["lrc_rescued"]
                    clean_stats_total["empty_lrc_removed"] += sc_stats.get("empty_lrc_removed", 0)
                    clean_stats_total["orphans_removed"] += sc_stats.get("orphans_removed", 0)
                    clean_stats_total["orphan_groups_deduped"] += sc_stats["orphan_groups_deduped"]
                    for td in sc_stats["touched_dirs"]:
                        jellyfin_touched_dirs.add(td)
            if any(clean_stats_total.values()):
                print(
                    "[Scan] Nettoyage casse/sidecars : "
                    f"{clean_stats_total['merged_dirs']} dossier(s) fusionné(s), "
                    f"{clean_stats_total['moved_tracks']} piste(s) déplacée(s), "
                    f"{clean_stats_total['dropped_audio']} audio plus petit(s) supprimé(s), "
                    f"{clean_stats_total['sidecar_reattached']} sidecar(s) réaffecté(s), "
                    f"{clean_stats_total['sidecar_dups_removed']} doublon(s) supprimé(s), "
                    f"{clean_stats_total['lrc_rescued']} .lrc mis à jour/restauré(s), "
                    f"{clean_stats_total['empty_lrc_removed']} .lrc vide(s) supprimé(s), "
                    f"{clean_stats_total['orphans_removed']} orphelin(s) supprimé(s)",
                    flush=True,
                )

        audio_files, file_lib_map = [], {}
        if is_targeted_import_scan:
            sorted_libs = sorted(
                [li for li in all_libs_snap if li.get("path")],
                key=lambda x: len(os.path.abspath(x["path"])),
                reverse=True,
            )
            default_lib = next((li for li in all_libs_snap if li.get("is_default")), all_libs_snap[0] if all_libs_snap else None)
            for imp_fp in list(imported_map.keys()):
                if os.path.isfile(imp_fp):
                    audio_files.append(imp_fp)
                    imp_abs = os.path.abspath(imp_fp)
                    matched_li = next(
                        (
                            li for li in sorted_libs
                            if imp_abs == os.path.abspath(li["path"]).rstrip(os.sep)
                            or imp_abs.startswith(os.path.abspath(li["path"]).rstrip(os.sep) + os.sep)
                        ),
                        default_lib,
                    )
                    if matched_li:
                        file_lib_map[imp_fp] = matched_li
        else:
            for li in target_libs:
                if os.path.isdir(li["path"]):
                    for root, dirs, files in os.walk(li["path"]):
                        dirs[:] = [d for d in dirs if not d.startswith(".")]
                        for f in files:
                            if f.lower().endswith((".mp3", ".flac", ".m4a", ".ogg", ".wav", ".opus", ".aac", ".wma")):
                                ff = os.path.join(root, f)
                                audio_files.append(ff)
                                file_lib_map[ff] = li

        if is_targeted_import_scan:
            for imp_dir in {os.path.dirname(fp) for fp in audio_files if fp}:
                li_imp = app_state.resolve_music_library_for_path(imp_dir)
                if (li_imp and (li_imp.get("is_fixed") or li_imp.get("readonly"))) or app_state.is_path_readonly(imp_dir):
                    continue
                res_imp = audio_core.reconcile_dir_sidecars(imp_dir)
                if res_imp["touched"]:
                    jellyfin_touched_dirs.add(imp_dir)

        total_audio = len(audio_files)
        st_scan["total"] = total_audio
        st_scan["track_total"] = total_audio
        existing_paths = set()
        cached_tracks_map: dict[str, models.TrackCache] = {}
        if not force_rebuild:
            for t_row in db.query(models.TrackCache).all():
                if t_row.filepath:
                    cached_tracks_map[t_row.filepath] = t_row
                    cached_tracks_map[_norm_path_key(t_row.filepath)] = t_row
        existing_fp_ids = {
            r[0] for r in db.execute(text("SELECT track_id FROM track_fingerprints WHERE raw_fingerprint <> ''")).fetchall()
        } if not force_rebuild else set()
        prep_v1_row = db.query(models.AppSetting).filter_by(key="scan_jellyfin_prep_v1").first()
        already_prepped_v1 = bool(prep_v1_row and prep_v1_row.value == "1")
        lrc_clean_row = db.query(models.AppSetting).filter_by(key="lyrics_sanitize_v1").first()
        already_sanitized_lrc = bool(lrc_clean_row and lrc_clean_row.value == "1")
        scan_mutated_db = False
        scan_mutated_history = False

        for idx, orig_filepath in enumerate(audio_files, 1):
            st_scan["progress"] = idx
            st_scan["percent"] = max(1, int(round((idx / max(1, total_audio)) * 72)))
            st_scan["counter_label"] = f"Pistes {idx}/{total_audio}"
            st_scan["current_file"] = os.path.basename(orig_filepath)

            try:
                st_stat = os.stat(orig_filepath)
            except OSError:
                continue

            _pre_li = file_lib_map.get(orig_filepath) or app_state.resolve_music_library_for_path(orig_filepath)
            _pre_fixed = bool(_pre_li and _pre_li.get("is_fixed"))
            _pre_ro = bool((_pre_li and _pre_li.get("readonly")) or app_state.is_path_readonly(orig_filepath))
            if st_stat.st_size == 0:
                if not _pre_fixed and not _pre_ro:
                    try:
                        os.remove(orig_filepath)
                        stem_no_ext = os.path.splitext(orig_filepath)[0]
                        for comp_ext in (".nfo", ".lrc"):
                            if os.path.isfile(stem_no_ext + comp_ext):
                                os.remove(stem_no_ext + comp_ext)
                    except OSError:
                        pass
                continue

            imp_meta = imported_map.pop(os.path.abspath(orig_filepath), None) if imported_map else None
            known_track = cached_tracks_map.get(orig_filepath) or cached_tracks_map.get(_norm_path_key(orig_filepath))
            known_track_id = known_track.id if known_track else None
            known_track_fp = known_track.filepath if known_track else ""

            has_dirty_tag_text = False
            if known_track:
                for raw_f in (known_track.title, known_track.artist, known_track.album_artist, known_track.album, known_track.genre):
                    if raw_f and audio_core.clean_html_and_audio_ext(raw_f) != raw_f.strip():
                        has_dirty_tag_text = True
                        break

            # Fast-path immuable : si le fichier existe déjà en base avec même taille et mtime inchangé,
            # on ne modifie ni le fichier sur disque, ni sa date, ni son emplacement.
            if already_prepped_v1 and known_track and known_track.last_modified and not imp_meta and not has_dirty_tag_text:
                file_mtime = datetime.utcfromtimestamp(st_stat.st_mtime)
                same_size = not known_track.file_size or int(known_track.file_size) == int(st_stat.st_size)
                if same_size and file_mtime <= known_track.last_modified:
                    existing_paths.add(known_track.filepath or orig_filepath)
                    existing_paths.add(orig_filepath)

                    if _pre_fixed:
                        need_lrc_check = known_track.has_synced_lrc is None
                    else:
                        lrc_disk = audio_core.find_lrc_file(orig_filepath)
                        lrc_has_text = False
                        lrc_newer = False
                        if lrc_disk:
                            try:
                                lrc_sz = os.path.getsize(lrc_disk)
                                if lrc_sz > 256:
                                    lrc_has_text = True
                                elif lrc_sz > 0:
                                    lrc_has_text = bool(audio_core.read_lrc_file(orig_filepath).strip())
                                if lrc_has_text:
                                    lrc_newer = datetime.utcfromtimestamp(os.path.getmtime(lrc_disk)) > known_track.last_modified
                            except OSError:
                                lrc_has_text = False
                            if (not lrc_has_text) and (not _pre_ro):
                                emb_txt = audio_core.sanitize_lyrics_text(audio_core.extract_embedded_lyrics(orig_filepath) or "")
                                if emb_txt:
                                    if audio_core.write_lrc_file(orig_filepath, emb_txt):
                                        lrc_has_text = True
                                        lrc_newer = True
                                        jellyfin_touched_dirs.add(os.path.dirname(orig_filepath))
                                else:
                                    if audio_core.delete_lrc_file(orig_filepath):
                                        jellyfin_touched_dirs.add(os.path.dirname(orig_filepath))
                                    lrc_disk = None
                        need_lrc_check = (
                            (not already_sanitized_lrc and (bool(known_track.has_lrc) or lrc_has_text))
                            or (lrc_has_text != bool(known_track.has_lrc))
                            or lrc_newer
                            or known_track.has_synced_lrc is None
                        )
                    if need_lrc_check:
                        has_l, has_s = audio_core.sync_lyrics_bidirectional(orig_filepath)
                        if bool(known_track.has_lrc) != has_l or bool(known_track.has_synced_lrc) != has_s:
                            known_track.has_lrc = has_l
                            known_track.has_synced_lrc = has_s
                            scan_mutated_db = True
                            db.commit()

                    if not _pre_fixed and not _pre_ro:
                        track_nfo_p = f"{os.path.splitext(orig_filepath)[0]}.nfo"
                        try:
                            need_track_nfo = (not os.path.isfile(track_nfo_p)) or os.path.getsize(track_nfo_p) == 0
                        except OSError:
                            need_track_nfo = True
                        if need_track_nfo:
                            if audio_core.write_track_nfo(orig_filepath, {
                                "title": known_track.title or "",
                                "artist": known_track.artist or known_track.album_artist or "",
                                "album": known_track.album or "",
                                "track_number": known_track.track_number or "",
                            }):
                                jellyfin_touched_dirs.add(os.path.dirname(orig_filepath))

                    if known_track.id not in existing_fp_ids:
                        dur_fp, raw_fp = 0.0, None
                        try:
                            with app_state.FPCALC_SEMAPHORE:
                                dur_fp, raw_fp = audio_core.compute_fingerprint(orig_filepath, raw=True)
                        except Exception as fp_err:
                            print(f"[Scan] Empreinte ignorée ({os.path.basename(orig_filepath)}): {fp_err}", flush=True)
                            raw_fp = None
                        if raw_fp:
                            try:
                                with db.begin_nested():
                                    fp_row = db.query(models.TrackFingerprint).filter_by(track_id=known_track.id).first()
                                    if not fp_row:
                                        fp_row = models.TrackFingerprint(track_id=known_track.id)
                                        db.add(fp_row)
                                    fp_row.duration = dur_fp
                                    fp_row.raw_fingerprint = ",".join(map(str, raw_fp))
                                    db.flush()
                                    db.execute(
                                        text("UPDATE track_fingerprints SET fp_tokens = CAST(:toks AS INTEGER[]), fp_bytes = :bin WHERE track_id = :tid"),
                                        {"toks": audio_core.compute_fingerprint_tokens(raw_fp), "bin": encode_fp_bytes(raw_fp), "tid": known_track.id},
                                    )
                                db.commit()
                                existing_fp_ids.add(known_track.id)
                                scan_mutated_db = True
                            except Exception as fp_db_err:
                                print(f"[Scan] Erreur DB empreinte ({os.path.basename(orig_filepath)}): {fp_db_err}", flush=True)
                    continue

            try:
                orig_album_dir = os.path.dirname(orig_filepath)
                orig_artist_dir = os.path.dirname(orig_album_dir)
                nfo_alb_seed = audio_core.read_album_nfo_editorial(orig_album_dir)
                nfo_art_seed = (
                    audio_core.read_artist_nfo_metadata(orig_artist_dir)
                    if os.path.abspath(orig_album_dir) != os.path.abspath(app_state.MUSIC_DIR)
                    else {"artist": "", "mb_artist_id": ""}
                )

                if not _pre_fixed and not _pre_ro:
                    audio_core.ensure_m4a_faststart(orig_filepath)
                    enrich_info = audio_core.enrich_jellyfin_tags(orig_filepath)
                else:
                    enrich_info = {"disc": "", "multi_disc": False}
                raw_tags = audio_core.get_tags(orig_filepath)
                raw_tags["disc"] = enrich_info.get("disc") or ""
                raw_tags["multi_disc"] = bool(enrich_info.get("multi_disc"))
                tc_updates = {}
                effective_tags = dict(raw_tags)
                extracted_track_num = ""

                # Récupération non destructive des métadonnées déjà déposées par Jellyfin dans album.nfo / artist.nfo
                if not audio_core.normalize_album_name(raw_tags.get("album") or "") and nfo_alb_seed["album"]:
                    raw_tags["album"] = nfo_alb_seed["album"]
                    tc_updates["album"] = nfo_alb_seed["album"]
                    effective_tags["album"] = nfo_alb_seed["album"]
                if not audio_core.normalize_artist_name(raw_tags.get("album_artist") or "") and (nfo_alb_seed["album_artist"] or nfo_art_seed["artist"]):
                    seed_aa = nfo_alb_seed["album_artist"] or nfo_art_seed["artist"]
                    raw_tags["album_artist"] = seed_aa
                    tc_updates["album_artist"] = seed_aa
                    effective_tags["album_artist"] = seed_aa
                if not audio_core.normalize_year(raw_tags.get("year") or "") and nfo_alb_seed["year"]:
                    raw_tags["year"] = nfo_alb_seed["year"]
                    tc_updates["year"] = nfo_alb_seed["year"]
                    effective_tags["year"] = nfo_alb_seed["year"]
                if not audio_core.normalize_genre(raw_tags.get("genre") or "") and nfo_alb_seed["genre"]:
                    raw_tags["genre"] = nfo_alb_seed["genre"]
                    tc_updates["genre"] = nfo_alb_seed["genre"]
                    effective_tags["genre"] = nfo_alb_seed["genre"]

                # Récupération des UUID MusicBrainz du NFO uniquement si cohérents avec l'album/artiste du fichier
                eff_alb_check = audio_core.normalize_album_name(raw_tags.get("album") or "")
                if (
                    not raw_tags.get("mb_album_id")
                    and nfo_alb_seed["mb_album_id"]
                    and (not nfo_alb_seed["album"] or not eff_alb_check or nfo_alb_seed["album"].lower() == eff_alb_check.lower())
                ):
                    tc_updates["mb_album_id"] = nfo_alb_seed["mb_album_id"]
                    effective_tags["mb_album_id"] = nfo_alb_seed["mb_album_id"]
                if (
                    not raw_tags.get("mb_release_group_id")
                    and nfo_alb_seed["mb_release_group_id"]
                    and (not nfo_alb_seed["album"] or not eff_alb_check or nfo_alb_seed["album"].lower() == eff_alb_check.lower())
                ):
                    tc_updates["mb_release_group_id"] = nfo_alb_seed["mb_release_group_id"]
                    effective_tags["mb_release_group_id"] = nfo_alb_seed["mb_release_group_id"]
                seed_mb_aa = nfo_alb_seed["mb_album_artist_id"] or nfo_art_seed["mb_artist_id"]
                eff_aa_check = audio_core.normalize_artist_name(raw_tags.get("album_artist") or raw_tags.get("artist") or "")
                seed_aa_name = nfo_alb_seed["album_artist"] or nfo_art_seed["artist"]
                if (
                    not raw_tags.get("mb_album_artist_id")
                    and seed_mb_aa
                    and (not seed_aa_name or not eff_aa_check or seed_aa_name.lower() == eff_aa_check.lower())
                ):
                    tc_updates["mb_album_artist_id"] = seed_mb_aa
                    effective_tags["mb_album_artist_id"] = seed_mb_aa

                for field in ("artist", "album_artist", "album", "title"):
                    cur_val = raw_tags.get(field) or ""
                    if field == "album":
                        cleaned_val = audio_core.normalize_album_name(cur_val)
                    elif field in ("artist", "album_artist"):
                        cleaned_val = audio_core.normalize_artist_name(cur_val)
                    else:
                        cleaned_val, extracted_track_num = audio_core.normalize_track_title(cur_val)
                    tc_val = audio_core.to_title_case(cleaned_val)
                    if tc_val != cur_val:
                        tc_updates[field] = tc_val
                        effective_tags[field] = tc_val

                if extracted_track_num:
                    cur_track_digits = "".join(filter(str.isdigit, str(raw_tags.get("track") or "")))
                    if not cur_track_digits or int(cur_track_digits) <= 0:
                        tc_updates["track_number"] = extracted_track_num
                        effective_tags["track"] = extracted_track_num

                cur_year = raw_tags.get("year") or ""
                clean_year = audio_core.normalize_year(cur_year)
                if clean_year != cur_year:
                    tc_updates["year"] = clean_year
                    effective_tags["year"] = clean_year

                cur_genre = raw_tags.get("genre") or ""
                clean_genre = audio_core.normalize_genre(cur_genre)
                if clean_genre != cur_genre:
                    tc_updates["genre"] = clean_genre
                    effective_tags["genre"] = clean_genre

                if _pre_fixed or _pre_ro:
                    tc_updates.clear()
                    effective_tags = dict(raw_tags)
                elif tc_updates:
                    audio_core.update_tags_and_cover(orig_filepath, tc_updates, write_nfo=False)
                    jellyfin_touched_dirs.add(os.path.dirname(orig_filepath))

                prev_target_size = os.path.getsize(orig_filepath)
                was_already_indexed = (
                    not force_rebuild
                    and not imp_meta
                    and (orig_filepath in known_paths_before_scan or _norm_path_key(orig_filepath) in known_paths_lower_before_scan)
                )
                # Sur une piste déjà connue de Jellyfin/Symfonium, on ne déplace le fichier sur disque
                # QUE si ses tags structurants (artiste/album/titre/n° piste) viennent réellement de changer
                structural_tag_changed = any(k in tc_updates for k in ("artist", "album_artist", "album", "title", "track_number"))
                cur_li = file_lib_map.get(orig_filepath) or app_state.resolve_music_library_for_path(orig_filepath)
                is_fixed_lib = bool(cur_li and cur_li.get("is_fixed"))
                if organize and (not is_fixed_lib) and (not was_already_indexed or structural_tag_changed):
                    filepath = audio_core.organize_track_file(
                        orig_filepath,
                        cur_li["path"],
                        force_title_case=not was_already_indexed,
                        keep_largest_on_conflict=True,
                        preloaded_tags=effective_tags,
                        write_nfo=False,
                    )
                elif (not was_already_indexed) and (not is_fixed_lib):
                    filepath = audio_core.strip_filename_duplicate_suffix(orig_filepath, keep_largest_on_conflict=True)
                else:
                    filepath = orig_filepath

                if filepath != orig_filepath:
                    jellyfin_deleted_paths.add(orig_filepath)
                    jellyfin_touched_dirs.add(os.path.dirname(filepath))
                elif imp_meta or not was_already_indexed:
                    jellyfin_touched_dirs.add(os.path.dirname(filepath))

                db.flush()
                orig_key = _norm_path_key(orig_filepath)
                final_key = _norm_path_key(filepath)
                was_known_before = (
                    orig_filepath in known_paths_before_scan
                    or filepath in known_paths_before_scan
                    or orig_key in known_paths_lower_before_scan
                    or final_key in known_paths_lower_before_scan
                )
                if filepath != orig_filepath:
                    if was_known_before:
                        relocated_paths_in_scan.add(filepath)
                        relocated_paths_in_scan.add(final_key)
                    old_cached = db.query(models.TrackCache).filter_by(filepath=orig_filepath).first()
                    if not old_cached and known_track_id:
                        old_cached = db.query(models.TrackCache).filter_by(id=known_track_id).first()
                    existing_target = db.query(models.TrackCache).filter_by(filepath=filepath).first()
                    if old_cached and not existing_target:
                        old_cached.filepath = filepath
                        old_cached.filename = os.path.basename(filepath)
                        db.flush()
                    elif old_cached and existing_target and old_cached.id != existing_target.id:
                        db.query(models.TrackFingerprint).filter_by(track_id=old_cached.id).delete()
                        db.delete(old_cached)
                        db.flush()
                        if os.path.exists(filepath) and os.path.getsize(filepath) == prev_target_size:
                            db.query(models.TrackFingerprint).filter_by(track_id=existing_target.id).delete()
                    elif existing_target and os.path.exists(filepath) and os.path.getsize(filepath) == prev_target_size:
                        db.query(models.TrackFingerprint).filter_by(track_id=existing_target.id).delete()

                if not os.path.exists(filepath):
                    continue

                if tc_updates:
                    audio_core.enrich_jellyfin_tags(filepath)
                if (not _pre_fixed and not _pre_ro) and audio_core.sync_cover_bidirectional(filepath):
                    chash_now, cdim_now = audio_core.get_cover_info(filepath)
                    effective_tags["has_cover"] = chash_now != "none"
                    effective_tags["cover_hash"] = chash_now
                    effective_tags["cover_dimensions"] = cdim_now
                if not _pre_fixed and not _pre_ro:
                    has_lrc_sync, has_synced_sync = audio_core.sync_lyrics_bidirectional(filepath)
                    effective_tags["has_lrc"] = has_lrc_sync
                    effective_tags["has_synced_lrc"] = has_synced_sync
                    if not has_lrc_sync:
                        audio_core.delete_lrc_file(filepath)
                    track_nfo_p = f"{os.path.splitext(filepath)[0]}.nfo"
                    try:
                        need_track_nfo = (not os.path.isfile(track_nfo_p)) or os.path.getsize(track_nfo_p) == 0
                    except OSError:
                        need_track_nfo = True
                    if need_track_nfo:
                        if audio_core.write_track_nfo(filepath, effective_tags):
                            jellyfin_touched_dirs.add(os.path.dirname(filepath))

                existing_paths.add(filepath)
                tags = effective_tags
                db.flush()
                track = db.query(models.TrackCache).filter_by(filepath=filepath).first()
                if not track and known_track_id and final_key == orig_key:
                    track = db.query(models.TrackCache).filter_by(id=known_track_id).first()
                    if track and track.filepath != filepath:
                        track.filepath = filepath
                        track.filename = os.path.basename(filepath)
                is_new_track = (
                    not force_rebuild
                    and track is None
                    and not was_known_before
                    and filepath not in relocated_paths_in_scan
                    and final_key not in relocated_paths_in_scan
                    and not app_state.is_recently_organized_path(orig_filepath)
                    and not app_state.is_recently_organized_path(filepath)
                )
                if not track:
                    track = models.TrackCache(filepath=filepath)
                    db.add(track)

                if cur_li and cur_li.get("id"):
                    track.library_id = int(cur_li["id"])
                track.filename = os.path.basename(filepath)
                track.title = tags["title"]
                track.subtitle = tags.get("subtitle") or ""
                track.artist = tags["artist"]
                track.album_artist = tags["album_artist"]
                track.album = tags["album"]
                track.track_number = tags["track"]
                track.year = tags["year"]
                track.genre = tags["genre"]
                track.bitrate = tags["bitrate"]
                track.is_vbr = bool(tags.get("is_vbr"))
                track.duration = tags["duration"]
                try:
                    track.file_size = os.path.getsize(filepath) if os.path.exists(filepath) else 0
                except OSError:
                    track.file_size = 0
                track.has_cover = tags["has_cover"]
                track.cover_hash = tags["cover_hash"]
                track.cover_dimensions = tags["cover_dimensions"]
                if not _pre_fixed and not _pre_ro:
                    has_rg_full = audio_core.has_replaygain(filepath)
                    if not has_rg_full or int(tags.get("bpm") or 0) <= 0:
                        try:
                            with app_state.FPCALC_SEMAPHORE:
                                audio_core.ensure_track_replaygain(filepath, force=not has_rg_full)
                        except Exception:
                            pass

                fresh_after_rg = audio_core._read_audio_text_tags(filepath)
                track.bpm = int(fresh_after_rg.get("bpm") or tags.get("bpm") or 0)
                track.mb_track_id = fresh_after_rg.get("mb_track_id") or tags.get("mb_track_id") or ""
                track.mb_album_id = fresh_after_rg.get("mb_album_id") or tags.get("mb_album_id") or ""
                track.mb_release_group_id = fresh_after_rg.get("mb_release_group_id") or tags.get("mb_release_group_id") or ""
                track.mb_artist_id = fresh_after_rg.get("mb_artist_id") or tags.get("mb_artist_id") or ""
                track.mb_album_artist_id = fresh_after_rg.get("mb_album_artist_id") or tags.get("mb_album_artist_id") or ""
                track.has_nfo = tags["has_nfo"]
                track.has_lrc = bool(tags.get("has_lrc"))
                track.has_synced_lrc = bool(tags.get("has_synced_lrc"))
                if tc_updates or filepath != orig_filepath or imp_meta or is_new_track or not track.last_modified:
                    track.last_modified = datetime.utcnow()
                scan_mutated_db = True
                db.flush()

                _was_known_before_rebuild = force_rebuild and (
                    _norm_path_key(filepath) in known_paths_lower_before_scan
                    or _norm_path_key(orig_filepath) in known_paths_lower_before_scan
                )
                _should_log_history = bool(imp_meta) or (
                    is_new_track and not _was_known_before_rebuild and imported_map is None
                )
                if _should_log_history:
                    scan_mutated_history = True
                    db.add(models.ImportHistory(
                        track_id=track.id,
                        source_type=("upload" if (imp_meta and imp_meta.get("mode") == "upload") else ("import" if imp_meta else "scan")),
                        import_mode=imp_meta.get("mode", "") if imp_meta else "",
                        source_path=imp_meta.get("source_path", "") if imp_meta else "",
                        filepath=filepath,
                        filename=os.path.basename(filepath),
                        title=tags["title"],
                        artist=tags["artist"],
                        album=tags["album"],
                        created_at=datetime.utcnow(),
                    ))

                if track.id not in existing_fp_ids:
                    fp_row = db.query(models.TrackFingerprint).filter_by(track_id=track.id).first()
                    if not fp_row or not fp_row.raw_fingerprint:
                        dur_fp, raw_fp = 0.0, None
                        try:
                            with app_state.FPCALC_SEMAPHORE:
                                dur_fp, raw_fp = audio_core.compute_fingerprint(filepath, raw=True)
                        except Exception as fp_err:
                            print(f"[Scan] Empreinte ignorée ({os.path.basename(filepath)}): {fp_err}", flush=True)
                            raw_fp = None
                        if raw_fp:
                            try:
                                with db.begin_nested():
                                    if not fp_row:
                                        fp_row = models.TrackFingerprint(track_id=track.id)
                                        db.add(fp_row)
                                    fp_row.duration = dur_fp
                                    fp_row.raw_fingerprint = ",".join(map(str, raw_fp))
                                    db.flush()
                                    db.execute(
                                        text("UPDATE track_fingerprints SET fp_tokens = CAST(:toks AS INTEGER[]), fp_bytes = :bin WHERE track_id = :tid"),
                                        {"toks": audio_core.compute_fingerprint_tokens(raw_fp), "bin": encode_fp_bytes(raw_fp), "tid": track.id},
                                    )
                                existing_fp_ids.add(track.id)
                            except Exception as fp_db_err:
                                print(f"[Scan] Erreur DB empreinte ({os.path.basename(filepath)}): {fp_db_err}", flush=True)

                db.commit()
                cached_tracks_map[filepath] = track
                cached_tracks_map[final_key] = track
                if idx % 100 == 0:
                    if scan_mutated_db:
                        app_state.bump_library_version()
                    if scan_mutated_history:
                        app_state.bump_history_version()
            except Exception as e:
                db.rollback()
                if known_track_id and os.path.exists(orig_filepath):
                    existing_paths.add(orig_filepath)
                    if known_track_fp:
                        existing_paths.add(known_track_fp)
                print(f"Erreur scan sur {orig_filepath}: {e}", flush=True)
                continue

        db.commit()

        existing_paths_norm = {_norm_path_key(p) for p in existing_paths}
        active_tracks = []
        if is_targeted_import_scan:
            touched_dirs_norm = {_norm_path_key(os.path.dirname(p)) for p in existing_paths if p}
            for cached in db.query(models.TrackCache).all():
                if cached.filepath and _norm_path_key(os.path.dirname(cached.filepath)) in touched_dirs_norm:
                    active_tracks.append(cached)
        else:
            for cached in db.query(models.TrackCache).all():
                c_abs = os.path.abspath(cached.filepath or "")
                in_scope = any(c_abs == r or c_abs.startswith(r + os.sep) for r in target_roots_abs) if library_id else True
                if not in_scope:
                    continue
                if cached.filepath not in existing_paths and _norm_path_key(cached.filepath) not in existing_paths_norm:
                    if cached.filepath:
                        jellyfin_deleted_paths.add(cached.filepath)
                    db.query(models.TrackFingerprint).filter_by(track_id=cached.id).delete()
                    db.delete(cached)
                    scan_mutated_db = True
                else:
                    active_tracks.append(cached)
            db.flush()
            orphan_fp_res = db.execute(
                text(
                    "DELETE FROM track_fingerprints tf "
                    "WHERE tf.track_id IS NULL "
                    "OR NOT EXISTS (SELECT 1 FROM tracks tc WHERE tc.id = tf.track_id)"
                )
            )
            if orphan_fp_res.rowcount:
                print(f"[Scan] Purge de {orphan_fp_res.rowcount} empreinte(s) orpheline(s)", flush=True)
                scan_mutated_db = True

        tracks_by_dir: dict[str, list[models.TrackCache]] = {}
        for t in active_tracks:
            tracks_by_dir.setdefault(os.path.dirname(t.filepath), []).append(t)

        total_albums = len(tracks_by_dir)
        st_scan["percent"] = 72
        st_scan["counter_label"] = f"Albums 0/{total_albums}"
        st_scan["current_file"] = "Synchronisation des albums (NFO, compilations & ReplayGain)..."

        for idx_alb, (album_dir, dir_tracks) in enumerate(tracks_by_dir.items(), 1):
            album_val = next((audio_core.normalize_album_name(t.album or "") for t in dir_tracks if audio_core.normalize_album_name(t.album or "")), "")
            st_scan["percent"] = 72 + int(round((idx_alb / max(1, total_albums)) * 16))
            st_scan["counter_label"] = f"Albums {idx_alb}/{total_albums}"
            st_scan["current_file"] = f"Album : {album_val or os.path.basename(album_dir)}"

            distinct_albums_in_dir = {audio_core.normalize_album_name(t.album or "").lower() for t in dir_tracks}
            if app_state.is_fixed_library_path(album_dir) and ("" in distinct_albums_in_dir or len(distinct_albums_in_dir) > 1):
                continue

            aa_vals = {audio_core.normalize_artist_name(t.album_artist or "").lower() for t in dir_tracks if audio_core.normalize_artist_name(t.album_artist or "")}
            distinct_primary_arts = {
                (audio_core.split_and_normalize_artists(t.artist or "")[1] or [audio_core.normalize_artist_name(t.artist or "")])[0].lower()
                for t in dir_tracks if audio_core.normalize_artist_name(t.artist or "")
            }
            is_comp_album = bool(
                (aa_vals & audio_core.COMPILATION_ARTISTS)
                or (len(dir_tracks) >= 3 and len(distinct_primary_arts) >= 3 and not aa_vals)
            )
            if is_comp_album:
                for t in dir_tracks:
                    audio_core.enrich_jellyfin_tags(t.filepath, force_compilation=True)

            if album_val and len(dir_tracks) >= 1:
                dir_fps = [t.filepath for t in dir_tracks if t.filepath and os.path.isfile(t.filepath)]
                if any(not audio_core.has_album_replaygain(fp) for fp in dir_fps):
                    st_scan["current_file"] = f"ReplayGain Album : {album_val}"
                    try:
                        with app_state.FPCALC_SEMAPHORE:
                            audio_core.ensure_album_replaygain(dir_fps, force=False)
                    except Exception:
                        pass

            if app_state.is_fixed_library_path(album_dir) or app_state.is_path_readonly(album_dir):
                for t in dir_tracks:
                    if t.has_nfo:
                        t.has_nfo = False
                        scan_mutated_db = True
                continue
            nfo_exists = os.path.exists(os.path.join(album_dir, "album.nfo"))
            if not nfo_exists and not (organize and album_val):
                continue
            artist_val = next((audio_core.normalize_artist_name(t.album_artist or t.artist or "") for t in dir_tracks if audio_core.normalize_artist_name(t.album_artist or t.artist or "")), "")
            year_val = next((audio_core.normalize_year(t.year or "") for t in dir_tracks if audio_core.normalize_year(t.year or "")), "")
            genre_val = next((audio_core.normalize_genre(t.genre or "") for t in dir_tracks if audio_core.normalize_genre(t.genre or "")), "")
            mb_alb_set = {audio_core.normalize_mbid(t.mb_album_id) for t in dir_tracks if audio_core.normalize_mbid(t.mb_album_id)}
            mb_rg_set = {audio_core.normalize_mbid(t.mb_release_group_id) for t in dir_tracks if audio_core.normalize_mbid(t.mb_release_group_id)}
            mb_aa_set = {audio_core.normalize_mbid(t.mb_album_artist_id or t.mb_artist_id) for t in dir_tracks if audio_core.normalize_mbid(t.mb_album_artist_id or t.mb_artist_id)}
            nfo_payload = {
                "album": album_val,
                "album_artist": artist_val,
                "artist": artist_val,
                "year": year_val,
                "genre": genre_val,
                "compilation": is_comp_album,
            }
            if len(mb_alb_set) == 1:
                nfo_payload["mb_album_id"] = next(iter(mb_alb_set))
            if len(mb_rg_set) == 1:
                nfo_payload["mb_release_group_id"] = next(iter(mb_rg_set))
            if len(mb_aa_set) == 1:
                nfo_payload["mb_album_artist_id"] = next(iter(mb_aa_set))
            nfo_file_path = os.path.join(album_dir, "album.nfo")
            nfo_mtime_before = os.path.getmtime(nfo_file_path) if os.path.exists(nfo_file_path) else 0.0
            audio_core.merge_jellyfin_nfo(album_dir, nfo_payload, authoritative=True)
            has_nfo_now = os.path.exists(nfo_file_path)
            nfo_mtime_after = os.path.getmtime(nfo_file_path) if has_nfo_now else 0.0
            if nfo_mtime_after != nfo_mtime_before:
                jellyfin_touched_dirs.add(album_dir)
                scan_mutated_db = True
            for t in dir_tracks:
                if bool(t.has_nfo) != has_nfo_now:
                    t.has_nfo = has_nfo_now
                    scan_mutated_db = True

        artist_paths_map: dict[str, list[str]] = {}
        artist_mbids_map: dict[str, set[str]] = {}
        for t in active_tracks:
            cand_art = audio_core.normalize_artist_name(t.album_artist or t.artist or "")
            if cand_art and cand_art.lower() not in audio_core.COMPILATION_ARTISTS:
                artist_paths_map.setdefault(cand_art, []).append(t.filepath)
                cand_mb = audio_core.normalize_mbid(t.mb_album_artist_id or t.mb_artist_id)
                if cand_mb:
                    artist_mbids_map.setdefault(cand_art, set()).add(cand_mb)

        total_artists = len(artist_paths_map)
        st_scan["percent"] = 88
        st_scan["counter_label"] = f"Artistes 0/{total_artists}"
        st_scan["current_file"] = "Préparation des fiches artistes (artist.nfo & folder.jpg)..."

        artist_photo_changed = False
        for idx_art, (art_name, s_paths) in enumerate(artist_paths_map.items(), 1):
            st_scan["percent"] = 88 + int(round((idx_art / max(1, total_artists)) * 6))
            st_scan["counter_label"] = f"Artistes {idx_art}/{total_artists}"
            st_scan["current_file"] = f"Artiste : {art_name}"
            art_dir = audio_core.find_artist_dir(app_state.MUSIC_DIR, art_name, s_paths, create=False)
            if not art_dir or app_state.is_fixed_library_path(art_dir):
                continue
            mb_set = artist_mbids_map.get(art_name) or set()
            unanimous_mbid = next(iter(mb_set)) if len(mb_set) == 1 else ""
            art_nfo_path = os.path.join(art_dir, "artist.nfo")
            art_nfo_before = os.path.getmtime(art_nfo_path) if os.path.exists(art_nfo_path) else 0.0
            audio_core.merge_jellyfin_artist_nfo(art_dir, art_name, mb_artist_id=unanimous_mbid)
            art_nfo_after = os.path.getmtime(art_nfo_path) if os.path.exists(art_nfo_path) else 0.0
            if art_nfo_after != art_nfo_before:
                jellyfin_touched_dirs.add(art_dir)
            if not audio_core.get_artist_photo_info(art_dir)["has_photo"]:
                img_bytes, img_mime = audio_core.auto_fetch_artist_deezer_photo(art_name, min_score=95.0)
                if img_bytes:
                    try:
                        audio_core.save_artist_photo(art_dir, img_bytes, img_mime)
                        artist_photo_changed = True
                        jellyfin_touched_dirs.add(art_dir)
                    except OSError:
                        pass

        if not already_prepped_v1:
            row_p = db.query(models.AppSetting).filter_by(key="scan_jellyfin_prep_v1").first()
            if row_p:
                row_p.value = "1"
            else:
                db.add(models.AppSetting(key="scan_jellyfin_prep_v1", value="1"))

        if not already_sanitized_lrc:
            row_lc = db.query(models.AppSetting).filter_by(key="lyrics_sanitize_v1").first()
            if row_lc:
                row_lc.value = "1"
            else:
                db.add(models.AppSetting(key="lyrics_sanitize_v1", value="1"))

        db.commit()
        purge_expired_import_history(db)
        db.commit()

        st_scan["percent"] = 94
        st_scan["counter_label"] = "Nettoyage"
        st_scan["current_file"] = "Nettoyage des dossiers sans piste audio..."
        for li in target_libs:
            if not bool(li.get("is_fixed")) and not bool(li.get("readonly")) and not app_state.is_path_readonly(li["path"]):
                cleanup_orphan_directories(li["path"])
        if artist_photo_changed or force_rebuild:
            app_state.invalidate_artist_photos_cache()
        if scan_mutated_db or artist_photo_changed or force_rebuild:
            app_state.bump_library_version()
        if scan_mutated_history:
            app_state.bump_history_version()

        def _on_atlas_progress(done_p: int, tot_p: int):
            st_scan["percent"] = 95 + int(round((done_p / max(1, tot_p)) * 3))
            st_scan["counter_label"] = f"Atlas {done_p}/{tot_p}"
            st_scan["current_file"] = f"Assemblage des miniatures ({done_p}/{tot_p})..."

        st_scan["percent"] = 95
        st_scan["counter_label"] = "Atlas"
        st_scan["current_file"] = "Génération des planches d'atlas..."
        prebuild_atlas_pages_background(strict=False, on_progress=_on_atlas_progress)

        st_scan["percent"] = 99
        st_scan["counter_label"] = "Jellyfin"
        if force_rebuild or (len(jellyfin_touched_dirs) + len(jellyfin_deleted_paths)) > 30:
            st_scan["current_file"] = "Rafraîchissement de la médiathèque Jellyfin..."
            trigger_jellyfin_library_refresh(db)
        elif jellyfin_touched_dirs or jellyfin_deleted_paths:
            st_scan["current_file"] = f"Notification ciblée Jellyfin ({len(jellyfin_touched_dirs)} {'dossier' if len(jellyfin_touched_dirs) == 1 else 'dossiers'})..."
            notify_jellyfin_paths_updated(
                modified_paths=jellyfin_touched_dirs,
                deleted_paths=jellyfin_deleted_paths,
                db=db,
            )
        else:
            st_scan["current_file"] = "Aucun changement disque à notifier à Jellyfin."
        st_scan["percent"] = 100
    finally:
        app_state.TASK_STATUS["scan"]["running"] = False
        db.close()


@router.post("/scan")
def trigger_scan(
    force: bool = False,
    organize: bool = True,
    library_id: Optional[int] = None,
    background_tasks: BackgroundTasks = None,
    user: str = Depends(app_state.verify_token),
):
    background_tasks.add_task(run_scan_job, force, organize, None, library_id)
    return {"status": "started"}


def run_import_job(source_paths: list[str], trigger_mode: str = "manual"):
    if app_state.TASK_STATUS["import"]["running"]:
        return
    app_state.TASK_STATUS["import"] = {"running": True, "progress": 0, "total": 0, "current_file": "Analyse des sources...", "errors": []}
    imported_count = 0
    imported_map: dict[str, dict] = {}
    import_errors: list[str] = []
    db = database.SessionLocal()
    try:
        known_records = {r.source_path: r for r in db.query(models.ImportedFile).all()}
        all_sources = db.query(models.ImportSource).all()
        active_source_roots = [os.path.abspath(s.path) for s in all_sources if s.path]
        delete_flag_by_root = {
            os.path.abspath(s.path): bool(getattr(s, "delete_after_import", False))
            for s in all_sources if s.path
        }
        target_lib_by_root = {
            os.path.abspath(s.path): getattr(s, "target_library_id", None)
            for s in all_sources if s.path
        }

        accessible_scanned_roots = []
        seen_files = set()
        files_to_copy = []

        for s_path in source_paths:
            if not os.path.isdir(s_path):
                continue
            root_abs = os.path.abspath(s_path)
            accessible_scanned_roots.append(root_abs)
            should_delete_src = delete_flag_by_root.get(root_abs, False)
            for root, dirs, files in os.walk(s_path):
                dirs[:] = [d for d in dirs if not d.startswith(".")]
                for f in files:
                    if f.lower().endswith(audio_core.AUDIO_EXTS):
                        fpath = os.path.join(root, f)
                        seen_files.add(fpath)
                        try:
                            st = os.stat(fpath)
                        except OSError:
                            continue
                        if st.st_size <= 0:
                            continue
                        existing = known_records.get(fpath)
                        if (
                            not should_delete_src
                            and existing
                            and existing.file_size == st.st_size
                            and abs((existing.last_modified or 0.0) - st.st_mtime) < 1.0
                        ):
                            continue
                        files_to_copy.append((fpath, st.st_size, st.st_mtime, root_abs, should_delete_src))

        pruned = False
        for tracked_path, rec in known_records.items():
            if tracked_path in seen_files:
                continue
            abs_tracked = os.path.abspath(tracked_path)
            under_scanned = any(abs_tracked.startswith(r + os.sep) for r in accessible_scanned_roots)
            under_any_active = any(abs_tracked.startswith(r + os.sep) for r in active_source_roots)
            if under_scanned or not under_any_active:
                db.delete(rec)
                pruned = True
        if pruned:
            db.commit()

        app_state.TASK_STATUS["import"]["total"] = len(files_to_copy)
        for idx, (fpath, fsize, fmtime, root_abs, should_delete_src) in enumerate(files_to_copy, 1):
            app_state.TASK_STATUS["import"]["progress"] = idx
            app_state.TASK_STATUS["import"]["current_file"] = os.path.basename(fpath)
            try:
                src_hash = audio_core.compute_file_sha256(fpath) if should_delete_src else ""
                t_lib_obj = app_state.get_music_library_by_id(target_lib_by_root.get(root_abs))
                dest_root_dir = t_lib_obj["path"] if t_lib_obj else app_state.MUSIC_DIR
                dest_path = audio_core.copy_import_file(fpath, dest_root_dir)
                dest_abs = os.path.abspath(dest_path)

                if should_delete_src:
                    if not os.path.isfile(dest_path):
                        raise RuntimeError(f"Fichier introuvable à destination ({dest_path})")
                    dst_hash = audio_core.compute_file_sha256(dest_path)
                    if src_hash != dst_hash:
                        raise RuntimeError(f"Empreinte SHA-256 différente pour {os.path.basename(fpath)} (fichier source conservé)")
                    os.remove(fpath)
                    _cleanup_empty_source_subdirs(os.path.dirname(fpath), root_abs)
                    existing_rec = known_records.pop(fpath, None)
                    if existing_rec:
                        db.delete(existing_rec)
                else:
                    rec = known_records.get(fpath)
                    if rec:
                        rec.file_size = fsize
                        rec.last_modified = fmtime
                        rec.imported_at = datetime.utcnow()
                    else:
                        db.add(models.ImportedFile(
                            source_path=fpath,
                            file_size=fsize,
                            last_modified=fmtime,
                            imported_at=datetime.utcnow(),
                        ))

                recent_dup = (
                    db.query(models.ImportHistory)
                    .filter(
                        models.ImportHistory.filepath == dest_abs,
                        models.ImportHistory.source_type == "import",
                        models.ImportHistory.created_at >= datetime.utcnow() - timedelta(hours=24),
                    )
                    .first()
                )
                if recent_dup:
                    recent_dup.created_at = datetime.utcnow()
                    recent_dup.source_path = fpath
                    recent_dup.import_mode = trigger_mode
                else:
                    imported_map[dest_abs] = {"source_path": fpath, "mode": trigger_mode}
                db.commit()
                imported_count += 1
            except Exception as e:
                db.rollback()
                err_msg = f"{os.path.basename(fpath)} : {e}"
                import_errors.append(err_msg)
                app_state.TASK_STATUS["import"]["errors"] = import_errors[-10:]
                print(f"Erreur import sur {fpath}: {e}", flush=True)
                record_failed_history_entry(
                    source_type="import",
                    import_mode=trigger_mode,
                    error_message=str(e),
                    title=os.path.splitext(os.path.basename(fpath))[0],
                    source_path=fpath,
                    filename=os.path.basename(fpath),
                )

        if accessible_scanned_roots:
            for src in db.query(models.ImportSource).all():
                if src.path and os.path.abspath(src.path) in accessible_scanned_roots:
                    src.last_run = datetime.utcnow()
            db.commit()
    finally:
        db.close()
        try:
            if imported_count > 0:
                run_scan_job(False, imported_map=imported_map)
                if imported_map:
                    db_rem = database.SessionLocal()
                    try:
                        for dest_abs, meta in imported_map.items():
                            t_tags = audio_core.get_tags(dest_abs) if os.path.exists(dest_abs) else {}
                            db_rem.add(models.ImportHistory(
                                track_id=None,
                                source_type="import",
                                import_mode=meta.get("mode", trigger_mode),
                                source_path=meta.get("source_path", ""),
                                filepath=dest_abs,
                                filename=os.path.basename(dest_abs),
                                title=t_tags.get("title", ""),
                                artist=t_tags.get("artist", ""),
                                album=t_tags.get("album", ""),
                                created_at=datetime.utcnow(),
                            ))
                        purge_expired_import_history(db_rem)
                        db_rem.commit()
                        app_state.bump_history_version()
                    finally:
                        db_rem.close()
        finally:
            app_state.TASK_STATUS["import"]["running"] = False




def _run_uploaded_files_job(staging_dir: str, uploaded_files: list[str], dest_root_dir: str):
    import shutil
    if app_state.TASK_STATUS["import"]["running"]:
        shutil.rmtree(staging_dir, ignore_errors=True)
        return
    app_state.TASK_STATUS["import"] = {
        "running": True,
        "progress": 0,
        "total": len(uploaded_files),
        "current_file": "Préparation des fichiers envoyés...",
        "errors": [],
    }
    imported_count = 0
    imported_map: dict[str, dict] = {}
    import_errors: list[str] = []
    try:
        for idx, fpath in enumerate(uploaded_files):
            app_state.TASK_STATUS["import"]["progress"] = idx
            app_state.TASK_STATUS["import"]["current_file"] = os.path.basename(fpath)
            try:
                dest_path = audio_core.copy_import_file(fpath, dest_root_dir)
                dest_abs = os.path.abspath(dest_path)
                imported_map[dest_abs] = {"source_path": fpath, "mode": "upload"}
                imported_count += 1
            except Exception as e:
                err_msg = f"{os.path.basename(fpath)}: {e}"
                import_errors.append(err_msg)
                app_state.TASK_STATUS["import"]["errors"] = import_errors[-10:]
                record_failed_history_entry(
                    filepath=fpath,
                    source_type="upload",
                    import_mode="upload",
                    error_detail=str(e),
                )
                app_state.bump_history_version()
        app_state.TASK_STATUS["import"]["progress"] = len(uploaded_files)
        if imported_count > 0:
            run_scan_job(False, imported_map=imported_map)
            if imported_map:
                db_rem = database.SessionLocal()
                try:
                    for dest_abs, meta in imported_map.items():
                        db_rem.add(models.ImportHistory(
                            filepath=dest_abs,
                            source_type="upload",
                            import_mode=meta.get("mode", "upload"),
                            title=os.path.splitext(os.path.basename(dest_abs))[0],
                        ))
                    db_rem.commit()
                    app_state.bump_history_version()
                    purge_expired_import_history(db_rem)
                finally:
                    db_rem.close()
    finally:
        app_state.TASK_STATUS["import"]["running"] = False
        shutil.rmtree(staging_dir, ignore_errors=True)


def _assert_library_not_readonly(library_id) -> None:
    if library_id is None or str(library_id).strip() == "":
        return
    try:
        libs = app_state.get_music_libraries() if hasattr(app_state, "get_music_libraries") else []
        for l in libs:
            if str(l.get("id")) == str(library_id) and (l.get("readonly") or app_state.is_path_readonly(l.get("path"))):
                raise HTTPException(status_code=403, detail="Bibliothèque cible en lecture seule (:ro).")
    except HTTPException:
        raise
    except Exception:
        pass

@router.post("/import/upload")
async def upload_audio_or_zip(
    background_tasks: BackgroundTasks,
    files: list[UploadFile] = File(...),
    target_library_id: Optional[str] = Form(None),
    user=Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    import shutil
    import tempfile
    import zipfile
    _assert_library_not_readonly(target_library_id)

    if app_state.TASK_STATUS["import"]["running"] or app_state.TASK_STATUS["scan"]["running"]:
        raise HTTPException(status_code=409, detail="Une importation ou un scan est déjà en cours.")

    if not files:
        raise HTTPException(status_code=400, detail="Aucun fichier sélectionné.")

    lib_id_int: Optional[int] = None
    if target_library_id and str(target_library_id).strip().isdigit():
        lib_id_int = int(str(target_library_id).strip())

    dest_root_dir = ""
    if lib_id_int is not None:
        lib_row = db.query(models.MusicLibrary).filter_by(id=lib_id_int).first()
        if lib_row and lib_row.path:
            dest_root_dir = lib_row.path
    if not dest_root_dir:
        def_lib = db.query(models.MusicLibrary).filter_by(is_default=True).first()
        if def_lib and def_lib.path:
            dest_root_dir = def_lib.path
    if not dest_root_dir:
        dest_root_dir = app_state.get_music_dir()

    if not dest_root_dir or not os.path.isdir(dest_root_dir):
        raise HTTPException(status_code=400, detail="Dossier de bibliothèque cible introuvable.")

    allowed_audio = set(getattr(audio_core, "SUPPORTED_EXTENSIONS", (".mp3", ".flac", ".m4a", ".ogg", ".wav", ".opus", ".aac", ".wma")))
    allowed_audio = {ext.lower() if ext.startswith(".") else f".{ext.lower()}" for ext in allowed_audio}

    staging_dir = tempfile.mkdtemp(prefix="jellytag_upload_")
    extracted_audio: list[str] = []

    try:
        for idx, up in enumerate(files):
            raw_name = os.path.basename(up.filename or f"upload_{idx}")
            ext = os.path.splitext(raw_name)[1].lower()
            saved_path = os.path.join(staging_dir, f"{idx:03d}_{raw_name}")
            with open(saved_path, "wb") as out_f:
                shutil.copyfileobj(up.file, out_f)

            if ext == ".zip":
                if not zipfile.is_zipfile(saved_path):
                    raise HTTPException(status_code=400, detail=f"Archive ZIP invalide : {raw_name}")
                extract_sub = os.path.join(staging_dir, f"unzipped_{idx:03d}")
                os.makedirs(extract_sub, exist_ok=True)
                with zipfile.ZipFile(saved_path, "r") as zf:
                    for member in zf.infolist():
                        if member.is_dir():
                            continue
                        m_name = member.filename.replace("\\", "/")
                        if m_name.startswith("__MACOSX/") or os.path.basename(m_name).startswith("._"):
                            continue
                        target_m = os.path.abspath(os.path.join(extract_sub, m_name))
                        if not target_m.startswith(os.path.abspath(extract_sub) + os.sep):
                            continue
                        m_ext = os.path.splitext(target_m)[1].lower()
                        if m_ext in allowed_audio:
                            os.makedirs(os.path.dirname(target_m), exist_ok=True)
                            with zf.open(member) as zsrc, open(target_m, "wb") as zdst:
                                shutil.copyfileobj(zsrc, zdst)
                            extracted_audio.append(target_m)
                os.remove(saved_path)
            elif ext in allowed_audio:
                extracted_audio.append(saved_path)
            else:
                os.remove(saved_path)

        if not extracted_audio:
            shutil.rmtree(staging_dir, ignore_errors=True)
            raise HTTPException(
                status_code=400,
                detail="Aucun fichier audio compatible (.mp3, .flac, .m4a, .ogg, .wav, .opus) trouvé.",
            )

        extracted_audio.sort()
        background_tasks.add_task(_run_uploaded_files_job, staging_dir, extracted_audio, dest_root_dir)
        return {
            "status": "started",
            "count": len(extracted_audio),
            "target_dir": dest_root_dir,
        }
    except HTTPException:
        shutil.rmtree(staging_dir, ignore_errors=True)
        raise
    except Exception as e:
        shutil.rmtree(staging_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Erreur lors de l'envoi : {e}")


@router.post("/import/run")
def trigger_import(
    background_tasks: BackgroundTasks,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    sources = [s.path for s in db.query(models.ImportSource).all()]
    background_tasks.add_task(run_import_job, sources, "manual")
    return {"status": "started"}


# --- OUTILS DE PRÉCISION MANUELS : AUTO-TAG EMPREINTE+TEXTE & AUTO-LRC ---

class AutoTagFingerprintRequest(BaseModel):
    min_fp_score: float = 92.0
    min_text_score: float = 88.0
    only_missing_fields: bool = True
    dry_run: bool = True
    limit: int = 200


class AutoLrcBatchRequest(BaseModel):
    min_score: float = 92.0
    synced_only: bool = True
    dry_run: bool = True
    limit: int = 200


def _text_overlap_similarity(ref_artist: str, ref_title: str, cand_artist: str, cand_title: str) -> float:
    import difflib
    import unicodedata

    def _clean(s: str) -> str:
        n = unicodedata.normalize("NFKD", s or "")
        n = "".join(c for c in n if not unicodedata.combining(c)).lower()
        return " ".join("".join(c if c.isalnum() else " " for c in n).split())

    ra, rt = _clean(ref_artist), _clean(ref_title)
    ca, ct = _clean(cand_artist), _clean(cand_title)
    if not rt and not ra:
        return 0.0
    if rt and ra:
        t_sim = difflib.SequenceMatcher(None, rt, ct).ratio()
        a_sim = difflib.SequenceMatcher(None, ra, ca).ratio()
        full_sim = difflib.SequenceMatcher(None, f"{ra} {rt}", f"{ca} {ct}").ratio()
        return round(max((t_sim * 0.6 + a_sim * 0.4), full_sim) * 100.0, 1)
    target = rt or ra
    against = ct if rt else ca
    full_cand = f"{ca} {ct}".strip()
    return round(max(
        difflib.SequenceMatcher(None, target, against).ratio(),
        difflib.SequenceMatcher(None, target, full_cand).ratio(),
    ) * 100.0, 1)


def _run_auto_tag_fingerprint_job(req: AutoTagFingerprintRequest, api_key: str):
    import time
    from .tracks import heal_track_filepath

    st = app_state.TASK_STATUS["auto_tag"]
    st.update({
        "running": True,
        "cancel_requested": False,
        "stopped": False,
        "dry_run": bool(req.dry_run),
        "progress": 0,
        "total": 0,
        "matched": 0,
        "skipped": 0,
        "current_file": "Sélection des pistes éligibles...",
        "results": [],
    })
    db = database.SessionLocal()
    touched_dirs: set[str] = set()
    try:
        all_tracks = db.query(models.TrackCache).order_by(models.TrackCache.id.asc()).all()

        def _missing_visible_count(t: models.TrackCache) -> int:
            cnt = 0
            if not (t.title or "").strip():
                cnt += 1
            if not (t.artist or "").strip() or (t.artist or "").strip().lower() == "artiste inconnu":
                cnt += 1
            if not (t.album or "").strip() or (t.album or "").strip().lower() == "album inconnu":
                cnt += 1
            if not (t.year or "").strip() or (t.year or "").strip() == "0000":
                cnt += 1
            if not audio_core.normalize_genre(t.genre or ""):
                cnt += 1
            return cnt

        if req.only_missing_fields:
            candidates = [
                t for t in all_tracks
                if _missing_visible_count(t) > 0 or not (t.mb_track_id or "").strip()
            ]
            # Traite d'abord les pistes à qui il manque des tags visibles (titre/artiste/album/année)
            candidates.sort(key=lambda t: (-_missing_visible_count(t), t.id))
        else:
            candidates = all_tracks

        raw_lim = int(req.limit or 0)
        targets = candidates if raw_lim <= 0 else candidates[: min(50000, raw_lim)]
        st["total"] = len(targets)

        for idx, tr in enumerate(targets, 1):
            if st.get("cancel_requested"):
                st["stopped"] = True
                break
            st["progress"] = idx
            st["current_file"] = tr.filename or os.path.basename(tr.filepath or "")
            fp = heal_track_filepath(db, tr)
            if not fp or not os.path.isfile(fp):
                st["skipped"] += 1
                continue

            stem_hint = os.path.splitext(os.path.basename(fp))[0]
            stem_clean = audio_core.strip_duplicate_suffix(stem_hint)
            ref_title = (tr.title or "").strip()
            ref_artist = (tr.artist or tr.album_artist or "").strip()
            if not ref_title and stem_clean:
                if " - " in stem_clean:
                    parts = stem_clean.split(" - ")
                    if parts[0].strip().isdigit() and len(parts) >= 2:
                        ref_title = parts[-1].strip()
                    else:
                        if not ref_artist:
                            ref_artist = parts[0].strip()
                        ref_title = parts[-1].strip()
                else:
                    ref_title = stem_clean

            if not ref_title and not ref_artist:
                st["skipped"] += 1
                continue

            try:
                with app_state.FPCALC_SEMAPHORE:
                    ac_list = audio_core.lookup_acoustid(fp, api_key)
                time.sleep(0.38)  # Respect strict de la limite AcoustID (3 req/s max)
            except Exception:
                st["skipped"] += 1
                continue

            best_hit = None
            best_rank = -1.0
            for cand in ac_list:
                fp_sc = float(cand.get("fingerprint_score") or cand.get("score") or 0.0)
                if fp_sc < req.min_fp_score:
                    continue
                cand_dur = float(cand.get("duration") or 0.0)
                if tr.duration and tr.duration > 0 and cand_dur > 0 and abs(cand_dur - tr.duration) > 5.0:
                    continue
                txt_sc = _text_overlap_similarity(ref_artist, ref_title, cand.get("artist") or "", cand.get("title") or "")
                if txt_sc < req.min_text_score:
                    continue
                dur_bonus = max(0.0, 10.0 - abs(cand_dur - tr.duration) * 2.0) if (tr.duration and tr.duration > 0 and cand_dur > 0) else 2.0
                rank = float(cand.get("score") or fp_sc) * 0.55 + txt_sc * 0.35 + dur_bonus
                if rank > best_rank:
                    best_rank = rank
                    best_hit = {**cand, "fp_score": fp_sc, "text_score": txt_sc}

            if not best_hit:
                st["skipped"] += 1
                continue

            updates: dict = {}
            def _should_set(cur_v: str, new_v: str) -> bool:
                if not new_v:
                    return False
                if req.only_missing_fields:
                    return not cur_v or cur_v in ("0000", "artiste inconnu", "album inconnu")
                return cur_v != new_v

            cand_t = audio_core.to_title_case(best_hit.get("title") or "")
            cand_a = audio_core.to_title_case(audio_core.normalize_artist_name(best_hit.get("artist") or ""))
            cand_alb = audio_core.to_title_case(audio_core.normalize_album_name(best_hit.get("album") or ""))
            cand_yr = audio_core.normalize_year(best_hit.get("year") or "")

            if _should_set((tr.title or "").strip(), cand_t):
                updates["title"] = cand_t
            if _should_set((tr.artist or "").strip().lower(), cand_a):
                updates["artist"] = cand_a
            if _should_set((tr.album_artist or "").strip().lower(), cand_a):
                updates["album_artist"] = cand_a
            if _should_set((tr.album or "").strip().lower(), cand_alb):
                updates["album"] = cand_alb
            if _should_set((tr.year or "").strip(), cand_yr):
                updates["year"] = cand_yr

            cur_norm_genre = audio_core.normalize_genre(tr.genre or "")
            if not cur_norm_genre or not req.only_missing_fields:
                cand_gn = audio_core.resolve_verified_genre(
                    artist=cand_a or ref_artist,
                    title=cand_t or ref_title,
                    album=cand_alb or (tr.album or ""),
                    mb_release_group_id=best_hit.get("mb_release_group_id") or "",
                    mb_track_id=best_hit.get("mb_track_id") or "",
                )
                if _should_set(cur_norm_genre, cand_gn):
                    updates["genre"] = cand_gn

            for mb_k in ("mb_track_id", "mb_album_id", "mb_release_group_id", "mb_artist_id", "mb_album_artist_id"):
                mb_val = audio_core.normalize_mbid(best_hit.get(mb_k))
                cur_mb = getattr(tr, mb_k, "") or ""
                if mb_val and (not cur_mb or not req.only_missing_fields):
                    # Ne pose mb_album_id que si l'album du candidat correspond bien à l'album final de la piste
                    if mb_k in ("mb_album_id", "mb_release_group_id"):
                        final_alb = updates.get("album") or (tr.album or "")
                        if cand_alb and final_alb and cand_alb.lower() != final_alb.lower():
                            continue
                    updates[mb_k] = mb_val

            if not updates:
                st["skipped"] += 1
                continue

            st["matched"] += 1
            if len(st["results"]) < 150:
                field_labels = {
                    "title": ("Titre", (tr.title or "").strip()),
                    "artist": ("Artiste", (tr.artist or "").strip()),
                    "album_artist": ("Artiste d'album", (tr.album_artist or "").strip()),
                    "album": ("Album", (tr.album or "").strip()),
                    "year": ("Année", "" if (tr.year or "").strip() == "0000" else (tr.year or "").strip()),
                    "genre": ("Genre", audio_core.normalize_genre(tr.genre or "")),
                }
                tag_diffs = []
                for fk, (flabel, old_v) in field_labels.items():
                    if fk in updates:
                        tag_diffs.append({
                            "label": flabel,
                            "before": old_v or "vide",
                            "after": updates[fk],
                        })

                mb_labels_map = {
                    "mb_track_id": "Piste",
                    "mb_album_id": "Album",
                    "mb_release_group_id": "Groupe d'album",
                    "mb_artist_id": "Artiste",
                    "mb_album_artist_id": "Artiste d'album",
                }
                uuid_added = [lbl for mk, lbl in mb_labels_map.items() if mk in updates]

                disp_art = (tr.artist or tr.album_artist or cand_a or "").strip()
                disp_tit = (tr.title or cand_t or tr.filename or "").strip()
                disp_alb = (tr.album or cand_alb or "").strip()
                st["results"].append({
                    "track_id": tr.id,
                    "filename": tr.filename,
                    "track_label": f"{disp_art} — {disp_tit}" if disp_art else disp_tit,
                    "album": disp_alb,
                    "fp_score": best_hit["fp_score"],
                    "text_score": best_hit["text_score"],
                    "tag_diffs": tag_diffs,
                    "uuid_added": uuid_added,
                })

            if not req.dry_run:
                old_fp = fp
                audio_core.update_tags_and_cover(old_fp, updates, write_nfo=True)
                if app_state.is_fixed_library_path(old_fp):
                    new_fp = old_fp
                else:
                    c_lib = app_state.resolve_music_library_for_path(old_fp)
                    eff_root = c_lib["path"] if c_lib and c_lib.get("path") else app_state.MUSIC_DIR
                    new_fp = audio_core.organize_track_file(old_fp, eff_root, force_title_case=False, keep_largest_on_conflict=True)
                audio_core.enrich_jellyfin_tags(new_fp)
                fresh = audio_core.get_tags(new_fp)
                tr.filepath = new_fp
                tr.filename = os.path.basename(new_fp)
                tr.title = fresh["title"]
                tr.artist = fresh["artist"]
                tr.album_artist = fresh["album_artist"]
                tr.album = fresh["album"]
                tr.year = fresh["year"]
                tr.genre = fresh["genre"]
                tr.mb_track_id = fresh.get("mb_track_id", "")
                tr.mb_album_id = fresh.get("mb_album_id", "")
                tr.mb_release_group_id = fresh.get("mb_release_group_id", "")
                tr.mb_artist_id = fresh.get("mb_artist_id", "")
                tr.mb_album_artist_id = fresh.get("mb_album_artist_id", "")
                tr.has_nfo = fresh["has_nfo"]
                tr.last_modified = datetime.utcnow()
                touched_dirs.add(os.path.dirname(new_fp))
                if old_fp != new_fp:
                    touched_dirs.add(os.path.dirname(old_fp))
                db.commit()

        if not req.dry_run and st["matched"] > 0:
            cleanup_orphan_directories(app_state.MUSIC_DIR)
            app_state.bump_library_version()
            notify_jellyfin_paths_updated(modified_paths=touched_dirs, db=db)
    finally:
        st["running"] = False
        st["cancel_requested"] = False
        st["current_file"] = "Interrompu" if st.get("stopped") else "Terminé"
        db.close()


def _run_auto_lrc_job(req: AutoLrcBatchRequest):
    import time
    from .tracks import heal_track_filepath

    st = app_state.TASK_STATUS["auto_lrc"]
    st.update({
        "running": True,
        "cancel_requested": False,
        "stopped": False,
        "dry_run": bool(req.dry_run),
        "progress": 0,
        "total": 0,
        "matched": 0,
        "skipped": 0,
        "current_file": "Sélection stricte des pistes sans paroles...",
        "results": [],
    })
    db = database.SessionLocal()
    touched_files: set[str] = set()
    try:
        q = (
            db.query(models.TrackCache)
            .filter(
                (models.TrackCache.has_lrc == None) | (models.TrackCache.has_lrc == False),
                (models.TrackCache.has_synced_lrc == None) | (models.TrackCache.has_synced_lrc == False),
            )
            .order_by(models.TrackCache.id.asc())
        )
        eligible_lrc = [
            t for t in q.all()
            if not bool(t.has_lrc)
            and not bool(t.has_synced_lrc)
            and (t.title or "").strip()
            and (t.artist or t.album_artist or "").strip()
        ]
        raw_lim_lrc = int(req.limit or 0)
        targets = eligible_lrc if raw_lim_lrc <= 0 else eligible_lrc[: min(50000, raw_lim_lrc)]
        st["total"] = len(targets)

        for idx, tr in enumerate(targets, 1):
            if st.get("cancel_requested"):
                st["stopped"] = True
                break
            st["progress"] = idx
            st["current_file"] = f"{tr.artist or tr.album_artist} — {tr.title}"
            fp = heal_track_filepath(db, tr)
            if not fp or not os.path.isfile(fp):
                st["skipped"] += 1
                continue
            if audio_core.has_lyrics(fp):
                tr.has_lrc = True
                tr.has_synced_lrc = audio_core.has_synced_lyrics(fp)
                db.commit()
                st["skipped"] += 1
                continue

            try:
                cands = audio_core.search_lyrics_providers(
                    artist=tr.artist or tr.album_artist or "",
                    title=tr.title or "",
                    album=tr.album or "",
                    duration=float(tr.duration or 0.0),
                )
                time.sleep(0.25)
            except Exception:
                st["skipped"] += 1
                continue

            chosen = None
            for c in cands:
                if req.synced_only and not c.get("synced"):
                    continue
                if float(c.get("score") or 0.0) < req.min_score:
                    continue
                d_diff = c.get("duration_diff")
                if tr.duration and tr.duration > 0 and d_diff is not None and abs(float(d_diff)) > 3.0:
                    continue
                # Double vérification stricte sur le titre et l'artiste (pas de correspondance floue seule)
                txt_ov = _text_overlap_similarity(
                    tr.artist or tr.album_artist or "",
                    tr.title or "",
                    c.get("artist") or "",
                    c.get("title") or "",
                )
                if txt_ov < req.min_score:
                    continue
                chosen = c
                break

            if not chosen:
                st["skipped"] += 1
                continue

            st["matched"] += 1
            if len(st["results"]) < 150:
                first_line = ((chosen.get("preview") or "").splitlines() or [""])[0].strip()
                st["results"].append({
                    "track_id": tr.id,
                    "title": tr.title,
                    "artist": tr.artist or tr.album_artist,
                    "album": tr.album or "",
                    "provider": chosen.get("provider"),
                    "score": chosen.get("score"),
                    "synced": bool(chosen.get("synced")),
                    "line_count": chosen.get("line_count") or 0,
                    "duration_diff": chosen.get("duration_diff"),
                    "preview_line": first_line,
                })

            if not req.dry_run:
                audio_core.write_lyrics(fp, chosen["lyrics"])
                tr.has_lrc = True
                tr.has_synced_lrc = bool(chosen.get("synced"))
                tr.last_modified = datetime.utcnow()
                touched_files.add(os.path.dirname(fp))
                db.commit()

        if not req.dry_run and st["matched"] > 0:
            app_state.bump_library_version()
            notify_jellyfin_paths_updated(modified_paths=touched_files, db=db)
    finally:
        st["running"] = False
        st["cancel_requested"] = False
        st["current_file"] = "Interrompu" if st.get("stopped") else "Terminé"
        db.close()


@router.post("/tools/auto-tag-fingerprint")
def start_auto_tag_fingerprint(
    payload: AutoTagFingerprintRequest,
    background_tasks: BackgroundTasks,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    if app_state.TASK_STATUS["auto_tag"]["running"]:
        raise HTTPException(status_code=409, detail="Une analyse Auto-Tag est déjà en cours.")
    cfg = get_acoustid_config(db)
    if not cfg["enabled"] or not cfg["has_key"]:
        raise HTTPException(status_code=400, detail="Active d'abord ta clé API AcoustID ci-dessus.")
    background_tasks.add_task(_run_auto_tag_fingerprint_job, payload, cfg["api_key"])
    return {"status": "started", "dry_run": payload.dry_run}


@router.post("/tools/auto-tag-fingerprint/stop")
def stop_auto_tag_fingerprint(user: str = Depends(app_state.verify_token)):
    st = app_state.TASK_STATUS["auto_tag"]
    if st.get("running"):
        st["cancel_requested"] = True
        return {"status": "stopping"}
    return {"status": "idle"}


@router.post("/tools/auto-lrc")
def start_auto_lrc_batch(
    payload: AutoLrcBatchRequest,
    background_tasks: BackgroundTasks,
    user: str = Depends(app_state.verify_token),
):
    if app_state.TASK_STATUS["auto_lrc"]["running"]:
        raise HTTPException(status_code=409, detail="Une recherche Auto-LRC est déjà en cours.")
    background_tasks.add_task(_run_auto_lrc_job, payload)
    return {"status": "started", "dry_run": payload.dry_run}


@router.post("/tools/auto-lrc/stop")
def stop_auto_lrc_batch(user: str = Depends(app_state.verify_token)):
    st = app_state.TASK_STATUS["auto_lrc"]
    if st.get("running"):
        st["cancel_requested"] = True
        return {"status": "stopping"}
    return {"status": "idle"}