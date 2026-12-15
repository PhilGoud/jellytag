import hashlib
import os
import threading
from typing import Optional
from sqlalchemy import text
from sqlalchemy.orm import Session
from .. import audio_core, database, models
from .. import state as app_state
from .search_query import normalize_search_text

_IGNORED_ALBUMS = {
    "album inconnu",
    "inconnu",
    "unknown",
    "<unknown>",
    "<non defini>",
    "tout",
    "ytm-likes",
}


def _dim_area(dim_str: str) -> int:
    if not dim_str:
        return 0
    clean = dim_str.lower().replace("×", "x")
    if "x" not in clean:
        return 0
    try:
        w, h = clean.split("x", 1)
        wi, hi = int(w.strip()), int(h.strip())
        return wi * hi if (wi > 0 and hi > 0) else 0
    except ValueError:
        return 0


def find_best_album_cover_track(
    db: Session,
    album_name: str,
    artist_name: str = "",
    exclude_track_id: int = 0,
    check_disk: bool = False,
) -> Optional[models.TrackCache]:
    """
    Retourne la piste portant la pochette la plus fréquente de l'album
    (regroupement par cover_hash, tri par fréquence puis aire maximale w × h).
    """
    clean_album = audio_core.normalize_album_name(album_name or "")
    norm_album = normalize_search_text(clean_album)
    if not norm_album or norm_album in _IGNORED_ALBUMS:
        return None

    rows = db.query(models.TrackCache).filter(models.TrackCache.has_cover == True).all()
    candidates = [
        t for t in rows
        if t.id != int(exclude_track_id or 0)
        and normalize_search_text(t.album or "") == norm_album
        and (not check_disk or (t.filepath and os.path.exists(t.filepath)))
    ]
    if not candidates:
        return None

    norm_artist = normalize_search_text(artist_name or "")
    if norm_artist and norm_artist != "artiste inconnu":
        artist_matches = [
            t for t in candidates
            if norm_artist in normalize_search_text(f"{t.artist or ''} {t.album_artist or ''}")
        ]
        if artist_matches:
            candidates = artist_matches

    groups: dict[str, dict] = {}
    for t in candidates:
        key = t.cover_hash if (t.cover_hash and t.cover_hash != "none") else f"id_{t.id}"
        area = _dim_area(t.cover_dimensions or "")
        if key not in groups:
            groups[key] = {"count": 1, "area": area, "track": t}
        else:
            groups[key]["count"] += 1
            if area > groups[key]["area"]:
                groups[key]["area"] = area
                groups[key]["track"] = t

    best = max(groups.values(), key=lambda g: (g["count"], g["area"]))
    return best["track"]


# --- GESTION DES PLANCHES D'ATLAS DE POCHETTES ---

ATLAS_SCHEMA_VERSION = "v5"


def atlas_page_filename(page: int, page_version: str) -> str:
    return os.path.join(app_state.COVER_CACHE_DIR, f"atlas2_p{page}_{page_version}.jpg")


def _get_atlas_epoch(db: Session) -> str:
    row = db.query(models.AppSetting).filter_by(key="atlas_epoch").first()
    return (row.value or "1").strip() if row else "1"


def bump_atlas_epoch(db: Session) -> str:
    """Incrémente l'époque d'atlas et purge le cache disque pour forcer la reconstruction complète."""
    row = db.query(models.AppSetting).filter_by(key="atlas_epoch").first()
    cur = int(row.value) if (row and (row.value or "").isdigit()) else 1
    nxt = str(cur + 1)
    if row:
        row.value = nxt
    else:
        db.add(models.AppSetting(key="atlas_epoch", value=nxt))
    db.commit()

    if os.path.isdir(app_state.COVER_CACHE_DIR):
        try:
            for fname in os.listdir(app_state.COVER_CACHE_DIR):
                if fname.startswith(("atlas2_", "thumb_")):
                    try:
                        os.remove(os.path.join(app_state.COVER_CACHE_DIR, fname))
                    except OSError:
                        pass
        except OSError:
            pass
    return nxt


def _find_folder_cover_image(audio_fp: str) -> str:
    """Retourne le chemin d'une image de pochette locale (cover/folder/front) dans le dossier de la piste (insensible à la casse)."""
    if not audio_fp or app_state.is_fixed_library_path(audio_fp):
        return ""
    from ..routers.tracks import _resolve_disk_subpath
    album_dir = _resolve_disk_subpath(os.path.dirname(audio_fp), expect_dir=True)
    if not album_dir or not os.path.isdir(album_dir):
        return ""
    for cand_name in (
        "cover.jpg", "cover.jpeg", "cover.png", "cover.webp",
        "folder.jpg", "folder.jpeg", "folder.png",
        "front.jpg", "front.jpeg", "front.png",
        "album.jpg", "album.png",
    ):
        cand_p = os.path.join(album_dir, cand_name)
        if os.path.isfile(cand_p) and os.path.getsize(cand_p) > 0:
            return cand_p
    return ""


def _cache_thumb_from_bytes(chash: str, raw_bytes: bytes) -> bool:
    """Génère directement thumb_<hash>.jpg dans COVER_CACHE_DIR à partir d'octets image."""
    if not chash or not raw_bytes:
        return False
    try:
        from PIL import Image
        import io
        os.makedirs(app_state.COVER_CACHE_DIR, exist_ok=True)
        thumb_p = os.path.join(app_state.COVER_CACHE_DIR, f"thumb_{chash}.jpg")
        with Image.open(io.BytesIO(raw_bytes)) as im:
            im = im.convert("RGB")
            sz = int(app_state.ATLAS_TILE_SIZE or 80)
            im = im.resize((sz, sz), Image.Resampling.LANCZOS)
            im.save(thumb_p, format="JPEG", quality=84, optimize=True)
        return os.path.isfile(thumb_p) and os.path.getsize(thumb_p) > 0
    except Exception:
        return False


def _resolve_atlas_entries_on_disk(page_entries: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """Vérifie, répare les chemins et pré-extrait les miniatures (tag embarqué, autre piste du même hash ou cover.jpg du dossier)."""
    from ..routers.tracks import heal_track_filepath, is_music_mount_alive

    need_lookup: set[str] = set()
    for chash, spath in page_entries:
        if not chash or chash in ("__blank__", "none"):
            continue
        thumb_p = os.path.join(app_state.COVER_CACHE_DIR, f"thumb_{chash}.jpg")
        if os.path.isfile(thumb_p) and os.path.getsize(thumb_p) > 0:
            continue
        if not spath or not os.path.isfile(spath):
            # Même si le fichier audio a été renommé (ex: 00 - Believer.mp3), récupère cover.jpg du dossier s'il existe
            folder_img_missing = _find_folder_cover_image(spath)
            if folder_img_missing:
                try:
                    with open(folder_img_missing, "rb") as f_img:
                        _cache_thumb_from_bytes(chash, f_img.read())
                except OSError:
                    pass
            need_lookup.add(chash)
            continue
        cov_b, _ = audio_core.extract_cover_bytes(spath)
        if cov_b:
            _cache_thumb_from_bytes(chash, cov_b)
        else:
            # Le fichier sample existe sur disque mais n'a pas d'image embarquée lisible -> fallback dossier / autres pistes
            folder_img = _find_folder_cover_image(spath)
            if folder_img:
                try:
                    audio_core.sync_cover_bidirectional(spath)
                    with open(folder_img, "rb") as f_img:
                        if _cache_thumb_from_bytes(chash, f_img.read()):
                            continue
                except Exception:
                    pass
            need_lookup.add(chash)

    if not need_lookup:
        return page_entries

    resolved_by_hash: dict[str, str] = {}
    db_res = database.SessionLocal()
    try:
        mount_ok = is_music_mount_alive()
        dirty = False
        rows = (
            db_res.query(models.TrackCache)
            .filter(models.TrackCache.cover_hash.in_(list(need_lookup)))
            .all()
        )
        by_hash: dict[str, list[models.TrackCache]] = {}
        for tr in rows:
            if tr.cover_hash:
                by_hash.setdefault(tr.cover_hash, []).append(tr)

        for chash in need_lookup:
            cands = by_hash.get(chash) or []
            found_fp = ""
            for tr in cands:
                fp = heal_track_filepath(db_res, tr)
                if not fp or not os.path.isfile(fp):
                    continue
                cov_b, _ = audio_core.extract_cover_bytes(fp)
                if not cov_b:
                    audio_core.sync_cover_bidirectional(fp)
                    cov_b, _ = audio_core.extract_cover_bytes(fp)
                if not cov_b:
                    folder_img = _find_folder_cover_image(fp)
                    if folder_img:
                        try:
                            with open(folder_img, "rb") as f_img:
                                cov_b = f_img.read()
                        except OSError:
                            cov_b = b""
                if cov_b:
                    _cache_thumb_from_bytes(chash, cov_b)
                    found_fp = fp
                    break

            if found_fp:
                resolved_by_hash[chash] = found_fp
            elif mount_ok and cands:
                # Aucune piste ni aucun cover.jpg du dossier n'a réellement d'image : aligne proprement la BDD
                for tr in cands:
                    fp = heal_track_filepath(db_res, tr)
                    if fp and os.path.isfile(fp):
                        tr.has_cover = False
                        tr.cover_hash = "none"
                        tr.cover_dimensions = ""
                        dirty = True
        if dirty:
            db_res.commit()
            app_state.bump_library_version()
    except Exception as e:
        db_res.rollback()
        print(f"[Atlas] Tile path resolution info: {e}", flush=True)
    finally:
        db_res.close()

    return [
        (chash, resolved_by_hash.get(chash, spath))
        for chash, spath in page_entries
    ]


def _cleanup_stale_atlas_files(page: int, keep_version: str):
    if not os.path.isdir(app_state.COVER_CACHE_DIR):
        return
    prefix = f"atlas2_p{page}_"
    keep_name = f"atlas2_p{page}_{keep_version}.jpg"
    try:
        for fname in os.listdir(app_state.COVER_CACHE_DIR):
            if fname.startswith(prefix) and fname.endswith(".jpg") and fname != keep_name:
                try:
                    os.remove(os.path.join(app_state.COVER_CACHE_DIR, fname))
                except OSError:
                    pass
    except OSError:
        pass


_ATLAS_SLOTS_SYNC_LOCK = threading.Lock()


def sync_atlas_slots(db: Session) -> dict[int, tuple[str, list[tuple[str, str]]]]:
    """
    Synchronise la table persistante cover_atlas_slots avec les pochettes actives.
    Chaque cover_hash conserve un emplacement fixe (page, col, row) et chaque page a sa propre version.
    """
    with _ATLAS_SLOTS_SYNC_LOCK:
        return _sync_atlas_slots_locked(db)


def _sync_atlas_slots_locked(db: Session) -> dict[int, tuple[str, list[tuple[str, str]]]]:
    active_rows = db.execute(text("""
        SELECT cover_hash, min(filepath) AS sample_path
        FROM tracks
        WHERE has_cover = true
          AND cover_hash IS NOT NULL
          AND cover_hash <> ''
          AND cover_hash <> 'none'
        GROUP BY cover_hash
    """)).fetchall()
    active_samples = {r[0]: r[1] for r in active_rows if r[0]}

    slot_rows = db.execute(
        text("SELECT slot_index, cover_hash FROM cover_atlas_slots ORDER BY slot_index ASC")
    ).fetchall()

    used_slots: dict[int, str] = {}
    hash_to_slot: dict[str, int] = {}
    stale_slots: list[int] = []

    for s_idx, chash in slot_rows:
        if chash in active_samples:
            used_slots[int(s_idx)] = chash
            hash_to_slot[chash] = int(s_idx)
        else:
            stale_slots.append(int(s_idx))

    if stale_slots:
        db.execute(
            text("DELETE FROM cover_atlas_slots WHERE slot_index = ANY(:idxs)"),
            {"idxs": stale_slots},
        )

    missing_hashes = sorted(h for h in active_samples if h not in hash_to_slot)
    if missing_hashes:
        next_candidate = 0
        for chash in missing_hashes:
            while next_candidate in used_slots:
                next_candidate += 1
            used_slots[next_candidate] = chash
            hash_to_slot[chash] = next_candidate
            db.execute(
                text("INSERT INTO cover_atlas_slots (slot_index, cover_hash) VALUES (:s, :h) ON CONFLICT DO NOTHING"),
                {"s": next_candidate, "h": chash},
            )
            next_candidate += 1

    if stale_slots or missing_hashes:
        db.commit()

    if not used_slots:
        return {}

    atlas_epoch = _get_atlas_epoch(db)
    max_slot = max(used_slots.keys())
    total_pages = (max_slot // app_state.ATLAS_PAGE_CAPACITY) + 1
    pages_data: dict[int, tuple[str, list[tuple[str, str]]]] = {}

    for page in range(total_pages):
        start_slot = page * app_state.ATLAS_PAGE_CAPACITY
        page_entries: list[tuple[str, str]] = []
        sig_parts: list[str] = []
        for offset in range(app_state.ATLAS_PAGE_CAPACITY):
            s_idx = start_slot + offset
            chash = used_slots.get(s_idx)
            if chash:
                page_entries.append((chash, active_samples.get(chash, "")))
                sig_parts.append(f"{offset}:{chash}")
            else:
                page_entries.append(("__blank__", ""))
                sig_parts.append(f"{offset}:_")
        if any(e[0] != "__blank__" for e in page_entries):
            raw_sig = f"{ATLAS_SCHEMA_VERSION}:{atlas_epoch}|" + "|".join(sig_parts)
            page_ver = hashlib.md5(raw_sig.encode()).hexdigest()[:12]
            pages_data[page] = (page_ver, page_entries)

    return pages_data


def ensure_single_atlas_page_built(
    page: int,
    page_ver: str,
    page_entries: list[tuple[str, str]],
    wait_timeout: float = 12.0,
) -> bool:
    """Construit uniquement la planche `page` si absente, en mutualisant les appels concurrents."""
    os.makedirs(app_state.COVER_CACHE_DIR, exist_ok=True)
    atlas_path = atlas_page_filename(page, page_ver)
    if os.path.exists(atlas_path):
        return True

    build_key = f"{page}:{page_ver}"
    with app_state.ATLAS_EVENTS_LOCK:
        existing_evt = app_state.ATLAS_BUILDING_EVENTS.get(build_key)
        if existing_evt is not None:
            is_owner = False
            evt = existing_evt
        else:
            evt = threading.Event()
            app_state.ATLAS_BUILDING_EVENTS[build_key] = evt
            is_owner = True

    if not is_owner:
        evt.wait(timeout=wait_timeout)
        return os.path.exists(atlas_path)

    try:
        with app_state.THUMB_SEMAPHORE:
            if not os.path.exists(atlas_path):
                resolved_entries = _resolve_atlas_entries_on_disk(page_entries)
                ok = audio_core.build_cover_atlas_page(
                    resolved_entries,
                    app_state.COVER_CACHE_DIR,
                    atlas_path,
                    cols=app_state.ATLAS_COLS,
                    rows=app_state.ATLAS_ROWS,
                    tile_size=app_state.ATLAS_TILE_SIZE,
                )
                if ok:
                    _cleanup_stale_atlas_files(page, page_ver)
        return os.path.exists(atlas_path)
    finally:
        evt.set()
        with app_state.ATLAS_EVENTS_LOCK:
            app_state.ATLAS_BUILDING_EVENTS.pop(build_key, None)


def reconcile_missing_thumbs_before_sync(db: Session, on_step=None):
    """
    Pré-extrait les miniatures manquantes et aligne immédiatement cover_hash en base AVANT sync_atlas_slots,
    pour que la signature MD5 (page_ver) de chaque planche ne change jamais après sa génération.
    """
    from ..routers.tracks import heal_track_filepath, is_music_mount_alive

    active_rows = db.execute(text("""
        SELECT DISTINCT cover_hash
        FROM tracks
        WHERE has_cover = true
          AND cover_hash IS NOT NULL
          AND cover_hash <> ''
          AND cover_hash <> 'none'
    """)).fetchall()
    hashes_missing_thumb = []
    for (chash,) in active_rows:
        if not chash:
            continue
        tp = os.path.join(app_state.COVER_CACHE_DIR, f"thumb_{chash}.jpg")
        if not (os.path.isfile(tp) and os.path.getsize(tp) > 0):
            hashes_missing_thumb.append(chash)

    if not hashes_missing_thumb:
        return

    mount_ok = is_music_mount_alive()
    rows = (
        db.query(models.TrackCache)
        .filter(models.TrackCache.cover_hash.in_(hashes_missing_thumb))
        .all()
    )
    by_hash: dict[str, list[models.TrackCache]] = {}
    for tr in rows:
        if tr.cover_hash:
            by_hash.setdefault(tr.cover_hash, []).append(tr)

    total_m = len(hashes_missing_thumb)
    dirty = False
    for idx_h, chash in enumerate(hashes_missing_thumb, 1):
        if callable(on_step) and (idx_h == 1 or idx_h == total_m or idx_h % 40 == 0):
            on_step(idx_h, total_m)
        cands = by_hash.get(chash) or []
        cov_bytes = None
        for tr in cands:
            fp = heal_track_filepath(db, tr)
            if not fp or not os.path.isfile(fp):
                continue
            cov_bytes, _ = audio_core.extract_cover_bytes(fp)
            if not cov_bytes:
                folder_img = _find_folder_cover_image(fp)
                if folder_img:
                    try:
                        with open(folder_img, "rb") as f_img:
                            cov_bytes = f_img.read()
                    except OSError:
                        cov_bytes = None
            if cov_bytes:
                break

        if cov_bytes:
            real_hash = hashlib.md5(cov_bytes).hexdigest()
            _cache_thumb_from_bytes(real_hash, cov_bytes)
            if real_hash != chash:
                _cache_thumb_from_bytes(chash, cov_bytes)
                for tr in cands:
                    tr.cover_hash = real_hash
                    dirty = True
        elif mount_ok and cands:
            for tr in cands:
                fp = heal_track_filepath(db, tr)
                if fp and os.path.isfile(fp):
                    tr.has_cover = False
                    tr.cover_hash = "none"
                    tr.cover_dimensions = ""
                    dirty = True

    if dirty:
        db.commit()
        app_state.bump_library_version()


def prebuild_atlas_pages_background(strict: bool = False, on_progress=None, on_thumb_progress=None):
    """Construit toutes les planches d'atlas manquantes de façon atomique (sans double passe)."""
    with app_state.ATLAS_PREBUILD_LOCK:
        if app_state.ATLAS_PREBUILD_RUNNING and not strict:
            return
        app_state.ATLAS_PREBUILD_RUNNING = True

    db_bg = database.SessionLocal()
    try:
        os.makedirs(app_state.COVER_CACHE_DIR, exist_ok=True)
        reconcile_missing_thumbs_before_sync(db_bg, on_step=on_thumb_progress)
        pages_data = sync_atlas_slots(db_bg)
        if not pages_data:
            print("[Atlas] No covers to assemble.", flush=True)
            return
        sorted_pages = sorted(pages_data.keys())
        total = len(sorted_pages)
        for idx_p, page in enumerate(sorted_pages, 1):
            if callable(on_progress):
                on_progress(idx_p, total)
            page_ver, page_entries = pages_data[page]
            atlas_path = atlas_page_filename(page, page_ver)
            if os.path.exists(atlas_path):
                continue
            print(f"[Atlas] Building sheet {idx_p}/{total}...", flush=True)
            ok = ensure_single_atlas_page_built(page, page_ver, page_entries, wait_timeout=120.0)
            if not ok or not os.path.exists(atlas_path):
                raise RuntimeError(f"Échec de génération de la planche d'atlas {idx_p}/{total}")
        print(f"[Atlas] {total} {'sheet' if total == 1 else 'sheets'} ready.", flush=True)
    except Exception as e:
        print(f"[Atlas] Atlas generation error: {e}", flush=True)
        if strict:
            raise
    finally:
        db_bg.close()
        with app_state.ATLAS_PREBUILD_LOCK:
            app_state.ATLAS_PREBUILD_RUNNING = False


def trigger_atlas_prebuild_async():
    with app_state.ATLAS_PREBUILD_LOCK:
        if app_state.ATLAS_PREBUILD_RUNNING:
            return
    threading.Thread(target=prebuild_atlas_pages_background, kwargs={"strict": False}, daemon=True).start()


def update_atlas_for_track_cover_change(db: Session, old_hash: str, new_hash: str):
    """Met à jour l'emplacement concerné et reconstruit toute planche dont la version a changé."""
    clean_old = (old_hash or "").strip()
    clean_new = (new_hash or "").strip()

    if clean_old != clean_new and clean_new and clean_new != "none":
        existing_new = db.execute(
            text("SELECT slot_index FROM cover_atlas_slots WHERE cover_hash = :h"),
            {"h": clean_new},
        ).fetchone()
        if existing_new is None:
            target_slot: int | None = None
            if clean_old and clean_old != "none":
                still_used = db.execute(
                    text("SELECT 1 FROM tracks WHERE cover_hash = :h LIMIT 1"),
                    {"h": clean_old},
                ).fetchone()
                if not still_used:
                    old_row = db.execute(
                        text("SELECT slot_index FROM cover_atlas_slots WHERE cover_hash = :h"),
                        {"h": clean_old},
                    ).fetchone()
                    if old_row is not None:
                        target_slot = int(old_row[0])
                        db.execute(
                            text("UPDATE cover_atlas_slots SET cover_hash = :new_h WHERE slot_index = :s"),
                            {"new_h": clean_new, "s": target_slot},
                        )
                        db.commit()

            if target_slot is None:
                used_rows = db.execute(
                    text("SELECT slot_index FROM cover_atlas_slots ORDER BY slot_index ASC")
                ).fetchall()
                used_set = {int(r[0]) for r in used_rows}
                candidate = 0
                while candidate in used_set:
                    candidate += 1
                db.execute(
                    text("INSERT INTO cover_atlas_slots (slot_index, cover_hash) VALUES (:s, :h)"),
                    {"s": candidate, "h": clean_new},
                )
                db.commit()

    pages_data = sync_atlas_slots(db)
    for page, (page_ver, page_entries) in sorted(pages_data.items()):
        if not os.path.exists(atlas_page_filename(page, page_ver)):
            ensure_single_atlas_page_built(page, page_ver, page_entries, wait_timeout=15.0)