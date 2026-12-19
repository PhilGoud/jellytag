import os
import struct
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session
from .. import audio_core, database, models
from .. import state as app_state

router = APIRouter(prefix="/api/duplicates", tags=["duplicates"])


def encode_fp_bytes(raw_fp: list[int]) -> bytes:
    """Sérialise jusqu'à 180 entiers 32 bits en binaire compact (720 octets) pour comparaison SQL."""
    limit = min(len(raw_fp), 180)
    if limit < 10:
        return b""
    return struct.pack(f">{limit}I", *(x & 0xFFFFFFFF for x in raw_fp[:limit]))


def backfill_missing_fp_tokens(db: Session):
    """Calcule les jetons LSH et le binaire fp_bytes pour les empreintes déjà présentes en base."""
    rows = db.execute(text("""
        SELECT id, raw_fingerprint
        FROM track_fingerprints
        WHERE raw_fingerprint <> '' AND (fp_tokens IS NULL OR fp_bytes IS NULL)
    """)).fetchall()
    if not rows:
        return
    for row_id, raw_str in rows:
        raw_fp = [int(x) for x in raw_str.split(",") if x]
        tokens = audio_core.compute_fingerprint_tokens(raw_fp)
        fp_bin = encode_fp_bytes(raw_fp)
        db.execute(
            text("UPDATE track_fingerprints SET fp_tokens = CAST(:toks AS INTEGER[]), fp_bytes = :bin WHERE id = :id"),
            {"toks": tokens, "bin": fp_bin, "id": row_id},
        )
    db.commit()


class DuplicateIgnoreRequest(BaseModel):
    mode: str
    pair_key: str


@router.get("")
def detect_duplicates(
    mode: str = "tracks",
    threshold: int = 90,
    allow_cross_library: bool = False,
    q: str = "",
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    ratio_thresh = max(50, min(100, threshold)) / 100.0


    def _is_cross_library_pair(r) -> bool:
        if allow_cross_library:
            return False
        keys = r.keys() if hasattr(r, "keys") else ()
        if "lib_a" in keys and "lib_b" in keys:
            la, lb = r["lib_a"], r["lib_b"]
            if la is not None and lb is not None and int(la) != int(lb):
                return True
        if "libs_a" in keys and "libs_b" in keys:
            sa = {int(x) for x in (r["libs_a"] or []) if x is not None}
            sb = {int(x) for x in (r["libs_b"] or []) if x is not None}
            if sa and sb and not (sa & sb):
                return True
        return False

    def build_track_detail(prefix: str, row) -> dict:
        fpath = row[f"path_{prefix}"] or ""
        fsize = int(row[f"size_{prefix}"] or 0)
        if fsize <= 0 and fpath and os.path.exists(fpath):
            try:
                fsize = os.path.getsize(fpath)
            except OSError:
                fsize = 0
        ext = fpath.rsplit(".", 1)[-1].upper() if fpath and "." in fpath else ""
        return {
            "id": row[f"id_{prefix}"],
            "title": row[f"title_{prefix}"] or "",
            "subtitle": row[f"subtitle_{prefix}"] or "",
            "artist": row[f"artist_{prefix}"] or "",
            "album": row[f"album_{prefix}"] or "",
            "track_number": row[f"track_{prefix}"] or "",
            "year": row[f"year_{prefix}"] or "",
            "bitrate": row[f"bitrate_{prefix}"] or 0,
            "duration": row[f"dur_{prefix}"] or 0.0,
            "library_id": row[f"lib_{prefix}"] if f"lib_{prefix}" in row.keys() else None,
            "has_cover": bool(row[f"cover_{prefix}"]),
            "cover_dimensions": row[f"cdim_{prefix}"] or "",
            "has_nfo": bool(row[f"nfo_{prefix}"]),
            "filepath": fpath,
            "filename": row[f"file_{prefix}"] or "",
            "filesize": fsize,
            "ext": ext,
        }

    ignored_rows = db.execute(
        text("SELECT pair_key FROM ignored_duplicates WHERE mode = :m"),
        {"m": mode},
    ).fetchall()
    ignored_keys = {row[0] for row in ignored_rows}

    def make_pair_key(key_a: str, key_b: str) -> str:
        a = (key_a or "").strip().lower()
        b = (key_b or "").strip().lower()
        first, second = (a, b) if a <= b else (b, a)
        return f"{first}|||{second}"

    if mode == "tracks":
        title_prefilter = max(0.70, ratio_thresh - 0.10)
        db.execute(text("SELECT set_config('pg_trgm.similarity_threshold', :t, true)"), {"t": str(title_prefilter)})

        rows = db.execute(text("""
            WITH cand_pairs AS (
                SELECT
                    t1.id AS id_a,
                    t2.id AS id_b,
                    similarity(t1.norm_title, t2.norm_title) AS sim_t,
                    CASE
                        WHEN t1.norm_artist = '' OR t2.norm_artist = '' THEN 0.75
                        ELSE similarity(t1.norm_artist, t2.norm_artist)
                    END AS sim_a,
                    CASE
                        WHEN t1.duration > 0 AND t2.duration > 0 AND abs(t1.duration - t2.duration) <= 3.0 THEN 0.04
                        WHEN t1.duration > 0 AND t2.duration > 0 AND abs(t1.duration - t2.duration) > 25.0 THEN -0.08
                        ELSE 0.0
                    END AS dur_adj
                FROM tracks t1
                JOIN tracks t2
                  ON t1.id < t2.id
                 AND t1.norm_title % t2.norm_title
                WHERE length(t1.norm_title) >= 2
                  AND length(t2.norm_title) >= 2
                  AND trim(regexp_replace(lower(unaccent(coalesce(t1.subtitle, ''))), '[^a-z0-9]+', ' ', 'g')) = trim(regexp_replace(lower(unaccent(coalesce(t2.subtitle, ''))), '[^a-z0-9]+', ' ', 'g'))
            ),
            top_pairs AS (
                SELECT
                    id_a,
                    id_b,
                    least(1.0, greatest(0.0, sim_t * 0.60 + sim_a * 0.40 + dur_adj)) AS final_sim
                FROM cand_pairs
                WHERE sim_t >= :min_title_sim
                  AND sim_a >= 0.65
                  AND least(1.0, greatest(0.0, sim_t * 0.60 + sim_a * 0.40 + dur_adj)) >= :thresh
                ORDER BY final_sim DESC, id_a ASC
                LIMIT 500
            )
            SELECT
                round((p.final_sim * 100)::numeric, 1) AS sim,
                t1.id AS id_a, t1.library_id AS lib_a, t1.artist AS artist_a, t1.title AS title_a, t1.subtitle AS subtitle_a, t1.album AS album_a,
                t1.track_number AS track_a, t1.year AS year_a, t1.bitrate AS bitrate_a, t1.duration AS dur_a,
                t1.has_cover AS cover_a, t1.cover_dimensions AS cdim_a, t1.has_nfo AS nfo_a,
                t1.filepath AS path_a, t1.filename AS file_a, t1.file_size AS size_a,
                t2.id AS id_b, t2.library_id AS lib_b, t2.artist AS artist_b, t2.title AS title_b, t2.subtitle AS subtitle_b, t2.album AS album_b,
                t2.track_number AS track_b, t2.year AS year_b, t2.bitrate AS bitrate_b, t2.duration AS dur_b,
                t2.has_cover AS cover_b, t2.cover_dimensions AS cdim_b, t2.has_nfo AS nfo_b,
                t2.filepath AS path_b, t2.filename AS file_b, t2.file_size AS size_b
            FROM top_pairs p
            JOIN tracks t1 ON t1.id = p.id_a
            JOIN tracks t2 ON t2.id = p.id_b
            ORDER BY p.final_sim DESC, p.id_a ASC;
        """), {"thresh": ratio_thresh, "min_title_sim": title_prefilter}).mappings().all()

        results = []
        for r in rows:
            pk = make_pair_key(r["path_a"] or str(r["id_a"]), r["path_b"] or str(r["id_b"]))
            results.append({
                "similarity": float(r["sim"]),
                "pair_key": pk,
                "ignored": pk in ignored_keys,
                "item_a": build_track_detail("a", r),
                "item_b": build_track_detail("b", r),
            })
        return results

    elif mode == "albums":
        album_prefilter = max(0.72, ratio_thresh - 0.12)
        db.execute(text("SELECT set_config('pg_trgm.similarity_threshold', :t, true)"), {"t": str(album_prefilter)})

        rows = db.execute(text("""
            WITH base_albums AS (
                SELECT
                    min(id) AS rep_id,
                    coalesce(nullif(trim(album_artist), ''), nullif(trim(artist), ''), 'Inconnu') AS artist,
                    trim(album) AS album,
                    coalesce(nullif(cover_hash, ''), 'none') AS cover_hash,
                    count(*) AS track_count,
                    max(norm_album) AS n_album,
                    array_remove(array_agg(DISTINCT library_id), NULL) AS libs,
                    normalize_match_text(coalesce(nullif(trim(album_artist), ''), nullif(trim(artist), ''), 'Inconnu'), 'artist') AS n_artist
                FROM tracks
                WHERE length(norm_album) >= 2
                  AND lower(trim(album)) NOT IN ('album inconnu', 'inconnu', 'unknown', '<unknown>', 'tout', 'ytm-likes')
                GROUP BY 2, 3, 4
            ),
            scored_albums AS (
                SELECT
                    a1, a2,
                    similarity(a1.n_album, a2.n_album) AS sim_alb,
                    CASE
                        WHEN a1.n_artist = '' OR a2.n_artist = ''
                             OR lower(a1.artist) IN ('inconnu', 'various artists', 'multi-artistes')
                             OR lower(a2.artist) IN ('inconnu', 'various artists', 'multi-artistes')
                        THEN 0.85
                        ELSE similarity(a1.n_artist, a2.n_artist)
                    END AS sim_art
                FROM base_albums a1
                JOIN base_albums a2
                  ON a1.rep_id < a2.rep_id
                 AND a1.n_album % a2.n_album
                WHERE coalesce(substring(a1.n_album from 'vol(\\d+)'), '') = coalesce(substring(a2.n_album from 'vol(\\d+)'), '')
            )
            SELECT
                round(((sim_alb * 0.65 + sim_art * 0.35) * 100)::numeric, 1) AS sim,
                (a1).rep_id AS id_a, (a1).artist AS artist_a, (a1).album AS album_a, (a1).cover_hash AS chash_a, (a1).track_count AS count_a, (a1).libs AS libs_a,
                (a2).rep_id AS id_b, (a2).artist AS artist_b, (a2).album AS album_b, (a2).cover_hash AS chash_b, (a2).track_count AS count_b, (a2).libs AS libs_b
            FROM scored_albums
            WHERE sim_alb >= :min_alb_sim
              AND sim_art >= 0.55
              AND (sim_alb * 0.65 + sim_art * 0.35) >= :thresh
            ORDER BY sim DESC
            LIMIT 400;
        """), {"thresh": ratio_thresh, "min_alb_sim": album_prefilter}).mappings().all()

        if not rows:
            return []

        needed_keys = set()
        needed_albums = set()
        needed_artists = set()
        for r in rows:
            needed_keys.add((r["artist_a"], r["album_a"], r["chash_a"]))
            needed_keys.add((r["artist_b"], r["album_b"], r["chash_b"]))
            needed_albums.add(r["album_a"])
            needed_albums.add(r["album_b"])
            needed_artists.add(r["artist_a"])
            needed_artists.add(r["artist_b"])

        tracks_by_group: dict[tuple[str, str, str], list] = {k: [] for k in needed_keys}
        candidate_tracks = (
            db.query(models.TrackCache)
            .filter(
                text("""
                    trim(coalesce(album, '')) = ANY(:albs)
                    AND coalesce(nullif(trim(album_artist), ''), nullif(trim(artist), ''), 'Inconnu') = ANY(:arts)
                """)
            )
            .params(albs=list(needed_albums), arts=list(needed_artists))
            .all()
        )
        candidate_tracks.sort(key=lambda x: (
            int("".join(ch for ch in str(x.track_number or "").split("/", 1)[0] if ch.isdigit()) or 9999),
            (x.filename or "").lower(),
            x.id,
        ))
        for t in candidate_tracks:
            k = (
                (t.album_artist or "").strip() or (t.artist or "").strip() or "Inconnu",
                (t.album or "").strip() or "Inconnu",
                (t.cover_hash or "").strip() or "none",
            )
            if k in tracks_by_group:
                tracks_by_group[k].append(t)

        def build_album_side(rep_id: int, art: str, alb: str, chash: str, count: int) -> dict:
            grp_tracks = tracks_by_group.get((art, alb, chash), [])
            sample_id = grp_tracks[0].id if grp_tracks else rep_id
            has_cov = chash != "none" and any(x.has_cover for x in grp_tracks)
            has_nfo = any(x.has_nfo for x in grp_tracks)
            years = [x.year for x in grp_tracks if x.year and x.year != "0000"]
            year_val = years[0] if years else ""
            folder_paths = sorted({os.path.dirname(x.filepath) for x in grp_tracks if x.filepath})
            dims = [x.cover_dimensions for x in grp_tracks if x.cover_dimensions]
            cover_dim = dims[0] if dims else ""
            return {
                "group_key": f"{art}|||{alb}|||{chash}",
                "sample_track_id": sample_id,
                "artist": art,
                "album": alb,
                "cover_hash": chash,
                "has_cover": has_cov,
                "cover_dimensions": cover_dim,
                "has_nfo": has_nfo,
                "year": year_val,
                "folder_paths": folder_paths,
                "track_count": len(grp_tracks) or count,
                "tracks": [
                    {
                        "id": x.id,
                        "track_number": x.track_number or "",
                        "title": x.title or x.filename,
                        "subtitle": x.subtitle or "",
                        "filename": x.filename,
                        "filepath": x.filepath or "",
                        "duration": x.duration or 0.0,
                        "bitrate": x.bitrate or 0,
                        "ext": x.filepath.rsplit(".", 1)[-1].upper() if "." in x.filepath else "",
                    }
                    for x in grp_tracks
                ],
            }

        results = []
        for r in rows:
            side_a = build_album_side(r["id_a"], r["artist_a"], r["album_a"], r["chash_a"], r["count_a"])
            side_b = build_album_side(r["id_b"], r["artist_b"], r["album_b"], r["chash_b"], r["count_b"])
            pk = make_pair_key(side_a["group_key"], side_b["group_key"])
            results.append({
                "similarity": float(r["sim"]),
                "pair_key": pk,
                "ignored": pk in ignored_keys,
                "item_a": side_a,
                "item_b": side_b,
            })
        return results

    elif mode == "artists":
        db.execute(text("SELECT set_config('pg_trgm.similarity_threshold', :t, true)"), {"t": str(ratio_thresh)})

        rows = db.execute(text("""
            WITH grouped_artists AS (
                SELECT
                    min(id) AS rep_id,
                    trim(artist) AS artist,
                    count(*) AS track_count,
                    max(norm_artist) AS n_artist,
                    array_remove(array_agg(DISTINCT library_id), NULL) AS libs
                FROM tracks
                WHERE length(norm_artist) >= 2
                  AND lower(trim(coalesce(artist, ''))) NOT IN ('', 'inconnu', 'artiste inconnu', 'various artists', 'multi-artistes')
                GROUP BY 2
            ),
            scored AS (
                SELECT
                    a1, a2,
                    similarity(a1.n_artist, a2.n_artist) AS sim
                FROM grouped_artists a1
                JOIN grouped_artists a2
                  ON a1.rep_id < a2.rep_id
                 AND a1.n_artist % a2.n_artist
            )
            SELECT
                round((sim * 100)::numeric, 1) AS sim,
                (a1).rep_id AS id_a, (a1).artist AS artist_a, (a1).track_count AS count_a, (a1).libs AS libs_a,
                (a2).rep_id AS id_b, (a2).artist AS artist_b, (a2).track_count AS count_b, (a2).libs AS libs_b
            FROM scored
            WHERE sim >= :thresh
            ORDER BY sim DESC
            LIMIT 500;
        """), {"thresh": ratio_thresh}).mappings().all()

        if not rows:
            return []

        needed_artists = set()
        for r in rows:
            needed_artists.add(r["artist_a"])
            needed_artists.add(r["artist_b"])

        albums_by_artist: dict[str, dict[str, dict]] = {a: {} for a in needed_artists}
        tracks_by_artist: dict[str, list[dict]] = {a: [] for a in needed_artists}
        candidate_artist_tracks = (
            db.query(models.TrackCache)
            .filter(text("trim(coalesce(artist, '')) = ANY(:arts)"))
            .params(arts=list(needed_artists))
            .all()
        )
        candidate_artist_tracks.sort(key=lambda x: (
            (x.album or "").lower(),
            int("".join(ch for ch in str(x.track_number or "").split("/", 1)[0] if ch.isdigit()) or 9999),
            (x.filename or "").lower(),
            x.id,
        ))
        for t in candidate_artist_tracks:
            art_key = (t.artist or "").strip() or "Inconnu"
            if art_key not in albums_by_artist:
                continue
            alb_name = (t.album or "").strip() or "Album inconnu"
            alb_norm = alb_name.lower()
            grp = albums_by_artist[art_key].get(alb_norm)
            if not grp:
                albums_by_artist[art_key][alb_norm] = {
                    "album": alb_name,
                    "track_count": 1,
                    "has_cover": bool(t.has_cover),
                    "sample_track_id": t.id,
                    "cover_hash": (t.cover_hash or "").strip() if t.has_cover else "",
                    "cover_dimensions": (t.cover_dimensions or "").strip() if t.has_cover else "",
                }
            else:
                grp["track_count"] += 1
                if t.has_cover and not grp["has_cover"]:
                    grp["has_cover"] = True
                    grp["sample_track_id"] = t.id
                    grp["cover_hash"] = (t.cover_hash or "").strip()
                    grp["cover_dimensions"] = (t.cover_dimensions or "").strip()

            tracks_by_artist[art_key].append({
                "id": t.id,
                "track_number": t.track_number or "",
                "title": t.title or t.filename,
                "subtitle": t.subtitle or "",
                "album": (t.album or "").strip(),
                "filename": t.filename,
                "filepath": t.filepath or "",
                "duration": t.duration or 0.0,
                "bitrate": t.bitrate or 0,
                "ext": t.filepath.rsplit(".", 1)[-1].upper() if t.filepath and "." in t.filepath else "",
            })

        def build_artist_side(rep_id: int, art_name: str, track_cnt: int) -> dict:
            alb_list = sorted(
                albums_by_artist.get(art_name, {}).values(),
                key=lambda x: x["album"].lower(),
            )
            return {
                "id": rep_id,
                "label": art_name,
                "track_count": int(track_cnt),
                "sublabel": f"{track_cnt} {'piste' if track_cnt == 1 else 'pistes'} dans la bibliothèque",
                "albums": alb_list,
                "tracks": tracks_by_artist.get(art_name, []),
            }

        results = []
        for r in rows:
            pk = make_pair_key(r["artist_a"], r["artist_b"])
            results.append({
                "similarity": float(r["sim"]),
                "pair_key": pk,
                "ignored": pk in ignored_keys,
                "item_a": build_artist_side(r["id_a"], r["artist_a"], r["count_a"]),
                "item_b": build_artist_side(r["id_b"], r["artist_b"], r["count_b"]),
            })
        return results

    elif mode == "fingerprint":
        backfill_missing_fp_tokens(db)

        matched_rows = db.execute(text("""
            WITH lsh_candidates AS (
                SELECT
                    f1.track_id AS tid_a,
                    f2.track_id AS tid_b,
                    chromaprint_similarity(f1.fp_bytes, f2.fp_bytes) AS sim_ratio
                FROM track_fingerprints f1
                JOIN track_fingerprints f2
                  ON f1.track_id < f2.track_id
                 AND f2.duration BETWEEN (f1.duration - 3.0) AND (f1.duration + 3.0)
                 AND f1.fp_tokens && f2.fp_tokens
                 AND (
                     SELECT count(*)
                     FROM unnest(f1.fp_tokens) x
                     WHERE x = ANY(f2.fp_tokens)
                 ) >= 2
                WHERE f1.fp_bytes IS NOT NULL
                  AND f2.fp_bytes IS NOT NULL
            ),
            matched_ids AS (
                SELECT tid_a, tid_b, sim_ratio
                FROM lsh_candidates
                WHERE sim_ratio >= :thresh
                ORDER BY sim_ratio DESC
                LIMIT 500
            )
            SELECT
                round((m.sim_ratio * 100)::numeric, 1) AS sim,
                t1.id AS id_a, t1.library_id AS lib_a, t1.artist AS artist_a, t1.title AS title_a, t1.subtitle AS subtitle_a, t1.album AS album_a,
                t1.track_number AS track_a, t1.year AS year_a, t1.bitrate AS bitrate_a, t1.duration AS dur_a,
                t1.has_cover AS cover_a, t1.cover_dimensions AS cdim_a, t1.has_nfo AS nfo_a,
                t1.filepath AS path_a, t1.filename AS file_a, t1.file_size AS size_a,
                t2.id AS id_b, t2.library_id AS lib_b, t2.artist AS artist_b, t2.title AS title_b, t2.subtitle AS subtitle_b, t2.album AS album_b,
                t2.track_number AS track_b, t2.year AS year_b, t2.bitrate AS bitrate_b, t2.duration AS dur_b,
                t2.has_cover AS cover_b, t2.cover_dimensions AS cdim_b, t2.has_nfo AS nfo_b,
                t2.filepath AS path_b, t2.filename AS file_b, t2.file_size AS size_b
            FROM matched_ids m
            JOIN tracks t1 ON t1.id = m.tid_a
            JOIN tracks t2 ON t2.id = m.tid_b
            WHERE trim(regexp_replace(lower(unaccent(coalesce(t1.subtitle, ''))), '[^a-z0-9]+', ' ', 'g')) = trim(regexp_replace(lower(unaccent(coalesce(t2.subtitle, ''))), '[^a-z0-9]+', ' ', 'g'))
            ORDER BY m.sim_ratio DESC;
        """), {"thresh": ratio_thresh}).mappings().all()

        matches = []
        for p in matched_rows:
            pk = make_pair_key(p["path_a"] or str(p["id_a"]), p["path_b"] or str(p["id_b"]))
            matches.append({
                "similarity": float(p["sim"]),
                "pair_key": pk,
                "ignored": pk in ignored_keys,
                "item_a": build_track_detail("a", p),
                "item_b": build_track_detail("b", p),
            })

        return matches

    return []


@router.get("/ignored-counts")
def get_ignored_duplicates_counts(
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    rows = db.execute(text("SELECT mode, count(*) FROM ignored_duplicates GROUP BY mode")).fetchall()
    counts = {"tracks": 0, "fingerprint": 0, "albums": 0, "artists": 0}
    for m, cnt in rows:
        counts[m] = int(cnt)
    return counts


@router.post("/ignore")
def ignore_duplicate_pair(
    payload: DuplicateIgnoreRequest,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    if not payload.mode or not payload.pair_key:
        raise HTTPException(status_code=400, detail="Paramètres invalides")
    db.execute(
        text("""
            INSERT INTO ignored_duplicates (mode, pair_key)
            VALUES (:m, :pk)
            ON CONFLICT (mode, pair_key) DO NOTHING
        """),
        {"m": payload.mode, "pk": payload.pair_key},
    )
    db.commit()
    return {"status": "ignored"}


@router.post("/unignore")
def unignore_duplicate_pair(
    payload: DuplicateIgnoreRequest,
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    if not payload.mode or not payload.pair_key:
        raise HTTPException(status_code=400, detail="Paramètres invalides")
    db.execute(
        text("DELETE FROM ignored_duplicates WHERE mode = :m AND pair_key = :pk"),
        {"m": payload.mode, "pk": payload.pair_key},
    )
    db.commit()
    return {"status": "unignored"}