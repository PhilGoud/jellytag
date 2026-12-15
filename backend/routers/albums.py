import os
from datetime import datetime
from typing import Optional
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session
from .. import audio_core, database, models
from .. import state as app_state
from ..services.cover_atlas import find_best_album_cover_track, update_atlas_for_track_cover_change
from ..services.tracklist_reconciler import reconcile_draft_tracks_with_api
import json
import time
import requests
from fastapi import File, Form, HTTPException, UploadFile
from ..services.media_organizer import cleanup_orphan_directories
from .system import notify_jellyfin_paths_updated
from .tracks import heal_track_filepath, is_music_mount_alive, resolve_track_for_edit
router = APIRouter(prefix="/api/albums", tags=["albums"])

def _is_readonly_library_path(fp: str) -> bool:
    if app_state.is_path_readonly(fp):
        return True
    abs_fp = os.path.abspath(fp or "")
    for lib in app_state.get_music_libraries_snapshot():
        if lib.get("path"):
            root = os.path.abspath(lib["path"]).rstrip("/") + "/"
            if (abs_fp.startswith(root) or abs_fp == os.path.abspath(lib["path"])) and (lib.get("readonly") or app_state.is_path_readonly(lib["path"])):
                return True
    return False


def _is_fixed_library_path(fp: str) -> bool:
    abs_fp = os.path.abspath(fp or "")
    for lib in app_state.get_music_libraries_snapshot():
        if bool(lib.get("is_fixed")) and lib.get("path"):
            root = os.path.abspath(lib["path"]).rstrip("/") + "/"
            if abs_fp.startswith(root) or abs_fp == os.path.abspath(lib["path"]):
                return True
    return False



class AlbumNfoLookupRequest(BaseModel):
    track_ids: list[int] = []


@router.post("/nfo-info")
def get_album_nfo_info(
    payload: AlbumNfoLookupRequest,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    clean_ids = [int(x) for x in (payload.track_ids or []) if str(x).isdigit()][:500]
    if not clean_ids:
        return {"rating": "", "review": "", "mb_album_id": "", "mb_release_group_id": ""}
    rows = db.query(models.TrackCache).filter(models.TrackCache.id.in_(clean_ids)).all()
    checked_dirs: set[str] = set()
    for tr in rows:
        fp = heal_track_filepath(db, tr)
        if not fp:
            continue
        d = os.path.dirname(fp)
        if d in checked_dirs:
            continue
        checked_dirs.add(d)
        info = audio_core.read_album_nfo_editorial(d)
        if info["rating"] or info["review"] or info["mb_album_id"]:
            return info
    return {"rating": "", "review": "", "mb_album_id": "", "mb_release_group_id": ""}


class ReconcileTracklistRequest(BaseModel):
    draft_tracks: list[dict]
    api_tracks: list[dict] = []
    in_flight_api_indices: list[int] = []


@router.post("/reconcile-tracklist")
def reconcile_album_tracklist(
    payload: ReconcileTracklistRequest,
    user: str = Depends(app_state.verify_token),
):
    return reconcile_draft_tracks_with_api(
        draft_tracks=payload.draft_tracks,
        api_tracks=payload.api_tracks,
        in_flight_api_indices=payload.in_flight_api_indices,
    )

@router.get("/suggest-cover")
def suggest_album_cover(
    album: str = "",
    artist: str = "",
    exclude_track_id: int = 0,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    best = find_best_album_cover_track(
        db,
        album_name=album,
        artist_name=artist,
        exclude_track_id=exclude_track_id,
        check_disk=False,
    )
    if not best:
        return {"found": False, "track": None}
    return {
        "found": True,
        "track": {
            "id": best.id,
            "cover_hash": best.cover_hash or "",
            "cover_dimensions": best.cover_dimensions or "",
            "album": best.album or "",
            "artist": best.artist or "",
        },
    }
class AlbumMergeRequest(BaseModel):
    target_track_ids: list[int]
    source_track_ids: list[int]
    target_artist: str
    target_album: str
    sample_cover_track_id: Optional[int] = None


@router.post("/merge")
def merge_albums(
    payload: AlbumMergeRequest,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    """Fusionne les pistes de l'album source vers l'album cible et harmonise nom d'album, année, pochette et .nfo."""
    target_cover_bytes = None
    target_cover_mime = "image/jpeg"

    if payload.sample_cover_track_id:
        sample = db.query(models.TrackCache).filter_by(id=payload.sample_cover_track_id).first()
        sample_fp = heal_track_filepath(db, sample) if sample else ""
        if sample_fp:
            raw_cov, raw_mime = audio_core.extract_cover_bytes(sample_fp)
            target_cover_bytes, target_cover_mime = audio_core.normalize_cover_to_jpeg(raw_cov, raw_mime)

    def _valid_year(val: Optional[str]) -> str:
        return audio_core.normalize_year(val or "")

    target_db_tracks = (
        db.query(models.TrackCache).filter(models.TrackCache.id.in_(payload.target_track_ids)).all()
        if payload.target_track_ids else []
    )
    source_db_tracks = (
        db.query(models.TrackCache).filter(models.TrackCache.id.in_(payload.source_track_ids)).all()
        if payload.source_track_ids else []
    )

    target_year = next((_valid_year(t.year) for t in target_db_tracks if _valid_year(t.year)), "")
    source_year = next((_valid_year(t.year) for t in source_db_tracks if _valid_year(t.year)), "")
    harmonized_year = target_year or source_year

    remove_cover = target_cover_bytes is None
    updated_tracks = []
    deleted_track_ids: list[int] = []

    for tid in payload.source_track_ids:
        track = db.query(models.TrackCache).filter_by(id=tid).first()
        if not track or not os.path.exists(track.filepath):
            continue

        tags_to_apply = {"album": payload.target_album}
        if payload.target_artist and payload.target_artist != "Inconnu":
            tags_to_apply["album_artist"] = payload.target_artist
            if not (track.artist or "").strip() or (track.artist or "").strip().lower() == "artiste inconnu":
                tags_to_apply["artist"] = payload.target_artist
        if harmonized_year:
            tags_to_apply["year"] = harmonized_year

        audio_core.update_tags_and_cover(
            track.filepath,
            tags_to_apply,
            cover_bytes=target_cover_bytes,
            cover_mime=target_cover_mime,
            remove_cover=remove_cover,
        )
        old_filepath = track.filepath
        incoming_size = os.path.getsize(old_filepath)
        new_path = track.filepath if (_is_fixed_library_path(track.filepath) or _is_readonly_library_path(track.filepath) or _is_readonly_library_path(app_state.MUSIC_DIR)) else audio_core.organize_track_file(
            old_filepath,
            app_state.MUSIC_DIR,
            force_title_case=False,
            keep_largest_on_conflict=True,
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
        track.has_cover = fresh["has_cover"]
        track.cover_hash = fresh["cover_hash"]
        track.cover_dimensions = fresh["cover_dimensions"]
        track.has_nfo = fresh["has_nfo"]
        track.has_lrc = bool(fresh.get("has_lrc"))
        track.has_synced_lrc = bool(fresh.get("has_synced_lrc"))
        track.last_modified = datetime.utcnow()
        updated_tracks.append(track)

    for tid in payload.target_track_ids:
        track = db.query(models.TrackCache).filter_by(id=tid).first()
        if not track or not os.path.exists(track.filepath):
            continue

        target_tags = {"album": payload.target_album}
        if payload.target_artist and payload.target_artist != "Inconnu":
            target_tags["album_artist"] = payload.target_artist
        if harmonized_year:
            target_tags["year"] = harmonized_year

        audio_core.update_tags_and_cover(
            track.filepath,
            target_tags if not _valid_year(track.year) else {},
            cover_bytes=target_cover_bytes,
            cover_mime=target_cover_mime,
            remove_cover=remove_cover,
        )
        if harmonized_year and not _is_fixed_library_path(os.path.dirname(track.filepath)):
            audio_core.merge_jellyfin_nfo(os.path.dirname(track.filepath), target_tags)

        fresh = audio_core.get_tags(track.filepath)
        track.year = fresh["year"]
        track.has_cover = fresh["has_cover"]
        track.cover_hash = fresh["cover_hash"]
        track.cover_dimensions = fresh["cover_dimensions"]
        track.has_nfo = fresh["has_nfo"]
        track.has_lrc = bool(fresh.get("has_lrc"))
        track.has_synced_lrc = bool(fresh.get("has_synced_lrc"))
        track.last_modified = datetime.utcnow()
        updated_tracks.append(track)

    db.commit()
    update_atlas_for_track_cover_change(db, "", "")
    deleted_ids_set = set(deleted_track_ids)
    updated_tracks = [t for t in updated_tracks if t.id not in deleted_ids_set]
    for t in updated_tracks:
        db.refresh(t)

    app_state.bump_library_version()
    notify_jellyfin_paths_updated(
        modified_paths={os.path.dirname(t.filepath) for t in updated_tracks if t.filepath},
        db=db,
    )
    return {
        "merged_count": len(payload.source_track_ids),
        "harmonized_year": harmonized_year,
        "updated_tracks": updated_tracks,
        "deleted_track_ids": deleted_track_ids,
    }

@router.post("/update")
async def update_album_batch(
    track_ids: str = Form(...),
    track_filepaths: Optional[str] = Form(None),
    track_overrides: Optional[str] = Form(None),
    album_group_id: Optional[str] = Form(None),
    artist: Optional[str] = Form(None),
    album_artist: Optional[str] = Form(None),
    album: Optional[str] = Form(None),
    year: Optional[str] = Form(None),
    genre: Optional[str] = Form(None),
    rating: Optional[str] = Form(None),
    review: Optional[str] = Form(None),
    mb_album_id: Optional[str] = Form(None),
    mb_release_group_id: Optional[str] = Form(None),
    mb_album_artist_id: Optional[str] = Form(None),
    target_library_id: Optional[int] = Form(None),
    cover_url: Optional[str] = Form(None),
    selected_cover_track_id: Optional[int] = Form(None),
    remove_cover: bool = Form(False),
    cover_file: Optional[UploadFile] = File(None),
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    try:
        ids = [int(x) for x in json.loads(track_ids)]
    except Exception:
        raise HTTPException(status_code=400, detail="Liste de pistes invalide")

    fallback_paths: list[str] = []
    if track_filepaths:
        try:
            fallback_paths = [str(p or "") for p in json.loads(track_filepaths)]
        except Exception:
            fallback_paths = []

    overrides_by_id: dict[int, dict] = {}
    if track_overrides:
        try:
            raw_ov = json.loads(track_overrides)
            if isinstance(raw_ov, dict):
                for k, v in raw_ov.items():
                    if isinstance(v, dict):
                        overrides_by_id[int(k)] = v
        except Exception:
            overrides_by_id = {}

    if not ids and not (album_group_id and album_group_id.strip()):
        raise HTTPException(status_code=400, detail="Aucune piste sélectionnée")

    apply_cover = False
    do_remove_cover = False
    cover_bytes = None
    cover_mime = "image/jpeg"

    if remove_cover:
        apply_cover = True
        do_remove_cover = True
    elif cover_file is not None:
        raw_bytes = await cover_file.read()
        if raw_bytes and audio_core.get_image_dimensions(raw_bytes):
            cover_bytes, cover_mime = audio_core.normalize_cover_to_jpeg(raw_bytes, cover_file.content_type or "image/jpeg")
            apply_cover = bool(cover_bytes)
        if not apply_cover:
            raise HTTPException(status_code=400, detail="Fichier pochette invalide ou non décodable")
    elif cover_url:
        try:
            r = requests.get(cover_url, headers={"User-Agent": "Mozilla/5.0 Jellytag/1.0"}, timeout=10)
            if r.status_code == 200 and r.content and audio_core.get_image_dimensions(r.content):
                cover_bytes, cover_mime = audio_core.normalize_cover_to_jpeg(r.content)
                apply_cover = bool(cover_bytes)
        except Exception as e:
            print(f"Erreur téléchargement pochette album: {e}", flush=True)
        if not apply_cover:
            raise HTTPException(status_code=400, detail="Impossible de télécharger ou décoder la pochette distante")
    elif selected_cover_track_id:
        src_track = db.query(models.TrackCache).filter_by(id=selected_cover_track_id).first()
        src_fp = heal_track_filepath(db, src_track) if src_track else ""
        if not src_fp and src_track and src_track.cover_hash and src_track.cover_hash != "none":
            alt_tracks = db.query(models.TrackCache).filter(
                models.TrackCache.cover_hash == src_track.cover_hash,
                models.TrackCache.id != src_track.id,
            ).all()
            for alt in alt_tracks:
                cand_fp = heal_track_filepath(db, alt)
                if cand_fp:
                    src_fp = cand_fp
                    break
        if src_fp:
            extracted_bytes, extracted_mime = audio_core.extract_cover_bytes(src_fp)
            if extracted_bytes:
                cover_bytes, cover_mime = audio_core.normalize_cover_to_jpeg(extracted_bytes, extracted_mime)
                apply_cover = bool(cover_bytes)
        if not apply_cover:
            raise HTTPException(status_code=400, detail="Impossible de lire la pochette source sélectionnée sur le disque")

    updated_tracks = []
    deleted_track_ids: list[int] = []
    deleted_ids_set: set[int] = set()
    processed_ids: set[int] = set()
    affected_dirs = set()
    old_cover_hashes = set()

    mount_ok = is_music_mount_alive()
    for idx_tid, tid in enumerate(ids):
        if int(tid) in deleted_ids_set or int(tid) in processed_ids:
            continue
        fb_fp = fallback_paths[idx_tid] if idx_tid < len(fallback_paths) else None
        track = resolve_track_for_edit(db, tid, fb_fp, excluded_ids=deleted_ids_set)
        if not track or not track.filepath or not os.path.exists(track.filepath):
            if mount_ok:
                stale_tr = db.query(models.TrackCache).filter_by(id=int(tid)).first()
                if stale_tr and not heal_track_filepath(db, stale_tr):
                    deleted_track_ids.append(stale_tr.id)
                    deleted_ids_set.add(stale_tr.id)
                    db.query(models.TrackFingerprint).filter_by(track_id=stale_tr.id).delete(synchronize_session=False)
                    db.delete(stale_tr)
                    db.flush()
            continue
        if track.id in deleted_ids_set or track.id in processed_ids:
            continue
        if track.cover_hash and track.cover_hash != "none":
            old_cover_hashes.add(track.cover_hash)

        tags_update = {}
        if artist is not None:
            tags_update["artist"] = artist.strip()
        if album_artist is not None:
            tags_update["album_artist"] = album_artist.strip()
        if album is not None:
            norm_alb_target = audio_core.normalize_album_name(album)
            tags_update["album"] = norm_alb_target
            if (
                track.album
                and norm_alb_target.lower() != (track.album or "").strip().lower()
                and mb_album_id is None
            ):
                tags_update["mb_album_id"] = ""
                tags_update["mb_release_group_id"] = ""
        if year is not None:
            tags_update["year"] = audio_core.normalize_year(year)
        if genre is not None:
            tags_update["genre"] = audio_core.normalize_genre(genre)
        if mb_album_id is not None:
            tags_update["mb_album_id"] = audio_core.normalize_mbid(mb_album_id)
        if mb_release_group_id is not None:
            tags_update["mb_release_group_id"] = audio_core.normalize_mbid(mb_release_group_id)
        if mb_album_artist_id is not None:
            tags_update["mb_album_artist_id"] = audio_core.normalize_mbid(mb_album_artist_id)

        ov = overrides_by_id.get(int(tid)) or {}
        if "title" in ov and ov["title"] is not None:
            clean_t, _ = audio_core.normalize_track_title(str(ov["title"]))
            tags_update["title"] = clean_t or str(ov["title"]).strip()
        if "artist" in ov and ov["artist"] is not None:
            tags_update["artist"] = str(ov["artist"]).strip()
        if "track_number" in ov and ov["track_number"] is not None:
            tags_update["track_number"] = str(ov["track_number"]).strip()

        audio_core.update_tags_and_cover(
            track.filepath,
            tags_update,
            cover_bytes=cover_bytes if apply_cover else None,
            cover_mime=cover_mime,
            remove_cover=do_remove_cover,
        )

        old_filepath = track.filepath
        incoming_size = os.path.getsize(old_filepath)
        t_lib_a = app_state.get_music_library_by_id(target_library_id) if target_library_id else None
        c_lib_a = app_state.resolve_music_library_for_path(old_filepath)
        eff_root_a = t_lib_a["path"] if t_lib_a else c_lib_a["path"]
        new_filepath = track.filepath if (_is_fixed_library_path(track.filepath) or _is_readonly_library_path(track.filepath) or _is_readonly_library_path(eff_root_a)) else audio_core.organize_track_file(
            old_filepath,
            eff_root_a,
            force_title_case=False,
            keep_largest_on_conflict=True,
        )
        f_lib_a = app_state.resolve_music_library_for_path(new_filepath)
        if f_lib_a and f_lib_a.get("id"):
            track.library_id = int(f_lib_a["id"])
        existing_target = (
            db.query(models.TrackCache)
            .filter(models.TrackCache.filepath == new_filepath, models.TrackCache.id != track.id)
            .first()
        )
        if existing_target:
            deleted_track_ids.append(existing_target.id)
            deleted_ids_set.add(existing_target.id)
            updated_tracks = [u for u in updated_tracks if u.id != existing_target.id]
            db.query(models.ImportHistory).filter_by(track_id=existing_target.id).update(
                {
                    models.ImportHistory.track_id: track.id,
                    models.ImportHistory.filepath: new_filepath,
                    models.ImportHistory.filename: os.path.basename(new_filepath),
                },
                synchronize_session=False,
            )
            db.query(models.TrackFingerprint).filter_by(track_id=existing_target.id).delete()
            db.delete(existing_target)
            db.flush()
            if os.path.exists(new_filepath) and os.path.getsize(new_filepath) != incoming_size:
                db.query(models.TrackFingerprint).filter_by(track_id=track.id).delete()

        affected_dirs.add(os.path.dirname(new_filepath))
        fresh = audio_core.get_tags(new_filepath)

        track.filepath = new_filepath
        track.filename = os.path.basename(new_filepath)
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
        db.flush()
        processed_ids.add(track.id)
        updated_tracks.append(track)

    for album_dir in affected_dirs:
        if not os.path.isdir(album_dir):
            continue
        dir_is_fixed = _is_fixed_library_path(album_dir)
        if apply_cover and not dir_is_fixed:
            for fname in list(os.listdir(album_dir)):
                if fname.lower() in audio_core.COVER_FILENAMES:
                    try:
                        os.remove(os.path.join(album_dir, fname))
                    except OSError:
                        pass
            if cover_bytes and not do_remove_cover:
                try:
                    with open(os.path.join(album_dir, "cover.jpg"), "wb") as cf:
                        cf.write(cover_bytes)
                except OSError:
                    pass
        dir_tracks = [t for t in updated_tracks if os.path.dirname(t.filepath) == album_dir]
        if not dir_tracks:
            continue
        album_val = next((audio_core.normalize_album_name(t.album or "") for t in dir_tracks if audio_core.normalize_album_name(t.album or "")), "")
        artist_val = next(((t.album_artist or t.artist or "").strip() for t in dir_tracks if (t.album_artist or t.artist or "").strip()), "")
        year_val = next((audio_core.normalize_year(t.year or "") for t in dir_tracks if audio_core.normalize_year(t.year or "")), "")
        genre_val = next((audio_core.normalize_genre(t.genre or "") for t in dir_tracks if audio_core.normalize_genre(t.genre or "")), "")
        updated_fps = {os.path.abspath(t.filepath) for t in dir_tracks if t.filepath}
        has_unrelated_files = dir_is_fixed and any(
            f.lower().endswith(audio_core.AUDIO_EXTS) and os.path.abspath(os.path.join(album_dir, f)) not in updated_fps
            for f in os.listdir(album_dir)
        )
        can_write_nfo = (not dir_is_fixed) or (bool(album_val) and not has_unrelated_files)
        if can_write_nfo and (os.path.exists(os.path.join(album_dir, "album.nfo")) or album_val or rating is not None or review is not None):
            nfo_dict: dict = {
                "album": album_val,
                "album_artist": artist_val,
                "artist": artist_val,
                "year": year_val,
                "genre": genre_val,
                "_explicit_clear": True,
            }
            if rating is not None:
                nfo_dict["rating"] = rating
            if review is not None:
                nfo_dict["review"] = review
            mb_alb_vals = {t.mb_album_id for t in dir_tracks if t.mb_album_id}
            mb_rg_vals = {t.mb_release_group_id for t in dir_tracks if t.mb_release_group_id}
            if mb_album_id is not None:
                nfo_dict["mb_album_id"] = audio_core.normalize_mbid(mb_album_id)
            elif len(mb_alb_vals) == 1:
                nfo_dict["mb_album_id"] = next(iter(mb_alb_vals))
            if mb_release_group_id is not None:
                nfo_dict["mb_release_group_id"] = audio_core.normalize_mbid(mb_release_group_id)
            elif len(mb_rg_vals) == 1:
                nfo_dict["mb_release_group_id"] = next(iter(mb_rg_vals))
            audio_core.merge_jellyfin_nfo(album_dir, nfo_dict, authoritative=True)
            has_nfo_now = os.path.exists(os.path.join(album_dir, "album.nfo"))
            for t in dir_tracks:
                t.has_nfo = has_nfo_now

    db.commit()
    new_cover_hashes = {t.cover_hash for t in updated_tracks if t.cover_hash and t.cover_hash != "none"}
    if new_cover_hashes or old_cover_hashes:
        first_old = next(iter(old_cover_hashes), "")
        if new_cover_hashes:
            for nh in new_cover_hashes:
                update_atlas_for_track_cover_change(db, first_old, nh)
        else:
            update_atlas_for_track_cover_change(db, first_old, "")

    deleted_ids_set = set(deleted_track_ids)
    updated_tracks = [t for t in updated_tracks if t.id not in deleted_ids_set]
    for t in updated_tracks:
        db.refresh(t)

    if album_group_id and album_group_id.strip():
        sample_cov_track = next((t for t in updated_tracks if t.has_cover), None)
        with app_state.DOWNLOAD_QUEUE_LOCK:
            app_state.ALBUM_GROUP_SYNC_STATE[album_group_id.strip()] = {
                "artist": artist.strip() if artist is not None else None,
                "album_artist": album_artist.strip() if album_artist is not None else None,
                "album": audio_core.normalize_album_name(album) if album is not None else None,
                "year": audio_core.normalize_year(year) if year is not None else None,
                "genre": audio_core.normalize_genre(genre) if genre is not None else None,
                "inherit_cover_track_id": None if do_remove_cover else (sample_cov_track.id if sample_cov_track else selected_cover_track_id),
                "cover_url": "" if do_remove_cover else (cover_url or ""),
                "remove_cover": do_remove_cover,
                "cover_bytes": cover_bytes if (apply_cover and not do_remove_cover) else None,
                "cover_mime": cover_mime,
                "saved_at": time.time(),
            }

    for r_dir in app_state.get_music_root_paths():
        cleanup_orphan_directories(r_dir)
    ver = app_state.bump_library_version()
    if affected_dirs:
        notify_jellyfin_paths_updated(modified_paths=affected_dirs, db=db)
    return {"updated_tracks": updated_tracks, "deleted_track_ids": deleted_track_ids, "library_version": ver}