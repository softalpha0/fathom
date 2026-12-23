import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  // web/ is its own package with its own lockfile; the repo root has another.
  turbopack: { root: process.cwd() },
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
