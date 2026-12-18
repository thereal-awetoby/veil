# Veil

Veil gives a fixed STRK rate on Endur's xSTRK, on Starknet. You can use it from your public wallet, or from a shadow account that is not linked to it on-chain.

Testnet only. The contracts are not audited.

## On Sepolia

The app runs at https://awetoby.asgaya.org/veil/. The market matures on 30 June 2027.

| Contract | Address |
|---|---|
| YT | [`0x043cfebe7f3f76f7ccdcd0c4955607a63f5bb359976a4660b7b8186533b6db59`](https://sepolia.voyager.online/contract/0x043cfebe7f3f76f7ccdcd0c4955607a63f5bb359976a4660b7b8186533b6db59) |
| PT | [`0x0293d86a8051903a0ad51766a78b33a6c521856e659cdda0cb8fe9b1fa735820`](https://sepolia.voyager.online/contract/0x0293d86a8051903a0ad51766a78b33a6c521856e659cdda0cb8fe9b1fa735820) |
| SY | [`0x054fe5d9ca9198fb4bcc29f7027a0c09cedf2be437a924cd9c5bdcaf45295dc0`](https://sepolia.voyager.online/contract/0x054fe5d9ca9198fb4bcc29f7027a0c09cedf2be437a924cd9c5bdcaf45295dc0) |
| Market (pool) | [`0x005fd95ac83714140a4b02fef923363dc5d3d2667c881d773021375e73c42da1`](https://sepolia.voyager.online/contract/0x005fd95ac83714140a4b02fef923363dc5d3d2667c881d773021375e73c42da1) |
| Router | [`0x00b5eae5bd3c89f9e64c8f6939316edcb93d13718b83ebd6770cdadac42a79df`](https://sepolia.voyager.online/contract/0x00b5eae5bd3c89f9e64c8f6939316edcb93d13718b83ebd6770cdadac42a79df) |
| OfferBoard | [`0x0140f1db400596fa99d7841b65b15bb4555d6aa0958a073153c17e31543f0147`](https://sepolia.voyager.online/contract/0x0140f1db400596fa99d7841b65b15bb4555d6aa0958a073153c17e31543f0147) |

Deployed on 18 December 2026 over Endur's Sepolia xSTRK, and seeded with 50 STRK at a 6.3% fixed rate. The owner and treasury is `0x01c24c047ab832c9ede0585a0f410d85f575bcf63ca2b1c3dd0718c285bc80fe`.

## How it works

- **SY** wraps xSTRK 1:1, or stakes STRK into xSTRK first. It redeems to xSTRK only, since Endur pays out STRK through a withdrawal queue.
- **PT and YT.** One SY splits into PT and YT, one of each per STRK of value. At maturity each PT redeems for 1 STRK worth of xSTRK. Until then, YT collects the xSTRK staking yield, minus a fee on the yield. Before maturity, one PT plus one YT redeem together.
- **Pool.** PT trades against SY on Pendle V2's curve, which sets the fixed rate. Buying PT below 1 STRK locks that rate until maturity. Liquidity providers earn the xSTRK yield on the pool's SY, the fixed rate on its PT, and swap fees. Part of each fee goes to the treasury.
- **Router.** Users pay in STRK or xSTRK and get PT, YT, LP or xSTRK back. SY never stays in their wallet. When buying, whatever the pool did not need comes back as xSTRK. Buying and selling YT are flash swaps through the pool.
- **Offer board.** PT holders list PT at a fixed STRK price and buyers take it, in part or in full. This gives a fixed rate when the pool is thin.
- **Private mode.** A STRK20 shadow account does the same calls, funded from your private balance in the privacy pool. It holds the positions, and exits go back to your private balance. Nothing on-chain links the shadow account to your wallet, but its balances, calls, amounts and timing are public. It needs a wallet with Starknet Wallet API 0.10.4, such as Ready or Xverse.

Rates are in STRK, not dollars.

## Layout

```
contracts/   Cairo: SY, PT, YT, Market (pool), Router, OfferBoard, tests
app/         Vite + React + TypeScript web app for phone and desktop
```

## Contracts

Needs Scarb and Starknet Foundry (see `contracts/Scarb.toml` for versions).

```
cd contracts
scarb build
snforge test
```

### Deploy on Sepolia

Fees are mostly for declaring the six classes. In December 2026 the whole deploy cost about 110 STRK in fees, on top of the STRK that seeds the pool. The Starknet faucet gives 100 STRK a day to each address, or 3,000 STRK a request after signing in with GitHub.

Run these in order. `<YOU>` is your account address. Each `deploy` prints the contract address that a later step needs.

```
sncast --account dev declare --network sepolia --contract-name PT
sncast --account dev declare --network sepolia --contract-name SY
sncast --account dev declare --network sepolia --contract-name YT
sncast --account dev declare --network sepolia --contract-name Market
sncast --account dev declare --network sepolia --contract-name Router
sncast --account dev declare --network sepolia --contract-name OfferBoard

# SY over Sepolia xSTRK, cap 100,000
sncast --account dev deploy --network sepolia --class-hash <SY_CLASS> --arguments '"SY xSTRK", "SY-xSTRK", 0x042de5b868da876768213c48019b8d46cd484e66013ae3275f8a4b97b31fc7eb, <YOU>, 100000000000000000000000'

# YT, which deploys its PT. Maturity 30 Jun 2027, 5% fee on yield.
sncast --account dev deploy --network sepolia --class-hash <YT_CLASS> --arguments '"YT xSTRK 30JUN2027", "YT-xSTRK-30JUN2027", "PT xSTRK 30JUN2027", "PT-xSTRK-30JUN2027", <PT_CLASS>, <SY_ADDRESS>, 1814313600, <YOU>, 50000000000000000, <YOU>'

# Pool: scalar root 40, initial anchor 1.034, fee 0.2% a year, half of fees to the treasury
sncast --account dev deploy --network sepolia --class-hash <MARKET_CLASS> --arguments '"Veil LP xSTRK 30JUN2027", "VLP-xSTRK-30JUN2027", <PT_ADDRESS>, 40000000000000000000, 1034000000000000000, 2000000000000000, 50, <YOU>, <YOU>'

sncast --account dev deploy --network sepolia --class-hash <ROUTER_CLASS> --arguments '<MARKET_ADDRESS>'
sncast --account dev deploy --network sepolia --class-hash <OFFER_BOARD_CLASS> --arguments '<PT_ADDRESS>'
```

Read the PT address from the YT contract: `sncast call --network sepolia --contract-address <YT_ADDRESS> --function pt`.

### Seed the pool

The first deposit sets the starting rate. To get the rate the anchor implies (about 6.5% a year if you seed in mid-December 2026), split half your SY into PT so the pool starts 50/50:

```
sncast --account dev invoke --network sepolia --contract-address <STRK> --function approve --arguments '<SY_ADDRESS>, 200000000000000000000'
sncast --account dev invoke --network sepolia --contract-address <SY_ADDRESS> --function deposit --arguments '<YOU>, <STRK>, 200000000000000000000, 0'
sncast --account dev invoke --network sepolia --contract-address <SY_ADDRESS> --function approve --arguments '<YT_ADDRESS>, <HALF_OF_YOUR_SY>'
sncast --account dev invoke --network sepolia --contract-address <YT_ADDRESS> --function mint_py --arguments '<YOU>, <YOU>, <HALF_OF_YOUR_SY>'
sncast --account dev invoke --network sepolia --contract-address <SY_ADDRESS> --function approve --arguments '<MARKET_ADDRESS>, <OTHER_HALF_OF_SY>'
sncast --account dev invoke --network sepolia --contract-address <PT_ADDRESS> --function approve --arguments '<MARKET_ADDRESS>, <PT_MINTED>'
sncast --account dev invoke --network sepolia --contract-address <MARKET_ADDRESS> --function add_liquidity --arguments '<YOU>, <OTHER_HALF_OF_SY>, <PT_MINTED>, 0'
```

STRK on Starknet is `0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d`.

### Owner controls

The owner set in the constructors can do the following. When the owner wallet is connected, the Market tab has buttons to pause the pool, change the cap and change the fee.

- **Cap deposits.** `set_supply_cap` on SY. A cap at or below the current supply stops new deposits; withdrawals are not affected. Start low and raise it slowly.
- **Pause the pool.** `set_paused` on Market stops swaps and new liquidity. Removing liquidity, redeeming PT and YT, and the offer board keep working.
- **Set fees and the treasury.** `set_interest_fee_rate` on YT (20% at most) and `set_treasury` on YT and Market.

```
sncast --account dev invoke --network sepolia --contract-address <SY_ADDRESS> --function set_supply_cap --arguments '0'
sncast --account dev invoke --network sepolia --contract-address <MARKET_ADDRESS> --function set_paused --arguments 'true'
sncast --account dev invoke --network sepolia --contract-address <MARKET_ADDRESS> --function set_paused --arguments 'false'
```

## App

```
cd app
npm install
npm run dev
```

Set the deployed addresses in `app/src/config.ts`:

- `YT_ADDRESS`: required. SY, PT, xSTRK and STRK are read from it.
- `MARKET_ADDRESS` and `ROUTER_ADDRESS`: turn on the pool. Leave them empty to show a simulated rate, with Lock splitting deposits into PT and YT.
- `BOARD_ADDRESS`: turns on PT offers.
- `POOL_START_BLOCK`: the block the pool was deployed in. The Market tab reads trades from there on.

`DAPP_NAME` picks each user's shadow account. Do not change it once people use private mode.

The app uses a public Sepolia RPC. To use your own, set `VITE_STARKNET_RPC_URL`. The xSTRK rate chart needs a node that answers calls at old blocks, and the pool's swap fees need one that serves events.

On a phone, open the site in a wallet app's own browser. When the app finds no wallet on a phone, it offers a link that opens the page in Xverse, and a button that copies the link for other wallets.

`npm run build` type-checks and writes the site to `app/dist`.

## Licence

`contracts/src/market_math.cairo`, `market.cairo` and `router.cairo` follow Pendle V2's market design and are GPL-3.0-or-later.
