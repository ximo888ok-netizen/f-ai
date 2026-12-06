FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY sdk ./sdk
COPY migrations ./migrations
COPY integrations ./integrations
COPY media-runtime ./media-runtime
ENV HOST=0.0.0.0 PORT=8081 FAI_SERVICE_ROLE=user-api FAI_SERVE_STUDIO=none
ENV VIDEO_FFMPEG_PATH=/usr/bin/ffmpeg VIDEO_FFPROBE_PATH=/usr/bin/ffprobe VIDEO_EXPORT_ENCODER=libx264
EXPOSE 8081
CMD ["node", "src/server-user.js"]
