"""
================================================================================
JELLYTAG — CARTE DU PROJET (BACKEND) & CONSIGNES AGENT
================================================================================

CONSIGNES DE COLLABORATION :
- Langue : Français uniquement.
- Format des modifications : Toujours fournir des blocs "Rechercher / Remplacer"
  précis, ciblés et directement applicables (jamais de réécriture complète inutile).
- Fichiers manquants : Ne jamais deviner le contenu d'un fichier non fourni.
  Demander explicitement les fichiers nécessaires listés ci-dessous avant de coder.
- Style : Réponses directes, concises, orientées solution, sans blabla d'introduction.
- Philosophie UX : Les modifications dans les modales (pochettes, rogner/étirer,
  imports, suppressions en mode album) fonctionnent en mode "brouillon" avec
  rollback possible à la fermeture ; l'écriture disque ne se fait qu'au clic sur
  "Enregistrer".
- Robustesse : Ne pas supposer que les fichiers sur disque n'ont pas bougé
  (Jellyfin peut modifier la casse/les dossiers -> utiliser `heal_track_filepath`
  ou `resolve_track_for_edit`).

ARCHITECTURE BACKEND (backend/) :
- main.py                      : Point d'entrée FastAPI, montage des routers et du frontend.
- state.py                     : État global (MUSIC_DIR, TRASH_DIR, COVER_CACHE_DIR,
                                 LIBRARY_VERSION, verrous, sémaphores, auth verify_token,
                                 files de téléchargement / staging audio).
- database.py                  : Connexion SQLAlchemy / PostgreSQL et `get_db`.
- models.py                    : Modèles ORM (TrackCache, TrackFingerprint, ImportHistory...).
- audio_core.py                : Lecture/écriture tags & pochettes, normalisation,
                                 rangement fichiers, génération album.nfo, fpcalc/AcoustID.
- ytdlp.py                     : Moteur yt-dlp bas niveau (recherche, extraction flux,
                                 téléchargement, gestion cookies.txt).

ROUTERS (backend/routers/) :
- routers/auth.py              : Authentification (login / vérification de session).
- routers/tracks.py            : CRUD pistes, stream audio, cover + proxy anti-CORS
                                 (`/proxy-image`), auto-réparation chemins (`heal_track_filepath`),
                                 autocomplétion, renommage de champs, soft-delete/restore,
                                 recherche AcoustID.
- routers/albums.py            : Mise à jour d'albums en lot (`/update`), fusion (`/merge`),
                                 suggestion de pochette (`/suggest-cover`), réconciliation
                                 tracklist API (`/reconcile-tracklist`).
- routers/artists.py           : Gestion des photos d'artistes (`folder.jpg`).
- routers/library.py           : Vue paginée/filtrée `/api/library/view`, stats KPI et atlas.
- routers/providers.py         : Recherche métadonnées/pochettes (iTunes, Deezer, MusicBrainz).
- routers/ytdlp.py             : Endpoints recherche streamée, preview, staging, téléchargement
                                 direct/playlist et file serveur (album missing/upgrade).
- routers/duplicates.py        : Détection/résolution des doublons et empreintes audio.
- routers/system.py            : Scan `/music`, import depuis sources, historique, statut des
                                 tâches et paramètres (clé AcoustID, cookies).

SERVICES (backend/services/) :
- services/cover_atlas.py          : Génération/MAJ de l'atlas de miniatures et sélection
                                     de la meilleure pochette d'album.
- services/library_catalog.py      : Agrégation/tri/filtrage des vues pistes, albums, artistes.
- services/media_organizer.py      : Nettoyage des dossiers orphelins (`cleanup_orphan_directories`).
- services/provider_matcher.py     : Scoring et mise en correspondance des résultats providers.
- services/search_query.py         : Parsing de la syntaxe de recherche (`"casse"`, `/exact/`).
- services/tracklist_reconciler.py : Correspondance pistes locales <-> tracklist API.
================================================================================
"""

import logging
import math
import os
import shutil
import struct
import threading
import time
import uuid
import zlib
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from sqlalchemy.orm import Session
from . import audio_core, database, models
from . import state as app_state
from .routers import (
    albums as albums_router,
    artists as artists_router,
    auth as auth_router,
    duplicates as duplicates_router,
    library as library_router,
    providers as providers_router,
    system as system_router,
    tracks as tracks_router,
    ytdlp as ytdlp_router,
)
from .services.cover_atlas import prebuild_atlas_pages_background

app_state.install_console_tee()
print("[Boot] Initializing Jellytag engine...", flush=True)
models.Base.metadata.create_all(bind=database.engine)


_BOT_PROBE_PATTERNS = (
    "/.env", ".php", ".sql", ".bak", ".ini", ".properties",
    "wp-config", "wp-konfig", "aws", "credentials", "s3-",
    "terraform", "firebase", "gcp-", "claude_desktop_config",
)


class _Suppress200Filter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple) and len(record.args) >= 5:
            status_code = record.args[4]
            if status_code in (200, 206, 304):
                return False
            if status_code == 404:
                path_str = str(record.args[2] or "").lower()
                if any(pat in path_str for pat in _BOT_PROBE_PATTERNS):
                    return False
        msg = record.getMessage()
        return not any(code in msg for code in ('" 200', '" 206', '" 304', ' 200 OK', ' 206 Partial'))


_access_logger = logging.getLogger("uvicorn.access")
if not any(isinstance(f, _Suppress200Filter) for f in _access_logger.filters):
    _access_logger.addFilter(_Suppress200Filter())

app = FastAPI(title="Jellytag")
app.add_middleware(GZipMiddleware, minimum_size=1024)


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    import traceback
    traceback.print_exc()
    print(f"[ERROR] {request.method} {request.url.path} -> {type(exc).__name__}: {exc}", flush=True)
    return JSONResponse(status_code=500, content={"detail": f"{type(exc).__name__}: {exc}"})


for _router in (
    auth_router.router,
    library_router.router,
    tracks_router.router,
    albums_router.router,
    artists_router.router,
    providers_router.router,
    ytdlp_router.router,
    duplicates_router.router,
    system_router.router,
):
    app.include_router(_router)


def ensure_db_indexes(db: Session):
    """Active pg_trgm, ajoute les colonnes manquantes et crée les index GIN / B-Tree."""
    statements = [
        "CREATE EXTENSION IF NOT EXISTS pg_trgm;",
        "CREATE EXTENSION IF NOT EXISTS unaccent;",
        """CREATE OR REPLACE FUNCTION normalize_match_text(val text, kind text DEFAULT 'title')
        RETURNS text
        LANGUAGE plpgsql
        IMMUTABLE
        AS $$
        DECLARE
            s text := lower(unaccent(coalesce(val, '')));
        BEGIN
            s := regexp_replace(s, '\\[[^\\]]*\\]|\\([^\\)]*\\)', ' ', 'g');
            IF kind = 'title' THEN
                s := regexp_replace(s, '\\m(remaster(ed)?|live|deluxe|edition|version|edit|mix|acoustic|demo|bonus|explicit|clean|feat\\.?|ft\\.?)\\M', ' ', 'gi');
            END IF;
            s := regexp_replace(s, '[^a-z0-9]+', ' ', 'g');
            RETURN trim(regexp_replace(s, '\\s+', ' ', 'g'));
        END;
        $$;""",
        """CREATE OR REPLACE FUNCTION chromaprint_similarity(a bytea, b bytea)
        RETURNS float
        LANGUAGE plpgsql
        IMMUTABLE
        AS $$
        DECLARE
            len_a int := coalesce(octet_length(a), 0);
            len_b int := coalesce(octet_length(b), 0);
            n_bytes int := least(len_a, len_b);
            n_words int := n_bytes / 4;
            i int := 0;
            diff_bits int := 0;
            x bigint;
        BEGIN
            IF n_words < 10 THEN
                RETURN 0.0;
            END IF;
            WHILE i < n_bytes LOOP
                x := (
                    ((get_byte(a, i) # get_byte(b, i))::bigint << 24) |
                    ((get_byte(a, i + 1) # get_byte(b, i + 1))::bigint << 16) |
                    ((get_byte(a, i + 2) # get_byte(b, i + 2))::bigint << 8) |
                    (get_byte(a, i + 3) # get_byte(b, i + 3))::bigint
                );
                x := x - ((x >> 1) & 1431655765);
                x := (x & 858993459) + ((x >> 2) & 858993459);
                x := (x + (x >> 4)) & 252645135;
                x := x + (x >> 8);
                x := x + (x >> 16);
                diff_bits := diff_bits + (x & 63);
                i := i + 4;
            END LOOP;
            RETURN greatest(0.0, 1.0 - (diff_bits::float / (n_words * 32)::float));
        END;
        $$;""",
        """CREATE TABLE IF NOT EXISTS ignored_duplicates (
            mode VARCHAR NOT NULL,
            pair_key VARCHAR NOT NULL,
            PRIMARY KEY (mode, pair_key)
        );""",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS cover_hash VARCHAR DEFAULT '';",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS cover_dimensions VARCHAR DEFAULT '';",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS file_size BIGINT DEFAULT 0;",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS has_lrc BOOLEAN;",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS has_synced_lrc BOOLEAN;",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS subtitle VARCHAR DEFAULT '';",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS bpm INTEGER DEFAULT 0;",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS mb_track_id VARCHAR DEFAULT '';",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS mb_album_id VARCHAR DEFAULT '';",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS mb_release_group_id VARCHAR DEFAULT '';",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS mb_artist_id VARCHAR DEFAULT '';",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS library_id INTEGER;",
        "CREATE INDEX IF NOT EXISTS ix_tracks_library_id ON tracks (library_id);",
        "ALTER TABLE import_sources ADD COLUMN IF NOT EXISTS target_library_id INTEGER;",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS mb_album_artist_id VARCHAR DEFAULT '';",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS norm_title VARCHAR GENERATED ALWAYS AS (normalize_match_text(title, 'title')) STORED;",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS norm_artist VARCHAR GENERATED ALWAYS AS (normalize_match_text(artist, 'artist')) STORED;",
        "ALTER TABLE tracks ADD COLUMN IF NOT EXISTS norm_album VARCHAR GENERATED ALWAYS AS (normalize_match_text(album, 'album')) STORED;",
        "CREATE INDEX IF NOT EXISTS ix_tracks_trgm_norm_title ON tracks USING gin (norm_title gin_trgm_ops);",
        "CREATE INDEX IF NOT EXISTS ix_tracks_trgm_norm_artist ON tracks USING gin (norm_artist gin_trgm_ops);",
        "CREATE INDEX IF NOT EXISTS ix_tracks_trgm_norm_album ON tracks USING gin (norm_album gin_trgm_ops);",
        """ALTER TABLE tracks ADD COLUMN IF NOT EXISTS codec VARCHAR GENERATED ALWAYS AS (
            CASE lower(coalesce(substring(filepath from '\\.([^\\.]+)$'), ''))
                WHEN 'm4a' THEN 'AAC'
                WHEN 'mp4' THEN 'AAC'
                WHEN 'aac' THEN 'AAC'
                WHEN 'opus' THEN 'OPUS'
                WHEN 'ogg' THEN 'OGG'
                WHEN 'mp3' THEN 'MP3'
                WHEN 'flac' THEN 'FLAC'
                WHEN 'wav' THEN 'WAV'
                WHEN 'wma' THEN 'WMA'
                ELSE upper(coalesce(substring(filepath from '\\.([^\\.]+)$'), ''))
            END
        ) STORED;""",
        """ALTER TABLE tracks ADD COLUMN IF NOT EXISTS quality_tier VARCHAR GENERATED ALWAYS AS (
            CASE
                WHEN lower(coalesce(substring(filepath from '\.([^\.]+)$'), '')) IN ('flac', 'wav', 'alac', 'aiff') THEN 'high'
                WHEN GREATEST(coalesce(bitrate, 0), CASE WHEN coalesce(file_size, 0) > 0 AND coalesce(duration, 0) > 0 THEN ((file_size * 8.0) / (duration * 1000.0))::int ELSE 0 END) <= 0 THEN 'low'
                WHEN lower(coalesce(substring(filepath from '\.([^\.]+)$'), '')) IN ('m4a', 'mp4', 'aac', 'opus', 'ogg') THEN
                    CASE WHEN GREATEST(coalesce(bitrate, 0), CASE WHEN coalesce(file_size, 0) > 0 AND coalesce(duration, 0) > 0 THEN ((file_size * 8.0) / (duration * 1000.0))::int ELSE 0 END) < 96 THEN 'low' WHEN GREATEST(coalesce(bitrate, 0), CASE WHEN coalesce(file_size, 0) > 0 AND coalesce(duration, 0) > 0 THEN ((file_size * 8.0) / (duration * 1000.0))::int ELSE 0 END) < 160 THEN 'medium' ELSE 'high' END
                ELSE
                    CASE WHEN GREATEST(coalesce(bitrate, 0), CASE WHEN coalesce(file_size, 0) > 0 AND coalesce(duration, 0) > 0 THEN ((file_size * 8.0) / (duration * 1000.0))::int ELSE 0 END) < 128 THEN 'low' WHEN GREATEST(coalesce(bitrate, 0), CASE WHEN coalesce(file_size, 0) > 0 AND coalesce(duration, 0) > 0 THEN ((file_size * 8.0) / (duration * 1000.0))::int ELSE 0 END) < 192 THEN 'medium' ELSE 'high' END
            END
        ) STORED;""",
        """ALTER TABLE tracks ADD COLUMN IF NOT EXISTS cover_min_dim INTEGER GENERATED ALWAYS AS (
            CASE
                WHEN coalesce(has_cover, FALSE) = FALSE OR coalesce(cover_dimensions, '') !~ '^[0-9]+[x×][0-9]+$' THEN 0
                ELSE LEAST(
                    split_part(replace(lower(cover_dimensions), '×', 'x'), 'x', 1)::int,
                    split_part(replace(lower(cover_dimensions), '×', 'x'), 'x', 2)::int
                )
            END
        ) STORED;""",
        """ALTER TABLE tracks ADD COLUMN IF NOT EXISTS is_low_cover BOOLEAN GENERATED ALWAYS AS (
            CASE
                WHEN coalesce(has_cover, FALSE) = FALSE OR coalesce(cover_dimensions, '') !~ '^[0-9]+[x×][0-9]+$' THEN FALSE
                ELSE (
                    LEAST(
                        split_part(replace(lower(cover_dimensions), '×', 'x'), 'x', 1)::int,
                        split_part(replace(lower(cover_dimensions), '×', 'x'), 'x', 2)::int
                    ) < 400
                    OR (
                        LEAST(
                            split_part(replace(lower(cover_dimensions), '×', 'x'), 'x', 1)::int,
                            split_part(replace(lower(cover_dimensions), '×', 'x'), 'x', 2)::int
                        ) > 0
                        AND (
                            GREATEST(
                                split_part(replace(lower(cover_dimensions), '×', 'x'), 'x', 1)::int,
                                split_part(replace(lower(cover_dimensions), '×', 'x'), 'x', 2)::int
                            )::float
                            / LEAST(
                                split_part(replace(lower(cover_dimensions), '×', 'x'), 'x', 1)::int,
                                split_part(replace(lower(cover_dimensions), '×', 'x'), 'x', 2)::int
                            )::float
                        ) > 1.10
                    )
                )
            END
        ) STORED;""",
        "ALTER TABLE track_fingerprints ADD COLUMN IF NOT EXISTS fp_tokens BIGINT[];",
        "CREATE INDEX IF NOT EXISTS ix_track_fingerprints_fp_tokens ON track_fingerprints USING gin (fp_tokens);",
        """CREATE TABLE IF NOT EXISTS cover_atlas_slots (
            slot_index INTEGER PRIMARY KEY,
            cover_hash VARCHAR NOT NULL
        );""",
        "CREATE INDEX IF NOT EXISTS ix_cover_atlas_slots_hash ON cover_atlas_slots (cover_hash);",
        "CREATE INDEX IF NOT EXISTS ix_tracks_artist_album ON tracks (artist, album);",
        "CREATE INDEX IF NOT EXISTS ix_tracks_lower_artist ON tracks (lower(trim(artist)));",
        "CREATE INDEX IF NOT EXISTS ix_tracks_lower_album_artist ON tracks (lower(trim(album_artist)));",
        "CREATE INDEX IF NOT EXISTS ix_tracks_lower_album ON tracks (lower(trim(album)));",
        "CREATE INDEX IF NOT EXISTS ix_tracks_last_modified_desc ON tracks (last_modified DESC NULLS LAST);",
        "CREATE INDEX IF NOT EXISTS ix_tracks_cover_hash ON tracks (cover_hash);",
        "CREATE INDEX IF NOT EXISTS ix_tracks_kpi_flags ON tracks (has_cover, is_low_cover, quality_tier, has_lrc);",
        "CREATE INDEX IF NOT EXISTS ix_tracks_trgm_title ON tracks USING gin (lower(coalesce(title, '')) gin_trgm_ops);",
        "CREATE INDEX IF NOT EXISTS ix_tracks_trgm_artist ON tracks USING gin (lower(coalesce(artist, '')) gin_trgm_ops);",
        "CREATE INDEX IF NOT EXISTS ix_tracks_trgm_album ON tracks USING gin (lower(coalesce(album, '')) gin_trgm_ops);",
        "CREATE INDEX IF NOT EXISTS ix_import_history_created_at ON import_history (created_at DESC);",
        """DELETE FROM track_fingerprints tf
        WHERE tf.track_id IS NULL
           OR NOT EXISTS (SELECT 1 FROM tracks tc WHERE tc.id = tf.track_id);""",
        "ALTER TABLE track_fingerprints ALTER COLUMN track_id SET NOT NULL;",
        """DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1
                FROM pg_constraint
                WHERE contype = 'f'
                  AND conrelid = 'track_fingerprints'::regclass
                  AND confrelid = 'tracks'::regclass
            ) THEN
                ALTER TABLE track_fingerprints
                ADD CONSTRAINT fk_track_fingerprints_track_id
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE;
            END IF;
        END $$;""",
    ]
    for stmt in statements:
        try:
            db.connection().exec_driver_sql(stmt)
            db.commit()
        except Exception as e:
            db.rollback()
            print(f"Info index DB: {e}")


@app.get("/api/boot-status")
def get_server_boot_status(since_seq: int = 0):
    return app_state.get_boot_snapshot(since_seq=since_seq)


@app.on_event("startup")
def init_defaults():
    # 1. Restauration éventuelle du dossier musical personnalisé + compte admin (< 20 ms)
    db_fast = database.SessionLocal()
    try:
        libs_rows = db_fast.query(models.MusicLibrary).order_by(models.MusicLibrary.sort_order.asc(), models.MusicLibrary.id.asc()).all()
        if not libs_rows:
            row_m = db_fast.query(models.AppSetting).filter_by(key="music_dir").first()
            init_dir = os.path.abspath(row_m.value.strip()) if (row_m and (row_m.value or "").strip() and os.path.isdir(os.path.abspath(row_m.value.strip()))) else os.path.abspath(app_state.MUSIC_DIR)
            if os.path.isdir(init_dir):
                def_lib = models.MusicLibrary(name="Bibliothèque principale", path=init_dir, is_default=True, sort_order=0)
                db_fast.add(def_lib)
                db_fast.commit()
                db_fast.refresh(def_lib)
                libs_rows = [def_lib]
        if libs_rows:
            app_state.set_music_libraries([{"id": l.id, "name": l.name, "path": l.path, "is_default": l.is_default, "is_fixed": bool(getattr(l, "is_fixed", False)), "sort_order": l.sort_order} for l in libs_rows])
        user = db_fast.query(models.User).first()
        if not user:
            db_fast.add(models.User(username=app_state.DEFAULT_USER, hashed_password=app_state.hash_password(app_state.DEFAULT_PASS)))
        else:
            user.username = app_state.DEFAULT_USER
            user.hashed_password = app_state.hash_password(app_state.DEFAULT_PASS)
        db_fast.commit()
    finally:
        db_fast.close()

    def auto_import_loop():
        while True:
            time.sleep(60)
            if not app_state.BOOT_STATE.get("ready") or app_state.TASK_STATUS["import"]["running"]:
                continue
            db_loop = database.SessionLocal()
            try:
                auto_sources = db_loop.query(models.ImportSource).filter_by(auto_import=True).all()
                if auto_sources:
                    system_router.run_import_job([s.path for s in auto_sources], trigger_mode="auto")
            finally:
                db_loop.close()

    def background_boot_sequence():
        try:
            app_state.set_boot_progress(
                percent=6,
                phase="Nettoyage & préparation du stockage",
                detail="Purge de la corbeille temporaire...",
                log_line="[Boot] HTTP server listening — starting background services...",
            )
            if os.path.isdir(app_state.TRASH_DIR):
                shutil.rmtree(app_state.TRASH_DIR, ignore_errors=True)

            db = database.SessionLocal()
            try:
                schema_ver = "2026-12-22-v1"
                schema_row = db.query(models.AppSetting).filter_by(key="db_schema_version").first()
                if not schema_row or schema_row.value != schema_ver:
                    app_state.set_boot_progress(
                        percent=12,
                        phase="Schéma & index PostgreSQL",
                        detail="Vérification des extensions pg_trgm et index B-Tree...",
                        log_line="[DB] Checking PostgreSQL tables, columns, and indexes...",
                    )
                    ensure_db_indexes(db)
                    if schema_row:
                        schema_row.value = schema_ver
                    else:
                        db.add(models.AppSetting(key="db_schema_version", value=schema_ver))
                    db.commit()
                else:
                    app_state.set_boot_progress(
                        percent=16,
                        phase="Schéma & index PostgreSQL",
                        detail="Schéma déjà à jour.",
                        log_line=f"[DB] Schema up to date ({schema_ver}) — skipped.",
                    )

                try:
                    vbr_row = db.query(models.AppSetting).filter_by(key="vbr_recalibration_v1").first()
                    if not vbr_row or vbr_row.value != "1":
                        fixed = 0
                        for vt in db.query(models.TrackCache).filter(models.TrackCache.file_size > 32768).all():
                            dur_v = float(vt.duration or 0.0)
                            est = int(round((float(vt.file_size) * 8.0) / (dur_v * 1000.0))) if dur_v > 0 else 0
                            ext_l = (vt.filepath or "").lower().rsplit(".", 1)[-1] if "." in (vt.filepath or "") else ""
                            is_ll = ext_l in ("flac", "wav", "alac", "aiff")
                            if dur_v <= 0 or est < 45 or (not is_ll and est > 1800):
                                if vt.filepath and os.path.isfile(vt.filepath):
                                    r_dur = audio_core.probe_true_audio_duration(vt.filepath)
                                    if r_dur > 0.5:
                                        vt.duration = r_dur
                                        vt.bitrate = max(1, int(round((float(vt.file_size) * 8.0) / (r_dur * 1000.0))))
                                        fixed += 1
                            elif int(vt.bitrate or 0) <= 128 and 150 <= est <= 1600 and est > int(vt.bitrate or 0):
                                vt.bitrate = est
                                fixed += 1
                        if vbr_row:
                            vbr_row.value = "1"
                        else:
                            db.add(models.AppSetting(key="vbr_recalibration_v1", value="1"))
                        if fixed:
                            print(f"[Audio] {fixed} {'piste VBR recalibrée' if fixed == 1 else 'pistes VBR recalibrées'}.", flush=True)
                    for lt in db.query(models.TrackCache).filter(models.TrackCache.library_id == None).all():
                        if lt.filepath:
                            ml = app_state.resolve_music_library_for_path(lt.filepath)
                            if ml and ml.get("id"):
                                lt.library_id = int(ml["id"])
                    db.commit()
                except Exception:
                    db.rollback()

                app_state.set_boot_progress(
                    percent=18,
                    phase="Index acoustiques Chromaprint",
                    detail="Synchronisation des jetons d'empreintes LSH...",
                )
                duplicates_router.backfill_missing_fp_tokens(db)

                missing_sizes = db.query(models.TrackCache).filter(
                    (models.TrackCache.file_size == None) | (models.TrackCache.file_size == 0)
                ).all()
                if missing_sizes:
                    app_state.set_boot_progress(
                        percent=22,
                        phase="Métadonnées fichiers",
                        detail=f"Calcul de la taille sur {len(missing_sizes)} {'fichier' if len(missing_sizes) == 1 else 'fichiers'}...",
                        log_line=f"[FS] Updating disk size on {len(missing_sizes)} {'track' if len(missing_sizes) == 1 else 'tracks'}...",
                    )
                    for ms in missing_sizes:
                        if ms.filepath and os.path.exists(ms.filepath):
                            try:
                                ms.file_size = os.path.getsize(ms.filepath)
                            except OSError:
                                ms.file_size = 0
                    db.commit()

                lrc_bf_row = db.query(models.AppSetting).filter_by(key="lyrics_backfill_v3").first()
                if not lrc_bf_row or lrc_bf_row.value != "1":
                    all_db_tracks = db.query(models.TrackCache).all()
                    tot_tr = max(1, len(all_db_tracks))
                    app_state.set_boot_progress(
                        percent=26,
                        phase="Indexation initiale des paroles",
                        detail=f"0 / {tot_tr} pistes vérifiées",
                        log_line="[Lyrics] Full check of lyrics (.lrc & tags) across library...",
                    )
                    for idx_tr, tr in enumerate(all_db_tracks, 1):
                        try:
                            disk_fp = tracks_router.heal_track_filepath(db, tr)
                            if disk_fp and os.path.isfile(disk_fp):
                                has_l, has_s = audio_core.sync_lyrics_bidirectional(disk_fp)
                                tr.has_lrc = has_l
                                tr.has_synced_lrc = has_s
                            elif not tr.filepath:
                                tr.has_lrc = False
                                tr.has_synced_lrc = False
                        except Exception as lrc_err:
                            print(f"[Lyrics] Info lecture paroles ({tr.filepath}): {lrc_err}", flush=True)
                        if idx_tr % 100 == 0 or idx_tr == tot_tr:
                            app_state.set_boot_progress(
                                percent=26 + int(round((idx_tr / tot_tr) * 14)),
                                detail=f"Paroles vérifiées : {idx_tr} / {tot_tr}",
                            )
                        if idx_tr % 250 == 0:
                            db.commit()
                    if lrc_bf_row:
                        lrc_bf_row.value = "1"
                    else:
                        db.add(models.AppSetting(key="lyrics_backfill_v3", value="1"))
                    db.commit()
                else:
                    app_state.set_boot_progress(
                        percent=32,
                        phase="Vérification rapide des pistes & paroles",
                        detail="Contrôle d'intégrité des chemins audio...",
                        log_line="[Library] Quick check of audio paths and .lrc files...",
                    )
                    dirty_lrc = False
                    all_cached = db.query(models.TrackCache).all()
                    tot_c = max(1, len(all_cached))
                    for idx_c, tr in enumerate(all_cached, 1):
                        if not tr.filepath:
                            continue
                        disk_fp = tr.filepath if os.path.isfile(tr.filepath) else tracks_router.resolve_disk_audio_path(tr.filepath)
                        if not disk_fp:
                            continue
                        if disk_fp != tr.filepath:
                            conflict = db.query(models.TrackCache).filter(models.TrackCache.filepath == disk_fp, models.TrackCache.id != tr.id).first()
                            if not conflict:
                                tr.filepath = disk_fp
                                tr.filename = os.path.basename(disk_fp)
                                dirty_lrc = True
                        lrc_on_disk = audio_core.find_lrc_file(disk_fp)
                        if tr.has_lrc is None or tr.has_synced_lrc is None or (bool(lrc_on_disk) and not tr.has_lrc):
                            lyr_txt, _ = audio_core.extract_lyrics(disk_fp)
                            tr.has_lrc = bool(lyr_txt)
                            tr.has_synced_lrc = audio_core.is_synced_lyrics(lyr_txt)
                            dirty_lrc = True
                        if idx_c % 600 == 0 or idx_c == tot_c:
                            app_state.set_boot_progress(
                                percent=32 + int(round((idx_c / tot_c) * 10)),
                                detail=f"Pistes inspectées : {idx_c} / {tot_c}",
                            )
                    if dirty_lrc:
                        db.commit()

                if not db.query(models.ImportSource).first() and os.path.exists(app_state.IMPORT_DIR):
                    db.add(models.ImportSource(path=app_state.IMPORT_DIR, auto_import=False))
                    db.commit()
            finally:
                db.close()

            def _on_thumb_step(done_t: int, tot_t: int):
                pct_t = 44 + int(round((done_t / max(1, tot_t)) * 24))
                app_state.set_boot_progress(
                    percent=pct_t,
                    phase="Préparation du cache de miniatures",
                    detail=f"Extraction des pochettes : {done_t} / {tot_t}",
                )

            def _on_atlas_step(done_p: int, tot_p: int):
                pct_p = 68 + int(round((done_p / max(1, tot_p)) * 30))
                app_state.set_boot_progress(
                    percent=pct_p,
                    phase="Assemblage des planches d'atlas HD",
                    detail=f"Planche {done_p} / {tot_p}",
                )

            app_state.set_boot_progress(
                percent=44,
                phase="Assemblage des planches d'atlas HD",
                detail="Synchronisation des emplacements de pochettes...",
                log_line="[Atlas] Preparing thumbnails and assembling cover atlas sheets...",
            )
            prebuild_atlas_pages_background(
                strict=False,
                on_progress=_on_atlas_step,
                on_thumb_progress=_on_thumb_step,
            )

            db_art = database.SessionLocal()
            try:
                artists_router.warm_artist_photos_cache(db_art)
            finally:
                db_art.close()

            app_state.bump_library_version()
            app_state.set_boot_progress(
                percent=100,
                phase="Jellytag est prêt",
                detail="Ouverture de la bibliothèque...",
                ready=True,
                log_line="[OK] Startup complete — library and cover atlas sheets ready.",
            )
            if os.getenv("SCAN_AT_STARTUP", "false").strip().lower() in ("1", "true", "yes", "on"):
                if app_state.get_music_libraries():
                    print("[Boot] SCAN_AT_STARTUP=true — launching startup library scan...", flush=True)
                    threading.Thread(target=system_router.run_scan_job, args=(False, True), daemon=True).start()
        except Exception as boot_err:
            import traceback
            traceback.print_exc()
            app_state.set_boot_progress(
                percent=100,
                phase="Démarrage terminé avec avertissement",
                detail=str(boot_err),
                ready=True,
                error=str(boot_err),
                log_line=f"[ERROR] Initialization error: {boot_err}",
            )

    threading.Thread(target=background_boot_sequence, daemon=True).start()
    threading.Thread(target=auto_import_loop, daemon=True).start()
    threading.Thread(target=ytdlp_router.download_queue_worker_loop, daemon=True).start()


# --- SERVEUR FRONTEND & PWA ---
app.mount("/static", StaticFiles(directory="frontend"), name="static")


def _render_pwa_icon_png(size: int) -> bytes:
    os.makedirs(app_state.COVER_CACHE_DIR, exist_ok=True)
    out_path = os.path.join(app_state.COVER_CACHE_DIR, f"jellytag_icon_{size}.png")
    if os.path.exists(out_path):
        with open(out_path, "rb") as f:
            return f.read()

    bg = (9, 14, 26)
    primary = (59, 130, 246)
    secondary = (56, 189, 248)

    def sample_color(px: float, py: float) -> tuple[int, int, int]:
        pad = size * 0.14
        inner = size - 2.0 * pad
        x = (px - pad) * 24.0 / inner
        y = (py - pad) * 24.0 / inner
        if x < 0.0 or x > 24.0 or y < 0.0 or y > 24.0:
            return bg
        if (x - 11.0) ** 2 + (y - 11.0) ** 2 <= 9.0 or (x - 16.0) ** 2 + (y - 19.0) ** 2 <= 9.0:
            return secondary
        if 17.0 <= x <= 19.0 and 13.0 <= y <= 19.0:
            return secondary
        if (18.0 <= x <= 21.0 and 12.0 <= y <= 14.0) or (x - 18.0) ** 2 + (y - 13.0) ** 2 <= 1.0 or (x - 21.0) ** 2 + (y - 13.0) ** 2 <= 1.0:
            return secondary
        if math.hypot(x - 11.0, y - 11.0) <= 9.0:
            if (x < 12.0 and y < 12.0) or (y <= 11.0 and x <= 19.0) or (x <= 11.0 and y <= 19.0):
                return primary
            if (x - 19.0) ** 2 + (y - 10.0) ** 2 <= 1.0 or (x - 11.0) ** 2 + (y - 19.0) ** 2 <= 1.0:
                return primary
        return bg

    raw_rows = bytearray()
    for py in range(size):
        raw_rows.append(0)
        for px in range(size):
            r_sum = g_sum = b_sum = 0
            for oy in (0.25, 0.75):
                for ox in (0.25, 0.75):
                    c = sample_color(px + ox, py + oy)
                    r_sum += c[0]
                    g_sum += c[1]
                    b_sum += c[2]
            raw_rows.extend((r_sum >> 2, g_sum >> 2, b_sum >> 2))

    def _chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    png_bytes = b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(bytes(raw_rows), 6)) + _chunk(b"IEND", b"")
    tmp_path = f"{out_path}.{uuid.uuid4().hex}.tmp"
    with open(tmp_path, "wb") as f:
        f.write(png_bytes)
    os.replace(tmp_path, out_path)
    return png_bytes


@app.get("/icon-{size}.png", include_in_schema=False)
def serve_pwa_icon(size: int):
    if size not in (180, 192, 512):
        raise HTTPException(status_code=404, detail="Taille d'icône non supportée")
    return Response(content=_render_pwa_icon_png(size), media_type="image/png", headers={"Cache-Control": "public, max-age=604800"})


@app.get("/manifest.json", include_in_schema=False)
def serve_manifest():
    return FileResponse("frontend/manifest.json", media_type="application/manifest+json", headers={"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"})


@app.get("/sw.js", include_in_schema=False)
def serve_service_worker():
    return FileResponse("frontend/sw.js", media_type="application/javascript", headers={"Service-Worker-Allowed": "/", "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"})


@app.get("/favicon.ico", include_in_schema=False)
def serve_favicon():
    if os.path.isfile("frontend/favicon.ico"):
        return FileResponse("frontend/favicon.ico", media_type="image/x-icon")
    return FileResponse("frontend/favicon.svg", media_type="image/svg+xml")


@app.get("/")
def serve_index():
    return FileResponse("frontend/index.html")