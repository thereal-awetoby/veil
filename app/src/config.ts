export const APP_NAME = 'Veil';

/** The market's YT contract. SY, PT, xSTRK and STRK are read from it. */
export const YT_ADDRESS: string = '0x0342565ab9e7368f821d1d19626914db79d7488cecc1ced40dfb858375213210';

/** PT/SY pool (Market) and its Router. Empty shows a simulated rate. */
export const MARKET_ADDRESS: string = '0x07995054d72ea3c54564fc981ff2c33055781894af0ce11085b2acc8b5ac0a54';
export const ROUTER_ADDRESS: string = '0x0709ef445c3b1cee483c29aeff0b11b27a63b8a9dc895aa653e9220a7b8cc9f2';
/** Block the pool was deployed in. Its trades are read from here on. */
export const POOL_START_BLOCK = 19847343;

/** Offer board for fixed-price PT. Leave empty to hide offers. */
export const BOARD_ADDRESS: string = '0x051ae29a4b24d5f6b370c2b1dc190a3ef14b3184329d3d9c984ba9b95ec8fc14';

/**
 * The first deployment, in use until 18 December 2026. A wallet that still holds something there
 * is offered a move to the current pool. Same xSTRK and maturity. Set to null to stop looking.
 */
export const RETIRED: { yt: string; pt: string; sy: string; pool: string; router: string; board: string } | null = {
  yt: '0x043cfebe7f3f76f7ccdcd0c4955607a63f5bb359976a4660b7b8186533b6db59',
  pt: '0x0293d86a8051903a0ad51766a78b33a6c521856e659cdda0cb8fe9b1fa735820',
  sy: '0x054fe5d9ca9198fb4bcc29f7027a0c09cedf2be437a924cd9c5bdcaf45295dc0',
  pool: '0x005fd95ac83714140a4b02fef923363dc5d3d2667c881d773021375e73c42da1',
  router: '0x00b5eae5bd3c89f9e64c8f6939316edcb93d13718b83ebd6770cdadac42a79df',
  board: '0x0140f1db400596fa99d7841b65b15bb4555d6aa0958a073153c17e31543f0147',
};

/**
 * Slippage limits in basis points. Buying PT or YT asks for this much less than the quote, and
 * the router sends back what the pool did not need as xSTRK.
 */
export const SLIPPAGE_BPS = { buyPt: 10n, buyYt: 10n, sell: 50n } as const;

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

/** Wallet API version with STRK20 shadow accounts. */
export const PRIVATE_WALLET_API = '0.10.4';
