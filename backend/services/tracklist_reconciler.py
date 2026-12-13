import re
import unicodedata
from typing import Any


_RE_BRACKETS = re.compile(r"\[[^\]]*\]|\([^)]*\)")
_RE_NOISE_WORDS = re.compile(
    r"\b(remaster(ed)?|live|deluxe|edition|version|edit|mix|acoustic|demo|bonus|explicit|clean|feat\.?|ft\.?)\b",
    re.IGNORECASE,
)
_RE_NON_ALNUM = re.compile(r"[^a-z0-9]+")


def parse_track_num_int(val: Any) -> int | None:
    if val is None:
        return None
    digits = "".join(ch for ch in str(val) if ch.isdigit())
    if not digits:
        return None
    num = int(digits)
    return num if num > 0 else None


def normalize_track_compare_title(raw: str | None) -> str:
    text = str(raw or "").lower()
    text = _RE_BRACKETS.sub(" ", text)
    text = _RE_NOISE_WORDS.sub(" ", text)
    text = unicodedata.normalize("NFD", text)
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Mn")
    text = _RE_NON_ALNUM.sub(" ", text).strip()
    return text


def title_similarity_score(a: str | None, b: str | None) -> float:
    na = normalize_track_compare_title(a)
    nb = normalize_track_compare_title(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0

    words_a = set(na.split())
    words_b = set(nb.split())
    inter = len(words_a & words_b)
    union = len(words_a | words_b) or 1
    jaccard = inter / union

    longer = na if len(na) >= len(nb) else nb
    shorter = nb if len(na) >= len(nb) else na
    lcs = 0
    s_len = len(shorter)
    for i in range(s_len):
        for j in range(i + 2, s_len + 1):
            sub = shorter[i:j]
            if sub in longer and len(sub) > lcs:
                lcs = len(sub)
    sub_ratio = lcs / max(1, len(longer))
    return max(jaccard, sub_ratio)


def _rebuild_unified_rows(
    draft_tracks: list[dict],
    api_tracks: list[dict],
    used_api_indices: set[int],
) -> list[dict]:
    rows: list[dict] = []
    for idx, dt in enumerate(draft_tracks):
        n_db = parse_track_num_int(dt.get("track_number"))
        n_api = parse_track_num_int(dt.get("api_track_number"))
        sort_num = n_db if n_db is not None else (n_api if n_api is not None else 9999)
        rows.append(
            {
                "kind": "db",
                "draftIndex": idx,
                "sortNum": sort_num,
                "sortSub": 0,
            }
        )

    for m_idx, mt in enumerate(api_tracks):
        if m_idx in used_api_indices:
            continue
        n_api = parse_track_num_int(mt.get("track_number"))
        rows.append(
            {
                "kind": "api",
                "apiIndex": m_idx,
                "apiTrack": mt,
                "sortNum": n_api if n_api is not None else 9999,
                "sortSub": 1,
            }
        )

    rows.sort(key=lambda r: (r["sortNum"], r["sortSub"]))
    return rows


def reconcile_draft_tracks_with_api(
    draft_tracks: list[dict],
    api_tracks: list[dict] | None = None,
    in_flight_api_indices: list[int] | None = None,
) -> dict:
    """
    Reproduit fidèlement la réconciliation multi-passes de tag-modal.js :
    - Passe 1A : même numéro DB et API avec similarité >= 0.45
    - Passe 1B : piste DB sans numéro, titre unique, meilleur match API >= 0.65
    - Passe 2  : détection des conflits + marquage `resolvable_api_number` (gestion multi-CD)
    - Construction de `unified_rows` triées.
    """
    drafts = [dict(dt) for dt in (draft_tracks or [])]
    apis = [dict(at) for at in (api_tracks or [])]
    in_flight_set = {int(i) for i in (in_flight_api_indices or [])}

    for dt in drafts:
        dt["api_track_number"] = ""
        dt["api_title"] = ""
        dt["api_info_line"] = ""
        dt["resolvable_api_number"] = ""
        dt["api_matched_idx"] = -1
        dt["match_status"] = "none"

    if not apis:
        return {
            "draft_tracks": drafts,
            "unified_rows": _rebuild_unified_rows(drafts, [], set()),
        }

    api_list_by_num: dict[int, list[tuple[dict, int]]] = {}
    for a_idx, at in enumerate(apis):
        n = parse_track_num_int(at.get("track_number"))
        if n is not None:
            api_list_by_num.setdefault(n, []).append((at, a_idx))

    is_multi_disc_api = any(len(arr) > 1 for arr in api_list_by_num.values())

    norm_title_counts: dict[str, int] = {}
    for dt in drafts:
        nt = normalize_track_compare_title(dt.get("title"))
        if nt:
            norm_title_counts[nt] = norm_title_counts.get(nt, 0) + 1

    used_api_indices: set[int] = set()

    def score_candidate(dt: dict, at: dict) -> float:
        sim = title_similarity_score(dt.get("title"), at.get("title"))
        d_db = float(dt.get("duration") or 0)
        d_api = float(at.get("duration") or 0)
        if d_db > 0 and d_api > 0 and abs(d_db - d_api) <= 4:
            sim = min(1.0, sim + 0.05)
        return sim

    # Passe 1A : pistes DB déjà numérotées correspondant au même slot API
    for dt in drafts:
        db_num = parse_track_num_int(dt.get("track_number"))
        if db_num is None:
            continue

        best_same_idx = -1
        best_same_sim = 0.0
        for at, a_idx in api_list_by_num.get(db_num, []):
            if a_idx in used_api_indices or a_idx in in_flight_set:
                continue
            sim = score_candidate(dt, at)
            if sim > best_same_sim:
                best_same_sim = sim
                best_same_idx = a_idx

        if best_same_idx != -1 and best_same_sim >= 0.45:
            same_api = apis[best_same_idx]
            used_api_indices.add(best_same_idx)
            dt["match_status"] = "matched"
            dt["api_matched_idx"] = best_same_idx
            dt["api_track_number"] = str(same_api.get("track_number") or db_num)
            dt["api_title"] = same_api.get("title") or ""

    # Passe 1B : pistes DB sans numéro avec titre unique
    for dt in drafts:
        if dt["match_status"] != "none":
            continue
        if parse_track_num_int(dt.get("track_number")) is not None:
            continue

        nt = normalize_track_compare_title(dt.get("title"))
        if nt and norm_title_counts.get(nt, 0) > 1:
            continue

        best_api_idx = -1
        best_sim = 0.0
        for a_idx, at in enumerate(apis):
            if a_idx in used_api_indices or a_idx in in_flight_set:
                continue
            sim = score_candidate(dt, at)
            if sim > best_sim:
                best_sim = sim
                best_api_idx = a_idx

        if best_api_idx != -1 and best_sim >= 0.65:
            chosen_api = apis[best_api_idx]
            used_api_indices.add(best_api_idx)
            dt["match_status"] = "matched"
            dt["api_matched_idx"] = best_api_idx
            dt["api_track_number"] = str(chosen_api.get("track_number") or "")
            dt["api_title"] = chosen_api.get("title") or ""
            if chosen_api.get("track_number"):
                dt["track_number"] = str(chosen_api["track_number"])

    # Passe 2 : détection des conflits et candidats résolubles
    claimed_api_slot_counts: dict[int, int] = {}
    claimed_num_by_conflicts: dict[int, int] = {}
    pending_conflicts: list[tuple[dict, str, int, int]] = []

    for dt in drafts:
        if dt["match_status"] != "none":
            continue
        nt = normalize_track_compare_title(dt.get("title"))
        is_duplicate_title = bool(nt and norm_title_counts.get(nt, 0) > 1)
        db_num = parse_track_num_int(dt.get("track_number"))

        same_num_list = api_list_by_num.get(db_num, []) if db_num is not None else []
        free_same_entry = next(
            (e for e in same_num_list if e[1] not in used_api_indices and e[1] not in in_flight_set),
            same_num_list[0] if same_num_list else None,
        )
        same_num_api = free_same_entry[0] if free_same_entry else None

        best_free_idx = -1
        best_free_sim = 0.0
        for a_idx, at in enumerate(apis):
            if a_idx in used_api_indices or a_idx in in_flight_set:
                continue
            sim = score_candidate(dt, at)
            if sim > best_free_sim:
                best_free_sim = sim
                best_free_idx = a_idx

        best_any_idx = best_free_idx
        best_any_sim = best_free_sim
        if best_any_sim < 0.65:
            for a_idx, at in enumerate(apis):
                sim = score_candidate(dt, at)
                if sim > best_any_sim:
                    best_any_sim = sim
                    best_any_idx = a_idx

        if best_any_idx != -1 and best_any_sim >= 0.65:
            chosen_api = apis[best_any_idx]
            chosen_num = str(chosen_api.get("track_number") or "")
            chosen_int = parse_track_num_int(chosen_num)
            is_free_slot = (
                best_free_idx == best_any_idx
                and best_any_idx not in used_api_indices
                and best_any_idx not in in_flight_set
            )

            if is_free_slot and db_num is not None and chosen_int == db_num:
                used_api_indices.add(best_any_idx)
                dt["match_status"] = "matched"
                dt["api_matched_idx"] = best_any_idx
                dt["api_track_number"] = chosen_num
                dt["api_title"] = chosen_api.get("title") or ""
                continue

            if is_free_slot and not is_duplicate_title:
                used_api_indices.add(best_any_idx)
                dt["api_matched_idx"] = best_any_idx

            dt["match_status"] = "conflict"
            fallback_num = same_num_api.get("track_number") if same_num_api else (db_num or "")
            dt["api_track_number"] = str(chosen_num or fallback_num)
            dt["api_title"] = chosen_api.get("title") or ""

            slot_num = str(same_num_api.get("track_number") or db_num) if same_num_api else ""
            if same_num_api and slot_num != chosen_num:
                dt["api_info_line"] = f"#{slot_num} - {same_num_api.get('title', '')} | #{chosen_num} - {chosen_api.get('title', '')}"
            else:
                dt["api_info_line"] = f"#{chosen_num} - {chosen_api.get('title', '')}"

            if is_free_slot and not is_duplicate_title and chosen_num and chosen_int is not None:
                claimed_api_slot_counts[best_any_idx] = claimed_api_slot_counts.get(best_any_idx, 0) + 1
                claimed_num_by_conflicts[chosen_int] = claimed_num_by_conflicts.get(chosen_int, 0) + 1
                pending_conflicts.append((dt, chosen_num, chosen_int, best_any_idx))

        elif same_num_api and free_same_entry and free_same_entry[1] not in used_api_indices:
            dt["match_status"] = "conflict"
            dt["api_track_number"] = str(same_num_api.get("track_number") or db_num)
            dt["api_title"] = same_num_api.get("title") or ""
            dt["api_info_line"] = f"#{dt['api_track_number']} - {dt['api_title']}"

    matched_db_num_counts: dict[int, int] = {}
    for x in drafts:
        if x["match_status"] == "matched":
            n = parse_track_num_int(x.get("track_number"))
            if n is not None:
                matched_db_num_counts[n] = matched_db_num_counts.get(n, 0) + 1

    for dt, chosen_num, chosen_int, api_idx in pending_conflicts:
        if claimed_api_slot_counts.get(api_idx, 0) != 1:
            continue
        max_slots_for_num = len(api_list_by_num.get(chosen_int, [])) or 1
        already_matched_for_num = matched_db_num_counts.get(chosen_int, 0)
        conflicts_for_num = claimed_num_by_conflicts.get(chosen_int, 0)

        can_safely_assign = (
            (already_matched_for_num + conflicts_for_num <= max_slots_for_num)
            if is_multi_disc_api
            else (already_matched_for_num == 0 and conflicts_for_num == 1)
        )
        if can_safely_assign:
            dt["resolvable_api_number"] = chosen_num

    return {
        "draft_tracks": drafts,
        "unified_rows": _rebuild_unified_rows(drafts, apis, used_api_indices),
    }