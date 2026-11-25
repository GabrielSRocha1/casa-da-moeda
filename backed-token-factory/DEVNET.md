# DEVNET.md — do zero até ver o pool funcionando

Pool de Liquidez & Swap Interno (`liquidity_pool`) na **devnet**, de ponta a ponta.
Tudo roda no WSL/Linux com a toolchain Solana 2.3.x + Anchor 0.31.1.

## 0. Pré-requisitos

```bash
cd backed-token-factory
npm install
export ANCHOR_PROVIDER_URL=https://api.devnet.solana.com
export ANCHOR_WALLET=$HOME/.config/solana/id.json
bash scripts/devnet/00-env.sh      # valida CLI/saldo (precisa ~3-4 SOL)
# se faltar SOL:  solana airdrop 2   (repita) ou https://faucet.solana.com
```

## 1. Criar os mints de teste (USDC + token do pool)

```bash
npx ts-node scripts/devnet/01-setup.ts
```
Cria **USDC de teste** (6 casas) e o **token do pool** (Token-2022, 25M, 100% no cofre,
Mint/Freeze authorities queimadas). Salva endereços em `scripts/devnet/.state.json`.

## 2. Build + deploy + init_config

```bash
bash scripts/devnet/02-deploy.sh
```
Faz `anchor build`, recompila o `liquidity_pool` com a feature **devnet** (habilita o caminho
admin para testar sem a Casa da Moeda), `anchor deploy` e `init_config`
(issuer = `backed_token_factory`, allowlist = [USDC de teste]).

## 3. Inicializar o pool (Vetor A)

```bash
npx ts-node scripts/devnet/03-init-pool.ts
```
Depósito 100 USDC, preço 1,00, 100 tokens liberados, taxa 1%.

## 4. Smoke test (Vetor A ao vivo)

```bash
npx ts-node scripts/devnet/04-smoke-test.ts
```
Para cada passo (inject +30, buy 65, sell 49,5) monta a transação **não assinada** pelo SDK
(mesmo `build-tx` da API), **assina localmente** com o keypair (simulando a Verum Wallet),
envia, confirma e compara o resultado on-chain com a cotação do SDK e as invariantes **I3/I4**.
Imprime as assinaturas + links do Explorer e sai com código ≠ 0 se algo divergir.

## 5. Subir API + front apontando para a devnet

```bash
cp .env.example .env    # ajuste POOL_* e RPC_DEVNET
npm run dev:api         # pool-api em http://localhost:3334
# sirva o front (frontend/) e configure CMMD_ENV.POOL_API_URL=http://localhost:3334
```
No Terminal, troque para **Devnet**, cole o mint do token (do `.state.json`) na aba Pool e
use Comprar / Vender / Injetar — a transação é assinada **localmente** na sua carteira.

## Trocar o USDC de teste pela USDC oficial de devnet

```bash
# USDC devnet (circle): 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU
#   via SDK/anchor:  program.methods.setReserveMints([USDC_DEVNET]) (admin)
```

## Troubleshooting

- **Falta de SOL**: `solana airdrop 2` (rate-limited; repita) ou faucet.solana.com.
- **blockhash expirado**: refaça o passo (o `build-tx` sempre devolve blockhash fresco).
- **429 / rate-limit do RPC público**: use um RPC dedicado em `POOL_RPC_URL` / `RPC_DEVNET`.
- **Endereços**: todos ficam em `scripts/devnet/.state.json` (program id, mints, pool, vaults).
