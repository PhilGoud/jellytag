# Changelog

## [10.5.5] - 2026-12-22

### Added
- **Ordered `yt-dlp` stack auto-update on startup**: added `docker-entrypoint.sh` to automatically upgrade `deno` -> `yt-dlp-ejs` -> `yt-dlp[default]` -> `bgutil-ytdlp-pot-provider` before Uvicorn starts (can be disabled with `YTDLP_AUTO_UPDATE=false`), and enabled `pull_policy: always` on `ytdlp-pot`.
- **Active expired/revoked YouTube Music cookies detection**: captures internal `yt-dlp` warnings, performs a real HTTP probe beyond 1 MB, and runs background checks at startup and every 30 minutes.
- **Visual alert in the UI**: added a red notification dot on the **Tools** tab (desktop & mobile) when `cookies.txt` is expired, revoked, or invalid, highlighted the Cookies card with an **Expired / Revoked** badge, and added FR/EN i18n strings.
- **Library selector in Deduplication**: added per-library filtering (`library_id` on `/api/duplicates`) alongside the text/regex filter, automatically disabling *Across 2 libraries* when a specific library is selected.
- **Audio fingerprints (Chromaprint) mode re-enabled**: restored the `fingerprint` target option in the Deduplication UI now that acoustic matching runs in ~1 second.
- **Complete EN i18n coverage & benchmark suite**: added 41 missing English UI/toast translations and `benchmark.sh` for performance regression & i18n checks.

### Performance
- **Major deduplication speedups**:
  - **Tracks, Albums & Artists**: replaced `pg_trgm` self-joins with an exact trigram inverted index using prefix filtering (`tracks`: 64.4s -> 267ms, `albums`: 17.3s -> 208ms, `artists`: 8.8s -> 157ms).
  - **Audio Fingerprints**: switched to an LSH inverted index with native Hamming distance (`int.bit_count()`), running in ~1.17s.
- **Faster container startup**: versioned PostgreSQL schema/index checks (`db_schema_version`) and made VBR duration recalibration one-shot (`vbr_recalibration_v1`) so subsequent restarts skip redundant full-library scans.

### Fixed
- **YouTube Music audio preview (`HTTP 502`)**: switched `/api/ytdlp/stream/{video_id}` to bounded 512 KB `Range` requests with session cookie forwarding and automatic fallback.
- **Chromaprint SQL overflow**: fixed `integer out of range` in `chromaprint_similarity` (`int` -> `bigint`).
- **PostgreSQL `AmbiguousParameter`**: added explicit type casts on optional parameters in `/api/duplicates`.