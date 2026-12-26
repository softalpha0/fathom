# The guest service (services/guest/run.ts), for Railway. Setup: docs/GUEST_WALLET.md.
# No key is needed to build it and none is in it: Railway passes GUEST_WALLET_PRIVATE_KEY when the container starts.
# Build from the repository's root: docker build -f services/guest/Dockerfile .
FROM node:24.24.0-slim
WORKDIR /app
RUN npm install -g pnpm@10.28.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# Node runs as the main process, not under pnpm, so that it gets Railway's SIGTERM and can finish a transaction.
CMD ["node", "services/guest/run.ts"]
