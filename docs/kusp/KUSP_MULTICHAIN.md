# KUSP — Multichain Manager

Gestão de redes, RPCs e deployments de stablecoins KUSP, com sincronização de supply
por rede e consolidação sem dupla contagem. Código-fonte:
`backend/src/modules/kusp/multichain.service.ts` (classe `KuspMultichainService`),
tabelas em `backend/src/db/kusp-schema.ts`, rotas em
`backend/src/modules/kusp/kusp-admin.routes.ts`.

## Modelo de dados

| Tabela | Papel |
| --- | --- |
| `kusp_chains` | Rede cadastrada: `key` única (ex.: `solana-mainnet`), `family` (`solana` \| `evm` \| `other`), `chain_ref`, `explorer_url`, `status` (`ACTIVE`/`DEGRADED`/`DISABLED`). |
| `kusp_rpc_endpoints` | RPCs por rede: `url`, `priority` (menor = preferida, default 100), `enabled`, telemetria `last_checked_at`/`last_latency_ms`/`last_error`. |
| `kusp_asset_deployments` | Contrato/mint OFICIAL de um ativo em uma rede: `contract_address`, `token_standard` (default `token-2022`), `decimals`, `is_canonical`, `treasury_address`, `status` (`PLANNED`/`ACTIVE`/`PAUSED`/`RETIRED`). Índice único por `(asset_id, chain_id)` — o mesmo endereço nunca é presumido válido em outra rede. |
| `kusp_supply_snapshots` | Fotografia append-only do supply: `total_supply`, `circulating_supply`, `treasury_inventory`, `locked_supply`, `custody_supply`, `source` (`onchain` \| `manual`), `details`. `deployment_id = null` marca o snapshot CONSOLIDADO do ativo. |

## Rede canônica (anti dupla contagem)

Cada ativo pode ter vários deployments, mas apenas um é marcado `isCanonical`.
Deployments não-canônicos representam o MESMO lastro (mint/burn espelhado por
bridge) — por isso o consolidado NÃO soma redes: ele é ancorado nos números da
rede canônica (`consolidate()` em `multichain.service.ts`).

- Sem `isCanonical` explícito, a consolidação usa o primeiro deployment ACTIVE.
- Se a rede canônica não tem snapshot, abre alerta `multichain.no_canonical_supply`
  (WARNING) e a consolidação é abortada (retorna `null`) — nunca se consolida
  com dados parciais em silêncio.

### Exceção de dupla contagem

Quando há mais de um deployment, o serviço soma o `circulatingSupply` das
redes-espelho (todas menos a canônica). Se essa soma EXCEDER o `totalSupply`
da rede canônica, abre-se uma exceção de conciliação (tabela
`kusp_reconciliation_exceptions`) com `kind = 'multichain.double_count'`,
`expected = { canonicalTotal }` e `actual = { mirroredCirculating }` —
para análise humana, nunca corrigida em silêncio.

## Sync on-chain vs declaração manual

### Família `solana` — sync automático

`syncDeploymentSupply(actor, deploymentId)`:

1. Seleciona a RPC habilitada de menor `priority` da rede (erro `NO_RPC` se não houver).
2. `getTokenSupply(contractAddress)` → `totalSupply`.
3. Se o deployment tem `treasuryAddress`, busca o saldo do cofre via
   `getTokenLargestAccounts(contractAddress)` (procura a conta do cofre entre as
   maiores contas do mint); ausente na lista → inventário 0.
4. `circulating = total − treasuryInventory`.
5. Grava snapshot com `source = 'onchain'` e `details = { chain, rpc, decimals }`,
   registra `multichain.supply_sync` no `kusp_audit_log` e chama `consolidate()`.

### Famílias `evm` e `other` — sem sync automático

Redes EVM são cadastráveis (`family: 'evm'`) e têm health-check via
`eth_blockNumber`, mas `syncDeploymentSupply` rejeita com:

```json
{ "error": { "code": "CHAIN_NOT_SUPPORTED", "message": "Sincronização automática ainda não suportada para a família 'evm'. Registre o supply manualmente (source=manual)." } }
```

Status do adapter EVM: **Aguardando integração externa** — até existir o
adaptador, o supply nessas redes entra só por declaração manual.

### Declaração manual

`recordManualSupply` grava snapshot com `source = 'manual'` e
`details = { note, declaredBy }`. A API pública expõe `verified: source === 'onchain'`
— supply manual NUNCA é apresentado como verificado. O consolidado só sai como
`source: 'onchain'` quando TODOS os snapshots mais recentes por deployment são on-chain.

## Saúde das RPCs

`checkRpc(endpointId)` mede latência com timeout de 8 s: `getHealth` (solana),
`eth_blockNumber` (evm); família `other` retorna erro
"sem adaptador de health-check". Falha abre alerta `multichain.rpc_down`
(WARNING, deduplicado por endpoint); sucesso resolve o alerta.
`checkAllRpcs()` varre todos os endpoints habilitados.

## Rotas (admin, `/api/kusp`, Bearer + papel KUSP)

| Rota | Papel mínimo | Descrição |
| --- | --- | --- |
| `GET /api/kusp/chains` | leitura (qualquer papel KUSP) | Lista redes. |
| `POST /api/kusp/chains` | FINANCE_ADMIN | Cadastra rede (`key`, `name`, `family`, `chainRef?`, `explorerUrl?`). |
| `GET /api/kusp/rpc-endpoints?chainId=` | leitura | Lista RPCs. |
| `POST /api/kusp/rpc-endpoints` | FINANCE_ADMIN | `{ chainId, url, priority? }`. |
| `POST /api/kusp/rpc-endpoints/:id/check` | leitura | Health-check da RPC. |
| `GET /api/kusp/assets/:id/deployments` | leitura | Deployments do ativo. |
| `POST /api/kusp/deployments` | FINANCE_ADMIN | `{ assetId, chainId, contractAddress, decimals, tokenStandard?, isCanonical?, treasuryAddress?, deployedAt? }`. |
| `PATCH /api/kusp/deployments/:id/status` | FINANCE_ADMIN | `{ status: PLANNED\|ACTIVE\|PAUSED\|RETIRED }`. |
| `POST /api/kusp/deployments/:id/sync-supply` | FINANCE_ADMIN ou RESERVE_MANAGER | Sync on-chain (só `solana`). |
| `POST /api/kusp/deployments/:id/manual-supply` | FINANCE_ADMIN ou RESERVE_MANAGER | `{ totalSupply, circulatingSupply, treasuryInventory?, note? }` (strings de dígitos em unidades-base). |
| `GET /api/kusp/assets/:id/supply-history` | leitura | Últimos snapshots (por rede e consolidados). |
| `GET /api/kusp/multichain/status` | leitura | Redes + RPCs + última sincronização. |

### Exemplo — sync de supply (Solana)

```
POST /api/kusp/deployments/0b1f.../sync-supply
Authorization: Bearer <token>
```

```json
{
  "data": {
    "id": "7c0e...",
    "assetId": "a91b...",
    "deploymentId": "0b1f...",
    "totalSupply": "100000000000000",
    "circulatingSupply": "92000000000000",
    "treasuryInventory": "8000000000000",
    "lockedSupply": "0",
    "source": "onchain",
    "details": { "chain": "solana-devnet", "rpc": "https://api.devnet.solana.com", "decimals": 6 },
    "capturedAt": "2026-12-09T12:00:00.000Z"
  }
}
```

### Exemplo — supply manual (rede EVM sem adapter)

```
POST /api/kusp/deployments/3fa2.../manual-supply
{ "totalSupply": "100000000000000", "circulatingSupply": "100000000000000", "note": "leitura manual no Etherscan em 2026-12-09" }
```

Resposta: snapshot com `"source": "manual"` e
`"details": { "note": "...", "declaredBy": "operador@kiryat.com" }`.

## Transparência pública

`GET /api/kusp/public/assets/:code/supply` devolve o último snapshot com
`source` e `verified` explícitos (ver `kusp-public.routes.ts`); o consolidado é
sempre o ancorado na rede canônica. As redes oficiais de cada ativo aparecem em
`GET /api/kusp/public/assets` (campo `networks`, com `isCanonical` por rede).

Observação de front-end: o módulo Multichain do painel `frontend/kusp.html`
cadastra redes/RPCs/deployments e dispara sync; a página pública
`frontend/transparencia.html` exibe as redes oficiais de cada ativo.
