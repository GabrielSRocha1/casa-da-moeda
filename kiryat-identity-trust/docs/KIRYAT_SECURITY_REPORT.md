> **Atualização 2026-12-22:** as falhas encontradas na revisão e o que foi conferido em rede real estão em [VERIFICACAO_AO_VIVO.md](VERIFICACAO_AO_VIVO.md). Onde este relatório disser que nada foi testado contra RPC real, vale o documento novo.

# Relatório de segurança, testes e pendências

## Testes executados
`npm test` → **104 testes, 104 aprovados, 0 falhas** (core 10 · emissores/tokens 16 · lookalike/manifesto/metadados 16 · preço/reservas 18 · liquidez/listagens/selos/integrações/readers/auth 21 · API HTTP/painel/OpenAPI 23). Todos offline, com relógio e RPC injetados. Servidor foi iniciado e `/health` e `/admin` responderam via HTTP real local.

## Controles implementados
- Chaves Ed25519 (privada em campo `#`, nunca serializada); rotação, revogação e `compromised` que invalida tudo que a chave assinou. Arquivo da chave exigido 0600 em produção.
- Chaves de API guardadas só como hash; TOTP (RFC 6238) com anti-replay e segredo cifrado AES-256-GCM (`KIRYAT_DATA_KEY`, obrigatória em produção). Bloqueio após 5 falhas; mensagem de erro única.
- Sessões com hash, expiração, vínculo de IP e step-up OTP para ações críticas; RBAC.
- Auditoria encadeada por hash, com redação de segredos; histórico de mudanças por entidade.
- Validação de endereços (base58 32 bytes, EIP-55), CSP com hash, limites de corpo, rate limit, sem sinks de XSS no painel.
- Regras do spec codificadas: sem preço fictício, reservas não verificadas nunca como confirmadas, sem selo automático, sem alegação de auditoria sem evidência.

## NÃO verificado em ambiente real (sandbox só alcança registries de pacotes)
- Leitores RPC (EVM/Solana, DAS) — apenas respostas simuladas.
- Adapters de preço GeckoTerminal/DexScreener/CoinGecko — apenas mocks.
- Armazenamento IPFS (Kubo) e HTTP PUT — apenas simulados; `FileCdnStorage` testado em disco.
- Verificação de domínio por DNS TXT e `/.well-known` em domínios reais.
- Processos de listagem MetaMask, CoinGecko, CoinMarketCap e GeckoTerminal — nenhuma submissão feita.
- Integrações Casa da Moeda, Pool, Vault, Reserve Monitor, Scan, UBI e Core: contratos de adapter definidos, todos `not_connected` por padrão. **Nenhuma integração é declarada concluída.**

## Pendências conhecidas
1. Explorer existente não integrado (código indisponível).
2. Arweave não implementado.
3. Assinatura de carteira EVM (secp256k1) não implementada — usa atestação manual com evidência.
4. Conversão do logo para PNG.
5. Rate limit e bloqueio de login em memória (instância única); para múltiplas instâncias usar Redis.
6. Persistência em arquivo JSON atômico (0600); adaptador Postgres documentado como evolução (interface `Store`).
7. Leitor específico do IDL do Kiryat Pool; adapters das demais redes.
8. Rotação/guarda da chave de assinatura em KMS/HSM; pentest e auditoria independente externos não realizados.
9. Contratos implantados não foram alterados; gravar URI de metadados on-chain exige plano de migração.

## Variáveis de ambiente
`NODE_ENV`, `PORT`, `HOST`, `KIRYAT_DATA_FILE`, `KIRYAT_DATA_KEY` (64 hex), `KIRYAT_SIGNING_KEY_FILE`, `KIRYAT_RPC_<REDE>` (csv, fallback), `KIRYAT_SOLANA_DAS_URL`, `KIRYAT_STORAGE_CDN_DIR/_BASE_URL`, `KIRYAT_IPFS_API/_GATEWAY/_AUTH`, `KIRYAT_HTTP_PUT_URL/_PUBLIC_URL/_AUTH`, `KIRYAT_PRICE_SOURCES` (geckoterminal,dexscreener,coingecko), `KIRYAT_COINGECKO_KEY`, `KIRYAT_MIN_REDUNDANCY`, `KIRYAT_TRUST_PROXY=1`. Nenhum segredo é logado nem devolvido pela API.
