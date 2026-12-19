import locale
import os
import re
import time
import unicodedata
from functools import cmp_to_key
from sqlalchemy import text
from sqlalchemy.orm import Session
from .. import audio_core, models
from .. import state as app_state
from .search_query import matches_all_search_tokens, normalize_search_text, parse_library_search_query

IGNORED_ALBUM_NAMES_SET = {
    "album inconnu",
    "inconnu",
    "unknown",
    "<unknown>",
    "<non defini>",
    "tout",
    "ytm-likes",
    "musictube",
}
UNKNOWN_ARTIST_NAMES_SET = {
    "artiste inconnu",
    "inconnu",
    "unknown",
    "unknown artist",
    "various artists",
    "multi artistes",
}
MISSING_GENRE_VALUES_SET = {
    "inconnu",
    "genre inconnu",
    "unknown",
    "<unknown>",
    "unknown genre",
    "n/a",
}

LOSSLESS_FORMATS = {"FLAC", "WAV", "ALAC"}
MODERN_LOSSY_FORMATS = {"AAC", "OPUS", "OGG"}

try:
    locale.setlocale(locale.LC_COLLATE, "fr_FR.UTF-8")
except locale.Error:
    try:
        locale.setlocale(locale.LC_COLLATE, "")
    except locale.Error:
        pass


def _nat_key(val: str | None) -> str:
    s = (val or "").strip().lower()
    if not s:
        return ""
    try:
        return locale.strxfrm(s)
    except Exception:
        return s


def _compare_fr_natural(a: str, b: str) -> int:
    sa = (a or "").strip()
    sb = (b or "").strip()
    if sa == sb:
        return 0
    ka = _nat_key(sa)
    kb = _nat_key(sb)
    return -1 if ka < kb else (1 if ka > kb else 0)


def parse_track_num_int(val: str | int | None) -> int | None:
    if val is None:
        return None
    digits = "".join(ch for ch in str(val) if ch.isdigit())
    if not digits:
        return None
    num = int(digits)
    return num if num > 0 else None


def parse_cover_min_dim(track: dict) -> int:
    if not track.get("has_cover"):
        return -1
    stored = int(track.get("cover_min_dim") or 0)
    if stored > 0:
        return stored
    dim_str = str(track.get("cover_dimensions") or "").lower().replace("×", "x")
    parts = [int(p) for p in dim_str.split("x") if p.strip().isdigit() and int(p.strip()) > 0]
    if len(parts) < 2:
        return 0
    return min(parts[0], parts[1])


def is_low_quality_cover_dict(track: dict) -> bool:
    if not track.get("has_cover"):
        return False
    if "is_low_cover" in track and track["is_low_cover"] is not None:
        return bool(track["is_low_cover"])
    dim_str = str(track.get("cover_dimensions") or "").lower().replace("×", "x")
    parts = [int(p) for p in dim_str.split("x") if p.strip().isdigit() and int(p.strip()) > 0]
    if len(parts) < 2:
        return False
    w, h = parts[0], parts[1]
    min_dim = min(w, h)
    max_dim = max(w, h)
    non_square = (max_dim / min_dim) > 1.10 if min_dim > 0 else False
    return min_dim < 400 or non_square


def compute_quality_tier(bitrate: int | float | None, codec: str | None = None) -> str:
    fmt = (codec or "").strip().upper()
    if fmt in LOSSLESS_FORMATS:
        return "high"
    try:
        br = int(bitrate or 0)
    except (ValueError, TypeError):
        br = 0
    if br <= 0:
        return "low"
    if fmt in MODERN_LOSSY_FORMATS:
        if br < 96:
            return "low"
        return "medium" if br < 192 else "high"
    if br <= 128:
        return "low"
    return "medium" if br < 256 else "high"


def is_low_quality_bitrate_dict(track: dict) -> bool:
    tier = track.get("quality_tier") or compute_quality_tier(track.get("bitrate"), track.get("codec"))
    return tier == "low"


def is_known_album_name(val: str | None) -> bool:
    raw = (val or "").strip()
    if not raw:
        return False
    return normalize_search_text(raw) not in IGNORED_ALBUM_NAMES_SET


def is_known_artist_name(val: str | None) -> bool:
    raw = (val or "").strip()
    if not raw:
        return False
    norm = normalize_search_text(raw)
    return bool(norm and norm not in UNKNOWN_ARTIST_NAMES_SET)


def track_matches_kpi(track: dict, missing_filter: str) -> bool:
    mf = (missing_filter or "all").strip()
    if mf == "missing_title":
        return not (track.get("title") or "").strip()
    if mf == "missing_artist":
        art = (track.get("artist") or "").strip().lower()
        return not art or art == "artiste inconnu"
    if mf == "missing_album":
        alb = (track.get("album") or "").strip().lower()
        return not alb or alb == "album inconnu"
    if mf == "missing_year":
        yr = (track.get("year") or "").strip()
        return not yr or yr == "0000"
    if mf == "missing_genre":
        gn = (track.get("genre") or "").strip().lower()
        return not gn or gn in MISSING_GENRE_VALUES_SET
    if mf == "missing_cover":
        return not bool(track.get("has_cover"))
    if mf == "low_cover":
        return is_low_quality_cover_dict(track)
    if mf == "low_quality":
        return is_low_quality_bitrate_dict(track)
    if mf == "missing_lrc":
        return not bool(track.get("has_lrc"))
    return True


import threading

_LAST_LRC_RECONCILE_TS: float = 0.0
_LRC_RECONCILE_RUNNING: bool = False
_LRC_RECONCILE_LOCK = threading.Lock()
_ALBUM_DIR_MTIME_CACHE: dict[str, float] = {}

_CATALOG_SNAPSHOT_LOCK = threading.Lock()
_CATALOG_SNAPSHOT_CACHE: dict | None = None


def _schedule_background_lrc_reconcile() -> None:
    """Exécute la vérification disque des .lrc en arrière-plan (max 1 fois / 45s) sans jamais bloquer l'UI."""
    global _LAST_LRC_RECONCILE_TS, _LRC_RECONCILE_RUNNING
    now = time.monotonic()
    with _LRC_RECONCILE_LOCK:
        if _LRC_RECONCILE_RUNNING:
            return
        if _LAST_LRC_RECONCILE_TS > 0 and (now - _LAST_LRC_RECONCILE_TS) < 45.0:
            return
        _LAST_LRC_RECONCILE_TS = now
        _LRC_RECONCILE_RUNNING = True

    def _bg_worker():
        global _LRC_RECONCILE_RUNNING
        from .. import database
        db_bg = database.SessionLocal()
        try:
            rows = db_bg.query(models.TrackCache).all()
            _reconcile_disk_lrc_flags(db_bg, rows)
        except Exception:
            db_bg.rollback()
        finally:
            db_bg.close()
            with _LRC_RECONCILE_LOCK:
                _LRC_RECONCILE_RUNNING = False

    threading.Thread(target=_bg_worker, daemon=True).start()


def _reconcile_disk_lrc_flags(db: Session, db_tracks: list[models.TrackCache]) -> None:
    """Détecte automatiquement les .lrc ajoutés ou modifiés sur disque (ex: par Jellyfin) via le mtime des dossiers."""

    by_dir: dict[str, list[models.TrackCache]] = {}
    for t in db_tracks:
        if t.filepath:
            by_dir.setdefault(os.path.dirname(t.filepath), []).append(t)

    from ..routers.tracks import heal_track_filepath, is_music_mount_alive

    mount_ok = is_music_mount_alive()
    pruned_ids: set[int] = set()
    dirty = False
    for album_dir, tracks_in_dir in by_dir.items():
        if not album_dir:
            continue
        if not os.path.isdir(album_dir):
            if mount_ok:
                for t in tracks_in_dir:
                    if not heal_track_filepath(db, t):
                        pruned_ids.add(t.id)
                        db.query(models.TrackFingerprint).filter_by(track_id=t.id).delete(synchronize_session=False)
                        db.delete(t)
                        dirty = True
                    else:
                        dirty = True
            _ALBUM_DIR_MTIME_CACHE.pop(album_dir, None)
            continue
        try:
            dir_mtime = os.stat(album_dir).st_mtime
        except OSError:
            continue

        cached_mtime = _ALBUM_DIR_MTIME_CACHE.get(album_dir)
        if cached_mtime is not None and cached_mtime == dir_mtime:
            continue
        _ALBUM_DIR_MTIME_CACHE[album_dir] = dir_mtime

        if mount_ok:
            for t in list(tracks_in_dir):
                if not os.path.isfile(t.filepath):
                    if not heal_track_filepath(db, t):
                        pruned_ids.add(t.id)
                        tracks_in_dir.remove(t)
                        db.query(models.TrackFingerprint).filter_by(track_id=t.id).delete(synchronize_session=False)
                        db.delete(t)
                        dirty = True
                    else:
                        dirty = True

        from .. import state as _app_state_cat
        if _app_state_cat.is_fixed_library_path(album_dir):
            continue

        try:
            entries = os.listdir(album_dir)
        except OSError:
            continue

        lrc_by_stem: dict[str, str] = {}
        for fname in entries:
            if fname.lower().endswith(".lrc"):
                stem = os.path.splitext(fname)[0]
                norm_key = unicodedata.normalize("NFC", stem).casefold()
                cand_p = os.path.join(album_dir, fname)
                if os.path.isfile(cand_p):
                    lrc_by_stem[norm_key] = cand_p

        for t in tracks_in_dir:
            t_stem = os.path.splitext(t.filename or os.path.basename(t.filepath))[0]
            t_key = unicodedata.normalize("NFC", t_stem).casefold()
            lrc_path = lrc_by_stem.get(t_key)
            if lrc_path:
                try:
                    with open(lrc_path, "rb") as lf:
                        raw = lf.read()
                    try:
                        txt = raw.decode("utf-8-sig").strip()
                    except UnicodeDecodeError:
                        txt = raw.decode("latin-1", errors="replace").strip()
                except OSError:
                    txt = ""
                if txt:
                    is_sync = audio_core.is_synced_lyrics(txt)
                    if not bool(t.has_lrc) or bool(t.has_synced_lrc) != is_sync:
                        t.has_lrc = True
                        t.has_synced_lrc = is_sync
                        dirty = True

    if dirty:
        try:
            db.commit()
            if pruned_ids:
                db_tracks[:] = [t for t in db_tracks if t.id not in pruned_ids]
                app_state.bump_library_version()
        except Exception:
            db.rollback()


def serialize_track_row(t: models.TrackCache) -> dict:
    return {
        "id": t.id,
        "filepath": t.filepath or "",
        "filename": t.filename or "",
        "title": t.title or "",
        "subtitle": t.subtitle or "",
        "artist": t.artist or "",
        "album_artist": t.album_artist or "",
        "album": t.album or "",
        "track_number": t.track_number or "",
        "year": t.year or "",
        "genre": t.genre or "",
        "bitrate": int(t.bitrate or 0),
        "duration": float(t.duration or 0.0),
        "file_size": int(t.file_size or 0),
        "codec": getattr(t, "codec", "") or "",
        "quality_tier": getattr(t, "quality_tier", "") or "",
        "has_cover": bool(t.has_cover),
        "cover_hash": t.cover_hash or "",
        "cover_dimensions": t.cover_dimensions or "",
        "cover_min_dim": int(getattr(t, "cover_min_dim", 0) or 0),
        "is_low_cover": bool(getattr(t, "is_low_cover", False)),
        "has_nfo": bool(t.has_nfo),
        "has_lrc": bool(getattr(t, "has_lrc", False)),
        "has_synced_lrc": bool(getattr(t, "has_synced_lrc", False)),
        "last_modified": t.last_modified.isoformat() if t.last_modified else "",
        "last_modified_ts": t.last_modified.timestamp() if t.last_modified else 0.0,
    }


def _build_group_bitrate_summary(tracks: list[dict]) -> dict:
    if not tracks:
        return {
            "min_bitrate": 0,
            "max_bitrate": 0,
            "avg_bitrate": 0,
            "tier": "high",
            "formats": [],
            "label": "",
            "title": "",
        }

    rates = [max(0, round(float(t.get("bitrate") or 0))) for t in tracks]
    tiers = [t.get("quality_tier") or compute_quality_tier(t.get("bitrate"), t.get("codec")) for t in tracks]
    formats: list[str] = []
    seen_fmt: set[str] = set()
    for t in tracks:
        fmt = (t.get("codec") or "").strip().upper()
        if fmt and fmt not in seen_fmt:
            seen_fmt.add(fmt)
            formats.append(fmt)

    min_br = min(rates)
    max_br = max(rates)
    avg_br = round(sum(rates) / len(rates))

    if "low" in tiers:
        tier = "low"
    elif "medium" in tiers:
        tier = "medium"
    else:
        tier = "high"

    fmt_suffix = f" {formats[0]}" if len(formats) == 1 else ""
    fmt_title = f" ({', '.join(formats)})" if formats else ""
    if min_br == max_br:
        label = f"{avg_br}k{fmt_suffix}"
        title = f"Débit audio : {avg_br} kbps{fmt_title}"
    else:
        label = f"{min_br}–{max_br}k{fmt_suffix}"
        title = f"Débit audio : min {min_br} kbps / moy {avg_br} kbps / max {max_br} kbps{fmt_title}"

    return {
        "min_bitrate": min_br,
        "max_bitrate": max_br,
        "avg_bitrate": avg_br,
        "tier": tier,
        "formats": formats,
        "label": label,
        "title": title,
    }


def _sort_tracks(tracks: list[dict], sort_field: str, sort_dir: str) -> list[dict]:
    if len(tracks) <= 1:
        return tracks
    is_desc = (sort_dir or "asc").lower() == "desc"
    field = (sort_field or "artist").strip()

    def _track_sort_key(t: dict):
        fb_title = t.get("_k_title") or t.get("_k_filename") or ""
        tid = int(t.get("id") or 0)

        if field == "title":
            k = t.get("_k_title") or ""
            return (1, "", fb_title, tid) if not k else (0, k, fb_title, tid)
        if field == "artist":
            k_art = t.get("_k_artist") or ""
            k_alb = t.get("_k_album") or ""
            tnum = t.get("_k_tnum") if t.get("_k_tnum") is not None else 9999
            return (1, "", k_alb, tnum, fb_title, tid) if not k_art else (0, k_art, k_alb, tnum, fb_title, tid)
        if field == "album":
            k_alb = t.get("_k_album") or ""
            tnum = t.get("_k_tnum") if t.get("_k_tnum") is not None else 9999
            return (1, "", tnum, fb_title, tid) if not k_alb else (0, k_alb, tnum, fb_title, tid)
        if field == "track_number":
            tnum = t.get("_k_tnum")
            return (1, 0, fb_title, tid) if tnum is None else (0, tnum, fb_title, tid)
        if field == "bpm":
            bpm_val = int(t.get("bpm") or 0)
            return (1, 0, fb_title, tid) if bpm_val <= 0 else (0, bpm_val, fb_title, tid)
        if field == "year":
            yr = t.get("_k_year")
            return (1, 0, fb_title, tid) if yr is None else (0, yr, fb_title, tid)
        if field == "duration":
            dur = float(t.get("duration") or 0.0)
            return (1, 0.0, fb_title, tid) if dur <= 0 else (0, dur, fb_title, tid)
        if field == "cover_dim":
            cd = t.get("_k_cover_dim")
            return (1, 0, fb_title, tid) if (cd is None or cd < 0) else (0, cd, fb_title, tid)
        if field == "cover":
            cov_rank = ((t.get("_k_cover_dim") or 1) if t.get("has_cover") else 0)
            return (0, cov_rank, fb_title, tid)
        if field == "bitrate":
            br = int(t.get("bitrate") or 0)
            return (1, 0, fb_title, tid) if br <= 0 else (0, br, fb_title, tid)
        if field == "lyrics":
            lr = 2 if t.get("has_synced_lrc") else (1 if t.get("has_lrc") else 0)
            return (0, lr, fb_title, tid)
        if field == "last_modified":
            ts = float(t.get("last_modified_ts") or 0.0)
            return (1, 0.0, fb_title, tid) if ts <= 0 else (0, ts, fb_title, tid)

        return (0, fb_title, tid)

    if not is_desc:
        return sorted(tracks, key=_track_sort_key)

    # En tri descendant, les valeurs vides (marqueur 1) restent toujours en fin de liste
    non_empty = []
    empty = []
    for t in tracks:
        k = _track_sort_key(t)
        if k[0] == 1:
            empty.append(t)
        else:
            non_empty.append(t)
    non_empty.sort(key=_track_sort_key, reverse=True)
    empty.sort(key=lambda t: (t.get("_k_title") or t.get("_k_filename") or "", int(t.get("id") or 0)))
    return non_empty + empty


def _get_artist_photo_presence_map(db: Session) -> dict[str, bool]:
    """Lit la présence des photos d'artistes depuis le cache mémoire global (alimenté une seule fois)."""
    from ..routers.artists import warm_artist_photos_cache
    cached = warm_artist_photos_cache(db)
    return {k: bool(v and v.get("has_photo")) for k, v in cached.items()}


def _get_versioned_catalog_snapshot(db: Session, library_id: int | None = None) -> dict:
    global _CATALOG_SNAPSHOT_CACHE
    cur_ver = app_state.LIBRARY_VERSION
    lib_key = int(library_id) if library_id else 0
    with _CATALOG_SNAPSHOT_LOCK:
        if _CATALOG_SNAPSHOT_CACHE is not None and _CATALOG_SNAPSHOT_CACHE.get("version") == cur_ver and lib_key in _CATALOG_SNAPSHOT_CACHE.get("by_lib", {}):
            return _CATALOG_SNAPSHOT_CACHE["by_lib"][lib_key]

    sql_q = """
        SELECT
            id, library_id, filepath, filename, title, subtitle, artist, album_artist, album,
            track_number, year, genre, bitrate, duration, file_size,
            codec, quality_tier, has_cover, cover_hash, cover_dimensions,
            cover_min_dim, is_low_cover, has_nfo, has_lrc, has_synced_lrc,
            last_modified
        FROM tracks
    """ + (" WHERE library_id = :lib_id" if lib_key > 0 else "") + " ORDER BY artist, album, NULLIF(regexp_replace(split_part(coalesce(track_number, ''), '/', 1), '[^0-9]', '', 'g'), '')::int NULLS LAST, track_number, id"
    raw_rows = db.execute(text(sql_q), {"lib_id": lib_key} if lib_key > 0 else {}).mappings().all()

    all_rows = []
    kpi_counts = {
        "total": 0,
        "missing_title": 0,
        "missing_artist": 0,
        "missing_album": 0,
        "missing_year": 0,
        "missing_genre": 0,
        "missing_cover": 0,
        "low_cover": 0,
        "low_quality": 0,
        "missing_lrc": 0,
    }

    for r in raw_rows:
        title_s = r["title"] or ""
        subtitle_s = r["subtitle"] or ""
        artist_s = r["artist"] or ""
        album_s = r["album"] or ""
        filename_s = r["filename"] or ""
        year_s = (r["year"] or "").strip()
        genre_s = (r["genre"] or "").strip()
        has_cov = bool(r["has_cover"])
        is_low_cov = bool(r["is_low_cover"])
        q_tier = r["quality_tier"] or ""
        has_lrc_b = bool(r["has_lrc"])

        yr_int = int(year_s) if re.fullmatch(r"\d{4}", year_s) and year_s != "0000" else None
        row_dict = {
            "id": r["id"],
            "filepath": r["filepath"] or "",
            "filename": filename_s,
            "title": title_s,
            "subtitle": subtitle_s,
            "artist": artist_s,
            "album_artist": r["album_artist"] or "",
            "album": album_s,
            "track_number": r["track_number"] or "",
            "year": r["year"] or "",
            "genre": r["genre"] or "",
            "bitrate": int(r["bitrate"] or 0),
            "duration": float(r["duration"] or 0.0),
            "file_size": int(r["file_size"] or 0),
            "codec": r["codec"] or "",
            "quality_tier": q_tier,
            "has_cover": has_cov,
            "cover_hash": r["cover_hash"] or "",
            "cover_dimensions": r["cover_dimensions"] or "",
            "cover_min_dim": int(r["cover_min_dim"] or 0),
            "is_low_cover": is_low_cov,
            "has_nfo": bool(r["has_nfo"]),
            "has_lrc": has_lrc_b,
            "has_synced_lrc": bool(r["has_synced_lrc"]),
            "last_modified": r["last_modified"].isoformat() if r["last_modified"] else "",
            "last_modified_ts": r["last_modified"].timestamp() if r["last_modified"] else 0.0,
            "_k_title": _nat_key(title_s),
            "_k_filename": _nat_key(filename_s),
            "_k_artist": _nat_key(artist_s),
            "_k_album": _nat_key(album_s),
            "_k_tnum": parse_track_num_int(r["track_number"]),
            "_k_year": yr_int,
            "_k_cover_dim": parse_cover_min_dim({"has_cover": has_cov, "cover_min_dim": r["cover_min_dim"], "cover_dimensions": r["cover_dimensions"]}),
        }
        all_rows.append(row_dict)

        kpi_counts["total"] += 1
        if not title_s.strip():
            kpi_counts["missing_title"] += 1
        art_low = artist_s.strip().lower()
        if not art_low or art_low == "artiste inconnu":
            kpi_counts["missing_artist"] += 1
        alb_low = album_s.strip().lower()
        if not alb_low or alb_low == "album inconnu":
            kpi_counts["missing_album"] += 1
        if not year_s or year_s == "0000":
            kpi_counts["missing_year"] += 1
        gn_low = genre_s.lower()
        if not gn_low or gn_low in MISSING_GENRE_VALUES_SET:
            kpi_counts["missing_genre"] += 1
        if not has_cov:
            kpi_counts["missing_cover"] += 1
        if is_low_cov:
            kpi_counts["low_cover"] += 1
        if (q_tier or compute_quality_tier(row_dict["bitrate"], row_dict["codec"])) == "low":
            kpi_counts["low_quality"] += 1
        if not has_lrc_b:
            kpi_counts["missing_lrc"] += 1

    albums_map: dict[str, dict] = {}
    artist_album_index: dict[str, str] = {}
    dir_album_index: dict[str, str] = {}
    group_key_by_track_id: dict[int, str] = {}

    for t in all_rows:
        raw_album = (t.get("album") or "").strip()
        if not is_known_album_name(raw_album):
            continue
        norm_album = normalize_search_text(raw_album)
        raw_album_artist = (t.get("album_artist") or "").strip()
        raw_track_artist = (t.get("artist") or "").strip()
        display_artist = raw_album_artist or raw_track_artist or "Artiste Inconnu"
        norm_track_artist = normalize_search_text(raw_track_artist)
        is_known_track_art = bool(norm_track_artist and norm_track_artist not in ("artiste inconnu", "inconnu"))

        filepath = t.get("filepath") or ""
        album_dir = filepath.rsplit("/", 1)[0] if "/" in filepath else os.path.dirname(filepath)
        dir_segments = [seg for seg in album_dir.split("/") if seg]
        norm_dir = normalize_search_text(album_dir) if len(dir_segments) >= 3 else ""

        artist_lookup_key = f"{norm_track_artist}|||{norm_album}" if is_known_track_art else ""
        dir_lookup_key = f"{norm_dir}|||{norm_album}" if norm_dir else ""

        group_key = (
            (artist_lookup_key and artist_album_index.get(artist_lookup_key))
            or (dir_lookup_key and dir_album_index.get(dir_lookup_key))
        )
        if not group_key:
            group_key = dir_lookup_key or artist_lookup_key or f"{normalize_search_text(display_artist)}|||{norm_album}"
        if artist_lookup_key and artist_lookup_key not in artist_album_index:
            artist_album_index[artist_lookup_key] = group_key
        if dir_lookup_key and dir_lookup_key not in dir_album_index:
            dir_album_index[dir_lookup_key] = group_key

        group_key_by_track_id[int(t["id"])] = group_key

        if group_key not in albums_map:
            albums_map[group_key] = {
                "groupKey": group_key,
                "artist": display_artist,
                "album": raw_album,
                "_k_album": _nat_key(raw_album),
                "_k_artist": _nat_key(display_artist),
                "tracks": [],
                "sampleId": t["id"],
                "sampleCoverHash": "",
                "hasCover": False,
                "coverHashes": set(),
                "albumArtists": set(),
            }
        grp = albums_map[group_key]
        grp["tracks"].append(t)
        if raw_album_artist:
            grp["albumArtists"].add(raw_album_artist)
        if t.get("has_cover"):
            if not grp["hasCover"]:
                grp["hasCover"] = True
                grp["sampleId"] = t["id"]
                grp["sampleCoverHash"] = t.get("cover_hash") or ""
            grp["coverHashes"].add(t.get("cover_hash") or f"id_{t['id']}")

    snap = {
        "version": cur_ver,
        "all_rows": all_rows,
        "albums_map": albums_map,
        "group_key_by_track_id": group_key_by_track_id,
        "kpi_counts": kpi_counts,
    }
    with _CATALOG_SNAPSHOT_LOCK:
        if app_state.LIBRARY_VERSION == cur_ver:
            if _CATALOG_SNAPSHOT_CACHE is None or _CATALOG_SNAPSHOT_CACHE.get("version") != cur_ver:
                _CATALOG_SNAPSHOT_CACHE = {"version": cur_ver, "by_lib": {}}
            _CATALOG_SNAPSHOT_CACHE["by_lib"][lib_key] = snap
    return snap


def get_cached_kpi_stats(db: Session, library_id: int | None = None) -> dict:
    return _get_versioned_catalog_snapshot(db, library_id=library_id)["kpi_counts"]


def build_library_view(
    db: Session,
    *,
    view: str = "tracks",
    library_id: int | None = None,
    missing_filter: str = "all",
    q: str = "",
    track_ids_csv: str = "",
    multi_cover: bool = False,
    multi_track: bool = False,
    multi_album_artist: bool = False,
    no_photo: bool = False,
    album_sort: str = "alpha",
    sort_field: str = "last_modified",
    sort_dir: str = "desc",
    offset: int = 0,
    limit: int = 200,
    include_ids: bool = False,
) -> dict:
    _schedule_background_lrc_reconcile()
    snap = _get_versioned_catalog_snapshot(db, library_id=library_id)
    all_rows = snap["all_rows"]
    albums_map = snap["albums_map"]
    group_key_by_track_id = snap["group_key_by_track_id"]
    search_tokens = parse_library_search_query(q)

    explicit_ids_set: set[int] | None = None
    if track_ids_csv:
        parsed_ids = {int(x) for x in track_ids_csv.split(",") if x.strip().isdigit()}
        if parsed_ids:
            explicit_ids_set = parsed_ids

    # 2. Filtre KPI + recherche texte (base commune aux tab_counts)
    kpi_tracks = [t for t in all_rows if track_matches_kpi(t, missing_filter)]
    if explicit_ids_set is not None:
        base_tracks_for_search = [t for t in all_rows if int(t["id"]) in explicit_ids_set]
    else:
        base_tracks_for_search = kpi_tracks

    def _track_matches_query(t: dict) -> bool:
        if not search_tokens:
            return True
        fields = [
            t.get("title") or "",
            t.get("subtitle") or "",
            t.get("artist") or "",
            t.get("album_artist") or "",
            t.get("album") or "",
            t.get("filename") or "",
        ]
        return matches_all_search_tokens(fields, search_tokens)

    filtered_tracks = [t for t in base_tracks_for_search if _track_matches_query(t)]

    kpi_album_keys: set[str] = set()
    kpi_artists_map: dict[str, dict] = {}
    for t in kpi_tracks:
        g_key = group_key_by_track_id.get(int(t["id"]))
        if g_key:
            kpi_album_keys.add(g_key)
        raw_art = (t.get("artist") or "").strip()
        if is_known_artist_name(raw_art):
            if raw_art not in kpi_artists_map:
                kpi_artists_map[raw_art] = {"name": raw_art, "count": 0, "albums": set(), "tracks": []}
            entry = kpi_artists_map[raw_art]
            entry["count"] += 1
            entry["tracks"].append(t)
            if is_known_album_name(t.get("album")):
                entry["albums"].add((t.get("album") or "").strip())

    kpi_base_albums = [albums_map[k] for k in kpi_album_keys if k in albums_map]
    search_matched_albums = [
        a for a in kpi_base_albums
        if not search_tokens
        or matches_all_search_tokens(
            [
                a.get("album") or "",
                a.get("artist") or "",
                *[tr.get("title") or "" for tr in a["tracks"]],
                *[tr.get("subtitle") or "" for tr in a["tracks"]],
                *[tr.get("artist") or "" for tr in a["tracks"]],
            ],
            search_tokens,
        )
    ]

    kpi_base_artists = sorted(kpi_artists_map.values(), key=lambda item: cmp_to_key(_compare_fr_natural)(item["name"]))
    search_matched_artists = [
        item for item in kpi_base_artists
        if not search_tokens
        or matches_all_search_tokens([item.get("name") or "", *list(item["albums"])], search_tokens)
    ]

    tab_counts = {
        "tracks": len(filtered_tracks),
        "albums": len(search_matched_albums),
        "artists": len(search_matched_artists),
    }

    safe_offset = max(0, int(offset or 0))
    safe_limit = max(1, min(1000, int(limit or 200)))
    target_view = (view or "tracks").strip().lower()

    if target_view == "albums":
        multi_cover_total = sum(1 for a in search_matched_albums if len(a["coverHashes"]) > 1)
        multi_track_total = sum(1 for a in search_matched_albums if len(a["tracks"]) > 1)
        multi_album_artist_total = sum(1 for a in search_matched_albums if len(a["albumArtists"]) > 1)

        refined_albums = [
            a for a in search_matched_albums
            if (not multi_cover or len(a["coverHashes"]) > 1)
            and (not multi_track or len(a["tracks"]) > 1)
            and (not multi_album_artist or len(a["albumArtists"]) > 1)
        ]

        if album_sort == "tracks_desc":
            refined_albums = sorted(
                refined_albums,
                key=lambda a: (-len(a["tracks"]), a.get("_k_album") or "", a.get("_k_artist") or ""),
            )
        elif album_sort == "tracks_asc":
            refined_albums = sorted(
                refined_albums,
                key=lambda a: (len(a["tracks"]), a.get("_k_album") or "", a.get("_k_artist") or ""),
            )
        else:
            refined_albums = sorted(
                refined_albums,
                key=lambda a: (a.get("_k_album") or "", a.get("_k_artist") or ""),
            )

        serialized_albums = [
            {
                "groupKey": a["groupKey"],
                "artist": a["artist"],
                "album": a["album"],
                "sampleId": a["sampleId"],
                "sampleCoverHash": a["sampleCoverHash"],
                "hasCover": a["hasCover"],
                "trackCount": len(a["tracks"]),
                "coverCount": len(a["coverHashes"]),
                "albumArtistCount": len(a["albumArtists"]),
                "trackIds": [int(tr["id"]) for tr in a["tracks"]],
                "bitrateSummary": _build_group_bitrate_summary(a["tracks"]),
            }
            for a in refined_albums
        ]

        page_items = serialized_albums[safe_offset : safe_offset + safe_limit]
        all_ids = [item["trackIds"] for item in serialized_albums] if include_ids else None
        return {
            "view": "albums",
            "total": len(serialized_albums),
            "offset": safe_offset,
            "limit": safe_limit,
            "tab_counts": tab_counts,
            "album_counts": {
                "multi_cover": multi_cover_total,
                "multi_track": multi_track_total,
                "multi_album_artist": multi_album_artist_total,
            },
            "items": page_items,
            "all_ids": all_ids,
            "library_version": app_state.LIBRARY_VERSION,
        }

    if target_view == "artists":
        photo_presence = _get_artist_photo_presence_map(db)
        no_photo_total = sum(1 for a in search_matched_artists if not photo_presence.get(a["name"], False))
        refined_artists = (
            [a for a in search_matched_artists if not photo_presence.get(a["name"], False)]
            if no_photo
            else search_matched_artists
        )

        serialized_artists = [
            {
                "name": item["name"],
                "count": item["count"],
                "albumCount": len(item["albums"]),
                "albums": sorted(list(item["albums"]), key=cmp_to_key(_compare_fr_natural)),
                "hasPhoto": bool(photo_presence.get(item["name"], False)),
                "bitrateSummary": _build_group_bitrate_summary(item["tracks"]),
            }
            for item in refined_artists
        ]

        page_items = serialized_artists[safe_offset : safe_offset + safe_limit]
        return {
            "view": "artists",
            "total": len(serialized_artists),
            "offset": safe_offset,
            "limit": safe_limit,
            "tab_counts": tab_counts,
            "artist_counts": {
                "no_photo": no_photo_total,
            },
            "items": page_items,
            "all_ids": None,
            "library_version": app_state.LIBRARY_VERSION,
        }

    # Vue par défaut : tracks
    sorted_tracks = _sort_tracks(filtered_tracks, sort_field=sort_field, sort_dir=sort_dir)
    raw_slice = sorted_tracks[safe_offset : safe_offset + safe_limit]
    page_items = [{k: v for k, v in t.items() if not k.startswith("_k_")} for t in raw_slice]
    all_ids = [int(t["id"]) for t in sorted_tracks] if include_ids else None
    return {
        "view": "tracks",
        "total": len(sorted_tracks),
        "offset": safe_offset,
        "limit": safe_limit,
        "tab_counts": tab_counts,
        "items": page_items,
        "all_ids": all_ids,
        "library_version": app_state.LIBRARY_VERSION,
    }