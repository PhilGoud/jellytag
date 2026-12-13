import json
import math
import os
import random
import re
import shutil
import time
import uuid
from datetime import datetime
from typing import Optional
import requests
from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session
from .. import audio_core, database, models, ytdlp
from .. import state as app_state
from ..services.cover_atlas import find_best_album_cover_track, update_atlas_for_track_cover_change
from ..services.media_organizer import cleanup_orphan_directories
from .system import notify_jellyfin_paths_updated, purge_expired_import_history, record_failed_history_entry
from .tracks import TrackUpdate, resolve_track_for_edit, update_track

router = APIRouter(prefix="/api/ytdlp", tags=["ytdlp"])

QUEUE_MIN_COOLDOWN_SEC = float(os.getenv("YTDLP_QUEUE_MIN_COOLDOWN", "4.0"))
QUEUE_MAX_COOLDOWN_SEC = float(os.getenv("YTDLP_QUEUE_MAX_COOLDOWN", "7.0"))
QUEUE_403_BACKOFF_MINUTES = (1, 2, 3, 5, 7, 11)


def _serialize_track_dict(t: models.TrackCache) -> dict:
    return {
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
        "has_cover": t.has_cover,
        "cover_hash": t.cover_hash,
        "cover_dimensions": t.cover_dimensions,
        "cover_min_dim": getattr(t, "cover_min_dim", 0),
        "is_low_cover": getattr(t, "is_low_cover", False),
        "has_nfo": t.has_nfo,
        "has_lrc": bool(getattr(t, "has_lrc", False)),
        "has_synced_lrc": bool(getattr(t, "has_synced_lrc", False)),
        "bpm": int(getattr(t, "bpm", 0) or 0),
        "mb_track_id": getattr(t, "mb_track_id", "") or "",
        "mb_album_id": getattr(t, "mb_album_id", "") or "",
        "mb_release_group_id": getattr(t, "mb_release_group_id", "") or "",
        "mb_artist_id": getattr(t, "mb_artist_id", "") or "",
        "mb_album_artist_id": getattr(t, "mb_album_artist_id", "") or "",
    }


def _apply_track_update_internal(db: Session, track_id: int, payload: TrackUpdate) -> dict:
    return update_track(track_id=track_id, payload=payload, user="system", db=db)


# --- COOKIES, RECHERCHE & STREAMING ---

@router.get("/cookies")
def get_ytdlp_cookies_status(live: bool = False, user: str = Depends(app_state.verify_token)):
    if live:
        return ytdlp.test_cookies_live(force_refresh=True)
    return ytdlp.validate_cookies_file()


@router.post("/cookies/test")
def retry_ytdlp_cookies_test(user: str = Depends(app_state.verify_token)):
    return ytdlp.test_cookies_live(force_refresh=True)


@router.post("/cookies")
async def upload_ytdlp_cookies(
    file: UploadFile = File(...),
    user: str = Depends(app_state.verify_token),
):
    content = await file.read()
    if len(content) > 2 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Fichier trop volumineux (max 2 Mo)")
    try:
        target_path = os.path.join(app_state.COVER_CACHE_DIR, "cookies.txt")
        return ytdlp.save_uploaded_cookies(content, target_path=target_path)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Erreur enregistrement cookies : {e}")


@router.delete("/cookies")
def delete_ytdlp_cookies(user: str = Depends(app_state.verify_token)):
    return ytdlp.delete_cookies_files()


@router.get("/search")
def search_ytdlp_audio_sources(
    artist: str = "",
    title: str = "",
    album: str = "",
    duration: float = 0.0,
    user: str = Depends(app_state.verify_token),
):
    try:
        return ytdlp.search_youtube_audio(artist=artist, title=title, album=album, local_duration=duration)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Erreur recherche yt-dlp : {e}")


@router.get("/search-stream")
def search_ytdlp_audio_sources_stream(
    artist: str = "",
    title: str = "",
    album: str = "",
    duration: float = 0.0,
    user: str = Depends(app_state.verify_token),
):
    def _event_stream():
        try:
            for evt in ytdlp.iter_search_youtube_audio(artist=artist, title=title, album=album, local_duration=duration):
                yield json.dumps(evt, ensure_ascii=False) + "\n"
        except Exception as e:
            yield json.dumps({"type": "error", "detail": f"Erreur recherche yt-dlp : {e}"}, ensure_ascii=False) + "\n"

    return StreamingResponse(
        _event_stream(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/stream/{video_id}")
def stream_ytdlp_preview(video_id: str, request: Request, user: str = Depends(app_state.verify_token)):
    try:
        stream_info = ytdlp.get_cached_or_fetch_stream(video_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Flux audio indisponible : {e}")

    upstream_headers = dict(stream_info.get("headers") or {})
    range_header = request.headers.get("range")
    if range_header:
        upstream_headers["Range"] = range_header

    try:
        upstream_resp = requests.get(stream_info["url"], headers=upstream_headers, stream=True, timeout=15)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Erreur connexion flux audio : {e}")

    if upstream_resp.status_code not in (200, 206):
        upstream_resp.close()
        raise HTTPException(status_code=502, detail=f"Flux refusé ({upstream_resp.status_code})")

    resp_headers = {"Accept-Ranges": "bytes", "Cache-Control": "no-store"}
    for h_name in ("Content-Length", "Content-Range"):
        if h_name in upstream_resp.headers:
            resp_headers[h_name] = upstream_resp.headers[h_name]
    media_type = upstream_resp.headers.get("Content-Type") or stream_info.get("mime") or "audio/mp4"

    def _iter_bytes():
        try:
            for chunk in upstream_resp.iter_content(chunk_size=65536):
                if chunk:
                    yield chunk
        finally:
            upstream_resp.close()

    return StreamingResponse(_iter_bytes(), status_code=upstream_resp.status_code, media_type=media_type, headers=resp_headers)


class YtdlpStageRequest(BaseModel):
    video_id: str
    previous_staged_id: Optional[str] = None
    title: Optional[str] = None


@router.post("/stage")
def stage_ytdlp_audio(payload: YtdlpStageRequest, user: str = Depends(app_state.verify_token)):
    app_state.purge_expired_staged_audio()
    if payload.previous_staged_id:
        app_state.cleanup_staged_audio_entry(payload.previous_staged_id)

    try:
        temp_path = ytdlp.download_audio_to_temp(payload.video_id, temp_base_dir="/tmp")
        audio_core.ensure_m4a_faststart(temp_path)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Erreur téléchargement audio : {e}")

    tags = audio_core.get_tags(temp_path)
    ext = os.path.splitext(temp_path)[1].lower().lstrip(".") or "m4a"
    codec = "AAC" if ext in ("m4a", "mp4", "aac") else ext.upper()
    filesize = os.path.getsize(temp_path) if os.path.exists(temp_path) else 0

    staged_id = uuid.uuid4().hex
    with app_state.STAGED_AUDIO_LOCK:
        app_state.STAGED_AUDIO_DOWNLOADS[staged_id] = {
            "temp_path": temp_path,
            "video_id": payload.video_id,
            "title": (payload.title or "").strip(),
            "created_at": time.time(),
        }

    return {
        "staged_id": staged_id,
        "video_id": payload.video_id,
        "duration": tags.get("duration", 0.0),
        "bitrate": tags.get("bitrate", 0),
        "codec": codec,
        "filesize": filesize,
    }


@router.get("/stage/{staged_id}/stream")
def stream_staged_ytdlp_audio(staged_id: str, user: str = Depends(app_state.verify_token)):
    with app_state.STAGED_AUDIO_LOCK:
        entry = app_state.STAGED_AUDIO_DOWNLOADS.get(staged_id)
    if not entry or not os.path.isfile(entry.get("temp_path", "")):
        raise HTTPException(status_code=404, detail="Fichier audio temporaire introuvable ou expiré")
    ext = os.path.splitext(entry["temp_path"])[1].lower().lstrip(".")
    mime_map = {
        "m4a": "audio/mp4",
        "mp4": "audio/mp4",
        "mp3": "audio/mpeg",
        "webm": "audio/webm",
        "ogg": "audio/ogg",
        "opus": "audio/ogg",
        "flac": "audio/flac",
    }
    return FileResponse(
        entry["temp_path"],
        media_type=mime_map.get(ext, "audio/mp4"),
        headers={"Cache-Control": "no-store, no-transform", "Accept-Ranges": "bytes"},
    )


@router.delete("/stage/{staged_id}")
def discard_staged_ytdlp_audio(staged_id: str, user: str = Depends(app_state.verify_token)):
    app_state.cleanup_staged_audio_entry(staged_id)
    return {"status": "discarded"}


@router.get("/direct-search")
def direct_search_ytdlp(q: str = "", limit: int = 6, user: str = Depends(app_state.verify_token)):
    clean_q = (q or "").strip()
    if not clean_q:
        raise HTTPException(status_code=400, detail="Requête de recherche vide")
    try:
        return ytdlp.search_youtube_by_query(query=clean_q, limit=limit)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Erreur de recherche : {e}")


@router.get("/direct-search-stream")
def direct_search_ytdlp_stream(q: str = "", limit: int = 6, user: str = Depends(app_state.verify_token)):
    clean_q = (q or "").strip()
    if not clean_q:
        raise HTTPException(status_code=400, detail="Requête de recherche vide")

    def _event_stream():
        try:
            for evt in ytdlp.iter_search_youtube_by_query(query=clean_q, limit=limit):
                yield json.dumps(evt, ensure_ascii=False) + "\n"
        except Exception as e:
            yield json.dumps({"type": "error", "detail": f"Erreur de recherche : {e}"}, ensure_ascii=False) + "\n"

    return StreamingResponse(
        _event_stream(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/direct-meta")
def get_ytdlp_direct_meta(url_or_id: str = "", user: str = Depends(app_state.verify_token)):
    raw_input = (url_or_id or "").strip()
    video_id = ytdlp.extract_youtube_video_id(raw_input)
    if not video_id:
        raise HTTPException(status_code=400, detail="URL YouTube / YouTube Music invalide ou introuvable")
    meta = ytdlp.resolve_direct_metadata(video_id=video_id)
    return {"video_id": video_id, **meta}


@router.get("/playlist-meta")
def get_ytdlp_playlist_meta(url_or_id: str = "", user: str = Depends(app_state.verify_token)):
    raw_input = (url_or_id or "").strip()
    playlist_id = ytdlp.extract_youtube_playlist_id(raw_input) or raw_input
    if not playlist_id:
        raise HTTPException(status_code=400, detail="URL de playlist YouTube / YouTube Music invalide")
    try:
        return ytdlp.resolve_playlist_metadata(playlist_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Impossible de charger la playlist : {e}")


class YtdlpDirectDownloadRequest(BaseModel):
    url_or_id: str
    title: Optional[str] = None
    artist: Optional[str] = None
    album_artist: Optional[str] = None
    album: Optional[str] = None
    track_number: Optional[str] = None
    year: Optional[str] = None
    genre: Optional[str] = None
    cover_url: Optional[str] = None
    inherit_cover_track_id: Optional[int] = None


@router.post("/direct-download")
def direct_download_ytdlp(
    payload: YtdlpDirectDownloadRequest,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    raw_input = (payload.url_or_id or "").strip()
    video_id = ytdlp.extract_youtube_video_id(raw_input)
    if not video_id:
        raise HTTPException(status_code=400, detail="URL YouTube / YouTube Music invalide ou introuvable")

    temp_path = ""
    try:
        temp_path = ytdlp.download_audio_to_temp(video_id, temp_base_dir="/tmp")
        audio_core.ensure_m4a_faststart(temp_path)
        tags = audio_core.get_tags(temp_path)
        auto_meta = ytdlp.resolve_direct_metadata(video_id=video_id)

        raw_artist_input = payload.artist if (payload.artist and payload.artist.strip()) else (auto_meta.get("artist") or tags.get("artist") or "")
        raw_album_artist_input = (
            payload.album_artist
            if (payload.album_artist and payload.album_artist.strip())
            else (auto_meta.get("album_artist") or raw_artist_input or tags.get("album_artist") or "")
        )
        raw_title_input = payload.title if (payload.title and payload.title.strip()) else (auto_meta.get("title") or tags.get("title") or "")
        raw_album_input = payload.album if (payload.album and payload.album.strip()) else (auto_meta.get("album") or tags.get("album") or "")
        raw_year_input = payload.year if (payload.year and payload.year.strip()) else (auto_meta.get("year") or tags.get("year") or "")
        raw_genre_input = payload.genre if (payload.genre and payload.genre.strip()) else (auto_meta.get("genre") or tags.get("genre") or "")

        artist_val = audio_core.normalize_artist_name(raw_artist_input)
        album_artist_val = audio_core.normalize_artist_name(raw_album_artist_input) or artist_val
        title_val, extracted_track = audio_core.normalize_track_title(raw_title_input)
        if not title_val:
            title_val = audio_core.to_title_case(video_id)

        album_val = audio_core.normalize_album_name(raw_album_input)
        year_val = audio_core.normalize_year(raw_year_input)
        genre_val = audio_core.normalize_genre(raw_genre_input)
        explicit_track_num = (payload.track_number or "").strip() or extracted_track

        cover_bytes = None
        cover_mime = "image/jpeg"

        src_cover_track = None
        if payload.inherit_cover_track_id:
            cand = db.query(models.TrackCache).filter_by(id=payload.inherit_cover_track_id).first()
            if cand and cand.has_cover and cand.filepath and os.path.exists(cand.filepath):
                src_cover_track = cand
        if not src_cover_track and album_val:
            src_cover_track = find_best_album_cover_track(db, album_val, album_artist_val or artist_val, check_disk=True)

        if src_cover_track:
            cover_bytes, cover_mime = audio_core.extract_cover_bytes(src_cover_track.filepath)

        if not cover_bytes and not tags.get("has_cover"):
            chosen_cover_url = (payload.cover_url or "").strip() or (auto_meta.get("cover_url") or "").strip()
            if chosen_cover_url:
                try:
                    r_cov = requests.get(chosen_cover_url, timeout=8)
                    if r_cov.status_code == 200 and r_cov.content and audio_core.get_image_dimensions(r_cov.content):
                        cover_bytes = r_cov.content
                        raw_ct = (r_cov.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                        if raw_ct.startswith("image/"):
                            cover_mime = raw_ct
                        elif r_cov.content.startswith(b"\x89PNG\r\n\x1a\n"):
                            cover_mime = "image/png"
                except Exception:
                    cover_bytes = None

        tag_updates: dict[str, str] = {
            "title": title_val,
            "artist": artist_val,
            "album_artist": album_artist_val,
            "album": album_val,
            "year": year_val,
            "genre": genre_val,
        }
        if explicit_track_num:
            tag_updates["track_number"] = explicit_track_num

        audio_core.update_tags_and_cover(temp_path, tag_updates, cover_bytes=cover_bytes, cover_mime=cover_mime, write_nfo=False)

        os.makedirs(app_state.MUSIC_DIR, exist_ok=True)
        stage_drop_path = os.path.join(app_state.MUSIC_DIR, f"direct_{uuid.uuid4().hex}_{os.path.basename(temp_path)}")
        shutil.move(temp_path, stage_drop_path)
        temp_path = ""

        organized_path = audio_core.organize_track_file(
            stage_drop_path,
            app_state.MUSIC_DIR,
            force_title_case=False,
            keep_largest_on_conflict=True,
            write_nfo=True,
        )
        dest_abs = os.path.abspath(organized_path)
        audio_core.enrich_jellyfin_tags(dest_abs)
        audio_core.sync_cover_bidirectional(dest_abs)
        audio_core.sync_lyrics_bidirectional(dest_abs)
        try:
            with app_state.FPCALC_SEMAPHORE:
                audio_core.ensure_track_replaygain(dest_abs, force=True)
        except Exception as rg_err:
            print(f"[ReplayGain] Erreur calcul après téléchargement sur {dest_abs}: {rg_err}", flush=True)

        fresh = audio_core.get_tags(dest_abs)
        track = db.query(models.TrackCache).filter_by(filepath=dest_abs).first()
        if not track:
            track = models.TrackCache(filepath=dest_abs)
            db.add(track)

        track.filename = os.path.basename(dest_abs)
        track.title = fresh["title"] or title_val
        track.artist = fresh["artist"] or artist_val
        track.album_artist = fresh["album_artist"] or artist_val
        track.album = fresh["album"] or album_val
        track.track_number = fresh["track"] or extracted_track or ""
        track.year = fresh["year"] or year_val
        track.genre = fresh["genre"] or genre_val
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
        track.has_nfo = fresh["has_nfo"]
        track.has_lrc = bool(fresh.get("has_lrc"))
        track.has_synced_lrc = bool(fresh.get("has_synced_lrc"))
        track.last_modified = datetime.utcnow()
        db.flush()
        db.refresh(track)

        db.add(models.ImportHistory(
            track_id=track.id,
            source_type="direct",
            import_mode="direct",
            source_path=raw_input,
            filepath=dest_abs,
            filename=os.path.basename(dest_abs),
            title=track.title,
            artist=track.artist,
            album=track.album,
            created_at=datetime.utcnow(),
        ))
        purge_expired_import_history(db)
        db.commit()
        db.refresh(track)

        if track.cover_hash and track.cover_hash != "none":
            update_atlas_for_track_cover_change(db, "", track.cover_hash)
        cleanup_orphan_directories(app_state.MUSIC_DIR)
        app_state.invalidate_artist_photos_cache()
        ver = app_state.bump_library_version()
        hist_ver = app_state.bump_history_version()
        notify_jellyfin_paths_updated(created_paths={dest_abs}, modified_paths={os.path.dirname(dest_abs)}, db=db)

        return {
            "status": "ok",
            "video_id": video_id,
            "track": track,
            "updated_tracks": [track],
            "library_version": ver,
            "history_version": hist_ver,
        }
    except HTTPException:
        db.rollback()
        raise
    except ValueError as e:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Échec du téléchargement direct : {e}")
    finally:
        if temp_path:
            ytdlp.cleanup_temp_download(temp_path)


# --- FILE DE TÉLÉCHARGEMENT SERVEUR ---

class QueueAlbumMissingTrackItem(BaseModel):
    item_key: str = ""
    video_id: Optional[str] = None
    title: str
    artist: str = ""
    album_artist: str = ""
    album: str = ""
    track_number: str = ""
    duration: float = 0.0
    year: str = ""
    genre: str = ""
    inherit_cover_track_id: Optional[int] = None
    cover_url: Optional[str] = None


class QueueAlbumMissingRequest(BaseModel):
    album_group_id: str
    items: list[QueueAlbumMissingTrackItem]


class QueueAlbumUpgradeTrackItem(BaseModel):
    track_id: int
    filepath: Optional[str] = None
    title: str = ""
    artist: str = ""
    album_artist: str = ""
    album: str = ""
    track_number: str = ""
    duration: float = 0.0
    bitrate: int = 0
    codec: str = ""
    year: str = ""
    genre: str = ""


class QueueAlbumUpgradeRequest(BaseModel):
    album_group_id: str = ""
    items: list[QueueAlbumUpgradeTrackItem]


class QueueStageReplaceRequest(BaseModel):
    track_id: int
    video_id: str
    title: str = ""
    previous_staged_id: Optional[str] = None


class QueueStageCommitEarlyRequest(BaseModel):
    job_id: str
    track_id: Optional[int] = None
    payload: TrackUpdate


class QueueDirectDownloadJobRequest(BaseModel):
    url_or_id: str
    title: Optional[str] = None
    artist: Optional[str] = None
    album_artist: Optional[str] = None
    album: Optional[str] = None
    track_number: Optional[str] = None
    year: Optional[str] = None
    genre: Optional[str] = None
    cover_url: Optional[str] = None
    inherit_cover_track_id: Optional[int] = None


class QueueDirectOverridesRequest(BaseModel):
    job_id: str
    saved_early: bool = True
    overrides: TrackUpdate


def _quality_tier_rank(bitrate: int, codec: str) -> int:
    fmt = (codec or "").strip().upper()
    if fmt in ("FLAC", "WAV", "ALAC"):
        return 2
    br = int(bitrate or 0)
    if br <= 0:
        return 0
    if fmt in ("AAC", "M4A", "MP4", "OPUS", "OGG"):
        if br < 96:
            return 0
        return 1 if br < 192 else 2
    if br <= 128:
        return 0
    return 1 if br < 256 else 2


def _format_countdown(seconds: float) -> str:
    total = max(0, int(math.ceil(seconds)))
    mins, secs = divmod(total, 60)
    return f"{mins}m {secs:02d}s" if mins > 0 else f"{secs}s"


def _sleep_with_job_countdown(job: dict, total_sec: float, prefix: str):
    end_ts = time.time() + max(0.0, total_sec)
    while True:
        rem = end_ts - time.time()
        if rem <= 0:
            break
        with app_state.DOWNLOAD_QUEUE_LOCK:
            if job.get("status") == "cancelled":
                return
            job["step"] = f"{prefix} ({_format_countdown(rem)})..."
            job["updated_at"] = time.time()
        time.sleep(min(1.0, rem))


def _execute_album_missing_job(job: dict):
    meta = dict(job["payload"])
    grp_id = job.get("album_group_id") or ""
    explicit_vid = (meta.get("video_id") or "").strip()

    if explicit_vid:
        target_url_or_id = explicit_vid
    else:
        job["step"] = f"Recherche YouTube Music : {meta.get('title', '')}..."
        matches = ytdlp.search_youtube_audio(
            artist=meta.get("artist") or "",
            title=meta.get("title") or "",
            album=meta.get("album") or "",
            local_duration=float(meta.get("duration") or 0.0),
        )
        target_dur = float(meta.get("duration") or 0.0)

        def _is_reliable_album_match(cand: dict) -> bool:
            if not (cand.get("music_url") or cand.get("youtube_url") or cand.get("video_id")):
                return False
            sc = float(cand.get("score") or 0.0)
            diff = cand.get("duration_diff")
            if target_dur > 0 and diff is not None:
                abs_d = abs(float(diff))
                if abs_d > 15.0:
                    return False
                return sc >= (62.0 if abs_d <= 4.0 else 75.0)
            return sc >= 75.0

        valid_matches = [c for c in matches if _is_reliable_album_match(c)]
        if not valid_matches:
            best = matches[0] if matches else None
            if best:
                sc = float(best.get("score") or 0.0)
                diff = best.get("duration_diff")
                has_dur_check = target_dur > 0 and diff is not None
                abs_d = abs(float(diff)) if has_dur_check else 0.0
                dur_failed = has_dur_check and abs_d > 15.0
                min_req_score = 62.0 if (has_dur_check and abs_d <= 4.0) else 75.0
                score_failed = sc < min_req_score
                cand_label = best.get("raw_title") or best.get("title") or ""
                if dur_failed and not score_failed:
                    raise RuntimeError(f"Durée non conforme (écart {float(diff):+.1f}s, max ±15s) : « {cand_label} ».")
                if score_failed and not dur_failed:
                    raise RuntimeError(f"Correspondance trop faible ({sc:.1f}% match, min {int(min_req_score)}%) : « {cand_label} ».")
                raise RuntimeError(f"Correspondance trop faible ({sc:.1f}% match) et durée non conforme (écart {float(diff):+.1f}s) : « {cand_label} ».")
            raise RuntimeError(f"Aucune source trouvée pour « {meta.get('title')} ».")

        top = valid_matches[0]
        target_url_or_id = top.get("music_url") or top.get("youtube_url") or top.get("video_id")

    job["step"] = f"Téléchargement audio : {meta.get('title', '')}..."
    with app_state.DOWNLOAD_QUEUE_LOCK:
        synced_alb = dict(app_state.ALBUM_GROUP_SYNC_STATE.get(grp_id) or {}) if grp_id else {}

    eff_album = synced_alb.get("album") if synced_alb.get("album") is not None else (meta.get("album") or "")
    eff_album_artist = synced_alb.get("album_artist") if synced_alb.get("album_artist") is not None else (meta.get("album_artist") or meta.get("artist") or "")
    eff_artist = synced_alb.get("artist") or meta.get("artist") or eff_album_artist
    eff_year = synced_alb.get("year") if synced_alb.get("year") is not None else (meta.get("year") or "")
    eff_genre = synced_alb.get("genre") if synced_alb.get("genre") is not None else (meta.get("genre") or "")
    eff_inherit_id = synced_alb.get("inherit_cover_track_id") if "inherit_cover_track_id" in synced_alb else meta.get("inherit_cover_track_id")
    eff_cover_url = synced_alb.get("cover_url") if "cover_url" in synced_alb else (meta.get("cover_url") or "")

    db = database.SessionLocal()
    try:
        dl_req = YtdlpDirectDownloadRequest(
            url_or_id=target_url_or_id,
            title=meta.get("title"),
            artist=eff_artist,
            album_artist=eff_album_artist,
            album=eff_album,
            track_number=meta.get("track_number") or None,
            year=eff_year or None,
            genre=eff_genre or None,
            inherit_cover_track_id=eff_inherit_id,
            cover_url=eff_cover_url or None,
        )
        res = direct_download_ytdlp(payload=dl_req, user="system", db=db)
        created_track = res["track"]

        with app_state.DOWNLOAD_QUEUE_LOCK:
            latest_sync = dict(app_state.ALBUM_GROUP_SYNC_STATE.get(grp_id) or {}) if grp_id else {}
        if latest_sync.get("cover_bytes") and created_track and os.path.exists(created_track.filepath):
            old_h = created_track.cover_hash or ""
            audio_core.update_tags_and_cover(
                created_track.filepath,
                {},
                cover_bytes=latest_sync["cover_bytes"],
                cover_mime=latest_sync.get("cover_mime") or "image/jpeg",
            )
            chash, cdim = audio_core.get_cover_info(created_track.filepath)
            created_track.has_cover = True
            created_track.cover_hash = chash
            created_track.cover_dimensions = cdim
            db.commit()
            update_atlas_for_track_cover_change(db, old_h, chash)
            db.refresh(created_track)
            app_state.bump_library_version()

        job["track_id"] = created_track.id
        job["result_track"] = _serialize_track_dict(created_track)
    finally:
        db.close()


def _execute_album_upgrade_job(job: dict):
    meta = dict(job["payload"])
    grp_id = job.get("album_group_id") or ""
    track_id = int(meta["track_id"])

    db = database.SessionLocal()
    temp_path = ""
    staged_id = ""
    try:
        track = resolve_track_for_edit(db, track_id, meta.get("filepath"))
        if not track and track_id:
            track = db.query(models.TrackCache).filter_by(id=track_id).first()
        if not track and meta.get("filepath"):
            track = db.query(models.TrackCache).filter_by(filepath=meta.get("filepath")).first()

        local_file_exists = bool(track and track.filepath and os.path.exists(track.filepath))
        local_br = int((track.bitrate if track else 0) or meta.get("bitrate") or 0) if local_file_exists else 0
        local_codec = (getattr(track, "codec", "") if track else "") or (meta.get("codec") or "")
        local_rank = _quality_tier_rank(local_br, local_codec) if local_file_exists else 0
        local_dur = float((track.duration if track else 0.0) or meta.get("duration") or 0.0)

        def _compute_effective_tags(cur_tr):
            with app_state.DOWNLOAD_QUEUE_LOCK:
                s_alb = dict(app_state.ALBUM_GROUP_SYNC_STATE.get(grp_id) or {}) if grp_id else {}
            fb_fn = cur_tr.filename if cur_tr and cur_tr.filename else os.path.basename(meta.get("filepath") or "")
            t_val = ((cur_tr.title if cur_tr and cur_tr.title is not None else "") or meta.get("title") or "").strip()
            if not t_val and fb_fn:
                t_val = re.sub(r"^\d+\s*-\s*", "", os.path.splitext(fb_fn)[0]).strip()
            alb_val = (cur_tr.album.strip() if (cur_tr and cur_tr.album) else "") or (s_alb.get("album") if s_alb.get("album") is not None else "") or (meta.get("album") or "").strip()
            aa_val = (cur_tr.album_artist.strip() if (cur_tr and cur_tr.album_artist) else "") or (s_alb.get("album_artist") if s_alb.get("album_artist") is not None else "") or (meta.get("album_artist") or "").strip()
            art_val = (cur_tr.artist.strip() if (cur_tr and cur_tr.artist) else "") or (s_alb.get("artist") or "").strip() or (meta.get("artist") or "").strip() or aa_val
            yr_val = (cur_tr.year.strip() if (cur_tr and cur_tr.year and cur_tr.year != "0000") else "") or (s_alb.get("year") if s_alb.get("year") is not None else "") or (meta.get("year") or "").strip()
            gn_val = (cur_tr.genre.strip() if (cur_tr and cur_tr.genre) else "") or (s_alb.get("genre") if s_alb.get("genre") is not None else "") or (meta.get("genre") or "").strip()
            tn_val = (str(cur_tr.track_number).strip() if (cur_tr and cur_tr.track_number and str(cur_tr.track_number) != "0") else "") or (meta.get("track_number") or "").strip()
            return t_val, alb_val, aa_val, art_val, yr_val, gn_val, tn_val, s_alb

        eff_title, eff_album, eff_album_artist, eff_artist, eff_year, eff_genre, eff_track_num, synced_alb = _compute_effective_tags(track)
        if not eff_title:
            raise RuntimeError("Titre manquant sur la piste à upgrader.")

        job["step"] = f"Recherche source supérieure : {eff_title}..."
        matches = ytdlp.search_youtube_audio(artist=eff_artist, title=eff_title, album=eff_album, local_duration=local_dur)

        def _is_better_candidate(cand: dict) -> bool:
            if not cand.get("video_id"):
                return False
            sc = float(cand.get("score") or 0.0)
            diff = cand.get("duration_diff")
            if local_dur > 0 and diff is not None:
                abs_d = abs(float(diff))
                if abs_d > 15.0 or sc < (65.0 if abs_d <= 4.0 else 75.0):
                    return False
            elif sc < 75.0:
                return False
            cand_br = int(cand.get("bitrate") or 0)
            cand_codec = (cand.get("codec") or "AAC").upper()
            if cand_br > 0:
                cand_rank = _quality_tier_rank(cand_br, cand_codec)
                if cand_rank <= 0 or (cand_rank <= local_rank and cand_br < (local_br + 24)):
                    return False
            return True

        valid_upgrades = [c for c in matches if _is_better_candidate(c)]
        if not valid_upgrades:
            best = matches[0] if matches else None
            if best:
                raise RuntimeError(f"Aucune version de meilleure qualité fiable (meilleure trouvée : {int(best.get('bitrate') or 0)}k {best.get('codec') or ''}, {float(best.get('score') or 0.0):.0f}% match).")
            raise RuntimeError(f"Aucune source trouvée pour « {eff_title} ».")

        top = valid_upgrades[0]
        job["step"] = f"Téléchargement HQ : {eff_title}..."
        temp_path = ytdlp.download_audio_to_temp(top["video_id"], temp_base_dir="/tmp")
        dl_tags = audio_core.get_tags(temp_path)
        dl_ext = os.path.splitext(temp_path)[1].lower().lstrip(".") or "m4a"
        dl_codec = "AAC" if dl_ext in ("m4a", "mp4", "aac") else dl_ext.upper()
        dl_br = int(dl_tags.get("bitrate") or top.get("bitrate") or 0)
        dl_rank = _quality_tier_rank(dl_br, dl_codec)

        if local_file_exists and (dl_rank <= 0 or (dl_rank <= local_rank and dl_br < (local_br + 24))):
            ytdlp.cleanup_temp_download(temp_path)
            temp_path = ""
            raise RuntimeError(f"Qualité obtenue insuffisante ({dl_br}k {dl_codec} vs {local_br}k {local_codec} actuel).")

        staged_id = uuid.uuid4().hex
        with app_state.STAGED_AUDIO_LOCK:
            app_state.STAGED_AUDIO_DOWNLOADS[staged_id] = {
                "temp_path": temp_path,
                "video_id": top["video_id"],
                "title": eff_title,
                "created_at": time.time(),
            }
        temp_path = ""

        db.expire_all()
        fresh_track = db.query(models.TrackCache).filter_by(id=(track.id if track else track_id)).first()
        if fresh_track:
            track = fresh_track
        eff_title, eff_album, eff_album_artist, eff_artist, eff_year, eff_genre, eff_track_num, synced_alb = _compute_effective_tags(track)

        job["step"] = f"Remplacement audio : {eff_title}..."
        has_local_cover = bool(track and track.has_cover)
        upd_payload = TrackUpdate(
            title=eff_title,
            artist=eff_artist,
            album_artist=eff_album_artist or eff_artist,
            album=eff_album,
            track_number=eff_track_num,
            year=eff_year,
            genre=eff_genre,
            filepath=(track.filepath if track and track.filepath else meta.get("filepath")),
            staged_audio_id=staged_id,
            inherit_cover_track_id=None if has_local_cover else synced_alb.get("inherit_cover_track_id"),
            cover_url=None if has_local_cover else (synced_alb.get("cover_url") or None),
            remove_cover=False,
        )
        res = _apply_track_update_internal(db, (track.id if track else track_id), upd_payload)
        staged_id = ""
        saved_track = res["track"]

        with app_state.DOWNLOAD_QUEUE_LOCK:
            latest_sync = dict(app_state.ALBUM_GROUP_SYNC_STATE.get(grp_id) or {}) if grp_id else {}
        if latest_sync.get("cover_bytes") and saved_track and not saved_track.has_cover and os.path.exists(saved_track.filepath):
            old_h = saved_track.cover_hash or ""
            audio_core.update_tags_and_cover(
                saved_track.filepath,
                {},
                cover_bytes=latest_sync["cover_bytes"],
                cover_mime=latest_sync.get("cover_mime") or "image/jpeg",
            )
            chash, cdim = audio_core.get_cover_info(saved_track.filepath)
            saved_track.has_cover = True
            saved_track.cover_hash = chash
            saved_track.cover_dimensions = cdim
            db.commit()
            update_atlas_for_track_cover_change(db, old_h, chash)
            db.refresh(saved_track)
            app_state.bump_library_version()

        job["old_bitrate"] = local_br
        job["old_codec"] = local_codec
        job["old_track_id"] = track_id
        job["track_id"] = saved_track.id
        job["result_track"] = _serialize_track_dict(saved_track)
    finally:
        if temp_path:
            ytdlp.cleanup_temp_download(temp_path)
        if staged_id:
            app_state.cleanup_staged_audio_entry(staged_id)
        db.close()


def _execute_stage_replace_job(job: dict):
    payload = job["payload"]
    if payload.get("previous_staged_id"):
        app_state.cleanup_staged_audio_entry(payload["previous_staged_id"])

    def _is_cancelled() -> bool:
        with app_state.DOWNLOAD_QUEUE_LOCK:
            return job.get("status") == "cancelled"

    if _is_cancelled():
        raise ytdlp.DownloadCancelled("Tâche annulée")

    job["step"] = f"Téléchargement audio ({payload.get('title') or payload['video_id']})..."
    temp_path = ytdlp.download_audio_to_temp(payload["video_id"], temp_base_dir="/tmp", cancel_check=_is_cancelled)

    if _is_cancelled():
        ytdlp.cleanup_temp_download(temp_path)
        raise ytdlp.DownloadCancelled("Tâche annulée")

    audio_core.ensure_m4a_faststart(temp_path)
    tags = audio_core.get_tags(temp_path)
    ext = os.path.splitext(temp_path)[1].lower().lstrip(".") or "m4a"
    codec = "AAC" if ext in ("m4a", "mp4", "aac") else ext.upper()
    filesize = os.path.getsize(temp_path) if os.path.exists(temp_path) else 0

    staged_id = uuid.uuid4().hex
    with app_state.STAGED_AUDIO_LOCK:
        app_state.STAGED_AUDIO_DOWNLOADS[staged_id] = {
            "temp_path": temp_path,
            "video_id": payload["video_id"],
            "title": (payload.get("title") or "").strip(),
            "created_at": time.time(),
        }

    if _is_cancelled():
        app_state.cleanup_staged_audio_entry(staged_id)
        raise ytdlp.DownloadCancelled("Tâche annulée")

    job["staged"] = {
        "staged_id": staged_id,
        "video_id": payload["video_id"],
        "duration": tags.get("duration", 0.0),
        "bitrate": tags.get("bitrate", 0),
        "codec": codec,
        "filesize": filesize,
        "title": payload.get("title") or "",
    }

    with app_state.DOWNLOAD_QUEUE_LOCK:
        commit_early = bool(job.get("commit_early"))
        early_payload_dict = job.get("early_payload")
        already_persisted = bool(job.get("tags_persisted_immediately"))

    if commit_early:
        job["step"] = "Application automatique du nouvel audio..."
        db = database.SessionLocal()
        try:
            cur_tr = db.query(models.TrackCache).filter_by(id=int(job["track_id"])).first()
            if already_persisted and cur_tr:
                upd_model = TrackUpdate(filepath=cur_tr.filepath, staged_audio_id=staged_id)
            elif early_payload_dict is not None:
                upd_model = TrackUpdate(**early_payload_dict, staged_audio_id=staged_id)
            else:
                upd_model = TrackUpdate(staged_audio_id=staged_id)
            res = _apply_track_update_internal(db, int(job["track_id"]), upd_model)
            saved_track = res["track"]
            job["old_track_id"] = int(job["track_id"])
            job["track_id"] = saved_track.id
            job["result_track"] = _serialize_track_dict(saved_track)
            job["committed_in_bg"] = True
        finally:
            db.close()


def _execute_direct_download_job(job: dict):
    req_data = dict(job["payload"])
    job["step"] = "Téléchargement & indexation YouTube Music..."
    db = database.SessionLocal()
    try:
        dl_req = YtdlpDirectDownloadRequest(**req_data)
        res = direct_download_ytdlp(payload=dl_req, user="system", db=db)
        created_track = res["track"]

        with app_state.DOWNLOAD_QUEUE_LOCK:
            early_ov = job.get("early_overrides")
        if early_ov:
            upd = TrackUpdate(**early_ov)
            upd_res = _apply_track_update_internal(db, created_track.id, upd)
            created_track = upd_res["track"]
            job["committed_in_bg"] = True

        job["track_id"] = created_track.id
        job["video_id"] = res.get("video_id", "")
        job["result_track"] = _serialize_track_dict(created_track)
    finally:
        db.close()


def download_queue_worker_loop():
    last_job_finished_at = 0.0
    extra_403_cooldown_until = 0.0

    while True:
        job_id = app_state.DOWNLOAD_QUEUE.get()
        try:
            job_started_at = time.time()
            with app_state.DOWNLOAD_QUEUE_LOCK:
                job = app_state.DOWNLOAD_JOBS.get(job_id)
                if not job or job.get("status") == "cancelled":
                    continue
                job["status"] = "running"
                job["updated_at"] = job_started_at
                job_kind_log = job.get("kind")
                job_label_log = job.get("label") or job_id

            print(f"[Queue] Démarrage job {job_id[:8]} ({job_kind_log}) : {job_label_log}", flush=True)

            now_ts = time.time()
            wait_sec = 0.0
            wait_reason = "Pause anti-blocage YouTube"
            if extra_403_cooldown_until > now_ts:
                wait_sec = extra_403_cooldown_until - now_ts
                wait_reason = "Pause de sécurité après HTTP 403"
            elif last_job_finished_at > 0:
                target_gap = random.uniform(QUEUE_MIN_COOLDOWN_SEC, QUEUE_MAX_COOLDOWN_SEC)
                elapsed = now_ts - last_job_finished_at
                if elapsed < target_gap:
                    wait_sec = target_gap - elapsed

            if wait_sec > 0.2:
                print(f"[Queue] Job {job_id[:8]} en attente {wait_sec:.1f}s ({wait_reason})", flush=True)
                _sleep_with_job_countdown(job, wait_sec, wait_reason)
                with app_state.DOWNLOAD_QUEUE_LOCK:
                    if job.get("status") == "cancelled":
                        continue

            app_state.purge_expired_staged_audio()
            kind = job["kind"]
            max_attempts = len(QUEUE_403_BACKOFF_MINUTES) + 1
            for attempt_idx in range(max_attempts):
                try:
                    if attempt_idx > 0:
                        print(f"[Queue] Reprise job {job_id[:8]} (essai {attempt_idx + 1}/{max_attempts})", flush=True)
                    if kind == "album_missing":
                        _execute_album_missing_job(job)
                    elif kind == "album_upgrade":
                        _execute_album_upgrade_job(job)
                    elif kind == "stage_replace":
                        _execute_stage_replace_job(job)
                    elif kind == "direct":
                        _execute_direct_download_job(job)
                    break
                except ytdlp.DownloadCancelled:
                    raise
                except Exception as inner_err:
                    with app_state.DOWNLOAD_QUEUE_LOCK:
                        if job.get("status") == "cancelled":
                            raise ytdlp.DownloadCancelled("Tâche annulée")
                    err_low = str(inner_err).lower()
                    is_rate_limit = any(k in err_low for k in ("http error 403", "403: forbidden", "http error 429", "too many requests"))
                    if is_rate_limit and attempt_idx < len(QUEUE_403_BACKOFF_MINUTES):
                        wait_mins = QUEUE_403_BACKOFF_MINUTES[attempt_idx]
                        print(f"[Queue] HTTP 403/429 sur job {job_id[:8]} ({job_label_log}) — pause {wait_mins} min (essai {attempt_idx + 1}/{len(QUEUE_403_BACKOFF_MINUTES)})", flush=True)
                        _sleep_with_job_countdown(
                            job,
                            wait_mins * 60.0,
                            f"HTTP 403 — pause {wait_mins} min (essai {attempt_idx + 1}/{len(QUEUE_403_BACKOFF_MINUTES)}) pour {job.get('label', 'la piste')}",
                        )
                        with app_state.DOWNLOAD_QUEUE_LOCK:
                            if job.get("status") == "cancelled":
                                raise ytdlp.DownloadCancelled("Tâche annulée")
                        continue
                    if is_rate_limit:
                        extra_403_cooldown_until = time.time() + 60.0
                    raise

            last_job_finished_at = time.time()
            was_cancelled = False
            with app_state.DOWNLOAD_QUEUE_LOCK:
                if job.get("status") == "cancelled":
                    was_cancelled = True
                else:
                    job["status"] = "done"
                    job["step"] = "Terminé"
                    job["updated_at"] = time.time()
            if not was_cancelled:
                print(f"[Queue] Job {job_id[:8]} terminé en {time.time() - job_started_at:.1f}s : {job_label_log}", flush=True)
            if was_cancelled:
                if job.get("staged") and job["staged"].get("staged_id"):
                    app_state.cleanup_staged_audio_entry(job["staged"]["staged_id"])
                continue
            app_state.push_download_event("done", job, {
                "committed_in_bg": bool(job.get("committed_in_bg")),
                "video_id": job.get("video_id", ""),
                "old_bitrate": job.get("old_bitrate", 0),
                "old_codec": job.get("old_codec", ""),
                "old_track_id": job.get("old_track_id"),
            })
        except ytdlp.DownloadCancelled:
            with app_state.DOWNLOAD_QUEUE_LOCK:
                job = app_state.DOWNLOAD_JOBS.get(job_id)
                if job:
                    job["status"] = "cancelled"
                    job["step"] = "Annulé"
                    job["updated_at"] = time.time()
        except Exception as e:
            last_job_finished_at = time.time()
            err_str = str(getattr(e, "detail", e))
            print(f"[Queue] Échec job {job_id}: {err_str}", flush=True)
            with app_state.DOWNLOAD_QUEUE_LOCK:
                job = app_state.DOWNLOAD_JOBS.get(job_id)
                if job:
                    job["status"] = "error"
                    job["error"] = err_str
                    job["updated_at"] = time.time()
            if job:
                jp = job.get("payload") or {}
                j_kind = job.get("kind") or "direct"
                if j_kind == "album_missing":
                    grp_id = job.get("album_group_id") or ""
                    with app_state.DOWNLOAD_QUEUE_LOCK:
                        synced_alb = dict(app_state.ALBUM_GROUP_SYNC_STATE.get(grp_id) or {}) if grp_id else {}
                    merged_jp = dict(jp)
                    for k in ("album", "album_artist", "artist", "year", "genre", "inherit_cover_track_id", "cover_url"):
                        if synced_alb.get(k) is not None and synced_alb.get(k) != "":
                            merged_jp[k] = synced_alb[k]
                    record_failed_history_entry(
                        source_type="direct",
                        import_mode="album_missing",
                        error_message=err_str,
                        title=merged_jp.get("title") or "",
                        artist=merged_jp.get("artist") or "",
                        album=merged_jp.get("album") or "",
                        source_path=json.dumps(merged_jp, ensure_ascii=False),
                    )
                elif j_kind in ("stage_replace", "album_upgrade"):
                    tid = job.get("track_id") or jp.get("track_id")
                    record_failed_history_entry(
                        source_type="direct",
                        import_mode="stage_replace",
                        error_message=err_str,
                        title=jp.get("title") or "",
                        source_path=jp.get("video_id") or "",
                        track_id=int(tid) if tid else None,
                    )
                else:
                    record_failed_history_entry(
                        source_type="direct",
                        import_mode="direct",
                        error_message=err_str,
                        title=jp.get("title") or job.get("label") or "",
                        artist=jp.get("artist") or "",
                        album=jp.get("album") or "",
                        source_path=jp.get("url_or_id") or job.get("url_or_id") or "",
                    )
                app_state.push_download_event("error", job)
        finally:
            app_state.DOWNLOAD_QUEUE.task_done()


def _album_missing_semantic_sig(album: str, title: str, track_number: str = "") -> tuple[str, str]:
    norm_alb = re.sub(r"[^a-z0-9]+", " ", audio_core.normalize_album_name(album or "").lower()).strip()
    clean_t, _ = audio_core.normalize_track_title(title or "")
    norm_tit = re.sub(r"[^a-z0-9]+", " ", (clean_t or title or "").lower()).strip()
    if not norm_tit and track_number:
        norm_tit = f"num_{track_number.strip()}"
    return (norm_alb, norm_tit)


@router.post("/queue/album-missing")
def enqueue_album_missing_tracks(payload: QueueAlbumMissingRequest, user: str = Depends(app_state.verify_token)):
    created_jobs = []
    with app_state.DOWNLOAD_QUEUE_LOCK:
        existing_keys = set()
        existing_sigs = set()
        for j in app_state.DOWNLOAD_JOBS.values():
            if j.get("kind") == "album_missing" and j.get("status") in ("queued", "running"):
                existing_keys.add((j.get("album_group_id"), j.get("item_key")))
                jp = j.get("payload") or {}
                existing_sigs.add(_album_missing_semantic_sig(jp.get("album") or "", jp.get("title") or "", jp.get("track_number") or ""))

        for item in payload.items:
            ikey = item.item_key or f"{item.track_number}|||{item.title}"
            sig = _album_missing_semantic_sig(item.album, item.title, item.track_number)
            if (payload.album_group_id, ikey) in existing_keys or (sig[1] and sig in existing_sigs):
                continue
            existing_keys.add((payload.album_group_id, ikey))
            if sig[1]:
                existing_sigs.add(sig)
            jid = uuid.uuid4().hex
            label = f"{item.artist + ' — ' if item.artist else ''}{item.title}"
            app_state.DOWNLOAD_JOBS[jid] = {
                "id": jid,
                "kind": "album_missing",
                "status": "queued",
                "step": "En attente dans la file serveur...",
                "label": label,
                "album_group_id": payload.album_group_id,
                "item_key": ikey,
                "track_id": None,
                "payload": item.model_dump(),
                "created_at": time.time(),
                "updated_at": time.time(),
            }
            app_state.DOWNLOAD_QUEUE.put(jid)
            created_jobs.append({"job_id": jid, "item_key": ikey, "label": label})
    return {"queued": created_jobs}


@router.post("/queue/album-upgrade")
def enqueue_album_upgrade_tracks(payload: QueueAlbumUpgradeRequest, user: str = Depends(app_state.verify_token)):
    created_jobs = []
    with app_state.DOWNLOAD_QUEUE_LOCK:
        active_upgrade_tids = {
            int(j["track_id"])
            for j in app_state.DOWNLOAD_JOBS.values()
            if j.get("kind") == "album_upgrade" and j.get("status") in ("queued", "running") and j.get("track_id") is not None
        }
        for item in payload.items:
            tid = int(item.track_id)
            if tid <= 0 or tid in active_upgrade_tids:
                continue
            active_upgrade_tids.add(tid)
            jid = uuid.uuid4().hex
            label = f"{item.artist + ' — ' if item.artist else ''}{item.title or f'Piste #{tid}'}"
            app_state.DOWNLOAD_JOBS[jid] = {
                "id": jid,
                "kind": "album_upgrade",
                "status": "queued",
                "step": "En attente d'upgrade dans la file serveur...",
                "label": label,
                "album_group_id": payload.album_group_id or "",
                "item_key": f"upgrade_{tid}",
                "track_id": tid,
                "payload": item.model_dump(),
                "created_at": time.time(),
                "updated_at": time.time(),
            }
            app_state.DOWNLOAD_QUEUE.put(jid)
            created_jobs.append({"job_id": jid, "track_id": tid, "label": label})
    return {"queued": created_jobs}


@router.post("/queue/stage")
def enqueue_stage_replace_job(payload: QueueStageReplaceRequest, user: str = Depends(app_state.verify_token)):
    jid = uuid.uuid4().hex
    label = payload.title or payload.video_id
    inherited_commit_early = False
    inherited_early_payload = None
    inherited_persisted = False
    staged_to_cleanup = []

    with app_state.DOWNLOAD_QUEUE_LOCK:
        for old_j in app_state.DOWNLOAD_JOBS.values():
            if old_j.get("kind") == "stage_replace" and old_j.get("track_id") == payload.track_id and old_j.get("status") in ("queued", "running"):
                if old_j.get("commit_early"):
                    inherited_commit_early = True
                    inherited_early_payload = old_j.get("early_payload")
                    inherited_persisted = bool(old_j.get("tags_persisted_immediately"))
                old_j["status"] = "cancelled"
                old_j["commit_early"] = False
                old_j["updated_at"] = time.time()
                if old_j.get("staged") and old_j["staged"].get("staged_id"):
                    staged_to_cleanup.append(old_j["staged"]["staged_id"])

        app_state.DOWNLOAD_JOBS[jid] = {
            "id": jid,
            "kind": "stage_replace",
            "status": "queued",
            "step": "En attente dans la file serveur...",
            "label": label,
            "track_id": payload.track_id,
            "payload": payload.model_dump(),
            "commit_early": inherited_commit_early,
            "tags_persisted_immediately": inherited_persisted,
            "early_payload": inherited_early_payload,
            "created_at": time.time(),
            "updated_at": time.time(),
        }
        app_state.DOWNLOAD_QUEUE.put(jid)

    for sid in staged_to_cleanup:
        app_state.cleanup_staged_audio_entry(sid)
    return {"job_id": jid, "status": "queued"}


@router.delete("/queue/stage/{job_id}")
def cancel_stage_replace_job(job_id: str, user: str = Depends(app_state.verify_token)):
    staged_sid = ""
    with app_state.DOWNLOAD_QUEUE_LOCK:
        job = app_state.DOWNLOAD_JOBS.get(job_id)
        if job and job.get("kind") == "stage_replace" and job.get("status") in ("queued", "running"):
            job["status"] = "cancelled"
            job["commit_early"] = False
            job["updated_at"] = time.time()
            if job.get("staged") and job["staged"].get("staged_id"):
                staged_sid = job["staged"]["staged_id"]
    if staged_sid:
        app_state.cleanup_staged_audio_entry(staged_sid)
    return {"status": "cancelled"}


@router.post("/queue/stage/commit-early")
def commit_stage_replace_early(
    req: QueueStageCommitEarlyRequest,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    already_done_staged = None
    job_still_active = False
    target_tid = int(req.track_id) if req.track_id else 0

    with app_state.DOWNLOAD_QUEUE_LOCK:
        job = app_state.DOWNLOAD_JOBS.get(req.job_id)
        if job:
            target_tid = int(job.get("track_id") or target_tid or 0)
            j_status = job.get("status")
            if j_status == "done" and job.get("staged"):
                already_done_staged = job.get("staged")
            elif j_status in ("queued", "running"):
                job_still_active = True
                job["commit_early"] = True
                job["tags_persisted_immediately"] = True
                job["fallback_tags_saved"] = True
                job["early_payload"] = req.payload.model_dump(exclude={"staged_audio_id"})
                job["updated_at"] = time.time()
            else:
                job["fallback_tags_saved"] = True
        elif target_tid <= 0 and not req.payload.filepath:
            raise HTTPException(status_code=404, detail="Tâche de téléchargement introuvable")

    if already_done_staged:
        upd = req.payload.model_copy(update={"staged_audio_id": already_done_staged["staged_id"]})
        res = _apply_track_update_internal(db, target_tid, upd)
        return {"status": "applied_now", **res}

    upd_orig = req.payload.model_copy(update={"staged_audio_id": None})
    res = _apply_track_update_internal(db, target_tid, upd_orig)
    saved_tr = res.get("track")

    if job_still_active and saved_tr:
        with app_state.DOWNLOAD_QUEUE_LOCK:
            job = app_state.DOWNLOAD_JOBS.get(req.job_id)
            if job:
                job["track_id"] = saved_tr.id

    return {
        "status": "tags_saved_and_audio_scheduled" if job_still_active else "tags_saved_on_original",
        **res,
    }


@router.post("/queue/direct")
def enqueue_direct_download_job(payload: QueueDirectDownloadJobRequest, user: str = Depends(app_state.verify_token)):
    raw_input = (payload.url_or_id or "").strip()
    video_id = ytdlp.extract_youtube_video_id(raw_input)
    if not video_id:
        raise HTTPException(status_code=400, detail="URL YouTube / YouTube Music invalide ou introuvable")
    jid = uuid.uuid4().hex
    label = f"{payload.artist + ' — ' if payload.artist else ''}{payload.title or raw_input}"
    with app_state.DOWNLOAD_QUEUE_LOCK:
        app_state.DOWNLOAD_JOBS[jid] = {
            "id": jid,
            "kind": "direct",
            "status": "queued",
            "step": "En attente dans la file serveur...",
            "label": label,
            "url_or_id": raw_input,
            "video_id": video_id,
            "track_id": None,
            "payload": payload.model_dump(),
            "early_overrides": None,
            "created_at": time.time(),
            "updated_at": time.time(),
        }
        app_state.DOWNLOAD_QUEUE.put(jid)
    return {"job_id": jid, "video_id": video_id, "status": "queued"}


@router.post("/queue/direct/overrides")
def set_direct_job_early_overrides(
    req: QueueDirectOverridesRequest,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    with app_state.DOWNLOAD_QUEUE_LOCK:
        job = app_state.DOWNLOAD_JOBS.get(req.job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Téléchargement direct introuvable")
        done_tid = job.get("track_id") if job.get("status") == "done" else None
        if not done_tid:
            job["early_overrides"] = req.overrides.model_dump(exclude_unset=True)
            job["updated_at"] = time.time()
            return {"status": "scheduled"}

    res = _apply_track_update_internal(db, int(done_tid), req.overrides)
    return {"status": "applied_now", **res}