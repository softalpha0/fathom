# Hosting the web app

The site in [web/](../web) is a static Next.js app: every page is prerendered, and all chain reads, encryption and decryption run in the visitor's browser. It has no server code, no database and no secret. Its only settings are public values.

## Vercel (owner only)

1. Sign in at vercel.com with the GitHub account that owns `softalpha0/fathom`. **Add New → Project → Import** `softalpha0/fathom`.
2. Settings on the import screen:

   | Setting          | Value                                                                     |
   | ---------------- | ------------------------------------------------------------------------- |
   | Framework preset | Next.js                                                                   |
   | Root directory   | `web`                                                                     |
   | Install command  | `pnpm install --frozen-lockfile` (the default, from `web/pnpm-lock.yaml`) |
   | Build command    | `pnpm build` (the default)                                                |
   | Output directory | the default (`.next`)                                                     |
   | Node.js version  | 24.x (Project → Settings → Build and Deployment)                          |

3. Environment variables: none are required. Both are optional and public (the `NEXT_PUBLIC_` prefix puts them in the browser bundle, so never put a secret in one):

   | Name                              | Default                                           | What it changes                       |
   | --------------------------------- | ------------------------------------------------- | ------------------------------------- |
   | `NEXT_PUBLIC_BSC_TESTNET_RPC_URL` | `https://data-seed-prebsc-1-s1.bnbchain.org:8545` | The BSC testnet RPC the browser reads |
   | `NEXT_PUBLIC_REPO_URL`            | `https://github.com/softalpha0/fathom`            | Where the "Code" links point          |

4. **Deploy.** Vercel builds on every push; pushes to `main` update the production URL, and other branches get preview URLs.

Contract addresses and ABIs are not settings: they are in [web/generated/](../web/generated), written by `pnpm web:data` from the deployment record. CI fails if that folder is out of date.

## What the browser talks to

- The BSC testnet RPC above, for reads and to send the visitor's own transactions through their wallet.
- Zama's testnet relayer (`https://relayer.testnet.zama.org`, from the SDK's `bscTestnet` preset) and Zama's public key storage, for encryption keys and user decryption. On testnet the relayer needs no API key and allows calls from any origin, so there is no proxy.

## Running it locally

```
pnpm web:data            # from the repo root, after a deploy
cd web && pnpm install && pnpm dev
```

`next dev` with `?devwallet=1` in the URL injects a throwaway test wallet for testing without an extension: the key is generated in the browser and kept in its localStorage. Production builds leave this code out, and CI checks that.
