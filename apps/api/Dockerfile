# Build from the repository root:  docker build -f apps/api/Dockerfile .
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci -w apps/api
COPY apps/api apps/api
RUN npm run build -w apps/api

FROM node:22-bookworm-slim
# OCR for scanned resumes: tesseract (English) + pdftoppm
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng poppler-utils \
    && rm -rf /var/lib/apt/lists/*
# LibreOffice Calc turns Excel invoices into PDFs. Optional: if it can't be installed the app still starts
# and invoices download as Excel; the PDF button then explains that PDF export is unavailable.
RUN apt-get update \
    && (apt-get install -y --no-install-recommends libreoffice-calc-nogui || apt-get install -y --no-install-recommends libreoffice-calc \
        || echo "WARNING: LibreOffice not installed - PDF invoices disabled") \
    && (apt-get install -y --no-install-recommends fonts-dejavu-core fonts-liberation fonts-ibm-plex || true) \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci -w apps/api --omit=dev && npm cache clean --force
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/migrations apps/api/migrations
COPY apps/api/templates apps/api/templates
COPY apps/api/test/fixtures apps/api/test/fixtures
WORKDIR /app/apps/api
RUN mkdir -p /data/storage /data/import
ENV STORAGE_DIR=/data/storage IMPORT_ROOT=/data/import PORT=4000
EXPOSE 4000
# Migrations run automatically on start
CMD ["node", "dist/index.js"]
