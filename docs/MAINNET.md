# What Fathom needs before mainnet

Fathom runs on BSC testnet with test tokens that have no value. **It is not ready for real money, and no outside firm has audited it.** This page lists what works, what we are waiting for, and what we still have to do. It gives no dates of our own.

- **Done:** built, tested, and running on testnet.
- **Designed:** the full solution is written down, but not built.
- **Not started:** at most, we have an idea.

## 1. Ready today

| What                                                                         | Status | Evidence                                                                                 |
| ---------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------- |
| Encrypted deposits, orders, matching, settlement, cancelling and withdrawals | Done   | [Live contracts and transactions](JUDGES.md#live-deployment)                             |
| Fills equal to a plain-number matcher on random batches                      | Done   | [Measured](../README.md#measured), [the matcher](../test/reference/matcher.ts)           |
| The attacks we planned for, run on testnet                                   | Done   | [Attack runs](JUDGES.md#attacks-on-bsc-testnet)                                          |
| A vault with no owner: nobody can add a market or a token after setup        | Done   | [The test](../test/attacks/08-rogue-market.ts), re-checked by [`pnpm verify`](VERIFY.md) |
| Known gas and compute cost for a full batch                                  | Done   | [Gas and compute](GAS.md)                                                                |
| Automatic code scan on every push. This is a tool, not an audit              | Done   | [Slither results](SLITHER.md)                                                            |

## 2. Waiting for others

**Zama on BSC mainnet.** Fathom needs Zama's protocol, which is on BSC testnet today. Zama says BSC mainnet is planned for Q1 2027 ([Zama's post, 15 Dec 2026](https://www.zama.org/post/zama-is-now-multichain-bringing-confidentiality-to-the-bnb-chain-ecosystem)). That is their plan, not our promise.

## 3. What must change before real money

The live contracts cannot be edited. The contract changes below need new contracts, new tests and a new deployment.

| What must change                                              | Why                                                                                                                                                                                                                                                                                                                           | Status                                  |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| **Hide whether an order is a buy or a sell**                  | Today the side is public. Our idea is to lock both tokens for every order, so the locked token no longer shows the side.                                                                                                                                                                                                      | Not started                             |
| **Stop cancelling after a batch closes, with a safe way out** | Today a trader can wait, see where the price is going, and cancel. But cancelling is also the only way to get funds back if a batch can't settle, for example when the price leaves its range. So a stuck batch must still let people out.                                                                                    | Not started                             |
| **Fix which price update a batch uses**                       | Today anyone can settle, at a moment they choose, so they can wait for a price they like. The rule should pick the update, for example the first one after the batch closes.                                                                                                                                                  | Not started                             |
| **Shorten the 2-hour price age**                              | Two hours suits the slow testnet feed ([our measurements](GAS.md)). It is too long for real money. First we must check how often Chainlink's BNB / USD feed updates on mainnet ([Chainlink's feed list](https://docs.chain.link/data-feeds/price-feeds/addresses?network=bnb-chain)).                                         | Not started                             |
| **Protect against slot spam**                                 | A batch takes 6 orders per side. One address can't fill a side, but six can ([the test](../test/attacks/09-slot-spam.ts)).                                                                                                                                                                                                    | Not started                             |
| **Use real tokens in place of our mocks**                     | Anyone can mint the test tokens.                                                                                                                                                                                                                                                                                              | Not started                             |
| **Say who can observe each token's wrapper**                  | The owner of a Zama wrapper can allow observers to decrypt its amounts ([Zama's docs](https://docs.zama.org/protocol/tokens/confidential-wrapper)). For the testnet tokens, we say so in [What still leaks](../README.md#what-still-leaks). For real tokens, we must check each wrapper and tell traders before they deposit. | Testnet: done. Real tokens: not started |
| **More traders and market makers**                            | With few orders, people can work out who traded with whom, and many orders find no match. Today the regular counterparty is [our own demo bot](BOTS.md).                                                                                                                                                                      | Not started                             |
| **An outside security audit**                                 | Our own tests and tools are not enough to protect other people's money.                                                                                                                                                                                                                                                       | Not started                             |
| **Keep the bot and the site working when decryption is down** | On 24 December 2026, Zama's testnet stopped decrypting new values. The bot now settles and trades without waiting for decryption ([how](BOTS.md)). The site tells people their order is safe.                                                                                                                                 | Done                                    |
| **A backup plan for traders when decryption is down**         | It recovered: values stuck on 24 December decrypted on 25 December. But until then, traders could not read those fills. For real money we need a written plan: what people can still do, how we tell them, and when to stop taking orders.                                                                                    | Not started                             |
| **A legal check on who may use it**                           | Which rules apply, and where, is a question for a lawyer. We have not asked one yet.                                                                                                                                                                                                                                          | Not started                             |

Nothing is marked "designed" yet. We have ideas for several items, but no full design for any of them.
