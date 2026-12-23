![Jellytag Logo](https://i.imgur.com/mrF4YUW.png)

https://i.imgur.com/mrF4YUW.png

# Jellytag

[![Docker Hub](https://img.shields.io/docker/v/philgoud/jellytag?label=Docker%20Hub&logo=docker&color=2496ED)](https://hub.docker.com/r/philgoud/jellytag)
[![GitHub](https://img.shields.io/github/v/tag/PhilGoud/jellytag?label=GitHub&logo=github)](https://github.com/PhilGoud/jellytag)

**Jellytag** (`philgoud/jellytag:latest`) is a self-hosted web (**PWA**) music management, quality control, and metadata editing application built for **Jellyfin**.

Deployed via Docker Compose, it centralizes organization, enrichment (tags, MusicBrainz UUIDs, BPM, cover art, `.lrc` lyrics, **ReplayGain**), direct **Jellyfin** API synchronization, acoustic deduplication, and audio upgrades across your libraries (`MP3`, `FLAC`, `M4A`, `AAC`, `OGG`, `OPUS`, `WAV`), while keeping strict consistency with Jellyfin (`album.nfo`, `artist.nfo`, embedded covers + `cover.jpg`, `.lrc` files, and `folder.jpg`).

![Jellytag Library — Tracks View](https://i.imgur.com/HjQ8uXY.png)

---

## Why Choose Jellytag?

- **All-in-one web & mobile (PWA)**: brings together tag editing, lyrics management (`.lrc` + tags), automatic **ReplayGain**, **BPM** detection, library organization, acoustic deduplication, downloading (`yt-dlp`), and direct sharing from YouTube Music on mobile in your browser.
- **Multi-library support**: manage multiple distinct music libraries (e.g., *Music*, *Compilations*, *Kids*, *FLAC*), filter KPIs and views on the fly via the dedicated selector, or run **library-scoped scans**.
- **Fixed libraries (`is_fixed`)**: strictly lock filesystem layout and sidecars on dedicated libraries — scans and edits never move, rename, write, or delete sidecars (`.lrc`, `.nfo`, `.txt`, `album.nfo`, `artist.nfo`), folder covers (`cover.jpg`, `folder.jpg`), or empty/orphan directories. Only manual edits to embedded audio metadata (tags, embedded cover art, embedded lyrics) and in-place audio replacement remain allowed.
- **Library management & i18n (`10.2`)**: click a library name to rename it inline, remove redundant default-library badges/buttons while keeping automatic fallback, and display `"Lock"` (`"Fixer"` in French) when fixed mode is inactive.
- **Native Jellyfin integration**: your audio tags and local files remain the source of truth. Jellytag syncs `album.nfo` and `artist.nfo` (including MusicBrainz UUIDs), manages `folder.jpg` and `cover.jpg`, sends targeted Jellyfin notifications after edits (without triggering full scans that disrupt Symfonium), and includes an automated **Jellyfin library audit** with one-click conflict resolution.
- **Draft mode & safety**: cover edits (upload, crop, stretch, delete), lyrics, album reviews/ratings, and album edits are written to disk only when clicking **Save** (simple discard on close). Side-by-side **Current vs. New** dual player before replacing any audio file.
- **ReplayGain normalization, accurate duration/bitrate & lossless streaming**: automatically applies `faststart` to M4A/MP4 files, probes true audio duration via `ffmpeg` (auto-repairing missing/corrupt Xing/VBR headers and misnamed container extensions), and writes track & album **ReplayGain 2.0 / EBU R128** gain and peak tags without re-encoding during scans, imports, downloads, and upgrades.
- **Complete albums & autonomous download queue**: reconciles local tracks against official tracklists, runs background downloads/upgrades with **PO Tokens**, isolated `cookies.txt`, and progressive anti-rate-limit cooldowns (`HTTP 403`/`429`).
- **Fast on large libraries**: non-blocking startup with live Docker console and progress bar, pre-built HD cover atlas sheets, versioned in-memory cache with GZip compression, and PostgreSQL (`pg_trgm`) indexing.

---

## Comparison with Other Solutions

Jellytag targets a specific balance: **Jellyfin + web/mobile + quality control + YouTube Music**. Here is how it compares to common alternatives:

| Solution | Type | Strengths | Limitations | What It Does Better Than Jellytag |
| :--- | :--- | :--- | :--- | :--- |
| **Jellytag** | Web / PWA (Docker) | All-in-one web/mobile Jellyfin workflow (multi-libraries, `album.nfo`, `artist.nfo`, `folder.jpg`, `.lrc`, **ReplayGain**, Jellyfin API audit), quality KPIs, cover crop/stretch, `.lrc` search & batch, keyboard acoustic deduplication, YT Music upgrades. | No torrent/Usenet/Soulseek, no advanced scripting engine, no automatic new-release tracking. | — |
| **Mp3tag** | Desktop (Win / Mac) | Reference tool for bulk manual tagging, regex, complex scripts, and exotic tag fields. | No web/mobile UI, no audio downloading or acoustic deduplication, paid on macOS. | Powerful scripting, advanced rename patterns, exotic custom tag fields. |
| **MusicBrainz Picard** | Desktop (Win / Mac / Linux) | Deep AcoustID matching, full MusicBrainz database, rich plugin ecosystem, open-source. | Heavy desktop UI, no web/mobile access, no audio downloads, no `folder.jpg` or Jellyfin audit. | Precision on complex MusicBrainz releases/pressings and plugin extensibility. |
| **Lidarr** | Web (Docker) | *arr*-style automation: artist tracking, release monitoring, Usenet/Torrent downloads, FLAC profiles. | Resource-heavy, less suited for track-by-track cleanup, no A/B comparison player or cover editor. | Full acquisition automation (discographies, FLAC via Usenet/Torrent). |
| **Beets** | CLI + plugins | Highly scriptable, rich plugin ecosystem (transcoding, Discogs, Spotify, Last.fm). | Command-line only, steeper learning curve, dense YAML config, not mobile-first. | Fine-grained rules, on-the-fly transcoding, Discogs integration. |
| **Soulsolid / slskd** | Web (Docker) | P2P search and downloads (Soulseek), great for rare tracks and **FLAC** albums. | Focused on P2P acquisition rather than Jellyfin library maintenance (no KPIs, tracklists, `album.nfo` / `folder.jpg`). | Access to the Soulseek network for true **FLAC / lossless** releases hard to find on YouTube. |

---

## Detailed Features

### 1. Library & Quality Control

The home view filters your libraries across 3 levels, with subtle blurring during requests and instant HTTP `ETag` caching:

1. **Dynamic KPI bar**: real-time PostgreSQL counters (*All*, *Missing title*, *Missing artist*, *Missing album*, *Missing year*, *Missing genre*, *Missing cover*, *Cover < 400 px or non-square*, *Low bitrate*, *Missing lyrics*). Zero counters hide automatically and update per selected library.
2. **Tabs (`Tracks`, `Albums`, `Artists`)**: display item counts (`filtered / total`) and dim when empty.
3. **Toolbar**: **All libraries / Specific library** selector, contextual sub-filters, sorting, bulk editing, and advanced search (`"..."` case-sensitive, `/.../` exact word/boundary match).

#### Tracks View

- **Bidirectional sorting** on every column (compact icon headers for cover, year, duration, `.lrc` lyrics, and dimensions) plus **inline quick editing** with autocomplete (`Tab`), subtle display of the full file path below the active row, and direct shortcuts to Lyrics, Artist, and Album modals.
- **Lyrics indicator (`LRC`)**: distinguishes timestamped synced lyrics (green `.lrc`) from plain text lyrics, opening the lyrics editor on click.
- **Cover pill**: shows minimum pixel dimension, prefixed with **`R-`** (e.g., `R-720px`) when aspect ratio is non-square.
- **Bitrate & VBR diagnostics** (computed from true `ffmpeg`-probed audio duration, with VBR files prefixed with **`v`**, e.g., `v127k MP3`, and given a ~15% VBR bit-allocation allowance when assessing quality tiers):

| Format Family | Low (red) | Medium (amber) | High Quality (green) |
| :--- | :--- | :--- | :--- |
| **Lossless** (`FLAC`, `WAV`, `ALAC`) | — | — | Always |
| **Modern lossy** (`AAC`, `M4A`, `OPUS`, `OGG`) | `< 96 kbps` | `96` to `191 kbps` | `≥ 192 kbps` |
| **Legacy lossy** (`MP3`, `WMA`) | `≤ 128 kbps` | `129` to `255 kbps` | `≥ 256 kbps` |

#### Albums View

- Filters for **Multiple covers**, **Multiple tracks**, and **Multiple album artists**, sorting by name or track count, and full album inspection.

![Jellytag Library — Albums View](https://i.imgur.com/D26CynV.png)

#### Artists View

- Filter for **Missing image**, online discography browsing (albums, EPs, singles), and direct `folder.jpg` management via **Deezer**, **Wikimedia Commons**, **Wikipedia** (shown at natural aspect ratio) or local drag-and-drop.

![Jellytag Library — Artists View](https://i.imgur.com/lHlr3ht.png)

---

### 2. Edit Modals & Audio Upgrades

#### Advanced Cover Management (Track & Album)

- **Natural aspect ratio**: full preview in modals and search results to spot 16:9 thumbnails.
- **Contextual action bar**: **Upload**, **Search**, and **Delete**. When an image is non-square, **Crop** (centered square crop) and **Stretch** (square resize) appear automatically.
- **Draft mode**: nothing is written to disk until **Save** is clicked (immediate rollback when closing the modal).

#### Track, BPM & Lyrics Modal (`.lrc` + tags)

- **Field-targeted searches** for **Title**, **Year**, **Genre**, and **Cover** with a **Tag** button to apply all metadata and MusicBrainz UUIDs from a match, plus manual or automatic **BPM** calculation (used by Jellyfin Smart Mixes).
- **Global identification** via **iTunes**, **Deezer**, **MusicBrainz** (with compilation penalty) or **AcoustID / Chromaprint** acoustic fingerprinting, with track duration displayed in both fingerprint and provider search results.
- **Lyrics editor & search**: reads `.lrc` files or embedded tags (`USLT`/`SYLT`, `LYRICS`, `©lyr`), supports free paste, `.lrc`/`.txt` import, and online search (**LRCLIB**, **NetEase**, **Lyrics.ovh**) with `% match` score, *Synced (.lrc)* badge, and preview. On save, Jellytag writes to both the `.lrc` file and embedded audio tags (or removes both if cleared; embedded tags only in fixed libraries).
- **Audio replacement**: YouTube Music preview, `yt-dlp` download, side-by-side comparison in the **Current** vs. **New** dual player, and automatic recalculation of **ReplayGain**, **BPM**, and acoustic fingerprint.

![Track Edit Modal](https://i.imgur.com/5HhvwmA.png)

#### Album & Editorial Modal (`album.nfo`)

- **Unified DB + API view**: compares local tracks (player, duration, bitrate, click-to-edit) against official tracklists.
- **Rating (`/10`) & editorial notes**: online lookup or custom entry for album reviews written straight into `album.nfo` for Jellyfin.
- **Batch actions**: one-click **Resolve conflicts** on track numbering, **Download all** (missing tracks inheriting cover art), **Upgrade all** (low-bitrate tracks), and cover variant harmonization.

![Album Edit Modal](https://i.imgur.com/Wi1EBvS.png)

---

### 3. Files: Multi-Libraries, Targeted Scan, Import, YouTube Music & History

- **Music libraries & targeted scans**: add as many root folders as needed (e.g., `/music`, `/medias/Musique` to match Jellyfin) and run either a **full scan** or a **library-specific scan**.
- **Indexing, Prep & Optimization (*Information* accordion)**:
  - **Audio & streaming**: lossless `faststart` optimization on M4A/MP4, exact duration probing via `ffmpeg` (plus auto-repair of broken Xing/VBR headers and misnamed extensions via `ffprobe`/`ffmpeg`), **ReplayGain EBU R128** normalization (track & album), and Chromaprint fingerprints (with automatic error-tolerant PCM `ffmpeg → fpcalc` fallback preserving true duration via `ffprobe` for files with corrupted frames, skipping tracks shorter than `3s`).
  - **Jellyfin tags**: cleans generic placeholders (*Unknown Album*, `Track XX`, `0000`…), writes article/accent-stripped sort tags (`*SORT`), detects `DISCNUMBER`, marks `COMPILATION`, and splits `feat.` / multi-artists.
  - **Artwork, lyrics & NFO**: two-way sync between `cover.jpg` ↔ embedded tags (standard JPEG conversion, keeping highest resolution) and `.lrc` ↔ embedded lyrics (ignoring/deleting empty `0-byte` `.lrc` files or restoring them from embedded tags), automatically regenerates missing or empty track `<track>.nfo` XML files, updates `album.nfo` & `artist.nfo`, fetches artist `folder.jpg` automatically (Deezer ≥ 95%), and builds thumbnail atlases (all sidecar and folder writes are skipped in fixed and read-only libraries).
  - **Organization & hygiene**: normalizes **Title Case**, files tracks into `<Root>/<Artist>/<Album>/<Track> - <Title>.<ext>` (`1-01` for multi-disc), keeps the largest file on duplicates, removes empty (`0-byte`) files, orphan sidecars (`.lrc`, `.nfo`, `.txt`, excluding `album.nfo` / `artist.nfo`), and orphan folders (skipped in fixed and read-only libraries), purges orphan fingerprint rows in PostgreSQL, and sends targeted Jellyfin notifications.
- **Safe import (`/import`)**: manual or automatic (60 s), target library selection, companion `.lrc` copying, and optional **Delete source (SHA-256 hash verification)**.
- **YouTube Music & playlists**: streaming search by keywords, track URL, or **playlist/album URL** (opens the pre-filled album modal), with tag pre-population during download.
- **Download queue & anti-rate-limit**: stacked visual queue with progressive cooldowns (`1, 2, 3, 5, 7, 11 min`) on `HTTP 403`/`429`.
- **Unified history (30 days)**: filters for **Via Import**, **Via Scan**, **YouTube Music**, and **Failures** (**Fix** and **Edit** buttons).

![Files Tab — Scan, Import, YouTube Music and History](https://i.imgur.com/bkOYziB.png)

---

### 4. Tools: Jellyfin, Auto-Enrich, YTM Cookies, AcoustID & Deduplication

- **Jellyfin Server & Compatibility Audit**: configure URL and API key, trigger manual or automatic targeted refreshes, and run a **full check of Jellyfin music library settings** (`.nfo` reading enabled, `.nfo` writing and `inotify` disabled on Jellyfin to keep Symfonium IDs stable, conflicting remote scrapers disabled, path alignment guidance) with one-click **Resolve**.
- **Auto-tag by fingerprint + text validation**: batch-enriches (dry-run or apply) empty fields and MusicBrainz UUIDs **only** when AcoustID fingerprint, existing text, and duration (±5 s) pass your configured thresholds.
- **Precision auto `.lrc` lyrics**: batch-fetches synced lyrics (`.lrc`) only for tracks without lyrics (never overwrites existing lyrics) using dual Artist + Title + Duration (±3 s) matching.
- **YouTube Music cookies (`cookies.txt`)**: private-browsing export guide, upload, and session check (**Premium 256 kbps AAC**).
- **AcoustID API key**: configuration and one-click test against `api.acoustid.org`.
- **Global rename**: replaces a genre, artist, album, title, or year across the library (optional casing + auto-organization).
- **Keyboard deduplication**: finds duplicate **Tracks**, **Albums**, and **Artists** (`pg_trgm` or **Chromaprint**), side-by-side playback, keyboard shortcuts (`Left`/`Right` keep/merge, `Down` skip, `Up` previous), and a **20 s undo trash**.

![Tools Tab — Cookies, AcoustID, Rename and Deduplication](https://i.imgur.com/Y1l7Zqd.png)

---

## External Services & APIs

Works **without an API key or account** for most sources:

| Service / API | Usage | Requirements |
| :--- | :--- | :--- |
| **Jellyfin API** | Targeted notifications (`/Library/Media/Updated`), refresh, and library setting audits/fixes. | Jellyfin URL + API key (optional, under **Tools**) |
| **iTunes** (`itunes.apple.com`) | Tracks, albums, tracklists, years, genres, cover art (`600x600`). | None |
| **Deezer** (`api.deezer.com`) | Tracks, albums, tracklists, genres, HD covers (`1000x1000`), discographies & artist photos. | None |
| **MusicBrainz & Cover Art Archive** | Recordings, releases, UUIDs, original dates, tracklists, cover art. | None |
| **LRCLIB, NetEase & Lyrics.ovh** | Synced (`.lrc`) and plain lyrics with match scoring. | None |
| **AcoustID** (`api.acoustid.org/v2`) | Manual and batch **Chromaprint** (`fpcalc`) audio identification. | Optional free key ([acoustid.org](https://acoustid.org/new-application)) |
| **Wikimedia & Wikipedia** | High-res photos for `folder.jpg` and album reviews (`album.nfo`). | None |
| **YouTube / YT Music** (`yt-dlp` + `pot`) | Search, preview, playlists, downloads/upgrades with **PO Tokens**. | Guest (`128k`) or Premium `cookies.txt` (`256k AAC`) |

---

## Docker Compose Deployment

The stack runs 3 containers: **`db`** (`postgres:15`), **`ytdlp-pot`** (`bgutil-ytdlp-pot-provider`, local PO Token generator to avoid 403s), and **`web`** (`philgoud/jellytag:latest`, listening internally on port `1233`).

> **Before starting**: copy the templates (`cp .env.example .env && cp docker-compose.example.yml docker-compose.yml`) and replace the placeholder secrets and paths in `.env` (both `.env` and local `docker-compose.yml` are git-ignored). The `web` container needs **read/write** access to writable music folders and `/import` (libraries mounted with `:ro` or marked read-only are protected against writes and deletions). Keep `${APPDATA_HOST_PATH}/postgres_data` and `${APPDATA_HOST_PATH}/cache` for persistence.
>
> **Jellyfin tip**: mount your music libraries at the same paths used in Jellyfin (and register them under **Files → Music libraries**).

```yaml
services:
  db:
    image: postgres:15
    container_name: jellytag_db
    shm_size: 256m
    restart: unless-stopped
    environment:
      POSTGRES_USER: jellytag
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-jellytag_db_password}
      POSTGRES_DB: jellytag_db
    volumes:
      - ${APPDATA_HOST_PATH:-./data}/postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U jellytag -d jellytag_db"]
      interval: 5s
      timeout: 5s
      retries: 10

  ytdlp-pot:
    image: brainicism/bgutil-ytdlp-pot-provider:latest
    container_name: jellytag_pot
    mem_limit: 256m
    restart: unless-stopped

  web:
    # Uncomment to build locally instead of pulling from Docker Hub
    # build: .
    image: philgoud/jellytag:latest
    container_name: jellytag_web
    restart: unless-stopped
    depends_on:
      db:
        condition: service_healthy
      ytdlp-pot:
        condition: service_started
    ports:
      - "1233:1233"
    environment:
      PYTHONUNBUFFERED: "1"
      DATABASE_URL: postgresql://jellytag:${POSTGRES_PASSWORD:-jellytag_db_password}@db:5432/jellytag_db
      SECRET_KEY: ${SECRET_KEY:-generate_a_long_random_secret_key_here}
      ADMIN_USER: ${ADMIN_USER:-admin}
      ADMIN_PASS: ${ADMIN_PASS:-change_me_please}
      MUSIC_DIR: /music
      ACOUSTID_API_KEY: ${ACOUSTID_API_KEY:-}
      JELLYFIN_URL: ${JELLYFIN_URL:-}
      JELLYFIN_API_KEY: ${JELLYFIN_API_KEY:-}
      YTDLP_POT_BASE_URL: http://ytdlp-pot:4416
      SCAN_AT_STARTUP: ${SCAN_AT_STARTUP:-false}
    volumes:
      - ${APPDATA_HOST_PATH:-./data}/cache:/tmp/jellytag_covers
      - ${MUSIC_HOST_PATH:-/path/to/your/music}:/music
      # Optional: additional read-only library (add it in Files -> Music libraries)
      # - /path/to/your/readonly_music:/medias/ReadOnly:ro
      # Optional: drop-in import folder
      # - /path/to/your/import:/import
```

```bash
docker compose up -d
```

The UI is available at `http://your-server:1233`. On first boot (or after rebuilding atlas sheets), an initialization screen streams live container logs and a progress bar before opening the library. The automatic startup library scan is **disabled by default** (`SCAN_AT_STARTUP=false`); set `SCAN_AT_STARTUP=true` to run it on boot.

---

## Quick Start

1. **Sign in & first scan**: log in with `ADMIN_USER` / `ADMIN_PASS`, add any extra music libraries under **Files**, then run a full or library-scoped scan (indexing, Chromaprint fingerprints, BPM, and automatic ReplayGain).
2. **Jellyfin connection & recommended settings**: under **Tools**, enter your **Jellyfin** server details and click **Check** (then **Resolve** if scraper or `inotify` conflicts are reported), add your free [AcoustID](https://acoustid.org/new-application) key, and import your `cookies.txt` (via **Guide**) for `256 kbps AAC`.
3. **Cleanup & enrichment**: filter by library if needed, work through **KPI** cards (including *Missing lyrics* and `R-` covers), complete/upgrade albums in **Albums**, add artist photos (*Missing image*), and run keyboard deduplication under **Tools**.
4. **Mobile (PWA)**: add Jellytag to your home screen to share tracks or playlists directly from YouTube Music.

---

## Quick Troubleshooting (FAQ)

- **`HTTP 403` / `429` errors on YouTube**: make sure `ytdlp-pot` is running and `YTDLP_POT_BASE_URL=http://ytdlp-pot:4416`. Progressive cooldowns (`1` to `11 min`) automatically handle `429` responses.
- **`cookies.txt` expires quickly or stays at `128 kbps`**: export cookies from a **private/incognito window** (see **Guide** in **Tools**) and close that window without signing out.
- **Changes not showing in Jellyfin or Symfonium IDs changing**: configure **Jellyfin Server** in **Tools** and run **Check → Resolve** to disable `EnableRealtimeMonitor` (inotify) and remote scrapers on Jellyfin in favor of Jellytag's targeted API notifications.
- **Different music paths between Jellyfin and Jellytag**: Jellytag translates path prefixes automatically on targeted notifications, or you can mount identical paths in `docker-compose.yml` and declare them in **Files → Music libraries** to avoid path translation.
- **Undo a mistake**: close a modal without saving to discard any draft cover or lyrics changes; during deduplication, use the **20 s undo trash**.

---

## Configuration Reference

| Variable | Required | Description | Default |
| :--- | :---: | :--- | :--- |
| `DATABASE_URL` | **Yes** | PostgreSQL connection string (`postgresql://...`) | — |
| `SECRET_KEY` | **Yes** | Secret key used to sign tokens | — |
| `ADMIN_USER` / `ADMIN_PASS` | No | Login credentials | `admin` / `jellytag` |
| `MUSIC_DIR` | No | Default music path inside the container (configurable in **Files**) | `/music` |
| `SCAN_AT_STARTUP` | No | Run the full library scan automatically at container startup (`true` / `false`) | `false` |
| `ACOUSTID_API_KEY` | No | [AcoustID](https://acoustid.org) API key (editable in **Tools**) | `""` |
| `JELLYFIN_URL` / `JELLYFIN_API_KEY` | No | Jellyfin URL and API key (editable in **Tools**) | `""` |
| `YTDLP_POT_BASE_URL` | No | Internal URL of `bgutil-ytdlp-pot-provider` | `http://ytdlp-pot:4416` |
| `YTDLP_COOKIES_FILE` | No | Path to `cookies.txt` | `/tmp/jellytag_covers/cookies.txt` |
| `YTDLP_QUEUE_MIN_COOLDOWN` / `MAX` | No | Min / max delay (s) between downloads | `4.0` / `7.0` |

**Docker Volumes**: `/music` (and any additional music libraries in R/W or `:ro`), `/import` (source folders), `/tmp/jellytag_covers` (atlas cache, thumbnails & `cookies.txt`).

## Read-Only Libraries (`:ro`), Database Integrity & UI

- **Read-only libraries (`:ro`)**: libraries mounted or flagged as read-only (`readonly` / `:ro`) enforce `HTTP 403` protection on write, tag/cover/lyrics edit, deletion, and targeted import endpoints on the backend while locking editing controls in the UI (tracks, albums, artists, and inline editing).
- **Active library persistence**: the `?library=<id>` URL query parameter is preserved and restored across navigation and page reloads.
- **PostgreSQL referential integrity**: `track_fingerprints.track_id` is enforced as `NOT NULL` with a `FOREIGN KEY ... ON DELETE CASCADE` constraint to `tracks(id)`, with automatic orphan fingerprint cleanup on startup and full/library-scoped scans.
- **English/French i18n coverage**: exact-match translation of the default `"Bibliothèque principale"` library name (leaving custom names untouched), opt-in translation of dynamic badges and empty states inside media lists (`data-i18n-ui`), and updated PWA cache invalidation.
- **Faster modals & local icons**: Lucide is served locally (`lucide.min.js`) instead of relying on a blocking third-party CDN, icon rendering is scoped to target containers, and secondary tasks (`NFO`, lyrics, DOM observer) are deferred after modal display.
