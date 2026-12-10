import { and, desc, eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import {
  kuspAssetDeployments,
  kuspChains,
  kuspRpcEndpoints,
  kuspSupplySnapshots,
  type KuspSupplySnapshot,
} from '../../db/kusp-schema.js';
import { badRequest, notFound } from '../../shared/errors.js';
import { SolanaRpcClient } from '../tokens/solana-rpc.js';
import type { KuspAuditService } from './audit.service.js';
import type { KuspMonitoringService } from './monitoring.service.js';
import type { KuspRegistryService } from './registry.service.js';
import { must } from './kusp-util.js';

/**
 * KUSP Multichain Manager — sincronização de supply por rede e saúde das RPCs.
 *
 * - O supply de cada deployment é lido ON-CHAIN (fonte 'onchain'); supply
 *   informado à mão entra como 'manual' e nunca é apresentado como verificado.
 * - O consolidado do ativo é ancorado na rede CANÔNICA: deployments não-canônicos
 *   representam o MESMO lastro (mint/burn espelhado por bridge) e por isso não
 *   são somados — divergências abrem exceção de conciliação (dupla contagem).
 * - Suporte inicial: família 'solana' (RPC JSON). Famílias 'evm'/'other' ficam
 *   cadastráveis, com sync marcado como não suportado até existir adaptador.
 */
export class KuspMultichainService {
  constructor(
    private readonly db: Database,
    private readonly registry: KuspRegistryService,
    private readonly audit: KuspAuditService,
    private readonly monitoring: KuspMonitoringService,
  ) {}

  // ---------------------------------------------------------------- Saúde das RPCs
  async checkRpc(endpointId: string): Promise<{ ok: boolean; latencyMs: number | null; error: string | null }> {
    const [endpoint] = await this.db.select().from(kuspRpcEndpoints).where(eq(kuspRpcEndpoints.id, endpointId)).limit(1);
    if (!endpoint) throw notFound('RPC_NOT_FOUND', 'Endpoint RPC não cadastrado.');
    const [chain] = await this.db.select().from(kuspChains).where(eq(kuspChains.id, endpoint.chainId)).limit(1);
    if (!chain) throw notFound('CHAIN_NOT_FOUND', 'Rede do endpoint não encontrada.');

    const started = Date.now();
    let ok = false;
    let error: string | null = null;
    try {
      if (chain.family === 'solana') {
        const res = await fetch(endpoint.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth', params: [] }),
          signal: AbortSignal.timeout(8000),
        });
        ok = res.ok;
        if (!res.ok) error = `HTTP ${res.status}`;
      } else if (chain.family === 'evm') {
        const res = await fetch(endpoint.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
          signal: AbortSignal.timeout(8000),
        });
        ok = res.ok;
        if (!res.ok) error = `HTTP ${res.status}`;
      } else {
        error = `Família '${chain.family}' sem adaptador de health-check.`;
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const latencyMs = ok ? Date.now() - started : null;
    await this.db
      .update(kuspRpcEndpoints)
      .set({ lastCheckedAt: new Date(), lastLatencyMs: latencyMs, lastError: error })
      .where(eq(kuspRpcEndpoints.id, endpointId));
    if (!ok) {
      await this.monitoring.raise({
        severity: 'WARNING',
        kind: 'multichain.rpc_down',
        dedupeKey: endpointId,
        message: `RPC ${endpoint.url} (${chain.key}) indisponível: ${error}`,
      });
    } else {
      await this.monitoring.resolveByKind('multichain.rpc_down', endpointId);
    }
    return { ok, latencyMs, error };
  }

  async checkAllRpcs(): Promise<Array<{ endpointId: string; ok: boolean }>> {
    const endpoints = await this.db.select().from(kuspRpcEndpoints).where(eq(kuspRpcEndpoints.enabled, true));
    const out: Array<{ endpointId: string; ok: boolean }> = [];
    for (const e of endpoints) {
      const r = await this.checkRpc(e.id).catch(() => ({ ok: false }));
      out.push({ endpointId: e.id, ok: r.ok });
    }
    return out;
  }

  // ---------------------------------------------------------------- Sincronização de supply
  /**
   * Lê o supply on-chain de um deployment e grava snapshot por rede.
   * Para Solana: totalSupply = getTokenSupply; inventário do cofre = saldo da
   * treasuryAddress (quando cadastrada); circulante = total − cofre.
   */
  async syncDeploymentSupply(actor: string, deploymentId: string): Promise<KuspSupplySnapshot> {
    const [dep] = await this.db.select().from(kuspAssetDeployments).where(eq(kuspAssetDeployments.id, deploymentId)).limit(1);
    if (!dep) throw notFound('DEPLOYMENT_NOT_FOUND', 'Deployment não encontrado.');
    const [chain] = await this.db.select().from(kuspChains).where(eq(kuspChains.id, dep.chainId)).limit(1);
    if (!chain) throw notFound('CHAIN_NOT_FOUND', 'Rede não encontrada.');
    if (chain.family !== 'solana') {
      throw badRequest('CHAIN_NOT_SUPPORTED', `Sincronização automática ainda não suportada para a família '${chain.family}'. Registre o supply manualmente (source=manual).`);
    }

    const [rpc] = await this.db
      .select()
      .from(kuspRpcEndpoints)
      .where(and(eq(kuspRpcEndpoints.chainId, chain.id), eq(kuspRpcEndpoints.enabled, true)))
      .orderBy(kuspRpcEndpoints.priority)
      .limit(1);
    if (!rpc) throw badRequest('NO_RPC', `Nenhuma RPC habilitada cadastrada para ${chain.key}.`);

    const client = new SolanaRpcClient(rpc.url);
    const supply = await client.getTokenSupply(dep.contractAddress);
    let treasuryInventory = 0n;
    if (dep.treasuryAddress) {
      // Saldo do cofre: procura a conta do cofre entre as maiores contas do mint.
      const largest = await client.getTokenLargestAccounts(dep.contractAddress);
      const vault = largest.find((a) => a.address === dep.treasuryAddress);
      treasuryInventory = vault ? BigInt(vault.amount) : 0n;
    }
    const total = BigInt(supply.amount);
    const circulating = total - treasuryInventory;

    const [inserted] = await this.db
      .insert(kuspSupplySnapshots)
      .values({
        assetId: dep.assetId,
        deploymentId: dep.id,
        totalSupply: total.toString(),
        circulatingSupply: circulating.toString(),
        treasuryInventory: treasuryInventory.toString(),
        source: 'onchain',
        details: { chain: chain.key, rpc: rpc.url, decimals: supply.decimals },
      })
      .returning();
    const row = must(inserted);
    await this.audit.log({ actor, actorType: 'user', action: 'multichain.supply_sync', entity: 'kusp_supply_snapshots', entityId: row.id, after: { deployment: dep.id, total: row.totalSupply } });

    await this.consolidate(actor, dep.assetId);
    return row;
  }

  /** Registro MANUAL de supply (fonte declarada) — para redes sem adaptador. */
  async recordManualSupply(
    actor: string,
    input: { deploymentId: string; totalSupply: bigint; circulatingSupply: bigint; treasuryInventory?: bigint; note?: string },
  ): Promise<KuspSupplySnapshot> {
    const [dep] = await this.db.select().from(kuspAssetDeployments).where(eq(kuspAssetDeployments.id, input.deploymentId)).limit(1);
    if (!dep) throw notFound('DEPLOYMENT_NOT_FOUND', 'Deployment não encontrado.');
    const [inserted] = await this.db
      .insert(kuspSupplySnapshots)
      .values({
        assetId: dep.assetId,
        deploymentId: dep.id,
        totalSupply: input.totalSupply.toString(),
        circulatingSupply: input.circulatingSupply.toString(),
        treasuryInventory: (input.treasuryInventory ?? 0n).toString(),
        source: 'manual',
        details: { note: input.note ?? null, declaredBy: actor },
      })
      .returning();
    const row = must(inserted);
    await this.audit.log({ actor, action: 'multichain.supply_manual', entity: 'kusp_supply_snapshots', entityId: row.id, after: { deployment: dep.id, total: row.totalSupply, source: 'manual' } });
    await this.consolidate(actor, dep.assetId);
    return row;
  }

  /**
   * Consolida o supply do ativo (snapshot com deploymentId=null), ancorado na
   * rede canônica. Divergências entre redes abrem exceção de conciliação —
   * nunca se soma o mesmo lastro duas vezes.
   */
  async consolidate(actor: string, assetId: string): Promise<KuspSupplySnapshot | null> {
    const deployments = await this.db
      .select()
      .from(kuspAssetDeployments)
      .where(and(eq(kuspAssetDeployments.assetId, assetId), eq(kuspAssetDeployments.status, 'ACTIVE')));
    if (deployments.length === 0) return null;

    const latestByDeployment = new Map<string, KuspSupplySnapshot>();
    for (const dep of deployments) {
      const [snap] = await this.db
        .select()
        .from(kuspSupplySnapshots)
        .where(eq(kuspSupplySnapshots.deploymentId, dep.id))
        .orderBy(desc(kuspSupplySnapshots.capturedAt))
        .limit(1);
      if (snap) latestByDeployment.set(dep.id, snap);
    }
    if (latestByDeployment.size === 0) return null;

    const canonical = deployments.find((d) => d.isCanonical) ?? deployments[0]!;
    const canonicalSnap = latestByDeployment.get(canonical.id);
    if (!canonicalSnap) {
      await this.monitoring.raise({
        severity: 'WARNING',
        kind: 'multichain.no_canonical_supply',
        assetId,
        message: 'Rede canônica sem snapshot de supply — consolidação usa dados parciais.',
      });
      return null;
    }

    // Divergência: a soma do circulante das redes-espelho não pode exceder o total canônico.
    if (deployments.length > 1) {
      let mirrored = 0n;
      for (const dep of deployments) {
        if (dep.id === canonical.id) continue;
        const snap = latestByDeployment.get(dep.id);
        if (snap) mirrored += BigInt(snap.circulatingSupply);
      }
      if (mirrored > BigInt(canonicalSnap.totalSupply)) {
        await this.monitoring.openException({
          kind: 'multichain.double_count',
          assetId,
          description: 'Circulante somado das redes-espelho excede o supply da rede canônica — possível dupla contagem/bridge inconsistente.',
          expected: { canonicalTotal: canonicalSnap.totalSupply },
          actual: { mirroredCirculating: mirrored.toString() },
        });
      }
    }

    const allOnchain = [...latestByDeployment.values()].every((s) => s.source === 'onchain');
    const [inserted] = await this.db
      .insert(kuspSupplySnapshots)
      .values({
        assetId,
        deploymentId: null,
        totalSupply: canonicalSnap.totalSupply,
        circulatingSupply: canonicalSnap.circulatingSupply,
        treasuryInventory: canonicalSnap.treasuryInventory,
        lockedSupply: canonicalSnap.lockedSupply,
        custodySupply: canonicalSnap.custodySupply,
        source: allOnchain ? 'onchain' : 'manual',
        details: {
          anchoredTo: canonical.id,
          deployments: Object.fromEntries(
            [...latestByDeployment.entries()].map(([id, s]) => [id, { circulating: s.circulatingSupply, source: s.source, capturedAt: s.capturedAt.toISOString() }]),
          ),
        },
      })
      .returning();
    return must(inserted);
  }

  /** Snapshots recentes (por rede e consolidados) de um ativo. */
  async supplyHistory(assetId: string, limit = 50): Promise<KuspSupplySnapshot[]> {
    return this.db
      .select()
      .from(kuspSupplySnapshots)
      .where(eq(kuspSupplySnapshots.assetId, assetId))
      .orderBy(desc(kuspSupplySnapshots.capturedAt))
      .limit(Math.min(limit, 500));
  }

  /** Visão do centro de monitoramento: redes, RPCs e última sincronização. */
  async status() {
    const chains = await this.registry.listChains();
    const endpoints = await this.db.select().from(kuspRpcEndpoints);
    const [lastSync] = await this.db
      .select({ capturedAt: kuspSupplySnapshots.capturedAt })
      .from(kuspSupplySnapshots)
      .orderBy(desc(kuspSupplySnapshots.capturedAt))
      .limit(1);
    return {
      chains: chains.map((c) => ({
        ...c,
        rpcs: endpoints
          .filter((e) => e.chainId === c.id)
          .map((e) => ({ id: e.id, url: e.url, enabled: e.enabled, lastCheckedAt: e.lastCheckedAt, lastLatencyMs: e.lastLatencyMs, lastError: e.lastError })),
      })),
      lastSupplySyncAt: lastSync?.capturedAt ?? null,
    };
  }
}
