import hashlib
import os
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse
from sqlalchemy import text
from sqlalchemy.orm import Session
from .. import database
from .. import state as app_state
from ..services.cover_atlas import (
    atlas_page_filename,
    ensure_single_atlas_page_built,
    sync_atlas_slots,
    trigger_atlas_prebuild_async,
)
from ..services.library_catalog import build_library_view, get_cached_kpi_stats

router = APIRouter(prefix="/api", tags=["library"])


@router.get("/library/view")
def get_library_view(
    request: Request,
    response: Response,
    view: str = "tracks",
    library_id: int | None = None,
    missing_filter: str = "all",
    q: str = "",
    track_ids: str = "",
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
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    cur_ver = app_state.LIBRARY_VERSION
    photo_tag = "1" if (view == "artists" and app_state.ARTIST_PHOTOS_CACHE is not None) else "0"
    sig_raw = f"{cur_ver}|{photo_tag}|{library_id or 0}|{view}|{missing_filter}|{q}|{track_ids}|{multi_cover}|{multi_track}|{multi_album_artist}|{no_photo}|{album_sort}|{sort_field}|{sort_dir}|{offset}|{limit}|{include_ids}"
    etag = f'"lib-{hashlib.md5(sig_raw.encode("utf-8")).hexdigest()}"'

    headers_304 = {
        "ETag": etag,
        "Cache-Control": "no-cache",
        "X-Library-Version": str(cur_ver),
    }
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers_304)

    response.headers.update(headers_304)
    return build_library_view(
        db,
        view=view,
        library_id=library_id,
        missing_filter=missing_filter,
        q=q,
        track_ids_csv=track_ids,
        multi_cover=multi_cover,
        multi_track=multi_track,
        multi_album_artist=multi_album_artist,
        no_photo=no_photo,
        album_sort=album_sort,
        sort_field=sort_field,
        sort_dir=sort_dir,
        offset=offset,
        limit=limit,
        include_ids=include_ids,
    )


@router.get("/tracks/stats")
def get_library_kpi_stats(
    request: Request,
    response: Response,
    library_id: int | None = None,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    etag = f'"kpi-{app_state.LIBRARY_VERSION}-{library_id or 0}"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "no-cache"})
    response.headers["ETag"] = etag
    response.headers["Cache-Control"] = "no-cache"
    return get_cached_kpi_stats(db, library_id=library_id)


@router.get("/covers/atlas-manifest")
def get_cover_atlas_manifest(
    request: Request,
    response: Response,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    pages_data = sync_atlas_slots(db)
    page_versions = {}
    ready_pages = []
    has_missing_page = False
    for page, (p_ver, _) in pages_data.items():
        page_versions[str(page)] = p_ver
        if os.path.exists(atlas_page_filename(page, p_ver)):
            ready_pages.append(page)
        else:
            has_missing_page = True

    if has_missing_page:
        trigger_atlas_prebuild_async()

    manifest_sig = f"{app_state.LIBRARY_VERSION}|{sorted(page_versions.items())}|{sorted(ready_pages)}"
    etag = f'"atlas-{hashlib.md5(manifest_sig.encode("utf-8")).hexdigest()}"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "no-cache"})

    slot_rows = db.execute(
        text("SELECT slot_index, cover_hash FROM cover_atlas_slots ORDER BY slot_index ASC")
    ).fetchall()

    mapping = {}
    for s_idx, chash in slot_rows:
        s = int(s_idx)
        page = s // app_state.ATLAS_PAGE_CAPACITY
        rem = s % app_state.ATLAS_PAGE_CAPACITY
        row = rem // app_state.ATLAS_COLS
        col = rem % app_state.ATLAS_COLS
        mapping[chash] = [page, col, row]

    response.headers["ETag"] = etag
    response.headers["Cache-Control"] = "no-cache"
    return {
        "tile_size": app_state.ATLAS_TILE_SIZE,
        "cols": app_state.ATLAS_COLS,
        "rows": app_state.ATLAS_ROWS,
        "page_versions": page_versions,
        "ready_pages": ready_pages,
        "total_unique": len(mapping),
        "pages": len(page_versions),
        "map": mapping,
    }


@router.get("/covers/atlas/{page}")
def get_cover_atlas_page(page: int, v: str = "", db: Session = Depends(database.get_db)):
    if page < 0:
        raise HTTPException(status_code=404, detail="Page d'atlas invalide")

    pages_data = sync_atlas_slots(db)
    if page not in pages_data:
        raise HTTPException(status_code=404, detail="Page d'atlas vide")

    page_ver, page_entries = pages_data[page]
    ok = ensure_single_atlas_page_built(page, page_ver, page_entries, wait_timeout=10.0)
    if not ok:
        return Response(
            content="Atlas en cours de génération",
            status_code=503,
            headers={"Retry-After": "3"},
        )

    return FileResponse(
        atlas_page_filename(page, page_ver),
        media_type="image/jpeg",
        headers={"Cache-Control": "public, max-age=86400"},
    )