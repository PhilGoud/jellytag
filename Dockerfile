FROM python:3.11-slim

# Installation de ffmpeg, nodejs (runtime JS requis par yt-dlp) et des dépendances système
RUN apt-get update && apt-get install -y \
    ffmpeg \
    nodejs \
    libchromaprint-tools \
    libpq-dev \
    gcc \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    HOME=/tmp \
    XDG_CACHE_HOME=/tmp/.cache \
    NPM_CONFIG_CACHE=/tmp/.npm \
    HOME=/tmp \
    XDG_CACHE_HOME=/tmp/.cache \
    NPM_CONFIG_CACHE=/tmp/.npm

# Installation des dépendances Python (incluant yt-dlp et le plugin PO Token)
COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade -r requirements.txt deno

# Pré-compilation statique de Tailwind CSS côté serveur/build (évite le JIT CDN gourmand côté navigateur)
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && ARCH=$(dpkg --print-architecture) \
    && if [ "$ARCH" = "arm64" ]; then TW_ARCH="arm64"; else TW_ARCH="x64"; fi \
    && curl -fsSL "https://github.com/tailwindlabs/tailwindcss/releases/download/v3.4.17/tailwindcss-linux-${TW_ARCH}" -o /usr/local/bin/tailwindcss \
    && chmod +x /usr/local/bin/tailwindcss \
    && rm -rf /var/lib/apt/lists/*

# Copie du code applicatif dans l'image (production & Docker Hub)
COPY backend ./backend
COPY frontend ./frontend

RUN printf '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n' > /tmp/tw-in.css \
    && printf 'module.exports={darkMode:"class",content:["./frontend/**/*.{html,js}"],theme:{extend:{}}};\n' > /tmp/tw.config.js \
    && /usr/local/bin/tailwindcss -c /tmp/tw.config.js -i /tmp/tw-in.css -o ./frontend/styles.css --minify \
    && rm -f /tmp/tw-in.css /tmp/tw.config.js \
    && chown -R 1000:1000 /app \
    && chown -R 1000:1000 /app

CMD ["sh", "-c", "mkdir -p /tmp/.cache /tmp/jellytag_covers && if [ ! -f /app/frontend/styles.css ] || [ -n \"$(find /app/frontend -maxdepth 2 \\( -name '*.html' -o -name '*.js' \\) -newer /app/frontend/styles.css 2>/dev/null | head -n 1)\" ]; then printf '@tailwind base;\\n@tailwind components;\\n@tailwind utilities;\\n' > /tmp/tw-in-$$.css && printf 'module.exports={darkMode:\"class\",content:[\"/app/frontend/**/*.{html,js}\"],theme:{extend:{}}};\\n' > /tmp/tw-config-$$.js && /usr/local/bin/tailwindcss -c /tmp/tw-config-$$.js -i /tmp/tw-in-$$.css -o /app/frontend/styles.css --minify || true; rm -f /tmp/tw-in-$$.css /tmp/tw-config-$$.js; fi && exec uvicorn backend.main:app --host 0.0.0.0 --port 1233"]