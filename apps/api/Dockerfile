# Build from the repository root:  docker build -f apps/api/Dockerfile .
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci -w apps/api
COPY apps/api apps/api
RUN npm run build -w apps/api

FROM node:22-slim
# OCR for scanned resumes (tesseract + pdftoppm); LibreOffice Calc turns Excel invoices into PDFs
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng poppler-utils \
    libreoffice-calc-nogui fonts-dejavu-core fonts-liberation fonts-ibm-plex \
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
