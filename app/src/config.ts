export const APP_NAME = 'Veil';

/** The market's YT contract. SY, PT, xSTRK and STRK are read from it. Set after deploying. */
export const YT_ADDRESS = '';

/** PT/SY pool (Market) and its Router. Leave empty until both are deployed and seeded. */
export const MARKET_ADDRESS = '';
export const ROUTER_ADDRESS = '';

/** Offer board for fixed-price PT. Leave empty to hide offers. */
export const BOARD_ADDRESS = '';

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
/** Where testers get free STRK. Leave empty on mainnet. */
export const FAUCET_URL = 'https://faucet.starknet.io';

/** STRK left unspent by Max, for network fees. */
export const FEE_RESERVE = 10n ** 18n;

/**
 * Fixed rate shown by "Lock this rate" while no pool is set, labelled as simulated.
 * 6.5% is the approximate xSTRK APY from the research.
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
