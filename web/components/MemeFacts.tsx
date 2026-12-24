// What is public and what is private on the meme market, shown on one recorded batch, and what the token is.
// Everything here is recorded (evidence/data/fourmeme, checked against the chain by pnpm verify); nothing is read live.
import meme from '@/generated/meme.json';
import { addressUrl, REPO_URL, short, txUrl } from '@/lib/config';
import { tokensText } from '@/lib/meme-rules';

import { Cipher } from './Cipher';
import { Facts } from './Facts';

const { recorded } = meme;
const creator = recorded.orders.find((o) => o.who === 'creator')!;
const holder = recorded.orders.find((o) => o.who !== 'creator')!;

const ROWS = [
  ['Address, side and time of an order', 'Public', 'Public'],
  ['Order size and price limit', 'Private', 'Private'],
  ['Amount bought or sold', 'Public after settlement', 'Private'],
  ['Balance in the vault', 'Private', 'Private'],
  ['Moving FTMEME in or out of the encrypted token', 'Public', 'Public'],
] as const;

export function WhoSeesWhat() {
  return (
    <section>
      <h2>What everyone can see, and what they can&apos;t</h2>
      <p>
        The wallet that created FTMEME can&apos;t trade quietly here: how much it buys or sells becomes public when the
        batch settles. Everyone else&apos;s sizes, limits and amounts stay encrypted.
      </p>
      <table>
        <thead>
          <tr>
            <th scope="col">On chain</th>
            <th scope="col">Creator&apos;s wallet</th>
            <th scope="col">Other holders</th>
          </tr>
        </thead>
        <tbody>
          {ROWS.map(([what, ...who]) => (
            <tr key={what}>
              <th scope="row">{what}</th>
              {who.map((x, i) => (
                <td key={i}>{x === 'Public after settlement' ? <b>{x}</b> : x}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">
        Private means the trader, and any auditor they choose.{' '}
        <b>The limit of this rule: the creator can use another wallet.</b> Sending tokens there is public, but that
        wallet&apos;s amounts are private. Fathom does not prevent rug pulls.
      </p>

      <h3>A real batch: the creator sold, others bought</h3>
      <p className="small muted">
        Batch {recorded.batch} on BSC testnet, 24 Dec 2026. This is a recording, not a live view. All its wallets are
        ours.
      </p>
      <div className="two">
        <div className="public">
          <span className="label">The creator&apos;s sell order</span>
          <Facts
            rows={[
              ['Size', <Cipher key="size" handle={creator.handles[0]} />],
              ['Limit', <Cipher key="limit" handle={creator.handles[1]} />],
              [
                'Sold',
                recorded.creatorFill !== null ? (
                  <>
                    <b>{tokensText(BigInt(recorded.creatorFill))} FTMEME</b>, public
                  </>
                ) : (
                  <>
                    <b>Anyone may decrypt this.</b>
                    <Cipher
                      handle={creator.handles[3]}
                      note="Marked as public on chain. We have not decrypted it yet: Zama's testnet is slow with new values."
                    />
                  </>
                ),
              ],
            ]}
          />
          <a className="small" href={txUrl(creator.tx)}>
            Order transaction
          </a>
        </div>
        <div className="owner">
          <span className="label">Another holder&apos;s buy order</span>
          <Facts
            rows={[
              ['Size', <Cipher key="size" handle={holder.handles[0]} />],
              ['Limit', <Cipher key="limit" handle={holder.handles[1]} />],
              ['Bought', <Cipher key="fill" handle={holder.handles[3]} note="Only this trader can decrypt it." />],
            ]}
          />
          <a className="small" href={txUrl(holder.tx)}>
            Order transaction
          </a>
        </div>
      </div>
      <p className="small muted">
        <a href={txUrl(recorded.settleTx)}>Settlement transaction</a>
      </p>
    </section>
  );
}

const contract = (address: string) => (
  <a className="mono" href={addressUrl(address)}>
    {short(address)}
  </a>
);

export function AboutToken() {
  return (
    <section>
      <h2>What FTMEME is</h2>
      <p>
        Our own test token. We launched it with OpenFour&apos;s official developer toolkit, on our own testnet copy of
        OpenFour. It is not listed on four.meme and has no value.
      </p>
      <Facts
        rows={[
          ['Token', contract(meme.token)],
          ['Created by', contract(meme.creator)],
          ['Pool', contract(meme.pool)],
          ['Price', contract(meme.feed)],
          ['Market', contract(meme.market)],
          ['Vault', contract(meme.vault)],
        ]}
      />
      <p className="small muted">
        The market reads the creator from OpenFour once, when it is deployed, and nobody can change it.
      </p>
      <p className="small muted">
        Our pool is tiny: about a dollar can move its price by 5%. Don&apos;t read it as a market price.{' '}
        <a href={`${REPO_URL}/blob/main/docs/FOURMEME.md`}>Details and limits</a>.
      </p>
    </section>
  );
}
