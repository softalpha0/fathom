// pnpm deploy:bsctestnet: deploy and register FathomVault + FathomMarket on BSC testnet only.
import { connect } from '../lib/chain.ts';
import { deployFathom } from './lib.ts';

await deployFathom(await connect());
process.exit(0);
