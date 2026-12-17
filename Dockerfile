FROM node:22-bookworm-slim

WORKDIR /opt/ciomy

RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y \
    --no-install-recommends \
    ca-certificates \
    libreoffice-calc \
    pandoc \
    poppler-utils \
    tesseract-ocr \
    tesseract-ocr-eng \
    tesseract-ocr-ind \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o 1000 -g 1000 -m 0700 \
    /var/lib/ciomy \
    /var/lib/ciomy/data \
    /var/lib/ciomy/backups

COPY package.json package-lock.json ./

RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

COPY *.js *.html *.css manifest.webmanifest ./
COPY assets/ ./assets/
COPY modules/ ./modules/
COPY deployment/start.js ./deployment/start.js
COPY data/bootstrap-state.json data/default-state.json ./data/

ENV NODE_ENV=production
ENV PORT=3000
ENV HOME=/tmp
ENV CIOMY_PRODUCTION=true
ENV CIOMY_DATA_DIR=/var/lib/ciomy/data
ENV CIOMY_RESET_BACKUP_DIR=/var/lib/ciomy/backups

USER 1000:1000

EXPOSE 3000

CMD ["node", "deployment/start.js"]