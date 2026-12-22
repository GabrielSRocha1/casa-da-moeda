# Ambiente de integração local (Kiryat Bit · Ident · Scan)

Sobe os três sistemas lado a lado, isolados de produção, para desenvolver e testar a integração.

```bash
node integracao/ambiente.mjs check   # sobe os três, confere que respondem, derruba (saída 0 = ok)
node integracao/ambiente.mjs start   # sobe os três e mantém rodando (Ctrl+C encerra)
```

| Sistema | Endereço | Dados |
|---|---|---|
| Kiryat Bit (API) | http://127.0.0.1:3433 | PGlite em `integracao/.local/pglite` |
| Kiryat Ident | http://127.0.0.1:8887 | `integracao/.local/ident/` (dados e chaves geradas) |
| Kiryat Scan | http://127.0.0.1:8180 | sem banco; lê a rede ao vivo |

Portas alternativas: `INTEG_PORT_BACKEND`, `INTEG_PORT_IDENT`, `INTEG_PORT_SCAN`.

## O que garante o isolamento

- O backend **não lê `backend/.env`** (que pode apontar para banco remoto). Recebe só `integracao/.local/backend.env`.
- O script **recusa iniciar** se esse arquivo definir `DATABASE_URL`, variáveis do Supabase, um RPC de mainnet ou `NODE_ENV=production`.
- Os processos recebem um ambiente mínimo: variáveis do shell de quem roda não passam para eles.
- Chaves do Ident são geradas na primeira execução, só para este ambiente. Nenhuma credencial de produção é copiada.
- Tudo em `integracao/.local/` está fora do Git. Apagar a pasta zera o ambiente.

## Arquivos

- `*.env.example` — modelos do ambiente local, sem segredos. Na primeira execução são copiados para `.local/*.env`, que passam a ser seus e não são sobrescritos.
- `staging/*.env.example` — modelos de staging, só com nomes de variáveis. **Não existe staging provisionado**; os valores vão no painel do provedor, nunca em arquivo.
- Logs: `integracao/.local/logs/<sistema>.log`.

## Limites conhecidos

- O Scan só conhece a rede `solana` (mainnet). Tokens de devnet não aparecem nele.
- O frontend do site não é servido por este script.
- O painel do Ident nasce sem administrador; crie um com `scripts/bootstrap-admin.js` apontando para o arquivo de dados de `.local/ident/`.

## Demonstração da Fase 06 (devnet)

`cd backend && DOTENV_CONFIG_PATH=../integracao/.local/nao-existe.env node --import tsx ../integracao/fluxo-criacao-devnet.mts`

Sobe o Bit e o Ident em memória, lê a devnet de verdade e percorre: criação → finalização → conferência on-chain → registro no Ident → reenvio → Ident fora do ar e recuperação. Com SOL de teste na carteira `integracao/.local/devnet-demo-keypair.json` (gerada na primeira execução, fora do Git) cria um token novo; sem saldo usa um token real já existente do contrato e avisa na saída.
