FROM node:22-slim

WORKDIR /app

# Install ffmpeg for reliable Opus/WAV/MP3 transcoding
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci --omit=dev

COPY tsconfig.json ./
COPY src ./src
RUN npx --yes typescript@5.7.3 --project tsconfig.json

RUN mkdir -p /app/data /app/logs

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

CMD ["node", "dist/index.js"]
