export const APP_NAME = 'Fixed xSTRK';

/** The market's YT contract. SY, PT, xSTRK and STRK are read from it. Set after deploying. */
export const YT_ADDRESS = '';

export const NETWORK_NAME = 'Sepolia';
/** SN_SEPOLIA */
export const CHAIN_ID = '0x534e5f5345504f4c4941';
export const RPC_URL: string =
  import.meta.env.VITE_STARKNET_RPC_URL || 'https://starknet-sepolia-rpc.publicnode.com';
export const EXPLORER_URL = 'https://sepolia.voyager.online';

/** STRK left unspent by Max, for network fees. */
export const FEE_RESERVE = 10n ** 18n;
