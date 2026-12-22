import type { Contract, Token } from '../model/types.ts';
import { bytesToHex, hexToBytes, keccak256 } from '../util/codecs.ts';
import type { CapabilityId, CapabilityStatus, PermissionFinding } from './types.ts';

/** Seletor de 4 bytes calculado da assinatura (nunca digitado à mão). */
export const selectorOf = (sig: string): string => bytesToHex(keccak256(Buffer.from(sig, 'utf8'))).slice(0, 8);

const SIGS: Record<Exclude<CapabilityId, 'permanent-delegate' | 'transfer-hook' | 'close' | 'ownership'>, string[]> = {
  mint: ['mint(address,uint256)', 'mint(uint256)', 'mint(address)', 'mintTo(address,uint256)', 'issue(uint256)', 'mintBatch(address[],uint256[])'],
  freeze: ['freeze(address)', 'unfreeze(address)', 'freezeAccount(address,bool)', 'freezeAddress(address)'],
  pause: ['pause()', 'unpause()', 'setPaused(bool)', 'pauseTrading()'],
  blacklist: ['blacklist(address)', 'unBlacklist(address)', 'unblacklist(address)', 'addBlackList(address)', 'removeBlackList(address)', 'addToBlacklist(address)', 'removeFromBlacklist(address)', 'blacklistAddress(address,bool)', 'setBlacklist(address,bool)', 'isBlacklisted(address)', 'isBlackListed(address)', 'blockAccount(address)', 'unblockAccount(address)', 'destroyBlackFunds(address)', 'ban(address)'],
  upgrade: ['upgradeTo(address)', 'upgradeToAndCall(address,bytes)', 'proxiableUUID()', 'changeAdmin(address)', 'setImplementation(address)'],
  fees: ['setFee(uint256)', 'setFees(uint256,uint256)', 'setTax(uint256)', 'setTaxFee(uint256)', 'setBuyFee(uint256)', 'setSellFee(uint256)', 'setBuyTax(uint256)', 'setSellTax(uint256)', 'setTransferFee(uint256)', 'updateFee(uint256)', 'setLiquidityFee(uint256)', 'setFeePercent(uint256)', 'setBasisPointsRate(uint256)', 'setParams(uint256,uint256)'],
  'trading-restriction': ['setMaxTxAmount(uint256)', 'setMaxWalletSize(uint256)', 'setMaxWallet(uint256)', 'setMaxTransactionAmount(uint256)', 'enableTrading()', 'setTradingEnabled(bool)', 'openTrading()', 'setTradingOpen(bool)', 'setBots(address[])', 'addBots(address[])', 'setBot(address,bool)', 'setAntiBot(bool)', 'setCooldownEnabled(bool)'],
  other: ['rescueTokens(address,address,uint256)', 'recoverERC20(address,uint256)', 'withdrawStuckTokens(address)', 'sweep(address)'],
};
const OWNERSHIP = ['owner()', 'getOwner()', 'transferOwnership(address)', 'renounceOwnership()'];
const TABLE: Map<string, { cap: CapabilityId; sig: string }> = new Map();
for (const [cap, sigs] of Object.entries(SIGS)) for (const sig of sigs) TABLE.set(selectorOf(sig), { cap: cap as CapabilityId, sig });
for (const sig of OWNERSHIP) TABLE.set(selectorOf(sig), { cap: 'ownership', sig });

/** Percorre o bytecode pulando dados de PUSH e coleta os operandos de PUSH4 (seletores do despachante). */
export function pushedSelectors(code: string): Set<string> {
  const bytes = hexToBytes(code);
  const out = new Set<string>();
  for (let i = 0; i < bytes.length;) {
    const op = bytes[i]!;
    if (op >= 0x60 && op <= 0x7f) {
      const n = op - 0x5f;
      if (n === 4 && i + 4 < bytes.length) out.add(Buffer.from(bytes.subarray(i + 1, i + 5)).toString('hex'));
      i += 1 + n;
    } else i += 1;
  }
  return out;
}

const ZERO = /^0x0{40}$/i;
const CAVEAT = 'Heurística: a presença do seletor no bytecode indica que a função existe; não prova que esteja acessível nem quem pode chamá-la. Contratos ofuscados ou com despacho não padrão podem escapar.';
const ABSENT = 'Heurística: seletor não encontrado no bytecode analisado; contratos com despacho não padrão, proxies ou código ofuscado podem ocultar a capacidade.';

export interface EvmInput { main: Contract; impl: Contract | null }
interface Probes { owner?: string | null; getOwner?: string | null; paused?: boolean | null }
const nativeOf = (c: Contract | null): { bytecode: string | null; probes: Probes } => {
  const n = c?.native as { bytecode?: unknown; probes?: Probes } | null | undefined;
  return { bytecode: typeof n?.bytecode === 'string' ? n.bytecode : null, probes: n?.probes ?? {} };
};

export function analyzeEvm(i: EvmInput): { findings: PermissionFinding[]; analyzed: boolean; reason?: string } {
  const a = nativeOf(i.main);
  const b = nativeOf(i.impl);
  if (!a.bytecode && !b.bytecode) return { findings: [], analyzed: false, reason: 'o bytecode do contrato não está disponível neste adaptador (ausente ou maior que 64 KiB)' };
  const sels = new Map<string, string>(); // selector -> origem do código
  for (const [where, code] of [['contrato', a.bytecode], ['implementação', b.bytecode]] as const) {
    if (!code) continue;
    for (const s of pushedSelectors(code)) if (!sels.has(s)) sels.set(s, where);
  }
  const hits = new Map<CapabilityId, string[]>();
  for (const [s, where] of sels) {
    const t = TABLE.get(s);
    if (!t) continue;
    hits.set(t.cap, [...(hits.get(t.cap) ?? []), `${t.sig} (${where})`]);
  }
  const std = new Set(i.main.standards);
  const proxy = std.has('eip1967-proxy');
  const clone = std.has('eip1167-minimal-proxy');
  const owner = a.probes.owner ?? a.probes.getOwner ?? b.probes.owner ?? b.probes.getOwner;
  const ownerKnown = a.probes.owner !== undefined || a.probes.getOwner !== undefined || b.probes.owner !== undefined || b.probes.getOwner !== undefined;
  const ownerActive = typeof owner === 'string' && !ZERO.test(owner);
  const out: PermissionFinding[] = [];
  const onchain = 'onchain' as const;
  const gated = (cap: CapabilityId, label: string): PermissionFinding => {
    const h = hits.get(cap);
    if (!h) return { capability: cap, status: 'not-detected', holder: null, evidence: `nenhuma função de ${label} detectada`, origin: onchain, caveat: ABSENT };
    let status: CapabilityStatus = 'present';
    let holder: string | null = null;
    if (ownerKnown && ownerActive) { status = 'active'; holder = owner as string; }
    else if (ownerKnown && !ownerActive) status = 'renounced';
    const note = status === 'active' ? `owner() atual: ${owner}` : status === 'renounced' ? 'owner() é o endereço zero (controle por owner renunciado; outros papéis de acesso podem existir)' : 'quem controla a função não foi determinado (sem owner() legível)';
    return { capability: cap, status, holder, evidence: `${h.join(', ')} · ${note}`, origin: onchain, caveat: CAVEAT };
  };
  out.push(gated('mint', 'emissão (mint)'));
  out.push(gated('freeze', 'congelamento'));
  const pause = gated('pause', 'pausa');
  const paused = a.probes.paused ?? b.probes.paused;
  if (paused === true) pause.evidence += ' · paused() = verdadeiro AGORA';
  else if (paused === false) pause.evidence += ' · paused() = falso agora';
  out.push(pause);
  out.push(gated('blacklist', 'lista de bloqueio'));
  // upgrade: proxy EIP-1967 (upgradeável), clone EIP-1167 (imutável) ou funções de upgrade
  const up = hits.get('upgrade');
  if (proxy) out.push({ capability: 'upgrade', status: 'present', holder: null, evidence: `proxy EIP-1967 detectado; implementação atual ${i.main.implementation ?? 'desconhecida'}${up ? ` · ${up.join(', ')}` : ''}`, origin: onchain, caveat: 'O administrador do proxy (slot EIP-1967) não foi lido; a lógica pode ser trocada por quem o detém. A análise de funções usa a implementação atual.' });
  else if (clone) out.push({ capability: 'upgrade', status: 'not-detected', holder: null, evidence: `clone mínimo EIP-1167 apontando para ${i.main.implementation ?? 'implementação desconhecida'}: o destino é fixo, mas a lógica é de outro contrato`, origin: onchain, caveat: null });
  else out.push(up ? { capability: 'upgrade', status: 'present', holder: null, evidence: up.join(', '), origin: onchain, caveat: CAVEAT } : { capability: 'upgrade', status: 'not-detected', holder: null, evidence: 'não é proxy EIP-1967/1167 e não há funções de upgrade', origin: onchain, caveat: ABSENT });
  // propriedade
  const own = hits.get('ownership');
  if (own || ownerKnown) {
    const status: CapabilityStatus = ownerKnown ? (ownerActive ? 'active' : 'renounced') : 'present';
    out.push({ capability: 'ownership', status, holder: ownerActive ? (owner as string) : null, evidence: `${(own ?? []).join(', ')}${ownerKnown ? ` · owner() = ${owner ?? 'ilegível'}` : ''}`, origin: onchain, caveat: ownerKnown ? null : CAVEAT });
  } else out.push({ capability: 'ownership', status: 'not-detected', holder: null, evidence: 'nenhuma função owner()/transferOwnership detectada', origin: onchain, caveat: ABSENT });
  out.push(gated('fees', 'taxas/ajuste de fee'));
  out.push(gated('trading-restriction', 'restrição de negociação (limites, habilitação, anti-bot)'));
  const other = hits.get('other');
  if (other) out.push({ capability: 'other', status: ownerKnown && !ownerActive ? 'renounced' : 'present', holder: ownerActive ? (owner as string) : null, evidence: `${other.join(', ')} · funções que podem retirar tokens mantidos pelo contrato`, origin: onchain, caveat: CAVEAT });
  return { findings: out, analyzed: true };
}

// ── Solana (SPL Token / Token-2022) ──
const asO = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const asS = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export function analyzeSolana(t: Token): { findings: PermissionFinding[]; analyzed: boolean; reason?: string } {
  const root = asO(t.native);
  const value = asO(root.value);
  const info = asO(asO(asO(value.data).parsed).info);
  if (!('mintAuthority' in info) && !('isInitialized' in info)) return { findings: [], analyzed: false, reason: 'a conta do mint não trouxe os campos de autoridade (formato inesperado)' };
  const out: PermissionFinding[] = [];
  const auth = (cap: CapabilityId, key: string, what: string, none: string): void => {
    const h = asS(info[key]);
    out.push(h ? { capability: cap, status: 'active', holder: h, evidence: `${key} = ${h}`, origin: 'onchain', caveat: `Autoridade ${what} ativa: quem detém a chave pode exercê-la a qualquer momento.` } : { capability: cap, status: 'renounced', holder: null, evidence: `${key} = nenhuma (${none})`, origin: 'onchain', caveat: null });
  };
  auth('mint', 'mintAuthority', 'de emissão', 'a emissão está encerrada; o supply não pode crescer');
  auth('freeze', 'freezeAuthority', 'de congelamento', 'contas de token não podem ser congeladas');
  for (const e of Array.isArray(info.extensions) ? info.extensions : []) {
    const ext = asO(e);
    const name = String(ext.extension ?? '');
    const st = asO(ext.state);
    const push = (cap: CapabilityId, status: CapabilityStatus, holder: string | null, evidence: string, caveat: string | null = null): void => { out.push({ capability: cap, status, holder, evidence: `extensão ${name}: ${evidence}`, origin: 'onchain', caveat }); };
    switch (name) {
      case 'permanentDelegate': { const d = asS(st.delegate); push('permanent-delegate', d ? 'active' : 'renounced', d, d ? `delegado permanente ${d} pode transferir ou queimar tokens de QUALQUER conta` : 'sem delegado', d ? 'Capacidade de alto impacto: não depende de aprovação do detentor.' : null); break; }
      case 'transferHook': { const p = asS(st.programId); push('transfer-hook', p ? 'active' : 'not-detected', asS(st.authority), p ? `programa ${p} é executado em toda transferência (pode bloquear ou condicionar)` : 'sem programa', p ? 'A lógica do programa não foi analisada.' : null); break; }
      case 'transferFeeConfig': { const n = asO(st.newerTransferFee); push('fees', 'active', asS(st.transferFeeConfigAuthority), `taxa de transferência ${String(n.transferFeeBasisPoints ?? '?')} bps, máximo ${String(n.maximumFee ?? '?')} (unidade mínima); retirada de taxas retidas por ${asS(st.withdrawWithheldAuthority) ?? 'ninguém'}`, 'A taxa pode ser alterada por quem detém a autoridade (com defasagem de época).'); break; }
      case 'pausableConfig': { const paused = st.paused === true; push('pause', 'active', asS(st.authority), `autoridade ${asS(st.authority) ?? 'nenhuma'}; pausado agora: ${paused ? 'sim' : 'não'}`); break; }
      case 'mintCloseAuthority': { const c = asS(st.closeAuthority); push('close', c ? 'active' : 'renounced', c, c ? `${c} pode fechar o mint (se o supply for zero)` : 'sem autoridade'); break; }
      case 'defaultAccountState': push('freeze', String(st.accountState) === 'frozen' ? 'active' : 'present', null, `novas contas de token nascem "${String(st.accountState)}"`, String(st.accountState) === 'frozen' ? 'Contas novas começam congeladas até a autoridade descongelá-las.' : null); break;
      case 'nonTransferable': push('trading-restriction', 'active', null, 'token intransferível (soulbound)'); break;
      case 'confidentialTransferMint': case 'interestBearingConfig': case 'scaledUiAmountConfig': push('other', 'present', null, 'altera como saldos/valores são exibidos ou protegidos; revise antes de interpretar números'); break;
      default: break; // metadataPointer, tokenMetadata, groupPointer… são informativos
    }
  }
  return { findings: out, analyzed: true };
}
