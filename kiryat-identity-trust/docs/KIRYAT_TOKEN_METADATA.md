# Metadados de tokens

## Formatos gerados (`metadata.js`)
- **Solana**: JSON Metaplex (`name` ≤ 32, `symbol` ≤ 10, `uri` ≤ 200 — validado) e entrada de token list. Token-2022 pode carregar a extensão `tokenMetadata` (lida pelo `SolanaReader`).
- **EVM**: entrada de Token List (Uniswap schema) com endereço em checksum EIP-55.
- **Outras redes**: adapters registráveis (`NetworkRegistry.registerFamily`). Redes sem adapter respondem `NETWORK_ADAPTER_PENDING` (tron, ton, sui, aptos, cardano, stellar, xrpl, polkadot, bitcoin).
- **Logo**: SVG padronizado e determinístico (`generateStandardLogoSvg`). Conversão para PNG ainda **pendente**.

## Armazenamento redundante (`storage.js`)
Adapters: `MemoryStorage`, `FileCdnStorage`, `KuboIpfsStorage`, `HttpPutStorage`. `publishRedundant` grava em todos os destinos e exige `minSuccess` (padrão 2) — com menos, a publicação falha. `verifyRedundant` rebaixa o hash de cada cópia: `ok` / `degraded` / `failed`. **Arweave não foi implementado.**

## Fluxo
1. `POST /admin/tokens/{rede}/{endereço}/metadata/publish` — gera logo + JSON, grava em ≥ 2 destinos, registra URIs e hashes.
2. `.../metadata/verify` — relê cada cópia e compara o hash.
3. Selo `metadata_published` só existe com verificação `ok` atual.

Importante: o sistema **não altera** metadados on-chain de contratos implantados; gravar a URI no Metaplex/contrato exige transação do detentor da autoridade, fora deste serviço (plano de migração necessário para contratos existentes).
