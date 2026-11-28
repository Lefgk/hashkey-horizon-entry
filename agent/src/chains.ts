import { defineChain } from 'viem';

export const hskTestnet = defineChain({
  id: 133,
  name: 'HashKey Chain Testnet',
  nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 },
  rpcUrls: { default: { http: ['https://testnet.hsk.xyz'] } },
  blockExplorers: { default: { name: 'HSK Testnet Explorer', url: 'https://testnet-explorer.hsk.xyz' } },
});

export const hskMainnet = defineChain({
  id: 177,
  name: 'HashKey Chain',
  nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 },
  rpcUrls: { default: { http: ['https://mainnet.hsk.xyz'] } },
  blockExplorers: { default: { name: 'HSK Explorer', url: 'https://hsk.blockscout.com' } },
});

/** Token addresses HSP lists (HashKey Merchant docs, onboarding table). */
export const HSP_TOKENS = {
  testnet: { USDC: '0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6', USDT: '0x372325443233fEbaC1F6998aC750276468c83CC6' },
  mainnet: { USDC: '0x054ed45810DbBAb8B27668922D110669c9D88D0a', USDT: '0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029' },
} as const;
