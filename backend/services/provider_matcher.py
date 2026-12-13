from .. import audio_core
from .tracklist_reconciler import parse_track_num_int, title_similarity_score


def suggest_track_numbers(
    title: str = "",
    artist: str = "",
    album: str = "",
    album_artist: str = "",
    local_duration: float = 0.0,
) -> list[dict]:
    """
    Interroge les tracklists d'albums côté serveur, score par similarité de titre
    + proximité de durée (local_duration), et effectue un repli automatique sur
    audio_core.search_providers si moins de 3 candidats sont trouvés.
    """
    clean_title = (title or "").strip()
    raw_artist = (artist or "").strip()
    raw_album_artist = (album_artist or "").strip()
    eff_artist = raw_album_artist or raw_artist
    clean_album = (album or "").strip()
    dur = float(local_duration or 0.0)

    if not clean_title or (not clean_album and not eff_artist):
        return []

    candidates: list[dict] = []
    seen_keys: set[str] = set()

    # 1. Recherche dans les tracklists d'albums
    if clean_album or eff_artist:
        alb_list = audio_core.search_album_tracklists(
            artist=raw_artist or eff_artist,
            album=clean_album,
            album_artist=raw_album_artist or eff_artist,
        )
        for alb in (alb_list or []):
            tr_list = alb.get("tracks") if isinstance(alb.get("tracks"), list) else []
            if not tr_list:
                continue

            best_track = None
            best_sim = 0.0
            for tr in tr_list:
                t_num = parse_track_num_int(tr.get("track_number"))
                tr_title = tr.get("title") or ""
                if t_num is None or not tr_title:
                    continue

                sim = title_similarity_score(clean_title, tr_title)
                tr_dur = float(tr.get("duration") or 0.0)
                if dur > 0 and tr_dur > 0:
                    d_diff = abs(tr_dur - dur)
                    if d_diff <= 3.0:
                        sim = min(1.0, sim + 0.08)
                    elif d_diff > 25.0:
                        sim *= 0.80

                if sim > best_sim:
                    best_sim = sim
                    best_track = tr

            if best_track and best_sim >= 0.50:
                clean_num = str(parse_track_num_int(best_track.get("track_number")))
                album_score = float(alb.get("score") or 0.0)
                combined_score = round((album_score * 0.45) + (best_sim * 100.0 * 0.55), 1)
                combined_score = min(99.9, max(1.0, combined_score))

                dedup_key = (
                    f"{alb.get('provider', '')}|"
                    f"{(alb.get('album') or '').lower()}|"
                    f"{(alb.get('artist') or '').lower()}|"
                    f"{clean_num}"
                )
                if dedup_key not in seen_keys:
                    seen_keys.add(dedup_key)
                    candidates.append(
                        {
                            "provider": alb.get("provider", ""),
                            "score": combined_score,
                            "is_compilation": bool(alb.get("is_compilation")),
                            "title": best_track.get("title") or clean_title,
                            "artist": best_track.get("artist") or alb.get("artist") or raw_artist,
                            "album_artist": alb.get("album_artist") or alb.get("artist") or raw_album_artist,
                            "album": alb.get("album") or clean_album,
                            "track_number": clean_num,
                            "track_count": int(alb.get("track_count") or len(tr_list) or 0),
                            "year": alb.get("year") or "",
                            "genre": alb.get("genre") or "",
                            "cover_url": alb.get("cover_url") or "",
                        }
                    )

    # 2. Repli automatique sur la recherche de pistes si < 3 candidats
    if len(candidates) < 3:
        track_results = audio_core.search_providers(
            artist=raw_artist or eff_artist,
            album=clean_album,
            title=clean_title,
        )
        for r in (track_results or []):
            num_int = parse_track_num_int(r.get("track_number"))
            if num_int is None:
                continue
            clean_num = str(num_int)
            dedup_key = (
                f"{r.get('provider', '')}|"
                f"{(r.get('album') or '').lower()}|"
                f"{(r.get('artist') or '').lower()}|"
                f"{clean_num}"
            )
            if dedup_key in seen_keys:
                continue
            seen_keys.add(dedup_key)
            item = dict(r)
            item["track_number"] = clean_num
            candidates.append(item)

    candidates.sort(key=lambda r: (1 if r.get("is_compilation") else 0, -float(r.get("score") or 0.0)))
    return candidates