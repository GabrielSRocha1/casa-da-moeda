# KUSP e os Contratos On-chain

**Resumo em uma frase: o KUSP NÃO modificou, não redeployou e não adicionou nenhum contrato on-chain.** Ele é uma camada off-chain de orquestração e contabilidade que apenas LÊ dados da blockchain via RPC e registra referências (endereços, txids) no Postgres.

## O que já existia (e permanece intocado)

Programa Anchor **verum_protocol**, id `2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG` (devnet), fonte em `backed-token-factory/programs/verum_protocol/`:

- **Módulo vault** (cunhagem evolutiva, seeds `mf_pool`): cofre de cunhagem com supply pré-cunhado.
- **Módulo pool** (liquidity_pool, seeds `lp_pool`): pool de liquidez próprio com proteção anti-drenagem.
- **bank_reserve** (`programs/verum_protocol/src/pool/instructions/bank_reserve.rs` e espelho em `programs/liquidity_pool/src/instructions/bank_reserve.rs`): instrução `release_with_bank_reserve` — liberação de tokens condicionada a lastro bancário, com atestação Ed25519 M-de-N e titular fixo. O lado off-chain já existe no backend em `backend/src/modules/bank-reserve/` (`bank-reserve.service.ts`, `bank-reserve-client.ts`, `oracle.ts`, IDL em `idl/verum_protocol.json`).

### Regras invariantes do protocolo on-chain (que o KUSP respeita e espelha)

1. **Recompra/resgate NUNCA queima tokens.** Tokens recomprados retornam ao cofre (`locked_token_vault`/`token_vault`); o `total_supply` é imutável. No KUSP isso aparece como regra de negócio explícita: `kusp_redemptions.token_return_tx` guarda a tx da **devolução ao cofre** (comentário no schema: "devolução ao cofre, nunca burn"), `recordTokenReturn` em `redemptions.service.ts` registra essa tx, e `markPaid` abre o alerta `redemption.missing_token_return` quando um resgate é pago sem ela.
2. **Liberação condicionada a lastro**: `release_with_bank_reserve` só libera tokens do cofre mediante atestação Ed25519 M-de-N do lastro bancário. O KUSP não chama essa instrução — ela continua sendo acionada pelo módulo `bank-reserve/` existente. O KUSP complementa no plano contábil: o Reserve Manager calcula cobertura e bloqueia aplicações/resgates descobertos off-chain.
3. **Fluxo Pix→tokens** continua no módulo `p2p/` existente (ordens `PENDING→PAID→COMPLETED`, webhook `x-webhook-secret`, dispatcher Solana custodial). O KUSP não intercepta esse fluxo.

## Como o KUSP consome dados on-chain (somente leitura)

Todo o acesso on-chain do KUSP está em **`backend/src/modules/kusp/multichain.service.ts`** (`KuspMultichainService`), reutilizando o client existente `SolanaRpcClient` de `backend/src/modules/tokens/solana-rpc.ts`:

### `syncDeploymentSupply(actor, deploymentId)`

```ts
const client = new SolanaRpcClient(rpc.url);
const supply = await client.getTokenSupply(dep.contractAddress);       // total on-chain
let treasuryInventory = 0n;
if (dep.treasuryAddress) {
  const largest = await client.getTokenLargestAccounts(dep.contractAddress);
  const vault = largest.find((a) => a.address === dep.treasuryAddress); // conta do cofre
  treasuryInventory = vault ? BigInt(vault.amount) : 0n;
}
const total = BigInt(supply.amount);
const circulating = total - treasuryInventory;
```

- **`getTokenSupply(mint)`** → `total_supply` do deployment.
- **`getTokenLargestAccounts(mint)`** → localiza a conta do cofre (`treasury_address` cadastrada em `kusp_asset_deployments`) entre as maiores contas do mint e lê seu saldo → `treasury_inventory`.
- `circulating_supply = total − treasury_inventory` — consistente com a regra "recompra devolve ao cofre": tokens devolvidos saem do circulante sem alterar o total.
- Resultado gravado em `kusp_supply_snapshots` com `source='onchain'` (append-only). Supply digitado à mão (`recordManualSupply`) entra como `source='manual'` e a API pública expõe `verified: source === 'onchain'` — dado manual nunca é apresentado como verificado.
- Atenção operacional conhecida: `getTokenLargestAccounts` sofre 429 na RPC pública — cadastre RPC dedicada (ex.: Helius) em `kusp_rpc_endpoints` com prioridade menor.

### Health-check de RPC (`checkRpc`)

`getHealth` (Solana) / `eth_blockNumber` (EVM) via `fetch` JSON-RPC com timeout de 8s; latência e erro gravados em `kusp_rpc_endpoints` (`last_latency_ms`, `last_error`); indisponibilidade abre alerta `multichain.rpc_down`.

### Consolidação multichain (`consolidate`)

O snapshot consolidado (`deployment_id=null`) é **ancorado na rede canônica** (`is_canonical=true` em `kusp_asset_deployments`): deployments-espelho representam o MESMO lastro (mint/burn espelhado por bridge) e não são somados. Se o circulante somado dos espelhos exceder o total canônico, abre-se a exceção de conciliação `multichain.double_count` — nunca se conta o mesmo lastro duas vezes.

## O que o KUSP escreve sobre a blockchain

Nada on-chain. No banco, apenas referências:

| Dado | Tabela/campo | Origem |
|---|---|---|
| Mint/contrato oficial por rede | `kusp_asset_deployments.contract_address` | Cadastro admin (`POST /api/kusp/deployments`) |
| Endereço do cofre on-chain | `kusp_asset_deployments.treasury_address` | Cadastro admin |
| Fotografias de supply | `kusp_supply_snapshots` | Leitura RPC (`source='onchain'`) ou declaração (`'manual'`) |
| Tx de devolução de tokens ao cofre | `kusp_redemptions.token_return_tx` | Registrada após a devolução (executada fora do KUSP) |
| Tx on-chain em eventos de auditoria | `kusp_audit_log.onchain_tx` | Referência opcional |

A execução das transações on-chain (devolução ao cofre, `release_with_bank_reserve`, transferências custodiais) continua a cargo dos módulos existentes (`bank-reserve/`, `p2p/` dispatcher) e de operação manual — o KUSP registra e cobra (via alertas) as evidências.

## Relação com o modelo de dados KUSP

- Para operar com o token do cofre existente, cadastra-se um `kusp_asset` e um `kusp_asset_deployment` na rede `solana-devnet` (seed automático em `registry.seedDefaultChains`) apontando `contract_address` para o mint e `treasury_address` para o cofre (`locked_token_vault`/`token_vault` do programa). A partir daí `POST /api/kusp/deployments/:id/sync-supply` mantém a separação total/circulante/cofre sem tocar no programa.
- O campo `kusp_assets.legacy_token_symbol` liga o ativo à tabela `tokens` legada apenas para reuso do feed de preço de mercado — separado do preço de referência do oráculo KUSP.

## Limitações e dependências externas

- **Sync automático só para a família `solana`.** EVM/other são cadastráveis em `kusp_chains`, mas `syncDeploymentSupply` lança `CHAIN_NOT_SUPPORTED` — **Bloqueado por dependência externa** (adaptador EVM inexistente). Até lá, supply dessas redes entra como `source='manual'`.
- **Leitura de `locked_supply`/`custody_supply` on-chain**: as colunas existem em `kusp_supply_snapshots`, mas o sync Solana atual preenche apenas total/cofre/circulante; bloqueios adicionais entram via snapshot manual.
- **Verificação on-chain do `token_return_tx`** (conferir que a tx realmente creditou o cofre): não implementada — o campo é registro declarativo cobrado por alerta. **Aguardando integração externa** (parser de transação / indexador).
