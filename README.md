# Veil

Veil gives a fixed STRK rate on Endur's xSTRK, on Starknet. You use it from your wallet. Private mode, which works from a shadow account that is not linked to your wallet on-chain, is coming to mainnet.

Testnet only. The contracts are not audited.

## On Sepolia

The front page is at https://awetoby.asgaya.org/veil/ and the app at https://awetoby.asgaya.org/veil/app/. News goes out on X at https://x.com/veilonstarknet_. The first market matures on 30 June 2027:

| Contract | Address |
|---|---|
| YT | [`0x0342565ab9e7368f821d1d19626914db79d7488cecc1ced40dfb858375213210`](https://sepolia.voyager.online/contract/0x0342565ab9e7368f821d1d19626914db79d7488cecc1ced40dfb858375213210) |
| PT | [`0x006d8f985523ed0ddea7c65eff9ec4e5a6e4e62fcc22a991fc34cac1eb2fdbfd`](https://sepolia.voyager.online/contract/0x006d8f985523ed0ddea7c65eff9ec4e5a6e4e62fcc22a991fc34cac1eb2fdbfd) |
| SY | [`0x022966c49cabe3f9789f44b72595899da2cc456b4b3e4da0b700a940dd1f6751`](https://sepolia.voyager.online/contract/0x022966c49cabe3f9789f44b72595899da2cc456b4b3e4da0b700a940dd1f6751) |
| Market (pool) | [`0x07995054d72ea3c54564fc981ff2c33055781894af0ce11085b2acc8b5ac0a54`](https://sepolia.voyager.online/contract/0x07995054d72ea3c54564fc981ff2c33055781894af0ce11085b2acc8b5ac0a54) |
| Router | [`0x0709ef445c3b1cee483c29aeff0b11b27a63b8a9dc895aa653e9220a7b8cc9f2`](https://sepolia.voyager.online/contract/0x0709ef445c3b1cee483c29aeff0b11b27a63b8a9dc895aa653e9220a7b8cc9f2) |
| OfferBoard | [`0x051ae29a4b24d5f6b370c2b1dc190a3ef14b3184329d3d9c984ba9b95ec8fc14`](https://sepolia.voyager.online/contract/0x051ae29a4b24d5f6b370c2b1dc190a3ef14b3184329d3d9c984ba9b95ec8fc14) |

Deployed on 18 December 2026 over Endur's Sepolia xSTRK, with two-step ownership and the guardian role, and seeded with 50 STRK at a 6.3% fixed rate. The owner and treasury is `0x01c24c047ab832c9ede0585a0f410d85f575bcf63ca2b1c3dd0718c285bc80fe`, and no guardian is set yet. The settings hold three more maturities, 31 March 2027, 31 December 2027 and 30 June 2028, which makes 3, 6, 12 and 18 months to choose from once the owner opens them, and a short one on 31 December 2026 for trying what happens at the end; see [Open more markets](#open-more-markets).

The first deployment, from earlier on 18 December 2026, is retired. Its pool is `0x005fd95ac83714140a4b02fef923363dc5d3d2667c881d773021375e73c42da1`; a wallet that still holds something there gets a Move it notice in the app, which takes it out and shares it between the pools that are open, in one transaction. For the owner, the same transaction can open the other maturities first.

## How it works

- **SY** wraps xSTRK 1:1, or stakes STRK into xSTRK first. It redeems to xSTRK only, since Endur pays out STRK through a withdrawal queue.
- **PT and YT.** One SY splits into PT and YT, one of each per STRK of value. At maturity each PT redeems for 1 STRK worth of xSTRK. Until then, YT collects the xSTRK staking yield, minus a fee on the yield. Before maturity, one PT plus one YT redeem together.
- **Maturities.** Each maturity is a market with its own PT, YT, pool and rate. Once one has ended, the Portfolio offers to take everything out of it, or to lock it again in one that is running, in one transaction.
- **Pool.** PT trades against SY on Pendle V2's curve, which sets the fixed rate. Buying PT below 1 STRK locks that rate until maturity. Liquidity providers earn the xSTRK yield on the pool's SY, the fixed rate on its PT, and swap fees. Part of each fee goes to the treasury.
- **The rate you lock** is the pool's rate less three things: the size of your lock, which moves the price, the pool's fee, and a small margin kept back in case the price moves while you sign, which comes back as xSTRK. The Lock form shows all three before you sign, and the calculator compares what an amount locks at every maturity.
- **Router.** Users pay in STRK or xSTRK and get PT, YT, LP or xSTRK back. SY never stays in their wallet. When buying, whatever the pool did not need comes back as xSTRK. Buying and selling YT are flash swaps through the pool.
- **Offer board.** PT holders list PT at a fixed STRK price and buyers take it, in part or in full. This gives a fixed rate when the pool is thin.
- **Private mode.** A STRK20 shadow account does the same calls, funded from your private balance in the privacy pool. It holds the positions, and exits go back to your private balance. You add to that from your wallet, and can send it back there. Nothing on-chain links the shadow account to your wallet, but its balances, calls, amounts and timing are public, so adding an amount and locking the same one right after can give it away. The app warns about that. It needs a wallet that offers Starknet Wallet API 0.10.4 on the network in use. Ready X lists it, but could not open private mode on Sepolia when tried on 25 December 2026. So private mode is switched off for now: choosing it says that it is coming to mainnet. `PRIVATE_OPEN` in `app/src/config.ts` switches it on.

Rates are in STRK, not dollars.

## Layout

```
contracts/   Cairo: SY, PT, YT, Market (pool), Router, OfferBoard, tests
app/         The website: a front page and, at app/app/, the Vite + React + TypeScript app for phone and desktop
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

### Open more markets

Each maturity is a market of its own: a YT with its PT, a pool, a router and an offer board, all on the same SY, so one deposit cap covers them together. The owner opens them from the app: connect the owner wallet, go to the Market tab and choose Open markets in the owner controls. One transaction deploys the contracts of every maturity you tick, through the Universal Deployer, and makes the first deposit in each, which sets its starting rate. The money comes from the wallet, or out of the pool on screen. The classes are declared already, so it costs about 1 STRK in fees for each market (December 2026).

The maturities on offer are the entries with `open` in `MARKETS`, in `app/src/config.ts`. Each can be opened until two days before it matures. The app shows a market to everyone once its pool is on chain.

Pools opened from the app have a scalar root of 75, where the first one has 40. The higher it is, the flatter the curve and the less a lock moves the rate, but the narrower the range of rates the pool can trade at: at 75, about 3% to 9.5% a year while PT is between a tenth and nine tenths of the pool. When the app shares money between pools, each gets it in proportion to one over its scalar root, so that the same lock moves every rate alike.

The addresses are in the settings before the contracts exist. They follow only from the class hashes and constructor arguments, with salt 0 and no tie to the sender. So changing a maturity, an anchor or anything in `OPENING` changes them. To offer another maturity, work out its addresses and add an entry:

```
cd app
node --input-type=module <<'EOF'
import { hash, shortString } from 'starknet';

// The new market: maturity in Unix seconds (midnight UTC), the same date as text, and the anchor.
const expiry = '1798675200', tag = '31DEC2026', anchor = '1001340000000000000';
// The values of OPENING in src/config.ts.
const owner = '0x01c24c047ab832c9ede0585a0f410d85f575bcf63ca2b1c3dd0718c285bc80fe';
const sy = '0x022966c49cabe3f9789f44b72595899da2cc456b4b3e4da0b700a940dd1f6751';
const classes = {
  yt: '0x50b71207f8fea35495e815500bc12a571e5b4689f68bca99ba5f08f65190ea7',
  pt: '0x599a2dadccfe63b9c4e4de1951cec63f9a7123c5f0726d829a577c5c9c3aad',
  pool: '0x7938f237fc78a9ef634dd24b6b25e5d08204a60d5e0afa865dca0c5afc5f233',
  router: '0x24741651a10d1159d0c02f8a865cc8746e39ff8be405d1c5dacb400701f9fa',
  board: '0x20fb332780b46d8d48a8c6e89193986d60b976be195b1ddec3de39a594399b0',
};

const text = (s) => ['0', shortString.encodeShortString(s), String(s.length)];
const at = (name, args, deployer = '0') => hash.calculateContractAddressFromHash('0', classes[name], args, deployer);
const ptNames = [...text(`PT xSTRK ${tag}`), ...text(`PT-xSTRK-${tag}`)];
const yt = at('yt', [...text(`YT xSTRK ${tag}`), ...text(`YT-xSTRK-${tag}`), ...ptNames, classes.pt, sy, expiry, owner, '50000000000000000', '0', owner]);
const pt = at('pt', [...ptNames, sy, yt, expiry], yt);
const pool = at('pool', [...text(`Veil LP xSTRK ${tag}`), ...text(`VLP-xSTRK-${tag}`), pt, '75000000000000000000', '0', anchor, '0', '2000000000000000', '0', '50', '0', owner, owner]);
console.log({ yt, pt, pool, router: at('router', [pool]), board: at('board', [pt]) });
EOF
```

As it stands, this prints the addresses of the 31 December 2026 entry. The anchor is the PT exchange rate the pool is centred on: `(1 + rate)^(days / 365)`, for the days from opening to maturity, with 18 decimals. Set `startBlock` to a recent block, since the app reads the market's events from there.

## Operations

### Who controls what

Each contract has an owner, set in its constructor. On Sepolia the owner and treasury of all of them is `0x01c24c047ab832c9ede0585a0f410d85f575bcf63ca2b1c3dd0718c285bc80fe`. The router and the offer board have no owner.

| Contract | Owner can | Guardian can | Anyone can, even when the pool is paused |
|---|---|---|---|
| SY | `set_supply_cap`, `set_guardian` | Lower the cap with `set_supply_cap` | Redeem SY for xSTRK |
| YT | `set_interest_fee_rate` (20% at most), `set_treasury` | | Redeem PT + YT, claim yield, redeem PT after maturity, `redeem_treasury_interest` after maturity |
| Market | `set_paused`, `set_treasury`, `set_guardian` | Pause with `set_paused(true)` | Withdraw liquidity |

Ownership moves in two steps, with OpenZeppelin's two-step `Ownable`. `transfer_ownership` only proposes a new owner, and nothing changes until that wallet calls `accept_ownership`, so a mistyped address cannot take control. Until then the current owner can cancel by proposing the zero address. `renounce_ownership` leaves the contract with no owner for good.

The guardian is a second wallet that can stop things but not start them: it can pause the pool and lower the deposit cap, and only the owner can resume trading or raise the cap. There is none until the owner sets one with `set_guardian` on SY and Market; the zero address removes it.

When the owner wallet is connected, the Market tab shows owner controls: pause or resume the pool, change the cap, change the fee, set the guardian, hand over ownership, open more markets, and the checks below. A wallet proposed as the next owner sees an Accept button there, and the guardian sees Pause the pool and Lower cap. Each is a transaction you confirm in your wallet.

### Before mainnet

- **A multisig as owner and treasury.** Create a multisig account, for example an Argent Multisig in the Argent X extension, and pass its address as the owner and treasury when deploying. To move an existing deployment, use Hand over in the owner controls, then accept from the multisig, and call `set_treasury` on YT and Market. Owner controls in the app then open a multisig transaction for the other signers to approve.
- **A guardian for a fast pause.** Pausing from a multisig needs several signers. Set a guardian: one wallet, kept apart from the multisig's signers, that can pause the pool and lower the cap at once. It cannot undo either, so a stolen guardian key can stop trading but not move funds or change fees.
- **An audit.** The contracts are not audited.
- **A low cap.** Start with a small `supply_cap` and raise it as the contracts prove out.
- **Monitoring.** Point the monitor below at the mainnet addresses and a mainnet RPC, and run it from something that is always on. GitHub's schedule leaves gaps of hours.
- **The app.** Set the mainnet addresses in `MARKETS`, the owner, SY and class hashes in `OPENING`, `ANONYMIZER_ADDRESS`, `NETWORK_NAME`, `CHAIN_ID`, `EXPLORER_URL` and an RPC that serves events and old blocks. Set `RATE_SOURCE` and `RETIRED` to `null` and leave `FAUCET_URL` empty. When private mode has worked in a real wallet there, set `PRIVATE_OPEN` to `true` and take “Coming to mainnet” out of `app/index.html` and this file.

### Emergencies

Pausing and the cap are the only brakes. Neither touches funds already in the contracts, and nothing stops users from redeeming or withdrawing. The owner or the guardian can apply them; only the owner can release them.

```
# Stop swaps and new liquidity
sncast --account dev invoke --network sepolia --contract-address <MARKET_ADDRESS> --function set_paused --arguments 'true'
# Stop new deposits
sncast --account dev invoke --network sepolia --contract-address <SY_ADDRESS> --function set_supply_cap --arguments '0'
# Resume
sncast --account dev invoke --network sepolia --contract-address <MARKET_ADDRESS> --function set_paused --arguments 'false'
```

- **xSTRK loses value.** The rate falls below its high, and the monitor flags it. Pause the pool so nobody trades at stale prices, and set the cap to 0. Until the rate recovers, PT redeems for less than 1 STRK and YT earns nothing. Tell users before resuming.
- **A suspected bug.** Pause the pool and set the cap to 0, then investigate. Redeeming, claiming, withdrawing liquidity and the offer board keep working, so users can always leave.
- **A wrong treasury.** Call `set_treasury` on YT and Market. Fees already paid stay where they went.
- **A handover you did not start.** The monitor flags any proposed owner. Cancel it with Cancel handover in the owner controls, or `transfer_ownership` to `0x0` on each contract, then find out how the owner key was used.
- **A lost owner key.** There is no recovery: the cap, the fee and the pause stay as they are, though the guardian can still pause. This is why mainnet needs a multisig.

### Monitoring

`.github/workflows/monitor.yml` reads the contracts of the markets listed in it on a schedule, and on demand from the Actions tab. It lists the four long maturities and skips the ones that are not open yet, so they are watched from the run after they open. When you add a maturity to the settings, add it there too, or mark its entry `unwatched`. It asks GitHub for three runs an hour, but GitHub starts scheduled runs late and skips some: in its first three days, an hourly schedule ran every 3 to 10 hours. A run fails when something needs the owner, and GitHub emails whoever last changed the schedule in that file. Each run lists its checks in the run summary:

- every pool is trading, unless `EXPECT_PAUSED` is set to `'true'` in the workflow while they are paused on purpose
- the owner of SY and of every YT and Market, and the treasury of every YT and Market, are the expected addresses
- no new owner is waiting to accept on any of them
- the guardian of SY and of every Market is `GUARDIAN` in the workflow, or none while it is empty
- the xSTRK rate is at its high
- under 90% of the deposit cap is used
- each pool's fixed rate is between 0.5% and 30% a year
- more than two weeks are left to the last maturity

It needs no secrets: it only reads public state through a public RPC. The owner controls in the app show the same checks for the market on screen.

## App

```
cd app
npm install
npm run dev
```

The dev server shows the front page at `/` and the app at `/app/`.

Set the deployed addresses in `app/src/config.ts`:

- `MARKETS`: one entry for each maturity. The first that has not matured opens by default.
  - `yt`: SY, PT, xSTRK and STRK are read from it.
  - `pool` and `router`: leave both empty to show a simulated rate, with Lock splitting deposits into PT and YT.
  - `board`: turns on PT offers. Leave it empty for none.
  - `startBlock`: the block the pool was deployed in, or one shortly before. Trades and the history are read from there on.
  - `open`: only for a market the owner can still open from the app, as described above.
  - `unwatched`: for a market that the monitor does not list.
- `OPENING`: the owner, SY, class hashes and pool settings used to open one.
- `RATE_SOURCE`: where the xSTRK rate chart, the yield comparison and the calculator read xSTRK from. xSTRK earns nothing on Sepolia, so they use mainnet's, labelled as such, and fall back to Sepolia's when it cannot be read. Trades always use this network's rate.
- `RETIRED`: an earlier deployment of the same market. The app offers to move whatever a connected wallet still holds there. Set it to `null` for none.
- `SLIPPAGE_BPS` and `LOCK_SLIPPAGE`: price limits. The one for buying PT is a share of the yearly rate, so it does not take up the yield of a short market.

`DAPP_NAME` picks each user's shadow account. Do not change it once people use private mode.

The app uses a public Sepolia RPC. To use your own, set `VITE_STARKNET_RPC_URL`. The xSTRK rate chart needs a node that answers calls at old blocks. The pool's swap fees and the Portfolio's history need one that serves events, and the history asks for several contracts at once, as Starknet RPC 0.10 allows. What a position cost, its locked rate and when it breaks even are worked out from that history, so they show on any device.

In the browser the app keeps the name of the last wallet, whether amounts are hidden and, until the tab closes, a transaction that is still under way, so a page that reloads while a wallet app is in front can pick it up. It never stores the shadow account's address.

On a phone, open the site in a wallet app's own browser. When the app finds no wallet on a phone, it offers a link that opens the page in Xverse, and a button that copies the link for other wallets.

`npm run build` type-checks and writes the site to `app/dist`: the front page as `index.html` and the app as `app/index.html`. Links to a market from before the app moved, like `/veil/#2027-12-31`, are sent on to it.

### Front page

`index.html` holds the words and `src/landing/` the rest. The hall behind them is drawn with WebGL 2 and no library: `journey.ts` says where the camera is at each stop, `world.ts` what moves, `silk.ts` is the cloth, and `scene.ts` with `shaders.ts` draws it. The camera frames each stop to the space its words leave, so the words can change without touching it. Without WebGL 2 the page shows a still picture, and for people who ask for less motion it shows one still view for each stop.

The rates come straight from the pools in `MARKETS`. The screens in `src/landing/screens/` are pictures; those of features still in the works show example figures, and the page says so.

## Licence

`contracts/src/market_math.cairo`, `market.cairo` and `router.cairo` follow Pendle V2's market design and are GPL-3.0-or-later.

The fonts in `app/src/fonts`, Bluu Next and Hanken Grotesk, are under the SIL Open Font License 1.1, in `OFL.txt` there. The STRK and xSTRK logos in `app/src/tokens` belong to Starknet and Endur.
