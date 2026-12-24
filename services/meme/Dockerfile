# The Four.meme market service (services/meme/run.ts), for Railway. Setup: docs/MEME_SERVICE.md.
# No key is needed to build it and none is in it: Railway passes MEME_BOT_PRIVATE_KEY when the container starts.
# Build from the repository's root: docker build -f services/meme/Dockerfile .
FROM node:24.24.0-slim
WORKDIR /app
RUN npm install -g pnpm@10.28.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# The service reads the contracts' ABIs from artifacts/, which the compiler writes.
RUN pnpm compile
# Node runs as the main process, not under pnpm, so that it gets Railway's SIGTERM and can finish a transaction.
CMD ["node", "services/meme/run.ts"]
