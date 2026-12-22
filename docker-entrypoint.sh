#!/bin/sh
set -e

mkdir -p /tmp/.cache /tmp/jellytag_covers

# 1. Recompilation Tailwind CSS si nécessaire
if [ ! -f /app/frontend/styles.css ] || [ -n "$(find /app/frontend -maxdepth 2 \(-name '*.html' -o -name '*.js'\) -newer /app/frontend/styles.css 2>/dev/null | head -n 1)" ]; then
    printf '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n' > "/tmp/tw-in-$$.css" printf 'module.exports={darkMode:"class",content:["/app/frontend/**/*.{html,js}"],theme:{extend:{}}};\n' > "/tmp/tw-config-$$.js"
    /usr/local/bin/tailwindcss -c "/tmp/tw-config-$$.js" -i "/tmp/tw-in-$$.css" -o /app/frontend/styles.css --minify || true
    rm -f "/tmp/tw-in-$$.css" "/tmp/tw-config-$$.js"
fi

# 2. Mise à jour ordonnée de la chaîne yt-dlp au démarrage / redémarrage
case "$(printf '\%s' "${YTDLP_AUTO_UPDATE:-true}" | tr '[:upper:]' '[:lower:]')" in
    0|false|no|off)
        echo "[Boot] YTDLP_AUTO_UPDATE=false — mise à jour yt-dlp ignorée."
        ;;
    *)
        echo "[Boot] Mise à jour ordonnée yt-dlp (1/4 deno -> 2/4 yt-dlp-ejs -> 3/4 yt-dlp -> 4/4 bgutil-ytdlp-pot-provider)..."
        PIP_ARGS="--no-cache-dir --disable-pip-version-check --root-user-action=ignore -q --timeout 10 --retries 1 --upgrade"
        if pip install $PIP_ARGS deno \
            && pip install $PIP_ARGS yt-dlp-ejs \
            && pip install $PIP_ARGS "yt-dlp[default]" \
            && pip install $PIP_ARGS bgutil-ytdlp-pot-provider; then
            YTDLP_V=$(yt-dlp --version 2>/dev/null || echo "?")
            DENO_V=$(deno --version 2>/dev/null | head -n 1 | cut -d' ' -f2)
            EJS_V=$(python3 -c 'import importlib.metadata as m; print(m.version("yt-dlp-ejs"))' 2>/dev/null || echo "?")
            POT_V=$(python3 -c 'import importlib.metadata as m; print(m.version("bgutil-ytdlp-pot-provider"))' 2>/dev/null || echo "?")
            echo "[Boot] Chaîne yt-dlp prête : yt-dlp=${YTDLP_V} \vert{} ejs=${EJS_V} | pot-plugin=${POT_V} \vert{} deno=${DENO_V:-?}"
        else
            echo "[Boot] AVERTISSEMENT : mise à jour yt-dlp impossible (réseau indisponible), conservation des versions installées."
        fi
        ;;
esac

exec uvicorn backend.main:app --host 0.0.0.0 --port 1233
