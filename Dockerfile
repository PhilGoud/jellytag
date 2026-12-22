FROM python:3.11-slim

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
    NPM_CONFIG_CACHE=/tmp/.npm

COPY requirements.txt .
RUN pip install --no-cache-dir --root-user-action=ignore --upgrade -r requirements.txt \
    && pip install --no-cache-dir --root-user-action=ignore --upgrade deno yt-dlp-ejs "yt-dlp[default]" bgutil-ytdlp-pot-provider

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && ARCH=$(dpkg --print-architecture) \
    && if [ "$ARCH" = "arm64" ]; then TW_ARCH="arm64"; else TW_ARCH="x64"; fi \
    && curl -fsSL "https://github.com/tailwindlabs/tailwindcss/releases/download/v3.4.17/tailwindcss-linux-${TW_ARCH}" -o /usr/local/bin/tailwindcss \
    && chmod +x /usr/local/bin/tailwindcss \
    && rm -rf /var/lib/apt/lists/*

COPY backend ./backend
COPY frontend ./frontend
COPY docker-entrypoint.sh ./docker-entrypoint.sh

RUN chmod +x ./docker-entrypoint.sh \
    && printf '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n' > /tmp/tw-in.css \
    && printf 'module.exports={darkMode:"class",content:["./frontend/**/*.{html,js}"],theme:{extend:{}}};\n' > /tmp/tw.config.js \
    && /usr/local/bin/tailwindcss -c /tmp/tw.config.js -i /tmp/tw-in.css -o ./frontend/styles.css --minify \
    && rm -f /tmp/tw-in.css /tmp/tw.config.js \
    && chown -R 1000:1000 /app

CMD ["/bin/sh", "/app/docker-entrypoint.sh"]
