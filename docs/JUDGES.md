# Testnet evidence

BSC testnet (chain 97). `pnpm verify` re-checks every contract and transaction here against the chain, with no keys.

## Fathom market

The vault and the mode A market, live on BSC testnet. Order sizes and limits were encrypted with Zama's relayer SDK. The tokens are test mocks with no value; the price is Chainlink's testnet BNB / USD feed.

| Contract                               | Address                                                                                                                        | Ladder                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| FathomVault                            | [`0x71ed61bf5c4d4b604b28f8e87d61480177cd2090`](https://testnet.bscscan.com/address/0x71ed61bf5c4d4b604b28f8e87d61480177cd2090) |                                                        |
| FathomMarket (end-to-end run)          | [`0x1a0ad658b917db27b2f1effd027986e83c51beae`](https://testnet.bscscan.com/address/0x1a0ad658b917db27b2f1effd027986e83c51beae) | $440 to $458, $2 steps, set when the feed read $449.06 |
| FathomMarket (settlement measurements) | [`0xe72bcac7193619d84a7327a6067039471bee724b`](https://testnet.bscscan.com/address/0xe72bcac7193619d84a7327a6067039471bee724b) | $428 to $446, $2 steps, set when the feed read $437.16 |

A market can only settle while the feed is inside its ladder, and the ladder is fixed when the market is deployed. On 21 Dec the feed was below the first market's $440 floor, so settlement reverted there and its three open orders were cancelled, which unlocked their funds ([`0x35cea4fc…`](https://testnet.bscscan.com/tx/0x35cea4fc07720c32058c7d2368072d562c69309a77b859e9c4bd5a6053f5fc8a), [`0x5504f038…`](https://testnet.bscscan.com/tx/0x5504f0387bc247cc822f4bef33e68aed4242926d060022c7793f62234ced6e2e), [`0x2716d955…`](https://testnet.bscscan.com/tx/0x2716d955a140d7a29f76bd3e5b660a3840784b6f3683b0b5fc31e0116cc5678f)).

### End-to-end run

`pnpm demo:run`, 2026-12-20 23:26 UTC. Record: [demo-run-2026-12-20.json](../evidence/data/testnet/demo-run-2026-12-20.json). Alice is [`0x9E684d923a3294F977aE454167c64E97daB83aF2`](https://testnet.bscscan.com/address/0x9E684d923a3294F977aE454167c64E97daB83aF2) and Bob is [`0xB5fC593d55dEa616962DC4A8F6510F5fFD39609F`](https://testnet.bscscan.com/address/0xB5fC593d55dEa616962DC4A8F6510F5fFD39609F).

| Step                                     | Gas       | Transaction                                                                                                        |
| ---------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------ |
| deploy FathomVault                       | 1,563,389 | [`0x83d5d3b9…`](https://testnet.bscscan.com/tx/0x83d5d3b9dec4aeee330029a56017c02be7c44696a6f30138e1d8b11f903fa5ac) |
| deploy FathomMarket                      | 2,384,164 | [`0xc718a50e…`](https://testnet.bscscan.com/tx/0xc718a50e1124a2c580b1eb413d78ce478d4d904bfb4dcd99d85a67926aecfcee) |
| vault.addToken(cWBNBMock)                | 91,749    | [`0xf4a526ad…`](https://testnet.bscscan.com/tx/0xf4a526adf3c56e5e3e8caa54f65b79c319aa64f0b460afb9f3d379c761d082e2) |
| vault.addToken(cUSDCMock)                | 74,649    | [`0x44cd2c5c…`](https://testnet.bscscan.com/tx/0x44cd2c5c234a155e0296d3d78dc7267f2a887351286eb122822741a6ce759de1) |
| vault.setMarket(market)                  | 47,839    | [`0x05b88fa6…`](https://testnet.bscscan.com/tx/0x05b88fa695da84a2b6de5ceb543661a27ec29f37f2b88321697c99b5e725c9e8) |
| Alice: mint cUSDCMock underlying         | 52,575    | [`0xdc8dfa5e…`](https://testnet.bscscan.com/tx/0xdc8dfa5e3c07fd55df94915d180e8599b8aaebd1a46f3a81108d6b33b7b43939) |
| Alice: approve wrapper                   | 46,892    | [`0x752fe5cc…`](https://testnet.bscscan.com/tx/0x752fe5cc72a267d6b74a9cade43bb277633fc0c82f4215732fdfe01f11e7cbd7) |
| Alice: wrap into cUSDCMock               | 349,560   | [`0xe642d27a…`](https://testnet.bscscan.com/tx/0xe642d27a669ebbe1625ad56b9688332bccf859e3baa1cf9d33206d518eeb4fc0) |
| Alice: setOperator(vault)                | 51,210    | [`0x4085f35a…`](https://testnet.bscscan.com/tx/0x4085f35adbfb18fa3fd4ea00b5651eb706475dc2e6ef04b00d7b94d0a80955f8) |
| Alice: deposit cUSDCMock                 | 691,721   | [`0x113bfa3f…`](https://testnet.bscscan.com/tx/0x113bfa3f85a6e0b7aeaedbeab14ca34fa6653f1c7ccf64b560b102d6bbe353f4) |
| Bob: mint cWBNBMock underlying           | 51,303    | [`0xe55bfcfe…`](https://testnet.bscscan.com/tx/0xe55bfcfe2ee7d2647286770cb51e0cdb393cb8e5a706828f48569831be87555b) |
| Bob: approve wrapper                     | 46,354    | [`0x5f966504…`](https://testnet.bscscan.com/tx/0x5f9665041fdadfc97077c916cad03cb7784695650533ac6c6c8165682f1d5d3d) |
| Bob: wrap into cWBNBMock                 | 346,942   | [`0x54cc9628…`](https://testnet.bscscan.com/tx/0x54cc9628c9fab984179b9a6a565480f183e231584509d051632a80e3d1ce3eaf) |
| Bob: setOperator(vault)                  | 46,217    | [`0xc253ba4d…`](https://testnet.bscscan.com/tx/0xc253ba4dff477af593b614a2bf740ad250bcd9bdc685eea8a5ce64629c2b1d04) |
| Bob: deposit cWBNBMock                   | 698,092   | [`0xa39bc7f8…`](https://testnet.bscscan.com/tx/0xa39bc7f865696d89e1f5354164104689a9859178341533b6f087dcab19c4020c) |
| Alice: place buy (size, limit encrypted) | 893,666   | [`0xb4157e6c…`](https://testnet.bscscan.com/tx/0xb4157e6c0a4417dd0251e89952513eaeed423159d5ab85a905477ade868d771e) |
| Bob: place sell (size, limit encrypted)  | 865,426   | [`0xff500a32…`](https://testnet.bscscan.com/tx/0xff500a32d3d8c8f4fc7429cb311315449e01783352eef526ccac8a1ca0b93147) |
| Alice: place a second buy                | 879,414   | [`0xd35e2efa…`](https://testnet.bscscan.com/tx/0xd35e2efa6ebf56ec4315816dc9e299f77aea3a20115be31510a738725d528c29) |
| Alice: cancel the second buy             | 181,319   | [`0x0ea5b665…`](https://testnet.bscscan.com/tx/0x0ea5b66541ae27a22cf4e8c755160bcd44472a718dbe311bfe4d0d6b0af012f7) |
| settle batch 0                           | 987,365   | [`0x868dbd19…`](https://testnet.bscscan.com/tx/0x868dbd19124b7cb866eb1ad555bf8c69d9b56c10009ab127c9b5790b2ed21e47) |
| Bob: withdraw cUSDCMock                  | 776,792   | [`0xda19c8d7…`](https://testnet.bscscan.com/tx/0xda19c8d7b0a414eca72d3a9a1dfbb5972a1b0f3323c5fb357fe3e63ca968b4e8) |
| Alice: withdraw cWBNBMock                | 758,262   | [`0xd3419fbf…`](https://testnet.bscscan.com/tx/0xd3419fbfd4f04330618c37d2095c24e4627d5d64a216e24493439976ae1bdb63) |

Batch 0 settled at **$450**. Each trader decrypted their own values, and all six equal the plain-text reference matcher:

| Value                | Token     | Decrypted | Reference |
| -------------------- | --------- | --------- | --------- |
| Alice, fill          | cWBNBMock | 4,000     | 4,000     |
| Bob, fill            | cWBNBMock | 4,000     | 4,000     |
| Alice, vault balance | cWBNBMock | 4,000     | 4,000     |
| Alice, vault balance | cUSDCMock | 5,070,000 | 5,070,000 |
| Bob, vault balance   | cWBNBMock | 0         | 0         |
| Bob, vault balance   | cUSDCMock | 1,800,000 | 1,800,000 |

Amounts are in units of 0.000001 token. Bob then withdrew 1,800,000 units of cUSDCMock and Alice 4,000 units of cWBNBMock, leaving those two vault balances at 0.

### Larger batches

`pnpm demo:measure`, 2026-12-21 19:38 UTC. Record: [settle-gas-2026-12-21.json](../evidence/data/testnet/settle-gas-2026-12-21.json). Every decrypted fill equals the reference matcher.

| Buys + sells | Settled at | Settlement gas | Transaction                                                                                                        |
| ------------ | ---------- | -------------- | ------------------------------------------------------------------------------------------------------------------ |
| 3 + 3        | $438       | 2,467,293      | [`0x4c68408c…`](https://testnet.bscscan.com/tx/0x4c68408ccd5d1430f6ba7dfbafe850f10f1ca125cc1080198b744bd773ac119f) |
| 6 + 6        | $438       | 4,766,999      | [`0xe4e07f56…`](https://testnet.bscscan.com/tx/0xe4e07f56b455b272f59ef06335414ae557906aa0c21daec54ed58e4830bc1e4c) |

### Runs that stopped early

Their transactions are recorded too. The public RPC refused two demo runs partway with "txpool is full" ([demo-attempt-1-2026-12-20.json](../evidence/data/testnet/demo-attempt-1-2026-12-20.json), [demo-attempt-2-2026-12-20.json](../evidence/data/testnet/demo-attempt-2-2026-12-20.json)), and three measurement attempts stopped before settling ([settle-gas-interrupted-2026-12-20.json](../evidence/data/testnet/settle-gas-interrupted-2026-12-20.json), [settle-gas-interrupted-2026-12-21.json](../evidence/data/testnet/settle-gas-interrupted-2026-12-21.json)).

## Day 1 checks: contracts

The feasibility checks from 18 Dec 2026.

| Contract                     | Address                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| FHECounter                   | [`0x0661492e56b3ee8f3ffbc090315a06f68d6bd3a5`](https://testnet.bscscan.com/address/0x0661492e56b3ee8f3ffbc090315a06f68d6bd3a5) |
| MockWBNB                     | [`0xca5661c2c8f758ee63151f97a5f22e24a58d769b`](https://testnet.bscscan.com/address/0xca5661c2c8f758ee63151f97a5f22e24a58d769b) |
| cWBNBMock (ERC-7984 wrapper) | [`0x373ac6e742e835c66a3eb3114069e7f66e2c751d`](https://testnet.bscscan.com/address/0x373ac6e742e835c66a3eb3114069e7f66e2c751d) |

## 1. Encrypted counter

Added encrypted 40 and 2. The user decrypted **42**.

| Step              | Gas     | Transaction                                                                                                        |
| ----------------- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| deploy FHECounter | 606,401 | [`0x2fdc525f…`](https://testnet.bscscan.com/tx/0x2fdc525fbb86a72f7118eb3cbecbce53c4cf4eeddd4f0f465bfe4926b7573566) |
| increment(40)     | 347,793 | [`0xcd1bf8d9…`](https://testnet.bscscan.com/tx/0xcd1bf8d9c4c46a1db00239530474f196ccac2bec710b2f7d44463bd0ad7fc340) |
| increment(2)      | 324,061 | [`0x8cef89d4…`](https://testnet.bscscan.com/tx/0x8cef89d4999db2413023c48188c806c93bbd02a1ffb80e264b657e3f62f648ea) |

## 2. Wrapping

The user decrypted **10,000 cUSDCMock** and **25 cWBNBMock**.

| Step                           | Gas       | Transaction                                                                                                        |
| ------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------ |
| mint USDCMock                  | 52,587    | [`0xb427194f…`](https://testnet.bscscan.com/tx/0xb427194f18557dc8d4a636ed9dd111176df7b7920bfecdd0a2538f53fb8f6bf0) |
| approve USDCMock               | 46,904    | [`0x8a10b642…`](https://testnet.bscscan.com/tx/0x8a10b642a8255bb09e1a30249e4d42488839ae7cb6c102d62d4bb73c072faa96) |
| wrap USDCMock                  | 374,973   | [`0xc2f9db28…`](https://testnet.bscscan.com/tx/0xc2f9db28b38bf1c761d247352935e3261f9d525fbfb55ffc549953c1b21b165e) |
| deploy MockWBNB                | 508,134   | [`0x31ec2d15…`](https://testnet.bscscan.com/tx/0x31ec2d1558f7293a7938f352f94f81a37175fdce704841bf675d6c29dcaef5a4) |
| deploy MockConfidentialWrapper | 2,477,310 | [`0x73ed5e5f…`](https://testnet.bscscan.com/tx/0x73ed5e5f5aca8066a042993f0fdf08523730ab7b32c67c825a8748443fb5e02e) |
| mint WBNBMock                  | 68,427    | [`0xc7c80ae2…`](https://testnet.bscscan.com/tx/0xc7c80ae29d61cea86a2c2c1f389df76708ca379b5c25fce8dcf6b839a6bff6d1) |
| approve WBNBMock               | 46,378    | [`0xd7a47ac1…`](https://testnet.bscscan.com/tx/0xd7a47ac1800e94f03235907f7130e16befdef8bcad8a60b25c27ad1df68c892e) |
| wrap WBNBMock                  | 358,574   | [`0x04a9cc89…`](https://testnet.bscscan.com/tx/0x04a9cc89e9d58a14dcc3b8aee0f159925d32de910d6aee99d52f584c1cd89f47) |

## 3. Matching benchmark

A buy of 10 and a sell of 4 matched. The buyer decrypted a fill of **4**. The benchmark contract holds no funds. "Seed" creates test orders with trivially encrypted values, which are not private.

| Step                             | Gas       | Transaction                                                                                                        |
| -------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------ |
| deploy MatchBench                | 1,235,796 | [`0xecb9ba01…`](https://testnet.bscscan.com/tx/0xecb9ba01b01d23b25c553360f5fb00291af2776d5a8fb618178974a3fb4269bc) |
| place buy                        | 489,988   | [`0xcb02de08…`](https://testnet.bscscan.com/tx/0xcb02de08f75826337ec149eaac71b6bcd716e2afde6a5e5d678eef0d96d1e436) |
| place sell                       | 436,598   | [`0x57ec91af…`](https://testnet.bscscan.com/tx/0x57ec91af87689d35b37ff301222157e56a95208594d8d5b09e67d4af36aff367) |
| compare + select                 | 165,646   | [`0xd5e8e87d…`](https://testnet.bscscan.com/tx/0xd5e8e87d3d0d5deded19624cf1cfb6f6e380b2445951252804b42548a599eacc) |
| 1-vs-1 full settlement           | 848,505   | [`0x33bfc108…`](https://testnet.bscscan.com/tx/0x33bfc108a1f9aa79167084ed5d6b6fcc06dbfe321b227fc06ada014bdf7e17a3) |
| deploy MatchBench                | 1,235,796 | [`0xe98e4e3b…`](https://testnet.bscscan.com/tx/0xe98e4e3bfe42f88e819a3f4620c0d74d1c0b090a9c2fe4fd84e3e59bf107bf94) |
| seed 4 orders                    | 833,520   | [`0xa09a9ace…`](https://testnet.bscscan.com/tx/0xa09a9ace80259efba6b0c40c8ca934410d16bb72d514e83c89c1c74b36a04b98) |
| settle 4 orders, fills only      | 760,055   | [`0x933c3ce0…`](https://testnet.bscscan.com/tx/0x933c3ce0eacfd82069c0b7c58919395ec1ce081a3f9f7bcba99997d0de805290) |
| settle 4 orders, full settlement | 1,675,420 | [`0x3b953e6b…`](https://testnet.bscscan.com/tx/0x3b953e6b1df97cf7be886819993a095511378ab73b7790a2db7854ce9315920b) |
| deploy MatchBench                | 1,235,796 | [`0xd7f75ef9…`](https://testnet.bscscan.com/tx/0xd7f75ef9f7b09aba55c1cf6dcc10251980200c9acf8cad8c72ddacfcecc3aea9) |
| seed 8 orders                    | 1,519,922 | [`0xabb198de…`](https://testnet.bscscan.com/tx/0xabb198de26049de2b6125e1d0fb40e0a66664553581f8b50222b4540b7fc8008) |
| settle 8 orders, fills only      | 1,442,961 | [`0x7895f8a2…`](https://testnet.bscscan.com/tx/0x7895f8a2622343630698f446aceb381952d6283d963ac483d6a46a729d917852) |
| settle 8 orders, full settlement | 3,273,686 | [`0xb506b1c8…`](https://testnet.bscscan.com/tx/0xb506b1c81a05fdc380235b4fe29f2244af1226445fc5eafd388bf27584a5be0f) |
| deploy MatchBench                | 1,235,796 | [`0xe2e64298…`](https://testnet.bscscan.com/tx/0xe2e64298ce0bcd416b03c0eb995751d44a4f97916a1008c4c1f0c813601ecf11) |
| seed 16 orders                   | 2,892,736 | [`0xdd843922…`](https://testnet.bscscan.com/tx/0xdd8439225890caaeb9ba9f86d6e2c0fdbca892ec0f43a61fd9e50640b144adbb) |
| settle 16 orders, fills only     | 2,808,782 | [`0x098e2360…`](https://testnet.bscscan.com/tx/0x098e23603db8944c6c3d15b7ba057bf692283b2dcf7da4ae253c9291002a840b) |
