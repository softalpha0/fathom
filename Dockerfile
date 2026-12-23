# The always-on demo bot (scripts/bots/run.ts --forever), for Railway. Setup: docs/BOTS.md.
# No key is needed to build it and none is in it: Railway passes BOT_PRIVATE_KEY when the container starts.
FROM node:24.24.0-slim
WORKDIR /app
RUN npm install -g pnpm@10.28.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# The bot reads the contracts' ABIs from artifacts/, which the compiler writes.
RUN pnpm compile
# Node runs as the main process, not under pnpm, so that it gets Railway's SIGTERM and can finish a transaction.
CMD ["node", "scripts/bots/run.ts", "--forever"]
