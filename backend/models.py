from sqlalchemy import Column, Integer, BigInteger, String, Float, Boolean, DateTime, LargeBinary, ForeignKey
from sqlalchemy.ext.declarative import declarative_base
from datetime import datetime

Base = declarative_base()

class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True, index=True)
    username = Column(String, unique=True, index=True)
    hashed_password = Column(String)

class MusicLibrary(Base):
    __tablename__ = "music_libraries"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, unique=True, index=True)
    path = Column(String, unique=True, index=True)
    is_default = Column(Boolean, default=False)
    is_fixed = Column(Boolean, default=False)
    sort_order = Column(Integer, default=0)


class TrackCache(Base):
    __tablename__ = "tracks"

    id = Column(Integer, primary_key=True, index=True)
    library_id = Column(Integer, nullable=True, index=True)
    filepath = Column(String, unique=True, index=True)
    filename = Column(String)

    title = Column(String, index=True, default="")
    subtitle = Column(String, default="")
    artist = Column(String, index=True, default="")
    album_artist = Column(String, index=True, default="")
    album = Column(String, index=True, default="")
    track_number = Column(String, default="")
    year = Column(String, default="")
    genre = Column(String, default="")

    bitrate = Column(Integer, default=0)
    is_vbr = Column(Boolean, default=False)
    duration = Column(Float, default=0.0)
    file_size = Column(BigInteger, default=0)
    last_modified = Column(DateTime, default=datetime.utcnow)
    has_cover = Column(Boolean, default=False)
    cover_hash = Column(String, default="")
    cover_dimensions = Column(String, default="")
    has_nfo = Column(Boolean, default=False)

    @property
    def codec(self) -> str:
        fp = (self.filepath or "").strip()
        if "." not in fp:
            return ""
        ext = fp.rsplit(".", 1)[-1].lower()
        mapping = {
            "m4a": "AAC",
            "mp4": "AAC",
            "aac": "AAC",
            "opus": "OPUS",
            "ogg": "OGG",
            "mp3": "MP3",
            "flac": "FLAC",
            "wav": "WAV",
            "wma": "WMA",
        }
        return mapping.get(ext, ext.upper())

    @property
    def quality_tier(self) -> str:
        fmt = self.codec
        if fmt in ("FLAC", "WAV", "ALAC", "AIFF"):
            return "high"
        br = int(self.bitrate or 0)
        if br <= 0 and (self.file_size or 0) > 0 and (self.duration or 0) > 0:
            br = int(round((float(self.file_size) * 8.0) / (float(self.duration) * 1000.0)))
        if br <= 0:
            return "low"
        eff_br = int(round(br * 1.15)) if bool(getattr(self, "is_vbr", False)) else br
        if fmt in ("AAC", "OPUS", "OGG"):
            return "low" if eff_br < 96 else ("medium" if eff_br < 160 else "high")
        return "low" if eff_br < 128 else ("medium" if eff_br < 192 else "high")

    @property
    def cover_min_dim(self) -> int:
        if not self.has_cover or not self.cover_dimensions:
            return 0
        raw = str(self.cover_dimensions).lower().replace("×", "x")
        if "x" not in raw:
            return 0
        try:
            w, h = [int(p) for p in raw.split("x", 1)]
            return min(w, h) if (w > 0 and h > 0) else 0
        except ValueError:
            return 0

    @property
    def is_low_cover(self) -> bool:
        if not self.has_cover or not self.cover_dimensions:
            return False
        raw = str(self.cover_dimensions).lower().replace("×", "x")
        if "x" not in raw:
            return False
        try:
            w, h = [int(p) for p in raw.split("x", 1)]
            lo, hi = min(w, h), max(w, h)
            return lo > 0 and (lo < 400 or (hi / lo) > 1.10)
        except ValueError:
            return False
    has_lrc = Column(Boolean, default=False)
    has_synced_lrc = Column(Boolean, default=False)
    bpm = Column(Integer, default=0)
    mb_track_id = Column(String, default="")
    mb_album_id = Column(String, default="")
    mb_release_group_id = Column(String, default="")
    mb_artist_id = Column(String, default="")
    mb_album_artist_id = Column(String, default="")

class ImportSource(Base):
    __tablename__ = "import_sources"
    id = Column(Integer, primary_key=True, index=True)
    path = Column(String, unique=True, index=True)
    target_library_id = Column(Integer, nullable=True)
    auto_import = Column(Boolean, default=False)
    delete_after_import = Column(Boolean, default=False)
    last_run = Column(DateTime, nullable=True)

class ImportedFile(Base):
    __tablename__ = "imported_files"
    id = Column(Integer, primary_key=True, index=True)
    source_path = Column(String, unique=True, index=True)
    file_size = Column(BigInteger, default=0)
    last_modified = Column(Float, default=0.0)
    imported_at = Column(DateTime, default=datetime.utcnow)

class ImportHistory(Base):
    __tablename__ = "import_history"
    id = Column(Integer, primary_key=True, index=True)
    track_id = Column(Integer, nullable=True, index=True)
    source_type = Column(String, index=True, default="scan")  # "import" | "scan" | "direct"
    import_mode = Column(String, default="")                  # "auto" | "manual" | "direct" | "album_missing" | "stage_replace"
    status = Column(String, index=True, default="ok")         # "ok" | "error"
    error_message = Column(String, default="")
    source_path = Column(String, default="")
    filepath = Column(String, default="")
    filename = Column(String, default="")
    title = Column(String, default="")
    artist = Column(String, default="")
    album = Column(String, default="")
    created_at = Column(DateTime, default=datetime.utcnow, index=True)

class TrackFingerprint(Base):
    __tablename__ = "track_fingerprints"
    id = Column(Integer, primary_key=True, index=True)
    track_id = Column(Integer, ForeignKey("tracks.id", ondelete="CASCADE"), unique=True, index=True, nullable=False)
    duration = Column(Float, default=0.0)
    raw_fingerprint = Column(String, default="")
    fp_bytes = Column(LargeBinary, nullable=True)

class AppSetting(Base):
    __tablename__ = "app_settings"
    key = Column(String, primary_key=True, index=True)
    value = Column(String, default="")