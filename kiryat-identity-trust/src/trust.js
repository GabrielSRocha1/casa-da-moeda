// Selos de lastro e confiança. Nada é liberado automaticamente na criação do token:
// cada selo é DERIVADO de evidências atuais e, no caso do selo de lastro, exige concessão administrativa
// que é automaticamente invalidada quando as condições deixam de valer.
import { err, assert } from './core/errors.js';

const DAY = 86_400_000;

export class TrustService {
  constructor({ tokens, issuers, manifests, reserves, clock }) { Object.assign(this, { tokens, issuers, manifests, reserves, clock }); }

  #identity(t) {
    const missing = []; const evidence = [];
    if (this.tokens.effectiveStatus(t) !== 'verified') missing.push('token_status_verified');
    if (!this.issuers.isTechnicallyVerified(t.issuerId)) missing.push('issuer_technically_verified'); else evidence.push('issuer_technically_verified');
    if (t.verification.contract.status !== 'verified') missing.push('contract_verified_onchain'); else evidence.push(`contract_verified_onchain@${t.verification.contract.checkedAt}`);
    const m = this.manifests.latest('token', t.key);
    if (!m) missing.push('signed_manifest_published');
    else {
      const v = this.manifests.verify(m);
      if (!v.valid) missing.push(`manifest_invalid:${v.reasons.join(',')}`); else evidence.push(`manifest:${m.manifestId}@v${m.version}`);
    }
    return { granted: missing.length === 0, evidence, missing, label: 'Identidade técnica verificada (não é certificação jurídica)' };
  }

  #metadata(t) {
    const ok = t.metadata?.verification?.status === 'ok';
    return { granted: ok, evidence: ok ? [`sha256:${t.metadata.sha256}`, `redundancy:${t.metadata.redundancy}`] : [], missing: ok ? [] : [t.metadata ? 'metadata_verification_not_ok' : 'metadata_not_published'], label: 'Metadados publicados e conferidos por hash' };
  }

  #reserves(t) {
    const view = this.reserves.publicView(t.key);
    if (!view.report) return { granted: false, evidence: [], missing: ['published_reserves_report'], label: 'Relatório de reservas assinado e atual' };
    const r = view.report;
    const missing = [];
    if (view.status !== 'current') missing.push('report_stale');
    if (r.proofLevel === 'insufficient') missing.push('no_verified_reserves');
    const m = r.manifestId ? this.manifests.get(r.manifestId) : null;
    if (!m || !this.manifests.verify(m).valid) missing.push('reserves_manifest_invalid_or_revoked');
    return { granted: missing.length === 0, evidence: [`report:${r.reportId}`, `proofLevel:${r.proofLevel}`], missing, label: 'Relatório de reservas assinado e atual (não implica cobertura suficiente)' };
  }

  #audit(t) {
    const r = this.reserves.latestPublished(t.key);
    const a = r?.audit;
    const ok = a?.status === 'evidenced' && this.clock() - Date.parse(a.signedAt) <= 365 * DAY;
    return { granted: !!ok, evidence: ok ? [`auditor:${a.auditorName}`, `report:${a.reportSha256}`] : [], missing: ok ? [] : [a?.status === 'evidenced' ? 'audit_older_than_365d' : 'independent_audit_evidence'], label: 'Auditoria independente com evidência do auditor' };
  }

  #seal(t, id, rep) {
    const g = t.badges?.backingSeal;
    if (!g) return { granted: false, evidence: [], missing: ['administrative_grant'], label: 'Selo de lastro' };
    const missing = [];
    if (!id.granted) missing.push('identity_verified');
    if (!rep.granted) missing.push('reserves_attested');
    const r = this.reserves.latestPublished(t.key);
    if (!r || r.reportId !== g.reportId) missing.push('report_changed_since_grant');
    if (r && (r.coverage.availableBps == null || r.coverage.availableBps < 10000)) missing.push('available_coverage_below_100pct');
    if (r && ['insufficient', 'partial'].includes(r.proofLevel)) missing.push(`proof_level_${r.proofLevel}`);
    return { granted: missing.length === 0, evidence: [`grantedBy:${g.grantedBy}@${g.grantedAt}`, `report:${g.reportId}`], missing, scope: g.scope, label: 'Selo de lastro (escopo descrito no campo scope)' };
  }

  profile(key) {
    const t = this.tokens.getByKey(key);
    const id = this.#identity(t);
    const rep = this.#reserves(t);
    return {
      token: key,
      badges: { identity_verified: id, metadata_published: this.#metadata(t), reserves_attested: rep, backing_seal: this.#seal(t, id, rep), independent_audit: this.#audit(t) },
      notice: 'Selos são derivados de evidências atuais e perdem validade automaticamente quando as evidências deixam de valer.',
    };
  }

  /** Concessão administrativa do selo de lastro: só se as pré-condições valem AGORA. */
  grantBackingSeal(key, { acknowledgeWalletOnly = false, note }, actor) {
    assert(note, 'NOTE_REQUIRED', 'Informe a justificativa da concessão.');
    const t = this.tokens.getByKey(key);
    const id = this.#identity(t); const rep = this.#reserves(t);
    const r = this.reserves.latestPublished(key);
    const blockers = [];
    if (!id.granted) blockers.push(...id.missing.map((m) => `identity:${m}`));
    if (!rep.granted) blockers.push(...rep.missing.map((m) => `reserves:${m}`));
    if (r) {
      if (r.coverage.availableBps == null) blockers.push('coverage_not_calculable');
      else if (r.coverage.availableBps < 10000) blockers.push('available_coverage_below_100pct');
      if (['partial', 'insufficient'].includes(r.proofLevel)) blockers.push(`proof_level_${r.proofLevel}`);
      if (r.proofLevel === 'wallet_balances_only' && !acknowledgeWalletOnly) blockers.push('wallet_balances_only_requires_acknowledgement');
    }
    if (blockers.length) throw err('SEAL_BLOCKED', 'Pré-condições do selo de lastro não atendidas.', 409, { blockers });
    const scope = r.proofLevel === 'wallet_balances_only' ? 'onchain_wallet_balances_only' : 'verified_scope';
    this.tokens.mutate(key, (x) => { x.badges = { ...x.badges, backingSeal: { grantedAt: new Date(this.clock()).toISOString(), grantedBy: actor, reportId: r.reportId, scope, note } }; }, 'backing_seal_granted', actor, note);
    return this.profile(key).badges.backing_seal;
  }
  revokeBackingSeal(key, reason, actor) {
    assert(reason, 'REASON_REQUIRED', 'Motivo é obrigatório.');
    this.tokens.mutate(key, (x) => { const b = { ...x.badges }; delete b.backingSeal; x.badges = b; }, 'backing_seal_revoked', actor, reason);
  }
}
