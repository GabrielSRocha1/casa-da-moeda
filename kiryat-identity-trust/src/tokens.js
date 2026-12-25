// MÓDULO 2 — Registro universal de tokens. Identificador fundamental: (rede, endereço do contrato/mint).
import { err, assert } from './core/errors.js';
import { sha256Hex } from './core/crypto.js';
import { findLookalikes, classifyCandidate } from './lookalike.js';
import { verifySolanaSignature, randomId } from './core/crypto.js';
import { verifyVaultPda, readSplMultisig, multisigSatisfiedBy, verifyCreationTx, DEFAULT_VAULT_PROGRAMS } from './chain/control-proofs.js';

export const TOKEN_STATUSES = ['pending_verification', 'verified', 'suspended', 'revoked'];
const SYMBOL_RE = /^[A-Za-z0-9$._-]{1,12}$/;
const URI_RE = /^(https:\/\/|ipfs:\/\/|ar:\/\/)[^\s]+$/;
const ADDRESS_ROLES = ['reserve', 'pool', 'vault', 'treasury'];
const NON_CIRCULATING_ROLES = new Set(['reserve', 'vault', 'treasury']);

function validateUri(u, field) {
  assert(typeof u === 'string' && URI_RE.test(u) && u.length <= 300, 'INVALID_URI', `${field} deve ser https://, ipfs:// ou ar:// (máx. 300 caracteres).`);
}

export class TokenService {
  constructor({ store, audit, changes, clock, networks, issuers, chainReaders = {}, vaultPrograms = DEFAULT_VAULT_PROGRAMS, circulatingMaxAgeMs = 24 * 3600_000 }) {
    this.vaultPrograms = vaultPrograms;
    assert(Number.isFinite(circulatingMaxAgeMs) && circulatingMaxAgeMs > 0, 'INVALID_CONFIG', 'circulatingMaxAgeMs deve ser positivo.');
    this.circulatingMaxAgeMs = circulatingMaxAgeMs;
    this.circulatingInFlight = new Map(); this.circulatingLastFailure = new Map();
    Object.assign(this, { store, audit, changes, clock, networks, issuers, chainReaders });
  }
  #now() { return new Date(this.clock()).toISOString(); }

  keyOf(network, address) { return `${network}:${this.networks.normalizeAddress(network, address, { requireSupported: false })}`; }

  #load(key) {
    const t = this.store.get('tokens', key);
    if (!t) throw err('TOKEN_NOT_FOUND', `Token não registrado: ${key}`, 404);
    return t;
  }
  get(network, address) { return this.#load(this.keyOf(network, address)); }
  getByKey(key) { return this.#load(key); }
  find(network, address) { try { return this.store.get('tokens', this.keyOf(network, address)); } catch { return null; } }
  all() { return this.store.list('tokens'); }

  #save(t, action, actor, before, note) {
    t.version = (t.version ?? 0) + 1;
    t.updatedAt = this.#now();
    this.store.put('tokens', t.key, t);
    this.changes.record({ entity: 'token', id: t.key, action, actor, before, after: t, note });
    this.audit.record({ actor, action: `token.${action}`, target: t.key });
    return t;
  }

  /** Mutação controlada para outros serviços (metadados, selos): sempre com histórico e auditoria. */
  mutate(key, fn, action, actor, note = null) {
    const t = this.#load(key); const before = structuredClone(t);
    fn(t);
    return this.#save(t, action, actor, before, note);
  }

  #validateCore(input) {
    assert(typeof input.name === 'string' && input.name.trim().length >= 1 && input.name.length <= 64 && !/[\u0000-\u001f]/.test(input.name), 'INVALID_NAME', 'Nome inválido (1–64 caracteres).');
    assert(typeof input.symbol === 'string' && SYMBOL_RE.test(input.symbol), 'INVALID_SYMBOL', 'Símbolo inválido (1–12 caracteres: letras, números, $ . _ -).');
    assert(Number.isInteger(input.decimals) && input.decimals >= 0 && input.decimals <= 36, 'INVALID_DECIMALS', 'Decimais deve ser inteiro 0–36.');
    assert(typeof input.totalSupplyRaw === 'string' && /^\d+$/.test(input.totalSupplyRaw), 'INVALID_SUPPLY', 'totalSupplyRaw deve ser inteiro (unidades mínimas) em string.');
    if (input.website) assert(/^https:\/\/[^\s]+$/.test(input.website), 'INVALID_WEBSITE', 'Site oficial deve usar https://.');
    if (input.logo?.uri) validateUri(input.logo.uri, 'logo.uri');
    for (const d of input.documentation ?? []) { validateUri(d.uri, 'documentation.uri'); assert(d.title, 'INVALID_DOC', 'Documento precisa de título.'); }
  }

  /**
   * Proveniência DECLARADA por quem cadastra (ex.: a plataforma de criação). É pista para a conferência on-chain, nunca
   * prova: fica marcada `source: 'declared'` até um leitor confirmá-la na rede.
   */
  #validateProvenance(p, network) {
    if (p == null) return null;
    assert(typeof p === 'object' && !Array.isArray(p), 'INVALID_PROVENANCE', 'provenance deve ser um objeto.');
    const addr = (v, f) => (v == null || v === '' ? null : (() => { try { return this.networks.normalizeAddress(network, v); } catch { throw err('INVALID_PROVENANCE', `provenance.${f}: endereço inválido.`); } })());
    const out = {
      platform: p.platform == null ? null : String(p.platform),
      programId: addr(p.programId, 'programId'), poolAddress: addr(p.poolAddress, 'poolAddress'),
      creatorWallet: addr(p.creatorWallet, 'creatorWallet'), deployer: addr(p.deployer, 'deployer'),
      creationSignature: p.creationSignature == null ? null : String(p.creationSignature),
      source: 'declared', declaredAt: this.#now(),
    };
    if (out.platform !== null) assert(/^[a-z][a-z0-9-]{1,39}$/.test(out.platform), 'INVALID_PROVENANCE', 'provenance.platform: use minúsculas, dígitos e hífen (2–40).');
    if (out.creationSignature !== null) assert(/^[1-9A-HJ-NP-Za-km-z]{64,90}$|^0x[0-9a-fA-F]{64}$/.test(out.creationSignature), 'INVALID_PROVENANCE', 'provenance.creationSignature: assinatura/hash de transação inválido.');
    return out;
  }

  /** Registra token. Nunca "verifica" automaticamente. */
  register(input, actor) {
    const net = this.networks.get(input.network);
    const address = this.networks.normalizeAddress(input.network, input.address);
    const key = `${input.network}:${address}`;
    this.#validateCore(input);
    assert(!this.store.has('tokens', key), 'TOKEN_EXISTS', `Token já registrado: ${key}`, 409);

    const issuer = this.issuers.get(input.issuerId);
    if (['suspended', 'revoked'].includes(issuer.verification.status)) throw err('ISSUER_NOT_ACTIVE', `Emissor ${issuer.verification.status}.`, 403);
    if (!this.issuers.isAuthorizedFor(issuer.id, input.network)) throw err('NETWORK_NOT_AUTHORIZED', `Emissor não autorizado na rede "${input.network}".`, 403);
    let issuerAddress = null;
    if (input.issuerAddress) {
      issuerAddress = this.networks.normalizeAddress(input.network, input.issuerAddress);
      assert(issuer.wallets.some((w) => w.network === input.network && w.address === issuerAddress), 'ISSUER_ADDRESS_UNKNOWN', 'Endereço do emissor não pertence às carteiras cadastradas do emissor.');
    }

    const t = {
      key, tokenId: 'ktk_' + sha256Hex(key).slice(0, 20),
      name: input.name.trim(), symbol: input.symbol,
      network: input.network, networkId: net.networkId, chainId: net.chainId ?? null, address,
      decimals: input.decimals, standard: input.standard ?? (net.family === 'solana' ? 'SPL Token' : 'ERC-20'),
      totalSupplyRaw: input.totalSupplyRaw,
      circulatingSupply: null,
      issuerId: issuer.id, issuerAddress,
      reserveAddresses: [], pools: [],
      website: input.website ?? null,
      logo: input.logo ? { uri: input.logo.uri, sha256: input.logo.sha256 ?? null } : null,
      documentation: (input.documentation ?? []).map((d) => ({ title: d.title, uri: d.uri, sha256: d.sha256 ?? null })),
      description: input.description ?? null,
      createdAt: input.createdAt ?? this.#now(),
      registeredAt: this.#now(),
      status: 'pending_verification', statusReason: null,
      pricing: this.#validatePricing(input.pricing),
      verification: { contract: { status: 'not_checked', checkedAt: null, observed: null, mismatches: [], warnings: [] } },
      reviewFlags: [],
      provenance: this.#validateProvenance(input.provenance, input.network),
      authorityHistory: [],
      metadata: null,
      badges: {},
      version: 0,
    };

    // Anti-falsificação: compara com TODOS os registros existentes.
    const matches = findLookalikes(t, this.all()).filter((m) => {
      const other = this.store.get('tokens', m.officialTokenKey);
      return other && other.issuerId !== t.issuerId; // mesmo emissor pode ter variações próprias
    });
    if (matches.length) t.reviewFlags.push({ id: randomId('krf', 6), type: 'lookalike', status: 'open', matches, openedAt: this.#now() });
    this.#save(t, 'registered', actor, null);
    return this.#load(key);
  }

  #validatePricing(p) {
    if (!p) return null;
    const out = {};
    if (p.nominal) {
      assert(/^\d+(\.\d+)?$/.test(String(p.nominal.value)) && p.nominal.currency, 'INVALID_PRICING', 'Valor nominal exige value (decimal) e currency.');
      out.nominal = { value: String(p.nominal.value), currency: p.nominal.currency, declaredBy: 'issuer', declaredAt: this.#now() };
    }
    if (p.redemption) {
      assert(/^\d+(\.\d+)?$/.test(String(p.redemption.value)) && p.redemption.currency && p.redemption.conditions, 'INVALID_PRICING', 'Valor de resgate exige value, currency e conditions.');
      out.redemption = {
        value: String(p.redemption.value), currency: p.redemption.currency,
        conditions: p.redemption.conditions, contractRef: p.redemption.contractRef ?? null,
        declaredBy: 'issuer', declaredAt: this.#now(),
      };
    }
    return out;
  }

  /** Atualização controlada: identidade on-chain (rede, endereço, nome, símbolo, decimais) é imutável. */
  update(key, patch, actor) {
    const t = this.#load(key); const before = structuredClone(t);
    for (const f of ['network', 'address', 'name', 'symbol', 'decimals', 'issuerId', 'key', 'tokenId', 'status']) {
      if (patch[f] !== undefined) throw err('IMMUTABLE_FIELD', `Campo imutável: ${f}.`, 400);
    }
    if (t.status === 'revoked') throw err('TOKEN_REVOKED', 'Registro revogado não pode ser alterado.', 409);
    if (patch.website !== undefined) { if (patch.website) assert(/^https:\/\/[^\s]+$/.test(patch.website), 'INVALID_WEBSITE', 'Site oficial deve usar https://.'); t.website = patch.website; }
    if (patch.description !== undefined) t.description = patch.description;
    if (patch.logo) { validateUri(patch.logo.uri, 'logo.uri'); t.logo = { uri: patch.logo.uri, sha256: patch.logo.sha256 ?? null }; }
    if (patch.documentation) {
      for (const d of patch.documentation) { validateUri(d.uri, 'documentation.uri'); assert(d.title, 'INVALID_DOC', 'Documento precisa de título.'); }
      t.documentation = patch.documentation.map((d) => ({ title: d.title, uri: d.uri, sha256: d.sha256 ?? null }));
    }
    if (patch.totalSupplyRaw !== undefined && t.supplySource?.source === 'onchain') throw err('SUPPLY_IS_ONCHAIN', 'O supply deste token é lido da rede (verificação do contrato) e não pode ser digitado.', 400);
    if (patch.totalSupplyRaw !== undefined) { assert(/^\d+$/.test(patch.totalSupplyRaw), 'INVALID_SUPPLY', 'Supply inválido.'); t.totalSupplyRaw = patch.totalSupplyRaw; }
    if (patch.pricing) t.pricing = this.#validatePricing(patch.pricing);
    return this.#save(t, 'updated', actor, before);
  }

  // ----- endereços de reserva / pools / vaults -----
  addAddress(key, role, { network, address, label = null }, actor) {
    assert(ADDRESS_ROLES.includes(role), 'INVALID_ROLE', `Papel inválido. Use: ${ADDRESS_ROLES.join(', ')}`);
    const t = this.#load(key); const before = structuredClone(t);
    const addr = this.networks.normalizeAddress(network, address);
    const list = role === 'pool' ? t.pools : t.reserveAddresses;
    if (list.some((a) => a.network === network && a.address === addr && a.role === role)) throw err('ADDRESS_EXISTS', 'Endereço já cadastrado para este papel.', 409);
    list.push({ role, network, address: addr, label, addedAt: this.#now(), verification: { status: 'unverified', method: null, verifiedAt: null, evidence: null } });
    return this.#save(t, 'address_added', actor, before);
  }

  #findAddr(t, role, network, addr) {
    const list = role === 'pool' ? t.pools : t.reserveAddresses;
    const a = list.find((x) => x.network === network && x.address === addr && x.role === role);
    if (!a) throw err('ADDRESS_NOT_FOUND', 'Endereço não cadastrado para este papel.', 404);
    return a;
  }

  createAddressChallenge(key, role, { network, address }) {
    const t = this.#load(key);
    const addr = this.networks.normalizeAddress(network, address);
    this.#findAddr(t, role, network, addr);
    const nonce = randomId('kn', 16);
    const expiresAt = new Date(this.clock() + 15 * 60_000).toISOString();
    const message = `kiryat-address-verification:v1\ntoken:${key}\nrole:${role}\nnetwork:${network}\naddress:${addr}\nnonce:${nonce}\nexpires:${expiresAt}`;
    this.store.put('challenges', `addr|${key}|${role}|${network}|${addr}`, { message, expiresAt });
    return { message, expiresAt };
  }

  verifyAddressBySignature(key, role, { network, address, signature }, actor) {
    const t = this.#load(key); const before = structuredClone(t);
    const addr = this.networks.normalizeAddress(network, address);
    const a = this.#findAddr(t, role, network, addr);
    if (this.networks.get(network).family !== 'solana') throw err('SIGNATURE_METHOD_PENDING', 'Assinatura automática só para Solana. Use verificação manual com evidência.', 501);
    const ch = this.store.get('challenges', `addr|${key}|${role}|${network}|${addr}`);
    if (!ch || Date.parse(ch.expiresAt) < this.clock()) throw err('NO_CHALLENGE', 'Desafio ausente ou expirado.', 400);
    if (!verifySolanaSignature(addr, ch.message, signature)) throw err('INVALID_SIGNATURE', 'Assinatura inválida.', 400);
    this.store.remove('challenges', `addr|${key}|${role}|${network}|${addr}`);
    a.verification = { status: 'verified', method: 'challenge_signature', verifiedAt: this.#now(), evidence: null };
    return this.#save(t, 'address_verified', actor, before);
  }

  /** Usado por adapters (ex.: Kiryat Pool) que provam on-chain a relação do endereço com o token. */
  verifyAddressByAdapter(key, role, { network, address, adapter, evidence }, actor) {
    const t = this.#load(key); const before = structuredClone(t);
    const a = this.#findAddr(t, role, network, this.networks.normalizeAddress(network, address));
    a.verification = { status: 'verified', method: `adapter:${adapter}`, verifiedAt: this.#now(), evidence };
    return this.#save(t, 'address_verified_by_adapter', actor, before);
  }

  verifiedAddresses(t, role = null) {
    return [...t.reserveAddresses, ...t.pools].filter((a) => a.verification.status === 'verified' && (!role || a.role === role));
  }

  // ----- verificação on-chain do contrato -----
  async verifyContract(key, actor) {
    const t = this.#load(key);
    const net = this.networks.get(t.network);
    const reader = this.chainReaders[net.family];
    if (!reader) throw err('READER_NOT_AVAILABLE', `Sem leitor on-chain para a família "${net.family}".`, 501);
    let obs;
    try { obs = await reader.readToken({ network: t.network, address: t.address }); }
    catch (e) {
      this.audit.record({ actor, action: 'token.contract_check_failed', target: key, outcome: 'failure', details: { code: e.code, message: e.message } });
      throw e;
    }
    const mismatches = []; const warnings = [];
    if (obs.decimals !== t.decimals) mismatches.push({ field: 'decimals', registry: t.decimals, onchain: obs.decimals });
    if (obs.symbol != null) { if (obs.symbol !== t.symbol) mismatches.push({ field: 'symbol', registry: t.symbol, onchain: obs.symbol }); } else warnings.push({ code: 'ONCHAIN_SYMBOL_UNAVAILABLE' });
    if (obs.name != null) { if (obs.name !== t.name) mismatches.push({ field: 'name', registry: t.name, onchain: obs.name }); } else warnings.push({ code: 'ONCHAIN_NAME_UNAVAILABLE' });
    if (obs.totalSupplyRaw !== t.totalSupplyRaw) warnings.push({ code: 'SUPPLY_DIVERGES', registry: t.totalSupplyRaw, onchain: obs.totalSupplyRaw });

    const issuer = this.issuers.get(t.issuerId);
    const issuerAddrs = new Set(issuer.wallets.filter((w) => w.network === t.network).map((w) => w.address));
    for (const [name, addr] of Object.entries(obs.authorities ?? {})) {
      if (!addr) continue;
      warnings.push({ code: `${name.toUpperCase()}_ACTIVE`, address: addr, controlledByIssuer: issuerAddrs.has(addr) });
      if (!issuerAddrs.has(addr)) warnings.push({ code: `${name.toUpperCase()}_NOT_ISSUER_CONTROLLED`, address: addr });
    }
    // Vínculo token ↔ emissor: só é PROVADO quando uma autoridade ativa lida da rede (mint/freeze/update) é uma
    // carteira do emissor verificada por ASSINATURA de desafio. Atestação manual de carteira não serve como prova de controle.
    const signedWallets = new Set(issuer.wallets.filter((w) => w.network === t.network && w.verification?.status === 'verified' && w.verification.method === 'challenge_signature').map((w) => w.address));
    const via = Object.entries(obs.authorities ?? {}).filter(([, addr]) => addr && signedWallets.has(addr)).map(([role, address]) => ({ role, address }));
    const activeAuthorities = Object.entries(obs.authorities ?? {}).filter(([, addr]) => addr).map(([role, address]) => ({ role, address }));
    const control = {
      proven: via.length > 0, method: via.length ? 'wallet_signature' : null, via, activeAuthorities,
      reason: via.length ? null : activeAuthorities.length ? 'NO_AUTHORITY_IS_A_SIGNATURE_VERIFIED_ISSUER_WALLET' : 'NO_ACTIVE_ONCHAIN_AUTHORITY',
    };
    // Provas estruturais lidas da rede (só quando o leitor expõe contas cruas — hoje, Solana). Falha de leitura NÃO vira
    // prova: fica registrada como erro e o controle segue não provado.
    const tracked = { ...(obs.authorities ?? {}) };
    let provenanceCheck = null;
    if (typeof reader.readAccountRaw === 'function') {
      try {
        // (a) multisig: alguma autoridade ativa é uma conta multisig cujo limiar é atingido por carteiras assinadas do emissor?
        const multisigs = [];
        for (const a of activeAuthorities) {
          if (signedWallets.has(a.address)) continue;
          const ms = await readSplMultisig(reader, { network: t.network, address: a.address });
          if (ms) multisigs.push({ role: a.role, ...ms, ...multisigSatisfiedBy(ms, signedWallets) });
        }
        if (multisigs.length) control.multisig = multisigs;
        const msOk = multisigs.filter((m) => m.satisfied);
        if (!control.proven && msOk.length) { control.proven = true; control.method = 'multisig'; control.via = msOk.map((m) => ({ role: m.role, address: m.address, threshold: m.threshold, matched: m.matched })); control.reason = null; }

        // (b) PDA de cofre reconhecido: estrutura conferida + administrador do cofre é carteira assinada do emissor
        //     (ou um multisig cujo limiar o emissor atinge). O PDA em si nunca assina.
        const pda = await verifyVaultPda(reader, { network: t.network, mint: t.address, authorities: obs.authorities, programs: this.vaultPrograms });
        if (pda.applicable) {
          control.pda = pda;
          if (pda.ok) {
            tracked.poolAuthority = pda.controller; tracked.poolPendingAuthority = pda.pendingController; tracked.programUpgradeAuthority = pda.programUpgrade?.upgradeAuthority ?? null;
            let controllerOk = signedWallets.has(pda.controller); let controllerVia = controllerOk ? { kind: 'wallet_signature', address: pda.controller } : null;
            if (!controllerOk) {
              const ms = await readSplMultisig(reader, { network: t.network, address: pda.controller });
              if (ms) { const s = multisigSatisfiedBy(ms, signedWallets); control.pda.controllerMultisig = { ...ms, ...s }; if (s.satisfied) { controllerOk = true; controllerVia = { kind: 'multisig', address: pda.controller, threshold: ms.threshold, matched: s.matched }; } }
            }
            if (!control.proven && controllerOk) { control.proven = true; control.method = 'pda'; control.via = [{ role: 'poolAuthority', pool: pda.pool, programId: pda.program.programId, controller: controllerVia }]; control.reason = null; }
            else if (!control.proven) control.reason = 'PDA_CONTROLLER_NOT_A_SIGNATURE_VERIFIED_ISSUER_WALLET';
            if (pda.programUpgrade?.upgradeable) warnings.push({ code: 'VAULT_PROGRAM_UPGRADEABLE', upgradeAuthority: pda.programUpgrade.upgradeAuthority });
            if (pda.pendingController) warnings.push({ code: 'POOL_AUTHORITY_TRANSFER_PENDING', to: pda.pendingController });
          } else if (!control.proven) control.reason = pda.reason;
        }

        // (c) proveniência declarada × rede. O que bate vira `verified`; o que diverge vira aviso — nunca é corrigido em silêncio.
        const p = t.provenance;
        if (p) {
          provenanceCheck = { checkedAt: this.#now(), fields: {} };
          if (pda.applicable && pda.ok) {
            if (p.programId) provenanceCheck.fields.programId = p.programId === pda.program.programId;
            if (p.poolAddress) provenanceCheck.fields.poolAddress = p.poolAddress === pda.pool;
          }
          if (p.creationSignature && typeof reader.readTransaction === 'function') {
            const tx = await verifyCreationTx(reader, { network: t.network, signature: p.creationSignature, mint: t.address, programId: p.programId, creatorWallet: p.creatorWallet });
            provenanceCheck.creationTx = tx;
            provenanceCheck.fields.creationSignature = tx.ok;
            if (tx.ok) {
              if (p.deployer) provenanceCheck.fields.deployer = p.deployer === tx.feePayer;
              if (p.creatorWallet) provenanceCheck.fields.creatorWallet = tx.creatorSigned === true;
            }
          }
          for (const [f, ok] of Object.entries(provenanceCheck.fields)) if (!ok) warnings.push({ code: 'PROVENANCE_MISMATCH', field: f });
        }
      } catch (e) {
        control.structuralProofError = { code: e.code ?? 'ERROR', message: String(e.message).slice(0, 200) };
        warnings.push({ code: 'STRUCTURAL_PROOF_UNAVAILABLE', detail: control.structuralProofError.code });
      }
    }
    if (!control.proven) warnings.push({ code: 'ISSUER_CONTROL_NOT_PROVEN', reason: control.reason });
    if (obs.metadata?.uri && t.metadata && !t.metadata.uris.includes(obs.metadata.uri)) warnings.push({ code: 'ONCHAIN_METADATA_URI_DIFFERS', onchain: obs.metadata.uri });

    const fresh = this.#load(key); const before = structuredClone(fresh);
    // Histórico de autoridades: só de acréscimo. A primeira leitura grava a linha de base; depois, cada diferença entre a
    // leitura anterior e a atual vira um registro (troca ou revogação), com o slot em que foi observada.
    const prevAuth = fresh.verification.contract.trackedAuthorities ?? fresh.verification.contract.observed?.authorities ?? null;
    if (provenanceCheck && fresh.provenance) fresh.provenance.verification = provenanceCheck;
    const history = (fresh.authorityHistory ??= []);
    const authChanges = [];
    for (const [role, to] of Object.entries(tracked)) {
      const entry = { role, to: to ?? null, slot: obs.observedAt?.slot ?? null, observedAt: this.#now() };
      if (!prevAuth || !(role in prevAuth)) history.push({ kind: 'baseline', from: null, ...entry });
      else if ((prevAuth[role] ?? null) !== (to ?? null)) { const e = { kind: to ? 'changed' : 'revoked', from: prevAuth[role] ?? null, ...entry }; history.push(e); authChanges.push(e); }
    }
    if (authChanges.length) {
      this.audit.record({ actor, action: 'token.authority_changed', target: key, details: { changes: authChanges.map(({ kind, role, from, to, slot }) => ({ kind, role, from, to, slot })) } });
      // Em token já verificado, mudança de autoridade não passa em silêncio: abre revisão.
      if (fresh.status === 'verified') fresh.reviewFlags.push({ id: randomId('krf', 6), type: 'authority_changed', status: 'open', changes: authChanges, openedAt: this.#now() });
    }
    fresh.verification.contract = {
      status: mismatches.length ? 'failed' : 'verified',
      checkedAt: this.#now(), standard: obs.standard, observed: obs, trackedAuthorities: tracked, mismatches, warnings, control,
    };
    // O supply do registro passa a ser o LIDO DA REDE (o valor digitado no cadastro deixa de valer).
    if (!mismatches.length) { fresh.totalSupplyRaw = obs.totalSupplyRaw; fresh.supplySource = { source: 'onchain', observedAt: obs.observedAt ?? null, readAt: this.#now() }; }
    this.#save(fresh, mismatches.length ? 'contract_check_failed' : 'contract_verified', actor, before);
    return fresh.verification.contract;
  }

  /**
   * Os quatro papéis, SEMPRE separados: quem criou, quem é o emissor oficial (só depois de verificado), quem fez o deploy
   * técnico e quem detém a autoridade de cunhagem agora. A plataforma de criação é infraestrutura, nunca emissor.
   */
  roles(t) {
    const issuer = this.store.get('issuers', t.issuerId);
    const verified = issuer?.verification.status === 'technically_verified';
    const ref = issuer ? { issuerId: issuer.id, name: issuer.name, verificationStatus: issuer.verification.status } : null;
    const p = t.provenance ?? null;
    const c = t.verification.contract;
    return {
      creator: p?.creatorWallet ? { wallet: p.creatorWallet, source: p.verification?.fields?.creatorWallet === true ? 'onchain' : p.source } : null,
      officialIssuer: verified ? ref : null,
      issuerCandidate: verified ? null : ref,
      technicalDeployer: p && (p.deployer || p.programId) ? { wallet: p.deployer, programId: p.programId, source: (p.deployer ? p.verification?.fields?.deployer === true : true) && (p.programId ? p.verification?.fields?.programId === true : true) ? 'onchain' : p.source } : null,
      currentMintAuthority: c.observed ? { address: c.observed.authorities?.mintAuthority ?? null, revoked: !c.observed.authorities?.mintAuthority, checkedAt: c.checkedAt, slot: c.observed.observedAt?.slot ?? null } : { status: 'not_checked' },
      platform: p?.platform ? { id: p.platform, role: 'creation_infrastructure', isIssuer: false } : null,
    };
  }

  /** Promove a "verified" somente se TODAS as condições forem atendidas. */
  promote(key, actor) {
    const t = this.#load(key);
    const reasons = this.promotionBlockers(t);
    if (reasons.length) return { promoted: false, status: t.status, blockers: reasons };
    const before = structuredClone(t);
    t.status = 'verified'; t.statusReason = null;
    this.#save(t, 'verified', actor, before);
    return { promoted: true, status: 'verified', blockers: [] };
  }

  promotionBlockers(t) {
    const r = [];
    if (t.status === 'revoked') r.push('TOKEN_REVOKED');
    const issuer = this.store.get('issuers', t.issuerId);
    if (!issuer || issuer.verification.status !== 'technically_verified') r.push('ISSUER_NOT_TECHNICALLY_VERIFIED');
    if (!this.issuers.isAuthorizedFor(t.issuerId, t.network)) r.push('NETWORK_NOT_AUTHORIZED');
    if (t.verification.contract.status !== 'verified') r.push('CONTRACT_NOT_VERIFIED_ONCHAIN');
    else if (!t.verification.contract.control?.proven) r.push('ISSUER_CONTROL_NOT_PROVEN');
    if (t.reviewFlags.some((f) => f.status === 'open')) r.push('OPEN_REVIEW_FLAG');
    return r;
  }

  resolveReviewFlag(key, flagId, { resolution, note }, actor) {
    assert(['cleared', 'confirmed_impersonation'].includes(resolution) && note, 'INVALID_RESOLUTION', 'Informe resolution (cleared|confirmed_impersonation) e note.');
    const t = this.#load(key); const before = structuredClone(t);
    const f = t.reviewFlags.find((x) => x.id === flagId);
    if (!f) throw err('FLAG_NOT_FOUND', 'Alerta não encontrado.', 404);
    f.status = resolution; f.resolvedAt = this.#now(); f.resolvedBy = actor; f.note = note;
    if (resolution === 'confirmed_impersonation') { t.status = 'revoked'; t.statusReason = 'Falsificação confirmada em revisão.'; t.revokedAt = this.#now(); }
    return this.#save(t, 'review_flag_resolved', actor, before, note);
  }

  suspend(key, reason, actor) {
    assert(reason, 'REASON_REQUIRED', 'Motivo é obrigatório.');
    const t = this.#load(key); const before = structuredClone(t);
    if (t.status === 'revoked') throw err('TOKEN_REVOKED', 'Registro revogado.', 409);
    t.status = 'suspended'; t.statusReason = reason;
    return this.#save(t, 'suspended', actor, before, reason);
  }
  revoke(key, reason, actor) {
    assert(reason, 'REASON_REQUIRED', 'Motivo é obrigatório.');
    const t = this.#load(key); const before = structuredClone(t);
    t.status = 'revoked'; t.statusReason = reason; t.revokedAt = this.#now();
    t.badges = {};
    return this.#save(t, 'revoked', actor, before, reason);
  }

  /** Efeito do status do emissor sobre o token (pior caso). */
  effectiveStatus(t) {
    const issuer = this.store.get('issuers', t.issuerId);
    if (t.status === 'revoked' || issuer?.verification.status === 'revoked') return 'revoked';
    if (t.status === 'suspended' || issuer?.verification.status === 'suspended') return 'suspended';
    if (t.status === 'verified' && issuer?.verification.status !== 'technically_verified') return 'pending_verification';
    return t.status;
  }

  // ----- supply circulante verificável -----
  async computeCirculatingSupply(key, actor) {
    const t = this.#load(key);
    const reader = this.chainReaders[this.networks.get(t.network).family];
    if (!reader) throw err('READER_NOT_AVAILABLE', 'Sem leitor on-chain.', 501);
    const excluded = this.verifiedAddresses(t).filter((a) => NON_CIRCULATING_ROLES.has(a.role) && a.network === t.network)
      .map((a) => ({ address: a.address, role: a.role, basis: 'verified_address' }));
    // Cofre provado na conferência do contrato (PDA reconhecido): o saldo que ele guarda ainda não foi vendido, logo não circula.
    // O PDA não assina, então não passa pelo cadastro de endereços; a prova é a própria leitura estrutural gravada em `control.pda`.
    const pda = t.verification.contract.status === 'verified' ? t.verification.contract.control?.pda : null;
    if (pda?.applicable && pda.ok && pda.pool && !excluded.some((a) => a.address === pda.pool)) {
      excluded.push({ address: pda.pool, role: 'vault', basis: 'onchain_pda_proof', programId: pda.program?.programId ?? null });
    }
    // O total vem da MESMA leitura da rede que os saldos descontados (cunhagem e queima aparecem sem depender do cadastro).
    const obs = await reader.readToken({ network: t.network, address: t.address });
    assert(typeof obs.totalSupplyRaw === 'string' && /^\d+$/.test(obs.totalSupplyRaw), 'ONCHAIN_SUPPLY_UNAVAILABLE', 'A rede não devolveu o supply total do token.', 502);
    let locked = 0n; const detail = [];
    for (const a of excluded) {
      const b = await reader.readBalance({ network: t.network, holder: a.address, token: t.address });
      locked += BigInt(b.amountRaw); detail.push({ address: a.address, role: a.role, amountRaw: b.amountRaw, ref: b.block ?? b.slot ?? null, basis: a.basis, ...(a.programId ? { programId: a.programId } : {}) });
    }
    const total = BigInt(obs.totalSupplyRaw);
    const fresh = this.#load(key); const before = structuredClone(fresh);
    fresh.circulatingSupply = {
      raw: (total > locked ? total - locked : 0n).toString(), verified: true, method: 'total_minus_verified_non_circulating_balances',
      asOf: this.#now(), totalSupplyRaw: obs.totalSupplyRaw, totalSource: 'onchain', totalRef: obs.observedAt?.slot ?? obs.observedAt?.block ?? null, excludedBalances: detail,
    };
    // Registro com contrato já conferido usa o supply da rede: acompanha a leitura nova. Sem conferência, o cadastro não é tocado.
    if (fresh.verification.contract.status === 'verified' && fresh.supplySource?.source === 'onchain' && fresh.totalSupplyRaw !== obs.totalSupplyRaw) {
      fresh.totalSupplyRaw = obs.totalSupplyRaw; fresh.supplySource = { source: 'onchain', observedAt: obs.observedAt ?? null, readAt: this.#now() };
    }
    this.circulatingLastFailure.delete(key);
    this.#save(fresh, 'circulating_computed', actor, before);
    return fresh.circulatingSupply;
  }
  /** O cálculo guardado ainda vale? (existe, veio da rede e tem menos que a validade configurada) */
  circulatingIsFresh(t) {
    const c = t.circulatingSupply;
    return !!c && c.verified === true && Number.isFinite(Date.parse(c.asOf)) && this.clock() - Date.parse(c.asOf) < this.circulatingMaxAgeMs;
  }

  /**
   * Recalcula sozinho quando o valor guardado venceu. Só para token com contrato conferido na rede. Falha de leitura não
   * apaga nem altera o valor anterior: ele continua sendo devolvido com a data dele, e a nova tentativa espera 10 minutos.
   */
  async refreshCirculatingIfStale(key, actor = 'system:circulating-auto') {
    const t = this.store.get('tokens', key);
    if (!t || t.status === 'revoked' || t.verification.contract.status !== 'verified' || this.circulatingIsFresh(t)) return false;
    const failedAt = this.circulatingLastFailure.get(key);
    if (failedAt != null && this.clock() - failedAt < 10 * 60_000) return false;
    if (this.circulatingInFlight.has(key)) return this.circulatingInFlight.get(key);
    const p = this.computeCirculatingSupply(key, actor).then(() => true, (e) => {
      this.circulatingLastFailure.set(key, this.clock());
      this.audit.record({ actor, action: 'token.circulating_auto_failed', target: key, outcome: 'failure', details: { code: e.code ?? 'ERROR', message: String(e.message).slice(0, 200) } });
      return false;
    }).finally(() => this.circulatingInFlight.delete(key));
    this.circulatingInFlight.set(key, p);
    return p;
  }

  setCirculatingSupplyDeclared(key, raw, actor) {
    assert(/^\d+$/.test(raw), 'INVALID_SUPPLY', 'Supply inválido.');
    const t = this.#load(key); const before = structuredClone(t);
    t.circulatingSupply = { raw, verified: false, method: 'declared_by_issuer', asOf: this.#now() };
    return this.#save(t, 'circulating_declared', actor, before);
  }

  // ----- consulta pública de semelhança -----
  checkCandidate({ network, address, name, symbol, logoSha256 }) {
    const addr = this.networks.normalizeAddress(network, address, { requireSupported: false });
    const all = this.all();
    // O veredito público usa o status EFETIVO (emissor suspenso/revogado rebaixa o token).
    const byKey = new Map(all.map((t) => [t.key, { ...t, status: this.effectiveStatus(t) }]));
    const suspects = this.store.list('suspects');
    return classifyCandidate({ network, address: addr, name: name ?? '', symbol: symbol ?? '', logoSha256 }, byKey, all, suspects);
  }
  reportSuspect({ network, address, name, symbol, evidence }, actor) {
    const addr = this.networks.normalizeAddress(network, address, { requireSupported: false });
    const key = `${network}:${addr}`;
    const rec = { key, network, address: addr, name: name ?? null, symbol: symbol ?? null, evidence: evidence ?? null, reportedAt: this.#now(), reportedBy: actor };
    this.store.put('suspects', key, rec);
    this.audit.record({ actor, action: 'token.suspect_reported', target: key });
    return rec;
  }

  list({ status, network, issuerId, q } = {}) {
    let all = this.all();
    if (status) all = all.filter((t) => this.effectiveStatus(t) === status);
    if (network) all = all.filter((t) => t.network === network);
    if (issuerId) all = all.filter((t) => t.issuerId === issuerId);
    if (q) { const s = q.toLowerCase(); all = all.filter((t) => t.name.toLowerCase().includes(s) || t.symbol.toLowerCase().includes(s)); }
    return all.sort((a, b) => a.registeredAt.localeCompare(b.registeredAt) || a.key.localeCompare(b.key));
  }
}
