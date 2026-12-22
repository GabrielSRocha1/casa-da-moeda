import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { base58Encode } from '../src/util/codecs.ts';
import { jsonRpc, makeService, rejects, RpcFail } from './helpers.ts';

const pk = (n: number) => base58Encode(Buffer.alloc(32, n));
const PAYER = pk(1), DEST = pk(2), SRC_TA = pk(3), DST_TA = pk(4), MINT = pk(5), PROG = pk(6);
const SIG = base58Encode(Buffer.alloc(64, 9));
const SYS = '11111111111111111111111111111111';

const TOKBAL = (idx: number, owner: string) => ({ accountIndex: idx, mint: MINT, owner, uiTokenAmount: { decimals: 6, amount: '100' } });
const TX = {
  slot: 999_000, blockTime: 1700000000,
  transaction: {
    signatures: [SIG],
    message: {
      accountKeys: [PAYER, DEST, SRC_TA, DST_TA].map((p, i) => ({ pubkey: p, signer: i === 0, writable: true })),
      instructions: [
        { program: 'system', programId: SYS, parsed: { type: 'transfer', info: { source: PAYER, destination: DEST, lamports: 2_500_000_000 } } },
        { program: 'spl-token', programId: PROG, parsed: { type: 'transferChecked', info: { source: SRC_TA, destination: DST_TA, authority: PAYER, mint: MINT, tokenAmount: { amount: '1500000', decimals: 6, uiAmountString: '1.5' } } } },
        { programId: PROG, accounts: [], data: 'xx' },
      ],
    },
  },
  meta: {
    err: null, fee: 5000,
    preTokenBalances: [TOKBAL(2, PAYER), TOKBAL(3, DEST)], postTokenBalances: [TOKBAL(2, PAYER), TOKBAL(3, DEST)],
    innerInstructions: [{ index: 2, instructions: [{ program: 'spl-token', programId: PROG, parsed: { type: 'transfer', info: { source: SRC_TA, destination: DST_TA, authority: PAYER, amount: '7' } } }] }],
  },
};
const MINT_ACC = { value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', executable: false, lamports: 1, data: { program: 'spl-token', parsed: { type: 'mint', info: { decimals: 6, supply: '18446744073709551615', mintAuthority: null, freezeAuthority: null } } } } };
const taccount = (amount: string, mint = MINT) => ({ pubkey: pk(77), account: { data: { parsed: { info: { mint, tokenAmount: { amount, decimals: 6 } } } } } });

function node(over: Record<string, any> = {}) {
  return jsonRpc({
    getGenesisHash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    getSlot: ([o]: any[]) => (o?.commitment === 'finalized' ? 999_900 : 1_000_000),
    getBlock: ([slot]: any[]) => (slot === 5 ? new RpcFail(-32007, 'Slot 5 was skipped') : { blockhash: 'hash' + slot, previousBlockhash: 'prev', parentSlot: slot - 1, blockTime: 1700000000, signatures: [SIG] }),
    getTransaction: () => TX,
    getSignatureStatuses: { context: { slot: 1 }, value: [{ slot: 999_000, err: null, confirmationStatus: 'finalized' }] },
    getBalance: { context: { slot: 1234 }, value: 1_500_000_000 },
    getAccountInfo: ([a]: any[]) => (a === MINT ? MINT_ACC : { context: {}, value: null }),
    getTokenAccountsByOwner: ([, f]: any[]) => ({ value: f.mint ? [taccount('250'), taccount('1000000')] : f.programId.startsWith('Tokenkeg') ? [taccount('5'), taccount('7'), taccount('1', pk(8))] : [] }),
    getRecentPrioritizationFees: Array.from({ length: 100 }, (_, i) => ({ slot: 1000 + i, prioritizationFee: i < 50 ? 0 : i * 10 })),
    getSignaturesForAddress: ([, o]: any[]) => (o.before ? [] : [{ signature: SIG, slot: 999_000, err: null, blockTime: 1700000000 }, { signature: base58Encode(Buffer.alloc(64, 8)), slot: 998_000, err: { InstructionError: [0, 'x'] }, blockTime: null }]),
    ...over,
  });
}

describe('Solana', () => {
  it('identidade pelo hash de gênese', async () => {
    const { svc } = makeService('solana', node(), {}, {});
    const { svc: s2 } = makeService('solana', node({ getGenesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' }), { skipIdentityCheck: false });
    await rejects(s2.getBalance('solana', PAYER), 'network_mismatch');
    assert.equal((await svc.getBalance('solana', PAYER)).amount.value, '1.5');
  });
  it('saldo em lamports com 9 casas e slot de contexto', async () => {
    const { svc } = makeService('solana', node());
    const b = await svc.getBalance('solana', PAYER);
    assert.deepEqual([b.amount.raw, b.amount.decimals, b.atBlock, b.asset.kind], ['1500000000', 9, '1234', 'native']);
  });
  it('conta inexistente: exists=false (e saldo 0), não erro', async () => {
    const { svc } = makeService('solana', node());
    const w = await svc.getWallet('solana', DEST);
    assert.deepEqual([w.exists, w.nativeBalance?.value, w.isContract], [false, '0', false]);
  });
  it('bloco por slot, finalização por slot finalizado, slot pulado → not_found', async () => {
    const { svc } = makeService('solana', node());
    const b = await svc.getBlock('solana', { number: '999000' });
    assert.deepEqual([b.number, b.finality, b.transactionHashes], ['999000', 'finalized', [SIG]]);
    assert.equal((await svc.getBlock('solana', 'latest')).finality, 'confirmed');
    await rejects(svc.getBlock('solana', { number: '5' }), 'not_found', /skipped/);
    await rejects(svc.getBlock('solana', { hash: SIG }), 'invalid_input', /slot/);
  });
  it('transação: status, finalização, taxa e pagador; erro de execução vira failed com o erro nativo', async () => {
    const { svc } = makeService('solana', node());
    const t = await svc.getTransaction('solana', SIG);
    assert.deepEqual([t.status, t.finality, t.fee?.raw, t.from, t.block?.number], ['success', 'finalized', '5000', PAYER, '999000']);
    const bad = { ...TX, meta: { ...TX.meta, err: { InstructionError: [1, { Custom: 6001 }] } } };
    const { svc: s2 } = makeService('solana', node({ getTransaction: bad }));
    const t2 = await s2.getTransaction('solana', SIG);
    assert.equal(t2.status, 'failed');
    assert.match(t2.nativeStatus!, /Custom/);
    const { svc: s3 } = makeService('solana', node({ getTransaction: null }));
    await rejects(s3.getTransaction('solana', SIG), 'not_found');
  });
  it('saldo de token soma todas as contas do mint e usa decimais da conta', async () => {
    const { svc } = makeService('solana', node());
    const b = await svc.getBalance('solana', PAYER, { token: MINT });
    assert.deepEqual([b.amount.raw, b.amount.value, b.asset.decimals], ['1000250', '1.00025', 6]);
  });
  it('saldos de todos os tokens do dono, somados por mint, nos dois programas de token', async () => {
    const { svc } = makeService('solana', node());
    const p = await svc.getTokenBalances('solana', PAYER);
    assert.equal(p.items.length, 2);
    const m = p.items.find((i) => i.asset.id === MINT)!;
    assert.equal(m.amount.raw, '12');
    assert.equal(m.asset.standard, 'spl-token');
  });
  it('token (mint): oferta total acima de 2^53 exata; não-mint é recusado', async () => {
    const { svc } = makeService('solana', node());
    const t = await svc.getToken('solana', MINT);
    assert.deepEqual([t.totalSupply?.raw, t.decimals, t.symbol], ['18446744073709551615', 6, null]);
    await rejects(svc.getToken('solana', DEST), 'not_found');
  });
  it('transferências por hash: SOL, SPL checked, SPL unchecked (interna) resolvendo donos pelas contas de token', async () => {
    const { svc } = makeService('solana', node());
    const p = await svc.getTransfers('solana', { txHash: SIG });
    assert.equal(p.items.length, 3);
    const [sol, spl, inner] = p.items;
    assert.deepEqual([sol!.asset.kind, sol!.amount.value, sol!.from, sol!.to], ['native', '2.5', PAYER, DEST]);
    assert.deepEqual([spl!.asset.id, spl!.amount.value, spl!.from, spl!.to], [MINT, '1.5', PAYER, DEST]);
    assert.deepEqual([inner!.amount.raw, inner!.amount.value, inner!.index], ['7', '0.000007', '2.0']);
  });
  it('transferências por endereço: pula transações falhas e informa o escopo', async () => {
    const { svc } = makeService('solana', node());
    const p = await svc.getTransfers('solana', { address: PAYER, limit: 2 });
    assert.equal(p.items.length, 3);
    assert.ok(p.warnings.some((w) => /latest 2 signatures/.test(w)));
    assert.ok(p.nextCursor);
  });
  it('histórico por assinaturas, com status e cursor "before"', async () => {
    const { svc } = makeService('solana', node());
    const p = await svc.getHistory('solana', PAYER, { limit: 2 });
    assert.deepEqual(p.items.map((i) => i.status), ['success', 'failed']);
    assert.ok(p.nextCursor);
    assert.equal((await svc.getHistory('solana', PAYER, { cursor: p.nextCursor! })).items.length, 0);
  });
  it('taxas: percentis de prioridade e constante de assinatura marcada como padrão do protocolo', async () => {
    const { svc } = makeService('solana', node());
    const f = await svc.getFees('solana');
    assert.deepEqual(f.tiers.map((t) => t.label), ['slow', 'standard', 'fast']);
    assert.ok(BigInt(f.tiers[2]!.price.raw!) >= BigInt(f.tiers[1]!.price.raw!));
    assert.match(String(f.parameters.baseFeePerSignature), /protocol default/);
  });
  it('programa executável é contrato; NFT e eventos declarados sem suporte', async () => {
    const prog = { value: { executable: true, owner: 'BPFLoaderUpgradeab1e11111111111111111111111', lamports: 1, space: 36, data: { program: 'bpf-upgradeable-loader', parsed: { type: 'program', info: { programData: pk(11) } } } } };
    const { svc } = makeService('solana', node({ getAccountInfo: prog }));
    const c = await svc.getContract('solana', PROG);
    assert.deepEqual([c.kind, c.isContract, c.implementation, c.standards], ['program', true, pk(11), ['bpf-upgradeable-loader']]);
    await rejects(svc.getNfts('solana', PAYER), 'unsupported_feature', /DAS/);
    await rejects(svc.getEvents('solana', { txHash: SIG }), 'unsupported_feature', /IDL/);
  });
});
