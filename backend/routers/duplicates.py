import math
import os
import re
from collections import defaultdict
import struct
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session
from .. import audio_core, database, models
from .. import state as app_state

router = APIRouter(prefix="/api/duplicates", tags=["duplicates"])



def _pg_trigrams(s: str) -> frozenset[str]:
    if not s:
        return frozenset()
    out = set()
    for w in s.split():
        p = f"  {w} "
        for i in range(len(p) - 2):
            out.add(p[i:i + 3])
    return frozenset(out)


def _trgm_sim(a: frozenset[str], b: frozenset[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    if inter == 0:
        return 0.0
    return inter / (len(a) + len(b) - inter)


def _find_trgm_pairs(trgms: list[frozenset[str]], min_sim: float) -> list[tuple[int, int, float]]:
    """Recherche exacte de toutes les paires (i < j) avec similarité trigramme >= min_sim via prefix filtering."""
    n = len(trgms)
    if n < 2:
        return []
    freq: dict[str, int] = defaultdict(int)
    for tg in trgms:
        for t in tg:
            freq[t] += 1

    inv: dict[str, list[int]] = defaultdict(list)
    ordered = [sorted(tg, key=lambda t: freq[t]) for tg in trgms]
    for idx, seq in enumerate(ordered):
        L = len(seq)
        if L == 0:
            continue
        pref_len = L - math.ceil(min_sim * L) + 1
        if pref_len < 1:
            pref_len = 1
        for t in seq[:pref_len]:
            inv[t].append(idx)

    pairs: list[tuple[int, int, float]] = []
    seen_for_i: set[int] = set()
    for i, seq in enumerate(ordered):
        tg_i = trgms[i]
        Li = len(tg_i)
        if Li == 0:
            continue
        pref_len = Li - math.ceil(min_sim * Li) + 1
        if pref_len < 1:
            pref_len = 1
        min_L = math.ceil(min_sim * Li)
        max_L = int(Li / min_sim) if min_sim > 0 else 10**9
        seen_for_i.clear()
        for t in seq[:pref_len]:
            for j in inv[t]:
                if j <= i or j in seen_for_i:
                    continue
                seen_for_i.add(j)
                tg_j = trgms[j]
                Lj = len(tg_j)
                if Lj < min_L or Lj > max_L:
                    continue
                sim = _trgm_sim(tg_i, tg_j)
                if sim >= min_sim:
                    pairs.append((i, j, sim))
    return pairs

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
    library_id: Optional[int] = None,
    q: str = "",
    user: str = Depends(app_state.verify_token),
    db: Session = Depends(database.get_db),
):
    ratio_thresh = max(50, min(100, threshold)) / 100.0
    lib_filter_id = int(library_id) if library_id is not None else None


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
        base_rows = db.execute(text("""
            SELECT
                id, library_id, norm_title, norm_artist, coalesce(duration, 0.0) AS duration,
                trim(regexp_replace(lower(unaccent(coalesce(subtitle, ''))), '[^a-z0-9]+', ' ', 'g')) AS sub_norm
            FROM tracks
            WHERE length(norm_title) >= 2
              AND (CAST(:lib_id AS INTEGER) IS NULL OR library_id = CAST(:lib_id AS INTEGER))
            ORDER BY id ASC
        """), {"lib_id": lib_filter_id}).mappings().all()

        if len(base_rows) < 2:
            return []

        title_trgms = [_pg_trigrams(r["norm_title"] or "") for r in base_rows]
        artist_trgms_cache: dict[int, frozenset[str]] = {}
        cand_pairs = _find_trgm_pairs(title_trgms, title_prefilter)

        scored: list[tuple[float, int, int]] = []
        for i, j, sim_t in cand_pairs:
            r1 = base_rows[i]
            r2 = base_rows[j]
            if r1["sub_norm"] != r2["sub_norm"]:
                continue
            if not allow_cross_library and r1["library_id"] is not None and r2["library_id"] is not None and r1["library_id"] != r2["library_id"]:
                continue
            na1 = r1["norm_artist"] or ""
            na2 = r2["norm_artist"] or ""
            if not na1 or not na2:
                sim_a = 0.75
            else:
                ta1 = artist_trgms_cache.get(i)
                if ta1 is None:
                    ta1 = _pg_trigrams(na1)
                    artist_trgms_cache[i] = ta1
                ta2 = artist_trgms_cache.get(j)
                if ta2 is None:
                    ta2 = _pg_trigrams(na2)
                    artist_trgms_cache[j] = ta2
                sim_a = _trgm_sim(ta1, ta2)
            if sim_a < 0.65:
                continue
            d1 = float(r1["duration"] or 0.0)
            d2 = float(r2["duration"] or 0.0)
            if d1 > 0 and d2 > 0 and abs(d1 - d2) <= 3.0:
                dur_adj = 0.04
            elif d1 > 0 and d2 > 0 and abs(d1 - d2) > 25.0:
                dur_adj = -0.08
            else:
                dur_adj = 0.0
            final_sim = min(1.0, max(0.0, sim_t * 0.60 + sim_a * 0.40 + dur_adj))
            if final_sim >= ratio_thresh:
                scored.append((final_sim, int(r1["id"]), int(r2["id"])))

        if not scored:
            return []

        scored.sort(key=lambda x: (-x[0], x[1]))
        scored = scored[:500]
        needed_ids = list({tid for _, a, b in scored for tid in (a, b)})
        detail_rows = db.execute(text("""
            SELECT
                id, library_id, artist, title, subtitle, album,
                track_number, year, bitrate, duration,
                has_cover, cover_dimensions, has_nfo,
                filepath, filename, file_size
            FROM tracks
            WHERE id = ANY(:ids)
        """), {"ids": needed_ids}).mappings().all()
        by_id = {int(r["id"]): r for r in detail_rows}

        def _track_obj(r) -> dict:
            fpath = r["filepath"] or ""
            fsize = int(r["file_size"] or 0)
            if fsize <= 0 and fpath and os.path.exists(fpath):
                try:
                    fsize = os.path.getsize(fpath)
                except OSError:
                    fsize = 0
            ext = fpath.rsplit(".", 1)[-1].upper() if fpath and "." in fpath else ""
            return {
                "id": r["id"],
                "title": r["title"] or "",
                "subtitle": r["subtitle"] or "",
                "artist": r["artist"] or "",
                "album": r["album"] or "",
                "track_number": r["track_number"] or "",
                "year": r["year"] or "",
                "bitrate": r["bitrate"] or 0,
                "duration": r["duration"] or 0.0,
                "library_id": r["library_id"],
                "has_cover": bool(r["has_cover"]),
                "cover_dimensions": r["cover_dimensions"] or "",
                "has_nfo": bool(r["has_nfo"]),
                "filepath": fpath,
                "filename": r["filename"] or "",
                "filesize": fsize,
                "ext": ext,
            }

        results = []
        for final_sim, id_a, id_b in scored:
            ra = by_id.get(id_a)
            rb = by_id.get(id_b)
            if not ra or not rb:
                continue
            pk = make_pair_key(ra["filepath"] or str(id_a), rb["filepath"] or str(id_b))
            results.append({
                "similarity": round(final_sim * 100.0, 1),
                "pair_key": pk,
                "ignored": pk in ignored_keys,
                "item_a": _track_obj(ra),
                "item_b": _track_obj(rb),
            })
        return results

    elif mode == "albums":
        album_prefilter = max(0.72, ratio_thresh - 0.12)
        base_albums = db.execute(text("""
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
              AND (CAST(:lib_id AS INTEGER) IS NULL OR library_id = CAST(:lib_id AS INTEGER))
              AND lower(trim(album)) NOT IN ('album inconnu', 'inconnu', 'unknown', '<unknown>', 'tout', 'ytm-likes')
            GROUP BY 2, 3, 4
            ORDER BY rep_id ASC
        """), {"lib_id": lib_filter_id}).mappings().all()

        alb_trgms = [_pg_trigrams(r["n_album"] or "") for r in base_albums]
        art_trgms = [_pg_trigrams(r["n_artist"] or "") for r in base_albums]
        vol_rx = re.compile(r"vol(\d+)")
        vols = [((m := vol_rx.search(r["n_album"] or "")) and m.group(1)) or "" for r in base_albums]
        generic_arts = {"inconnu", "various artists", "multi-artistes"}

        rows = []
        for i, j, sim_alb in _find_trgm_pairs(alb_trgms, album_prefilter):
            if vols[i] != vols[j]:
                continue
            a1 = base_albums[i]
            a2 = base_albums[j]
            if not allow_cross_library:
                sa = {int(x) for x in (a1["libs"] or []) if x is not None}
                sb = {int(x) for x in (a2["libs"] or []) if x is not None}
                if sa and sb and not (sa & sb):
                    continue
            if not (a1["n_artist"] or "") or not (a2["n_artist"] or "") or a1["artist"].lower() in generic_arts or a2["artist"].lower() in generic_arts:
                sim_art = 0.85
            else:
                sim_art = _trgm_sim(art_trgms[i], art_trgms[j])
            if sim_art < 0.55:
                continue
            sim = sim_alb * 0.65 + sim_art * 0.35
            if sim >= ratio_thresh:
                rows.append({
                    "sim": round(sim * 100.0, 1),
                    "id_a": a1["rep_id"], "artist_a": a1["artist"], "album_a": a1["album"], "chash_a": a1["cover_hash"], "count_a": a1["track_count"], "libs_a": a1["libs"],
                    "id_b": a2["rep_id"], "artist_b": a2["artist"], "album_b": a2["album"], "chash_b": a2["cover_hash"], "count_b": a2["track_count"], "libs_b": a2["libs"],
                })
        rows.sort(key=lambda r: -r["sim"])
        rows = rows[:400]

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
        alb_q = db.query(models.TrackCache).filter(
            text("""
                trim(coalesce(album, '')) = ANY(:albs)
                AND coalesce(nullif(trim(album_artist), ''), nullif(trim(artist), ''), 'Inconnu') = ANY(:arts)
            """)
        ).params(albs=list(needed_albums), arts=list(needed_artists))
        if lib_filter_id is not None:
            alb_q = alb_q.filter(models.TrackCache.library_id == lib_filter_id)
        candidate_tracks = alb_q.all()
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
        grouped_artists = db.execute(text("""
            SELECT
                min(id) AS rep_id,
                trim(artist) AS artist,
                count(*) AS track_count,
                max(norm_artist) AS n_artist,
                array_remove(array_agg(DISTINCT library_id), NULL) AS libs
            FROM tracks
            WHERE length(norm_artist) >= 2
              AND (CAST(:lib_id AS INTEGER) IS NULL OR library_id = CAST(:lib_id AS INTEGER))
              AND lower(trim(coalesce(artist, ''))) NOT IN ('', 'inconnu', 'artiste inconnu', 'various artists', 'multi-artistes')
            GROUP BY 2
            ORDER BY rep_id ASC
        """), {"lib_id": lib_filter_id}).mappings().all()

        art_trgms = [_pg_trigrams(r["n_artist"] or "") for r in grouped_artists]
        rows = []
        for i, j, sim in _find_trgm_pairs(art_trgms, ratio_thresh):
            a1 = grouped_artists[i]
            a2 = grouped_artists[j]
            if not allow_cross_library:
                sa = {int(x) for x in (a1["libs"] or []) if x is not None}
                sb = {int(x) for x in (a2["libs"] or []) if x is not None}
                if sa and sb and not (sa & sb):
                    continue
            rows.append({
                "sim": round(sim * 100.0, 1),
                "id_a": a1["rep_id"], "artist_a": a1["artist"], "count_a": a1["track_count"], "libs_a": a1["libs"],
                "id_b": a2["rep_id"], "artist_b": a2["artist"], "count_b": a2["track_count"], "libs_b": a2["libs"],
            })
        rows.sort(key=lambda r: -r["sim"])
        rows = rows[:500]

        if not rows:
            return []

        needed_artists = set()
        for r in rows:
            needed_artists.add(r["artist_a"])
            needed_artists.add(r["artist_b"])

        albums_by_artist: dict[str, dict[str, dict]] = {a: {} for a in needed_artists}
        tracks_by_artist: dict[str, list[dict]] = {a: [] for a in needed_artists}
        art_q = db.query(models.TrackCache).filter(text("trim(coalesce(artist, '')) = ANY(:arts)")).params(arts=list(needed_artists))
        if lib_filter_id is not None:
            art_q = art_q.filter(models.TrackCache.library_id == lib_filter_id)
        candidate_artist_tracks = art_q.all()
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
        missing_fp = db.execute(text(
            "SELECT 1 FROM track_fingerprints WHERE raw_fingerprint <> '' AND (fp_tokens IS NULL OR fp_bytes IS NULL) LIMIT 1"
        )).first()
        if missing_fp:
            backfill_missing_fp_tokens(db)

        fp_rows = db.execute(text("""
            SELECT
                f.track_id,
                coalesce(f.duration, 0.0) AS duration,
                f.fp_tokens,
                f.fp_bytes,
                t.library_id,
                trim(regexp_replace(lower(unaccent(coalesce(t.subtitle, ''))), '[^a-z0-9]+', ' ', 'g')) AS sub_norm
            FROM track_fingerprints f
            JOIN tracks t ON t.id = f.track_id
            WHERE f.fp_bytes IS NOT NULL
              AND f.fp_tokens IS NOT NULL
              AND (CAST(:lib_id AS INTEGER) IS NULL OR t.library_id = CAST(:lib_id AS INTEGER))
            ORDER BY f.track_id ASC
        """), {"lib_id": lib_filter_id}).mappings().all()

        if len(fp_rows) < 2:
            return []

        inv_toks: dict[int, list[int]] = defaultdict(list)
        for idx, r in enumerate(fp_rows):
            for tok in (r["fp_tokens"] or ()):
                inv_toks[tok].append(idx)

        scored: list[tuple[float, int, int]] = []
        fp_int_cache: dict[int, tuple[int, int]] = {}

        def _get_fp_int(idx: int) -> tuple[int, int]:
            val = fp_int_cache.get(idx)
            if val is not None:
                return val
            raw_b = bytes(fp_rows[idx]["fp_bytes"])
            n_words = len(raw_b) // 4
            val = (n_words, int.from_bytes(raw_b[:n_words * 4], "big") if n_words >= 10 else 0)
            fp_int_cache[idx] = val
            return val

        for i, r1 in enumerate(fp_rows):
            counts: dict[int, int] = defaultdict(int)
            d1 = float(r1["duration"] or 0.0)
            sub1 = r1["sub_norm"]
            lib1 = r1["library_id"]
            for tok in (r1["fp_tokens"] or ()):
                for j in inv_toks[tok]:
                    if j <= i:
                        continue
                    counts[j] += 1
            for j, shared in counts.items():
                if shared < 2:
                    continue
                r2 = fp_rows[j]
                if abs(float(r2["duration"] or 0.0) - d1) > 3.0:
                    continue
                if r2["sub_norm"] != sub1:
                    continue
                if not allow_cross_library and lib1 is not None and r2["library_id"] is not None and lib1 != r2["library_id"]:
                    continue
                w1, b1 = _get_fp_int(i)
                w2, b2 = _get_fp_int(j)
                n_words = min(w1, w2)
                if n_words < 10:
                    continue
                if w1 != n_words:
                    b1 >>= (w1 - n_words) * 32
                if w2 != n_words:
                    b2 >>= (w2 - n_words) * 32
                diff_bits = (b1 ^ b2).bit_count()
                sim_ratio = max(0.0, 1.0 - (diff_bits / (n_words * 32)))
                if sim_ratio >= ratio_thresh:
                    scored.append((sim_ratio, int(r1["track_id"]), int(r2["track_id"])))

        if not scored:
            return []

        scored.sort(key=lambda x: (-x[0], x[1]))
        scored = scored[:500]
        needed_ids = list({tid for _, a, b in scored for tid in (a, b)})
        detail_rows = db.execute(text("""
            SELECT
                id, library_id, artist, title, subtitle, album,
                track_number, year, bitrate, duration,
                has_cover, cover_dimensions, has_nfo,
                filepath, filename, file_size
            FROM tracks
            WHERE id = ANY(:ids)
        """), {"ids": needed_ids}).mappings().all()
        by_id = {int(r["id"]): r for r in detail_rows}

        def _fp_track_obj(r) -> dict:
            fpath = r["filepath"] or ""
            fsize = int(r["file_size"] or 0)
            if fsize <= 0 and fpath and os.path.exists(fpath):
                try:
                    fsize = os.path.getsize(fpath)
                except OSError:
                    fsize = 0
            ext = fpath.rsplit(".", 1)[-1].upper() if fpath and "." in fpath else ""
            return {
                "id": r["id"],
                "title": r["title"] or "",
                "subtitle": r["subtitle"] or "",
                "artist": r["artist"] or "",
                "album": r["album"] or "",
                "track_number": r["track_number"] or "",
                "year": r["year"] or "",
                "bitrate": r["bitrate"] or 0,
                "duration": r["duration"] or 0.0,
                "library_id": r["library_id"],
                "has_cover": bool(r["has_cover"]),
                "cover_dimensions": r["cover_dimensions"] or "",
                "has_nfo": bool(r["has_nfo"]),
                "filepath": fpath,
                "filename": r["filename"] or "",
                "filesize": fsize,
                "ext": ext,
            }

        matches = []
        for sim_ratio, id_a, id_b in scored:
            ra = by_id.get(id_a)
            rb = by_id.get(id_b)
            if not ra or not rb:
                continue
            pk = make_pair_key(ra["filepath"] or str(id_a), rb["filepath"] or str(id_b))
            matches.append({
                "similarity": round(sim_ratio * 100.0, 1),
                "pair_key": pk,
                "ignored": pk in ignored_keys,
                "item_a": _fp_track_obj(ra),
                "item_b": _fp_track_obj(rb),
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