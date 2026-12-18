# Testnet evidence

BSC testnet (chain 97). These are the Day 1 feasibility checks from 18 Dec 2026, not the Fathom market. Deposit, order, settle and withdraw transactions will be added when those contracts exist.

## Contracts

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
