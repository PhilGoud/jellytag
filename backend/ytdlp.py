import os
import re
import time
import uuid
import random
import shutil
import socket
import difflib
import threading
import contextlib
from concurrent.futures import ThreadPoolExecutor
from typing import Optional
import yt_dlp
from . import audio_core

# Cache mémoire des URLs de flux audio (TTL 2h) pour pré-écoute instantanée
_STREAM_CACHE: dict[str, dict] = {}
_STREAM_CACHE_LOCK = threading.Lock()
_STREAM_CACHE_TTL = 7200

# Cache mémoire des recherches audio (TTL 30 min)
_SEARCH_CACHE: dict[str, tuple[float, list[dict]]] = {}
_SEARCH_CACHE_LOCK = threading.Lock()
_SEARCH_CACHE_TTL = 1800



# Limitation à 1 téléchargement/conversion simultané (conteneur limité à 1 Go RAM)
DOWNLOAD_SEMAPHORE = threading.Semaphore(1)
_LAST_AUDIO_DL_TS: float = 0.0


class DownloadCancelled(Exception):
    """Levée lorsqu'un téléchargement en cours est annulé par l'utilisateur."""
    pass

COOKIE_CANDIDATE_PATHS = (
    os.getenv("YTDLP_COOKIES_FILE", ""),
    "/app/cookies.txt",
    "/tmp/jellytag_covers/cookies.txt",
    "/app/backend/cookies.txt",
    "/music/cookies.txt",
    "/tmp/jellytag_covers/yt_cookies.txt",
)
_DISABLED_COOKIE_SIG: tuple[str, float, int] | None = None
_COOKIE_VALIDATION_CACHE: dict[str, object] = {"key": None, "result": None}
_LOGGED_INVALID_COOKIE_SIG: tuple[str, float, int] | None = None

SAPISID_COOKIE_NAMES = {
    "SAPISID",
    "__Secure-3PAPISID",
    "__Secure-1PAPISID",
}
SESSION_COOKIE_NAMES = {
    "SID",
    "__Secure-1PSID",
    "__Secure-3PSID",
    "LOGIN_INFO",
}

UNWANTED_VERSION_RE = re.compile(
    r"\b(?:"
    r"live|remix|cover|karaok[eé]|instrumental|acapella|a\s+cappella|"
    r"sped\s*up|slowed|reverb|nightcore|8d\s*audio|reaction|tutorial|"
    r"concert|tour|bootleg|mashup|parody|parodie"
    r")\b",
    re.IGNORECASE,
)

BENIGN_YT_NOISE_RE = re.compile(
    r"\b(?:"
    r"official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer)?|"
    r"clip\s*officiel|audio\s*officiel|paroles|lyrics?|"
    r"ost|b\.?o\.?f?\.?|original\s*soundtrack|bande\s*originale|"
    r"hd|hq|4k|remastered|remaster"
    r")\b",
    re.IGNORECASE,
)

FEAT_CONNECTOR_RE = re.compile(
    r"(?:\b(?:featuring|feat\.?|ft\.?|avec|with)\b|[&+,/])",
    re.IGNORECASE,
)


def _normalize_match_tokens(text: str) -> list[str]:
    import unicodedata
    s = unicodedata.normalize("NFKD", text or "")
    s = "".join(ch for ch in s if not unicodedata.combining(ch)).lower()
    s = FEAT_CONNECTOR_RE.sub(" ", s)
    s = BENIGN_YT_NOISE_RE.sub(" ", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return [t for t in s.split() if t]


def _smart_match_ratio(artist: str, title: str, album: str, cand_artist: str, cand_title: str, raw_yt_title: str) -> float:
    """
    Calcule un ratio [0..1] robuste aux inversions d'ordre ('A & B - Titre' vs 'A - Titre feat. B'),
    à la présence du nom de l'album dans le titre YouTube et aux mentions bénignes (OST, Official Audio...).
    """
    ref_base_tokens = _normalize_match_tokens(f"{artist} {title}")
    ref_with_alb_tokens = _normalize_match_tokens(f"{artist} {title} {album}") if album else ref_base_tokens
    title_tokens = _normalize_match_tokens(title)

    cand_struct_tokens = _normalize_match_tokens(f"{cand_artist} {cand_title}")
    cand_raw_tokens = _normalize_match_tokens(raw_yt_title)
    cand_combined_tokens = _normalize_match_tokens(f"{cand_artist} {raw_yt_title}")

    best_ratio = 0.0
    for ref_toks in (ref_base_tokens, ref_with_alb_tokens):
        if not ref_toks:
            continue
        ref_str = " ".join(ref_toks)
        ref_sorted = " ".join(sorted(set(ref_toks)))

        for c_toks in (cand_struct_tokens, cand_raw_tokens, cand_combined_tokens):
            if not c_toks:
                continue
            c_str = " ".join(c_toks)
            c_sorted = " ".join(sorted(set(c_toks)))

            seq_direct = difflib.SequenceMatcher(None, ref_str, c_str).ratio()
            seq_sorted = difflib.SequenceMatcher(None, ref_sorted, c_sorted).ratio()
            best_ratio = max(best_ratio, seq_direct, seq_sorted)

            # Si tous les mots du titre (et de la cible) figurent dans le candidat, forte correspondance
            ref_set = set(ref_toks)
            cand_set = set(c_toks)
            title_set = set(title_tokens)
            if title_set and title_set.issubset(cand_set):
                recall = len(ref_set & cand_set) / max(1, len(ref_set))
                precision = len(ref_set & cand_set) / max(1, len(cand_set))
                # Tolère quelques mots en plus côté YouTube (ex: nom d'album répété) sans écraser le score
                token_score = recall * 0.82 + precision * 0.18
                best_ratio = max(best_ratio, token_score)

    return min(1.0, best_ratio)

CHANNEL_SUFFIX_STRIP_RE = re.compile(
    r"(?:"
    r"\s*-\s*topic|"
    r"\s*(?:official\s*(?:artist\s*)?(?:channel|music|audio|video)?|officiel(?:le)?|vevo|music|tv|records|label)"
    r")+$",
    re.IGNORECASE,
)


def _normalize_entity_key(val: str) -> str:
    import unicodedata
    s = unicodedata.normalize("NFKD", val or "")
    s = "".join(ch for ch in s if not unicodedata.combining(ch)).lower()
    return re.sub(r"[^a-z0-9]+", "", s)


def _clean_channel_for_artist_compare(channel: str) -> str:
    raw = (channel or "").strip()
    if not raw:
        return ""
    prev = None
    cur = raw
    while cur and cur != prev:
        prev = cur
        cur = CHANNEL_SUFFIX_STRIP_RE.sub("", cur).strip(" -_|•")
    if cur.lower().endswith("vevo") and len(cur) > 4:
        cur = cur[:-4].strip(" -_|•")
    return cur


def _is_artist_channel_match(channel: str, target_artist: str = "", query: str = "") -> bool:
    """Détecte si le nom de la chaîne (sans ses suffixes Officiel, VEVO, Topic...) correspond à l'artiste."""
    if not channel:
        return False
    ch_clean_key = _normalize_entity_key(_clean_channel_for_artist_compare(channel))
    ch_raw_key = _normalize_entity_key(channel)
    if not ch_clean_key or len(ch_clean_key) < 2:
        return False

    if target_artist:
        primary_artist = re.split(
            r"\s*(?:,|&|/|;|\bfeat\.?|\bft\.?|\bfeaturing\b|\bx\b)\s*",
            target_artist,
            maxsplit=1,
            flags=re.IGNORECASE,
        )[0]
        for art_cand in (target_artist, primary_artist):
            art_key = _normalize_entity_key(art_cand)
            if not art_key:
                continue
            if ch_clean_key == art_key or ch_raw_key == f"{art_key}vevo":
                return True
            if min(len(ch_clean_key), len(art_key)) >= 4 and difflib.SequenceMatcher(None, ch_clean_key, art_key).ratio() >= 0.90:
                return True

    if query and not target_artist:
        q_norm = re.sub(
            r"[^a-z0-9\s]+",
            " ",
            _clean_channel_for_artist_compare(query).lower(),
        )
        q_compact = re.sub(r"\s+", "", q_norm)
        if len(ch_clean_key) >= 3 and (q_compact.startswith(ch_clean_key) or q_compact.endswith(ch_clean_key)):
            return True

    return False


def _find_cookie_file_and_sig() -> tuple[str, tuple[str, float, int] | None]:
    for cand in COOKIE_CANDIDATE_PATHS:
        if cand and os.path.isfile(cand) and os.path.getsize(cand) > 0:
            try:
                st = os.stat(cand)
                return cand, (cand, st.st_mtime, st.st_size)
            except OSError:
                continue
    return "", None


def validate_cookies_file() -> dict:
    """
    Vérifie que cookies.txt est un fichier Netscape valide, non expiré,
    et qu'il contient les domaines et cookies de session YouTube nécessaires.
    """
    global _LOGGED_INVALID_COOKIE_SIG
    found_path, sig = _find_cookie_file_and_sig()
    if not found_path or sig is None:
        return {"valid": False, "reason": "Fichier cookies.txt introuvable ou vide", "path": ""}

    if _DISABLED_COOKIE_SIG == sig:
        return {"valid": False, "reason": "Cookies rejetés par YouTube durant la session", "path": found_path}

    now = time.time()
    # Cache mis à jour dès que le fichier change ou toutes les 60 secondes (vérification d'expiration)
    cache_key = (sig, int(now // 60))
    if _COOKIE_VALIDATION_CACHE.get("key") == cache_key and isinstance(_COOKIE_VALIDATION_CACHE.get("result"), dict):
        return _COOKIE_VALIDATION_CACHE["result"]  # type: ignore[return-value]

    try:
        with open(found_path, "rb") as f:
            raw = f.read()
        if raw.startswith(b"\xef\xbb\xbf"):
            raw = raw[3:]
        text = raw.decode("utf-8", errors="replace")
    except OSError as e:
        res = {"valid": False, "reason": f"Lecture impossible : {e}", "path": found_path}
        _COOKIE_VALIDATION_CACHE["key"] = cache_key
        _COOKIE_VALIDATION_CACHE["result"] = res
        return res

    valid_lines = 0
    expired_lines = 0
    has_youtube_domain = False
    has_google_domain = False
    has_yt_sapisid = False
    has_yt_session = False

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("#HttpOnly_"):
            line = line[len("#HttpOnly_"):]
        elif line.startswith("#"):
            continue

        parts = line.split("\t")
        if len(parts) != 7:
            continue

        domain = parts[0].strip().lower()
        exp_str = parts[4].strip()
        name = parts[5].strip()
        value = parts[6].strip()

        if not domain or not name or not exp_str.isdigit():
            continue

        exp_ts = int(exp_str)
        if exp_ts > 0 and exp_ts <= now:
            expired_lines += 1
            continue

        valid_lines += 1
        is_yt = domain == "youtube.com" or domain.endswith(".youtube.com")
        is_gg = domain == "google.com" or domain.endswith(".google.com")
        if is_yt:
            has_youtube_domain = True
        if is_gg:
            has_google_domain = True
        if is_yt and value:
            if name in SAPISID_COOKIE_NAMES:
                has_yt_sapisid = True
            if name in SESSION_COOKIE_NAMES:
                has_yt_session = True

    if valid_lines == 0:
        reason = "Aucun cookie valide au format Netscape (7 colonnes séparées par tabulations)"
        if expired_lines > 0:
            reason = f"Tous les cookies du fichier sont expirés ({expired_lines} {'expiré' if expired_lines == 1 else 'expirés'})"
        res = {"valid": False, "reason": reason, "path": found_path}
    elif not has_youtube_domain:
        res = {
            "valid": False,
            "reason": "Domaine youtube.com / music.youtube.com absent de cookies.txt",
            "path": found_path,
        }
    elif not (has_yt_sapisid and has_yt_session):
        res = {
            "valid": False,
            "reason": "Cookies SAPISID / __Secure-3PAPISID ou SID absents sur .youtube.com (ouvre music.youtube.com avant d'exporter)",
            "path": found_path,
        }
    else:
        res = {
            "valid": True,
            "reason": "OK",
            "path": found_path,
            "valid_count": valid_lines,
            "has_google": has_google_domain,
        }

    if not res["valid"] and _LOGGED_INVALID_COOKIE_SIG != sig:
        _LOGGED_INVALID_COOKIE_SIG = sig
        print(f"[yt-dlp] cookies.txt ignoré ({found_path}) : {res['reason']}", flush=True)

    _COOKIE_VALIDATION_CACHE["key"] = cache_key
    _COOKIE_VALIDATION_CACHE["result"] = res
    return res


@contextlib.contextmanager
def _ephemeral_cookiefile(source_path: Optional[str] = None):
    """
    Crée une copie temporaire propre (sans BOM, LF uniquement) pour UN seul appel YoutubeDL,
    puis la détruit immédiatement pour éviter que yt-dlp n'écrase ou ne corrompe cookies.txt.
    """
    if source_path is None:
        validation = validate_cookies_file()
        if not validation.get("valid"):
            yield None
            return
        source_path = str(validation.get("path") or "")

    if not source_path or not os.path.isfile(source_path):
        yield None
        return

    tmp_cookie = f"/tmp/jellytag_ck_{uuid.uuid4().hex}.txt"
    try:
        with open(source_path, "rb") as src_f:
            raw = src_f.read()
        if raw.startswith(b"\xef\xbb\xbf"):
            raw = raw[3:]
        raw = raw.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
        with open(tmp_cookie, "wb") as dst_f:
            dst_f.write(raw)
        yield tmp_cookie
    finally:
        try:
            if os.path.exists(tmp_cookie):
                os.remove(tmp_cookie)
        except OSError:
            pass


def _build_extractor_args(has_cookies: bool, custom_clients: Optional[list[str]] = None) -> dict:
    pot_url = (os.getenv("YTDLP_POT_BASE_URL") or "http://ytdlp-pot:4416").strip()
    if custom_clients is not None:
        clients = custom_clients
    elif has_cookies:
        clients = ["web_music", "default", "-tv"]
    else:
        clients = ["default", "-tv"]

    args: dict = {"youtube": {"player_client": clients}}
    if pot_url:
        pot_cfg = {"base_url": [pot_url]}
        args["pot:bgutil:http"] = pot_cfg
        args["youtubepot-bgutil:http"] = pot_cfg
        args["youtubepot-bgutil-http"] = pot_cfg
        args["youtubepot-bgutilhttp"] = pot_cfg
    return args


def verify_ytm_session_with_cookies(cookie_path: str, retries: int = 2) -> tuple[bool, str, dict]:
    """
    Teste réellement l'extraction d'un titre sur YouTube Music avec copie éphémère de cookies.txt + PO Token,
    et vérifie si le flux Premium 256 kbps (itag 141 / 774) est débloqué.
    """
    if not cookie_path or not os.path.isfile(cookie_path):
        return False, "Fichier cookies.txt introuvable.", {"is_premium": False, "max_bitrate": 0}

    last_err = ""
    test_url = "https://music.youtube.com/watch?v=dQw4w9WgXcQ"

    for attempt in range(max(1, retries)):
        with _ephemeral_cookiefile(cookie_path) as tmp_ck:
            if not tmp_ck:
                return False, "Impossible de préparer cookies.txt.", {"is_premium": False, "max_bitrate": 0}

            ydl_opts = {
                "quiet": True,
                "no_warnings": True,
                "skip_download": True,
                "simulate": True,
                "noplaylist": True,
                "format": "bestaudio/best",
                "ignore_no_formats_error": True,
                "socket_timeout": 15,
                "cookiefile": tmp_ck,
                "extractor_args": _build_extractor_args(has_cookies=True),
            }
            try:
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    info = ydl.extract_info(test_url, download=False)
                fmts = (info or {}).get("formats") or []
                audio_fmts = [
                    f for f in fmts
                    if f.get("url") and (f.get("acodec") not in (None, "none"))
                ]
                if audio_fmts:
                    best_fmt = _pick_best_audio_format(audio_fmts) or audio_fmts[0]
                    max_abr = int(round(max(float(f.get("abr") or f.get("tbr") or 0.0) for f in audio_fmts)))
                    has_premium_itag = any(str(f.get("format_id") or "") in ("141", "774") for f in audio_fmts)
                    is_premium = bool(has_premium_itag or max_abr >= 240)
                    if has_premium_itag and max_abr < 256:
                        max_abr = 256
                    return True, "", {
                        "is_premium": is_premium,
                        "max_bitrate": max_abr,
                        "best_format_id": str(best_fmt.get("format_id") or ""),
                    }
                if len(fmts) > 0:
                    return False, "Aucun flux audio reçu (vérifie que ytdlp-pot est démarré ou ré-exporte cookies.txt depuis /robots.txt en privé).", {
                        "is_premium": False,
                        "max_bitrate": 0,
                    }
                last_err = "Aucun flux audio renvoyé par YouTube Music."
            except Exception as e:
                err_str = str(e)
                last_err = err_str
                low_err = err_str.lower()
                if any(k in low_err for k in ("sign in to confirm", "cookies are no longer valid", "login required")):
                    return False, "Session YouTube Music expirée ou révoquée (ré-exporte cookies.txt depuis /robots.txt en privé).", {
                        "is_premium": False,
                        "max_bitrate": 0,
                    }
                if attempt + 1 < retries:
                    time.sleep(1.2)
                    continue
    short_err = last_err.splitlines()[0][:140] if last_err else "Échec de connexion à YouTube Music"
    return False, f"Échec ouverture session YTM : {short_err}", {"is_premium": False, "max_bitrate": 0}


def test_cookies_live(force_refresh: bool = True) -> dict:
    """Valide le format Netscape ET teste réellement l'ouverture de session YouTube Music."""
    global _DISABLED_COOKIE_SIG, _LOGGED_INVALID_COOKIE_SIG, _COOKIE_AUDIO_FALLBACK_SIG
    if force_refresh:
        _DISABLED_COOKIE_SIG = None
        _LOGGED_INVALID_COOKIE_SIG = None
        _COOKIE_AUDIO_FALLBACK_SIG = None
        _COOKIE_VALIDATION_CACHE["key"] = None
        _COOKIE_VALIDATION_CACHE["result"] = None

    base_info = validate_cookies_file()
    if not base_info.get("valid"):
        return base_info

    ok, err_reason, probe_meta = verify_ytm_session_with_cookies(str(base_info.get("path") or ""), retries=2)
    result = dict(base_info)
    result["is_premium"] = bool(probe_meta.get("is_premium"))
    result["max_bitrate"] = int(probe_meta.get("max_bitrate") or 0)
    if ok:
        result["valid"] = True
        result["session_verified"] = True
        result["reason"] = ""
    else:
        result["valid"] = False
        result["session_verified"] = False
        result["retryable"] = True
        result["reason"] = err_reason
    _COOKIE_VALIDATION_CACHE["result"] = result
    return result


def has_cookies_file() -> bool:
    """Indique si un fichier cookies.txt valide contenant les domaines YouTube est actif."""
    cached = _COOKIE_VALIDATION_CACHE.get("result")
    if isinstance(cached, dict) and "session_verified" in cached:
        return bool(cached.get("valid"))
    return bool(validate_cookies_file().get("valid"))


def save_uploaded_cookies(raw_bytes: bytes, target_path: str = "/tmp/jellytag_covers/cookies.txt") -> dict:
    """Enregistre le fichier téléversé sous cookies.txt, réinitialise le cache et valide son contenu."""
    global _DISABLED_COOKIE_SIG, _LOGGED_INVALID_COOKIE_SIG, _COOKIE_AUDIO_FALLBACK_SIG
    if not raw_bytes or not raw_bytes.strip():
        raise ValueError("Le fichier envoyé est vide.")

    os.makedirs(os.path.dirname(target_path), exist_ok=True)
    tmp_path = f"{target_path}.{uuid.uuid4().hex}.tmp"
    with open(tmp_path, "wb") as f:
        f.write(raw_bytes)
    os.replace(tmp_path, target_path)

    _DISABLED_COOKIE_SIG = None
    _LOGGED_INVALID_COOKIE_SIG = None
    _COOKIE_AUDIO_FALLBACK_SIG = None
    _COOKIE_VALIDATION_CACHE["key"] = None
    _COOKIE_VALIDATION_CACHE["result"] = None

    with _SEARCH_CACHE_LOCK:
        _SEARCH_CACHE.clear()

    return test_cookies_live(force_refresh=True)


def delete_cookies_files() -> dict:
    """Supprime les fichiers cookies.txt détectés et réinitialise le cache."""
    global _DISABLED_COOKIE_SIG, _LOGGED_INVALID_COOKIE_SIG, _COOKIE_AUDIO_FALLBACK_SIG
    for cand in (*COOKIE_CANDIDATE_PATHS, "/tmp/jellytag_cookies_clean.txt"):
        if cand and os.path.isfile(cand):
            try:
                os.remove(cand)
            except OSError:
                pass

    _DISABLED_COOKIE_SIG = None
    _LOGGED_INVALID_COOKIE_SIG = None
    _COOKIE_AUDIO_FALLBACK_SIG = None
    _COOKIE_VALIDATION_CACHE["key"] = None
    _COOKIE_VALIDATION_CACHE["result"] = None

    with _SEARCH_CACHE_LOCK:
        _SEARCH_CACHE.clear()

    return validate_cookies_file()


_COOKIE_AUDIO_FALLBACK_SIG: tuple[str, float, int] | None = None
_LAST_COOKIE_FAILURE_REASON: str = ""


def _base_ydl_opts(cookie_path: Optional[str] = None, custom_clients: Optional[list[str]] = None) -> dict:
    has_cookies = bool(cookie_path)
    opts = {
        "quiet": True,
        "no_warnings": True,
        "no_color": True,
        "cachedir": False,
        "nocheckcertificate": True,
        "socket_timeout": 15,
        "retries": 2,
        "fragment_retries": 2,
        "extractor_args": _build_extractor_args(has_cookies=has_cookies, custom_clients=custom_clients),
    }
    if cookie_path:
        opts["cookiefile"] = cookie_path
    return opts


def _extract_info_with_fallback(
    url_or_query: str,
    extra_opts: dict,
    download: bool = False,
    custom_clients: Optional[list[str]] = None,
) -> Optional[dict]:
    """Tente d'abord avec une copie éphémère de cookies.txt, puis bascule sans cookies en marquant info['_used_cookies']."""
    global _DISABLED_COOKIE_SIG, _LAST_COOKIE_FAILURE_REASON
    _, current_sig = _find_cookie_file_and_sig()
    has_active_cookies = bool(validate_cookies_file().get("valid"))
    attempts = [True, False] if has_active_cookies else [False]
    last_err: Exception | None = None

    for idx, use_cookies in enumerate(attempts):
        # Les clients mobiles/VR n'acceptent pas les cookies dans yt-dlp : on ignore custom_clients si inconciliable
        effective_clients = custom_clients
        if use_cookies and custom_clients and any(c in ("android_vr", "ios", "android") for c in custom_clients):
            effective_clients = ["web_music", "web_safari", "-tv"]

        ck_ctx = _ephemeral_cookiefile() if use_cookies else contextlib.nullcontext(None)
        with ck_ctx as tmp_ck:
            if use_cookies and not tmp_ck:
                continue
            opts = {**_base_ydl_opts(cookie_path=tmp_ck, custom_clients=effective_clients), **extra_opts}
            target_url = url_or_query
            if download:
                print(
                    f"[yt-dlp] Extraction download ({'cookies' if use_cookies else 'anonyme'}, clients={effective_clients}) : {target_url}",
                    flush=True,
                )
            try:
                with yt_dlp.YoutubeDL(opts) as ydl:
                    info = ydl.extract_info(target_url, download=download)
                if info:
                    if "entries" in info and not info.get("entries") and idx < len(attempts) - 1:
                        continue
                    if not download and not _pick_best_audio_format(info.get("formats") or []) and "entries" not in info:
                        if use_cookies and idx < len(attempts) - 1:
                            fmts = info.get("formats") or []
                            _DISABLED_COOKIE_SIG = current_sig
                            _LAST_COOKIE_FAILURE_REASON = "Aucun flux audio avec cookies (vérifie ytdlp-pot ou ré-exporte cookies.txt depuis /robots.txt)"
                            print(f"[yt-dlp] Aucun flux audio avec cookies ({len(fmts)} {'format' if len(fmts) == 1 else 'formats'}), bascule sans cookies.", flush=True)
                            continue
                    if isinstance(info, dict):
                        info["_used_cookies"] = bool(use_cookies)
                        if use_cookies:
                            _LAST_COOKIE_FAILURE_REASON = ""
                    return info
            except Exception as e:
                last_err = e
                if download or (use_cookies and idx < len(attempts) - 1):
                    short_e = str(e).splitlines()[0][:180] if str(e) else repr(e)
                    print(
                        f"[yt-dlp] Erreur ({'cookies' if use_cookies else 'anonyme'}) sur {target_url} : {short_e}",
                        flush=True,
                    )
                if use_cookies and idx < len(attempts) - 1:
                    err_low = str(e).lower()
                    if any(k in err_low for k in ("sign in to confirm", "cookies are no longer valid", "login required", "expired")):
                        _DISABLED_COOKIE_SIG = current_sig
                        _LAST_COOKIE_FAILURE_REASON = "Cookies expirés ou refusés par YouTube"
                    else:
                        _LAST_COOKIE_FAILURE_REASON = str(e).splitlines()[0][:120]
                    if "403" in err_low or "429" in err_low or "forbidden" in err_low:
                        time.sleep(random.uniform(2.5, 4.0))
                    continue

    if last_err:
        raise last_err
    return None


def _pick_best_audio_format(formats: list[dict]) -> Optional[dict]:
    """
    Sélectionne le meilleur flux audio natif (sans vidéo).
    Privilégie l'AAC natif (.m4a) dès 125 kbps pour éviter tout réencodage lossy-to-lossy.
    """
    audio_only = [
        f for f in (formats or [])
        if f.get("url")
        and (f.get("vcodec") in (None, "none"))
        and (f.get("acodec") not in (None, "none"))
    ]
    if not audio_only:
        audio_only = [
            f for f in (formats or [])
            if f.get("url") and (f.get("acodec") not in (None, "none"))
        ]
    if not audio_only:
        return None

    def _rank(fmt: dict) -> tuple:
        fmt_id = str(fmt.get("format_id") or "")
        abr = float(fmt.get("abr") or 0.0) or float(fmt.get("tbr") or 0.0)
        if abr <= 0 and fmt_id in ("141", "774"):
            abr = 256.0
        acodec = (fmt.get("acodec") or "").lower()
        ext = (fmt.get("ext") or "").lower()
        is_native_aac = (ext == "m4a" or "mp4a" in acodec or "aac" in acodec)
        no_video = 1 if fmt.get("vcodec") in (None, "none") else 0
        effective_quality = abr + (40.0 if (is_native_aac and abr >= 125.0) else 0.0)
        return (no_video, round(effective_quality, 1), round(abr, 1))

    return max(audio_only, key=_rank)


def _format_codec_label(acodec: str, ext: str) -> str:
    low = (acodec or "").lower()
    if "opus" in low:
        return "Opus"
    if "mp4a" in low or "aac" in low:
        return "AAC"
    if "mp3" in low:
        return "MP3"
    if "vorbis" in low:
        return "Vorbis"
    if "flac" in low:
        return "FLAC"
    return (ext or "Audio").upper()


def _cache_stream_info(video_id: str, fmt: dict, http_headers: dict):
    if not video_id or not fmt or not fmt.get("url"):
        return
    ext = (fmt.get("ext") or "").lower()
    acodec = (fmt.get("acodec") or "").lower()
    if ext == "webm" or "opus" in acodec:
        mime = "audio/webm"
    elif ext in ("m4a", "mp4") or "mp4a" in acodec:
        mime = "audio/mp4"
    elif ext == "ogg" or "vorbis" in acodec:
        mime = "audio/ogg"
    else:
        mime = "audio/mpeg"

    merged_headers = dict(http_headers or {})
    if isinstance(fmt.get("http_headers"), dict):
        merged_headers.update(fmt["http_headers"])

    with _STREAM_CACHE_LOCK:
        _STREAM_CACHE[video_id] = {
            "url": fmt["url"],
            "headers": merged_headers,
            "mime": mime,
            "expires_at": time.time() + _STREAM_CACHE_TTL,
        }


def extract_youtube_video_id(url_or_id: str) -> Optional[str]:
    """Extrait l'identifiant vidéo (11 caractères) depuis une URL YouTube / YouTube Music ou un ID brut."""
    raw = (url_or_id or "").strip()
    if not raw:
        return None
    if re.match(r"^[A-Za-z0-9_-]{11}$", raw):
        return raw
    patterns = (
        r"(?:youtu\.be/|youtube\.com/(?:watch\?.*v=|embed/|v/|shorts/|live/|music\.youtube\.com/watch\?.*v=))([A-Za-z0-9_-]{11})",
        r"[?&]v=([A-Za-z0-9_-]{11})",
    )
    for pat in patterns:
        m = re.search(pat, raw)
        if m:
            return m.group(1)
    return None


def extract_youtube_playlist_id(url_str: str) -> Optional[str]:
    """Extrait l'identifiant d'une playlist YouTube / YouTube Music lorsqu'il ne s'agit pas d'un lien de piste unitaire."""
    raw = (url_str or "").strip()
    if not raw:
        return None
    # Si un identifiant vidéo unitaire (?v=... ou youtu.be/...) est présent hors chemin /playlist, on privilégie la piste
    if "/playlist" not in raw.lower() and "/browse/" not in raw.lower() and extract_youtube_video_id(raw):
        return None
    m_list = re.search(r"[?&]list=([A-Za-z0-9_-]{10,})", raw)
    if m_list:
        return m_list.group(1)
    m_browse = re.search(r"/browse/(?:VL)?([A-Za-z0-9_-]{10,})", raw)
    if m_browse:
        pid = m_browse.group(1)
        return pid[2:] if pid.startswith("VL") and len(pid) > 12 else pid
    return None


def resolve_playlist_metadata(playlist_id_or_url: str) -> dict:
    """Extrait rapidement le titre, l'artiste, la pochette et toutes les pistes d'une playlist YouTube / YouTube Music."""
    pid = extract_youtube_playlist_id(playlist_id_or_url) or (playlist_id_or_url or "").strip()
    if not pid or not re.match(r"^[A-Za-z0-9_-]{10,}$", pid):
        raise ValueError("Identifiant de playlist YouTube / YouTube Music invalide")

    target_url = (
        f"https://music.youtube.com/playlist?list={pid}"
        if pid.startswith("OLAK5uy_")
        else f"https://www.youtube.com/playlist?list={pid}"
    )

    info = _extract_info_with_fallback(
        target_url,
        {
            "extract_flat": "in_playlist",
            "skip_download": True,
            "ignoreerrors": True,
        },
        download=False,
    )
    if not isinstance(info, dict):
        raise RuntimeError("Impossible de lire les informations de cette playlist.")

    raw_pl_title = (info.get("album") or info.get("title") or "").strip()
    raw_pl_title = re.sub(r"^Album\s*-\s*", "", raw_pl_title, flags=re.IGNORECASE).strip()
    album_val = audio_core.normalize_album_name(raw_pl_title) or raw_pl_title

    raw_pl_uploader = (info.get("artist") or info.get("channel") or info.get("uploader") or "").strip()
    clean_pl_uploader = _clean_channel_for_artist_compare(raw_pl_uploader) or re.sub(
        r"\s*-\s*Topic$", "", raw_pl_uploader, flags=re.IGNORECASE
    ).strip()
    pl_artist = audio_core.normalize_artist_name(clean_pl_uploader)
    if pl_artist.lower() in ("youtube", "youtube music", "various artists"):
        pl_artist = ""

    raw_year = str(info.get("release_year") or (info.get("release_date") or info.get("modified_date") or "")[:4] or "")
    year_val = audio_core.normalize_year(raw_year)
    cover_url = _pick_best_cover_url(info)

    tracks: list[dict] = []
    seen_vids: set[str] = set()
    artist_counts: dict[str, int] = {}

    for entry in (info.get("entries") or []):
        if not isinstance(entry, dict):
            continue
        vid = (entry.get("id") or "").strip()
        if not vid or not re.match(r"^[A-Za-z0-9_-]{11}$", vid) or vid in seen_vids:
            continue
        raw_t = (entry.get("track") or entry.get("title") or "").strip()
        if not raw_t or raw_t.lower() in ("[deleted video]", "[private video]", "deleted video", "private video"):
            continue
        seen_vids.add(vid)

        raw_entry_art = (entry.get("artist") or entry.get("channel") or entry.get("uploader") or "").strip()
        clean_entry_ch = _clean_channel_for_artist_compare(raw_entry_art) or re.sub(
            r"\s*-\s*Topic$", "", raw_entry_art, flags=re.IGNORECASE
        ).strip()
        entry_artist = audio_core.normalize_artist_name(clean_entry_ch)

        parsed_artist_prefix = ""
        if " - " in raw_t and not entry.get("track"):
            left_part, right_part = raw_t.split(" - ", 1)
            cand_left = audio_core.normalize_artist_name(left_part.strip())
            if cand_left and (
                not entry_artist
                or _normalize_entity_key(cand_left) == _normalize_entity_key(entry_artist)
                or (pl_artist and _normalize_entity_key(cand_left) == _normalize_entity_key(pl_artist))
            ):
                parsed_artist_prefix = cand_left
                raw_t = right_part.strip()

        clean_title, _ = audio_core.normalize_track_title(raw_t)
        final_title = clean_title or raw_t
        final_artist = entry_artist or parsed_artist_prefix or pl_artist

        if final_artist and final_artist.lower() not in ("artiste inconnu", "inconnu", "youtube"):
            artist_counts[final_artist] = artist_counts.get(final_artist, 0) + 1

        dur = float(entry.get("duration") or 0.0)
        tracks.append({
            "track_number": str(len(tracks) + 1),
            "title": final_title,
            "artist": final_artist,
            "duration": round(dur, 1) if dur > 0 else 0.0,
            "video_id": vid,
        })

    if not tracks:
        raise RuntimeError("Cette playlist est vide, privée ou inaccessible.")

    dominant_artist = pl_artist
    if not dominant_artist and artist_counts:
        top_art, top_cnt = max(artist_counts.items(), key=lambda kv: kv[1])
        if top_cnt >= max(1, int(len(tracks) * 0.6)):
            dominant_artist = top_art
        elif len(artist_counts) > 1:
            dominant_artist = "Various Artists"

    if dominant_artist and dominant_artist != "Various Artists":
        for tr in tracks:
            if not tr["artist"]:
                tr["artist"] = dominant_artist

    if not cover_url and tracks:
        cover_url = f"https://i.ytimg.com/vi/{tracks[0]['video_id']}/hqdefault.jpg"

    return {
        "playlist_id": pid,
        "album": album_val or "Playlist YouTube",
        "artist": dominant_artist if dominant_artist != "Various Artists" else "",
        "album_artist": dominant_artist,
        "year": year_val,
        "cover_url": cover_url,
        "track_count": len(tracks),
        "tracks": tracks,
    }


def search_youtube_by_query(query: str, limit: int = 6) -> list[dict]:
    """Recherche libre sur YouTube / YouTube Music et inspecte les candidats audio."""
    clean_q = " ".join((query or "").split()).strip()
    if not clean_q:
        return []

    cookie_sig = bool(validate_cookies_file().get("valid"))
    cache_key = f"direct_q|{clean_q.lower()}|{limit}|{cookie_sig}"
    now = time.time()
    with _SEARCH_CACHE_LOCK:
        cached = _SEARCH_CACHE.get(cache_key)
        if cached and (now - cached[0]) < _SEARCH_CACHE_TTL:
            return cached[1]

    safe_limit = max(1, min(10, int(limit)))
    search_data = _extract_info_with_fallback(
        f"ytsearch{safe_limit}:{clean_q}",
        {"extract_flat": "in_playlist", "noplaylist": True},
        download=False,
    )
    entries = (search_data or {}).get("entries") or []
    candidate_ids: list[str] = []
    for entry in entries:
        vid = entry.get("id")
        if vid and vid not in candidate_ids:
            candidate_ids.append(vid)
        if len(candidate_ids) >= safe_limit:
            break

    if not candidate_ids:
        return []

    results: list[dict] = []
    with ThreadPoolExecutor(max_workers=1) as pool:
        futures = [pool.submit(_inspect_direct_candidate, vid, clean_q) for vid in candidate_ids]
        for fut in futures:
            item = fut.result()
            if item:
                results.append(item)

    results.sort(key=lambda x: (x["score"], x.get("artist_channel_match", False), x["bitrate"]), reverse=True)
    with _SEARCH_CACHE_LOCK:
        _SEARCH_CACHE[cache_key] = (time.time(), results)
    return results


def _inspect_direct_candidate(vid: str, clean_q: str) -> Optional[dict]:
    watch_url = f"https://music.youtube.com/watch?v={vid}"
    _, cur_sig = _find_cookie_file_and_sig()
    ck_valid = bool(validate_cookies_file().get("valid")) and (_DISABLED_COOKIE_SIG != cur_sig)

    info = None
    used_ck = False
    if ck_valid:
        with _ephemeral_cookiefile() as tmp_ck:
            if tmp_ck:
                try:
                    opts_ck = {
                        **_base_ydl_opts(cookie_path=tmp_ck),
                        "format": "bestaudio/best",
                        "ignore_no_formats_error": True,
                        "noplaylist": True,
                    }
                    with yt_dlp.YoutubeDL(opts_ck) as ydl:
                        cand_info = ydl.extract_info(watch_url, download=False)
                    if cand_info and _pick_best_audio_format(cand_info.get("formats") or []):
                        info = cand_info
                        used_ck = True
                except Exception:
                    info = None

    if info is None:
        try:
            opts_anon = {
                **_base_ydl_opts(cookie_path=None),
                "format": "bestaudio/best",
                "ignore_no_formats_error": True,
                "noplaylist": True,
            }
            with yt_dlp.YoutubeDL(opts_anon) as ydl:
                info = ydl.extract_info(watch_url, download=False)
            used_ck = False
        except Exception:
            return None

    if not info:
        return None

    best_fmt = _pick_best_audio_format(info.get("formats") or [])
    if not best_fmt:
        return None

    _cache_stream_info(vid, best_fmt, info.get("http_headers") or {})

    raw_yt_title = (info.get("title") or "").strip()
    tag_title = (info.get("track") or "").strip()
    cand_title = tag_title or raw_yt_title

    artists_list = info.get("artists") or []
    raw_artist = (
        (info.get("artist") or "").strip()
        or ", ".join(str(a).strip() for a in artists_list if str(a).strip())
        or (info.get("creator") or "").strip()
    )
    tag_artist = audio_core.normalize_artist_name(raw_artist)
    channel = (info.get("channel") or info.get("uploader") or "").strip()
    clean_channel = _clean_channel_for_artist_compare(channel) or re.sub(r"\s*-\s*Topic$", "", channel, flags=re.IGNORECASE).strip()
    cand_artist = tag_artist or clean_channel
    cand_album = audio_core.normalize_album_name(info.get("album") or "")

    artist_channel_match = _is_artist_channel_match(channel, target_artist=tag_artist, query=clean_q)
    is_topic = bool(
        artist_channel_match
        or re.search(r"-\s*Topic$", channel, flags=re.IGNORECASE)
        or "official" in channel.lower()
        or "officiel" in channel.lower()
        or "vevo" in channel.lower()
        or tag_artist
    )

    cand_full = f"{cand_artist} {cand_title}".lower().strip()
    sim_full = difflib.SequenceMatcher(None, clean_q.lower(), cand_full).ratio()
    sim_raw = difflib.SequenceMatcher(None, clean_q.lower(), raw_yt_title.lower()).ratio()
    channel_bonus = 10.0 if artist_channel_match else (4.0 if is_topic else 0.0)
    score = round(max(1.0, min(99.9, max(sim_full, sim_raw) * 100.0 + channel_bonus)), 1)

    cand_duration = float(info.get("duration") or 0.0)
    filesize = int(best_fmt.get("filesize") or best_fmt.get("filesize_approx") or 0)
    raw_abr = float(best_fmt.get("abr") or 0.0)
    abr = int(round(raw_abr if raw_abr > 0 else float(best_fmt.get("tbr") or 0.0)))
    if abr <= 0 and str(best_fmt.get("format_id") or "") in ("141", "774"):
        abr = 256
    codec_label = _format_codec_label(best_fmt.get("acodec") or "", best_fmt.get("ext") or "")

    thumb = info.get("thumbnail") or ""
    if not thumb or any(bad in thumb for bad in ("maxresdefault", "hq720", "sddefault")):
        thumb = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"

    raw_year = info.get("release_year") or (info.get("release_date") or "")[:4] or ""
    tag_year = audio_core.normalize_year(str(raw_year))
    genres_list = info.get("genres") or []
    tag_genre = audio_core.normalize_genre(info.get("genre") or (genres_list[0] if genres_list else "") or "")
    cover_url = _pick_best_cover_url(info)

    return {
        "video_id": vid,
        "score": score,
        "title": cand_title or raw_yt_title,
        "raw_title": raw_yt_title,
        "artist": cand_artist,
        "channel": channel,
        "album": cand_album,
        "year": tag_year,
        "genre": tag_genre,
        "cover_url": cover_url,
        "is_topic": is_topic,
        "artist_channel_match": artist_channel_match,
        "duration": round(cand_duration, 1),
        "duration_diff": None,
        "bitrate": abr,
        "codec": codec_label,
        "filesize": filesize,
        "used_cookies": used_ck,
        "cookie_warning": "" if used_ck else (_LAST_COOKIE_FAILURE_REASON if has_cookies_file() else ""),
        "thumbnail": thumb,
        "youtube_url": f"https://www.youtube.com/watch?v={vid}",
        "music_url": f"https://music.youtube.com/watch?v={vid}",
    }


def iter_search_youtube_by_query(query: str, limit: int = 6):
    """Même recherche que search_youtube_by_query, mais émet la progression étape par étape."""
    clean_q = " ".join((query or "").split()).strip()
    if not clean_q:
        yield {"type": "done", "results": []}
        return

    cookie_sig = bool(validate_cookies_file().get("valid"))
    safe_limit = max(1, min(10, int(limit)))
    cache_key = f"direct_q|{clean_q.lower()}|{safe_limit}|{cookie_sig}"
    now = time.time()
    with _SEARCH_CACHE_LOCK:
        cached = _SEARCH_CACHE.get(cache_key)
        if cached and (now - cached[0]) < _SEARCH_CACHE_TTL:
            yield {"type": "progress", "step": 1, "total": 1, "message": "Lecture depuis le cache..."}
            yield {"type": "done", "results": cached[1]}
            return

    mode_label = "avec session cookies" if cookie_sig else "mode anonyme"
    yield {
        "type": "progress",
        "step": 1,
        "total": safe_limit + 1,
        "message": f"Étape 1/{safe_limit + 1} — Recherche de « {clean_q} » sur YouTube Music ({mode_label})...",
    }

    search_data = _extract_info_with_fallback(
        f"ytsearch{safe_limit}:{clean_q}",
        {"extract_flat": "in_playlist", "noplaylist": True},
        download=False,
    )
    entries = (search_data or {}).get("entries") or []
    candidates: list[tuple[str, str]] = []
    seen_ids: set[str] = set()
    for entry in entries:
        vid = entry.get("id")
        if vid and vid not in seen_ids:
            seen_ids.add(vid)
            candidates.append((vid, (entry.get("title") or "").strip()))
        if len(candidates) >= safe_limit:
            break

    if not candidates:
        yield {"type": "done", "results": []}
        return

    total_cands = len(candidates)
    total_steps = total_cands + 1
    results: list[dict] = []

    for idx, (vid, raw_hint_title) in enumerate(candidates, start=1):
        short_title = (raw_hint_title[:48] + "…") if len(raw_hint_title) > 48 else (raw_hint_title or vid)
        yield {
            "type": "progress",
            "step": idx + 1,
            "total": total_steps,
            "message": f"Étape {idx + 1}/{total_steps} — Analyse du candidat {idx}/{total_cands} : « {short_title} »...",
        }
        item = _inspect_direct_candidate(vid, clean_q)
        if item:
            results.append(item)

    yield {
        "type": "progress",
        "step": total_steps,
        "total": total_steps,
        "message": f"Tri des {len(results)} {'résultat trouvé' if len(results) == 1 else 'résultats trouvés'}...",
    }

    results.sort(key=lambda x: (x["score"], x.get("artist_channel_match", False), x["bitrate"]), reverse=True)
    with _SEARCH_CACHE_LOCK:
        _SEARCH_CACHE[cache_key] = (time.time(), results)

    yield {"type": "done", "results": results}


def get_cached_or_fetch_stream(video_id: str) -> dict:
    """Retourne l'URL directe + en-têtes HTTP du flux audio pour le proxy de pré-écoute."""
    if not video_id or not re.match(r"^[A-Za-z0-9_-]{6,20}$", video_id):
        raise ValueError("Identifiant vidéo invalide")

    now = time.time()
    with _STREAM_CACHE_LOCK:
        cached = _STREAM_CACHE.get(video_id)
        if cached and cached["expires_at"] > now:
            return cached

    url = f"https://music.youtube.com/watch?v={video_id}"
    info = _extract_info_with_fallback(
        url,
        {"format": "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best", "ignore_no_formats_error": True, "noplaylist": True},
        download=False,
    )
    if not info:
        raise RuntimeError("Impossible d'extraire le flux audio")

    best_fmt = _pick_best_audio_format(info.get("formats") or [])
    if not best_fmt and info.get("url"):
        best_fmt = info
    if not best_fmt:
        raise RuntimeError("Aucun flux audio disponible")

    _cache_stream_info(video_id, best_fmt, info.get("http_headers") or {})
    with _STREAM_CACHE_LOCK:
        return _STREAM_CACHE[video_id]


def _inspect_single_video(
    video_id: str,
    artist: str,
    title: str,
    album: str,
    local_duration: float,
) -> Optional[dict]:
    """Extrait les métadonnées et débits réels d'un candidat sans le télécharger."""
    if not video_id:
        return None
    watch_url = f"https://music.youtube.com/watch?v={video_id}"
    try:
        info = _extract_info_with_fallback(
            watch_url,
            {"format": "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best", "ignore_no_formats_error": True, "noplaylist": True},
            download=False,
        )
    except Exception:
        return None

    if not info:
        return None

    best_fmt = _pick_best_audio_format(info.get("formats") or [])
    if not best_fmt:
        return None

    _cache_stream_info(video_id, best_fmt, info.get("http_headers") or {})

    raw_yt_title = (info.get("title") or "").strip()
    tag_title = (info.get("track") or "").strip()
    cand_title = tag_title or raw_yt_title

    artists_list = info.get("artists") or []
    raw_artist = (
        (info.get("artist") or "").strip()
        or ", ".join(str(a).strip() for a in artists_list if str(a).strip())
        or (info.get("creator") or "").strip()
    )
    tag_artist = audio_core.normalize_artist_name(raw_artist)

    channel = (info.get("channel") or info.get("uploader") or "").strip()
    clean_channel = _clean_channel_for_artist_compare(channel) or re.sub(r"\s*-\s*Topic$", "", channel, flags=re.IGNORECASE).strip()
    cand_artist = tag_artist or clean_channel

    tag_album = audio_core.normalize_album_name(info.get("album") or "")
    cand_album = tag_album

    album_artists_list = info.get("album_artists") or []
    raw_album_artist = (
        (info.get("album_artist") or "").strip()
        or ", ".join(str(a).strip() for a in album_artists_list if str(a).strip())
    )
    tag_album_artist = audio_core.normalize_artist_name(raw_album_artist) or tag_artist

    raw_year = info.get("release_year") or (info.get("release_date") or "")[:4] or ""
    tag_year = audio_core.normalize_year(str(raw_year))

    raw_track_num = info.get("track_number")
    tag_track_number = str(raw_track_num).strip() if raw_track_num not in (None, "", 0, "0") else ""

    genres_list = info.get("genres") or []
    tag_genre = audio_core.normalize_genre(info.get("genre") or (genres_list[0] if genres_list else "") or "")

    has_complete_tags = bool(tag_title and tag_artist and tag_album)

    artist_channel_match = _is_artist_channel_match(
        channel,
        target_artist=artist or tag_artist,
        query=f"{artist} {title}".strip(),
    )
    is_topic = bool(
        artist_channel_match
        or re.search(r"-\s*Topic$", channel, flags=re.IGNORECASE)
        or "official" in channel.lower()
        or "officiel" in channel.lower()
        or "vevo" in channel.lower()
        or tag_artist
    )

    ref_full = f"{artist} {title}".lower().strip()
    ref_title = title.lower().strip()
    cand_with_art = f"{cand_artist or clean_channel} {cand_title}".lower().strip()
    cand_raw = raw_yt_title.lower().strip()

    sim_full = difflib.SequenceMatcher(None, ref_full, cand_with_art).ratio() if ref_full else 0.0
    sim_raw = difflib.SequenceMatcher(None, ref_full, cand_raw).ratio() if ref_full else 0.0
    sim_title = difflib.SequenceMatcher(None, ref_title, cand_title.lower()).ratio() if ref_title else 0.0
    sim_smart = _smart_match_ratio(
        artist=artist,
        title=title,
        album=album,
        cand_artist=cand_artist or clean_channel,
        cand_title=cand_title,
        raw_yt_title=raw_yt_title,
    )
    score = max(sim_full, sim_raw, sim_smart, (sim_title * 0.92 if not artist else 0.0)) * 100.0

    if album and cand_album:
        alb_sim = difflib.SequenceMatcher(None, album.lower().strip(), cand_album.lower()).ratio()
        if alb_sim >= 0.8:
            score += 4.0

    if artist_channel_match:
        score += 10.0
    elif is_topic:
        score += 4.0

    local_context = f"{title} {album}".strip()
    cand_context = f"{raw_yt_title} {channel}".strip()
    local_unwanted = set(m.lower() for m in UNWANTED_VERSION_RE.findall(local_context))
    cand_unwanted = set(m.lower() for m in UNWANTED_VERSION_RE.findall(cand_context))
    extra_unwanted = cand_unwanted - local_unwanted
    if extra_unwanted:
        score *= 0.55

    cand_duration = float(info.get("duration") or 0.0)
    duration_diff = None
    if local_duration > 0 and cand_duration > 0:
        duration_diff = round(cand_duration - local_duration, 1)
        abs_diff = abs(duration_diff)
        if abs_diff <= 3.0:
            score += 5.0
        elif abs_diff <= 10.0:
            score -= 5.0
        elif abs_diff <= 25.0:
            score -= 18.0
        else:
            score -= 35.0

    score = round(max(1.0, min(99.9, score)), 1)

    filesize = int(best_fmt.get("filesize") or best_fmt.get("filesize_approx") or 0)
    raw_abr = float(best_fmt.get("abr") or 0.0)
    if raw_abr > 0:
        abr = int(round(raw_abr))
    else:
        abr = int(round(float(best_fmt.get("tbr") or 0.0)))
    if abr <= 0 and str(best_fmt.get("format_id") or "") in ("141", "774"):
        abr = 256
    codec_label = _format_codec_label(best_fmt.get("acodec") or "", best_fmt.get("ext") or "")
    used_cookies = bool(info.get("_used_cookies"))

    thumb = info.get("thumbnail") or ""
    thumbs = info.get("thumbnails") or []
    if thumbs:
        for th in reversed(thumbs):
            t_url = th.get("url") or ""
            if t_url and not any(bad in t_url for bad in ("maxresdefault", "hq720", "sddefault")) and (th.get("width") or 0) <= 640:
                thumb = t_url
                break
    if not thumb or any(bad in thumb for bad in ("maxresdefault", "hq720", "sddefault")):
        thumb = f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"

    return {
        "video_id": video_id,
        "score": score,
        "title": cand_title or raw_yt_title,
        "raw_title": raw_yt_title,
        "artist": cand_artist,
        "album_artist": tag_album_artist,
        "channel": channel,
        "album": cand_album,
        "track_number": tag_track_number,
        "year": tag_year,
        "genre": tag_genre,
        "has_complete_tags": has_complete_tags,
        "is_topic": is_topic,
        "artist_channel_match": artist_channel_match,
        "duration": round(cand_duration, 1),
        "duration_diff": duration_diff,
        "bitrate": abr,
        "codec": codec_label,
        "filesize": filesize,
        "used_cookies": used_cookies,
        "cookie_warning": "" if used_cookies else (_LAST_COOKIE_FAILURE_REASON if has_cookies_file() else ""),
        "thumbnail": thumb,
        "youtube_url": f"https://www.youtube.com/watch?v={video_id}",
        "music_url": f"https://music.youtube.com/watch?v={video_id}",
    }


def search_youtube_audio(
    artist: str = "",
    title: str = "",
    album: str = "",
    local_duration: float = 0.0,
) -> list[dict]:
    """Recherche des sources audio sur YouTube / YouTube Music avec fallback automatique sans cookies."""
    clean_artist = (artist or "").strip()
    if clean_artist.lower() in ("artiste inconnu", "inconnu", "various artists"):
        clean_artist = ""
    clean_title = (title or "").strip()
    clean_album = (album or "").strip()

    query_parts = [p for p in (clean_artist, clean_title) if p]
    if not query_parts:
        return []
    query_str = " ".join(query_parts)

    cookie_sig = bool(validate_cookies_file().get("valid"))
    cache_key = f"{query_str.lower()}|{clean_album.lower()}|{round(local_duration)}|{cookie_sig}"
    now = time.time()
    with _SEARCH_CACHE_LOCK:
        cached = _SEARCH_CACHE.get(cache_key)
        if cached and (now - cached[0]) < _SEARCH_CACHE_TTL:
            return cached[1]

    search_data = _extract_info_with_fallback(
        f"ytsearch6:{query_str}",
        {"extract_flat": "in_playlist", "noplaylist": True},
        download=False,
    )

    entries = (search_data or {}).get("entries") or []
    candidate_ids = []
    for entry in entries:
        vid = entry.get("id")
        if vid and vid not in candidate_ids:
            candidate_ids.append(vid)
        if len(candidate_ids) >= 5:
            break

    if not candidate_ids:
        return []

    results = []
    for idx_cand, vid in enumerate(candidate_ids[:4]):
        if idx_cand > 0:
            time.sleep(random.uniform(0.7, 1.3))
        item = _inspect_single_video(vid, clean_artist, clean_title, clean_album, local_duration)
        if item:
            results.append(item)

    results.sort(key=lambda x: (x["score"], x.get("artist_channel_match", False), x["bitrate"]), reverse=True)

    with _SEARCH_CACHE_LOCK:
        _SEARCH_CACHE[cache_key] = (time.time(), results)

    return results


def iter_search_youtube_audio(
    artist: str = "",
    title: str = "",
    album: str = "",
    local_duration: float = 0.0,
):
    """Même recherche que search_youtube_audio, mais émet la progression étape par étape."""
    clean_artist = (artist or "").strip()
    if clean_artist.lower() in ("artiste inconnu", "inconnu", "various artists"):
        clean_artist = ""
    clean_title = (title or "").strip()
    clean_album = (album or "").strip()

    query_parts = [p for p in (clean_artist, clean_title) if p]
    if not query_parts:
        yield {"type": "done", "results": []}
        return
    query_str = " ".join(query_parts)

    cookie_sig = bool(validate_cookies_file().get("valid"))
    cache_key = f"{query_str.lower()}|{clean_album.lower()}|{round(local_duration)}|{cookie_sig}"
    now = time.time()
    with _SEARCH_CACHE_LOCK:
        cached = _SEARCH_CACHE.get(cache_key)
        if cached and (now - cached[0]) < _SEARCH_CACHE_TTL:
            yield {"type": "progress", "step": 1, "total": 1, "message": "Lecture depuis le cache..."}
            yield {"type": "done", "results": cached[1]}
            return

    mode_label = "avec session cookies" if cookie_sig else "mode anonyme"
    yield {
        "type": "progress",
        "step": 1,
        "total": 5,
        "message": f"Étape 1/5 — Recherche de « {query_str} » sur YouTube Music ({mode_label})...",
    }

    search_data = _extract_info_with_fallback(
        f"ytsearch6:{query_str}",
        {"extract_flat": "in_playlist", "noplaylist": True},
        download=False,
    )

    entries = (search_data or {}).get("entries") or []
    candidates: list[tuple[str, str]] = []
    seen_ids: set[str] = set()
    for entry in entries:
        vid = entry.get("id")
        if vid and vid not in seen_ids:
            seen_ids.add(vid)
            candidates.append((vid, (entry.get("title") or "").strip()))
        if len(candidates) >= 4:
            break

    if not candidates:
        yield {"type": "done", "results": []}
        return

    total_cands = len(candidates)
    total_steps = total_cands + 1
    results = []

    for idx, (vid, raw_hint_title) in enumerate(candidates, start=1):
        short_title = (raw_hint_title[:48] + "…") if len(raw_hint_title) > 48 else (raw_hint_title or vid)
        yield {
            "type": "progress",
            "step": idx + 1,
            "total": total_steps,
            "message": f"Étape {idx + 1}/{total_steps} — Analyse audio du candidat {idx}/{total_cands} : « {short_title} »...",
        }
        item = _inspect_single_video(vid, clean_artist, clean_title, clean_album, local_duration)
        if item:
            results.append(item)

    yield {
        "type": "progress",
        "step": total_steps,
        "total": total_steps,
        "message": f"Tri des {len(results)} {'source audio trouvée' if len(results) == 1 else 'sources audio trouvées'}...",
    }

    results.sort(key=lambda x: (x["score"], x.get("artist_channel_match", False), x["bitrate"]), reverse=True)

    with _SEARCH_CACHE_LOCK:
        _SEARCH_CACHE[cache_key] = (time.time(), results)

    yield {"type": "done", "results": results}


def _pick_best_cover_url(info: dict) -> str:
    """Privilégie la pochette carrée haute résolution de YouTube Music, sinon la meilleure miniature."""
    thumbs = [t for t in (info.get("thumbnails") or []) if t.get("url")]
    square_thumbs = []
    for t in thumbs:
        w = int(t.get("width") or 0)
        h = int(t.get("height") or 0)
        if w >= 200 and h >= 200 and abs(w - h) <= 8:
            square_thumbs.append((w * h, t["url"]))
    if square_thumbs:
        square_thumbs.sort(key=lambda x: x[0], reverse=True)
        return square_thumbs[0][1]

    sized_thumbs = [
        ((int(t.get("width") or 0)) * (int(t.get("height") or 0)), t["url"])
        for t in thumbs
        if (t.get("width") or 0) > 0 and (t.get("height") or 0) > 0
    ]
    if sized_thumbs:
        sized_thumbs.sort(key=lambda x: x[0], reverse=True)
        return sized_thumbs[0][1]

    return (info.get("thumbnail") or "").strip()


def download_audio_to_temp(video_id: str, temp_base_dir: str = "/tmp", cancel_check=None) -> str:
    """
    Télécharge le meilleur flux audio en une seule extraction :
    - Si déjà en AAC (.m4a) : remux direct sans réencodage (zéro perte).
    - Si en Opus/WebM : transcodage AAC à 256k.
    - Fallback automatique sans cookies en cas d'échec.
    """
    if not video_id or not re.match(r"^[A-Za-z0-9_-]{6,20}$", video_id):
        raise ValueError("Identifiant vidéo invalide")

    work_dir = os.path.join(temp_base_dir, f"jellytag_ytdlp_{uuid.uuid4().hex}")
    os.makedirs(work_dir, exist_ok=True)
    out_tpl = os.path.join(work_dir, "audio.%(ext)s")
    url = f"https://music.youtube.com/watch?v={video_id}"

    base_dl_opts = {
        "format": "bestaudio/best",
        "outtmpl": out_tpl,
        "noplaylist": True,
        "postprocessors": [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "m4a",
                "preferredquality": "256",
            }
        ],
        "postprocessor_args": {
            "ExtractAudio": ["-threads", "1", "-movflags", "+faststart"],
        },
    }

    dl_state = {"last_log_ts": 0.0, "last_pct": -1}

    def _progress_hook(d: dict):
        if callable(cancel_check) and cancel_check():
            raise DownloadCancelled("Téléchargement annulé (nouvelle source choisie)")
        st = d.get("status")
        now_t = time.time()
        if st == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            done = d.get("downloaded_bytes") or 0
            pct = int((done * 100) / total) if total > 0 else -1
            if (pct >= 0 and pct - dl_state["last_pct"] >= 25) or (now_t - dl_state["last_log_ts"] >= 10.0):
                dl_state["last_log_ts"] = now_t
                if pct >= 0:
                    dl_state["last_pct"] = pct
                speed = d.get("speed") or 0
                speed_str = f"{speed / 1024:.0f} Ko/s" if speed > 0 else "?"
                pct_str = f"{pct}%" if pct >= 0 else f"{done / 1024:.0f} Ko"
                print(f"[yt-dlp] [{video_id}] Téléchargement : {pct_str} ({speed_str})", flush=True)
        elif st == "finished":
            print(f"[yt-dlp] [{video_id}] Flux téléchargé, lancement post-traitement FFmpeg...", flush=True)

    def _postprocessor_hook(d: dict):
        pp_name = d.get("postprocessor") or "FFmpeg"
        st = d.get("status")
        if st in ("started", "finished"):
            print(f"[yt-dlp] [{video_id}] Post-traitement {pp_name} : {st}", flush=True)

    global _LAST_AUDIO_DL_TS
    t_wait = time.time()
    print(f"[yt-dlp] [{video_id}] Demande de téléchargement (attente sémaphore)...", flush=True)
    with DOWNLOAD_SEMAPHORE:
        waited = time.time() - t_wait
        if waited >= 0.5:
            print(f"[yt-dlp] [{video_id}] Sémaphore acquis après {waited:.1f}s", flush=True)

        if callable(cancel_check) and cancel_check():
            shutil.rmtree(work_dir, ignore_errors=True)
            raise DownloadCancelled("Téléchargement annulé avant démarrage")

        elapsed_since_last = time.time() - _LAST_AUDIO_DL_TS
        min_gap = random.uniform(3.5, 5.5)
        if _LAST_AUDIO_DL_TS > 0 and elapsed_since_last < min_gap:
            gap_wait = min_gap - elapsed_since_last
            print(f"[yt-dlp] [{video_id}] Pause inter-téléchargement ({gap_wait:.1f}s)...", flush=True)
            end_wait = time.time() + gap_wait
            while time.time() < end_wait:
                if callable(cancel_check) and cancel_check():
                    shutil.rmtree(work_dir, ignore_errors=True)
                    raise DownloadCancelled("Téléchargement annulé pendant la pause")
                time.sleep(min(0.25, max(0.01, end_wait - time.time())))

        dl_t0 = time.time()
        dl_opts_fast = {
            **base_dl_opts,
            "socket_timeout": 15,
            "retries": 2,
            "fragment_retries": 3,
            "progress_hooks": [_progress_hook],
            "postprocessor_hooks": [_postprocessor_hook],
        }
        try:
            try:
                _extract_info_with_fallback(url, dl_opts_fast, download=True, custom_clients=["web_music", "default", "-tv"])
            except DownloadCancelled:
                raise
            except Exception as _dl_err:
                _err_low = str(_dl_err).lower()
                if "403" not in _err_low and "forbidden" not in _err_low:
                    raise
                if callable(cancel_check) and cancel_check():
                    raise DownloadCancelled("Téléchargement annulé avant repli tv_simply")
                print(f"[yt-dlp] [{video_id}] Erreur 403 — dernier essai anonyme (clients=['tv_simply']) : {url}", flush=True)
                for _fname in os.listdir(work_dir):
                    _fpath = os.path.join(work_dir, _fname)
                    if os.path.isfile(_fpath):
                        try:
                            os.remove(_fpath)
                        except OSError:
                            pass
                _tv_opts = {**_base_ydl_opts(cookie_path=None, custom_clients=["tv_simply"]), **dl_opts_fast}
                with yt_dlp.YoutubeDL(_tv_opts) as _ydl:
                    _ydl.extract_info(url, download=True)
            _LAST_AUDIO_DL_TS = time.time()
            if callable(cancel_check) and cancel_check():
                shutil.rmtree(work_dir, ignore_errors=True)
                raise DownloadCancelled("Téléchargement annulé à la fin du flux")

            m4a_path = os.path.join(work_dir, "audio.m4a")
            if os.path.isfile(m4a_path) and os.path.getsize(m4a_path) > 0:
                print(
                    f"[yt-dlp] [{video_id}] Prêt : audio.m4a ({os.path.getsize(m4a_path) / 1024:.0f} Ko en {time.time() - dl_t0:.1f}s)",
                    flush=True,
                )
                return m4a_path

            for fname in os.listdir(work_dir):
                cand = os.path.join(work_dir, fname)
                if os.path.isfile(cand) and os.path.getsize(cand) > 0:
                    print(
                        f"[yt-dlp] [{video_id}] Prêt : {fname} ({os.path.getsize(cand) / 1024:.0f} Ko en {time.time() - dl_t0:.1f}s)",
                        flush=True,
                    )
                    return cand
        except DownloadCancelled:
            shutil.rmtree(work_dir, ignore_errors=True)
            raise
        except Exception as e:
            _LAST_AUDIO_DL_TS = time.time()
            shutil.rmtree(work_dir, ignore_errors=True)
            raise RuntimeError(f"Échec extraction audio yt-dlp : {e}") from e

    shutil.rmtree(work_dir, ignore_errors=True)
    raise RuntimeError("Le téléchargement audio a échoué (fichier vide ou introuvable).")


_DIRECT_META_CACHE: dict[str, tuple[float, dict]] = {}
_DIRECT_META_CACHE_TTL = 900


def resolve_direct_metadata(video_id: str) -> dict:
    """
    Récupère rapidement titre, artiste (et si dispo album, année, genre, pochette)
    uniquement via YouTube Music / yt-dlp (sans fingerprinting AcoustID).
    """
    clean_vid = extract_youtube_video_id(video_id) or (video_id or "").strip()
    now = time.time()
    if clean_vid:
        with _SEARCH_CACHE_LOCK:
            cached = _DIRECT_META_CACHE.get(clean_vid)
            if cached and (now - cached[0]) < _DIRECT_META_CACHE_TTL:
                return dict(cached[1])

    meta = {
        "title": "",
        "artist": "",
        "album_artist": "",
        "album": "",
        "year": "",
        "genre": "",
        "cover_url": "",
        "source": "",
    }

    try:
        watch_url = f"https://music.youtube.com/watch?v={clean_vid or video_id}"
        info = _extract_info_with_fallback(
            watch_url,
            {
                "skip_download": True,
                "noplaylist": True,
                "socket_timeout": 8,
                "retries": 1,
                "fragment_retries": 1,
            },
            download=False,
        )
        if isinstance(info, dict):
            raw_title = (info.get("track") or info.get("title") or "").strip()
            clean_title, _ = audio_core.normalize_track_title(raw_title)
            meta["title"] = clean_title or raw_title

            artists_list = info.get("artists") or []
            raw_artist = (
                (info.get("artist") or "").strip()
                or ", ".join(str(a).strip() for a in artists_list if str(a).strip())
                or (info.get("creator") or "").strip()
            )
            norm_artist = audio_core.normalize_artist_name(raw_artist)
            if not norm_artist:
                channel = (info.get("channel") or info.get("uploader") or "").strip()
                clean_channel = re.sub(r"\s*-\s*Topic$", "", channel, flags=re.IGNORECASE).strip()
                norm_artist = audio_core.normalize_artist_name(clean_channel)
            meta["artist"] = norm_artist
            meta["album_artist"] = norm_artist

            meta["album"] = audio_core.normalize_album_name(info.get("album") or "")
            raw_year = info.get("release_year") or (info.get("release_date") or "")[:4] or ""
            meta["year"] = audio_core.normalize_year(str(raw_year))
            genres_list = info.get("genres") or []
            meta["genre"] = audio_core.normalize_genre(info.get("genre") or (genres_list[0] if genres_list else "") or "")
            meta["cover_url"] = _pick_best_cover_url(info)
            if meta["title"] or meta["artist"]:
                meta["source"] = "youtube_music"
            if clean_vid and (meta["title"] or meta["artist"] or meta["cover_url"]):
                with _SEARCH_CACHE_LOCK:
                    _DIRECT_META_CACHE[clean_vid] = (time.time(), dict(meta))
    except Exception as e:
        print(f"[yt-dlp] Métadonnées YTM indisponibles ({video_id}): {e}", flush=True)

    return meta


def cleanup_temp_download(filepath: str):
    """Supprime le dossier temporaire créé lors du téléchargement."""
    if not filepath:
        return
    parent = os.path.dirname(filepath)
    if os.path.basename(parent).startswith("jellytag_ytdlp_"):
        shutil.rmtree(parent, ignore_errors=True)
    elif os.path.exists(filepath):
        try:
            os.remove(filepath)
        except OSError:
            pass