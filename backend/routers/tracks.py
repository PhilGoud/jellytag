import hashlib
import os
import shutil
import threading
import unicodedata
import uuid
from datetime import datetime
from typing import Optional
import requests
from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session
from .. import audio_core, database, models
from .. import state as app_state
from ..services.cover_atlas import find_best_album_cover_track, update_atlas_for_track_cover_change
from ..services.media_organizer import cleanup_orphan_directories
from .duplicates import encode_fp_bytes
from .system import get_acoustid_config, notify_jellyfin_paths_updated

router = APIRouter(prefix="/api/tracks", tags=["tracks"])

def _is_fixed_library_filepath(fp: str) -> bool:
    return app_state.is_fixed_library_path(fp)



class TrackUpdate(BaseModel):
    title: Optional[str] = None
    subtitle: Optional[str] = None
    artist: Optional[str] = None
    album_artist: Optional[str] = None
    album: Optional[str] = None
    track_number: Optional[str] = None
    year: Optional[str] = None
    genre: Optional[str] = None
    bpm: Optional[int] = None
    mb_track_id: Optional[str] = None
    mb_album_id: Optional[str] = None
    mb_release_group_id: Optional[str] = None
    mb_artist_id: Optional[str] = None
    mb_album_artist_id: Optional[str] = None
    cover_url: Optional[str] = None
    inherit_cover_track_id: Optional[int] = None
    remove_cover: bool = False
    lyrics: Optional[str] = None
    filepath: Optional[str] = None
    staged_audio_id: Optional[str] = None
    target_library_id: Optional[int] = None


class FieldRenameRequest(BaseModel):
    field: str
    source_value: str
    target_value: str = ""
    case_sensitive: bool = False


_TRACK_NUM_PREFIX_RE = os.sys.modules["re"].compile(r"^\s*(?:\d{1,2}\s*-\s*)?\d{1,3}\s*[-._)\]]+\s*")


def _norm_fs_key(name: str) -> str:
    return unicodedata.normalize("NFC", name or "").casefold()


def _strip_track_prefix_key(stem: str) -> str:
    cleaned = _TRACK_NUM_PREFIX_RE.sub("", stem or "").strip()
    return _norm_fs_key(cleaned or stem)


def is_music_mount_alive() -> bool:
    for r_dir in app_state.get_music_root_paths():
        if not os.path.isdir(r_dir):
            continue
        try:
            if any(not e.startswith(".") for e in os.listdir(r_dir)):
                return True
        except OSError:
            continue
    return False


def _resolve_disk_subpath(path_str: str, expect_dir: bool = False) -> str:
    if not path_str:
        return ""
    if expect_dir and os.path.isdir(path_str):
        return path_str
    if not expect_dir and os.path.isfile(path_str):
        return path_str

    abs_target = os.path.abspath(path_str)
    base_abs = next((os.path.abspath(r) for r in sorted(app_state.get_music_root_paths(), key=len, reverse=True) if abs_target == os.path.abspath(r) or abs_target.startswith(os.path.abspath(r) + os.sep)), "")
    if not base_abs:
        return ""
    if abs_target == base_abs:
        return base_abs if os.path.isdir(base_abs) else ""

    rel_parts = os.path.relpath(abs_target, base_abs).split(os.sep)
    cur = base_abs
    for part in rel_parts:
        direct = os.path.join(cur, part)
        if os.path.exists(direct):
            cur = direct
            continue
        if not os.path.isdir(cur):
            cur = ""
            break
        part_key = _norm_fs_key(part)
        found = ""
        try:
            for entry in os.listdir(cur):
                if _norm_fs_key(entry) == part_key:
                    found = os.path.join(cur, entry)
                    break
        except OSError:
            found = ""
        if not found:
            cur = ""
            break
        cur = found

    if not cur:
        return ""
    if expect_dir:
        return cur if os.path.isdir(cur) else ""
    return cur if os.path.isfile(cur) else ""


def resolve_disk_audio_path(path_str: str) -> str:
    """Retrouve un fichier audio sur disque même si la casse ou les accents NFC/NFD ont changé."""
    return _resolve_disk_subpath(path_str, expect_dir=False)


def heal_track_filepath(db: Session, track: models.TrackCache) -> str:
    """
    Auto-répare le filepath d'une piste si le fichier a été déplacé ou renommé sur disque
    (par Jellyfin ou une opération externe), et met à jour la base à la volée.
    """
    if not track:
        return ""
    from sqlalchemy.orm.exc import ObjectDeletedError
    try:
        cur_fp = track.filepath
    except ObjectDeletedError:
        return ""
    if cur_fp and os.path.isfile(cur_fp):
        return cur_fp

    # 1. Casse et accents NFC/NFD des dossiers parents / du fichier
    healed = resolve_disk_audio_path(track.filepath or "")

    # 2. Recherche dans le dossier parent résolu ou dans le dossier d'une piste voisine du même album
    raw_name = track.filename or os.path.basename(track.filepath or "")
    target_name_key = _norm_fs_key(raw_name)
    raw_stem = os.path.splitext(raw_name)[0]
    target_stem_key = _norm_fs_key(raw_stem)
    target_stripped_key = _strip_track_prefix_key(raw_stem)
    title_stripped_key = _strip_track_prefix_key(audio_core.clean_filename(track.title or "")) if (track and track.title) else ""

    if not healed:
        cand_dirs: list[str] = []
        if track.filepath:
            resolved_parent = _resolve_disk_subpath(os.path.dirname(track.filepath), expect_dir=True)
            if resolved_parent:
                cand_dirs.append(resolved_parent)
        if track.album:
            siblings = (
                db.query(models.TrackCache.filepath)
                .filter(models.TrackCache.id != track.id, models.TrackCache.album == track.album)
                .limit(5)
                .all()
            )
            for (sib_fp,) in siblings:
                if sib_fp:
                    sib_dir = _resolve_disk_subpath(os.path.dirname(sib_fp), expect_dir=True)
                    if sib_dir and sib_dir not in cand_dirs:
                        cand_dirs.append(sib_dir)

        for c_dir in cand_dirs:
            try:
                entries = os.listdir(c_dir)
            except OSError:
                continue
            stem_fallback = ""
            for fname in entries:
                if not fname.lower().endswith(audio_core.AUDIO_EXTS):
                    continue
                cand = os.path.join(c_dir, fname)
                if not os.path.isfile(cand):
                    continue
                fk = _norm_fs_key(fname)
                if fk == target_name_key:
                    healed = cand
                    break
                cand_stem = os.path.splitext(fname)[0]
                cand_stem_key = _norm_fs_key(cand_stem)
                cand_stripped_key = _strip_track_prefix_key(cand_stem)
                is_stem_match = (
                    (target_stem_key and cand_stem_key == target_stem_key)
                    or (target_stripped_key and cand_stripped_key == target_stripped_key)
                    or (title_stripped_key and cand_stripped_key == title_stripped_key)
                )
                if is_stem_match:
                    claimed = db.query(models.TrackCache.id).filter(
                        models.TrackCache.filepath == cand,
                        models.TrackCache.id != track.id,
                    ).first()
                    if not claimed:
                        stem_fallback = cand
            if healed:
                break
            if stem_fallback:
                healed = stem_fallback
                break

    # 3. Repli : recherche ciblée par nom de fichier (NFC/casse) dans MUSIC_DIR
    if not healed and target_name_key and os.path.isdir(app_state.MUSIC_DIR):
        for root, dirs, files in os.walk(app_state.MUSIC_DIR):
            dirs[:] = [d for d in dirs if not d.startswith(".")]
            for fname in files:
                if _norm_fs_key(fname) == target_name_key:
                    cand = os.path.join(root, fname)
                    if os.path.isfile(cand):
                        healed = cand
                        break
            if healed:
                break

    if not healed:
        return ""

    if healed != track.filepath:
        conflict = (
            db.query(models.TrackCache)
            .filter(models.TrackCache.filepath == healed, models.TrackCache.id != track.id)
            .first()
        )
        if not conflict:
            track.filepath = healed
            track.filename = os.path.basename(healed)
            try:
                db.commit()
            except Exception:
                db.rollback()
    return healed


def prune_dead_track_if_unmounted_safe(db: Session, track: models.TrackCache, commit: bool = True) -> bool:
    """Supprime de TrackCache une piste dont le fichier n'existe plus sur un volume /music actif."""
    if not track or not is_music_mount_alive():
        return False
    db.query(models.TrackFingerprint).filter_by(track_id=track.id).delete(synchronize_session=False)
    db.delete(track)
    if commit:
        try:
            db.commit()
            app_state.bump_library_version()
        except Exception:
            db.rollback()
            return False
    return True


def resolve_track_for_edit(
    db: Session,
    track_id: int,
    fallback_filepath: Optional[str] = None,
    excluded_ids: Optional[set[int]] = None,
) -> Optional[models.TrackCache]:
    """Retrouve la piste par ID, ou par chemin de repli si la base a été réindexée."""
    db.flush()
    if excluded_ids and track_id and int(track_id) in excluded_ids:
        return None

    safe_fb = ""
    if fallback_filepath and fallback_filepath.strip():
        cand_abs = os.path.abspath(fallback_filepath.strip())
        if any(cand_abs.startswith(os.path.abspath(r) + os.sep) for r in app_state.get_music_root_paths()):
            safe_fb = cand_abs

    track = db.query(models.TrackCache).filter_by(id=track_id).first() if track_id else None
    if not track and safe_fb:
        track = db.query(models.TrackCache).filter_by(filepath=safe_fb).first()
        if not track:
            rows = db.query(models.TrackCache).filter(models.TrackCache.filename.ilike(os.path.basename(safe_fb))).all()
            track = next((r for r in rows if (r.filepath or "").lower() == safe_fb.lower()), None)

    if track:
        disk_path = (
            resolve_disk_audio_path(track.filepath)
            or (safe_fb and resolve_disk_audio_path(safe_fb))
            or heal_track_filepath(db, track)
        )
        if not disk_path:
            return None
        if disk_path != track.filepath:
            existing_same = (
                db.query(models.TrackCache)
                .filter(models.TrackCache.filepath == disk_path, models.TrackCache.id != track.id)
                .first()
            )
            if existing_same:
                return existing_same
            track.filepath = disk_path
            track.filename = os.path.basename(disk_path)
            db.flush()
        return track

    if safe_fb:
        disk_path = resolve_disk_audio_path(safe_fb)
        if disk_path and disk_path.lower().endswith(audio_core.AUDIO_EXTS):
            existing_disk = db.query(models.TrackCache).filter_by(filepath=disk_path).first()
            if existing_disk:
                return existing_disk
            fresh = audio_core.get_tags(disk_path)
            reindexed = models.TrackCache(
                filepath=disk_path,
                filename=os.path.basename(disk_path),
                title=fresh["title"],
                subtitle=fresh.get("subtitle") or "",
                artist=fresh["artist"],
                album_artist=fresh["album_artist"],
                album=fresh["album"],
                track_number=fresh["track"],
                year=fresh["year"],
                genre=fresh["genre"],
                bitrate=fresh["bitrate"],
                duration=fresh["duration"],
                has_cover=fresh["has_cover"],
                cover_hash=fresh["cover_hash"],
                cover_dimensions=fresh["cover_dimensions"],
                has_nfo=fresh["has_nfo"],
                has_lrc=bool(fresh.get("has_lrc")),
                has_synced_lrc=bool(fresh.get("has_synced_lrc")),
                last_modified=datetime.utcnow(),
            )
            db.add(reindexed)
            db.flush()
            return reindexed

    return None


@router.post("/by-ids")
def get_tracks_by_ids(
    payload: dict,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    raw_ids = payload.get("ids") or []
    clean_ids = [int(x) for x in raw_ids if str(x).isdigit()][:5000]
    if not clean_ids:
        return []
    def _tnum_key(tr):
        raw = str(tr.track_number or "").split("/", 1)[0].strip()
        digits = "".join(ch for ch in raw if ch.isdigit())
        return int(digits) if digits else 9999

    rows = (
        db.query(models.TrackCache)
        .filter(models.TrackCache.id.in_(clean_ids))
        .all()
    )
    rows.sort(key=lambda tr: ((tr.artist or "").lower(), (tr.album or "").lower(), _tnum_key(tr), (tr.filename or "").lower(), tr.id))
    mount_ok = is_music_mount_alive()
    verify_covers = len(rows) <= 150
    live_rows: list[models.TrackCache] = []
    dirty = False

    for tr in rows:
        disk_fp = heal_track_filepath(db, tr)
        if not disk_fp:
            if mount_ok:
                db.query(models.TrackFingerprint).filter_by(track_id=tr.id).delete(synchronize_session=False)
                db.delete(tr)
                dirty = True
            else:
                live_rows.append(tr)
            continue

        if verify_covers:
            chash, cdim = audio_core.get_cover_info(disk_fp)
            has_cov_now = chash != "none"
            if (
                bool(tr.has_cover) != has_cov_now
                or (tr.cover_hash or "none") != chash
                or (tr.cover_dimensions or "") != cdim
            ):
                tr.has_cover = has_cov_now
                tr.cover_hash = chash
                tr.cover_dimensions = cdim
                dirty = True
        live_rows.append(tr)

    if dirty:
        try:
            db.commit()
            app_state.bump_library_version()
            for tr in live_rows:
                db.refresh(tr)
        except Exception:
            db.rollback()
    return live_rows


@router.get("/autocomplete")
def autocomplete_track_field(
    field: str = "artist",
    q: str = "",
    artist_hint: str = "",
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    clean_q = (q or "").strip().lower()
    if not clean_q:
        return []
    like_pat = f"%{clean_q.replace('%', '').replace('_', '')}%"
    start_pat = f"{clean_q.replace('%', '').replace('_', '')}%"

    if field in ("artist", "album_artist"):
        rows = db.execute(text("""
            WITH vals AS (
                SELECT trim(artist) AS v FROM tracks WHERE nullif(trim(coalesce(artist, '')), '') IS NOT NULL
                UNION ALL
                SELECT trim(album_artist) AS v FROM tracks WHERE nullif(trim(coalesce(album_artist, '')), '') IS NOT NULL
            )
            SELECT min(v) AS val, count(*) AS cnt,
                   CASE WHEN lower(min(v)) LIKE :st THEN 1 ELSE 0 END AS starts
            FROM vals
            WHERE lower(v) NOT IN ('artiste inconnu', 'inconnu', 'unknown')
              AND lower(v) LIKE :lk
            GROUP BY lower(v)
            ORDER BY starts DESC, cnt DESC, val ASC
            LIMIT 7
        """), {"lk": like_pat, "st": start_pat}).mappings().all()
        return [
            {"value": r["val"], "count": int(r["cnt"]), "sub": f"{r['cnt']} piste{'s' if r['cnt'] > 1 else ''}"}
            for r in rows if r["val"].strip() != q.strip()
        ]

    if field == "album":
        hint_low = (artist_hint or "").strip().lower()
        rows = db.execute(text("""
            SELECT min(trim(album)) AS val,
                   min(coalesce(nullif(trim(album_artist), ''), nullif(trim(artist), ''))) AS art,
                   count(*) AS cnt,
                   max(CASE WHEN :hint <> '' AND lower(coalesce(artist, '') || ' ' || coalesce(album_artist, '')) LIKE '%' || :hint || '%' THEN 1 ELSE 0 END) AS prio,
                   CASE WHEN lower(min(trim(album))) LIKE :st THEN 1 ELSE 0 END AS starts
            FROM tracks
            WHERE nullif(trim(coalesce(album, '')), '') IS NOT NULL
              AND lower(trim(album)) NOT IN ('album inconnu', 'inconnu', 'unknown', '<unknown>', 'tout', 'ytm-likes')
              AND lower(trim(album)) LIKE :lk
            GROUP BY lower(trim(album))
            ORDER BY prio DESC, starts DESC, cnt DESC, val ASC
            LIMIT 7
        """), {"lk": like_pat, "st": start_pat, "hint": hint_low}).mappings().all()
        return [
            {
                "value": r["val"],
                "count": int(r["cnt"]),
                "sub": f"{r['art']} • {r['cnt']} piste{'s' if r['cnt'] > 1 else ''}" if r["art"] else f"{r['cnt']} piste{'s' if r['cnt'] > 1 else ''}",
            }
            for r in rows if r["val"].strip() != q.strip()
        ]

    if field == "title":
        rows = db.execute(text("""
            SELECT min(trim(title)) AS val,
                   min(concat_ws(' — ', nullif(trim(artist), ''), nullif(trim(album), ''))) AS sub,
                   count(*) AS cnt,
                   CASE WHEN lower(min(trim(title))) LIKE :st THEN 1 ELSE 0 END AS starts
            FROM tracks
            WHERE nullif(trim(coalesce(title, '')), '') IS NOT NULL
              AND lower(trim(title)) LIKE :lk
            GROUP BY lower(trim(title))
            ORDER BY starts DESC, cnt DESC, val ASC
            LIMIT 7
        """), {"lk": like_pat, "st": start_pat}).mappings().all()
        return [
            {"value": r["val"], "count": int(r["cnt"]), "sub": r["sub"] or ""}
            for r in rows if r["val"].strip() != q.strip()
        ]

    if field == "genre":
        rows = db.execute(text("""
            WITH split_g AS (
                SELECT trim(unnest(regexp_split_to_array(coalesce(genre, ''), '\\s*(?:/|;|,|\\|)\\s*'))) AS v
                FROM tracks
                WHERE nullif(trim(coalesce(genre, '')), '') IS NOT NULL
            )
            SELECT min(v) AS val, count(*) AS cnt,
                   CASE WHEN lower(min(v)) LIKE :st THEN 1 ELSE 0 END AS starts
            FROM split_g
            WHERE v <> ''
              AND lower(v) NOT IN ('inconnu', 'genre inconnu', 'unknown', '<unknown>', 'unknown genre', 'n/a')
              AND lower(v) LIKE :lk
            GROUP BY lower(v)
            ORDER BY starts DESC, cnt DESC, val ASC
            LIMIT 7
        """), {"lk": like_pat, "st": start_pat}).mappings().all()
        return [
            {"value": r["val"], "count": int(r["cnt"]), "sub": f"{r['cnt']} piste{'s' if r['cnt'] > 1 else ''}"}
            for r in rows if r["val"].strip().lower() != clean_q
        ]

    rows = db.execute(text("""
        SELECT min(trim(year)) AS val, count(*) AS cnt,
               CASE WHEN lower(min(trim(year))) LIKE :st THEN 1 ELSE 0 END AS starts
        FROM tracks
        WHERE nullif(trim(coalesce(year, '')), '') IS NOT NULL
          AND trim(year) <> '0000'
          AND lower(trim(year)) LIKE :lk
        GROUP BY lower(trim(year))
        ORDER BY starts DESC, cnt DESC, val ASC
        LIMIT 7
    """), {"lk": like_pat, "st": start_pat}).mappings().all()
    return [
        {"value": r["val"], "count": int(r["cnt"]), "sub": f"{r['cnt']} piste{'s' if r['cnt'] > 1 else ''}"}
        for r in rows if r["val"].strip() != q.strip()
    ]


@router.get("/proxy-image")
def proxy_remote_image(url: str = "", user: str = Depends(app_state.verify_token)):
    clean_url = (url or "").strip()
    if not clean_url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="URL d'image invalide")
    try:
        r = requests.get(clean_url, timeout=10, headers={"User-Agent": "Jellytag/1.0"})
        if r.status_code == 404:
            raise HTTPException(status_code=404, detail="Image distante introuvable")
        if r.status_code != 200 or not r.content:
            raise HTTPException(status_code=502, detail="Impossible de charger l'image distante")
        ct = (r.headers.get("Content-Type") or "image/jpeg").split(";")[0].strip().lower()
        if not ct.startswith("image/"):
            ct = "image/jpeg"
        return Response(content=r.content, media_type=ct, headers={"Cache-Control": "no-store"})
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Erreur chargement image : {e}")


@router.get("")
def list_tracks(
    response: Response,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    response.headers["X-Library-Version"] = str(app_state.LIBRARY_VERSION)
    def _tnum_key(tr):
        raw = str(tr.track_number or "").split("/", 1)[0].strip()
        digits = "".join(ch for ch in raw if ch.isdigit())
        return int(digits) if digits else 9999

    rows = db.query(models.TrackCache).all()
    rows.sort(key=lambda tr: ((tr.artist or "").lower(), (tr.album or "").lower(), _tnum_key(tr), (tr.filename or "").lower(), tr.id))
    return rows


@router.get("/{track_id}/cover")
def get_track_cover(track_id: int, thumb: bool = False, db: Session = Depends(database.get_db)):
    track = db.query(models.TrackCache).filter_by(id=track_id).first()
    if not track:
        raise HTTPException(status_code=404, detail="Piste introuvable")

    cache_headers = {"Cache-Control": "public, max-age=86400"}
    known_hash = (track.cover_hash or "").strip()

    target_filepath = heal_track_filepath(db, track)
    if thumb and target_filepath and known_hash and known_hash != "none":
        thumb_path = os.path.join(app_state.COVER_CACHE_DIR, f"thumb_{known_hash}.jpg")
        if os.path.exists(thumb_path):
            return FileResponse(thumb_path, media_type="image/jpeg", headers=cache_headers)

    if not target_filepath:
        alt_filepath = ""
        if known_hash and known_hash != "none":
            alt_candidates = (
                db.query(models.TrackCache)
                .filter(models.TrackCache.cover_hash == known_hash, models.TrackCache.id != track.id)
                .limit(10)
                .all()
            )
            for alt in alt_candidates:
                cand_fp = heal_track_filepath(db, alt)
                if cand_fp:
                    alt_filepath = cand_fp
                    break
        prune_dead_track_if_unmounted_safe(db, track, commit=True)
        if not alt_filepath:
            raise HTTPException(status_code=404, detail="Piste introuvable sur le disque")
        target_filepath = alt_filepath

    data, mime = audio_core.extract_cover_bytes(target_filepath)
    if not data:
        if track in db and track.has_cover:
            track.has_cover = False
            track.cover_hash = "none"
            track.cover_dimensions = ""
            try:
                db.commit()
                app_state.bump_library_version()
            except Exception:
                db.rollback()
        raise HTTPException(status_code=404, detail="Aucune pochette")

    if thumb:
        chash = known_hash if (known_hash and known_hash != "none") else hashlib.md5(data).hexdigest()
        os.makedirs(app_state.COVER_CACHE_DIR, exist_ok=True)
        thumb_path = os.path.join(app_state.COVER_CACHE_DIR, f"thumb_{chash}.jpg")
        if not os.path.exists(thumb_path):
            with app_state.THUMB_SEMAPHORE:
                if not os.path.exists(thumb_path):
                    thumb_bytes = audio_core.make_cover_thumbnail(data, size=200)
                    if thumb_bytes:
                        tmp_path = f"{thumb_path}.{uuid.uuid4().hex}.tmp"
                        with open(tmp_path, "wb") as f:
                            f.write(thumb_bytes)
                        os.replace(tmp_path, thumb_path)
        if os.path.exists(thumb_path):
            return FileResponse(thumb_path, media_type="image/jpeg", headers=cache_headers)

    return Response(content=data, media_type=mime, headers=cache_headers)


@router.get("/{track_id}/lyrics")
def get_track_lyrics(
    track_id: int,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    track = db.query(models.TrackCache).filter_by(id=track_id).first()
    target_filepath = heal_track_filepath(db, track) if track else ""
    if not track or not target_filepath:
        raise HTTPException(status_code=404, detail="Fichier audio introuvable")
    lyrics_text, source = audio_core.extract_lyrics(target_filepath)
    has_lrc_now = bool(lyrics_text.strip())
    has_synced_now = audio_core.is_synced_lyrics(lyrics_text)
    if bool(track.has_lrc) != has_lrc_now or bool(track.has_synced_lrc) != has_synced_now:
        track.has_lrc = has_lrc_now
        track.has_synced_lrc = has_synced_now
        try:
            db.commit()
            app_state.bump_library_version()
        except Exception:
            db.rollback()
    return {
        "track_id": track.id,
        "has_lrc": has_lrc_now,
        "has_synced_lrc": has_synced_now,
        "source": source,
        "lyrics": lyrics_text,
    }


@router.get("/{track_id}/stream")
def stream_track_audio(
    track_id: int,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    track = db.query(models.TrackCache).filter_by(id=track_id).first()
    target_filepath = heal_track_filepath(db, track) if track else ""
    if not track or not target_filepath:
        raise HTTPException(status_code=404, detail="Fichier audio introuvable")
    ext = target_filepath.lower().split(".")[-1]
    mime_map = {
        "mp3": "audio/mpeg",
        "flac": "audio/flac",
        "m4a": "audio/mp4",
        "mp4": "audio/mp4",
        "aac": "audio/aac",
        "ogg": "audio/ogg",
        "opus": "audio/ogg",
        "webm": "audio/webm",
        "wav": "audio/wav",
    }
    st = os.stat(target_filepath)
    stream_headers = {
        "Cache-Control": "no-store, no-transform",
        "Accept-Ranges": "bytes",
        "X-Accel-Buffering": "no",
    }
    return FileResponse(
        target_filepath,
        media_type=mime_map.get(ext, "audio/mpeg"),
        stat_result=st,
        headers=stream_headers,
    )


class ComputeBpmRequest(BaseModel):
    staged_audio_id: Optional[str] = None
    filepath: Optional[str] = None


@router.post("/{track_id}/compute-bpm")
def compute_track_bpm_endpoint(
    track_id: int,
    payload: Optional[ComputeBpmRequest] = None,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    target_filepath = ""
    if payload and payload.staged_audio_id:
        with app_state.STAGED_AUDIO_LOCK:
            entry = app_state.STAGED_AUDIO_DOWNLOADS.get(payload.staged_audio_id)
        if entry and os.path.isfile(entry.get("temp_path", "")):
            target_filepath = entry["temp_path"]

    if not target_filepath:
        track = resolve_track_for_edit(db, track_id, payload.filepath if payload else None)
        if not track and track_id > 0:
            track = db.query(models.TrackCache).filter_by(id=track_id).first()
        target_filepath = heal_track_filepath(db, track) if track else ""

    if not target_filepath or not os.path.isfile(target_filepath):
        raise HTTPException(status_code=404, detail="Fichier audio introuvable sur le disque")

    with app_state.FPCALC_SEMAPHORE:
        bpm_val = audio_core.estimate_local_bpm(target_filepath)

    if bpm_val <= 0:
        raise HTTPException(status_code=422, detail="Impossible d'extraire un tempo régulier sur cette piste.")

    return {"bpm": int(bpm_val)}


@router.get("/{track_id}/fingerprint-search")
def search_by_audio_fingerprint(
    track_id: int,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    cfg = get_acoustid_config(db)
    if not cfg["has_key"]:
        raise HTTPException(status_code=400, detail="Clé API AcoustID non configurée (voir Outils & Doublons).")
    if not cfg["enabled"]:
        raise HTTPException(status_code=400, detail="L'identification AcoustID est désactivée dans Outils & Doublons.")

    track = db.query(models.TrackCache).filter_by(id=track_id).first()
    target_filepath = heal_track_filepath(db, track) if track else ""
    if not track or not target_filepath:
        raise HTTPException(status_code=404, detail="Fichier audio introuvable")
    try:
        with app_state.FPCALC_SEMAPHORE:
            return audio_core.lookup_acoustid(target_filepath, cfg["api_key"])
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        msg = str(e)
        if "fpcalc" in msg.lower() or "fichier illisible" in msg.lower():
            raise HTTPException(status_code=422, detail="Impossible d'analyser l'empreinte audio (fichier corrompu ou illisible).")
        raise HTTPException(status_code=502, detail=f"Erreur AcoustID : {msg}")
    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"[AcoustID] Erreur fingerprint-search sur track_id={track_id} ({track.filepath}): {e}", flush=True)
        raise HTTPException(status_code=500, detail=f"Erreur AcoustID : {e}")


def _assert_track_not_readonly(track_row) -> None:
    if not track_row:
        return
    fp = getattr(track_row, "filepath", None) or (track_row.get("filepath") if isinstance(track_row, dict) else None)
    lib_id = getattr(track_row, "library_id", None) if not isinstance(track_row, dict) else track_row.get("library_id")
    if app_state.is_path_readonly(fp):
        raise HTTPException(status_code=403, detail="Bibliothèque ou fichier en lecture seule (:ro).")
    try:
        libs = app_state.get_music_libraries() if hasattr(app_state, "get_music_libraries") else []
        if lib_id is not None and any(int(l.get("id", -1)) == int(lib_id) and (l.get("readonly") or app_state.is_path_readonly(l.get("path"))) for l in libs):
            raise HTTPException(status_code=403, detail="Bibliothèque en lecture seule (:ro).")
    except HTTPException:
        raise
    except Exception:
        pass

@router.patch("/{track_id}")
def update_track(
    track_id: int,
    payload: TrackUpdate,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    audio_warning = ""
    staged_entry = None
    if payload.staged_audio_id:
        with app_state.STAGED_AUDIO_LOCK:
            staged_entry = app_state.STAGED_AUDIO_DOWNLOADS.get(payload.staged_audio_id)
        if not staged_entry or not os.path.isfile(staged_entry.get("temp_path", "")):
            staged_entry = None
            audio_warning = "Le nouvel audio temporaire a expiré ou est introuvable : vos tags ont été enregistrés sur le fichier original."

    track = resolve_track_for_edit(db, track_id, payload.filepath)
    if not track and payload.filepath:
        track = db.query(models.TrackCache).filter_by(filepath=payload.filepath).first()
    if not track and track_id:
        track = db.query(models.TrackCache).filter_by(id=track_id).first()

    if not track and staged_entry is not None:
        seed_fp = (payload.filepath or "").strip() or os.path.join(app_state.MUSIC_DIR, f"staged_{uuid.uuid4().hex}.m4a")
        track = models.TrackCache(filepath=seed_fp, filename=os.path.basename(seed_fp))
        db.add(track)
        db.flush()

    if not track:
        raise HTTPException(status_code=404, detail="Piste introuvable en base")
    if (not track.filepath or not os.path.exists(track.filepath)) and staged_entry is None and not payload.remove_cover:
        raise HTTPException(status_code=404, detail=audio_warning or "Fichier introuvable sur le disque (tu peux le supprimer ou télécharger un nouvel audio)")
    old_cover_hash = track.cover_hash or ""

    update_dict = payload.model_dump(
        exclude_unset=True,
        exclude={"cover_url", "inherit_cover_track_id", "remove_cover", "lyrics", "filepath", "staged_audio_id", "target_library_id"},
    )
    if "subtitle" in update_dict and update_dict["subtitle"] is not None:
        update_dict["subtitle"] = str(update_dict["subtitle"]).strip()
    if "album" in update_dict and update_dict["album"] is not None:
        update_dict["album"] = audio_core.normalize_album_name(update_dict["album"])
        # Protection anti-collision Jellyfin : si l'album est renommé manuellement sans nouvel UUID fourni, on retire l'ancien UUID d'album
        if (
            track.album
            and update_dict["album"].lower() != (track.album or "").strip().lower()
            and "mb_album_id" not in update_dict
        ):
            update_dict["mb_album_id"] = ""
            update_dict["mb_release_group_id"] = ""
    if "year" in update_dict and update_dict["year"] is not None:
        update_dict["year"] = audio_core.normalize_year(update_dict["year"])
    if "genre" in update_dict and update_dict["genre"] is not None:
        update_dict["genre"] = audio_core.normalize_genre(update_dict["genre"])
    if "bpm" in update_dict and update_dict["bpm"] is not None:
        update_dict["bpm"] = audio_core.normalize_bpm(update_dict["bpm"])
    for mb_k in ("mb_track_id", "mb_album_id", "mb_release_group_id", "mb_artist_id", "mb_album_artist_id"):
        if mb_k in update_dict and update_dict[mb_k] is not None:
            update_dict[mb_k] = audio_core.normalize_mbid(update_dict[mb_k])

    cover_bytes = None
    cover_mime = "image/jpeg"

    inherited_non_jpeg_src = None
    if not payload.remove_cover:
        if payload.cover_url:
            try:
                r = requests.get(payload.cover_url, headers={"User-Agent": "Mozilla/5.0 Jellytag/1.0"}, timeout=8)
                if r.status_code == 200 and r.content and audio_core.get_image_dimensions(r.content):
                    cover_bytes, cover_mime = audio_core.normalize_cover_to_jpeg(r.content)
            except Exception as e:
                print(f"Erreur téléchargement pochette: {e}")
        elif not track.has_cover:
            src_track = None
            if payload.inherit_cover_track_id:
                cand = db.query(models.TrackCache).filter_by(id=payload.inherit_cover_track_id).first()
                if cand and cand.has_cover and heal_track_filepath(db, cand):
                    src_track = cand
            if not src_track:
                eff_album = update_dict["album"] if "album" in update_dict else (track.album or "")
                eff_artist = (
                    update_dict.get("album_artist")
                    or update_dict.get("artist")
                    or track.album_artist
                    or track.artist
                    or ""
                )
                src_track = find_best_album_cover_track(db, eff_album, eff_artist, exclude_track_id=track.id, check_disk=True)
            if src_track:
                src_fp = heal_track_filepath(db, src_track)
                if src_fp:
                    raw_cov, raw_mime = audio_core.extract_cover_bytes(src_fp)
                    if raw_cov:
                        if not raw_cov.startswith(b"\xff\xd8"):
                            inherited_non_jpeg_src = src_track
                        cover_bytes, cover_mime = audio_core.normalize_cover_to_jpeg(raw_cov, raw_mime)
        elif staged_entry is not None:
            if track.filepath and os.path.exists(track.filepath):
                cover_bytes, cover_mime = audio_core.extract_cover_bytes(track.filepath)
            if not cover_bytes:
                eff_album = update_dict["album"] if "album" in update_dict else (track.album or "")
                eff_artist = (
                    update_dict.get("album_artist")
                    or update_dict.get("artist")
                    or track.album_artist
                    or track.artist
                    or ""
                )
                src_track = find_best_album_cover_track(db, eff_album, eff_artist, exclude_track_id=track.id or 0, check_disk=True)
                if src_track and src_track.filepath and os.path.exists(src_track.filepath):
                    cover_bytes, cover_mime = audio_core.extract_cover_bytes(src_track.filepath)

    old_filepath = track.filepath or ""
    old_album_dir = os.path.dirname(old_filepath) if old_filepath else ""
    working_filepath = old_filepath
    preserved_lyrics = ""
    if staged_entry is not None and payload.lyrics is None and old_filepath and os.path.exists(old_filepath):
        preserved_lyrics, _ = audio_core.extract_lyrics(old_filepath)

    if staged_entry is not None:
        staged_temp_path = staged_entry["temp_path"]
        new_ext = os.path.splitext(staged_temp_path)[1].lower() or ".m4a"
        os.makedirs(app_state.MUSIC_DIR, exist_ok=True)
        manual_fp = (getattr(payload, "filepath", None) or "").strip()
        is_fixed_mode = _is_fixed_library_filepath(old_filepath) or _is_fixed_library_filepath(manual_fp)
        if is_fixed_mode:
            if old_filepath and os.path.exists(old_filepath):
                target_path = old_filepath
                old_ext = os.path.splitext(old_filepath)[1].lower()
                if old_ext and old_ext != new_ext:
                    converted_tmp = f"{staged_temp_path}_fixed{old_ext}"
                    import subprocess
                    res_conv = subprocess.run(
                        ["ffmpeg", "-y", "-i", staged_temp_path, "-vn", converted_tmp],
                        capture_output=True, text=True, timeout=120
                    )
                    if res_conv.returncode == 0 and os.path.exists(converted_tmp) and os.path.getsize(converted_tmp) > 0:
                        try:
                            os.remove(staged_temp_path)
                        except OSError:
                            pass
                        staged_temp_path = converted_tmp
                    else:
                        if os.path.exists(converted_tmp):
                            try:
                                os.remove(converted_tmp)
                            except OSError:
                                pass
                        raise HTTPException(
                            status_code=422,
                            detail=f"Conversion audio vers {old_ext} impossible en bibliothèque fixe (extension verrouillée).",
                        )
            else:
                chosen_manual = manual_fp or old_filepath
                if chosen_manual:
                    target_path = os.path.abspath(chosen_manual)
                    os.makedirs(os.path.dirname(target_path), exist_ok=True)
                else:
                    base_drop_dir = old_album_dir if (old_album_dir and os.path.isdir(old_album_dir)) else app_state.MUSIC_DIR
                    old_stem = f"direct_{uuid.uuid4().hex}"
                    target_path = os.path.join(base_drop_dir, f"{old_stem}{new_ext}")
        else:
            base_drop_dir = old_album_dir if (old_album_dir and os.path.isdir(old_album_dir)) else app_state.MUSIC_DIR
            old_stem = os.path.splitext(os.path.basename(old_filepath))[0] if old_filepath else f"direct_{uuid.uuid4().hex}"
            target_path = os.path.join(base_drop_dir, f"{old_stem}{new_ext}")

        full_tags = {
            "title": update_dict.get("title") if "title" in update_dict else (track.title or ""),
            "subtitle": update_dict.get("subtitle") if "subtitle" in update_dict else (track.subtitle or ""),
            "artist": update_dict.get("artist") if "artist" in update_dict else (track.artist or ""),
            "album_artist": update_dict.get("album_artist") if "album_artist" in update_dict else (track.album_artist or ""),
            "album": update_dict.get("album") if "album" in update_dict else audio_core.normalize_album_name(track.album or ""),
            "track_number": update_dict.get("track_number") if "track_number" in update_dict else (track.track_number or ""),
            "year": update_dict.get("year") if "year" in update_dict else audio_core.normalize_year(track.year or ""),
            "genre": update_dict.get("genre") if "genre" in update_dict else audio_core.normalize_genre(track.genre or ""),
        }

        trash_backup = ""
        if os.path.exists(old_filepath):
            os.makedirs(app_state.TRASH_DIR, exist_ok=True)
            trash_backup = os.path.join(app_state.TRASH_DIR, f"ytdlp_{uuid.uuid4().hex}_{os.path.basename(old_filepath)}")
            shutil.move(old_filepath, trash_backup)
        try:
            shutil.move(staged_temp_path, target_path)
            audio_core.update_tags_and_cover(
                target_path,
                full_tags,
                cover_bytes=cover_bytes,
                cover_mime=cover_mime,
                remove_cover=payload.remove_cover,
            )
            working_filepath = target_path
        except Exception as replace_err:
            if os.path.exists(target_path):
                try:
                    os.remove(target_path)
                except OSError:
                    pass
            if os.path.exists(trash_backup) and not os.path.exists(old_filepath):
                shutil.move(trash_backup, old_filepath)
            app_state.cleanup_staged_audio_entry(payload.staged_audio_id)
            if os.path.exists(old_filepath):
                staged_entry = None
                working_filepath = old_filepath
                audio_warning = f"Remplacement audio impossible ({replace_err}) : vos tags ont été enregistrés sur le fichier original."
                audio_core.update_tags_and_cover(
                    working_filepath,
                    update_dict,
                    cover_bytes=cover_bytes,
                    cover_mime=cover_mime,
                    remove_cover=payload.remove_cover,
                )
            else:
                raise replace_err

        if os.path.exists(trash_backup):
            try:
                os.remove(trash_backup)
            except OSError:
                pass
        app_state.cleanup_staged_audio_entry(payload.staged_audio_id)
    else:
        audio_core.update_tags_and_cover(
            working_filepath,
            update_dict,
            cover_bytes=cover_bytes,
            cover_mime=cover_mime,
            remove_cover=payload.remove_cover,
        )

    updated_siblings = []
    deleted_track_ids: list[int] = []

    if inherited_non_jpeg_src and cover_bytes and inherited_non_jpeg_src.filepath and os.path.exists(inherited_non_jpeg_src.filepath):
        audio_core.update_tags_and_cover(inherited_non_jpeg_src.filepath, {}, cover_bytes=cover_bytes, cover_mime="image/jpeg", write_nfo=False)
        inh_fresh = audio_core.get_tags(inherited_non_jpeg_src.filepath)
        inherited_non_jpeg_src.has_cover = inh_fresh["has_cover"]
        inherited_non_jpeg_src.cover_hash = inh_fresh["cover_hash"]
        inherited_non_jpeg_src.cover_dimensions = inh_fresh["cover_dimensions"]
        updated_siblings.append(inherited_non_jpeg_src)

    if (payload.remove_cover or payload.cover_url or payload.inherit_cover_track_id) and os.path.isdir(old_album_dir) and not app_state.is_fixed_library_path(working_filepath):
        dir_prefix = old_album_dir.rstrip(os.sep) + os.sep
        dir_candidates = db.query(models.TrackCache).filter(
            models.TrackCache.id != track.id,
            models.TrackCache.filepath.like(f"{dir_prefix}%"),
        ).all()
        for sibling in dir_candidates:
            if os.path.dirname(sibling.filepath) == old_album_dir and os.path.exists(sibling.filepath):
                if payload.remove_cover:
                    audio_core.update_tags_and_cover(sibling.filepath, {}, remove_cover=True, write_nfo=False)
                sib_fresh = audio_core.get_tags(sibling.filepath)
                sibling.has_cover = sib_fresh["has_cover"]
                sibling.cover_hash = sib_fresh["cover_hash"]
                sibling.cover_dimensions = sib_fresh["cover_dimensions"]
                sibling.has_nfo = sib_fresh["has_nfo"]
                updated_siblings.append(sibling)

    incoming_size = os.path.getsize(working_filepath)
    t_lib = app_state.get_music_library_by_id(payload.target_library_id) if payload.target_library_id else None
    c_lib = app_state.resolve_music_library_for_path(working_filepath)
    eff_root = t_lib["path"] if t_lib else c_lib["path"]
    is_fixed_target = app_state.is_fixed_library_path(working_filepath) or (bool(t_lib) and bool(t_lib.get("is_fixed")))
    new_filepath = working_filepath if is_fixed_target else audio_core.organize_track_file(
        working_filepath,
        eff_root,
        force_title_case=False,
        keep_largest_on_conflict=True,
    )
    f_lib = app_state.resolve_music_library_for_path(new_filepath)
    if f_lib and f_lib.get("id"):
        track.library_id = int(f_lib["id"])
    if new_filepath != old_filepath:
        existing_target = (
            db.query(models.TrackCache)
            .filter(models.TrackCache.filepath == new_filepath, models.TrackCache.id != track.id)
            .first()
        )
        if existing_target:
            deleted_track_ids.append(existing_target.id)
            updated_siblings = [s for s in updated_siblings if s.id != existing_target.id]
            db.query(models.TrackFingerprint).filter_by(track_id=existing_target.id).delete()
            db.delete(existing_target)
            db.flush()
            if os.path.exists(new_filepath) and os.path.getsize(new_filepath) != incoming_size:
                db.query(models.TrackFingerprint).filter_by(track_id=track.id).delete()

    if staged_entry is not None and os.path.exists(new_filepath):
        db.query(models.TrackFingerprint).filter_by(track_id=track.id).delete()
        db.flush()
        try:
            with app_state.FPCALC_SEMAPHORE:
                fp_dur, raw_fp = audio_core.compute_fingerprint(new_filepath, raw=True)
            if raw_fp:
                fp_row = models.TrackFingerprint(
                    track_id=track.id,
                    duration=fp_dur,
                    raw_fingerprint=",".join(map(str, raw_fp)),
                )
                db.add(fp_row)
                db.flush()
                db.execute(
                    text("UPDATE track_fingerprints SET fp_tokens = CAST(:toks AS INTEGER[]), fp_bytes = :bin WHERE track_id = :tid"),
                    {
                        "toks": audio_core.compute_fingerprint_tokens(raw_fp),
                        "bin": encode_fp_bytes(raw_fp),
                        "tid": track.id,
                    },
                )
        except Exception as fp_err:
            print(f"[yt-dlp] Impossible de recalculer l'empreinte sur {new_filepath}: {fp_err}", flush=True)
        try:
            with app_state.FPCALC_SEMAPHORE:
                audio_core.ensure_track_replaygain(new_filepath, force=True)
        except Exception as rg_err:
            print(f"[ReplayGain] Erreur recalcul après remplacement sur {new_filepath}: {rg_err}", flush=True)

    track.filepath = new_filepath
    track.filename = os.path.basename(new_filepath)

    fresh = audio_core.get_tags(new_filepath)
    track.title = fresh["title"]
    track.subtitle = fresh.get("subtitle") or ""
    track.artist = fresh["artist"]
    track.album_artist = fresh["album_artist"]
    track.album = fresh["album"]
    track.track_number = fresh["track"]
    track.year = fresh["year"]
    track.genre = fresh["genre"]
    track.bitrate = fresh["bitrate"]
    track.duration = fresh["duration"]
    try:
        track.file_size = os.path.getsize(new_filepath) if new_filepath and os.path.exists(new_filepath) else 0
    except OSError:
        pass
    track.has_cover = fresh["has_cover"]
    track.cover_hash = fresh["cover_hash"]
    track.cover_dimensions = fresh["cover_dimensions"]
    lyrics_target = new_filepath if (new_filepath and os.path.exists(new_filepath)) else working_filepath
    if lyrics_target and os.path.exists(lyrics_target):
        if payload.lyrics is not None:
            audio_core.write_lyrics(lyrics_target, payload.lyrics)
            lyr_now, _ = audio_core.extract_lyrics(lyrics_target)
            fresh["has_lrc"] = bool(lyr_now)
            fresh["has_synced_lrc"] = audio_core.is_synced_lyrics(lyr_now)
        elif preserved_lyrics:
            audio_core.write_lyrics(lyrics_target, preserved_lyrics)
            lyr_now, _ = audio_core.extract_lyrics(lyrics_target)
            fresh["has_lrc"] = bool(lyr_now)
            fresh["has_synced_lrc"] = audio_core.is_synced_lyrics(lyr_now)

    track.bpm = int(fresh.get("bpm") or 0)
    track.mb_track_id = fresh.get("mb_track_id") or ""
    track.mb_album_id = fresh.get("mb_album_id") or ""
    track.mb_release_group_id = fresh.get("mb_release_group_id") or ""
    track.mb_artist_id = fresh.get("mb_artist_id") or ""
    track.mb_album_artist_id = fresh.get("mb_album_artist_id") or ""
    track.has_nfo = fresh["has_nfo"]
    track.has_lrc = bool(fresh.get("has_lrc"))
    track.has_synced_lrc = bool(fresh.get("has_synced_lrc"))
    track.last_modified = datetime.utcnow()

    if new_filepath != old_filepath:
        db.query(models.ImportHistory).filter(
            (models.ImportHistory.track_id == track.id) | (models.ImportHistory.filepath == old_filepath)
        ).update(
            {
                models.ImportHistory.track_id: track.id,
                models.ImportHistory.filepath: new_filepath,
                models.ImportHistory.filename: os.path.basename(new_filepath),
                models.ImportHistory.title: fresh["title"],
                models.ImportHistory.artist: fresh["artist"],
                models.ImportHistory.album: fresh["album"],
            },
            synchronize_session=False,
        )
    app_state.mark_path_as_organized(old_filepath)
    app_state.mark_path_as_organized(new_filepath)
    db.commit()
    if new_filepath != old_filepath:
        app_state.bump_history_version()
    update_atlas_for_track_cover_change(db, old_cover_hash, track.cover_hash or "")
    db.refresh(track)
    for sib in updated_siblings:
        db.refresh(sib)
    if staged_entry is not None or (payload.target_library_id and new_filepath != old_filepath):
        for r_dir in app_state.get_music_root_paths():
            cleanup_orphan_directories(r_dir)
        app_state.invalidate_artist_photos_cache()
    elif "artist" in update_dict or "album_artist" in update_dict:
        app_state.invalidate_artist_photos_cache()
    ver = app_state.bump_library_version()
    notify_jellyfin_paths_updated(
        modified_paths={os.path.dirname(new_filepath)},
        deleted_paths={old_filepath} if (old_filepath and old_filepath != new_filepath) else None,
        db=db,
    )
    return {
        "track": track,
        "updated_tracks": [track, *updated_siblings],
        "deleted_track_ids": deleted_track_ids,
        "library_version": ver,
        "audio_warning": audio_warning,
    }


@router.post("/{track_id}/cover")
async def upload_track_cover(
    track_id: int,
    file: UploadFile = File(...),
    filepath: Optional[str] = Form(None),
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    track = resolve_track_for_edit(db, track_id, filepath)
    _assert_track_not_readonly(track)
    if not track or not os.path.exists(track.filepath):
        raise HTTPException(status_code=404, detail="Fichier introuvable sur le disque")
    old_cover_hash = track.cover_hash or ""
    content = await file.read()
    mime = file.content_type or "image/jpeg"
    audio_core.update_tags_and_cover(track.filepath, {}, cover_bytes=content, cover_mime=mime)
    track.has_cover = True
    chash, cdim = audio_core.get_cover_info(track.filepath)
    track.cover_hash = chash
    track.cover_dimensions = cdim
    track.last_modified = datetime.utcnow()

    album_dir = os.path.dirname(track.filepath)
    updated_siblings = []
    if os.path.isdir(album_dir) and not app_state.is_fixed_library_path(track.filepath):
        dir_prefix = album_dir.rstrip(os.sep) + os.sep
        dir_candidates = db.query(models.TrackCache).filter(
            models.TrackCache.id != track.id,
            models.TrackCache.filepath.like(f"{dir_prefix}%"),
        ).all()
        for sibling in dir_candidates:
            if os.path.dirname(sibling.filepath) == album_dir and os.path.exists(sibling.filepath):
                sib_fresh = audio_core.get_tags(sibling.filepath)
                sibling.has_cover = sib_fresh["has_cover"]
                sibling.cover_hash = sib_fresh["cover_hash"]
                sibling.cover_dimensions = sib_fresh["cover_dimensions"]
                updated_siblings.append(sibling)

    db.commit()
    update_atlas_for_track_cover_change(db, old_cover_hash, chash)
    db.refresh(track)
    for sib in updated_siblings:
        db.refresh(sib)
    ver = app_state.bump_library_version()
    notify_jellyfin_paths_updated(modified_paths={album_dir}, db=db)
    return {
        "status": "ok",
        "has_cover": True,
        "cover_dimensions": cdim,
        "track": track,
        "updated_tracks": [track, *updated_siblings],
        "library_version": ver,
    }


@router.post("/rename-field")
def rename_track_field(
    payload: FieldRenameRequest,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    allowed_fields = {
        "genre": "genre",
        "artist": "artist",
        "album_artist": "album_artist",
        "album": "album",
        "title": "title",
        "year": "year",
    }
    field_key = allowed_fields.get((payload.field or "").strip().lower())
    if not field_key:
        raise HTTPException(status_code=400, detail="Type de champ non supporté")

    src_raw = (payload.source_value or "").strip()
    if not src_raw:
        raise HTTPException(status_code=400, detail="Valeur source requise")

    dst_raw = (payload.target_value or "").strip()
    if field_key == "album":
        dst_norm = audio_core.normalize_album_name(dst_raw)
    elif field_key in ("artist", "album_artist"):
        dst_norm = audio_core.normalize_artist_name(dst_raw)
    elif field_key == "year":
        dst_norm = audio_core.normalize_year(dst_raw)
    elif field_key == "genre":
        dst_norm = audio_core.normalize_genre(dst_raw)
    else:
        dst_norm, _ = audio_core.normalize_track_title(dst_raw)

    all_candidates = db.query(models.TrackCache).all()
    matching_tracks: list[models.TrackCache] = []
    for tr in all_candidates:
        cur_val = (getattr(tr, field_key, None) or "").strip()
        if not cur_val:
            continue
        if field_key == "genre":
            parts = audio_core.split_and_normalize_genres(cur_val)
            matched = any((p == src_raw) if payload.case_sensitive else (p.lower() == src_raw.lower()) for p in parts)
        else:
            matched = (cur_val == src_raw) if payload.case_sensitive else (cur_val.lower() == src_raw.lower())
        if matched:
            matching_tracks.append(tr)

    updated_tracks: list[models.TrackCache] = []
    deleted_track_ids: list[int] = []
    deleted_ids_set: set[int] = set()
    affected_dirs: set[str] = set()
    should_reorganize = field_key in ("artist", "album_artist", "album", "title")

    for tr in matching_tracks:
        if tr.id in deleted_ids_set or not tr.filepath or not os.path.exists(tr.filepath):
            continue

        if field_key == "genre":
            cur_parts = audio_core.split_and_normalize_genres(tr.genre or "")
            replaced_parts = []
            for p in cur_parts:
                is_hit = (p == src_raw) if payload.case_sensitive else (p.lower() == src_raw.lower())
                if is_hit:
                    if dst_norm:
                        replaced_parts.append(dst_norm)
                else:
                    replaced_parts.append(p)
            effective_dst = audio_core.normalize_genre(replaced_parts)
        else:
            effective_dst = dst_norm
        audio_core.update_tags_and_cover(tr.filepath, {field_key: effective_dst}, write_nfo=False)
        old_filepath = tr.filepath
        working_path = old_filepath

        if should_reorganize and not app_state.is_fixed_library_path(working_path):
            c_lib = app_state.resolve_music_library_for_path(working_path)
            eff_root = c_lib["path"] if c_lib and c_lib.get("path") else app_state.MUSIC_DIR
            incoming_size = os.path.getsize(working_path)
            new_path = audio_core.organize_track_file(
                working_path,
                eff_root,
                force_title_case=False,
                keep_largest_on_conflict=True,
                write_nfo=False,
            )
            if new_path != old_filepath:
                existing_target = (
                    db.query(models.TrackCache)
                    .filter(models.TrackCache.filepath == new_path, models.TrackCache.id != tr.id)
                    .first()
                )
                if existing_target:
                    deleted_track_ids.append(existing_target.id)
                    deleted_ids_set.add(existing_target.id)
                    updated_tracks = [u for u in updated_tracks if u.id != existing_target.id]
                    db.query(models.TrackFingerprint).filter_by(track_id=existing_target.id).delete()
                    db.delete(existing_target)
                    db.flush()
                    if os.path.exists(new_path) and os.path.getsize(new_path) != incoming_size:
                        db.query(models.TrackFingerprint).filter_by(track_id=tr.id).delete()
            working_path = new_path

        affected_dirs.add(os.path.dirname(working_path))
        fresh = audio_core.get_tags(working_path)
        tr.filepath = working_path
        tr.filename = os.path.basename(working_path)
        tr.title = fresh["title"]
        tr.artist = fresh["artist"]
        tr.album_artist = fresh["album_artist"]
        tr.album = fresh["album"]
        tr.track_number = fresh["track"]
        tr.year = fresh["year"]
        tr.genre = fresh["genre"]
        tr.bitrate = fresh["bitrate"]
        tr.duration = fresh["duration"]
        try:
            tr.file_size = os.path.getsize(tr.filepath) if tr.filepath and os.path.exists(tr.filepath) else 0
        except OSError:
            pass
        tr.has_cover = fresh["has_cover"]
        tr.cover_hash = fresh["cover_hash"]
        tr.cover_dimensions = fresh["cover_dimensions"]
        tr.has_nfo = fresh["has_nfo"]
        tr.has_lrc = bool(fresh.get("has_lrc"))
        tr.has_synced_lrc = bool(fresh.get("has_synced_lrc"))
        tr.last_modified = datetime.utcnow()
        db.flush()
        updated_tracks.append(tr)

    for album_dir in affected_dirs:
        if not os.path.isdir(album_dir):
            continue
        dir_is_fixed = app_state.is_fixed_library_path(album_dir)
        dir_tracks = [t for t in updated_tracks if os.path.dirname(t.filepath) == album_dir]
        if not dir_tracks:
            continue
        album_val = next((audio_core.normalize_album_name(t.album or "") for t in dir_tracks if audio_core.normalize_album_name(t.album or "")), "")
        artist_val = next((audio_core.normalize_artist_name(t.album_artist or t.artist or "") for t in dir_tracks if audio_core.normalize_artist_name(t.album_artist or t.artist or "")), "")
        year_val = next((audio_core.normalize_year(t.year or "") for t in dir_tracks if audio_core.normalize_year(t.year or "")), "")
        genre_val = next((audio_core.normalize_genre(t.genre or "") for t in dir_tracks if audio_core.normalize_genre(t.genre or "")), "")
        updated_fps = {os.path.abspath(t.filepath) for t in dir_tracks if t.filepath}
        has_unrelated_files = dir_is_fixed and any(
            f.lower().endswith(audio_core.AUDIO_EXTS) and os.path.abspath(os.path.join(album_dir, f)) not in updated_fps
            for f in os.listdir(album_dir)
        )
        can_write_nfo = (not dir_is_fixed) or (bool(album_val) and not has_unrelated_files)
        if can_write_nfo and (os.path.exists(os.path.join(album_dir, "album.nfo")) or album_val):
            audio_core.merge_jellyfin_nfo(
                album_dir,
                {
                    "album": album_val,
                    "album_artist": artist_val,
                    "artist": artist_val,
                    "year": year_val,
                    "genre": genre_val,
                },
                authoritative=True,
            )
            has_nfo_now = os.path.exists(os.path.join(album_dir, "album.nfo"))
            for t in dir_tracks:
                t.has_nfo = has_nfo_now

    db.commit()
    deleted_ids_set = set(deleted_track_ids)
    updated_tracks = [t for t in updated_tracks if t.id not in deleted_ids_set]
    for t in updated_tracks:
        db.refresh(t)

    if should_reorganize:
        for r_dir in app_state.get_music_root_paths():
            cleanup_orphan_directories(r_dir)
        app_state.invalidate_artist_photos_cache()

    ver = app_state.bump_library_version()
    if affected_dirs:
        notify_jellyfin_paths_updated(modified_paths=affected_dirs, db=db)
    return {
        "status": "ok",
        "updated_count": len(updated_tracks),
        "updated_tracks": updated_tracks,
        "deleted_track_ids": deleted_track_ids,
        "library_version": ver,
    }


def _cleanup_empty_dirs(album_dir: str):
    if not album_dir or not os.path.isdir(album_dir):
        return
    if app_state.is_fixed_library_path(album_dir) or app_state.is_path_readonly(album_dir):
        return
    music_roots = {os.path.abspath(r) for r in app_state.get_music_root_paths()}
    if os.path.abspath(album_dir) not in music_roots:
        remaining_audio = [
            f for f in os.listdir(album_dir)
            if f.lower().endswith((".mp3", ".flac", ".m4a", ".ogg", ".wav", ".wma", ".aac"))
        ]
        if not remaining_audio:
            for leftover in os.listdir(album_dir):
                leftover_path = os.path.join(album_dir, leftover)
                if os.path.isfile(leftover_path):
                    os.remove(leftover_path)
            try:
                os.rmdir(album_dir)
                artist_dir = os.path.dirname(album_dir)
                if os.path.isdir(artist_dir) and os.path.abspath(artist_dir) not in music_roots and not os.listdir(artist_dir):
                    os.rmdir(artist_dir)
            except OSError:
                pass


def _finalize_trash_deletion(trash_id: str):
    entry = app_state.PENDING_DELETIONS.pop(trash_id, None)
    if not entry:
        return
    for p_key in ("trash_path", "trash_lrc_path"):
        p_val = entry.get(p_key) or ""
        if p_val and os.path.exists(p_val):
            try:
                os.remove(p_val)
            except OSError:
                pass
    _cleanup_empty_dirs(entry["album_dir"])


@router.post("/{track_id}/soft-delete")
def soft_delete_track(
    track_id: int,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    track = db.query(models.TrackCache).filter_by(id=track_id).first()
    _assert_track_not_readonly(track)
    if not track:
        raise HTTPException(status_code=404, detail="Piste introuvable")

    orig_path = track.filepath
    album_dir = os.path.dirname(orig_path)
    label = f"{track.artist or 'Inconnu'} - {track.title or track.filename}"
    trash_id = uuid.uuid4().hex
    os.makedirs(app_state.TRASH_DIR, exist_ok=True)
    trash_path = os.path.join(app_state.TRASH_DIR, f"{trash_id}_{track.filename}")

    orig_lrc_path = audio_core.find_lrc_file(orig_path) or ""
    trash_lrc_path = ""
    if os.path.exists(orig_path):
        shutil.move(orig_path, trash_path)
    if orig_lrc_path and os.path.isfile(orig_lrc_path):
        trash_lrc_path = os.path.join(app_state.TRASH_DIR, f"{trash_id}_{os.path.basename(orig_lrc_path)}")
        try:
            shutil.move(orig_lrc_path, trash_lrc_path)
        except OSError:
            trash_lrc_path = ""

    db.delete(track)
    db.commit()
    app_state.bump_library_version()

    timer = threading.Timer(22.0, _finalize_trash_deletion, args=[trash_id])
    timer.daemon = True
    app_state.PENDING_DELETIONS[trash_id] = {
        "trash_path": trash_path,
        "trash_lrc_path": trash_lrc_path,
        "orig_lrc_path": orig_lrc_path,
        "orig_path": orig_path,
        "album_dir": album_dir,
        "timer": timer,
    }
    timer.start()

    notify_jellyfin_paths_updated(deleted_paths={orig_path}, modified_paths={album_dir}, db=db)
    return {"trash_id": trash_id, "label": label, "filepath": orig_path}


@router.post("/restore/{trash_id}")
def restore_deleted_track(
    trash_id: str,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    entry = app_state.PENDING_DELETIONS.pop(trash_id, None)
    if not entry:
        raise HTTPException(status_code=404, detail="Délai d'annulation expiré")

    entry["timer"].cancel()
    orig_path = entry["orig_path"]
    trash_path = entry["trash_path"]
    trash_lrc_path = entry.get("trash_lrc_path") or ""
    orig_lrc_path = entry.get("orig_lrc_path") or audio_core.get_lrc_filepath(orig_path)

    if os.path.exists(trash_path):
        os.makedirs(os.path.dirname(orig_path), exist_ok=True)
        shutil.move(trash_path, orig_path)
    if trash_lrc_path and os.path.isfile(trash_lrc_path):
        os.makedirs(os.path.dirname(orig_lrc_path), exist_ok=True)
        try:
            shutil.move(trash_lrc_path, orig_lrc_path)
        except OSError:
            pass

    if not os.path.exists(orig_path):
        raise HTTPException(status_code=404, detail="Fichier introuvable dans la corbeille")

    tags = audio_core.get_tags(orig_path)
    restored = models.TrackCache(
        filepath=orig_path,
        filename=os.path.basename(orig_path),
        title=tags["title"],
        subtitle=tags.get("subtitle") or "",
        artist=tags["artist"],
        album_artist=tags["album_artist"],
        album=tags["album"],
        track_number=tags["track"],
        year=tags["year"],
        genre=tags["genre"],
        bitrate=tags["bitrate"],
        duration=tags["duration"],
        has_cover=tags["has_cover"],
        cover_hash=tags["cover_hash"],
        cover_dimensions=tags["cover_dimensions"],
        has_nfo=tags["has_nfo"],
        has_lrc=bool(tags.get("has_lrc")),
        has_synced_lrc=bool(tags.get("has_synced_lrc")),
        last_modified=datetime.utcnow(),
    )
    db.add(restored)
    db.commit()
    db.refresh(restored)
    app_state.bump_library_version()
    notify_jellyfin_paths_updated(created_paths={orig_path}, modified_paths={os.path.dirname(orig_path)}, db=db)
    return restored


@router.delete("/{track_id}")
def delete_track_file(
    track_id: int,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    track = db.query(models.TrackCache).filter_by(id=track_id).first()
    _assert_track_not_readonly(track)
    if not track:
        raise HTTPException(status_code=404, detail="Piste introuvable")

    filepath = track.filepath
    if os.path.exists(filepath):
        os.remove(filepath)

    audio_core.delete_lrc_file(filepath)
    _cleanup_empty_dirs(os.path.dirname(filepath))
    db.query(models.TrackFingerprint).filter_by(track_id=track.id).delete()
    alb_dir_del = os.path.dirname(filepath)
    db.delete(track)
    db.commit()
    app_state.bump_library_version()
    notify_jellyfin_paths_updated(deleted_paths={filepath}, modified_paths={alb_dir_del}, db=db)
    return {"status": "deleted"}