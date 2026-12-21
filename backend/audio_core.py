import base64
import html
import io
import os
import re
import json
import shutil
import struct
import difflib
import hashlib
import subprocess
import unicodedata
import requests
import xml.etree.ElementTree as ET

try:
    from PIL import Image, ImageFile, PngImagePlugin
    ImageFile.LOAD_TRUNCATED_IMAGES = True
    PngImagePlugin.MAX_TEXT_CHUNK = 64 * 1024 * 1024
    PngImagePlugin.MAX_TEXT_MEMORY = 64 * 1024 * 1024
    Image.init()
    HAS_PIL = True
except ImportError:
    HAS_PIL = False
from mutagen import File as MutagenFile
from mutagen.easyid3 import EasyID3
from mutagen.id3 import (
    ID3, APIC, USLT, TXXX, TBPM, TCON, TIT3, TSOP, TSO2, TSOA, TCMP, TPOS, COMM, WXXX, PRIV, ID3NoHeaderError,
)
from mutagen.mp3 import MP3
from mutagen.flac import FLAC, Picture
from mutagen.mp4 import MP4, MP4Cover, MP4FreeForm
from mutagen.oggvorbis import OggVorbis
try:
    from mutagen.oggopus import OggOpus
except ImportError:
    OggOpus = None

COVER_FILENAMES = (
    "cover.jpg", "cover.jpeg", "cover.png", "cover.webp",
    "folder.jpg", "folder.jpeg", "folder.png", "folder.webp",
    "front.jpg", "front.jpeg", "front.png",
)

JELLYFIN_EXTRA_ARTWORK = (
    "backdrop.jpg", "backdrop.jpeg", "backdrop.png", "backdrop.webp",
    "fanart.jpg", "fanart.jpeg", "fanart.png",
    "landscape.jpg", "landscape.png",
    "banner.jpg", "banner.png",
    "logo.png", "logo.svg",
    "clearart.png", "disc.png", "cdart.png",
)

IGNORED_ALBUM_NAMES = {
    "album inconnu",
    "inconnu",
    "unknown",
    "<unknown>",
    "<non défini>",
    "<non defini>",
    "tout",
    "ytm-likes",
    "musictube",
}

IGNORED_ARTIST_NAMES = {
    "artiste inconnu",
    "inconnu",
    "unknown",
    "unknown artist",
    "non défini",
    "non defini",
    "none",
    "null",
    "n/a",
}

_TRAILING_AUDIO_EXT_RE = re.compile(
    r"(?:\.(?:mp3|flac|m4a|mp4|aac|ogg|opus|wav|wma|aiff|alac))+\s*$",
    re.IGNORECASE,
)


def clean_html_and_audio_ext(text: str) -> str:
    """Décode les entités HTML (&amp;, &#039;, &quot;...) et supprime les extensions audio en fin de chaîne (.mp3, .flac...)."""
    if not text:
        return ""
    cleaned = str(text)
    for _ in range(2):
        unescaped = html.unescape(cleaned)
        if unescaped == cleaned:
            break
        cleaned = unescaped
    cleaned = cleaned.replace("\xa0", " ").replace("\u202f", " ").replace("\u2007", " ")
    cleaned = _TRAILING_AUDIO_EXT_RE.sub("", cleaned)
    return " ".join(cleaned.split()).strip()


def normalize_album_name(album: str) -> str:
    """Remplace les noms d'albums génériques ou de playlists par une chaîne vide."""
    if not album:
        return ""
    cleaned = clean_html_and_audio_ext(album)
    if cleaned.lower() in IGNORED_ALBUM_NAMES:
        return ""
    return cleaned

def normalize_artist_name(artist: str) -> str:
    """Nettoie les crochets/chevrons ([Disney], [Dunkelbunt]...), entités HTML et vide les valeurs génériques."""
    if not artist:
        return ""
    cleaned = clean_html_and_audio_ext(artist)
    for ch in ("[", "]", "<", ">"):
        cleaned = cleaned.replace(ch, "")
    cleaned = " ".join(cleaned.split()).strip()
    if not cleaned or cleaned.lower() in IGNORED_ARTIST_NAMES:
        return ""
    return cleaned

IGNORED_GENRE_NAMES = {
    "unknown",
    "<unknown>",
    "unknown genre",
    "genre inconnu",
    "inconnu",
    "non défini",
    "non defini",
    "<non défini>",
    "<non defini>",
    "undefined",
    "none",
    "null",
    "n/a",
    "(255)",
}

_GENRE_SPLIT_RE = re.compile(r"\s*(?:;|/|\||,)\s*")
_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)


def split_and_normalize_genres(genre: str | list[str] | None) -> list[str]:
    """Découpe proprement les genres multiples, retire les valeurs génériques/doublons et normalise la casse."""
    if not genre:
        return []
    raw_items = genre if isinstance(genre, (list, tuple)) else _GENRE_SPLIT_RE.split(str(genre))
    out: list[str] = []
    seen_low: set[str] = set()
    for item in raw_items:
        decoded_item = clean_html_and_audio_ext(str(item or ""))
        for sub in _GENRE_SPLIT_RE.split(decoded_item):
            c = " ".join(sub.split()).strip()
            if not c or c.lower() in IGNORED_GENRE_NAMES:
                continue
            tc = to_title_case(c)
            low = tc.lower()
            if low not in seen_low:
                seen_low.add(low)
                out.append(tc)
    return out


def normalize_genre(genre: str | list[str] | None) -> str:
    """Retourne la chaîne canonique multi-genres ('Genre 1 / Genre 2') ou vide."""
    return " / ".join(split_and_normalize_genres(genre))


def normalize_mbid(val: str | None) -> str:
    clean = str(val or "").strip().lower()
    return clean if _UUID_RE.match(clean) else ""


def normalize_bpm(val: str | int | float | None) -> int:
    if val is None or val == "":
        return 0
    try:
        b = int(round(float(str(val).strip())))
        return b if 35 <= b <= 260 else 0
    except (ValueError, TypeError):
        return 0


_MB_GENRE_CACHE: dict[str, str] = {}


def resolve_verified_genre(
    artist: str = "",
    title: str = "",
    album: str = "",
    mb_release_group_id: str = "",
    mb_track_id: str = "",
) -> str:
    """
    Récupère jusqu'à 2 genres normalisés de haute confiance :
    1) Genres officiels MusicBrainz sur l'UUID exact (release-group puis recording).
    2) Repli Deezer / iTunes uniquement si Artiste + Titre (ou Album) matchent à >= 90 %.
    """
    rg_id = normalize_mbid(mb_release_group_id)
    rec_id = normalize_mbid(mb_track_id)
    cache_key = rg_id or rec_id or f"{artist.lower().strip()}|{album.lower().strip()}|{title.lower().strip()}"
    if cache_key and cache_key in _MB_GENRE_CACHE:
        return _MB_GENRE_CACHE[cache_key]

    headers = {"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"}

    # 1. Genres officiels MusicBrainz via UUID exact (zéro ambiguïté d'homonyme)
    for entity, mbid in (("release-group", rg_id), ("recording", rec_id)):
        if not mbid:
            continue
        try:
            r = requests.get(
                f"https://musicbrainz.org/ws/2/{entity}/{mbid}",
                params={"inc": "genres", "fmt": "json"},
                headers=headers,
                timeout=5,
            )
            if r.status_code == 200:
                genres_raw = (r.json() or {}).get("genres") or []
                genres_sorted = sorted(
                    [g for g in genres_raw if isinstance(g, dict) and (g.get("name") or "").strip() and int(g.get("count") or 0) >= 1],
                    key=lambda x: int(x.get("count") or 0),
                    reverse=True,
                )
                top_names = [g["name"] for g in genres_sorted[:2]]
                norm_g = normalize_genre(top_names)
                if norm_g:
                    _MB_GENRE_CACHE[cache_key] = norm_g
                    return norm_g
        except Exception:
            pass

    # 2. Repli Deezer / iTunes avec seuil de similarité strict (>= 0.90 sur artiste ET titre)
    clean_art = normalize_artist_name(artist or "")
    clean_tit = (title or "").strip()
    clean_alb = normalize_album_name(album or "")
    if clean_art and clean_tit:
        q = f"{clean_art} {clean_tit}"
        try:
            it_r = requests.get(
                "https://itunes.apple.com/search",
                params={"term": q, "media": "music", "entity": "song", "limit": 5},
                timeout=5,
            )
            if it_r.status_code == 200:
                for item in (it_r.json() or {}).get("results") or []:
                    c_art = (item.get("artistName") or "").strip()
                    c_tit = (item.get("trackName") or "").strip()
                    c_alb = (item.get("collectionName") or "").strip()
                    if _is_compilation_release(album=c_alb, album_artist=item.get("collectionArtistName") or c_art, collection_type=item.get("collectionType") or ""):
                        continue
                    art_sim = difflib.SequenceMatcher(None, clean_art.lower(), c_art.lower()).ratio()
                    tit_sim = difflib.SequenceMatcher(None, clean_tit.lower(), c_tit.lower()).ratio()
                    if art_sim >= 0.90 and tit_sim >= 0.90:
                        g_cand = normalize_genre(item.get("primaryGenreName") or "")
                        if g_cand:
                            _MB_GENRE_CACHE[cache_key] = g_cand
                            return g_cand
        except Exception:
            pass

        try:
            dz_r = requests.get("https://api.deezer.com/search/track", params={"q": q, "limit": 4}, timeout=5)
            if dz_r.status_code == 200:
                for item in (dz_r.json() or {}).get("data") or []:
                    c_art = ((item.get("artist") or {}).get("name") or "").strip()
                    c_tit = (item.get("title") or "").strip()
                    alb_obj = item.get("album") or {}
                    alb_id = alb_obj.get("id")
                    if not alb_id or _is_compilation_release(album=alb_obj.get("title") or "", album_artist=c_art):
                        continue
                    art_sim = difflib.SequenceMatcher(None, clean_art.lower(), c_art.lower()).ratio()
                    tit_sim = difflib.SequenceMatcher(None, clean_tit.lower(), c_tit.lower()).ratio()
                    if art_sim >= 0.90 and tit_sim >= 0.90:
                        alb_det = requests.get(f"https://api.deezer.com/album/{alb_id}", timeout=4)
                        if alb_det.status_code == 200:
                            g_list = ((alb_det.json() or {}).get("genres") or {}).get("data") or []
                            norm_dz = normalize_genre([(g or {}).get("name") or "" for g in g_list[:2]])
                            if norm_dz:
                                _MB_GENRE_CACHE[cache_key] = norm_dz
                                return norm_dz
                        break
        except Exception:
            pass

    if clean_alb and clean_art:
        # Si l'album seul est fourni, vérification stricte sur l'album
        pass

    return ""

def normalize_year(year: str) -> str:
    """Conserve uniquement une année valide sur 4 chiffres différente de 0000, sinon vide."""
    if not year:
        return ""
    cleaned = str(year).strip()
    if len(cleaned) == 4 and cleaned.isdigit() and cleaned != "0000":
        return cleaned
    return ""

def to_title_case(text: str) -> str:
    if not text:
        return ""
    words = []
    for word in text.split():
        chars = list(word.lower())
        for i, ch in enumerate(chars):
            if ch.isalpha():
                chars[i] = ch.upper()
                break
        words.append("".join(chars))
    return " ".join(words)

def clean_filename(text: str) -> str:
    if not text:
        return ""
    for ch in ('/', '\\', ':', '*', '?', '"', '<', '>', '|'):
        text = text.replace(ch, "-")
    return text.strip().strip(".")

def strip_duplicate_suffix(text: str) -> str:
    """Supprime les suffixes de copie type ' (1)', ' (2)' en fin de nom sans toucher aux années (ex: (2024))."""
    if not text:
        return ""
    cleaned = text
    while True:
        updated = re.sub(r"\s*\(\d{1,2}\)\s*$", "", cleaned).strip()
        if updated == cleaned:
            break
        cleaned = updated
    return cleaned

GENERIC_TRACK_TITLE_RE = re.compile(
    r"^(?:audio\s*track|piste|track)(?:\s*[-_#.]?\s*(\d+))?(?:\s*/\s*.*)?$",
    re.IGNORECASE,
)

def normalize_track_title(title: str) -> tuple[str, str]:
    """
    Vide les titres génériques ('Audiotrack XX', 'Piste XX', 'Track XX'...),
    décode les entités HTML (&amp;...) et retire les extensions audio résiduelles (.mp3...).
    Retourne (titre_nettoyé, numéro_extrait).
    """
    if not title:
        return "", ""
    cleaned = clean_html_and_audio_ext(strip_duplicate_suffix(title))
    if not cleaned:
        return "", ""

    match = GENERIC_TRACK_TITLE_RE.match(cleaned)
    if match:
        raw_num = match.group(1) or ""
        extracted_num = str(int(raw_num)) if raw_num and int(raw_num) > 0 else ""
        return "", extracted_num

    return cleaned, ""

def strip_filename_duplicate_suffix(filepath: str, keep_largest_on_conflict: bool = True) -> str:
    """Retire '(1)', '(2)'... d'un nom de fichier sur disque et conserve le plus gros en cas de collision."""
    if _is_path_readonly(filepath) or _is_fixed_library_path(filepath):
        return filepath
    if not os.path.exists(filepath):
        return filepath
    directory = os.path.dirname(filepath)
    stem, ext = os.path.splitext(os.path.basename(filepath))
    clean_stem = strip_duplicate_suffix(stem)
    if not clean_stem or clean_stem == stem:
        return filepath

    target_path = os.path.join(directory, f"{clean_stem}{ext}")
    if os.path.abspath(filepath) == os.path.abspath(target_path):
        return filepath

    if os.path.exists(target_path):
        if os.path.samefile(filepath, target_path):
            tmp_path = f"{filepath}.case_tmp"
            shutil.move(filepath, tmp_path)
            shutil.move(tmp_path, target_path)
        elif keep_largest_on_conflict:
            if os.path.getsize(filepath) > os.path.getsize(target_path):
                os.remove(target_path)
                shutil.move(filepath, target_path)
            else:
                os.remove(filepath)
        else:
            return filepath
    else:
        shutil.move(filepath, target_path)

    # Déplacement / nettoyage des fichiers compagnons (.lrc, .nfo, .txt) portant le même nom de base
    _move_companion_sidecars(directory, stem, directory, clean_stem)

    return target_path

def find_folder_cover(directory: str) -> str | None:
    if not os.path.isdir(directory):
        return None
    for fname in os.listdir(directory):
        if fname.lower() in COVER_FILENAMES:
            return os.path.join(directory, fname)
    return None

def get_lrc_filepath(filepath: str) -> str:
    """Retourne le chemin canonique du fichier .lrc associé à une piste audio."""
    if not filepath:
        return ""
    return f"{os.path.splitext(filepath)[0]}.lrc"

def find_lrc_file(filepath: str) -> str | None:
    """Localise le fichier .lrc associé à une piste (insensible à la casse et à la normalisation NFC/NFD)."""
    if not filepath:
        return None
    canonical = get_lrc_filepath(filepath)
    if os.path.isfile(canonical):
        return canonical
    directory = os.path.dirname(filepath)
    if not directory or not os.path.isdir(directory):
        return None
    target_key = unicodedata.normalize("NFC", f"{os.path.splitext(os.path.basename(filepath))[0]}.lrc").casefold()
    try:
        for fname in os.listdir(directory):
            if not fname.lower().endswith(".lrc"):
                continue
            if unicodedata.normalize("NFC", fname).casefold() == target_key:
                cand = os.path.join(directory, fname)
                if os.path.isfile(cand):
                    return cand
    except OSError:
        pass
    return None

def has_lrc_file(filepath: str) -> bool:
    """Indique si la piste possède un fichier .lrc contenant réellement du texte."""
    return bool(read_lrc_file(filepath).strip())

def read_lrc_file(filepath: str) -> str:
    """Lit le contenu texte du fichier .lrc associé à la piste."""
    lrc_path = find_lrc_file(filepath)
    if not lrc_path:
        return ""
    try:
        with open(lrc_path, "rb") as f:
            raw = f.read()
        try:
            return raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            return raw.decode("latin-1", errors="replace")
    except OSError:
        return ""

_LYRICS_URL_LINE_RE = re.compile(r"(?:https?://|www\.[a-z0-9-]+\.[a-z]{2,})", re.IGNORECASE)
_LYRICS_BR_TAG_RE = re.compile(r"<\s*br\s*/?\s*>", re.IGNORECASE)
_LYRICS_HTML_TAG_RE = re.compile(
    r"</?\s*(?:p|div|span|font|b|i|u|em|strong|a|small|big|sub|sup|center|blockquote|hr|table|tr|td|th|ul|ol|li|script|style|head|body|html|meta|link|img)\b[^>]*>",
    re.IGNORECASE,
)
_LYRICS_TIMED_KARAOKE_TAG_RE = re.compile(r"<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>")
_LYRICS_PARASITE_LINE_RE = re.compile(
    r"^(?:"
    r"(?:lyrics?\s*(?:powered|provided|synced|transcribed)\s*by|paroles\s*(?:fournies|synchronis[eé]es)\s*par)\b.*|"
    r"(?:rentanadviser|megalobiz|lyricsify|lrcgenerator|syair\.info|musixmatch\.com|azlyrics\.com|genius\.com)\b.*|"
    r"\[(?:re|ve|tool|by):[^\]]*(?:lrc|megalobiz|lyricsify|generator|crawler|bot)[^\]]*\]"
    r")$",
    re.IGNORECASE,
)
_ZERO_WIDTH_CHARS_RE = re.compile(r"[\u200b\u200c\u200d\u200e\u200f\ufeff]")
_LEADING_LRC_TS_RE = re.compile(r"^(?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\])+|\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]")


def sanitize_lyrics_text(content: str) -> str:
    """
    Nettoie les paroles (.lrc et texte brut) :
    - Décode les entités HTML (&nbsp;, &amp;, &#39;...) et convertit \xa0 en espace normal
    - Convertit <br> en retour à la ligne et supprime les balises HTML parasites
    - Supprime toute ligne contenant une URL http/https/www. ou un crédit spam
    - Supprime les caractères invisibles et les lignes purement vides d'horodatages parasites
    """
    if not content:
        return ""
    txt = content.replace("\r\n", "\n").replace("\r", "\n")
    txt = _ZERO_WIDTH_CHARS_RE.sub("", txt)
    txt = _LYRICS_BR_TAG_RE.sub("\n", txt)
    # Double passe unescape pour gérer les cas doublement encodés (&amp;nbsp; -> &nbsp; -> \xa0)
    for _ in range(2):
        unescaped = html.unescape(txt)
        if unescaped == txt:
            break
        txt = unescaped
    txt = txt.replace("\xa0", " ").replace("\u202f", " ").replace("\u2007", " ")
    txt = _LYRICS_TIMED_KARAOKE_TAG_RE.sub("", txt)
    txt = _LYRICS_HTML_TAG_RE.sub("", txt)

    cleaned_lines: list[str] = []
    for raw_line in txt.split("\n"):
        line = raw_line.strip()
        if not line:
            cleaned_lines.append("")
            continue
        if _LYRICS_URL_LINE_RE.search(line):
            continue
        body_without_ts = _LEADING_LRC_TS_RE.sub("", line).strip()
        if body_without_ts and _LYRICS_PARASITE_LINE_RE.match(body_without_ts):
            continue
        if _LYRICS_PARASITE_LINE_RE.match(line):
            continue
        # Normalise les espaces multiples dans le texte chanté sans altérer les préfixes [mm:ss.xx]
        ts_prefixes = "".join(m.group(0) for m in re.finditer(r"\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]", line))
        if ts_prefixes and line.startswith("[") and _LEADING_LRC_TS_RE.match(line):
            norm_body = re.sub(r"[ \t]{2,}", " ", body_without_ts).strip()
            cleaned_lines.append(f"{ts_prefixes}{norm_body}" if norm_body else ts_prefixes)
        else:
            cleaned_lines.append(re.sub(r"[ \t]{2,}", " ", line))

    # Vérifie s'il reste au moins une vraie ligne de texte (pas uniquement des timestamps vides)
    has_real_words = any(
        bool(_LEADING_LRC_TS_RE.sub("", ln).strip())
        and not re.match(r"^\[(?:ti|ar|al|au|by|offset|re|ve|length):[^\]]*\]$", ln, re.IGNORECASE)
        for ln in cleaned_lines if ln
    )
    if not has_real_words:
        return ""

    out = "\n".join(cleaned_lines)
    out = re.sub(r"\n{3,}", "\n\n", out).strip()
    return out


def _is_path_readonly(path_str: str | None) -> bool:
    if not path_str:
        return False
    cur = os.path.abspath(path_str)
    while cur and cur != "/":
        if os.path.exists(cur):
            return not os.access(cur, os.W_OK)
        cur = os.path.dirname(cur)
    return not os.access("/", os.W_OK)


def _is_fixed_library_path(path_str: str | None) -> bool:
    if not path_str:
        return False
    try:
        from . import state as app_state
        return bool(app_state.is_fixed_library_path(path_str))
    except Exception:
        return False


def write_lrc_file(filepath: str, content: str) -> bool:
    if _is_path_readonly(filepath) or _is_fixed_library_path(filepath):
        return False
    """Écrit le fichier .lrc (UTF-8) nettoyé à côté de la piste, ou le supprime si vide."""
    if not filepath:
        return False
    clean = sanitize_lyrics_text(content or "")
    if not clean:
        delete_lrc_file(filepath)
        return False
    target = get_lrc_filepath(filepath)
    target_dir = os.path.dirname(target)
    target_abs = os.path.abspath(target)
    target_key = unicodedata.normalize("NFC", os.path.basename(target)).casefold()
    if target_dir and os.path.isdir(target_dir):
        for fname in list(os.listdir(target_dir)):
            if not fname.lower().endswith(".lrc"):
                continue
            if unicodedata.normalize("NFC", fname).casefold() == target_key:
                cand = os.path.join(target_dir, fname)
                if os.path.isfile(cand) and os.path.abspath(cand) != target_abs:
                    if os.path.exists(target) and os.path.samefile(cand, target):
                        continue
                    try:
                        os.remove(cand)
                    except OSError:
                        pass
    os.makedirs(target_dir, exist_ok=True)
    with open(target, "w", encoding="utf-8", newline="\n") as f:
        f.write(clean + "\n")
    return True

def delete_lrc_file(filepath: str) -> bool:
    if _is_path_readonly(filepath) or _is_fixed_library_path(filepath):
        return False
    """Supprime le(s) fichier(s) .lrc associé(s) à la piste s'il(s) existe(nt)."""
    if not filepath:
        return False
    target = get_lrc_filepath(filepath)
    target_dir = os.path.dirname(target)
    target_key = unicodedata.normalize("NFC", os.path.basename(target)).casefold()
    removed = False
    if target_dir and os.path.isdir(target_dir):
        for fname in list(os.listdir(target_dir)):
            if not fname.lower().endswith(".lrc"):
                continue
            if unicodedata.normalize("NFC", fname).casefold() == target_key:
                cand = os.path.join(target_dir, fname)
                if os.path.isfile(cand):
                    try:
                        os.remove(cand)
                        removed = True
                    except OSError:
                        pass
    return removed

def extract_embedded_lyrics(filepath: str) -> str:
    """Extrait les paroles embarquées dans les tags audio (MP3 USLT/SYLT/TXXX, FLAC/OGG/OPUS, M4A ©lyr/iTunes, générique)."""
    if not filepath or not os.path.isfile(filepath):
        return ""
    ext = filepath.lower().split(".")[-1]
    try:
        if ext == "mp3":
            id3_tags = None
            try:
                id3_tags = ID3(filepath)
            except Exception:
                audio = MP3(filepath, ID3=ID3)
                id3_tags = audio.tags
            if id3_tags:
                for tag in id3_tags.getall("SYLT"):
                    entries = getattr(tag, "text", None) or []
                    if entries and getattr(tag, "format", 2) == 2:
                        lines = []
                        for txt, ms in entries:
                            t_sec = max(0, int(ms)) / 1000.0
                            mm = int(t_sec // 60)
                            ss = t_sec % 60
                            lines.append(f"[{mm:02d}:{ss:05.2f}]{str(txt).strip()}")
                        joined = "\n".join(lines).strip()
                        if joined:
                            return joined
                for tag in id3_tags.getall("USLT"):
                    txt = str(getattr(tag, "text", "") or "").strip()
                    if txt:
                        return txt
                for tag in id3_tags.getall("TXXX"):
                    desc = (getattr(tag, "desc", "") or "").strip().lower()
                    if desc in ("lyrics", "lyric", "syncedlyrics", "synced lyrics", "unsyncedlyrics", "unsynced lyrics"):
                        vals = getattr(tag, "text", None) or []
                        if vals and str(vals[0] or "").strip():
                            return str(vals[0]).strip()
        elif ext in ("flac", "ogg", "opus"):
            if ext == "flac":
                audio = FLAC(filepath)
            elif ext == "ogg":
                audio = OggVorbis(filepath)
            else:
                audio = OggOpus(filepath) if OggOpus else None
            if audio:
                for key in ("syncedlyrics", "lyrics", "unsyncedlyrics", "lyric"):
                    vals = audio.get(key)
                    if vals and str(vals[0] or "").strip():
                        return str(vals[0]).strip()
        elif ext in ("m4a", "mp4"):
            audio = MP4(filepath)
            if audio.tags:
                vals = audio.tags.get("\xa9lyr")
                if vals and str(vals[0] or "").strip():
                    return str(vals[0]).strip()
                for free_key in ("----:com.apple.iTunes:LYRICS", "----:com.apple.iTunes:lyrics"):
                    f_vals = audio.tags.get(free_key)
                    if f_vals:
                        raw_v = f_vals[0]
                        decoded = bytes(raw_v).decode("utf-8", errors="replace").strip() if isinstance(raw_v, (bytes, bytearray)) else str(raw_v).strip()
                        if decoded:
                            return decoded
        else:
            generic = MutagenFile(filepath)
            if generic and getattr(generic, "tags", None):
                for k in ("lyrics", "LYRICS", "WM/Lyrics", "\xa9lyr", "USLT::eng", "USLT::und"):
                    v = generic.tags.get(k)
                    if v:
                        s = str(v[0] if isinstance(v, (list, tuple)) else v).strip()
                        if s:
                            return s
    except Exception:
        pass
    return ""

def write_embedded_lyrics(filepath: str, content: str) -> bool:
    if _is_path_readonly(filepath):
        return False
    """Écrit (ou supprime si vide) les paroles nettoyées dans les tags audio (ID3 USLT, Vorbis LYRICS, MP4 ©lyr)."""
    if not filepath or not os.path.isfile(filepath):
        return False
    clean = sanitize_lyrics_text(content or "")
    ext = filepath.lower().split(".")[-1]
    try:
        if ext == "mp3":
            audio_id3 = MP3(filepath, ID3=ID3)
            if audio_id3.tags is None:
                if not clean:
                    return False
                audio_id3.add_tags()
            audio_id3.tags.delall("USLT")
            audio_id3.tags.delall("SYLT")
            if clean:
                audio_id3.tags.add(USLT(encoding=3, lang="und", desc="", text=clean))
            audio_id3.save(v2_version=3)
            return bool(clean)
        elif ext in ("flac", "ogg", "opus"):
            audio = FLAC(filepath) if ext == "flac" else (OggVorbis(filepath) if ext == "ogg" else (OggOpus(filepath) if OggOpus else None))
            if audio is None:
                return False
            for key in ("lyrics", "syncedlyrics", "unsyncedlyrics"):
                if key in audio:
                    del audio[key]
            if clean:
                audio["lyrics"] = clean
            audio.save()
            return bool(clean)
        elif ext in ("m4a", "mp4"):
            audio = MP4(filepath)
            if audio.tags is None:
                if not clean:
                    return False
                audio.add_tags()
            if clean:
                audio.tags["\xa9lyr"] = [clean]
            elif "\xa9lyr" in audio.tags:
                del audio.tags["\xa9lyr"]
            audio.save()
            return bool(clean)
    except Exception as e:
        print(f"Erreur écriture paroles tags ({filepath}): {e}", flush=True)
    return False

def extract_lyrics(filepath: str) -> tuple[str, str]:
    """Retourne (texte, source) avec source dans ('lrc', 'tags', ''). Priorité au fichier .lrc (hors mode Fixe)."""
    if _is_fixed_library_path(filepath):
        tag_txt = extract_embedded_lyrics(filepath).strip()
        if tag_txt:
            return tag_txt, "tags"
        return "", ""
    lrc_txt = read_lrc_file(filepath).strip()
    if lrc_txt:
        return lrc_txt, "lrc"
    tag_txt = extract_embedded_lyrics(filepath).strip()
    if tag_txt:
        return tag_txt, "tags"
    return "", ""

def is_synced_lyrics(content: str) -> bool:
    """Indique si le texte contient des horodatages LRC ([mm:ss.xx])."""
    return bool(content and LRC_TIMESTAMP_RE.search(content))

def has_lyrics(filepath: str) -> bool:
    """Indique si la piste possède des paroles non vides (.lrc ou tags embarqués)."""
    txt, _ = extract_lyrics(filepath)
    return bool(txt)

def has_synced_lyrics(filepath: str) -> bool:
    """Indique si la piste possède des paroles synchronisées (.lrc ou tags)."""
    txt, _ = extract_lyrics(filepath)
    return is_synced_lyrics(txt)

def write_lyrics(filepath: str, content: str) -> bool:
    if _is_path_readonly(filepath):
        return False
    """Écrit (ou supprime si vide) les paroles nettoyées dans le fichier .lrc et les tags audio (tags seuls en mode Fixe)."""
    clean = sanitize_lyrics_text(content or "")
    if _is_fixed_library_path(filepath):
        return write_embedded_lyrics(filepath, clean)
    if not clean:
        delete_lrc_file(filepath)
        write_embedded_lyrics(filepath, "")
        return False
    write_lrc_file(filepath, clean)
    write_embedded_lyrics(filepath, clean)
    return True

def sync_lyrics_bidirectional(filepath: str) -> tuple[bool, bool]:
    """Nettoie (URLs, &nbsp;, HTML) et synchronise les paroles entre .lrc et tags embarqués."""
    if not filepath or not os.path.isfile(filepath):
        return False, False
    if _is_fixed_library_path(filepath):
        emb_txt = sanitize_lyrics_text(extract_embedded_lyrics(filepath) or "")
        return bool(emb_txt), is_synced_lyrics(emb_txt)
    raw_lrc = read_lrc_file(filepath).replace("\r\n", "\n").replace("\r", "\n").strip()
    raw_emb = extract_embedded_lyrics(filepath).replace("\r\n", "\n").replace("\r", "\n").strip()
    if not raw_lrc and not raw_emb:
        return False, False

    lrc_txt = sanitize_lyrics_text(raw_lrc) if raw_lrc else ""
    emb_txt = sanitize_lyrics_text(raw_emb) if raw_emb else ""

    # Réécrit sur disque / dans les tags si un nettoyage a retiré des URLs, &nbsp; ou balises HTML
    if raw_lrc and lrc_txt != raw_lrc:
        try:
            if lrc_txt:
                write_lrc_file(filepath, lrc_txt)
            else:
                delete_lrc_file(filepath)
        except Exception:
            pass
    if raw_emb and emb_txt != raw_emb:
        try:
            write_embedded_lyrics(filepath, emb_txt)
        except Exception:
            pass

    if not lrc_txt and not emb_txt:
        return False, False
    if lrc_txt and not emb_txt:
        try:
            write_embedded_lyrics(filepath, lrc_txt)
        except Exception:
            pass
        return True, is_synced_lyrics(lrc_txt)
    if emb_txt and not lrc_txt:
        try:
            write_lrc_file(filepath, emb_txt)
        except Exception:
            pass
        return True, is_synced_lyrics(emb_txt)
    lrc_sync = is_synced_lyrics(lrc_txt)
    emb_sync = is_synced_lyrics(emb_txt)
    if lrc_sync and not emb_sync:
        try:
            write_embedded_lyrics(filepath, lrc_txt)
        except Exception:
            pass
        return True, True
    if emb_sync and not lrc_sync:
        try:
            write_lrc_file(filepath, emb_txt)
        except Exception:
            pass
        return True, True
    return True, (lrc_sync or emb_sync)

REPLAYGAIN_TARGET_LUFS = -18.0
R128_OPUS_REF_LUFS = -23.0
_EBUR128_I_RE = re.compile(r"Integrated loudness:\s*I:\s*([-+]?\d+(?:\.\d+)?)\s*LUFS", re.IGNORECASE | re.DOTALL)
_EBUR128_PEAK_RE = re.compile(r"True peak:\s*Peak:\s*([-+]?\d+(?:\.\d+)?)\s*dBFS", re.IGNORECASE | re.DOTALL)
_SILENCE_START_RE = re.compile(r"silence_start:\s*(\d+(?:\.\d+)?)")
_SILENCE_END_RE = re.compile(r"silence_end:\s*(\d+(?:\.\d+)?)")


def detect_crossfade_cue_points(filepath: str, duration: float = 0.0) -> tuple[float, float] | None:
    """Mesure les silences de début/fin (-48 dB) sans modifier l'audio pour préparer le fondu enchaîné."""
    if not filepath or not os.path.isfile(filepath):
        return None
    try:
        proc = subprocess.run(
            [
                "ffmpeg", "-nostats", "-threads", "1",
                "-i", filepath,
                "-af", "silencedetect=noise=-48dB:d=0.25",
                "-f", "null", "-",
            ],
            capture_output=True,
            text=True,
            timeout=20,
        )
        stderr = proc.stderr or ""
        cue_in = 0.0
        cue_out = round(float(duration or 0.0), 2)
        starts = [float(x) for x in _SILENCE_START_RE.findall(stderr)]
        ends = [float(x) for x in _SILENCE_END_RE.findall(stderr)]
        if starts and ends and starts[0] <= 0.15 and ends[0] < 15.0:
            cue_in = round(ends[0], 2)
        if starts and duration > 5.0 and starts[-1] >= (duration - 15.0):
            if not ends or ends[-1] >= (duration - 0.3) or starts[-1] > ends[-1]:
                cue_out = round(starts[-1], 2)
        return cue_in, cue_out
    except Exception:
        return None


def estimate_local_bpm(filepath: str) -> int:
    """Estime mathématiquement le tempo BPM par autocorrélation d'enveloppe d'énergie (45s centrales, 100% local)."""
    if not filepath or not os.path.isfile(filepath):
        return 0
    try:
        proc = subprocess.run(
            [
                "ffmpeg", "-v", "error", "-threads", "1",
                "-ss", "20", "-t", "45",
                "-i", filepath,
                "-ac", "1", "-ar", "4000",
                "-f", "s16le", "pipe:1",
            ],
            capture_output=True,
            timeout=12,
        )
        raw = proc.stdout or b""
        if len(raw) < 16000:
            proc = subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-threads", "1",
                    "-t", "35", "-i", filepath,
                    "-ac", "1", "-ar", "4000",
                    "-f", "s16le", "pipe:1",
                ],
                capture_output=True,
                timeout=12,
            )
            raw = proc.stdout or b""
        n_samples = len(raw) // 2
        if n_samples < 8000:
            return 0
        samples = struct.unpack(f"<{n_samples}h", raw[: n_samples * 2])
        hop = 40  # 100 Hz d'enveloppe
        env = []
        for i in range(0, n_samples - hop, hop):
            s = 0
            for j in range(i, i + hop):
                v = samples[j]
                s += v if v >= 0 else -v
            env.append(s / hop)
        if len(env) < 400:
            return 0
        onset = [max(0.0, env[i] - env[i - 1]) for i in range(1, len(env))]
        mean_o = sum(onset) / len(onset)
        onset = [x - mean_o for x in onset]
        n_o = len(onset)
        best_score = -1.0
        best_bpm = 0
        # Plage musicale principale 68..185 BPM (lags à 100 Hz : 32..88)
        for lag in range(32, 89):
            corr = 0.0
            limit = n_o - lag
            for i in range(limit):
                corr += onset[i] * onset[i + lag]
            corr /= max(1, limit)
            bpm_cand = 6000.0 / lag
            # Légère pondération perceptuelle autour de 115 BPM pour éviter les harmoniques x2 / ÷2
            weight = 1.0 - 0.12 * abs((bpm_cand - 118.0) / 70.0)
            weighted = corr * weight
            if weighted > best_score:
                best_score = weighted
                best_bpm = int(round(bpm_cand))
        return best_bpm if (best_score > 0 and 60 <= best_bpm <= 190) else 0
    except Exception:
        return 0

def has_replaygain(filepath: str) -> bool:
    """Indique si la piste possède déjà un tag REPLAYGAIN_TRACK_GAIN."""
    if not filepath or not os.path.isfile(filepath):
        return False
    ext = filepath.lower().split(".")[-1]
    try:
        if ext == "mp3":
            audio = MP3(filepath, ID3=ID3)
            if audio.tags:
                for tag in audio.tags.getall("TXXX"):
                    if (getattr(tag, "desc", "") or "").strip().lower() == "replaygain_track_gain":
                        return bool(getattr(tag, "text", None) and str(tag.text[0]).strip())
        elif ext in ("flac", "ogg"):
            audio = FLAC(filepath) if ext == "flac" else OggVorbis(filepath)
            vals = audio.get("replaygain_track_gain")
            return bool(vals and str(vals[0] or "").strip())
        elif ext in ("m4a", "mp4"):
            audio = MP4(filepath)
            if audio.tags:
                for k in ("----:com.apple.iTunes:replaygain_track_gain", "----:com.apple.iTunes:REPLAYGAIN_TRACK_GAIN"):
                    vals = audio.tags.get(k)
                    if vals and bytes(vals[0]).strip():
                        return True
    except Exception:
        pass
    return False

def compute_replaygain(filepath: str) -> tuple[float, float] | None:
    """Calcule (track_gain_db, track_peak_linear) selon EBU R128 / ReplayGain 2.0 via ffmpeg."""
    if not filepath or not os.path.isfile(filepath):
        return None
    try:
        proc = subprocess.run(
            [
                "ffmpeg", "-nostats", "-threads", "1",
                "-i", filepath,
                "-filter_complex", "ebur128=peak=true",
                "-f", "null", "-",
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        stderr = proc.stderr or ""
        m_i = _EBUR128_I_RE.search(stderr)
        if not m_i:
            return None
        integrated_lufs = float(m_i.group(1))
        gain_db = round(REPLAYGAIN_TARGET_LUFS - integrated_lufs, 2)

        m_p = _EBUR128_PEAK_RE.search(stderr)
        if m_p:
            peak_dbfs = float(m_p.group(1))
            peak_linear = round(10.0 ** (peak_dbfs / 20.0), 6)
        else:
            peak_linear = 1.0
        return gain_db, peak_linear
    except Exception as e:
        print(f"[ReplayGain] Erreur calcul sur {filepath}: {e}", flush=True)
        return None

def write_replaygain_tags(
    filepath: str,
    track_gain: float,
    track_peak: float,
    cue_points: tuple[float, float] | None = None,
    auto_bpm: int = 0,
) -> bool:
    if _is_path_readonly(filepath):
        return False
    """Écrit REPLAYGAIN_TRACK_GAIN/PEAK, R128_TRACK_GAIN (Opus), CUE points et BPM (si absent) sans réencoder."""
    if not filepath or not os.path.isfile(filepath):
        return False
    gain_str = f"{track_gain:+.2f} dB"
    peak_str = f"{track_peak:.6f}"
    r128_q78 = str(int(round((track_gain + (R128_OPUS_REF_LUFS - REPLAYGAIN_TARGET_LUFS)) * 256.0)))
    ext = filepath.lower().split(".")[-1]
    try:
        if ext == "mp3":
            audio_id3 = MP3(filepath, ID3=ID3)
            if audio_id3.tags is None:
                audio_id3.add_tags()
            for desc in (
                "REPLAYGAIN_TRACK_GAIN", "REPLAYGAIN_TRACK_PEAK",
                "replaygain_track_gain", "replaygain_track_peak",
                "JELLYTAG_CUE_IN", "JELLYTAG_CUE_OUT",
            ):
                audio_id3.tags.delall(f"TXXX:{desc}")
            audio_id3.tags.add(TXXX(encoding=3, desc="REPLAYGAIN_TRACK_GAIN", text=gain_str))
            audio_id3.tags.add(TXXX(encoding=3, desc="REPLAYGAIN_TRACK_PEAK", text=peak_str))
            if cue_points and (cue_points[0] > 0 or cue_points[1] > 0):
                audio_id3.tags.add(TXXX(encoding=3, desc="JELLYTAG_CUE_IN", text=f"{cue_points[0]:.2f}"))
                audio_id3.tags.add(TXXX(encoding=3, desc="JELLYTAG_CUE_OUT", text=f"{cue_points[1]:.2f}"))
            existing_bpm = audio_id3.tags.get("TBPM")
            if auto_bpm > 0 and not (existing_bpm and getattr(existing_bpm, "text", None) and normalize_bpm(existing_bpm.text[0]) > 0):
                audio_id3.tags.delall("TBPM")
                audio_id3.tags.add(TBPM(encoding=3, text=str(auto_bpm)))
            audio_id3.save(v2_version=3)
            return True
        elif ext in ("flac", "ogg", "opus"):
            audio = FLAC(filepath) if ext == "flac" else (OggVorbis(filepath) if ext == "ogg" else (OggOpus(filepath) if OggOpus else None))
            if audio is None:
                return False
            audio["replaygain_track_gain"] = gain_str
            audio["replaygain_track_peak"] = peak_str
            if ext == "opus":
                audio["r128_track_gain"] = r128_q78
            if cue_points and (cue_points[0] > 0 or cue_points[1] > 0):
                audio["jellytag_cue_in"] = f"{cue_points[0]:.2f}"
                audio["jellytag_cue_out"] = f"{cue_points[1]:.2f}"
            cur_bpm = normalize_bpm((audio.get("bpm") or audio.get("tempo") or [""])[0])
            if auto_bpm > 0 and cur_bpm <= 0:
                audio["bpm"] = [str(auto_bpm)]
            audio.save()
            return True
        elif ext in ("m4a", "mp4"):
            audio = MP4(filepath)
            if audio.tags is None:
                audio.add_tags()
            audio.tags["----:com.apple.iTunes:replaygain_track_gain"] = [MP4FreeForm(gain_str.encode("utf-8"))]
            audio.tags["----:com.apple.iTunes:replaygain_track_peak"] = [MP4FreeForm(peak_str.encode("utf-8"))]
            if cue_points and (cue_points[0] > 0 or cue_points[1] > 0):
                audio.tags["----:com.apple.iTunes:JELLYTAG_CUE_IN"] = [MP4FreeForm(f"{cue_points[0]:.2f}".encode("utf-8"))]
                audio.tags["----:com.apple.iTunes:JELLYTAG_CUE_OUT"] = [MP4FreeForm(f"{cue_points[1]:.2f}".encode("utf-8"))]
            cur_tmpo = normalize_bpm((audio.tags.get("tmpo") or [0])[0])
            if auto_bpm > 0 and cur_tmpo <= 0:
                audio.tags["tmpo"] = [int(auto_bpm)]
            audio.save()
            return True
    except Exception as e:
        print(f"[ReplayGain] Erreur écriture tags ({filepath}): {e}", flush=True)
    return False


def ensure_track_replaygain(filepath: str, force: bool = False) -> bool:
    """Calcule et écrit ReplayGain + True Peak + R128 Opus + CUE points + BPM local (sans jamais écraser un BPM existant)."""
    if not filepath or not os.path.isfile(filepath):
        return False
    need_rg = force or not has_replaygain(filepath)
    existing_tags = _read_audio_text_tags(filepath)
    need_bpm = existing_tags.get("bpm", 0) <= 0
    if not need_rg and not need_bpm:
        return False
    res = compute_replaygain(filepath) if need_rg else None
    cue_pts = None
    auto_bpm = estimate_local_bpm(filepath) if need_bpm else 0
    if need_rg and res:
        raw_m = MutagenFile(filepath)
        dur_s = float(getattr(getattr(raw_m, "info", None), "length", 0.0) or 0.0)
        cue_pts = detect_crossfade_cue_points(filepath, dur_s)
        return write_replaygain_tags(filepath, res[0], res[1], cue_points=cue_pts, auto_bpm=auto_bpm)
    if auto_bpm > 0:
        update_tags_and_cover(filepath, {"bpm": auto_bpm}, write_nfo=False)
        return True
    return False

def has_album_replaygain(filepath: str) -> bool:
    """Indique si la piste possède déjà un tag REPLAYGAIN_ALBUM_GAIN."""
    if not filepath or not os.path.isfile(filepath):
        return False
    ext = filepath.lower().split(".")[-1]
    try:
        if ext == "mp3":
            audio = MP3(filepath, ID3=ID3)
            if audio.tags:
                for tag in audio.tags.getall("TXXX"):
                    if (getattr(tag, "desc", "") or "").strip().lower() == "replaygain_album_gain":
                        return bool(getattr(tag, "text", None) and str(tag.text[0]).strip())
        elif ext in ("flac", "ogg"):
            audio = FLAC(filepath) if ext == "flac" else OggVorbis(filepath)
            vals = audio.get("replaygain_album_gain")
            return bool(vals and str(vals[0] or "").strip())
        elif ext in ("m4a", "mp4"):
            audio = MP4(filepath)
            if audio.tags:
                for k in ("----:com.apple.iTunes:replaygain_album_gain", "----:com.apple.iTunes:REPLAYGAIN_ALBUM_GAIN"):
                    vals = audio.tags.get(k)
                    if vals and bytes(vals[0]).strip():
                        return True
    except Exception:
        pass
    return False

def write_album_replaygain_tags(filepath: str, album_gain: float, album_peak: float) -> bool:
    if _is_path_readonly(filepath):
        return False
    """Écrit REPLAYGAIN_ALBUM_GAIN et REPLAYGAIN_ALBUM_PEAK dans les tags sans toucher aux gains de piste."""
    if not filepath or not os.path.isfile(filepath):
        return False
    gain_str = f"{album_gain:+.2f} dB"
    peak_str = f"{album_peak:.6f}"
    ext = filepath.lower().split(".")[-1]
    try:
        if ext == "mp3":
            audio_id3 = MP3(filepath, ID3=ID3)
            if audio_id3.tags is None:
                audio_id3.add_tags()
            for desc in ("REPLAYGAIN_ALBUM_GAIN", "REPLAYGAIN_ALBUM_PEAK", "replaygain_album_gain", "replaygain_album_peak"):
                audio_id3.tags.delall(f"TXXX:{desc}")
            audio_id3.tags.add(TXXX(encoding=3, desc="REPLAYGAIN_ALBUM_GAIN", text=gain_str))
            audio_id3.tags.add(TXXX(encoding=3, desc="REPLAYGAIN_ALBUM_PEAK", text=peak_str))
            audio_id3.save(v2_version=3)
            return True
        elif ext in ("flac", "ogg", "opus"):
            audio = FLAC(filepath) if ext == "flac" else (OggVorbis(filepath) if ext == "ogg" else (OggOpus(filepath) if OggOpus else None))
            if audio is None:
                return False
            audio["replaygain_album_gain"] = gain_str
            audio["replaygain_album_peak"] = peak_str
            if ext == "opus":
                r128_alb_q78 = str(int(round((album_gain + (R128_OPUS_REF_LUFS - REPLAYGAIN_TARGET_LUFS)) * 256.0)))
                audio["r128_album_gain"] = r128_alb_q78
            audio.save()
            return True
        elif ext in ("m4a", "mp4"):
            audio = MP4(filepath)
            if audio.tags is None:
                audio.add_tags()
            audio.tags["----:com.apple.iTunes:replaygain_album_gain"] = [MP4FreeForm(gain_str.encode("utf-8"))]
            audio.tags["----:com.apple.iTunes:replaygain_album_peak"] = [MP4FreeForm(peak_str.encode("utf-8"))]
            audio.save()
            return True
    except Exception as e:
        print(f"[ReplayGain Album] Erreur écriture tags ({filepath}): {e}", flush=True)
    return False

def compute_album_replaygain(filepaths: list[str]) -> tuple[float, float] | None:
    """Calcule (album_gain_db, album_peak_linear) EBU R128 sur l'ensemble des pistes d'un album."""
    valid = [fp for fp in filepaths if fp and os.path.isfile(fp)]
    if not valid:
        return None
    if len(valid) == 1:
        return compute_replaygain(valid[0])
    try:
        cmd = ["ffmpeg", "-nostats", "-threads", "1"]
        for fp in valid:
            cmd.extend(["-i", fp])
        chains = [
            f"[{i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a{i}]"
            for i in range(len(valid))
        ]
        concat_in = "".join(f"[a{i}]" for i in range(len(valid)))
        fc = ";".join(chains) + f";{concat_in}concat=n={len(valid)}:v=0:a=1,ebur128=peak=true"
        proc = subprocess.run(
            cmd + ["-filter_complex", fc, "-f", "null", "-"],
            capture_output=True,
            text=True,
            timeout=max(45, len(valid) * 15),
        )
        stderr = proc.stderr or ""
        m_i_all = _EBUR128_I_RE.findall(stderr)
        if not m_i_all:
            return None
        integrated_lufs = float(m_i_all[-1])
        gain_db = round(REPLAYGAIN_TARGET_LUFS - integrated_lufs, 2)

        m_p_all = _EBUR128_PEAK_RE.findall(stderr)
        if m_p_all:
            peak_dbfs = float(m_p_all[-1])
            peak_linear = round(10.0 ** (peak_dbfs / 20.0), 6)
        else:
            peak_linear = 1.0
        return gain_db, peak_linear
    except Exception as e:
        print(f"[ReplayGain Album] Erreur calcul sur {os.path.dirname(valid[0])}: {e}", flush=True)
        return None

def ensure_album_replaygain(filepaths: list[str], force: bool = False) -> bool:
    """Calcule et applique REPLAYGAIN_ALBUM_GAIN/PEAK sur toutes les pistes de l'album si manquant."""
    valid = [fp for fp in filepaths if fp and os.path.isfile(fp)]
    if not valid:
        return False
    if not force and all(has_album_replaygain(fp) for fp in valid):
        return False
    res = compute_album_replaygain(valid)
    if not res:
        return False
    wrote_any = False
    for fp in valid:
        if write_album_replaygain_tags(fp, res[0], res[1]):
            wrote_any = True
    return wrote_any

def is_m4a_faststart(filepath: str) -> bool:
    """Vérifie en lecture directe d'entêtes MP4 si l'atome moov précède bien mdat."""
    if not filepath or not os.path.isfile(filepath):
        return True
    try:
        file_size = os.path.getsize(filepath)
        offset = 0
        with open(filepath, "rb") as f:
            while offset + 8 <= file_size:
                f.seek(offset)
                hdr = f.read(8)
                if len(hdr) < 8:
                    break
                box_size, box_type = struct.unpack(">I4s", hdr)
                if box_type == b"moov":
                    return True
                if box_type == b"mdat":
                    return False
                if box_size == 1:
                    ext_hdr = f.read(8)
                    if len(ext_hdr) < 8:
                        break
                    box_size = struct.unpack(">Q", ext_hdr)[0]
                elif box_size == 0:
                    break
                if box_size < 8:
                    break
                offset += box_size
    except Exception:
        return True
    return True

def ensure_m4a_faststart(filepath: str) -> bool:
    """Déplace l'atome moov en tête des fichiers M4A/MP4 sans réencodage en préservant pochette et paroles."""
    if not filepath or not os.path.isfile(filepath) or _is_path_readonly(filepath) or _is_fixed_library_path(filepath):
        return False
    ext = os.path.splitext(filepath)[1].lower()
    if ext not in (".m4a", ".mp4"):
        return False
    if is_m4a_faststart(filepath):
        return False

    cov_bytes, cov_mime = _extract_embedded_cover_only(filepath)
    emb_lyrics = extract_embedded_lyrics(filepath)
    tmp_path = os.path.join("/tmp", f"jellytag_faststart_{os.getpid()}_{os.path.basename(filepath)}")
    try:
        proc = subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y", "-threads", "1",
                "-i", filepath,
                "-vn", "-acodec", "copy",
                "-map_metadata", "0",
                "-movflags", "+faststart",
                tmp_path,
            ],
            capture_output=True,
            timeout=30,
        )
        if proc.returncode != 0 or not os.path.isfile(tmp_path) or os.path.getsize(tmp_path) <= 0:
            return False
        shutil.move(tmp_path, filepath)
        if cov_bytes:
            cov_bytes, _ = normalize_cover_to_jpeg(cov_bytes, cov_mime)
            audio = MP4(filepath)
            if audio.tags is None:
                audio.add_tags()
            audio.tags["covr"] = [MP4Cover(cov_bytes, imageformat=MP4Cover.FORMAT_JPEG)]
            audio.save()
        if emb_lyrics:
            write_embedded_lyrics(filepath, emb_lyrics)
        return True
    except Exception as e:
        print(f"[Faststart] Erreur optimisation sur {filepath}: {e}", flush=True)
        return False
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass

def _extract_vorbis_picture(audio) -> tuple[bytes | None, str]:
    pics = (audio.get("metadata_block_picture") or []) if audio else []
    for b64_data in pics:
        try:
            pic = Picture(base64.b64decode(b64_data))
            if pic.data:
                return pic.data, pic.mime or "image/jpeg"
        except Exception:
            continue
    return None, "image/jpeg"

def _extract_embedded_cover_only(filepath: str) -> tuple[bytes | None, str]:
    """Extrait uniquement la pochette embarquée dans les tags du fichier (sans fallback dossier)."""
    ext = filepath.lower().split(".")[-1]
    try:
        if ext == "mp3":
            audio = MP3(filepath, ID3=ID3)
            if audio.tags:
                for tag in audio.tags.values():
                    if isinstance(tag, APIC) and tag.data:
                        return tag.data, tag.mime or "image/jpeg"
        elif ext == "flac":
            audio = FLAC(filepath)
            if audio.pictures and audio.pictures[0].data:
                return audio.pictures[0].data, audio.pictures[0].mime or "image/jpeg"
        elif ext in ("m4a", "mp4"):
            audio = MP4(filepath)
            if audio.tags and audio.tags.get("covr"):
                covr = audio.tags["covr"][0]
                raw_cov = bytes(covr)
                if raw_cov:
                    mime = "image/png" if covr.imageformat == MP4Cover.FORMAT_PNG else "image/jpeg"
                    return raw_cov, mime
        elif ext in ("ogg", "opus"):
            audio = OggVorbis(filepath) if ext == "ogg" else (OggOpus(filepath) if OggOpus else None)
            p_data, p_mime = _extract_vorbis_picture(audio)
            if p_data:
                return p_data, p_mime
    except Exception:
        pass
    return None, "image/jpeg"

def _dim_area_from_bytes(data: bytes | None) -> int:
    dim = get_image_dimensions(data)
    if not dim or "x" not in dim:
        return 0
    try:
        w, h = dim.lower().split("x", 1)
        return int(w) * int(h)
    except Exception:
        return 0

def sync_cover_bidirectional(filepath: str) -> bool:
    """Synchronise cover.jpg et la pochette embarquée en conservant la meilleure définition."""
    if not filepath or not os.path.isfile(filepath):
        return False
    if _is_fixed_library_path(filepath) or _is_path_readonly(filepath):
        return False
    album_dir = os.path.dirname(filepath)
    emb_bytes, emb_mime = _extract_embedded_cover_only(filepath)
    folder_cover = find_folder_cover(album_dir)
    folder_bytes = None
    folder_mime = "image/jpeg"
    if folder_cover and os.path.isfile(folder_cover):
        try:
            folder_mime = "image/png" if folder_cover.lower().endswith(".png") else "image/jpeg"
            with open(folder_cover, "rb") as f:
                folder_bytes = f.read()
        except OSError:
            folder_bytes = None

    if not emb_bytes and not folder_bytes:
        return False

    if emb_bytes and not folder_bytes:
        if os.path.isdir(album_dir):
            ext = "png" if "png" in (emb_mime or "").lower() else "jpg"
            try:
                with open(os.path.join(album_dir, f"cover.{ext}"), "wb") as f:
                    f.write(emb_bytes)
                return True
            except OSError:
                return False
        return False

    if folder_bytes and not emb_bytes:
        update_tags_and_cover(filepath, {}, cover_bytes=folder_bytes, cover_mime=folder_mime, write_nfo=False)
        return True

    emb_area = _dim_area_from_bytes(emb_bytes)
    fld_area = _dim_area_from_bytes(folder_bytes)
    if fld_area > emb_area and fld_area > 0:
        update_tags_and_cover(filepath, {}, cover_bytes=folder_bytes, cover_mime=folder_mime, write_nfo=False)
        return True
    if emb_area > fld_area and emb_area > 0 and os.path.isdir(album_dir):
        for fname in os.listdir(album_dir):
            if fname.lower() in COVER_FILENAMES:
                try:
                    os.remove(os.path.join(album_dir, fname))
                except OSError:
                    pass
        ext = "png" if "png" in (emb_mime or "").lower() else "jpg"
        try:
            with open(os.path.join(album_dir, f"cover.{ext}"), "wb") as f:
                f.write(emb_bytes)
            return True
        except OSError:
            return False
    return False

def extract_cover_bytes(filepath: str) -> tuple[bytes | None, str]:
    """Extrait la pochette embarquée dans le fichier ou fallback sur cover.jpg du dossier."""
    emb_data, emb_mime = _extract_embedded_cover_only(filepath)
    if emb_data:
        return emb_data, emb_mime

    if _is_fixed_library_path(filepath):
        return None, "image/jpeg"

    # Fallback Jellyfin : pochette dans le dossier de l'album
    folder_cover = find_folder_cover(os.path.dirname(filepath))
    if folder_cover and os.path.exists(folder_cover):
        low_fc = folder_cover.lower()
        mime = "image/png" if low_fc.endswith(".png") else ("image/webp" if low_fc.endswith(".webp") else "image/jpeg")
        with open(folder_cover, "rb") as f:
            return f.read(), mime

    return None, "image/jpeg"

def _read_audio_text_tags(filepath: str) -> dict:
    """Lit les métadonnées texte, multi-genres, BPM et UUID MusicBrainz en une passe."""
    ext = filepath.lower().split(".")[-1]
    tags = {
        "artist": "",
        "album_artist": "",
        "album": "",
        "title": "",
        "subtitle": "",
        "track": "",
        "year": "",
        "genre": "",
        "bpm": 0,
        "mb_track_id": "",
        "mb_album_id": "",
        "mb_release_group_id": "",
        "mb_artist_id": "",
        "mb_album_artist_id": "",
    }

    def _first_val(mapping, key: str, default=""):
        vals = mapping.get(key)
        if isinstance(vals, (list, tuple)) and len(vals) > 0:
            return vals[0] if vals[0] is not None else default
        return default

    if ext == "mp3":
        try:
            id3 = ID3(filepath)
        except Exception:
            id3 = None
        if id3:
            def _id3_txt(fid: str) -> str:
                fr = id3.get(fid)
                return str(fr.text[0] or "").strip() if (fr and getattr(fr, "text", None)) else ""

            tags["artist"] = _id3_txt("TPE1")
            tags["album_artist"] = _id3_txt("TPE2")
            tags["album"] = _id3_txt("TALB")
            tags["title"] = _id3_txt("TIT2")
            tags["subtitle"] = _id3_txt("TIT3")
            tags["track"] = _id3_txt("TRCK").split("/")[0]
            tags["year"] = (_id3_txt("TDRC") or _id3_txt("TYER"))[:4]
            tcon = id3.get("TCON")
            raw_genres = [str(x) for x in (tcon.text if (tcon and getattr(tcon, "text", None)) else [])]
            tags["genre"] = normalize_genre(raw_genres)
            tags["bpm"] = normalize_bpm(_id3_txt("TBPM"))

            for ufid in id3.getall("UFID"):
                if "musicbrainz.org" in (getattr(ufid, "owner", "") or "").lower() and getattr(ufid, "data", None):
                    tags["mb_track_id"] = normalize_mbid(ufid.data.decode("utf-8", errors="ignore"))
            txxx_mb_map = {
                "musicbrainz album id": "mb_album_id",
                "musicbrainz_albumid": "mb_album_id",
                "musicbrainz release group id": "mb_release_group_id",
                "musicbrainz_releasegroupid": "mb_release_group_id",
                "musicbrainz artist id": "mb_artist_id",
                "musicbrainz_artistid": "mb_artist_id",
                "musicbrainz album artist id": "mb_album_artist_id",
                "musicbrainz_albumartistid": "mb_album_artist_id",
                "musicbrainz release track id": "mb_track_id",
                "musicbrainz_trackid": "mb_track_id",
            }
            for tx in id3.getall("TXXX"):
                d_low = (getattr(tx, "desc", "") or "").strip().lower()
                dst_k = txxx_mb_map.get(d_low)
                if dst_k and getattr(tx, "text", None) and not tags[dst_k]:
                    tags[dst_k] = normalize_mbid(tx.text[0])

    elif ext in ("flac", "ogg", "opus"):
        audio = FLAC(filepath) if ext == "flac" else (OggVorbis(filepath) if ext == "ogg" else (OggOpus(filepath) if OggOpus else None))
        if audio:
            tags["artist"] = str(_first_val(audio, "artist", ""))
            tags["album_artist"] = str(_first_val(audio, "albumartist", ""))
            tags["album"] = str(_first_val(audio, "album", ""))
            tags["title"] = str(_first_val(audio, "title", ""))
            tags["subtitle"] = str(_first_val(audio, "subtitle", "") or _first_val(audio, "version", "")).strip()
            tags["track"] = str(_first_val(audio, "tracknumber", "")).split("/")[0]
            tags["year"] = str(_first_val(audio, "date", ""))[:4]
            tags["genre"] = normalize_genre(list(audio.get("genre") or []))
            tags["bpm"] = normalize_bpm(_first_val(audio, "bpm", "") or _first_val(audio, "tempo", ""))
            tags["mb_track_id"] = normalize_mbid(_first_val(audio, "musicbrainz_trackid", "") or _first_val(audio, "musicbrainz_releasetrackid", ""))
            tags["mb_album_id"] = normalize_mbid(_first_val(audio, "musicbrainz_albumid", ""))
            tags["mb_release_group_id"] = normalize_mbid(_first_val(audio, "musicbrainz_releasegroupid", ""))
            tags["mb_artist_id"] = normalize_mbid(_first_val(audio, "musicbrainz_artistid", ""))
            tags["mb_album_artist_id"] = normalize_mbid(_first_val(audio, "musicbrainz_albumartistid", ""))

    elif ext in ("m4a", "mp4"):
        audio = MP4(filepath)
        if audio.tags:
            tags["artist"] = str(_first_val(audio.tags, "\xa9ART", ""))
            tags["album_artist"] = str(_first_val(audio.tags, "aART", ""))
            tags["album"] = str(_first_val(audio.tags, "\xa9alb", ""))
            tags["title"] = str(_first_val(audio.tags, "\xa9nam", ""))
            for _sub_k in ("----:com.apple.iTunes:SUBTITLE", "----:com.apple.iTunes:subtitle", "----:com.apple.iTunes:VERSION"):
                _svals = audio.tags.get(_sub_k)
                if _svals:
                    _raw_sb = _svals[0]
                    _sub_str = bytes(_raw_sb).decode("utf-8", errors="ignore").strip() if isinstance(_raw_sb, (bytes, bytearray)) else str(_raw_sb).strip()
                    if _sub_str:
                        tags["subtitle"] = _sub_str
                        break
            trkn = _first_val(audio.tags, "trkn", (0, 0))
            if isinstance(trkn, (list, tuple)) and len(trkn) > 0 and trkn[0]:
                tags["track"] = str(trkn[0])
            elif isinstance(trkn, int) and trkn > 0:
                tags["track"] = str(trkn)
            tags["year"] = str(_first_val(audio.tags, "\xa9day", ""))[:4]
            tags["genre"] = normalize_genre([str(x) for x in (audio.tags.get("\xa9gen") or [])])
            tags["bpm"] = normalize_bpm(_first_val(audio.tags, "tmpo", 0))

            def _mp4_free(keys: tuple[str, ...]) -> str:
                for fk in keys:
                    fvals = audio.tags.get(fk)
                    if fvals:
                        raw_b = fvals[0]
                        s = bytes(raw_b).decode("utf-8", errors="ignore").strip() if isinstance(raw_b, (bytes, bytearray)) else str(raw_b).strip()
                        mb = normalize_mbid(s)
                        if mb:
                            return mb
                return ""

            tags["mb_track_id"] = _mp4_free(("----:com.apple.iTunes:MusicBrainz Track Id", "----:com.apple.iTunes:MUSICBRAINZ_TRACKID"))
            tags["mb_album_id"] = _mp4_free(("----:com.apple.iTunes:MusicBrainz Album Id", "----:com.apple.iTunes:MUSICBRAINZ_ALBUMID"))
            tags["mb_release_group_id"] = _mp4_free(("----:com.apple.iTunes:MusicBrainz Release Group Id", "----:com.apple.iTunes:MUSICBRAINZ_RELEASEGROUPID"))
            tags["mb_artist_id"] = _mp4_free(("----:com.apple.iTunes:MusicBrainz Artist Id", "----:com.apple.iTunes:MUSICBRAINZ_ARTISTID"))
            tags["mb_album_artist_id"] = _mp4_free(("----:com.apple.iTunes:MusicBrainz Album Artist Id", "----:com.apple.iTunes:MUSICBRAINZ_ALBUMARTISTID"))

    return tags

_FFMPEG_TIME_RE = re.compile(r"time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)")


def probe_true_audio_duration(filepath: str) -> float:
    """Décode le flux audio en nul via ffmpeg pour obtenir la durée exacte réelle (ignore les en-têtes Xing/MP4 corrompus)."""
    if not filepath or not os.path.isfile(filepath):
        return 0.0
    try:
        proc = subprocess.run(
            ["ffmpeg", "-v", "info", "-threads", "1", "-i", filepath, "-vn", "-f", "null", "-"],
            capture_output=True,
            text=True,
            timeout=25,
        )
        matches = _FFMPEG_TIME_RE.findall(proc.stderr or "")
        if not matches:
            return 0.0
        hh, mm, ss = matches[-1]
        true_dur = int(hh) * 3600 + int(mm) * 60 + float(ss)
        return round(true_dur, 2) if true_dur > 0 else 0.0
    except Exception:
        return 0.0


def get_tags(filepath: str) -> dict:
    """Lit tous les champs utiles + multi-genres + BPM + UUID MusicBrainz + pochette et NFO pour Jellyfin."""
    tags = {
        "artist": "",
        "album_artist": "",
        "album": "",
        "title": "",
        "subtitle": "",
        "track": "",
        "year": "",
        "genre": "",
        "bpm": 0,
        "mb_track_id": "",
        "mb_album_id": "",
        "mb_release_group_id": "",
        "mb_artist_id": "",
        "mb_album_artist_id": "",
        "bitrate": 0,
        "duration": 0.0,
        "has_cover": False,
        "has_nfo": False,
        "has_lrc": False,
        "has_synced_lrc": False,
    }

    try:
        raw = MutagenFile(filepath)
        if raw and raw.info:
            tags["duration"] = round(getattr(raw.info, "length", 0.0), 2)
            tags["bitrate"] = int(getattr(raw.info, "bitrate", 0) // 1000)
        tags.update(_read_audio_text_tags(filepath))
    except Exception as e:
        print(f"Erreur lecture {filepath}: {e}")

    cover_bytes, _ = extract_cover_bytes(filepath)
    tags["has_cover"] = cover_bytes is not None
    tags["cover_hash"] = hashlib.md5(cover_bytes).hexdigest() if cover_bytes else "none"
    tags["cover_dimensions"] = get_image_dimensions(cover_bytes)

    if (tags["duration"] <= 0 or tags["bitrate"] <= 0) and os.path.exists(filepath):
        try:
            probe = subprocess.run(
                [
                    "ffprobe", "-v", "error",
                    "-select_streams", "a:0",
                    "-show_entries", "stream=bit_rate,duration:format=bit_rate,duration",
                    "-of", "json",
                    filepath,
                ],
                capture_output=True,
                text=True,
                timeout=5,
            )
            if probe.returncode == 0 and probe.stdout:
                pdata = json.loads(probe.stdout)
                streams = pdata.get("streams") or []
                s0 = streams[0] if streams else {}
                fmt = pdata.get("format") or {}
                if tags["duration"] <= 0:
                    d_val = float(s0.get("duration") or fmt.get("duration") or 0.0)
                    if d_val > 0:
                        tags["duration"] = round(d_val, 2)
                if tags["bitrate"] <= 0:
                    b_val = int(float(s0.get("bit_rate") or fmt.get("bit_rate") or 0))
                    if b_val > 0:
                        tags["bitrate"] = max(1, int(round(b_val / 1000.0)))
        except Exception:
            pass

    if tags["duration"] > 0 and os.path.exists(filepath):
        try:
            audio_bytes = os.path.getsize(filepath)
            if cover_bytes and audio_bytes > len(cover_bytes):
                audio_bytes -= len(cover_bytes)
            net_kbps = max(1, int(round((audio_bytes * 8) / (tags["duration"] * 1000.0))))
            ext_low = filepath.lower().rsplit(".", 1)[-1] if "." in filepath else ""
            is_lossless = ext_low in ("flac", "wav", "alac", "aiff")
            if audio_bytes > 32768 and (net_kbps < 45 or (not is_lossless and net_kbps > 1800)):
                real_dur = probe_true_audio_duration(filepath)
                if real_dur > 0.5 and abs(real_dur - tags["duration"]) > 3.0:
                    tags["duration"] = real_dur
                    net_kbps = max(1, int(round((audio_bytes * 8) / (real_dur * 1000.0))))
                    tags["bitrate"] = net_kbps
            info_obj = getattr(raw, "info", None)
            mode_str = str(getattr(info_obj, "bitrate_mode", "") or "").upper()
            ext_low = os.path.splitext(filepath)[1].lower()
            is_vbr = ("VBR" in mode_str) or ("ABR" in mode_str)
            if not is_vbr and ext_low in (".ogg", ".opus"):
                is_vbr = True
            elif not is_vbr and ext_low in (".m4a", ".mp4", ".aac"):
                codec_str = str(getattr(info_obj, "codec", "") or "").upper()
                if "VBR" in codec_str:
                    is_vbr = True
                elif (tags.get("duration") or 0.0) > 1.0 and (tags.get("bitrate") or 0) > 0:
                    try:
                        st_sz = os.path.getsize(filepath)
                        avg_kbps = int(round((st_sz * 8.0) / (float(tags["duration"]) * 1000.0)))
                        if abs(avg_kbps - int(tags["bitrate"])) >= 12:
                            is_vbr = True
                    except OSError:
                        pass
            tags["is_vbr"] = is_vbr
            if tags["bitrate"] <= 0:
                tags["bitrate"] = net_kbps
            elif is_vbr and net_kbps > tags["bitrate"]:
                tags["bitrate"] = net_kbps
            elif tags["bitrate"] <= 128 and int(tags["bitrate"] * 1.25) <= net_kbps <= 1600:
                tags["bitrate"] = net_kbps
        except OSError:
            pass

    album_dir = os.path.dirname(filepath)
    tags["has_nfo"] = False if _is_fixed_library_path(filepath) else os.path.exists(os.path.join(album_dir, "album.nfo"))
    lyr_txt, _ = extract_lyrics(filepath)
    tags["has_lrc"] = bool(lyr_txt)
    tags["has_synced_lrc"] = is_synced_lyrics(lyr_txt)
    return tags

def get_image_dimensions(data: bytes | None) -> str:
    """Extrait la définition largeur x hauteur (ex: '300x300') depuis les octets PNG, JPEG, WEBP ou GIF."""
    if not data or len(data) < 24:
        return ""
    try:
        # PNG
        if data.startswith(b"\x89PNG\r\n\x1a\n"):
            w, h = struct.unpack(">II", data[16:24])
            return f"{w}x{h}"
        # GIF
        if data[:6] in (b"GIF87a", b"GIF89a"):
            w, h = struct.unpack("<HH", data[6:10])
            return f"{w}x{h}"
        # WEBP
        if data[:4] == b"RIFF" and data[8:12] == b"WEBP" and len(data) >= 30:
            chunk = data[12:16]
            if chunk == b"VP8 " and data[23:26] == b"\x9d\x01\x2a":
                w, h = struct.unpack("<HH", data[26:30])
                return f"{w & 0x3FFF}x{h & 0x3FFF}"
            if chunk == b"VP8L" and data[20] == 0x2F:
                bits = struct.unpack("<I", data[21:25])[0]
                return f"{(bits & 0x3FFF) + 1}x{((bits >> 14) & 0x3FFF) + 1}"
            if chunk == b"VP8X":
                w = int.from_bytes(data[24:27], "little") + 1
                h = int.from_bytes(data[27:30], "little") + 1
                return f"{w}x{h}"
        # JPEG
        if data.startswith(b"\xff\xd8"):
            idx = 2
            size = len(data)
            while idx < size - 1:
                while idx < size and data[idx] == 0xFF:
                    idx += 1
                if idx >= size:
                    break
                marker = data[idx]
                idx += 1
                if marker in (0xD8, 0xD9, 0x01) or (0xD0 <= marker <= 0xD7):
                    continue
                if idx + 2 > size:
                    break
                seg_len = struct.unpack(">H", data[idx:idx + 2])[0]
                if seg_len < 2 or idx + seg_len > size:
                    break
                if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    if idx + 7 <= size:
                        h, w = struct.unpack(">HH", data[idx + 3:idx + 7])
                        return f"{w}x{h}"
                    break
                idx += seg_len
    except Exception:
        pass
    if HAS_PIL:
        try:
            with Image.open(io.BytesIO(data)) as img:
                if img.width > 0 and img.height > 0:
                    return f"{img.width}x{img.height}"
        except Exception:
            pass
    return ""

def get_cover_info(filepath: str) -> tuple[str, str]:
    """Retourne (hash_md5, 'largeurxhauteur') de la pochette ou ('none', '')."""
    data, _ = extract_cover_bytes(filepath)
    if not data:
        return "none", ""
    return hashlib.md5(data).hexdigest(), get_image_dimensions(data)

def _pil_open_rgb(data: bytes, bg_color: tuple[int, int, int] = (15, 23, 42)):
    """Ouvre une image binaire avec Pillow et la convertit proprement en RGB."""
    img = Image.open(io.BytesIO(data))
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        bg = Image.new("RGB", rgba.size, bg_color)
        bg.paste(rgba, mask=rgba.split()[3])
        return bg
    if img.mode != "RGB":
        return img.convert("RGB")
    return img

def normalize_cover_to_jpeg(data: bytes | None, mime: str = "image/jpeg", quality: int = 92) -> tuple[bytes | None, str]:
    """
    Garantit une pochette au format JPEG RGB standard compatible avec tous les conteneurs
    (MP3 ID3v2.3, M4A MP4Cover, FLAC, OGG/Opus, Jellyfin).
    Si l'image est déjà un vrai JPEG, conserve les octets intacts pour préserver le hash MD5.
    """
    if not data:
        return None, "image/jpeg"
    if data.startswith(b"\xff\xd8"):
        return data, "image/jpeg"
    if HAS_PIL:
        try:
            img = _pil_open_rgb(data, bg_color=(0, 0, 0))
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=quality, optimize=True)
            out = buf.getvalue()
            if out and out.startswith(b"\xff\xd8"):
                return out, "image/jpeg"
        except Exception as e:
            print(f"[Cover] Erreur conversion JPEG Pillow: {e}", flush=True)
    try:
        proc = subprocess.run(
            [
                "ffmpeg", "-v", "error", "-threads", "1",
                "-i", "pipe:0",
                "-vframes", "1",
                "-vf", "format=yuvj420p",
                "-q:v", "2",
                "-f", "image2",
                "pipe:1",
            ],
            input=data,
            capture_output=True,
            timeout=8,
        )
        if proc.returncode == 0 and proc.stdout and proc.stdout.startswith(b"\xff\xd8"):
            return proc.stdout, "image/jpeg"
    except Exception as e:
        print(f"[Cover] Erreur conversion JPEG ffmpeg: {e}", flush=True)
    return data, mime or "image/jpeg"

def make_cover_thumbnail(data: bytes, size: int = 200) -> bytes | None:
    """Génère une miniature JPEG légère (~8 Ko) via Pillow (ultra-rapide) ou ffmpeg en repli."""
    if not data:
        return None
    if HAS_PIL:
        try:
            img = _pil_open_rgb(data)
            img.thumbnail((size, size), Image.Resampling.BILINEAR)
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=82)
            return buf.getvalue()
        except Exception:
            pass
    try:
        proc = subprocess.run(
            [
                "ffmpeg", "-v", "error", "-threads", "1",
                "-i", "pipe:0",
                "-vf", f"scale={size}:{size}:force_original_aspect_ratio=decrease",
                "-vframes", "1",
                "-q:v", "4",
                "-f", "image2",
                "pipe:1",
            ],
            input=data,
            capture_output=True,
            timeout=5,
        )
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout
    except Exception:
        pass
    return None

def _make_square_atlas_tile(data: bytes, tile_size: int) -> bytes | None:
    """Génère une tuile JPEG strictement carrée (tile_size x tile_size, yuvj420p) en repli ffmpeg."""
    if not data:
        return None
    try:
        vf = (
            f"scale={tile_size}:{tile_size}:force_original_aspect_ratio=decrease,"
            f"pad={tile_size}:{tile_size}:(ow-iw)/2:(oh-ih)/2:color=#0f172a,"
            f"setsar=1,format=yuvj420p"
        )
        proc = subprocess.run(
            [
                "ffmpeg", "-v", "error", "-threads", "1",
                "-i", "pipe:0",
                "-vf", vf,
                "-vframes", "1",
                "-q:v", "4",
                "-f", "image2",
                "pipe:1",
            ],
            input=data,
            capture_output=True,
            timeout=6,
        )
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout
    except Exception:
        pass
    return None

def build_cover_atlas_page(
    entries: list[tuple[str, str]],
    cache_dir: str,
    out_path: str,
    cols: int = 20,
    rows: int = 20,
    tile_size: int = 80,
) -> bool:
    """Assemble jusqu'à cols*rows pochettes en une planche JPEG (en RAM via Pillow ou via ffmpeg)."""
    if not entries:
        return False

    from concurrent.futures import ThreadPoolExecutor

    os.makedirs(cache_dir, exist_ok=True)
    total_slots = cols * rows
    page_items = entries[:total_slots]

    # Voie rapide en mémoire avec Pillow + repli ffmpeg par tuile si format exotique
    if HAS_PIL:
        Image.init()
        bg_color = (15, 23, 42)  # #0f172a
        canvas = Image.new("RGB", (cols * tile_size, rows * tile_size), bg_color)

        def _decode_pil_or_ffmpeg(raw_bytes: bytes):
            try:
                img = _pil_open_rgb(raw_bytes, bg_color=bg_color)
                img.thumbnail((tile_size, tile_size), Image.Resampling.BILINEAR)
                return img
            except Exception:
                ff_jpg = _make_square_atlas_tile(raw_bytes, tile_size)
                if ff_jpg:
                    try:
                        return _pil_open_rgb(ff_jpg, bg_color=bg_color)
                    except Exception:
                        return None
                return None

        def _load_pil_tile(indexed_item: tuple[int, tuple[str, str]]):
            idx, (chash, sample_filepath) = indexed_item
            if not chash or chash in ("__blank__", "none"):
                return idx, None

            existing_thumb = os.path.join(cache_dir, f"thumb_{chash}.jpg")
            if os.path.exists(existing_thumb) and os.path.getsize(existing_thumb) > 0:
                try:
                    with open(existing_thumb, "rb") as f:
                        thumb_bytes = f.read()
                    tile_from_thumb = _decode_pil_or_ffmpeg(thumb_bytes)
                    if tile_from_thumb is not None:
                        return idx, tile_from_thumb
                except OSError:
                    pass
                try:
                    os.remove(existing_thumb)
                except OSError:
                    pass

            raw_img = None
            if sample_filepath and os.path.exists(sample_filepath):
                raw_img, _ = extract_cover_bytes(sample_filepath)

            if not raw_img:
                print(f"[Atlas] Cover not found for slot={idx} hash={chash} ({sample_filepath})", flush=True)
                return idx, None

            tile_img = _decode_pil_or_ffmpeg(raw_img)
            if tile_img is None:
                print(f"[Atlas] Failed to decode image for slot={idx} hash={chash} ({sample_filepath})", flush=True)
            return idx, tile_img

        has_any = False
        with ThreadPoolExecutor(max_workers=8) as pool:
            for idx, tile_img in pool.map(_load_pil_tile, enumerate(page_items)):
                if tile_img is None:
                    continue
                has_any = True
                row = idx // cols
                col = idx % cols
                paste_x = col * tile_size + (tile_size - tile_img.width) // 2
                paste_y = row * tile_size + (tile_size - tile_img.height) // 2
                canvas.paste(tile_img, (paste_x, paste_y))

        if not has_any:
            return False

        tmp_out = f"{out_path}.{os.getpid()}.tmp.jpg"
        try:
            canvas.save(tmp_out, format="JPEG", quality=82)
            os.replace(tmp_out, out_path)
            return True
        except Exception as e:
            print(f"Erreur sauvegarde atlas Pillow: {e}")
            if os.path.exists(tmp_out):
                try:
                    os.remove(tmp_out)
                except OSError:
                    pass
            return False

    # Repli ffmpeg si Pillow n'est pas installé
    blank_path = os.path.join(cache_dir, f"atlas2_blank_{tile_size}.jpg")
    if not os.path.exists(blank_path) or os.path.getsize(blank_path) == 0:
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y", "-threads", "1",
                "-f", "lavfi", "-i", f"color=c=#0f172a:s={tile_size}x{tile_size}:d=1",
                "-vf", "setsar=1,format=yuvj420p",
                "-frames:v", "1", "-q:v", "4", blank_path,
            ],
            capture_output=True,
            timeout=5,
        )
    if not os.path.exists(blank_path):
        return False

    def _prepare_tile(item: tuple[str, str]) -> str:
        chash, sample_filepath = item
        if not chash or chash in ("__blank__", "none"):
            return blank_path

        t_path = os.path.join(cache_dir, f"atlas2_tile_{tile_size}_{chash}.jpg")
        if os.path.exists(t_path) and os.path.getsize(t_path) > 0:
            return t_path

        existing_thumb = os.path.join(cache_dir, f"thumb_{chash}.jpg")
        raw_img = None
        if os.path.exists(existing_thumb):
            try:
                with open(existing_thumb, "rb") as f:
                    raw_img = f.read()
            except OSError:
                raw_img = None
        if not raw_img and sample_filepath and os.path.exists(sample_filepath):
            raw_img, _ = extract_cover_bytes(sample_filepath)

        if raw_img:
            square_tile = _make_square_atlas_tile(raw_img, tile_size)
            if square_tile:
                tmp_t = f"{t_path}.{os.getpid()}.{hash(chash) & 0xFFFF}.tmp"
                with open(tmp_t, "wb") as f:
                    f.write(square_tile)
                os.replace(tmp_t, t_path)

        return t_path if (os.path.exists(t_path) and os.path.getsize(t_path) > 0) else blank_path

    with ThreadPoolExecutor(max_workers=8) as pool:
        padded_paths = list(pool.map(_prepare_tile, page_items))

    if not any(p != blank_path for p in padded_paths):
        return False

    while len(padded_paths) < total_slots:
        padded_paths.append(blank_path)

    concat_path = f"{out_path}.concat.txt"
    tmp_out = f"{out_path}.tmp.jpg"
    try:
        with open(concat_path, "w", encoding="utf-8") as cf:
            for p in padded_paths:
                escaped = p.replace("'", "'\\''")
                cf.write(f"file '{escaped}'\n")

        proc = subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y", "-threads", "1",
                "-f", "concat", "-safe", "0", "-i", concat_path,
                "-vf", f"tile={cols}x{rows}",
                "-frames:v", "1", "-q:v", "4",
                tmp_out,
            ],
            capture_output=True,
            text=True,
            timeout=25,
        )
        if proc.returncode == 0 and os.path.exists(tmp_out) and os.path.getsize(tmp_out) > 0:
            os.replace(tmp_out, out_path)
            return True
        if proc.stderr:
            print(f"Erreur ffmpeg assemblage atlas: {proc.stderr.strip()}")
    except Exception as e:
        print(f"Erreur génération atlas miniatures: {e}")
    finally:
        for tmp_f in (concat_path, tmp_out):
            if os.path.exists(tmp_f):
                try:
                    os.remove(tmp_f)
                except OSError:
                    pass
    return False

def update_tags_and_cover(filepath: str, new_tags: dict, cover_bytes: bytes = None, cover_mime: str = "image/jpeg", remove_cover: bool = False, write_nfo: bool = True):
    if _is_path_readonly(filepath):
        return False
    """Édite les tags et la pochette (normalisée en JPEG) sur place + synchronise cover.jpg et album.nfo pour Jellyfin."""
    if cover_bytes and not remove_cover:
        cover_bytes, cover_mime = normalize_cover_to_jpeg(cover_bytes, cover_mime)
    ext = filepath.lower().split(".")[-1]

    if ext == "mp3":
        try:
            audio = EasyID3(filepath)
        except Exception:
            mp3_file = MP3(filepath)
            try:
                mp3_file.delete()
            except Exception:
                pass
            mp3_file.add_tags()
            mp3_file.save()
            audio = EasyID3(filepath)

        field_map = {
            "artist": "artist",
            "album_artist": "albumartist",
            "album": "album",
            "title": "title",
            "track_number": "tracknumber",
            "year": "date",
            "genre": "genre",
        }
        for src_key, id3_key in field_map.items():
            if src_key == "genre":
                continue
            if src_key in new_tags and new_tags[src_key] is not None:
                val = str(new_tags[src_key]).strip()
                if val:
                    audio[id3_key] = val
                elif id3_key in audio:
                    del audio[id3_key]
        audio.save(v2_version=3)

        audio_id3 = MP3(filepath, ID3=ID3)
        if audio_id3.tags is None:
            audio_id3.add_tags()
        id3_dirty = False

        if "genre" in new_tags and new_tags["genre"] is not None:
            g_list = split_and_normalize_genres(new_tags["genre"])
            audio_id3.tags.delall("TCON")
            if g_list:
                audio_id3.tags.add(TCON(encoding=3, text=g_list))
            id3_dirty = True

        if "subtitle" in new_tags and new_tags["subtitle"] is not None:
            sub_val = str(new_tags["subtitle"]).strip()
            audio_id3.tags.delall("TIT3")
            if sub_val:
                audio_id3.tags.add(TIT3(encoding=3, text=sub_val))
            id3_dirty = True

        if "bpm" in new_tags and new_tags["bpm"] is not None:
            bpm_int = normalize_bpm(new_tags["bpm"])
            audio_id3.tags.delall("TBPM")
            if bpm_int > 0:
                audio_id3.tags.add(TBPM(encoding=3, text=str(bpm_int)))
            id3_dirty = True

        id3_mb_specs = (
            ("mb_track_id", ("MusicBrainz Release Track Id", "MUSICBRAINZ_TRACKID")),
            ("mb_album_id", ("MusicBrainz Album Id", "MUSICBRAINZ_ALBUMID")),
            ("mb_release_group_id", ("MusicBrainz Release Group Id", "MUSICBRAINZ_RELEASEGROUPID")),
            ("mb_artist_id", ("MusicBrainz Artist Id", "MUSICBRAINZ_ARTISTID")),
            ("mb_album_artist_id", ("MusicBrainz Album Artist Id", "MUSICBRAINZ_ALBUMARTISTID")),
        )
        for mb_key, descs in id3_mb_specs:
            if mb_key in new_tags and new_tags[mb_key] is not None:
                mb_val = normalize_mbid(new_tags[mb_key])
                for d in descs:
                    audio_id3.tags.delall(f"TXXX:{d}")
                    audio_id3.tags.delall(f"TXXX:{d.lower()}")
                if mb_val:
                    audio_id3.tags.add(TXXX(encoding=3, desc=descs[0], text=mb_val))
                id3_dirty = True

        if remove_cover:
            audio_id3.tags.delall("APIC")
            id3_dirty = True
        elif cover_bytes:
            audio_id3.tags.delall("APIC")
            audio_id3.tags.add(APIC(
                encoding=3,
                mime=cover_mime,
                type=3,
                desc="Cover",
                data=cover_bytes,
            ))
            id3_dirty = True

        if id3_dirty:
            audio_id3.save(v2_version=3)

    elif ext == "flac":
        audio = FLAC(filepath)
        flac_map = {
            "artist": "artist",
            "album_artist": "albumartist",
            "album": "album",
            "title": "title",
            "subtitle": "subtitle",
            "track_number": "tracknumber",
            "year": "date",
        }
        for src_key, vorbis_key in flac_map.items():
            if src_key in new_tags and new_tags[src_key] is not None:
                val = str(new_tags[src_key]).strip()
                if val:
                    audio[vorbis_key] = [val]
                elif vorbis_key in audio:
                    del audio[vorbis_key]

        if "genre" in new_tags and new_tags["genre"] is not None:
            g_list = split_and_normalize_genres(new_tags["genre"])
            if g_list:
                audio["genre"] = g_list
            elif "genre" in audio:
                del audio["genre"]

        if "bpm" in new_tags and new_tags["bpm"] is not None:
            bpm_int = normalize_bpm(new_tags["bpm"])
            if bpm_int > 0:
                audio["bpm"] = [str(bpm_int)]
            elif "bpm" in audio:
                del audio["bpm"]

        vorbis_mb_map = {
            "mb_track_id": "musicbrainz_trackid",
            "mb_album_id": "musicbrainz_albumid",
            "mb_release_group_id": "musicbrainz_releasegroupid",
            "mb_artist_id": "musicbrainz_artistid",
            "mb_album_artist_id": "musicbrainz_albumartistid",
        }
        for mb_key, v_key in vorbis_mb_map.items():
            if mb_key in new_tags and new_tags[mb_key] is not None:
                mb_val = normalize_mbid(new_tags[mb_key])
                if mb_val:
                    audio[v_key] = [mb_val]
                elif v_key in audio:
                    del audio[v_key]

        if remove_cover:
            audio.clear_pictures()
        elif cover_bytes:
            pic = Picture()
            pic.data = cover_bytes
            pic.type = 3
            pic.mime = cover_mime
            pic.desc = "Cover"
            audio.clear_pictures()
            audio.add_picture(pic)
        audio.save()

    elif ext in ("m4a", "mp4"):
        audio = MP4(filepath)
        if audio.tags is None:
            audio.add_tags()
        mp4_map = {
            "title": "\xa9nam",
            "artist": "\xa9ART",
            "album_artist": "aART",
            "album": "\xa9alb",
            "year": "\xa9day",
        }
        for src_key, atom in mp4_map.items():
            if src_key in new_tags and new_tags[src_key] is not None:
                val = str(new_tags[src_key]).strip()
                if val:
                    audio.tags[atom] = [val]
                elif atom in audio.tags:
                    del audio.tags[atom]
        if "genre" in new_tags and new_tags["genre"] is not None:
            g_list = split_and_normalize_genres(new_tags["genre"])
            if g_list:
                audio.tags["\xa9gen"] = g_list
            elif "\xa9gen" in audio.tags:
                del audio.tags["\xa9gen"]
        if "subtitle" in new_tags and new_tags["subtitle"] is not None:
            sub_val = str(new_tags["subtitle"]).strip()
            sub_atom = "----:com.apple.iTunes:SUBTITLE"
            if sub_val:
                audio.tags[sub_atom] = [MP4FreeForm(sub_val.encode("utf-8"))]
            elif sub_atom in audio.tags:
                del audio.tags[sub_atom]
        if "bpm" in new_tags and new_tags["bpm"] is not None:
            bpm_int = normalize_bpm(new_tags["bpm"])
            if bpm_int > 0:
                audio.tags["tmpo"] = [bpm_int]
            elif "tmpo" in audio.tags:
                del audio.tags["tmpo"]
        mp4_mb_map = {
            "mb_track_id": "----:com.apple.iTunes:MusicBrainz Track Id",
            "mb_album_id": "----:com.apple.iTunes:MusicBrainz Album Id",
            "mb_release_group_id": "----:com.apple.iTunes:MusicBrainz Release Group Id",
            "mb_artist_id": "----:com.apple.iTunes:MusicBrainz Artist Id",
            "mb_album_artist_id": "----:com.apple.iTunes:MusicBrainz Album Artist Id",
        }
        for mb_key, free_atom in mp4_mb_map.items():
            if mb_key in new_tags and new_tags[mb_key] is not None:
                mb_val = normalize_mbid(new_tags[mb_key])
                if mb_val:
                    audio.tags[free_atom] = [MP4FreeForm(mb_val.encode("utf-8"))]
                elif free_atom in audio.tags:
                    del audio.tags[free_atom]
        if "track_number" in new_tags and new_tags["track_number"] is not None:
            digits = "".join(filter(str.isdigit, str(new_tags["track_number"])))
            if digits:
                audio.tags["trkn"] = [(int(digits), 0)]
            elif "trkn" in audio.tags:
                del audio.tags["trkn"]
        if remove_cover and "covr" in audio.tags:
            del audio.tags["covr"]
        elif cover_bytes:
            fmt = MP4Cover.FORMAT_PNG if "png" in cover_mime else MP4Cover.FORMAT_JPEG
            audio.tags["covr"] = [MP4Cover(cover_bytes, imageformat=fmt)]
        audio.save()

    elif ext in ("ogg", "opus"):
        audio = OggVorbis(filepath) if ext == "ogg" else (OggOpus(filepath) if OggOpus else None)
        if audio is not None:
            ogg_map = {
                "artist": "artist",
                "album_artist": "albumartist",
                "album": "album",
                "title": "title",
                "subtitle": "subtitle",
                "track_number": "tracknumber",
                "year": "date",
            }
            for src_key, vorbis_key in ogg_map.items():
                if src_key in new_tags and new_tags[src_key] is not None:
                    val = str(new_tags[src_key]).strip()
                    if val:
                        audio[vorbis_key] = [val]
                    elif vorbis_key in audio:
                        del audio[vorbis_key]
            if "genre" in new_tags and new_tags["genre"] is not None:
                g_list = split_and_normalize_genres(new_tags["genre"])
                if g_list:
                    audio["genre"] = g_list
                elif "genre" in audio:
                    del audio["genre"]
            if "bpm" in new_tags and new_tags["bpm"] is not None:
                bpm_int = normalize_bpm(new_tags["bpm"])
                if bpm_int > 0:
                    audio["bpm"] = [str(bpm_int)]
                elif "bpm" in audio:
                    del audio["bpm"]
            vorbis_mb_map = {
                "mb_track_id": "musicbrainz_trackid",
                "mb_album_id": "musicbrainz_albumid",
                "mb_release_group_id": "musicbrainz_releasegroupid",
                "mb_artist_id": "musicbrainz_artistid",
                "mb_album_artist_id": "musicbrainz_albumartistid",
            }
            for mb_key, v_key in vorbis_mb_map.items():
                if mb_key in new_tags and new_tags[mb_key] is not None:
                    mb_val = normalize_mbid(new_tags[mb_key])
                    if mb_val:
                        audio[v_key] = [mb_val]
                    elif v_key in audio:
                        del audio[v_key]
            if remove_cover and "metadata_block_picture" in audio:
                del audio["metadata_block_picture"]
            elif cover_bytes:
                pic = Picture()
                pic.data = cover_bytes
                pic.type = 3
                pic.mime = cover_mime
                pic.desc = "Cover"
                audio["metadata_block_picture"] = [base64.b64encode(pic.write()).decode("ascii")]
            audio.save()

    album_dir = os.path.dirname(filepath)
    if not _is_fixed_library_path(filepath):
        if (remove_cover or cover_bytes) and os.path.isdir(album_dir):
            for fname in os.listdir(album_dir):
                if fname.lower() in COVER_FILENAMES:
                    try:
                        os.remove(os.path.join(album_dir, fname))
                    except OSError:
                        pass
        if cover_bytes and os.path.isdir(album_dir):
            cover_ext = "png" if "png" in (cover_mime or "").lower() else "jpg"
            with open(os.path.join(album_dir, f"cover.{cover_ext}"), "wb") as f:
                f.write(cover_bytes)

        if write_nfo:
            merge_jellyfin_nfo(album_dir, new_tags)

AUDIO_EXTS = (".mp3", ".flac", ".m4a", ".ogg", ".wav", ".wma", ".aac")
COMPANION_EXTS = (".lrc", ".nfo", ".txt")
_ZERO_TRACK_PREFIX_RE = re.compile(r"^(?:0+\s*-\s*)+")

def _resolve_ci_dir_segment(parent_dir: str, desired_name: str) -> str:
    if not desired_name:
        return parent_dir
    t_key = unicodedata.normalize("NFC", desired_name).casefold()
    if os.path.isdir(parent_dir):
        entries = sorted(os.listdir(parent_dir))
        exact_path = os.path.join(parent_dir, desired_name)
        if desired_name in entries and os.path.isdir(exact_path):
            return exact_path
        for e in entries:
            c = os.path.join(parent_dir, e)
            if os.path.isdir(c) and unicodedata.normalize("NFC", e).casefold() == t_key:
                return c
    return os.path.join(parent_dir, desired_name)

def _resolve_ci_album_dir(base_music_dir: str, artist: str, album: str, create: bool = True) -> str:
    alb_d = _resolve_ci_dir_segment(_resolve_ci_dir_segment(base_music_dir, artist), album)
    if create:
        os.makedirs(alb_d, exist_ok=True)
    return alb_d
def _move_companion_sidecars(old_dir: str, old_stem: str, target_dir: str, new_stem: str):
    if not old_dir or not os.path.isdir(old_dir) or not old_stem or not new_stem:
        return
    old_k = unicodedata.normalize("NFC", old_stem).casefold()
    by_ext: dict[str, list[str]] = {}
    for fn in sorted(os.listdir(old_dir)):
        fs, fe = os.path.splitext(fn)
        el = fe.lower()
        if el in AUDIO_EXTS or el not in COMPANION_EXTS or fn.lower() in ("album.nfo", "artist.nfo"):
            continue
        if unicodedata.normalize("NFC", fs).casefold() != old_k:
            continue
        sc = os.path.join(old_dir, fn)
        if os.path.isfile(sc):
            by_ext.setdefault(el, []).append(sc)
    for el, candidates in by_ext.items():
        winner = _pick_best_sidecar(candidates)
        winner_abs = os.path.abspath(winner)
        dc = os.path.join(target_dir, f"{new_stem}{el}")
        dc_abs = os.path.abspath(dc)
        for cp in candidates:
            if os.path.abspath(cp) != winner_abs:
                if os.path.exists(dc) and os.path.samefile(cp, winner):
                    continue
                try:
                    os.remove(cp)
                except OSError:
                    pass
        if winner_abs != dc_abs:
            try:
                if os.path.exists(dc) and os.path.samefile(winner, dc):
                    tmp_p = f"{winner}.case_tmp"
                    shutil.move(winner, tmp_p)
                    shutil.move(tmp_p, dc)
                else:
                    if os.path.exists(dc):
                        os.remove(dc)
                    shutil.move(winner, dc)
            except OSError:
                pass


_SIDECAR_RECONCILE_EXTS = (".lrc", ".nfo", ".txt")
_SIDECAR_TRACK_PREFIX_RE = re.compile(
    r"^(?:(?:\d{1,2}\s*-\s*)?\d{1,3}\s*[-._]\s+|\d{1,2}-\d{2}\s*-\s*|\d{2}\s*-\s*)"
)
_SIDECAR_DUP_NUM_RE = re.compile(r"\s*\(\d{1,2}\)$")
_NFO_TITLE_RE = re.compile(r"<title>\s*([^<]+?)\s*</title>", re.IGNORECASE)
_LOOSE_CHARS_TABLE = str.maketrans({
    "[": "(", "{": "(", "]": ")", "}": ")",
    "\u2018": "'", "\u2019": "'", "\u2032": "'", "`": "'",
    "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2013": "-", "\u2014": "-", "\u2212": "-",
    "\u00a0": " ", "\u202f": " ",
})
_GENERIC_SIDECAR_TITLES = frozenset({
    "", "unknown", "inconnu", "track", "piste", "audio", "untitled", "sans titre",
})

def _nkey_fs(s: str) -> str:
    return unicodedata.normalize("NFC", s or "").casefold()

def _nkey_abs(p: str) -> str:
    return unicodedata.normalize("NFC", os.path.abspath(p)).casefold() if p else ""

def _strip_track_prefix_text(stem: str) -> str:
    cleaned = _SIDECAR_TRACK_PREFIX_RE.sub("", (stem or "").strip()).strip()
    return cleaned if cleaned else (stem or "").strip()

def _loose_sidecar_key(stem: str, strip_dup_num: bool = False) -> str:
    if not stem:
        return ""
    val = _strip_track_prefix_text(stem)
    if strip_dup_num:
        val = _SIDECAR_DUP_NUM_RE.sub("", val).strip()
    val = unicodedata.normalize("NFKC", val).translate(_LOOSE_CHARS_TABLE)
    val = re.sub(r"[^\w()\s]", " ", val, flags=re.UNICODE)
    val = re.sub(r"_+", " ", val)
    val = re.sub(r"\(\s+", "(", val)
    val = re.sub(r"\s+\)", ")", val)
    return re.sub(r"\s+", " ", val).strip().casefold()

def _lrc_quick_info(path: str) -> tuple[bool, bool]:
    try:
        with open(path, "r", encoding="utf-8-sig", errors="ignore") as f:
            txt = f.read(65536).strip()
        if not txt:
            return False, False
        return True, bool(is_synced_lyrics(txt))
    except OSError:
        return False, False

def _read_bytes_safe(path: str) -> bytes | None:
    try:
        with open(path, "rb") as f:
            return f.read(262144)
    except OSError:
        return None

def _nfo_extract_title(nfo_path: str) -> str:
    import html as _html
    try:
        with open(nfo_path, "r", encoding="utf-8-sig", errors="ignore") as f:
            raw = f.read(32768)
        m = _NFO_TITLE_RE.search(raw)
        if m:
            return _html.unescape(m.group(1)).strip()
    except OSError:
        pass
    return ""

def _pick_best_sidecar(paths: list[str], preferred_path: str | None = None) -> str:
    pref_abs = os.path.abspath(preferred_path) if preferred_path else ""
    def _score(cp: str) -> tuple:
        try:
            st = os.stat(cp)
            sz, mt = st.st_size, st.st_mtime
        except OSError:
            return (False, False, 0.0, 0, False)
        if os.path.splitext(cp)[1].lower() == ".lrc":
            has_txt, synced = _lrc_quick_info(cp) if sz > 0 else (False, False)
            return (has_txt, synced, mt, sz, os.path.abspath(cp) == pref_abs)
        return (sz > 0, False, mt, sz, os.path.abspath(cp) == pref_abs)
    return max(paths, key=_score)

def _safe_replace_path(src: str, dst: str):
    if os.path.abspath(src) == os.path.abspath(dst):
        return
    if os.path.exists(dst) and os.path.samefile(src, dst):
        tmp_p = f"{src}.case_tmp"
        idx_t = 1
        while os.path.exists(tmp_p):
            tmp_p = f"{src}.case_tmp_{idx_t}"
            idx_t += 1
        os.replace(src, tmp_p)
        os.replace(tmp_p, dst)
    else:
        os.replace(src, dst)

def merge_case_duplicate_dirs(base_dir: str, db=None, models_module=None) -> dict:
    """Fusionne les dossiers en doublon de casse (garde le plus gros fichier audio en conflit)."""
    stats = {
        "merged_dirs": 0,
        "moved_tracks": 0,
        "dropped_audio": 0,
        "relocated_map": {},
        "deleted_paths": set(),
        "touched_dirs": set(),
    }
    if not base_dir or not os.path.isdir(base_dir) or _is_path_readonly(base_dir) or _is_fixed_library_path(base_dir):
        return stats

    tc_loaded = False
    tc_by_fp: dict[str, object] = {}
    tc_by_norm: dict[str, object] = {}
    db_dirty = False

    def _ensure_tc():
        nonlocal tc_loaded
        if tc_loaded or db is None or models_module is None:
            return
        tc_loaded = True
        for row in db.query(models_module.TrackCache).all():
            if row.filepath:
                tc_by_fp[row.filepath] = row
                tc_by_norm[_nkey_abs(row.filepath)] = row

    def _untrack(row):
        if row is None:
            return
        if row.filepath in tc_by_fp and tc_by_fp[row.filepath] is row:
            tc_by_fp.pop(row.filepath, None)
        nk = _nkey_abs(row.filepath)
        if nk in tc_by_norm and tc_by_norm[nk] is row:
            tc_by_norm.pop(nk, None)

    def _track_put(row):
        if row and row.filepath:
            tc_by_fp[row.filepath] = row
            tc_by_norm[_nkey_abs(row.filepath)] = row

    def _drop_fp(tid: int):
        if db is not None and models_module is not None and tid:
            db.query(models_module.TrackFingerprint).filter_by(track_id=tid).delete(synchronize_session=False)

    def _relocate_track_db(old_p: str, new_p: str):
        nonlocal db_dirty
        _ensure_tc()
        if not tc_loaded:
            return
        row = tc_by_fp.get(old_p) or tc_by_norm.get(_nkey_abs(old_p))
        if not row:
            return
        existing = tc_by_fp.get(new_p) or tc_by_norm.get(_nkey_abs(new_p))
        if existing and existing.id != row.id:
            _untrack(existing)
            _drop_fp(existing.id)
            db.delete(existing)
            db.flush()
        _untrack(row)
        row.filepath = new_p
        row.filename = os.path.basename(new_p)
        _track_put(row)
        db_dirty = True

    def _relocate_prefix_db(old_dir: str, new_dir: str):
        nonlocal db_dirty
        _ensure_tc()
        if not tc_loaded:
            return
        prefix = os.path.abspath(old_dir).rstrip(os.sep) + os.sep
        prefix_norm = _nkey_fs(prefix)
        for row in list(tc_by_fp.values()):
            fp_abs = os.path.abspath(row.filepath or "")
            if fp_abs.startswith(prefix) or _nkey_fs(fp_abs).startswith(prefix_norm):
                rel = fp_abs[len(prefix):]
                old_fp = row.filepath
                new_fp = os.path.join(new_dir, rel)
                _relocate_track_db(old_fp, new_fp)
                stats["relocated_map"][old_fp] = new_fp
                stats["moved_tracks"] += 1
                db_dirty = True

    def _drop_track_db(old_p: str):
        nonlocal db_dirty
        _ensure_tc()
        if not tc_loaded:
            return
        row = tc_by_fp.get(old_p) or tc_by_norm.get(_nkey_abs(old_p))
        if row:
            _untrack(row)
            _drop_fp(row.id)
            db.delete(row)
            db.flush()
            db_dirty = True

    def _replace_track_db(src_p: str, dst_p: str):
        nonlocal db_dirty
        _ensure_tc()
        if not tc_loaded:
            return
        src_row = tc_by_fp.get(src_p) or tc_by_norm.get(_nkey_abs(src_p))
        dst_row = tc_by_fp.get(dst_p) or tc_by_norm.get(_nkey_abs(dst_p))
        if src_row and dst_row and src_row.id != dst_row.id:
            _untrack(src_row)
            _drop_fp(src_row.id)
            db.delete(src_row)
            db.flush()
            _drop_fp(dst_row.id)
            dst_row.file_size = 0
            dst_row.last_modified = None
            db_dirty = True
        elif src_row and not dst_row:
            _untrack(src_row)
            _drop_fp(src_row.id)
            src_row.filepath = dst_p
            src_row.filename = os.path.basename(dst_p)
            src_row.file_size = 0
            src_row.last_modified = None
            _track_put(src_row)
            db_dirty = True
        elif dst_row:
            _drop_fp(dst_row.id)
            dst_row.file_size = 0
            dst_row.last_modified = None
            db_dirty = True

    def _dir_score(parent_dir: str, d_name: str) -> tuple:
        dp = os.path.join(parent_dir, d_name)
        tc_name = clean_filename(to_title_case(d_name)) or d_name
        aud_cnt, aud_bytes, latest_mt = 0, 0, 0.0
        for r, ds, fs in os.walk(dp):
            ds[:] = [x for x in ds if not x.startswith(".")]
            for fn in fs:
                if os.path.splitext(fn)[1].lower() in AUDIO_EXTS:
                    aud_cnt += 1
                    try:
                        st = os.stat(os.path.join(r, fn))
                        aud_bytes += st.st_size
                        if st.st_mtime > latest_mt:
                            latest_mt = st.st_mtime
                    except OSError:
                        pass
        return (aud_cnt > 0, d_name == tc_name, aud_cnt, aud_bytes, latest_mt, d_name)

    def _merge_two_dirs(src_dir: str, dst_dir: str):
        if not os.path.isdir(src_dir) or not os.path.isdir(dst_dir):
            return
        dst_entries = sorted(os.listdir(dst_dir))
        dst_files_by_k = {
            _nkey_fs(f): os.path.join(dst_dir, f)
            for f in dst_entries if os.path.isfile(os.path.join(dst_dir, f))
        }
        dst_dirs_by_k = {
            _nkey_fs(d): os.path.join(dst_dir, d)
            for d in dst_entries if os.path.isdir(os.path.join(dst_dir, d))
        }
        for fn in sorted(os.listdir(src_dir)):
            sp = os.path.join(src_dir, fn)
            fk = _nkey_fs(fn)
            if os.path.isdir(sp):
                if fn.startswith("."):
                    continue
                if fk in dst_dirs_by_k:
                    if not os.path.samefile(sp, dst_dirs_by_k[fk]):
                        _merge_two_dirs(sp, dst_dirs_by_k[fk])
                else:
                    dp = os.path.join(dst_dir, fn)
                    try:
                        shutil.move(sp, dp)
                        dst_dirs_by_k[fk] = dp
                        _relocate_prefix_db(sp, dp)
                        stats["touched_dirs"].add(dp)
                    except OSError as e:
                        print(f"[Scan] Fusion dossier impossible ({sp} -> {dp}): {e}", flush=True)
                continue
            if not os.path.isfile(sp):
                continue
            ext_l = os.path.splitext(fn)[1].lower()
            fn_l = fn.lower()
            dp_ex = dst_files_by_k.get(fk)
            try:
                if not dp_ex:
                    dp = os.path.join(dst_dir, fn)
                    shutil.move(sp, dp)
                    dst_files_by_k[fk] = dp
                    if ext_l in AUDIO_EXTS:
                        _relocate_track_db(sp, dp)
                        stats["relocated_map"][sp] = dp
                        stats["moved_tracks"] += 1
                    stats["touched_dirs"].add(dst_dir)
                elif os.path.samefile(sp, dp_ex):
                    continue
                elif ext_l in AUDIO_EXTS:
                    sp_st, dp_st = os.stat(sp), os.stat(dp_ex)
                    if (sp_st.st_size, sp_st.st_mtime) > (dp_st.st_size, dp_st.st_mtime):
                        os.remove(dp_ex)
                        shutil.move(sp, dp_ex)
                        _replace_track_db(sp, dp_ex)
                        stats["relocated_map"][sp] = dp_ex
                        stats["moved_tracks"] += 1
                        stats["dropped_audio"] += 1
                        stats["deleted_paths"].add(sp)
                    else:
                        os.remove(sp)
                        _drop_track_db(sp)
                        stats["dropped_audio"] += 1
                        stats["deleted_paths"].add(sp)
                    stats["touched_dirs"].add(dst_dir)
                elif ext_l in _SIDECAR_RECONCILE_EXTS and fn_l not in ("album.nfo", "artist.nfo"):
                    winner = _pick_best_sidecar([sp, dp_ex], preferred_path=dp_ex)
                    if winner == sp:
                        dp_bytes = _read_bytes_safe(dp_ex) if ext_l == ".lrc" else None
                        sp_bytes = _read_bytes_safe(sp) if ext_l == ".lrc" else None
                        os.remove(dp_ex)
                        shutil.move(sp, dp_ex)
                        if ext_l == ".lrc" and dp_bytes is not None and sp_bytes != dp_bytes:
                            os.utime(dp_ex, None)
                    else:
                        os.remove(sp)
                    stats["touched_dirs"].add(dst_dir)
                elif fn_l in ("album.nfo", "artist.nfo"):
                    sp_st, dp_st = os.stat(sp), os.stat(dp_ex)
                    if (sp_st.st_size > 0, sp_st.st_mtime, sp_st.st_size) > (dp_st.st_size > 0, dp_st.st_mtime, dp_st.st_size):
                        os.remove(dp_ex)
                        shutil.move(sp, dp_ex)
                    else:
                        os.remove(sp)
                    stats["touched_dirs"].add(dst_dir)
                else:
                    sp_st, dp_st = os.stat(sp), os.stat(dp_ex)
                    if (sp_st.st_size > 0, sp_st.st_size, sp_st.st_mtime) > (dp_st.st_size > 0, dp_st.st_size, dp_st.st_mtime):
                        os.remove(dp_ex)
                        shutil.move(sp, dp_ex)
                    else:
                        os.remove(sp)
                    stats["touched_dirs"].add(dst_dir)
            except OSError as e:
                print(f"[Scan] Conflit fusion ({sp} -> {dst_dir}): {e}", flush=True)
        try:
            if not os.listdir(src_dir):
                os.rmdir(src_dir)
                stats["deleted_paths"].add(src_dir)
        except OSError:
            pass

    def _dedupe_parent(parent_dir: str):
        if not os.path.isdir(parent_dir):
            return
        try:
            dirs_here = [
                d for d in sorted(os.listdir(parent_dir))
                if not d.startswith(".") and os.path.isdir(os.path.join(parent_dir, d))
            ]
        except OSError:
            return
        by_k: dict[str, list[str]] = {}
        for d in dirs_here:
            by_k.setdefault(_nkey_fs(d), []).append(d)
        for _k, names in sorted(by_k.items()):
            if len(names) < 2:
                _dedupe_parent(os.path.join(parent_dir, names[0]))
                continue
            winner_name = max(names, key=lambda n: _dir_score(parent_dir, n))
            dst_dir = os.path.join(parent_dir, winner_name)
            for loser_name in names:
                if loser_name == winner_name:
                    continue
                src_dir = os.path.join(parent_dir, loser_name)
                if not os.path.isdir(src_dir):
                    continue
                try:
                    if os.path.samefile(src_dir, dst_dir):
                        continue
                except OSError:
                    continue
                _merge_two_dirs(src_dir, dst_dir)
                stats["merged_dirs"] += 1
                stats["touched_dirs"].add(dst_dir)
            _dedupe_parent(dst_dir)

    _dedupe_parent(base_dir)
    if db is not None and db_dirty:
        db.commit()
    return stats

def write_track_nfo(filepath: str, tags: dict | None = None, overwrite: bool = False) -> bool:
    """Crée ou régénère le fichier <piste>.nfo au format XML Jellyfin (jamais en mode fixe ou readonly)."""
    if not filepath or not os.path.isfile(filepath) or _is_path_readonly(filepath) or _is_fixed_library_path(filepath):
        return False
    nfo_path = f"{os.path.splitext(filepath)[0]}.nfo"
    if not overwrite and os.path.isfile(nfo_path):
        try:
            if os.path.getsize(nfo_path) > 0:
                return False
        except OSError:
            pass
    meta = tags if isinstance(tags, dict) else None
    if meta is None:
        try:
            meta = _read_audio_text_tags(filepath)
        except Exception:
            meta = {}
    import html as _html
    stem_fallback = os.path.splitext(os.path.basename(filepath))[0]
    title_v = str(meta.get("title") or "").strip() or stem_fallback
    artist_v = str(meta.get("artist") or meta.get("album_artist") or "").strip()
    album_v = str(meta.get("album") or "").strip()
    raw_trk = meta.get("track_number")
    if raw_trk is None or str(raw_trk).strip() == "":
        raw_trk = meta.get("track") or ""
    t_dig = "".join(filter(str.isdigit, str(raw_trk).split("/")[0]))
    t_pos = f"{int(t_dig):02d}" if t_dig else "00"
    xml = (
        '<?xml version="1.0" encoding="utf-8" standalone="yes"?>\n'
        "<track>\n"
        f"  <title>{_html.escape(title_v, quote=False)}</title>\n"
        f"  <artist>{_html.escape(artist_v, quote=False)}</artist>\n"
        f"  <album>{_html.escape(album_v, quote=False)}</album>\n"
        f"  <trackposition>{t_pos}</trackposition>\n"
        "</track>\n"
    )
    try:
        with open(nfo_path, "w", encoding="utf-8", newline="\n") as nf:
            nf.write(xml)
        return True
    except OSError:
        return False

def reconcile_dir_sidecars(directory: str) -> dict:
    """Dédoublonne, réaffecte et purge les sidecars orphelins / .lrc vides (jamais en mode fixe ou readonly)."""
    stats = {
        "reattached": 0,
        "dups_removed": 0,
        "lrc_rescued": 0,
        "empty_lrc_removed": 0,
        "orphans_removed": 0,
        "orphan_groups_deduped": 0,
        "touched": False,
    }
    if not directory or not os.path.isdir(directory) or _is_path_readonly(directory) or _is_fixed_library_path(directory):
        return stats
    try:
        entries = sorted(os.listdir(directory))
    except OSError:
        return stats

    audio_by_nkey: dict[str, str] = {}
    audio_paths_by_stem: dict[str, str] = {}
    sidecar_groups: dict[tuple[str, str], list[str]] = {}
    for fn in entries:
        if fn.startswith("."):
            continue
        fp = os.path.join(directory, fn)
        if not os.path.isfile(fp):
            continue
        stem, ext = os.path.splitext(fn)
        el = ext.lower()
        if el in AUDIO_EXTS:
            ak = _nkey_fs(stem)
            if ak not in audio_by_nkey:
                audio_by_nkey[ak] = stem
                audio_paths_by_stem[stem] = fp
        elif el in _SIDECAR_RECONCILE_EXTS and fn.lower() not in ("album.nfo", "artist.nfo"):
            sidecar_groups.setdefault((_nkey_fs(stem), el), []).append(fp)

    def _remove_orphan_files(g_paths: list[str], ext_l: str):
        for cp in g_paths:
            if not os.path.isfile(cp):
                continue
            try:
                is_empty_lrc = ext_l == ".lrc" and (os.path.getsize(cp) == 0 or not _lrc_quick_info(cp)[0])
                os.remove(cp)
                if is_empty_lrc:
                    stats["empty_lrc_removed"] += 1
                else:
                    stats["orphans_removed"] += 1
                stats["touched"] = True
            except OSError:
                pass

    if not sidecar_groups:
        return stats

    if not audio_by_nkey:
        for (_sk, ext_l), g_paths in sorted(sidecar_groups.items()):
            _remove_orphan_files(g_paths, ext_l)
        return stats

    def _merge_to_target(candidates: list[str], target_path: str, ext_l: str, is_single_rename: bool = False):
        uniq_cands = []
        seen_abs = set()
        for cp in candidates:
            ap = os.path.abspath(cp)
            if ap not in seen_abs and os.path.isfile(cp):
                seen_abs.add(ap)
                uniq_cands.append(cp)
        if not uniq_cands:
            return
        if len(uniq_cands) == 1 and os.path.abspath(uniq_cands[0]) == os.path.abspath(target_path):
            return
        target_existed = os.path.isfile(target_path)
        target_bytes = _read_bytes_safe(target_path) if (ext_l == ".lrc" and target_existed) else None
        target_has_txt, target_synced = _lrc_quick_info(target_path) if (ext_l == ".lrc" and target_existed) else (False, False)
        winner = _pick_best_sidecar(uniq_cands, preferred_path=target_path if target_existed else None)
        winner_abs = os.path.abspath(winner)
        target_abs = os.path.abspath(target_path)
        winner_bytes = _read_bytes_safe(winner) if (ext_l == ".lrc" and target_existed and winner_abs != target_abs) else None
        winner_has_txt, winner_synced = _lrc_quick_info(winner) if (ext_l == ".lrc" and winner_abs != target_abs) else (target_has_txt, target_synced)

        for cp in uniq_cands:
            if os.path.abspath(cp) != winner_abs:
                try:
                    if os.path.exists(winner) and os.path.samefile(cp, winner):
                        continue
                    os.remove(cp)
                    stats["dups_removed"] += 1
                    stats["touched"] = True
                except OSError:
                    pass
        if winner_abs != target_abs:
            try:
                _safe_replace_path(winner, target_path)
                stats["touched"] = True
                if is_single_rename and not target_existed:
                    stats["reattached"] += 1
                if ext_l == ".lrc" and target_existed and winner_has_txt and (
                    not target_has_txt or (winner_synced and not target_synced) or (winner_bytes != target_bytes)
                ):
                    os.utime(target_path, None)
                    stats["lrc_rescued"] += 1
            except OSError:
                pass

    # Niveaux 1 & 2 : correspondance exacte ou casse / Unicode NFC-NFD
    unmatched: list[tuple[str, str, list[str]]] = []
    for (s_nk, ext_l), paths in sorted(sidecar_groups.items()):
        if s_nk in audio_by_nkey:
            a_stem = audio_by_nkey[s_nk]
            target_p = os.path.join(directory, f"{a_stem}{ext_l}")
            _merge_to_target(paths, target_p, ext_l, is_single_rename=(len(paths) == 1))
        else:
            unmatched.append((s_nk, ext_l, paths))

    if unmatched:
        # Index audio pour niveaux 3 (préfixe piste), 4 (ponctuation/typographie), 5 (tags titre / NFO)
        audio_by_stripped: dict[str, list[str]] = {}
        audio_by_loose: dict[str, list[str]] = {}
        audio_by_tag_title: dict[str, list[str]] = {}
        orphan_nfo_titles: dict[str, str] = {}

        for a_stem, a_path in audio_paths_by_stem.items():
            sk = _nkey_fs(_strip_track_prefix_text(a_stem))
            if len(sk) >= 2:
                audio_by_stripped.setdefault(sk, []).append(a_stem)
            lk = _loose_sidecar_key(a_stem)
            if len(lk) >= 3:
                audio_by_loose.setdefault(lk, []).append(a_stem)
            try:
                t_meta = _read_audio_text_tags(a_path)
                raw_t = (t_meta.get("title") or "").strip()
                raw_sub = re.sub(r"^[\(\[]\s*|\s*[\)\]]$", "", str(t_meta.get("subtitle") or "").strip()).strip()
                if raw_t:
                    tk_key = _loose_sidecar_key(f"{raw_t} ({raw_sub})" if raw_sub else raw_t)
                    if len(tk_key) >= 3 and tk_key not in _GENERIC_SIDECAR_TITLES:
                        audio_by_tag_title.setdefault(tk_key, []).append(a_stem)
            except Exception:
                pass

        for s_nk, ext_l, paths in unmatched:
            if ext_l == ".nfo":
                best_nfo = _pick_best_sidecar(paths)
                nfo_t = _nfo_extract_title(best_nfo)
                if nfo_t:
                    orphan_nfo_titles[s_nk] = nfo_t

        for s_nk, ext_l, paths in unmatched:
            rep_path = _pick_best_sidecar(paths)
            rep_stem = os.path.splitext(os.path.basename(rep_path))[0]
            matched_stem = None
            match_lvl = 0

            sk = _nkey_fs(_strip_track_prefix_text(rep_stem))
            if len(sk) >= 2 and len(audio_by_stripped.get(sk, [])) == 1:
                matched_stem = audio_by_stripped[sk][0]
                match_lvl = 3

            if not matched_stem:
                for strip_dup in (False, True):
                    lk = _loose_sidecar_key(rep_stem, strip_dup_num=strip_dup)
                    if len(lk) >= 3 and len(audio_by_loose.get(lk, [])) == 1:
                        matched_stem = audio_by_loose[lk][0]
                        match_lvl = 4
                        break

            if not matched_stem:
                hint_title = orphan_nfo_titles.get(s_nk) or ""
                for cand_txt in (rep_stem, hint_title):
                    if not cand_txt:
                        continue
                    tk = _loose_sidecar_key(cand_txt)
                    if len(tk) >= 3 and tk not in _GENERIC_SIDECAR_TITLES and len(audio_by_tag_title.get(tk, [])) == 1:
                        matched_stem = audio_by_tag_title[tk][0]
                        match_lvl = 5
                        break

            if not matched_stem:
                _remove_orphan_files(paths, ext_l)
                continue

            target_p = os.path.join(directory, f"{matched_stem}{ext_l}")
            if not os.path.isfile(target_p):
                if ext_l == ".lrc" and (os.path.getsize(rep_path) == 0 or not _lrc_quick_info(rep_path)[0]):
                    _remove_orphan_files(paths, ext_l)
                else:
                    _merge_to_target(paths, target_p, ext_l, is_single_rename=True)
            elif match_lvl in (3, 4):
                _merge_to_target([target_p] + paths, target_p, ext_l, is_single_rename=False)
            else:
                if ext_l == ".lrc":
                    tgt_has_txt, _ = _lrc_quick_info(target_p)
                    o_has_txt, _ = _lrc_quick_info(rep_path)
                    if (not tgt_has_txt) and o_has_txt:
                        _merge_to_target([target_p] + paths, target_p, ext_l, is_single_rename=False)
                        continue
                _remove_orphan_files(paths, ext_l)

    # Passe finale sur les .lrc canoniques : restaure depuis les tags embarqués si vide, sinon supprime
    for a_stem, a_path in audio_paths_by_stem.items():
        lrc_p = os.path.join(directory, f"{a_stem}.lrc")
        if not os.path.isfile(lrc_p):
            continue
        try:
            sz = os.path.getsize(lrc_p)
        except OSError:
            continue
        if sz > 256:
            continue
        if sz == 0 or not _lrc_quick_info(lrc_p)[0]:
            try:
                emb_txt = sanitize_lyrics_text(extract_embedded_lyrics(a_path) or "")
            except Exception:
                emb_txt = ""
            if emb_txt:
                if write_lrc_file(a_path, emb_txt):
                    stats["lrc_rescued"] += 1
                    stats["touched"] = True
            else:
                try:
                    os.remove(lrc_p)
                    stats["empty_lrc_removed"] += 1
                    stats["touched"] = True
                except OSError:
                    pass

    return stats

def reconcile_library_sidecars(base_dir: str) -> dict:
    """Parcourt une bibliothèque (non fixe / non RO) et réconcilie/purge ses sidecars."""
    total = {
        "reattached": 0,
        "dups_removed": 0,
        "lrc_rescued": 0,
        "empty_lrc_removed": 0,
        "orphans_removed": 0,
        "orphan_groups_deduped": 0,
        "touched_dirs": set(),
    }
    if not base_dir or not os.path.isdir(base_dir) or _is_path_readonly(base_dir) or _is_fixed_library_path(base_dir):
        return total
    for root, dirs, _files in os.walk(base_dir):
        dirs[:] = [d for d in sorted(dirs) if not d.startswith(".")]
        res = reconcile_dir_sidecars(root)
        if res["touched"]:
            total["touched_dirs"].add(root)
        total["reattached"] += res["reattached"]
        total["dups_removed"] += res["dups_removed"]
        total["lrc_rescued"] += res["lrc_rescued"]
        total["empty_lrc_removed"] += res.get("empty_lrc_removed", 0)
        total["orphans_removed"] += res.get("orphans_removed", 0)
        total["orphan_groups_deduped"] += res.get("orphan_groups_deduped", 0)
    return total

def organize_track_file(filepath: str, base_music_dir: str, force_title_case: bool = False, keep_largest_on_conflict: bool = False, preloaded_tags: dict | None = None, write_nfo: bool = True) -> str:
    if _is_path_readonly(filepath) or _is_path_readonly(base_music_dir) or _is_fixed_library_path(filepath) or _is_fixed_library_path(base_music_dir):
        return filepath
    if not os.path.exists(filepath):
        return filepath
    tags = preloaded_tags if preloaded_tags is not None else _read_audio_text_tags(filepath)
    raw_artist = normalize_artist_name(tags.get("album_artist") or tags.get("artist") or "") or "Artiste Inconnu"
    raw_album = normalize_album_name(tags.get("album") or "") or "Album Inconnu"
    raw_title = _ZERO_TRACK_PREFIX_RE.sub("", tags.get("title") or "").strip()
    if force_title_case:
        raw_artist, raw_album, raw_title = to_title_case(raw_artist), to_title_case(raw_album), to_title_case(raw_title)
    artist = clean_filename(raw_artist) or "Artiste Inconnu"
    album = clean_filename(raw_album) or "Album Inconnu"
    title = clean_filename(raw_title)
    raw_subtitle = re.sub(r"^[\(\[]\s*|\s*[\)\]]$", "", str(tags.get("subtitle") or "").strip()).strip()
    subtitle_fn = clean_filename(raw_subtitle) if raw_subtitle else ""
    t_dig = "".join(filter(str.isdigit, str(tags.get("track") or "").split("/")[0]))
    t_num = int(t_dig) if t_dig else 0
    t_fmt = f"{t_num:02d}" if t_num > 0 else ""
    d_dig = "".join(filter(str.isdigit, str(tags.get("disc") or "").split("/")[0]))
    has_real_multi = bool(tags.get("multi_disc")) and album_dir_has_multiple_discs(os.path.dirname(filepath))
    if t_fmt and d_dig and int(d_dig) > 0 and has_real_multi:
        t_fmt = f"{int(d_dig)}-{t_fmt}"
    old_dir = os.path.dirname(filepath)
    old_stem, ext = os.path.splitext(os.path.basename(filepath))
    ext_low = ext.lower()
    if not title:
        b_stem = strip_duplicate_suffix(old_stem) or old_stem
        if t_num <= 0:
            b_stem = _ZERO_TRACK_PREFIX_RE.sub("", b_stem).strip() or b_stem
        new_stem = clean_filename(to_title_case(b_stem)) if force_title_case else clean_filename(b_stem)
    else:
        display_title = (
            f"{title} ({subtitle_fn})"
            if (subtitle_fn and not title.lower().endswith(f"({subtitle_fn.lower()})"))
            else title
        )
        new_stem = f"{t_fmt} - {display_title}" if t_fmt else display_title
    target_dir = _resolve_ci_album_dir(base_music_dir, artist, album, create=True)
    target_path = os.path.join(target_dir, f"{new_stem}{ext_low}")
    if os.path.abspath(filepath) != os.path.abspath(target_path):
        if os.path.exists(target_path):
            if os.path.samefile(filepath, target_path):
                tmp_p = f"{filepath}.case_tmp"
                shutil.move(filepath, tmp_p)
                shutil.move(tmp_p, target_path)
            elif keep_largest_on_conflict:
                os.remove(target_path) if os.path.getsize(filepath) > os.path.getsize(target_path) else os.remove(filepath)
                shutil.move(filepath, target_path) if os.path.exists(filepath) else None
            else:
                cnt = 2
                while os.path.exists(target_path):
                    target_path = os.path.join(target_dir, f"{new_stem} ({cnt}){ext_low}")
                    cnt += 1
                shutil.move(filepath, target_path)
        else:
            shutil.move(filepath, target_path)
    else:
        target_path = filepath
    _move_companion_sidecars(old_dir, old_stem, target_dir, os.path.splitext(os.path.basename(target_path))[0])
    if os.path.abspath(old_dir) != os.path.abspath(target_dir) and os.path.isdir(old_dir):
        rem_audio = [f for f in os.listdir(old_dir) if f.lower().endswith(AUDIO_EXTS)]
        for fn in list(os.listdir(old_dir)):
            if fn.lower() in (*COVER_FILENAMES, *JELLYFIN_EXTRA_ARTWORK, "album.nfo"):
                sa, da = os.path.join(old_dir, fn), os.path.join(target_dir, fn)
                if os.path.isfile(sa) and not rem_audio:
                    os.remove(sa) if os.path.exists(da) else shutil.move(sa, da)
        cur, base_abs = old_dir, os.path.abspath(base_music_dir)
        while os.path.isdir(cur) and os.path.abspath(cur) != base_abs:
            ents = os.listdir(cur)
            if not any(os.path.isfile(os.path.join(cur, e)) and e.lower().endswith(AUDIO_EXTS) for e in ents) and not any(os.path.isdir(os.path.join(cur, e)) for e in ents):
                for lo in ents:
                    lp = os.path.join(cur, lo)
                    os.remove(lp) if (os.path.isfile(lp) or os.path.islink(lp)) else None
                os.rmdir(cur)
                cur = os.path.dirname(cur)
            else:
                break
    if write_nfo:
        r_art = normalize_artist_name(tags.get("album_artist") or tags.get("artist") or "")
        n_art = to_title_case(r_art) if force_title_case else r_art
        merge_jellyfin_nfo(target_dir, {"album": normalize_album_name(tags.get("album") or ""), "album_artist": n_art, "artist": n_art, "year": normalize_year(tags.get("year") or ""), "genre": normalize_genre(tags.get("genre") or "")})
    return target_path
def merge_jellyfin_nfo(target_dir: str, tags: dict, authoritative: bool = False):
    """Lit l'existant album.nfo s'il existe et met à jour les métadonnées depuis les tags audio."""
    if not target_dir or not os.path.isdir(target_dir) or _is_path_readonly(target_dir) or _is_fixed_library_path(target_dir):
        return
    nfo_path = os.path.join(target_dir, "album.nfo")

    if os.path.exists(nfo_path):
        try:
            tree = ET.parse(nfo_path)
            root = tree.getroot()
        except Exception:
            root = ET.Element("album")
            tree = ET.ElementTree(root)
    else:
        root = ET.Element("album")
        tree = ET.ElementTree(root)

    def set_xml_tag(tag_name: str, value: str):
        if not value:
            return
        el = root.find(tag_name)
        if el is None:
            el = ET.SubElement(root, tag_name)
        el.text = value

    def remove_xml_tag(tag_name: str):
        el = root.find(tag_name)
        if el is not None:
            root.remove(el)

    clean_album_nfo = normalize_album_name(tags.get("album") or "")
    if clean_album_nfo:
        set_xml_tag("title", clean_album_nfo)
    elif authoritative:
        remove_xml_tag("title")
    elif "album" in tags:
        existing_title = root.find("title")
        if existing_title is not None and not normalize_album_name(existing_title.text or ""):
            root.remove(existing_title)

    clean_artist_nfo = normalize_artist_name(tags.get("album_artist") or tags.get("artist") or "")
    if clean_artist_nfo:
        set_xml_tag("artist", clean_artist_nfo)
        if root.find("albumartist") is not None:
            set_xml_tag("albumartist", clean_artist_nfo)
    elif authoritative:
        remove_xml_tag("artist")
        remove_xml_tag("albumartist")

    explicit_clear = bool(tags.get("_explicit_clear"))
    clean_year_nfo = normalize_year(tags.get("year") or "")
    if clean_year_nfo:
        set_xml_tag("year", clean_year_nfo)
    elif explicit_clear and "year" in tags:
        remove_xml_tag("year")
    else:
        existing_year = root.find("year")
        if existing_year is not None and not normalize_year(existing_year.text or ""):
            root.remove(existing_year)

    genres_list_nfo = split_and_normalize_genres(tags.get("genre") or "")
    if genres_list_nfo:
        for old_g in list(root.findall("genre")):
            root.remove(old_g)
        for g_item in genres_list_nfo:
            g_el = ET.SubElement(root, "genre")
            g_el.text = g_item
    elif explicit_clear and "genre" in tags:
        for old_g in list(root.findall("genre")):
            root.remove(old_g)
    else:
        for old_g in list(root.findall("genre")):
            if not normalize_genre(old_g.text or ""):
                root.remove(old_g)

    if clean_album_nfo:
        sort_alb = compute_sort_name(clean_album_nfo)
        if sort_alb:
            set_xml_tag("sorttitle", sort_alb)
    elif authoritative:
        remove_xml_tag("sorttitle")

    if tags.get("compilation"):
        set_xml_tag("compilation", "true")
    elif authoritative and "compilation" in tags:
        remove_xml_tag("compilation")

    for mb_src, xml_key in (
        ("mb_album_id", "musicbrainzalbumid"),
        ("mb_release_group_id", "musicbrainzreleasegroupid"),
        ("mb_album_artist_id", "musicbrainzalbumartistid"),
    ):
        if mb_src in tags and tags[mb_src] is not None:
            mb_v = normalize_mbid(tags[mb_src])
            if mb_v:
                set_xml_tag(xml_key, mb_v)
            elif tags[mb_src] == "":
                remove_xml_tag(xml_key)

    if "rating" in tags and tags["rating"] is not None:
        raw_r = str(tags["rating"]).strip().replace(",", ".")
        if raw_r == "":
            remove_xml_tag("rating")
        else:
            try:
                r_f = round(max(0.0, min(10.0, float(raw_r))), 1)
                set_xml_tag("rating", f"{r_f:g}")
            except ValueError:
                pass

    if "review" in tags and tags["review"] is not None:
        clean_rev = str(tags["review"]).strip()
        if clean_rev:
            set_xml_tag("review", clean_rev)
            set_xml_tag("outline", clean_rev[:280])
        else:
            remove_xml_tag("review")
            remove_xml_tag("outline")

    ET.indent(tree, space="  ")
    xml_bytes = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    if os.path.exists(nfo_path):
        try:
            with open(nfo_path, "rb") as existing_f:
                if existing_f.read() == xml_bytes:
                    return
        except OSError:
            pass
    with open(nfo_path, "wb") as out_f:
        out_f.write(xml_bytes)


_SORT_ARTICLE_RE = re.compile(r"^(?:(the|a|an|le|la|les)\s+|(l['’])\s*)(.+)$", re.IGNORECASE)
_FEAT_SPLIT_RE = re.compile(r"\s+(?:feat\.?|ft\.?|featuring)\s+", re.IGNORECASE)
_FEAT_IN_TITLE_RE = re.compile(r"[\(\[]\s*(?:feat\.?|ft\.?|featuring)\s+([^\)\]]+)[\)\]]", re.IGNORECASE)
_DISC_FOLDER_RE = re.compile(r"^(?:cd|disc|disk|disque)\s*0*(\d{1,2})\b", re.IGNORECASE)
_SPAM_COMMENT_RE = re.compile(
    r"(?:https?://|www\.|\b(?:downloaded\s+from|ripped\s+by|ytmp3|y2mate|savefrom|mp3juices|myfreemp3|freemp3|torrents?)\b)",
    re.IGNORECASE,
)


def _strip_accents_sort(text: str) -> str:
    if not text:
        return ""
    s = text.replace("œ", "oe").replace("Œ", "OE").replace("æ", "ae").replace("Æ", "AE")
    norm = unicodedata.normalize("NFKD", s)
    return "".join(ch for ch in norm if not unicodedata.combining(ch))


def compute_sort_name(text: str) -> str:
    """Génère un nom de tri sans article initial (ex: 'The Beatles' -> 'Beatles, The') ni accents."""
    clean = " ".join((text or "").split()).strip()
    if not clean:
        return ""
    m = _SORT_ARTICLE_RE.match(clean)
    if m:
        art = (m.group(1) or m.group(2) or "").strip()
        rest = (m.group(3) or "").strip()
        if rest:
            clean = f"{rest}, {art}"
    return _strip_accents_sort(clean).strip()


def split_and_normalize_artists(artist: str, title: str = "") -> tuple[str, list[str]]:
    """Normalise 'ft./featuring' en 'feat.' et extrait la liste individuelle des artistes pour Jellyfin."""
    raw_art = normalize_artist_name(artist or "")
    artists_out: list[str] = []

    def _push(name: str):
        c = normalize_artist_name(name)
        if c and c.lower() not in {x.lower() for x in artists_out}:
            artists_out.append(c)

    norm_display = raw_art
    if raw_art:
        parts = _FEAT_SPLIT_RE.split(raw_art, maxsplit=1)
        main_part = parts[0].strip()
        for sub_main in re.split(r"\s*(?:;|\s/\s)\s*", main_part):
            _push(sub_main)
        if len(parts) > 1:
            feat_raw = parts[1].strip()
            for sub_feat in re.split(r"\s*(?:,|&|;|\s/\s|\band\b|\bet\b)\s*", feat_raw, flags=re.IGNORECASE):
                _push(sub_feat)
            norm_display = f"{main_part} feat. {feat_raw}"
        elif re.search(r"(?:;|\s/\s)", main_part):
            norm_display = main_part

    if title:
        for m in _FEAT_IN_TITLE_RE.finditer(title):
            feat_t = (m.group(1) or "").strip()
            for sub_feat in re.split(r"\s*(?:,|&|;|\s/\s|\band\b|\bet\b)\s*", feat_t, flags=re.IGNORECASE):
                _push(sub_feat)

    return norm_display, artists_out


def album_dir_has_multiple_discs(album_dir: str) -> bool:
    if not album_dir or not os.path.isdir(album_dir):
        return False
    if _DISC_FOLDER_RE.match(os.path.basename(album_dir)):
        return True
    discs_found: set[int] = set()
    try:
        entries = os.listdir(album_dir)
    except OSError:
        return False
    for fn in entries:
        sub = os.path.join(album_dir, fn)
        if os.path.isdir(sub) and _DISC_FOLDER_RE.match(fn):
            return True
        if os.path.splitext(fn)[1].lower() not in AUDIO_EXTS:
            continue
        m_pref = re.match(r"^([1-9])-\d{2}\s*-", fn)
        if m_pref:
            discs_found.add(int(m_pref.group(1)))
        try:
            t = _read_audio_text_tags(sub)
            d_raw = "".join(filter(str.isdigit, str(t.get("disc") or "").split("/")[0]))
            if d_raw and int(d_raw) > 0:
                discs_found.add(int(d_raw))
        except Exception:
            pass
        if len(discs_found) >= 2:
            return True
    return False


def detect_disc_and_track(filepath: str, cur_track: str, cur_disc: str = "") -> tuple[str, str, bool]:
    """Déduit (disc_number, track_number, is_multi_disc) depuis le dossier CD1/Disc 2 ou les pistes 101/201."""
    raw_disc_str = str(cur_disc or "").strip()
    disc_parts = raw_disc_str.split("/")
    disc_digits = "".join(filter(str.isdigit, disc_parts[0])) if disc_parts else ""
    total_disc_digits = "".join(filter(str.isdigit, disc_parts[1])) if len(disc_parts) > 1 else ""

    eff_disc = str(int(disc_digits)) if (disc_digits and int(disc_digits) > 0) else ""
    parent_dir = os.path.dirname(filepath) if filepath else ""
    parent_name = os.path.basename(parent_dir)
    m_dir = _DISC_FOLDER_RE.match(parent_name)
    is_multi = bool(m_dir or (parent_dir and album_dir_has_multiple_discs(parent_dir)))
    if m_dir:
        folder_disc = str(int(m_dir.group(1)))
        if not eff_disc:
            eff_disc = folder_disc
    elif not is_multi and eff_disc and int(eff_disc) > 1:
        eff_disc = ""

    tr_digits = "".join(filter(str.isdigit, str(cur_track or "").split("/")[0]))
    eff_track = str(int(tr_digits)) if (tr_digits and int(tr_digits) > 0) else ""

    if not eff_disc and tr_digits and len(tr_digits) == 3:
        n_val = int(tr_digits)
        d_cand, t_cand = n_val // 100, n_val % 100
        if 1 <= d_cand <= 9 and 1 <= t_cand <= 99:
            eff_disc = str(d_cand)
            eff_track = str(t_cand)
            is_multi = True

    return eff_disc, eff_track, is_multi


def enrich_jellyfin_tags(filepath: str, force_compilation: bool | None = None) -> dict:
    """
    Prépare automatiquement les tags avancés Jellyfin (tri, discnumber, compilation,
    multi-artistes ARTISTS/feat., nettoyage des commentaires promotionnels) de façon idempotente.
    """
    info_out = {"changed": False, "disc": "", "multi_disc": False}
    if not filepath or not os.path.isfile(filepath):
        return info_out
    ext = filepath.lower().split(".")[-1]

    try:
        if ext == "mp3":
            audio = MP3(filepath, ID3=ID3)
            if audio.tags is None:
                audio.add_tags()
            tags = audio.tags
            changed = False

            def _id3_first(frame_id: str) -> str:
                fr = tags.get(frame_id)
                if fr and getattr(fr, "text", None):
                    return str(fr.text[0] or "").strip()
                return ""

            cur_art = _id3_first("TPE1")
            cur_aa = _id3_first("TPE2")
            cur_alb = _id3_first("TALB")
            cur_tit = _id3_first("TIT2")
            cur_trk = _id3_first("TRCK")
            cur_dsc = _id3_first("TPOS")

            norm_art, art_list = split_and_normalize_artists(cur_art, cur_tit)
            eff_aa = normalize_artist_name(cur_aa) or (art_list[0] if len(art_list) > 1 else "")
            eff_dsc, eff_trk, is_multi = detect_disc_and_track(filepath, cur_trk, cur_dsc)
            info_out["disc"] = eff_dsc
            info_out["multi_disc"] = is_multi

            easy_updates = {}
            if norm_art and norm_art != cur_art:
                easy_updates["artist"] = norm_art
            if eff_aa and not cur_aa:
                easy_updates["albumartist"] = eff_aa
            if eff_trk and eff_trk != "".join(filter(str.isdigit, cur_trk.split("/")[0])):
                easy_updates["tracknumber"] = eff_trk
            if easy_updates:
                try:
                    ez = EasyID3(filepath)
                except ID3NoHeaderError:
                    audio.save(v2_version=3)
                    ez = EasyID3(filepath)
                for k, v in easy_updates.items():
                    ez[k] = v
                ez.save(v2_version=3)
                audio = MP3(filepath, ID3=ID3)
                tags = audio.tags
                changed = True

            if eff_dsc and _id3_first("TPOS").split("/")[0].strip() != eff_dsc:
                tags.delall("TPOS")
                tags.add(TPOS(encoding=3, text=eff_dsc))
                changed = True

            sort_art = compute_sort_name(art_list[0] if art_list else norm_art)
            sort_aa = compute_sort_name(eff_aa or cur_aa or (art_list[0] if art_list else norm_art))
            sort_alb = compute_sort_name(normalize_album_name(cur_alb))

            if sort_art and _id3_first("TSOP") != sort_art:
                tags.delall("TSOP")
                tags.add(TSOP(encoding=3, text=sort_art))
                changed = True
            if sort_aa and _id3_first("TSO2") != sort_aa:
                tags.delall("TSO2")
                tags.add(TSO2(encoding=3, text=sort_aa))
                changed = True
            if sort_alb and _id3_first("TSOA") != sort_alb:
                tags.delall("TSOA")
                tags.add(TSOA(encoding=3, text=sort_alb))
                changed = True

            if len(art_list) > 1:
                existing_txxx_art = []
                for tx in tags.getall("TXXX"):
                    if (getattr(tx, "desc", "") or "").strip().upper() == "ARTISTS":
                        existing_txxx_art = [str(x) for x in (tx.text or [])]
                        break
                if existing_txxx_art != art_list:
                    for d_name in ("ARTISTS", "artists"):
                        tags.delall(f"TXXX:{d_name}")
                    tags.add(TXXX(encoding=3, desc="ARTISTS", text=art_list))
                    changed = True

            aa_check = (eff_aa or cur_aa).strip().lower()
            is_comp = force_compilation if force_compilation is not None else (aa_check in COMPILATION_ARTISTS)
            if is_comp and _id3_first("TCMP") != "1":
                tags.delall("TCMP")
                tags.add(TCMP(encoding=3, text="1"))
                changed = True

            for comm in list(tags.getall("COMM")):
                joined_c = " ".join(str(x) for x in (getattr(comm, "text", None) or []))
                if _SPAM_COMMENT_RE.search(joined_c) or _SPAM_COMMENT_RE.search(getattr(comm, "desc", "") or ""):
                    tags.delall(comm.HashKey)
                    changed = True
            for frame_prefix in ("WXXX", "PRIV"):
                if tags.getall(frame_prefix):
                    tags.delall(frame_prefix)
                    changed = True

            if changed:
                audio.save(v2_version=3)
                info_out["changed"] = True

        elif ext in ("flac", "ogg"):
            audio = FLAC(filepath) if ext == "flac" else OggVorbis(filepath)
            changed = False

            def _v_first(k: str) -> str:
                vals = audio.get(k)
                return str(vals[0] or "").strip() if vals else ""

            cur_art = _v_first("artist")
            cur_aa = _v_first("albumartist")
            cur_alb = _v_first("album")
            cur_tit = _v_first("title")
            cur_trk = _v_first("tracknumber")
            cur_dsc = _v_first("discnumber")

            norm_art, art_list = split_and_normalize_artists(cur_art, cur_tit)
            eff_aa = normalize_artist_name(cur_aa) or (art_list[0] if len(art_list) > 1 else "")
            eff_dsc, eff_trk, is_multi = detect_disc_and_track(filepath, cur_trk, cur_dsc)
            info_out["disc"] = eff_dsc
            info_out["multi_disc"] = is_multi

            if norm_art and norm_art != cur_art:
                audio["artist"] = [norm_art]
                changed = True
            if eff_aa and not cur_aa:
                audio["albumartist"] = [eff_aa]
                changed = True
            if eff_trk and eff_trk != "".join(filter(str.isdigit, cur_trk.split("/")[0])):
                audio["tracknumber"] = [eff_trk]
                changed = True
            if eff_dsc and cur_dsc.split("/")[0].strip() != eff_dsc:
                audio["discnumber"] = [eff_dsc]
                changed = True
            elif not eff_dsc and not is_multi and cur_dsc:
                d0 = "".join(filter(str.isdigit, cur_dsc.split("/")[0]))
                if d0 and int(d0) > 1 and "discnumber" in audio:
                    del audio["discnumber"]
                    changed = True
            if len(art_list) > 1 and list(audio.get("artists") or []) != art_list:
                audio["artists"] = art_list
                changed = True

            sort_art = compute_sort_name(art_list[0] if art_list else norm_art)
            sort_aa = compute_sort_name(eff_aa or cur_aa or (art_list[0] if art_list else norm_art))
            sort_alb = compute_sort_name(normalize_album_name(cur_alb))
            for k_sort, v_sort in (("artistsort", sort_art), ("albumartistsort", sort_aa), ("albumsort", sort_alb)):
                if v_sort and _v_first(k_sort) != v_sort:
                    audio[k_sort] = [v_sort]
                    changed = True

            aa_check = (eff_aa or cur_aa).strip().lower()
            is_comp = force_compilation if force_compilation is not None else (aa_check in COMPILATION_ARTISTS)
            if is_comp and _v_first("compilation") != "1":
                audio["compilation"] = ["1"]
                changed = True

            for c_key in ("comment", "description"):
                if c_key in audio:
                    kept = [v for v in audio[c_key] if not _SPAM_COMMENT_RE.search(str(v))]
                    if len(kept) != len(audio[c_key]):
                        if kept:
                            audio[c_key] = kept
                        else:
                            del audio[c_key]
                        changed = True

            if changed:
                audio.save()
                info_out["changed"] = True

        elif ext in ("m4a", "mp4"):
            audio = MP4(filepath)
            if audio.tags is None:
                audio.add_tags()
            tags = audio.tags
            changed = False

            def _m_first(atom: str) -> str:
                vals = tags.get(atom)
                return str(vals[0] or "").strip() if vals else ""

            cur_art = _m_first("\xa9ART")
            cur_aa = _m_first("aART")
            cur_alb = _m_first("\xa9alb")
            cur_tit = _m_first("\xa9nam")
            trkn_tuple = (tags.get("trkn") or [(0, 0)])[0]
            disk_tuple = (tags.get("disk") or [(0, 0)])[0]
            cur_trk = str(trkn_tuple[0]) if isinstance(trkn_tuple, (list, tuple)) and trkn_tuple[0] else ""
            cur_dsc = f"{disk_tuple[0]}/{disk_tuple[1]}" if isinstance(disk_tuple, (list, tuple)) and disk_tuple[0] else ""

            norm_art, art_list = split_and_normalize_artists(cur_art, cur_tit)
            eff_aa = normalize_artist_name(cur_aa) or (art_list[0] if len(art_list) > 1 else "")
            eff_dsc, eff_trk, is_multi = detect_disc_and_track(filepath, cur_trk, cur_dsc)
            info_out["disc"] = eff_dsc
            info_out["multi_disc"] = is_multi

            if norm_art and norm_art != cur_art:
                tags["\xa9ART"] = [norm_art]
                changed = True
            if eff_aa and not cur_aa:
                tags["aART"] = [eff_aa]
                changed = True
            if eff_trk and eff_trk != cur_trk:
                tot_t = trkn_tuple[1] if isinstance(trkn_tuple, (list, tuple)) and len(trkn_tuple) > 1 else 0
                tags["trkn"] = [(int(eff_trk), int(tot_t or 0))]
                changed = True
            if eff_dsc and (not isinstance(disk_tuple, (list, tuple)) or str(disk_tuple[0] or "") != eff_dsc):
                tot_d = disk_tuple[1] if isinstance(disk_tuple, (list, tuple)) and len(disk_tuple) > 1 else 0
                tags["disk"] = [(int(eff_dsc), int(tot_d or 0))]
                changed = True

            if len(art_list) > 1:
                encoded_arts = [MP4FreeForm(a.encode("utf-8")) for a in art_list]
                existing_arts = [bytes(x).decode("utf-8", errors="ignore") for x in (tags.get("----:com.apple.iTunes:ARTISTS") or [])]
                if existing_arts != art_list:
                    tags["----:com.apple.iTunes:ARTISTS"] = encoded_arts
                    changed = True

            sort_art = compute_sort_name(art_list[0] if art_list else norm_art)
            sort_aa = compute_sort_name(eff_aa or cur_aa or (art_list[0] if art_list else norm_art))
            sort_alb = compute_sort_name(normalize_album_name(cur_alb))
            for atom_s, val_s in (("soar", sort_art), ("soaa", sort_aa), ("soal", sort_alb)):
                if val_s and _m_first(atom_s) != val_s:
                    tags[atom_s] = [val_s]
                    changed = True

            aa_check = (eff_aa or cur_aa).strip().lower()
            is_comp = force_compilation if force_compilation is not None else (aa_check in COMPILATION_ARTISTS)
            if is_comp and not bool(tags.get("cpil")):
                tags["cpil"] = True
                changed = True

            if "\xa9cmt" in tags:
                kept = [v for v in tags["\xa9cmt"] if not _SPAM_COMMENT_RE.search(str(v))]
                if len(kept) != len(tags["\xa9cmt"]):
                    if kept:
                        tags["\xa9cmt"] = kept
                    else:
                        del tags["\xa9cmt"]
                    changed = True

            if changed:
                audio.save()
                info_out["changed"] = True
    except Exception as e:
        print(f"[Enrich] Erreur enrichissement tags ({filepath}): {e}", flush=True)

    return info_out


def read_album_nfo_editorial(album_dir: str | None) -> dict:
    """Lit toutes les métadonnées utiles (note, critique, année, genres, UUID MusicBrainz) d'un album.nfo Jellyfin."""
    out = {
        "album": "",
        "album_artist": "",
        "year": "",
        "genre": "",
        "rating": "",
        "review": "",
        "compilation": False,
        "mb_album_id": "",
        "mb_release_group_id": "",
        "mb_album_artist_id": "",
    }
    if not album_dir or not os.path.isdir(album_dir) or _is_fixed_library_path(album_dir):
        return out
    nfo_path = os.path.join(album_dir, "album.nfo")
    if not os.path.isfile(nfo_path):
        return out
    try:
        root = ET.parse(nfo_path).getroot()
        t_el = root.find("title")
        if t_el is not None:
            out["album"] = normalize_album_name(t_el.text or "")
        aa_el = root.find("albumartist") or root.find("artist")
        if aa_el is not None:
            out["album_artist"] = normalize_artist_name(aa_el.text or "")
        y_el = root.find("year")
        if y_el is not None and normalize_year(y_el.text or ""):
            out["year"] = normalize_year(y_el.text or "")
        else:
            prem_el = root.find("premiered") or root.find("releasedate")
            if prem_el is not None and prem_el.text:
                out["year"] = normalize_year(prem_el.text.strip()[:4])
        nfo_genres = [g.text for g in root.findall("genre") if g is not None and (g.text or "").strip()]
        if nfo_genres:
            out["genre"] = normalize_genre(nfo_genres)
        comp_el = root.find("compilation")
        if comp_el is not None and (comp_el.text or "").strip().lower() in ("true", "1", "yes"):
            out["compilation"] = True
        r_el = root.find("rating")
        if r_el is not None and (r_el.text or "").strip():
            out["rating"] = (r_el.text or "").strip()
        rev_el = root.find("review")
        if rev_el is None or not (rev_el.text or "").strip():
            rev_el = root.find("outline")
        if rev_el is None or not (rev_el.text or "").strip():
            rev_el = root.find("plot")
        if rev_el is not None and (rev_el.text or "").strip():
            out["review"] = (rev_el.text or "").strip()
        for tag_n, dst_k in (
            ("musicbrainzalbumid", "mb_album_id"),
            ("musicbrainzreleasegroupid", "mb_release_group_id"),
            ("musicbrainzalbumartistid", "mb_album_artist_id"),
        ):
            el = root.find(tag_n)
            if el is not None and normalize_mbid(el.text):
                out[dst_k] = normalize_mbid(el.text)
    except Exception:
        pass
    return out


def read_artist_nfo_metadata(artist_dir: str | None) -> dict:
    """Lit le nom et le musicbrainzartistid d'un artist.nfo existant créé par Jellyfin."""
    out = {"artist": "", "mb_artist_id": ""}
    if not artist_dir or not os.path.isdir(artist_dir) or _is_fixed_library_path(artist_dir):
        return out
    nfo_path = os.path.join(artist_dir, "artist.nfo")
    if not os.path.isfile(nfo_path):
        return out
    try:
        root = ET.parse(nfo_path).getroot()
        t_el = root.find("title")
        if t_el is not None:
            out["artist"] = normalize_artist_name(t_el.text or "")
        mb_el = root.find("musicbrainzartistid")
        if mb_el is not None:
            out["mb_artist_id"] = normalize_mbid(mb_el.text)
    except Exception:
        pass
    return out


def search_album_editorial_info(artist: str = "", album: str = "") -> list[dict]:
    """Recherche la description / critique et la note publique d'un album sur Wikipedia FR/EN et MusicBrainz."""
    clean_alb = normalize_album_name(album or "")
    clean_art = normalize_artist_name(artist or "")
    if not clean_alb:
        return []
    candidates: list[dict] = []
    seen_texts: set[str] = set()

    # 1. MusicBrainz Release-Group -> note communautaire (/10) + lien Wikipedia exact
    mb_rating = ""
    wiki_titles_by_lang: dict[str, str] = {}
    try:
        q_parts = [f'releasegroup:"{clean_alb}"']
        if clean_art and clean_art.lower() not in COMPILATION_ARTISTS:
            q_parts.append(f'artist:"{clean_art}"')
        r_rg = requests.get(
            "https://musicbrainz.org/ws/2/release-group/",
            params={"query": " AND ".join(q_parts), "fmt": "json", "limit": 3},
            headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
            timeout=6,
        )
        if r_rg.status_code == 200:
            rgs = r_rg.json().get("release-groups") or []
            if rgs:
                rg_id = rgs[0].get("id")
                if rg_id:
                    det = requests.get(
                        f"https://musicbrainz.org/ws/2/release-group/{rg_id}",
                        params={"inc": "ratings+url-rels", "fmt": "json"},
                        headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
                        timeout=6,
                    )
                    if det.status_code == 200:
                        d_json = det.json() or {}
                        val_5 = (d_json.get("rating") or {}).get("value")
                        if val_5 is not None:
                            mb_rating = f"{round(float(val_5) * 2.0, 1):g}"
                        for rel in d_json.get("relations") or []:
                            u = ((rel.get("url") or {}).get("resource") or "").strip()
                            for lg in ("fr", "en"):
                                marker = f"{lg}.wikipedia.org/wiki/"
                                if marker in u:
                                    wiki_titles_by_lang[lg] = u.split(marker, 1)[1]
    except Exception:
        pass

    # 2. Wikipedia FR puis EN (recherche ciblée album + artiste)
    for lang in ("fr", "en"):
        titles_to_try = []
        if lang in wiki_titles_by_lang:
            titles_to_try.append(requests.utils.unquote(wiki_titles_by_lang[lang]))
        try:
            q_wiki = f'"{clean_alb}" {clean_art}'.strip()
            sr = requests.get(
                f"https://{lang}.wikipedia.org/w/api.php",
                params={"action": "query", "list": "search", "srsearch": q_wiki, "srlimit": 3, "format": "json"},
                headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
                timeout=5,
            )
            if sr.status_code == 200:
                for hit in ((sr.json().get("query") or {}).get("search") or []):
                    t_hit = (hit.get("title") or "").strip()
                    if t_hit and t_hit not in titles_to_try:
                        titles_to_try.append(t_hit)
        except Exception:
            pass

        for w_title in titles_to_try[:2]:
            try:
                sum_r = requests.get(
                    f"https://{lang}.wikipedia.org/api/rest_v1/page/summary/{requests.utils.quote(w_title.replace(' ', '_'))}",
                    headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
                    timeout=5,
                )
                if sum_r.status_code != 200:
                    continue
                s_data = sum_r.json() or {}
                if s_data.get("type") != "standard":
                    continue
                extract = (s_data.get("extract") or "").strip()
                if len(extract) < 60:
                    continue
                low_ext = (extract + " " + (s_data.get("description") or "")).lower()
                if clean_alb.lower()[:6] not in low_ext and "album" not in low_ext and "bande originale" not in low_ext and "soundtrack" not in low_ext and "ep" not in low_ext:
                    continue
                sig = extract[:80].lower()
                if sig in seen_texts:
                    continue
                seen_texts.add(sig)
                candidates.append({
                    "provider": f"Wikipedia {lang.upper()}",
                    "title": s_data.get("title") or w_title,
                    "rating": mb_rating,
                    "review": extract,
                })
            except Exception:
                continue

    if mb_rating and not candidates:
        candidates.append({
            "provider": "MusicBrainz",
            "title": clean_alb,
            "rating": mb_rating,
            "review": "",
        })
    return candidates


def merge_jellyfin_artist_nfo(artist_dir: str | None, artist_name: str, mb_artist_id: str = ""):
    """Crée ou met à jour artist.nfo (title + sortname + musicbrainzartistid si unanime)."""
    clean_name = normalize_artist_name(artist_name or "")
    if not artist_dir or not os.path.isdir(artist_dir) or not clean_name or _is_path_readonly(artist_dir) or _is_fixed_library_path(artist_dir):
        return
    if clean_name.lower() in COMPILATION_ARTISTS:
        return

    nfo_path = os.path.join(artist_dir, "artist.nfo")
    if os.path.exists(nfo_path):
        try:
            tree = ET.parse(nfo_path)
            root = tree.getroot()
        except Exception:
            root = ET.Element("artist")
            tree = ET.ElementTree(root)
    else:
        root = ET.Element("artist")
        tree = ET.ElementTree(root)

    def _set(tag_name: str, val: str):
        if not val:
            return
        el = root.find(tag_name)
        if el is None:
            el = ET.SubElement(root, tag_name)
        el.text = val

    _set("title", clean_name)
    sort_n = compute_sort_name(clean_name)
    if sort_n:
        _set("sortname", sort_n)
    clean_mb_art = normalize_mbid(mb_artist_id)
    if clean_mb_art:
        _set("musicbrainzartistid", clean_mb_art)

    ET.indent(tree, space="  ")
    xml_bytes = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    if os.path.exists(nfo_path):
        try:
            with open(nfo_path, "rb") as f:
                if f.read() == xml_bytes:
                    return
        except OSError:
            pass
    try:
        with open(nfo_path, "wb") as f:
            f.write(xml_bytes)
    except OSError:
        pass

COMPILATION_SCORE_DIVISOR = 2.5

COMPILATION_ARTISTS = {
    "various artists",
    "multi-artistes",
    "multi artistes",
    "artistes divers",
    "varios artistas",
    "diversi artisti",
    "verschiedene interpreten",
    "compilation",
}

COMPILATION_TITLE_RE = re.compile(
    r"(?:"
    r"\bcompilation\b|"
    r"\bgreatest\s+hits\b|"
    r"\b(?:very\s+)?best\s+of\b|"
    r"\bantholog(?:y|ie)\b|"
    r"\b(?:the\s+)?complete\s+(?:collection|singles|hits|works)\b|"
    r"\b(?:ultimate|platinum|gold|definitive|singles)\s+(?:collection|hits)\b|"
    r"\b(?:top\s*\d+|hits?\s*\d{2,4}|mega\s*hits?|super\s*hits?|100%\s*hits?)\b|"
    r"\bnow\s+that'?s\s+what\s+i\s+call\b|"
    r"\bann[eé]es\s*(?:60|70|80|90|2000)\b|"
    r"\b(?:60s|70s|80s|90s|2000s)\s+(?:hits|classics|greatest|collection)\b|"
    r"\bvarious\s+artists\b|"
    r"\bmulti[-\s]?artistes\b"
    r")",
    re.IGNORECASE,
)

def _is_compilation_release(
    album: str = "",
    album_artist: str = "",
    collection_type: str = "",
    secondary_types: list[str] | None = None,
) -> bool:
    """Détecte si une sortie provient d'une compilation (métadonnées API ou titre)."""
    if (collection_type or "").strip().lower() == "compilation":
        return True
    if secondary_types and any((st or "").strip().lower() == "compilation" for st in secondary_types):
        return True
    if (album_artist or "").strip().lower() in COMPILATION_ARTISTS:
        return True
    if album and COMPILATION_TITLE_RE.search(album):
        return True
    return False

def search_providers(artist: str = "", album: str = "", title: str = "", local_duration: float = 0.0) -> list[dict]:
    """Interroge iTunes, MusicBrainz & Deezer (avec durée, n° de piste et malus compilations/écart durée)."""
    query_parts = [p.strip() for p in (artist, title, album) if p and p.strip()]
    if not query_parts:
        return []
    query_str = " ".join(query_parts)
    ref_str = f"{artist} {title} {album}".lower().strip()
    results = []
    ref_dur = float(local_duration or 0.0)

    def _dur_meta(cand_dur_val: float) -> tuple[float, float | None, float]:
        cd = round(float(cand_dur_val or 0.0), 1)
        if cd <= 0:
            return 0.0, None, 0.0
        if ref_dur <= 0:
            return cd, None, 0.0
        diff = round(cd - ref_dur, 1)
        abs_d = abs(diff)
        penalty = 0.0
        if abs_d > 15.0:
            penalty = min(20.0, 6.0 + (abs_d - 15.0) * 0.4)
        elif abs_d > 5.0:
            penalty = min(6.0, (abs_d - 5.0) * 0.6)
        return cd, diff, penalty

    # 1. iTunes Search API (rapide + pochettes haute résolution)
    try:
        resp = requests.get(
            "https://itunes.apple.com/search",
            params={"term": query_str, "media": "music", "entity": "song", "limit": 25},
            timeout=6,
        )
        if resp.status_code == 200:
            for item in resp.json().get("results", []):
                cand_artist = item.get("artistName", "")
                cand_album_artist = item.get("collectionArtistName") or cand_artist
                cand_title = item.get("trackName", "")
                cand_album = item.get("collectionName", "")
                cand_str = f"{cand_artist} {cand_title} {cand_album}".lower().strip()
                score = round(difflib.SequenceMatcher(None, ref_str, cand_str).ratio() * 100, 1)
                is_comp = _is_compilation_release(
                    album=cand_album,
                    album_artist=cand_album_artist,
                    collection_type=item.get("collectionType") or "",
                )
                if is_comp:
                    score = round(score / COMPILATION_SCORE_DIVISOR, 1)
                art_url = item.get("artworkUrl100", "").replace("100x100bb", "600x600bb")
                raw_tn = item.get("trackNumber")
                it_track_num = str(raw_tn).strip() if (raw_tn not in (None, "", 0, "0")) else ""
                dur_ms = item.get("trackTimeMillis") or 0
                it_dur, it_dur_diff, it_dur_pen = _dur_meta(float(dur_ms) / 1000.0 if dur_ms else 0.0)
                results.append({
                    "provider": "iTunes",
                    "score": round(max(1.0, score - it_dur_pen), 1),
                    "is_compilation": is_comp,
                    "title": cand_title,
                    "artist": cand_artist,
                    "album_artist": cand_album_artist,
                    "album": cand_album,
                    "track_number": it_track_num,
                    "duration": it_dur,
                    "duration_diff": it_dur_diff,
                    "local_duration": round(ref_dur, 1) if ref_dur > 0 else 0.0,
                    "year": (item.get("releaseDate") or "")[:4],
                    "genre": item.get("primaryGenreName", ""),
                    "cover_url": art_url,
                })
    except Exception as e:
        print(f"Erreur provider iTunes: {e}")

    # 2. MusicBrainz API
    try:
        mb_query = []
        if title:
            mb_query.append(f'recording:"{title}"')
        if artist:
            mb_query.append(f'artist:"{artist}"')
        if album:
            mb_query.append(f'release:"{album}"')
        if mb_query:
            resp = requests.get(
                "https://musicbrainz.org/ws/2/recording/",
                params={"query": " AND ".join(mb_query), "fmt": "json", "limit": 25},
                headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
                timeout=6,
            )
            if resp.status_code == 200:
                for rec in resp.json().get("recordings", []):
                    cand_title = rec.get("title", "")
                    ac = rec.get("artist-credit", [])
                    cand_artist = ac[0].get("name", "") if ac else ""
                    releases = rec.get("releases", [])

                    def _mb_rel_info(r_obj: dict) -> tuple[str, list[str], bool]:
                        r_title = r_obj.get("title", "")
                        r_ac = r_obj.get("artist-credit") or []
                        r_art = "".join(f"{a.get('name', '')}{a.get('joinphrase', '')}" for a in r_ac).strip()
                        r_sec = (r_obj.get("release-group") or {}).get("secondary-types") or []
                        return r_art, r_sec, _is_compilation_release(
                            album=r_title,
                            album_artist=r_art,
                            secondary_types=r_sec,
                        )

                    non_comp_rels = []
                    comp_rels = []
                    for candidate_rel in releases:
                        _, _, rel_is_comp = _mb_rel_info(candidate_rel)
                        if rel_is_comp:
                            comp_rels.append(candidate_rel)
                        else:
                            non_comp_rels.append(candidate_rel)

                    def _rel_sort_year(r_obj: dict) -> str:
                        y = normalize_year((r_obj.get("date") or "")[:4])
                        return y if y else "9999"

                    if non_comp_rels:
                        non_comp_rels.sort(key=_rel_sort_year)
                        rel = non_comp_rels[0]
                        is_comp = False
                    elif comp_rels:
                        comp_rels.sort(key=_rel_sort_year)
                        rel = comp_rels[0]
                        is_comp = True
                    else:
                        rel = {}
                        is_comp = False

                    cand_album = rel.get("title", "")
                    rel_id = normalize_mbid(rel.get("id", ""))
                    rg_id = normalize_mbid((rel.get("release-group") or {}).get("id", ""))
                    rec_id = normalize_mbid(rec.get("id", ""))
                    art_id = normalize_mbid(((ac[0].get("artist") or {}).get("id", "")) if ac else "")
                    rel_ac = rel.get("artist-credit") or []
                    alb_art_id = normalize_mbid(((rel_ac[0].get("artist") or {}).get("id", "")) if rel_ac else "") or art_id
                    cand_str = f"{cand_artist} {cand_title} {cand_album}".lower().strip()
                    score = round(difflib.SequenceMatcher(None, ref_str, cand_str).ratio() * 100, 1)
                    if is_comp:
                        score = round(score / COMPILATION_SCORE_DIVISOR, 1)
                    cover_url = f"https://coverartarchive.org/release/{rel_id}/front-500" if rel_id else ""
                    rel_year = normalize_year((rel.get("date") or "")[:4])
                    first_rel_year = normalize_year((rec.get("first-release-date") or "")[:4])
                    mb_track_num = ""
                    mb_len_ms = 0
                    for med in (rel.get("media") or []):
                        tr_list = med.get("track") or med.get("tracks") or []
                        if tr_list and isinstance(tr_list[0], dict):
                            if not mb_len_ms and tr_list[0].get("length"):
                                mb_len_ms = tr_list[0]["length"]
                            if not mb_track_num:
                                raw_n = str(tr_list[0].get("number") or "").strip()
                                digits_n = "".join(filter(str.isdigit, raw_n))
                                if digits_n and int(digits_n) > 0:
                                    mb_track_num = str(int(digits_n))
                        if not mb_track_num:
                            t_off = med.get("track-offset")
                            if isinstance(t_off, int) and t_off >= 0:
                                mb_track_num = str(t_off + 1)
                        if mb_track_num and mb_len_ms:
                            break
                    if not mb_len_ms:
                        mb_len_ms = rec.get("length") or 0
                    mb_dur, mb_dur_diff, mb_dur_pen = _dur_meta(float(mb_len_ms) / 1000.0 if mb_len_ms else 0.0)
                    results.append({
                        "provider": "MusicBrainz",
                        "score": round(max(1.0, score - mb_dur_pen), 1),
                        "is_compilation": is_comp,
                        "title": cand_title,
                        "artist": cand_artist,
                        "album_artist": cand_artist,
                        "album": cand_album,
                        "track_number": mb_track_num,
                        "duration": mb_dur,
                        "duration_diff": mb_dur_diff,
                        "local_duration": round(ref_dur, 1) if ref_dur > 0 else 0.0,
                        "year": rel_year or first_rel_year,
                        "genre": "",
                        "cover_url": cover_url,
                        "mb_track_id": rec_id,
                        "mb_album_id": rel_id,
                        "mb_release_group_id": rg_id,
                        "mb_artist_id": art_id,
                        "mb_album_artist_id": alb_art_id,
                    })
    except Exception as e:
        print(f"Erreur provider MusicBrainz: {e}")

    # 3. Deezer Search API (pistes + pochettes 1000x1000 + genre via album)
    deezer_album_cache: dict[str, dict] = {}
    try:
        resp = requests.get(
            "https://api.deezer.com/search/track",
            params={"q": query_str, "limit": 25},
            timeout=6,
        )
        if resp.status_code == 200:
            for item in resp.json().get("data", []):
                cand_title = (item.get("title") or "").strip()
                cand_artist = ((item.get("artist") or {}).get("name") or "").strip()
                alb_obj = item.get("album") or {}
                cand_album = (alb_obj.get("title") or "").strip()
                cand_str = f"{cand_artist} {cand_title} {cand_album}".lower().strip()
                score = round(difflib.SequenceMatcher(None, ref_str, cand_str).ratio() * 100, 1)
                is_comp = _is_compilation_release(
                    album=cand_album,
                    album_artist=cand_artist,
                )
                if is_comp:
                    score = round(score / COMPILATION_SCORE_DIVISOR, 1)
                art_url = (alb_obj.get("cover_xl") or alb_obj.get("cover_big") or "").strip()
                track_pos = item.get("track_position")

                dz_genre = ""
                dz_year = normalize_year((item.get("release_date") or "")[:4])
                dz_track_num = str(track_pos).strip() if (track_pos not in (None, "", 0, "0")) else ""
                dz_item_id = str(item.get("id") or "").strip()
                alb_id = str(alb_obj.get("id") or "").strip()
                if alb_id and score >= 45:
                    if alb_id not in deezer_album_cache and len(deezer_album_cache) < 6:
                        alb_meta = {"genre": "", "year": "", "pos_by_id": {}, "pos_by_title": {}}
                        try:
                            alb_r = requests.get(f"https://api.deezer.com/album/{alb_id}", timeout=4)
                            if alb_r.status_code == 200:
                                alb_j = alb_r.json() or {}
                                g_list = ((alb_j.get("genres") or {}).get("data")) or []
                                if g_list:
                                    alb_meta["genre"] = normalize_genre([(g or {}).get("name") or "" for g in g_list])
                                alb_meta["year"] = normalize_year((alb_j.get("release_date") or "")[:4])
                                for idx_t, tr in enumerate(((alb_j.get("tracks") or {}).get("data")) or [], 1):
                                    tn_val = tr.get("track_position") or idx_t
                                    tn_s = str(tn_val).strip()
                                    tr_id_s = str(tr.get("id") or "").strip()
                                    tr_t_low = (tr.get("title") or "").strip().lower()
                                    if tr_id_s and tn_s:
                                        alb_meta["pos_by_id"][tr_id_s] = tn_s
                                    if tr_t_low and tn_s and tr_t_low not in alb_meta["pos_by_title"]:
                                        alb_meta["pos_by_title"][tr_t_low] = tn_s
                        except Exception:
                            pass
                        deezer_album_cache[alb_id] = alb_meta
                    alb_meta = deezer_album_cache.get(alb_id) or {}
                    dz_genre = alb_meta.get("genre") or ""
                    if not dz_year:
                        dz_year = alb_meta.get("year") or ""
                    if not dz_track_num:
                        dz_track_num = (
                            (alb_meta.get("pos_by_id") or {}).get(dz_item_id)
                            or (alb_meta.get("pos_by_title") or {}).get(cand_title.lower())
                            or ""
                        )

                dz_dur, dz_dur_diff, dz_dur_pen = _dur_meta(float(item.get("duration") or 0.0))
                results.append({
                    "provider": "Deezer",
                    "score": round(max(1.0, score - dz_dur_pen), 1),
                    "is_compilation": is_comp,
                    "title": cand_title,
                    "artist": cand_artist,
                    "album_artist": cand_artist,
                    "album": cand_album,
                    "track_number": dz_track_num,
                    "duration": dz_dur,
                    "duration_diff": dz_dur_diff,
                    "local_duration": round(ref_dur, 1) if ref_dur > 0 else 0.0,
                    "year": dz_year,
                    "genre": dz_genre,
                    "cover_url": art_url,
                })
    except Exception as e:
        print(f"Erreur provider Deezer: {e}")

    results.sort(key=lambda x: (x["score"], -(abs(x["duration_diff"]) if x.get("duration_diff") is not None else 9999.0)), reverse=True)
    return results

def search_album_providers(artist: str = "", album: str = "", album_artist: str = "") -> list[dict]:
    """Interroge iTunes, Deezer & MusicBrainz pour trouver pochette, année et genre d'un album."""
    clean_artist = (album_artist or artist or "").strip()
    if clean_artist.lower() in ("artiste inconnu", "various artists", "multi-artistes", "plusieurs"):
        clean_artist = ""
    clean_album = (album or "").strip()

    query_parts = [p for p in (clean_artist, clean_album) if p]
    if not query_parts:
        return []

    query_str = " ".join(query_parts)
    ref_str = query_str.lower()
    results = []
    seen = set()

    # 1. iTunes Search API (albums)
    try:
        resp = requests.get(
            "https://itunes.apple.com/search",
            params={"term": query_str, "media": "music", "entity": "album", "limit": 20},
            timeout=6,
        )
        if resp.status_code == 200:
            for item in resp.json().get("results", []):
                cand_artist = item.get("artistName", "")
                cand_album = item.get("collectionName", "")
                cand_str = f"{cand_artist} {cand_album}".lower().strip()
                score = round(difflib.SequenceMatcher(None, ref_str, cand_str).ratio() * 100, 1)
                is_comp = _is_compilation_release(
                    album=cand_album,
                    album_artist=cand_artist,
                    collection_type=item.get("collectionType") or "",
                )
                if is_comp:
                    score = round(score / COMPILATION_SCORE_DIVISOR, 1)
                art_url = item.get("artworkUrl100", "").replace("100x100bb", "600x600bb")
                year = normalize_year((item.get("releaseDate") or "")[:4])
                genre = (item.get("primaryGenreName") or "").strip()
                dedup_key = ("iTunes", cand_artist.lower(), cand_album.lower(), art_url)
                if dedup_key in seen:
                    continue
                seen.add(dedup_key)
                results.append({
                    "provider": "iTunes",
                    "score": score,
                    "is_compilation": is_comp,
                    "title": cand_album,
                    "artist": cand_artist,
                    "album_artist": cand_artist,
                    "album": cand_album,
                    "track_number": "",
                    "year": year,
                    "genre": genre,
                    "cover_url": art_url,
                })
    except Exception as e:
        print(f"Erreur provider album iTunes: {e}")

    # 2. Deezer Search API (albums + détection native record_type="compile")
    try:
        resp = requests.get(
            "https://api.deezer.com/search/album",
            params={"q": query_str, "limit": 20},
            timeout=6,
        )
        if resp.status_code == 200:
            for item in resp.json().get("data", []):
                cand_album = (item.get("title") or "").strip()
                cand_artist = ((item.get("artist") or {}).get("name") or "").strip()
                cand_str = f"{cand_artist} {cand_album}".lower().strip()
                score = round(difflib.SequenceMatcher(None, ref_str, cand_str).ratio() * 100, 1)
                rec_type = (item.get("record_type") or "").strip().lower()
                is_comp = _is_compilation_release(
                    album=cand_album,
                    album_artist=cand_artist,
                    collection_type="compilation" if rec_type == "compile" else "",
                )
                if is_comp:
                    score = round(score / COMPILATION_SCORE_DIVISOR, 1)
                art_url = (item.get("cover_xl") or item.get("cover_big") or "").strip()
                year = normalize_year((item.get("release_date") or "")[:4])
                dedup_key = ("Deezer", cand_artist.lower(), cand_album.lower(), art_url)
                if dedup_key in seen:
                    continue
                seen.add(dedup_key)
                results.append({
                    "provider": "Deezer",
                    "score": score,
                    "is_compilation": is_comp,
                    "title": cand_album,
                    "artist": cand_artist,
                    "album_artist": cand_artist,
                    "album": cand_album,
                    "track_number": "",
                    "year": year,
                    "genre": "",
                    "cover_url": art_url,
                })
    except Exception as e:
        print(f"Erreur provider album Deezer: {e}")

    # 3. MusicBrainz Release API
    try:
        mb_query = []
        if clean_album:
            mb_query.append(f'release:"{clean_album}"')
        if clean_artist:
            mb_query.append(f'artist:"{clean_artist}"')
        if mb_query:
            resp = requests.get(
                "https://musicbrainz.org/ws/2/release/",
                params={"query": " AND ".join(mb_query), "fmt": "json", "limit": 20},
                headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
                timeout=6,
            )
            if resp.status_code == 200:
                for rel in resp.json().get("releases", []):
                    cand_album = rel.get("title", "")
                    ac = rel.get("artist-credit", [])
                    cand_artist = "".join(
                        f"{a.get('name', '')}{a.get('joinphrase', '')}" for a in ac
                    ).strip()
                    rel_id = normalize_mbid(rel.get("id", ""))
                    rg_id = normalize_mbid((rel.get("release-group") or {}).get("id", ""))
                    art_id = normalize_mbid(((ac[0].get("artist") or {}).get("id", "")) if ac else "")
                    sec_types = (rel.get("release-group") or {}).get("secondary-types") or []
                    cand_str = f"{cand_artist} {cand_album}".lower().strip()
                    score = round(difflib.SequenceMatcher(None, ref_str, cand_str).ratio() * 100, 1)
                    is_comp = _is_compilation_release(
                        album=cand_album,
                        album_artist=cand_artist,
                        secondary_types=sec_types,
                    )
                    if is_comp:
                        score = round(score / COMPILATION_SCORE_DIVISOR, 1)
                    cover_url = f"https://coverartarchive.org/release/{rel_id}/front-500" if rel_id else ""
                    year = normalize_year((rel.get("date") or "")[:4])
                    dedup_key = ("MusicBrainz", cand_artist.lower(), cand_album.lower(), year)
                    if dedup_key in seen:
                        continue
                    seen.add(dedup_key)
                    results.append({
                        "provider": "MusicBrainz",
                        "score": score,
                        "is_compilation": is_comp,
                        "title": cand_album,
                        "artist": cand_artist,
                        "album_artist": cand_artist,
                        "album": cand_album,
                        "track_number": "",
                        "year": year,
                        "genre": "",
                        "cover_url": cover_url,
                        "mb_album_id": rel_id,
                        "mb_release_group_id": rg_id,
                        "mb_artist_id": art_id,
                        "mb_album_artist_id": art_id,
                    })
    except Exception as e:
        print(f"Erreur provider album MusicBrainz: {e}")

    results.sort(key=lambda x: x["score"], reverse=True)
    return results


def search_album_tracklists(artist: str = "", album: str = "", album_artist: str = "") -> list[dict]:
    """
    Recherche plusieurs albums candidats (iTunes, Deezer, MusicBrainz) avec leur tracklist complète
    et un aperçu compact des numéros et titres de pistes.
    """
    clean_artist = (album_artist or artist or "").strip()
    if clean_artist.lower() in ("artiste inconnu", "inconnu", "various artists", "multi-artistes", "plusieurs"):
        clean_artist = ""
    clean_album = (album or "").strip()

    query_parts = [p for p in (clean_artist, clean_album) if p]
    if not query_parts:
        return []

    query_str = " ".join(query_parts)
    ref_str = query_str.lower()
    albums_out: list[dict] = []

    def _build_preview(tracks_list: list[dict], max_items: int = 6) -> str:
        parts = []
        for tr in tracks_list[:max_items]:
            num = str(tr.get("track_number") or "").strip()
            t_name = str(tr.get("title") or "").strip()
            if not t_name:
                continue
            parts.append(f"#{num} {t_name}" if num else t_name)
        if len(tracks_list) > max_items:
            parts.append("…")
        return " • ".join(parts)

    # 1. iTunes (album -> lookup lookupType=song)
    try:
        resp = requests.get(
            "https://itunes.apple.com/search",
            params={"term": query_str, "media": "music", "entity": "album", "limit": 8},
            timeout=6,
        )
        if resp.status_code == 200:
            for item in resp.json().get("results", []):
                coll_id = item.get("collectionId")
                if not coll_id:
                    continue
                cand_artist = (item.get("artistName") or "").strip()
                cand_album = (item.get("collectionName") or "").strip()
                cand_str = f"{cand_artist} {cand_album}".lower().strip()
                score = round(difflib.SequenceMatcher(None, ref_str, cand_str).ratio() * 100, 1)
                is_comp = _is_compilation_release(
                    album=cand_album,
                    album_artist=cand_artist,
                    collection_type=item.get("collectionType") or "",
                )
                if is_comp:
                    score = round(score / COMPILATION_SCORE_DIVISOR, 1)

                tracks_list: list[dict] = []
                try:
                    l_resp = requests.get(
                        "https://itunes.apple.com/lookup",
                        params={"id": coll_id, "entity": "song", "limit": 100},
                        timeout=6,
                    )
                    if l_resp.status_code == 200:
                        for row in l_resp.json().get("results", []):
                            if row.get("wrapperType") != "track":
                                continue
                            dur_ms = row.get("trackTimeMillis") or 0
                            tracks_list.append({
                                "track_number": str(row.get("trackNumber") or ""),
                                "title": (row.get("trackName") or "").strip(),
                                "artist": (row.get("artistName") or cand_artist).strip(),
                                "duration": round(float(dur_ms) / 1000.0, 1) if dur_ms else 0.0,
                            })
                except Exception:
                    tracks_list = []

                tracks_list.sort(key=lambda x: int("".join(filter(str.isdigit, x["track_number"])) or "9999"))
                cover_url = (item.get("artworkUrl100") or "").replace("100x100bb", "600x600bb")
                albums_out.append({
                    "id": f"itunes-{coll_id}",
                    "provider": "iTunes",
                    "score": score,
                    "is_compilation": is_comp,
                    "album": cand_album,
                    "artist": cand_artist,
                    "album_artist": cand_artist,
                    "year": normalize_year((item.get("releaseDate") or "")[:4]),
                    "genre": normalize_genre(item.get("primaryGenreName") or ""),
                    "cover_url": cover_url,
                    "track_count": len(tracks_list) or int(item.get("trackCount") or 0),
                    "preview": _build_preview(tracks_list),
                    "tracks": tracks_list,
                })
    except Exception as e:
        print(f"Erreur tracklist album iTunes: {e}")

    # 2. Deezer (search/album -> /album/{id}/tracks)
    try:
        resp = requests.get(
            "https://api.deezer.com/search/album",
            params={"q": query_str, "limit": 8},
            timeout=6,
        )
        if resp.status_code == 200:
            for item in resp.json().get("data", []):
                alb_id = item.get("id")
                if not alb_id:
                    continue
                cand_album = (item.get("title") or "").strip()
                cand_artist = ((item.get("artist") or {}).get("name") or "").strip()
                cand_str = f"{cand_artist} {cand_album}".lower().strip()
                score = round(difflib.SequenceMatcher(None, ref_str, cand_str).ratio() * 100, 1)
                rec_type = (item.get("record_type") or "").strip().lower()
                is_comp = _is_compilation_release(
                    album=cand_album,
                    album_artist=cand_artist,
                    collection_type="compilation" if rec_type == "compile" else "",
                )
                if is_comp:
                    score = round(score / COMPILATION_SCORE_DIVISOR, 1)

                tracks_list = []
                alb_year = ""
                alb_genre = ""
                try:
                    det_r = requests.get(f"https://api.deezer.com/album/{alb_id}", timeout=5)
                    if det_r.status_code == 200:
                        det = det_r.json() or {}
                        alb_year = normalize_year((det.get("release_date") or "")[:4])
                        g_list = ((det.get("genres") or {}).get("data")) or []
                        if g_list:
                            alb_genre = normalize_genre([(g or {}).get("name") or "" for g in g_list])
                        raw_tr_list = ((det.get("tracks") or {}).get("data")) or []
                        for idx_t, tr in enumerate(raw_tr_list, 1):
                            t_num = tr.get("track_position") or idx_t
                            tracks_list.append({
                                "track_number": str(t_num),
                                "title": (tr.get("title") or "").strip(),
                                "artist": ((tr.get("artist") or {}).get("name") or cand_artist).strip(),
                                "duration": float(tr.get("duration") or 0.0),
                            })
                except Exception:
                    tracks_list = []

                cover_url = (item.get("cover_xl") or item.get("cover_big") or "").strip()
                albums_out.append({
                    "id": f"deezer-{alb_id}",
                    "provider": "Deezer",
                    "score": score,
                    "is_compilation": is_comp,
                    "album": cand_album,
                    "artist": cand_artist,
                    "album_artist": cand_artist,
                    "year": alb_year,
                    "genre": alb_genre,
                    "cover_url": cover_url,
                    "track_count": len(tracks_list) or int(item.get("nb_tracks") or 0),
                    "preview": _build_preview(tracks_list),
                    "tracks": tracks_list,
                })
    except Exception as e:
        print(f"Erreur tracklist album Deezer: {e}")

    # 3. MusicBrainz (release avec inc=recordings)
    try:
        mb_query = []
        if clean_album:
            mb_query.append(f'release:"{clean_album}"')
        if clean_artist:
            mb_query.append(f'artist:"{clean_artist}"')
        if mb_query:
            resp = requests.get(
                "https://musicbrainz.org/ws/2/release/",
                params={"query": " AND ".join(mb_query), "fmt": "json", "limit": 6},
                headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
                timeout=6,
            )
            if resp.status_code == 200:
                for rel in resp.json().get("releases", [])[:5]:
                    rel_id = (rel.get("id") or "").strip()
                    if not rel_id:
                        continue
                    cand_album = (rel.get("title") or "").strip()
                    ac = rel.get("artist-credit") or []
                    cand_artist = "".join(f"{a.get('name', '')}{a.get('joinphrase', '')}" for a in ac).strip()
                    sec_types = (rel.get("release-group") or {}).get("secondary-types") or []
                    cand_str = f"{cand_artist} {cand_album}".lower().strip()
                    score = round(difflib.SequenceMatcher(None, ref_str, cand_str).ratio() * 100, 1)
                    is_comp = _is_compilation_release(
                        album=cand_album,
                        album_artist=cand_artist,
                        secondary_types=sec_types,
                    )
                    if is_comp:
                        score = round(score / COMPILATION_SCORE_DIVISOR, 1)

                    tracks_list = []
                    try:
                        l_r = requests.get(
                            f"https://musicbrainz.org/ws/2/release/{rel_id}",
                            params={"inc": "recordings+artist-credits", "fmt": "json"},
                            headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
                            timeout=6,
                        )
                        if l_r.status_code == 200:
                            l_data = l_r.json() or {}
                            for medium in l_data.get("media") or []:
                                for t_item in medium.get("tracks") or []:
                                    rec = t_item.get("recording") or {}
                                    t_ac = t_item.get("artist-credit") or rec.get("artist-credit") or []
                                    t_art = "".join(f"{a.get('name', '')}{a.get('joinphrase', '')}" for a in t_ac).strip() or cand_artist
                                    length_ms = t_item.get("length") or rec.get("length") or 0
                                    tracks_list.append({
                                        "track_number": str(t_item.get("number") or t_item.get("position") or ""),
                                        "title": (t_item.get("title") or rec.get("title") or "").strip(),
                                        "artist": t_art,
                                        "duration": round(float(length_ms) / 1000.0, 1) if length_ms else 0.0,
                                    })
                    except Exception:
                        tracks_list = []

                    rg_id = normalize_mbid((rel.get("release-group") or {}).get("id") or "")
                    art_id = normalize_mbid(((ac[0].get("artist") or {}).get("id") or "") if ac else "")
                    albums_out.append({
                        "id": f"mb-{rel_id}",
                        "provider": "MusicBrainz",
                        "score": score,
                        "is_compilation": is_comp,
                        "album": cand_album,
                        "artist": cand_artist,
                        "album_artist": cand_artist,
                        "year": normalize_year((rel.get("date") or "")[:4]),
                        "genre": "",
                        "cover_url": f"https://coverartarchive.org/release/{rel_id}/front-500",
                        "track_count": len(tracks_list) or int(rel.get("track-count") or 0),
                        "preview": _build_preview(tracks_list),
                        "tracks": tracks_list,
                        "mb_album_id": normalize_mbid(rel_id),
                        "mb_release_group_id": rg_id,
                        "mb_artist_id": art_id,
                        "mb_album_artist_id": art_id,
                    })
    except Exception as e:
        print(f"Erreur tracklist album MusicBrainz: {e}")

    albums_out.sort(key=lambda x: (x["score"], x["track_count"]), reverse=True)
    return albums_out[:12]


ARTIST_IMAGE_FILENAMES = (
    "folder.jpg",
    "folder.jpeg",
    "folder.png",
    "folder.webp",
    "poster.jpg",
    "poster.jpeg",
    "poster.png",
    "poster.webp",
)

def find_artist_dir(base_music_dir: str, artist_name: str, sample_filepaths: list[str] | None = None, create: bool = False) -> str | None:
    """Localise (ou crée) le dossier d'un artiste dans base_music_dir."""
    if not artist_name or not artist_name.strip():
        return None
    clean_name = clean_filename(artist_name.strip())
    if not clean_name or clean_name.lower() in ("artiste inconnu", "inconnu", "various artists"):
        return None

    base_abs = os.path.abspath(base_music_dir)
    target_lower = clean_name.lower()

    # 1. Vérifie d'abord les dossiers parents des albums existants de cet artiste
    if sample_filepaths:
        for fp in sample_filepaths:
            if not fp:
                continue
            album_dir = os.path.dirname(fp)
            cand_artist_dir = os.path.dirname(album_dir)
            if os.path.abspath(os.path.dirname(cand_artist_dir)) == base_abs and os.path.isdir(cand_artist_dir):
                if os.path.basename(cand_artist_dir).lower() == target_lower:
                    return cand_artist_dir

    # 2. Recherche insensible à la casse dans /music
    if os.path.isdir(base_abs):
        try:
            for entry in os.listdir(base_abs):
                full_p = os.path.join(base_abs, entry)
                if os.path.isdir(full_p) and entry.lower() == target_lower:
                    return full_p
        except OSError:
            pass

    if create:
        new_dir = os.path.join(base_abs, clean_name)
        os.makedirs(new_dir, exist_ok=True)
        return new_dir

    return None

def get_artist_photo_info(artist_dir: str | None) -> dict:
    """Détecte une photo d'artiste existante (créée par Jellyfin ou Jellytag) dans le dossier artiste."""
    if not artist_dir or not os.path.isdir(artist_dir):
        return {"has_photo": False, "filepath": "", "filename": "", "dimensions": "", "hash": ""}

    try:
        entries = os.listdir(artist_dir)
    except OSError:
        return {"has_photo": False, "filepath": "", "filename": "", "dimensions": "", "hash": ""}

    by_lower = {e.lower(): e for e in entries if os.path.isfile(os.path.join(artist_dir, e))}
    for preferred in ARTIST_IMAGE_FILENAMES:
        if preferred in by_lower:
            real_name = by_lower[preferred]
            full_path = os.path.join(artist_dir, real_name)
            try:
                with open(full_path, "rb") as f:
                    data = f.read()
                if data:
                    return {
                        "has_photo": True,
                        "filepath": full_path,
                        "filename": real_name,
                        "dimensions": get_image_dimensions(data),
                        "hash": hashlib.md5(data).hexdigest(),
                    }
            except OSError:
                continue

    return {"has_photo": False, "filepath": "", "filename": "", "dimensions": "", "hash": ""}

def save_artist_photo(artist_dir: str, image_bytes: bytes, mime: str = "image/jpeg") -> str:
    if _is_path_readonly(artist_dir) or _is_fixed_library_path(artist_dir):
        return ""
    """Enregistre folder.jpg (converti en JPEG standard) dans le dossier artiste et supprime les doublons."""
    image_bytes, mime = normalize_cover_to_jpeg(image_bytes, mime)
    os.makedirs(artist_dir, exist_ok=True)
    for fname in list(os.listdir(artist_dir)):
        if fname.lower() in ARTIST_IMAGE_FILENAMES:
            try:
                os.remove(os.path.join(artist_dir, fname))
            except OSError:
                pass

    ext = "png" if "png" in (mime or "").lower() else "jpg"
    target_path = os.path.join(artist_dir, f"folder.{ext}")
    with open(target_path, "wb") as f:
        f.write(image_bytes)
    return target_path

def delete_artist_photo(artist_dir: str | None) -> bool:
    if _is_path_readonly(artist_dir) or _is_fixed_library_path(artist_dir):
        return False
    """Supprime les fichiers image d'artiste dans le dossier artiste."""
    if not artist_dir or not os.path.isdir(artist_dir):
        return False
    removed = False
    for fname in list(os.listdir(artist_dir)):
        if fname.lower() in ARTIST_IMAGE_FILENAMES:
            try:
                os.remove(os.path.join(artist_dir, fname))
                removed = True
            except OSError:
                pass
    return removed

def auto_fetch_artist_deezer_photo(artist_name: str, min_score: float = 95.0) -> tuple[bytes | None, str]:
    """Récupère automatiquement la photo HD Deezer d'un artiste si la correspondance atteint min_score."""
    clean = normalize_artist_name(artist_name or "")
    if not clean or clean.lower() in COMPILATION_ARTISTS:
        return None, "image/jpeg"
    ref_low = clean.lower()
    try:
        resp = requests.get(
            "https://api.deezer.com/search/artist",
            params={"q": clean, "limit": 5},
            timeout=5,
        )
        if resp.status_code != 200:
            return None, "image/jpeg"
        best_url = ""
        best_sc = 0.0
        for item in resp.json().get("data") or []:
            cand_name = (item.get("name") or "").strip()
            pic_url = (item.get("picture_xl") or item.get("picture_big") or "").strip()
            if not pic_url or "/artist//" in pic_url:
                continue
            sc = round(difflib.SequenceMatcher(None, ref_low, cand_name.lower()).ratio() * 100.0, 1)
            if sc >= min_score and sc > best_sc:
                best_sc = sc
                best_url = pic_url
        if not best_url:
            return None, "image/jpeg"
        img_r = requests.get(best_url, timeout=8)
        if img_r.status_code == 200 and img_r.content and get_image_dimensions(img_r.content):
            ct = (img_r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            mime = ct if ct.startswith("image/") else ("image/png" if img_r.content.startswith(b"\x89PNG\r\n\x1a\n") else "image/jpeg")
            return img_r.content, mime
    except Exception:
        pass
    return None, "image/jpeg"

def search_artist_images(artist: str = "") -> list[dict]:
    """Recherche des photos d'artistes via Deezer, MusicBrainz/Wikimedia Commons et Wikipedia."""
    clean_artist = (artist or "").strip()
    if not clean_artist:
        return []

    ref_str = clean_artist.lower()
    results = []
    seen_urls = set()

    # 1. Deezer Search Artist API (photos haute définition 1000x1000, sans clé API)
    try:
        resp = requests.get(
            "https://api.deezer.com/search/artist",
            params={"q": clean_artist, "limit": 15},
            timeout=6,
        )
        if resp.status_code == 200:
            for item in resp.json().get("data", []):
                cand_name = (item.get("name") or "").strip()
                pic_url = (item.get("picture_xl") or item.get("picture_big") or "").strip()
                # Ignore l'image silhouette par défaut de Deezer (/artist//1000x1000...)
                if not pic_url or "/artist//" in pic_url or pic_url in seen_urls:
                    continue
                seen_urls.add(pic_url)
                score = round(difflib.SequenceMatcher(None, ref_str, cand_name.lower()).ratio() * 100, 1)
                nb_albums = item.get("nb_album", 0)
                sub = f"{nb_albums} {'album' if nb_albums == 1 else 'albums'}" if nb_albums else "Artiste Deezer"
                results.append({
                    "provider": "Deezer",
                    "score": score,
                    "name": cand_name,
                    "subtitle": sub,
                    "image_url": pic_url,
                })
    except Exception as e:
        print(f"Erreur recherche image artiste Deezer: {e}")

    # 2. MusicBrainz + Wikimedia Commons (relations URL image)
    try:
        resp = requests.get(
            "https://musicbrainz.org/ws/2/artist/",
            params={"query": f'artist:"{clean_artist}"', "fmt": "json", "limit": 4},
            headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
            timeout=6,
        )
        if resp.status_code == 200:
            for art in resp.json().get("artists", [])[:3]:
                cand_name = (art.get("name") or "").strip()
                score = round(difflib.SequenceMatcher(None, ref_str, cand_name.lower()).ratio() * 100, 1)
                if score < 75:
                    continue
                mbid = art.get("id", "")
                if not mbid:
                    continue
                rel_resp = requests.get(
                    f"https://musicbrainz.org/ws/2/artist/{mbid}",
                    params={"inc": "url-rels", "fmt": "json"},
                    headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
                    timeout=5,
                )
                if rel_resp.status_code != 200:
                    continue
                for rel in rel_resp.json().get("relations", []):
                    if rel.get("type") == "image":
                        res_url = (rel.get("url", {}).get("resource") or "").strip()
                        if "commons.wikimedia.org/wiki/File:" in res_url:
                            fname = res_url.split("File:", 1)[1]
                            direct_url = f"https://commons.wikimedia.org/wiki/Special:FilePath/{fname}?width=800"
                            if direct_url not in seen_urls:
                                seen_urls.add(direct_url)
                                disamb = (art.get("disambiguation") or art.get("country") or "Wikimedia Commons").strip()
                                results.append({
                                    "provider": "Wikimedia",
                                    "score": score,
                                    "name": cand_name,
                                    "subtitle": disamb,
                                    "image_url": direct_url,
                                })
    except Exception as e:
        print(f"Erreur recherche image artiste MusicBrainz: {e}")

    # 3. Wikipedia REST API (en & fr) pour photos encyclopédiques d'artistes
    for lang in ("en", "fr"):
        try:
            wiki_title = requests.utils.quote(clean_artist.replace(" ", "_"))
            resp = requests.get(
                f"https://{lang}.wikipedia.org/api/rest_v1/page/summary/{wiki_title}",
                headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
                timeout=5,
            )
            if resp.status_code == 200:
                data = resp.json()
                if data.get("type") == "standard":
                    orig_img = (data.get("originalimage") or {}).get("source", "")
                    cand_name = (data.get("title") or clean_artist).strip()
                    if orig_img and orig_img not in seen_urls and not orig_img.lower().endswith(".svg"):
                        seen_urls.add(orig_img)
                        score = round(difflib.SequenceMatcher(None, ref_str, cand_name.lower()).ratio() * 100, 1)
                        desc = (data.get("description") or f"Wikipedia ({lang.upper()})").strip()
                        results.append({
                            "provider": f"Wikipedia {lang.upper()}",
                            "score": score,
                            "name": cand_name,
                            "subtitle": desc,
                            "image_url": orig_img,
                        })
        except Exception:
            continue

    results.sort(key=lambda x: x["score"], reverse=True)
    return results[:20]


def search_artist_discography(artist: str = "") -> list[dict]:
    """Récupère les albums, EP et singles d'un artiste via Deezer et iTunes."""
    clean_artist = normalize_artist_name(artist or "")
    if not clean_artist:
        return []

    ref_low = clean_artist.lower()
    releases: list[dict] = []
    seen_keys: set[str] = set()

    def _norm_title_key(t: str) -> str:
        return re.sub(r"[^a-z0-9]+", " ", (t or "").lower()).strip()

    def _add_release(
        provider: str,
        rel_id: str,
        album_title: str,
        art_name: str,
        year: str,
        record_type: str,
        cover_url: str,
        track_count: int = 0,
        genre: str = "",
    ):
        clean_alb = normalize_album_name(album_title or "")
        if not clean_alb:
            return
        key = _norm_title_key(clean_alb)
        if not key or key in seen_keys:
            return
        seen_keys.add(key)
        releases.append({
            "id": rel_id,
            "provider": provider,
            "album": clean_alb,
            "artist": art_name or clean_artist,
            "album_artist": art_name or clean_artist,
            "year": normalize_year(year or ""),
            "record_type": (record_type or "album").lower(),
            "cover_url": (cover_url or "").strip(),
            "track_count": int(track_count or 0),
            "genre": normalize_genre(genre or ""),
        })

    # 1. Deezer : recherche de la meilleure fiche artiste (score + nb_album) puis pagination /albums
    try:
        r_art = requests.get(
            "https://api.deezer.com/search/artist",
            params={"q": clean_artist, "limit": 10},
            timeout=6,
        )
        if r_art.status_code == 200:
            candidates = r_art.json().get("data") or []
            best_art = None
            best_rank = (0.0, -1)
            for item in candidates:
                c_name = (item.get("name") or "").strip()
                sc = round(difflib.SequenceMatcher(None, ref_low, c_name.lower()).ratio(), 2)
                nb_alb = int(item.get("nb_album") or 0)
                rank = (sc, nb_alb)
                if sc >= 0.72 and rank > best_rank:
                    best_rank = rank
                    best_art = item
            if best_art and best_art.get("id"):
                dz_art_name = (best_art.get("name") or clean_artist).strip()
                next_url = f"https://api.deezer.com/artist/{best_art['id']}/albums?limit=100"
                for _ in range(3):
                    if not next_url:
                        break
                    r_alb = requests.get(next_url, timeout=6)
                    if r_alb.status_code != 200:
                        break
                    payload = r_alb.json() or {}
                    for alb in payload.get("data") or []:
                        _add_release(
                            provider="Deezer",
                            rel_id=f"deezer-{alb.get('id', '')}",
                            album_title=alb.get("title") or "",
                            art_name=dz_art_name,
                            year=(alb.get("release_date") or "")[:4],
                            record_type=alb.get("record_type") or "album",
                            cover_url=alb.get("cover_xl") or alb.get("cover_big") or alb.get("cover_medium") or "",
                            track_count=alb.get("nb_tracks") or 0,
                        )
                    next_url = payload.get("next") or ""
    except Exception as e:
        print(f"Erreur discographie Deezer: {e}")

    # 2. iTunes : lookup direct par artistId (jusqu'à 200 sorties) avec repli recherche ciblée
    def _ingest_itunes_albums(items: list[dict]):
        for item in items:
            if item.get("wrapperType") != "collection":
                continue
            c_art = (item.get("artistName") or "").strip()
            if difflib.SequenceMatcher(None, ref_low, c_art.lower()).ratio() < 0.72:
                continue
            c_alb = (item.get("collectionName") or "").strip()
            t_cnt = int(item.get("trackCount") or 0)
            low_alb = c_alb.lower()
            if " - single" in low_alb or t_cnt <= 2:
                r_type = "single"
            elif " - ep" in low_alb or t_cnt <= 6:
                r_type = "ep"
            elif _is_compilation_release(album=c_alb, album_artist=c_art, collection_type=item.get("collectionType") or ""):
                r_type = "compile"
            else:
                r_type = "album"
            c_alb_clean = re.sub(r"\s*-\s*(?:Single|EP)\s*$", "", c_alb, flags=re.IGNORECASE).strip()
            art_url = (item.get("artworkUrl100") or "").replace("100x100bb", "600x600bb")
            _add_release(
                provider="iTunes",
                rel_id=f"itunes-{item.get('collectionId', '')}",
                album_title=c_alb_clean or c_alb,
                art_name=c_art,
                year=(item.get("releaseDate") or "")[:4],
                record_type=r_type,
                cover_url=art_url,
                track_count=t_cnt,
                genre=item.get("primaryGenreName") or "",
            )

    try:
        it_artist_id = None
        r_it_art = requests.get(
            "https://itunes.apple.com/search",
            params={"term": clean_artist, "media": "music", "entity": "musicArtist", "limit": 8},
            timeout=6,
        )
        if r_it_art.status_code == 200:
            best_it_sc = 0.0
            for a_item in r_it_art.json().get("results") or []:
                c_name = (a_item.get("artistName") or "").strip()
                sc = difflib.SequenceMatcher(None, ref_low, c_name.lower()).ratio()
                if sc > best_it_sc and sc >= 0.72 and a_item.get("artistId"):
                    best_it_sc = sc
                    it_artist_id = a_item["artistId"]

        if it_artist_id:
            r_it_lookup = requests.get(
                "https://itunes.apple.com/lookup",
                params={"id": it_artist_id, "entity": "album", "limit": 200},
                timeout=6,
            )
            if r_it_lookup.status_code == 200:
                _ingest_itunes_albums(r_it_lookup.json().get("results") or [])
        else:
            r_it = requests.get(
                "https://itunes.apple.com/search",
                params={"term": clean_artist, "media": "music", "entity": "album", "attribute": "artistTerm", "limit": 100},
                timeout=6,
            )
            if r_it.status_code == 200:
                _ingest_itunes_albums(r_it.json().get("results") or [])
    except Exception as e:
        print(f"Erreur discographie iTunes: {e}")

    type_order = {"album": 0, "ep": 1, "single": 2, "compile": 3}
    releases.sort(key=lambda x: (type_order.get(x["record_type"], 4), -(int(x["year"]) if x["year"].isdigit() else 0), x["album"].lower()))
    return releases[:150]


LRC_TIMESTAMP_RE = re.compile(r"\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]")


def _extract_lrc_preview(text: str, max_lines: int = 3) -> tuple[str, int]:
    """Retourne un aperçu sur 3 lignes lisibles (sans horodatages) et le nombre de lignes non vides."""
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    clean_preview = []
    for ln in lines:
        stripped = LRC_TIMESTAMP_RE.sub("", ln).strip()
        if not stripped or (stripped.startswith("[") and stripped.endswith("]")):
            continue
        clean_preview.append(stripped)
        if len(clean_preview) >= max_lines:
            break
    return "\n".join(clean_preview), len(lines)


def _score_lyrics_candidate(
    ref_artist: str,
    ref_title: str,
    ref_album: str,
    ref_duration: float,
    cand_artist: str,
    cand_title: str,
    cand_album: str,
    cand_duration: float,
) -> tuple[float, float | None]:
    ref_str = f"{ref_artist} {ref_title}".lower().strip()
    cand_str = f"{cand_artist} {cand_title}".lower().strip()
    sim_full = difflib.SequenceMatcher(None, ref_str, cand_str).ratio() if (ref_str and cand_str) else 0.0
    sim_title = (
        difflib.SequenceMatcher(None, ref_title.lower().strip(), cand_title.lower().strip()).ratio()
        if (ref_title and cand_title)
        else 0.0
    )
    score = max(sim_full, sim_title * 0.9 if not ref_artist else 0.0) * 100.0

    if ref_album and cand_album:
        alb_sim = difflib.SequenceMatcher(None, ref_album.lower().strip(), cand_album.lower().strip()).ratio()
        if alb_sim >= 0.8:
            score += 3.0

    dur_diff = None
    if ref_duration > 0 and cand_duration > 0:
        dur_diff = round(cand_duration - ref_duration, 1)
        abs_d = abs(dur_diff)
        if abs_d <= 3.0:
            score += 5.0
        elif abs_d <= 10.0:
            score -= 3.0
        elif abs_d <= 20.0:
            score -= 12.0
        else:
            score -= 25.0

    return round(max(1.0, min(99.9, score)), 1), dur_diff


def search_lyrics_providers(
    artist: str = "",
    title: str = "",
    album: str = "",
    duration: float = 0.0,
) -> list[dict]:
    """Recherche des paroles (.lrc synchronisées ou texte brut) via LRCLIB, NetEase et Lyrics.ovh."""
    clean_artist = normalize_artist_name(artist or "")
    clean_title = (title or "").strip()
    clean_album = normalize_album_name(album or "")
    if not clean_title and not clean_artist:
        return []

    query_str = " ".join(p for p in (clean_artist, clean_title) if p).strip()
    results: list[dict] = []
    seen_hashes: set[str] = set()

    def _add_candidate(
        provider: str,
        cand_artist: str,
        cand_title: str,
        cand_album: str,
        cand_duration: float,
        lyrics_text: str,
        synced: bool,
    ):
        clean_lyrics = sanitize_lyrics_text(lyrics_text or "")
        if not clean_lyrics:
            return
        l_hash = hashlib.md5(f"{synced}:{clean_lyrics}".encode("utf-8", errors="ignore")).hexdigest()
        if l_hash in seen_hashes:
            return
        seen_hashes.add(l_hash)

        score, dur_diff = _score_lyrics_candidate(
            clean_artist,
            clean_title,
            clean_album,
            float(duration or 0.0),
            cand_artist,
            cand_title,
            cand_album,
            float(cand_duration or 0.0),
        )
        preview, line_count = _extract_lrc_preview(clean_lyrics)
        results.append({
            "provider": provider,
            "score": score,
            "synced": synced,
            "title": cand_title,
            "artist": cand_artist,
            "album": cand_album,
            "duration": round(float(cand_duration or 0.0), 1),
            "duration_diff": dur_diff,
            "line_count": line_count,
            "preview": preview,
            "lyrics": clean_lyrics,
        })

    # 1. LRCLIB (paroles synchronisées .lrc + texte brut, sans clé API)
    lrclib_items: list[dict] = []
    lrclib_ids: set = set()
    lrclib_queries: list[dict] = []
    if clean_title and clean_artist:
        lrclib_queries.append({"track_name": clean_title, "artist_name": clean_artist})
    if query_str:
        lrclib_queries.append({"q": query_str})

    for q_params in lrclib_queries:
        try:
            resp = requests.get(
                "https://lrclib.net/api/search",
                params=q_params,
                headers={"User-Agent": "Jellytag/1.0 (https://github.com/jellytag)"},
                timeout=6,
            )
            if resp.status_code == 200:
                for item in (resp.json() or [])[:15]:
                    lid = item.get("id")
                    if lid is not None and lid in lrclib_ids:
                        continue
                    if lid is not None:
                        lrclib_ids.add(lid)
                    lrclib_items.append(item)
            if len(lrclib_items) >= 6:
                break
        except Exception as e:
            print(f"Erreur provider paroles LRCLIB: {e}")

    for item in lrclib_items:
        synced_txt = (item.get("syncedLyrics") or "").strip()
        plain_txt = (item.get("plainLyrics") or "").strip()
        if not synced_txt and not plain_txt:
            continue
        c_title = (item.get("trackName") or "").strip()
        c_artist = (item.get("artistName") or "").strip()
        c_album = (item.get("albumName") or "").strip()
        c_dur = float(item.get("duration") or 0.0)
        if synced_txt:
            _add_candidate("LRCLIB", c_artist, c_title, c_album, c_dur, synced_txt, True)
        elif plain_txt:
            _add_candidate("LRCLIB", c_artist, c_title, c_album, c_dur, plain_txt, False)

    # 2. NetEase Cloud Music (paroles synchronisées .lrc complémentaires)
    try:
        ne_headers = {
            "User-Agent": "Mozilla/5.0",
            "Referer": "https://music.163.com/",
        }
        ne_resp = requests.get(
            "https://music.163.com/api/search/get",
            params={"s": query_str, "type": 1, "limit": 5},
            headers=ne_headers,
            timeout=4,
        )
        if ne_resp.status_code == 200:
            songs = ((ne_resp.json() or {}).get("result") or {}).get("songs") or []
            for song in songs[:4]:
                sid = song.get("id")
                if not sid:
                    continue
                c_title = (song.get("name") or "").strip()
                arts = song.get("artists") or []
                c_artist = ", ".join((a.get("name") or "").strip() for a in arts if a.get("name"))
                c_album = ((song.get("album") or {}).get("name") or "").strip()
                c_dur = float(song.get("duration") or 0.0) / 1000.0
                lyr_r = requests.get(
                    "https://music.163.com/api/song/lyric",
                    params={"id": sid, "lv": 1},
                    headers=ne_headers,
                    timeout=4,
                )
                if lyr_r.status_code != 200:
                    continue
                raw_lrc = (((lyr_r.json() or {}).get("lrc") or {}).get("lyric") or "").strip()
                if not raw_lrc:
                    continue
                is_sync = bool(LRC_TIMESTAMP_RE.search(raw_lrc))
                _add_candidate("NetEase", c_artist, c_title, c_album, c_dur, raw_lrc, is_sync)
    except Exception:
        pass

    # 3. Lyrics.ovh (secours paroles texte brut)
    if clean_artist and clean_title:
        try:
            ovh_url = f"https://api.lyrics.ovh/v1/{requests.utils.quote(clean_artist)}/{requests.utils.quote(clean_title)}"
            ovh_r = requests.get(ovh_url, timeout=5)
            if ovh_r.status_code == 200:
                ovh_txt = ((ovh_r.json() or {}).get("lyrics") or "").strip()
                if ovh_txt:
                    _add_candidate("Lyrics.ovh", clean_artist, clean_title, clean_album, 0.0, ovh_txt, False)
        except Exception:
            pass

    results.sort(key=lambda x: (x["score"] >= 70.0 and x["synced"], x["score"], x["synced"]), reverse=True)
    return results[:15]


def compute_file_sha256(filepath: str) -> str:
    """Calcule l'empreinte SHA-256 complète d'un fichier par blocs."""
    h = hashlib.sha256()
    with open(filepath, "rb") as f:
        for chunk in iter(lambda: f.read(1048576), b""):
            h.update(chunk)
    return h.hexdigest()


def _detect_and_fix_real_audio_container(src_file: str) -> str:
    """Détecte le vrai conteneur/codec via ffprobe et corrige l'extension sans perte si le fichier a été mal nommé."""
    try:
        probe = subprocess.run(
            [
                "ffprobe", "-v", "error",
                "-select_streams", "a:0",
                "-show_entries", "format=format_name:stream=codec_name",
                "-of", "json",
                src_file,
            ],
            capture_output=True,
            text=True,
            timeout=20,
        )
        if probe.returncode != 0 or not probe.stdout:
            return src_file
        info = json.loads(probe.stdout)
        fmt_names = {x.strip().lower() for x in (info.get("format", {}).get("format_name") or "").split(",") if x.strip()}
        streams = info.get("streams") or []
        codec = (streams[0].get("codec_name") or "").strip().lower() if streams else ""

        real_ext = None
        if "ogg" in fmt_names:
            real_ext = "opus" if codec == "opus" else "ogg"
        elif "flac" in fmt_names or codec == "flac":
            real_ext = "flac"
        elif "wav" in fmt_names or codec.startswith("pcm_"):
            real_ext = "wav"
        elif any(k in fmt_names for k in ("m4a", "mp4", "mov", "3gp", "aac")) or codec in ("aac", "alac"):
            real_ext = "m4a"
        elif "mp3" in fmt_names or codec == "mp3":
            real_ext = "mp3"
        elif "asf" in fmt_names or codec.startswith("wmav"):
            real_ext = "wma"
        elif ("matroska" in fmt_names or "webm" in fmt_names) and codec in ("opus", "vorbis"):
            # Remux sans perte WebM/Matroska -> .opus ou .ogg
            target_ext = "opus" if codec == "opus" else "ogg"
            remuxed = f"{os.path.splitext(src_file)[0]}.{target_ext}"
            if remuxed == src_file:
                remuxed = f"{src_file}.{target_ext}"
            rm = subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-i", src_file, "-vn", "-c:a", "copy", remuxed],
                capture_output=True,
                text=True,
                timeout=60,
            )
            if rm.returncode == 0 and os.path.isfile(remuxed) and os.path.getsize(remuxed) > 0:
                if remuxed != src_file:
                    try:
                        os.remove(src_file)
                    except OSError:
                        pass
                return remuxed

        if real_ext:
            cur_ext = os.path.splitext(src_file)[1].lstrip(".").lower()
            if cur_ext != real_ext:
                fixed_path = f"{os.path.splitext(src_file)[0]}.{real_ext}"
                if os.path.exists(fixed_path) and os.path.abspath(fixed_path) != os.path.abspath(src_file):
                    fixed_path = f"{os.path.splitext(src_file)[0]}_fixed.{real_ext}"
                shutil.move(src_file, fixed_path)
                return fixed_path
    except Exception:
        pass
    return src_file


def _repair_mp3_xing_header_if_needed(filepath: str, mutagen_duration: float) -> float:
    """Vérifie si la durée mutagen d'un MP3 diverge de ffprobe (en-tête VBR Xing absent/corrompu) et remuxe sans perte (-c:a copy)."""
    if not filepath.lower().endswith(".mp3") or _is_path_readonly(filepath) or _is_fixed_library_path(filepath):
        return mutagen_duration
    try:
        probe = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filepath],
            capture_output=True,
            text=True,
            timeout=15,
        )
        real_dur = float((probe.stdout or "").strip() or 0.0)
        if real_dur > 0.0 and abs(real_dur - (mutagen_duration or 0.0)) > 2.0:
            tmp_fix = os.path.join("/tmp", f"jellytag_xingfix_{os.getpid()}_{os.path.basename(filepath)}")
            rm = subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-i", filepath, "-c", "copy", "-write_xing", "1", tmp_fix],
                capture_output=True,
                text=True,
                timeout=30,
            )
            if rm.returncode == 0 and os.path.isfile(tmp_fix) and os.path.getsize(tmp_fix) > 0:
                shutil.move(tmp_fix, filepath)
                return real_dur
            if os.path.exists(tmp_fix):
                os.remove(tmp_fix)
    except Exception:
        pass
    return mutagen_duration


def copy_import_file(src_file: str, dest_base_dir: str) -> str:
    """Copie depuis le dossier source vers Jellyfin en normalisant l'arborescence."""
    if not os.path.isfile(src_file) or os.path.getsize(src_file) <= 0:
        raise ValueError("Fichier source vide (0 octet)")
    src_file = _detect_and_fix_real_audio_container(src_file)
    try:
        tags = get_tags(src_file)
    except Exception:
        tags = {}
    if (tags.get("duration") or 0.0) <= 0.0:
        # Tentative de réparation automatique via ffmpeg (en-tête MP3 corrompu ou mauvais conteneur)
        repaired_tmp = f"{src_file}.repaired.mp3"
        try:
            res_ff = subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-err_detect", "ignore_err", "-i", src_file, "-vn", "-c:a", "libmp3lame", "-b:a", "320k", repaired_tmp],
                capture_output=True,
                text=True,
                timeout=120,
            )
            if res_ff.returncode == 0 and os.path.isfile(repaired_tmp) and os.path.getsize(repaired_tmp) > 0:
                shutil.move(repaired_tmp, src_file)
                tags = get_tags(src_file)
        except Exception:
            pass
        finally:
            if os.path.exists(repaired_tmp):
                try:
                    os.remove(repaired_tmp)
                except OSError:
                    pass
    if (tags.get("duration") or 0.0) <= 0.0:
        raise ValueError("Fichier audio illisible ou corrompu (durée 0:00)")
    tags["duration"] = _repair_mp3_xing_header_if_needed(src_file, float(tags.get("duration") or 0.0))
    raw_album = normalize_album_name(tags["album"])
    raw_artist = normalize_artist_name(tags["artist"])
    raw_album_artist = normalize_artist_name(tags["album_artist"])
    raw_title, extracted_track = normalize_track_title(tags["title"])
    existing_track_digits = "".join(filter(str.isdigit, tags["track"] or ""))
    effective_track = tags["track"] if (existing_track_digits and int(existing_track_digits) > 0) else extracted_track

    artist = clean_filename(to_title_case(raw_album_artist or raw_artist or "Artiste Inconnu"))
    album = clean_filename(to_title_case(raw_album)) or "Album Inconnu"
    title = clean_filename(to_title_case(_ZERO_TRACK_PREFIX_RE.sub("", raw_title).strip()))
    track_digits = "".join(filter(str.isdigit, str(effective_track or "").split("/")[0]))
    track_num = int(track_digits) if track_digits else 0
    track_fmt = f"{track_num:02d}" if track_num > 0 else ""

    ext = src_file.lower().split(".")[-1]
    if not title:
        raw_base = os.path.splitext(os.path.basename(src_file))[0]
        if track_num <= 0:
            raw_base = _ZERO_TRACK_PREFIX_RE.sub("", raw_base).strip() or raw_base
        filename = f"{raw_base}.{ext}"
    elif track_fmt:
        filename = f"{track_fmt} - {title}.{ext}"
    else:
        filename = f"{title}.{ext}"

    target_dir = _resolve_ci_album_dir(dest_base_dir, artist, album, create=True)
    target_path = os.path.join(target_dir, filename)

    # Copie depuis la source (préserve l'original)
    shutil.copy2(src_file, target_path)

    # Copie éventuelle du fichier .lrc associé
    src_lrc = find_lrc_file(src_file)
    if src_lrc:
        dst_lrc = get_lrc_filepath(target_path)
        if not os.path.exists(dst_lrc):
            try:
                shutil.copy2(src_lrc, dst_lrc)
            except OSError:
                pass

    raw_genre = normalize_genre(tags["genre"])

    # Nettoyage des tags album/artiste/titre/genre génériques dans le fichier copié
    cleaned_updates = {}
    if tags["album"] != raw_album:
        cleaned_updates["album"] = raw_album
    if tags["artist"] != raw_artist:
        cleaned_updates["artist"] = raw_artist
    if tags["album_artist"] != raw_album_artist:
        cleaned_updates["album_artist"] = raw_album_artist
    if tags["title"] != raw_title:
        cleaned_updates["title"] = raw_title
    if tags["genre"] != raw_genre:
        cleaned_updates["genre"] = raw_genre
    if effective_track and tags["track"] != effective_track:
        cleaned_updates["track_number"] = effective_track
    if cleaned_updates:
        update_tags_and_cover(target_path, cleaned_updates)

    # Copie éventuelle de la pochette du dossier source vers la cible
    src_cover = find_folder_cover(os.path.dirname(src_file))
    if src_cover and not find_folder_cover(target_dir):
        shutil.copy2(src_cover, os.path.join(target_dir, os.path.basename(src_cover)))

    merge_jellyfin_nfo(target_dir, {
        "album": raw_album,
        "artist": artist,
        "year": normalize_year(tags["year"]),
        "genre": raw_genre,
    })
    return target_path

def compute_fingerprint(filepath: str, raw: bool = False, length_sec: int = 60) -> tuple[float, str | list[int]]:
    """Calcule l'empreinte acoustique Chromaprint via fpcalc avec repli PCM ffmpeg si le flux a des frames abîmées."""
    safe_len = max(20, min(180, int(length_sec)))

    def _parse_fp_json(stdout_txt: str) -> tuple[float, str | list[int]] | None:
        if not stdout_txt:
            return None
        try:
            data = json.loads(stdout_txt)
        except (ValueError, TypeError):
            return None
        if not isinstance(data, dict):
            return None
        fp_val = data.get("fingerprint", [] if raw else "")
        valid = (isinstance(fp_val, list) and len(fp_val) > 0) if raw else (isinstance(fp_val, str) and bool(fp_val.strip()))
        if not valid:
            return None
        try:
            dur_val = float(data.get("duration", 0.0) or 0.0)
        except (ValueError, TypeError):
            dur_val = 0.0
        return dur_val, fp_val

    def _probe_duration() -> float:
        try:
            pr = subprocess.run(
                [
                    "ffprobe", "-v", "error",
                    "-show_entries", "format=duration",
                    "-of", "default=noprint_wrappers=1:nokey=1",
                    filepath,
                ],
                capture_output=True, text=True, timeout=10,
            )
            if pr.returncode == 0 and pr.stdout.strip():
                return float(pr.stdout.strip())
        except Exception:
            pass
        return 0.0

    cmd = ["fpcalc", "-json", "-length", str(safe_len)]
    if raw:
        cmd.append("-raw")
    cmd.append(filepath)

    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
    direct_res = _parse_fp_json(proc.stdout)
    if proc.returncode == 0 and direct_res is not None:
        return direct_res

    direct_err = (proc.stderr or "").strip()
    probe_dur = _probe_duration()
    if 0.0 < probe_dur < 3.0 and direct_res is None:
        raise RuntimeError(f"Échec fpcalc : durée trop courte ({probe_dur:.2f}s) pour Chromaprint")

    ff_cmd = [
        "ffmpeg", "-v", "error",
        "-err_detect", "ignore_err",
        "-fflags", "+discardcorrupt",
        "-i", filepath,
        "-vn", "-sn", "-dn",
        "-t", str(safe_len),
        "-ar", "44100", "-ac", "2",
        "-f", "s16le", "pipe:1",
    ]
    fp_cmd = [
        "fpcalc",
        "-format", "s16le", "-rate", "44100", "-channels", "2",
        "-length", str(safe_len),
        "-json",
    ]
    if raw:
        fp_cmd.append("-raw")
    fp_cmd.append("-")

    fb_res = None
    fb_err = ""
    ff_proc = subprocess.Popen(ff_cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    fp_proc = None
    try:
        fp_proc = subprocess.Popen(
            fp_cmd,
            stdin=ff_proc.stdout,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        if ff_proc.stdout is not None:
            ff_proc.stdout.close()
        fb_out, fb_err = fp_proc.communicate(timeout=25)
        try:
            ff_proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            ff_proc.kill()
            ff_proc.wait(timeout=5)
        fb_res = _parse_fp_json(fb_out)
    except Exception as fb_exc:
        if fp_proc is not None and fp_proc.poll() is None:
            fp_proc.kill()
            fp_proc.wait(timeout=5)
        if ff_proc.poll() is None:
            ff_proc.kill()
            ff_proc.wait(timeout=5)
        fb_err = str(fb_exc)
    finally:
        if fp_proc is None and ff_proc.stdout is not None:
            ff_proc.stdout.close()
        if ff_proc.poll() is None:
            ff_proc.kill()
            ff_proc.wait(timeout=5)

    if fb_res is not None:
        final_dur = probe_dur if probe_dur > 0 else fb_res[0]
        print(f"[fpcalc] Repli PCM ffmpeg OK ({os.path.basename(filepath)})", flush=True)
        return final_dur, fb_res[1]

    if direct_res is not None:
        final_dur = probe_dur if probe_dur > 0 else direct_res[0]
        print(f"[fpcalc] Empreinte partielle conservée ({os.path.basename(filepath)})", flush=True)
        return final_dur, direct_res[1]

    raise RuntimeError(f"Échec fpcalc : {direct_err or (fb_err or '').strip() or 'fichier illisible'}")

def lookup_acoustid(filepath: str, api_key: str) -> list[dict]:
    """Identifie une piste par son empreinte audio via AcoustID + MusicBrainz."""
    if not api_key or not api_key.strip():
        raise ValueError("Clé ACOUSTID_API_KEY manquante dans le .env (gratuit sur acoustid.org).")

    duration, fp = compute_fingerprint(filepath, raw=False)
    if not fp or duration <= 0:
        return []

    resp = requests.post(
        "https://api.acoustid.org/v2/lookup",
        data={
            "client": api_key.strip(),
            "duration": int(round(duration)),
            "fingerprint": fp,
            "meta": "recordings releasegroups releases",
        },
        timeout=10,
    )
    if resp.status_code != 200:
        raise RuntimeError(f"Erreur API AcoustID ({resp.status_code})")

    payload = resp.json()
    if payload.get("status") != "ok":
        err_msg = payload.get("error", {}).get("message", "Erreur AcoustID")
        raise RuntimeError(err_msg)

    results = []
    seen = set()

    for match in payload.get("results", []):
        score = round(float(match.get("score", 0.0)) * 100, 1)
        for rec in match.get("recordings", []):
            rec_id = normalize_mbid(rec.get("id", ""))
            rec_dur = round(float(rec.get("duration") or 0.0), 1)
            dur_diff = round(rec_dur - duration, 1) if (rec_dur > 0 and duration > 0) else None
            dur_penalty = 0.0
            if dur_diff is not None:
                abs_d = abs(dur_diff)
                if abs_d > 15.0:
                    dur_penalty = min(25.0, 6.0 + (abs_d - 15.0) * 0.5)
                elif abs_d > 5.0:
                    dur_penalty = min(6.0, (abs_d - 5.0) * 0.6)
            title = rec.get("title", "")
            artists_list = rec.get("artists", [])
            art_id = normalize_mbid(artists_list[0].get("id", "")) if artists_list else ""
            artist = "".join(
                f"{a.get('name', '')}{a.get('joinphrase', '')}" for a in artists_list
            ).strip()

            release_groups = rec.get("releasegroups", [])
            if not release_groups:
                key = (artist, title, "")
                if key not in seen and (title or artist):
                    seen.add(key)
                    results.append({
                        "provider": "AcoustID",
                        "score": round(max(1.0, score - dur_penalty), 1),
                        "fingerprint_score": score,
                        "duration": rec_dur,
                        "duration_diff": dur_diff,
                        "local_duration": round(duration, 1),
                        "title": title,
                        "artist": artist,
                        "album_artist": artist,
                        "album": "",
                        "track_number": "",
                        "year": "",
                        "genre": "",
                        "cover_url": "",
                        "mb_track_id": rec_id,
                        "mb_artist_id": art_id,
                        "mb_album_artist_id": art_id,
                    })
                continue

            for rg in release_groups[:3]:
                album = rg.get("title", "")
                rg_id = normalize_mbid(rg.get("id", ""))
                sec_types = rg.get("secondarytypes") or []
                releases = rg.get("releases", [])
                rel = releases[0] if releases else {}
                rel_id = normalize_mbid(rel.get("id", ""))
                year = str(rel.get("date", {}).get("year", "")) if isinstance(rel.get("date"), dict) else ""

                key = (artist, title, album)
                if key in seen:
                    continue
                seen.add(key)

                is_comp = _is_compilation_release(
                    album=album,
                    album_artist=artist,
                    secondary_types=sec_types,
                )
                base_rg_score = round(score / COMPILATION_SCORE_DIVISOR, 1) if is_comp else score
                rg_score = round(max(1.0, base_rg_score - dur_penalty), 1)

                cover_url = ""
                if rel_id:
                    cover_url = f"https://coverartarchive.org/release/{rel_id}/front-500"
                elif rg_id:
                    cover_url = f"https://coverartarchive.org/release-group/{rg_id}/front-500"

                results.append({
                    "provider": "AcoustID",
                    "score": rg_score,
                    "fingerprint_score": score,
                    "duration": rec_dur,
                    "duration_diff": dur_diff,
                    "local_duration": round(duration, 1),
                    "is_compilation": is_comp,
                    "title": title,
                    "artist": artist,
                    "album_artist": artist,
                    "album": album,
                    "track_number": "",
                    "year": year,
                    "genre": "",
                    "cover_url": cover_url,
                    "mb_track_id": rec_id,
                    "mb_album_id": rel_id,
                    "mb_release_group_id": rg_id,
                    "mb_artist_id": art_id,
                    "mb_album_artist_id": art_id,
                })

    results.sort(key=lambda x: (x["score"], -(abs(x["duration_diff"]) if x.get("duration_diff") is not None else 9999.0)), reverse=True)
    return results[:25]

def compute_fingerprint_tokens(raw_fp: list[int]) -> list[int]:
    """Génère des jetons LSH (12 bits + position) indexables par GIN dans PostgreSQL."""
    if not raw_fp or len(raw_fp) < 10:
        return []
    tokens = []
    limit = min(len(raw_fp), 180)
    for i in range(0, limit, 2):
        val = raw_fp[i] & 0xFFFFFFFF
        masked = ((val >> 4) & 0xF) | (((val >> 12) & 0xF) << 4) | (((val >> 20) & 0xF) << 8)
        tokens.append((i << 12) | masked)
    return tokens