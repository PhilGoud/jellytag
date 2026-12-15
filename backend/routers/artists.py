import os
import uuid
from datetime import datetime
from typing import Optional
import requests
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session
from .. import audio_core, database, models
from .. import state as app_state
from ..services.media_organizer import cleanup_orphan_directories
from .system import notify_jellyfin_paths_updated

router = APIRouter(prefix="/api/artists", tags=["artists"])


def _get_artist_sample_paths(db: Session, artist_name: str) -> list[str]:
    low = (artist_name or "").strip().lower()
    if not low:
        return []
    rows = db.query(models.TrackCache.filepath, models.TrackCache.artist, models.TrackCache.album_artist).all()
    return [
        r.filepath for r in rows
        if r.filepath and (
            (r.artist or "").strip().lower() == low
            or (r.album_artist or "").strip().lower() == low
        )
    ]


def warm_artist_photos_cache(db: Session) -> dict:
    """Construit et met en cache la carte des photos d'artistes en une passe."""
    with app_state.ARTIST_PHOTOS_LOCK:
        if app_state.ARTIST_PHOTOS_CACHE is not None:
            return app_state.ARTIST_PHOTOS_CACHE

    dir_by_lower: dict[str, str] = {}
    if os.path.isdir(app_state.MUSIC_DIR):
        try:
            for entry in os.listdir(app_state.MUSIC_DIR):
                full_p = os.path.join(app_state.MUSIC_DIR, entry)
                if os.path.isdir(full_p):
                    dir_by_lower[entry.lower()] = full_p
        except OSError:
            pass

    rows = db.execute(text("""
        SELECT DISTINCT trim(val) AS art_name
        FROM (
            SELECT artist AS val FROM tracks
            UNION ALL
            SELECT album_artist AS val FROM tracks
        ) u
        WHERE nullif(trim(coalesce(val, '')), '') IS NOT NULL
          AND lower(trim(val)) NOT IN ('artiste inconnu', 'inconnu', 'various artists')
    """)).fetchall()
    unique_artists = [r[0] for r in rows if r[0]]

    result = {}
    for art_name in unique_artists:
        clean_dir_name = audio_core.clean_filename(art_name).lower()
        art_dir = dir_by_lower.get(clean_dir_name)
        if not art_dir:
            continue
        info = audio_core.get_artist_photo_info(art_dir)
        if info["has_photo"]:
            result[art_name] = {
                "has_photo": True,
                "dimensions": info["dimensions"],
                "filename": info["filename"],
                "folder_path": art_dir,
            }

    with app_state.ARTIST_PHOTOS_LOCK:
        app_state.ARTIST_PHOTOS_CACHE = result
    return result


@router.get("/photos")
def list_artists_photos(
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    """Recense les photos d'artistes existantes en une passe avec cache mémoire."""
    return warm_artist_photos_cache(db)


@router.get("/photo")
def get_artist_photo(
    artist: str = "",
    thumb: bool = False,
    db: Session = Depends(database.get_db),
):
    sample_paths = _get_artist_sample_paths(db, artist)
    art_dir = audio_core.find_artist_dir(app_state.MUSIC_DIR, artist, sample_paths, create=False)
    if art_dir and app_state.is_fixed_library_path(art_dir):
        raise HTTPException(status_code=404, detail="Aucune photo d'artiste")
    info = audio_core.get_artist_photo_info(art_dir)
    if not info["has_photo"] or not os.path.exists(info["filepath"]):
        raise HTTPException(status_code=404, detail="Aucune photo d'artiste")

    cache_headers = {"Cache-Control": "public, max-age=86400"}
    ext = info["filepath"].lower().rsplit(".", 1)[-1]
    mime = "image/png" if ext == "png" else ("image/webp" if ext == "webp" else "image/jpeg")

    if thumb:
        os.makedirs(app_state.COVER_CACHE_DIR, exist_ok=True)
        thumb_path = os.path.join(app_state.COVER_CACHE_DIR, f"artist_thumb_{info['hash']}.jpg")
        if not os.path.exists(thumb_path):
            with open(info["filepath"], "rb") as f:
                raw_data = f.read()
            thumb_bytes = audio_core.make_cover_thumbnail(raw_data, size=200)
            if thumb_bytes:
                tmp_path = f"{thumb_path}.{uuid.uuid4().hex}.tmp"
                with open(tmp_path, "wb") as f:
                    f.write(thumb_bytes)
                os.replace(tmp_path, thumb_path)
        if os.path.exists(thumb_path):
            return FileResponse(thumb_path, media_type="image/jpeg", headers=cache_headers)

    return FileResponse(info["filepath"], media_type=mime, headers=cache_headers)


def _assert_artist_not_readonly(artist_name: str) -> None:
    clean = (artist_name or "").strip()
    if not clean:
        return
    try:
        libs = app_state.get_music_libraries() if hasattr(app_state, "get_music_libraries") else []
        for lib in libs:
            if lib.get("readonly") or app_state.is_path_readonly(lib.get("path")):
                root = lib.get("path") or ""
                if root and app_state.is_path_readonly(os.path.join(root, clean)):
                    raise HTTPException(status_code=403, detail="Bibliothèque ou dossier artiste en lecture seule (:ro).")
    except HTTPException:
        raise
    except Exception:
        pass

@router.post("/photo")
async def save_artist_photo_endpoint(
    artist: str = Form(...),
    photo_url: Optional[str] = Form(None),
    remove_photo: bool = Form(False),
    photo_file: Optional[UploadFile] = File(None),
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    clean_artist = (artist or "").strip()
    if not clean_artist:
        raise HTTPException(status_code=400, detail="Nom d'artiste requis")

    sample_paths = _get_artist_sample_paths(db, clean_artist)

    if remove_photo:
        art_dir = audio_core.find_artist_dir(app_state.MUSIC_DIR, clean_artist, sample_paths, create=False)
        audio_core.delete_artist_photo(art_dir)
        app_state.invalidate_artist_photos_cache()
        if art_dir:
            notify_jellyfin_paths_updated(modified_paths={art_dir}, db=db)
        return {
            "artist": clean_artist,
            "has_photo": False,
            "dimensions": "",
            "filename": "",
            "folder_path": art_dir or os.path.join(app_state.MUSIC_DIR, audio_core.clean_filename(clean_artist)),
        }

    img_bytes = None
    img_mime = "image/jpeg"

    if photo_file is not None:
        raw = await photo_file.read()
        if raw and audio_core.get_image_dimensions(raw):
            img_bytes = raw
            raw_ct = (photo_file.content_type or "").split(";")[0].strip().lower()
            if raw_ct.startswith("image/"):
                img_mime = raw_ct
            elif raw.startswith(b"\x89PNG\r\n\x1a\n"):
                img_mime = "image/png"
    elif photo_url:
        try:
            r = requests.get(
                photo_url,
                headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
                timeout=10,
            )
            if r.status_code == 200 and r.content and audio_core.get_image_dimensions(r.content):
                img_bytes = r.content
                raw_ct = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                if raw_ct.startswith("image/"):
                    img_mime = raw_ct
                elif r.content.startswith(b"\x89PNG\r\n\x1a\n"):
                    img_mime = "image/png"
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Impossible de télécharger l'image : {e}")

    if not img_bytes:
        raise HTTPException(status_code=400, detail="Aucune image valide fournie")

    only_fixed_samples = bool(sample_paths) and all(app_state.is_fixed_library_path(p) for p in sample_paths)
    art_dir = audio_core.find_artist_dir(app_state.MUSIC_DIR, clean_artist, sample_paths, create=not only_fixed_samples)
    if not art_dir or app_state.is_fixed_library_path(art_dir):
        raise HTTPException(status_code=403, detail="Création ou modification de dossier artiste désactivée en bibliothèque fixe.")

    saved_path = audio_core.save_artist_photo(art_dir, img_bytes, img_mime)
    info = audio_core.get_artist_photo_info(art_dir)
    app_state.invalidate_artist_photos_cache()
    notify_jellyfin_paths_updated(modified_paths={art_dir}, db=db)
    return {
        "artist": clean_artist,
        "has_photo": True,
        "dimensions": info["dimensions"],
        "filename": os.path.basename(saved_path),
        "folder_path": art_dir,
    }


@router.get("/albums")
def get_artist_local_albums(
    artist: str = "",
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    """Retourne les albums locaux d'un artiste avec meilleure pochette et pistes associées."""
    clean = (artist or "").strip()
    if not clean:
        return []
    low = clean.lower()
    rows = (
        db.query(models.TrackCache)
        .filter(text("lower(trim(coalesce(artist, ''))) = :art OR lower(trim(coalesce(album_artist, ''))) = :art"))
        .params(art=low)
        .all()
    )

    def _dim_area(dim_str: str) -> int:
        if not dim_str or "x" not in dim_str:
            return 0
        try:
            w, h = dim_str.lower().split("x", 1)
            return int(w) * int(h)
        except Exception:
            return 0

    albums_map: dict[str, dict] = {}
    for t in rows:
        alb = (t.album or "").strip()
        if not alb:
            continue
        k = alb.lower()
        if k not in albums_map:
            albums_map[k] = {
                "album": alb,
                "year": "",
                "cover_track_id": None,
                "cover_hash": "",
                "cover_dimensions": "",
                "_cover_area": -1,
                "tracks": [],
            }
        entry = albums_map[k]
        if not entry["year"] and t.year and t.year != "0000":
            entry["year"] = t.year
        if t.has_cover:
            area = _dim_area(t.cover_dimensions or "")
            if entry["cover_track_id"] is None or area > entry["_cover_area"]:
                entry["cover_track_id"] = t.id
                entry["cover_hash"] = t.cover_hash or ""
                entry["cover_dimensions"] = t.cover_dimensions or ""
                entry["_cover_area"] = area
        entry["tracks"].append({
            "id": t.id,
            "filepath": t.filepath,
            "filename": t.filename,
            "title": t.title,
            "artist": t.artist,
            "album_artist": t.album_artist,
            "album": t.album,
            "track_number": t.track_number,
            "year": t.year,
            "genre": t.genre,
            "bitrate": t.bitrate,
            "duration": t.duration,
            "file_size": t.file_size,
            "codec": getattr(t, "codec", ""),
            "quality_tier": getattr(t, "quality_tier", ""),
            "has_cover": bool(t.has_cover),
            "cover_hash": t.cover_hash or "",
            "cover_dimensions": t.cover_dimensions or "",
            "has_nfo": bool(t.has_nfo),
            "has_lrc": bool(getattr(t, "has_lrc", False)),
            "has_synced_lrc": bool(getattr(t, "has_synced_lrc", False)),
        })

    result = []
    for entry in albums_map.values():
        entry.pop("_cover_area", None)
        entry["track_count"] = len(entry["tracks"])
        result.append(entry)
    result.sort(key=lambda x: x["album"].lower())
    return result


@router.get("/discography")
def get_artist_discography(
    artist: str = "",
    user: str = Depends(app_state.verify_token),
):
    clean = (artist or "").strip()
    if not clean:
        return []
    return audio_core.search_artist_discography(clean)


class ArtistMergeRequest(BaseModel):
    target_artist: str
    source_artist: str


@router.post("/merge")
def merge_artists(
    payload: ArtistMergeRequest,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    """Fusionne toutes les pistes de l'artiste source vers l'artiste cible, réorganise les dossiers et met à jour les .nfo."""
    target_name = (payload.target_artist or "").strip()
    source_name = (payload.source_artist or "").strip()
    if not target_name or not source_name or target_name == source_name:
        raise HTTPException(status_code=400, detail="Artistes source et cible invalides")

    matching_tracks = (
        db.query(models.TrackCache)
        .filter(text("lower(trim(coalesce(artist, ''))) = :src OR lower(trim(coalesce(album_artist, ''))) = :src"))
        .params(src=source_name.lower())
        .all()
    )

    exact_src_paths = [
        t.filepath for t in matching_tracks
        if t.filepath and (
            (t.artist or "").strip() == source_name
            or (t.album_artist or "").strip() == source_name
        )
    ]
    src_sample_paths = exact_src_paths or [t.filepath for t in matching_tracks if t.filepath]
    src_art_dir = audio_core.find_artist_dir(app_state.MUSIC_DIR, source_name, src_sample_paths, create=False)
    src_photo_info = audio_core.get_artist_photo_info(src_art_dir)

    updated_tracks = []
    deleted_track_ids: list[int] = []
    affected_dirs = set()

    for track in matching_tracks:
        if not track.filepath or not os.path.exists(track.filepath):
            continue

        tags_to_apply = {}
        if (track.artist or "").strip().lower() == source_name.lower():
            tags_to_apply["artist"] = target_name
        if (track.album_artist or "").strip().lower() == source_name.lower():
            tags_to_apply["album_artist"] = target_name

        if tags_to_apply:
            audio_core.update_tags_and_cover(track.filepath, tags_to_apply, write_nfo=False)

        old_filepath = track.filepath
        incoming_size = os.path.getsize(old_filepath)
        if app_state.is_fixed_library_path(old_filepath):
            new_path = old_filepath
        else:
            c_lib = app_state.resolve_music_library_for_path(old_filepath)
            eff_root = c_lib["path"] if c_lib and c_lib.get("path") else app_state.MUSIC_DIR
            new_path = audio_core.organize_track_file(
                old_filepath,
                eff_root,
                force_title_case=False,
                keep_largest_on_conflict=True,
                write_nfo=False,
            )

        if new_path != old_filepath:
            existing_target = (
                db.query(models.TrackCache)
                .filter(models.TrackCache.filepath == new_path, models.TrackCache.id != track.id)
                .first()
            )
            if existing_target:
                deleted_track_ids.append(existing_target.id)
                db.query(models.TrackFingerprint).filter_by(track_id=existing_target.id).delete()
                db.delete(existing_target)
                db.flush()
                if os.path.exists(new_path) and os.path.getsize(new_path) != incoming_size:
                    db.query(models.TrackFingerprint).filter_by(track_id=track.id).delete()

        affected_dirs.add(os.path.dirname(new_path))
        fresh = audio_core.get_tags(new_path)

        track.filepath = new_path
        track.filename = os.path.basename(new_path)
        track.title = fresh["title"]
        track.artist = fresh["artist"]
        track.album_artist = fresh["album_artist"]
        track.album = fresh["album"]
        track.track_number = fresh["track"]
        track.year = fresh["year"]
        track.genre = fresh["genre"]
        track.bitrate = fresh["bitrate"]
        track.duration = fresh["duration"]
        try:
            track.file_size = os.path.getsize(track.filepath) if track.filepath and os.path.exists(track.filepath) else 0
        except OSError:
            pass
        track.has_cover = fresh["has_cover"]
        track.cover_hash = fresh["cover_hash"]
        track.cover_dimensions = fresh["cover_dimensions"]
        track.has_nfo = fresh["has_nfo"]
        track.has_lrc = bool(fresh.get("has_lrc"))
        track.has_synced_lrc = bool(fresh.get("has_synced_lrc"))
        track.last_modified = datetime.utcnow()
        updated_tracks.append(track)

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

    # Transfère la photo de l'artiste source si l'artiste cible n'en possède pas encore
    if src_photo_info["has_photo"] and os.path.exists(src_photo_info["filepath"]):
        dst_sample_paths = [t.filepath for t in updated_tracks if t.filepath]
        only_fixed_dst = bool(dst_sample_paths) and all(app_state.is_fixed_library_path(p) for p in dst_sample_paths)
        dst_art_dir = audio_core.find_artist_dir(app_state.MUSIC_DIR, target_name, dst_sample_paths, create=not only_fixed_dst)
        if dst_art_dir and not app_state.is_fixed_library_path(dst_art_dir) and not audio_core.get_artist_photo_info(dst_art_dir)["has_photo"]:
            try:
                with open(src_photo_info["filepath"], "rb") as f:
                    img_data = f.read()
                ext = src_photo_info["filepath"].lower().rsplit(".", 1)[-1]
                mime = "image/png" if ext == "png" else "image/jpeg"
                audio_core.save_artist_photo(dst_art_dir, img_data, mime)
            except OSError:
                pass

    db.commit()
    deleted_ids_set = set(deleted_track_ids)
    updated_tracks = [t for t in updated_tracks if t.id not in deleted_ids_set]
    for t in updated_tracks:
        db.refresh(t)

    cleanup_orphan_directories(app_state.MUSIC_DIR)
    app_state.invalidate_artist_photos_cache()
    app_state.bump_library_version()
    if affected_dirs:
        notify_jellyfin_paths_updated(modified_paths=affected_dirs, deleted_paths={src_art_dir} if src_art_dir else None, db=db)
    return {
        "merged_count": len(updated_tracks),
        "target_artist": target_name,
        "updated_tracks": updated_tracks,
        "deleted_track_ids": deleted_track_ids,
    }