# Testnet evidence

**Live app: [fathom-ten-xi.vercel.app](https://fathom-ten-xi.vercel.app/)**. The quickest way in: open [Trade](https://fathom-ten-xi.vercel.app/trade) and press **Try as a guest, no wallet needed** ([the steps](#first-way-try-as-a-guest-no-wallet-needed)). Or [step through a recorded order](https://fathom-ten-xi.vercel.app/#recorded-order) without trading.

BSC testnet (chain 97). `pnpm verify` re-checks every contract and transaction here against the chain, with no keys, and checks on chain that the live vault is finalised.

## Walkthrough of the site

There are two ways to try it. Both trade on the same live contracts, with test tokens that have no value.

### First way: Try as a guest, no wallet needed

It works in an ordinary browser, on a phone or a computer. There is nothing to install and no wallet pop-ups. Allow about 4 to 5 minutes from deposit to result, because a batch closes every 5 minutes; if you wait for the next batch, it takes longer.

1. **Start.** Open [Trade](https://fathom-ten-xi.vercel.app/trade) and press **Try as a guest, no wallet needed**. Your browser makes a testnet wallet, and our guest service sends it a little tBNB for gas.
2. **Get test tokens.** Press **Get test tokens and deposit**. The page signs each transaction for you, then moves to the order form.
3. **Place your order.** Keep **Buy**, size 0.1 and the price marked "near the current price", and press **Place encrypted buy**. If the page says the batch is about to close, press **Wait for the next batch** first, so that the demo bot has time to answer.
4. **See your result.** **My orders** counts down to the end of the batch. When it says **Your result is ready**, press **Decrypt**, and compare **What the public sees** with **What you see**.

The guest wallet's key stays in that browser. Never send real money to it. We pay for up to 3 guests per internet address in 24 hours, and a set number a day for everyone. If guest wallets are not available, the page says so: use the second way, or the recorded order. [docs/GUEST_WALLET.md](GUEST_WALLET.md) has the limits and the test on a real phone.

### Second way: MetaMask

It works in a desktop browser with MetaMask (or Rabby, OKX) and on a phone inside a wallet app's browser (MetaMask, Trust, OKX). Use a fresh wallet if you like: nothing needs to be in it before step 2. These steps also explain more of what each page shows.

1. **Open the site.** Home opens with one recorded testnet order: switch between **Public sees** and **Alice sees** to compare ciphertext with the decrypted values. Below it, **Two traders, one difference** sets a real sandwich ("Real BSC case, mainnet") next to a different order on Fathom (testnet). Then **See a real order, no wallet needed** steps through one recorded batch: order, match, settle, fill, each with its transaction. Click **Try as a guest** to go to the Trade page, where you can also connect a wallet.
2. **Connect.** Click **Connect wallet**, approve, then **Switch to BSC testnet** (the wallet adds the network if it doesn't have it). The **Gas** line at the top of the Trade page shows your tBNB, which only pays network fees. If it says that may not be enough, follow its link to the BNB Chain testnet faucet, get tBNB, and reload.
3. **Deposit quote tokens.** A new wallet sees two steps: **1. Get test tokens** and **2. Place your order**. No order can be sent before the first, because it would trade nothing. Click **Get test tokens and deposit**: 2000 cUSDCMock, which a buy pays with. Confirm each transaction in the wallet: mint (free test tokens), approve, wrap into the confidential token, let the vault move them (first time only), deposit. The first deposit encrypts in your browser for the first time, which downloads Zama's public key and can take a minute or more; later ones are quicker. The page then moves to the order form. Each deposit is for one token: to sell as well, choose **Sell**, and step 1 asks for **cWBNBMock**. Other amounts are under **Your encrypted balance**.
4. **See your balance.** Click **Decrypt my balance** and sign the decryption request (a signature, not a transaction). The table shows the public ciphertext handle next to your decrypted amount.
5. **Place an order.** Under **Place an order**, choose **Buy**, size 0.1, and a price from the list (in dollars; the one marked "near the current price" fills if the price holds). Click **Place encrypted buy**. Only ciphertext and a proof leave the browser.
6. **Wait for the batch.** **Batch N closes in** counts down to the end of the 5-minute batch, with how many buys and sells it holds: counts only. Below it, the **Price ladder** shows all 10 prices and marks the one nearest the feed. The **Demo bot** label at the top says whether the bot is online; if it is, it adds one sell to the batch ([docs/BOTS.md](BOTS.md)). Without a counter-order, **My orders** says nobody was on the other side, your buy settles with no fill and its funds come back; **Try again in the new batch** fills in the form for another go. With under 120 seconds left, the page offers **Wait for the next batch** first, because the bot may not have time to answer.
7. **Settle.** When the batch has closed, a **Settle batch N** button appears under "Closed batches waiting to settle". Anyone can press it. It runs once per batch, and the bot does it too, so when the bot is online the batch may settle before you press anything.
8. **Compare the two views.** Under **My orders**, the order you just placed is already selected, with a countdown to the end of its batch. When the batch settles, it says **Your result is ready**. **What the public sees** has the trader, the side, the batch and four ciphertext handles (size, limit, locked, and the fill once the batch settles), which is everything `orderHandles` returns to anyone. Each handle is a checkered block; open it to read the whole handle. Under **What you see**, click **Decrypt**: size, limit in dollars, the amount locked, and the fill at the batch price. If you decrypted before the batch settled, the fill says so: press **Decrypt** again. If the size is 0, the page says that your balance was empty when you placed the order, and offers the deposit.
9. **Withdraw.** Back under **Your encrypted balance**, choose **Withdraw**, a token and an amount, then press the **Withdraw** button. The tokens go back to your wallet as the confidential token.
10. **Auditor.** On the **Auditor** page, grant an address read access, and revoke it. The page lists what an auditor can and can't do, and links to the test for attack 10 and to its transactions [below](#attacks-on-bsc-testnet).

Every value on the site that is a test value says so: the tokens are open-mint mocks with no value, and the price is Chainlink's BNB / USD feed on BSC testnet.

## Live deployment

Deployed 2026-12-22 10:16 UTC. Record: [bsctestnet.json](../evidence/data/deployments/bsctestnet.json). Order sizes and limits are encrypted with Zama's relayer SDK. The tokens are test mocks with no value; the price is Chainlink's testnet BNB / USD feed ([`0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526`](https://testnet.bscscan.com/address/0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526)).

| Contract                             | Address                                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| FathomVault                          | [`0x6e98f2d4d1861a31745a02e47fcd0a5f2f4d21d9`](https://testnet.bscscan.com/address/0x6e98f2d4d1861a31745a02e47fcd0a5f2f4d21d9) |
| FathomMarket (cWBNBMock / cUSDCMock) | [`0x9002f01119670a967a36487e66344b3cacf19d46`](https://testnet.bscscan.com/address/0x9002f01119670a967a36487e66344b3cacf19d46) |

**The vault is finalised.** `vault.finalize()` ran last in the deployment ([`0x258df986…`](https://testnet.bscscan.com/tx/0x258df986917035f7ab39b58bb7c6dd23412c561211ccdb74bedec6b378de4c35)): the token and market lists are frozen and ownership is renounced, so `owner()` is the zero address and no market can be added or removed. `pnpm verify` reads `finalized()`, `owner()` and `isMarket(market)` on chain.

**One ladder per batch.** The market has 10 ticks, $2 apart. The first order of each batch reads the feed and centres that batch's ladder on it; `batchLadder(batchId)` returns it. The ladder never changes after that.

### End-to-end run

`pnpm demo:run`, 2026-12-22 10:22 UTC. Record: [demo-run-2026-12-22.json](../evidence/data/testnet/demo-run-2026-12-22.json). Alice is [`0x9E684d923a3294F977aE454167c64E97daB83aF2`](https://testnet.bscscan.com/address/0x9E684d923a3294F977aE454167c64E97daB83aF2) and Bob is [`0xB5fC593d55dEa616962DC4A8F6510F5fFD39609F`](https://testnet.bscscan.com/address/0xB5fC593d55dEa616962DC4A8F6510F5fFD39609F).

| Step                                             | Gas       | Transaction                                                                                                        |
| ------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------ |
| deploy FathomVault                               | 1,632,825 | [`0xb15acd73…`](https://testnet.bscscan.com/tx/0xb15acd73f6c16a333f0df4752f2d881e7fb6456ba710a836b395280b196c4603) |
| deploy FathomMarket                              | 2,689,650 | [`0x7489bba1…`](https://testnet.bscscan.com/tx/0x7489bba1f441423cfa8862d7ef7f537c111c229185aacf8b4a827a5ec1693c9a) |
| vault.addToken(cWBNBMock)                        | 93,897    | [`0xe9e50481…`](https://testnet.bscscan.com/tx/0xe9e50481c6be5fd4980a11902a25c3efa825538e953fd7440873b2bc2c1db554) |
| vault.addToken(cUSDCMock)                        | 76,797    | [`0x50d31ab5…`](https://testnet.bscscan.com/tx/0x50d31ab5be1ac850d8758bcf573872d1753ed312c3014f7dc496b28cd236d40c) |
| vault.setMarket(market)                          | 49,965    | [`0x41d903fc…`](https://testnet.bscscan.com/tx/0x41d903fca15887ec5fa45c2c154cc370c0993f9f2364dc5c06478afb4b9b1b1f) |
| vault.finalize() (lists frozen, owner renounced) | 56,295    | [`0x258df986…`](https://testnet.bscscan.com/tx/0x258df986917035f7ab39b58bb7c6dd23412c561211ccdb74bedec6b378de4c35) |
| Alice: mint cUSDCMock underlying                 | 52,575    | [`0x9f174121…`](https://testnet.bscscan.com/tx/0x9f17412136d5d9efd53b632379fccdf62e2d63460972debeb973e13e89d02f39) |
| Alice: approve wrapper                           | 46,892    | [`0xdc9cdeba…`](https://testnet.bscscan.com/tx/0xdc9cdeba196f7599f264ea0fb074d489e7e076f9fba3beb3e07095ff2b16adc0) |
| Alice: wrap into cUSDCMock                       | 349,560   | [`0xaad856d5…`](https://testnet.bscscan.com/tx/0xaad856d5e8840e3dbdad68c3fd7066966838c67462703743086066c85e26ac9e) |
| Alice: setOperator(vault)                        | 51,210    | [`0x8b0ab61a…`](https://testnet.bscscan.com/tx/0x8b0ab61acaae4de69d1eb675912590a69976a9ba1a612a775678e679115d01e8) |
| Alice: deposit cUSDCMock                         | 691,733   | [`0x6574151d…`](https://testnet.bscscan.com/tx/0x6574151d8932303e6d648e72ef68e48d648034064e7f829b494fec5afd0724d0) |
| Bob: mint cWBNBMock underlying                   | 51,303    | [`0x204fb02e…`](https://testnet.bscscan.com/tx/0x204fb02e393e9f0e96503d21871af68dabba4737cf81da2c2a322022d6d67f86) |
| Bob: approve wrapper                             | 46,354    | [`0xe27f56c7…`](https://testnet.bscscan.com/tx/0xe27f56c7d91ddecfc9f61f39ec64d0c8e5e252c6ab32fd4e49624c16927cdc3f) |
| Bob: wrap into cWBNBMock                         | 346,942   | [`0xc24b4e71…`](https://testnet.bscscan.com/tx/0xc24b4e71d52112e7d72d0074551eccee67f94ed7300a8e6b125d369768ceeb45) |
| Bob: setOperator(vault)                          | 46,217    | [`0xf185e8a7…`](https://testnet.bscscan.com/tx/0xf185e8a713ccab6a40a8d67a707bd705fdb9809ae23ba48887a633e3c9ca4d2b) |
| Bob: deposit cWBNBMock                           | 698,096   | [`0x094f9397…`](https://testnet.bscscan.com/tx/0x094f9397a8639d9f29e0d35c03dbad1da41f0aac89237feb2491ca912430794a) |
| Alice: place buy (size, limit encrypted)         | 961,666   | [`0xfc17f978…`](https://testnet.bscscan.com/tx/0xfc17f978d1df30ba09f33bae0c17a8fd92f418c3aa3be7ee2893937ddc51aeb2) |
| Bob: place sell (size, limit encrypted)          | 891,090   | [`0xbc5ba324…`](https://testnet.bscscan.com/tx/0xbc5ba324108851fa6609215e8774e152f775015b40fb1f59288e9c595ee4a39c) |
| settle batch 0                                   | 965,229   | [`0xc3d1d11a…`](https://testnet.bscscan.com/tx/0xc3d1d11a61e34a58b4df43028177bb2193f81c224fadcc263f25317286096913) |
| Alice: place a buy in the next batch             | 964,430   | [`0x5c1be04b…`](https://testnet.bscscan.com/tx/0x5c1be04b410af4bc44040589a47a1323ba54c8e19b3e38575546b054269a2493) |
| Alice: cancel that buy                           | 181,186   | [`0x39486a0d…`](https://testnet.bscscan.com/tx/0x39486a0da97633c15271ddfa60ebee04a9c28c6b0f7491d912e75c8ca4a45c67) |
| Bob: withdraw cUSDCMock                          | 751,401   | [`0x8221e542…`](https://testnet.bscscan.com/tx/0x8221e542df832803a47438807186ca2b695d2f65ce76542619cb461577daee2f) |
| Alice: withdraw cWBNBMock                        | 758,296   | [`0x2b9811af…`](https://testnet.bscscan.com/tx/0x2b9811af9dcaa7a84adf5bb7622d55e8c6a80faa7f613103ca091b7b172b5247) |

Batch 0 opened with the ladder $432 to $450 and settled at **$442**. Each trader decrypted their own values, and all six equal the plain-text reference matcher:

| Value                | Token     | Decrypted | Reference |
| -------------------- | --------- | --------- | --------- |
| Alice, fill          | cWBNBMock | 4,000     | 4,000     |
| Bob, fill            | cWBNBMock | 4,000     | 4,000     |
| Alice, vault balance | cWBNBMock | 4,000     | 4,000     |
| Alice, vault balance | cUSDCMock | 5,282,000 | 5,282,000 |
| Bob, vault balance   | cWBNBMock | 0         | 0         |
| Bob, vault balance   | cUSDCMock | 1,768,000 | 1,768,000 |

Amounts are in units of 0.000001 token. Alice then placed a buy in batch 1, which locked 2,250,000 units of her cUSDCMock, and cancelled it: her balance went back to 5,282,000. Bob withdrew 1,768,000 units of cUSDCMock and Alice 4,000 units of cWBNBMock, leaving those two vault balances at 0.

### Larger batches

`pnpm demo:measure`, 2026-12-22 10:24 UTC (3 + 3) and 2026-12-22 10:37 UTC (6 + 6). Records: [settle-gas-2026-12-22T1024-9002f011.json](../evidence/data/testnet/settle-gas-2026-12-22T1024-9002f011.json), [settle-gas-2026-12-22T1037-9002f011.json](../evidence/data/testnet/settle-gas-2026-12-22T1037-9002f011.json). The first attempt at 6 + 6 stopped during deposits when the RPC connection failed; its transactions are in [settle-gas-interrupted-2026-12-22.json](../evidence/data/testnet/settle-gas-interrupted-2026-12-22.json). One order per address per side, so six traders each placed one buy and one sell: Alice, Bob and four helper wallets ([`0x42D611591EFADEE7198CB9766F183A2bEDA4D7fE`](https://testnet.bscscan.com/address/0x42D611591EFADEE7198CB9766F183A2bEDA4D7fE), [`0x9bAFE86abfB35c810886bec54f887433FF17aC5B`](https://testnet.bscscan.com/address/0x9bAFE86abfB35c810886bec54f887433FF17aC5B), [`0x14F6Dfb5Fea72D4c840A0C9F19aEf54ee284762e`](https://testnet.bscscan.com/address/0x14F6Dfb5Fea72D4c840A0C9F19aEf54ee284762e), [`0x80A11bb6C0B12cb59f28969F36bf37E621CcD6F2`](https://testnet.bscscan.com/address/0x80A11bb6C0B12cb59f28969F36bf37E621CcD6F2)). Every one of the 18 decrypted fills equals the reference matcher.

| Buys + sells | Ladder       | Settled at | Settlement gas | Transaction                                                                                                        |
| ------------ | ------------ | ---------- | -------------- | ------------------------------------------------------------------------------------------------------------------ |
| 3 + 3        | $432 to $450 | $442       | 2,466,267      | [`0x8c4e117e…`](https://testnet.bscscan.com/tx/0x8c4e117eaccb0498ad04c02895b20c67227e35a64d9ae2467e20b826a7b1f151) |
| 6 + 6        | $436 to $454 | $446       | 4,813,805      | [`0x5c5d78cb…`](https://testnet.bscscan.com/tx/0x5c5d78cb29e25314312918ce55c7dedb7813bdce47b48d67be3e32c90dcfb762) |

### The always-on bot fills an order

`node scripts/bots/test-order.ts`, 2026-12-23. Record: [bot-fill-2026-12-23.json](../evidence/data/testnet/bot-fill-2026-12-23.json). Our own second test wallet, not the bot's and not the deployer's, placed one buy of 0.05 cWBNBMock ([`0xdd2cb39a…`](https://testnet.bscscan.com/tx/0xdd2cb39add026ece289ff7383a1b3caa17a5b9b25f67597c60164321153ed4ff)). The bot on Railway placed the counter-order ([`0xa72c1121…`](https://testnet.bscscan.com/tx/0xa72c11212bda766fd6c3264d7212cd002b3754962b0bef511dba6af7a6c31534)), seen 6 seconds later, and settled batch 400 at $454 ([`0x0c7fa415…`](https://testnet.bscscan.com/tx/0x0c7fa41516ccd79c8cdeb1de197a0fbba993c15365498d549602e72b365386ff)). The decrypted fill was the full 0.05.

## Attacks on BSC testnet

`pnpm attacks:testnet`, 2026-12-22 12:41 UTC, batch 31 (settled at $442). Record: [attacks-2026-12-22T1241.json](../evidence/data/testnet/attacks-2026-12-22T1241.json). **10 of 10 attacks held.** `pnpm verify` re-checks every transaction (including the ones that must revert) and re-runs every recorded `eth_call`.

| #   | Attack                                    | Held | Transactions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ----------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3   | Prober places a dust order                | yes  | [0xdcf9ecad…](https://testnet.bscscan.com/tx/0xdcf9ecade7148bdc7c73fd1285535ae13f48df0f95cd786c87423ee96ced4743), [0xb3c7da07…](https://testnet.bscscan.com/tx/0xb3c7da075093c9f58203c10ac683868c47f6d2f8d1d393e961d0dcc620601c28)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 4   | Order larger than the balance             | yes  | [0x7ff50c61…](https://testnet.bscscan.com/tx/0x7ff50c61aac47df9e837b83769138f32ba9f157bfac0b457f7d83c9a70f14692), [0x325fa1f0…](https://testnet.bscscan.com/tx/0x325fa1f062368eff568875ec72b53c0bb6e5dec7e4ee097fc00319bc96772c17)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 5   | Settle twice, or before the window closes | yes  | [0x28d78a76…](https://testnet.bscscan.com/tx/0x28d78a7631950aa3109d0162bb3c86b3e3c72769e77930cf1447242b8f621973), [0xdcf243b2…](https://testnet.bscscan.com/tx/0xdcf243b28e6e47b56e639a9a5c68ebffed52f2d0982f8792800476f59cf6117e), [0x466f668a…](https://testnet.bscscan.com/tx/0x466f668a683f8fb64b481ac6d241e742bbd304889578fa0cfafc2b66e99a4719)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 6   | Cancel and fill race                      | yes  | [0x8bf6dd32…](https://testnet.bscscan.com/tx/0x8bf6dd329af6a04b31c00e461a0dfe83f8b47ca49105597f305233e8c007d1c5), [0x49ea539e…](https://testnet.bscscan.com/tx/0x49ea539ed3e8db9793b96988beebc1fff7e04a47877a985a34c6c754c549a014), [0x7c10b4e0…](https://testnet.bscscan.com/tx/0x7c10b4e0e914887e8ef72af11e80e7250e7cd5648f832a2448bc537215a49e36)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 7   | Decrypt another trader's handles          | yes  | No transaction: a stranger asks the relayer to decrypt other traders' handles and is refused each time (see record)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 8   | Rogue market after finalize               | yes  | 3 eth_calls, re-run by verify                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 9   | Slot spam: a second order on one side     | yes  | [0xb38e0c42…](https://testnet.bscscan.com/tx/0xb38e0c42c5b02596a2244da8fb5638a43093c90baa15b2bc8bbec1315885a6f6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 10  | Auditor tries to withdraw                 | yes  | [0x0e49bb47…](https://testnet.bscscan.com/tx/0x0e49bb4766309619acb27f3a4e3f33cce3f9514b2a59041f596be006a76734c3), [0xb9f46cd8…](https://testnet.bscscan.com/tx/0xb9f46cd87173a3abbd4a8497bfc31b027fb680eab343fa4023b8702ef5c524de), [0x798cbabe…](https://testnet.bscscan.com/tx/0x798cbabe3f9e55ee85e22645b288981a7ac32123a48b3bd7b2678efa7f57d1d8), [0x29c24410…](https://testnet.bscscan.com/tx/0x29c24410a9e5323efb7276534748ed9128d95b36fc6891c568a4efd23bf56013), [0x1580b1a3…](https://testnet.bscscan.com/tx/0x1580b1a369ac608899ff5be0cfb97e7c282fa1517b08e62049b7db3eda77e47b), [0x1dee8c04…](https://testnet.bscscan.com/tx/0x1dee8c0479cd3294af2b902e34211a041e11862dd0ebbebdb70e26f45a6b0126), [0x70f34c50…](https://testnet.bscscan.com/tx/0x70f34c5070f78410f2a1a7fc3502b271657a54377d26b4469da0f36f604e48bb) |
| 11  | Mempool watcher reads a pending order     | yes  | [0x763f5706…](https://testnet.bscscan.com/tx/0x763f5706c14074e755db66426c6f1e9586a1625182074b9b87b9b5c0a5dbf32c)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 12  | Copy-trader tracks a whale's fills        | yes  | No transaction: searches the logs, getters and storage slots of this run's transactions for the whale's fill, cost, lock, refund and balance (see record)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Earlier attempts on the same day stopped on errors in the runner script itself (a stale RPC read, `eth_getLogs` refused by the RPC, the relayer briefly unreachable), before writing a record. No attack failed in them. Their transactions are on chain from the same wallets, but they are not part of the evidence.

## Known limits

The full list is in the [README](../README.md#known-limits). One of them can show up while you try the site:

**A limit can move while an order is on its way.** An order carries its limit as a step on the batch's price ladder, not as a price, and the batch's first order fixes that ladder at the feed price in its own block.

- **A real case:** order 83, in batch 1806 on 28 Dec 2026. The trader chose $460. The feed moved from $456.64 to $458.23 at 16:47:53 UTC, before the order landed. It was the batch's first order, so the ladder started at $448 instead of $446, and the same step meant $462.
- **What the website does:** it reads the prices again after encrypting, just before it sends. If the step no longer means the chosen price, it sends nothing and asks you to place the order again. After the order lands, it reads the ladder in that block. If the limit still differs, it shows the real one with a Cancel button.
- **What is left:** the prices can still move between that last check and the order's block, for example while a wallet waits for you to confirm. The website lowers the risk but can't remove it.
- **The real fix:** a future contract should take the ladder the trader expects, and refuse the order if it differs. The live contracts are final, so this needs new ones.

Both markets work this way. [test/OrderLimit.ts](../test/OrderLimit.ts) runs the website's checks against both contracts.

## Previous deployments

Kept so their transactions stay checkable; `pnpm verify` still covers them.

### v1, 20 to 21 Dec 2026 (record: [bsctestnet-v1-2026-12-20.json](../evidence/data/deployments/bsctestnet-v1-2026-12-20.json))

Replaced for two reasons:

- **Ladder floor.** Each market's ladder was fixed when the market was deployed. When the feed fell below a market's floor, settlement reverted until traders cancelled. The live market centres a new ladder on the feed for every batch.
- **Owner power.** The vault owner could register any contract as a market at any time, and a registered market can move balances (test/attacks/08-rogue-market.ts shows it). The live vault is finalised: the lists are frozen and ownership is renounced.

The vault and the mode A market, live on BSC testnet. Order sizes and limits were encrypted with Zama's relayer SDK. The tokens are test mocks with no value; the price is Chainlink's testnet BNB / USD feed.

| Contract                               | Address                                                                                                                        | Ladder                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| FathomVault                            | [`0x71ed61bf5c4d4b604b28f8e87d61480177cd2090`](https://testnet.bscscan.com/address/0x71ed61bf5c4d4b604b28f8e87d61480177cd2090) |                                                        |
| FathomMarket (end-to-end run)          | [`0x1a0ad658b917db27b2f1effd027986e83c51beae`](https://testnet.bscscan.com/address/0x1a0ad658b917db27b2f1effd027986e83c51beae) | $440 to $458, $2 steps, set when the feed read $449.06 |
| FathomMarket (settlement measurements) | [`0xe72bcac7193619d84a7327a6067039471bee724b`](https://testnet.bscscan.com/address/0xe72bcac7193619d84a7327a6067039471bee724b) | $428 to $446, $2 steps, set when the feed read $437.16 |

A market can only settle while the feed is inside its ladder, and the ladder is fixed when the market is deployed. On 21 Dec the feed was below the first market's $440 floor, so settlement reverted there and its three open orders were cancelled, which unlocked their funds ([`0x35cea4fc…`](https://testnet.bscscan.com/tx/0x35cea4fc07720c32058c7d2368072d562c69309a77b859e9c4bd5a6053f5fc8a), [`0x5504f038…`](https://testnet.bscscan.com/tx/0x5504f0387bc247cc822f4bef33e68aed4242926d060022c7793f62234ced6e2e), [`0x2716d955…`](https://testnet.bscscan.com/tx/0x2716d955a140d7a29f76bd3e5b660a3840784b6f3683b0b5fc31e0116cc5678f)).

#### End-to-end run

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

#### Larger batches

`pnpm demo:measure`, 2026-12-21 19:38 UTC. Record: [settle-gas-2026-12-21.json](../evidence/data/testnet/settle-gas-2026-12-21.json). Every decrypted fill equals the reference matcher.

| Buys + sells | Settled at | Settlement gas | Transaction                                                                                                        |
| ------------ | ---------- | -------------- | ------------------------------------------------------------------------------------------------------------------ |
| 3 + 3        | $438       | 2,467,293      | [`0x4c68408c…`](https://testnet.bscscan.com/tx/0x4c68408ccd5d1430f6ba7dfbafe850f10f1ca125cc1080198b744bd773ac119f) |
| 6 + 6        | $438       | 4,766,999      | [`0xe4e07f56…`](https://testnet.bscscan.com/tx/0xe4e07f56b455b272f59ef06335414ae557906aa0c21daec54ed58e4830bc1e4c) |

#### Runs that stopped early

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
