# @kiryat/global-data

SDK TypeScript da Kiryat Global Data API. Faz duas coisas:

1. lê a API (`/v1`) com tipos;
2. confere os números direto na Solana, pelo RPC que **você** escolher, sem confiar na API.

Node 18+ ou navegador. Depende só de `@solana/web3.js`.

## Uso

```ts
import { KiryatGlobalData } from '@kiryat/global-data';

const api = new KiryatGlobalData({ baseUrl: 'https://{KIRYAT_API_URL}/v1' });

const t = await api.token(mint);
if (t.status === 'COVERED') console.log('resgate:', t.redemptionValueUsd);   // "1.00"
else console.log('sem valor de resgate:', t.status, t.statusReason);

console.log(await api.circulatingSupply(mint));   // "4.900000" (texto puro)
```

Todo número é `string`. `null` é "sem dado confiável", nunca zero. Olhe `status` antes de usar um valor.

## Conferir na Solana

```ts
const v = await api.verifyOnChain(mint, {
  rpcUrl: process.env.MY_SOLANA_RPC,          // o seu RPC, não o da Kiryat
  programId: 'DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn',   // verum_protocol na mainnet
  cluster: 'mainnet',
});
if (!v.matches) console.warn(v.differences, v.apiSlot, v.onChainSlot);
```

O SDK deriva os endereços do cofre a partir do mint e do programa (`mf_pool`, `token_vault`, `quote_vault`), lê as contas num único pedido, valida dono, mint e layout de cada uma, e refaz a conta. `src/core.ts` é cópia idêntica do núcleo do servidor (um teste garante). Se `apiSlot` e `onChainSlot` forem diferentes, uma divergência pode ser só movimento entre as duas leituras: repita.

Devnet: programa `2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG`, `cluster: 'devnet'`.

## Webhooks

```ts
import { verifyWebhookSignature } from '@kiryat/global-data';

// no seu servidor, com o corpo BRUTO da requisição
const ok = await verifyWebhookSignature({
  secret: process.env.KIRYAT_WEBHOOK_SECRET!,
  timestamp: req.headers['x-kiryat-timestamp'],
  signature: req.headers['x-kiryat-signature'],
  rawBody,
});
if (!ok) return res.status(400).end();
if (await jaProcessei(req.headers['x-kiryat-event-id'])) return res.status(204).end();   // idempotência
```

Criar e remover (só em servidor, com chave de escopo `webhooks`):

```ts
const api = new KiryatGlobalData({ baseUrl, apiKey: process.env.KIRYAT_API_KEY });
const w = await api.createWebhook({ url: 'https://seu-servidor.example/kiryat', events: ['token.status_changed'] });
// w.secret aparece só aqui
await api.deleteWebhook(w.id);
```

## Erros

Falhas HTTP lançam `KiryatApiError` com `status`, `code`, `requestId` e `retryAfterSeconds` (em 429 e 503).

## Desenvolvimento

O pacote não tem `node_modules` próprio; os testes sobem a API do backend e usam o vitest de lá:

```
cd backend
npx vitest run --root ../sdk/kiryat-global-data     # testes
npx tsc -p ../sdk/kiryat-global-data --noEmit       # tipos
```

Ainda não publicado no npm.
