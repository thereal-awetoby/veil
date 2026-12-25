export const APP_NAME = 'Veil';

export type MarketConfig = {
  /** The market's YT contract. SY, PT, xSTRK and STRK are read from it. */
  yt: string;
  /** PT/SY pool (Market) and its Router. Empty shows a simulated rate. */
  pool: string;
  router: string;
  /** Offer board for fixed-price PT. Leave empty to hide offers. */
  board: string;
  /** Block the pool was deployed in, or an earlier one. Its events are read from here on. */
  startBlock: number;
  /**
   * For a market the owner can open from the app: its PT, its maturity in Unix seconds, and the
   * PT exchange rate its pool is centred on, 18 decimals. The app shows it once it is on chain.
   */
  open?: { pt: string; expiry: number; anchor: bigint };
  /** Left out of `.github/workflows/monitor.yml`, which watches the others. */
  unwatched?: boolean;
};

/** One market for each maturity. The first that has not matured opens by default. */
export const MARKETS: MarketConfig[] = [
  {
    yt: '0x0342565ab9e7368f821d1d19626914db79d7488cecc1ced40dfb858375213210',
    pool: '0x07995054d72ea3c54564fc981ff2c33055781894af0ce11085b2acc8b5ac0a54',
    router: '0x0709ef445c3b1cee483c29aeff0b11b27a63b8a9dc895aa653e9220a7b8cc9f2',
    board: '0x051ae29a4b24d5f6b370c2b1dc190a3ef14b3184329d3d9c984ba9b95ec8fc14',
    startBlock: 19847343,
  },
  // 31 December 2026, centred for about 8 days at 6.3% a year. Short, to see a market end.
  {
    yt: '0x07164aaff439c6189b6850b32fba8262192e95ff314e986804b17720bfeced6d',
    pool: '0x03eeba1d56c437002a3d64ac819de6459876fad7723b9a637d3f807398773a64',
    router: '0x055ceec090ecc77b05fa17a56eab185f0e9b1325bd6e593a215c2a3c10cf54bd',
    board: '0x00667708035067999bb3753d7312e6fff9ee7febd7557ae955c785cccfa15cbb',
    startBlock: 20027000,
    open: {
      pt: '0x0204f869bc4b457881cab4da4eafd027737ae47a4e0d644f3bce07d40f174651',
      expiry: 1798675200,
      anchor: 1001340000000000000n,
    },
    unwatched: true,
  },
  // 31 March 2027, centred for about 97 days.
  {
    yt: '0x03b884f13eaf04411cf73e24c442f566a2583fbcb34971a61520155e48eaf448',
    pool: '0x03558e50bcd8944067269af17d8ec8d101cfe68ddfaf36ffbbe9eacc66b32272',
    router: '0x0084e769870198a6a77a695c0699c8b878f9e57950c04b8a2be526a73d6da71b',
    board: '0x00cb6fd14c90349e758164564a8386f34f6ca506cad02d7abb119a5b25460191',
    startBlock: 20027000,
    open: {
      pt: '0x00eb08ba4bd6b60b41e6fe618549f57147f79441923bd22176da022f74ba6a40',
      expiry: 1806451200,
      anchor: 1016370000000000000n,
    },
  },
  // 31 December 2027, centred for about 372 days.
  {
    yt: '0x059aac8d212b6f295002e1aeec7cc07f419c4bbcd713748b5bd452e2ad804185',
    pool: '0x004776f8fe9348f6625b56b4813b3bbb8b8cc071ef568967dfa09c3f6408b3cf',
    router: '0x0775ec09ee2e0269de33de703fa3e95a650423b8f1c7ed05df3d6f38b3112470',
    board: '0x029bd12a19bc0ca89356f31673fe6dc24e806c6448b702c6aa6eb5cfcf92e343',
    startBlock: 20027000,
    open: {
      pt: '0x04206d44768b8f46ea0b6f0f6b129b949caeff1a49bbfdd98a6e33ce0398f61e',
      expiry: 1830211200,
      anchor: 1064246000000000000n,
    },
  },
  // 30 June 2028, centred for about 554 days.
  {
    yt: '0x03ac022ff5b3b07805ad3842f7a9d6b5cdef9831334251538da4ba3f270fffd3',
    pool: '0x03647ce75a282bf98553b2900236861d01776dde81ec009a7a5fb4dca4c2af3a',
    router: '0x05388c530a632df939b9520c1cf8da74934cae8e6b4b8b8de388f6145d30ef24',
    board: '0x07fdece2f09d3a28e900487eba7001193c3cfbcc745bab3c530fe86a8d585722',
    startBlock: 20027000,
    open: {
      pt: '0x05bbd759f8b76f817f94a56f5d21b65dc23c3444a4b3945943039b54114db0e9',
      expiry: 1845936000,
      anchor: 1097166000000000000n,
    },
  },
];

/**
 * What the owner deploys when opening a market from the app: classes already declared on this
 * network, and the settings of the new contracts. The addresses of the markets above follow from
 * these, from each maturity and from each anchor, whoever sends the transaction, so changing one
 * here changes them all. See "Open more markets" in the README.
 */
export const OPENING = {
  /** The Universal Deployer contract. */
  deployer: '0x02ceed65a4bd731034c01113685c831b01c15d7d432f71afb1cf1634b53a2125',
  /** Owner and treasury of the new contracts, and the wallet that sees the button. */
  owner: '0x01c24c047ab832c9ede0585a0f410d85f575bcf63ca2b1c3dd0718c285bc80fe',
  /** Shared by every market. */
  sy: '0x022966c49cabe3f9789f44b72595899da2cc456b4b3e4da0b700a940dd1f6751',
  classes: {
    yt: '0x50b71207f8fea35495e815500bc12a571e5b4689f68bca99ba5f08f65190ea7',
    pt: '0x599a2dadccfe63b9c4e4de1951cec63f9a7123c5f0726d829a577c5c9c3aad',
    pool: '0x7938f237fc78a9ef634dd24b6b25e5d08204a60d5e0afa865dca0c5afc5f233',
    router: '0x24741651a10d1159d0c02f8a865cc8746e39ff8be405d1c5dacb400701f9fa',
    board: '0x20fb332780b46d8d48a8c6e89193986d60b976be195b1ddec3de39a594399b0',
  },
  /** 18 decimals each, apart from the percentage. */
  yieldFee: 50000000000000000n,
  /**
   * How flat the pool's curve is. At 75, going from a tenth to nine tenths PT takes the rate from
   * about 3% to 9.5% a year. The first market's pool has 40, which is steeper: the same lock moves
   * its rate almost twice as far.
   */
  scalarRoot: 75000000000000000000n,
  lnFeeRateRoot: 2000000000000000n,
  reserveFeePercent: 50n,
};

/**
 * The first deployment, in use until 18 December 2026. A wallet that still holds something there
 * is offered a move to the current pool, and its history shows. Same xSTRK and maturity. Set to
 * null to stop looking.
 */
export const RETIRED: {
  yt: string;
  pt: string;
  sy: string;
  pool: string;
  router: string;
  board: string;
  /** A block before its first transaction. */
  since: number;
} | null = {
  yt: '0x043cfebe7f3f76f7ccdcd0c4955607a63f5bb359976a4660b7b8186533b6db59',
  pt: '0x0293d86a8051903a0ad51766a78b33a6c521856e659cdda0cb8fe9b1fa735820',
  sy: '0x054fe5d9ca9198fb4bcc29f7027a0c09cedf2be437a924cd9c5bdcaf45295dc0',
  pool: '0x005fd95ac83714140a4b02fef923363dc5d3d2667c881d773021375e73c42da1',
  router: '0x00b5eae5bd3c89f9e64c8f6939316edcb93d13718b83ebd6770cdadac42a79df',
  board: '0x0140f1db400596fa99d7841b65b15bb4555d6aa0958a073153c17e31543f0147',
  since: 19820000,
};

/**
 * Slippage limits in basis points. Buying YT asks for this much less than the quote, and the
 * router sends back what the pool did not need as xSTRK.
 */
export const SLIPPAGE_BPS = { buyYt: 10n, sell: 50n } as const;

/**
 * Buying PT asks for less in the same way, but by this much of the yearly rate: 0.002 is 0.2% a
 * year. A share of the amount would be little over six months and all of the yield over a week.
 */
export const LOCK_SLIPPAGE = 0.002;

export const NETWORK_NAME = 'Sepolia';
/** SN_SEPOLIA */
export const CHAIN_ID = '0x534e5f5345504f4c4941';
export const RPC_URL: string =
  import.meta.env.VITE_STARKNET_RPC_URL || 'https://starknet-sepolia-rpc.publicnode.com';
export const EXPLORER_URL = 'https://sepolia.voyager.online';
/**
 * xSTRK earns nothing on a testnet, so its chart and yield are read from the network where it is
 * staked. Set to null on mainnet, where the app's own xSTRK is the one that earns.
 */
export const RATE_SOURCE: { name: string; rpc: string; xstrk: string } | null = {
  name: 'mainnet',
  rpc: 'https://starknet-rpc.publicnode.com',
  xstrk: '0x028d709c875c0ceac3dce7065bec5328186dc89fe254527084d1689910954b0a',
};

/** Where testers get free STRK. Leave empty on mainnet. */
export const FAUCET_URL = 'https://faucet.starknet.io';

/** STRK left unspent by Max, for network fees. */
export const FEE_RESERVE = 10n ** 18n;

/**
 * Fixed rate shown by "Lock this rate" while no pool is set, labelled as simulated, and the xSTRK
 * yield assumed until the real one loads. 6.5% is close to what xSTRK earns on mainnet.
 */
export const SIMULATED_APY = 0.065;

/**
 * STRK20 shadow account anonymizer on Sepolia.
 * Mainnet: 0x04f33230dc57855c6e7eabe66dfa0fde82c5458fd0e54827cdb7cb4c474888a7
 */
export const ANONYMIZER_ADDRESS = '0x010a2285310c107c731d997afc147afb7495daff6397c2d242133d9fe8d9b147';

/**
 * Scopes each user's shadow account to this app. Changing it gives every user a new, empty
 * shadow account, so keep it fixed once people use private mode.
 */
export const DAPP_NAME = 'veil-fixed-xstrk';

/**
 * Private mode is built, but waits for mainnet, where wallets support private balances first. While
 * this is false, choosing Private says so and opens nothing.
 */
export const PRIVATE_OPEN: boolean = false;

/** Wallet API version with STRK20 shadow accounts. */
export const PRIVATE_WALLET_API = '0.10.4';
