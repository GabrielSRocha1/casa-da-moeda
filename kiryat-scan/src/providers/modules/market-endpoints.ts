/** URLs base públicas (somente leitura) das fontes de mercado. Sem chaves. O operador pode sobrescrever todas. */
export const MARKET_ENDPOINTS = {
  binance: 'https://api.binance.com',
  kraken: 'https://api.kraken.com',
  okx: 'https://www.okx.com',
  jupiter: 'https://lite-api.jup.ag/swap/v1',
  coingecko: 'https://api.coingecko.com/api/v3',
  raydium: 'https://api-v3.raydium.io',
  dexscreener: 'https://api.dexscreener.com',
  jupiterPrice: 'https://lite-api.jup.ag/price/v3',
  birdeye: 'https://public-api.birdeye.so',
} as const;
